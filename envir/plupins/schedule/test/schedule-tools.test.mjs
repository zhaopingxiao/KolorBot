import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ScheduleStore } from '../schedule-store.mjs';
import { createScheduleTools } from '../schedule-tools.mjs';
const NOW = new Date('2026-12-19T10:00:00+08:00');
const context = {
    callId: 'call_test',
    name: 'test',
    turn: 0,
    step: 0,
    signal: new AbortController().signal,
    agent: { id: 'test', sessionId: 'main' },
};
function tools(store, onChanged) {
    return new Map(createScheduleTools(store, {
        ...(onChanged === undefined ? {} : { onChanged }),
        now: () => NOW,
    }).map((tool) => [tool.name, tool]));
}
function contentOf(result) {
    assert.ok(result !== null && typeof result === 'object');
    return String(result.content ?? '');
}
function tempStore() {
    const dir = mkdtempSync(join(tmpdir(), 'kolorbot-schedule-tools-'));
    return { store: new ScheduleStore(join(dir, 'conversation.db')), dir };
}
test('schedule_create supports all four kinds and returns ids', () => {
    const { store, dir } = tempStore();
    try {
        let changed = 0;
        const byName = tools(store, () => {
            changed += 1;
        });
        const create = byName.get('schedule_create');
        assert.ok(create);
        const once = create.execute({
            type: 'once',
            name: '一次性',
            instruction: '提醒我',
            after_minutes: 30,
        }, context);
        assert.match(contentOf(once), /Created schedule \[sched_/);
        assert.match(contentOf(once), /单次/);
        const chain = create.execute({
            type: 'chain',
            name: '连续',
            instruction: '继续跟进',
            at: '2026-12-19 18:00',
        }, context);
        assert.match(contentOf(chain), /连续/);
        const frequency = create.execute({
            type: 'frequency',
            name: '频率',
            instruction: '检查',
            at: '2026-12-19 18:00',
            every_minutes: 60,
        }, context);
        assert.match(contentOf(frequency), /每 60 分钟/);
        const code = create.execute({
            type: 'code',
            name: '代码',
            instruction: '条件满足时提醒',
            code: 'module.exports = { check: async () => false };',
            method: 'check',
        }, context);
        assert.match(contentOf(code), /method="check"/);
        assert.equal(store.list().length, 4);
        assert.equal(changed, 4);
    }
    finally {
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('schedule_create rejects missing/incorrect type fields and past times', () => {
    const { store, dir } = tempStore();
    try {
        const create = tools(store).get('schedule_create');
        assert.ok(create);
        const past = create.execute({ type: 'once', name: 'x', instruction: 'x', at: '2026-12-19 09:00' }, context);
        assert.equal(past.isError, true);
        const missing = create.execute({ type: 'frequency', name: 'x', instruction: 'x' }, context);
        assert.equal(missing.isError, true);
        const badCode = create.execute({ type: 'code', name: 'x', instruction: 'x', code: 'module.exports = {};' }, context);
        assert.equal(badCode.isError, true);
    }
    finally {
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('a waiting chain can be continued with schedule_update and completed', () => {
    const { store, dir } = tempStore();
    try {
        const byName = tools(store);
        const task = store.create({
            type: 'chain',
            name: 'chain',
            instruction: 'continue',
            nextAt: '2026-12-20T10:00:00.000Z',
        });
        store.update(task.id, {
            status: 'waiting',
            nextAt: null,
            waitReason: 'waiting for next time',
        });
        const update = byName.get('schedule_update');
        const complete = byName.get('schedule_complete');
        assert.ok(update);
        assert.ok(complete);
        const continued = update.execute({ id: task.id, after_minutes: 15 }, context);
        const continuedTask = store.task(task.id);
        assert.equal(continuedTask?.status, 'active');
        assert.ok(Date.parse(continuedTask?.nextAt ?? '') > NOW.getTime());
        assert.match(contentOf(continued), /Updated schedule/);
        const completed = complete.execute({ id: task.id }, context);
        assert.match(contentOf(completed), /Completed schedule/);
        assert.equal(store.task(task.id)?.status, 'completed');
        assert.equal(store.list().some((entry) => entry.id === task.id), false);
    }
    finally {
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('schedule_get exposes code and schedule_update repairs and resets failures', () => {
    const { store, dir } = tempStore();
    try {
        const byName = tools(store);
        const create = byName.get('schedule_create');
        const get = byName.get('schedule_get');
        const update = byName.get('schedule_update');
        const list = byName.get('schedule_list');
        assert.ok(create);
        assert.ok(get);
        assert.ok(update);
        assert.ok(list);
        const created = create.execute({
            type: 'code',
            name: 'repair me',
            instruction: 'follow up',
            code: 'module.exports = { check: async () => false };',
            method: 'check',
        }, context);
        const match = /\[(sched_[a-z0-9]+)\]/.exec(contentOf(created));
        assert.ok(match);
        const id = match[1];
        store.update(id, {
            codeTrueStreak: 10,
            codeCooldownUntil: new Date(Date.now() + 10 * 60_000).toISOString(),
            repairPending: true,
            repairRequestedAt: new Date().toISOString(),
        });
        const listed = list.execute({}, context);
        assert.match(contentOf(listed), /"now": "2026-12-19 10:00:00"/);
        assert.doesNotMatch(contentOf(listed), /module\.exports/);
        assert.match(contentOf(get.execute({ id }, context)), /module\.exports/);
        update.execute({
            id,
            code: 'module.exports = { check: async () => true };',
        }, context);
        assert.equal(store.task(id)?.codeFailures, 0);
        assert.equal(store.task(id)?.codeTrueStreak, 0);
        assert.equal(store.task(id)?.codeCooldownUntil, undefined);
        assert.equal(store.task(id)?.repairPending, false);
        assert.match(store.task(id)?.code ?? '', /=> true/);
        const deleted = byName.get('schedule_delete')?.execute({ id }, context);
        assert.match(contentOf(deleted), /Deleted schedule/);
        assert.equal(store.task(id), undefined);
    }
    finally {
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('schedule_update can pause and resume an active once task', () => {
    const { store, dir } = tempStore();
    try {
        const byName = tools(store);
        const task = store.create({
            type: 'once',
            name: 'pause me',
            instruction: 'x',
            nextAt: '2026-12-20T10:00:00.000Z',
        });
        const update = byName.get('schedule_update');
        assert.ok(update);
        update.execute({ id: task.id, status: 'paused' }, context);
        assert.equal(store.task(task.id)?.status, 'paused');
        update.execute({ id: task.id, status: 'active' }, context);
        assert.equal(store.task(task.id)?.status, 'active');
    }
    finally {
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

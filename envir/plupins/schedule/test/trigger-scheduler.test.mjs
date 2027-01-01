import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runCodeTask } from '../code-task-runner.mjs';
import { ScheduleStore } from '../schedule-store.mjs';
import { TriggerScheduler, } from '../trigger-scheduler.mjs';
function tempStore() {
    const dir = mkdtempSync(join(tmpdir(), 'kolorbot-trigger-scheduler-'));
    return { store: new ScheduleStore(join(dir, 'conversation.db')), dir };
}
async function waitFor(predicate, timeoutMs = 2000, label = 'condition') {
    const started = Date.now();
    for (;;) {
        if (await predicate())
            return;
        if (Date.now() - started > timeoutMs)
            throw new Error(`timed out waiting for ${label}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}
test('once task posts a task notice and disappears from active tasks', async () => {
    const { store, dir } = tempStore();
    const deliveries = [];
    const scheduler = new TriggerScheduler({
        store,
        deliver: async (task, about) => {
            deliveries.push({ task: task.id, about });
            return 'sent';
        },
    });
    try {
        const task = store.create({
            type: 'once',
            name: '提醒',
            instruction: '检查周报并回复',
            nextAt: new Date(Date.now() - 1000).toISOString(),
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.status === 'completed', 2000, 'once completion');
        assert.equal(deliveries.length, 1);
        assert.match(deliveries[0]?.about ?? '', /检查周报并回复/);
        assert.match(deliveries[0]?.about ?? '', /单次/);
        assert.equal(store.task(task.id)?.triggerCount, 1);
        assert.equal(store.task(task.id)?.nextAt, undefined);
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('a busy main conversation skips the trigger instead of queueing it', async () => {
    const { store, dir } = tempStore();
    const scheduler = new TriggerScheduler({
        store,
        deliver: async () => 'busy',
    });
    try {
        const once = store.create({
            type: 'once',
            name: 'single busy',
            instruction: 'do not send',
            nextAt: new Date(Date.now() - 1000).toISOString(),
        });
        const chain = store.create({
            type: 'chain',
            name: 'chain busy',
            instruction: 'do not send',
            nextAt: new Date(Date.now() - 1000).toISOString(),
        });
        const frequency = store.create({
            type: 'frequency',
            name: 'frequency busy',
            instruction: 'do not send',
            nextAt: new Date(Date.now() - 1000).toISOString(),
            everyMinutes: 60,
        });
        scheduler.start();
        await waitFor(() => store.task(once.id)?.status === 'completed' &&
            store.task(chain.id)?.status === 'missed' &&
            store.task(frequency.id)?.skipCount === 1, 2000, 'busy skips');
        assert.equal(store.task(once.id)?.triggerCount, 0);
        assert.equal(store.task(once.id)?.skipCount, 1);
        assert.equal(store.task(chain.id)?.triggerCount, 0);
        assert.equal(store.task(chain.id)?.skipCount, 1);
        assert.equal(store.task(frequency.id)?.status, 'active');
        assert.equal(store.task(frequency.id)?.triggerCount, 0);
        assert.ok(store.task(frequency.id)?.nextAt);
        assert.ok(Date.parse(store.task(frequency.id)?.nextAt ?? '') > Date.now());
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('chain waits for the AI to choose the next time', async () => {
    const { store, dir } = tempStore();
    const scheduler = new TriggerScheduler({
        store,
        deliver: async () => 'sent',
    });
    try {
        const task = store.create({
            type: 'chain',
            name: '跟进',
            instruction: '查看进度',
            nextAt: new Date(Date.now() - 1000).toISOString(),
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.status === 'waiting', 2000, 'chain wait');
        assert.equal(store.task(task.id)?.nextAt, undefined);
        assert.equal(store.task(task.id)?.triggerCount, 1);
        assert.match(store.task(task.id)?.waitReason ?? '', /schedule_update/);
        store.update(task.id, {
            status: 'active',
            nextAt: new Date(Date.now() + 60_000).toISOString(),
            waitReason: null,
        });
        scheduler.refresh();
        assert.equal(store.task(task.id)?.status, 'active');
        assert.ok(store.task(task.id)?.nextAt);
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('frequency advances from the scheduled occurrence, not from delivery time', async () => {
    const { store, dir } = tempStore();
    const scheduler = new TriggerScheduler({
        store,
        deliver: async () => 'sent',
    });
    try {
        const start = new Date(Date.now() - 1000);
        const task = store.create({
            type: 'frequency',
            name: '频率',
            instruction: '检查',
            nextAt: start.toISOString(),
            everyMinutes: 3,
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.triggerCount === 1, 2000, 'frequency trigger');
        const next = Date.parse(store.task(task.id)?.nextAt ?? '');
        assert.ok(next > Date.now());
        assert.equal((next - start.getTime()) % (3 * 60_000), 0);
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('code triggers only on true and pauses for repair after consecutive true results', async () => {
    const { store, dir } = tempStore();
    const deliveries = [];
    const scheduler = new TriggerScheduler({
        store,
        deliver: async (_task, about) => {
            deliveries.push(about);
            return 'sent';
        },
        runCode: async () => ({ triggered: true }),
        codeCheckIntervalMs: 40,
        codeTrueStreakLimit: 2,
        codeCooldownMs: 150,
    });
    try {
        const task = store.create({
            type: 'code',
            name: '接口检查',
            instruction: '接口异常时跟进',
            code: 'module.exports = { check: async () => true };',
            method: 'check',
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.triggerCount === 1, 2000, 'code trigger');
        assert.equal(store.task(task.id)?.lastResult, 'true');
        assert.match(deliveries[0] ?? '', /代码条件触发/);
        await waitFor(() => store.task(task.id)?.codeCooldownUntil !== undefined, 2000, 'code cooldown');
        assert.equal(store.task(task.id)?.codeTrueStreak, 0);
        assert.ok((store.task(task.id)?.triggerCount ?? 0) >= 2);
        await waitFor(() => store.task(task.id)?.repairDeliveredAt !== undefined, 2000, 'repair notice');
        assert.ok(deliveries.some((about) => about.includes('连续 2 次返回 true')));
        assert.ok(deliveries.some((about) => about.includes('修复代码')));
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('a false result breaks the consecutive-true streak without a repair cooldown', async () => {
    const { store, dir } = tempStore();
    let calls = 0;
    const scheduler = new TriggerScheduler({
        store,
        deliver: async () => 'sent',
        runCode: async () => {
            calls += 1;
            // true, false, then false forever: the true streak resets and never
            // reaches the repair threshold.
            return { triggered: calls === 1 };
        },
        codeCheckIntervalMs: 40,
        codeTrueStreakLimit: 2,
        codeCooldownMs: 150,
    });
    try {
        const task = store.create({
            type: 'code',
            name: 'reset streak',
            instruction: 'x',
            code: 'module.exports = { check: async () => true };',
            method: 'check',
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.lastResult === 'false', 2000, 'false result');
        assert.equal(store.task(task.id)?.codeTrueStreak, 0);
        assert.ok((store.task(task.id)?.codeFailures ?? 0) >= 1);
        assert.equal(store.task(task.id)?.codeCooldownUntil, undefined);
        await waitFor(() => (store.task(task.id)?.codeFailures ?? 0) >= 2, 2000, 'more false results');
        assert.equal(store.task(task.id)?.codeCooldownUntil, undefined);
        assert.equal(store.task(task.id)?.repairPending, false);
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('code running while main chat is busy does not post a task notice', async () => {
    const { store, dir } = tempStore();
    const deliveries = [];
    const scheduler = new TriggerScheduler({
        store,
        deliver: async () => {
            deliveries.push('busy');
            return 'busy';
        },
        runCode: async () => ({ triggered: true }),
        codeCheckIntervalMs: 40,
    });
    try {
        const task = store.create({
            type: 'code',
            name: 'busy code',
            instruction: 'do not interrupt',
            code: 'module.exports = { check: async () => true };',
            method: 'check',
        });
        scheduler.start();
        await waitFor(() => store.task(task.id)?.lastResult === 'true', 2000, 'code evaluation');
        await waitFor(() => store.task(task.id)?.skipCount === 1, 2000, 'code skip');
        assert.equal(store.task(task.id)?.triggerCount, 0);
        assert.equal(deliveries.length >= 1, true);
    }
    finally {
        scheduler.close();
        store.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});
test('code runner supports exports, async methods, failure and timeout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kolorbot-code-runner-'));
    try {
        const base = {
            taskId: 'sched_test',
            name: 'code test',
            instruction: 'test',
            method: 'check',
            now: new Date(),
            workspace: dir,
        };
        const truthy = await runCodeTask({
            ...base,
            code: 'exports.check = async () => { return true; };',
        });
        assert.equal(truthy.triggered, true);
        assert.equal(truthy.error, undefined);
        const falsy = await runCodeTask({
            ...base,
            code: 'module.exports = { check: () => false };',
        });
        assert.equal(falsy.triggered, false);
        const failed = await runCodeTask({
            ...base,
            code: 'module.exports = { check: () => { throw new Error("boom"); } };',
        });
        assert.equal(failed.triggered, false);
        assert.match(failed.error ?? '', /boom/);
        const missing = await runCodeTask({
            ...base,
            code: 'module.exports = {};',
        });
        assert.equal(missing.triggered, false);
        assert.match(missing.error ?? '', /not exported/);
        const timedOut = await runCodeTask({ ...base, code: 'module.exports = { check: () => new Promise(() => {}) };' }, { timeoutMs: 80 });
        assert.equal(timedOut.triggered, false);
        assert.equal(timedOut.timedOut, true);
    }
    finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
});

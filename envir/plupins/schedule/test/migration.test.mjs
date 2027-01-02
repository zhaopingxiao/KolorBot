import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ScheduleStore } from '../schedule-store.mjs';

test('legacy chats.db scheduled_tasks migrate once into the plugin database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorharness-schedule-migration-'));
  try {
    const legacyPath = join(dir, '.kolorharness', 'chats.db');
    const legacy = new ScheduleStore(legacyPath);
    const task = legacy.create({
      chatId: 'chat_old',
      type: 'once',
      name: '旧任务',
      instruction: '检查迁移',
      nextAt: new Date(Date.now() + 60_000).toISOString(),
    });
    legacy.close();

    const pluginPath = join(dir, '.kolorharness', 'plupins', 'schedule', 'schedules.db');
    const store = new ScheduleStore(pluginPath);
    assert.equal(store.importLegacyFrom(legacyPath), 1);
    assert.equal(store.task(task.id)?.chatId, 'chat_old');
    assert.equal(store.list().length, 1);
    assert.equal(store.importLegacyFrom(legacyPath), 0);

    // The marker keeps deleted tasks from being resurrected on a later start.
    assert.equal(store.delete(task.id), true);
    assert.equal(store.importLegacyFrom(legacyPath), 0);
    assert.equal(store.list().length, 0);
    store.close();
    assert.equal(existsSync(pluginPath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

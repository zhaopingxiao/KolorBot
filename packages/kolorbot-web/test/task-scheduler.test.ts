import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import { ScheduledTaskScheduler } from '../src/task-scheduler.js';

function tempStore(): { store: ConversationStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-task-scheduler-'));
  return { store: new ConversationStore({ path: join(dir, 'conversation.db') }), dir };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('runs only the task whose scheduled time is due', async () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const due = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: new Date(Date.now() - 1000).toISOString(),
      title: 'due now',
    });
    const future = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      title: 'future',
    });
    const ran: string[] = [];
    const scheduler = new ScheduledTaskScheduler({
      store,
      run: async (task) => {
        ran.push(task.id);
        store.updateTopicTask(task.id, { status: 'done', detail: 'verified' });
        return true;
      },
    });
    scheduler.start();
    await wait(80);
    assert.deepEqual(ran, [due.id]);
    assert.equal(store.topicTask(due.id)?.status, 'done');
    assert.equal(store.topicTask(future.id)?.status, 'pending');
    assert.match(scheduler.nextAt() ?? '', /T/);
    scheduler.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a busy run stays pending and is retried instead of marked failed', async () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const task = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: new Date(Date.now() - 1000).toISOString(),
      title: 'retry me',
    });
    let calls = 0;
    const scheduler = new ScheduledTaskScheduler({
      store,
      run: async () => {
        calls += 1;
        return false;
      },
    });
    scheduler.start();
    await wait(80);
    assert.equal(calls, 1);
    assert.equal(store.topicTask(task.id)?.status, 'pending');
    scheduler.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('marks a scheduled task blocked when the agent does not write a result', async () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const task = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: new Date(Date.now() - 1000).toISOString(),
      title: 'no result',
    });
    const scheduler = new ScheduledTaskScheduler({
      store,
      run: async () => true,
    });
    scheduler.start();
    await wait(80);
    assert.equal(store.topicTask(task.id)?.status, 'blocked');
    assert.match(store.topicTask(task.id)?.detail ?? '', /没有回写结果/);
    scheduler.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('hasDueTask sees overdue and near-future tasks', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const task = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: new Date(Date.now() + 30_000).toISOString(),
      title: 'soon',
    });
    const scheduler = new ScheduledTaskScheduler({ store, run: async () => true });
    assert.equal(scheduler.hasDueTask(0), false);
    assert.equal(scheduler.hasDueTask(60_000), true);
    store.deleteTopicTask(task.id);
    scheduler.refresh();
    assert.equal(scheduler.hasDueTask(60_000), false);
    scheduler.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

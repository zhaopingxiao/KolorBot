import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import {
  createHeartbeatTaskTools,
  formatConversationDelta,
  formatTopicTasks,
} from '../src/heartbeat-tasks.js';

function tempStore(): { store: ConversationStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-heartbeat-tasks-'));
  return { store: new ConversationStore({ path: join(dir, 'conversation.db') }), dir };
}

async function run(
  tools: ReturnType<typeof createHeartbeatTaskTools>,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const tool = tools.find((entry) => entry.name === name);
  assert.ok(tool !== undefined, `missing tool ${name}`);
  const result = (await tool.execute(args, {} as never)) as
    | string
    | { content: string; isError?: boolean };
  const content = typeof result === 'string' ? result : result.content;
  assert.equal(typeof result === 'string' ? undefined : result.isError, undefined, content);
  return content;
}

test('heartbeat task tools add, order, dedupe and complete tasks', async () => {
  const { store, dir } = tempStore();
  try {
    store.ensureTopic('Bilibili', 'bilibili-mcp');
    store.ensureTopic('Workspace', 'workspace-environment');
    const tools = createHeartbeatTaskTools(store);

    const first = await run(tools, 'heartbeat_task_add', {
      topic: 'Bilibili',
      title: '检查评论点赞',
      detail: '过 30 分钟回读',
      source_message_id: 'msg_1',
    });
    assert.match(first, /task_[a-f0-9]{12}/);
    await run(tools, 'heartbeat_task_add', {
      topic: 'workspace-environment',
      title: '清理临时目录',
    });
    const list = await run(tools, 'heartbeat_tasks', {});
    assert.match(list, /1\. \[task_/);
    assert.match(list, /Bilibili \(bilibili-mcp\)/);
    assert.match(list, /2\. \[task_/);
    assert.ok(list.indexOf('检查评论点赞') < list.indexOf('清理临时目录'));

    const duplicate = await run(tools, 'heartbeat_task_add', {
      topic: 'bilibili-mcp',
      title: '检查评论点赞',
    });
    assert.match(duplicate, /already exists/);

    const id = /\[(task_[a-f0-9]{12})\]/.exec(first)?.[1] as string;
    await run(tools, 'heartbeat_task_update', {
      id,
      status: 'done',
      detail: '已回读，点赞 +3',
    });
    const after = await run(tools, 'heartbeat_tasks', {});
    assert.doesNotMatch(after, /检查评论点赞/);
    const withDone = await run(tools, 'heartbeat_tasks', { include_done: true });
    assert.match(withDone, /done/);
    assert.match(withDone, /点赞 \+3/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('formatTopicTasks shows blocked tasks separately', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const task = store.addTopicTask({ topicSlug: topic.slug, title: '等待用户确认' });
    store.updateTopicTask(task.id, { status: 'blocked', detail: '需要用户选择 A/B' });
    const text = formatTopicTasks(store);
    assert.match(text, /Blocked/);
    assert.match(text, /需要用户选择 A\/B/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('heartbeat_task_schedule creates a one-time scheduled task', async () => {
  const { store, dir } = tempStore();
  try {
    store.ensureTopic('Bilibili', 'bilibili-mcp');
    const tools = createHeartbeatTaskTools(store);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(
      tomorrow.getDate(),
    ).padStart(2, '0')}`;
    const text = await run(tools, 'heartbeat_task_schedule', {
      topic: 'Bilibili',
      title: '定时检查评论',
      detail: '只检查这一条',
      date,
      time: '09:30',
    });
    assert.match(text, /Scheduled \[task_/);
    const tasks = store.listTopicTasks({ kind: 'scheduled' });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]?.status, 'pending');
    assert.equal(tasks[0]?.title, '定时检查评论');
    const due = new Date(tasks[0]?.dueAt as string);
    assert.equal(due.getFullYear(), tomorrow.getFullYear());
    assert.equal(due.getMonth(), tomorrow.getMonth());
    assert.equal(due.getDate(), tomorrow.getDate());
    assert.equal(due.getHours(), 9);
    assert.equal(due.getMinutes(), 30);
    assert.match(formatTopicTasks(store), /Scheduled tasks/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('formatConversationDelta keeps topics and strips injected system blocks', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const segment = store.startSegment(topic.slug);
    const [message] = store.appendMessages(segment.id, [
      { role: 'user', content: '<system-memory>\nold\n</system-memory>\n\n继续跟进评论' },
    ]);
    assert.ok(message !== undefined);
    const text = formatConversationDelta([message], store.listTopics());
    assert.match(text, /Bilibili \/ bilibili-mcp/);
    assert.match(text, /继续跟进评论/);
    assert.doesNotMatch(text, /system-memory/);
    assert.match(text, new RegExp(message.id));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import {
  createProjectTools,
  dueFollowupProjects,
  formatTopicProjectsForMemory,
} from '../src/topic-projects.js';

function tempStore(): { store: ConversationStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-projects-'));
  return { store: new ConversationStore({ path: join(dir, 'conversation.db') }), dir };
}

async function run(
  tools: ReturnType<typeof createProjectTools>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: string; isError?: boolean }> {
  const tool = tools.find((entry) => entry.name === name);
  assert.ok(tool !== undefined, `missing tool ${name}`);
  const result = await tool.execute(args, {} as never);
  return typeof result === 'string' ? { content: result } : result;
}

test('creates follow-up, fixed and scheduled projects', async () => {
  const { store, dir } = tempStore();
  try {
    store.ensureTopic('Bilibili', 'bilibili-mcp');
    const tools = createProjectTools(store, {
      canAdd: () => true,
      canSchedule: true,
    });
    const followAt = new Date(Date.now() + 60 * 60 * 1000);
    const followStamp = `${followAt.getFullYear()}-${String(followAt.getMonth() + 1).padStart(2, '0')}-${String(
      followAt.getDate(),
    ).padStart(2, '0')} ${String(followAt.getHours()).padStart(2, '0')}:${String(
      followAt.getMinutes(),
    ).padStart(2, '0')}`;
    const follow = await run(tools, 'project_add', {
      topic: 'Bilibili',
      kind: 'followup',
      name: '检查评论',
      content: '回读点赞变化',
      follow_up_at: followStamp,
    });
    assert.equal(follow.isError, undefined, follow.content);
    const fixed = await run(tools, 'project_add', {
      topic: 'Bilibili',
      kind: 'fixed',
      name: '账号定位',
      content: '技术向账号',
    });
    assert.equal(fixed.isError, undefined, fixed.content);

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const date = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(
      tomorrow.getDate(),
    ).padStart(2, '0')}`;
    const scheduled = await run(tools, 'project_schedule', {
      topic: 'Bilibili',
      name: '定时检查',
      content: '只看这条',
      date,
      time: '09:30',
    });
    assert.equal(scheduled.isError, undefined, scheduled.content);

    const all = store.listTopicTasks({ includeDone: true });
    assert.equal(all.length, 3);
    assert.equal(all.find((project) => project.title === '检查评论')?.kind, 'followup');
    assert.equal(all.find((project) => project.title === '账号定位')?.kind, 'fixed');
    assert.equal(all.find((project) => project.title === '定时检查')?.kind, 'scheduled');
    assert.match(formatTopicProjectsForMemory(store, 'bilibili-mcp'), /检查评论/);
    assert.match(formatTopicProjectsForMemory(store, 'bilibili-mcp'), /固定项目/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('project_add is blocked outside a memory turn; due follow-ups are ordered', async () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const tools = createProjectTools(store, { canAdd: () => false });
    const denied = await run(tools, 'project_add', {
      topic: 'Bilibili',
      kind: 'fixed',
      name: 'x',
      content: 'y',
    });
    assert.equal(denied.isError, true);

    const due = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'followup',
      title: 'due',
      detail: 'now',
      followUpAt: new Date(Date.now() - 1000).toISOString(),
    });
    const later = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'followup',
      title: 'later',
      detail: 'later',
      followUpAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    assert.deepEqual(
      dueFollowupProjects(store).map((project) => project.id),
      [due.id],
    );
    assert.equal(store.topicTask(later.id)?.kind, 'followup');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

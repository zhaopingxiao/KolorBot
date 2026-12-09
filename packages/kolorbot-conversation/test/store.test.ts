import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore, resolveKolorHome } from '../src/index.js';

function tempStore(): { store: ConversationStore; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-conversation-'));
  return { store: new ConversationStore({ path: join(dir, 'conversation.db') }), dir };
}

test('defaults the data home to ~/.kolorbot and keeps KOLOR_HOME override', () => {
  assert.equal(resolveKolorHome({}), join(homedir(), '.kolorbot'));
  assert.equal(resolveKolorHome({ KOLOR_HOME: 'D:\\custom' }), 'D:\\custom');
});

test('creates and reuses topics, and starts a new segment per visit', () => {
  const { store, dir } = tempStore();
  try {
    const remotion = store.ensureTopic('工作区 Remotion 环境', 'remotion');
    assert.equal(remotion.slug, 'remotion');
    assert.equal(store.ensureTopic('工作区 Remotion 环境').slug, 'remotion');
    assert.equal(store.listTopics().length, 1);

    const first = store.startSegment(remotion.slug, 'persona-1');
    assert.equal(store.currentSegment()?.id, first.id);
    const second = store.startSegment(remotion.slug, 'persona-1');
    assert.notEqual(second.id, first.id);
    assert.equal(store.segment(first.id)?.endedAt === null, false);
    assert.equal(store.listSegments().length, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('stores segment messages, keeps the last user/assistant texts and survives reopen', () => {
  const { store, dir } = tempStore();
  const topic = store.ensureTopic('Deepseek Workspace', 'deepseek-workspace');
  const segment = store.startSegment(topic.slug);

  store.appendMessages(segment.id, [
    { role: 'user', content: '第一条' },
    { role: 'assistant', content: '回复一', toolCalls: [] },
    { role: 'tool', toolCallId: 'call_1', name: 'read_file', content: 'file body', isError: false },
  ]);
  assert.equal(store.segmentMessages(segment.id).length, 3);
  assert.deepEqual(store.lastTextMessages(segment.id, 10), [
    { role: 'user', content: '第一条' },
    { role: 'assistant', content: '回复一' },
  ]);
  const view = store.view();
  assert.equal(view.messages.length, 3);
  assert.equal(view.segments[0]?.topicSlug, 'deepseek-workspace');
  store.close();

  const reopened = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    assert.equal(reopened.messageCount(), 3);
    assert.equal(reopened.segmentMessages(segment.id).length, 3);
  } finally {
    reopened.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('rejects unknown topics and derives a fallback slug', () => {
  const { store, dir } = tempStore();
  try {
    assert.throws(() => store.startSegment('missing'), /unknown topic/);
    const topic = store.ensureTopic('中文话题');
    assert.match(topic.slug, /^topic-/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('last-message texts drop injected system envelopes', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Remotion', 'remotion');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: '<system-skills>\nskill\n</system-skills>\n\n真实问题' },
      { role: 'assistant', content: '<system-last-message>\nuser: old\n</system-last-message>\n\n回答', toolCalls: [] },
    ]);
    assert.deepEqual(store.lastTextMessages(segment.id, 10), [
      { role: 'user', content: '真实问题' },
      { role: 'assistant', content: '回答' },
    ]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('messagesSince returns only the incremental conversation window', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Heartbeat', 'heartbeat');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: '第一条' },
      { role: 'assistant', content: '回复一', toolCalls: [] },
    ]);
    const cutoff = store.listMessages()[0]?.createdAt as string;
    store.appendMessages(segment.id, [{ role: 'user', content: '第二条' }]);
    const delta = store.messagesSince(cutoff);
    assert.equal(delta.length, 2);
    assert.equal(delta[0]?.message.content, '回复一');
    assert.equal(delta[1]?.message.content, '第二条');
    assert.equal(store.messagesSince('not-a-date').length, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('stores ordered follow-up tasks per topic and persists their status', () => {
  const { store, dir } = tempStore();
  const firstTopic = store.ensureTopic('Bilibili', 'bilibili-mcp');
  const secondTopic = store.ensureTopic('Workspace', 'workspace-environment');
  const first = store.addTopicTask({
    topicSlug: firstTopic.slug,
    kind: 'followup',
    followUpAt: '2026-12-08T01:00:00.000Z',
    title: '检查评论点赞',
    detail: '过 30 分钟回读一次',
    sourceMessageId: 'msg_1',
  });
  const second = store.addTopicTask({
    topicSlug: secondTopic.slug,
    kind: 'fixed',
    title: '清理临时目录',
  });
  assert.deepEqual(
    store.listTopicTasks().map((task) => task.id),
    [first.id, second.id],
  );
  assert.equal(first.position, 1);
  assert.equal(second.position, 2);
  assert.equal(first.sourceMessageId, 'msg_1');
  assert.equal(store.listTopicTasks({ topicSlug: firstTopic.slug }).length, 1);

  const updated = store.updateTopicTask(first.id, {
    status: 'done',
    detail: '已回读，点赞 +3',
  });
  assert.equal(updated?.status, 'done');
  assert.equal(updated?.detail, '已回读，点赞 +3');
  assert.deepEqual(
    store.listTopicTasks().map((task) => task.id),
    [second.id],
  );
  assert.equal(store.listTopicTasks({ includeDone: true }).length, 2);
  assert.throws(
    () => store.addTopicTask({ topicSlug: 'missing', title: 'x' }),
    /unknown topic/,
  );
  store.close();

  const reopened = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const persisted = reopened.topicTask(first.id);
    assert.equal(persisted?.status, 'done');
    assert.equal(persisted?.topicSlug, 'bilibili-mcp');
    assert.equal(reopened.listTopicTasks().length, 1);
  } finally {
    reopened.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('stores scheduled tasks separately and deletes them', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Bilibili', 'bilibili-mcp');
    const followup = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'followup',
      followUpAt: '2026-12-07T01:30:00.000Z',
      title: '等评论',
    });
    const scheduled = store.addTopicTask({
      topicSlug: topic.slug,
      kind: 'scheduled',
      dueAt: '2026-12-07T01:30:00.000Z',
      title: '九点半检查',
      detail: '只看这条',
    });
    assert.equal(followup.kind, 'followup');
    assert.equal(followup.dueAt, undefined);
    assert.equal(scheduled.kind, 'scheduled');
    assert.equal(scheduled.dueAt, '2026-12-07T01:30:00.000Z');
    assert.deepEqual(
      store.listTopicTasks({ kind: 'scheduled' }).map((task) => task.id),
      [scheduled.id],
    );
    assert.equal(store.deleteTopicTask(scheduled.id), true);
    assert.equal(store.deleteTopicTask(scheduled.id), false);
    assert.equal(store.topicTask(scheduled.id), undefined);
    assert.equal(store.listTopicTasks({ includeDone: true }).length, 1);
    assert.throws(
      () => store.addTopicTask({ topicSlug: topic.slug, kind: 'scheduled', title: '缺时间' }),
      /dueAt/,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('stores and searches round summaries', () => {
  const { store, dir } = tempStore();
  try {
    store.upsertRoundSummary({ roundIndex: 1, dayKey: '2026-12-08', summary: '制作了自我介绍视频' });
    store.upsertRoundSummary({ roundIndex: 2, dayKey: '2026-12-08', summary: '检查了 Remotion 依赖' });
    assert.equal(store.listRoundSummaries().length, 2);
    assert.equal(store.searchRoundSummaries('自我介绍')[0]?.roundIndex, 1);
    assert.equal(store.searchRoundSummaries('remotion')[0]?.roundIndex, 2);
    assert.deepEqual(store.searchRoundSummaries('没有'), []);
    store.markRoundCompressed(1);
    assert.equal(store.roundSummary(1)?.compressedAt === undefined, false);
    store.clearRoundSummaries();
    assert.deepEqual(store.listRoundSummaries(), []);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('clear keeps only the latest summaries and removes full messages', () => {
  const { store, dir } = tempStore();
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    for (let index = 1; index <= 25; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `round ${index}` },
        { role: 'assistant', content: `answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-08',
        summary: `summary ${index}`,
      });
    }
    const result = store.clearFullRoundsKeepSummaries(20);
    assert.deepEqual(result, { kept: 20, removed: 5, baseRound: 25 });
    assert.equal(store.listMessages().length, 0);
    const summaries = store.listRoundSummaries();
    assert.equal(summaries.length, 20);
    assert.equal(summaries[0]?.roundIndex, 6);
    assert.equal(summaries.at(-1)?.roundIndex, 25);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('stores notifications newest first and clears them', () => {
  const { store, dir } = tempStore();
  try {
    const first = store.addNotification({
      title: '心跳完成',
      content: '**3** 个项目已跟进',
      source: 'heartbeat',
    });
    const second = store.addNotification({
      content: '- 定时早报已发送',
      source: 'scheduled',
    });
    assert.equal(store.listNotifications().length, 2);
    assert.equal(store.listNotifications()[0]?.id, second.id);
    assert.equal(store.listNotifications()[1]?.source, 'heartbeat');
    assert.equal(store.deleteNotification(first.id), true);
    assert.equal(store.deleteNotification(first.id), false);
    assert.equal(store.listNotifications().length, 1);
    assert.throws(() => store.addNotification({ content: '   ' }), /content/);
    assert.equal(store.clearNotifications(), 1);
    assert.deepEqual(store.listNotifications(), []);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

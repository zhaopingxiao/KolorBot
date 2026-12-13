import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import { createRoundReaderTool, createSearchTool } from '../src/search-tool.js';

test('search-do finds summaries by substring', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-search-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    store.upsertRoundSummary({
      roundIndex: 1,
      dayKey: '2026-12-08',
      summary: '制作了自我介绍视频，成品在 out/introduceself.mp4。',
    });
    const tool = createSearchTool(store)[0];
    assert.ok(tool !== undefined);
    const found = await tool.execute({ query: '自我介绍' }, {} as never);
    assert.match(typeof found === 'string' ? found : found.content, /introduceself/);
    const missing = await tool.execute({ query: '不存在' }, {} as never);
    assert.match(typeof missing === 'string' ? missing : missing.content, /没有找到/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('search-do filters summaries by day and created-at range', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-search-range-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    store.upsertRoundSummary({
      roundIndex: 1,
      dayKey: '2026-12-12',
      summary: '昨天做完了报告。',
    });
    const midpoint = new Date();
    await new Promise((resolve) => setTimeout(resolve, 20));
    store.upsertRoundSummary({
      roundIndex: 2,
      dayKey: '2026-12-13',
      summary: '今天整理了数据。',
    });
    const tool = createSearchTool(store)[0];
    assert.ok(tool !== undefined);

    const byDay = await tool.execute({ day: '2026-12-12' }, {} as never);
    const dayText = typeof byDay === 'string' ? byDay : byDay.content;
    assert.match(dayText, /昨天做完了报告/);
    assert.doesNotMatch(dayText, /今天整理了数据/);

    const byRange = await tool.execute(
      { since: midpoint.toISOString() },
      {} as never,
    );
    const rangeText = typeof byRange === 'string' ? byRange : byRange.content;
    assert.doesNotMatch(rangeText, /昨天做完了报告/);
    assert.match(rangeText, /今天整理了数据/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('read-round returns the full user, assistant and tool dialogue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-read-round-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: '检查文件' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'bash', arguments: '{"command":"ls"}' }],
      },
      { role: 'tool', toolCallId: 'call_1', name: 'bash', content: 'a.txt', isError: false },
      { role: 'assistant', content: '看到一个文件', toolCalls: [] },
    ]);
    const tool = createRoundReaderTool(store)[0];
    assert.ok(tool !== undefined);
    const result = await tool.execute({ round_index: 1 }, {} as never);
    const text = typeof result === 'string' ? result : result.content;
    assert.match(text, /### 用户[\s\S]*检查文件/);
    assert.match(text, /工具调用：bash/);
    assert.match(text, /a\.txt/);
    assert.match(text, /看到一个文件/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
test('read-round reads a round hidden by a wake boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-hidden-round-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: '隐藏的旧问题' },
      { role: 'assistant', content: '隐藏的旧回答', toolCalls: [] },
    ]);
    store.upsertRoundSummary({
      roundIndex: 1,
      dayKey: '2026-12-12',
      summary: '隐藏的旧概括',
    });
    store.setMeta('visibleFromRound', '2');
    const tool = createRoundReaderTool(store)[0];
    assert.ok(tool !== undefined);
    const result = await tool.execute({ round_index: 1 }, {} as never);
    const text = typeof result === 'string' ? result : result.content;
    assert.match(text, /隐藏的旧问题/);
    assert.match(text, /隐藏的旧回答/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('read-round reads an archived round after /clear', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-archived-round-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: '归档前问题' },
      { role: 'assistant', content: '归档前回答', toolCalls: [] },
    ]);
    store.upsertRoundSummary({ roundIndex: 1, dayKey: '2026-12-10', summary: '归档概括' });
    store.archiveRound(1, [
      { role: 'user', content: '归档前问题' },
      { role: 'assistant', content: '归档前回答', toolCalls: [] },
    ]);
    store.clearFullRoundsKeepSummaries(20);
    const tool = createRoundReaderTool(store)[0];
    assert.ok(tool !== undefined);
    const result = await tool.execute({ round_index: 1 }, {} as never);
    const text = typeof result === 'string' ? result : result.content;
    assert.match(text, /归档前问题/);
    assert.match(text, /归档前回答/);
    assert.match(text, /归档内容/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
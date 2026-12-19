import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { ConversationStore } from 'kolorbot-conversation';
import { buildLongContext, buildPersonaContext, buildRoundSummaryPrompt, compressOldRounds, localDayKey, splitRounds, trimSummariesIfNeeded, visibleMessages, visibleStartRound } from '../src/long-context.js';

test('keeps the persona and last ten rounds with compressed summaries on top', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-context-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    for (let index = 1; index <= 11; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `request ${index}` },
        { role: 'assistant', content: `answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: localDayKey(new Date()),
        summary: `summary ${index}`,
      });
    }
    assert.deepEqual(compressOldRounds(store), [1]);
    const context = buildLongContext(store, 'AI persona');
    assert.equal(context[0]?.role, 'user');
    assert.match(String(context[0]?.content), /AI persona/);
    assert.match(String(context[0]?.content), /summary 1/);
    assert.equal(splitRounds(store.listMessages()).length, 11);
    const text = context.map((message) => String(message.content)).join('\n');
    const lines = text.split('\n');
    assert.equal(lines.includes('request 1'), false);
    assert.equal(lines.includes('request 2'), true);
    assert.equal(lines.includes('request 11'), true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('does not switch context by calendar day: it keeps only the last ten rounds regardless of date', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-day-'));
  const path = join(dir, 'conversation.db');
  const store = new ConversationStore({ path });
  try {
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayKey = localDayKey(yesterday);
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    for (let index = 1; index <= 15; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `old request ${index}` },
        { role: 'assistant', content: `old answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: yesterdayKey,
        summary: `old summary ${index}`,
      });
      store.markRoundCompressed(index);
    }
    const db = new DatabaseSync(path);
    try {
      db.prepare('UPDATE messages SET created_at = ?').run(yesterday.toISOString());
    } finally {
      db.close();
    }
    const context = buildLongContext(store, 'AI persona', now);
    const lines = context.map((message) => String(message.content)).join('\n').split('\n');
    assert.equal(lines.includes('old request 5'), false);
    assert.equal(lines.includes('old request 6'), true);
    assert.equal(lines.includes('old request 15'), true);
    assert.match(context[0]?.content as string, /old summary 1/);
    assert.match(context[0]?.content as string, /old summary 15/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('after /clear the context contains only the latest twenty summaries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-clear-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    for (let index = 1; index <= 25; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `visible ${index}` },
        { role: 'assistant', content: `answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-08',
        summary: `kept summary ${index}`,
      });
    }
    store.clearFullRoundsKeepSummaries(20);
    const context = buildLongContext(store, 'AI persona');
    assert.equal(context.length, 1);
    assert.equal(context[0]?.role, 'user');
    const text = String(context[0]?.content);
    assert.match(text, /kept summary 6/);
    assert.match(text, /kept summary 25/);
    assert.equal(text.includes('kept summary 5'), false);
    assert.equal(text.includes('visible 1'), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
test('trims summaries to twenty when there are more than seventy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-trim-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    for (let index = 1; index <= 71; index += 1) {
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-10',
        summary: 'x'.repeat(100),
      });
    }
    assert.equal(trimSummariesIfNeeded(store, 70, 20), true);
    const summaries = store.listRoundSummaries();
    assert.equal(summaries.length, 20);
    assert.equal(summaries[0]?.roundIndex, 52);
    assert.equal(summaries.at(-1)?.roundIndex, 71);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a wake boundary replaces the boundary round with a permanent first summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-boundary-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    for (let index = 1; index <= 3; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `request ${index}` },
        { role: 'assistant', content: `answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-12',
        summary: `summary ${index}`,
      });
    }
    store.setMeta('visibleFromRound', '2');

    assert.equal(visibleStartRound(store), 2);
    assert.deepEqual(
      visibleMessages(store).map((message) => message.message.content),
      ['request 2', 'answer 2', 'request 3', 'answer 3'],
    );

    const context = buildLongContext(store, 'AI persona');
    const text = context.map((message) => String(message.content)).join('\n');
    assert.match(text, /AI persona/);
    assert.match(text, /边界回顾 · 第 2 轮/);
    assert.match(text, /answer 2/);
    assert.match(text, /request 3/);
    assert.match(text, /answer 3/);
    assert.equal(text.includes('request 2'), false);
    assert.equal(text.includes('request 1'), false);
    assert.equal(text.includes('summary 1'), false);
    assert.equal(text.includes('summary 3'), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('after ten full rounds the second item is evicted and replaced by its summary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-boundary-window-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Conversation', 'conversation');
    const segment = store.startSegment(topic.slug);
    store.appendMessages(segment.id, [
      { role: 'user', content: 'wake notice' },
      { role: 'assistant', content: '边界回顾：昨天做完了报告。', toolCalls: [] },
    ]);
    store.upsertRoundSummary({
      roundIndex: 1,
      dayKey: '2026-12-12',
      summary: 'summary 1',
    });
    for (let index = 2; index <= 12; index += 1) {
      store.appendMessages(segment.id, [
        { role: 'user', content: `request ${index}` },
        { role: 'assistant', content: `answer ${index}`, toolCalls: [] },
      ]);
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-13',
        summary: `summary ${index}`,
      });
    }
    store.setMeta('visibleFromRound', '1');

    const context = buildLongContext(store, 'AI persona');
    const text = context.map((message) => String(message.content)).join('\n');
    assert.match(text, /边界回顾：昨天做完了报告/);
    assert.match(text, /summary 2/);
    assert.equal(text.includes('request 2'), false);
    assert.equal(text.includes('answer 2'), false);
    assert.equal(text.includes('summary 3'), false);
    assert.match(text, /request 3/);
    assert.match(text, /request 12/);
    assert.equal(text.includes('wake notice'), false);
    assert.equal(text.includes('summary 1'), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('persona context contains no summaries or rounds', () => {
  const context = buildPersonaContext('AI persona');
  assert.equal(context.length, 1);
  const text = String(context[0]?.content);
  assert.match(text, /AI persona/);
  assert.equal(text.includes('summary'), false);
  assert.equal(text.includes('request'), false);
});

test('round summary prompt marks notices as system-originated, not user', () => {
  const prompt = buildRoundSummaryPrompt(7, [
    {
      role: 'user',
      content: JSON.stringify({
        type: 'notice',
        name: 'wake',
        about: 'You have just woken up.',
      }),
    },
    { role: 'assistant', content: '我回顾了这段时间。', toolCalls: [] },
  ]);
  assert.match(prompt, /系统通知（由系统发出，不是用户）\[wake\]/);
  assert.doesNotMatch(prompt, /用户：\{"type":"notice"/);
  assert.match(prompt, /不能写成“用户要求”/);
});

test('keeps the user category when a summary survives /clear', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-summary-category-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    for (let index = 1; index <= 3; index += 1) {
      store.upsertRoundSummary({
        roundIndex: index,
        dayKey: '2026-12-12',
        summary: `summary ${index}`,
        userCategory: index === 2 ? 'time' : 'user',
      });
    }
    assert.equal(store.roundSummary(2)?.userCategory, 'time');
    store.setMeta('visibleFromRound', '2');
    store.clearFullRoundsKeepSummaries(2);
    assert.equal(store.roundSummary(2)?.userCategory, 'time');
    assert.equal(store.listRoundSummaries().length, 2);
    assert.equal(visibleStartRound(store), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('clips an oversized persona in the active long-context path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-persona-cap-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const huge = 'x'.repeat(1024 * 1024 + 10);
    const context = buildLongContext(store, huge);
    assert.equal(context.length, 1);
    const text = String(context[0]?.content);
    assert.match(text, /AI\.md truncated at 1 MiB/);
    assert.equal(text.includes(huge), false);
    assert.ok(Buffer.byteLength(text, 'utf8') < 1024 * 1024 + 1024);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('places the skill envelope first in the same user message as memory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-long-skills-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const skillBlock = '<system-skills>\npdf - PDF tools\n</system-skills>';
    const context = buildLongContext(store, 'AI persona', new Date(), skillBlock);
    assert.equal(context.length, 1);
    const text = String(context[0]?.content);
    assert.match(text, /^<system-skills>/);
    assert.match(text, /AI persona/);
    assert.ok(text.includes(skillBlock));
    assert.ok(text.indexOf('</system-skills>') < text.indexOf('<system-memory>'));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

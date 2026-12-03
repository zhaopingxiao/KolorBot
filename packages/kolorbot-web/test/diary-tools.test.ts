import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import { createDiaryTools } from '../src/diary-tools.js';

async function run(
  tools: ReturnType<typeof createDiaryTools>,
  name: string,
  input: Record<string, unknown>,
): Promise<{ content: string; isError?: boolean }> {
  const found = tools.find((entry) => entry.name === name);
  assert.ok(found, `missing ${name}`);
  const result = await found.execute(input, {} as never);
  return typeof result === 'string' ? { content: result } : result;
}

test('memory tools use flat topic files and segment files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-diary-tools-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  const at = new Date(2026, 10, 14, 19, 21);
  try {
    const topic = store.ensureTopic('Remotion', 'remotion');
    const greeting = store.ensureTopic('Greeting', 'greeting');
    store.startSegment(topic.slug);
    const tools = createDiaryTools({
      store,
      workspace: dir,
      currentTopicSlug: () => 'remotion',
      writeAt: () => at,
      now: () => at,
    });

    const list = await run(tools, 'get-topic-list', {});
    assert.match(list.content, /remotion — Remotion \(current\)/);
    assert.match(list.content, /greeting — Greeting/);

    const empty = await run(tools, 'get-day-do', {});
    assert.match(empty.content, /No segment memory files/);

    const topicWritten = await run(tools, 'write_topic', {
      content: '- 项目路径：workspace/remotion-project',
    });
    assert.match(topicWritten.content, /memory[\\/]remotion\.md/);
    const mainRaw = readFileSync(join(dir, 'memory', 'remotion.md'), 'utf8');
    assert.match(mainRaw, /^# Remotion/);
    assert.match(mainRaw, /remotion-project/);

    const note = await run(tools, 'write_topic_note', {
      content: '- 记忆直接内容\n- 无标题',
      topics: [
        { slug: 'remotion', main: '# Remotion\n\n- 更新后的关键记忆' },
        { slug: greeting.slug, main: '# Greeting\n\n- 同时涉及的问候' },
      ],
    });
    assert.equal(note.isError, undefined);
    assert.match(note.content, /memory[\\/]segment[\\/]2026-11-14-19-21\.md/);
    const segmentRaw = readFileSync(
      join(dir, 'memory', 'segment', '2026-11-14-19-21.md'),
      'utf8',
    );
    assert.match(segmentRaw, /记忆直接内容/);
    assert.equal(segmentRaw.includes('### 19:21'), false);
    assert.match(readFileSync(join(dir, 'memory', 'remotion.md'), 'utf8'), /更新后的关键记忆/);
    assert.match(readFileSync(join(dir, 'memory', 'greeting.md'), 'utf8'), /同时涉及的问候/);

    const segment = store.currentSegment();
    assert.deepEqual(segment?.topics, ['remotion', 'greeting']);
    assert.equal(segment?.memoryFile, '2026-11-14-19-21.md');

    const topicDo = await run(tools, 'get-topic-do', { slug: 'greeting' });
    assert.match(topicDo.content, /## Topic: Greeting \(greeting\)/);
    assert.match(topicDo.content, /同时涉及的问候/);
    assert.match(topicDo.content, /记忆直接内容/);

    const day = await run(tools, 'get-day-do', { date: '2026-11-14' });
    assert.match(day.content, /--------remotion-19-21--------/);
    assert.match(day.content, /记忆直接内容/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('get-day-do reads segment files in time order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-diary-tools-today-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Remotion', 'remotion');
    const greeting = store.ensureTopic('Greeting', 'greeting');
    const first = store.startSegment(topic.slug);
    const second = store.startSegment(greeting.slug);
    mkdirSync(join(dir, 'memory', 'segment'), { recursive: true });
    writeFileSync(
      join(dir, 'memory', 'segment', '2026-11-14-08-00.md'),
      '早上完成了问候。\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'memory', 'segment', '2026-11-14-19-21.md'),
      '晚上继续 remotion。\n',
      'utf8',
    );
    store.setSegmentTopics(first.id, [topic.slug]);
    store.setSegmentTopics(second.id, [greeting.slug]);
    store.setSegmentMemoryFile(first.id, '2026-11-14-08-00.md');
    store.setSegmentMemoryFile(second.id, '2026-11-14-19-21.md');
    const tools = createDiaryTools({
      store,
      workspace: dir,
      currentTopicSlug: () => 'remotion',
    });
    const result = await run(tools, 'get-day-do', { date: '2026-11-14' });
    assert.equal(result.isError, undefined);
    assert.ok(
      result.content.indexOf('--------remotion-08-00--------') <
        result.content.indexOf('--------greeting-19-21--------'),
    );
    assert.match(result.content, /早上完成了问候/);
    assert.match(result.content, /晚上继续 remotion/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('memory writes are blocked outside a memory turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-diary-tools-guard-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const topic = store.ensureTopic('Remotion', 'remotion');
    store.startSegment(topic.slug);
    const tools = createDiaryTools({
      store,
      workspace: dir,
      currentTopicSlug: () => 'remotion',
      writeEnabled: () => false,
    });
    const note = await run(tools, 'write_topic_note', {
      content: '不应写入',
      topics: [{ slug: 'remotion', main: '不应写入' }],
    });
    assert.equal(note.isError, true);
    assert.match(note.content, /only available during a memory turn/);
    const topicWrite = await run(tools, 'write_topic', { content: '不应写入' });
    assert.equal(topicWrite.isError, true);
    assert.match(topicWrite.content, /only available during a memory turn/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

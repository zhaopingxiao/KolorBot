import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import { createSearchTool } from '../src/search-tool.js';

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

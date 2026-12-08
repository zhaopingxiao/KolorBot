import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ConversationStore } from 'kolorbot-conversation';
import { createNotificationTools } from '../src/notification-tools.js';

test('send_notification writes markdown with the pool source', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kolorbot-notifications-'));
  const store = new ConversationStore({ path: join(dir, 'conversation.db') });
  try {
    const tool = createNotificationTools(store, { source: 'heartbeat' })[0];
    assert.ok(tool !== undefined);
    const result = await tool.execute(
      { title: '心跳完成', content: '## 结果\n\n- 已跟进 2 个项目' },
      {} as never,
    );
    assert.match(typeof result === 'string' ? result : result.content, /Notification sent/);
    const [notice] = store.listNotifications();
    assert.equal(notice?.source, 'heartbeat');
    assert.match(notice?.content ?? '', /## 结果/);
    assert.equal(notice?.title, '心跳完成');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

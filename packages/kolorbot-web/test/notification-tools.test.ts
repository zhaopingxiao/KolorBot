import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createNotificationTools,
  type NotificationWriter,
} from '../src/notification-tools.js';

test('send_notification writes markdown with the pool source and chat id', async () => {
  const notices: Array<{
    id: string;
    title?: string;
    content: string;
    source: string;
    chatId?: string;
  }> = [];
  const store: NotificationWriter = {
    addNotification(input) {
      const notice = { id: 'notice_test', ...input };
      notices.push(notice);
      return notice;
    },
  };
  const tool = createNotificationTools(store, {
    source: 'chat',
    chatId: 'chat_test',
  })[0];
  assert.ok(tool !== undefined);
  const result = await tool.execute(
    { title: '完成', content: '## 结果\n\n- 已跟进 2 个项目' },
    {} as never,
  );
  assert.match(typeof result === 'string' ? result : result.content, /Notification sent/);
  const [notice] = notices;
  assert.equal(notice?.source, 'chat');
  assert.equal(notice?.chatId, 'chat_test');
  assert.match(notice?.content ?? '', /## 结果/);
  assert.equal(notice?.title, '完成');
});

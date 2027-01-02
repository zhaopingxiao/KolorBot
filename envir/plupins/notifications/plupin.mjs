import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const name = '通知';
export const description = '工作区通知收件箱：通过 API 提供侧边栏页面和 send_notification 工具。';

let inboxRoot = '';

function inboxPath(workspace) {
  return join(workspace.path, '.kolorharness', 'plupins', inboxRoot, 'notifications.json');
}

function readInbox(workspace) {
  const file = inboxPath(workspace);
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(parsed) ? parsed : [];
}

function writeInbox(workspace, notices) {
  const file = inboxPath(workspace);
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(notices, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

function requireWorkspace(context) {
  if (context.workspace === undefined) {
    throw new Error('workspace query parameter is required and must be a registered workspace');
  }
  return context.workspace;
}

export function activate(api) {
  inboxRoot = api.plupinId;

  api.sidebar({
    id: 'notifications',
    label: '通知',
    icon: 'notice.svg',
    page: 'notifications',
    after: 'schedule',
    order: 20,
  });
  api.page({
    id: 'notifications',
    title: '通知',
    subtitle: '工作区通知收件箱',
    script: 'client.js',
  });

  api.tool({
    name: 'send_notification',
    description:
      "Send a Markdown notification to the user's Notifications page. Use it after finishing a scheduled task, or whenever the user asks to send a notification. Keep it concise and self-contained; do not paste the whole transcript.",
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional short title, plain text (not Markdown)',
        },
        content: {
          type: 'string',
          description: 'Notification body in Markdown',
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
    concurrency: 'exclusive',
    execute: (input, context) => {
      const args = input !== null && typeof input === 'object' ? input : {};
      const content = typeof args.content === 'string' ? args.content.trim() : '';
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (content === '') return { content: 'content is required.', isError: true };
      const chatId = context.agent.id;
      const workspace = api.host.workspaceForChat(chatId);
      if (workspace === undefined) {
        return { content: 'Cannot find the workspace for this chat.', isError: true };
      }
      try {
        const notice = {
          id: `notice_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
          chatId,
          ...(title === '' ? {} : { title }),
          content,
          source: 'chat',
          createdAt: new Date().toISOString(),
        };
        const notices = readInbox(workspace);
        notices.push(notice);
        writeInbox(workspace, notices);
        return { content: `Notification sent [${notice.id}] (${notice.source}).` };
      } catch (error) {
        return { content: error instanceof Error ? error.message : String(error), isError: true };
      }
    },
  });

  api.route('GET', '/notifications', (context) => {
    const notices = readInbox(requireWorkspace(context))
      .slice()
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
      .slice(0, 200);
    return { notifications: notices };
  });

  api.route('DELETE', '/notifications', (context) => {
    const workspace = requireWorkspace(context);
    const notices = readInbox(workspace);
    writeInbox(workspace, []);
    return { deleted: notices.length };
  });

  api.route('DELETE', '/notifications/:id', (context) => {
    const workspace = requireWorkspace(context);
    const notices = readInbox(workspace);
    const next = notices.filter((notice) => notice.id !== context.params.id);
    if (next.length === notices.length) return { deleted: false };
    writeInbox(workspace, next);
    return { deleted: true };
  });
}

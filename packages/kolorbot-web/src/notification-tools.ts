import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore, NotificationSource } from 'kolorbot-conversation';

export interface NotificationToolOptions {
  source: NotificationSource;
}

/**
 * `send_notification` writes a Markdown message to the Notifications page.
 *
 * It is available in normal chat, heartbeat and scheduled-project agents. The
 * source is fixed by the pool so the UI can label where the message came from.
 */
export function createNotificationTools(
  store: ConversationStore,
  options: NotificationToolOptions,
): ToolDefinition[] {
  return [
    {
      name: 'send_notification',
      description:
        'Send a Markdown notification to the user\'s Notifications page. Use it after finishing a heartbeat or scheduled project, or whenever the user asks to send a notification. Keep it concise and self-contained; do not paste the whole transcript.',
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
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (content === '') return { content: 'content is required.', isError: true };
        try {
          const notice = store.addNotification({
            content,
            ...(title === '' ? {} : { title }),
            source: options.source,
          });
          return {
            content: `Notification sent [${notice.id}] (${notice.source}).`,
          };
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    },
  ];
}

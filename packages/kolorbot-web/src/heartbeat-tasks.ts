import type { ToolDefinition } from 'kolorbot-agent-loop';
import {
  stripSystemBlocks,
  type ConversationStore,
  type StoredMessage,
  type Topic,
  type TopicTask,
  type TopicTaskStatus,
} from 'kolorbot-conversation';

export interface TaskFormatOptions {
  includeDone?: boolean;
}

export interface HeartbeatTaskToolOptions {
  /** Called after a task is added or its status changes, so timers can reload. */
  onTasksChanged?: () => void;
}

const MAX_DELTA_CHARS = 60_000;
const MAX_MESSAGE_CHARS = 4_000;

/**
 * Read every topic's task list, in global follow-up order.
 *
 * Pending and in-progress tasks are the queue; blocked tasks stay visible but
 * are not retried until new information unblocks them. Done/cancelled tasks are
 * hidden unless requested.
 */
export function formatTopicTasks(
  store: ConversationStore,
  options: TaskFormatOptions = {},
): string {
  const tasks = store.listTopicTasks({ includeDone: options.includeDone === true });
  if (tasks.length === 0) return 'No tasks.';

  const topics = new Map(store.listTopics().map((topic) => [topic.slug, topic]));
  const scheduled = tasks.filter(
    (task) =>
      task.kind === 'scheduled' &&
      (task.status === 'pending' || task.status === 'in_progress'),
  );
  const followups = tasks.filter((task) => task.kind !== 'scheduled');
  const active = followups.filter(
    (task) => task.status === 'pending' || task.status === 'in_progress',
  );
  const blocked = tasks.filter((task) => task.status === 'blocked');
  const finished = tasks.filter(
    (task) => task.kind === 'followup' && (task.status === 'done' || task.status === 'cancelled'),
  );

  const lines: string[] = [];
  if (active.length === 0) {
    lines.push('Active follow-up tasks: none.');
  } else {
    lines.push('Active follow-up tasks (follow in this order):');
    active.forEach((task, index) => {
      lines.push(formatTask(task, topics.get(task.topicSlug), index + 1));
    });
  }
  if (scheduled.length > 0) {
    lines.push('', 'Scheduled tasks (separate timer; do not start them from a heartbeat):');
    for (const task of scheduled) {
      lines.push(formatTask(task, topics.get(task.topicSlug)));
    }
  }
  if (blocked.length > 0) {
    lines.push('', 'Blocked (do not retry until new information unblocks them):');
    for (const task of blocked) lines.push(formatTask(task, topics.get(task.topicSlug)));
  }
  if (options.includeDone === true && finished.length > 0) {
    lines.push('', 'Done / cancelled:');
    for (const task of finished) lines.push(formatTask(task, topics.get(task.topicSlug)));
  }
  return lines.join('\n');
}

/** Format the new user/assistant messages for one heartbeat window. */
export function formatConversationDelta(
  messages: readonly StoredMessage[],
  topics: readonly Topic[],
): string {
  const topicNames = new Map(topics.map((topic) => [topic.slug, topic.name]));
  const blocks: string[] = [];
  let total = 0;
  let omitted = 0;
  for (const stored of messages) {
    if (stored.role !== 'user' && stored.role !== 'assistant') continue;
    const raw = typeof stored.message.content === 'string' ? stored.message.content : '';
    const content = stripSystemBlocks(raw).trim();
    if (content === '') continue;
    const clipped =
      content.length > MAX_MESSAGE_CHARS
        ? `${content.slice(0, MAX_MESSAGE_CHARS)}\n…（这条消息已截断）`
        : content;
    const topicName = topicNames.get(stored.topicSlug) ?? stored.topicSlug;
    const block = [
      `[${localTimestamp(stored.createdAt)}] [${topicName} / ${stored.topicSlug}] ${stored.role} (${stored.id})`,
      clipped,
    ].join('\n');
    if (total + block.length > MAX_DELTA_CHARS) {
      omitted += 1;
      continue;
    }
    blocks.push(block);
    total += block.length;
  }
  if (blocks.length === 0) return 'No new user/assistant messages.';
  if (omitted > 0) {
    blocks.push(`…（另有 ${omitted} 条消息因长度限制未放入本轮心跳）`);
  }
  return blocks.join('\n\n');
}

function parseScheduledAt(dateValue: string, timeValue: string): Date {
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timeValue);
  if (timeMatch === null) throw new Error('time must be HH:mm');
  const hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);
  if (hours > 23 || minutes > 59) throw new Error('time must be HH:mm');

  const now = new Date();
  let date: Date;
  if (dateValue === '') {
    date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    if (date.getTime() <= now.getTime()) date.setDate(date.getDate() + 1);
    return date;
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  if (dateMatch === null) throw new Error('date must be YYYY-MM-DD');
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]) - 1;
  const day = Number(dateMatch[3]);
  date = new Date(year, month, day, hours, minutes, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
    throw new Error('date must be a valid YYYY-MM-DD');
  }
  if (date.getTime() <= now.getTime()) throw new Error('scheduled time is in the past');
  return date;
}

function localTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('sv-SE');
}

function formatTask(task: TopicTask, topic: Topic | undefined, index?: number): string {
  const prefix = index === undefined ? '-' : `${index}.`;
  const topicLabel = topic === undefined ? task.topicSlug : `${topic.name} (${task.topicSlug})`;
  const due =
    task.kind === 'scheduled' && task.dueAt !== undefined
      ? ` · scheduled ${localTimestamp(task.dueAt)}`
      : '';
  const lines = [
    `${prefix} [${task.id}] ${task.status}${due} · ${topicLabel}`,
    `   ${task.title}`,
  ];
  if (task.detail.trim() !== '') {
    for (const line of task.detail.trim().split(/\r?\n/)) lines.push(`   ${line}`);
  }
  if (task.sourceMessageId !== undefined) lines.push(`   source: ${task.sourceMessageId}`);
  return lines.join('\n');
}

/** Tools that read and maintain per-topic follow-up tasks. */
export function createHeartbeatTaskTools(
  store: ConversationStore,
  options: HeartbeatTaskToolOptions = {},
): ToolDefinition[] {
  return [
    {
      name: 'heartbeat_tasks',
      description:
        'Read the task lists of every topic in follow-up order. Pending/in-progress follow-up tasks are the active queue; scheduled tasks have their own timer and must not be started from a heartbeat. Blocked tasks are shown separately. Use this before starting a heartbeat and after adding new tasks.',
      inputSchema: {
        type: 'object',
        properties: {
          include_done: {
            type: 'boolean',
            description: 'Also show done and cancelled tasks',
          },
        },
        additionalProperties: false,
      },
      concurrency: 'parallel',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        return {
          content: formatTopicTasks(store, {
            includeDone: args.include_done === true,
          }),
        };
      },
    },
    {
      name: 'heartbeat_task_add',
      description:
        "Add a follow-up task to one topic's ordered task list. Use the topic slug shown in the conversation delta. Only add work that genuinely needs later follow-up; do not add one-off questions or finished work.",
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic slug or exact topic name' },
          title: { type: 'string', description: 'Short imperative task title' },
          detail: { type: 'string', description: 'Optional context, acceptance criteria, or next step' },
          source_message_id: {
            type: 'string',
            description: 'Message id from the conversation delta that introduced this task',
          },
        },
        required: ['topic', 'title'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const topicValue = typeof args.topic === 'string' ? args.topic.trim() : '';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (topicValue === '') return { content: 'topic is required.', isError: true };
        if (title === '') return { content: 'title is required.', isError: true };
        const topic = resolveTopic(store, topicValue);
        if (topic === undefined) {
          return {
            content: `Unknown topic "${topicValue}". Use a slug from get-topic-list or the conversation delta.`,
            isError: true,
          };
        }
        const duplicate = store
          .listTopicTasks({ topicSlug: topic.slug, kind: 'followup' })
          .find(
            (task) =>
              task.status !== 'done' &&
              task.status !== 'cancelled' &&
              (task.title.toLowerCase() === title.toLowerCase() ||
                (typeof args.source_message_id === 'string' &&
                  args.source_message_id.trim() !== '' &&
                  task.sourceMessageId === args.source_message_id.trim())),
          );
        if (duplicate !== undefined) {
          return {
            content: `Task already exists as [${duplicate.id}] (${duplicate.status}) in ${topic.slug}.`,
          };
        }
        try {
          const task = store.addTopicTask({
            topicSlug: topic.slug,
            title,
            ...(typeof args.detail === 'string' ? { detail: args.detail } : {}),
            ...(typeof args.source_message_id === 'string'
              ? { sourceMessageId: args.source_message_id }
              : {}),
          });
          options.onTasksChanged?.();
          return {
            content: `Added [${task.id}] to ${topic.slug} at position ${task.position}: ${task.title}`,
          };
        } catch (error) {
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }
      },
    },
    {
      name: 'heartbeat_task_schedule',
      description:
        'Create a one-time scheduled task in a topic. It has its own timer and runs only at the given local date/time; it is not part of the heartbeat follow-up queue. Use this when the user asks to do something at a specific time.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic slug or exact topic name' },
          title: { type: 'string', description: 'Short imperative task title' },
          detail: { type: 'string', description: 'What exactly to do at that time' },
          date: {
            type: 'string',
            description: 'Local date YYYY-MM-DD; omit for today, or tomorrow if the time has passed',
          },
          time: { type: 'string', description: 'Local time HH:mm' },
        },
        required: ['topic', 'title', 'time'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const topicValue = typeof args.topic === 'string' ? args.topic.trim() : '';
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const time = typeof args.time === 'string' ? args.time.trim() : '';
        if (topicValue === '') return { content: 'topic is required.', isError: true };
        if (title === '') return { content: 'title is required.', isError: true };
        if (time === '') return { content: 'time is required (HH:mm).', isError: true };
        const topic = resolveTopic(store, topicValue);
        if (topic === undefined) {
          return {
            content: `Unknown topic "${topicValue}". Use a slug from get-topic-list or the conversation delta.`,
            isError: true,
          };
        }
        let dueAt: Date;
        try {
          dueAt = parseScheduledAt(
            typeof args.date === 'string' ? args.date.trim() : '',
            time,
          );
        } catch (error) {
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }
        const duplicate = store
          .listTopicTasks({ topicSlug: topic.slug, kind: 'scheduled' })
          .find(
            (task) =>
              task.status !== 'done' &&
              task.status !== 'cancelled' &&
              task.title.toLowerCase() === title.toLowerCase() &&
              task.dueAt === dueAt.toISOString(),
          );
        if (duplicate !== undefined) {
          return {
            content: `Scheduled task already exists as [${duplicate.id}] at ${localTimestamp(dueAt.toISOString())}.`,
          };
        }
        try {
          const task = store.addTopicTask({
            topicSlug: topic.slug,
            kind: 'scheduled',
            dueAt: dueAt.toISOString(),
            title,
            ...(typeof args.detail === 'string' ? { detail: args.detail } : {}),
          });
          options.onTasksChanged?.();
          return {
            content: `Scheduled [${task.id}] for ${localTimestamp(dueAt.toISOString())} in ${topic.slug}: ${task.title}`,
          };
        } catch (error) {
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }
      },
    },
    {
      name: 'heartbeat_task_update',
      description:
        'Update one follow-up task after actually working on it: set status (pending, in_progress, done, blocked, cancelled) and/or replace its detail with the verified result or blocker. Do not mark a task done before verifying the result.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id, e.g. task_ab12cd34ef56' },
          status: {
            type: 'string',
            enum: ['pending', 'in_progress', 'done', 'blocked', 'cancelled'],
          },
          detail: { type: 'string', description: 'Replacement detail, such as the verified result or blocker' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const id = typeof args.id === 'string' ? args.id.trim() : '';
        if (id === '') return { content: 'id is required.', isError: true };
        const status = typeof args.status === 'string' ? args.status.trim() : '';
        const detail = typeof args.detail === 'string' ? args.detail : undefined;
        if (status === '' && detail === undefined) {
          return { content: 'status or detail is required.', isError: true };
        }
        if (status !== '' && !isTaskStatus(status)) {
          return {
            content: 'status must be pending, in_progress, done, blocked, or cancelled.',
            isError: true,
          };
        }
        try {
          const task = store.updateTopicTask(id, {
            ...(status === '' ? {} : { status }),
            ...(detail === undefined ? {} : { detail }),
          });
          if (task === undefined) return { content: `Unknown task "${id}".`, isError: true };
          options.onTasksChanged?.();
          return {
            content: `Updated [${task.id}] ${task.status} · ${task.topicSlug}: ${task.title}`,
          };
        } catch (error) {
          return {
            content: error instanceof Error ? error.message : String(error),
            isError: true,
          };
        }
      },
    },
  ];
}

function resolveTopic(store: ConversationStore, value: string): Topic | undefined {
  return store.topic(value) ?? store.findTopicByName(value);
}

function isTaskStatus(value: string): value is TopicTaskStatus {
  return (
    value === 'pending' ||
    value === 'in_progress' ||
    value === 'done' ||
    value === 'blocked' ||
    value === 'cancelled'
  );
}

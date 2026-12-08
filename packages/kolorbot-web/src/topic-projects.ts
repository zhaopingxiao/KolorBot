import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore, Topic, TopicTask, TopicTaskStatus } from 'kolorbot-conversation';

export interface ProjectToolOptions {
  /** Called after a project is added or changed. */
  onChanged?: () => void;
  /** Only diary turns may add discovered follow-up/fixed projects. */
  canAdd?: () => boolean;
  /** Normal chat may create scheduled projects. */
  canSchedule?: boolean;
  /** Include project_list; all agent pools normally need it. */
  includeList?: boolean;
}

export interface ProjectFormatOptions {
  topicSlug?: string;
  includeDone?: boolean;
}

const STATUS_LABELS: Record<TopicTaskStatus, string> = {
  pending: 'pending',
  in_progress: 'in_progress',
  done: 'done',
  blocked: 'blocked',
  cancelled: 'cancelled',
};

const KIND_LABELS: Record<TopicTask['kind'], string> = {
  followup: '心跳跟进',
  fixed: '固定项目',
  scheduled: '定时任务',
};

/** All active projects of one/all topics, in stable order. */
export function formatTopicProjects(
  store: ConversationStore,
  options: ProjectFormatOptions = {},
): string {
  const projects = store.listTopicTasks({
    ...(options.topicSlug === undefined ? {} : { topicSlug: options.topicSlug }),
    includeDone: options.includeDone === true,
  });
  if (projects.length === 0) return 'No projects.';
  const topics = new Map(store.listTopics().map((topic) => [topic.slug, topic]));
  return projects.map((project) => formatProject(project, topics.get(project.topicSlug))).join('\n');
}

/** Compact project section used in `<system-memory>` and `get-topic-do`. */
export function formatTopicProjectsForMemory(
  store: ConversationStore,
  topicSlug: string,
): string {
  const text = formatTopicProjects(store, { topicSlug, includeDone: true });
  return text === 'No projects.' ? '' : text;
}

/** Follow-up projects whose next timing is due, oldest due time first. */
export function dueFollowupProjects(
  store: ConversationStore,
  now: Date = new Date(),
): TopicTask[] {
  return store
    .listTopicTasks({ kind: 'followup' })
    .filter(
      (project) =>
        (project.status === 'pending' || project.status === 'in_progress') &&
        project.followUpAt !== undefined &&
        Date.parse(project.followUpAt) <= now.getTime(),
    )
    .sort((left, right) => {
      const due = Date.parse(left.followUpAt as string) - Date.parse(right.followUpAt as string);
      return due === 0 ? left.position - right.position : due;
    });
}

/** Format only the projects whose follow-up timing is due now. */
export function formatDueFollowupProjects(
  store: ConversationStore,
  now: Date = new Date(),
): string {
  const due = dueFollowupProjects(store, now);
  if (due.length === 0) return 'No follow-up projects are due.';
  const topics = new Map(store.listTopics().map((topic) => [topic.slug, topic]));
  return due.map((project) => formatProject(project, topics.get(project.topicSlug))).join('\n');
}

function formatProject(project: TopicTask, topic: Topic | undefined): string {
  const topicLabel = topic === undefined ? project.topicSlug : `${topic.name} (${project.topicSlug})`;
  const lines = [
    `- [${project.id}] ${KIND_LABELS[project.kind]} · ${project.kind === 'fixed' ? '固定' : STATUS_LABELS[project.status]} · ${topicLabel}`,
    `  ${project.title}`,
  ];
  if (project.detail.trim() !== '') {
    for (const line of project.detail.trim().split(/\r?\n/)) lines.push(`  ${line}`);
  }
  if (project.kind === 'followup' && project.followUpAt !== undefined) {
    lines.push(`  跟进时机: ${localTimestamp(project.followUpAt)}`);
  }
  if (project.kind === 'scheduled' && project.dueAt !== undefined) {
    lines.push(`  执行时间: ${localTimestamp(project.dueAt)}`);
  }
  return lines.join('\n');
}

function localTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('sv-SE');
}

function parseLocalOrIso(value: string): Date {
  const raw = value.trim();
  const iso = new Date(raw);
  if (!Number.isNaN(iso.getTime())) return iso;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(raw);
  if (match === null) throw new Error('follow_up_at must be an ISO timestamp or YYYY-MM-DD HH:mm');
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    0,
    0,
  );
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    throw new Error('follow_up_at is not a valid local time');
  }
  return date;
}

function parseScheduledAt(dateValue: string, timeValue: string, now = new Date()): Date {
  const timeMatch = /^(\d{1,2}):(\d{2})$/.exec(timeValue);
  if (timeMatch === null) throw new Error('time must be HH:mm');
  const hours = Number(timeMatch[1]);
  const minutes = Number(timeMatch[2]);
  if (hours > 23 || minutes > 59) throw new Error('time must be HH:mm');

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

function resolveTopic(store: ConversationStore, value: string): Topic | undefined {
  return store.topic(value) ?? store.findTopicByName(value);
}

function isProjectStatus(value: string): value is TopicTaskStatus {
  return (
    value === 'pending' ||
    value === 'in_progress' ||
    value === 'done' ||
    value === 'blocked' ||
    value === 'cancelled'
  );
}

/**
 * Project tools. `project_add` is diary-only (discovered while organizing a
 * segment); `project_schedule` is for AI-created one-shot timed projects.
 */
export function createProjectTools(
  store: ConversationStore,
  options: ProjectToolOptions = {},
): ToolDefinition[] {
  const tools: ToolDefinition[] = [];

  if (options.includeList !== false) {
    tools.push({
      name: 'project_list',
      description:
        'Read all projects grouped by topic, with kind, status, main content, follow-up timing and scheduled time. Use this before deciding what to do.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Optional topic slug or exact name' },
          include_done: { type: 'boolean', description: 'Also show done/cancelled projects' },
        },
        additionalProperties: false,
      },
      concurrency: 'parallel',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const topicValue = typeof args.topic === 'string' ? args.topic.trim() : '';
        const topic = topicValue === '' ? undefined : resolveTopic(store, topicValue);
        if (topicValue !== '' && topic === undefined) {
          return { content: `Unknown topic "${topicValue}".`, isError: true };
        }
        return {
          content: formatTopicProjects(store, {
            ...(topic === undefined ? {} : { topicSlug: topic.slug }),
            includeDone: args.include_done === true,
          }),
        };
      },
    });
  }

  if (options.canAdd !== undefined) {
    tools.push({
      name: 'project_add',
      description:
        'Record a project discovered while organizing a topic segment. kind="followup" needs follow_up_at and will be followed by heartbeats; kind="fixed" is reference-only. Include the project name, main content, and (for followup) the next follow-up timing.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic slug or exact name' },
          kind: { type: 'string', enum: ['followup', 'fixed'] },
          name: { type: 'string', description: 'Project name' },
          content: { type: 'string', description: 'Main project content / current state' },
          follow_up_at: {
            type: 'string',
            description: 'Next follow-up time, ISO or local YYYY-MM-DD HH:mm (required for followup)',
          },
        },
        required: ['topic', 'kind', 'name', 'content'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        if (options.canAdd?.() !== true) {
          return { content: 'project_add is only available while organizing memory.', isError: true };
        }
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const topicValue = typeof args.topic === 'string' ? args.topic.trim() : '';
        const kind = args.kind === 'fixed' ? 'fixed' : args.kind === 'followup' ? 'followup' : '';
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        if (topicValue === '' || name === '' || content === '' || kind === '') {
          return { content: 'topic, kind, name and content are required.', isError: true };
        }
        const topic = resolveTopic(store, topicValue);
        if (topic === undefined) {
          return { content: `Unknown topic "${topicValue}".`, isError: true };
        }
        const duplicate = store
          .listTopicTasks({ topicSlug: topic.slug, includeDone: true })
          .find((project) => project.kind === kind && project.title.toLowerCase() === name.toLowerCase());
        if (duplicate !== undefined) {
          return { content: `Project already exists as [${duplicate.id}].` };
        }
        try {
          let followUpAt: string | undefined;
          if (kind === 'followup') {
            const raw = typeof args.follow_up_at === 'string' ? args.follow_up_at.trim() : '';
            if (raw === '') return { content: 'follow_up_at is required for followup.', isError: true };
            followUpAt = parseLocalOrIso(raw).toISOString();
          }
          const project = store.addTopicTask({
            topicSlug: topic.slug,
            kind,
            title: name,
            detail: content,
            ...(followUpAt === undefined ? {} : { followUpAt }),
          });
          options.onChanged?.();
          return {
            content: `Added project [${project.id}] (${project.kind}) in ${topic.slug}: ${project.title}`,
          };
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    });
  }

  if (options.canSchedule === true) {
    tools.push({
      name: 'project_schedule',
      description:
        'Create a one-time scheduled project. It has its own timer and runs only at the given local date/time. Fill the project name, main content, and execution time.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Topic slug or exact name' },
          name: { type: 'string', description: 'Project name' },
          content: { type: 'string', description: 'Main project content / what to do at that time' },
          date: {
            type: 'string',
            description: 'Local date YYYY-MM-DD; omit for today, or tomorrow if the time has passed',
          },
          time: { type: 'string', description: 'Local time HH:mm' },
        },
        required: ['topic', 'name', 'content', 'time'],
        additionalProperties: false,
      },
      concurrency: 'exclusive',
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const topicValue = typeof args.topic === 'string' ? args.topic.trim() : '';
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        const content = typeof args.content === 'string' ? args.content.trim() : '';
        const time = typeof args.time === 'string' ? args.time.trim() : '';
        if (topicValue === '' || name === '' || content === '' || time === '') {
          return { content: 'topic, name, content and time are required.', isError: true };
        }
        const topic = resolveTopic(store, topicValue);
        if (topic === undefined) {
          return { content: `Unknown topic "${topicValue}".`, isError: true };
        }
        let due: Date;
        try {
          due = parseScheduledAt(typeof args.date === 'string' ? args.date.trim() : '', time);
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
        const project = store.addTopicTask({
          topicSlug: topic.slug,
          kind: 'scheduled',
          dueAt: due.toISOString(),
          title: name,
          detail: content,
        });
        options.onChanged?.();
        return {
          content: `Scheduled project [${project.id}] for ${localTimestamp(due.toISOString())} in ${topic.slug}: ${project.title}`,
        };
      },
    });
  }

  tools.push({
    name: 'project_update',
    description:
      'Update one project after working on it: set status, replace the main content, and/or set the next follow_up_at for heartbeat projects. Do not mark done before verifying.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Project id, e.g. task_ab12cd34ef56' },
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'done', 'blocked', 'cancelled'],
        },
        content: { type: 'string', description: 'Replacement main content (verified result or blocker)' },
        follow_up_at: {
          type: 'string',
          description: 'Next follow-up time for a followup project (ISO or YYYY-MM-DD HH:mm)',
        },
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
      const content = typeof args.content === 'string' ? args.content : undefined;
      const followUpRaw =
        typeof args.follow_up_at === 'string' ? args.follow_up_at.trim() : '';
      if (status === '' && content === undefined && followUpRaw === '') {
        return { content: 'status, content or follow_up_at is required.', isError: true };
      }
      if (status !== '' && !isProjectStatus(status)) {
        return { content: 'invalid status.', isError: true };
      }
      try {
        const project = store.updateTopicTask(id, {
          ...(status === '' ? {} : { status }),
          ...(content === undefined ? {} : { detail: content }),
          ...(followUpRaw === '' ? {} : { followUpAt: parseLocalOrIso(followUpRaw).toISOString() }),
        });
        if (project === undefined) return { content: `Unknown project "${id}".`, isError: true };
        options.onChanged?.();
        return { content: `Updated [${project.id}] ${project.status}: ${project.title}` };
      } catch (error) {
        return { content: error instanceof Error ? error.message : String(error), isError: true };
      }
    },
  });

  return tools;
}

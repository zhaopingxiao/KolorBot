import type { AgentMessage } from 'kolorbot-agent-loop';

/** One conversation topic, e.g. "工作区 Remotion 环境". */
export interface Topic {
  slug: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * One visit to a topic.
 *
 * Switching topic (including switching back to an old one) starts a new segment
 * with an empty model context; old messages stay in the conversation for the UI.
 */
export interface Segment {
  id: string;
  topicSlug: string;
  /** Primary topic first, then every other topic this segment touches. */
  topics: string[];
  startedAt: string;
  endedAt: string | null;
  /** Hash of AI.md when the segment last received `<system-memory>`. */
  memorySignature: string;
  /** Filename under memory/segment/, once the segment has been organized. */
  memoryFile?: string;
}

/** A stored message with its topic/segment metadata. */
export interface StoredMessage {
  id: string;
  segmentId: string;
  topicSlug: string;
  role: AgentMessage['role'];
  message: AgentMessage;
  createdAt: string;
}

/** Lifecycle of a project attached to one topic. */
export type TopicTaskStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'cancelled';

/**
 * Project kinds:
 * - followup: discovered while organizing a segment; heartbeat follows it at `followUpAt`.
 * - fixed: discovered while organizing a segment; reference only.
 * - scheduled: created by an AI tool; one-shot timer at `dueAt`.
 */
export type TopicTaskKind = 'followup' | 'fixed' | 'scheduled';

/** A project that belongs to a topic. Internal table name remains `topic_tasks`. */
export interface TopicTask {
  id: string;
  topicSlug: string;
  kind: TopicTaskKind;
  /** Project name. */
  title: string;
  /** Main project content. */
  detail: string;
  status: TopicTaskStatus;
  /** Global append order; lower positions are followed first. */
  position: number;
  /** Next heartbeat follow-up time for `followup` projects. */
  followUpAt?: string;
  /** Absolute due time for `scheduled` projects, ISO 8601. */
  dueAt?: string;
  /** Message that introduced the project, when known. */
  sourceMessageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListTopicTasksOptions {
  topicSlug?: string;
  kind?: TopicTaskKind;
  /** Include done and cancelled projects. Defaults to false. */
  includeDone?: boolean;
}

/** Where a notification came from. */
export type NotificationSource = 'chat' | 'heartbeat' | 'scheduled' | 'other';

/** One Markdown notification shown on the Notifications page. */
export interface NotificationRecord {
  id: string;
  title: string;
  content: string;
  source: NotificationSource;
  createdAt: string;
}

/** One completed round's summary. */
export interface RoundSummary {
  roundIndex: number;
  dayKey: string;
  summary: string;
  /** Category of the user message that started the round. */
  userCategory?: 'user' | 'time';
  createdAt: string;
  /** Set when the full round has been removed from the model context. */
  compressedAt?: string;
}

export interface ConversationView {
  topics: Topic[];
  segments: Segment[];
  messages: StoredMessage[];
}

export interface ConversationStoreOptions {
  /** Defaults to `<home>/conversation.db`. */
  path?: string;
  home?: string;
}

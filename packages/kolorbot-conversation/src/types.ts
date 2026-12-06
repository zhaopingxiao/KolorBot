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

/** Lifecycle of a follow-up task attached to one topic. */
export type TopicTaskStatus = 'pending' | 'in_progress' | 'done' | 'blocked' | 'cancelled';

/** A follow-up task that belongs to a topic and is followed in `position` order. */
export interface TopicTask {
  id: string;
  topicSlug: string;
  title: string;
  detail: string;
  status: TopicTaskStatus;
  /** Global append order; lower positions are followed first. */
  position: number;
  /** Message that introduced the task, when known. */
  sourceMessageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ListTopicTasksOptions {
  topicSlug?: string;
  /** Include done and cancelled tasks. Defaults to false. */
  includeDone?: boolean;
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

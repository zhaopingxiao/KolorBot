import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { KolorStateError, type AgentMessage } from 'kolorbot-agent-loop';
import { resolveConversationDbPath, resolveKolorHome } from './paths.js';
import type {
  ConversationStoreOptions,
  ConversationView,
  ListTopicTasksOptions,
  NotificationRecord,
  NotificationSource,
  RoundSummary,
  Segment,
  StoredMessage,
  Topic,
  TopicTask,
  TopicTaskKind,
  TopicTaskStatus,
} from './types.js';

interface TopicRow {
  slug: string;
  name: string;
  created_at: string;
  updated_at: string;
}

interface SegmentRow {
  id: string;
  topic_slug: string;
  topics_json: string;
  started_at: string;
  ended_at: string | null;
  memory_signature: string;
  memory_file: string | null;
}

interface MessageRow {
  id: string;
  segment_id: string;
  topic_slug: string;
  role: string;
  data_json: string;
  created_at: string;
}

interface TaskRow {
  id: string;
  topic_slug: string;
  kind: string;
  title: string;
  detail: string;
  status: string;
  position: number;
  follow_up_at: string | null;
  due_at: string | null;
  source_message_id: string | null;
  created_at: string;
  updated_at: string;
}

interface NotificationRow {
  id: string;
  title: string;
  content: string;
  source: string;
  created_at: string;
}

interface RoundSummaryRow {
  round_index: number;
  day_key: string;
  summary: string;
  user_category: string | null;
  created_at: string;
  compressed_at: string | null;
}

const MAX_TOPIC_NAME = 80;
const MAX_SLUG = 60;
const MAX_TASK_TITLE = 200;
const MAX_TASK_DETAIL = 4000;
const MAX_NOTIFICATION_TITLE = 200;
const MAX_NOTIFICATION_CONTENT = 50_000;
const TASK_STATUSES: readonly TopicTaskStatus[] = [
  'pending',
  'in_progress',
  'done',
  'blocked',
  'cancelled',
];
const TASK_KINDS: readonly TopicTaskKind[] = ['followup', 'fixed', 'scheduled'];

/**
 * Single-conversation storage: topics, topic visits (segments) and messages.
 *
 * There is exactly one conversation. Switching topics starts a new segment, and
 * the model context for a turn is only that segment's messages; the full
 * conversation stays available for the UI.
 */
/** Remove injected `<system-...>` envelopes, including nested last-message quotes. */
export function stripSystemBlocks(content: string): string {
  let text = content;
  for (;;) {
    const next = text.replace(
      /<system-([a-z-]+)>((?:(?!<system-)[\s\S])*?)<\/system-\1>\r?\n*/g,
      '',
    );
    if (next === text) break;
    text = next;
  }
  return text.trim();
}
export class ConversationStore {
  readonly path: string;
  readonly #db: DatabaseSync;

  constructor(options: ConversationStoreOptions = {}) {
    this.path =
      options.path ??
      (options.home === undefined
        ? resolveConversationDbPath()
        : join(options.home, 'conversation.db'));
    mkdirSync(dirname(this.path), { recursive: true });
    this.#db = new DatabaseSync(this.path);
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA busy_timeout = 5000');
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS topics (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS segments (
        id TEXT PRIMARY KEY,
        topic_slug TEXT NOT NULL,
        topics_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT NOT NULL,
        ended_at TEXT,
        memory_signature TEXT NOT NULL DEFAULT '',
        memory_file TEXT,
        diary_at TEXT
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        segment_id TEXT NOT NULL,
        topic_slug TEXT NOT NULL,
        role TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_segment ON messages(segment_id);
      CREATE INDEX IF NOT EXISTS idx_segments_topic ON segments(topic_slug);
      CREATE TABLE IF NOT EXISTS topic_tasks (
        id TEXT PRIMARY KEY,
        topic_slug TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'followup',
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        position INTEGER NOT NULL,
        follow_up_at TEXT,
        due_at TEXT,
        source_message_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_topic_tasks_position ON topic_tasks(position);
      CREATE INDEX IF NOT EXISTS idx_topic_tasks_topic ON topic_tasks(topic_slug, position);
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'other',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at);
      CREATE TABLE IF NOT EXISTS round_summaries (
        round_index INTEGER PRIMARY KEY,
        day_key TEXT NOT NULL,
        summary TEXT NOT NULL,
        user_category TEXT,
        created_at TEXT NOT NULL,
        compressed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_round_summaries_day ON round_summaries(day_key, round_index);
      CREATE TABLE IF NOT EXISTS archived_rounds (
        round_index INTEGER PRIMARY KEY,
        messages_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    const columns = this.#db.prepare('PRAGMA table_info(segments)').all() as unknown as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === 'diary_at')) {
      this.#db.exec('ALTER TABLE segments ADD COLUMN diary_at TEXT');
    }
    if (!columns.some((column) => column.name === 'topics_json')) {
      this.#db.exec("ALTER TABLE segments ADD COLUMN topics_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!columns.some((column) => column.name === 'memory_file')) {
      this.#db.exec('ALTER TABLE segments ADD COLUMN memory_file TEXT');
    }
    const taskColumns = this.#db.prepare('PRAGMA table_info(topic_tasks)').all() as unknown as Array<{
      name: string;
    }>;
    if (!taskColumns.some((column) => column.name === 'kind')) {
      this.#db.exec("ALTER TABLE topic_tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'followup'");
    }
    if (!taskColumns.some((column) => column.name === 'due_at')) {
      this.#db.exec('ALTER TABLE topic_tasks ADD COLUMN due_at TEXT');
    }
    if (!taskColumns.some((column) => column.name === 'follow_up_at')) {
      this.#db.exec('ALTER TABLE topic_tasks ADD COLUMN follow_up_at TEXT');
      this.#db.exec(
        "UPDATE topic_tasks SET follow_up_at = created_at WHERE kind = 'followup' AND follow_up_at IS NULL",
      );
    }
    const summaryColumns = this.#db
      .prepare('PRAGMA table_info(round_summaries)')
      .all() as unknown as Array<{ name: string }>;
    if (!summaryColumns.some((column) => column.name === 'user_category')) {
      this.#db.exec('ALTER TABLE round_summaries ADD COLUMN user_category TEXT');
    }
  }

  // ---------- topics ----------

  listTopics(): Topic[] {
    const rows = this.#db
      .prepare('SELECT * FROM topics ORDER BY created_at ASC, slug ASC')
      .all() as unknown as TopicRow[];
    return rows.map(toTopic);
  }

  topic(slug: string): Topic | undefined {
    const row = this.#db.prepare('SELECT * FROM topics WHERE slug = ?').get(slug) as unknown as
      | TopicRow
      | undefined;
    return row === undefined ? undefined : toTopic(row);
  }

  findTopicByName(name: string): Topic | undefined {
    const normalized = name.trim().toLowerCase();
    if (normalized === '') return undefined;
    const row = this.#db
      .prepare('SELECT * FROM topics WHERE lower(name) = ?')
      .get(normalized) as unknown as TopicRow | undefined;
    return row === undefined ? undefined : toTopic(row);
  }

  /**
   * Create a topic. The classifier may supply an ASCII slug; otherwise one is
   * derived from the name. Existing topics are returned by name.
   */
  ensureTopic(name: string, slug?: string): Topic {
    const normalizedName = normalizeTopicName(name);
    const existing = this.findTopicByName(normalizedName);
    if (existing !== undefined) return existing;

    const now = new Date().toISOString();
    const base = normalizeSlug(slug ?? normalizedName) || `topic-${randomUUID().slice(0, 8)}`;
    let finalSlug = base.slice(0, MAX_SLUG);
    let suffix = 2;
    while (this.topic(finalSlug) !== undefined) {
      finalSlug = `${base.slice(0, MAX_SLUG - 3)}-${suffix}`;
      suffix += 1;
    }
    this.#db
      .prepare('INSERT INTO topics (slug, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(finalSlug, normalizedName, now, now);
    return { slug: finalSlug, name: normalizedName, createdAt: now, updatedAt: now };
  }

  touchTopic(slug: string, at: Date = new Date()): void {
    this.#db.prepare('UPDATE topics SET updated_at = ? WHERE slug = ?').run(at.toISOString(), slug);
  }

  // ---------- segments ----------

  listSegments(): Segment[] {
    const rows = this.#db
      .prepare('SELECT * FROM segments ORDER BY started_at ASC, rowid ASC')
      .all() as unknown as SegmentRow[];
    return rows.map(toSegment);
  }

  currentSegment(): Segment | undefined {
    const row = this.#db
      .prepare('SELECT * FROM segments ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .get() as unknown as SegmentRow | undefined;
    return row === undefined ? undefined : toSegment(row);
  }

  /** Close the current segment (if any) and start a fresh one. */
  startSegment(topicSlug: string, memorySignature = '', topics: readonly string[] = [topicSlug]): Segment {
    if (this.topic(topicSlug) === undefined) {
      throw new KolorStateError(`unknown topic "${topicSlug}"`);
    }
    const normalizedTopics = normalizeSegmentTopics(topics, topicSlug);
    const now = new Date().toISOString();
    this.#db
      .prepare('UPDATE segments SET ended_at = ? WHERE ended_at IS NULL')
      .run(now);
    const segment: Segment = {
      id: `seg_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
      topicSlug,
      topics: normalizedTopics,
      startedAt: now,
      endedAt: null,
      memorySignature,
    };
    this.#db
      .prepare(
        'INSERT INTO segments (id, topic_slug, topics_json, started_at, ended_at, memory_signature) VALUES (?, ?, ?, ?, NULL, ?)',
      )
      .run(
        segment.id,
        segment.topicSlug,
        JSON.stringify(segment.topics),
        segment.startedAt,
        segment.memorySignature,
      );
    this.touchTopic(topicSlug, new Date(now));
    return segment;
  }

  /** Reuse an empty segment for a different topic (first message of the app). */
  retopicSegment(segmentId: string, topicSlug: string): void {
    if (this.topic(topicSlug) === undefined) {
      throw new KolorStateError(`unknown topic "${topicSlug}"`);
    }
    this.#db
      .prepare('UPDATE segments SET topic_slug = ?, topics_json = ?, memory_signature = ? WHERE id = ?')
      .run(topicSlug, JSON.stringify([topicSlug]), '', segmentId);
  }

  /** Delete a topic row when no segment references it any more. */
  deleteTopicIfUnused(slug: string): void {
    this.#db
      .prepare('DELETE FROM topics WHERE slug = ? AND NOT EXISTS (SELECT 1 FROM segments WHERE topic_slug = ?)')
      .run(slug, slug);
  }

  setSegmentMemorySignature(segmentId: string, signature: string): void {
    this.#db
      .prepare('UPDATE segments SET memory_signature = ? WHERE id = ?')
      .run(signature, segmentId);
  }

  /** Record every topic this segment touches; the primary topic always stays first. */
  setSegmentTopics(segmentId: string, topics: readonly string[]): string[] {
    const row = this.#db
      .prepare('SELECT topic_slug FROM segments WHERE id = ?')
      .get(segmentId) as { topic_slug?: string } | undefined;
    if (row?.topic_slug === undefined) throw new KolorStateError(`unknown segment "${segmentId}"`);
    const normalized = normalizeSegmentTopics(topics, row.topic_slug);
    this.#db
      .prepare('UPDATE segments SET topics_json = ? WHERE id = ?')
      .run(JSON.stringify(normalized), segmentId);
    return normalized;
  }

  /** Store the memory/segment filename once a segment has been organized. */
  setSegmentMemoryFile(segmentId: string, file: string): void {
    this.#db
      .prepare('UPDATE segments SET memory_file = ? WHERE id = ?')
      .run(file, segmentId);
  }

  // ---------- messages ----------

  listMessages(): StoredMessage[] {
    const rows = this.#db
      .prepare('SELECT * FROM messages ORDER BY created_at ASC, rowid ASC')
      .all() as unknown as MessageRow[];
    return rows.map(toMessage);
  }

  /** Messages stored strictly after an ISO timestamp, oldest first. */
  messagesSince(since: string): StoredMessage[] {
    const sinceTime = Date.parse(since);
    if (!Number.isFinite(sinceTime)) return [];
    const rows = this.#db
      .prepare('SELECT * FROM messages WHERE created_at > ? ORDER BY created_at ASC, rowid ASC')
      .all(new Date(sinceTime).toISOString()) as unknown as MessageRow[];
    return rows.map(toMessage);
  }

  /** Completion timestamp of the last message stored in a segment. */
  lastMessageAt(segmentId: string): string | undefined {
    const row = this.#db
      .prepare('SELECT created_at FROM messages WHERE segment_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(segmentId) as { created_at?: string } | undefined;
    return row?.created_at;
  }

  segmentMessages(segmentId: string): AgentMessage[] {
    const rows = this.#db
      .prepare('SELECT * FROM messages WHERE segment_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(segmentId) as unknown as MessageRow[];
    return rows.map((row) => JSON.parse(row.data_json) as AgentMessage);
  }


/** Last `limit` user/assistant text messages of a segment. */
  lastTextMessages(segmentId: string, limit = 10): Array<{ role: 'user' | 'assistant'; content: string }> {
    const rows = this.#db
      .prepare('SELECT * FROM messages WHERE segment_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(segmentId) as unknown as MessageRow[];
    const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const row of rows) {
      if (out.length >= limit) break;
      const message = JSON.parse(row.data_json) as AgentMessage;
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      const content = typeof message.content === 'string' ? stripSystemBlocks(message.content) : '';
      if (content === '') continue;
      out.push({ role: message.role, content });
    }
    return out.reverse();
  }

  /** Segments with messages that have not been folded into the diary yet. */
  pendingDiarySegments(): Array<{ segment: Segment; messages: AgentMessage[] }> {
    const rows = this.#db
      .prepare(
        `SELECT s.* FROM segments s
         WHERE s.diary_at IS NULL
           AND EXISTS (SELECT 1 FROM messages m WHERE m.segment_id = s.id)
         ORDER BY s.started_at ASC, s.rowid ASC`,
      )
      .all() as unknown as SegmentRow[];
    return rows.map((row) => ({
      segment: toSegment(row),
      messages: this.segmentMessages(row.id),
    }));
  }

  markDiaryWritten(segmentIds: readonly string[], at: Date = new Date()): void {
    const update = this.#db.prepare('UPDATE segments SET diary_at = ? WHERE id = ?');
    for (const id of segmentIds) update.run(at.toISOString(), id);
  }

  appendMessages(segmentId: string, messages: readonly AgentMessage[]): StoredMessage[] {
    const segment = this.segment(segmentId);
    if (segment === undefined) throw new KolorStateError(`unknown segment "${segmentId}"`);
    const now = new Date();
    const stored: StoredMessage[] = [];
    const insert = this.#db.prepare(
      'INSERT INTO messages (id, segment_id, topic_slug, role, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const [index, message] of messages.entries()) {
      const createdAt = new Date(now.getTime() + index).toISOString();
      const row: MessageRow = {
        id: `msg_${randomUUID().replaceAll('-', '').slice(0, 16)}`,
        segment_id: segmentId,
        topic_slug: segment.topicSlug,
        role: message.role,
        data_json: JSON.stringify(message),
        created_at: createdAt,
      };
      insert.run(row.id, row.segment_id, row.topic_slug, row.role, row.data_json, row.created_at);
      stored.push(toMessage(row));
    }
    this.touchTopic(segment.topicSlug, now);
    return stored;
  }

  /** Replace the messages of one segment (reset/import compatibility). */
  replaceSegmentMessages(segmentId: string, messages: readonly AgentMessage[]): void {
    const segment = this.segment(segmentId);
    if (segment === undefined) throw new KolorStateError(`unknown segment "${segmentId}"`);
    this.#db.prepare('DELETE FROM messages WHERE segment_id = ?').run(segmentId);
    if (messages.length > 0) this.appendMessages(segmentId, messages);
  }

  /** Clear every message/segment, keeping topics and their markdown files. */
  clearMessages(): void {
    this.#db.exec(
      'DELETE FROM messages; DELETE FROM segments; DELETE FROM round_summaries; DELETE FROM archived_rounds;',
    );
    this.#db
      .prepare(
        "DELETE FROM conversation_meta WHERE key IN ('longContextDay', 'longContextStartRound', 'clearBaseRound', 'visibleFromRound')",
      )
      .run();
  }

  /**
   * Clear all full rounds and the UI-visible transcript, keeping only the
   * latest `limit` round summaries. The kept summaries become the baseline
   * that future model contexts start from.
   */
  clearFullRoundsKeepSummaries(limit = 20): {
    kept: number;
    removed: number;
    baseRound: number;
  } {
    const keep = Math.max(0, Math.trunc(limit));
    const summaries = this.listRoundSummaries();
    const kept = keep === 0 ? [] : summaries.slice(-keep);
    const keptIndices = new Set(kept.map((summary) => summary.roundIndex));
    this.#db.exec('DELETE FROM messages; DELETE FROM segments;');
    if (keptIndices.size === 0) {
      this.#db.exec('DELETE FROM round_summaries');
    } else {
      for (const summary of summaries) {
        if (keptIndices.has(summary.roundIndex)) continue;
        this.#db.prepare('DELETE FROM round_summaries WHERE round_index = ?').run(summary.roundIndex);
      }
    }
    const baseRound = Math.max(kept.at(-1)?.roundIndex ?? 0, this.maxArchivedRound());
    this.setMeta('clearBaseRound', String(baseRound));
    this.#db
      .prepare(
        "DELETE FROM conversation_meta WHERE key IN ('longContextDay', 'longContextStartRound', 'visibleFromRound')",
      )
      .run();
    return {
      kept: kept.length,
      removed: summaries.length - kept.length,
      baseRound,
    };
  }

  // ---------- topic tasks ----------

  /** Follow-up tasks, in global append order. Completed tasks are hidden by default. */
  listTopicTasks(options: ListTopicTasksOptions = {}): TopicTask[] {
    const clauses: string[] = [];
    const values: string[] = [];
    if (options.topicSlug !== undefined) {
      clauses.push('topic_slug = ?');
      values.push(options.topicSlug);
    }
    if (options.kind !== undefined) {
      clauses.push('kind = ?');
      values.push(options.kind);
    }
    if (options.includeDone !== true) clauses.push("status NOT IN ('done', 'cancelled')");
    const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
    const rows = this.#db
      .prepare(`SELECT * FROM topic_tasks${where} ORDER BY position ASC, rowid ASC`)
      .all(...values) as unknown as TaskRow[];
    return rows.map(toTask);
  }

  topicTask(id: string): TopicTask | undefined {
    const row = this.#db.prepare('SELECT * FROM topic_tasks WHERE id = ?').get(id) as unknown as
      | TaskRow
      | undefined;
    return row === undefined ? undefined : toTask(row);
  }

  addTopicTask(input: {
    topicSlug: string;
    title: string;
    detail?: string;
    sourceMessageId?: string;
    kind?: TopicTaskKind;
    followUpAt?: string;
    dueAt?: string;
  }): TopicTask {
    const topic = this.topic(input.topicSlug);
    if (topic === undefined) throw new KolorStateError(`unknown topic "${input.topicSlug}"`);
    const kind = normalizeTaskKind(input.kind);
    const title = normalizeTaskTitle(input.title);
    const detail = normalizeTaskDetail(input.detail);
    const dueAt = normalizeTaskDueAt(input.dueAt, kind);
    const followUpAt = normalizeTaskFollowUpAt(input.followUpAt, kind);
    const next = this.#db
      .prepare('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM topic_tasks')
      .get() as unknown as { next?: number } | undefined;
    const position = Number(next?.next ?? 1);
    const now = new Date().toISOString();
    const id = `task_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const sourceMessageId = input.sourceMessageId?.trim();
    this.#db
      .prepare(
        `INSERT INTO topic_tasks
          (id, topic_slug, kind, title, detail, status, position, follow_up_at, due_at, source_message_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        topic.slug,
        kind,
        title,
        detail,
        position,
        followUpAt,
        dueAt,
        sourceMessageId === undefined || sourceMessageId === '' ? null : sourceMessageId,
        now,
        now,
      );
    return this.topicTask(id) as TopicTask;
  }

  updateTopicTask(
    id: string,
    patch: {
      title?: string;
      detail?: string;
      status?: TopicTaskStatus;
      followUpAt?: string;
      dueAt?: string;
    },
  ): TopicTask | undefined {
    const current = this.topicTask(id);
    if (current === undefined) return undefined;
    const title = patch.title === undefined ? current.title : normalizeTaskTitle(patch.title);
    const detail = patch.detail === undefined ? current.detail : normalizeTaskDetail(patch.detail);
    const status = patch.status === undefined ? current.status : normalizeTaskStatus(patch.status);
    const followUpAt =
      patch.followUpAt === undefined
        ? (current.followUpAt ?? null)
        : normalizeTaskFollowUpAt(patch.followUpAt, current.kind);
    const dueAt =
      patch.dueAt === undefined
        ? (current.dueAt ?? null)
        : normalizeTaskDueAt(patch.dueAt, current.kind);
    if (
      title === current.title &&
      detail === current.detail &&
      status === current.status &&
      followUpAt === (current.followUpAt ?? null) &&
      dueAt === (current.dueAt ?? null)
    ) {
      return current;
    }
    this.#db
      .prepare(
        'UPDATE topic_tasks SET title = ?, detail = ?, status = ?, follow_up_at = ?, due_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(title, detail, status, followUpAt, dueAt, new Date().toISOString(), id);
    return this.topicTask(id);
  }

  /** Delete a task. A running scheduled task cannot be cancelled, but its row is gone. */
  deleteTopicTask(id: string): boolean {
    const result = this.#db.prepare('DELETE FROM topic_tasks WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  addNotification(input: {
    content: string;
    title?: string;
    source?: NotificationSource;
  }): NotificationRecord {
    const content = input.content.trim();
    if (content === '') throw new KolorStateError('notification content must not be empty');
    if (Array.from(content).length > MAX_NOTIFICATION_CONTENT) {
      throw new KolorStateError(
        `notification content must be at most ${MAX_NOTIFICATION_CONTENT} characters`,
      );
    }
    const title = (input.title ?? '').trim();
    if (Array.from(title).length > MAX_NOTIFICATION_TITLE) {
      throw new KolorStateError(
        `notification title must be at most ${MAX_NOTIFICATION_TITLE} characters`,
      );
    }
    const source = normalizeNotificationSource(input.source);
    const now = new Date().toISOString();
    const id = `notice_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    this.#db
      .prepare(
        'INSERT INTO notifications (id, title, content, source, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, title, content, source, now);
    return { id, title, content, source, createdAt: now };
  }

  listNotifications(limit = 200): NotificationRecord[] {
    const count = Math.max(1, Math.min(500, Math.trunc(limit)));
    const rows = this.#db
      .prepare(
        'SELECT id, title, content, source, created_at FROM notifications ORDER BY created_at DESC, rowid DESC LIMIT ?',
      )
      .all(count) as unknown as NotificationRow[];
    return rows.map(toNotification);
  }

  deleteNotification(id: string): boolean {
    const result = this.#db.prepare('DELETE FROM notifications WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  clearNotifications(): number {
    const result = this.#db.prepare('DELETE FROM notifications').run();
    return Number(result.changes);
  }

  upsertRoundSummary(input: {
    roundIndex: number;
    dayKey: string;
    summary: string;
    userCategory?: 'user' | 'time';
  }): RoundSummary {
    const roundIndex = Math.trunc(input.roundIndex);
    const dayKey = input.dayKey.trim();
    const summary = input.summary.trim();
    const userCategory = normalizeUserCategory(input.userCategory) ?? null;
    if (!Number.isInteger(roundIndex) || roundIndex < 1) {
      throw new KolorStateError('roundIndex must be a positive integer');
    }
    if (dayKey === '') throw new KolorStateError('dayKey must not be empty');
    if (summary === '') throw new KolorStateError('summary must not be empty');
    const now = new Date().toISOString();
    this.#db
      .prepare(
        `INSERT INTO round_summaries (round_index, day_key, summary, user_category, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(round_index) DO UPDATE SET
           day_key = excluded.day_key,
           summary = excluded.summary,
           user_category = COALESCE(excluded.user_category, round_summaries.user_category),
           created_at = excluded.created_at`,
      )
      .run(roundIndex, dayKey, summary, userCategory, now);
    return this.roundSummary(roundIndex) as RoundSummary;
  }

  roundSummary(roundIndex: number): RoundSummary | undefined {
    const row = this.#db
      .prepare('SELECT * FROM round_summaries WHERE round_index = ?')
      .get(roundIndex) as unknown as RoundSummaryRow | undefined;
    return row === undefined ? undefined : toRoundSummary(row);
  }

  /** Fill in the category of a summary created before categories were stored. */
  setRoundSummaryCategory(roundIndex: number, category: 'user' | 'time'): void {
    this.#db
      .prepare('UPDATE round_summaries SET user_category = ? WHERE round_index = ?')
      .run(normalizeUserCategory(category) ?? null, Math.trunc(roundIndex));
  }

  listRoundSummaries(): RoundSummary[] {
    const rows = this.#db
      .prepare('SELECT * FROM round_summaries ORDER BY round_index ASC')
      .all() as unknown as RoundSummaryRow[];
    return rows.map(toRoundSummary);
  }

  markRoundCompressed(roundIndex: number, at: Date = new Date()): void {
    this.#db
      .prepare(
        'UPDATE round_summaries SET compressed_at = ? WHERE round_index = ? AND compressed_at IS NULL',
      )
      .run(at.toISOString(), roundIndex);
  }

  searchRoundSummaries(query: string, limit = 200): RoundSummary[] {
    const text = query.trim();
    if (text === '') return [];
    const count = Math.max(1, Math.min(500, Math.trunc(limit)));
    const rows = this.#db
      .prepare(
        `SELECT * FROM round_summaries
         WHERE summary LIKE ? COLLATE NOCASE
         ORDER BY round_index DESC
         LIMIT ?`,
      )
      .all(`%${text}%`, count) as unknown as RoundSummaryRow[];
    return rows.map(toRoundSummary);
  }

  clearRoundSummaries(): void {
    this.#db.exec('DELETE FROM round_summaries');
  }

  /** Keep only the newest `keep` summaries; full messages are untouched. */
  trimRoundSummaries(keep = 20): { kept: number; removed: number } {
    const limit = Math.max(0, Math.trunc(keep));
    const summaries = this.listRoundSummaries();
    const kept = limit === 0 ? [] : summaries.slice(-limit);
    const keptIndices = new Set(kept.map((summary) => summary.roundIndex));
    for (const summary of summaries) {
      if (keptIndices.has(summary.roundIndex)) continue;
      this.#db.prepare('DELETE FROM round_summaries WHERE round_index = ?').run(summary.roundIndex);
    }
    return { kept: kept.length, removed: summaries.length - kept.length };
  }

  /** Preserve one round's full messages before /clear removes them from view. */
  archiveRound(roundIndex: number, messages: readonly AgentMessage[]): void {
    this.#db
      .prepare(
        `INSERT INTO archived_rounds (round_index, messages_json, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(round_index) DO UPDATE SET
           messages_json = excluded.messages_json,
           created_at = excluded.created_at`,
      )
      .run(Math.trunc(roundIndex), JSON.stringify(messages), new Date().toISOString());
  }

  archivedRound(roundIndex: number): AgentMessage[] | undefined {
    const row = this.#db
      .prepare('SELECT messages_json FROM archived_rounds WHERE round_index = ?')
      .get(roundIndex) as unknown as { messages_json: string } | undefined;
    if (row === undefined) return undefined;
    try {
      const parsed = JSON.parse(row.messages_json) as AgentMessage[];
      return Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  maxArchivedRound(): number {
    const row = this.#db
      .prepare('SELECT COALESCE(MAX(round_index), 0) AS max FROM archived_rounds')
      .get() as unknown as { max?: number } | undefined;
    return Number(row?.max ?? 0);
  }

  meta(key: string): string | undefined {
    const row = this.#db
      .prepare('SELECT value FROM conversation_meta WHERE key = ?')
      .get(key) as unknown as { value: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.#db
      .prepare(
        'INSERT INTO conversation_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  segment(id: string): Segment | undefined {    const row = this.#db.prepare('SELECT * FROM segments WHERE id = ?').get(id) as unknown as
      | SegmentRow
      | undefined;
    return row === undefined ? undefined : toSegment(row);
  }

  /** Full state for the single-conversation UI. */
  view(): ConversationView {
    return {
      topics: this.listTopics(),
      segments: this.listSegments(),
      messages: this.listMessages(),
    };
  }

  messageCount(): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS count FROM messages').get() as unknown as {
      count: number;
    };
    return Number(row.count);
  }

  close(): void {
    this.#db.close();
  }
}

function normalizeTopicName(name: string): string {
  if (typeof name !== 'string') throw new KolorStateError('topic name must be a string');
  const trimmed = name.trim();
  if (trimmed === '') throw new KolorStateError('topic name must not be empty');
  if (Array.from(trimmed).length > MAX_TOPIC_NAME) {
    throw new KolorStateError(`topic name must be at most ${MAX_TOPIC_NAME} characters`);
  }
  return trimmed;
}

function normalizeSlug(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function toTopic(row: TopicRow): Topic {
  return {
    slug: row.slug,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSegment(row: SegmentRow): Segment {
  return {
    id: row.id,
    topicSlug: row.topic_slug,
    topics: parseSegmentTopics(row.topics_json, row.topic_slug),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    memorySignature: row.memory_signature,
    ...(row.memory_file === null ? {} : { memoryFile: row.memory_file }),
  };
}

function parseSegmentTopics(value: string, primary: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    parsed = [];
  }
  return normalizeSegmentTopics(Array.isArray(parsed) ? parsed : [], primary);
}

function normalizeSegmentTopics(topics: readonly unknown[], primary: string): string[] {
  const out: string[] = [];
  for (const value of [primary, ...topics]) {
    if (typeof value !== 'string') continue;
    const slug = value.trim();
    if (slug === '' || out.includes(slug)) continue;
    out.push(slug);
  }
  return out;
}

function toMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    segmentId: row.segment_id,
    topicSlug: row.topic_slug,
    role: row.role as AgentMessage['role'],
    message: JSON.parse(row.data_json) as AgentMessage,
    createdAt: row.created_at,
  };
}

function toRoundSummary(row: RoundSummaryRow): RoundSummary {
  const userCategory = normalizeUserCategory(row.user_category ?? undefined);
  return {
    roundIndex: Number(row.round_index),
    dayKey: row.day_key,
    summary: row.summary,
    ...(userCategory === undefined ? {} : { userCategory }),
    createdAt: row.created_at,
    ...(row.compressed_at === null ? {} : { compressedAt: row.compressed_at }),
  };
}

function normalizeUserCategory(value: string | undefined): 'user' | 'time' | undefined {
  return value === 'user' || value === 'time' ? value : undefined;
}

function toNotification(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    source: normalizeNotificationSource(row.source),
    createdAt: row.created_at,
  };
}

function normalizeNotificationSource(value: string | undefined): NotificationSource {
  if (
    value === 'chat' ||
    value === 'heartbeat' ||
    value === 'scheduled' ||
    value === 'other'
  ) {
    return value;
  }
  return 'other';
}

function toTask(row: TaskRow): TopicTask {
  return {
    id: row.id,
    topicSlug: row.topic_slug,
    kind: normalizeTaskKind(row.kind),
    title: row.title,
    detail: row.detail,
    status: normalizeTaskStatus(row.status),
    position: Number(row.position),
    ...(row.follow_up_at === null ? {} : { followUpAt: row.follow_up_at }),
    ...(row.due_at === null ? {} : { dueAt: row.due_at }),
    ...(row.source_message_id === null ? {} : { sourceMessageId: row.source_message_id }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeTaskKind(value: string | undefined): TopicTaskKind {
  if (value === undefined || value === '') return 'followup';
  if ((TASK_KINDS as readonly string[]).includes(value)) return value as TopicTaskKind;
  throw new KolorStateError(`task kind must be one of ${TASK_KINDS.join(', ')}`);
}

function normalizeTaskDueAt(value: string | undefined, kind: TopicTaskKind): string | null {
  if (kind !== 'scheduled') return null;
  const raw = value?.trim();
  if (raw === undefined || raw === '') {
    throw new KolorStateError('a scheduled task needs dueAt');
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new KolorStateError('task dueAt must be a valid ISO timestamp');
  }
  return date.toISOString();
}

function normalizeTaskFollowUpAt(
  value: string | undefined,
  kind: TopicTaskKind,
): string | null {
  if (kind !== 'followup') return null;
  const raw = value?.trim();
  if (raw === undefined || raw === '') {
    throw new KolorStateError('a follow-up project needs followUpAt');
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new KolorStateError('project followUpAt must be a valid ISO timestamp');
  }
  return date.toISOString();
}

function normalizeTaskTitle(value: string): string {
  const title = value.trim();
  if (title === '') throw new KolorStateError('task title must not be empty');
  if (Array.from(title).length > MAX_TASK_TITLE) {
    throw new KolorStateError(`task title must be at most ${MAX_TASK_TITLE} characters`);
  }
  return title;
}

function normalizeTaskDetail(value: string | undefined): string {
  const detail = (value ?? '').trim();
  if (Array.from(detail).length > MAX_TASK_DETAIL) {
    throw new KolorStateError(`task detail must be at most ${MAX_TASK_DETAIL} characters`);
  }
  return detail;
}

function normalizeTaskStatus(value: string): TopicTaskStatus {
  if ((TASK_STATUSES as readonly string[]).includes(value)) return value as TopicTaskStatus;
  throw new KolorStateError(`task status must be one of ${TASK_STATUSES.join(', ')}`);
}

/** Resolve the default database path for callers that only have a home. */
export function conversationDbPath(home?: string): string {
  return home === undefined
    ? join(resolveKolorHome(), 'agent', 'conversation.db')
    : join(home, 'agent', 'conversation.db');
}

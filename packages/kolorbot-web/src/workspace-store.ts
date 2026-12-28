import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentMessage } from 'kolocore-agent-loop';

/** A directory the user registered as a KolorCore workspace. */
export interface WorkspaceInfo {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
}

export interface ChatInfo {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  preview: string;
  /** Latest user-requested `/compact` summary, if the chat has been compressed. */
  compactedSummary?: string;
  compactedAt?: string;
  /** Number of older messages represented by the current compacted summary. */
  compactedMessageCount: number;
}

export interface StoredChatMessage {
  id: string;
  chatId: string;
  role: string;
  message: AgentMessage;
  createdAt: string;
}

export interface ChatNotification {
  id: string;
  chatId?: string;
  title?: string;
  content: string;
  source: string;
  createdAt: string;
}

/** `<workspace>/.kolorcore/chats.db` — all chats of one workspace live here. */
export function workspaceDbPath(workspace: string): string {
  return join(workspace, '.kolorcore', 'chats.db');
}

/**
 * Move the first-version `.kolorbot/chats.db` into the new `.kolorcore`
 * directory once, so upgrading does not hide existing chats. The old
 * directory belongs to this app only; if the new directory already exists
 * the database files are copied without overwriting anything.
 */
function migrateLegacyWorkspaceData(workspace: string): void {
  const legacyDir = join(workspace, '.kolorbot');
  const legacyDb = join(legacyDir, 'chats.db');
  const currentDir = join(workspace, '.kolorcore');
  const currentDb = join(currentDir, 'chats.db');
  if (existsSync(currentDb) || !existsSync(legacyDb)) return;
  if (!existsSync(currentDir)) {
    try {
      renameSync(legacyDir, currentDir);
      return;
    } catch {
      // Fall through to a byte-for-byte copy when the directory cannot move.
    }
  }
  mkdirSync(currentDir, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${legacyDb}${suffix}`)) {
      copyFileSync(`${legacyDb}${suffix}`, `${currentDb}${suffix}`);
    }
  }
}

/**
 * Registry of user-selected workspaces. It lives under KolorCore's home
 * directory, never inside a workspace. Deleting a registration never deletes
 * the directory or its `.kolorbot` data.
 */
export class WorkspaceRegistry {
  readonly path: string;

  constructor(home: string) {
    this.path = join(home, 'workspaces.json');
  }

  list(): WorkspaceInfo[] {
    return this.#read().sort((left, right) =>
      right.lastOpenedAt.localeCompare(left.lastOpenedAt),
    );
  }

  get(id: string): WorkspaceInfo | undefined {
    return this.#read().find((workspace) => workspace.id === id);
  }

  add(inputPath: string, inputName?: string): WorkspaceInfo {
    const raw = inputPath.trim().replace(/^"(.*)"$/, '$1');
    if (raw === '') throw new Error('workspace path is required');
    let canonical: string;
    try {
      canonical = realpathSync(resolve(raw));
    } catch {
      throw new Error(`workspace directory does not exist: ${raw}`);
    }
    if (!statSync(canonical).isDirectory()) {
      throw new Error(`workspace path is not a directory: ${raw}`);
    }
    const same = (left: string, right: string): boolean =>
      process.platform === 'win32'
        ? left.toLowerCase() === right.toLowerCase()
        : left === right;
    const existing = this.#read().find((workspace) => same(workspace.path, canonical));
    if (existing !== undefined) {
      return this.touch(existing.id);
    }
    // Fail early when the directory is not writable for its database.
    const db = new WorkspaceChatStore(canonical);
    db.close();
    const now = new Date().toISOString();
    const name = (inputName ?? '').trim() || basename(canonical) || canonical;
    const workspace: WorkspaceInfo = {
      id: `ws_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      name,
      path: canonical,
      createdAt: now,
      lastOpenedAt: now,
    };
    const list = this.#read();
    list.push(workspace);
    this.#write(list);
    return workspace;
  }

  touch(id: string): WorkspaceInfo {
    const list = this.#read();
    const workspace = list.find((entry) => entry.id === id);
    if (workspace === undefined) throw new Error(`unknown workspace "${id}"`);
    workspace.lastOpenedAt = new Date().toISOString();
    this.#write(list);
    return workspace;
  }

  rename(id: string, name: string): WorkspaceInfo | undefined {
    const trimmed = name.trim();
    if (trimmed === '') throw new Error('workspace name must not be empty');
    if (Array.from(trimmed).length > 80) throw new Error('workspace name is too long');
    const list = this.#read();
    const workspace = list.find((entry) => entry.id === id);
    if (workspace === undefined) return undefined;
    workspace.name = trimmed;
    this.#write(list);
    return workspace;
  }

  remove(id: string): boolean {
    const list = this.#read();
    const next = list.filter((entry) => entry.id !== id);
    if (next.length === list.length) return false;
    this.#write(next);
    return true;
  }

  #read(): WorkspaceInfo[] {
    if (!existsSync(this.path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown;
      const entries =
        parsed !== null && typeof parsed === 'object' && Array.isArray((parsed as { workspaces?: unknown }).workspaces)
          ? (parsed as { workspaces: unknown[] }).workspaces
          : [];
      const out: WorkspaceInfo[] = [];
      for (const entry of entries) {
        if (entry === null || typeof entry !== 'object') continue;
        const value = entry as Record<string, unknown>;
        if (
          typeof value.id === 'string' &&
          typeof value.path === 'string' &&
          typeof value.name === 'string' &&
          typeof value.createdAt === 'string' &&
          typeof value.lastOpenedAt === 'string'
        ) {
          out.push({
            id: value.id,
            name: value.name,
            path: value.path,
            createdAt: value.createdAt,
            lastOpenedAt: value.lastOpenedAt,
          });
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  #write(workspaces: WorkspaceInfo[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, workspaces }, null, 2), 'utf8');
    renameSync(temp, this.path);
  }
}

interface ChatRow {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  compacted_summary: string | null;
  compacted_through_rowid: number | null;
  compacted_at: string | null;
}

interface MessageRow {
  id: string;
  chat_id: string;
  role: string;
  data_json: string;
  created_at: string;
}

interface NotificationRow {
  id: string;
  chat_id: string | null;
  title: string;
  content: string;
  source: string;
  created_at: string;
}

/**
 * SQLite storage for every chat belonging to one workspace.
 *
 * Only chat/session state lives here: chats, their messages and notifications.
 * Summaries, history archives and persona data intentionally have no tables.
 */
export class WorkspaceChatStore {
  readonly path: string;
  readonly #db: DatabaseSync;

  constructor(workspace: string) {
    migrateLegacyWorkspaceData(workspace);
    this.path = workspaceDbPath(workspace);
    mkdirSync(dirname(this.path), { recursive: true });
    this.#db = new DatabaseSync(this.path);
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA busy_timeout = 5000');
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        role TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_chat ON chat_messages(chat_id, created_at);
      CREATE TABLE IF NOT EXISTS chat_notifications (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'other',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_notifications_created ON chat_notifications(created_at);
    `);
    const chatColumns = this.#db.prepare('PRAGMA table_info(chats)').all() as unknown as Array<{
      name: string;
    }>;
    if (!chatColumns.some((column) => column.name === 'compacted_summary')) {
      this.#db.exec('ALTER TABLE chats ADD COLUMN compacted_summary TEXT');
    }
    if (!chatColumns.some((column) => column.name === 'compacted_through_rowid')) {
      this.#db.exec('ALTER TABLE chats ADD COLUMN compacted_through_rowid INTEGER');
    }
    if (!chatColumns.some((column) => column.name === 'compacted_at')) {
      this.#db.exec('ALTER TABLE chats ADD COLUMN compacted_at TEXT');
    }
  }

  listChats(): ChatInfo[] {
    const rows = this.#db
      .prepare('SELECT * FROM chats ORDER BY updated_at DESC, rowid DESC')
      .all() as unknown as ChatRow[];
    return rows.map((row) => this.#chatInfo(row));
  }

  chat(id: string): ChatInfo | undefined {
    const row = this.#db.prepare('SELECT * FROM chats WHERE id = ?').get(id) as unknown as
      | ChatRow
      | undefined;
    return row === undefined ? undefined : this.#chatInfo(row);
  }

  requireChat(id: string): ChatInfo {
    const chat = this.chat(id);
    if (chat === undefined) throw new Error(`unknown chat "${id}"`);
    return chat;
  }

  createChat(name = '新会话'): ChatInfo {
    const now = new Date().toISOString();
    const id = `chat_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    this.#db
      .prepare('INSERT INTO chats (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, name.trim() || '新会话', now, now);
    return this.requireChat(id);
  }

  renameChat(id: string, name: string): ChatInfo | undefined {
    const trimmed = name.trim();
    if (trimmed === '') throw new Error('chat name must not be empty');
    const result = this.#db
      .prepare('UPDATE chats SET name = ?, updated_at = ? WHERE id = ?')
      .run(trimmed, new Date().toISOString(), id);
    return Number(result.changes) === 0 ? undefined : this.chat(id);
  }

  deleteChat(id: string): boolean {
    this.#db.exec('BEGIN');
    try {
      this.#db.prepare('DELETE FROM chat_messages WHERE chat_id = ?').run(id);
      const result = this.#db.prepare('DELETE FROM chats WHERE id = ?').run(id);
      this.#db.exec('COMMIT');
      return Number(result.changes) > 0;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  listMessages(
    chatId: string,
    options: { sinceCompaction?: boolean } = {},
  ): StoredChatMessage[] {
    const chat = this.requireChat(chatId);
    const rows =
      options.sinceCompaction === true && chat.compactedSummary !== undefined
        ? (this.#db
            .prepare(
              `SELECT * FROM chat_messages
               WHERE chat_id = ? AND rowid > COALESCE(
                 (SELECT compacted_through_rowid FROM chats WHERE id = ?), -1
               )
               ORDER BY created_at ASC, rowid ASC`,
            )
            .all(chatId, chatId) as unknown as MessageRow[])
        : (this.#db
            .prepare(
              'SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY created_at ASC, rowid ASC',
            )
            .all(chatId) as unknown as MessageRow[]);
    return rows.map(toStoredChatMessage);
  }

  /** Largest message rowid for a chat, used as the `/compact` boundary. */
  latestMessageRowId(chatId: string): number | undefined {
    this.requireChat(chatId);
    const row = this.#db
      .prepare('SELECT MAX(rowid) AS row_id FROM chat_messages WHERE chat_id = ?')
      .get(chatId) as { row_id?: number | null } | undefined;
    return row?.row_id === null || row?.row_id === undefined ? undefined : Number(row.row_id);
  }

  /**
   * Replace the canonical context of a chat with a cumulative summary through
   * the given message. Original messages are kept on disk for audit and for
   * future compaction passes; they are simply no longer sent to the model.
   */
  compactChat(
    chatId: string,
    summary: string,
    throughRowId: number,
    at: string = new Date().toISOString(),
  ): ChatInfo {
    this.requireChat(chatId);
    const text = summary.trim();
    if (text === '') throw new Error('compaction summary must not be empty');
    this.#db
      .prepare(
        `UPDATE chats
         SET compacted_summary = ?, compacted_through_rowid = ?, compacted_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(text, throughRowId, at, at, chatId);
    return this.requireChat(chatId);
  }

  appendMessages(chatId: string, messages: readonly AgentMessage[]): StoredChatMessage[] {
    const chat = this.requireChat(chatId);
    const now = new Date();
    const stored: StoredChatMessage[] = [];
    const insert = this.#db.prepare(
      'INSERT INTO chat_messages (id, chat_id, role, data_json, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const [index, message] of messages.entries()) {
      const createdAt = new Date(now.getTime() + index).toISOString();
      const id = `msg_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
      insert.run(id, chatId, message.role, JSON.stringify(message), createdAt);
      stored.push({ id, chatId, role: message.role, message, createdAt });
    }
    let name = chat.name;
    if ((name === '新会话' || name.trim() === '') && chat.messageCount === 0) {
      const first = messages.find((message) => message.role === 'user');
      if (first !== undefined && typeof first.content === 'string') {
        name = titleFromMessage(first.content);
        this.#db.prepare('UPDATE chats SET name = ? WHERE id = ?').run(name, chatId);
      }
    }
    const lastAt = stored.at(-1)?.createdAt ?? now.toISOString();
    this.#db.prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(lastAt, chatId);
    return stored;
  }

  // ---------- notifications (kept as a workspace-level inbox) ----------

  addNotification(input: {
    content: string;
    title?: string;
    source: string;
    chatId?: string;
  }): ChatNotification {
    const id = `notice_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const now = new Date().toISOString();
    this.#db
      .prepare(
        'INSERT INTO chat_notifications (id, chat_id, title, content, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, input.chatId ?? null, input.title ?? '', input.content, input.source, now);
    return {
      id,
      ...(input.chatId === undefined ? {} : { chatId: input.chatId }),
      ...(input.title === undefined || input.title === '' ? {} : { title: input.title }),
      content: input.content,
      source: input.source,
      createdAt: now,
    };
  }

  listNotifications(limit = 200): ChatNotification[] {
    const rows = this.#db
      .prepare('SELECT * FROM chat_notifications ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(limit) as unknown as NotificationRow[];
    return rows.map(toNotification);
  }

  deleteNotification(id: string): boolean {
    const result = this.#db.prepare('DELETE FROM chat_notifications WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  clearNotifications(): number {
    const result = this.#db.prepare('DELETE FROM chat_notifications').run();
    return Number(result.changes);
  }

  close(): void {
    this.#db.close();
  }

  #chatInfo(row: ChatRow): ChatInfo {
    const count = this.#db
      .prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id = ?')
      .get(row.id) as { count?: number } | undefined;
    const firstUser = this.#db
      .prepare(
        "SELECT data_json FROM chat_messages WHERE chat_id = ? AND role = 'user' ORDER BY created_at ASC, rowid ASC LIMIT 1",
      )
      .get(row.id) as { data_json?: string } | undefined;
    let compactedMessageCount = 0;
    if (row.compacted_through_rowid !== null) {
      const compacted = this.#db
        .prepare(
          'SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id = ? AND rowid <= ?',
        )
        .get(row.id, row.compacted_through_rowid) as { count?: number } | undefined;
      compactedMessageCount = Number(compacted?.count ?? 0);
    }
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messageCount: Number(count?.count ?? 0),
      preview: previewOf(firstUser?.data_json),
      ...(row.compacted_summary === null || row.compacted_summary === ''
        ? {}
        : { compactedSummary: row.compacted_summary }),
      ...(row.compacted_at === null ? {} : { compactedAt: row.compacted_at }),
      compactedMessageCount,
    };
  }
}

function toStoredChatMessage(row: MessageRow): StoredChatMessage {
  return {
    id: row.id,
    chatId: row.chat_id,
    role: row.role,
    message: JSON.parse(row.data_json) as AgentMessage,
    createdAt: row.created_at,
  };
}

function toNotification(row: NotificationRow): ChatNotification {
  return {
    id: row.id,
    ...(row.chat_id === null ? {} : { chatId: row.chat_id }),
    ...(row.title === '' ? {} : { title: row.title }),
    content: row.content,
    source: row.source,
    createdAt: row.created_at,
  };
}

function previewOf(dataJson: string | undefined): string {
  if (dataJson === undefined) return '';
  try {
    const message = JSON.parse(dataJson) as { content?: unknown };
    if (typeof message.content !== 'string') return '';
    const stripped = message.content
      .replace(/<system-skills>[\s\S]*?<\/system-skills>\s*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return stripped.length <= 120 ? stripped : `${stripped.slice(0, 120)}…`;
  } catch {
    return '';
  }
}

function titleFromMessage(content: string): string {
  const cleaned = content
    .replace(/<system-skills>[\s\S]*?<\/system-skills>\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '') return '新会话';
  const chars = Array.from(cleaned);
  return chars.length <= 32 ? chars.join('') : `${chars.slice(0, 32).join('')}…`;
}

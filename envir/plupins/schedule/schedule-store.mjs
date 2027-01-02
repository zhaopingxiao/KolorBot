import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const TASK_TYPES = ['once', 'chain', 'frequency', 'code'];
const TASK_STATUSES = [
    'active',
    'waiting',
    'paused',
    'missed',
    'completed',
];
const CODE_RESULTS = ['true', 'false', 'error', 'timeout'];
const MAX_TASK_NAME = 200;
const MAX_INSTRUCTION = 8000;
const MAX_CODE = 100_000;
/**
 * Persistent trigger tasks kept beside the conversation.
 *
 * The main conversation owns scheduling tools, but the scheduler must survive
 * restarts and must not be tied to a single process lifetime. It shares the
 * conversation SQLite file with its own connection, and all mutations are
 * persisted as they happen.
 */
export class ScheduleStore {
    path;
    #db;
    constructor(path) {
        this.path = path;
        mkdirSync(dirname(path), { recursive: true });
        this.#db = new DatabaseSync(path);
        this.#db.exec('PRAGMA journal_mode = WAL');
        this.#db.exec('PRAGMA busy_timeout = 5000');
        this.#db.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        instruction TEXT NOT NULL,
        status TEXT NOT NULL,
        next_at TEXT,
        every_minutes INTEGER,
        code TEXT,
        method TEXT,
        trigger_count INTEGER NOT NULL DEFAULT 0,
        skip_count INTEGER NOT NULL DEFAULT 0,
        last_triggered_at TEXT,
        last_skipped_at TEXT,
        last_skip_reason TEXT,
        wait_reason TEXT,
        code_failures INTEGER NOT NULL DEFAULT 0,
        code_true_streak INTEGER NOT NULL DEFAULT 0,
        code_cooldown_until TEXT,
        last_checked_at TEXT,
        last_result TEXT,
        last_error TEXT,
        repair_pending INTEGER NOT NULL DEFAULT 0,
        repair_requested_at TEXT,
        repair_delivered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_status ON scheduled_tasks(status);
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_next_at ON scheduled_tasks(next_at);
      CREATE TABLE IF NOT EXISTS schedule_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
        const columns = this.#db
            .prepare('PRAGMA table_info(scheduled_tasks)')
            .all();
        if (!columns.some((column) => column.name === 'code_true_streak')) {
            this.#db.exec('ALTER TABLE scheduled_tasks ADD COLUMN code_true_streak INTEGER NOT NULL DEFAULT 0');
        }
        if (!columns.some((column) => column.name === 'chat_id')) {
            this.#db.exec('ALTER TABLE scheduled_tasks ADD COLUMN chat_id TEXT');
        }
    }
    create(input) {
        const type = normalizeType(input.type);
        const name = normalizeName(input.name);
        const instruction = normalizeInstruction(input.instruction);
        const nextAt = normalizeOptionalIso(input.nextAt);
        const everyMinutes = normalizeEveryMinutes(input.everyMinutes);
        const code = normalizeOptionalCode(input.code);
        const method = normalizeOptionalMethod(input.method);
        if (type === 'once' || type === 'chain') {
            if (nextAt === undefined)
                throw new Error(`${type} tasks require a trigger time`);
        }
        if (type === 'frequency' && everyMinutes === undefined) {
            throw new Error('frequency tasks require every_minutes');
        }
        if (type === 'code') {
            if (code === undefined)
                throw new Error('code tasks require code');
            if (method === undefined)
                throw new Error('code tasks require a method name');
        }
        const id = `sched_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
        const now = new Date().toISOString();
        this.#db
            .prepare(`INSERT INTO scheduled_tasks
          (id, chat_id, type, name, instruction, status, next_at, every_minutes, code, method,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`)
            .run(id, input.chatId ?? null, type, name, instruction, nextAt ?? null, everyMinutes ?? null, code ?? null, method ?? null, now, now);
        return this.task(id);
    }
    task(id) {
        const row = this.#db
            .prepare('SELECT * FROM scheduled_tasks WHERE id = ?')
            .get(id);
        return row === undefined ? undefined : toTask(row);
    }
    list(options = {}) {
        const conditions = [];
        if (options.includeCompleted !== true)
            conditions.push("status != 'completed'");
        if (options.chatId !== undefined)
            conditions.push('chat_id = ?');
        const where = conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`;
        const params = options.chatId === undefined ? [] : [options.chatId];
        const rows = this.#db
            .prepare(`SELECT * FROM scheduled_tasks${where}
         ORDER BY
           CASE WHEN next_at IS NULL THEN 1 ELSE 0 END,
           next_at ASC,
           created_at ASC`)
            .all(...params);
        return rows.map(toTask);
    }
    /** Active time-based tasks that are due at or before `now`. */
    dueTimeTasks(now = new Date().toISOString()) {
        const rows = this.#db
            .prepare(`SELECT * FROM scheduled_tasks
         WHERE status = 'active'
           AND type IN ('once', 'chain', 'frequency')
           AND next_at IS NOT NULL
           AND next_at <= ?
         ORDER BY next_at ASC, created_at ASC`)
            .all(now);
        return rows.map(toTask);
    }
    /** Active code tasks, including ones currently cooling down after failures. */
    activeCodeTasks() {
        const rows = this.#db
            .prepare(`SELECT * FROM scheduled_tasks
         WHERE status = 'active' AND type = 'code'
         ORDER BY created_at ASC`)
            .all();
        return rows.map(toTask);
    }
    /** Code tasks that asked the main conversation to repair them. */
    repairTasks() {
        const rows = this.#db
            .prepare(`SELECT * FROM scheduled_tasks
         WHERE type = 'code' AND status = 'active' AND repair_pending = 1
         ORDER BY repair_requested_at ASC, created_at ASC`)
            .all();
        return rows.map(toTask);
    }
    update(id, patch) {
        const current = this.task(id);
        if (current === undefined)
            return undefined;
        const fields = [];
        const values = [];
        const set = (column, value) => {
            fields.push(`${column} = ?`);
            values.push(value);
        };
        if (patch.name !== undefined)
            set('name', normalizeName(patch.name));
        if (patch.instruction !== undefined)
            set('instruction', normalizeInstruction(patch.instruction));
        if (patch.status !== undefined)
            set('status', normalizeStatus(patch.status));
        if (patch.nextAt !== undefined)
            set('next_at', normalizeNullableIso(patch.nextAt));
        if (patch.everyMinutes !== undefined) {
            set('every_minutes', patch.everyMinutes === null ? null : normalizeEveryMinutes(patch.everyMinutes) ?? null);
        }
        if (patch.code !== undefined)
            set('code', normalizeRequiredCode(patch.code));
        if (patch.method !== undefined)
            set('method', normalizeRequiredMethod(patch.method));
        if (patch.waitReason !== undefined)
            set('wait_reason', normalizeNullableText(patch.waitReason));
        if (patch.codeFailures !== undefined) {
            const value = Math.trunc(patch.codeFailures);
            if (!Number.isFinite(value) || value < 0)
                throw new Error('code failures must be >= 0');
            set('code_failures', value);
        }
        if (patch.codeTrueStreak !== undefined) {
            const value = Math.trunc(patch.codeTrueStreak);
            if (!Number.isFinite(value) || value < 0)
                throw new Error('code true streak must be >= 0');
            set('code_true_streak', value);
        }
        if (patch.codeCooldownUntil !== undefined) {
            set('code_cooldown_until', normalizeNullableIso(patch.codeCooldownUntil));
        }
        if (patch.lastCheckedAt !== undefined)
            set('last_checked_at', normalizeIso(patch.lastCheckedAt));
        if (patch.lastResult !== undefined) {
            set('last_result', patch.lastResult === null ? null : normalizeCodeResult(patch.lastResult));
        }
        if (patch.lastError !== undefined)
            set('last_error', normalizeNullableText(patch.lastError, 4000));
        if (patch.repairPending !== undefined)
            set('repair_pending', patch.repairPending ? 1 : 0);
        if (patch.repairRequestedAt !== undefined) {
            set('repair_requested_at', normalizeNullableIso(patch.repairRequestedAt));
        }
        if (patch.repairDeliveredAt !== undefined) {
            set('repair_delivered_at', normalizeNullableIso(patch.repairDeliveredAt));
        }
        if (fields.length === 0)
            return current;
        set('updated_at', new Date().toISOString());
        this.#db
            .prepare(`UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ?`)
            .run(...values, id);
        return this.task(id);
    }
    recordTriggered(id, at) {
        const timestamp = normalizeIso(at);
        this.#db
            .prepare(`UPDATE scheduled_tasks
         SET trigger_count = trigger_count + 1, last_triggered_at = ?, updated_at = ?
         WHERE id = ?`)
            .run(timestamp, new Date().toISOString(), id);
    }
    recordSkipped(id, at, reason) {
        const timestamp = normalizeIso(at);
        const text = normalizeNullableText(reason, 500) ?? '';
        this.#db
            .prepare(`UPDATE scheduled_tasks
         SET skip_count = skip_count + 1, last_skipped_at = ?, last_skip_reason = ?, updated_at = ?
         WHERE id = ?`)
            .run(timestamp, text, new Date().toISOString(), id);
    }
    delete(id) {
        const result = this.#db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
        return Number(result.changes) > 0;
    }
    /** Remove every task belonging to a deleted chat. */
    deleteForChat(chatId) {
        const result = this.#db.prepare('DELETE FROM scheduled_tasks WHERE chat_id = ?').run(chatId);
        return Number(result.changes);
    }
    /**
     * One-time import from the old core table in `<workspace>/.kolorharness/chats.db`.
     * The old table is left intact. A marker in schedule_meta makes this
     * idempotent even if the user later deletes every migrated task.
     */
    importLegacyFrom(sourcePath) {
        const marker = this.#db
            .prepare("SELECT value FROM schedule_meta WHERE key = 'legacy-imported'")
            .get();
        if (marker !== undefined) return 0;
        if (!existsSync(sourcePath)) {
            this.markLegacyImported();
            return 0;
        }
        const source = new DatabaseSync(sourcePath, { readOnly: true });
        try {
            const table = source
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'scheduled_tasks'")
                .get();
            if (table === undefined) {
                this.markLegacyImported();
                return 0;
            }
            const rows = source.prepare('SELECT * FROM scheduled_tasks').all();
            const columns = new Set(
                this.#db
                    .prepare('PRAGMA table_info(scheduled_tasks)')
                    .all()
                    .map((column) => column.name),
            );
            const before = Number(
                this.#db.prepare('SELECT COUNT(*) AS count FROM scheduled_tasks').get().count,
            );
            this.#db.exec('BEGIN');
            try {
                for (const row of rows) {
                    const names = Object.keys(row).filter((name) => columns.has(name));
                    if (names.length === 0) continue;
                    const placeholders = names.map(() => '?').join(', ');
                    const quoted = names.map((name) => `"${name}"`).join(', ');
                    this.#db
                        .prepare(
                            `INSERT OR IGNORE INTO scheduled_tasks (${quoted}) VALUES (${placeholders})`,
                        )
                        .run(...names.map((name) => row[name]));
                }
                this.markLegacyImported();
                this.#db.exec('COMMIT');
            } catch (error) {
                this.#db.exec('ROLLBACK');
                throw error;
            }
            const after = Number(
                this.#db.prepare('SELECT COUNT(*) AS count FROM scheduled_tasks').get().count,
            );
            return after - before;
        } finally {
            source.close();
        }
    }
    markLegacyImported() {
        this.#db
            .prepare(
                "INSERT OR REPLACE INTO schedule_meta (key, value) VALUES ('legacy-imported', ?)",
            )
            .run(new Date().toISOString());
    }
    close() {
        this.#db.close();
    }
}
function normalizeType(value) {
    if (typeof value !== 'string' || !TASK_TYPES.includes(value)) {
        throw new Error('task type must be once, chain, frequency or code');
    }
    return value;
}
function normalizeStatus(value) {
    if (typeof value !== 'string' || !TASK_STATUSES.includes(value)) {
        throw new Error('invalid task status');
    }
    return value;
}
function normalizeCodeResult(value) {
    if (typeof value !== 'string' || !CODE_RESULTS.includes(value)) {
        throw new Error('invalid code result');
    }
    return value;
}
function normalizeName(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '')
        throw new Error('task name must not be empty');
    if (Array.from(text).length > MAX_TASK_NAME) {
        throw new Error(`task name must be at most ${MAX_TASK_NAME} characters`);
    }
    return text;
}
function normalizeInstruction(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text === '')
        throw new Error('task instruction must not be empty');
    if (Array.from(text).length > MAX_INSTRUCTION) {
        throw new Error(`task instruction must be at most ${MAX_INSTRUCTION} characters`);
    }
    return text;
}
function normalizeOptionalText(value, max = 500) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    if (text === '')
        return undefined;
    return Array.from(text).length > max ? Array.from(text).slice(0, max).join('') : text;
}
function normalizeNullableText(value, max = 500) {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== 'string')
        return null;
    const text = value.trim();
    if (text === '')
        return null;
    return Array.from(text).length > max ? Array.from(text).slice(0, max).join('') : text;
}
function normalizeIso(value) {
    if (typeof value !== 'string' || value.trim() === '')
        throw new Error('invalid time');
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()))
        throw new Error(`invalid time "${value}"`);
    return date.toISOString();
}
function normalizeOptionalIso(value) {
    if (value === undefined || value === null || value === '')
        return undefined;
    return normalizeIso(value);
}
function normalizeNullableIso(value) {
    if (value === null || value === undefined || value === '')
        return null;
    return normalizeIso(value);
}
function normalizeEveryMinutes(value) {
    if (value === undefined || value === null)
        return undefined;
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 525_600) {
        throw new Error('every_minutes must be an integer between 1 and 525600');
    }
    return n;
}
function normalizeOptionalCode(value) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    if (text === '')
        return undefined;
    if (text.length > MAX_CODE)
        throw new Error(`code must be at most ${MAX_CODE} characters`);
    return text;
}
function normalizeRequiredCode(value) {
    const text = normalizeOptionalCode(value);
    if (text === undefined)
        throw new Error('code must not be empty');
    return text;
}
function normalizeOptionalMethod(value) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    if (text === '')
        return undefined;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(text))
        throw new Error('method must be a valid identifier');
    return text;
}
function normalizeRequiredMethod(value) {
    const text = normalizeOptionalMethod(value);
    if (text === undefined)
        throw new Error('method must not be empty');
    return text;
}
function toTask(row) {
    const task = {
        id: row.id,
        ...(row.chat_id === null || row.chat_id === '' ? {} : { chatId: row.chat_id }),
        type: row.type,
        name: row.name,
        instruction: row.instruction,
        status: row.status,
        triggerCount: Number(row.trigger_count),
        skipCount: Number(row.skip_count),
        codeFailures: Number(row.code_failures),
        codeTrueStreak: Number(row.code_true_streak),
        repairPending: Number(row.repair_pending) === 1,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
    if (row.next_at !== null)
        task.nextAt = row.next_at;
    if (row.every_minutes !== null)
        task.everyMinutes = Number(row.every_minutes);
    if (row.code !== null)
        task.code = row.code;
    if (row.method !== null)
        task.method = row.method;
    if (row.last_triggered_at !== null)
        task.lastTriggeredAt = row.last_triggered_at;
    if (row.last_skipped_at !== null)
        task.lastSkippedAt = row.last_skipped_at;
    if (row.last_skip_reason !== null)
        task.lastSkipReason = row.last_skip_reason;
    if (row.wait_reason !== null)
        task.waitReason = row.wait_reason;
    if (row.code_cooldown_until !== null)
        task.codeCooldownUntil = row.code_cooldown_until;
    if (row.last_checked_at !== null)
        task.lastCheckedAt = row.last_checked_at;
    if (row.last_result !== null)
        task.lastResult = row.last_result;
    if (row.last_error !== null)
        task.lastError = row.last_error;
    if (row.repair_requested_at !== null)
        task.repairRequestedAt = row.repair_requested_at;
    if (row.repair_delivered_at !== null)
        task.repairDeliveredAt = row.repair_delivered_at;
    return task;
}

const TASK_TYPES = ['once', 'chain', 'frequency', 'code'];
/**
 * Tools that let the owning chat create and manage the four trigger types.
 *
 * The scheduler itself never runs an agent: every trigger is delivered as a
 * `task` system notice in the owning chat, exactly like the user-facing
 * design requires.
 */
export function createScheduleTools(store, options = {}) {
    const now = options.now ?? (() => new Date());
    const changed = () => options.onChanged?.();
    const owned = (id) => {
        const task = store.task(id);
        if (task === undefined)
            return undefined;
        if (options.chatId !== undefined && task.chatId !== options.chatId)
            return undefined;
        return task;
    };
    return [
        {
            name: 'schedule_create',
            description: 'Create a scheduled follow-up task. There are four types: once (single time), chain (AI chooses the next time after each trigger), frequency (fixed interval), and code (Node.js condition checked every minute; run `method` and trigger when it returns true). Every type only posts a system "task" notice into the chat that created it when triggered; none run in the background. If that chat is busy at trigger time, the trigger is skipped. All times are local unless an ISO offset is supplied. Use schedule_list first if you need the current time.',
            inputSchema: {
                type: 'object',
                properties: {
                    type: {
                        type: 'string',
                        enum: ['once', 'chain', 'frequency', 'code'],
                        description: 'Trigger type.',
                    },
                    name: { type: 'string', description: 'Short task name.' },
                    instruction: {
                        type: 'string',
                        description: 'What the owning chat should do when this trigger fires. Do not include the user wording; this is the follow-up instruction.',
                    },
                    at: {
                        type: 'string',
                        description: 'Trigger time: ISO 8601 with offset (e.g. 2026-12-19T15:00:00+08:00) or local YYYY-MM-DD HH:mm[:ss]. Required for once/chain; optional first trigger for frequency.',
                    },
                    after_minutes: {
                        type: 'integer',
                        description: 'Alternative to at: trigger this many minutes from now. For frequency, this sets the first occurrence.',
                    },
                    every_minutes: {
                        type: 'integer',
                        description: 'Required for frequency: repeat every N minutes (1 to 525600).',
                    },
                    code: {
                        type: 'string',
                        description: 'Required for code: CommonJS module source. Export a named method, e.g. module.exports = { check: async (context) => { return true; } }. The method receives { taskId, name, instruction, now, workspace } and may use Node built-ins, require and fetch. It runs once a minute in a worker with a 40 second timeout; only an exact boolean true triggers. It should be a pure condition check. Ten consecutive true results pause it for ten minutes and ask you to repair it.',
                    },
                    method: {
                        type: 'string',
                        description: 'Required for code: name of the exported function to call.',
                    },
                },
                required: ['type', 'name', 'instruction'],
                additionalProperties: false,
            },
            concurrency: 'exclusive',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const type = args.type;
                    if (typeof type !== 'string' || !TASK_TYPES.includes(type)) {
                        return { content: 'type must be once, chain, frequency or code.', isError: true };
                    }
                    const name = requiredString(args.name, 'name');
                    const instruction = requiredString(args.instruction, 'instruction');
                    const taskType = type;
                    const at = optionalString(args.at);
                    const after = optionalMinutes(args.after_minutes, 'after_minutes');
                    const every = optionalMinutes(args.every_minutes, 'every_minutes');
                    const code = optionalString(args.code);
                    const method = optionalString(args.method);
                    if (at !== undefined && after !== undefined) {
                        return { content: 'Use either at or after_minutes, not both.', isError: true };
                    }
                    const current = now();
                    let nextAt;
                    if (taskType === 'once' || taskType === 'chain') {
                        if (at === undefined && after === undefined) {
                            return { content: `${taskType} tasks require at or after_minutes.`, isError: true };
                        }
                        nextAt = resolveFutureAt(at, after, current);
                    }
                    else if (taskType === 'frequency') {
                        if (every === undefined) {
                            return { content: 'frequency tasks require every_minutes.', isError: true };
                        }
                        if (at !== undefined || after !== undefined) {
                            nextAt = resolveFutureAt(at, after, current);
                        }
                        else {
                            nextAt = new Date(current.getTime() + every * 60_000).toISOString();
                        }
                    }
                    else if (at !== undefined || after !== undefined || every !== undefined) {
                        return { content: 'code tasks do not use at, after_minutes or every_minutes.', isError: true };
                    }
                    const task = store.create({
                        ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
                        type: taskType,
                        name,
                        instruction,
                        ...(nextAt === undefined ? {} : { nextAt }),
                        ...(every === undefined ? {} : { everyMinutes: every }),
                        ...(code === undefined ? {} : { code }),
                        ...(method === undefined ? {} : { method }),
                    });
                    changed();
                    return { content: `Created schedule [${task.id}]: ${describeTask(task)}` };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
        {
            name: 'schedule_list',
            description: 'List the scheduled follow-up tasks and the current local time. Use this before creating relative schedules or when you need a task ID. Completed tasks are hidden unless include_completed is true.',
            inputSchema: {
                type: 'object',
                properties: {
                    include_completed: {
                        type: 'boolean',
                        description: 'Include completed tasks too.',
                    },
                },
                additionalProperties: false,
            },
            concurrency: 'parallel',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const tasks = store.list({
                        includeCompleted: args.include_completed === true,
                        ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
                    });
                    return {
                        content: JSON.stringify({
                            now: formatLocal(now()),
                            now_iso: now().toISOString(),
                            timezone: localTimezone(),
                            tasks: tasks.map((task) => taskView(task, false)),
                        }, null, 2),
                    };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
        {
            name: 'schedule_get',
            description: 'Read one scheduled task, including its full code for code tasks. Use this before repairing code.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Schedule id, e.g. sched_ab12cd34ef56.' },
                },
                required: ['id'],
                additionalProperties: false,
            },
            concurrency: 'parallel',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const id = requiredString(args.id, 'id');
                    const task = owned(id);
                    if (task === undefined)
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    return { content: JSON.stringify(taskView(task, true), null, 2) };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
        {
            name: 'schedule_update',
            description: 'Update a scheduled task. For a chain trigger after following up, set at (or after_minutes) to schedule its next run, or call schedule_complete instead. For a code task, replace code/method to repair it; this resets the streak and cooldown. Use status="paused"/"active" to pause or resume. Completed tasks cannot be updated.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Schedule id.' },
                    name: { type: 'string' },
                    instruction: { type: 'string' },
                    at: {
                        type: 'string',
                        description: 'Next trigger time: ISO 8601 with offset or local YYYY-MM-DD HH:mm[:ss].',
                    },
                    after_minutes: {
                        type: 'integer',
                        description: 'Next trigger time relative to now; cannot be combined with at.',
                    },
                    every_minutes: {
                        type: 'integer',
                        description: 'New frequency interval for frequency tasks.',
                    },
                    code: { type: 'string', description: 'Replacement CommonJS source for a code task.' },
                    method: { type: 'string', description: 'Replacement method name for a code task.' },
                    status: {
                        type: 'string',
                        enum: ['active', 'paused'],
                        description: 'Pause or resume the task.',
                    },
                },
                required: ['id'],
                additionalProperties: false,
            },
            concurrency: 'exclusive',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const id = requiredString(args.id, 'id');
                    const task = owned(id);
                    if (task === undefined)
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    if (task.status === 'completed') {
                        return { content: 'Completed schedules cannot be updated.', isError: true };
                    }
                    const hasAt = args.at !== undefined;
                    const hasAfter = args.after_minutes !== undefined;
                    if (hasAt && hasAfter) {
                        return { content: 'Use either at or after_minutes, not both.', isError: true };
                    }
                    const current = now();
                    const patch = {};
                    if (args.name !== undefined)
                        patch.name = requiredString(args.name, 'name');
                    if (args.instruction !== undefined) {
                        patch.instruction = requiredString(args.instruction, 'instruction');
                    }
                    if (args.every_minutes !== undefined) {
                        if (task.type !== 'frequency') {
                            return { content: 'every_minutes is only valid for frequency tasks.', isError: true };
                        }
                        patch.everyMinutes = requiredMinutes(args.every_minutes, 'every_minutes');
                    }
                    if (hasAt || hasAfter) {
                        if (task.type === 'code') {
                            return { content: 'Code tasks do not have a next-trigger time.', isError: true };
                        }
                        const nextAt = resolveFutureAt(optionalString(args.at), optionalMinutes(args.after_minutes, 'after_minutes'), current);
                        patch.nextAt = nextAt;
                    }
                    if (args.code !== undefined || args.method !== undefined) {
                        if (task.type !== 'code') {
                            return { content: 'code and method are only valid for code tasks.', isError: true };
                        }
                        if (args.code !== undefined)
                            patch.code = requiredString(args.code, 'code');
                        if (args.method !== undefined)
                            patch.method = requiredString(args.method, 'method');
                        patch.codeFailures = 0;
                        patch.codeTrueStreak = 0;
                        patch.codeCooldownUntil = null;
                        patch.repairPending = false;
                        patch.lastError = null;
                    }
                    if (args.status !== undefined) {
                        if (args.status !== 'active' && args.status !== 'paused') {
                            return { content: 'status must be active or paused.', isError: true };
                        }
                        const nextStatus = args.status;
                        if (nextStatus === 'active') {
                            if (task.type === 'once' || task.type === 'chain') {
                                const nextAt = patch.nextAt ?? task.nextAt;
                                if (nextAt === undefined) {
                                    return {
                                        content: 'Cannot activate this task without a future trigger time. Supply at or after_minutes.',
                                        isError: true,
                                    };
                                }
                            }
                            if (task.type === 'frequency') {
                                const nextAt = patch.nextAt ?? task.nextAt;
                                if (nextAt === undefined) {
                                    return {
                                        content: 'Cannot activate this frequency task without a next trigger time.',
                                        isError: true,
                                    };
                                }
                            }
                        }
                        patch.status = nextStatus;
                    }
                    else if (patch.nextAt !== undefined && (task.type === 'chain' || task.type === 'once')) {
                        if (task.status === 'waiting' || task.status === 'missed')
                            patch.status = 'active';
                    }
                    if (Object.keys(patch).length === 0) {
                        return { content: 'No changes supplied.', isError: true };
                    }
                    const updated = store.update(id, patch);
                    if (updated === undefined)
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    changed();
                    return { content: `Updated schedule [${updated.id}]: ${describeTask(updated)}` };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
        {
            name: 'schedule_complete',
            description: 'Finish and remove a scheduled task from the active list. Use this when a chain task is done, or when the user says a scheduled follow-up is no longer needed. It will never trigger again.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Schedule id.' },
                },
                required: ['id'],
                additionalProperties: false,
            },
            concurrency: 'exclusive',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const id = requiredString(args.id, 'id');
                    const task = owned(id);
                    if (task === undefined)
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    if (task.status === 'completed') {
                        return { content: `Schedule [${id}] is already completed.` };
                    }
                    store.update(id, {
                        status: 'completed',
                        nextAt: null,
                        waitReason: '由 AI 标记完成。',
                        repairPending: false,
                    });
                    changed();
                    return { content: `Completed schedule [${id}]. It will not trigger again.` };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
        {
            name: 'schedule_delete',
            description: 'Delete a scheduled task outright. Use schedule_complete if the task finished normally; use schedule_delete to remove it.',
            inputSchema: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Schedule id.' },
                },
                required: ['id'],
                additionalProperties: false,
            },
            concurrency: 'exclusive',
            execute: (input) => {
                try {
                    const args = asRecord(input);
                    const id = requiredString(args.id, 'id');
                    if (owned(id) === undefined)
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    if (!store.delete(id))
                        return { content: `Unknown schedule "${id}".`, isError: true };
                    changed();
                    return { content: `Deleted schedule [${id}].` };
                }
                catch (error) {
                    return { content: errorMessage(error), isError: true };
                }
            },
        },
    ];
}
function resolveFutureAt(at, afterMinutes, now) {
    let date;
    if (afterMinutes !== undefined) {
        date = new Date(now.getTime() + afterMinutes * 60_000);
    }
    else if (at !== undefined) {
        date = parseLocalOrIso(at);
    }
    else {
        throw new Error('a trigger time is required');
    }
    if (!Number.isFinite(date.getTime()))
        throw new Error('trigger time is invalid');
    if (date.getTime() <= now.getTime()) {
        throw new Error('trigger time must be in the future');
    }
    return date.toISOString();
}
function parseLocalOrIso(value) {
    const trimmed = value.trim();
    const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
    if (local !== null) {
        const year = Number(local[1]);
        const month = Number(local[2]);
        const day = Number(local[3]);
        const hour = Number(local[4]);
        const minute = Number(local[5]);
        const second = Number(local[6] ?? '0');
        const date = new Date(year, month - 1, day, hour, minute, second, 0);
        if (date.getFullYear() !== year ||
            date.getMonth() !== month - 1 ||
            date.getDate() !== day ||
            date.getHours() !== hour ||
            date.getMinutes() !== minute ||
            date.getSeconds() !== second) {
            throw new Error(`invalid local time "${value}"`);
        }
        return date;
    }
    return new Date(trimmed);
}
function taskView(task, includeCode) {
    return {
        id: task.id,
        type: task.type,
        name: task.name,
        instruction: task.instruction,
        status: task.status,
        ...(task.nextAt === undefined ? {} : { next_at: task.nextAt }),
        ...(task.everyMinutes === undefined ? {} : { every_minutes: task.everyMinutes }),
        ...(task.method === undefined ? {} : { method: task.method }),
        ...(includeCode && task.code !== undefined ? { code: task.code } : {}),
        trigger_count: task.triggerCount,
        skip_count: task.skipCount,
        ...(task.lastTriggeredAt === undefined ? {} : { last_triggered_at: task.lastTriggeredAt }),
        ...(task.lastSkippedAt === undefined ? {} : { last_skipped_at: task.lastSkippedAt }),
        ...(task.lastSkipReason === undefined ? {} : { last_skip_reason: task.lastSkipReason }),
        ...(task.waitReason === undefined ? {} : { wait_reason: task.waitReason }),
        ...(task.codeFailures > 0 ? { code_failures: task.codeFailures } : {}),
        ...(task.codeTrueStreak > 0 ? { code_true_streak: task.codeTrueStreak } : {}),
        ...(task.codeCooldownUntil === undefined ? {} : { code_cooldown_until: task.codeCooldownUntil }),
        ...(task.lastCheckedAt === undefined ? {} : { last_checked_at: task.lastCheckedAt }),
        ...(task.lastResult === undefined ? {} : { last_result: task.lastResult }),
        ...(task.lastError === undefined ? {} : { last_error: task.lastError }),
        ...(task.repairPending ? { repair_pending: true } : {}),
        created_at: task.createdAt,
        updated_at: task.updatedAt,
    };
}
function describeTask(task) {
    const label = task.type === 'once' ? '单次' : task.type === 'chain' ? '连续' : task.type === 'frequency' ? '频率' : '代码';
    if (task.type === 'code') {
        return `${label}任务，每分钟检查 method="${task.method ?? ''}"；返回 true 时发送 task 通知。`;
    }
    const time = task.nextAt === undefined ? '等待下一次时间' : `下一次 ${formatLocal(new Date(task.nextAt))}`;
    const every = task.type === 'frequency' && task.everyMinutes !== undefined
        ? `，每 ${task.everyMinutes} 分钟`
        : '';
    return `${label}任务${every}，${time}${task.status === 'waiting' ? '（等待 AI 设置下一次时间）' : ''}。`;
}
function asRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value
        : {};
}
function requiredString(value, field) {
    if (typeof value !== 'string' || value.trim() === '')
        throw new Error(`${field} is required.`);
    return value.trim();
}
function optionalString(value) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string')
        throw new Error('expected a string.');
    const text = value.trim();
    return text === '' ? undefined : text;
}
function requiredMinutes(value, field) {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 525_600) {
        throw new Error(`${field} must be an integer between 1 and 525600.`);
    }
    return n;
}
function optionalMinutes(value, field) {
    if (value === undefined || value === null)
        return undefined;
    return requiredMinutes(value, field);
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function formatLocal(date) {
    return date.toLocaleString('sv-SE', { hour12: false });
}
function localTimezone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    catch {
        return 'local';
    }
}

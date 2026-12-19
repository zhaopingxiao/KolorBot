import { runCodeTask, type CodeTaskInput, type CodeTaskRunResult } from './code-task-runner.js';
import type { ScheduleTask, ScheduleStore } from './schedule-store.js';

const MINUTE = 60_000;
const MAX_TIMER_DELAY = 24 * 60 * MINUTE;
const DEFAULT_ERROR_RETRY_MS = 30_000;

/** One code check runs at the start of every minute. */
export const CODE_CHECK_INTERVAL_MS = MINUTE;
/** Consecutive true checks before the code task cools down. */
export const CODE_TRUE_STREAK_LIMIT = 10;
/** How long code checks stop after ten consecutive true results. */
export const CODE_COOLDOWN_MS = 10 * MINUTE;

export type TriggerDeliveryResult = 'sent' | 'busy' | 'error';

export interface TriggerSchedulerOptions {
  store: ScheduleStore;
  /**
   * Deliver a `task` system notice to the main conversation. Return `busy`
   * when the main AI is currently handling a turn; the scheduler must then skip
   * this occurrence without queueing it.
   */
  deliver: (task: ScheduleTask, about: string) => Promise<TriggerDeliveryResult>;
  /** Code-task evaluator. Defaults to the isolated worker implementation. */
  runCode?: (
    input: CodeTaskInput,
    options: { timeoutMs: number; signal: AbortSignal },
  ) => Promise<CodeTaskRunResult>;
  now?: () => Date;
  logger?: (message: string, error?: unknown) => void;
  /** Working directory exposed to code tasks via context.workspace and module paths. */
  workspace?: string;
  /** Test/configuration override; production always checks once a minute. */
  codeCheckIntervalMs?: number;
  codeTimeoutMs?: number;
  codeTrueStreakLimit?: number;
  codeCooldownMs?: number;
  errorRetryMs?: number;
}

type TimeTaskType = 'once' | 'chain' | 'frequency';

/**
 * The single scheduler for the four trigger types.
 *
 * It never runs a background AI agent. When a trigger fires it only delivers a
 * `task` system notice into the main conversation. The main conversation then
 * follows up. If the main AI is busy, the occurrence is skipped (frequency and
 * code tasks naturally continue; a chain becomes `missed` so it is visible
 * rather than silently disappearing).
 *
 * Code tasks are checked at each wall-clock minute. Their method runs in a
 * worker with a 40 second timeout. Ten consecutive true results (with no
 * non-true result in between) pause the task for ten minutes and ask the main
 * conversation to repair the code so it does not keep firing every minute.
 */
export class TriggerScheduler {
  readonly #store: ScheduleStore;
  readonly #deliverNotice: TriggerSchedulerOptions['deliver'];
  readonly #runCode: NonNullable<TriggerSchedulerOptions['runCode']>;
  readonly #now: () => Date;
  readonly #logger?: (message: string, error?: unknown) => void;
  readonly #workspace: string;
  readonly #codeCheckIntervalMs: number;
  readonly #codeTimeoutMs: number;
  readonly #codeTrueStreakLimit: number;
  readonly #codeCooldownMs: number;
  readonly #errorRetryMs: number;

  #timer: NodeJS.Timeout | undefined;
  #ticking = false;
  #started = false;
  #closed = false;
  #nextCodeCheckAt: number | undefined;
  #errorRetryAt: number | undefined;
  #repairInFlight = false;
  #inFlightCode = new Set<string>();
  readonly #codeAbort = new AbortController();

  constructor(options: TriggerSchedulerOptions) {
    this.#store = options.store;
    this.#deliverNotice = options.deliver;
    this.#runCode =
      options.runCode ??
      ((input, runOptions) => runCodeTask(input, { timeoutMs: runOptions.timeoutMs, signal: runOptions.signal }));
    this.#now = options.now ?? (() => new Date());
    this.#logger = options.logger;
    this.#workspace = options.workspace ?? process.cwd();
    this.#codeCheckIntervalMs = positive(options.codeCheckIntervalMs ?? CODE_CHECK_INTERVAL_MS, CODE_CHECK_INTERVAL_MS);
    this.#codeTimeoutMs = positive(options.codeTimeoutMs ?? 40_000, 40_000);
    this.#codeTrueStreakLimit = positiveInt(
      options.codeTrueStreakLimit ?? CODE_TRUE_STREAK_LIMIT,
      CODE_TRUE_STREAK_LIMIT,
    );
    this.#codeCooldownMs = positive(options.codeCooldownMs ?? CODE_COOLDOWN_MS, CODE_COOLDOWN_MS);
    this.#errorRetryMs = positive(options.errorRetryMs ?? DEFAULT_ERROR_RETRY_MS, DEFAULT_ERROR_RETRY_MS);
  }

  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#syncCodeCadence(this.#now());
    this.#schedule();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#codeAbort.abort();
    this.#inFlightCode.clear();
  }

  /** Re-read tasks and re-arm the timer after a task mutation. */
  refresh(): void {
    if (this.#closed || !this.#started) return;
    this.#syncCodeCadence(this.#now());
    this.#schedule();
  }

  nextAt(): string | undefined {
    if (this.#closed || !this.#started) return undefined;
    const next = this.#nextWakeAt(this.#now().getTime());
    return next === undefined ? undefined : new Date(next).toISOString();
  }

  #schedule(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#closed || !this.#started || this.#ticking) return;
    const now = this.#now().getTime();
    const next = this.#nextWakeAt(now);
    if (next === undefined) return;
    const delay = Math.max(0, next - now);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#tick();
    }, Math.min(delay, MAX_TIMER_DELAY));
    this.#timer.unref?.();
  }

  #nextWakeAt(nowMs: number): number | undefined {
    let next: number | undefined;
    const consider = (value: number | undefined): void => {
      if (value === undefined || !Number.isFinite(value)) return;
      if (next === undefined || value < next) next = value;
    };

    consider(this.#errorRetryAt);
    const retryBlocked = this.#errorRetryAt !== undefined && this.#errorRetryAt > nowMs;
    if (!retryBlocked) {
      for (const task of this.#store.list()) {
        if (task.status !== 'active' || task.nextAt === undefined) continue;
        if (task.type === 'code') continue;
        consider(Date.parse(task.nextAt));
      }
    }
    consider(this.#nextCodeCheckAt);
    return next;
  }

  async #tick(): Promise<void> {
    if (this.#closed) return;
    if (this.#ticking) {
      this.#schedule();
      return;
    }
    this.#ticking = true;
    try {
      let now = this.#now();
      if (this.#errorRetryAt !== undefined && now.getTime() >= this.#errorRetryAt) {
        this.#errorRetryAt = undefined;
      }
      const blocked = this.#errorRetryAt !== undefined && now.getTime() < this.#errorRetryAt;
      if (!blocked) {
        await this.#attemptRepairs();
        if (this.#closed) return;
        if (this.#errorRetryAt === undefined) {
          const due = this.#store.dueTimeTasks(now.toISOString());
          for (const snapshot of due) {
            if (this.#closed || this.#errorRetryAt !== undefined) break;
            const current = this.#store.task(snapshot.id);
            if (
              current === undefined ||
              current.status !== 'active' ||
              current.type === 'code' ||
              current.nextAt !== snapshot.nextAt
            ) {
              continue;
            }
            await this.#handleTimeTask(current, this.#now());
          }
        }
      }

      now = this.#now();
      if (this.#nextCodeCheckAt !== undefined && now.getTime() >= this.#nextCodeCheckAt) {
        this.#launchCodeChecks(now);
        this.#nextCodeCheckAt = this.#nextBoundary(now);
      }
    } catch (error) {
      this.#logger?.('trigger scheduler tick failed', error);
    } finally {
      this.#ticking = false;
      this.#syncCodeCadence(this.#now());
      this.#schedule();
    }
  }

  async #handleTimeTask(task: ScheduleTask, now: Date): Promise<void> {
    if (task.type !== 'once' && task.type !== 'chain' && task.type !== 'frequency') return;
    const about = buildTaskNoticeAbout(task, now);
    const result = await this.#deliverWithErrors(task, about);
    if (this.#closed) return;
    const at = this.#now().toISOString();

    if (result === 'error') {
      this.#errorRetryAt = this.#now().getTime() + this.#errorRetryMs;
      return;
    }

    if (task.type === 'once') {
      if (result === 'sent') {
        this.#store.update(task.id, { status: 'completed', nextAt: null, waitReason: null });
        this.#store.recordTriggered(task.id, at);
      } else {
        const reason = '主对话正在处理任务，本次触发未发送通知';
        this.#store.update(task.id, { status: 'completed', nextAt: null, waitReason: reason });
        this.#store.recordSkipped(task.id, at, reason);
      }
      return;
    }

    if (task.type === 'chain') {
      if (result === 'sent') {
        this.#store.update(task.id, {
          status: 'waiting',
          nextAt: null,
          waitReason: '已触发，等待主对话用 schedule_update 设置下一次时间，或用 schedule_complete 完成任务。',
        });
        this.#store.recordTriggered(task.id, at);
      } else {
        const reason = '触发时主对话正在处理任务，通知未发送；请用 schedule_update 设置下一次时间或完成。';
        this.#store.update(task.id, { status: 'missed', nextAt: null, waitReason: reason });
        this.#store.recordSkipped(task.id, at, reason);
      }
      return;
    }

    const nextAt = nextFrequencyAt(task, now);
    if (result === 'sent') {
      if (nextAt === undefined) {
        const reason = '频率任务的 every_minutes 或 next_at 无效。';
        this.#store.update(task.id, { status: 'missed', nextAt: null, waitReason: reason });
        this.#store.recordSkipped(task.id, at, reason);
        this.#logger?.(`frequency task ${task.id} has invalid schedule`);
        return;
      }
      this.#store.update(task.id, { status: 'active', nextAt, waitReason: null });
      this.#store.recordTriggered(task.id, at);
    } else {
      const reason = '主对话正在处理任务，本次触发未发送通知';
      this.#store.update(task.id, { status: 'active', ...(nextAt === undefined ? {} : { nextAt }) });
      this.#store.recordSkipped(task.id, at, reason);
      if (nextAt === undefined) {
        this.#store.update(task.id, {
          status: 'missed',
          nextAt: null,
          waitReason: '频率任务的 every_minutes 或 next_at 无效。',
        });
      }
    }
  }

  async #deliverWithErrors(task: ScheduleTask, about: string): Promise<TriggerDeliveryResult> {
    try {
      return await this.#deliverNotice(task, about);
    } catch (error) {
      this.#logger?.(`failed to deliver task notice for ${task.id}`, error);
      return 'error';
    }
  }

  #syncCodeCadence(now: Date): void {
    if (this.#closed) return;
    const hasCode = this.#store.activeCodeTasks().length > 0;
    if (!hasCode) {
      this.#nextCodeCheckAt = undefined;
      return;
    }
    if (this.#nextCodeCheckAt === undefined) {
      this.#nextCodeCheckAt = this.#nextBoundary(now);
    }
  }

  #nextBoundary(now: Date): number {
    const interval = this.#codeCheckIntervalMs;
    return Math.floor(now.getTime() / interval) * interval + interval;
  }

  #launchCodeChecks(now: Date): void {
    for (const task of this.#store.activeCodeTasks()) {
      if (task.code === undefined || task.method === undefined) continue;
      if (task.codeCooldownUntil !== undefined) {
        const until = Date.parse(task.codeCooldownUntil);
        if (Number.isFinite(until) && until > now.getTime()) continue;
      }
      if (this.#inFlightCode.has(task.id)) continue;

      const snapshot = { code: task.code, method: task.method };
      this.#inFlightCode.add(task.id);
      let pending: Promise<CodeTaskRunResult>;
      try {
        pending = Promise.resolve(
          this.#runCode(
            {
              taskId: task.id,
              name: task.name,
              instruction: task.instruction,
              code: task.code,
              method: task.method,
              now,
              workspace: this.#workspace,
            },
            { timeoutMs: this.#codeTimeoutMs, signal: this.#codeAbort.signal },
          ),
        );
      } catch (error) {
        pending = Promise.resolve({
          triggered: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      void pending
        .then((result) => this.#handleCodeResult(task.id, snapshot, result))
        .catch((error: unknown) =>
          this.#handleCodeResult(task.id, snapshot, {
            triggered: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .finally(() => {
          this.#inFlightCode.delete(task.id);
        });
    }
  }

  async #handleCodeResult(
    id: string,
    snapshot: { code: string; method: string },
    result: CodeTaskRunResult,
  ): Promise<void> {
    if (this.#closed || result.aborted === true) return;
    const current = this.#store.task(id);
    if (current === undefined || current.type !== 'code' || current.status !== 'active') return;
    if (current.code !== snapshot.code || current.method !== snapshot.method) return;

    const now = this.#now();
    const at = now.toISOString();
    if (result.triggered) {
      const streak = current.codeTrueStreak + 1;
      const hitLimit = streak >= this.#codeTrueStreakLimit;
      const cooldownUntil = hitLimit
        ? new Date(now.getTime() + this.#codeCooldownMs).toISOString()
        : null;
      const latest =
        this.#store.update(id, {
          lastCheckedAt: at,
          lastResult: 'true',
          lastError: null,
          codeFailures: 0,
          codeTrueStreak: hitLimit ? 0 : streak,
          codeCooldownUntil: cooldownUntil,
          ...(hitLimit
            ? { repairPending: true, repairRequestedAt: at }
            : {}),
        }) ?? current;
      const delivery = await this.#deliverWithErrors(latest, buildTaskNoticeAbout(latest, now));
      if (this.#closed) return;
      if (delivery === 'sent') {
        this.#store.recordTriggered(id, at);
      } else if (delivery === 'busy') {
        const reason = '主对话正在处理任务，本次代码触发未发送通知';
        this.#store.recordSkipped(id, at, reason);
      } else {
        const reason = '代码触发通知投递失败';
        this.#store.recordSkipped(id, at, reason);
      }
      if (hitLimit) void this.#attemptRepairs();
      return;
    }

    const failures = current.codeFailures + 1;
    const lastResult = result.timedOut === true ? 'timeout' : result.error === undefined ? 'false' : 'error';
    this.#store.update(id, {
      lastCheckedAt: at,
      lastResult,
      lastError: result.error ?? null,
      codeFailures: failures,
      codeTrueStreak: 0,
      codeCooldownUntil: null,
    });
  }

  async #attemptRepairs(): Promise<void> {
    if (this.#closed || this.#repairInFlight) return;
    if (this.#errorRetryAt !== undefined && this.#now().getTime() < this.#errorRetryAt) return;
    this.#repairInFlight = true;
    try {
      for (const snapshot of this.#store.repairTasks()) {
        const task = this.#store.task(snapshot.id);
        if (task === undefined || task.type !== 'code' || task.status !== 'active') continue;
        const result = await this.#deliverWithErrors(
          task,
          buildCodeRepairAbout(
            task,
            this.#now(),
            this.#codeTrueStreakLimit,
            this.#codeCooldownMs,
          ),
        );
        if (this.#closed) return;
        if (result === 'sent') {
          this.#store.update(task.id, {
            repairPending: false,
            repairDeliveredAt: this.#now().toISOString(),
          });
          // One main-conversation notice at a time; the main AI is now busy.
          break;
        }
        if (result === 'error') {
          this.#errorRetryAt = this.#now().getTime() + this.#errorRetryMs;
          break;
        }
        // Busy: leave the repair request pending and try at the next tick.
        break;
      }
    } finally {
      this.#repairInFlight = false;
    }
  }
}

function buildTaskNoticeAbout(task: ScheduleTask, now: Date): string {
  const label = TASK_TYPE_LABELS[task.type] ?? task.type;
  const lines = [
    `系统定时任务「${task.name}」已触发（${label}，ID：${task.id}）。`,
    `当前时间：${formatLocalDateTime(now)}。`,
    `请跟进：${task.instruction}`,
  ];
  if (task.type === 'once') {
    lines.push('这是一次性触发，本次通知后不会再次触发。');
  } else if (task.type === 'chain') {
    lines.push(
      '这是连续触发。处理完本次跟进后，必须调用 schedule_update 设置下一次触发时间，或调用 schedule_complete 结束任务；否则任务保持等待状态。',
    );
  } else if (task.type === 'frequency') {
    lines.push('这是频率触发，任务会继续按设定频率触发；除非用 schedule_complete 或 schedule_delete 停止。');
  } else if (task.type === 'code') {
    lines.push('这是代码条件触发，代码会继续每分钟检查；除非停止或修改代码。');
  }
  lines.push('这是系统通知，不是用户消息。');
  return lines.join('\n');
}

function buildCodeRepairAbout(
  task: ScheduleTask,
  now: Date,
  streakLimit: number,
  cooldownMs: number,
): string {
  const cooldownMinutes = Math.max(1, Math.round(cooldownMs / MINUTE));
  return [
    `代码定时任务「${task.name}」(ID：${task.id}) 连续 ${streakLimit} 次返回 true（期间没有非 true 结果），已暂停 ${cooldownMinutes} 分钟。`,
    `当前时间：${formatLocalDateTime(now)}。`,
    '请修复代码，避免条件持续为 true 时每分钟重复触发：先调用 schedule_get 查看 code 和 method，再用 schedule_update 更新 code，或调用 schedule_complete / schedule_delete 停止任务。',
    '这是系统通知，不是用户消息。',
  ].join('\n');
}

function nextFrequencyAt(task: ScheduleTask, now: Date): string | undefined {
  if (task.nextAt === undefined || task.everyMinutes === undefined) return undefined;
  const base = Date.parse(task.nextAt);
  const step = task.everyMinutes * MINUTE;
  if (!Number.isFinite(base) || !Number.isFinite(step) || step <= 0) return undefined;
  let next = base + step;
  const nowMs = now.getTime();
  if (next <= nowMs) {
    next += Math.floor((nowMs - next) / step) * step + step;
    if (next <= nowMs) next += step;
  }
  return new Date(next).toISOString();
}

function formatLocalDateTime(date: Date): string {
  return date.toLocaleString('sv-SE', { hour12: false });
}

const TASK_TYPE_LABELS: Record<ScheduleTask['type'], string> = {
  once: '单次',
  chain: '连续',
  frequency: '频率',
  code: '代码',
};

function positive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

function positiveInt(value: number, fallback: number): number {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

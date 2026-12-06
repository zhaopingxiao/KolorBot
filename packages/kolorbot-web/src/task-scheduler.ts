import type { ConversationStore, TopicTask } from 'kolorbot-conversation';

const MINUTE = 60_000;
const MAX_TIMER_DELAY = 24 * 60 * MINUTE;
const BUSY_RETRY_MS = MINUTE;

export interface ScheduledTaskSchedulerOptions {
  store: ConversationStore;
  /**
   * Run exactly one scheduled task. Return false when the app is busy and the
   * scheduler should retry shortly without marking the task failed.
   */
  run: (task: TopicTask) => Promise<boolean>;
  now?: () => Date;
  logger?: (message: string, error?: unknown) => void;
}

/**
 * One-shot timers for per-topic `scheduled` tasks.
 *
 * Each due task is marked in_progress, handed to `run`, and must be marked
 * done/blocked by the agent. The timer only ever executes the task it belongs
 * to; follow-up tasks stay on the heartbeat queue.
 */
export class ScheduledTaskScheduler {
  readonly #store: ConversationStore;
  readonly #run: (task: TopicTask) => Promise<boolean>;
  readonly #now: () => Date;
  readonly #logger?: (message: string, error?: unknown) => void;
  #timer: NodeJS.Timeout | undefined;
  #running = false;

  constructor(options: ScheduledTaskSchedulerOptions) {
    this.#store = options.store;
    this.#run = options.run;
    this.#now = options.now ?? (() => new Date());
    this.#logger = options.logger;
  }

  start(): void {
    // A previous process cannot still be running this task; surface it instead
    // of leaving an in_progress row stuck forever.
    for (const task of this.#store.listTopicTasks({ kind: 'scheduled' })) {
      if (task.status !== 'in_progress') continue;
      this.#store.updateTopicTask(task.id, {
        status: 'blocked',
        detail: appendDetail(task.detail, '服务重启时该定时任务仍在执行，已标记为 blocked。'),
      });
    }
    this.refresh();
  }

  close(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** Re-read the store and arm the timer for the next pending scheduled task. */
  refresh(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#running) return;
    const next = this.#nextPending();
    if (next?.dueAt === undefined) return;
    const delay = Math.max(0, Date.parse(next.dueAt) - this.#now().getTime());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#fire();
    }, Math.min(delay, MAX_TIMER_DELAY));
    this.#timer.unref?.();
  }

  isRunning(): boolean {
    return this.#running;
  }

  nextAt(): string | undefined {
    return this.#nextPending()?.dueAt;
  }

  /** True when a pending scheduled task is due now or within `windowMs`. */
  hasDueTask(windowMs = 0, now: Date = this.#now()): boolean {
    const limit = now.getTime() + Math.max(0, windowMs);
    return this.#pending().some((task) => {
      const due = task.dueAt === undefined ? NaN : Date.parse(task.dueAt);
      return Number.isFinite(due) && due <= limit;
    });
  }

  async #fire(): Promise<void> {
    if (this.#running) {
      this.refresh();
      return;
    }
    const task = this.#dueNow();
    if (task === undefined) {
      this.refresh();
      return;
    }

    this.#running = true;
    this.#store.updateTopicTask(task.id, { status: 'in_progress' });
    let ran = false;
    let retry = false;
    try {
      if (this.#store.topicTask(task.id) === undefined) return;
      ran = await this.#run(task);
      if (!ran) {
        this.#store.updateTopicTask(task.id, { status: 'pending' });
        retry = true;
        return;
      }
      const latest = this.#store.topicTask(task.id);
      if (
        latest !== undefined &&
        (latest.status === 'in_progress' || latest.status === 'pending')
      ) {
        this.#store.updateTopicTask(task.id, {
          status: 'blocked',
          detail: appendDetail(latest.detail, '定时任务执行结束，但 agent 没有回写结果。'),
        });
      }
    } catch (error) {
      this.#logger?.(`scheduled task ${task.id} failed`, error);
      const latest = this.#store.topicTask(task.id);
      if (
        latest !== undefined &&
        latest.status !== 'done' &&
        latest.status !== 'cancelled'
      ) {
        this.#store.updateTopicTask(task.id, {
          status: 'blocked',
          detail: appendDetail(
            latest.detail,
            `定时任务执行失败：${error instanceof Error ? error.message : String(error)}`,
          ),
        });
      }
    } finally {
      this.#running = false;
      if (retry) this.#scheduleRetry();
      else this.refresh();
    }
  }

  #scheduleRetry(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#fire();
    }, BUSY_RETRY_MS);
    this.#timer.unref?.();
  }

  #pending(): TopicTask[] {
    return this.#store
      .listTopicTasks({ kind: 'scheduled' })
      .filter(
        (task) =>
          task.status === 'pending' &&
          task.dueAt !== undefined &&
          Number.isFinite(Date.parse(task.dueAt)),
      )
      .sort((left, right) => {
        const due = Date.parse(left.dueAt as string) - Date.parse(right.dueAt as string);
        return due === 0 ? left.position - right.position : due;
      });
  }

  #nextPending(): TopicTask | undefined {
    return this.#pending()[0];
  }

  #dueNow(): TopicTask | undefined {
    const now = this.#now().getTime();
    return this.#pending().find((task) => Date.parse(task.dueAt as string) <= now);
  }
}

function appendDetail(detail: string, note: string): string {
  const base = detail.trim();
  return base === '' ? note : `${base}\n${note}`;
}

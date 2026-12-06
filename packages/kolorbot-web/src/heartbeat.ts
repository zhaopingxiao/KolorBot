import type { ConversationStore } from 'kolorbot-conversation';

const META_KEY = 'heartbeat';
const MINUTE = 60_000;
/** Normal heartbeat period after a heartbeat or a completed user task. */
export const HEARTBEAT_INTERVAL_MS = 50 * MINUTE;

export interface HeartbeatState {
  nextAt?: string;
  lastAt?: string;
  /** Start of the last conversation window that was handed to a heartbeat. */
  checkedAt?: string;
}

export interface HeartbeatSchedulerOptions {
  store: ConversationStore;
  /** Run one heartbeat. Return false when the app is busy and it should retry. */
  run: () => Promise<boolean>;
  now?: () => Date;
  logger?: (message: string, error?: unknown) => void;
}

/**
 * Persisted heartbeat scheduler.
 *
 * The cadence is 50 minutes after the last heartbeat or the last user task. A
 * heartbeat receives the messages stored after `checkedAt`; the server advances
 * that cursor only after the heartbeat finishes successfully.
 */
export class HeartbeatScheduler {
  readonly #store: ConversationStore;
  readonly #run: () => Promise<boolean>;
  readonly #now: () => Date;
  readonly #logger?: (message: string, error?: unknown) => void;
  #timer: NodeJS.Timeout | undefined;
  #running = false;
  #state: HeartbeatState;

  constructor(options: HeartbeatSchedulerOptions) {
    this.#store = options.store;
    this.#run = options.run;
    this.#now = options.now ?? (() => new Date());
    this.#logger = options.logger;
    this.#state = this.#readState();
  }

  /** Start the timer from persisted state. */
  start(): void {
    const now = this.#now();
    if (this.#state.nextAt === undefined) {
      this.#state.nextAt = new Date(now.getTime() + HEARTBEAT_INTERVAL_MS).toISOString();
      this.#writeState();
    }
    this.#schedule(new Date(this.#state.nextAt));
  }

  /** A completed user task restarts the 50-minute quiet period. */
  noteActivity(at: Date = this.#now()): void {
    this.#state.nextAt = new Date(at.getTime() + HEARTBEAT_INTERVAL_MS).toISOString();
    this.#writeState();
    this.#schedule(new Date(this.#state.nextAt));
  }

  nextAt(): string | undefined {
    return this.#state.nextAt;
  }

  lastAt(): string | undefined {
    return this.#state.lastAt;
  }

  isRunning(): boolean {
    return this.#running;
  }

  /** Cursor for the next conversation delta; undefined until the first run. */
  checkedAt(): string | undefined {
    return this.#state.checkedAt;
  }

  /** Advance the conversation cursor after a successful heartbeat. */
  markChecked(at: Date = this.#now()): void {
    this.#state.checkedAt = at.toISOString();
    this.#writeState();
  }

  close(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(at: Date): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    const delay = Math.max(0, at.getTime() - this.#now().getTime());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#fire();
    }, delay);
    this.#timer.unref?.();
  }

  async #fire(): Promise<void> {
    if (this.#running) {
      this.#schedule(new Date(this.#now().getTime() + MINUTE));
      return;
    }

    this.#running = true;
    try {
      const ran = await this.#run();
      this.#state.lastAt = this.#now().toISOString();
      const after = this.#now();
      this.#state.nextAt = new Date(
        after.getTime() + (ran ? HEARTBEAT_INTERVAL_MS : 5 * MINUTE),
      ).toISOString();
      this.#writeState();
      this.#schedule(new Date(this.#state.nextAt));
    } catch (error) {
      this.#logger?.('heartbeat failed', error);
      this.#state.nextAt = new Date(this.#now().getTime() + 5 * MINUTE).toISOString();
      this.#writeState();
      this.#schedule(new Date(this.#state.nextAt));
    } finally {
      this.#running = false;
    }
  }

  #readState(): HeartbeatState {
    const raw = this.#store.meta(META_KEY);
    if (raw === undefined || raw === '') return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed === null || typeof parsed !== 'object') return {};
      const record = parsed as Record<string, unknown>;
      return {
        ...(typeof record.nextAt === 'string' ? { nextAt: record.nextAt } : {}),
        ...(typeof record.lastAt === 'string' ? { lastAt: record.lastAt } : {}),
        ...(typeof record.checkedAt === 'string' ? { checkedAt: record.checkedAt } : {}),
      };
    } catch {
      return {};
    }
  }

  #writeState(): void {
    try {
      this.#store.setMeta(META_KEY, JSON.stringify(this.#state));
    } catch (error) {
      this.#logger?.('could not persist heartbeat state', error);
    }
  }
}

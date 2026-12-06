import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { ConversationStore } from 'kolorbot-conversation';

const META_KEY = 'heartbeat';
const MINUTE = 60_000;
/** Normal heartbeat period after a heartbeat or a completed user task. */
export const HEARTBEAT_INTERVAL_MS = 50 * MINUTE;
/** The nearest heartbeat within this window of an explicit target moves to it. */
export const HEARTBEAT_TARGET_WINDOW_MS = 52 * MINUTE;

export interface HeartbeatTarget {
  kind: 'once' | 'daily';
  /** ISO local instant for a one-time target. */
  at?: string;
  /** Local `HH:mm` for a daily target. */
  time?: string;
}

export interface HeartbeatState {
  nextAt?: string;
  lastAt?: string;
  target?: HeartbeatTarget;
}

export interface HeartbeatToolResult {
  content: string;
  isError?: boolean;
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
 * The normal cadence is 50 minutes after the last heartbeat or the last user
 * task. An explicit `heartbeat_time` target moves the scheduled heartbeat
 * nearest to that target onto the target time (within a 52-minute window).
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
      this.#state.nextAt = this.#planNext(now, new Date(now.getTime() + HEARTBEAT_INTERVAL_MS)).toISOString();
      this.#writeState();
    }
    this.#schedule(new Date(this.#state.nextAt));
  }

  /** A completed user task restarts the 50-minute quiet period. */
  noteActivity(at: Date = this.#now()): void {
    this.#state.nextAt = this.#planNext(
      at,
      new Date(at.getTime() + HEARTBEAT_INTERVAL_MS),
    ).toISOString();
    this.#writeState();
    this.#schedule(new Date(this.#state.nextAt));
  }

  nextAt(): string | undefined {
    return this.#state.nextAt;
  }

  lastAt(): string | undefined {
    return this.#state.lastAt;
  }

  target(): HeartbeatTarget | undefined {
    return this.#state.target;
  }

  /** Schedule a one-off local date/time, or a daily local time. */
  setTarget(input: { date?: string; time: string; daily?: boolean }, at: Date = this.#now()): HeartbeatTarget {
    const time = parseClock(input.time);
    let target: HeartbeatTarget;
    if (input.daily === true) {
      target = { kind: 'daily', time: time.text };
    } else if (input.date !== undefined && input.date.trim() !== '') {
      const date = parseDate(input.date);
      const local = new Date(
        date.getFullYear(),
        date.getMonth(),
        date.getDate(),
        time.hours,
        time.minutes,
        0,
        0,
      );
      if (local.getTime() <= at.getTime()) {
        throw new Error(`heartbeat time ${input.date} ${time.text} is in the past`);
      }
      target = { kind: 'once', at: local.toISOString() };
    } else if (input.daily === false) {
      throw new Error('a one-time heartbeat needs date=YYYY-MM-DD');
    } else {
      // No date and no explicit daily flag means daily.
      target = { kind: 'daily', time: time.text };
    }
    const oldTargetAt = this.#state.target === undefined
      ? undefined
      : this.#targetOccurrence(this.#state.target, at);
    const oldNext = this.#state.nextAt === undefined ? undefined : new Date(this.#state.nextAt);
    const nextWasTarget =
      oldTargetAt !== undefined &&
      oldNext !== undefined &&
      oldNext.getTime() === oldTargetAt.getTime();
    this.#state.target = target;
    // Recompute from the current normal heartbeat, but discard a nextAt that
    // was only moved here by the old target.
    const base = nextWasTarget || oldNext === undefined
      ? new Date(at.getTime() + HEARTBEAT_INTERVAL_MS)
      : oldNext;
    this.#state.nextAt = this.#planNext(at, base).toISOString();
    this.#schedule(new Date(this.#state.nextAt));
    this.#writeState();
    return target;
  }

  /** Remove the explicit target; the normal 50-minute cadence remains. */
  clearTarget(): boolean {
    if (this.#state.target === undefined) return false;
    const now = this.#now();
    const targetAt = this.#targetOccurrence(this.#state.target, now);
    const nextAt = this.#state.nextAt === undefined ? undefined : new Date(this.#state.nextAt);
    this.#state.target = undefined;
    if (
      nextAt !== undefined &&
      targetAt !== undefined &&
      nextAt.getTime() === targetAt.getTime()
    ) {
      this.#state.nextAt = new Date(now.getTime() + HEARTBEAT_INTERVAL_MS).toISOString();
      this.#schedule(new Date(this.#state.nextAt));
    }
    this.#writeState();
    return true;
  }

  close(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /**
   * Pick the heartbeat nearest to the target among the next two normal slots.
   * Only that nearest heartbeat is moved onto the target.
   */
  #planNext(now: Date, nextAt: Date): Date {
    const targetAt = this.#state.target === undefined
      ? undefined
      : this.#targetOccurrence(this.#state.target, now);
    if (targetAt === undefined || targetAt.getTime() <= now.getTime()) return nextAt;
    const following = new Date(nextAt.getTime() + HEARTBEAT_INTERVAL_MS);
    const target = targetAt.getTime();
    const nextDistance = Math.abs(target - nextAt.getTime());
    const followingDistance = Math.abs(target - following.getTime());
    if (nextDistance <= HEARTBEAT_TARGET_WINDOW_MS && nextDistance <= followingDistance) {
      return targetAt;
    }
    return nextAt;
  }

  #targetOccurrence(target: HeartbeatTarget, now: Date): Date | undefined {
    if (target.kind === 'once') {
      if (target.at === undefined) return undefined;
      const at = new Date(target.at);
      return Number.isNaN(at.getTime()) ? undefined : at;
    }
    if (target.time === undefined) return undefined;
    const parsed = parseClockOrUndefined(target.time);
    if (parsed === undefined) return undefined;
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      parsed.hours,
      parsed.minutes,
      0,
      0,
    );
    if (candidate.getTime() <= now.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate;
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
    const now = this.#now();
    const targetAt = this.#state.target === undefined ? undefined : this.#targetOccurrence(this.#state.target, now);
    if (targetAt !== undefined && targetAt.getTime() > now.getTime()) {
      const following = new Date(now.getTime() + HEARTBEAT_INTERVAL_MS);
      const currentDistance = targetAt.getTime() - now.getTime();
      const followingDistance = Math.abs(targetAt.getTime() - following.getTime());
      if (currentDistance <= HEARTBEAT_TARGET_WINDOW_MS && currentDistance <= followingDistance) {
        this.#state.nextAt = targetAt.toISOString();
        this.#writeState();
        this.#schedule(targetAt);
        return;
      }
    }

    this.#running = true;
    try {
      const ran = await this.#run();
      this.#state.lastAt = this.#now().toISOString();
      if (this.#state.target?.kind === 'once') {
        const target = this.#targetOccurrence(this.#state.target, now);
        if (target === undefined || target.getTime() <= this.#now().getTime()) {
          this.#state.target = undefined;
        }
      }
      const after = this.#now();
      const base = new Date(after.getTime() + (ran ? HEARTBEAT_INTERVAL_MS : 5 * MINUTE));
      this.#state.nextAt = (ran ? this.#planNext(after, base) : base).toISOString();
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
        ...(isTarget(record.target) ? { target: record.target } : {}),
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

/** Tools exposed to the heartbeat agent and the normal chat agent. */
export function createHeartbeatTools(scheduler: HeartbeatScheduler): ToolDefinition[] {
  return [
    {
      name: 'heartbeat_time',
      description:
        'Schedule a heartbeat target. Pass time=HH:mm for a daily heartbeat, or date=YYYY-MM-DD and time=HH:mm for one specific day. The heartbeat nearest to the target moves to it when it is within 52 minutes.',
      inputSchema: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Local date YYYY-MM-DD for a one-time target' },
          time: { type: 'string', description: 'Local time HH:mm' },
        },
        required: ['time'],
        additionalProperties: false,
      },
      execute: (input: unknown) => {
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const time = typeof args.time === 'string' ? args.time.trim() : '';
        if (time === '') return { content: 'time is required (HH:mm).', isError: true };
        const date = typeof args.date === 'string' ? args.date.trim() : undefined;
        try {
          const target = scheduler.setTarget(
            date === undefined || date === '' ? { time } : { date, time },
          );
          return {
            content:
              target.kind === 'daily'
                ? `Heartbeat set for every day at ${target.time}.`
                : `Heartbeat set for ${target.at}.`,
          };
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    },
    {
      name: 'heartbeat_break',
      description: 'Cancel the explicit heartbeat_time target; the normal 50-minute heartbeat cadence remains.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      execute: () => ({
        content: scheduler.clearTarget()
          ? 'Heartbeat target cancelled.'
          : 'There is no explicit heartbeat target.',
      }),
    },
  ];
}

function parseClock(value: string): { text: string; hours: number; minutes: number } {
  const text = value.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (match === null) throw new Error('time must be HH:mm');
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) throw new Error('time must be HH:mm');
  return { text: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`, hours, minutes };
}

function parseClockOrUndefined(value: string): { hours: number; minutes: number } | undefined {
  try {
    return parseClock(value);
  } catch {
    return undefined;
  }
}

function parseDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match === null) throw new Error('date must be YYYY-MM-DD');
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    throw new Error('date must be a valid YYYY-MM-DD');
  }
  return date;
}

function isTarget(value: unknown): value is HeartbeatTarget {
  if (value === null || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.kind === 'daily') return typeof record.time === 'string';
  if (record.kind === 'once') return typeof record.at === 'string';
  return false;
}

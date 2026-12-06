import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversationStore } from 'kolorbot-conversation';
import {
  HeartbeatScheduler,
  HEARTBEAT_INTERVAL_MS,
} from '../src/heartbeat.js';

function schedulerAt(now: Date) {
  const meta = new Map<string, string>();
  const store = {
    meta: (key: string) => meta.get(key),
    setMeta: (key: string, value: string) => {
      meta.set(key, value);
    },
  } as unknown as ConversationStore;
  const scheduler = new HeartbeatScheduler({
    store,
    now: () => now,
    run: async () => true,
  });
  return { scheduler, meta };
}

test('heartbeat defaults to 50 minutes after activity', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler } = schedulerAt(now);
  scheduler.start();
  assert.equal(scheduler.nextAt(), new Date(now.getTime() + HEARTBEAT_INTERVAL_MS).toISOString());
  scheduler.noteActivity(new Date(2026, 11, 6, 9, 30, 0));
  assert.equal(
    scheduler.nextAt(),
    new Date(2026, 11, 6, 10, 20, 0).toISOString(),
  );
  scheduler.close();
});

test('a nearby target pulls the heartbeat to that time', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler } = schedulerAt(now);
  scheduler.start();
  const target = scheduler.setTarget({ time: '09:40' });
  assert.deepEqual(target, { kind: 'daily', time: '09:40' });
  assert.equal(scheduler.nextAt(), new Date(2026, 11, 6, 9, 40, 0).toISOString());
  assert.equal(scheduler.clearTarget(), true);
  assert.equal(scheduler.nextAt(), new Date(2026, 11, 6, 9, 50, 0).toISOString());
  assert.equal(scheduler.clearTarget(), false);
  scheduler.close();
});

test('a far target does not disturb the normal cadence', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler } = schedulerAt(now);
  scheduler.start();
  scheduler.setTarget({ time: '13:00' });
  assert.equal(
    scheduler.nextAt(),
    new Date(now.getTime() + HEARTBEAT_INTERVAL_MS).toISOString(),
  );
  assert.deepEqual(scheduler.target(), { kind: 'daily', time: '13:00' });
  assert.throws(
    () => scheduler.setTarget({ date: '2026-12-05', time: '09:00' }),
    /in the past/,
  );
  scheduler.close();
});

test('moves the heartbeat nearest to the target, not always the next one', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler } = schedulerAt(now);
  scheduler.start();
  // 09:50 is 40 minutes from 10:30; the following 10:40 is only 10 minutes
  // away, so the next heartbeat stays at 09:50.
  scheduler.setTarget({ time: '10:30' });
  assert.equal(scheduler.nextAt(), new Date(2026, 11, 6, 9, 50, 0).toISOString());
  // After the 09:50 heartbeat, 10:40 is the nearest slot; it moves to 10:30.
  scheduler.noteActivity(new Date(2026, 11, 6, 9, 50, 0));
  assert.equal(scheduler.nextAt(), new Date(2026, 11, 6, 10, 30, 0).toISOString());
  scheduler.close();
});

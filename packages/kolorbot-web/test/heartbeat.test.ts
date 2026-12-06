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
  const make = () =>
    new HeartbeatScheduler({
      store,
      now: () => now,
      run: async () => true,
    });
  return { scheduler: make(), make, meta };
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

test('checkedAt survives a restart', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler, make } = schedulerAt(now);
  scheduler.start();
  assert.equal(scheduler.checkedAt(), undefined);
  scheduler.markChecked(new Date(2026, 11, 6, 9, 5, 0));
  assert.equal(scheduler.checkedAt(), new Date(2026, 11, 6, 9, 5, 0).toISOString());
  scheduler.close();

  const reopened = make();
  assert.equal(reopened.checkedAt(), new Date(2026, 11, 6, 9, 5, 0).toISOString());
  reopened.close();
});

test('heartbeat no longer stores or exposes a target time', () => {
  const now = new Date(2026, 11, 6, 9, 0, 0);
  const { scheduler, meta } = schedulerAt(now);
  scheduler.start();
  scheduler.noteActivity(new Date(2026, 11, 6, 9, 30, 0));
  const state = JSON.parse(meta.get('heartbeat') ?? '{}') as Record<string, unknown>;
  assert.equal('target' in state, false);
  assert.equal('setTarget' in scheduler, false);
  assert.equal('clearTarget' in scheduler, false);
  assert.equal('target' in scheduler, false);
  scheduler.close();
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createKolorWebServer } from '../src/server.js';
import { finish, textDelta } from './helpers/mock-model.js';

interface CapturedRequest {
  messages: Array<{ role: string; content: unknown }>;
  tools: Array<{ type: string; function: { name: string } }>;
}

async function startModel(): Promise<{
  url: string;
  calls: CapturedRequest[];
  close(): Promise<void>;
}> {
  const calls: CapturedRequest[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: CapturedRequest['messages'];
      tools?: CapturedRequest['tools'];
    };
    calls.push({ messages: body.messages ?? [], tools: body.tools ?? [] });
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    response.write(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: '已跟进这条系统通知。' }, finish_reason: null }],
      })}\n\n`,
    );
    for (const frame of finish('stop')) response.write(`data: ${JSON.stringify(frame)}\n\n`);
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a due schedule posts a task notice and reaches the main conversation', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const home = mkdtempSync(join(tmpdir(), 'kolorbot-schedule-e2e-'));
  const frameRoot = join(home, 'workspace');
  mkdirSync(join(frameRoot, 'daily'), { recursive: true });
  mkdirSync(join(frameRoot, 'memory', 'segment'), { recursive: true });
  const app = await createKolorWebServer({
    home,
    frameRoot,
    startupNotice: false,
    port: 0,
    host: '127.0.0.1',
    apiUrl: model.url,
    apiModelName: 'test-model',
    apiKey: 'sk-test',
  });
  t.after(async () => {
    await app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const task = app.schedules.create({
    type: 'once',
    name: '周报检查',
    instruction: '检查周报是否完成并给出下一步',
    nextAt: new Date(Date.now() - 1000).toISOString(),
  });
  app.triggerScheduler.refresh();

  await waitFor(() => app.schedules.task(task.id)?.status === 'completed', 3000, 'schedule completion');
  await waitFor(async () => {
    const response = await fetch(`${app.url}/api/conversation`);
    const data = (await response.json()) as {
      conversation: { messages: Array<{ message: { role: string; content: unknown } }> };
    };
    return data.conversation.messages.some((entry) => {
      if (entry.message.role !== 'user' || typeof entry.message.content !== 'string') return false;
      try {
        const parsed = JSON.parse(entry.message.content) as { type?: string; name?: string };
        return parsed.type === 'notice' && parsed.name === 'task';
      } catch {
        return false;
      }
    });
  }, 3000, 'task notice in conversation');

  assert.ok(model.calls.length >= 1);
  const first = model.calls[0];
  assert.ok(first?.tools.some((tool) => tool.function.name === 'schedule_create'));
  const system = String(first?.messages.find((message) => message.role === 'system')?.content ?? '');
  assert.match(system, /task is a scheduled trigger notice/);
  assert.match(system, /If this conversation is busy when a trigger fires, that trigger is skipped/);
});

test('schedule API lists, pauses, resumes and deletes tasks; main-busy is skipped', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const home = mkdtempSync(join(tmpdir(), 'kolorbot-schedule-busy-'));
  const frameRoot = join(home, 'workspace');
  mkdirSync(frameRoot, { recursive: true });
  const app = await createKolorWebServer({
    home,
    frameRoot,
    startupNotice: false,
    port: 0,
    host: '127.0.0.1',
    apiUrl: model.url,
    apiModelName: 'test-model',
    apiKey: 'sk-test',
  });
  t.after(async () => {
    await app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const future = app.schedules.create({
    type: 'once',
    name: 'future',
    instruction: 'later',
    nextAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  });
  const list = (await (await fetch(`${app.url}/api/schedules`)).json()) as {
    tasks: Array<{ id: string; status: string }>;
  };
  assert.ok(list.tasks.some((task) => task.id === future.id));

  let response = await fetch(`${app.url}/api/schedules/${future.id}/pause`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal(app.schedules.task(future.id)?.status, 'paused');
  response = await fetch(`${app.url}/api/schedules/${future.id}/resume`, { method: 'POST' });
  assert.equal(response.status, 200);
  assert.equal(app.schedules.task(future.id)?.status, 'active');
  response = await fetch(`${app.url}/api/schedules/${future.id}`, { method: 'DELETE' });
  assert.equal(response.status, 200);
  assert.equal(app.schedules.task(future.id), undefined);

  // Reserve the main conversation with a synthetic run, then make a one-shot
  // due. Its notice must be skipped, not queued.
  const busy = app.runs.begin({ sessionId: 'main', kind: 'chat', prompt: 'test busy main' });
  try {
    const due = app.schedules.create({
      type: 'once',
      name: 'busy single',
      instruction: 'must be skipped',
      nextAt: new Date(Date.now() - 1000).toISOString(),
    });
    app.triggerScheduler.refresh();
    await waitFor(
      () => app.schedules.task(due.id)?.status === 'completed',
      2000,
      'busy skip',
    );
    assert.equal(app.schedules.task(due.id)?.triggerCount, 0);
    assert.equal(app.schedules.task(due.id)?.skipCount, 1);
  } finally {
    app.runs.finish(busy, 'cancelled');
  }
  assert.equal(model.calls.length, 0);
});

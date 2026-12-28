import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createKolorCoreServer, type KolorCoreServer } from '../src/core-server.js';
import { ScheduleStore } from '../src/schedule-store.js';
import { workspaceDbPath } from '../src/workspace-store.js';
import { finish, readSse, startMockModelServer, textDelta, toolCall } from './helpers/mock-model.js';

async function startCoreModel() {
  const model = await startMockModelServer((context) => {
    const messages = context.messages;
    const last = messages.at(-1);
    const lastContent = typeof last?.content === 'string' ? last.content : '';
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    if (system.includes('You compress conversation history')) {
      context.send(textDelta('COMPACTED_SUMMARY: earlier work is summarized'));
      for (const frame of finish('stop')) context.send(frame);
      context.fin();
      return;
    }
    if (last?.role === 'user' && lastContent.includes('WRITE_TOOL')) {
      context.send(
        toolCall({
          id: `call_${context.index}`,
          name: 'write_file',
          arguments: JSON.stringify({ path: 'root-test.txt', content: 'written by core' }),
        }),
      );
      for (const frame of finish('tool_calls')) context.send(frame);
      context.fin();
      return;
    }
    if (last?.role === 'user' && lastContent.includes('CREATE_SCHEDULE')) {
      context.send(
        toolCall({
          id: `call_${context.index}`,
          name: 'schedule_create',
          arguments: JSON.stringify({
            type: 'once',
            name: '核心提醒',
            instruction: '检查核心提醒事项',
            after_minutes: 1,
          }),
        }),
      );
      for (const frame of finish('tool_calls')) context.send(frame);
      context.fin();
      return;
    }
    if (last?.role === 'user' && lastContent.includes('SEND_NOTICE')) {
      context.send(
        toolCall({
          id: `call_${context.index}`,
          name: 'send_notification',
          arguments: JSON.stringify({ title: '来自会话', content: '**保留通知功能**' }),
        }),
      );
      for (const frame of finish('tool_calls')) context.send(frame);
      context.fin();
      return;
    }
    context.send(
      textDelta(
        last?.role === 'tool'
          ? '工具调用完成。'
          : lastContent.includes('"name":"task"')
            ? '已处理定时通知。'
            : '普通回复。',
      ),
    );
    for (const frame of finish('stop')) context.send(frame);
    context.fin();
  });
  return model;
}

async function makeCore(
  t: TestContext,
  modelUrl: string,
  extra: Record<string, unknown> = {},
): Promise<{ app: KolorCoreServer; home: string; workspace: string; cleanup: () => Promise<void> }> {
  const home = mkdtempSync(join(tmpdir(), 'kolocore-e2e-'));
  const workspace = join(home, 'project-a');
  mkdirSync(workspace, { recursive: true });
  // A legacy persona file must have no effect in KolorCore.
  mkdirSync(join(home, 'agent'), { recursive: true });
  writeFileSync(join(home, 'agent', 'AI.md'), 'PERSONA_SENTINEL', 'utf8');
  let app: KolorCoreServer;
  for (;;) {
    app = await createKolorCoreServer({
      home,
      builtinSkillsDir: join(home, 'builtin-skills'),
      port: 0,
      host: '127.0.0.1',
      apiUrl: modelUrl,
      apiModelName: 'core-model',
      apiKey: 'sk-test',
      ...extra,
    });
    // fetch() rejects a few browser-unsafe ports; ask the OS for another one.
    if (![6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080].includes(app.port)) break;
    await app.close();
  }
  const cleanup = async (): Promise<void> => {
    await app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  t.after(cleanup);
  return { app, home, workspace, cleanup };
}

async function callJson(
  app: KolorCoreServer,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; data: any; text: string }> {
  const response = await fetch(`${app.url}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    // non-JSON error body
  }
  return { status: response.status, data, text };
}

async function addWorkspace(app: KolorCoreServer, path: string): Promise<string> {
  const result = await callJson(app, '/api/workspaces', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
  assert.equal(result.status, 201, result.text);
  return result.data.workspace.id as string;
}

async function createChat(app: KolorCoreServer, workspaceId: string): Promise<string> {
  const result = await callJson(app, `/api/workspaces/${workspaceId}/chats`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(result.status, 201, result.text);
  return result.data.chat.id as string;
}

async function sendChat(
  app: KolorCoreServer,
  workspaceId: string,
  chatId: string,
  text: string,
): Promise<unknown[]> {
  const response = await fetch(
    `${app.url}/api/chat?workspace=${encodeURIComponent(workspaceId)}&chat=${encodeURIComponent(chatId)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    },
  );
  if (response.status !== 200) assert.fail(await response.text());
  return readSse(response);
}

async function conversation(
  app: KolorCoreServer,
  workspaceId: string,
  chatId: string,
): Promise<{
  id: string;
  name: string;
  messageCount: number;
  compactedSummary?: string;
  compactedAt?: string;
  compactedMessageCount: number;
  messages: Array<{ role: string; message: any }>;
}> {
  const result = await callJson(
    app,
    `/api/conversation?workspace=${workspaceId}&chat=${chatId}`,
  );
  assert.equal(result.status, 200, result.text);
  return result.data.conversation;
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
  label = 'condition',
): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (await predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test('KolorCore branding is served and removed features have no routes', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const { app } = await makeCore(t, model.url);

  const page = await (await fetch(`${app.url}/`)).text();
  assert.match(page, /<title>KolorCore<\/title>/);
  assert.match(page, /class="brand-name">KolorCore</);
  assert.doesNotMatch(page, /KolorBot|data-page="tasks"|id="agent-card"|id="page-tasks"|历史/);
  assert.match(page, /id="workspace-select"/);
  assert.match(page, /id="chat-list"/);
  // The lone nav entries sit below workspace actions and above chats; the
  // bottom-left gear menu owns the global Skills and Models pages.
  assert.doesNotMatch(page, /data-page="chat"/);
  assert.match(page, /id="settings-toggle"/);
  const sidebarOrder = [
    'id="workspace-delete"',
    'data-page="schedule"',
    'data-page="notifications"',
    'id="new-chat"',
    'id="chat-list"',
    'id="settings-area"',
  ];
  const positions = sidebarOrder.map((token) => page.indexOf(token));
  assert.ok(positions.every((position) => position >= 0), 'all sidebar controls exist');
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'sidebar controls follow the requested order');
  const settingsStart = page.indexOf('id="settings-area"');
  const settingsEnd = page.indexOf('</aside>', settingsStart);
  const settingsMarkup = page.slice(settingsStart, settingsEnd);
  assert.match(settingsMarkup, /id="settings-toggle"/);
  assert.match(settingsMarkup, /data-page="skills"/);
  assert.match(settingsMarkup, /data-page="models"/);
  assert.doesNotMatch(page, /wake|good_morning/);

  for (const path of ['/api/agent', '/api/memory', '/api/tasks']) {
    const response = await fetch(`${app.url}${path}`);
    assert.equal(response.status, 404, `${path} should be gone`);
  }
  const config = (await callJson(app, '/api/config')).data;
  assert.equal(config.version, '0.4.0');
  assert.ok(config.workspaceRegistryPath.endsWith('workspaces.json'));
  assert.equal('frameRoot' in config, false);
  assert.equal('conversationDbPath' in config, false);
  // Global model and skill management remain available without selecting a chat.
  assert.equal((await callJson(app, '/api/providers')).status, 200);
  const skills = await callJson(app, '/api/skills');
  assert.equal(skills.status, 200);
  assert.equal(Array.isArray(skills.data.skills), true);
});

test('workspaces are explicit, chats live in <workspace>/.kolorcore/chats.db, and chats are isolated', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const { app, home, workspace } = await makeCore(t, model.url);

  const initial = await callJson(app, '/api/workspaces');
  assert.deepEqual(initial.data.workspaces, [], 'there is no fixed default workspace');

  const wsA = await addWorkspace(app, workspace);
  const wsBPath = join(home, 'project-b');
  mkdirSync(wsBPath, { recursive: true });
  const wsB = await addWorkspace(app, wsBPath);
  assert.notEqual(wsA, wsB);

  // Registering the same directory twice reuses one workspace.
  const duplicate = await callJson(app, '/api/workspaces', {
    method: 'POST',
    body: JSON.stringify({ path: workspace }),
  });
  assert.equal(duplicate.data.workspace.id, wsA);
  const missing = await callJson(app, '/api/workspaces', {
    method: 'POST',
    body: JSON.stringify({ path: join(home, 'does-not-exist') }),
  });
  assert.equal(missing.status, 400);

  const dbA = workspaceDbPath(workspace);
  assert.equal(dbA, join(realpathSync(workspace), '.kolorcore', 'chats.db'));
  assert.equal(existsSync(dbA), true);
  assert.equal(existsSync(join(home, 'agent', 'conversation-long.db')), false);
  assert.equal(existsSync(join(home, 'agent', 'workspace')), false);

  const chatA1 = await createChat(app, wsA);
  const chatA2 = await createChat(app, wsA);
  const chatB1 = await createChat(app, wsB);
  const listA = (await callJson(app, `/api/workspaces/${wsA}/chats`)).data;
  assert.deepEqual(new Set(listA.chats.map((chat: { id: string }) => chat.id)), new Set([chatA1, chatA2]));

  await sendChat(app, wsA, chatA1, 'WRITE_TOOL 会话一');
  await waitFor(
    async () => (await conversation(app, wsA, chatA1)).messages.length >= 3,
    3000,
    'chat message persistence',
  );
  assert.equal(readFileSync(join(workspace, 'root-test.txt'), 'utf8'), 'written by core');
  assert.equal(existsSync(join(wsBPath, 'root-test.txt')), false);
  const viewA1 = await conversation(app, wsA, chatA1);
  assert.ok(viewA1.messages.some((entry) => entry.role === 'assistant'));
  assert.equal(viewA1.messages.some((entry) => JSON.stringify(entry).includes('WRITE_TOOL')), true);
  assert.deepEqual((await conversation(app, wsA, chatA2)).messages, []);
  assert.deepEqual((await conversation(app, wsB, chatB1)).messages, []);
  assert.equal(viewA1.messages.some((entry) => JSON.stringify(entry).includes('PERSONA_SENTINEL')), false);
  assert.equal(model.calls.some((call) => JSON.stringify(call.messages).includes('PERSONA_SENTINEL')), false);

  // The first model call includes the complete tool catalog for this chat.
  const tools = model.calls[0]?.tools ?? [];
  const names = tools.map((tool) => tool.function.name);
  assert.ok(names.includes('write_file'));
  assert.ok(names.includes('schedule_create'));
  assert.ok(names.includes('send_notification'));
  assert.equal(names.includes('search-do'), false);
  assert.equal(names.includes('read-round'), false);

  const db = new DatabaseSync(dbA, { readOnly: true });
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((row) => row.name);
  db.close();
  assert.ok(tables.includes('chats'));
  assert.ok(tables.includes('chat_messages'));
  assert.equal(tables.includes('round_summaries'), false);
  assert.equal(tables.includes('archived_rounds'), false);

  // Folder selection uses a server-side directory listing, and workspaces can
  // be renamed or unregistered without touching the folder itself.
  const picker = await callJson(
    app,
    `/api/fs/directories?path=${encodeURIComponent(home)}`,
  );
  assert.equal(picker.status, 200);
  assert.equal(picker.data.path, realpathSync(home));
  assert.ok(picker.data.directories.some((entry: { name: string }) => entry.name === 'project-a'));
  assert.ok(picker.data.roots.length >= 1);
  const renamed = await callJson(app, `/api/workspaces/${wsA}`, {
    method: 'PATCH',
    body: JSON.stringify({ name: '项目 A（改昵称）' }),
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.workspace.name, '项目 A（改昵称）');
  assert.equal((await callJson(app, `/api/workspaces/${wsA}/chats`)).data.workspace.name, '项目 A（改昵称）');
  assert.equal((await callJson(app, `/api/workspaces/${wsB}`, { method: 'DELETE' })).status, 200);
  assert.equal(existsSync(wsBPath), true, 'unregistering a workspace keeps its directory');
  assert.equal(existsSync(join(wsBPath, '.kolorcore', 'chats.db')), true);
});

test('legacy .kolorbot workspace data migrates to .kolorcore on first open', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const { app, home } = await makeCore(t, model.url);
  const workspace = join(home, 'legacy-workspace');
  const legacyDir = join(workspace, '.kolorbot');
  mkdirSync(legacyDir, { recursive: true });
  const db = new DatabaseSync(join(legacyDir, 'chats.db'));
  db.exec(`
    CREATE TABLE chats (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE chat_messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL, data_json TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE chat_notifications (id TEXT PRIMARY KEY, chat_id TEXT, title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'other', created_at TEXT NOT NULL);
    INSERT INTO chats VALUES ('chat_legacy000001', '旧会话', '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z');
  `);
  db.close();
  const id = await addWorkspace(app, workspace);
  const chats = await callJson(app, `/api/workspaces/${id}/chats`);
  assert.equal(chats.status, 200);
  assert.equal(chats.data.chats[0]?.name, '旧会话');
  assert.equal(existsSync(join(workspace, '.kolorcore', 'chats.db')), true);
  assert.equal(existsSync(legacyDir), false);
  assert.equal(workspaceDbPath(workspace).endsWith(join('.kolorcore', 'chats.db')), true);
});

test('one chat owns its schedules, and a due task notice is delivered back to that chat', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const { app, home, workspace } = await makeCore(t, model.url);
  const ws = await addWorkspace(app, workspace);
  const chatOne = await createChat(app, ws);
  const chatTwo = await createChat(app, ws);

  await sendChat(app, ws, chatOne, 'CREATE_SCHEDULE 请创建提醒');
  await waitFor(async () => {
    const list = (await callJson(app, `/api/schedules?workspace=${ws}`)).data.tasks as Array<{
      name: string;
      chatId?: string;
    }>;
    return list.some((task) => task.name === '核心提醒');
  }, 3000, 'schedule creation by tool');

  const list = (await callJson(app, `/api/schedules?workspace=${ws}`)).data.tasks as Array<{
    id: string;
    name: string;
    chatId?: string;
    status: string;
  }>;
  const task = list.find((entry) => entry.name === '核心提醒');
  assert.ok(task?.id);
  assert.equal(task?.chatId, chatOne);
  assert.equal((await callJson(app, `/api/schedules?workspace=${ws}&chat=${chatTwo}`)).data.tasks.length, 0);

  // Make the task due now through a second connection, then refresh the
  // scheduler using its pause/resume HTTP actions.
  const dbPath = workspaceDbPath(workspace);
  const schedules = new ScheduleStore(dbPath);
  assert.ok(schedules.task(task.id));
  schedules.update(task.id, { nextAt: new Date(Date.now() - 1000).toISOString() });
  schedules.close();
  assert.equal((await callJson(app, `/api/schedules/${task.id}/pause?workspace=${ws}`, { method: 'POST' })).status, 200);
  assert.equal((await callJson(app, `/api/schedules/${task.id}/resume?workspace=${ws}`, { method: 'POST' })).status, 200);

  await waitFor(async () => {
    const current = (await callJson(app, `/api/schedules/${task.id}?workspace=${ws}`)).data.task;
    return current?.status === 'completed';
  }, 4000, 'schedule completion');
  await waitFor(async () => {
    const view = await conversation(app, ws, chatOne);
    return view.messages.some((entry) => {
      if (entry.role !== 'user' || typeof entry.message.content !== 'string') return false;
      return entry.message.content.includes('"name":"task"');
    });
  }, 4000, 'task notice in its owning chat');
  assert.equal((await conversation(app, ws, chatTwo)).messages.length, 0);

  await sendChat(app, ws, chatOne, 'SEND_NOTICE 发个通知');
  await waitFor(async () => {
    const data = (await callJson(app, `/api/notifications?workspace=${ws}`)).data;
    return data.notifications.some((notice: { title?: string }) => notice.title === '来自会话');
  }, 3000, 'notification tool');
  const notices = (await callJson(app, `/api/notifications?workspace=${ws}`)).data.notifications as Array<{
    title?: string;
    chatId?: string;
  }>;
  assert.equal(notices.find((notice) => notice.title === '来自会话')?.chatId, chatOne);

  // Deleting the owning chat also removes its schedules.
  assert.equal((await callJson(app, `/api/workspaces/${ws}/chats/${chatOne}`, { method: 'DELETE' })).status, 200);
  assert.equal((await callJson(app, `/api/schedules?workspace=${ws}&include_completed=1`)).data.tasks.some((entry: { chatId?: string }) => entry.chatId === chatOne), false);
});

test('/clear is gone and /compact replaces model context while retaining raw messages', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const { app, workspace } = await makeCore(t, model.url);
  const ws = await addWorkspace(app, workspace);
  const chatId = await createChat(app, ws);
  await sendChat(app, ws, chatId, 'OLD_SECRET_MESSAGE');
  assert.equal(model.calls.length, 1);
  assert.equal(model.calls[0]?.messages.some((message) => JSON.stringify(message).includes('OLD_SECRET_MESSAGE')), true);

  const clear = await callJson(app, `/api/clear?workspace=${ws}&chat=${chatId}`, { method: 'POST' });
  assert.equal(clear.status, 404, '/clear endpoint must be removed');

  const compact = await callJson(app, `/api/compact?workspace=${ws}&chat=${chatId}`, { method: 'POST' });
  assert.equal(compact.status, 200, compact.text);
  assert.equal(compact.data.compacted, true);
  assert.equal(compact.data.summary, 'COMPACTED_SUMMARY: earlier work is summarized');
  assert.equal(model.calls.length, 2, 'compaction calls the summary model exactly once');
  assert.deepEqual(model.calls[1]?.tools, [], 'compaction model has no tools');
  assert.ok(model.calls[1]?.messages.some((message) => JSON.stringify(message).includes('OLD_SECRET_MESSAGE')));

  let view = await conversation(app, ws, chatId);
  assert.deepEqual(view.messages, [], 'the compacted messages are no longer sent to the chat UI');
  assert.equal(view.compactedSummary, 'COMPACTED_SUMMARY: earlier work is summarized');
  assert.equal(view.compactedMessageCount, 2);
  assert.equal(typeof view.compactedAt, 'string');
  assert.equal(await (async () => {
    const again = await callJson(app, `/api/compact?workspace=${ws}&chat=${chatId}`, { method: 'POST' });
    return again.status;
  })(), 400, 'nothing new to compact');

  await sendChat(app, ws, chatId, 'AFTER_COMPACT_MESSAGE');
  const afterCompactCalls = model.calls.slice(2); // first new chat call; compaction call above was index 1
  const chatCall = afterCompactCalls.find((call) => JSON.stringify(call.messages).includes('AFTER_COMPACT_MESSAGE'));
  assert.ok(chatCall);
  const serialized = JSON.stringify(chatCall.messages);
  assert.match(serialized, /<system-compacted-session>/);
  assert.match(serialized, /COMPACTED_SUMMARY: earlier work is summarized/);
  assert.equal(serialized.includes('OLD_SECRET_MESSAGE'), false, 'raw pre-compaction text is not sent again');
  view = await conversation(app, ws, chatId);
  assert.equal(view.messages.length, 2, 'only messages after the compaction boundary are visible');
  assert.equal(JSON.stringify(view.messages).includes('AFTER_COMPACT_MESSAGE'), true);
  assert.equal(view.compactedSummary, 'COMPACTED_SUMMARY: earlier work is summarized');

  // Originals stay on disk for audit even though they are not in model context.
  const db = new DatabaseSync(workspaceDbPath(workspace), { readOnly: true });
  const row = db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE chat_id = ?').get(chatId) as { count?: number };
  const stored = db.prepare('SELECT compacted_summary, compacted_through_rowid FROM chats WHERE id = ?').get(chatId) as { compacted_summary?: string; compacted_through_rowid?: number };
  db.close();
  assert.equal(Number(row.count), 4);
  assert.equal(stored.compacted_summary, 'COMPACTED_SUMMARY: earlier work is summarized');
  assert.equal(typeof stored.compacted_through_rowid, 'number');
});

test('restarting never emits wake/good_morning notices and never runs a summary model turn', async (t) => {
  const model = await startCoreModel();
  t.after(() => model.close());
  const home = mkdtempSync(join(tmpdir(), 'kolocore-restart-'));
  const workspace = join(home, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const options = {
    home,
    builtinSkillsDir: join(home, 'builtin-skills'),
    port: 0,
    host: '127.0.0.1',
    apiUrl: model.url,
    apiModelName: 'core-model',
    apiKey: 'sk-test',
  };
  const app = await createKolorCoreServer(options);
  let reopened: KolorCoreServer | undefined;
  t.after(async () => {
    await reopened?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const ws = await addWorkspace(app, workspace);
  const chatId = await createChat(app, ws);
  await sendChat(app, ws, chatId, '只回复一条普通消息');
  const before = (await conversation(app, ws, chatId)).messages;
  assert.equal(before.length, 2);
  assert.equal(model.calls.length, 1, 'no hidden round-summary model request');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(model.calls.length, 1);
  assert.equal(before.some((entry) => /wake|good_morning/.test(JSON.stringify(entry))), false);

  await app.close();
  reopened = await createKolorCoreServer(options);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const after = (await conversation(reopened, ws, chatId)).messages;
  assert.equal(after.length, before.length, 'restart must not append a wake notice');
  assert.equal(after.some((entry) => /wake|good_morning/.test(JSON.stringify(entry))), false);
  assert.equal(model.calls.length, 1);
});

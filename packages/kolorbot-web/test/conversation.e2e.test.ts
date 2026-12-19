import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { diaryDateKey } from 'kolorbot-memory';
import { createKolorWebServer, type KolorWebServer } from '../src/server.js';
import { yesterdayKey } from '../src/long-context.js';
import { finish, readSse, textDelta } from './helpers/mock-model.js';

interface ModelServer {
  url: string;
  close(): Promise<void>;
}

interface ChatMessage {
  role: string;
  content: unknown;
}

interface CapturedTool {
  type: string;
  function: { name: string };
}

interface CapturedModelCall {
  messages: ChatMessage[];
  tools: CapturedTool[];
}

/** A model that answers topic-classification JSON and normal chat SSE. */
async function startModel(
  reply: (text: string) => string = (text) => `回复：${text.slice(-30)}`,
  calls?: CapturedModelCall[],
): Promise<ModelServer> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
      tools?: CapturedTool[];
    };
    const messages = body.messages ?? [];
    calls?.push({ messages, tools: body.tools ?? [] });
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    const user = String(
      [...messages].reverse().find((message) => message.role === 'user')?.content ?? '',
    );

    if (system.includes('route a single conversation into topics')) {
      const newMessage = user.slice(user.lastIndexOf('New user message:'));
      let decision: Record<string, string> = { action: 'continue' };
      if (newMessage.includes('remotion')) {
        decision = { action: 'new', name: '工作区 Remotion 环境', slug: 'remotion' };
      } else if (newMessage.includes('workspace')) {
        decision = { action: 'new', name: 'Deepseek Workspace', slug: 'deepseek-workspace' };
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(decision) } }] }));
      return;
    }

    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    send(textDelta(reply(user)));
    for (const frame of finish('stop')) send(frame);
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function tempApp(
  t: TestContext,
  apiUrl: string,
  overrides: Record<string, unknown> = {},
): Promise<{ app: KolorWebServer; home: string; agentRoot: string; frameRoot: string }> {
  const home = mkdtempSync(join(tmpdir(), 'kolorbot-web-topic-'));
  const agentRoot = join(home, 'agent');
  const frameRoot = join(agentRoot, 'workspace');
  mkdirSync(frameRoot, { recursive: true });
  mkdirSync(join(agentRoot, 'daily'), { recursive: true });
  mkdirSync(join(agentRoot, 'memory', 'segment'), { recursive: true });
  writeFileSync(join(agentRoot, 'AI.md'), '# 测试 AI\n\n温柔、直接。\n', 'utf8');
  const app = await createKolorWebServer({
    home,
    frameRoot,
    builtinSkillsDir: join(home, 'builtin-skills'),
    startupNotice: false,
    port: 0,
    host: '127.0.0.1',
    apiUrl,
    apiModelName: 'test-model',
    apiKey: 'sk-test',
    ...overrides,
  });
  t.after(async () => {
    await app.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { app, home, agentRoot, frameRoot };
}

async function postChat(app: KolorWebServer, text: string): Promise<unknown[]> {
  const response = await fetch(`${app.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  assert.equal(response.status, 200);
  return readSse(response);
}

async function postNotice(
  app: KolorWebServer,
  name: string,
  about = `${name} notice`,
): Promise<unknown[]> {
  const response = await fetch(`${app.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      notice: { type: 'notice', name, about },
      autoNext: false,
    }),
  });
  assert.equal(response.status, 200);
  return readSse(response);
}

async function conversation(app: KolorWebServer): Promise<{
  topics: Array<{ slug: string; name: string }>;
  segments: Array<{ id: string }>;
  messages: Array<{
    segmentId: string;
    role: string;
    message: { role: string; content: unknown; toolCalls?: unknown[] };
  }>;
}> {
  const data = (await (await fetch(`${app.url}/api/conversation`)).json()) as {
    conversation: {
      topics: Array<{ slug: string; name: string }>;
      segments: Array<{ id: string }>;
      messages: Array<{
        segmentId: string;
        role: string;
        message: { role: string; content: unknown; toolCalls?: unknown[] };
      }>;
    };
  };
  return data.conversation;
}

test('serves the UI, config and the single-conversation endpoint', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  const html = await fetch(`${app.url}/`);
  assert.equal(html.status, 200);
  const page = await html.text();
  assert.match(page, /KolorBot/);
  assert.doesNotMatch(page, /data-page="chat"/);
  assert.doesNotMatch(page, /id="page-agent"/);
  assert.match(page, /id="agent-card"[^>]*title="打开对话"/);
  assert.ok(page.indexOf('id="agent-card"') < page.indexOf('data-page="tasks"'));
  assert.deepEqual(
    [...page.matchAll(/data-page="(tasks|schedule|notifications|skills|models)"/g)].map(
      (match) => match[1],
    ),
    ['tasks', 'schedule', 'notifications', 'skills', 'models'],
  );
  assert.match(page, />历史</);
  assert.match(page, />定时</);

  const config = (await (await fetch(`${app.url}/api/config`)).json()) as {
    version: string;
    conversationDbPath: string;
    agentRoot: string;
    frameRoot: string;
  };
  assert.equal(config.version, '0.4.0');
  assert.ok(config.conversationDbPath.endsWith('conversation-long.db'));
  assert.ok(config.agentRoot.endsWith(join('agent')));
  assert.equal(config.frameRoot, join(config.agentRoot, 'workspace'));

  const view = await conversation(app);
  assert.deepEqual(view.messages, []);
});

test('serves skill code plugins and their supporting files', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  const skillDir = join(app.config.userSkillsDir, 'history-demo');
  mkdirSync(join(skillDir, 'code'), { recursive: true });
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    '---\nname: History Demo\ndescription: test plugin\n---\n\n# History\n',
    'utf8',
  );
  writeFileSync(
    join(skillDir, 'code', 'index.js'),
    'export default function activate(kb) { kb.setGlobal("historyDemoReady", true); }\n',
    'utf8',
  );
  writeFileSync(join(skillDir, 'code', 'helper.js'), 'export const helper = true;\n', 'utf8');

  const catalog = (await (await fetch(`${app.url}/api/skills`)).json()) as {
    categories: Array<{ id: string; label: string }>;
    skills: Array<{ id: string; hasCode: boolean }>;
  };
  assert.deepEqual(
    catalog.categories.map((category) => category.label),
    ['Agent Skill'],
  );
  assert.equal(catalog.skills.find((skill) => skill.id === 'history-demo')?.hasCode, true);

  const list = (await (await fetch(`${app.url}/api/skill-code`)).json()) as {
    skills: Array<{ id: string; url: string }>;
  };
  const demo = list.skills.find((skill) => skill.id === 'history-demo');
  assert.equal(demo?.url, '/skill-code/history-demo/index.js');

  const entry = await fetch(`${app.url}/skill-code/history-demo/index.js`);
  assert.equal(entry.status, 200);
  assert.match(entry.headers.get('content-type') ?? '', /javascript/);
  assert.match(await entry.text(), /historyDemoReady/);

  const helper = await fetch(`${app.url}/skill-code/history-demo/helper.js`);
  assert.equal(helper.status, 200);
  assert.match(await helper.text(), /helper = true/);

  const traversal = await fetch(`${app.url}/skill-code/history-demo/..%2FSKILL.md`);
  assert.equal(traversal.status, 404);
});

test('runs a normal chat turn and persists tool calls in the conversation', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
    };
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    if (system.includes('route a single conversation into topics')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ choices: [{ message: { content: '{"action":"continue"}' } }] }),
      );
      return;
    }
    const hasTool = messages.some((message) => message.role === 'tool');
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    if (!hasTool) {
      send({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_write',
                  type: 'function',
                  function: { name: 'write_file', arguments: '{"path":"hello.txt","content":"hi"}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      for (const frame of finish('tool_calls')) send(frame);
    } else {
      send(textDelta('文件写好了'));
      for (const frame of finish('stop')) send(frame);
    }
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app, frameRoot } = await tempApp(t, `http://127.0.0.1:${port}/v1`);
  await postChat(app, '写个文件');
  assert.equal(readFileSync(join(frameRoot, 'hello.txt'), 'utf8'), 'hi');
  const view = await conversation(app);
  assert.ok(view.messages.some((entry) => entry.role === 'tool'));
  const assistant = view.messages.filter((entry) => entry.role === 'assistant').at(-1);
  assert.equal(assistant?.message.content, '文件写好了');
});

test('injects installed skills into the main context and keeps the summarizer tool-less', async (t) => {
  const calls: CapturedModelCall[] = [];
  const model = await startModel(undefined, calls);
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  const skillDir = join(app.config.userSkillsDir, 'demo-skill');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    '---\nname: Demo Skill\ndescription: demo description\n---\n\n# Demo\n',
    'utf8',
  );

  await postChat(app, '试一下技能列表');
  const mainCall = calls.find((call) => call.tools.length > 0);
  assert.ok(mainCall, 'a main-chat request was captured');
  const firstUser = mainCall.messages.find((message) => message.role === 'user');
  const context = String(firstUser?.content ?? '');
  assert.match(context, /<system-memory>/);
  assert.match(context, /<system-skills>\ndemo-skill - demo description\n<\/system-skills>/);

  const stored = app.store.store
    .listMessages()
    .map((entry) => String(entry.message.content))
    .join('\n');
  assert.doesNotMatch(stored, /<system-memory>|<system-skills>/, 'injected envelopes are not persisted');

  const summaryCalls = calls.filter((call) =>
    call.messages.some(
      (message) =>
        message.role === 'system' &&
        String(message.content).includes('You summarize one completed conversation round'),
    ),
  );
  assert.ok(
    summaryCalls.length >= 1,
    `a summarizer request was captured: ${JSON.stringify(
      calls.map((call) => ({
        system: call.messages
          .filter((message) => message.role === 'system')
          .map((message) => String(message.content).slice(0, 90)),
        tools: call.tools.length,
        roles: call.messages.map((message) => message.role),
      })),
    )}`,
  );
  assert.ok(summaryCalls.every((call) => call.tools.length === 0), 'the summarizer has no tools');
});

test('/self-md-update targets the real AI.md and write_file can update that exact persona file', async (t) => {
  let personaPath = '';
  const requests: Array<{ messages: ChatMessage[]; tools: CapturedTool[] }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
      tools?: CapturedTool[];
    };
    const messages = body.messages ?? [];
    requests.push({ messages, tools: body.tools ?? [] });
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    if (system.includes('You summarize one completed conversation round')) {
      send(textDelta('摘要：用户要求更新人设，已成功写入。'));
      for (const frame of finish('stop')) send(frame);
    } else if (!messages.some((message) => message.role === 'tool')) {
      send({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_persona',
                  type: 'function',
                  function: {
                    name: 'write_file',
                    arguments: JSON.stringify({
                      path: personaPath,
                      content: '# 新人设\n## head-image\n> \n\n现在更直接。\n',
                    }),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      for (const frame of finish('tool_calls')) send(frame);
    } else {
      send(textDelta('人设已更新。'));
      for (const frame of finish('stop')) send(frame);
    }
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app } = await tempApp(t, `http://127.0.0.1:${port}/v1`);
  personaPath = join(app.config.agentRoot, 'AI.md');
  assert.equal(app.config.frameRoot, join(app.config.agentRoot, 'workspace'));
  await postChat(app, '/self-md-update');

  const promptRequest = requests.find((request) =>
    request.messages.some(
      (message) =>
        message.role === 'user' && String(message.content).includes('Update your self-description'),
    ),
  );
  const promptText = promptRequest?.messages
    .filter((message) => message.role === 'user')
    .map((message) => String(message.content))
    .join('\n');
  assert.ok(promptText?.includes(personaPath), 'the /self-md-update prompt names the real AI.md path');
  assert.match(readFileSync(personaPath, 'utf8'), /新人设/);
  assert.match(readFileSync(personaPath, 'utf8'), /现在更直接/);
  const agent = (await (await fetch(`${app.url}/api/agent`)).json()) as { name: string };
  assert.equal(agent.name, '新人设');
});

test('summarizes every round and compresses after eleven rounds', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  for (let index = 1; index <= 11; index += 1) {
    await postChat(app, `第 ${index} 轮`);
  }
  const summaries = app.store.store.listRoundSummaries();
  assert.equal(summaries.length, 11);
  assert.equal(summaries[0]?.compressedAt === undefined, false);
  assert.equal(summaries.at(-1)?.compressedAt, undefined);
  assert.equal(app.store.store.listMessages().length, 22);
});

test('exposes AI.md and today diary through /api/memory', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app, agentRoot } = await tempApp(t, model.url);
  const today = diaryDateKey(new Date());
  writeFileSync(
    join(agentRoot, 'daily', `${today}.md`),
    `# ${today}\n\n## 工作区 Remotion 环境\n\n### 09:00\n\n日记内容。\n`,
    'utf8',
  );
  writeFileSync(
    join(agentRoot, 'AI.md'),
    '# 小K\n## head-image\n> avatar.png\n\n温柔、直接。\n',
    'utf8',
  );
  writeFileSync(
    join(agentRoot, 'avatar.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2lS8AAAAASUVORK5CYII=',
      'base64',
    ),
  );

  const data = (await (await fetch(`${app.url}/api/memory`)).json()) as {
    self: { content: string; name: string; headImage: string };
    today: { content: string };
  };
  assert.match(data.self.content, /小K/);
  assert.equal(data.self.name, '小K');
  assert.equal(data.self.headImage, 'avatar.png');
  assert.match(data.today.content, /日记内容/);

  const agent = (await (await fetch(`${app.url}/api/agent`)).json()) as {
    name: string;
    avatarUrl: string;
  };
  assert.equal(agent.name, '小K');
  assert.equal(agent.avatarUrl, '/api/agent/avatar');
  assert.equal((await fetch(`${app.url}${agent.avatarUrl}`)).status, 200);
});

test('accepts a notice input and stores it as a JSON user message', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  const response = await fetch(`${app.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      notice: {
        type: 'notice',
        name: 'next_do',
        about: 'Please continue with the task you are currently working on.',
      },
      autoNext: false,
    }),
  });
  assert.equal(response.status, 200);
  await readSse(response);
  const view = await conversation(app);
  const user = view.messages.find((entry) => entry.role === 'user');
  const notice = JSON.parse(String(user?.message.content)) as {
    type: string;
    name: string;
    about: string;
  };
  assert.equal(notice.type, 'notice');
  assert.equal(notice.name, 'next_do');
  assert.match(notice.about, /continue/);
  assert.equal((user?.message as { category?: string }).category, 'user');
});

test('tags wake and good_morning notices as time', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  const postNotice = async (name: string): Promise<void> => {
    const response = await fetch(`${app.url}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        notice: { type: 'notice', name, about: `${name} notice` },
        autoNext: false,
      }),
    });
    assert.equal(response.status, 200);
    await readSse(response);
  };
  await postNotice('wake');
  await postChat(app, '普通用户消息');
  const view = await conversation(app);
  const users = view.messages.filter((entry) => entry.role === 'user');
  assert.deepEqual(
    users.map((entry) => (entry.message as { category?: string }).category),
    ['time', 'user'],
  );
});

test('good_morning starts a persona-only epoch with only lookup tools', async (t) => {
  const calls: CapturedModelCall[] = [];
  const model = await startModel(undefined, calls);
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  await postChat(app, '今天的完整对话不能进入回忆上下文');
  const day = yesterdayKey();
  app.store.store.upsertRoundSummary({
    roundIndex: 100,
    dayKey: day,
    summary: '昨天完成了一份报告。',
    userCategory: 'user',
  });
  await postNotice(app, 'good_morning');

  const recall = calls.find((call) =>
    call.messages.some((message) => String(message.content).includes('"good_morning"')),
  );
  assert.ok(recall !== undefined);
  assert.deepEqual(
    recall.tools.map((tool) => tool.function.name).sort(),
    ['read-round', 'search-do'],
  );
  const memory = recall.messages.find(
    (message) =>
      message.role === 'user' && String(message.content).includes('<system-memory>'),
  );
  assert.ok(memory !== undefined);
  const memoryText = String(memory.content);
  assert.match(memoryText, /测试 AI/);
  assert.equal(memoryText.includes('昨天完成了一份报告'), false);
  assert.equal(memoryText.includes('今天的完整对话不能进入回忆上下文'), false);
  assert.equal(memoryText.includes('Compressed summaries'), false);
  const system = recall.messages.find((message) => message.role === 'system');
  assert.match(String(system?.content), /new visible epoch/);
  assert.match(String(system?.content), /Every notice is generated by the system, never by the user/);
  const notice = recall.messages
    .filter((message) => message.role === 'user')
    .map((message) => {
      try {
        return JSON.parse(String(message.content)) as { name?: string; about?: string };
      } catch {
        return {};
      }
    })
    .find((value) => value.name === 'good_morning');
  assert.match(notice?.about ?? '', /search-do/);
  assert.match(notice?.about ?? '', new RegExp(day));

  const view = await conversation(app);
  assert.equal(
    view.messages.some((entry) =>
      String(entry.message.content).includes('今天的完整对话不能进入回忆上下文'),
    ),
    false,
  );
  assert.ok(
    view.messages.some((entry) =>
      String(entry.message.content).includes('"good_morning"'),
    ),
  );
});

test('wake starts a persona-only epoch with only lookup tools', async (t) => {
  const calls: CapturedModelCall[] = [];
  const model = await startModel(undefined, calls);
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  await postChat(app, '唤醒前的完整对话');
  const beforeWake = new Date();
  app.store.store.setMeta('lastWakeAt', beforeWake.toISOString());
  await new Promise((resolve) => setTimeout(resolve, 20));
  app.store.store.upsertRoundSummary({
    roundIndex: 2,
    dayKey: '2026-12-13',
    summary: '上次唤醒之后完成了第一版。',
    userCategory: 'user',
  });
  await postNotice(app, 'wake');

  const recall = calls.find((call) =>
    call.messages.some((message) => String(message.content).includes('"wake"')),
  );
  assert.ok(recall !== undefined);
  assert.deepEqual(
    recall.tools.map((tool) => tool.function.name).sort(),
    ['read-round', 'search-do'],
  );
  const memory = recall.messages.find(
    (message) =>
      message.role === 'user' && String(message.content).includes('<system-memory>'),
  );
  assert.ok(memory !== undefined);
  const memoryText = String(memory.content);
  assert.match(memoryText, /测试 AI/);
  assert.equal(memoryText.includes('上次唤醒之后完成了第一版'), false);
  assert.equal(memoryText.includes('唤醒前的完整对话'), false);
  assert.equal(memoryText.includes('Compressed summaries'), false);
  const updated = app.store.store.meta('lastWakeAt');
  assert.ok(updated !== undefined);
  assert.ok(Date.parse(updated) >= beforeWake.getTime());

  const view = await conversation(app);
  assert.equal(
    view.messages.some((entry) =>
      String(entry.message.content).includes('唤醒前的完整对话'),
    ),
    false,
  );
});

test('after a boundary the normal context starts with its summary and UI starts at the notice', async (t) => {
  const calls: CapturedModelCall[] = [];
  const model = await startModel(undefined, calls);
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  await postChat(app, '边界前的隐藏消息');
  app.store.store.upsertRoundSummary({
    roundIndex: 50,
    dayKey: '2026-12-13',
    summary: '边界前的隐藏概括。',
    userCategory: 'user',
  });
  await postNotice(app, 'wake');
  await postChat(app, '边界后的消息');

  const normal = calls.find((call) =>
    call.messages.some(
      (message) => message.role === 'user' && message.content === '边界后的消息',
    ),
  );
  assert.ok(normal !== undefined);
  const allText = normal.messages.map((message) => String(message.content)).join('\n');
  assert.equal(allText.includes('边界前的隐藏消息'), false);
  assert.equal(allText.includes('边界前的隐藏概括。'), false);
  assert.match(allText, /Compressed summaries/);
  assert.match(allText, /边界回顾 · 第/);
  assert.match(allText, /测试 AI/);
  assert.match(allText, /边界后的消息/);
  const system = normal.messages.find((message) => message.role === 'system');
  assert.match(String(system?.content), /system-originated event, not a user message/);
  assert.match(
    String(system?.content),
    /Every notice is always generated by the system, never by the user/,
  );

  const view = await conversation(app);
  const visibleText = view.messages
    .map((entry) => String(entry.message.content))
    .join('\n');
  assert.equal(visibleText.includes('边界前的隐藏消息'), false);
  assert.equal(visibleText.includes('边界前的隐藏概括。'), false);
  assert.match(visibleText, /"wake"/);
  assert.match(visibleText, /边界后的消息/);
});

test('every wake advances the visible chat boundary', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  await postChat(app, '第一段隐藏消息');
  await postNotice(app, 'wake');
  await postChat(app, '两段之间的消息');
  await postNotice(app, 'wake');
  await postChat(app, '最新一段消息');

  const view = await conversation(app);
  const visibleText = view.messages
    .map((entry) => String(entry.message.content))
    .join('\n');
  assert.equal(visibleText.includes('第一段隐藏消息'), false);
  assert.equal(visibleText.includes('两段之间的消息'), false);
  assert.match(visibleText, /"wake"/);
  assert.match(visibleText, /最新一段消息/);
});

test('task summaries expose the category of the round user message', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);

  await postChat(app, '普通用户消息');
  await postNotice(app, 'wake');
  const data = (await (await fetch(`${app.url}/api/tasks`)).json()) as {
    summaries: Array<{ roundIndex: number; userCategory: string }>;
  };
  assert.deepEqual(
    data.summaries.map((summary) => summary.userCategory),
    ['user', 'time'],
  );
});

test('automatically sends a next_do notice after an empty assistant turn', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
    };
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    const lastUser = String(
      [...messages].reverse().find((message) => message.role === 'user')?.content ?? '',
    );
    if (system.includes('route a single conversation into topics')) {
      const newMessage = lastUser.split('New user message:').at(-1)?.trim() ?? lastUser;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(
                  newMessage.includes('next_do')
                    ? { action: 'continue' }
                    : { action: 'new', name: 'Greeting', slug: 'greeting' },
                ),
              },
            },
          ],
        }),
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    if (lastUser.includes('next_do')) {
      send(textDelta('继续完成。'));
    }
    for (const frame of finish('stop')) send(frame);
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app } = await tempApp(t, `http://127.0.0.1:${port}/v1`, {
    diaryIdleMs: 3_600_000,
  });
  await postChat(app, '开始');
  let view = await conversation(app);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const hasNext = view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('next_do'),
    );
    const hasReply = view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '继续完成。',
    );
    if (hasNext && hasReply) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
    view = await conversation(app);
  }
  assert.equal(
    view.messages.filter(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('next_do'),
    ).length,
    1,
  );
  assert.ok(
    view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '继续完成。',
    ),
  );
});

test('does not send next_do after a manual stop', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
    };
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    if (system.includes('route a single conversation into topics')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({ action: 'new', name: 'Greeting', slug: 'greeting' }),
              },
            },
          ],
        }),
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    setTimeout(() => {
      if (!response.writableEnded) {
        response.write('data: [DONE]\n\n');
        response.end();
      }
    }, 3000);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app } = await tempApp(t, `http://127.0.0.1:${port}/v1`, {
    diaryIdleMs: 3_600_000,
  });
  const chat = fetch(`${app.url}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '开始' }),
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (app.runs.runningSessionIds().has('main')) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(app.runs.runningSessionIds().has('main'), true);
  await fetch(`${app.url}/api/chat/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: 'main' }),
  });
  await (await chat).text();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const view = await conversation(app);
  assert.equal(
    view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('next_do'),
    ),
    false,
  );
});

test('notifies the chat when a background bash task finishes', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
    };
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    const lastUser = String(
      [...messages].reverse().find((message) => message.role === 'user')?.content ?? '',
    );
    if (system.includes('route a single conversation into topics')) {
      const newMessage = lastUser.split('New user message:').at(-1)?.trim() ?? lastUser;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(
                  newMessage.includes('task_done')
                    ? { action: 'continue' }
                    : { action: 'new', name: 'Greeting', slug: 'greeting' },
                ),
              },
            },
          ],
        }),
      );
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    if (lastUser.includes('task_done')) {
      send(textDelta('后台任务完成。'));
      for (const frame of finish('stop')) send(frame);
    } else if (messages.some((message) => message.role === 'tool')) {
      send(textDelta('已启动后台任务。'));
      for (const frame of finish('stop')) send(frame);
    } else {
      send({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_bash_wait',
                  type: 'function',
                  function: {
                    name: 'bash',
                    arguments: JSON.stringify({
                      command: 'node -e "console.log(\'bg-ok\')"',
                      wait: true,
                    }),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      });
      for (const frame of finish('tool_calls')) send(frame);
    }
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app } = await tempApp(t, `http://127.0.0.1:${port}/v1`, {
    diaryIdleMs: 3_600_000,
  });
  await postChat(app, '开始');
  let view = await conversation(app);
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const hasNotice = view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('task_done'),
    );
    const hasReply = view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '后台任务完成。',
    );
    if (hasNotice && hasReply) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
    view = await conversation(app);
  }
  assert.ok(
    view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('task_done') && String(entry.message.content).includes('node'),
    ),
  );
  assert.ok(
    view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '后台任务完成。',
    ),
  );
});

test('automatically sends next_do when a turn ends on a tool result', async (t) => {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages?: ChatMessage[];
    };
    const messages = body.messages ?? [];
    const system = String(messages.find((message) => message.role === 'system')?.content ?? '');
    const lastUser = String(
      [...messages].reverse().find((message) => message.role === 'user')?.content ?? '',
    );
    if (system.includes('route a single conversation into topics')) {
      const newMessage = lastUser.split('New user message:').at(-1)?.trim() ?? lastUser;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(
                  newMessage.includes('next_do')
                    ? { action: 'continue' }
                    : { action: 'new', name: 'Greeting', slug: 'greeting' },
                ),
              },
            },
          ],
        }),
      );
      return;
    }
    if (lastUser.includes('next_do')) {
      response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      const send = (value: unknown): void => {
        response.write(`data: ${JSON.stringify(value)}\n\n`);
      };
      send(textDelta('继续完成。'));
      for (const frame of finish('stop')) send(frame);
      response.write('data: [DONE]\n\n');
      response.end();
      return;
    }
    if (messages.some((message) => message.role === 'tool')) {
      // Simulate the provider losing the turn after the tool result; the
      // persisted context therefore ends on a tool message, not an assistant.
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'context interrupted' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    const send = (value: unknown): void => {
      response.write(`data: ${JSON.stringify(value)}\n\n`);
    };
    send(textDelta('先检查一下。'));
    send({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_list_before_stop',
                type: 'function',
                function: {
                  name: 'list_files',
                  arguments: JSON.stringify({ path: '.' }),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    });
    for (const frame of finish('tool_calls')) send(frame);
    response.write('data: [DONE]\n\n');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const { app } = await tempApp(t, `http://127.0.0.1:${port}/v1`, {
    diaryIdleMs: 3_600_000,
  });
  await postChat(app, '开始');
  let view = await conversation(app);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const hasNext = view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('next_do'),
    );
    const hasReply = view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '继续完成。',
    );
    if (hasNext && hasReply) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
    view = await conversation(app);
  }
  assert.ok(
    view.messages.some(
      (entry) => entry.role === 'user' && String(entry.message.content).includes('next_do'),
    ),
  );
  assert.ok(
    view.messages.some(
      (entry) => entry.role === 'assistant' && entry.message.content === '继续完成。',
    ),
  );
});

test('serves round summaries on the task endpoint', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  app.store.store.upsertRoundSummary({
    roundIndex: 1,
    dayKey: '2026-12-08',
    summary: '制作了自我介绍视频，成品在 out/introduceself.mp4。',
  });
  const response = await fetch(`${app.url}/api/tasks`);
  assert.equal(response.status, 200);
  const data = (await response.json()) as {
    summaries: Array<{ roundIndex: number; summary: string }>;
  };
  assert.equal(data.summaries.length, 1);
  assert.match(data.summaries[0]?.summary ?? '', /introduceself/);
});

test('clears the conversation but keeps the twenty newest summaries', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  const topic = app.store.store.ensureTopic('Conversation', 'conversation');
  const segment = app.store.store.startSegment(topic.slug);
  app.store.store.appendMessages(segment.id, [
    { role: 'user', content: '清空前问题' },
    { role: 'assistant', content: '清空前回答', toolCalls: [] },
  ]);
  for (let index = 1; index <= 25; index += 1) {
    app.store.store.upsertRoundSummary({
      roundIndex: index,
      dayKey: '2026-12-08',
      summary: `summary ${index}`,
    });
  }
  const response = await fetch(`${app.url}/api/clear`, { method: 'POST' });
  assert.equal(response.status, 200);
  const result = (await response.json()) as { kept: number; removed: number };
  assert.equal(result.kept, 20);
  assert.equal(result.removed, 5);
  const view = await conversation(app);
  assert.deepEqual(view.messages, []);
  assert.equal(app.store.store.listRoundSummaries().length, 20);
  assert.equal(app.store.store.archivedRound(1)?.length, 2);
});

test('continues summary numbering after /clear', async (t) => {
  const model = await startModel();
  t.after(() => model.close());
  const { app } = await tempApp(t, model.url);
  for (let index = 1; index <= 11; index += 1) {
    app.store.store.upsertRoundSummary({
      roundIndex: index,
      dayKey: '2026-12-08',
      summary: `summary ${index}`,
    });
  }
  assert.equal((await fetch(`${app.url}/api/clear`, { method: 'POST' })).status, 200);
  await postChat(app, 'clear 后的第一轮');
  const summaries = app.store.store.listRoundSummaries();
  assert.equal(summaries.length, 12);
  assert.equal(summaries.at(-1)?.roundIndex, 12);
  assert.equal(summaries[0]?.roundIndex, 1);
});

test('serves and clears markdown notifications', async (t) => {
  const model = await startModel();
  t.after(async () => model.close());
  const { app } = await tempApp(t, model.url);
  const first = app.store.store.addNotification({
    title: '心跳完成',
    content: '**3** 个项目已跟进',
    source: 'heartbeat',
  });
  app.store.store.addNotification({
    content: '- 定时早报已发送',
    source: 'scheduled',
  });

  const list = await fetch(`${app.url}/api/notifications`);
  assert.equal(list.status, 200);
  const payload = (await list.json()) as {
    notifications: Array<{ id: string; title: string; content: string; source: string }>;
  };
  assert.equal(payload.notifications.length, 2);
  assert.equal(payload.notifications[0]?.source, 'scheduled');
  assert.match(payload.notifications[0]?.content ?? '', /早报/);

  const removed = await fetch(`${app.url}/api/notifications/${first.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal((await fetch(`${app.url}/api/notifications/${first.id}`, { method: 'DELETE' })).status, 404);

  const cleared = await fetch(`${app.url}/api/notifications`, { method: 'DELETE' });
  assert.equal(cleared.status, 200);
  const empty = (await (await fetch(`${app.url}/api/notifications`)).json()) as {
    notifications: unknown[];
  };
  assert.deepEqual(empty.notifications, []);
});

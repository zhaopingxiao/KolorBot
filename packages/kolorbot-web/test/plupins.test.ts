import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Plupins } from '../src/plupins.js';

test('loads independent plupins and exposes <plupin>_plupin({ command, args })', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kolorbot-plupins-'));
  try {
    const plupin = join(root, 'echo-plupin');
    mkdirSync(plupin, { recursive: true });
    writeFileSync(
      join(plupin, 'plupin.mjs'),
      [
        "export const name = 'Echo';",
        "export const description = 'Echo args';",
        'export function activate(api) {',
        "  api.command('echo', (args) => `echo:${args.text}`, { description: 'Echo text' });",
        "  api.command('sum', (args) => String(Number(args.a) + Number(args.b)));",
        "  api.settings({ load: () => ({ title: 'Echo 设置', text: 'settings text', actions: [{ id: 'clear', label: '清理' }] }), actions: { clear: () => ({ title: '已清理', text: 'cleared' }) } });",
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const plupins = await Plupins.load({ roots: [{ source: 'user', path: root }] });
    assert.deepEqual(plupins.list(), [
      {
        id: 'echo-plupin',
        name: 'Echo',
        description: 'Echo args',
        source: 'user',
        commandNames: ['echo', 'sum'],
        toolNames: [],
        hasSettings: true,
      },
    ]);
    assert.equal(plupins.has('echo-plupin'), true);
    assert.deepEqual(plupins.commandNames('echo-plupin'), ['echo', 'sum']);
    const initial = await plupins.settingsView('echo-plupin');
    assert.equal(initial.title, 'Echo 设置');
    assert.equal(initial.text, 'settings text');
    const cleared = await plupins.runSettingsAction('echo-plupin', 'clear');
    assert.equal(cleared.title, '已清理');

    const tool = plupins.tools()[0];
    assert.ok(tool);
    assert.equal(tool.name, 'echo-plupin_plupin');
    const result = await tool.execute(
      { command: 'echo', args: { text: 'hi' } },
      {} as never,
    );
    assert.deepEqual(result, { content: 'echo:hi' });
    const sum = await tool.execute({ command: 'sum', args: { a: 2, b: 3 } }, {} as never);
    assert.deepEqual(sum, { content: '5' });
    const unknown = await tool.execute({ command: 'missing', args: {} }, {} as never);
    assert.equal((unknown as { isError?: boolean }).isError, true);

    await plupins.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('plupins register native tools, sidebar/pages and routes through the API', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kolorbot-plupins-ui-'));
  try {
    const plupin = join(root, 'board');
    mkdirSync(plupin, { recursive: true });
    writeFileSync(
      join(plupin, 'plupin.mjs'),
      [
        "export const name = 'Board';",
        'export function activate(api) {',
        "  api.tool({ name: 'board_ping', description: 'ping', inputSchema: { type: 'object' }, execute: (_input, context) => ({ content: `${context.agent.id}:${api.host.workspaceForChat(context.agent.id)?.name ?? ''}` }) });",
        "  api.sidebar({ id: 'board-nav', label: '看板', page: 'board', icon: 'icon.svg', after: 'schedule', order: 5 });",
        "  api.page({ id: 'board', title: '看板', subtitle: '测试页', script: 'client.js' });",
        "  api.route('GET', '/items/:id', (context) => ({ id: context.params.id, name: context.workspace?.name, q: context.query.get('q') }));",
        "  api.route('POST', '/items', (context) => ({ body: context.body }));",
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const host = {
      workspace: (id: string) =>
        id === 'ws1' ? { id: 'ws1', name: '工作区', path: 'C:/work' } : undefined,
      workspaceForChat: (chatId: string) =>
        chatId === 'chat1' ? { id: 'ws1', name: '工作区', path: 'C:/work' } : undefined,
      workspaces: () => [{ id: 'ws1', name: '工作区', path: 'C:/work' }],
      onEvent: () => () => {},
      deliverNotice: async () => 'sent' as const,
    };
    const plupins = await Plupins.load({
      roots: [{ source: 'user', path: root }],
      host,
    });
    assert.equal(plupins.list()[0]?.toolNames[0], 'board_ping');
    assert.equal(plupins.tools().length, 1);
    assert.equal(plupins.tools()[0]?.name, 'board_ping');
    const result = await plupins.tools()[0]?.execute(
      {},
      { agent: { id: 'chat1', sessionId: 'chat1-session' } } as never,
    );
    assert.deepEqual(result, { content: 'chat1:工作区' });

    assert.deepEqual(plupins.ui(), {
      sidebar: [
        {
          id: 'board-nav',
          label: '看板',
          icon: 'icon.svg',
          page: 'board',
          after: 'schedule',
          order: 5,
          pluginId: 'board',
          iconUrl: '/plupin-ui/board/icon.svg',
        },
      ],
      pages: [
        {
          id: 'board',
          title: '看板',
          subtitle: '测试页',
          script: 'client.js',
          pluginId: 'board',
          scriptUrl: '/plupin-ui/board/client.js',
        },
      ],
    });
    const matched = plupins.matchRoute('board', 'GET', '/items/hello');
    assert.ok(matched);
    assert.deepEqual(matched.params, { id: 'hello' });
    const query = new URLSearchParams('q=ok');
    assert.deepEqual(
      await matched.handler({
        method: 'GET',
        path: '/items/hello',
        params: matched.params,
        query,
        body: undefined,
        workspaceId: 'ws1',
        workspace: { id: 'ws1', name: '工作区', path: 'C:/work' },
      }),
      { id: 'hello', name: '工作区', q: 'ok' },
    );
    assert.equal(plupins.matchRoute('board', 'GET', '/items/hello/extra'), undefined);
    assert.equal(plupins.matchRoute('board', 'DELETE', '/items/hello'), undefined);
    await plupins.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a skill directory is never scanned as a plupin source', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kolorbot-plupins-split-'));
  try {
    // Even an old embedded do.mjs next to SKILL.md must not become a tool.
    const skill = join(root, 'old-skill');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'do.mjs'), "export function activate(api) { api.command('x', () => 'x'); }\n");
    const plupins = await Plupins.load({ roots: [{ source: 'user', path: root }] });
    assert.deepEqual(plupins.list(), []);
    assert.deepEqual(plupins.tools(), []);
    await plupins.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

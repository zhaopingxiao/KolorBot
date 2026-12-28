import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  ProviderStore,
  anthropicModelsEndpoint,
  discoverAnthropicModels,
  discoverModels,
  modelsEndpoints,
  normalizeBaseUrl,
} from '../src/providers.js';
import { startMockProviderServer } from './helpers/mock-provider.js';
const NO_KEY = { apiUrl: 'http://127.0.0.1:1/v1', apiModelName: 'deepseek-chat', apiKey: '' };
const ENV_KEY = { apiUrl: 'https://api.deepseek.com', apiModelName: 'deepseek-chat', apiKey: 'sk-env' };
function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kolor-providers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}
test('adds, masks and persists a provider', (t) => {
  const file = join(tempDir(t), 'providers.json');
  const store = new ProviderStore({ path: file });
  assert.deepEqual(store.list(), []);
  assert.equal(store.resolve(NO_KEY), undefined);
  const provider = store.add({
    name: 'Mock',
    baseUrl: 'http://127.0.0.1:1234/v1/',
    apiKey: 'sk-secret-abcd',
    models: ['m1', 'm2', 'm1'],
  });
  assert.match(provider.id, /^p_[0-9a-f]{12}$/);
  // A fresh store reads the file back, and only the hint leaves the process.
  const reloaded = new ProviderStore({ path: file }).list();
  assert.equal(reloaded.length, 1);
  const view = reloaded[0];
  assert.equal(view?.name, 'Mock');
  assert.equal(view?.baseUrl, 'http://127.0.0.1:1234/v1');
  assert.deepEqual(view?.models, ['m1', 'm2']);
  assert.equal(view?.hasKey, true);
  assert.equal(view?.keyHint, '••••abcd');
  assert.equal(JSON.stringify(view).includes('sk-secret-abcd'), false);
  const onDisk = readFileSync(file, 'utf8');
  assert.match(onDisk, /sk-secret-abcd/);
  assert.match(onDisk, /"version": 1/);
});
test('supports Anthropic, vendor and code providers', (t) => {
  const store = new ProviderStore({ path: join(tempDir(t), 'providers.json') });
  const anthropic = store.add({
    kind: 'llm',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant',
    models: ['claude-test'],
  });
  store.setActive(anthropic.id, 'claude-test');
  const anthropicTarget = store.resolve(NO_KEY);
  assert.equal(anthropicTarget?.apiProtocol, 'anthropic');
  assert.equal(anthropicTarget?.kind, 'llm');
  const miniMax = store.add({
    kind: 'llm',
    protocol: 'vendor',
    vendor: 'minimax',
    apiKey: 'sk-mini',
    models: ['MiniMax-M2'],
  });
  assert.equal(miniMax.baseUrl, 'https://api.minimax.io/v1');
  store.setActive(miniMax.id, 'MiniMax-M2');
  const vendorTarget = store.resolve(NO_KEY);
  assert.equal(vendorTarget?.apiProtocol, 'openai');
  assert.equal(vendorTarget?.vendor, 'minimax');
  const code = store.add({
    kind: 'llm',
    protocol: 'code',
    code: 'async function generate(input) { return input; }',
  });
  assert.equal(code.baseUrl, '');
  assert.deepEqual(code.models, []);
  assert.equal(store.list().find((entry) => entry.id === code.id)?.hasCode, true);
  assert.throws(() => store.setActive(code.id, 'code'));
});
test('names a provider after its host when no name is given', (t) => {
  const store = new ProviderStore({ path: join(tempDir(t), 'providers.json') });
  const provider = store.add({
    baseUrl: 'https://api.example.com/v1',
    apiKey: '',
    models: ['x'],
  });
  assert.equal(provider.name, 'api.example.com');
  assert.equal(store.list()[0]?.hasKey, false);
  assert.equal(store.list()[0]?.keyHint, '');
});
test('resolves the active provider and falls back to an explicit environment model', (t) => {
  const store = new ProviderStore({ path: join(tempDir(t), 'providers.json') });
  // Nothing configured: nothing to call, even with a key in the environment.
  assert.equal(store.resolve(NO_KEY), undefined);
  assert.equal(store.resolve(ENV_KEY)?.label, '环境变量 · deepseek-chat');
  assert.equal(store.resolve(ENV_KEY)?.providerId, null);
  assert.equal(store.activeView(ENV_KEY).source, 'env');
  assert.equal(store.activeView(NO_KEY).source, 'none');
  assert.equal(store.activeView(NO_KEY).label, '未配置模型');
  // A key without an explicit endpoint and model is not a default anymore.
  assert.equal(
    store.resolve({ apiUrl: '', apiModelName: '', apiKey: 'sk-env' }),
    undefined,
    'no built-in deepseek-chat default',
  );
  assert.equal(
    store.resolve({ apiUrl: 'https://api.example.com/v1', apiModelName: '', apiKey: 'sk-env' }),
    undefined,
  );
  assert.equal(
    store.resolve({ apiUrl: '', apiModelName: 'some-model', apiKey: 'sk-env' }),
    undefined,
  );
  const provider = store.add({
    name: 'Mock',
    baseUrl: 'http://127.0.0.1:7777/v1',
    apiKey: 'sk-mock',
    models: ['m1', 'm2'],
  });
  // The first provider and its first model become active automatically.
  const target = store.resolve(NO_KEY);
  assert.equal(target?.apiUrl, 'http://127.0.0.1:7777/v1');
  assert.equal(target?.apiModelName, 'm1');
  assert.equal(target?.apiKey, 'sk-mock');
  assert.equal(target?.providerId, provider.id);
  assert.equal(target?.label, 'Mock · m1');
  assert.equal(store.activeView(NO_KEY).source, 'provider');
  store.setActive(provider.id, 'm2');
  assert.equal(store.resolve(NO_KEY)?.apiModelName, 'm2');
  assert.equal(store.activeView(NO_KEY).model, 'm2');
  // Clearing the selection hands control back to an explicitly configured environment model.
  store.setActive('', '');
  assert.equal(store.resolve(NO_KEY), undefined);
  assert.equal(store.resolve(ENV_KEY)?.label, '环境变量 · deepseek-chat');
  assert.equal(store.activeView(ENV_KEY).source, 'env');
  // A later provider must not steal that deliberate "environment" choice.
  const second = store.add({ baseUrl: 'http://127.0.0.1:8888/v1', models: ['n1'], apiKey: '' });
  assert.equal(store.selection(), null);
  assert.equal(store.resolve(NO_KEY), undefined);
  store.setActive(second.id, 'n1');
  assert.equal(store.resolve(NO_KEY)?.apiModelName, 'n1');
  assert.equal(store.resolve(NO_KEY)?.providerId, second.id);
});
test('removing the active provider falls back to the environment default', (t) => {
  const store = new ProviderStore({ path: join(tempDir(t), 'providers.json') });
  const provider = store.add({ baseUrl: 'http://127.0.0.1:7777/v1', models: ['m1'], apiKey: '' });
  assert.equal(store.remove(provider.id), true);
  assert.equal(store.remove(provider.id), false);
  assert.equal(store.selection(), null);
  assert.deepEqual(store.list(), []);
  assert.equal(store.resolve(NO_KEY), undefined);
});
test('refreshing models repairs a stale selection and rejects an empty list', (t) => {
  const store = new ProviderStore({ path: join(tempDir(t), 'providers.json') });
  const provider = store.add({ baseUrl: 'http://127.0.0.1:7777/v1', models: ['m1'], apiKey: '' });
  store.setModels(provider.id, ['m2', 'm3']);
  assert.deepEqual(store.get(provider.id)?.models, ['m2', 'm3']);
  assert.equal(store.selection()?.model, 'm2', 'the stale model is replaced');
  assert.throws(() => store.setModels(provider.id, []), /no models/);
  assert.throws(() => store.setModels('p_missing', ['m1']), /unknown provider/);
  assert.throws(() => store.setActive('p_missing', 'm1'), /unknown provider/);
});
test('normalises the base URL users paste', () => {
  assert.equal(normalizeBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(normalizeBaseUrl('  https://api.deepseek.com  '), 'https://api.deepseek.com');
  assert.equal(
    normalizeBaseUrl('https://api.deepseek.com/chat/completions'),
    'https://api.deepseek.com',
  );
  assert.equal(normalizeBaseUrl('https://example.com/v1/models'), 'https://example.com/v1');
  assert.throws(() => normalizeBaseUrl(''), /不能为空/);
  assert.throws(() => normalizeBaseUrl('not a url'), /不是合法 URL/);
  assert.throws(() => normalizeBaseUrl('ftp://example.com'), /http/);
});
test('derives model endpoints from the base URL', () => {
  assert.deepEqual(modelsEndpoints('https://api.deepseek.com'), [
    'https://api.deepseek.com/models',
    'https://api.deepseek.com/v1/models',
  ]);
  assert.deepEqual(modelsEndpoints('https://api.openai.com/v1'), [
    'https://api.openai.com/v1/models',
  ]);
  assert.deepEqual(modelsEndpoints('https://openrouter.ai/api/v1'), [
    'https://openrouter.ai/api/v1/models',
  ]);
});
test('discovers Anthropic models with x-api-key headers', async () => {
  let seenUrl = '';
  let seenHeaders: Headers | undefined;
  const discovered = await discoverAnthropicModels({
    baseUrl: 'https://api.anthropic.com',
    apiKey: 'sk-ant',
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ data: [{ id: 'claude-a' }, { id: 'claude-b' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.equal(seenUrl, 'https://api.anthropic.com/v1/models');
  assert.equal(seenHeaders?.get('x-api-key'), 'sk-ant');
  assert.equal(seenHeaders?.get('anthropic-version'), '2023-06-01');
  assert.deepEqual(discovered.models, ['claude-a', 'claude-b']);
  assert.equal(anthropicModelsEndpoint('https://api.anthropic.com/v1'), 'https://api.anthropic.com/v1/models');
});
test('discovers models, retries under /v1 and reports failures', async (t) => {
  const provider = await startMockProviderServer({ models: ['alpha', 'beta'] });
  t.after(() => provider.close());
  const discovered = await discoverModels({ baseUrl: provider.url, apiKey: 'sk-test' });
  assert.deepEqual(discovered.models, ['alpha', 'beta']);
  assert.equal(discovered.endpoint, `${provider.rootUrl}/v1/models`);
  assert.equal(provider.modelsCalls[0]?.authorization, 'Bearer sk-test');
  // A base URL without /v1 first tries /models, then falls back to /v1/models.
  const fallback = await startMockProviderServer({ models: ['gamma'] });
  t.after(() => fallback.close());
  const found = await discoverModels({ baseUrl: fallback.rootUrl });
  assert.deepEqual(found.models, ['gamma']);
  assert.deepEqual(
    fallback.modelsCalls.map((call) => call.path),
    ['/models', '/v1/models'],
  );
  assert.equal(fallback.modelsCalls[0]?.authorization, '');
  const denied = await startMockProviderServer({ modelsStatus: 401 });
  t.after(() => denied.close());
  await assert.rejects(discoverModels({ baseUrl: denied.url, apiKey: 'bad' }), /401/);
  await assert.rejects(
    discoverModels({ baseUrl: 'http://127.0.0.1:1/v1', timeoutMs: 2000 }),
    /无法连接|超时/,
  );
});
test('reports a corrupt providers.json instead of silently dropping it', (t) => {
  const file = join(tempDir(t), 'providers.json');
  writeFileSync(file, '{not json', 'utf8');
  const store = new ProviderStore({ path: file });
  assert.throws(() => store.list(), /is not valid JSON/);
});

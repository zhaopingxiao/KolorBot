import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolDefinition } from 'kolorharness-agent-loop';

export type PlupinSource = 'user' | 'builtin';

export interface PlupinRoot {
  source: PlupinSource;
  path: string;
}

export interface PlupinSummary {
  id: string;
  name: string;
  description: string;
  source: PlupinSource;
  commandNames: string[];
  /** Directly registered native tool names (e.g. `send_notification`). */
  toolNames: string[];
  hasSettings: boolean;
}

export interface PlupinWorkspace {
  id: string;
  name: string;
  path: string;
}

export type PlupinNoticeResult = 'sent' | 'busy' | 'error';

export interface PlupinNoticeInput {
  workspaceId: string;
  chatId: string;
  /** Notice name shown in the JSON notice; e.g. `task` for scheduled tasks. */
  name: string;
  about: string;
  /** Whether an empty assistant reply should trigger an automatic `next_do`. */
  autoNext?: boolean;
}

export type PlupinHostEvent =
  | { type: 'workspace-added'; workspace: PlupinWorkspace }
  | { type: 'workspace-renamed'; workspace: PlupinWorkspace }
  | { type: 'workspace-removed'; workspace: PlupinWorkspace }
  | { type: 'chat-deleted'; workspaceId: string; chatId: string };

export interface PlupinHost {
  /** Resolve a workspace id (for URL `?workspace=` and plugin storage). */
  workspace(id: string): PlupinWorkspace | undefined;
  /** Resolve the workspace for a chat id (native tools receive it as context.agent.id). */
  workspaceForChat(chatId: string): PlupinWorkspace | undefined;
  /** All currently registered workspaces. */
  workspaces(): PlupinWorkspace[];
  /**
   * Subscribe to workspace/chat lifecycle events. Returns an unsubscribe
   * function; handlers are invoked synchronously and exceptions are ignored.
   */
  onEvent(listener: (event: PlupinHostEvent) => void): () => void;
  /**
   * Start a normal agent turn in a chat with a system notice (the same path
   * used by scheduled tasks and background notifications). Returns `busy`
   * when the chat is already running/compacting, `error` for missing
   * workspace/chat/model, otherwise `sent`.
   */
  deliverNotice(input: PlupinNoticeInput): Promise<PlupinNoticeResult>;
}

/** An HTTP error thrown by a plupin route via `api.httpError(status, message)`. */
export class PlupinHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError('HTTP error status must be an integer between 400 and 599');
    }
    super(message);
    this.name = 'PlupinHttpError';
    this.status = status;
  }
}

export interface PlupinSidebarEntry {
  id: string;
  label: string;
  /** Relative path inside the plupin directory, or an absolute URL/path. */
  icon?: string;
  /** Page id registered with `api.page(...)`. Defaults to this entry's id. */
  page?: string;
  /** Insert this sidebar item directly after the entry with this page id. */
  after?: string;
  order?: number;
}

export interface PlupinPageEntry {
  id: string;
  title: string;
  subtitle?: string;
  /** Browser ES module path inside the plupin directory. It must export `mount`. */
  script: string;
}

export interface PlupinRouteContext {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  workspaceId: string;
  workspace?: PlupinWorkspace;
}

export type PlupinRouteHandler = (
  context: PlupinRouteContext,
) => unknown | Promise<unknown>;

interface PlupinRoute {
  method: string;
  path: string;
  handler: PlupinRouteHandler;
}

export interface PlupinUiSidebar extends PlupinSidebarEntry {
  pluginId: string;
  iconUrl?: string;
}

export interface PlupinUiPage extends PlupinPageEntry {
  pluginId: string;
  scriptUrl: string;
}

export interface PlupinUi {
  sidebar: PlupinUiSidebar[];
  pages: PlupinUiPage[];
}

export interface PlupinCommandResult {
  content: string;
  isError?: boolean;
}

export interface PlupinCommandOptions {
  description?: string;
}

type PlupinCommandHandler = (args: Record<string, unknown>) => unknown | Promise<unknown>;

interface PlupinCommand {
  name: string;
  description: string;
  handler: PlupinCommandHandler;
}

export interface PlupinSettingsView {
  title?: string;
  description?: string;
  text?: string;
  images?: Array<{ url: string; label?: string }>;
  links?: Array<{ label: string; url: string; primary?: boolean }>;
  actions?: Array<{ id: string; label: string; confirm?: boolean; danger?: boolean }>;
}

export interface PlupinSettings {
  load?: () => PlupinSettingsView | Promise<PlupinSettingsView>;
  actions?: Record<
    string,
    () => PlupinSettingsView | Promise<PlupinSettingsView> | void | Promise<void>
  >;
}

interface Plupin {
  id: string;
  name: string;
  description: string;
  source: PlupinSource;
  dir: string;
  commands: Map<string, PlupinCommand>;
  tools: ToolDefinition[];
  sidebars: PlupinSidebarEntry[];
  pages: PlupinPageEntry[];
  routes: PlupinRoute[];
  settings?: PlupinSettings;
  dispose: Array<() => void | Promise<void>>;
}

export interface PlupinLoadOptions {
  /** Highest precedence first; a user plupin with the same id overrides builtin. */
  roots: readonly PlupinRoot[];
  env?: NodeJS.ProcessEnv;
  logger?: (message: string, error?: unknown) => void;
  host?: PlupinHost;
}

export interface PlupinApi {
  plupinId: string;
  plupinDir: string;
  env: NodeJS.ProcessEnv;
  command(name: string, handler: PlupinCommandHandler, options?: PlupinCommandOptions): void;
  registerCommand(
    name: string,
    handler: PlupinCommandHandler,
    options?: PlupinCommandOptions,
  ): void;
  settings(settings: PlupinSettings): void;
  tool(definition: ToolDefinition): void;
  registerTool(definition: ToolDefinition): void;
  sidebar(entry: PlupinSidebarEntry): void;
  page(entry: PlupinPageEntry): void;
  route(method: string, path: string, handler: PlupinRouteHandler): void;
  /** Create an Error for a route handler to throw, carrying an HTTP status. */
  httpError(status: number, message: string): PlupinHttpError;
  readonly host: PlupinHost;
  onDispose(handler: () => void | Promise<void>): void;
}

/**
 * Server-side plupins, independent from Agent Skills.
 *
 * Each `<root>/<id>/plupin.mjs` is one plupin. It may export `name` and
 * `description` strings and an `activate(api)` function (or default export /
 * exported `commands` map). A plupin registers commands with
 * `api.command(name, handler, { description })`; the web app exposes one tool
 * `<plupin-id>_plupin({ command, args })`. `~/.../skills` is never scanned
 * here, and a skill's legacy `do.mjs` is ignored.
 *
 * Beyond commands, a plupin can register native tools with `api.tool(...)`,
 * contribute sidebar/page entries with `api.sidebar(...)` / `api.page(...)`,
 * and expose JSON HTTP routes with `api.route(method, path, handler)`. The web
 * app serves browser page scripts/styles/icons from the plugin's own directory;
 * a page script exports `mount(context)` and returns an optional `refresh()`.
 */
export class Plupins {
  readonly roots: readonly PlupinRoot[];
  readonly #plupins = new Map<string, Plupin>();

  private constructor(roots: readonly PlupinRoot[]) {
    this.roots = roots;
  }

  static async load(options: PlupinLoadOptions): Promise<Plupins> {
    const plupins = new Plupins(options.roots);
    const env = options.env ?? process.env;
    const host: PlupinHost = options.host ?? {
      workspace: () => undefined,
      workspaceForChat: () => undefined,
      workspaces: () => [],
      onEvent: () => () => {},
      deliverNotice: async () => 'error',
    };
    for (const root of options.roots) {
      for (const entry of listPlupinDirectories(root.path)) {
        const id = entry;
        // Earlier roots win; do not even import a shadowed builtin plugin
        // (importing BrowserUse starts its live-view server).
        if (plupins.#plupins.has(id)) continue;
        const dir = join(root.path, id);
        const entryFile = join(dir, 'plupin.mjs');
        if (!existsSync(entryFile)) continue;
        try {
          const loaded = (await import(`${pathToFileURL(entryFile).href}?v=${Date.now()}`)) as {
            activate?: unknown;
            default?: unknown;
            commands?: unknown;
            name?: unknown;
            description?: unknown;
          };
          const record: Plupin = {
            id,
            name:
              typeof loaded.name === 'string' && loaded.name.trim() !== ''
                ? loaded.name.trim()
                : id,
            description:
              typeof loaded.description === 'string' ? loaded.description.trim() : '',
            source: root.source,
            dir,
            commands: new Map(),
            tools: [],
            sidebars: [],
            pages: [],
            routes: [],
            dispose: [],
          };
          const api: PlupinApi = {
            plupinId: id,
            plupinDir: dir,
            env,
            command: (name, handler, commandOptions) =>
              addCommand(record, name, handler, commandOptions),
            registerCommand: (name, handler, commandOptions) =>
              addCommand(record, name, handler, commandOptions),
            settings: (settings) => {
              record.settings = settings;
            },
            tool: (definition) => addTool(record, definition),
            registerTool: (definition) => addTool(record, definition),
            sidebar: (entry) => addSidebar(record, entry),
            page: (entry) => addPage(record, entry),
            route: (method, path, handler) => addRoute(record, method, path, handler),
            httpError: (status, message) => new PlupinHttpError(status, message),
            host,
            onDispose: (handler) => record.dispose.push(handler),
          };
          const activate =
            typeof loaded.activate === 'function'
              ? loaded.activate
              : typeof loaded.default === 'function'
                ? loaded.default
                : undefined;
          if (activate !== undefined) {
            await activate(api);
          } else if (isRecord(loaded.commands)) {
            for (const [name, value] of Object.entries(loaded.commands)) {
              if (typeof value === 'function') {
                addCommand(record, name, value as PlupinCommandHandler);
              }
            }
          }
          if (
            record.commands.size > 0 ||
            record.settings !== undefined ||
            record.tools.length > 0 ||
            record.sidebars.length > 0 ||
            record.pages.length > 0 ||
            record.routes.length > 0
          ) {
            plupins.#plupins.set(id, record);
          } else {
            options.logger?.(`plupin "${id}" registered no commands`);
          }
        } catch (error) {
          options.logger?.(`could not load plupin "${id}" from ${entryFile}`, error);
        }
      }
    }
    return plupins;
  }

  list(): PlupinSummary[] {
    return [...this.#plupins.values()]
      .map((plupin) => ({
        id: plupin.id,
        name: plupin.name,
        description: plupin.description,
        source: plupin.source,
        commandNames: [...plupin.commands.keys()],
        toolNames: plupin.tools.map((tool) => tool.name),
        hasSettings: plupin.settings !== undefined,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  has(id: string): boolean {
    return this.#plupins.has(id);
  }

  commandNames(id: string): string[] {
    return [...(this.#plupins.get(id)?.commands.keys() ?? [])];
  }

  hasSettings(id: string): boolean {
    return this.#plupins.get(id)?.settings !== undefined;
  }

  async settingsView(id: string): Promise<PlupinSettingsView> {
    const plupin = this.#plupins.get(id);
    if (plupin?.settings === undefined) {
      throw new Error(`plupin "${id}" has no settings page`);
    }
    const view = plupin.settings.load === undefined ? {} : await plupin.settings.load();
    return normalizeSettingsView(view, plupin.name);
  }

  async runSettingsAction(id: string, action: string): Promise<PlupinSettingsView> {
    const plupin = this.#plupins.get(id);
    const handler = plupin?.settings?.actions?.[action];
    if (handler === undefined) throw new Error(`unknown settings action "${action}"`);
    const result = await handler();
    if (isSettingsView(result)) return normalizeSettingsView(result, plupin?.name ?? id);
    return this.settingsView(id);
  }

  /** Absolute plupin directory, used by the generic plupin asset route. */
  dir(id: string): string | undefined {
    return this.#plupins.get(id)?.dir;
  }

  /** Sidebar entries and browser pages contributed by all loaded plupins. */
  ui(): PlupinUi {
    const ui: PlupinUi = { sidebar: [], pages: [] };
    for (const plupin of this.#plupins.values()) {
      for (const entry of plupin.sidebars) {
        ui.sidebar.push({
          ...entry,
          page: entry.page ?? entry.id,
          pluginId: plupin.id,
          ...(entry.icon === undefined
            ? {}
            : { iconUrl: plupinAssetUrl(plupin.id, entry.icon) }),
        });
      }
      for (const page of plupin.pages) {
        ui.pages.push({
          ...page,
          pluginId: plupin.id,
          scriptUrl: plupinAssetUrl(plupin.id, page.script),
        });
      }
    }
    ui.sidebar.sort(
      (left, right) =>
        (left.order ?? 100) - (right.order ?? 100) || left.id.localeCompare(right.id),
    );
    return ui;
  }

  /**
   * Match a plupin HTTP route. The path is relative to the plugin, e.g.
   * `/notifications/:id`; `params` contains decoded path parameters.
   */
  matchRoute(
    id: string,
    method: string,
    pathname: string,
  ): { handler: PlupinRouteHandler; params: Record<string, string> } | undefined {
    const plupin = this.#plupins.get(id);
    if (plupin === undefined) return undefined;
    const actual = pathname.split('/').filter(Boolean);
    for (const route of plupin.routes) {
      if (route.method !== method.toUpperCase()) continue;
      const expected = route.path.split('/').filter(Boolean);
      if (expected.length !== actual.length) continue;
      const params: Record<string, string> = {};
      let matched = true;
      for (let index = 0; index < expected.length; index += 1) {
        const part = expected[index] as string;
        let value: string;
        try {
          value = decodeURIComponent(actual[index] as string);
        } catch {
          matched = false;
          break;
        }
        if (part.startsWith(':')) {
          const key = part.slice(1);
          if (key === '' || value === '') matched = false;
          else params[key] = value;
        } else if (part !== value) {
          matched = false;
        }
        if (!matched) break;
      }
      if (matched) return { handler: route.handler, params };
    }
    return undefined;
  }

  tools(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];
    for (const plupin of this.#plupins.values()) {
      tools.push(...plupin.tools);
      if (plupin.commands.size === 0) continue;
      tools.push({
        name: `${plupin.id}_plupin`,
        description: `Run a "${plupin.name}" plugin command. Commands: ${[
          ...plupin.commands.values(),
        ]
          .map(
            (command) =>
              `${command.name}${command.description === '' ? '' : ` (${command.description})`}`,
          )
          .join(', ')}.`,
        inputSchema: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
              enum: [...plupin.commands.keys()],
              description: 'Command name to run',
            },
            args: {
              type: 'object',
              description: 'JSON arguments passed directly to the command handler',
              additionalProperties: true,
            },
          },
          required: ['command'],
          additionalProperties: false,
        },
        concurrency: 'exclusive',
        execute: async (input: unknown) => {
          const args =
            input !== null && typeof input === 'object'
              ? (input as Record<string, unknown>)
              : {};
          const commandName = typeof args.command === 'string' ? args.command : '';
          const command = plupin.commands.get(commandName);
          if (command === undefined) {
            return {
              content: `Unknown command "${commandName}". Available: ${[
                ...plupin.commands.keys(),
              ].join(', ')}.`,
              isError: true,
            };
          }
          const commandArgs = isRecord(args.args) ? args.args : {};
          try {
            const result = await command.handler(commandArgs);
            return normalizeResult(result);
          } catch (error) {
            return {
              content: error instanceof Error ? error.message : String(error),
              isError: true,
            };
          }
        },
      });
    }
    return tools;
  }

  async dispose(): Promise<void> {
    for (const plupin of this.#plupins.values()) {
      for (const handler of plupin.dispose) {
        try {
          await handler();
        } catch {
          // Ignore cleanup errors during shutdown.
        }
      }
    }
    this.#plupins.clear();
  }
}

function listPlupinDirectories(root: string): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}

function addTool(plupin: Plupin, definition: ToolDefinition): void {
  if (definition === null || typeof definition !== 'object') {
    throw new Error('plupin tool definition must be an object');
  }
  const name = typeof definition.name === 'string' ? definition.name.trim() : '';
  if (name === '' || definition.name !== name) {
    throw new Error('plupin tool must have a trimmed non-empty name');
  }
  if (
    plupin.tools.some((tool) => tool.name === name) ||
    name === `${plupin.id}_plupin`
  ) {
    throw new Error(`duplicate plupin tool "${name}"`);
  }
  if (typeof definition.execute !== 'function') {
    throw new Error(`plupin tool "${name}" must define execute()`);
  }
  plupin.tools.push(definition);
}

function addSidebar(plupin: Plupin, entry: PlupinSidebarEntry): void {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const label = typeof entry.label === 'string' ? entry.label.trim() : '';
  if (id === '' || label === '') throw new Error('sidebar id and label are required');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw new Error(`invalid sidebar id "${entry.id}"`);
  }
  if (plupin.sidebars.some((item) => item.id === id)) {
    throw new Error(`duplicate sidebar entry "${id}"`);
  }
  plupin.sidebars.push({ ...entry, id, label });
}

function addPage(plupin: Plupin, entry: PlupinPageEntry): void {
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const title = typeof entry.title === 'string' ? entry.title.trim() : '';
  const script = typeof entry.script === 'string' ? entry.script.trim() : '';
  if (id === '' || title === '' || script === '') {
    throw new Error('page id, title and script are required');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw new Error(`invalid page id "${entry.id}"`);
  }
  if (plupin.pages.some((page) => page.id === id)) {
    throw new Error(`duplicate page "${id}"`);
  }
  plupin.pages.push({ ...entry, id, title, script });
}

function addRoute(
  plupin: Plupin,
  method: string,
  path: string,
  handler: PlupinRouteHandler,
): void {
  const normalizedMethod = method.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(normalizedMethod)) {
    throw new Error(`invalid route method "${method}"`);
  }
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('?')) {
    throw new Error(`route path must start with "/" and contain no query: "${path}"`);
  }
  if (typeof handler !== 'function') throw new Error('route handler must be a function');
  if (
    plupin.routes.some(
      (route) => route.method === normalizedMethod && route.path === path,
    )
  ) {
    throw new Error(`duplicate route ${normalizedMethod} ${path}`);
  }
  plupin.routes.push({ method: normalizedMethod, path, handler });
}

function plupinAssetUrl(plupinId: string, relativePath: string): string {
  if (/^(?:https?:)?\/\//.test(relativePath) || relativePath.startsWith('/')) {
    return relativePath;
  }
  const safePath = relativePath
    .split('/')
    .filter((part) => part !== '' && part !== '.' && part !== '..')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `/plupin-ui/${encodeURIComponent(plupinId)}/${safePath}`;
}

function addCommand(
  plupin: Plupin,
  name: string,
  handler: PlupinCommandHandler,
  options: PlupinCommandOptions = {},
): void {
  const commandName = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(commandName)) {
    throw new Error(`invalid plupin command name "${name}"`);
  }
  if (plupin.commands.has(commandName)) {
    throw new Error(`duplicate plupin command "${commandName}"`);
  }
  plupin.commands.set(commandName, {
    name: commandName,
    description: (options.description ?? '').trim(),
    handler,
  });
}

function normalizeResult(result: unknown): PlupinCommandResult {
  if (typeof result === 'string') return { content: result };
  if (isRecord(result) && typeof result.content === 'string') {
    return {
      content: result.content,
      ...(result.isError === true ? { isError: true } : {}),
    };
  }
  return { content: JSON.stringify(result ?? null) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSettingsView(value: unknown): value is PlupinSettingsView {
  return isRecord(value);
}

function normalizeSettingsView(
  value: PlupinSettingsView,
  fallbackTitle: string,
): PlupinSettingsView {
  return {
    title:
      typeof value.title === 'string' && value.title.trim() !== ''
        ? value.title
        : fallbackTitle,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    ...(typeof value.text === 'string' ? { text: value.text } : {}),
    ...(Array.isArray(value.images)
      ? {
          images: value.images.filter(
            (image): image is { url: string; label?: string } =>
              isRecord(image) && typeof image.url === 'string',
          ),
        }
      : {}),
    ...(Array.isArray(value.links)
      ? {
          links: value.links.filter(
            (link): link is { label: string; url: string; primary?: boolean } =>
              isRecord(link) &&
              typeof link.label === 'string' &&
              typeof link.url === 'string',
          ),
        }
      : {}),
    ...(Array.isArray(value.actions)
      ? {
          actions: value.actions.filter(
            (action): action is {
              id: string;
              label: string;
              confirm?: boolean;
              danger?: boolean;
            } =>
              isRecord(action) &&
              typeof action.id === 'string' &&
              typeof action.label === 'string',
          ),
        }
      : {}),
  };
}

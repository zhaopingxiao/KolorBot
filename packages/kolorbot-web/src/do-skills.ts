import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolDefinition } from 'kolorbot-agent-loop';
import type { SkillsRegistry } from 'kolorbot-skills';

export interface DoCommandResult {
  content: string;
  isError?: boolean;
}

export interface DoCommandOptions {
  description?: string;
}

type DoCommandHandler = (args: Record<string, unknown>) => unknown | Promise<unknown>;

interface DoCommand {
  name: string;
  description: string;
  handler: DoCommandHandler;
}

interface DoSkill {
  id: string;
  name: string;
  dir: string;
  commands: Map<string, DoCommand>;
  dispose: Array<() => void | Promise<void>>;
}

export interface DoSkillLoadOptions {
  env?: NodeJS.ProcessEnv;
  logger?: (message: string, error?: unknown) => void;
}

export interface DoSkillApi {
  skillId: string;
  skillDir: string;
  env: NodeJS.ProcessEnv;
  command(name: string, handler: DoCommandHandler, options?: DoCommandOptions): void;
  registerCommand(name: string, handler: DoCommandHandler, options?: DoCommandOptions): void;
  onDispose(handler: () => void | Promise<void>): void;
}

/**
 * Server-side "do" skills.
 *
 * A skill opts in by shipping `do.mjs` with an `activate(api)` export. It calls
 * `api.command(name, handler, { description })`; the web app exposes one tool
 * `<skill-id>_do({ command, args })` and passes `args` directly to the handler.
 */
export class DoSkills {
  readonly #skills = new Map<string, DoSkill>();

  private constructor() {}

  static async load(
    registry: SkillsRegistry,
    options: DoSkillLoadOptions = {},
  ): Promise<DoSkills> {
    const doSkills = new DoSkills();
    const env = options.env ?? process.env;
    for (const skill of registry.list()) {
      const dir = dirname(skill.path);
      const entry = join(dir, 'do.mjs');
      if (!existsSync(entry)) continue;
      try {
        const loaded = (await import(`${pathToFileURL(entry).href}?v=${Date.now()}`)) as {
          activate?: unknown;
          default?: unknown;
          commands?: unknown;
        };
        const record: DoSkill = {
          id: skill.id,
          name: skill.name,
          dir,
          commands: new Map(),
          dispose: [],
        };
        const api: DoSkillApi = {
          skillId: skill.id,
          skillDir: dir,
          env,
          command: (name, handler, commandOptions) =>
            addCommand(record, name, handler, commandOptions),
          registerCommand: (name, handler, commandOptions) =>
            addCommand(record, name, handler, commandOptions),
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
            if (typeof value === 'function') addCommand(record, name, value as DoCommandHandler);
          }
        }
        if (record.commands.size > 0) doSkills.#skills.set(skill.id, record);
        else options.logger?.(`do skill "${skill.id}" registered no commands`);
      } catch (error) {
        options.logger?.(`could not load do skill "${skill.id}"`, error);
      }
    }
    return doSkills;
  }

  hasDo(id: string): boolean {
    return this.#skills.has(id);
  }

  commandNames(id: string): string[] {
    return [...(this.#skills.get(id)?.commands.keys() ?? [])];
  }

  tools(): ToolDefinition[] {
    return [...this.#skills.values()].map((skill) => ({
      name: `${skill.id}_do`,
      description: `Run a "${skill.name}" do command. Commands: ${[...skill.commands.values()]
        .map((command) => `${command.name}${command.description === '' ? '' : ` (${command.description})`}`)
        .join(', ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            enum: [...skill.commands.keys()],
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
        const args = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {};
        const commandName = typeof args.command === 'string' ? args.command : '';
        const command = skill.commands.get(commandName);
        if (command === undefined) {
          return { content: `Unknown command "${commandName}". Available: ${[...skill.commands.keys()].join(', ')}.`, isError: true };
        }
        const commandArgs = isRecord(args.args) ? args.args : {};
        try {
          const result = await command.handler(commandArgs);
          return normalizeResult(result);
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
      },
    }));
  }

  async dispose(): Promise<void> {
    for (const skill of this.#skills.values()) {
      for (const handler of skill.dispose) {
        try {
          await handler();
        } catch {
          // Ignore cleanup errors during shutdown.
        }
      }
    }
    this.#skills.clear();
  }
}

function addCommand(
  skill: DoSkill,
  name: string,
  handler: DoCommandHandler,
  options: DoCommandOptions = {},
): void {
  const commandName = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(commandName)) {
    throw new Error(`invalid do command name "${name}"`);
  }
  if (skill.commands.has(commandName)) throw new Error(`duplicate do command "${commandName}"`);
  skill.commands.set(commandName, {
    name: commandName,
    description: (options.description ?? '').trim(),
    handler,
  });
}

function normalizeResult(result: unknown): DoCommandResult {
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

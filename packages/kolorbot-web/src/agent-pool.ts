import { createHash } from 'node:crypto';
import {
  KolorAgent,
  type AgentMessage,
  type KolorEvent,
  type KolorFrameOptions,
  type ToolDefinition,
} from 'kolorharness-agent-loop';
import type { ModelTarget } from './providers.js';

export interface AgentPoolOptions {
  /** Built-in frame tools settings (workspace + skills root); false disables them. */
  kolorFrame?: KolorFrameOptions | false;
  /** Extra local tools for each newly created agent. */
  toolsForSession?: () => ToolDefinition[];
  /** System prompt for every agent (defaults to the agent-loop one). */
  systemPrompt?: string;
  onEvent?: (sessionId: string, event: KolorEvent) => void;
  logger?: (message: string, error?: unknown) => void;
}

/**
 * One live `KolorAgent` per web session.
 *
 * Keeping agents alive preserves tool registries between turns. Context is
 * synchronised from the session store before every turn, so imported/edited
 * contexts and restarts behave predictably. When the selected model changes,
 * that session's agent is rebuilt against the new provider.
 */
export class AgentPool {
  readonly #options: AgentPoolOptions;
  readonly #agents = new Map<string, KolorAgent>();
  readonly #pending = new Map<string, Promise<KolorAgent>>();
  readonly #targets = new Map<string, string>();

  constructor(options: AgentPoolOptions) {
    this.#options = options;
  }

  /** Compatibility no-op for callers that used to refresh connections. */
  async ensureSignature(): Promise<boolean> {
    return false;
  }

  async get(sessionId: string, context: AgentMessage[], target: ModelTarget): Promise<KolorAgent> {
    const signature = signatureOf(target);
    const existing = this.#agents.get(sessionId);
    if (existing !== undefined) {
      if (this.#targets.get(sessionId) !== signature) {
        await this.disposeSession(sessionId);
      } else {
        this.#syncContext(existing, context);
        return existing;
      }
    }

    const pending = this.#pending.get(sessionId);
    if (pending !== undefined) {
      const agent = await pending;
      this.#syncContext(agent, context);
      return agent;
    }

    const tools: ToolDefinition[] = this.#options.toolsForSession?.() ?? [];

    const creation = KolorAgent.create(
      {
        apiUrl: target.apiUrl,
        apiModelName: target.apiModelName,
        apiKey: target.apiKey,
        apiProtocol: target.apiProtocol,
        ...(target.vendor === undefined ? {} : { apiVendor: target.vendor }),
        agentId: sessionId,
        ...(this.#options.systemPrompt === undefined
          ? {}
          : { systemPrompt: this.#options.systemPrompt }),
      },
      {
        id: sessionId,
        ...(tools.length === 0 ? {} : { tools }),
        ...(this.#options.kolorFrame === undefined
          ? {}
          : { kolorFrame: this.#options.kolorFrame }),
        ...(this.#options.logger === undefined ? {} : { logger: this.#options.logger }),
        ...(this.#options.onEvent === undefined
          ? {}
          : { onEvent: (event) => this.#options.onEvent?.(sessionId, event) }),
      },
    )
      .then((agent) => {
        this.#agents.set(sessionId, agent);
        this.#targets.set(sessionId, signature);
        return agent;
      })
      .finally(() => {
        this.#pending.delete(sessionId);
      });

    this.#pending.set(sessionId, creation);
    const agent = await creation;
    this.#syncContext(agent, context);
    return agent;
  }

  async disposeSession(sessionId: string): Promise<void> {
    const pending = this.#pending.get(sessionId);
    if (pending !== undefined) {
      await pending.catch(() => undefined);
    }
    const agent = this.#agents.get(sessionId);
    this.#agents.delete(sessionId);
    this.#pending.delete(sessionId);
    this.#targets.delete(sessionId);
    await agent?.dispose();
  }

  /** Dispose every live agent (used on shutdown). */
  async invalidate(): Promise<void> {
    const pending = [...this.#pending.values()];
    if (pending.length > 0) await Promise.allSettled(pending);
    const agents = [...this.#agents.values()];
    this.#agents.clear();
    this.#pending.clear();
    this.#targets.clear();
    await Promise.allSettled(agents.map((agent) => agent.dispose()));
  }

  async close(): Promise<void> {
    await this.invalidate();
  }

  get size(): number {
    return this.#agents.size;
  }

  #syncContext(agent: KolorAgent, context: AgentMessage[]): void {
    const current = JSON.stringify(agent.exportContext());
    if (current !== JSON.stringify(context)) {
      agent.importContext(context, { mode: 'replace' });
    }
  }
}

/** Stable identity of a model target; hashed so the key is not kept as a map value. */
function signatureOf(target: ModelTarget): string {
  return createHash('sha1')
    .update(
      `${target.apiProtocol}\n${target.vendor ?? ''}\n${target.apiUrl}\n${target.apiModelName}\n${target.apiKey}`,
    )
    .digest('hex');
}

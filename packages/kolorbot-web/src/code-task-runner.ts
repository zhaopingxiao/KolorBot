import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';

/** Budget for one code-task condition check. */
export const CODE_TASK_TIMEOUT_MS = 40_000;

const MAX_ERROR_LENGTH = 4000;

export interface CodeTaskInput {
  taskId: string;
  name: string;
  instruction: string;
  code: string;
  method: string;
  now: Date;
  workspace: string;
}

export interface CodeTaskRunResult {
  /** Result of the named method. Only the boolean `true` triggers. */
  triggered: boolean;
  /** Set when execution failed or timed out. */
  error?: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export interface CodeTaskRunOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Run an AI-authored CommonJS module in a worker thread.
 *
 * The module can export the configured method with `module.exports = { check }`
 * or `exports.check = ...`. The method may be async and receives a small context
 * object. It executes with Node's regular capabilities (files, fetch, built-in
 * modules), so this is not a security sandbox — it is process isolation and a
 * hard timeout. The caller owns the model and should treat the code as trusted
 * local automation.
 */
export function runCodeTask(
  input: CodeTaskInput,
  options: CodeTaskRunOptions = {},
): Promise<CodeTaskRunResult> {
  const timeoutMs = options.timeoutMs ?? CODE_TASK_TIMEOUT_MS;
  return new Promise((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    // Keep the synthetic module directly under the workspace so relative
    // require('./helper.js') and __dirname match what the AI code expects.
    const filename = resolve(join(input.workspace, `.kolorbot-code-${input.taskId}.cjs`));
    const worker = new Worker(CODE_WORKER_SOURCE, {
      eval: true,
      name: `schedule-code-${input.taskId}`,
      workerData: {
        code: input.code,
        method: input.method,
        filename,
        context: {
          taskId: input.taskId,
          name: input.name,
          instruction: input.instruction,
          now: input.now.toISOString(),
          workspace: input.workspace,
        },
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 256,
        maxYoungGenerationSizeMb: 64,
      },
    });

    let timer: NodeJS.Timeout | undefined;
    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const finish = (result: CodeTaskRunResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate().catch(() => undefined);
      resolvePromise(result);
    };

    timer = setTimeout(() => {
      timedOut = true;
      finish({ triggered: false, timedOut: true, error: `code task timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    timer.unref?.();

    const onAbort = (): void => {
      aborted = true;
      finish({ triggered: false, aborted: true, error: 'code task aborted' });
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();

    worker.once('message', (message: unknown) => {
      if (message !== null && typeof message === 'object') {
        const record = message as { ok?: unknown; result?: unknown; error?: unknown };
        if (record.ok === true) {
          finish({ triggered: record.result === true });
          return;
        }
        if (typeof record.error === 'string') {
          finish({ triggered: false, error: truncateError(record.error) });
          return;
        }
      }
      finish({ triggered: false, error: 'code task returned an invalid result' });
    });

    worker.once('error', (error: unknown) => {
      finish({
        triggered: false,
        error: truncateError(error instanceof Error ? (error.stack ?? error.message) : String(error)),
      });
    });

    worker.once('exit', (code: number) => {
      if (settled) return;
      finish({
        triggered: false,
        error: timedOut
          ? `code task timed out after ${timeoutMs}ms`
          : aborted
            ? 'code task aborted'
            : `code task exited without a result (exit code ${code})`,
      });
    });
  });
}

function truncateError(value: string): string {
  return value.length > MAX_ERROR_LENGTH ? `${value.slice(0, MAX_ERROR_LENGTH)}…` : value;
}

/**
 * Worker source assembled as a string so it works identically under tsx (src)
 * and the compiled dist build. `String.raw` keeps the newline escape for the
 * wrapped module source intact.
 */
const CODE_WORKER_SOURCE = String.raw`
// Use process.getBuiltinModule instead of static import/require so this eval
// worker parses as both an ESM module (repo's package type) and CJS (SEA).
const { parentPort, workerData } = process.getBuiltinModule('node:worker_threads');
const { createRequire } = process.getBuiltinModule('node:module');
const { dirname } = process.getBuiltinModule('node:path');
const vm = process.getBuiltinModule('node:vm');

(async () => {
  // A pending promise alone does not keep a worker's event loop alive. Keep the
  // worker waiting until the parent's timeout terminates it.
  const keepAlive = setInterval(() => {}, 60000);
  try {
    if (typeof workerData.code !== 'string' || typeof workerData.method !== 'string') {
      throw new Error('invalid code task configuration');
    }
    const module = { exports: {} };
    const requireForTask = createRequire(workerData.filename);
    const wrapped = '(async function (exports, require, module, __filename, __dirname, context) {\n' + workerData.code + '\n})';
    const factory = vm.runInThisContext(wrapped, { filename: workerData.filename });
    await factory.call(
      module.exports,
      module.exports,
      requireForTask,
      module,
      workerData.filename,
      dirname(workerData.filename),
      workerData.context,
    );
    const target = module.exports && module.exports[workerData.method];
    if (typeof target !== 'function') {
      throw new Error('method "' + workerData.method + '" is not exported by module.exports');
    }
    const value = await target.call(module.exports, workerData.context);
    parentPort.postMessage({ ok: true, result: value === true });
  } catch (error) {
    parentPort.postMessage({
      ok: false,
      error: error && error.stack ? String(error.stack) : String(error),
    });
  } finally {
    clearInterval(keepAlive);
  }
})();
`;

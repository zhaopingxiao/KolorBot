import { CliError } from './cli.js';
import { commandUsage, parseCommandLine, type CommandOptions } from './commands.js';
import { parsePort, resolveCoreConfig } from './core-config.js';
import { chooseServerPort, FALLBACK_PORT } from './port.js';
import { createKolorHarnessServer, type KolorHarnessServer } from './core-server.js';

/** Run the CLI once. Exported so the SEA entry can call it without top-level await. */
export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  let options: CommandOptions;
  try {
    options = parseCommandLine(argv);
  } catch (error) {
    console.error(error instanceof CliError ? error.message : String(error));
    console.error('');
    console.error(commandUsage());
    process.exitCode = 1;
    return;
  }

  if (options.help === true) {
    console.log(commandUsage());
    return;
  }

  try {
    let port = options.port;
    const rawEnvPort = process.env.KOLOR_WEB_PORT?.trim() ?? '';
    const envPort = rawEnvPort === '' ? undefined : parsePort(rawEnvPort);
    if (rawEnvPort !== '' && envPort === undefined) {
      console.warn(`ignoring invalid KOLOR_WEB_PORT "${rawEnvPort}" (expected an integer from 0 to 65535)`);
    }
    if (port === undefined && envPort === undefined) {
      const config = resolveCoreConfig({
        ...(options.host === undefined ? {} : { host: options.host }),
      });
      const candidates =
        config.port === FALLBACK_PORT ? [config.port] : [config.port, FALLBACK_PORT];
      port = await chooseServerPort(config.host, candidates);
      if (port === 0) {
        console.log(`ports ${candidates.join(', ')} unavailable; using a random free port`);
      } else if (port !== config.port) {
        console.log(`port ${config.port} unavailable; using ${port}`);
      }
    }

    const app = await createKolorHarnessServer({
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(port === undefined ? {} : { port }),
    });
    logWeb(app);
    installShutdown(async () => {
      await app.close();
    });
  } catch (error) {
    console.error('failed to start KolorHarness:', describe(error));
    process.exitCode = 1;
  }
}

function logWeb(app: KolorHarnessServer): void {
  const host = app.config.host;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  console.log(`KolorHarness web  http://${formatHost(displayHost)}:${app.port}`);
  console.log(`listen        ${formatHost(host)}:${app.port}`);
  const active = app.providers.activeView({
    apiUrl: app.config.apiUrl,
    apiModelName: app.config.apiModelName,
    apiKey: app.config.apiKey,
  });
  console.log(
    `model         ${
      active.source === 'none' ? '未配置（请在 Web 的「模型」页添加提供商）' : active.label
    }`,
  );
  console.log(`home          ${app.config.home}`);
  console.log(`workspaces    ${app.config.workspaceRegistryPath}`);
}

function installShutdown(close: () => Promise<void>): void {
  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    console.log(`\n${signal}: shutting down`);
    try {
      await close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

function formatHost(host: string): string {
  return host.includes(':') ? `[${host}]` : host;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

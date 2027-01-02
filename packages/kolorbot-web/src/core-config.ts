import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveKolorHome } from './home.js';

/**
 * Application-level configuration for KolorHarness.
 *
 * There is deliberately no active workspace or chat here: workspaces are
 * selected by the user and registered in `<home>/workspaces.json`. Only
 * process-wide settings (bind address, model fallback, skill roots and the
 * location of the workspace registry) live in the config.
 */
export interface CoreConfig {
  host: string;
  port: number;
  /** KolorHarness home (`$KOLORHARNESS_HOME`, legacy `$KOLORCODE_HOME` / `$KOLORCORE_HOME` / `$KOLOR_HOME`, or `~/.kolorharness`). */
  home: string;
  /** Process-wide data such as providers.json and user skills. */
  stateDir: string;
  workspaceRegistryPath: string;
  userSkillsDir: string;
  builtinSkillsDir: string;
  /** User-installed server plugins: `~/.kolorharness/plupins`. */
  userPlupinsDir: string;
  builtinPlupinsDir: string;
  apiUrl: string;
  apiModelName: string;
  apiKey: string;
}

export interface CoreConfigOverrides {
  host?: string;
  port?: number;
  home?: string;
  userSkillsDir?: string;
  builtinSkillsDir?: string;
  userPlupinsDir?: string;
  builtinPlupinsDir?: string;
  apiUrl?: string;
  apiModelName?: string;
  apiKey?: string;
}

const DEFAULT_PORT = 3399;

export function resolveCoreConfig(
  overrides: CoreConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
): CoreConfig {
  const home = overrides.home ?? resolveKolorHome(env);
  // Keep the historical `<home>/agent` location for global settings so
  // existing providers.json and user skills keep working after the rename.
  const stateDir = join(home, 'agent');
  return {
    host: overrides.host ?? nonEmpty(env.KOLOR_WEB_HOST) ?? '127.0.0.1',
    port: overrides.port ?? parsePort(env.KOLOR_WEB_PORT) ?? DEFAULT_PORT,
    home,
    stateDir,
    workspaceRegistryPath: join(home, 'workspaces.json'),
    userSkillsDir:
      overrides.userSkillsDir ??
      nonEmpty(env.KOLOR_USER_SKILLS_DIR) ??
      join(stateDir, 'skills'),
    builtinSkillsDir:
      overrides.builtinSkillsDir ??
      nonEmpty(env.KOLOR_BUILTIN_SKILLS_DIR) ??
      findBuiltinSkillsDir(),
    userPlupinsDir:
      overrides.userPlupinsDir ??
      nonEmpty(env.KOLOR_PLUPINS_DIR) ??
      join(home, 'plupins'),
    builtinPlupinsDir:
      overrides.builtinPlupinsDir ??
      nonEmpty(env.KOLOR_BUILTIN_PLUPINS_DIR) ??
      findBuiltinPlupinsDir(),
    apiUrl: overrides.apiUrl ?? nonEmpty(env.KOLOR_API_URL) ?? '',
    apiModelName: overrides.apiModelName ?? nonEmpty(env.KOLOR_API_MODEL) ?? '',
    apiKey:
      overrides.apiKey !== undefined
        ? overrides.apiKey
        : (nonEmpty(env.KOLOR_API_KEY) ?? nonEmpty(env.DEEPSEEK_API_KEY) ?? ''),
  };
}

function findBuiltinSkillsDir(): string {
  return findBuiltinDirectory('skills');
}

function findBuiltinPlupinsDir(): string {
  return findBuiltinDirectory('plupins');
}

function findBuiltinDirectory(name: string): string {
  const envirRoots = [
    new URL('../../../envir/', import.meta.url),
    new URL('../../../../envir/', import.meta.url),
    new URL('../../envir/', import.meta.url),
  ];
  for (const candidate of envirRoots) {
    const root = fileURLToPath(candidate).replace(/[\\/]+$/, '');
    if (existsSync(root)) return join(root, name);
  }
  return join(fileURLToPath(envirRoots[0] as URL), name);
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

export function parsePort(value: string | undefined): number | undefined {
  const raw = value?.trim();
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) return undefined;
  return parsed;
}

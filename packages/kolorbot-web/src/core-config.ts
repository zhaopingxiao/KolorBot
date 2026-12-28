import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveKolorHome } from './home.js';

/**
 * Application-level configuration for KolorCore.
 *
 * There is deliberately no active workspace or chat here: workspaces are
 * selected by the user and registered in `<home>/workspaces.json`. Only
 * process-wide settings (bind address, model fallback, skill roots and the
 * location of the workspace registry) live in the config.
 */
export interface CoreConfig {
  host: string;
  port: number;
  /** KolorCore home (`$KOLORCORE_HOME`, legacy `$KOLOR_HOME`, or `~/.kolorcore`). */
  home: string;
  /** Process-wide data such as providers.json and user skills. */
  stateDir: string;
  workspaceRegistryPath: string;
  userSkillsDir: string;
  builtinSkillsDir: string;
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
    apiUrl: overrides.apiUrl ?? nonEmpty(env.KOLOR_API_URL) ?? '',
    apiModelName: overrides.apiModelName ?? nonEmpty(env.KOLOR_API_MODEL) ?? '',
    apiKey:
      overrides.apiKey !== undefined
        ? overrides.apiKey
        : (nonEmpty(env.KOLOR_API_KEY) ?? nonEmpty(env.DEEPSEEK_API_KEY) ?? ''),
  };
}

function findBuiltinSkillsDir(): string {
  const candidates = [
    new URL('../../../inner/skills/', import.meta.url),
    new URL('../../../../inner/skills/', import.meta.url),
    new URL('../../inner/skills/', import.meta.url),
  ];
  for (const candidate of candidates) {
    const path = fileURLToPath(candidate).replace(/[\\/]+$/, '');
    if (existsSync(path)) return path;
  }
  return fileURLToPath(candidates[0] as URL).replace(/[\\/]+$/, '');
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

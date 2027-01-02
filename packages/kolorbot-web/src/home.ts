import { cpSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * KolorHarness's global home (`KOLORHARNESS_HOME`, legacy `KOLORCODE_HOME` /
 * `KOLORCORE_HOME` / `KOLOR_HOME`, or `~/.kolorharness`). On the first
 * default-home launch, move the previous `~/.kolorcode` (KolorCode),
 * `~/.kolorcore` (KolorCore) or `~/.kolorbot` directory to the new name so
 * providers and workspace registrations survive the rename.
 */
export function resolveKolorHome(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory: string = homedir(),
): string {
  const configured = (
    env.KOLORHARNESS_HOME ??
    env.KOLORCODE_HOME ??
    env.KOLORCORE_HOME ??
    env.KOLOR_HOME
  )?.trim();
  if (configured !== undefined && configured !== '') return resolve(configured);
  const current = join(homeDirectory, '.kolorharness');
  if (existsSync(current)) return current;
  for (const legacyName of ['.kolorcode', '.kolorcore', '.kolorbot']) {
    const legacy = join(homeDirectory, legacyName);
    if (!existsSync(legacy)) continue;
    try {
      renameSync(legacy, current);
      return current;
    } catch {
      try {
        cpSync(legacy, current, { recursive: true });
        return current;
      } catch {
        return legacy;
      }
    }
  }
  return current;
}

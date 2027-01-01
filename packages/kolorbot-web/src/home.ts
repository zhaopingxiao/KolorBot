import { cpSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * KolorCode's global home (`KOLORCODE_HOME`, legacy `KOLORCORE_HOME` /
 * `KOLOR_HOME`, or `~/.kolorcode`). On the first default-home launch, move
 * the previous `~/.kolorcore` (KolorCore) or `~/.kolorbot` directory to the
 * new name so providers and workspace registrations survive the rename.
 */
export function resolveKolorHome(
  env: NodeJS.ProcessEnv = process.env,
  homeDirectory: string = homedir(),
): string {
  const configured = (env.KOLORCODE_HOME ?? env.KOLORCORE_HOME ?? env.KOLOR_HOME)?.trim();
  if (configured !== undefined && configured !== '') return resolve(configured);
  const current = join(homeDirectory, '.kolorcode');
  if (existsSync(current)) return current;
  for (const legacyName of ['.kolorcore', '.kolorbot']) {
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

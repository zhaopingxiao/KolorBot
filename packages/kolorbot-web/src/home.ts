import { cpSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * KolorCore's global home (`KOLORCORE_HOME`, legacy `KOLOR_HOME`, or
 * `~/.kolorcore`). On the first default-home launch, move the old
 * `~/.kolorbot` directory to the new name so providers and workspace
 * registrations survive the rename.
 */
export function resolveKolorHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env.KOLORCORE_HOME ?? env.KOLOR_HOME)?.trim();
  if (configured !== undefined && configured !== '') return resolve(configured);
  const current = join(homedir(), '.kolorcore');
  const legacy = join(homedir(), '.kolorbot');
  if (!existsSync(current) && existsSync(legacy)) {
    try {
      renameSync(legacy, current);
    } catch {
      try {
        cpSync(legacy, current, { recursive: true });
      } catch {
        return legacy;
      }
    }
  }
  return current;
}

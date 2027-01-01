import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { resolveCoreConfig } from '../src/core-config.js';
import { resolveKolorHome } from '../src/home.js';
import { migrateLegacyWorkspaceData, workspaceDbPath } from '../src/workspace-store.js';

test('default home migrates .kolorcore and .kolorbot to .kolorcode', () => {
  for (const legacyName of ['.kolorcore', '.kolorbot']) {
    const home = mkdtempSync(join(tmpdir(), 'kolorcode-home-migration-'));
    try {
      const legacy = join(home, legacyName);
      mkdirSync(legacy, { recursive: true });
      writeFileSync(join(legacy, 'providers.json'), '{"version":1}', 'utf8');
      const resolved = resolveKolorHome({}, home);
      assert.equal(resolved, join(home, '.kolorcode'));
      assert.equal(readFileSync(join(resolved, 'providers.json'), 'utf8'), '{"version":1}');
      assert.equal(existsSync(legacy), false);
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
});

test('KOLORCODE_HOME wins while KOLORCORE_HOME and KOLOR_HOME stay compatible', () => {
  const home = mkdtempSync(join(tmpdir(), 'kolorcode-home-env-'));
  try {
    const current = join(home, 'current');
    const core = join(home, 'core');
    const old = join(home, 'old');
    assert.equal(resolveKolorHome({ KOLORCODE_HOME: current, KOLORCORE_HOME: core }, home), current);
    assert.equal(resolveKolorHome({ KOLORCORE_HOME: core, KOLOR_HOME: old }, home), core);
    assert.equal(resolveKolorHome({ KOLOR_HOME: old }, home), old);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('workspace migration merges legacy db and plugin data into an existing .kolorcode', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'kolorcode-workspace-migration-'));
  try {
    const legacyDir = join(workspace, '.kolorcore');
    const currentDir = join(workspace, '.kolorcode');
    mkdirSync(join(legacyDir, 'plupins', 'notifications'), { recursive: true });
    mkdirSync(currentDir, { recursive: true });
    writeFileSync(join(legacyDir, 'chats.db'), 'legacy-db', 'utf8');
    writeFileSync(join(legacyDir, 'plupins', 'notifications', 'notifications.json'), '[]', 'utf8');
    writeFileSync(join(currentDir, 'sentinel.txt'), 'keep', 'utf8');

    migrateLegacyWorkspaceData(workspace);
    assert.equal(readFileSync(join(currentDir, 'chats.db'), 'utf8'), 'legacy-db');
    assert.equal(
      readFileSync(join(currentDir, 'plupins', 'notifications', 'notifications.json'), 'utf8'),
      '[]',
    );
    assert.equal(readFileSync(join(currentDir, 'sentinel.txt'), 'utf8'), 'keep');
    assert.equal(workspaceDbPath(workspace), join(currentDir, 'chats.db'));
  } finally {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('built-in environment is envir with only the three built-in plupins and no built-in skill', () => {
  const home = mkdtempSync(join(tmpdir(), 'kolorcode-builtin-env-'));
  try {
    const config = resolveCoreConfig({}, { KOLORCODE_HOME: home });
    assert.equal(basename(config.builtinPlupinsDir), 'plupins');
    assert.equal(basename(dirname(config.builtinPlupinsDir)), 'envir');
    assert.deepEqual(readdirSync(config.builtinPlupinsDir).sort(), [
      'browseruse',
      'notifications',
      'schedule',
    ]);
    assert.equal(basename(config.builtinSkillsDir), 'skills');
    assert.equal(basename(dirname(config.builtinSkillsDir)), 'envir');
    assert.equal(config.builtinSkillsDir, join(dirname(config.builtinPlupinsDir), 'skills'));
    assert.equal(existsSync(config.builtinSkillsDir), false);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

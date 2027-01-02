import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { resolveCoreConfig } from '../src/core-config.js';
import { resolveKolorHome } from '../src/home.js';
import { migrateLegacyWorkspaceData, workspaceDbPath } from '../src/workspace-store.js';

test('default home migrates .kolorcode, .kolorcore and .kolorbot to .kolorharness', () => {
  for (const legacyName of ['.kolorcode', '.kolorcore', '.kolorbot']) {
    const home = mkdtempSync(join(tmpdir(), 'kolorharness-home-migration-'));
    try {
      const legacy = join(home, legacyName);
      mkdirSync(legacy, { recursive: true });
      writeFileSync(join(legacy, 'providers.json'), '{"version":1}', 'utf8');
      const resolved = resolveKolorHome({}, home);
      assert.equal(resolved, join(home, '.kolorharness'));
      assert.equal(readFileSync(join(resolved, 'providers.json'), 'utf8'), '{"version":1}');
      assert.equal(existsSync(legacy), false);
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
});

test('KOLORHARNESS_HOME wins while KOLORCODE_HOME, KOLORCORE_HOME and KOLOR_HOME stay compatible', () => {
  const home = mkdtempSync(join(tmpdir(), 'kolorharness-home-env-'));
  try {
    const current = join(home, 'current');
    const code = join(home, 'code');
    const core = join(home, 'core');
    const old = join(home, 'old');
    assert.equal(
      resolveKolorHome(
        { KOLORHARNESS_HOME: current, KOLORCODE_HOME: code, KOLORCORE_HOME: core },
        home,
      ),
      current,
    );
    assert.equal(resolveKolorHome({ KOLORCODE_HOME: code, KOLORCORE_HOME: core }, home), code);
    assert.equal(resolveKolorHome({ KOLORCORE_HOME: core, KOLOR_HOME: old }, home), core);
    assert.equal(resolveKolorHome({ KOLOR_HOME: old }, home), old);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('workspace migration merges legacy db and plugin data into an existing .kolorharness', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'kolorharness-workspace-migration-'));
  try {
    const legacyDir = join(workspace, '.kolorcode');
    const currentDir = join(workspace, '.kolorharness');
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
  const home = mkdtempSync(join(tmpdir(), 'kolorharness-builtin-env-'));
  try {
    const config = resolveCoreConfig({}, { KOLORHARNESS_HOME: home });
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

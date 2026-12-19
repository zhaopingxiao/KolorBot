import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parsePort, resolveWebConfig } from '../src/config.js';

test('default config keeps agentRoot and frameRoot separate under home/agent', () => {
  const home = join(tmpdir(), 'kolorbot-config-home');
  const config = resolveWebConfig({}, { KOLOR_HOME: home });
  assert.equal(config.agentRoot, join(home, 'agent'));
  assert.equal(config.frameRoot, join(home, 'agent', 'workspace'));
  assert.equal(config.userSkillsDir, join(home, 'agent', 'skills'));
  assert.equal(config.conversationDbPath, join(home, 'agent', 'conversation-long.db'));
  assert.equal('skillsDir' in config, false);
  assert.equal('kolorbotSkillsDir' in config, false);
});

test('KOLOR_FRAME_ROOT overrides only the workspace, not agentRoot or the conversation DB', () => {
  const home = join(tmpdir(), 'kolorbot-config-home');
  const workspace = join(tmpdir(), 'kolorbot-config-workspace');
  const config = resolveWebConfig(
    {},
    { KOLOR_HOME: home, KOLOR_FRAME_ROOT: workspace },
  );
  assert.equal(config.agentRoot, join(home, 'agent'));
  assert.equal(config.frameRoot, workspace);
  assert.equal(config.userSkillsDir, join(home, 'agent', 'skills'));
  assert.equal(config.conversationDbPath, join(home, 'agent', 'conversation-long.db'));
});

test('programmatic frameRoot and workspaceRoot aliases do not move agentRoot', () => {
  const home = join(tmpdir(), 'kolorbot-config-home');
  const frameRoot = join(tmpdir(), 'kolorbot-config-frame');
  const workspaceRoot = join(tmpdir(), 'kolorbot-config-workspace-alias');
  const viaFrameRoot = resolveWebConfig({ frameRoot }, { KOLOR_HOME: home });
  assert.equal(viaFrameRoot.agentRoot, join(home, 'agent'));
  assert.equal(viaFrameRoot.frameRoot, frameRoot);
  const viaWorkspaceRoot = resolveWebConfig(
    { frameRoot, workspaceRoot },
    { KOLOR_HOME: home, KOLOR_FRAME_ROOT: join(home, 'ignored-env') },
  );
  assert.equal(viaWorkspaceRoot.agentRoot, join(home, 'agent'));
  assert.equal(viaWorkspaceRoot.frameRoot, workspaceRoot);
});

test('ignored legacy skill environment and port parsing', () => {
  const home = join(tmpdir(), 'kolorbot-config-home');
  const config = resolveWebConfig(
    {},
    {
      KOLOR_HOME: home,
      KOLOR_SKILLS_DIR: join(home, 'legacy-skills'),
      KOLOR_KOLORBOT_SKILLS_DIR: join(home, 'legacy-kolorbot-skills'),
      KOLOR_WEB_PORT: '0',
    },
  );
  assert.equal(config.userSkillsDir, join(home, 'agent', 'skills'));
  assert.equal(config.port, 0);
  assert.equal(parsePort('0'), 0);
  assert.equal(parsePort('3399'), 3399);
  assert.equal(parsePort('65535'), 65535);
  assert.equal(parsePort('65536'), undefined);
  assert.equal(parsePort('-1'), undefined);
  assert.equal(parsePort('abc'), undefined);
  assert.equal(parsePort(''), undefined);
});

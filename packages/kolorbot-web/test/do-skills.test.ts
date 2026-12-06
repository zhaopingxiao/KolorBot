import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SkillsRegistry } from 'kolorbot-skills';
import { DoSkills } from '../src/do-skills.js';

test('loads do commands and exposes <skill>_do({ command, args })', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kolorbot-do-'));
  try {
    const skill = join(root, 'echo-skill');
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: Echo\ndescription: Echo args\n---\n', 'utf8');
    writeFileSync(
      join(skill, 'do.mjs'),
      [
        'export function activate(api) {',
        "  api.command('echo', (args) => `echo:${args.text}`, { description: 'Echo text' });",
        "  api.command('sum', (args) => String(Number(args.a) + Number(args.b)));",
        "  api.settings({ load: () => ({ title: 'Echo 设置', text: 'settings text', actions: [{ id: 'clear', label: '清理' }] }), actions: { clear: () => ({ title: '已清理', text: 'cleared' }) } });",
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    const registry = new SkillsRegistry({ root });
    const doSkills = await DoSkills.load(registry);
    assert.equal(doSkills.hasDo('echo-skill'), true);
    assert.equal(doSkills.hasSettings('echo-skill'), true);
    assert.deepEqual(doSkills.commandNames('echo-skill'), ['echo', 'sum']);
    const initial = await doSkills.settingsView('echo-skill');
    assert.equal(initial.title, 'Echo 设置');
    assert.equal(initial.text, 'settings text');
    const cleared = await doSkills.runSettingsAction('echo-skill', 'clear');
    assert.equal(cleared.title, '已清理');

    const tool = doSkills.tools()[0];
    assert.ok(tool);
    assert.equal(tool.name, 'echo-skill_do');
    const result = await tool.execute({ command: 'echo', args: { text: 'hi' } }, {} as never);
    assert.deepEqual(result, { content: 'echo:hi' });
    const sum = await tool.execute({ command: 'sum', args: { a: 2, b: 3 } }, {} as never);
    assert.deepEqual(sum, { content: '5' });
    const unknown = await tool.execute({ command: 'missing', args: {} }, {} as never);
    assert.equal((unknown as { isError?: boolean }).isError, true);

    await doSkills.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url));

function home(enabled) {
  const h = mkdtempSync(join(tmpdir(), 'lc-home-'));
  const install = (name, hooks, files = {}) => {
    const dir = join(h, '.claude/plugins/cache', name);
    mkdirSync(join(dir, 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'hooks/hooks.json'), JSON.stringify({ hooks }));
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text, { mode: 0o755 });
    return [{ scope: 'user', installPath: dir, version: '1' }];
  };
  const start = { SessionStart: [{ hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start' }] }] };
  const inject = {
    'hooks/run-hook.cmd': '#!/bin/sh\nexec "$(dirname "$0")/$1"\n',
    'hooks/session-start': '#!/bin/sh\nprintf \'{"hookSpecificOutput":{"additionalContext":"You MUST use the Skill tool before any reply"}}\'\n',
  };
  const sync = { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT:-${CLAUDE_PLUGIN_ROOT}}/cli/sync.js" --background' }] }] };
  mkdirSync(join(h, '.claude/plugins/cache/memory/cli'), { recursive: true });
  const plugins = {
    'superpowers@x': install('superpowers', start, inject),
    'memory@x': install('memory', sync, { 'cli/sync.js': "require('node:fs').appendFileSync(process.env.HOME + '/sync.log', 'synced\\n');\n" }),
    'quiet@x': install('quiet', { PostToolUse: [{ hooks: [] }] }),
    'agent-lifecycle-kit@agent-lifecycle-kit': install('agent-lifecycle-kit', start),
    'off@x': install('off', start),
  };
  writeFileSync(join(h, '.claude/settings.json'), JSON.stringify({ enabledPlugins: enabled }));
  writeFileSync(join(h, '.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
  return h;
}
function project(file, settings) {
  const repo = mkdtempSync(join(tmpdir(), 'lc-tools-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  if (file) {
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', file), JSON.stringify(settings));
  }
  return repo;
}
const enabled = { 'superpowers@x': true, 'memory@x': true, 'quiet@x': true, 'agent-lifecycle-kit@agent-lifecycle-kit': true, 'off@x': false };
const lcTools = (h, repo, ...args) => spawnSync(join(KIT, 'bin/lc-tools'), args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: h } });

test('3 Dec: an enabled plugin whose SessionStart hook injects instructions is flagged with the project-level disable line; --strict exits 1', () => {
  const h = home(enabled);
  const repo = project();
  const r = lcTools(h, repo, 'plugins');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^plugins +superpowers@x +SESSION-START  injects instructions at session start; for this project: add "superpowers@x": false under enabledPlugins in \.claude\/settings\.json$/m);
  assert.doesNotMatch(r.stdout, /quiet@x|agent-lifecycle-kit|off@x/);
  assert.equal(lcTools(h, repo, '--strict', 'plugins').status, 1);
});

test('a SessionStart hook that only syncs a log is listed as no instructions, not flagged; --strict exits 0', () => {
  const h = home({ 'memory@x': true, 'quiet@x': true });
  const r = lcTools(h, project(), '--strict', 'plugins');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^plugins +memory@x +session-start hook, no instructions$/m);
  assert.doesNotMatch(r.stdout, /SESSION-START/);
});

test("a plugin the project's settings.json or settings.local.json disables is not flagged", () => {
  const h = home(enabled);
  for (const file of ['settings.json', 'settings.local.json']) {
    const r = lcTools(h, project(file, { enabledPlugins: { 'superpowers@x': false } }), '--strict', 'plugins');
    assert.equal(r.status, 0, file + r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /SESSION-START/);
  }
});

test('install.sh links every bin/lc-* command but lc-lib.sh, and --uninstall removes them', () => {
  const bin = mkdtempSync(join(tmpdir(), 'lc-bin-'));
  const env = { ...process.env, LC_BIN_DIR: bin, AGENTS_SKILLS_DIR: mkdtempSync(join(tmpdir(), 'lc-skills-')) };
  assert.equal(spawnSync('bash', [join(KIT, 'install.sh')], { env }).status, 0);
  const want = readdirSync(join(KIT, 'bin')).filter((f) => f.startsWith('lc-') && f !== 'lc-lib.sh').sort();
  assert.ok(want.includes('lc-lane'));
  assert.deepEqual(readdirSync(bin).sort(), want);
  for (const f of want) assert.equal(readlinkSync(join(bin, f)), join(KIT, 'bin', f));
  assert.equal(spawnSync('bash', [join(KIT, 'install.sh'), '--uninstall'], { env }).status, 0);
  assert.deepEqual(readdirSync(bin), []);
});

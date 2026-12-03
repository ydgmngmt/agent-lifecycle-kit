import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const HOOK = join(KIT, 'hooks/session-start.sh');

function repo(withProject) {
  const dir = mkdtempSync(join(tmpdir(), 'lc-start-'));
  spawnSync('git', ['init', '-q', dir]);
  if (withProject) {
    mkdirSync(join(dir, '.agents'));
    writeFileSync(join(dir, '.agents/project.yaml'), 'handoff_dir: /tmp/h\n');
  }
  mkdirSync(join(dir, 'src'));
  return dir;
}

const run = (input, cwd = tmpdir()) => spawnSync(HOOK, [], { cwd, encoding: 'utf8', input });

test('3 Dec: after a compaction in a project repo the session gets the worker.md line and the whole adlc-mode skill back', () => {
  const r = run(JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', cwd: join(repo(true), 'src') }));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'SessionStart');
  assert.ok(out.additionalContext.includes(`reread ${KIT}/skills/adlc-mode/worker.md before your next action`));
  assert.match(out.additionalContext, /The lead: reload the lead skill, run lc-pstack path, reread the playbook you are in\./);
  assert.ok(out.additionalContext.endsWith(readFileSync(join(KIT, 'skills/adlc-mode/SKILL.md'), 'utf8')));
});

test('outside a project repo, or with input that is not JSON, the hook prints nothing and exits 0', () => {
  for (const input of [JSON.stringify({ source: 'resume', cwd: repo(false) }), 'not json']) {
    const r = run(input, repo(false));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
  }
});

test('hooks.json runs it at SessionStart for compact and resume', () => {
  const entry = JSON.parse(readFileSync(join(KIT, 'hooks/hooks.json'), 'utf8')).hooks.SessionStart[0];
  assert.equal(entry.matcher, 'compact|resume');
  assert.equal(entry.hooks[0].command, '"${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"');
});

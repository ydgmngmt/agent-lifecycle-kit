import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSteps, questions } from './gate.mjs';
import { parseProject } from '../board/config.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url));
const GATE = join(KIT, 'gate/gate.mjs');
const WORKER = `Read ${join(KIT, 'skills/adlc-mode')}/worker.md before anything else.`;
const READY = `handoff_dir: $STATE
gate_ready_mode: enforce
profiles:
  pr: true
merge:
  pr: gh pr merge {pr} --merge --match-head-commit {sha}
gate_ready:
  profile: command profiles.pr
  run-lane: session q.md on sonnet/medium after profile
  audit-lane: session q.md on opus/high after profile
`;

function fixture(yaml) {
  const repo = mkdtempSync(join(tmpdir(), 'lc-ready-'));
  const sh = (cmd) => {
    const r = spawnSync('bash', ['-c', cmd], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  sh('git init -q -b main && git config user.name t && git config user.email t@t');
  mkdirSync(join(repo, '.agents'));
  writeFileSync(join(repo, '.agents/project.yaml'), yaml.replaceAll('$STATE', `${repo}/state`));
  writeFileSync(join(repo, 'q.md'), '1. Is it right?\n');
  sh('git add -A && git commit -qm one && git checkout -q -b stage/s1 && git checkout -q -b feat && echo a > a.txt && git add a.txt && git commit -qm work');
  const fake = mkdtempSync(join(tmpdir(), 'lc-ready-bin-'));
  writeFileSync(join(fake, 'gh'), `#!/bin/sh
d=$(dirname "$0")
echo "$*" | head -1 >> "$d/gh.log"
case "$*" in
  *"pr view"*) cat "$d/view.json" 2>/dev/null || echo '{}' ;;
  *"pr comment"*) echo "https://github.com/o/r/pull/7#issuecomment-1" ;;
esac
exit 0
`, { mode: 0o755 });
  writeFileSync(join(fake, 'tmux'), `#!/bin/sh
printf '%s\\n' "$*" >> "${fake}/tmux.log"
case "$1" in
  new-window|new-session) echo @9 ;;
  capture-pane) echo working ;;
  list-windows) cat "${fake}/windows" 2>/dev/null ;;
esac
exit 0
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}`, LC_GATE_STEP: '', LC_SESSION: '', LC_TMUX_SESSION: 'lc-ready-test', LC_TRUST_WAIT: '1', LC_OPEN_TAB: '', LC_CLOSE_DELAY: '0' };
  const lc = (more, ...args) => spawnSync('node', [GATE, ...args], { cwd: repo, encoding: 'utf8', env: { ...env, ...more } });
  const hook = (input) => spawnSync('node', [GATE, 'hook'], { cwd: repo, encoding: 'utf8', env, input: JSON.stringify({ cwd: repo, ...input }) });
  const dir = join(repo, 'state/gates/ready/feat');
  const record = (step, status, sha = sh('git rev-parse HEAD')) => {
    mkdirSync(join(dir, 'records'), { recursive: true });
    writeFileSync(join(dir, 'records', `${step}.json`), JSON.stringify({ step, status, sha, evidence: '/e', by: `gate-feat-${step}`, at: new Date().toISOString(), reason: '', spawned: true }));
  };
  const view = (head) => writeFileSync(join(fake, 'view.json'), JSON.stringify({ headRefName: 'feat', headRefOid: head, baseRefName: 'stage/s1', number: 7 }));
  const ghLog = () => (existsSync(join(fake, 'gh.log')) ? readFileSync(join(fake, 'gh.log'), 'utf8') : '');
  return { repo, sh, lc, hook, record, view, ghLog, dir, fake };
}

const merge = (command) => ({ tool_name: 'Bash', tool_input: { command } });

test('a merge into a stage branch with only an audit-lane PASS and no run lane is refused, naming the command', () => {
  const f = fixture(READY);
  const head = f.sh('git rev-parse HEAD');
  f.view(head);
  f.record('profile', 'pass');
  f.record('audit-lane', 'pass');
  const r = f.hook(merge(`gh pr merge 7 --merge --match-head-commit ${head}`));
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /ready gate for feat into stage\/s1 at [0-9a-f]{12} does not hold:\n {2}run-lane: missing/);
  assert.ok(r.stderr.includes(`Run lc-gate run ready feat until it holds, then merge with exactly: gh pr merge 7 --merge --match-head-commit ${head}`), r.stderr);
});

test('a merge with --squash when merge.pr says --merge --match-head-commit {sha} is refused; the right flags pass', () => {
  const f = fixture(READY);
  const head = f.sh('git rev-parse HEAD');
  f.view(head);
  for (const s of ['profile', 'run-lane', 'audit-lane']) f.record(s, 'pass');
  const squash = f.hook(merge('gh pr merge 7 --squash'));
  assert.equal(squash.status, 2, squash.stdout + squash.stderr);
  assert.match(squash.stderr, /flags: --merge is missing; --match-head-commit is missing; --squash is not in merge\.pr/);
  const stale = f.hook(merge(`gh pr merge 7 --merge --match-head-commit ${'0'.repeat(40)}`));
  assert.equal(stale.status, 2);
  assert.match(stale.stderr, /--match-head-commit is not the PR's head/);
  const right = f.hook(merge(`gh pr merge 7 -m --match-head-commit ${head}`));
  assert.equal(right.status, 0, right.stdout + right.stderr);
});

test('observe mode tells and lets the merge through; a repo without gate_ready passes a stage merge unchecked', () => {
  const f = fixture(READY.replace('gate_ready_mode: enforce', 'gate_ready_mode: observe'));
  f.view(f.sh('git rev-parse HEAD'));
  const r = f.hook(merge('gh pr merge 7 --squash'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /observe mode.*\n[^]*run-lane: missing/);
  const g = fixture('handoff_dir: $STATE\ngate_pr_mode: enforce\ngate_pr:\n  review: session q.md\n');
  g.view(g.sh('git rev-parse HEAD'));
  const p = g.hook(merge('gh pr merge 7 --squash'));
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stdout, '');
});

test('an Agent spawn in a project repo needs the worker.md first line; outside one, anything goes', () => {
  const f = fixture(READY);
  const verifier = f.hook({ tool_name: 'Agent', tool_input: { prompt: 'You are a verifier for PR 7. Run the flow scripts.\nReport PASS or ISSUES.' } });
  assert.equal(verifier.status, 2);
  assert.ok(verifier.stderr.includes(WORKER), verifier.stderr);
  const missing = f.hook({ tool_name: 'Task', tool_input: { prompt: 'Read /nowhere/worker.md before anything else.\nGoal: x' } });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /\/nowhere\/worker\.md does not exist/);
  assert.equal(f.hook({ tool_name: 'Agent', tool_input: { prompt: `${WORKER}\nGoal: verify PR 7.` } }).status, 0);
  const outside = mkdtempSync(join(tmpdir(), 'lc-ready-outside-'));
  assert.equal(f.hook({ tool_name: 'Task', cwd: outside, tool_input: { prompt: 'You are a verifier for PR 7.' } }).status, 0);
  assert.match(readFileSync(join(KIT, 'hooks/hooks.json'), 'utf8'), /"matcher": "Agent\|Task"/);
});

test('a FAIL posts one FAIL verdict comment, tells the owner and writes the verdict file; a second walk posts none', () => {
  const f = fixture(READY.replace('pr: true', 'pr: false'));
  const head = f.sh('git rev-parse HEAD');
  const first = f.lc({ LC_SESSION: 'owner-1' }, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD', '--owner');
  assert.match(first.stdout, /profile\s+command\s+FAIL/, first.stdout + first.stderr);
  assert.match(first.stdout, /verdict FAIL at [0-9a-f]{12}: posted https:/);
  assert.equal(f.ghLog().match(/^pr comment feat --body FAIL at /gm)?.length, 1, f.ghLog());
  assert.ok(f.ghLog().includes(`FAIL at ${head}`));
  assert.equal(JSON.parse(readFileSync(join(f.dir, 'verdicts', `${head}.json`), 'utf8')).verdict, 'FAIL');
  assert.equal(JSON.parse(readFileSync(join(f.dir, 'gate.json'), 'utf8')).owner, 'owner-1');
  assert.match(readFileSync(join(f.repo, 'state/tell.log'), 'utf8'), /\towner-1\tready feat: FAIL at [0-9a-f]{12}/);
  const second = f.lc({ LC_SESSION: 'lead-1' }, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.equal(second.status, 0, second.stderr);
  assert.equal(f.ghLog().match(/^pr comment/gm).length, 1);
  assert.equal(JSON.parse(readFileSync(join(f.dir, 'gate.json'), 'utf8')).owner, 'owner-1');
});

test("the last lane's own record posts PASS+NOTES when its findings hold a P3 row", () => {
  const f = fixture('handoff_dir: $STATE\ngate_ready:\n  profile: command true\n  audit-lane: session q.md after profile\n');
  f.record('profile', 'pass');
  const findings = join(f.dir, 'findings/audit-lane.md');
  mkdirSync(join(f.dir, 'findings'), { recursive: true });
  writeFileSync(findings, '| Q1 | Is it right? | yes | a.txt:1 | P3: F1 |\n');
  const r = f.lc({ LC_GATE_STEP: 'ready/feat/audit-lane' }, 'record', 'ready', 'feat', 'audit-lane', 'pass', '--evidence', findings, '--candidate', 'HEAD');
  assert.equal(r.status, 0, r.stderr);
  assert.match(f.ghLog(), /^pr comment feat --body PASS\+NOTES at [0-9a-f]{40}$/m);
});

test('a pure rebase carries the lane records (same patch-id) but not the profile record; a changed patch carries none', () => {
  const f = fixture(READY);
  f.record('run-lane', 'pass');
  f.record('audit-lane', 'pass');
  const walk = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(walk.stdout, /every step holds: gh pr merge feat --merge --match-head-commit [0-9a-f]{40}/, walk.stdout + walk.stderr);
  assert.match(f.ghLog(), /^pr comment feat --body PASS at /m);
  f.sh('git checkout -q stage/s1 && echo b > b.txt && git add b.txt && git commit -qm other && git checkout -q feat && git rebase -q stage/s1');
  const rebased = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.equal(rebased.status, 1);
  assert.match(rebased.stderr, /profile: recorded for [0-9a-f]{12}, not the candidate/);
  assert.doesNotMatch(rebased.stderr, /lane/);
  f.sh('echo changed > a.txt && git commit -qam amend');
  const changed = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.match(changed.stderr, /run-lane: recorded for/);
  assert.match(changed.stderr, /audit-lane: recorded for/);
});

test('4 Dec: a merge of the stage branch alone carries the lane records even when a sibling changed lines beside the PR\'s; a commit of its own beside the merge carries none', () => {
  const f = fixture(READY);
  f.sh('git checkout -q stage/s1 && seq 1 10 > n.txt && git add n.txt && git commit -qm ten && git checkout -q feat && git merge -q --no-edit stage/s1 && sed -i s/^5$/five/ n.txt && git commit -qam five');
  f.record('run-lane', 'pass');
  f.record('audit-lane', 'pass');
  writeFileSync(join(f.dir, 'gate.json'), JSON.stringify({ gate: 'ready', id: 'feat', candidate: f.sh('git rev-parse HEAD'), baseBranch: 'stage/s1' }));
  f.sh('git checkout -q stage/s1 && sed -i s/^3$/three/ n.txt && git commit -qam three && git checkout -q feat && git merge -q --no-edit stage/s1');
  const merged = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.equal(merged.status, 1);
  assert.match(merged.stderr, /profile: missing/);
  assert.doesNotMatch(merged.stderr, /lane/, merged.stderr);
  f.sh('echo own > own.txt && git add own.txt && git commit -qm own');
  const own = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.match(own.stderr, /run-lane: recorded for/);
  assert.match(own.stderr, /audit-lane: recorded for/);
});

test('4 Dec: a new head closes the run lane still running for the earlier head and releases its queue place', () => {
  const f = fixture(`${READY}lanes:\n  list: [1]\n`);
  const lane = (op, who) => spawnSync(join(KIT, 'bin/lc-lane'), [op], { cwd: f.repo, encoding: 'utf8', env: { ...process.env, PATH: `${f.fake}:${process.env.PATH}`, LC_SESSION: who } });
  const first = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(first.stdout, /started session gate-feat-run-lane/, first.stdout + first.stderr);
  writeFileSync(join(f.fake, 'windows'), '@9\tgate-feat-run-lane\n@8\tgate-feat-audit-lane\n');
  assert.equal(lane('request', 'owner-2').status, 0);
  assert.equal(lane('request', 'gate-feat-run-lane').status, 3);
  f.sh('echo b > a.txt && git commit -qam fix');
  const next = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(next.stdout, /closed gate-feat-run-lane, a session for the earlier head [0-9a-f]{12}/, next.stdout + next.stderr);
  assert.match(readFileSync(join(f.fake, 'tmux.log'), 'utf8'), /^kill-window -t @9$/m);
  assert.deepEqual(JSON.parse(readFileSync(join(f.repo, 'state/lanes/state.json'), 'utf8')).queue, []);
});

test('4 Dec: a walk after --rerun audit-lane leaves the rerun session running while the old FAIL is the record', () => {
  const f = fixture(READY);
  f.record('profile', 'pass');
  f.record('run-lane', 'pass');
  f.record('audit-lane', 'fail');
  const rerun = f.lc({ LC_SESSION: 'lead-1' }, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD', '--rerun', 'audit-lane');
  assert.match(rerun.stdout, /started session gate-feat-audit-lane/, rerun.stdout + rerun.stderr);
  writeFileSync(join(f.fake, 'windows'), '@9\tgate-feat-audit-lane\n');
  const again = f.lc({ LC_SESSION: 'owner-1' }, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(again.stdout, /session gate-feat-audit-lane started after this step's FAIL \(a rerun\) is running; waiting for its record/, again.stdout + again.stderr);
  assert.doesNotMatch(readFileSync(join(f.fake, 'tmux.log'), 'utf8'), /kill-window/);
  const findings = join(f.dir, 'findings/audit-lane.md');
  writeFileSync(findings, '| Q1 | Is it right? | yes | a.txt:1 | sound |\n');
  const rec = f.lc({ LC_GATE_STEP: 'ready/feat/audit-lane', LC_SESSION: 'gate-feat-audit-lane' }, 'record', 'ready', 'feat', 'audit-lane', 'pass', '--evidence', findings, '--candidate', 'HEAD');
  assert.equal(rec.status, 0, rec.stderr);
  const done = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(done.stdout, /audit-lane\s+session\s+PASS, by gate-feat-audit-lane; closed its window/, done.stdout);
});

test('4 Dec: the template\'s run lane is N/A, by the runner, for a diff outside paths.stack; the audit lane still runs', () => {
  const tpl = readFileSync(join(KIT, 'templates/project.yaml'), 'utf8');
  const line = tpl.match(/^  run-lane: .*$/m)[0].replace(/\s+#.*$/, '').replace('docs/review/run-lane.md', 'q.md').replace('after profile,rules', 'after profile');
  assert.match(line, / if stack /);
  const f = fixture(READY.replace(/^  run-lane: .*$/m, line).replace('gate_ready:', 'paths:\n  stack: src/**\ngate_ready:'));
  const r = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(r.stdout, /run-lane\s+session\s+N\/A \(no file changed between [0-9a-f]{12} and [0-9a-f]{12} matches paths\.stack\)/, r.stdout + r.stderr);
  assert.match(r.stdout, /started session gate-feat-audit-lane/);
  assert.doesNotMatch(r.stdout, /started session gate-feat-run-lane/);
});

test('a session step runs on its on <model>/<effort>; on is refused on other kinds, and profiles.<name> must be set', () => {
  const f = fixture('handoff_dir: $STATE\ngate_ready:\n  run-lane: session q.md on sonnet/medium\n');
  const r = f.lc({}, 'run', 'ready', 'feat', '--base', 'stage/s1', '--candidate', 'HEAD');
  assert.match(r.stdout, /started session gate-feat-run-lane on sonnet, effort medium/, r.stdout + r.stderr);
  assert.match(readFileSync(join(f.fake, 'tmux.log'), 'utf8'), /--model sonnet --effort medium/);
  assert.throws(() => parseSteps(parseProject('gate_ready:\n  p: command true on sonnet/low\n'), 'ready'), /a command step starts no session/);
  assert.throws(() => parseSteps(parseProject('gate_ready:\n  p: command profiles.pr\n'), 'ready'), /names no profiles\.pr/);
  assert.deepEqual(parseSteps(parseProject('profiles:\n  pr: pnpm verify:pr\ngate_ready:\n  p: command profiles.pr\n'), 'ready'), [{ id: 'p', kind: 'command', arg: 'pnpm verify:pr', if: null }]);
});

test('on the ready gate only sessions.lead records N/A or a carry: the owner is refused, a forged owner record fails check and the hook', () => {
  const lead = READY.replace('gate_ready_mode: enforce', 'gate_ready_mode: enforce\nsessions:\n  lead: lead-1');
  const f = fixture(lead);
  const head = f.sh('git rev-parse HEAD');
  f.view(head);
  mkdirSync(f.dir, { recursive: true });
  writeFileSync(join(f.dir, 'gate.json'), JSON.stringify({ gate: 'ready', id: 'feat', candidate: head, baseBranch: 'stage/s1', owner: 'owner-1' }));
  f.record('profile', 'pass');
  const na = (env, lane) => f.lc(env, 'record', 'ready', 'feat', lane, 'na', '--reason', 'skip', '--candidate', 'HEAD');
  for (const lane of ['run-lane', 'audit-lane']) {
    const r = na({ LC_SESSION: 'owner-1' }, lane);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /owner-1 is the owner of this gate: on the ready gate only the lead \(sessions\.lead lead-1\) records N\/A or a carry/);
  }
  assert.match(na({ LC_SESSION: '' }, 'run-lane').stderr, /LC_SESSION is unset/);
  assert.match(fixture(READY).lc({ LC_SESSION: 'lead-1' }, 'record', 'ready', 'feat', 'run-lane', 'na', '--reason', 'skip', '--candidate', 'HEAD').stderr, /sessions\.lead is unset/);
  for (const lane of ['run-lane', 'audit-lane']) writeFileSync(join(f.dir, 'records', `${lane}.json`), JSON.stringify({ step: lane, status: 'na', sha: head, evidence: '', by: 'owner-1', at: new Date().toISOString(), reason: 'skip' }));
  const forged = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /run-lane: N\/A recorded by owner-1; on the ready gate only the lead \(sessions\.lead lead-1\) may/);
  assert.equal(f.hook(merge(`gh pr merge 7 --merge --match-head-commit ${head}`)).status, 2);
  for (const lane of ['run-lane', 'audit-lane']) assert.equal(na({ LC_SESSION: 'lead-1' }, lane).status, 0);
  const held = f.lc({}, 'check', 'ready', 'feat', '--candidate', 'HEAD');
  assert.equal(held.status, 0, held.stderr);
  const ok = f.hook(merge(`gh pr merge 7 --merge --match-head-commit ${head}`));
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

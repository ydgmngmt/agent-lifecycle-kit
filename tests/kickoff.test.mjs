import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const PLAN = `# Stage s1

## pr-a
Sign-in keeps the session across reloads

- [ ] the session survives a reload

## pr-b
Exports a report

rigor: critical
- [ ] the export holds every row

## pr-c
Mentions rigor: critical in a sentence only
`;

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'lc-kick-'));
  const repo = join(base, 'app');
  const handoff = join(base, 'handoff');
  const sh = (cmd, cwd = repo) => {
    const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  mkdirSync(join(repo, '.agents'), { recursive: true });
  mkdirSync(join(handoff, 'plans'), { recursive: true });
  writeFileSync(join(repo, '.agents/project.yaml'), [
    `handoff_dir: ${handoff}`,
    'docs:', '  agents: AGENTS.md',
    'stage:', '  branch: stage/s1',
    'merge:', '  command: lc-gate merge pr stage/s1', '  pr: gh pr merge <pr> --merge --delete-branch',
    'sessions:', '  tmux_session: t', '  lead: lead-s1', '',
  ].join('\n'));
  writeFileSync(join(handoff, 'plans/s1.md'), PLAN);
  sh(`git init -q -b main && git config user.name t && git config user.email t@t && git add -A && git commit -qm one
git init -q --bare ${base}/origin.git && git remote add origin ${base}/origin.git && git push -q origin main:stage/s1`);
  const fake = mkdtempSync(join(tmpdir(), 'lc-tmux-'));
  writeFileSync(join(fake, 'tmux'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${fake}/calls"\ncase "$1" in new-window|new-session) echo @1 ;; esac\nexit 0\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${fake}:${KIT}/bin:${process.env.PATH}`, LC_TRUST_WAIT: '0', LC_OPEN_TAB: '', LC_GATE_STEP: '' };
  const bin = (name, args, more = {}) => spawnSync(join(KIT, 'bin', name), args, { cwd: repo, encoding: 'utf8', env: { ...env, ...more } });
  return {
    base, repo, handoff, sh,
    kickoff: (...args) => bin('lc-kickoff', args),
    bin,
    calls: () => readFileSync(join(fake, 'calls'), 'utf8'),
    spawn: (brief, dir = repo, more) => bin('lc-spawn', ['s1', dir, brief], more),
    spawned: () => existsSync(join(fake, 'calls')) && /^new-(window|session)/m.test(readFileSync(join(fake, 'calls'), 'utf8')),
  };
}

test('a hand-written kickoff with its own merge command (3 Dec: --squash while merge.pr said --merge) is refused by lc-spawn', () => {
  const f = fixture();
  const brief = join(f.handoff, 'kickoffs/pr-a.md');
  mkdirSync(join(f.handoff, 'kickoffs'));
  writeFileSync(brief, 'Read the worker file.\n\n# Sign-in\n\n- Merge: `gh pr merge <pr> --squash`\n');
  const r = f.spawn(brief);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /hand-edited or hand-written: regenerate it with lc-kickoff/);
  assert.equal(f.spawned(), false);
});

test("a generated kickoff carries merge.pr's command, the worker line, the plan and design paths, and lc-spawn starts it", () => {
  const f = fixture();
  const r = f.kickoff('pr-a', join(f.handoff, 'plans/s1.md#pr-a'));
  assert.equal(r.status, 0, r.stderr);
  const brief = join(f.handoff, 'kickoffs/pr-a.md');
  const text = readFileSync(brief, 'utf8');
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], `Read ${KIT}/skills/adlc-mode/worker.md before anything else.`);
  assert.match(text, /# Sign-in keeps the session across reloads/);
  assert.match(text, /`gh pr merge <pr> --merge --delete-branch`/);
  assert.doesNotMatch(text, /--squash|\{\{/);
  assert.ok(text.includes(`${join(f.handoff, 'plans/s1.md')}#pr-a`));
  assert.ok(text.includes(join(f.handoff, 'designs/pr-a.md')));
  assert.match(text, /Architect output, Owner module, Rejected alternatives, Principle leaves read, Statechart, Screen properties/);
  assert.match(text, /`lc-ready`, nothing else/);
  assert.match(lines.at(-1), /^<!-- lc-kickoff sha256:[0-9a-f]{64} -->$/);
  const wt = join(f.base, 'app-wt/pr-a');
  assert.equal(f.sh('git rev-parse --abbrev-ref HEAD', wt), 'pr-a');
  assert.equal(f.sh('git rev-parse HEAD', wt), f.sh('git rev-parse origin/stage/s1'));
  assert.equal(f.kickoff('pr-a', join(f.handoff, 'plans/s1.md#pr-a')).status, 0);
  assert.equal(readFileSync(brief, 'utf8'), text);
  const s = f.spawn(brief, wt);
  assert.equal(s.status, 0, s.stderr);
  assert.equal(f.spawned(), true);
});

test('editing one line of a generated kickoff makes lc-spawn refuse it', () => {
  const f = fixture();
  assert.equal(f.kickoff('pr-a', join(f.handoff, 'plans/s1.md#pr-a')).status, 0);
  const brief = join(f.handoff, 'kickoffs/pr-a.md');
  writeFileSync(brief, readFileSync(brief, 'utf8').replace('--merge --delete-branch', '--squash'));
  const r = f.spawn(brief);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /hand-edited or hand-written/);
  assert.equal(f.spawned(), false);
});

test('a plan section that does not exist is refused and nothing is written', () => {
  const f = fixture();
  const r = f.kickoff('pr-z', join(f.handoff, 'plans/s1.md#pr-z'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /has no "## pr-z" heading/);
  assert.equal(existsSync(join(f.handoff, 'kickoffs/pr-z.md')), false);
  assert.equal(existsSync(join(f.base, 'app-wt/pr-z')), false);
});

test('rigor: critical is copied only from a plan section that has that line', () => {
  const f = fixture();
  for (const id of ['pr-a', 'pr-b', 'pr-c']) assert.equal(f.kickoff(id, join(f.handoff, `plans/s1.md#${id}`), '--worktree', join(f.base, id)).status, 0);
  const read = (id) => readFileSync(join(f.handoff, `kickoffs/${id}.md`), 'utf8');
  assert.match(read('pr-b'), /^rigor: critical$/m);
  assert.doesNotMatch(read('pr-a'), /^rigor: critical$/m);
  assert.doesNotMatch(read('pr-c'), /^rigor: critical$/m);
});

test('an unstamped brief outside <handoff_dir>/briefs/ is refused, wherever it is', () => {
  const f = fixture();
  for (const brief of [join(f.handoff, 'kickoffs-old/x.md'), join(f.base, 'x.md')]) {
    mkdirSync(join(brief, '..'), { recursive: true });
    writeFileSync(brief, '# Investigate the flaky test\n');
    const r = f.spawn(brief);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /hand-edited or hand-written/);
    assert.ok(r.stderr.includes(`a brief that is not lc-kickoff's goes in ${join(f.handoff, 'briefs')}/`), r.stderr);
  }
  assert.equal(f.spawned(), false);
});

test("a brief under <handoff_dir>/briefs/, the board keeper's brief and a gate session's brief start unstamped", () => {
  const f = fixture();
  const briefs = join(f.handoff, 'briefs/kit-fix.md');
  const keeper = join(f.handoff, 'board/keeper-brief.md');
  const gate = join(f.base, 'gate-brief.md');
  for (const b of [briefs, keeper, gate]) {
    mkdirSync(join(b, '..'), { recursive: true });
    writeFileSync(b, '# A brief\n');
  }
  for (const [b, env] of [[briefs], [keeper], [gate, { LC_GATE_STEP: 'pr/x/review' }]]) {
    const r = f.spawn(b, f.repo, env);
    assert.equal(r.status, 0, `${b}: ${r.stderr}`);
  }
  assert.equal(f.spawned(), true);
});

test('lc-park resume of a stamped kickoff starts it again', () => {
  const f = fixture();
  assert.equal(f.kickoff('pr-a', join(f.handoff, 'plans/s1.md#pr-a')).status, 0);
  mkdirSync(join(f.handoff, 'board'), { recursive: true });
  assert.equal(f.spawn(join(f.handoff, 'kickoffs/pr-a.md')).status, 0);
  assert.equal(f.bin('lc-park', ['s1', '--resume', 'waits for pr-b']).status, 0);
  const r = f.bin('lc-park', ['resume', 's1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.calls().match(/^new-(window|session)/gm).length, 2);
});

test('a project file without merge.pr is refused: the kickoff would carry no merge command', () => {
  const f = fixture();
  f.sh("sed -i '/^  pr: /d' .agents/project.yaml");
  const r = f.kickoff('pr-a', join(f.handoff, 'plans/s1.md#pr-a'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no merge\.pr/);
});

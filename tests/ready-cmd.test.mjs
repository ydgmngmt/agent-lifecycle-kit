import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT } from '../kickoff/kickoff.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

const project = (base, { lanes = '[]', profile = 'true' } = {}) => `handoff_dir: ${base}/handoff
stage:
  branch: stage/s1
lanes:
  list: ${lanes}
profiles:
  pr: ${profile}
gate_ready:
  profile: command profiles.pr
  rules: command true
  run-lane: session q.md on sonnet/medium after profile
`;

function receipt(base, drop = [], extra = '') {
  const leaf = join(base, 'leaf.md');
  writeFileSync(leaf, 'a principle\n');
  const body = {
    'Rejected alternatives': '| A second store | two writers |',
    'Principle leaves read': `- ${leaf}: one writer`,
    Statechart: 'n/a: no concurrent state',
    'Screen properties': 'n/a: no screen changed',
    Deslop: 'deslop over the diff: 2 wrappers removed',
    'No-comments': 'no-comments over the diff: clean',
  };
  return `# Design\n\n${Object.entries(body).filter(([k]) => !drop.includes(k)).map(([k, v]) => `## ${k}\n\n${v}\n`).join('\n')}${extra}`;
}

function fixture(opts = {}) {
  const base = mkdtempSync(join(tmpdir(), 'lc-readycmd-'));
  const repo = join(base, 'app');
  mkdirSync(join(repo, '.agents'), { recursive: true });
  const sh = (cmd, cwd = repo) => {
    const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  writeFileSync(join(repo, '.agents/project.yaml'), project(base, opts));
  writeFileSync(join(repo, 'q.md'), '1. Is it right?\n');
  sh(`git init -q -b main && git config user.name t && git config user.email t@t && git add -A && git commit -qm one
git init -q --bare ${base}/origin.git && git remote add origin ${base}/origin.git && git push -q origin main main:stage/s1
git checkout -q -b feat && echo a > a.txt && git add a.txt && git commit -qm work && git push -q origin feat`);
  mkdirSync(join(base, 'handoff/designs'), { recursive: true });
  writeFileSync(join(base, 'handoff/designs/owner-1.md'), receipt(base));
  const fake = join(base, 'bin');
  mkdirSync(fake);
  const logger = (name, extra = '') => writeFileSync(join(fake, name), `#!/bin/sh\necho "${name} $*" >> "${fake}/calls"\n${extra}exit 0\n`, { mode: 0o755 });
  logger('gh', `case "$*" in *"pr view"*) cat "${fake}/view.json" ;; *"pr comment"*) echo https://example.invalid/pull/7#c ;; *"pr update-branch"*) sh "${fake}/update.sh" ;; esac\n`);
  logger('tmux', 'case "$1" in new-window|new-session) echo @9 ;; capture-pane) echo working ;; esac\n');
  for (const n of ['lc-tell', 'lc-log', 'lc-board', 'lc-lane']) logger(n);
  const view = (more = {}) => writeFileSync(join(fake, 'view.json'), JSON.stringify({ number: 7, isDraft: false, state: 'OPEN', baseRefName: 'stage/s1', headRefOid: sh('git rev-parse HEAD'), ...more }));
  view();
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}`, LC_SESSION: 'owner-1', LC_GATE_STEP: '', LC_TMUX_SESSION: 'lc-readycmd-test', LC_TRUST_WAIT: '1', LC_OPEN_TAB: '', LC_CLOSE_DELAY: '0' };
  const ready = (more = {}) => spawnSync(join(KIT, 'bin/lc-ready'), [], { cwd: repo, encoding: 'utf8', env: { ...env, ...more } });
  const calls = () => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8') : '');
  const tells = () => calls().split('\n').filter((l) => l.startsWith('lc-tell lead '));
  const gate = join(base, 'handoff/gates/ready/feat');
  return { base, repo, sh, view, ready, calls, tells, gate, design: join(base, 'handoff/designs/owner-1.md') };
}

const refused = (r, re) => {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /not ready, nothing was run or told/);
  if (re) assert.match(r.stderr, re);
};

test('3 Dec: a receipt with "Data shape" and "Alternatives rejected" but no Statechart is refused, naming the missing sections', () => {
  const f = fixture();
  writeFileSync(f.design, receipt(f.base, ['Rejected alternatives', 'Statechart', 'Screen properties', 'Deslop', 'No-comments'], '## Data shape\n\nrows\n\n## Alternatives rejected\n\nB\n'));
  const r = f.ready();
  refused(r, /missing sections: Rejected alternatives, Statechart, Screen properties, Deslop, No-comments/);
  assert.deepEqual(f.tells(), []);
  assert.equal(existsSync(f.gate), false);
});

test('3 Dec: a receipt with no Deslop and No-comments entries, or n/a for them, or a leaf path that does not exist, is refused', () => {
  const f = fixture();
  writeFileSync(f.design, receipt(f.base, ['Deslop', 'No-comments']));
  refused(f.ready(), /missing sections: Deslop, No-comments/);
  writeFileSync(f.design, receipt(f.base).replace('deslop over the diff: 2 wrappers removed', 'n/a').replace('no-comments over the diff: clean', ''));
  const r = f.ready();
  refused(r, /## Deslop reads n\/a: name the pass you ran and its result/);
  assert.match(r.stderr, /## No-comments is empty/);
  writeFileSync(f.design, receipt(f.base).replace(/- \/\S+leaf\.md/, '- /nowhere/principle/SKILL.md'));
  refused(f.ready(), /## Principle leaves read: \/nowhere\/principle\/SKILL\.md does not exist/);
  assert.deepEqual(f.tells(), []);
});

test('a Deslop or No-comments entry that reads TODO, TBD, to do or pending, or names no pass and result, is refused', () => {
  const f = fixture();
  for (const [deslop, why] of [['TODO', /## Deslop: TODO is not a result/], ['deslop: TBD', /## Deslop: TBD is not a result/], ['deslop still to do', /## Deslop: to do is not a result/], ['deslop pending', /## Deslop: pending is not a result/], ['ran it', /## Deslop names no pass and result/], ['deslop over the diff', /## Deslop names no pass and result/]]) {
    writeFileSync(f.design, receipt(f.base).replace('deslop over the diff: 2 wrappers removed', deslop));
    refused(f.ready(), why);
  }
  writeFileSync(f.design, receipt(f.base).replace('no-comments over the diff: clean', 'TODO'));
  refused(f.ready(), /## No-comments: TODO is not a result/);
  assert.deepEqual(f.tells(), []);
  for (const result of ['deslop: no findings', 'deslop passed', 'deslop: findings fixed', 'deslop: 3 deleted']) {
    writeFileSync(f.design, receipt(f.base).replace('deslop over the diff: 2 wrappers removed', result));
    assert.doesNotMatch(f.ready().stderr, /## Deslop/, result);
  }
});

test('4 Dec: a PR whose Verification section or plan section claims a criterion no flow script names is refused', () => {
  const f = fixture();
  writeFileSync(join(f.repo, '.agents/project.yaml'), `${readFileSync(join(f.repo, '.agents/project.yaml'), 'utf8')}docs:\n  verification: flows/\n`);
  f.sh('mkdir -p flows && echo "// decides s1-AC1" > flows/order.flow.ts && git add -A && git commit -qm flows && git push -q origin feat');
  f.view({ body: '## Why\n\nOrders.\n\n## Verification\n\n- flows/order.flow.ts decides s1-AC1 and s1-AC2\n' });
  const r = f.ready();
  refused(r, /the PR claims s1-AC2 \(its Verification section or plan section\), and no flow script under flows\/ names it \(lc-criteria\)/);
  assert.doesNotMatch(r.stderr, /s1-AC1/);
  const plan = join(f.base, 'handoff/plans/s1.md');
  mkdirSync(join(f.base, 'handoff/plans'), { recursive: true });
  writeFileSync(plan, '# Stage 1\n\n## pr-1\n\nOrders. Moves s1-AC1, s1-AC3.\n\n## pr-2\n\nMoves s1-AC9.\n');
  mkdirSync(join(f.base, 'handoff/kickoffs'), { recursive: true });
  writeFileSync(join(f.base, 'handoff/kickoffs/owner-1.md'), `# Orders\n\n- Plan section: \`${plan}#pr-1\`. Read it first\n`);
  f.view({ body: '## Verification\n\n- s1-AC1\n' });
  refused(f.ready(), /the PR claims s1-AC3 \(/);
  writeFileSync(plan, '# Stage 1\n\n## pr-1\n\nMoves s1-AC1.\n\n## pr-2\n\nMoves s1-AC9.\n');
  const ok = f.ready();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

test('4 Dec: a PR behind its stage branch is updated with gh pr update-branch, a merge, and the lane records carry to the new head', () => {
  const f = fixture();
  const old = f.sh('git rev-parse HEAD');
  const clone = join(f.base, 'host');
  f.sh(`git clone -q ${f.base}/origin.git ${clone} && cd ${clone} && git config user.name t && git config user.email t@t && git checkout -q stage/s1 && echo s > s.txt && git add s.txt && git commit -qm sibling && git push -q origin stage/s1`);
  writeFileSync(join(f.base, 'bin/update.sh'), `cd ${clone} && git fetch -q origin && git checkout -q feat && git merge -q --no-edit origin/stage/s1 && git push -q origin feat\nprintf '{"number":7,"isDraft":false,"state":"OPEN","baseRefName":"stage/s1","headRefOid":"%s"}' "$(git rev-parse HEAD)" > ${f.base}/bin/view.json\n`);
  mkdirSync(join(f.gate, 'records'), { recursive: true });
  writeFileSync(join(f.gate, 'records/run-lane.json'), JSON.stringify({ step: 'run-lane', status: 'pass', sha: old, evidence: '/e', by: 'gate-feat-run-lane', at: new Date().toISOString(), reason: '', spawned: true }));
  const r = f.ready({ LC_READY_POLL: '0' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(f.calls(), /^gh pr update-branch 7$/m);
  assert.match(r.stdout, /feat is behind stage\/s1: gh pr update-branch 7 merges it in/);
  const head = f.sh('git rev-parse HEAD');
  assert.notEqual(head, old);
  assert.equal(f.sh('git rev-parse HEAD^1'), old);
  assert.match(r.stdout, /run-lane\s+session\s+PASS, by gate-feat-run-lane/);
  assert.doesNotMatch(r.stdout, /started session gate-feat-run-lane/);
  assert.deepEqual(f.tells(), [`lc-tell lead owner-1: code-ready PR #7 at ${head.slice(0, 12)}; ready gate started`]);
});

test('3 Dec: a draft PR is refused', () => {
  const f = fixture();
  f.view({ isDraft: true });
  refused(f.ready(), /PR #7 is a draft: gh pr ready 7/);
  assert.deepEqual(f.tells(), []);
});

test('3 Dec: a PR into the default branch, not the stage branch, is refused', () => {
  const f = fixture();
  f.view({ baseRefName: 'main' });
  refused(f.ready(), /PR #7 goes into main, not the stage branch stage\/s1: gh pr edit 7 --base stage\/s1/);
});

test('3 Dec: an unpushed head is refused, and so is a dirty tree', () => {
  const f = fixture();
  f.sh('echo b > b.txt && git add b.txt && git commit -qm more');
  f.view();
  refused(f.ready(), /origin\/feat is [0-9a-f]{12}, HEAD is [0-9a-f]{12}: push first/);
  f.sh('git push -q origin feat && echo c > c.txt');
  refused(f.ready(), /the tree is not clean/);
  assert.deepEqual(f.tells(), []);
});

test('without LC_SESSION lc-ready refuses', () => {
  const f = fixture();
  const r = f.ready({ LC_SESSION: '' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /LC_SESSION is unset/);
});

test('a profile FAIL exits 1 with the log path and tells nobody', () => {
  const f = fixture({ profile: 'false' });
  const r = f.ready();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /profile FAIL .* at [0-9a-f]{12}\nlog: \S+lc-ready\.log; nobody was told/);
  assert.ok(existsSync(join(f.gate, 'lc-ready.log')));
  assert.deepEqual(f.tells(), []);
  assert.doesNotMatch(f.calls(), /^lc-(log|board|lane) /m);
});

test('the right path walks the gate, tells the lead, logs and notes the board once; a rerun tells nobody', () => {
  const f = fixture({ lanes: '[1, 2]' });
  const head = f.sh('git rev-parse HEAD').slice(0, 12);
  const r = f.ready();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /started session gate-feat-run-lane on sonnet/);
  assert.deepEqual(f.tells(), [`lc-tell lead owner-1: code-ready PR #7 at ${head}; ready gate started`]);
  assert.match(f.calls(), new RegExp(`^lc-log owner-1: code-ready PR #7 at ${head}; ready gate started$`, 'm'));
  assert.match(f.calls(), new RegExp(`^lc-board session owner-1 code-ready #7 ${head}$`, 'm'));
  assert.equal(JSON.parse(readFileSync(join(f.gate, 'gate.json'), 'utf8')).owner, 'owner-1');
  const before = f.calls();
  const again = f.ready();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /already told; the gate walked again/);
  assert.equal(f.calls().slice(before.length).match(/^lc-(tell|log|board|lane) /gm), null);
});

test('4 Dec: lc-ready never asks for a lane for the owner session, lanes listed or not', () => {
  const f = fixture({ lanes: '[1, 2]' });
  const r = f.ready();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /tell, log, board done/);
  assert.doesNotMatch(f.calls(), /^lc-lane /m);
});

test('a failed tell is printed, not fatal, and the next lc-ready tries it again', () => {
  const f = fixture();
  writeFileSync(join(f.base, 'bin/lc-tell'), '#!/bin/sh\necho "no window lead" >&2\nexit 1\n', { mode: 0o755 });
  const r = f.ready();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /lc-tell lead failed, the next lc-ready tries again: no window lead/);
  writeFileSync(join(f.base, 'bin/lc-tell'), `#!/bin/sh\necho "lc-tell $*" >> "${f.base}/bin/calls"\n`, { mode: 0o755 });
  const before = f.calls();
  assert.equal(f.ready().status, 0);
  const after = f.calls().slice(before.length);
  assert.match(after, /^lc-tell lead /m);
  assert.doesNotMatch(after, /^lc-(log|board) /m);
});

test('the kickoff template and lc-ready read the receipt sections from one list', () => {
  const template = readFileSync(join(KIT, 'templates/kickoff.md'), 'utf8');
  assert.match(template, /\{\{receipt\}\}/);
  for (const s of RECEIPT) assert.doesNotMatch(template, new RegExp(s.name));
});

test('4 Dec: a PR touching paths.<pr_body.if> without pr_body.heading is refused locally by lc-ready', () => {
  const f = fixture();
  writeFileSync(join(f.repo, 'tool-fit.md'), '# Tool fit\n\n## Accepted lines\n\n```\n- I will call <fn> (<docs>) for <what>\nno new mechanism\n```\n');
  writeFileSync(join(f.repo, '.agents/project.yaml'), `${readFileSync(join(f.repo, '.agents/project.yaml'), 'utf8')}paths:\n  mechanism: packages/**\npr_body:\n  heading: Tool fit\n  if: mechanism\n  shapes: tool-fit.md#accepted-lines\n`);
  f.sh('mkdir -p packages/model && echo "export const x = 1;" > packages/model/prompt.ts && git add -A && git commit -qm prompt && git push -q origin feat');
  f.view({ body: '## Why\n\nFix prompt.\n\n## Verification\n\nPass.\n' });
  const r = f.ready();
  refused(r, /the PR body has no `## Tool fit` section/);
  assert.match(r.stderr, /packages\/model\/prompt\.ts/);
  assert.deepEqual(f.tells(), []);
  f.view({ body: '## Why\n\nFix prompt.\n\n## Tool fit\n\nnot an accepted shape\n' });
  refused(f.ready(), /none of the accepted shapes/);
  f.view({ body: '## Why\n\nFix prompt.\n\n## Tool fit\n\nno new mechanism\n' });
  const ok = f.ready();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

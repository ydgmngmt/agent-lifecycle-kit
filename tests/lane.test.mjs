import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url));
const LANE = join(KIT, 'bin/lc-lane');
const freePort = () => new Promise((ok) => {
  const s = createServer().listen({ port: 0, host: '0.0.0.0' }, () => {
    const { port } = s.address();
    s.close(() => ok(port));
  });
});
const NETSH = '\r\nProtocol tcp Port Exclusion Ranges\r\n\r\nStart Port    End Port\r\n----------    --------\r\n      1080        1080\r\n     50000       50059     *\r\n     56383       56482\r\n\r\n* - Administered port exclusions.\r\n\r\n';

function fixture(lanes, { netsh = false } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'lc-lane-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  mkdirSync(join(repo, '.agents'));
  writeFileSync(join(repo, '.agents/project.yaml'), `handoff_dir: ${repo}/state\nsessions:\n  lead: orch\nlanes:\n${lanes}`);
  const fake = mkdtempSync(join(tmpdir(), 'lc-lane-fake-'));
  writeFileSync(join(fake, 'tmux'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${fake}/calls"
case "$1" in list-windows) cat "${fake}/windows" 2>/dev/null ;; esac
exit 0
`, { mode: 0o755 });
  if (netsh) writeFileSync(join(fake, 'netsh.exe'), `#!/bin/sh\nprintf '${NETSH.replaceAll('\r', '\\r').replaceAll('\n', '\\n')}'\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}`, LC_TMUX_SESSION: '', LC_SESSION: 'orch' };
  return {
    repo,
    lane: (op, who, more = {}) => spawnSync(LANE, op === 'request' ? [op] : [op, who].filter(Boolean), { cwd: repo, encoding: 'utf8', env: { ...env, ...(op === 'request' ? { LC_SESSION: who } : {}), ...more } }),
    async: (op, who) => new Promise((ok) => {
      const p = spawn(LANE, [op], { cwd: repo, env: { ...env, LC_SESSION: who } });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.on('close', (status) => ok({ status, stdout: out }));
    }),
    windows: (t) => writeFileSync(join(fake, 'windows'), t),
    calls: () => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8') : ''),
    state: () => JSON.parse(readFileSync(join(repo, 'state/lanes/state.json'), 'utf8')),
    tellLog: () => readFileSync(join(repo, 'state/tell.log'), 'utf8'),
  };
}

test('3 Dec: a lane whose port is inside an OS-reserved range is never granted; release hands the free lane to the next in line and tells it', async () => {
  const p = await freePort();
  const f = fixture(`  list: [${p}, 56432]\n  ports: "{lane}"\n`, { netsh: true });
  f.windows('@2\timpl-b\n');
  const a = f.lane('request', 'impl-a');
  assert.equal(a.status, 0, a.stderr);
  assert.equal(a.stdout, `lane ${p}\n`);
  assert.equal(f.lane('request', 'impl-a').stdout, `lane ${p}\n`);
  const b = f.lane('request', 'impl-b');
  assert.equal(b.status, 3, b.stderr);
  assert.match(b.stdout, /^queued: place 1 of 1$/m);
  assert.match(b.stdout, /^lane 56432 refused: port 56432 is inside an OS-reserved range 56383-56482$/m);
  assert.equal(f.lane('request', 'impl-b').status, 3);
  assert.equal(f.state().queue.length, 1);
  const s = f.lane('status').stdout;
  assert.match(s, new RegExp(`^lane ${p}  held by impl-a since `, 'm'));
  assert.match(s, /^lane 56432  unhealthy: port 56432 is inside an OS-reserved range 56383-56482$/m);
  assert.match(s, /^queue   1\. impl-b/m);
  const r = f.lane('release', 'impl-a');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^lane ${p} granted to impl-b, next in line$`, 'm'));
  assert.match(r.stdout, /^told impl-b$/m);
  assert.match(f.calls(), new RegExp(`^send-keys -t @2 -l from orch: lane ${p} is yours; lc-lane release impl-b when done$`, 'm'));
  assert.equal(f.lane('request', 'impl-b').stdout, `lane ${p}\n`);
  assert.deepEqual(f.state().queue, []);
});

test('a lane with a port in use is skipped with the reason; the next transition grants it once free, and a failed tell is said, not fatal', async () => {
  const busy = createServer();
  await new Promise((ok) => busy.listen({ port: 0, host: '0.0.0.0' }, ok));
  const port = busy.address().port;
  try {
    const f = fixture(`  list: [${port}]\n  ports: "{lane}"\n`);
    const r = f.lane('request', 'a');
    assert.equal(r.status, 3);
    assert.match(r.stdout, new RegExp(`lane ${port} refused: port ${port} cannot be bound on 0\\.0\\.0\\.0 \\(EADDRINUSE\\)`));
    assert.match(f.lane('status').stdout, new RegExp(`^lane ${port}  unhealthy: port ${port} cannot be bound`, 'm'));
    await new Promise((ok) => busy.close(ok));
    const g = f.lane('request', 'b');
    assert.equal(g.status, 3);
    assert.match(g.stdout, /queued: place 1 of 1/);
    assert.match(g.stdout, /^could not tell a: no window a/m);
    assert.equal(f.state().held[port].who, 'a');
    assert.match(f.tellLog(), new RegExp(`\\ta\\tlane ${port} is yours; lc-lane release a when done\\trefused: no window a`));
    const rel = f.lane('release', 'a');
    assert.equal(rel.status, 0);
    assert.match(rel.stdout, new RegExp(`^lane ${port} granted to b, next in line$`, 'm'));
  } finally {
    busy.close();
  }
});

test('4 Dec: a gate run lane queues ahead of owner sessions and gets the next free lane; gate lanes keep their order', () => {
  const f = fixture('  list: [1]\n');
  assert.equal(f.lane('request', 'owner-1').status, 0);
  for (const w of ['owner-2', 'owner-3', 'gate-a-run-lane', 'owner-4', 'gate-b-run-lane']) assert.equal(f.lane('request', w).status, 3);
  assert.deepEqual(f.state().queue.map((q) => q.who), ['gate-a-run-lane', 'gate-b-run-lane', 'owner-2', 'owner-3', 'owner-4']);
  const r = f.lane('release', 'owner-1');
  assert.match(r.stdout, /lane 1 granted to gate-a-run-lane, next in line/);
});

test('4 Dec: lc-lane request takes no name: it is always the calling session\'s; release defaults to it', () => {
  const f = fixture('  list: [1]\n');
  const named = spawnSync(LANE, ['request', 'owner-1'], { cwd: f.repo, encoding: 'utf8', env: { ...process.env, LC_SESSION: 'gate-feat-run-lane' } });
  assert.equal(named.status, 2);
  assert.match(named.stderr, /usage: lc-lane request \|/);
  assert.equal(f.lane('request', 'gate-feat-run-lane').stdout, 'lane 1\n');
  assert.deepEqual(Object.values(f.state().held).map((h) => h.who), ['gate-feat-run-lane']);
  assert.match(f.lane('release', '', { LC_SESSION: 'gate-feat-run-lane' }).stdout, /lane 1 released by gate-feat-run-lane/);
  assert.match(spawnSync(LANE, ['request'], { cwd: f.repo, encoding: 'utf8', env: { ...process.env, LC_SESSION: '' } }).stderr, /LC_SESSION is unset/);
});

test('concurrent requests for one lane: one holder, the rest queued in distinct places', async () => {
  const f = fixture('  list: [1]\n');
  const rs = await Promise.all(['a', 'b', 'c', 'd'].map((w) => f.async('request', w)));
  assert.equal(rs.filter((r) => r.status === 0).length, 1);
  assert.deepEqual(rs.filter((r) => r.status === 3).map((r) => r.stdout.match(/place (\d) of/)[1]).sort(), ['1', '2', '3']);
  const s = f.state();
  assert.equal(Object.keys(s.held).length, 1);
  assert.equal(s.queue.length, 3);
});

test('the statechart invariants hold over a random run of requests and releases', () => {
  const f = fixture('  list: [1, 2, 3]\n');
  const who = ['a', 'b', 'c', 'gate-d-run-lane', 'gate-e-run-lane'];
  let seed = 7;
  const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
  for (let i = 0; i < 30; i++) {
    const before = existsSync(join(f.repo, 'state/lanes/state.json')) ? f.state() : { held: {}, queue: [] };
    const w = who[rand(who.length)];
    const op = rand(2) ? 'request' : 'release';
    const r = f.lane(op, w);
    const s = f.state();
    const holders = Object.values(s.held).map((h) => h.who);
    const queued = s.queue.map((q) => q.who);
    assert.equal(new Set(holders).size, holders.length, 'a session holds at most one lane');
    assert.equal(new Set(queued).size, queued.length, 'one queue entry per requester');
    assert.ok(!holders.some((h) => queued.includes(h)), 'nobody is both a holder and queued');
    assert.ok(!queued.some((q, i) => q.startsWith('gate-') && queued.slice(0, i).some((p) => !p.startsWith('gate-'))), 'no owner queued ahead of a gate session');
    if (queued.length) assert.equal(Object.keys(s.held).length, 3, 'queued only while no free healthy lane exists');
    if (op === 'request') assert.equal(r.status, holders.includes(w) ? 0 : 3);
    const freed = Object.keys(before.held).find((l) => before.held[l].who === w);
    if (op === 'release' && freed && before.queue.length) assert.equal(s.held[freed].who, before.queue[0].who, 'release grants the queue head');
  }
});

test('4 Dec (#13): lanes.ports supports offset expressions like {3101+lane*1000} and {lane*1000+55432}', async () => {
  const p = await freePort();
  const step = p < 56432 ? 56432 - p : 1000;
  const target = p + step;
  const base = target === 56432 ? p : 55432;
  const s = target === 56432 ? step : 1000;
  const f = fixture(`  list: [0, 1]\n  ports: "{${base}+lane*${s}} {lane*${s}+${base}}"\n`, { netsh: true });
  if (target === 56432) {
    const a = f.lane('request', 'impl-a');
    assert.equal(a.status, 0, a.stdout + a.stderr);
    assert.equal(a.stdout, 'lane 0\n');
    const b = f.lane('request', 'impl-b');
    assert.equal(b.status, 3, b.stdout + b.stderr);
    assert.match(b.stdout, /^lane 1 refused: port 56432 is inside an OS-reserved range 56383-56482$/m);
  } else {
    const b = f.lane('status');
    assert.match(b.stdout, /^lane 1  unhealthy: port 56432 is inside an OS-reserved range 56383-56482$/m);
  }
});

test('4 Dec: a queued session gets a free lane at the next status once its port frees, and the lead hears why it waited', async () => {
  const p = await freePort();
  const f = fixture(`  list: [${p}]\n  ports: "{lane}"\n`);
  f.windows('@1\torch\n@2\timpl-a\n');
  const held = createServer();
  await new Promise((ok) => held.listen({ port: p, host: '0.0.0.0' }, ok));
  let a;
  try {
    a = f.lane('request', 'impl-a');
  } finally {
    await new Promise((ok) => held.close(ok));
  }
  assert.equal(a.status, 3, a.stderr);
  assert.match(a.stdout, new RegExp(`^lane ${p} refused: port ${p} cannot be bound`, 'm'));
  assert.match(f.tellLog(), new RegExp(`orch\\timpl-a waits for a lane while lane ${p} is free but refused: port ${p} cannot be bound`));
  const s = f.lane('status');
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, new RegExp(`^lane ${p} granted to impl-a, next in line$`, 'm'));
  assert.equal(f.state().held[p].who, 'impl-a');
  assert.deepEqual(f.state().queue, []);
  assert.match(f.tellLog(), new RegExp(`impl-a\\tlane ${p} is yours`));
});

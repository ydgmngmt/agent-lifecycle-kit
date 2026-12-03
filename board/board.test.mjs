// The board's page data and the board process's own relay of answers to the lead. The server runs on a
// free port with a fake tmux and gh on PATH. Run: node --test board/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const freePort = () => new Promise((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => ok(port));
  });
});

async function board() {
  const repo = mkdtempSync(join(tmpdir(), 'lc-board-'));
  const sh = (cmd) => assert.equal(spawnSync('bash', ['-c', cmd], { cwd: repo }).status, 0, cmd);
  sh('git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m one');
  mkdirSync(join(repo, '.agents'));
  writeFileSync(join(repo, '.agents/project.yaml'), `handoff_dir: ${repo}/state\nsessions:\n  tmux_session: agents\n  lead: orch\n`);
  const data = join(repo, 'state/board');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'questions.json'), JSON.stringify([{ id: 'q1', title: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }]));
  writeFileSync(join(data, 'answers.jsonl'), `${JSON.stringify({ id: 'q0', choice: 0, text: 'old', at: 't' })}\n`);
  const fake = mkdtempSync(join(tmpdir(), 'lc-fake-'));
  writeFileSync(join(fake, 'tmux'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>"${fake}/calls"\ncase "$1" in list-windows) [ -f "${fake}/nowin" ] || printf '@1\\torch\\n' ;; capture-pane) cat "${fake}/pane" 2>/dev/null ;; esac\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(fake, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const port = await freePort();
  const server = spawn('node', [join(KIT, 'board/server.mjs'), repo], { env: { ...process.env, PATH: `${fake}:${process.env.PATH}`, LC_BOARD_PORT: String(port), LC_BOARD_DIR: data, LC_TMUX_SESSION: '', LC_BOARD_TELL_RETRY: '1' }, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${url}/api/stale`);
      break;
    } catch {
      await sleep(100);
    }
  }
  return { repo, data, fake, url, stop: () => server.kill(), calls: () => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8') : '') };
}

test('the board process tells the lead each new answer with lc-tell lead; answers before it started are not told', async () => {
  const b = await board();
  try {
    const r = await fetch(`${b.url}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b.url }, body: JSON.stringify({ id: 'q1', choice: 0, text: 'after the tests' }) });
    assert.equal(r.status, 200);
    const log = join(b.repo, 'state/tell.log');
    for (let i = 0; i < 50 && !existsSync(log); i++) await sleep(100);
    assert.match(readFileSync(log, 'utf8'), /^\S+ \S+\tboard\torch\tboard answer to q1 \(Ship it\?\): Yes: after the tests\ttold$/m);
    assert.doesNotMatch(readFileSync(log, 'utf8'), /q0/);
    assert.match(b.calls(), /^send-keys -t @1 -l from board: board answer to q1/m);
    // A line another writer appends is told too.
    writeFileSync(join(b.data, 'answers.jsonl'), `${JSON.stringify({ id: 'q1', choice: 1, text: '', at: 't' })}\n`, { flag: 'a' });
    for (let i = 0; i < 50 && !/: No$/m.test(readFileSync(log, 'utf8')); i++) await sleep(100);
    assert.match(readFileSync(log, 'utf8'), /board answer to q1 \(Ship it\?\): No\ttold$/m);
  } finally {
    b.stop();
  }
});

test("an answer the lead cannot take now (no window, or the owner's text in its input) is kept in the lead's inbox, not typed", async () => {
  const b = await board();
  try {
    writeFileSync(join(b.fake, 'nowin'), '');
    await fetch(`${b.url}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b.url }, body: JSON.stringify({ id: 'q1', choice: 1, text: '' }) });
    const log = join(b.repo, 'state/tell.log');
    for (let i = 0; i < 50 && !existsSync(log); i++) await sleep(100);
    assert.match(readFileSync(log, 'utf8'), /\tboard\torch\tboard answer to q1 \(Ship it\?\): No\tinbox$/m);
    rmSync(join(b.fake, 'nowin'));
    writeFileSync(join(b.fake, 'pane'), '\x1b[39m❯\xa0owner half typed\n');
    await fetch(`${b.url}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b.url }, body: JSON.stringify({ id: 'q1', choice: 0, text: '' }) });
    for (let i = 0; i < 50 && !/: Yes\tinbox$/m.test(readFileSync(log, 'utf8')); i++) await sleep(100);
    assert.match(readFileSync(log, 'utf8'), /board answer to q1 \(Ship it\?\): Yes\tinbox$/m);
    assert.doesNotMatch(b.calls(), /send-keys/);
    const inbox = spawnSync(join(KIT, 'bin/lc-tell'), ['inbox'], { cwd: b.repo, encoding: 'utf8', env: { ...process.env, LC_TMUX_SESSION: '' } });
    assert.match(inbox.stdout, /from board: board answer to q1 \(Ship it\?\): No\n.*from board: board answer to q1 \(Ship it\?\): Yes/);
  } finally {
    b.stop();
  }
});

test("the board tells an idle lead over Claude Code's dim suggestion", async () => {
  const b = await board();
  try {
    writeFileSync(join(b.fake, 'pane'), '\x1b[39m❯\xa0\x1b[2mHave the author fix F-1\x1b[0m\n');
    await fetch(`${b.url}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b.url }, body: JSON.stringify({ id: 'q1', choice: 0, text: '' }) });
    for (let i = 0; i < 50 && !/send-keys/.test(b.calls()); i++) await sleep(100);
    assert.match(b.calls(), /^send-keys -t @1 -l from board: board answer to q1 \(Ship it\?\): Yes$/m);
  } finally {
    b.stop();
  }
});
test('lc-board outcome closes a question: it moves with its answer and outcome to questions-archive.json, the page and stale drop it, ask refuses its id', async () => {
  const b = await board();
  try {
    await fetch(`${b.url}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', origin: b.url }, body: JSON.stringify({ id: 'q1', choice: 0, text: 'go' }) });
    const env = { ...process.env, LC_BOARD_DIR: b.data, LC_BOARD_PORT: new URL(b.url).port };
    const lc = (...args) => spawnSync(join(KIT, 'bin/lc-board'), args, { cwd: b.repo, encoding: 'utf8', env });
    assert.match(lc('stale').stdout, /answer\tq1\tanswered; no outcome/);
    const r = lc('outcome', 'q1', 'shipped in #12');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(b.data, 'questions.json'), 'utf8')), []);
    const [closed] = JSON.parse(readFileSync(join(b.data, 'questions-archive.json'), 'utf8'));
    assert.equal(closed.id, 'q1');
    assert.equal(closed.answer.choice, 0);
    assert.equal(closed.answer.text, 'go');
    assert.equal(closed.outcome.text, 'shipped in #12');
    assert.deepEqual((await (await fetch(`${b.url}/api/state`)).json()).questions, []);
    assert.doesNotMatch(lc('stale').stdout, /q1/);
    assert.match(lc('outcome', 'q1', 'again').stdout, /closed already/);
    const again = lc('ask', 'q1', '--title', 'Ship it?', '--option', 'Yes|now');
    assert.equal(again.status, 1);
    assert.match(again.stderr, /question q1 was closed with an outcome/);
  } finally {
    b.stop();
  }
});

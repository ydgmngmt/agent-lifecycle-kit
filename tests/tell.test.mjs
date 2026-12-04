import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url));
const TELL = join(KIT, 'bin/lc-tell');

function fixture(yaml = 'sessions:\n  lead: orch\n') {
  const repo = mkdtempSync(join(tmpdir(), 'lc-tell-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  mkdirSync(join(repo, '.agents'));
  writeFileSync(join(repo, '.agents/project.yaml'), `handoff_dir: ${repo}/state\n${yaml}`);
  const fake = mkdtempSync(join(tmpdir(), 'lc-tmux-'));
  writeFileSync(join(fake, 'tmux'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${fake}/calls"
case "$1" in
  list-windows) if [ "$2" = -a ]; then cat "${fake}/all" "${fake}/windows" 2>/dev/null; else cat "${fake}/windows" 2>/dev/null; fi ;;
  capture-pane) cat "${fake}/pane" 2>/dev/null ;;
  send-keys) [ "$4" = Escape ] && [ -f "${fake}/escaped" ] && cp "${fake}/escaped" "${fake}/pane" ;;
esac
exit 0
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${fake}:${process.env.PATH}`, LC_TMUX_SESSION: '', LC_SESSION: 'impl' };
  return {
    repo,
    env,
    tell: (...args) => spawnSync(TELL, args, { cwd: repo, encoding: 'utf8', env }),
    windows: (t) => writeFileSync(join(fake, 'windows'), t),
    others: (t) => writeFileSync(join(fake, 'all'), t),
    pane: (t) => writeFileSync(join(fake, 'pane'), t),
    escaped: (t) => writeFileSync(join(fake, 'escaped'), t),
    calls: () => (existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8') : ''),
    log: () => readFileSync(join(repo, 'state/tell.log'), 'utf8'),
  };
}
const box = (line) => `done\n\x1b[2m────\x1b[0m\n${line}\n\x1b[2m────\x1b[0m\n`;
const prompt = (text) => `\x1b[39m❯\xa0${text}`;

test('3 Dec: a tell to the lead with no window is kept in its inbox (exit 0), and lc-tell inbox prints it once', () => {
  const f = fixture();
  f.windows('@4\timpl\n');
  const r = f.tell('lead', 'PR feat holds');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /kept in the lead's inbox/);
  assert.match(f.log(), /\timpl\torch\tPR feat holds\tinbox$/m);
  assert.doesNotMatch(f.calls(), /send-keys/);
  const first = f.tell('inbox');
  assert.equal(first.status, 0);
  assert.match(first.stdout, /^\S+ \S+ from impl: PR feat holds$/m);
  assert.equal(f.tell('inbox').stdout, '');
  f.tell('other', 'not for the lead');
  assert.equal(f.tell('inbox').stdout, '');
});

test('a tell to the lead over text the owner left in its input is kept in the inbox, not typed', () => {
  const f = fixture();
  f.windows('@3\torch\n');
  f.pane(box(prompt('owner half typed')));
  const r = f.tell('orch', 'answer');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /kept in the lead's inbox/);
  assert.doesNotMatch(f.calls(), /send-keys/);
  assert.match(f.tell('inbox').stdout, /from impl: answer/);
});

test('4 Dec: a window in another tmux session is found and told', () => {
  const f = fixture();
  f.windows('@4\timpl\n');
  f.others('@7\tkit-speed\n');
  f.pane(box(prompt('')));
  const r = f.tell('kit-speed', 'merge done');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(f.calls(), /^send-keys -t @7 -l from impl: merge done$/m);
  const none = f.tell('nobody', 'hi');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no window nobody in tmux session agents or any other/);
});

test('with no sessions.lead a tell to the lead is still logged to the inbox', () => {
  const f = fixture('');
  const r = f.tell('lead', 'hello');
  assert.equal(r.status, 0, r.stderr);
  assert.match(f.log(), /\timpl\tlead\thello\tinbox$/m);
  assert.match(f.tell('inbox').stdout, /from impl: hello/);
});

test('lc-tell inbox --wait blocks until a line for the lead arrives', async () => {
  const f = fixture();
  const p = spawn(TELL, ['inbox', '--wait'], { cwd: f.repo, env: { ...f.env, LC_TELL_WAIT: '20' } });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  const code = new Promise((ok) => p.on('close', ok));
  await new Promise((ok) => setTimeout(ok, 1000));
  assert.equal(out, '');
  f.tell('lead', 'woken');
  assert.equal(await code, 0);
  assert.match(out, /from impl: woken/);
  const none = spawnSync(TELL, ['inbox', '--wait'], { cwd: f.repo, encoding: 'utf8', env: { ...f.env, LC_TELL_WAIT: '1' } });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /nothing for the lead in 1s/);
});

for (const [name, line] of [
  ['a subagent view', prompt('Message @pstack:poteto-agent…')],
  ['a dim subagent view placeholder', prompt('\x1b[2mMessage @pstack:poteto-agent…\x1b[0m')],
  ['the agent picker on main', prompt('● main')],
  ['the agent picker on a subagent', prompt('● reviewer')],
]) {
  test(`3 Dec: a receiver left in ${name} gets Escape once, then the message`, () => {
    const f = fixture();
    f.windows('@5\timpl-2\n');
    f.pane(box(line));
    f.escaped(box(prompt('')));
    const r = f.tell('impl-2', 'rebase on the stage branch');
    assert.equal(r.status, 0, r.stderr);
    assert.match(f.calls(), /^send-keys -t @5 Escape\ncapture-pane.*\nsend-keys -t @5 -l from impl: rebase on the stage branch\nsend-keys -t @5 Enter$/m);
    assert.equal(f.calls().match(/Escape/g).length, 1);
    assert.match(f.log(), /\timpl-2\trebase on the stage branch\ttold$/m);
  });
}

test('a receiver still in a subagent view after one Escape is refused, nothing typed; the lead keeps it in its inbox', () => {
  const f = fixture();
  f.windows('@5\timpl-2\n@3\torch\n');
  f.pane(box(prompt('● main')));
  const r = f.tell('impl-2', 'x');
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /still in a subagent view/);
  assert.equal(f.calls().match(/Escape/g).length, 1);
  assert.doesNotMatch(f.calls(), /send-keys -t @5 -l/);
  assert.match(f.log(), /\timpl-2\tx\trefused: impl-2 is still in a subagent view/);
  const l = f.tell('lead', 'PR feat holds');
  assert.equal(l.status, 0, l.stderr);
  assert.match(l.stdout, /kept in the lead's inbox/);
  assert.doesNotMatch(f.calls(), /send-keys -t @3 -l/);
  assert.match(f.log(), /\timpl\torch\tPR feat holds\tinbox$/m);
});

test('3 Dec: real typed text in a receiver still refuses, with no Escape and nothing typed', () => {
  const f = fixture();
  f.windows('@5\timpl-2\n');
  f.pane(box(prompt('half a sentence')));
  const r = f.tell('impl-2', 'x');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /impl-2 has unsent text in its input line \( ?half a sentence\)/);
  assert.doesNotMatch(f.calls(), /send-keys/);
  assert.match(f.log(), /\timpl-2\tx\trefused: impl-2 has unsent text/);
});

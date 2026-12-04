// lc-gate: a gate's steps, declared in .agents/project.yaml, each leaving a record; `check` refuses
// when a step has no valid record. Node 18+, no dependencies.
//
//   lc-gate run pr|ready [id] [--candidate <sha>] [--base <sha>] [--rerun <step>[,<step>] [--lead --reason …]] [--wait] [--owner]
//                       idempotent walk, in file order: each step without a record that holds gets the
//                       next thing for its kind. A session step whose FAIL, or PASS at an ancestor, no
//                       longer holds gets its follow-up review by itself; one stale otherwise waits for
//                       --rerun or a carry. --wait walks again every LC_GATE_WAIT_POLL seconds (30) until
//                       a step's state changes or LC_GATE_WAIT seconds (1500) pass, then prints the walk.
//                       A PR's base without --base: the PR's base branch on the host when it is not the
//                       default branch (a stacked PR), else the default branch
//   lc-gate record pr|ready <id> <step> pass|fail|na --evidence <path|url> [--reason …] [--carry]
//   lc-gate status pr|ready <id> [--candidate <sha>] [--trailer]
//                       a table; --trailer prints the Verified-By line
//   lc-gate check pr|ready <id> [--candidate <sha>]      exits 1 listing missing, stale or failed steps
//   lc-gate merge pr [branch]
//                       the one way a PR merges: updates a behind branch, waits for its checks step on
//                       the head (LC_GATE_MERGE_WAIT seconds, 1800), requires every record, merges with
//                       --match-head-commit and the Verified-By trailer; one merge at a time (merge.lock)
//   lc-gate hook        the PreToolUse hook (hooks/hooks.json): the PR gate at merge (gh pr merge, or
//                       git merge of a branch into the default branch); the ready gate at gh pr merge
//                       into any other branch, with merge.pr's flags; an Agent or Task spawn in a
//                       project repository only with the worker.md first line
//   lc-gate enforcement [--strict] [--md]
//                       what makes each gate step binding here, layer by layer, and whether each is on
//   lc-gate protect [--branch <name>] [--yes]   branch protection on the default branch, or on the named
//                       one (a stage branch), from ci.required_checks
//                       (gate/enforcement.mjs)
//   lc-gate questions <file>  a question file's questions, Q1, Q2, …: the rows a session's findings answer
//   lc-gate tally pr [--since <date>] [--md]
//                       per question of each session step: how often it applied, its P1, P2 and P3 rows,
//                       over every findings file under the gates root
//
// The gates (GATES): pr is gate_pr, judged on a pull request into the default branch (the stage exit);
// ready is gate_ready, judged on a pull request into a stage branch (a PR's exit: the profile stamp and
// the swarm's lanes). gate_pr_mode and gate_ready_mode are off, observe or enforce.
// A ready record holds at its exact commit; a session step's also at a commit whose patch against its
// merge-base with the PR's base branch has the same git patch-id --stable (a pure rebase), or when every
// commit between is a merge of the PR's base branch with no hand-resolved line (prCurrent's rule; readyCurrent).
// A new candidate closes each session step's live session bound to an earlier head whose record would not
// hold; a live session started after its step's record (a --rerun) is waited for, not closed.
// The ready gate's verdict, FAIL once a step fails at the candidate, else PASS (PASS+NOTES with a P3
// row in a lane's findings) once every step holds, is written to verdicts/<sha>.json, posted once with
// gh pr comment, told to gate.json's owner (--owner, else the first walker's LC_SESSION) and lc-logged.
//
// Step kinds: command (runs in the repo at the candidate, records its exit), workflow (dispatches
// the GitHub workflow with -f candidate=<sha>, records the run whose title holds the candidate),
// checks (no argument: the host's newest check run of each name in ci.required_checks on the exact
// commit), session (writes a brief from templates/gate-brief.md and lc-spawns it: a full review first;
// after a fail or a pass at an earlier candidate this one descends from, a follow-up review of the change
// since: a PR's own change, `git log -p --first-parent --remerge-diff`, when its merges are all of main,
// else `git diff`; none once sessions.gate_rounds (2) follow-up reviews of the gate ended in FAIL, unless
// the lead starts one with --rerun <step> --lead --reason; a session gone with no record is started
// again once; its spec is the PR's body).
// A step with `after <step>[,<step>]` starts once each named step has a record that holds with PASS
// or N/A. Without it, a session, workflow or checks step starts at once, and a command step
// waits until every step above it has a record. With `if <key>`, a diff with no file under
// paths.<key> is N/A. The PR gate's id is its branch (branchId).
//
// The steps are the block `gate_pr:` of the project file, one line each, walked in file order:
// `<step>: <kind> <argument> [if <paths key>] [on <model>/<effort>] [after <step>[,<step>]]`, kind command,
// workflow, checks or session; `after` names steps declared above; `on` (session steps only) runs its
// session on that model and effort. A command argument `profiles.<name>` runs that key's command.
// A PR record holds for a later head when every commit between is a merge of main with no hand-resolved
// line (prCurrent); a command step with `if` also holds across the PR's own change outside its paths;
// a checks record only for its exact commit.
// State: <handoff_dir>/gates/pr/<id>/ (else <repo>/.agents/gates/…): gate.json (candidate, base),
// records/<step>.json (step, status, sha, evidence, by, at, reason; carried, spawned), findings/,
// evidence/, briefs/.
// Who may record: a session lc-spawn started for a gate step has LC_GATE_STEP=pr/<id>/<step>; it
// records only that step, only with findings/<step>.md answering each question of its question file
// in a row (questions, answerProblems), and never N/A or a carry. Any other
// caller is the lead (`by` is LC_SESSION, else "lead"). Nobody records a command step's pass (the runner
// does, from its exit), and only the spawned session records a session step's pass (the lead: N/A, carry).
// On the ready gate, N/A and a carry are only the lead's: LC_SESSION is sessions.lead and not gate.json's
// owner; the check fails such a record whose `by` is not sessions.lead (the runner's `if` N/A aside).
// A session step runs on sessions.gate_model and sessions.gate_effort (opus, xhigh), never the lead's,
// and with sessions.gate_flags (else sessions.agent_flags; {kit} is this kit's directory);
// with sessions.gate_parallel <n>, run starts a session step only while fewer than <n> are running;
// with sessions.gate_setup, its sessions read in one worktree at the candidate, set up by it (gateWorktree).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig, parseProject } from '../board/config.mjs';
import { enforcement, protect } from './enforcement.mjs';

export const KINDS = ['command', 'workflow', 'checks', 'session'];
const STATUS = ['pass', 'fail', 'na'];
export const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMMAND_TIMEOUT = 3_600_000; // a command step that runs longer is recorded as FAIL
const GH_TIMEOUT = 60_000;
const IDLE = 60_000; // a started session whose window shows nothing new for this long is reported

export const GATES = {
  pr: { block: 'gate_pr', mode: 'gate_pr_mode', into: 'default', current: (repo, head, { conf }) => prCurrent(repo, head, { conf }) },
  ready: { block: 'gate_ready', mode: 'gate_ready_mode', into: 'stage', current: (repo, head, { baseBranch }) => readyCurrent(repo, head, baseBranch), verdict: true, leadOnly: true },
};
const leadRule = (conf, gate) => (GATES[gate]?.leadOnly ? { gate, lead: conf['sessions.lead'] || '' } : {});

export class GateError extends Error {}
export const die = (msg) => {
  throw new GateError(msg);
};

// A child process with a timeout that fails visibly. Returns { status, stdout, stderr }.
export function exec(cmd, args, { cwd, timeout = 30_000, env, ok = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, timeout, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  const line = `${cmd} ${args.join(' ')}`.slice(0, 160);
  if (r.error?.code === 'ETIMEDOUT') die(`${line}: timed out after ${timeout / 1000}s`);
  if (r.error) die(`${line}: ${r.error.message}`);
  if (r.status !== 0 && !ok) die(`${line}: exit ${r.status}: ${r.stderr.trim().split('\n').at(-1) ?? ''}`);
  return r;
}
const git = (repo, ...args) => exec('git', ['-C', repo, ...args]).stdout.trim();

// --- the step list -----------------------------------------------------------------------------

// The steps of `gate_<gate>:` in file order: { id, kind, arg, if, after? }.
export function parseSteps(conf, gate) {
  const steps = [];
  const prefix = `gate_${gate}.`;
  const unread = (conf.unread ?? []).filter((u) => u.block === `gate_${gate}`);
  if (unread.length) die(`cannot read gate_${gate} line "${unread[0].line.trim()}": a step is \`  <id>: <kind> <argument>\`, two spaces, id of letters, digits, - and _`);
  for (const [key, value] of Object.entries(conf)) {
    if (!key.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    // `after-gate` (before 1.8) is never read as part of the argument: the order is now `after <step>`.
    if (/(^|\s)after-gate(\s|$)/.test(value)) die(`${prefix}${id}: "after-gate" is gone; write "after <step>[,<step>]" last on the line, naming the steps this one waits for (docs/upgrading.md, 1.8)`);
    // A trailing `after <step>[,<step>]`: the step starts once those have a record that holds, PASS or N/A.
    const a = value.match(/\s+after\s+([\w-]+(?:\s*,\s*[\w-]+)*)$/);
    const after = a ? a[1].split(/\s*,\s*/) : null;
    let rest = a ? value.slice(0, a.index) : value;
    for (const x of after ?? []) {
      if (x === id || !steps.some((p) => p.id === x)) die(`${prefix}${id}: "after ${x}" names no step declared above it in gate_${gate}`);
    }
    // A trailing `if <key>`, read first, so a step with no argument keeps its condition.
    const on = rest.match(/\s+on\s+([\w.-]+)\/([\w.-]+)$/);
    if (on) rest = rest.slice(0, on.index);
    const cond = rest.match(/\s+if\s+([\w-]+)$/);
    if (cond) rest = rest.slice(0, cond.index);
    const m = rest.match(/^(\S+)\s*(.*)$/);
    if (m) m[3] = cond?.[1];
    if (!m || !KINDS.includes(m[1])) die(`${prefix}${id}: "${value}" is not "<kind> <argument> [if <paths key>] [on <model>/<effort>] [after <step>[,<step>]]" with kind ${KINDS.join(', ')}`);
    if (m[3] && !conf[`paths.${m[3]}`]) die(`${prefix}${id}: "if ${m[3]}" names no paths.${m[3]}`);
    if (m[1] === 'checks' && m[2]) die(`${prefix}${id}: a checks step takes no argument; it reads ci.required_checks`);
    if (on && m[1] !== 'session') die(`${prefix}${id}: "on ${on[1]}/${on[2]}" sets a session's model and effort; a ${m[1]} step starts no session`);
    const profile = m[1] === 'command' && /^profiles\.[\w-]+$/.test(m[2]);
    if (profile && !conf[m[2]]) die(`${prefix}${id}: "${m[2]}" names no ${m[2]} in .agents/project.yaml; set it there, or write the command`);
    steps.push({ id, kind: m[1], arg: profile ? conf[m[2]] : m[2], if: m[3] ?? null, ...(on ? { model: on[1], effort: on[2] } : {}), ...(after ? { after } : {}) });
  }
  return steps;
}

// --- the check ---------------------------------------------------------------------------------

// Problems with a gate's records for candidate `sha`, one line per step; none means the gate holds.
// `records` maps a step id to its record; `current(recordSha, step)` says whether a record's commit
// counts for the candidate (exact match, or the PR gate's rule, prCurrent).
export function check(steps, records, sha, current = (s) => s === sha, rule = {}) {
  const problems = [];
  for (const s of steps) {
    const r = records[s.id];
    const who = r?.spawned ? `spawned session ${r.by}` : '';
    if (!r) problems.push(`${s.id}: missing`);
    else if (!STATUS.includes(r.status)) problems.push(`${s.id}: unknown status ${r.status}`);
    else if (!r.sha || !current(r.sha, s)) problems.push(`${s.id}: recorded for ${String(r.sha).slice(0, 12)}, not the candidate ${sha.slice(0, 12)}`);
    else if (r.status === 'fail') problems.push(`${s.id}: FAIL${r.reason ? ` (${r.reason})` : ''}`);
    else if (r.status === 'na' && !r.reason?.trim()) problems.push(`${s.id}: N/A without a reason`);
    else if (r.status === 'na' && who) problems.push(`${s.id}: N/A recorded by ${who}; only the lead may`);
    else if (r.carried && who) problems.push(`${s.id}: carried by ${who}; only the lead may`);
    else if ('lead' in rule && (r.status === 'na' || r.carried) && !(r.by === 'lc-gate' && s.if && !r.carried) && (!rule.lead || r.by !== rule.lead)) problems.push(`${s.id}: ${r.carried ? 'carried' : 'N/A recorded'} by ${r.by}; on the ${rule.gate} gate only the lead (sessions.lead ${rule.lead || 'unset'}) may`);
    else if (r.carried && !r.reason?.trim()) problems.push(`${s.id}: carried without a reason`);
  }
  return problems;
}

// --- answers per question ----------------------------------------------------------------------

// A question file's questions: its top-level numbered and bulleted items, outside code fences, in
// file order; they are Q1, Q2, … in the findings file.
export function questions(text) {
  const out = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && line.match(/^(?:\d+[.)]|[-*+])\s+(\S.*)$/);
    if (m) out.push(m[1].trim());
  }
  return out;
}

// P1 to P3 name findings (P4 is a line in the row, not a finding); comment and must-fix are the levels
// of question files before 1.6: must-fix counts as P2, so a P1, P2 or must-fix row fails the step.
const VERDICTS = ['sound', 'p1', 'p2', 'p3', 'comment', 'must-fix', 'n/a'];
const FAILS = /^(p1|p2|must-fix)\b/i;
// A findings file's rows `| Q<n> | question | applies | checked | verdict |`, by n, as cells.
function answerRows(findings) {
  const rows = new Map();
  for (const line of findings.split('\n').map((l) => l.trim())) {
    const c = line.replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
    const n = line.startsWith('|') && c[0].match(/^Q(\d+)$/i)?.[1];
    if (n) rows.set(Number(n), c);
  }
  return rows;
}
// What is wrong with a findings file's rows for these questions, one line each: a question with no
// row, applies not yes or no, a yes with no path:line it checked, a no with no reason, an unknown verdict.
export function answerProblems(qs, findings) {
  const rows = answerRows(findings);
  return qs.flatMap((q, i) => {
    const id = `Q${i + 1} (${q.replace(/\*\*/g, '').slice(0, 50)})`;
    const c = rows.get(i + 1);
    if (!c) return [`${id}: no row`];
    if (c.length < 5) return [`${id}: a row is | Q${i + 1} | question | applies | checked | verdict |`];
    const [, , applies, checked, verdict] = c;
    if (!/^(yes|no)\b/i.test(applies)) return [`${id}: applies is yes or no, not "${applies}"`];
    if (/^yes/i.test(applies) && !/[\w.-]+:\d+/.test(checked)) return [`${id}: applies, but names no path:line it checked`];
    if (!checked) return [`${id}: says nothing of why it does not apply`];
    if (!VERDICTS.some((v) => verdict.toLowerCase().startsWith(v))) return [`${id}: verdict is ${VERDICTS.join(', ')}; not "${verdict}"`];
    return [];
  });
}

// A session step's question file, as the repository has it, else at the candidate.
function questionFile(g, s, sha) {
  const path = resolve(g.cfg.repo, s.arg);
  if (existsSync(path)) return readFileSync(path, 'utf8');
  const r = exec('git', ['-C', g.cfg.repo, 'show', `${sha}:${s.arg}`], { ok: true });
  if (r.status) die(`question file ${s.arg} of step ${s.id} is not in ${g.cfg.repo} nor at ${sha.slice(0, 12)}`);
  return r.stdout;
}

// The PR gate's rule: a record made at `sha` holds for head `head` when sha is the head, or an
// ancestor of it and every commit between them on the first-parent line is a merge of a commit
// already on main (`gh pr update-branch`, or main merged by hand) with no hand-resolved line: its
// `git show --remerge-diff` prints nothing. A command step with `if <key>` (with `conf`) also holds
// when the PR's own change between touches no path of paths.<key>: the files of the non-merge commits
// on the first-parent line, a merge of main's remerge-diff files, and every file another merge brings.
// A checks record holds only at its own commit. A commit missing locally is an error: fetch first.
export function prCurrent(repo, head, { main = mainRef(repo), conf = null } = {}) {
  const memo = new Map();
  const remerge = new Map();
  const isAncestor = (a, b) => {
    const s = exec('git', ['-C', repo, 'merge-base', '--is-ancestor', a, b], { ok: true }).status;
    if (s > 1) die(`${a.slice(0, 12)} or ${b} is not in ${repo}; fetch first`);
    return s === 0;
  };
  // A merge's hand-resolved files; null when git can't say (before 2.36), which holds nothing.
  const resolved = (c) => {
    if (!remerge.has(c)) {
      const r = exec('git', ['-C', repo, 'show', '--remerge-diff', '--format=', '--name-only', c], { ok: true });
      remerge.set(c, r.status ? null : r.stdout.split('\n').filter(Boolean));
    }
    return remerge.get(c);
  };
  const ofMain = ({ parents }) => parents.length === 2 && isAncestor(parents[1], main);
  // The commits between, { commit, parents }, or null when sha is not an ancestor of the head.
  const between = (sha) => {
    if (!memo.has(sha)) {
      memo.set(sha, isAncestor(sha, head)
        ? git(repo, 'rev-list', '--first-parent', '--parents', `${sha}..${head}`).split('\n').filter(Boolean).map((l) => {
          const [commit, ...parents] = l.split(' ');
          return { commit, parents };
        })
        : null);
    }
    return memo.get(sha);
  };
  const ownFiles = (commits) => commits.flatMap((c) =>
    c.parents.length < 2 ? git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', c.commit).split('\n').filter(Boolean)
    : (ofMain(c) && resolved(c.commit)) || git(repo, 'diff', '--name-only', c.parents[0], c.commit).split('\n').filter(Boolean));
  return (sha, step) => {
    if (sha === head) return true;
    if (step?.kind === 'checks') return false;
    const commits = between(sha);
    if (!commits) return false;
    if (commits.every((c) => ofMain(c) && resolved(c.commit)?.length === 0)) return true;
    // An own change to the project file may move the paths themselves: the record does not hold.
    const own = Boolean(conf && step?.kind === 'command' && step.if) && ownFiles(commits);
    return Boolean(own) && !own.includes('.agents/project.yaml') && !matchesPaths(conf, step.if, own);
  };
}

// Whether every merge on the first-parent line from..to merges a commit already on main: then the
// PR's own change is `git log -p --first-parent --remerge-diff`; otherwise only `git diff` shows it all.
export function mergesOfMainOnly(repo, from, to, main = mainRef(repo)) {
  return git(repo, 'rev-list', '--first-parent', '--merges', '--parents', `${from}..${to}`).split('\n').filter(Boolean).every((l) => {
    const [, , second, ...more] = l.split(' ');
    return !more.length && exec('git', ['-C', repo, 'merge-base', '--is-ancestor', second, main], { ok: true }).status === 0;
  });
}

export function readyCurrent(repo, head, baseBranch) {
  const ref = baseBranch && [`refs/remotes/origin/${baseBranch}`, `refs/heads/${baseBranch}`].find((x) => exec('git', ['-C', repo, 'rev-parse', '--verify', '-q', `${x}^{commit}`], { ok: true }).status === 0);
  const memo = new Map();
  const patchId = (c) => {
    if (!memo.has(c)) {
      const mb = exec('git', ['-C', repo, 'merge-base', ref, c], { ok: true });
      const diff = mb.status ? null : exec('git', ['-C', repo, 'diff', '--binary', mb.stdout.trim(), c], { ok: true });
      const id = diff && !diff.status && diff.stdout ? spawnSync('git', ['-C', repo, 'patch-id', '--stable'], { input: diff.stdout, encoding: 'utf8', maxBuffer: 64 << 20 }).stdout.split(' ')[0] : '';
      memo.set(c, id || null);
    }
    return memo.get(c);
  };
  const merges = ref && prCurrent(repo, head, { main: ref });
  const mergedOnly = (sha) => {
    try {
      return merges(sha);
    } catch (err) {
      if (err instanceof GateError) return false;
      throw err;
    }
  };
  return (sha, step) => sha === head || (step?.kind === 'session' && Boolean(ref) && ((patchId(head) !== null && patchId(sha) === patchId(head)) || mergedOnly(sha)));
}

// --- state -------------------------------------------------------------------------------------

export const gatesRoot = (cfg) => join(cfg.handoffDir || join(cfg.repo, '.agents'), 'gates');
export const gateDir = (cfg, gate, id) => join(gatesRoot(cfg), gate, id);
const readJson = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
export const writeJson = (file, value) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(value, null, 2) + '\n');
  renameSync(`${file}.${process.pid}.tmp`, file);
};
export function readRecords(dir) {
  const out = {};
  const rdir = join(dir, 'records');
  if (!existsSync(rdir)) return out;
  for (const f of readdirSync(rdir).filter((f) => f.endsWith('.json'))) {
    const r = readJson(join(rdir, f));
    out[r.step] = r;
  }
  return out;
}
// The PR gate's id: the branch name, as-is (a slash nests directories). `run pr` and the hook both use it.
export const branchId = (branch) => branch;

const nonEmpty = (path) => existsSync(path) && statSync(path).isFile() && statSync(path).size > 0;
const isUrl = (s) => /^https?:\/\//.test(s ?? '');

// The gate as the commands see it: config, steps, state dir, stored candidate and records.
function load(repo, gate, id) {
  if (!Object.hasOwn(GATES, gate ?? '')) die(`gate must be ${Object.keys(GATES).join(' or ')}, not ${gate}`);
  if (!id) die(`which ${gate}? pass its id`);
  const cfg = loadConfig(repo);
  const steps = parseSteps(cfg.conf, gate);
  if (!steps.length) die(`no gate_${gate}: block in ${join(cfg.repo, '.agents/project.yaml')}`);
  const dir = gateDir(cfg, gate, id);
  return { cfg, gate, steps, dir, state: readJson(join(dir, 'gate.json'), {}), records: readRecords(dir) };
}

function candidateOf(g, flags) {
  const sha = flags.candidate ? git(g.cfg.repo, 'rev-parse', '--verify', `${flags.candidate}^{commit}`) : g.state.candidate;
  if (!sha) die(`no candidate yet for this gate: lc-gate run it, or pass --candidate`);
  return sha;
}
const currentFor = (g, sha, baseBranch = g.state.baseBranch) => GATES[g.gate].current(g.cfg.repo, sha, { conf: g.cfg.conf, baseBranch });

// --- commands ----------------------------------------------------------------------------------

function record(repo, [gate, id, step, status], flags) {
  const g = load(repo, gate, id);
  const s = g.steps.find((x) => x.id === step);
  if (!s) die(`no step ${step} in gate_${gate}; steps: ${g.steps.map((x) => x.id).join(', ')}`);
  if (!STATUS.includes(status)) die(`status must be pass, fail or na, not ${status}`);
  const own = process.env.LC_GATE_STEP;
  // A spawned session names the candidate of its brief, so its record never lands on a later one.
  if (own && !flags.candidate) die('a spawned session records with --candidate <the candidate of its brief>');
  const sha = candidateOf(g, flags);
  const reason = flags.reason?.trim() || '';
  if (own) {
    if (own !== `${gate}/${id}/${step}`) die(`this session is step ${own}; it may record only that step`);
    if (status === 'na') die('a spawned session may not record N/A; only the lead may');
    if (flags.carry) die('a spawned session may not carry a record; only the lead may');
    const findings = join(g.dir, 'findings', `${step}.md`);
    if (!nonEmpty(findings)) die(`write findings/${step}.md in ${g.dir} first`);
    if (s.kind === 'session') {
      const text = readFileSync(findings, 'utf8');
      const qs = questions(questionFile(g, s, sha));
      const problems = answerProblems(qs, text);
      if (problems.length) die(`${findings} answers each question of ${s.arg} in a row (the review skill):\n  ${problems.join('\n  ')}`);
      const failing = [...answerRows(text)].filter(([n, c]) => n <= qs.length && FAILS.test(c[4]));
      const word = (c) => (/^must-fix/i.test(c[4]) ? 'must-fix' : 'P1 or P2');
      if (status === 'pass' && failing.length) die(`${failing.map(([n]) => `Q${n}`).join(', ')} ${failing.length > 1 ? 'are' : 'is'} ${word(failing[0][1])}: record fail`);
    }
  }
  if (GATES[gate].leadOnly && (status === 'na' || flags.carry)) {
    const lead = g.cfg.conf['sessions.lead'];
    const me = process.env.LC_SESSION;
    const only = `on the ${gate} gate only the lead (sessions.lead ${lead}) records N/A or a carry`;
    if (!lead) die(`on the ${gate} gate only the lead records N/A or a carry, and sessions.lead is unset in .agents/project.yaml`);
    if (!me) die(`LC_SESSION is unset: ${only}`);
    if (me === g.state.owner) die(`${me} is the owner of this gate: ${only}`);
    if (me !== lead) die(`${me} is not sessions.lead: ${only}`);
  }
  const old = g.records[step];
  let evidence = flags.evidence ?? '';
  // A command step's pass is its exit at the candidate, so only the runner records it (a carry would
  // record a pass for a commit it never ran on). A session step's pass comes from the session the
  // runner started for it; the lead carries an earlier one or records N/A.
  const runnerPass = () => {
    if (status !== 'pass') return;
    const rerun = `lc-gate run ${gate} ${id} --rerun ${step}`;
    if (s.kind === 'command') die(`${step} is a command step: only the runner records its pass, from its exit at the candidate. ${rerun} runs it`);
    if (s.kind === 'checks') die(`${step} is a checks step: only the runner records its pass, from the host's check runs on the candidate. ${rerun} reads them`);
    if (s.kind === 'session' && !own && !flags.carry) die(`${step} is a session step: its pass is recorded only by the session lc-gate run starts for it (${rerun}); the lead records N/A with --reason, or carries an earlier pass with --carry --reason`);
  };
  if (flags.carry) {
    if (s.kind === 'checks') die(`${step} is a checks step: its record holds only for the commit the checks ran on, never by carry; lc-gate run ${gate} ${id} reads them for the candidate`);
    if (!old) die(`nothing to carry: ${step} has no record`);
    if (old.sha === sha) die(`${step} is already recorded for the candidate`);
    if (old.status === 'fail') die(`${step} is FAIL at ${old.sha.slice(0, 12)}: only a pass or N/A is carried; rerun the step`);
    if (status !== old.status) die(`a carry keeps the status: ${step} is ${label(old)}, not ${status}`);
    runnerPass();
    if (evidence) die('a carry keeps the old evidence; drop --evidence');
    if (!reason) die('a carry needs --reason');
    evidence = old.evidence;
  } else if (status === 'na') {
    if (!reason) die('N/A needs --reason');
  } else {
    runnerPass();
    if (!evidence) die(`${status} needs --evidence <path|url>`);
    if (!isUrl(evidence)) {
      evidence = resolve(evidence);
      if (!nonEmpty(evidence)) die(`evidence ${evidence} is missing or empty`);
    }
    if (s.kind === 'session' && isUrl(evidence)) die("a session step's evidence is its findings file, not a URL");
  }
  const rec = { step, status, sha, evidence, by: process.env.LC_SESSION || 'lead', at: new Date().toISOString(), reason };
  if (flags.carry) rec.carried = { from: old.sha, at: old.at };
  if (own) rec.spawned = true;
  keepHistory(s, old, rec);
  if (!g.state.candidate) writeJson(join(g.dir, 'gate.json'), { gate, id, candidate: sha });
  writeJson(join(g.dir, 'records', `${step}.json`), rec);
  console.log(`recorded ${gate} ${id} ${step}: ${status}${rec.carried ? ' (carried)' : ''} for ${sha.slice(0, 12)}`);
  if (GATES[gate].verdict) {
    const st = readJson(join(g.dir, 'gate.json'), {});
    verdict({ ...g, repo: g.cfg.repo, id, sha: st.candidate, current: currentFor(g, st.candidate, st.baseBranch) });
  }
  // The session's work is done: its window closes after LC_CLOSE_DELAY seconds (10), so this command's
  // output still reaches it.
  if (own && process.env.LC_SESSION) {
    const env = { ...process.env, LC_TMUX_SESSION: g.cfg.tmuxSession || 'agents' };
    spawn('bash', ['-c', 'sleep "$1"; exec "$2" "$3"', '_', process.env.LC_CLOSE_DELAY || '10', join(KIT, 'bin/lc-close'), process.env.LC_SESSION], { detached: true, stdio: 'ignore', env }).unref();
    console.log(`this window (${process.env.LC_SESSION}) closes in ${process.env.LC_CLOSE_DELAY || '10'}s: stop here`);
  }
}

// Closes a finished gate session's tmux window (lc-close).
function closeWindow(cfg, name) {
  exec(join(KIT, 'bin/lc-close'), [name], { cwd: cfg.repo, ok: true, timeout: 30_000, env: { ...process.env, LC_TMUX_SESSION: cfg.tmuxSession || 'agents' } });
}

// A session step's record keeps the ones it replaces (and the lead's extra rounds) in `history`.
function keepHistory(s, old, rec) {
  if (s.kind !== 'session' || !old) return;
  const { history = [], ...was } = old;
  rec.history = [...history, was].slice(-30);
}

// A session step's reviews, from rounds.json ({ sha, followUp, at, lead? } per started session), each
// with the status its session ended in: the first record at its commit made after it started.
// Each record settles one entry: the latest still open at its commit that started before it.
export function reviewRounds(list, rec) {
  const outcomes = rec ? [...(rec.history ?? []), rec].filter((o) => o.status && !o.lead) : [];
  const out = (Array.isArray(list) ? list : []).map((e) => ({ ...e }));
  const used = new Set(out.map((e) => e.settled).filter(Boolean));
  for (const o of outcomes) {
    const key = `${o.sha}@${o.at}`;
    if (used.has(key)) continue;
    const e = out.filter((x) => !x.status && x.sha === o.sha && !(Date.parse(x.at) > Date.parse(o.at))).at(-1);
    if (!e) continue;
    Object.assign(e, { status: o.status, settled: key });
    used.add(key);
  }
  return out;
}
const failedFollowUps = (reviews) => reviews.filter((e) => e.followUp && e.status === 'fail').length;
// sessions.gate_rounds: how many follow-up reviews of a step may end in FAIL before the lead decides.
function roundsLimit(conf) {
  const v = conf['sessions.gate_rounds'];
  const n = v ? Number(v) : 2;
  if (!(Number.isInteger(n) && n > 0)) die(`sessions.gate_rounds is "${v}": a whole number above 0, or unset (2)`);
  return n;
}

const label = (r) =>(r ? `${r.status === 'na' ? 'N/A' : r.status.toUpperCase()}${r.carried ? ' carried' : ''}` : '-');

function status(repo, [gate, id], flags) {
  const g = load(repo, gate, id);
  const sha = candidateOf(g, flags);
  const current = currentFor(g, sha);
  const problems = check(g.steps, g.records, sha, current, leadRule(g.cfg.conf, gate));
  if (flags.trailer && problems.length) {
    console.error(`lc-gate: ${gate} ${id} does not hold at ${sha.slice(0, 12)}:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  if (flags.trailer) {
    console.log(trailer(gate, id, sha, g.steps, g.records));
    return 0;
  }
  const rows = [['step', 'kind', 'status', 'commit', 'by', 'evidence / reason']];
  for (const s of g.steps) {
    const r = g.records[s.id];
    const stale = r && !current(r.sha, s) ? ' (stale)' : '';
    rows.push([s.id, s.kind, label(r) + stale, r ? r.sha.slice(0, 12) : '', r?.by ?? '', [r?.evidence, r?.reason].filter(Boolean).join(' · ')]);
  }
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  console.log(`${gate} ${id}, candidate ${sha}`);
  for (const r of rows) console.log(r.map((c, i) => (i < r.length - 1 ? c.padEnd(width[i]) : c)).join('  ').trimEnd());
  const sessions = g.steps.filter((s) => s.kind === 'session');
  if (sessions.length) {
    const rounds = readJson(join(g.dir, 'rounds.json'), {});
    const limit = roundsLimit(g.cfg.conf);
    console.log(`\nfollow-up reviews ended in FAIL (sessions.gate_rounds ${limit}): ${sessions.map((s) => `${s.id} ${failedFollowUps(reviewRounds(rounds[s.id], g.records[s.id]))}`).join(', ')}`);
  }
  console.log(problems.length ? `\n${problems.length} step(s) not done:\n  ${problems.join('\n  ')}` : '\nevery step holds');
}

function checkGate(repo, [gate, id], flags) {
  const g = load(repo, gate, id);
  const sha = candidateOf(g, flags);
  const problems = check(g.steps, g.records, sha, currentFor(g, sha), leadRule(g.cfg.conf, gate));
  if (problems.length) {
    console.error(`lc-gate: ${gate} ${id} at ${sha.slice(0, 12)} does not hold:\n  ${problems.join('\n  ')}`);
    return 1;
  }
  console.log(`${gate} ${id} holds at ${sha}`);
  return 0;
}

// --- run ---------------------------------------------------------------------------------------

const verify = (repo, rev) => git(repo, 'rev-parse', '--verify', `${rev}^{commit}`);
const mainRef = (repo) => (exec('git', ['-C', repo, 'rev-parse', '--verify', '-q', 'origin/HEAD'], { ok: true }).status === 0 ? 'origin/HEAD' : 'main');
// A glob ending in / is the whole directory.
export const globRe = (glob) =>
  new RegExp(`^${glob.replace(/\/$/, '/**').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (m) => (m === '?' ? '[^/]' : m === '*' ? '[^/]*' : '.*'))}$`);
// Whether any of `files` (repo-relative) is under a glob of paths.<key>.
const matchesPaths = (conf, key, files) => {
  const globs = conf[`paths.${key}`].split(/[\s,]+/).filter(Boolean).map(globRe);
  return files.some((f) => globs.some((re) => re.test(f)));
};

// `run`: one walk; with --wait, walks again until a step's state changes or LC_GATE_WAIT seconds pass,
// printing the first walk and the last. It holds no lock: a walk is idempotent.
async function run(repo, args, flags) {
  if (flags.lead) {
    if (process.env.LC_GATE_STEP) die('a spawned session may not start a review round; only the lead may');
    if (!flags.rerun || !flags.reason?.trim()) die('--lead starts one more review session past sessions.gate_rounds: --rerun <step> --lead --reason "…"');
  }
  let w = await walk(repo, args, flags);
  if (!flags.wait || w.done) return w.code;
  if (!w.inflight) {
    console.log('--wait: nothing runs that could change a step (no session, check or workflow pending); the next move is yours');
    return w.code;
  }
  const limit = Number(process.env.LC_GATE_WAIT || 1500);
  const poll = Math.max(1, Number(process.env.LC_GATE_WAIT_POLL) || 30);
  const started = Date.now();
  const again = { ...flags, rerun: undefined, lead: false, again: true };
  let lines = [];
  while (Date.now() - started < limit * 1000) {
    await sleep(Math.min(poll * 1000, started + limit * 1000 - Date.now()));
    lines = [];
    const next = await captured(lines, () => walk(repo, args, again));
    const changed = Object.keys(next.state).filter((k) => next.state[k] !== w.state[k]);
    w = next;
    if (changed.length || !next.inflight) {
      console.log(`--wait: after ${Math.round((Date.now() - started) / 1000)}s, ${changed.length ? `changed: ${changed.join(', ')}` : 'nothing runs any more'}`);
      for (const l of lines) console.log(l);
      return next.code;
    }
  }
  console.log(`--wait: nothing changed in ${limit}s (LC_GATE_WAIT); the last walk:`);
  for (const l of lines) console.log(l);
  return w.code;
}

// console.log into `lines` while fn runs.
async function captured(lines, fn) {
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    return await fn();
  } finally {
    console.log = log;
  }
}

const isAncestor = (repo, a, b) => exec('git', ['-C', repo, 'merge-base', '--is-ancestor', a, b], { ok: true }).status === 0;

// The PR gate's other gates: [id, tip], the tip being the local branch, else the gate's candidate.
function otherGates(cfg, id) {
  const root = join(gatesRoot(cfg), 'pr');
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true }).map(String).filter((f) => basename(f) === 'gate.json').flatMap((f) => {
    const st = readJson(join(root, f), {});
    if (!st.id || st.id === id) return [];
    const local = exec('git', ['-C', cfg.repo, 'rev-parse', '--verify', '-q', `refs/heads/${st.id}^{commit}`], { ok: true });
    const tip = local.status === 0 ? local.stdout.trim() : st.candidate;
    return tip ? [[st.id, tip]] : [];
  });
}

// A PR gate's base without --base: the merge-base with the PR's base branch on the host when that is not
// the default branch (a stacked PR); else with the default branch. With no PR on the host, it also names
// another gated branch whose commits the diff to the default branch holds. { base, note }.
function prBase(repo, cfg, id, sha) {
  const main = mainRef(repo);
  let name = null;
  if (exec('git', ['-C', repo, 'remote', 'get-url', 'origin'], { ok: true, timeout: FAST }).status === 0) {
    try {
      const r = exec('gh', ['pr', 'view', id, '--json', 'baseRefName'], { cwd: repo, timeout: GH_TIMEOUT, ok: true });
      if (r.status === 0) name = JSON.parse(r.stdout).baseRefName || null;
    } catch {
      // no gh, or an answer that is not JSON: as with no PR
    }
  }
  if (name && !isMainBranch(repo, name)) {
    const ref = [`refs/remotes/origin/${name}`, `refs/heads/${name}`].find((x) => exec('git', ['-C', repo, 'rev-parse', '--verify', '-q', `${x}^{commit}`], { ok: true }).status === 0);
    if (ref) return { base: git(repo, 'merge-base', ref, sha), branch: name, note: `base: the merge-base with ${name}, the PR's base branch on the host` };
    return { base: git(repo, 'merge-base', main, sha), branch: defaultBranch(repo), note: `the PR's base branch ${name} is not here (git fetch origin ${name}); base: the default branch` };
  }
  const base = git(repo, 'merge-base', main, sha);
  if (name) return { base, branch: name, note: '' };
  const stacked = otherGates(cfg, id).filter(([, tip]) => isAncestor(repo, tip, sha) && !isAncestor(repo, tip, base)).map(([o]) => o);
  return { base, branch: defaultBranch(repo), note: stacked.length ? `no PR on the host says this branch's base, and its diff to the default branch holds commits of ${stacked.join(', ')}, a branch with a gate: pass --base ${stacked[0]}, or open the PR with --base ${stacked[0]}` : '' };
}

// One walk of the gate. { code, done: every step holds, inflight: something runs that can change a step
// by itself, state: per step, what --wait compares }.
async function walk(repo, [gate, idArg], flags) {
  const id = idArg ?? branchId(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'));
  const g = load(repo, gate, id);
  const sha = flags.candidate ? verify(repo, flags.candidate) : verify(repo, 'HEAD');
  if (!flags.candidate) {
    const host = exec('gh', ['pr', 'view', id, '--json', 'headRefOid'], { cwd: repo, timeout: GH_TIMEOUT, ok: true });
    let oid = null;
    try {
      oid = host.status === 0 ? JSON.parse(host.stdout).headRefOid : null;
    } catch {
      oid = null;
    }
    if (oid && oid !== sha) die(`the pull request's head on the host is ${oid.slice(0, 12)}, but this checkout is at ${sha.slice(0, 12)}: pull the branch (git pull --ff-only), or pass --candidate ${oid.slice(0, 12)}; nothing was run`);
  }
  const { base, note, branch } = flags.base ? { base: verify(repo, flags.base), branch: flags.base } : prBase(repo, g.cfg, id, sha);
  // A PR's records are judged against its base branch: when it moved (a retarget), the runner's own
  // `if` N/As are decided again, and lc-gate merge refuses until a walk has seen the new base.
  const baseMoved = Boolean(branch && g.state.baseBranch && g.state.baseBranch !== branch && !(isMainBranch(repo, branch) && isMainBranch(repo, g.state.baseBranch)));
  if (baseMoved) console.log(`the base branch moved from ${g.state.baseBranch} to ${branch}: the runner's if N/As are decided again`);
  const current = currentFor(g, sha, branch);
  if (g.state.candidate && g.state.candidate !== sha) {
    const had = g.steps.filter((s) => g.records[s.id]);
    const holds = had.filter((s) => current(g.records[s.id].sha, s)).map((s) => s.id);
    const not = had.filter((s) => !holds.includes(s.id)).map((s) => s.id);
    console.log(`new candidate ${sha.slice(0, 12)} (was ${g.state.candidate.slice(0, 12)}): ${holds.length ? `records that hold: ${holds.join(', ')}` : 'no record holds'}; ${not.length ? `that do not: ${not.join(', ')} (each reruns, or the lead carries it with lc-gate record … --carry --reason)` : 'none that does not'}`);
    for (const s of g.steps.filter((x) => x.kind === 'session' && !current(g.state.candidate, x))) {
      const name = sessionName({ id }, s);
      if (existsSync(join(g.dir, 'briefs', `${s.id}-${sha.slice(0, 12)}.md`)) || !liveWindow(g.cfg, name)) continue;
      closeWindow(g.cfg, name);
      console.log(`closed ${name}, a session for the earlier head ${g.state.candidate.slice(0, 12)}, and released its lane or queue place`);
    }
  }
  const owner = GATES[gate].verdict ? ownerOf(g.state, flags) : null;
  writeJson(join(g.dir, 'gate.json'), { gate, id, candidate: sha, base, ...(branch ? { baseBranch: branch } : {}), ...(owner ? { owner } : {}) });
  // The evidence folder's git-only part, whatever the freeze step does .
  const evidence = join(g.dir, 'evidence');
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, 'prs.txt'), exec('git', ['-C', repo, 'log', '--first-parent', '--merges', '--format=%h %s', `${base}..${sha}`]).stdout);
  writeFileSync(join(evidence, 'files.txt'), exec('git', ['-C', repo, 'diff', '--name-only', base, sha]).stdout);
  const ctx = { ...g, repo, gate, id, sha, base, current, notes: {}, inflight: false };
  let diff;
  let baseConf;
  // `if <key>` reads the union of the head's and the base's paths.<key>, so a change that drops its own
  // files from the paths still gets the step.
  const touches = (key) => {
    diff ??= git(repo, 'diff', '--name-only', base, sha).split('\n').filter(Boolean);
    baseConf ??= ((r) => (r.status ? {} : parseProject(r.stdout)))(exec('git', ['-C', repo, 'show', `${base}:.agents/project.yaml`], { ok: true }));
    return matchesPaths(g.cfg.conf, key, diff) || (Boolean(baseConf[`paths.${key}`]) && matchesPaths(baseConf, key, diff));
  };
  ctx.width = Math.max(...g.steps.map((s) => s.id.length));
  console.log(`${gate} ${id}: candidate ${sha.slice(0, 12)}, base ${base.slice(0, 12)}${note ? `; ${note}` : ''}`);
  // --rerun <step>[,<step>]: ignore the step's record and do it again (a stale session step whose record
  // is not a FAIL or a PASS at an ancestor starts again only so; otherwise the lead carries it).
  const rerun = new Set((flags.rerun ?? '').split(',').filter(Boolean));
  for (const x of rerun) if (!g.steps.some((s) => s.id === x)) die(`--rerun ${x}: no such step`);
  ctx.rerun = rerun;
  ctx.again = Boolean(flags.again);
  ctx.lead = flags.lead ? { reason: flags.reason.trim() } : null;
  ctx.rounds = roundsLimit(g.cfg.conf);
  let above = true; // every step above has a record for the candidate
  // sessions.gate_parallel: at most that many gate sessions at a time (unset: no limit). A live session
  // of a step still without its record counts.
  const parallel = Number(g.cfg.conf['sessions.gate_parallel']) || 0;
  if (g.cfg.conf['sessions.gate_parallel'] && !(Number.isInteger(parallel) && parallel > 0)) die(`sessions.gate_parallel is "${g.cfg.conf['sessions.gate_parallel']}": a whole number above 0, or unset`);
  ctx.parallel = parallel;
  ctx.running = parallel ? g.steps.filter((s) => s.kind === 'session' && !(g.records[s.id] && current(g.records[s.id].sha, s)) && liveWindow(g.cfg, sessionName(ctx, s))).length : 0;
  const held = {}; // this walk's record that holds, per step above
  for (const s of g.steps) {
    let r = g.records[s.id] && current(g.records[s.id].sha, s) && !rerun.has(s.id) ? g.records[s.id] : null;
    if (baseMoved && r?.by === 'lc-gate' && r.status === 'na') r = null;
    const old = g.records[s.id];
    // `after`: each named step's record holds with PASS or N/A; else today's rule, every step above recorded.
    const pending = s.after?.filter((x) => !['pass', 'na'].includes(held[x]?.status)) ?? [];
    const waits = s.after ? pending.length > 0 : s.kind === 'command' && !above;
    // A follow-up review starts by itself: the step's FAIL, or its PASS at an ancestor, no longer holds.
    const followUp = s.kind === 'session' && !r && old && (old.status === 'fail' || (old.status === 'pass' && old.sha !== sha && isAncestor(repo, old.sha, sha)));
    if (rerun.has(s.id) && s.kind === 'session') {
      const brief = join(g.dir, 'briefs', `${s.id}-${sha.slice(0, 12)}.md`);
      rmSync(brief, { force: true });
      rmSync(`${brief}.restarted`, { force: true });
    }
    const started = join(g.dir, 'briefs', `${s.id}-${sha.slice(0, 12)}.md`);
    if (r && s.kind === 'session' && existsSync(started) && statSync(started).mtimeMs > Date.parse(r.at) && liveWindow(g.cfg, sessionName(ctx, s))) {
      r = null;
      ctx.inflight = true;
      say(ctx, s, `session ${sessionName(ctx, s)} started after this step's ${label(g.records[s.id])} (a rerun) is running; waiting for its record`);
    } else if (r && s.kind === 'session' && liveWindow(g.cfg, sessionName(ctx, s))) {
      closeWindow(g.cfg, sessionName(ctx, s));
      say(ctx, s, `${label(r)}, by ${r.by}; closed its window ${sessionName(ctx, s)}`);
    } else if (r && !((s.kind === 'checks' || (s.kind === 'command' && !ctx.again)) && r.status === 'fail' && !waits)) say(ctx, s, `${label(r)}, by ${r.by}${r.reason ? ` (${r.reason})` : ''}`);
    else if (!r && s.if && !touches(s.if)) r = put(ctx, s, 'na', '', `no file changed between ${base.slice(0, 12)} and ${sha.slice(0, 12)} matches paths.${s.if}`, 'lc-gate');
    else if (s.kind === 'session' && old && !rerun.has(s.id) && !waits && !followUp) {
      say(ctx, s, `stale: ${label(old)} for ${old.sha.slice(0, 12)}. Rerun it with lc-gate run ${gate} ${id} --rerun ${s.id}, or carry it with lc-gate record ${gate} ${id} ${s.id} pass --carry --reason …`);
    }
    else if (waits) say(ctx, s, s.after ? `${r ? `${label(r)}; reruns once` : 'waits until'} ${pending.join(', ')} ${pending.length > 1 ? 'pass or are' : 'passes or is'} N/A` : r ? `${label(r)}; reruns once the steps above have records` : 'waits until every step above has a record');
    else {
      try {
        r = (await STEP[s.kind](ctx, s)) ?? r;
      } catch (err) {
        if (!(err instanceof GateError)) throw err;
        say(ctx, s, `not started: ${err.message}`);
      }
    }
    if (r) held[s.id] = r;
    above &&= Boolean(r);
  }
  const records = readRecords(g.dir);
  const problems = check(g.steps, records, sha, current, leadRule(g.cfg.conf, gate));
  console.log(
    !problems.length ? `every step holds: ${gate === 'pr' ? `lc-gate merge pr ${id}` : mergeCommand(g.cfg, id, sha)}`
    : `${problems.length} step(s) not done; rerun lc-gate run${ctx.inflight ? ', or wait with --wait' : ''}`,
  );
  if (GATES[gate].verdict) verdict(ctx);
  // What --wait compares: each step's record, a session's window and restart mark, and what a checks,
  // workflow step said.
  const state = { candidate: sha };
  for (const s of g.steps) {
    const x = records[s.id];
    const brief = join(g.dir, 'briefs', `${s.id}-${sha.slice(0, 12)}.md`);
    state[s.id] = [x ? `${x.status}@${x.sha}${x.by === 'lc-gate' ? '' : `@${x.at}`}` : '-',
      s.kind === 'session' ? `${liveWindow(g.cfg, sessionName(ctx, s)) ? 'live' : 'none'} ${existsSync(brief) ? 'brief' : ''} ${existsSync(`${brief}.restarted`) ? 'restarted' : ''}` : '',
      ['checks', 'workflow'].includes(s.kind) ? ctx.notes[s.id] ?? '' : ''].join(' ');
  }
  return { code: 0, done: !problems.length, inflight: ctx.inflight, state };
}

function ownerOf(state, flags) {
  const me = process.env.LC_GATE_STEP ? '' : process.env.LC_SESSION || '';
  if (flags.owner && !me) die('--owner makes LC_SESSION the owner of this gate, and LC_SESSION is unset');
  return (flags.owner ? me : '') || state.owner || me || null;
}

const mergeCommand = (cfg, pr, sha) => (cfg.conf['merge.pr'] ? cfg.conf['merge.pr'].replaceAll('{pr}', pr).replaceAll('{sha}', sha) : `gh pr merge ${pr} --match-head-commit ${sha}`);

function verdict(v) {
  if (!v.sha) return;
  const records = readRecords(v.dir);
  const at = (s) => (records[s.id] && v.current(records[s.id].sha, s) ? records[s.id] : null);
  const failed = v.steps.some((s) => at(s)?.status === 'fail');
  if (!failed && check(v.steps, records, v.sha, v.current, leadRule(v.cfg.conf, v.gate)).length) return;
  const notes = v.steps.some((s) => {
    const f = join(v.dir, 'findings', `${s.id}.md`);
    return s.kind === 'session' && at(s) && existsSync(f) && [...answerRows(readFileSync(f, 'utf8')).values()].some((c) => /^(p3|comment)\b/i.test(c[4] ?? ''));
  });
  const word = failed ? 'FAIL' : notes ? 'PASS+NOTES' : 'PASS';
  const file = join(v.dir, 'verdicts', `${v.sha}.json`);
  if (readJson(file, {}).verdict === word) return;
  const rows = v.steps.map((s) => {
    const r = records[s.id];
    return `| ${s.id} | ${s.kind} | ${label(r)}${r && !at(s) ? ' (stale)' : ''} | ${cell(r?.by)} | ${cell([r?.evidence, r?.reason].filter(Boolean).join(' · '))} |`;
  });
  const body = [`${word} at ${v.sha}`, '', '| step | kind | status | by | evidence / reason |', '| --- | --- | --- | --- | --- |', ...rows].join('\n');
  const tried = (cmd, args) => {
    try {
      const r = exec(cmd, args, { cwd: v.repo, timeout: GH_TIMEOUT, ok: true });
      return r.status ? { error: r.stderr.trim().split('\n').at(-1) || `exit ${r.status}` } : { out: r.stdout.trim() };
    } catch (err) {
      return { error: err.message };
    }
  };
  const posted = tried('gh', ['pr', 'comment', v.id, '--body', body]);
  if (posted.error) return console.log(`verdict ${word} at ${v.sha.slice(0, 12)} not posted: gh pr comment ${v.id}: ${posted.error}; the next walk posts it`);
  const url = posted.out.split('\n').at(-1) || `PR ${v.id}`;
  writeJson(file, { verdict: word, sha: v.sha, steps: Object.fromEntries(v.steps.map((s) => [s.id, records[s.id]?.status ?? 'missing'])), at: new Date().toISOString(), posted: url });
  console.log(`verdict ${word} at ${v.sha.slice(0, 12)}: posted ${url}`);
  const line = `${v.gate} ${v.id}: ${word} at ${v.sha.slice(0, 12)} ${url}`;
  const owner = readJson(join(v.dir, 'gate.json'), {}).owner;
  const told = owner ? tried(join(KIT, 'bin/lc-tell'), [owner, line]) : { error: 'no owner in gate.json (lc-gate run ready --owner)' };
  console.log(told.error ? `not told to the owner: ${told.error}` : `told ${owner}`);
  const logged = tried(join(KIT, 'bin/lc-log'), [line]);
  if (logged.error) console.log(`not logged: ${logged.error}`);
}

const sessionName = (ctx, s) => `gate-${ctx.id}-${s.id}`.replace(/[^\w.-]/g, '-');

// The id of lc-spawn's tmux window of this name; null when there is none; undefined when tmux did not
// answer (a timeout, an error other than no server or no session), so nobody can tell.
function windowOf(cfg, name) {
  let r;
  try {
    r = exec('tmux', ['list-windows', '-t', cfg.tmuxSession || 'agents', '-F', '#{window_id}\t#W'], { ok: true, timeout: 10_000 });
  } catch {
    return undefined;
  }
  if (r.status) return /can't find session|no server running|error connecting/i.test(r.stderr) ? null : undefined;
  return r.stdout.split('\n').map((l) => l.split('\t')).find((w) => w[1] === name)?.[0] ?? null;
}
const liveWindow = (cfg, name) => windowOf(cfg, name) ?? null;

// The default branch's name: origin/HEAD's, else main.
function defaultBranch(repo) {
  const r = exec('git', ['-C', repo, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { ok: true, timeout: FAST });
  return r.stdout.trim().replace(/^origin\//, '') || 'main';
}

// When lc-close last closed a window of this name (<data dir>/closed.tsv, name and epoch seconds), in ms.
function closedAt(cfg, name) {
  const file = join(cfg.dataDir, 'closed.tsv');
  if (!existsSync(file)) return 0;
  return Math.max(0, ...readFileSync(file, 'utf8').split('\n').map((l) => l.split('\t')).filter((c) => c[0] === name).map((c) => Number(c[1]) * 1000 || 0));
}
const SPAWN_WAIT = 60_000; // lc-spawn's own timeout: a younger brief may still be getting its window

// A started session's activity: its window's text changing. briefs/<step>.seen.json keeps the last
// look; unchanged for IDLE, the session is reported with the window's last line (a prompt it waits on).
function idleNote(ctx, s, window) {
  let pane;
  try {
    const r = exec('tmux', ['capture-pane', '-p', '-t', window], { ok: true, timeout: 10_000 });
    if (r.status) return '';
    pane = r.stdout;
  } catch {
    return '';
  }
  const file = join(ctx.dir, 'briefs', `${s.id}.seen.json`);
  const hash = createHash('sha1').update(pane).digest('hex');
  const seen = readJson(file, null);
  if (seen?.hash !== hash) {
    writeJson(file, { hash, at: Date.now() });
    return '';
  }
  const idle = Date.now() - seen.at;
  if (idle < IDLE) return '';
  const last = pane.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '(nothing)';
  return `shows no activity for ${Math.round(idle / 1000)}s; its window shows: ${last.slice(0, 120)}`;
}

function say(ctx, s, text) {
  if (ctx.notes) ctx.notes[s.id] = text;
  console.log(`  ${s.id.padEnd(ctx.width)}  ${s.kind.padEnd(8)}  ${text}`);
  return null;
}

// A record the runner writes itself (a command's exit, a workflow run, an `if` N/A).
function put(ctx, s, status, evidence, reason, by) {
  const rec = { step: s.id, status, sha: ctx.sha, evidence, by, at: new Date().toISOString(), reason };
  keepHistory(s, ctx.records[s.id], rec);
  writeJson(join(ctx.dir, 'records', `${s.id}.json`), rec);
  say(ctx, s, `${label(rec)}${reason ? ` (${reason})` : ''}`);
  return rec;
}

// sessions.gate_setup: one worktree of the gate at the candidate, the command run in it once (say,
// installing dependencies, so a session can run a check); its output in setup.log. A new candidate
// gets a new worktree. Unset, each session reads in a worktree of its own.
function gateWorktree(ctx, setup) {
  if (ctx.setupFailed) die(ctx.setupFailed);
  const dir = join(ctx.dir, 'worktree');
  const made = join(ctx.dir, 'worktree.json');
  if (readJson(made, {}).candidate !== ctx.sha) {
    rmSync(made, { force: true });
    if (existsSync(dir)) exec('git', ['-C', ctx.repo, 'worktree', 'remove', '--force', dir], { ok: true });
    rmSync(dir, { recursive: true, force: true });
    exec('git', ['-C', ctx.repo, 'worktree', 'prune']);
    exec('git', ['-C', ctx.repo, 'worktree', 'add', '-q', '--detach', dir, ctx.sha]);
    const log = join(ctx.dir, 'setup.log');
    const fd = openSync(log, 'w');
    const r = spawnSync('bash', ['-c', setup], { cwd: dir, stdio: ['ignore', fd, fd], timeout: COMMAND_TIMEOUT });
    closeSync(fd);
    if (r.status !== 0) die((ctx.setupFailed = `sessions.gate_setup failed in ${dir} (${r.error?.message ?? `exit ${r.status}`}); log ${log}`));
    writeJson(made, { candidate: ctx.sha });
  }
  return dir;
}

// What `run` does for a step without a record; returns the record when it wrote one.
const STEP = {
  // Runs at the candidate on a clean tree, in its own process group so a timeout kills all of it.
  async command(ctx, s) {
    const head = git(ctx.repo, 'rev-parse', 'HEAD');
    if (head !== ctx.sha) return say(ctx, s, `check out the candidate ${ctx.sha.slice(0, 12)} to run it (HEAD is ${head.slice(0, 12)})`);
    if (git(ctx.repo, 'status', '--porcelain', '-uno')) return say(ctx, s, 'not run: the checkout has uncommitted changes, so the result would not be the candidate\'s');
    const evidence = join(ctx.dir, 'evidence');
    mkdirSync(evidence, { recursive: true });
    const log = join(evidence, `${s.id}.log`);
    say(ctx, s, `running: ${s.arg}`);
    const fd = openSync(log, 'w');
    const env = { ...process.env, LC_GATE_CANDIDATE: ctx.sha, LC_GATE_BASE: ctx.base, LC_GATE_EVIDENCE: evidence };
    const child = spawn('bash', ['-c', s.arg], { cwd: ctx.repo, stdio: ['ignore', fd, fd], env, detached: true });
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // the group is gone
      }
    };
    let timedOut = false;
    const r = await new Promise((done) => {
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup('SIGTERM');
        setTimeout(() => killGroup('SIGKILL'), 10_000).unref();
      }, COMMAND_TIMEOUT);
      child.on('error', (error) => (clearTimeout(timer), done({ error })));
      child.on('exit', (code, signal) => (clearTimeout(timer), done({ code, signal })));
    });
    closeSync(fd);
    if (timedOut) killGroup('SIGKILL');
    const why = timedOut ? `timed out after ${COMMAND_TIMEOUT / 1000}s` : r.error ? r.error.message : r.code ? `exit ${r.code}` : r.signal ? `killed by ${r.signal}` : '';
    return put(ctx, s, why ? 'fail' : 'pass', log, why ? `${why}; log ${log}` : '', 'lc-gate');
  },

  // The run is bound to the candidate by its title (the workflow's run-name holds the candidate SHA),
  // not by head_sha: a dispatched run reports the head of the branch it ran from.
  workflow(ctx, s) {
    const out = exec('gh', ['run', 'list', '--workflow', s.arg, '--limit', '50', '--json', 'displayTitle,status,conclusion,url'], { cwd: ctx.repo, timeout: GH_TIMEOUT });
    const found = JSON.parse(out.stdout).find((x) => x.displayTitle.includes(ctx.sha));
    const marker = join(ctx.dir, 'evidence', `${s.id}.dispatched`);
    if (!found || found.status !== 'completed') ctx.inflight = true;
    if (!found) {
      if (existsSync(marker) && readFileSync(marker, 'utf8').trim() === ctx.sha) return say(ctx, s, `dispatched; no run titled with ${ctx.sha.slice(0, 12)} yet (does its run-name hold inputs.candidate?)`);
      exec('gh', ['workflow', 'run', s.arg, '-f', `candidate=${ctx.sha}`], { cwd: ctx.repo, timeout: GH_TIMEOUT });
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(marker, ctx.sha);
      return say(ctx, s, `dispatched ${s.arg} for ${ctx.sha.slice(0, 12)}`);
    }
    if (found.status !== 'completed') return say(ctx, s, `${found.status}: ${found.url}`);
    return put(ctx, s, found.conclusion === 'success' ? 'pass' : 'fail', found.url, found.conclusion === 'success' ? '' : `concluded ${found.conclusion}`, 'lc-gate');
  },

  session(ctx, s) {
    const name = sessionName(ctx, s);
    const brief = join(ctx.dir, 'briefs', `${s.id}-${ctx.sha.slice(0, 12)}.md`);
    // One session per step at a time: a live one (for this candidate or an earlier one) is waited for.
    const window = windowOf(ctx.cfg, name);
    if (window) {
      const idle = idleNote(ctx, s, window);
      ctx.inflight = true;
      return say(ctx, s, `session ${name} is running; waiting for its record (lc-close ${name} to stop it)${idle && `\n    ${name} ${idle}`}`);
    }
    // A session started for this candidate that is gone (no window, no record) is started again once:
    // not while tmux does not answer, its window may still be coming (SPAWN_WAIT), or after lc-close.
    const gone = existsSync(brief);
    if (gone) {
      const again = `start it again with --rerun ${s.id}`;
      if (window === undefined) {
        ctx.inflight = true;
        return say(ctx, s, `tmux did not answer: cannot tell whether session ${name} still runs`);
      }
      const age = Date.now() - statSync(brief).mtimeMs;
      if (age < SPAWN_WAIT) {
        ctx.inflight = true;
        return say(ctx, s, `session ${name} has no window yet, started ${Math.round(age / 1000)}s ago`);
      }
      if (closedAt(ctx.cfg, name) >= statSync(brief).mtimeMs - 1000) return say(ctx, s, `session ${name} was closed (lc-close) with no record; ${again}`);
      if (existsSync(`${brief}.restarted`)) return say(ctx, s, `session ${name} ended without a record, also after one start again; ${again}`);
    }
    // A follow-up review: the step failed, or passed, at an earlier candidate this one descends from.
    const old = ctx.records[s.id];
    const before = (old?.status === 'fail' || old?.status === 'pass') && old.sha !== ctx.sha && exec('git', ['-C', ctx.repo, 'merge-base', '--is-ancestor', old.sha, ctx.sha], { ok: true }).status === 0 ? old : null;
    const earlier = before?.status === 'fail' ? before : null;
    // sessions.gate_rounds follow-up reviews of this step ended in FAIL, whatever the commit: no further
    // session, unless the lead starts one (--rerun <step> --lead --reason), which the record's history keeps.
    const roundsFile = join(ctx.dir, 'rounds.json');
    const rounds = readJson(roundsFile, {});
    const reviews = reviewRounds(rounds[s.id], old);
    const lead = ctx.lead && ctx.rerun.has(s.id) ? ctx.lead : null;
    const failed = failedFollowUps(reviews);
    if (!gone && failed >= ctx.rounds && !lead) return say(ctx, s, `${failed} follow-up review(s) ended in FAIL (sessions.gate_rounds ${ctx.rounds}): no further session. The one way on: lc-gate run ${ctx.gate} ${ctx.id} --rerun ${s.id} --lead --reason "…"`);
    if (ctx.parallel && ctx.running >= ctx.parallel) {
      ctx.inflight = true;
      return say(ctx, s, `waits: ${ctx.running} session(s) running, sessions.gate_parallel is ${ctx.parallel}`);
    }
    const findings = join(ctx.dir, 'findings', `${s.id}.md`);
    mkdirSync(dirname(findings), { recursive: true });
    mkdirSync(dirname(brief), { recursive: true });
    // Findings of an earlier candidate are kept beside, so the new session starts from an empty file; a
    // gone session's are kept apart, so the earlier ones the brief names stay.
    const kept = join(ctx.dir, 'findings', `${s.id}.before-${ctx.sha.slice(0, 12)}.md`);
    if (existsSync(findings)) renameSync(findings, gone ? join(ctx.dir, 'findings', `${s.id}.gone-${ctx.sha.slice(0, 12)}.md`) : kept);
    let scope = 'a full review of the whole diff, as deep as the review skill asks.';
    // A follow-up review reads only the change since. In a PR whose merges are all of main: its own
    // commits and the hand-resolved lines of those merges, nothing main brought in (git 2.36 for
    // --remerge-diff). Otherwise (a merge of another branch) the whole diff since.
    const own = (from) => (mergesOfMainOnly(ctx.repo, from, ctx.sha)
      ? `the PR's own change since is \`git log -p --first-parent --remerge-diff ${from}..${ctx.sha}\`: its commits and the hand-resolved lines of any merge, nothing main brought in`
      : `the change since is \`git diff ${from} ${ctx.sha}\``);
    if (earlier) {
      const was = earlier.evidence === findings ? kept : earlier.evidence;
      scope = `a review after a fix. The step failed at \`${earlier.sha.slice(0, 12)}\` with the findings in \`${was}\`; ${own(earlier.sha)}. Check that each of its P1 and P2 is resolved at the candidate and that those lines add none; raise nothing else, unless a P1 or P2 with its evidence.`;
    }
    // Commits on top of a pass: only they are reviewed.
    if (before?.status === 'pass') scope = `a review of the change since a pass. The step passed at \`${before.sha.slice(0, 12)}\`; ${own(before.sha)}. Review those lines as deep as the review skill asks; raise nothing in the rest, unless a P1 or P2 with its evidence.`;
    const at = new Date().toISOString();
    const spec = "The spec: the pull request's body.";
    const setup = ctx.cfg.conf['sessions.gate_setup'];
    const checkout = setup ? `read in the gate's worktree \`${gateWorktree(ctx, setup)}\`, set up by \`${setup}\`: run checks there, edit nothing` : 'read in your own detached worktree';
    const values = { gate: ctx.gate, id: ctx.id, step: s.id, session: name, question: s.arg, base: ctx.base, candidate: ctx.sha, checkout, evidence: join(ctx.dir, 'evidence'), findings, scope, spec };
    writeFileSync(brief, readFileSync(join(KIT, 'templates/gate-brief.md'), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => values[k]));
    // The model floor: a gate session runs on the gate's model and effort, never on the lead's; with
    // sessions.gate_flags, on those agent flags in place of sessions.agent_flags (a lean start).
    const conf = ctx.cfg.conf;
    const env = { ...process.env, LC_GATE_STEP: `${ctx.gate}/${ctx.id}/${s.id}`, LC_MODEL: s.model || conf['sessions.gate_model'] || 'opus', LC_EFFORT: s.effort || conf['sessions.gate_effort'] || 'xhigh' };
    if (conf['sessions.gate_flags']) env.LC_AGENT_FLAGS = conf['sessions.gate_flags'].replaceAll('{kit}', `'${KIT.replace(/\/$/, '').replaceAll("'", "'\\''")}'`);
    let out;
    try {
      out = exec(join(KIT, 'bin/lc-spawn'), [name, ctx.repo, brief], { cwd: ctx.repo, timeout: 60_000, env }).stdout;
    } catch (err) {
      unlinkSync(brief); // the brief marks a started session; the next run tries again
      throw err;
    }
    // Counted once started: every review after the step's first is a follow-up, whatever its commit
    // (an amend or a rebase does not reset the count); `before` decides only its scope.
    const entry = { sha: ctx.sha, followUp: Boolean(old), at, ...(lead ? { lead: lead.reason } : {}) };
    writeJson(roundsFile, { ...rounds, [s.id]: gone ? reviews : [...reviews, entry] });
    if (gone) writeFileSync(`${brief}.restarted`, `${at}\n`);
    // The lead's extra round goes into the step's record history, with its reason.
    if (lead && old) {
      const file = join(ctx.dir, 'records', `${s.id}.json`);
      writeJson(file, { ...old, history: [...(old.history ?? []), { lead: true, sha: ctx.sha, reason: lead.reason, by: process.env.LC_SESSION || 'lead', at }].slice(-30) });
    }
    ctx.running++;
    ctx.inflight = true;
    // The window as it is now, so the next run sees whether anything changed.
    const started = liveWindow(ctx.cfg, name);
    if (started) idleNote(ctx, s, started);
    const said = out.split('\n').filter((l) => l.startsWith('lc-spawn:')).map((l) => `\n    ${l}`).join('');
    const why = gone ? ` again: it was gone with no window and no record (once)` : lead ? ` past sessions.gate_rounds, by the lead: ${lead.reason}` : '';
    return say(ctx, s, `started session ${name}${why} on ${env.LC_MODEL}, effort ${env.LC_EFFORT}; brief ${brief}${said}`);
  },

  // The host's verdict on this exact commit; a check still running or not started yet is waited for.
  checks(ctx, s) {
    const r = hostChecks(ctx.cfg, ctx.sha);
    if (r.wait) ctx.inflight = true;
    return r.wait ? say(ctx, s, r.wait) : put(ctx, s, r.status, r.evidence, r.reason, 'lc-gate');
  },

};

// The newest check run of each name in ci.required_checks on commit `sha` (the host's API, every page):
// { status: pass|fail, evidence: the commit's checks URL, reason } once the verdict is in, else { wait }.
// Success, neutral and skipped pass; any other conclusion fails, even while another check runs.
export function hostChecks(cfg, sha) {
  const names = (cfg.conf['ci.required_checks'] ?? '').split(/[\s,]+/).filter(Boolean);
  if (!names.length) die('a checks step reads ci.required_checks: set the check names the default branch requires');
  const out = exec('gh', ['api', '--paginate', `repos/{owner}/{repo}/commits/${sha}/check-runs?per_page=100`, '--jq', '.check_runs[] | {name, status, conclusion, started_at, id, html_url} | @json'], { cwd: cfg.repo, timeout: GH_TIMEOUT });
  const runs = out.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const newest = new Map();
  for (const run of runs) {
    const had = newest.get(run.name);
    if (!had || String(run.started_at ?? '') > String(had.started_at ?? '') || (run.started_at === had.started_at && run.id > had.id)) newest.set(run.name, run);
  }
  const short = sha.slice(0, 12);
  const failed = names.filter((n) => newest.get(n)?.status === 'completed' && !['success', 'neutral', 'skipped'].includes(newest.get(n).conclusion));
  if (failed.length) return { status: 'fail', evidence: checksUrl(cfg, sha, runs), reason: `${failed.map((n) => `${n} ${newest.get(n).conclusion}`).join(', ')} on ${short}` };
  const missing = names.filter((n) => !newest.has(n));
  const running = names.filter((n) => newest.has(n) && newest.get(n).status !== 'completed');
  if (missing.length || running.length) {
    // Right after a push the host may not list the runs yet: a commit a remote branch holds is pushed.
    const pushed = () => exec('git', ['-C', cfg.repo, 'branch', '-r', '--contains', sha], { ok: true, timeout: FAST }).stdout.trim() !== '';
    const none = runs.length ? '' : pushed() ? `: no check run on ${short} yet; the host has not listed its runs` : `: no check run on ${short} at all; is the head pushed?`;
    return { wait: `waits for the checks on ${short}: ${[running.length && `running: ${running.join(', ')}`, missing.length && `not started: ${missing.join(', ')}`].filter(Boolean).join('; ')}${none}` };
  }
  return { status: 'pass', evidence: checksUrl(cfg, sha, runs), reason: '' };
}

// The commit's checks page: from a check run's URL (https://<host>/<owner>/<repo>/runs/<id>), else the host.
function checksUrl(cfg, sha, runs) {
  const base = runs.map((r) => String(r.html_url ?? '').match(/^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\//)?.[1]).find(Boolean)
    ?? exec('gh', ['repo', 'view', '--json', 'url', '--jq', '.url'], { cwd: cfg.repo, timeout: GH_TIMEOUT }).stdout.trim();
  return `${base}/commit/${sha}/checks`;
}

const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\s*\n\s*/g, ' ');

// --- the board's rows --------------------------------------------------------------------------

// The four most recently run gates of a repository, with one row per declared step (board/server.mjs).
export function gateRows(repo) {
  const cfg = loadConfig(repo);
  const root = gatesRoot(cfg);
  if (!existsSync(root)) return [];
  const out = [];
  for (const f of readdirSync(root, { recursive: true }).filter((f) => basename(String(f)) === 'gate.json')) {
    const dir = join(root, dirname(String(f)));
    const st = readJson(join(dir, 'gate.json'), {});
    let steps;
    try {
      steps = parseSteps(cfg.conf, st.gate);
    } catch {
      continue;
    }
    const records = readRecords(dir);
    out.push({
      gate: st.gate,
      id: st.id,
      candidate: st.candidate,
      at: Math.max(statSync(join(dir, 'gate.json')).mtimeMs, ...Object.keys(records).map((k) => Date.parse(records[k].at) || 0)),
      problems: check(steps, records, st.candidate ?? '', undefined, leadRule(cfg.conf, st.gate)).length,
      steps: steps.map((s) => {
        const r = records[s.id];
        return { id: s.id, kind: s.kind, status: !r ? 'open' : r.sha !== st.candidate ? 'stale' : r.status, carried: Boolean(r?.carried), by: r?.by ?? '', reason: r?.reason ?? '' };
      }),
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 4);
}

// --- modes -------------------------------------------------------------------------------------

// gate_pr_mode: off, observe (the default) or enforce. { key, value, mode }.
export function gateMode(cfg, key) {
  const value = cfg.conf[key] || 'observe';
  if (!['off', 'observe', 'enforce'].includes(value)) die(`${key} is "${value}"; it must be off, observe or enforce`);
  return { key, value, mode: value };
}

const FAST = 10_000; // the hook runs on every merge command: a git call that takes longer has hung
const fastGit = (repo, ...args) => exec('git', ['-C', repo, ...args], { timeout: FAST, ok: true });

// The default branch: origin/HEAD's name, else main or master.
function isMainBranch(repo, branch) {
  const origin = fastGit(repo, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD').stdout.trim();
  return origin ? branch === origin.replace(/^origin\//, '') : branch === 'main' || branch === 'master';
}

const GIT_VALUE_OPTS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);
// `git [global options] merge [options] <commit>…` as { cwd, targets }, else null; null too for
// --abort, --continue, --quit and --skip, which merge nothing new.
const MERGE_VALUE = new Set(['-m', '-F', '-s', '-X', '--message', '--file', '--strategy', '--strategy-option', '--into-name', '--cleanup']);
export function gitMerge(words, cwd) {
  if (!/(^|\/)git$/.test(words[0]?.text ?? '')) return null;
  let i = 1;
  for (; i < words.length && words[i].text.startsWith('-'); i++) {
    const t = words[i].text;
    if (t === '-C') cwd = resolve(cwd, (words[++i]?.text ?? '').replace(/^~(?=\/|$)/, homedir()));
    else if (GIT_VALUE_OPTS.has(t)) i++;
  }
  if (words[i]?.text !== 'merge') return null;
  const targets = [];
  for (i++; i < words.length; i++) {
    const t = words[i].text;
    if (['--abort', '--continue', '--quit', '--skip'].includes(t)) return null;
    if (t === '--') {
      targets.push(...words.slice(i + 1));
      break;
    }
    if (/^\d*[<>]/.test(t)) {
      if (/^\d*[<>]+&?$/.test(t)) i++; // a redirection and its file
    } else if (MERGE_VALUE.has(t)) i++;
    else if (!t.startsWith('-')) targets.push(words[i]);
  }
  return targets.length ? { cwd, targets } : null;
}

// --- the hook ----------------------------------------------------------------------------------

// The simple commands of a shell line, split at ;, &, |, ( ) and newlines, as words { text, dynamic };
// `dynamic` marks a word the shell would expand ($, `), so its value is unknown here.
export function shellCommands(line) {
  const cmds = [[]];
  let word = null;
  let quote = null;
  const add = (ch, dynamic = false) => {
    word ??= { text: '', dynamic: false };
    word.text += ch;
    word.dynamic ||= dynamic;
  };
  const end = () => {
    if (word) cmds.at(-1).push(word);
    word = null;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else add(c);
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && i + 1 < line.length) add(line[++i]);
      else add(c, c === '$' || c === '`');
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= { text: '', dynamic: false };
    } else if (c === '\\' && i + 1 < line.length) add(line[++i]);
    else if (c === ' ' || c === '\t') end();
    else if (/[;&|()\n]/.test(c)) {
      end();
      if (cmds.at(-1).length) cmds.push([]);
    } else add(c, c === '$' || c === '`');
  }
  end();
  return cmds.filter((c) => c.length);
}

// `gh [-R repo] pr merge [flags] [target]` as { target, repo }, where target is the first word that
// is not a flag or a flag's value (none: the current branch's PR, as gh does); else null.
const GH_VALUE_FLAGS = new Set(['-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email', '--match-head-commit']);
const GH_SHORT = { '-m': '--merge', '-s': '--squash', '-r': '--rebase', '-d': '--delete-branch', '-t': '--subject', '-b': '--body', '-F': '--body-file', '-A': '--author-email' };
export function ghMerge(words) {
  if (words[0]?.text !== 'gh') return null;
  const repo = [];
  const flags = new Map();
  let target = null;
  let i = 1;
  const flag = () => {
    const t = words[i].text;
    if (t === '-R' || t === '--repo') repo.push(t, words[++i]?.text ?? '');
    else if (t.startsWith('--repo=')) repo.push(t);
    else return false;
    return true;
  };
  for (; i < words.length && words[i].text.startsWith('-'); i++) flag();
  if (words[i]?.text !== 'pr' || words[i + 1]?.text !== 'merge') return null;
  for (i += 2; i < words.length; i++) {
    const t = words[i].text;
    if (t === '--') {
      target ??= words[i + 1] ?? null;
      break;
    }
    if (/^\d*[<>]/.test(t)) {
      if (/^\d*[<>]+&?$/.test(t)) i++; // a redirection and its file
    } else if (t.startsWith('-')) {
      if (flag()) continue;
      const [name, value] = t.split(/=(.*)/s);
      flags.set(GH_SHORT[name] ?? name, value ?? (GH_VALUE_FLAGS.has(t) ? words[++i]?.text ?? '' : true));
    } else target ??= words[i];
  }
  return { target, repo, flags };
}

// PreToolUse on Bash (hooks/hooks.json filters to the merge). Reads the hook's
// JSON on stdin and checks every `gh pr merge` and `git merge` in the command line, each from
// the directory a `cd` before it left. Per repository: nothing without gate_pr or with gate_pr_mode
// off; observe (the default) logs to <gates>/observe.log and tells the session what enforce would
// refuse; enforce exits 2 with the missing steps. A pull request into a branch other than the default
// branch passes untouched. Its own errors, a config error or a PR it can't identify are logged and
// told to the session, and let the command through.
function hook(_repo, _pos, _flags, stdin = readFileSync(0, 'utf8')) {
  const told = [];
  const refused = [];
  let input;
  try {
    input = JSON.parse(stdin);
  } catch (err) {
    told.push(`lc-gate hook: unreadable hook input (${err.message}); nothing was checked`);
  }
  if (['Agent', 'Task'].includes(input?.tool_name)) return spawnHook(input);
  const session = process.env.LC_SESSION || input?.session_id || '';
  let cwd = resolve(input?.cwd || process.cwd());
  const points = [];
  for (const cmd of shellCommands(String(input?.tool_input?.command ?? ''))) {
    const w = cmd.slice(cmd.findIndex((x) => !/^[A-Za-z_]\w*=/.test(x.text)));
    if (w[0]?.text === 'cd' && w[1] && !w[1].dynamic) cwd = resolve(cwd, w[1].text.replace(/^~(?=\/|$)/, homedir()));
    else if (ghMerge(w)) points.push({ point: 'merge', cwd, ...ghMerge(w) });
    else if (gitMerge(w, cwd)) for (const target of gitMerge(w, cwd).targets) points.push({ point: 'merge', cwd: gitMerge(w, cwd).cwd, local: target });
  }
  for (const p of points) {
    let log = null;
    const note = (entry) => log && appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), point: p.point, session, ...entry }) + '\n');
    try {
      const repo = exec('git', ['-C', p.cwd, 'rev-parse', '--show-toplevel'], { ok: true }).stdout.trim();
      if (!repo || !existsSync(join(repo, '.agents/project.yaml'))) continue;
      const cfg = loadConfig(repo);
      mkdirSync(gatesRoot(cfg), { recursive: true });
      log = join(gatesRoot(cfg), 'observe.log');
      const active = (name) => {
        const { mode } = gateMode(cfg, GATES[name].mode);
        const steps = mode === 'off' ? [] : parseSteps(cfg.conf, name);
        return steps.length ? { name, mode, steps } : null;
      };
      let gate = active('pr');
      let branch;
      let head;
      let into;
      let number;
      if (p.local) {
        if (!gate) continue;
        // git merge: checked only into the default branch, for a branch of this repository.
        const into = fastGit(p.cwd, 'symbolic-ref', '-q', '--short', 'HEAD').stdout.trim();
        if (!into || !isMainBranch(repo, into)) continue;
        if (p.local.dynamic) die(`can't tell which branch \`git merge ${p.local.text}\` merges: the shell expands it`);
        const t = p.local.text;
        const local = fastGit(repo, 'rev-parse', '--verify', '-q', `refs/heads/${t}`).status === 0;
        const remote = !local && fastGit(repo, 'rev-parse', '--verify', '-q', `refs/remotes/${t}`).status === 0;
        if (!local && !remote) die(`can't tell which branch \`git merge ${t}\` merges: no local or remote branch of that name`);
        branch = local ? t : t.replace(/^[^/]+\//, '');
        if (branch === into) continue; // the default branch's own remote copy
        head = git(repo, 'rev-parse', `${local ? 'refs/heads' : 'refs/remotes'}/${t}^{commit}`);
      } else {
        if (p.target?.dynamic) die(`can't tell which PR \`gh pr merge ${p.target.text}\` merges: the shell expands it`);
        if (!gate && !('gate_ready' in cfg.conf)) continue;
        const view = exec('gh', ['pr', 'view', ...(p.target ? [p.target.text] : []), ...p.repo, '--json', 'headRefName,headRefOid,baseRefName,number'], { cwd: p.cwd, timeout: GH_TIMEOUT });
        ({ headRefName: branch, headRefOid: head, baseRefName: into, number } = JSON.parse(view.stdout));
        if (into && !isMainBranch(repo, into)) gate = active('ready');
        if (!gate) continue;
        // The PR's head and main as the remote has them (an update-branch happens on the remote).
        fetchOrigin(repo);
      }
      const id = branchId(branch);
      const { mode } = gate;
      const missing = check(gate.steps, readRecords(gateDir(cfg, gate.name, id)), head, GATES[gate.name].current(repo, head, { conf: cfg.conf, baseBranch: into }), leadRule(cfg.conf, gate.name));
      if (gate.name === 'ready') missing.push(...flagProblems(cfg, p.flags, head));
      if (!missing.length) continue;
      const what = gate.name === 'pr'
        ? `the PR gate for ${branch} at ${head.slice(0, 12)} does not hold:\n  ${missing.join('\n  ')}\nRun lc-gate run pr ${id} until it holds, then lc-gate merge pr ${id}.`
        : `the ready gate for ${branch} into ${into} at ${head.slice(0, 12)} does not hold:\n  ${missing.join('\n  ')}\nRun lc-gate run ready ${id} until it holds, then merge with exactly: ${mergeCommand(cfg, String(number ?? p.target?.text ?? branch), head)}`;
      note({ mode, ...(gate.name === 'pr' ? {} : { gate: gate.name }), branch, head, missing, ...(mode === 'enforce' ? { refused: true } : {}) });
      if (mode === 'enforce') refused.push(what);
      else told.push(`lc-gate (observe mode): this ${p.point} went ahead, but enforce mode would have refused it: ${what}`);
    } catch (err) {
      try {
        note({ error: err.message });
      } catch {
        // nowhere to log
      }
      told.push(`lc-gate hook could not check this ${p.point}, so it goes ahead unchecked: ${err.message}`);
    }
  }
  if (refused.length) {
    process.stderr.write(`lc-gate: ${[...refused, ...told].join('\n')}\n`);
    return 2;
  }
  if (told.length) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: told.join('\n') } }));
  return 0;
}

function flagProblems(cfg, have, head) {
  const tpl = cfg.conf['merge.pr'];
  if (!tpl) return [];
  const want = ghMerge(shellCommands(tpl)[0] ?? []);
  if (!want) die(`merge.pr is "${tpl}": a gh pr merge command, with {pr} and {sha}`);
  const names = [...new Set([...want.flags.keys(), ...have.keys()])];
  const off = names.filter((n) => want.flags.has(n) !== have.has(n)).map((n) => (have.has(n) ? `${n} is not in merge.pr` : `${n} is missing`));
  if (want.flags.get('--match-head-commit') === '{sha}' && have.has('--match-head-commit') && have.get('--match-head-commit') !== head) off.push(`--match-head-commit is not the PR's head ${head}`);
  return off.length ? [`flags: ${off.join('; ')} (merge.pr: ${tpl})`] : [];
}

function spawnHook(input) {
  const cwd = resolve(input.cwd || process.cwd());
  let repo = '';
  try {
    repo = exec('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { ok: true, timeout: FAST }).stdout.trim();
  } catch {
    repo = '';
  }
  if (!repo || !existsSync(join(repo, '.agents/project.yaml'))) return 0;
  const first = String(input.tool_input?.prompt ?? '').split('\n')[0];
  const dir = first.match(/^Read (.+)\/worker\.md before anything else\.$/)?.[1];
  if (dir && existsSync(resolve(cwd, dir, 'worker.md'))) return 0;
  const why = dir ? `${resolve(cwd, dir, 'worker.md')} does not exist` : `its prompt starts "${first.slice(0, 80)}"`;
  process.stderr.write(`lc-gate: not started: ${why}. An agent started in a repository with .agents/project.yaml gets the operator's rules from its first line, exactly:\nRead ${join(KIT, 'skills/adlc-mode')}/worker.md before anything else.\n`);
  return 2;
}

// --- merge -------------------------------------------------------------------------------------

function fetchOrigin(repo) {
  if (exec('git', ['-C', repo, 'remote', 'get-url', 'origin'], { ok: true }).status === 0) exec('git', ['-C', repo, 'fetch', '-q', 'origin'], { timeout: GH_TIMEOUT });
}

// The Verified-By trailer: each step's status (a step with no record: missing).
const trailer = (gate, id, sha, steps, records) =>
  `Verified-By: lc-gate ${gate} ${id} ${sha} ${steps.map((s) => `${s.id}=${records[s.id] ? `${records[s.id].status}${records[s.id].carried ? '(carried)' : ''}` : 'missing'}`).join(' ')}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// `lc-gate merge pr [branch]`: the one way a PR merges, one at a time (<gates>/merge.lock, with its
// holder and time; a held lock is refused). A branch behind its base is updated on the host first (a
// conflict stops it: main is merged in by hand, and the gate reviews the resolved lines).
// Then the gate's checks step is read on the head until the host's verdict is in (LC_GATE_MERGE_WAIT
// seconds, 1800; every LC_GATE_MERGE_POLL, 15), every record must hold there as the merge hook checks
// it, and gh merges exactly that head with the Verified-By trailer: never --admin, --auto, or a branch
// deleted. gate_pr_mode off or observe: as the hook in that mode.
async function merge(repo, [gate, branchArg]) {
  if (gate !== 'pr') die('usage: lc-gate merge pr [branch]');
  const cfg = loadConfig(repo);
  const steps = parseSteps(cfg.conf, 'pr');
  if (!steps.length) die(`no gate_pr: block in ${join(cfg.repo, '.agents/project.yaml')}`);
  const { mode } = gateMode(cfg, 'gate_pr_mode');
  const branch = branchArg ?? git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  const lock = join(gatesRoot(cfg), 'merge.lock');
  mkdirSync(dirname(lock), { recursive: true });
  const mine = JSON.stringify({ holder: process.env.LC_SESSION || 'lead', branch, pid: process.pid, at: new Date().toISOString() }) + '\n';
  try {
    writeFileSync(lock, mine, { flag: 'wx' });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    let h = {};
    try {
      h = readJson(lock, {});
    } catch {
      // an unreadable lock is still held
    }
    let gone = false;
    try {
      if (Number.isInteger(h.pid)) process.kill(h.pid, 0);
    } catch (e) {
      gone = e.code === 'ESRCH';
    }
    const held = `${h.holder ?? 'an unknown holder'} (merging ${h.branch ?? '?'} since ${h.at ?? '?'}, pid ${h.pid ?? '?'})`;
    if (!gone) die(`one merge at a time: ${lock} is held by ${held}; wait for it, or remove the file once that merge is gone`);
    // Its process is gone: take the lock over, and make sure no other taker won it meanwhile.
    writeFileSync(`${lock}.${process.pid}.tmp`, mine);
    renameSync(`${lock}.${process.pid}.tmp`, lock);
    if (readJson(lock, {}).pid !== process.pid) die(`one merge at a time: another merge took over ${lock} just now`);
    console.log(`took over ${lock} from ${held}: that process is gone`);
  }
  // A signal skips `finally`: drop the lock on the way out.
  const drop = () => readJson(lock, {}).pid === process.pid && rmSync(lock, { force: true });
  const onSignal = (signal, code) => () => {
    try {
      drop();
    } finally {
      process.exit(code);
    }
  };
  const handlers = [['SIGINT', onSignal('SIGINT', 130)], ['SIGTERM', onSignal('SIGTERM', 143)]];
  for (const [s, fn] of handlers) process.once(s, fn);
  try {
    return await mergeLocked(repo, cfg, steps, mode, branch);
  } finally {
    for (const [s, fn] of handlers) process.removeListener(s, fn);
    drop();
  }
}

async function mergeLocked(repo, cfg, steps, mode, branch) {
  const view = () => JSON.parse(exec('gh', ['pr', 'view', branch, '--json', 'number,headRefOid,headRefName,baseRefName,mergeStateStatus'], { cwd: repo, timeout: GH_TIMEOUT }).stdout);
  let pr = view();
  const id = branchId(pr.headRefName);
  const byHand = `Merge ${pr.baseRefName} into ${pr.headRefName} by hand (git merge, never a rebase) and pushes; the gate then reviews the hand-resolved lines (lc-gate run pr ${id}). Then lc-gate merge pr ${id} again.`;
  fetchOrigin(repo);
  if (pr.mergeStateStatus === 'DIRTY') die(`${pr.headRefName} conflicts with ${pr.baseRefName}; nothing merged. ${byHand}`);
  // Behind: as the host says, or as origin's copy of the base shows (the host says BEHIND only when
  // its protection asks for an up-to-date branch).
  const base = `refs/remotes/origin/${pr.baseRefName}`;
  const known = exec('git', ['-C', repo, 'rev-parse', '--verify', '-q', base], { ok: true }).status === 0 && exec('git', ['-C', repo, 'cat-file', '-e', `${pr.headRefOid}^{commit}`], { ok: true }).status === 0;
  if (pr.mergeStateStatus === 'BEHIND' || (known && exec('git', ['-C', repo, 'merge-base', '--is-ancestor', base, pr.headRefOid], { ok: true }).status === 1)) {
    const u = exec('gh', ['pr', 'update-branch', String(pr.number)], { cwd: repo, timeout: GH_TIMEOUT, ok: true });
    if (u.status) die(`GitHub would not update ${pr.headRefName} from ${pr.baseRefName} (${u.stderr.trim().split('\n').at(-1) ?? ''}); nothing merged. ${byHand}`);
    const was = pr.headRefOid;
    for (let i = 0; i < 10 && pr.headRefOid === was; i++) {
      if (i) await sleep(3000);
      pr = view();
    }
    if (pr.headRefOid === was) die(`updated ${pr.headRefName}, but the host still shows head ${was.slice(0, 12)}; run lc-gate merge pr ${id} again`);
    console.log(`updated ${pr.headRefName} from ${pr.baseRefName}: head ${pr.headRefOid.slice(0, 12)}`);
    fetchOrigin(repo);
  }
  const head = pr.headRefOid;
  const dir = gateDir(cfg, 'pr', id);
  // The records were judged against the base branch the last walk saw; a PR retargeted since needs a walk.
  const judged = readJson(join(dir, 'gate.json'), {}).baseBranch;
  if (judged && judged !== pr.baseRefName && !(isMainBranch(repo, judged) && isMainBranch(repo, pr.baseRefName))) die(`the gate of ${pr.headRefName} was judged against ${judged}, but the PR's base is now ${pr.baseRefName}; nothing merged. Run lc-gate run pr ${id} again, then lc-gate merge pr ${id}`);
  // The checks step at this head: the host's verdict, waited for, is its record.
  const cs = steps.find((s) => s.kind === 'checks');
  if (cs) {
    const wait = Number(process.env.LC_GATE_MERGE_WAIT || 1800);
    const until = Date.now() + wait * 1000;
    let r = hostChecks(cfg, head);
    while (r.wait && Date.now() < until) {
      await sleep(Math.min(Number(process.env.LC_GATE_MERGE_POLL || 15) * 1000, until - Date.now()));
      r = hostChecks(cfg, head);
    }
    if (r.wait) die(`${cs.id} ${r.wait}, still after ${wait}s (LC_GATE_MERGE_WAIT); nothing merged`);
    writeJson(join(dir, 'records', `${cs.id}.json`), { step: cs.id, status: r.status, sha: head, evidence: r.evidence, by: 'lc-gate', at: new Date().toISOString(), reason: r.reason });
    if (r.status === 'fail') die(`${cs.id}: FAIL (${r.reason}); nothing merged. ${r.evidence}`);
    console.log(`${cs.id}: PASS at ${head.slice(0, 12)}`);
  }
  const records = readRecords(dir);
  if (mode !== 'off') {
    const missing = check(steps, records, head, prCurrent(repo, head, { conf: cfg.conf }));
    if (missing.length) {
      const what = `the PR gate for ${pr.headRefName} at ${head.slice(0, 12)} does not hold:\n  ${missing.join('\n  ')}`;
      const log = join(gatesRoot(cfg), 'observe.log');
      appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), point: 'merge', session: process.env.LC_SESSION || '', mode, branch: pr.headRefName, head, missing, ...(mode === 'enforce' ? { refused: true } : {}) }) + '\n');
      if (mode === 'enforce') die(`${what}\nRun lc-gate run pr ${id} until it holds; nothing merged`);
      console.log(`lc-gate (observe mode): this merge goes ahead, but enforce mode would refuse it: ${what}`);
    }
  }
  const body = trailer('pr', id, head, steps, records);
  exec('gh', ['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', head, '--body', body], { cwd: repo, timeout: GH_TIMEOUT });
  console.log(`merged #${pr.number} (${pr.headRefName}) at ${head}\n${body}`);
  return 0;
}

// `lc-gate tally pr [--since <date>] [--md]`: what each question of the gate's session steps
// caught, over every findings file under the gates root (the current ones and those kept beside them):
// per question, the reviews, how often it applied, and its P1, P2 and P3 rows, read from the verdict
// column as `record` reads it (an older must-fix is P2, comment P3). A row is matched by its Q number.
export function tally(repo, [gate], flags) {
  if (gate !== 'pr') die('usage: lc-gate tally pr [--since <date>] [--md]');
  const cfg = loadConfig(repo);
  const steps = parseSteps(cfg.conf, gate).filter((s) => s.kind === 'session');
  if (!steps.length) die(`gate_${gate} has no session step`);
  const since = flags.since ? Date.parse(flags.since) : 0;
  if (Number.isNaN(since)) die(`--since ${flags.since}: not a date`);
  const root = join(gatesRoot(cfg), gate);
  const files = existsSync(root) ? readdirSync(root, { recursive: true }).map(String).filter((f) => basename(dirname(f)) === 'findings' && f.endsWith('.md') && statSync(join(root, f)).mtimeMs >= since) : [];
  const rows = [];
  for (const s of steps) {
    const path = resolve(cfg.repo, s.arg);
    const shown = existsSync(path) ? null : exec('git', ['-C', cfg.repo, 'show', `HEAD:${s.arg}`], { ok: true });
    if (shown?.status) {
      console.error(`lc-gate: ${s.id}: question file ${s.arg} not found; skipped`);
      continue;
    }
    const qs = questions(shown ? shown.stdout : readFileSync(path, 'utf8'));
    const mine = files.filter((f) => basename(f).split('.')[0] === s.id && !basename(f).includes('.gone-'));
    const counts = qs.map((q, i) => ({ step: s.id, q: `Q${i + 1}`, question: q, reviews: mine.length, applied: 0, p1: 0, p2: 0, p3: 0 }));
    for (const f of mine) {
      const answers = answerRows(readFileSync(join(root, f), 'utf8'));
      for (const c of counts) {
        const row = answers.get(Number(c.q.slice(1)));
        if (!row) continue;
        if (/^yes\b/i.test(row[2] ?? '')) c.applied++;
        const v = row[4] ?? '';
        if (/^p1\b/i.test(v)) c.p1++;
        else if (/^(p2|must-fix)\b/i.test(v)) c.p2++;
        else if (/^(p3|comment)\b/i.test(v)) c.p3++;
      }
    }
    rows.push(...counts);
  }
  const head = ['step', 'Q', 'reviews', 'applied', 'P1', 'P2', 'P3', 'question'];
  const line = (r) => [r.step, r.q, r.reviews, r.applied, r.p1, r.p2, r.p3, r.question.replace(/\*\*/g, '')].map(String);
  if (flags.md) {
    console.log(`| ${head.join(' | ')} |\n|${head.map(() => ' --- ').join('|')}|`);
    for (const r of rows) console.log(`| ${line(r).map(cell).join(' | ')} |`);
  } else {
    const all = [head, ...rows.map(line)];
    const width = head.map((_, i) => Math.max(...all.map((r) => (i < head.length - 1 ? r[i].length : 0))));
    for (const r of all) console.log(r.map((c, i) => (i < r.length - 1 ? c.padEnd(width[i]) : c.slice(0, 100))).join('  '));
  }
  console.log(`${files.length} findings file(s) under ${root}${flags.since ? ` since ${flags.since}` : ''}`);
  return 0;
}

// `lc-gate questions <file>`: the rows a session's findings file answers.
function listQuestions(file, cwd) {
  if (!file) die('usage: lc-gate questions <question file>');
  const qs = questions(readFileSync(resolve(cwd, file), 'utf8'));
  if (!qs.length) die(`${file} has no numbered or bulleted item`);
  qs.forEach((q, i) => console.log(`Q${i + 1} ${q}`));
}

// --- main --------------------------------------------------------------------------------------

const BOOLEAN = new Set(['carry', 'trailer', 'strict', 'md', 'yes', 'lead', 'wait', 'owner']);
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) pos.push(a);
    else if (BOOLEAN.has(a.slice(2))) flags[a.slice(2)] = true;
    else if (argv[i + 1] === undefined) die(`${a} needs a value`);
    else flags[a.slice(2)] = argv[++i];
  }
  return { pos, flags };
}

export async function main(argv, cwd = process.cwd()) {
  const [cmd, ...rest] = argv;
  const repo = exec('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { ok: true }).stdout.trim() || cwd;
  const { pos, flags } = parseArgs(rest);
  const commands = { run, record, status, hook, merge, enforcement, protect, tally, questions: (r, p) => listQuestions(p[0], cwd), check: checkGate };
  if (!commands[cmd]) die(`usage: lc-gate run|record|status|check|merge|questions|tally|hook|enforcement|protect …; see the top of gate/gate.mjs`);
  return (await commands[cmd](repo, pos, flags)) ?? 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof GateError)) throw err;
    console.error(`lc-gate: ${err.message}`);
    process.exitCode = 1;
  }
}

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../board/config.mjs';
import { RECEIPT } from '../kickoff/kickoff.mjs';
import { KIT, gateDir, globRe, hostChecks, parseSteps, readRecords, writeJson } from './gate.mjs';
import { sectionProblem, shapes } from '../templates/ci/pr-body-check.mjs';

class Refusal extends Error {}
const refuse = (msg) => { throw new Refusal(msg); };

function sh(cmd, args, cwd, env = process.env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim(), missing: r.error?.code === 'ENOENT', status: r.status };
}

const RESULT = /\b(?:passed|clean|no findings|findings fixed)\b|\b\d+\s+(?:[\w-]+\s+){0,3}(?:deleted|removed)\b|\b(?:deleted|removed)\s+\d+\b/i;

export function receiptProblems(text) {
  const sections = new Map();
  let cur = null;
  for (const line of text.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      cur = h[1].toLowerCase();
      if (!sections.has(cur)) sections.set(cur, []);
    } else if (/^#\s/.test(line)) cur = null;
    else if (cur) sections.get(cur).push(line);
  }
  const missing = RECEIPT.filter((s) => !sections.has(s.name.toLowerCase())).map((s) => s.name);
  const problems = missing.length ? [`missing sections: ${missing.join(', ')}`] : [];
  for (const s of RECEIPT) {
    const body = sections.get(s.name.toLowerCase())?.join('\n').trim();
    if (body === undefined) continue;
    if (!body) {
      problems.push(`## ${s.name} is empty`);
      continue;
    }
    const na = /^n\/a\b/i.test(body);
    if (na && !s.na) problems.push(`## ${s.name} reads n/a: name the pass you ran and its result`);
    else if (na && !/^n\/a:\s*\S/i.test(body)) problems.push(`## ${s.name}: "n/a: <reason>", with the reason`);
    if (s.pass && !na) {
      const placeholder = body.match(/\bTODO\b|\bTBD\b|\bto do\b|\bpending\b/i);
      if (placeholder) problems.push(`## ${s.name}: ${placeholder[0]} is not a result; run the pass and name its result`);
      else if (!new RegExp(s.name.replace('-', '[- ]?'), 'i').test(body) || !RESULT.test(body)) problems.push(`## ${s.name} names no pass and result: say "${s.name.toLowerCase()} over the diff: " and passed, clean, no findings, findings fixed, or N deleted or removed`);
    }
    if (s.paths) {
      const paths = [...body.matchAll(/(?:^|[\s`(])(\/[^\s`:)]+)/gm)].map((m) => m[1]);
      if (!paths.length) problems.push(`## ${s.name} lists no absolute path of a leaf you read`);
      for (const p of paths) if (!existsSync(p)) problems.push(`## ${s.name}: ${p} does not exist`);
    }
  }
  return problems;
}

const kickoffLine = (handoff, session, label) => {
  const file = join(handoff, 'kickoffs', `${session}.md`);
  return existsSync(file) ? readFileSync(file, 'utf8').match(new RegExp(`^- ${label}: \`([^\`]+)\``, 'm'))?.[1] ?? null : null;
};

const CRITERION = /(?<![\w.-])[A-Za-z0-9_.-]+-AC\d+\b/g;
const sectionBody = (text, heading) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading}`.toLowerCase());
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
};

export function claimedCriteria(prBody, plan) {
  const text = `${sectionBody(prBody ?? '', 'Verification')}\n${plan ? sectionBody(readFileSync(plan.file, 'utf8'), plan.id) : ''}`;
  return [...new Set(text.match(CRITERION) ?? [])];
}

function criteriaProblems(top, conf, ids) {
  if (!ids.length) return [];
  const folder = conf['docs.verification'];
  if (!folder) return [`the PR claims ${ids.join(', ')}, and docs.verification (the flow scripts' folder) is unset in .agents/project.yaml`];
  const dir = mkdtempSync(join(tmpdir(), 'lc-ready-criteria-'));
  const claimed = join(dir, 'claimed.md');
  writeFileSync(claimed, ids.map((id) => `| ${id} |\n`).join(''));
  const r = sh(join(KIT, 'bin/lc-criteria'), [claimed, join(top, folder)], top);
  rmSync(dir, { recursive: true, force: true });
  if (r.ok) return [];
  const none = [...r.out.matchAll(/^no flow script names (\S+)$/gm)].map((m) => m[1]);
  return [none.length ? `the PR claims ${none.join(', ')} (its Verification section or plan section), and no flow script under ${folder} names ${none.length > 1 ? 'them' : 'it'} (lc-criteria): add the script, or drop the claim` : `lc-criteria failed: ${r.err || r.out}`];
}

const pause = (s) => spawnSync('sleep', [String(s)]);

function updateBehind(top, cfg) {
  const stage = cfg.conf['stage.branch'];
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], top).out;
  const head = sh('git', ['rev-parse', 'HEAD'], top).out;
  if (!branch || branch === 'HEAD' || sh('git', ['status', '--porcelain'], top).out) return;
  if (!sh('git', ['fetch', '-q', 'origin', branch, stage], top).ok) return;
  if (sh('git', ['rev-parse', `refs/remotes/origin/${branch}`], top).out !== head) return;
  if (sh('git', ['merge-base', '--is-ancestor', `refs/remotes/origin/${stage}`, head], top).status !== 1) return;
  const view = sh('gh', ['pr', 'view', '--json', 'number,state'], top);
  let pr = null;
  try {
    pr = view.ok ? JSON.parse(view.out) : null;
  } catch {
    pr = null;
  }
  if (!pr?.number || pr.state !== 'OPEN') return;
  const byHand = `merge it by hand (git merge origin/${stage}, never a rebase), push, and run lc-ready again; nothing was run or told`;
  console.log(`${branch} is behind ${stage}: gh pr update-branch ${pr.number} merges it in (never a rebase)`);
  const u = sh('gh', ['pr', 'update-branch', String(pr.number)], top);
  if (!u.ok) refuse(`lc-ready: GitHub would not merge ${stage} into ${branch} (${u.err || u.out || `exit ${u.status}`}); ${byHand}`);
  let now = head;
  for (let i = 0; i < 20 && now === head; i++) {
    if (i) pause(Number(process.env.LC_READY_POLL ?? 3));
    sh('git', ['fetch', '-q', 'origin', branch], top);
    now = sh('git', ['rev-parse', `refs/remotes/origin/${branch}`], top).out;
  }
  if (now === head) refuse(`lc-ready: updated ${branch} on the host, but origin/${branch} is still ${head.slice(0, 12)}; run lc-ready again`);
  if (!sh('git', ['merge', '--ff-only', '-q', `refs/remotes/origin/${branch}`], top).ok) refuse(`lc-ready: origin/${branch} ${now.slice(0, 12)} does not fast-forward ${branch}; ${byHand}`);
  console.log(`updated ${branch} from ${stage}: head ${now.slice(0, 12)}; lane records carry across a merge of ${stage} alone`);
  if (!cfg.conf['ci.required_checks']) return;
  const until = Date.now() + Number(process.env.LC_READY_CHECKS_WAIT ?? 1800) * 1000;
  let r = hostChecks(cfg, now);
  while (r.wait && Date.now() < until) {
    pause(Number(process.env.LC_READY_POLL ?? 15));
    r = hostChecks(cfg, now);
  }
  if (r.wait) refuse(`lc-ready: ${r.wait}, still after LC_READY_CHECKS_WAIT; run lc-ready again once they finish; nothing was told`);
  if (r.status === 'fail') refuse(`lc-ready: the checks failed at ${now.slice(0, 12)} after the update (${r.reason}) ${r.evidence}; nothing was told`);
  console.log(`checks passed at ${now.slice(0, 12)}`);
}

function prBodyProblems(top, conf, stage, head, body) {
  const heading = conf['pr_body.heading'];
  const [file, anchor] = (conf['pr_body.shapes'] ?? '').split('#');
  if (!heading || !file || !anchor) return [];
  const diff = sh('git', ['diff', '--name-only', `refs/remotes/origin/${stage}...${head}`], top);
  let touched = diff.ok ? diff.out.split('\n').filter(Boolean) : [];
  const key = conf['pr_body.if'];
  if (key) {
    const globs = (conf[`paths.${key}`] ?? '').split(/[\s,]+/).filter(Boolean).map(globRe);
    if (!globs.length) return [];
    touched = touched.filter((f) => globs.some((re) => re.test(f)));
    if (!touched.length) return [];
  }
  const baseFile = sh('git', ['show', `refs/remotes/origin/${stage}:${file}`], top);
  const headFile = baseFile.ok ? baseFile : sh('git', ['show', `${head}:${file}`], top);
  const accepted = shapes(headFile.ok ? headFile.out : '', anchor);
  if (!accepted.length) return [];
  const problem = sectionProblem(body ?? '', heading, accepted);
  if (!problem) return [];
  const sample = `${touched.slice(0, 5).join(', ')}${touched.length > 5 ? ', …' : ''}`;
  return [`PR body: ${problem} (diff touches ${sample}; accepted lines in ${file}#${anchor}: ${accepted.join(' | ')})`];
}

function preconditions(top, conf, handoff, session) {
  const stage = conf['stage.branch'];
  const branch = sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], top).out;
  const head = sh('git', ['rev-parse', 'HEAD'], top).out;
  if (!branch || branch === 'HEAD') refuse('lc-ready: HEAD is detached: check out the PR branch');
  const problems = [];
  if (sh('git', ['status', '--porcelain'], top).out) problems.push('the tree is not clean: commit or remove every change first');
  if (!sh('git', ['fetch', '-q', 'origin', branch], top).ok) problems.push(`origin has no branch ${branch}: push first (git push -u origin ${branch})`);
  else {
    const pushed = sh('git', ['rev-parse', `refs/remotes/origin/${branch}`], top).out;
    if (pushed !== head) problems.push(`origin/${branch} is ${pushed.slice(0, 12)}, HEAD is ${head.slice(0, 12)}: push first`);
  }
  if (!sh('git', ['fetch', '-q', 'origin', stage], top).ok) problems.push(`origin has no stage branch ${stage}`);
  const view = sh('gh', ['pr', 'view', '--json', 'number,isDraft,state,baseRefName,headRefOid,body'], top);
  let pr = null;
  try {
    pr = view.ok ? JSON.parse(view.out) : null;
  } catch {
    pr = null;
  }
  if (!pr?.number) problems.push(`no pull request for ${branch}: open one, ready for review, with gh pr create --base ${stage}`);
  else {
    if (pr.state !== 'OPEN') problems.push(`PR #${pr.number} is ${pr.state}, not open`);
    if (pr.isDraft) problems.push(`PR #${pr.number} is a draft: gh pr ready ${pr.number}`);
    if (pr.baseRefName !== stage) problems.push(`PR #${pr.number} goes into ${pr.baseRefName}, not the stage branch ${stage}: gh pr edit ${pr.number} --base ${stage}`);
    if (pr.headRefOid !== head) problems.push(`PR #${pr.number}'s head is ${String(pr.headRefOid).slice(0, 12)}, HEAD is ${head.slice(0, 12)}`);
    problems.push(...prBodyProblems(top, conf, stage, head, pr.body));
  }
  const pointer = kickoffLine(handoff, session, 'Plan section');
  const hash = pointer?.lastIndexOf('#') ?? -1;
  const plan = hash > 0 && existsSync(pointer.slice(0, hash)) ? { file: pointer.slice(0, hash), id: pointer.slice(hash + 1) } : null;
  problems.push(...criteriaProblems(top, conf, claimedCriteria(pr?.body, plan)));
  const design = join(handoff, 'designs', `${session}.md`);
  if (!existsSync(design)) problems.push(`no design receipt ${design}`);
  else for (const p of receiptProblems(readFileSync(design, 'utf8'))) problems.push(`design receipt ${design}: ${p}`);
  if (problems.length) refuse(`lc-ready: not ready, nothing was run or told:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  return { branch, head, pr };
}

export function ready(cwd = process.cwd()) {
  const session = process.env.LC_SESSION;
  if (!session) refuse("lc-ready: LC_SESSION is unset: run it in the PR owner's session, which it names");
  const top = sh('git', ['rev-parse', '--show-toplevel'], cwd).out || refuse('lc-ready: not in a git repository');
  const cfg = loadConfig(top);
  if (!cfg.conf['stage.branch']) refuse(`lc-ready: no stage.branch in ${top}/.agents/project.yaml`);
  if (!cfg.handoffDir) refuse(`lc-ready: no handoff_dir in ${top}/.agents/project.yaml`);
  const handoff = isAbsolute(cfg.handoffDir) ? cfg.handoffDir : join(top, cfg.handoffDir);
  updateBehind(top, cfg);
  const { branch, head, pr } = preconditions(top, cfg.conf, handoff, session);
  const sha12 = head.slice(0, 12);
  const dir = gateDir({ ...cfg, handoffDir: handoff }, 'ready', branch);
  const log = join(dir, 'lc-ready.log');
  const walk = sh('node', [join(KIT, 'gate/gate.mjs'), 'run', 'ready', branch, '--candidate', head, '--owner'], top);
  mkdirSync(dir, { recursive: true });
  writeFileSync(log, `${walk.out}\n${walk.err}\n`);
  if (walk.out) console.log(walk.out);
  if (!walk.ok) refuse(`lc-ready: the ready gate did not run: ${walk.err}\nlog: ${log}; nobody was told`);
  const records = readRecords(dir);
  const commands = parseSteps(cfg.conf, 'ready').filter((s) => s.kind === 'command');
  const at = (s) => (records[s.id]?.sha === head ? records[s.id] : null);
  const failed = commands.filter((s) => at(s)?.status === 'fail');
  if (failed.length) refuse(`lc-ready: ${failed.map((s) => `${s.id} FAIL (${at(s).evidence || 'no evidence'})`).join(', ')} at ${sha12}\nlog: ${log}; nobody was told`);
  const open = commands.filter((s) => !at(s));
  if (open.length) refuse(`lc-ready: ${open.map((s) => s.id).join(', ')} not recorded at ${sha12}\nlog: ${log}; nobody was told`);
  const marker = join(dir, 'code-ready', `${head}.json`);
  const done = existsSync(marker) ? JSON.parse(readFileSync(marker, 'utf8')).done : [];
  const line = `${session}: code-ready PR #${pr.number} at ${sha12}; ready gate started`;
  const notes = [
    ['tell', 'lc-tell', ['lead', line]],
    ['log', 'lc-log', [line]],
    ['board', 'lc-board', ['session', session, `code-ready #${pr.number} ${sha12}`]],
  ];
  const env = { ...process.env, PATH: `${process.env.PATH}:${join(KIT, 'bin')}` };
  const now = [...done];
  for (const [key, cmd, args] of notes) {
    if (done.includes(key)) continue;
    const r = sh(cmd, args, top, env);
    if (r.missing) console.log(`${cmd} is missing`);
    else if (!r.ok) {
      console.log(`${cmd} ${args[0]} failed, the next lc-ready tries again: ${r.err || r.out || `exit ${r.status}`}`);
      continue;
    }
    now.push(key);
  }
  writeJson(marker, { head, done: now });
  console.log(done.length === notes.length ? `code-ready at ${sha12} was already told; the gate walked again` : `code-ready PR #${pr.number} at ${sha12}: ${now.filter((k) => !done.includes(k)).join(', ') || 'nothing'} done (wait for verdict via lc-tell; do not poll lc-gate status)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    ready();
  } catch (e) {
    console.error(e instanceof Refusal ? e.message : `lc-ready: ${e.stack || e.message}`);
    process.exit(1);
  }
}

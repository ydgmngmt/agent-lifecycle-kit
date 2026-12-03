import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../board/config.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const STAMP = /^<!-- lc-kickoff sha256:([0-9a-f]{64}) -->$/;
const RIGOR = 'rigor: critical';

export const RECEIPT = [
  { name: 'Architect output' },
  { name: 'Owner module' },
  { name: 'Rejected alternatives' },
  { name: 'Principle leaves read', paths: true },
  { name: 'Statechart', na: true },
  { name: 'Screen properties', na: true },
  { name: 'Deslop', pass: true },
  { name: 'No-comments', pass: true },
];

const names = (list) => list.map((s) => s.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
export const receiptRule = () =>
  `the \`##\` sections ${RECEIPT.map((s) => s.name).join(', ')}, each non-empty. ${names(RECEIPT.filter((s) => s.na))} may read "n/a: <reason>"; ${names(RECEIPT.filter((s) => s.pass))} each name the pass you ran and its result; every absolute path under ${names(RECEIPT.filter((s) => s.paths))} exists`;

class Refusal extends Error {}
const refuse = (msg) => { throw new Refusal(msg); };
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export function stamp(body) {
  return `${body}<!-- lc-kickoff sha256:${sha(body)} -->\n`;
}

export function stamped(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const m = lines.at(-1).match(STAMP);
  return Boolean(m) && m[1] === sha(lines.slice(0, -1).map((l) => `${l}\n`).join(''));
}

export function planSection(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trimEnd() === `## ${id}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,2} /.test(l));
  const body = end < 0 ? rest : rest.slice(0, end);
  const title = body.find((l) => l.trim())?.trim() || id;
  return { title, critical: body.some((l) => l.trim() === RIGOR) };
}

function parseArgs(argv) {
  const [name, pointer, ...rest] = argv;
  const usage = 'usage: lc-kickoff <name> <plan file>#<section id> [--worktree <dir>] [--branch <b>] [--lane <n>]';
  if (!name || !pointer) refuse(usage);
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = { '--worktree': 'worktree', '--branch': 'branch', '--lane': 'lane' }[rest[i]];
    if (!key || rest[i + 1] === undefined) refuse(usage);
    opts[key] = rest[i + 1];
  }
  if (!/^[\w.-]+$/.test(name)) refuse(`lc-kickoff: session name "${name}": letters, digits, ".", "_" and "-" only`);
  const hash = pointer.lastIndexOf('#');
  if (hash < 1 || hash === pointer.length - 1) refuse(`lc-kickoff: "${pointer}" is not <plan file>#<section id>`);
  return { name, plan: resolve(pointer.slice(0, hash)), section: pointer.slice(hash + 1), ...opts };
}

function ensureWorktree(repo, dir, branch, stageBranch) {
  if (existsSync(dir)) return;
  git(['fetch', '-q', 'origin', stageBranch], repo);
  const known = (() => { try { git(['rev-parse', '--verify', '-q', `refs/heads/${branch}`], repo); return true; } catch { return false; } })();
  git(known ? ['worktree', 'add', '-q', dir, branch] : ['worktree', 'add', '-q', '-b', branch, dir, `origin/${stageBranch}`], repo);
}

export function kickoff(argv, cwd = process.cwd()) {
  const args = parseArgs(argv);
  const top = git(['rev-parse', '--show-toplevel'], cwd);
  const main = git(['worktree', 'list', '--porcelain'], cwd).split('\n')[0].replace(/^worktree /, '');
  const { conf, handoffDir } = loadConfig(top);
  const need = { handoff_dir: handoffDir, 'stage.branch': conf['stage.branch'], 'merge.pr': conf['merge.pr'] };
  for (const [key, value] of Object.entries(need)) if (!value) refuse(`lc-kickoff: no ${key} in ${top}/.agents/project.yaml`);
  const handoff = isAbsolute(handoffDir) ? handoffDir : join(top, handoffDir);
  if (!existsSync(args.plan)) refuse(`lc-kickoff: no plan file ${args.plan}`);
  const section = planSection(readFileSync(args.plan, 'utf8'), args.section);
  if (!section) refuse(`lc-kickoff: ${args.plan} has no "## ${args.section}" heading: write the section in the plan first`);
  const branch = args.branch || args.name;
  const worktree = resolve(args.worktree || join(dirname(main), `${basename(main)}-wt`, args.name));
  ensureWorktree(main, worktree, branch, conf['stage.branch']);
  const values = {
    kit: KIT,
    title: section.title,
    plan: args.plan,
    section: args.section,
    name: args.name,
    worktree,
    branch,
    stage_branch: conf['stage.branch'],
    design: join(handoff, 'designs', `${args.name}.md`),
    receipt: receiptRule(),
    lane: args.lane
      ? `\`${args.lane}\`: take it with \`lc-lane request\` before a stack comes up, give it back with \`lc-lane release\``
      : 'none named: `lc-lane request` grants one when you need a stack, `lc-lane release` gives it back',
    merge: conf['merge.pr'],
    handoff,
    agents: conf['docs.agents'] || 'AGENTS.md',
    lead: conf['sessions.lead'] || 'lead',
    rigor: section.critical ? `\n${RIGOR}\n` : '',
  };
  const body = readFileSync(join(KIT, 'templates/kickoff.md'), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => values[k]).replace(/\n*$/, '\n');
  const out = join(handoff, 'kickoffs', `${args.name}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, stamp(body));
  return { out, worktree };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'verify') {
      const brief = process.argv[3];
      if (!stamped(readFileSync(brief, 'utf8'))) refuse(`lc-spawn: ${brief} is hand-edited or hand-written: regenerate it with lc-kickoff`);
    } else {
      const { out, worktree } = kickoff(process.argv.slice(2));
      console.log(`wrote ${out}\nstart it with: lc-spawn ${basename(out, '.md')} ${worktree} ${out}`);
    }
  } catch (e) {
    console.error(e instanceof Refusal ? e.message : `lc-kickoff: ${(e.stderr || e.message).toString().trim()}`);
    process.exit(1);
  }
}

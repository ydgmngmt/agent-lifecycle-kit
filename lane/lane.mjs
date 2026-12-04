import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';

const [cmd, who] = process.argv.slice(2);
const lanes = (process.env.LC_LANE_LIST ?? '').replace(/[[\]]/g, '').split(/[\s,]+/).filter(Boolean);
const templates = (process.env.LC_LANE_PORTS ?? '').split(/\s+/).filter(Boolean);
if (!lanes.length) {
  console.error('lc-lane: no lanes in lanes.list of .agents/project.yaml');
  process.exit(1);
}
const path = join(process.env.LC_LANE_DIR, 'state.json');
const st = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
st.held ??= {};
st.queue ??= [];
const save = () => {
  writeFileSync(`${path}.tmp`, JSON.stringify(st, null, 2) + '\n');
  renameSync(`${path}.tmp`, path);
};
const now = () => new Date().toISOString();

let reserved;
function reservedRanges() {
  if (reserved) return reserved;
  reserved = [];
  let out = '';
  try {
    out = execFileSync('netsh.exe', ['interface', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return reserved;
  }
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)/);
    if (m) reserved.push([Number(m[1]), Number(m[2])]);
  }
  return reserved;
}

const bind = (port) =>
  new Promise((done) => {
    const s = createServer();
    s.once('error', (e) => done(e.code ?? e.message));
    s.listen({ port, host: '0.0.0.0', exclusive: true }, () => s.close(() => done(null)));
  });

function expandPort(template, lane) {
  const n = Number(lane);
  const replaced = template.replace(/\{([^}]+)\}/g, (_, raw) => {
    const expr = raw.replace(/\s+/g, '');
    if (expr === 'lane') return String(lane);
    if (!Number.isInteger(n)) return 'NaN';
    let m;
    if ((m = expr.match(/^(\d+)\+lane\*(\d+)$/))) return String(Number(m[1]) + n * Number(m[2]));
    if ((m = expr.match(/^lane\*(\d+)\+(\d+)$/))) return String(n * Number(m[1]) + Number(m[2]));
    if ((m = expr.match(/^(\d+)\+lane$/))) return String(Number(m[1]) + n);
    if ((m = expr.match(/^lane\+(\d+)$/))) return String(n + Number(m[1]));
    if ((m = expr.match(/^lane\*(\d+)$/))) return String(n * Number(m[1]));
    return 'NaN';
  });
  return Number(replaced);
}

const reasons = {};
async function health(lane) {
  for (const t of templates) {
    const port = expandPort(t, lane);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return `lanes.ports "${t}" gives no port for lane ${lane}`;
    const r = reservedRanges().find(([a, b]) => port >= a && port <= b);
    if (r) return `port ${port} is inside an OS-reserved range ${r[0]}-${r[1]}`;
    const err = await bind(port);
    if (err) return `port ${port} cannot be bound on 0.0.0.0 (${err})`;
  }
  return null;
}

const laneOf = (w) => Object.keys(st.held).find((l) => st.held[l].who === w);
async function firstHealthy() {
  for (const l of lanes.filter((x) => !st.held[x])) {
    reasons[l] = await health(l);
    if (!reasons[l]) return l;
  }
  return null;
}
async function settle() {
  const granted = [];
  while (st.queue.length) {
    const l = await firstHealthy();
    if (l == null) break;
    const { who: next } = st.queue.shift();
    st.held[l] = { who: next, since: now() };
    granted.push([l, next]);
  }
  return granted;
}
const tell = ([l, w]) => appendFileSync(process.env.LC_LANE_TELLS, `${w}\tlane ${l} is yours; lc-lane release ${w} when done\n`);
const tellLead = (w) => {
  const refused = lanes.filter((l) => !st.held[l] && reasons[l]);
  if (!refused.length || !process.env.LC_LANE_LEAD || process.env.LC_LANE_LEAD === w) return;
  appendFileSync(process.env.LC_LANE_TELLS, `${process.env.LC_LANE_LEAD}\t${w} waits for a lane while ${refused.map((l) => `lane ${l} is free but refused: ${reasons[l]}`).join('; ')}\n`);
};
const whyNone = () => {
  for (const l of lanes) console.log(st.held[l] ? `lane ${l} held by ${st.held[l].who}` : `lane ${l} refused: ${reasons[l]}`);
};
const place = (w) => `queued: place ${st.queue.findIndex((q) => q.who === w) + 1} of ${st.queue.length}`;

if (cmd === 'request') {
  for (const g of await settle()) if (g[1] !== who) tell(g);
  let mine = laneOf(who);
  if (mine == null && !st.queue.some((q) => q.who === who)) {
    mine = st.queue.length ? null : await firstHealthy();
    if (mine != null) st.held[mine] = { who, since: now() };
    else {
      const gate = (w) => w.startsWith('gate-');
      const at = gate(who) ? st.queue.findIndex((q) => !gate(q.who)) : -1;
      st.queue.splice(at < 0 ? st.queue.length : at, 0, { who, since: now() });
    }
  }
  save();
  if (mine != null) {
    console.log(`lane ${mine}`);
    process.exit(0);
  }
  console.log(place(who));
  if (Object.keys(reasons).length) whyNone();
  tellLead(who);
  process.exit(3);
} else if (cmd === 'release') {
  const l = laneOf(who);
  if (l != null) {
    delete st.held[l];
    console.log(`lane ${l} released by ${who}`);
  } else if (st.queue.some((q) => q.who === who)) {
    st.queue = st.queue.filter((q) => q.who !== who);
    console.log(`${who} left the queue`);
  } else console.log(`${who} holds no lane`);
  const granted = await settle();
  save();
  for (const g of granted) {
    console.log(`lane ${g[0]} granted to ${g[1]}, next in line`);
    tell(g);
  }
  if (st.queue.length) whyNone();
} else if (cmd === 'status') {
  const granted = await settle();
  save();
  for (const g of granted) {
    console.log(`lane ${g[0]} granted to ${g[1]}, next in line`);
    tell(g);
  }
  for (const l of lanes) {
    const h = st.held[l];
    const why = h ? null : await health(l);
    console.log(h ? `lane ${l}  held by ${h.who} since ${h.since}` : why ? `lane ${l}  unhealthy: ${why}` : `lane ${l}  free`);
  }
  console.log(`queue   ${st.queue.map((q, i) => `${i + 1}. ${q.who} (since ${q.since})`).join(', ') || 'empty'}`);
}

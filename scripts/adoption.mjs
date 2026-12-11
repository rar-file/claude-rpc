#!/usr/bin/env node
// Owner-only: watch update adoption from the worker's seen: markers.
//   CLOUDFLARE_API_TOKEN=… node scripts/adoption.mjs [--since 24]   (hours for the "recent updates" list)
// Reads KV directly through the Cloudflare REST API (read-only, no worker
// requests, no KV writes). Not shipped in the npm package.
import process from 'node:process';

const ACC = 'ed1c11fc244524eda6fa839672ecfd7a';
const NS = '6ca3b87cd4cc46469008d28558701dac';
const TOKEN = process.env.CLOUDFLARE_API_TOKEN;
if (!TOKEN) { console.error('set CLOUDFLARE_API_TOKEN'); process.exit(2); }
const sinceH = Number(process.argv[process.argv.indexOf('--since') + 1]) || 24;
const api = (path, init = {}) => fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/storage/kv/namespaces/${NS}${path}`,
  { ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(init.headers || {}) } }).then((r) => r.json());

const keys = [];
let cursor = '';
do {
  const j = await api(`/keys?prefix=seen:&limit=1000${cursor ? `&cursor=${cursor}` : ''}`);
  keys.push(...j.result.map((k) => k.name));
  cursor = j.result_info?.cursor || '';
} while (cursor);
const vals = {};
for (let i = 0; i < keys.length; i += 100) {
  const j = await api('/bulk/get', { method: 'POST', body: JSON.stringify({ keys: keys.slice(i, i + 100), type: 'json' }) });
  Object.assign(vals, j.result.values);
}
const v = Object.values(vals).filter(Boolean);
const now = Date.now(), H = 3_600_000;
const cmp = (a, b) => { const p = (x) => String(x).split('.').map(Number); const [x, y] = [p(a), p(b)]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };

console.log(`${v.length} installs seen in 30d · ${v.filter((x) => now - x.ts < 24 * H).length} in 24h  (${new Date().toISOString().slice(0, 16)}Z)\n`);
const by = {};
for (const x of v) { const b = (by[x.version] ||= { n: 0, d1: 0, win32: 0, darwin: 0, linux: 0 }); b.n++; b[x.osFamily]++; if (now - x.ts < 24 * H) b.d1++; }
const TRACK_START = Date.parse('2026-12-07T14:00:00Z'); // seen.first exists from here on
const fresh = v.filter((x) => Number.isFinite(x.first));
// NB: `fresh` is NOT cumulative — markers expire after 30d of silence, so
// this is installs still active (reported within 30d) that carry a first
// marker, not every install since tracking began.
const nd = (days) => fresh.filter((x) => now - x.first < days * 24 * H).length;
const os = (xs) => ['win32', 'darwin', 'linux'].map((o) => xs.filter((x) => x.osFamily === o).length).join('/');
console.log(`new (or returning after 30d+) installs: 24h ${nd(1)} · 7d ${nd(7)} · active with first marker ${fresh.length}  (win/mac/linux ${os(fresh)}; tracking since ${new Date(TRACK_START).toISOString().slice(0, 10)})\n`);
console.log('version   total  24h   win  mac  linux');
for (const ver of Object.keys(by).sort(cmp).slice(0, 12)) {
  const b = by[ver];
  console.log(`${ver.padEnd(9)} ${String(b.n).padStart(5)} ${String(b.d1).padStart(4)}  ${String(b.win32).padStart(4)} ${String(b.darwin).padStart(4)} ${String(b.linux).padStart(5)}`);
}
const recent = v.filter((x) => x.from && now - (x.updatedAt || 0) < sinceH * H).sort((a, b) => b.updatedAt - a.updatedAt);
console.log(`\nupdated in the last ${sinceH}h: ${recent.length}`);
for (const x of recent.slice(0, 40)) {
  console.log(`  ${((now - x.updatedAt) / 60_000).toFixed(0).padStart(5)}m ago  ${x.from} → ${x.version}  ${x.osFamily}  ${x.install || '?'}  upd=${x.upd || '?'}`);
}
const upd = {};
for (const x of v) if (x.upd) { const k = `${x.install}/${x.upd}`; upd[k] = (upd[k] || 0) + 1; }
if (Object.keys(upd).length) console.log('\nupdate outcome (1.10+):', Object.entries(upd).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join('  '));

// 1.11+ health snapshot (h = rolling 24h counts at the install's last seen: write).
const hv = v.filter((x) => x.h);
if (hv.length) {
  const tally = (f, arr = hv) => { const m = {}; for (const x of arr) for (const k of [].concat(f(x))) m[k] = (m[k] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join('  '); };
  console.log(`\nhealth (1.11+, ${hv.length} installs)`);
  console.log('  discord connected ', tally((x) => String(x.h.discord)));
  console.log('  claude code       ', tally((x) => x.h.cc || '?'));
  console.log('  node              ', tally((x) => x.node || '?'));
  console.log('  install           ', tally((x) => x.install || '?'));
  console.log('  last actErr kind  ', tally((x) => (x.h.aek ? x.h.aek : []), hv.filter((x) => x.h.aek)) || '(none yet)');
  console.log('  rejected field    ', tally((x) => (x.h.aef ? x.h.aef : []), hv.filter((x) => x.h.aef)) || '(none yet)');
  console.log('  commands used     ', tally((x) => (x.feat?.length ? x.feat : ['(none)'])));
  console.log('  event      installs   sum   max');
  for (const k of ['boot', 'drop', 'loginFail', 'absent', 'actErr', 'flushFail']) {
    const n = hv.map((x) => x.h[k] || 0);
    console.log(`  ${k.padEnd(10)} ${String(n.filter(Boolean).length).padStart(8)} ${String(n.reduce((a, b) => a + b, 0)).padStart(5)} ${String(Math.max(...n)).padStart(5)}`);
  }
}

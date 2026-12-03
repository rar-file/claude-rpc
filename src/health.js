// Daemon health counters for the anonymous community report (1.11+).
//
// A rolling 24-hour count of a few events — daemon starts, Discord drops,
// failed Discord logins, failed presence writes, failed community flushes —
// plus whether Discord is connected right now and the Claude Code version the
// newest transcript was written by. Counts and enums only: no messages, no
// paths, no names. Persisted in STATE_DIR so restarts are counted too.

import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from './paths.js';
import { writeFileAtomic } from './atomic-rename.js';

export const HEALTH_PATH = join(STATE_DIR, 'health.json');
export const HEALTH_EVENTS = ['boot', 'drop', 'loginFail', 'absent', 'actErr', 'flushFail'];
const WINDOW_MS = 86_400_000;
const MAX_PER_EVENT = 200;
const THROTTLE_MS = { absent: 10 * 60_000 };   // "Discord isn't running" retries constantly

function read(path) {
  try { const j = JSON.parse(readFileSync(path, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function save(state, path) {
  try { mkdirSync(STATE_DIR, { recursive: true }); writeFileAtomic(path, JSON.stringify(state)); } catch { /* advisory */ }
}
function prune(list, now) {
  return (Array.isArray(list) ? list : []).filter((t) => Number.isFinite(t) && now - t < WINDOW_MS).slice(-MAX_PER_EVENT);
}

// Best-effort; never throws.
export function recordHealth(event, { now = Date.now(), path = HEALTH_PATH } = {}) {
  if (!HEALTH_EVENTS.includes(event)) return;
  const s = read(path);
  s.ev = s.ev && typeof s.ev === 'object' ? s.ev : {};
  const list = prune(s.ev[event], now);
  const gap = THROTTLE_MS[event];
  if (gap && list.length && now - list[list.length - 1] < gap) return;
  list.push(now);
  s.ev[event] = list;
  save(s, path);
}

// Live facts the daemon sets: { connected, cc }.
export function setHealthFacts(patch, { path = HEALTH_PATH } = {}) {
  const s = read(path);
  let changed = false;
  for (const [k, v] of Object.entries(patch)) if (s[k] !== v) { s[k] = v; changed = true; }
  if (changed) save(s, path);
}

// → { boot, drop, loginFail, absent, actErr, flushFail, discord, cc?, aek? (last actErr kind), aef? (field Discord named) }
export function healthSnapshot({ now = Date.now(), path = HEALTH_PATH } = {}) {
  const s = read(path);
  const out = {};
  for (const e of HEALTH_EVENTS) out[e] = prune(s.ev?.[e], now).length;
  out.discord = s.connected === true;
  if (typeof s.cc === 'string' && /^\d+\.\d+$/.test(s.cc)) out.cc = s.cc;
  if (out.actErr && typeof s.actErrKind === 'string' && /^[a-z0-9:_-]{1,24}$/.test(s.actErrKind)) out.aek = s.actErrKind;
  if (out.actErr && typeof s.actErrField === 'string' && /^[a-z_.]{1,40}$/.test(s.actErrField)) out.aef = s.actErrField;
  return out;
}

// Pure: "2.1.34" → "2.1"; anything else → null.
export function ccMinor(v) {
  const m = /^(\d+)\.(\d+)/.exec(String(v || ''));
  return m ? `${m[1]}.${m[2]}` : null;
}

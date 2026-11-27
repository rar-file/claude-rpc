// Coarse, local feature-usage stamps for the anonymous community report.
//
// Each user-facing command records "last used at" in STATE_DIR (no args, no
// paths, no counts). The daemon's /report then sends the NAMES of commands
// used in the last 7 days (`feat`), alongside how this copy was installed and
// how its last auto-update went. That's the whole signal: it tells the author
// which features anyone actually uses, and why updates do or don't land.
// Turned off with everything else by `claude-rpc community off`.

import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { STATE_DIR } from './paths.js';
import { writeFileAtomic } from './atomic-rename.js';

export const FEATURE_USAGE_PATH = join(STATE_DIR, 'feature-usage.json');
export const FEATURE_WINDOW_MS = 7 * 86_400_000;
const RESTAMP_MS = 3_600_000;   // statusline/mcp run constantly; one write an hour is plenty

// Command → reported feature name. Anything not listed is never recorded.
const ALIASES = { log: 'tail', logs: 'tail', unpause: 'resume', install: 'setup', 'upgrade-config': 'setup' };
export const FEATURES = new Set([
  'tui', 'desktop', 'setup', 'uninstall', 'start', 'stop', 'restart', 'status', 'dump', 'today', 'week',
  'projects', 'project', 'compare', 'usage', 'serve', 'settings', 'preview', 'vars', 'scan', 'rescan',
  'backfill', 'insights', 'recap', 'badge', 'card', 'github-stat', 'statusline', 'calendar',
  'session-card', 'readme', 'mcp', 'wrapped', 'share', 'statcards', 'completion', 'pause', 'resume',
  'export', 'private', 'public', 'privacy', 'community', 'update', 'profile', 'link', 'doctor', 'tail',
]);

export function featureName(cmd) {
  const name = ALIASES[cmd] || cmd;
  return FEATURES.has(name) ? name : null;
}

function read(path) {
  try { const j = JSON.parse(readFileSync(path, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

// Best-effort; never throws.
export function stampFeature(cmd, { now = Date.now(), path = FEATURE_USAGE_PATH } = {}) {
  const name = featureName(cmd);
  if (!name) return;
  try {
    const cur = read(path);
    if (Number.isFinite(cur[name]) && now - cur[name] < RESTAMP_MS) return;
    cur[name] = now;
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileAtomic(path, JSON.stringify(cur));
  } catch { /* advisory only */ }
}

// Sorted names used within the window.
export function recentFeatures({ now = Date.now(), path = FEATURE_USAGE_PATH, windowMs = FEATURE_WINDOW_MS } = {}) {
  const cur = read(path);
  return Object.keys(cur).filter((k) => FEATURES.has(k) && Number.isFinite(cur[k]) && now - cur[k] < windowMs).sort();
}

// Pure: update.json → a short outcome code for the report.
//   ok       last check found nothing newer / last install succeeded
//   off      auto-update disabled
//   manual   this install kind can't self-update (brew, npx, dev, packaged off-canonical)
//   perm     install folder not writable
//   failed   last install attempt failed
//   pending  newer release seen, inside the cooldown
//   unknown  never checked (pre-1.7 state, or the daemon hasn't run a check yet)
export function updateOutcome(state) {
  const p = state?.lastPlan;
  if (!p) return 'unknown';
  if (state.failed?.version && state.failed.version === p.latest && state.updatedTo !== p.latest) return 'failed';
  const r = String(p.reason || '');
  if (p.action === 'none') return r === 'registry unreachable' ? 'unknown' : 'ok';
  if (p.action === 'install') return 'ok';
  if (/install failed|last install attempt failed/.test(r)) return 'failed';
  if (/auto-update is off/.test(r)) return 'off';
  if (/admin rights|not writable/.test(r)) return 'perm';
  if (/settling|cooldown/.test(r)) return 'pending';
  if (/installed via|new major/.test(r)) return 'manual';
  return 'unknown';
}

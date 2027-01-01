// Pure presence-render helpers extracted from daemon.js so the most
// regression-prone bits of the Discord payload — frame selection, rotation
// cursoring, and large-image precedence — are unit-testable. daemon.js can't be
// imported under test (it connects IPC and writes a PID file at module load),
// so this is where that logic lives and gets covered.

import { DEFAULT_CONFIG } from './default-config.js';

// A rotation cursor. The daemon owns one instance; selectFrame reads + advances
// it across ticks. Kept as plain mutable state (not a closure) so it can be
// constructed fresh in a test.
export function makeRotationCursor() {
  return { index: 0, lastAt: 0, status: null };
}

// Choose the active frame set for a status from the new `presence.byStatus`
// block when present. A byStatus entry is { details, state, largeImageText,
// rotation? }: with a rotation the base { details, state } renders first and the
// rotation array cycles after it; otherwise it's a single fixed frame. Falls
// back to a legacy top-level p.rotation, then a single { details, state } frame.
// Returns { frames, largeImageTextTpl }.
export function pickFrames(p, status) {
  const sb = p.byStatus?.[status];
  if (sb) {
    const base = { details: sb.details, state: sb.state, largeImageText: sb.largeImageText };
    const frames = Array.isArray(sb.rotation) && sb.rotation.length ? [base, ...sb.rotation] : [base];
    return { frames, largeImageTextTpl: sb.largeImageText || null };
  }
  if (Array.isArray(p.rotation) && p.rotation.length) return { frames: p.rotation, largeImageTextTpl: null };
  return { frames: [{ details: p.details, state: p.state }], largeImageTextTpl: null };
}

// Pick the frame to render this tick. Drops frames whose `requires` vars are
// empty/zero (keeping at least the base frame), resets the cursor on a status
// change — STARTING on the base frame — and advances at most once per
// intervalMs. `framePasses` and `now` are injected so this is testable without
// format.js or a real clock.
//
// #5 fix: the prior code reset lastAt to 0 on a status change, so on the very
// next tick `now - 0 >= intervalMs` was always true and the cursor advanced
// straight past the base frame — entering idle landed the user mid-rotation on a
// lifetime-stats frame instead of "Idle in <project>". Seeding lastAt to `now`
// keeps the first tick on index 0.
export function selectFrame(rawFrames, vars, status, cursor, intervalMs, framePasses, now) {
  if (status !== cursor.status) {
    cursor.index = 0;
    cursor.lastAt = now;
    cursor.status = status;
  }
  const passing = (rawFrames || []).filter((f) => framePasses(f, vars));
  const frames = passing.length ? passing : (rawFrames || []).slice(0, 1);
  if (!frames.length) return {};
  if (frames.length > 1 && now - cursor.lastAt >= intervalMs) {
    cursor.index = (cursor.index + 1) % frames.length;
    cursor.lastAt = now;
  }
  return frames[cursor.index % frames.length] || {};
}

// Pick which session's card to show when several Claude sessions run at once.
// Each session writes its own state-<id>.json (lastActivity stamped on every
// hook), so `states` is one entry per session. Behavior: STICK to the currently
// shown session while it's still active (lastActivity within idleMs), so the
// card doesn't thrash between sessions while you're working in one; only once
// the shown session goes idle do we switch to the most-recently-active session.
// Returns { state, sessionId, liveCount } — liveCount feeds the "N sessions"
// party field so it stays consistent with what's displayed.
export function pickActiveSession(states, displayedId, now, idleMs) {
  const list = (states || []).filter((s) => s && s.sessionId);
  if (!list.length) return { state: null, sessionId: null, liveCount: 0 };
  // A just-ended session (SessionEnd → claudeClosed) stamps a recent
  // lastActivity but is gone — never count it live or stick to it.
  const isLive = (s) => !s.claudeClosed && now - (s.lastActivity || 0) <= idleMs;
  const liveCount = list.filter(isLive).length;
  const byRecent = [...list].sort((a, b) => (b.lastActivity || 0) - (a.lastActivity || 0));
  // Stickiness: keep the shown session while it's still active.
  const current = list.find((s) => s.sessionId === displayedId);
  if (current && isLive(current)) {
    return { state: current, sessionId: current.sessionId, liveCount };
  }
  // Otherwise show the most-recently-active live session — or, if none are
  // live, the most-recent NOT-closed session (a window sitting idle beats one
  // that fired SessionEnd: the closed session's fresher lastActivity would
  // otherwise drag the card stale while a sibling is still open), and only
  // then the most-recent overall so the card follows the last session into
  // idle/stale rather than blanking.
  const chosen = byRecent.find(isLive) || byRecent.find((s) => !s.claudeClosed) || byRecent[0];
  return { state: chosen, sessionId: chosen.sessionId, liveCount };
}

// Should the daemon auto-add a "View on GitHub →" button for this cwd? The
// button URL is read from .git/config (no `gh` needed), but private-repo
// detection DOES need the gh CLI — so on a machine without gh a private repo
// can't be detected and its link would leak onto the card. This is the explicit
// kill switch (`presence.githubButton: false`), independent of gh; it also stays
// suppressed while stale or under any non-public privacy verdict.
export function shouldShowGithubButton(p, state) {
  if (p.githubButton === false) return false;
  if (!state || state.status === 'stale') return false;
  if (state._privacy && state._privacy.visibility !== 'public') return false;
  return true;
}

// Decide how to transmit a candidate presence payload without tripping Discord's
// SET_ACTIVITY rate limit. Discord hard-limits activity writes (~5 per 20s) and
// punishes a burst — calling it ~10× in 5s makes the client EMPTY the presence
// and stop updating until the writes stop (discord-api-docs#668). Claude Code
// fires PreToolUse/PostToolUse hooks back-to-back through a flurry of quick
// Reads/Edits, so the daemon would otherwise write many times a second. The
// Game SDK claims to coalesce-and-queue for you; raw IPC (what we speak) gives
// no such cushion, so we throttle ourselves.
//
// This is the leading+trailing decision — pure so it's unit-testable; the daemon
// owns the wall clock, the last-sent bookkeeping, and the flush timer:
//   - 'skip'  : byte-identical to what's already on the wire — do nothing
//   - 'send'  : the gap has elapsed and nothing is queued — write immediately
//               (snappy idle→thinking→working transitions)
//   - 'defer' : inside the gap, or a flush is already queued — coalesce to the
//               LATEST payload and let the caller flush it in `waitMs`, so the
//               final state of every burst still lands, once, under the limit
//
// The per-write `gapMs` only spaces *consecutive* writes; it does NOT bound
// writes-per-window. With gapMs == windowMs/maxPerWindow (the 4s default sits
// exactly on Discord's ~5-per-20s ceiling) a 20s window can still catch
// floor(windowMs/gapMs)+1 == 6 gap-spaced writes — one over the limit — because
// many independent triggers (the rotation tick re-rendering {toolElapsed}, a
// background scan, a live-session change, a config reload) each want to write.
// That extra write is exactly what makes Discord EMPTY the presence (the card
// collapses to just the app name + elapsed timer). So when `recentSends` (the
// timestamps of recent writes, set+clear) and `maxPerWindow` are supplied we
// add a hard sliding-window cap on top of the gap: defer until the oldest write
// in the window expires, guaranteeing no more than `maxPerWindow` writes in any
// `windowMs` no matter how many triggers fire. Omitting them keeps the old
// gap-only behavior (used by tests that predate the cap).
//
// `keepaliveMs` (optional) re-opens the identical-hash skip after that much
// wire silence. Against the real Discord client an unchanged frame never needs
// re-sending — the client holds an activity until told otherwise — but arRPC-
// style bridges (Vesktop/Equibop/web) lose the activity whenever their web
// client blips and never replay it (arRPC keeps no last-activity state), so a
// quiet single-frame status would stay invisible forever while every doctor
// check reads green (#37). Once `now - lastSentAt >= keepaliveMs` the frame is
// treated as changed and flows through the same gap/window limiting as any
// other write. Omitted/0 keeps the pure skip.
export function throttleDecision({ hash, lastSentHash, lastSentAt, now, gapMs, flushPending, recentSends, windowMs, maxPerWindow, keepaliveMs }) {
  if (hash === lastSentHash) {
    const due = keepaliveMs > 0 && lastSentAt > 0 && now - lastSentAt >= keepaliveMs;
    if (!due) return { action: 'skip', waitMs: 0 };
  }
  let waitMs = Math.max(0, (lastSentAt || 0) + gapMs - now);
  if (maxPerWindow && windowMs && Array.isArray(recentSends)) {
    // Strict window (age < windowMs) so a write exactly windowMs old has already
    // fallen out — matches a "requests in the last 20s" limiter and keeps the
    // boundary case from sneaking a write over the line.
    const inWindow = recentSends.filter((t) => t > now - windowMs);
    if (inWindow.length >= maxPerWindow) {
      // The oldest write we must let expire before another may go out. Once it
      // ages past windowMs the window drops below the cap and we can send.
      const oldest = inWindow[inWindow.length - maxPerWindow];
      waitMs = Math.max(waitMs, oldest + windowMs - now);
    }
  }
  if (waitMs === 0 && !flushPending) return { action: 'send', waitMs: 0 };
  return { action: 'defer', waitMs };
}

// Discord reconnect pacing. Two different outages, two different caps:
//
//   absent  — no IPC socket accepted at all (Discord isn't running). A probe is
//             a handful of local connects that fail instantly and touches no
//             Discord process, so we keep polling fast. Otherwise someone who
//             opens Discord after Claude Code waits out a multi-minute backoff
//             and reads it as "presence doesn't work".
//   present — a socket answered and then failed (handshake error, drop). Here
//             the backoff protects a struggling client, so it climbs to 1min.
//
// `delayMs` is the current step; the caller stores `nextDelayMs` for the next
// failure and resets to RECONNECT_BASE_MS on a successful connect. ±30% jitter
// keeps sibling daemons from retrying in lockstep.
export const RECONNECT_BASE_MS = 5_000;
export const RECONNECT_CAP_MS = 60_000;
export const RECONNECT_ABSENT_CAP_MS = 15_000;
export function reconnectPlan({ delayMs, absent, rand = Math.random() }) {
  const cap = absent ? RECONNECT_ABSENT_CAP_MS : RECONNECT_CAP_MS;
  const step = Math.min(cap, Math.max(RECONNECT_BASE_MS, delayMs || 0));
  return {
    waitMs: Math.round(step * (0.7 + rand * 0.6)),
    nextDelayMs: Math.min(cap, step * 2),
  };
}

// Large-image key precedence (returns the TEMPLATE string; the caller fills it):
//   1. statusAssets[status]          per-status art ("working" gif, etc.)
//   2. modelAssets[fable|opus|sonnet|haiku|default]   per-model art, never stale
//   3. p.largeImageKey               global fallback
export function resolveLargeImageKey(config, p, status, model) {
  if (config.statusAssets && config.statusAssets[status]) return config.statusAssets[status];
  if (config.modelAssets && model && status !== 'stale') {
    const m = String(model).toLowerCase();
    let pick = null;
    if (m.includes('fable')) pick = config.modelAssets.fable;
    else if (m.includes('opus')) pick = config.modelAssets.opus;
    else if (m.includes('sonnet')) pick = config.modelAssets.sonnet;
    else if (m.includes('haiku')) pick = config.modelAssets.haiku;
    if (!pick) pick = config.modelAssets.default;
    if (pick) return pick;
  }
  return p.largeImageKey || null;
}

// Discord rejects a whole SET_ACTIVITY over one bad field (text under 2 chars,
// a button without an http(s) url, …) and the daemon then retries the same
// frame on every push. Clamp/drop field-by-field so one empty template var
// can't blank the card. Lengths count code points so an emoji on the cut
// boundary isn't split into a lone surrogate.
const TEXT_FIELDS = ['details', 'state', 'largeImageText', 'smallImageText'];
const clampCp = (s, n) => { const a = Array.from(String(s)); return a.length > n ? a.slice(0, n).join('') : String(s); };
const IMAGE_FIELDS = ['largeImageKey', 'smallImageKey'];
const RPC_ACTIVITY_TYPES = new Set([0, 2, 3, 5]); // what SET_ACTIVITY accepts (no Streaming url support here)
const posInt = (n) => Number.isInteger(n) && n > 0;
export function sanitizeActivity(activity) {
  const a = { ...activity };
  if (a.name != null) {
    const n = clampCp(String(a.name).trim(), 128);
    if (Array.from(n).length < 2) delete a.name; else a.name = n;
  }
  // Asset keys: an app asset name or an http(s)/mp: image URL. Never truncate
  // (a cut URL is just a different bad key) — drop when empty or over 256.
  for (const k of IMAGE_FIELDS) {
    if (a[k] == null) continue;
    const v = String(a[k]).trim();
    if (!v || v.length > 256) delete a[k]; else a[k] = v;
  }
  if (!a.smallImageKey) delete a.smallImageText;
  if (a.type != null && !RPC_ACTIVITY_TYPES.has(a.type)) delete a.type;
  if (a.startTimestamp != null && !posInt(a.startTimestamp)) delete a.startTimestamp;
  if (a.partySize != null || a.partyMax != null) {
    if (!(posInt(a.partySize) && posInt(a.partyMax) && a.partySize <= a.partyMax)) { delete a.partySize; delete a.partyMax; }
  }
  if (a.partyId != null) {
    const id = String(a.partyId).trim().slice(0, 128);
    if (id) a.partyId = id; else delete a.partyId;
  }
  for (const k of TEXT_FIELDS) {
    if (a[k] == null) continue;
    const v = clampCp(String(a[k]).trim(), 128);
    if (Array.from(v).length < 2) delete a[k]; else a[k] = v;
  }
  if (Array.isArray(a.buttons)) {
    const b = a.buttons
      .map((x) => ({ label: clampCp(String(x?.label ?? '').trim(), 32), url: String(x?.url ?? '').trim() }))
      .filter((x) => x.label && /^https?:\/\/\S+$/i.test(x.url) && x.url.length <= 512);
    if (b.length) a.buttons = b; else delete a.buttons;
  }
  return a;
}

// The Discord app we ship has no pictures of its own, so on it a picture can only
// be a URL. A NAME can't resolve, and it isn't free: Discord re-downloads the
// app's picture list for every write that has one (about 300 times an hour), and
// if that request fails it refuses the whole card with 1000 "Unknown Error".
// People who set their own clientId may have uploaded pictures: theirs are kept.
export function dropUnknownImages(activity, clientId) {
  if (clientId !== DEFAULT_CONFIG.clientId) return activity;
  const a = { ...activity };
  for (const k of IMAGE_FIELDS) if (a[k] && !/^https?:\/\//i.test(a[k])) delete a[k];
  if (!a.smallImageKey) delete a.smallImageText;
  return a;
}

// Discord answers 1000 "Unknown Error" when one of its own web requests for a
// card fails, and pictures are the only reason it makes any. So 1000 on a card
// with a picture says nothing about the card: try again, and if that fails too
// send cards without pictures for a while. Everything else stays on the card.
export const PICTURE_HOLD_MS = 2 * 60_000;
export function isPictureFailure(code, activity) {
  return code === 1000 && IMAGE_FIELDS.some((k) => activity?.[k]);
}
export function withoutPictures(activity) {
  const { largeImageKey: _l, largeImageText: _lt, smallImageKey: _s, smallImageText: _st, ...rest } = activity;
  return rest;
}

// The bare-bones card to fall back to when Discord rejects the full one: only
// the fields that are plain text/number and already validated above. A
// degraded card beats a blank one while we find out which field broke it.
export function safeActivity(activity) {
  const out = {};
  for (const k of ['name', 'details', 'state', 'startTimestamp']) if (activity[k] != null) out[k] = activity[k];
  return out;
}

// Which activity field a Discord rejection names, for the health report.
// Only whitelisted field NAMES are ever extracted from Discord's message, in
// the order they appear ("assets.large_image") — never any of its text/values.
const ACTIVITY_FIELD_NAMES = new Set(['name', 'type', 'details', 'state', 'timestamps', 'start', 'end', 'assets',
  'large_image', 'small_image', 'large_text', 'small_text', 'party', 'size', 'buttons', 'label', 'url', 'instance', 'secrets']);
export function activityErrorField(e) {
  const words = String((e && e.message) || '').toLowerCase().match(/[a-z_]+/g) || [];
  let f = '';
  for (const w of words) {
    if (!ACTIVITY_FIELD_NAMES.has(w) || f.split('.').includes(w)) continue;
    const next = f ? `${f}.${w}` : w;
    if (next.length > 40) break;
    f = next;
  }
  return f || null;
}

// Short, non-identifying class of a SET_ACTIVITY failure, for the health report.
// `bareCard`: Discord refused even the plain fallback card, so no optional field
// (image, button, party) is to blame.
export function activityErrorKind(e, { bareCard = false } = {}) {
  const code = e && e.code;
  if (code === 'ETIMEDOUT') return 'timeout';
  if (typeof code === 'number' && Number.isInteger(code)) return `discord:${code}${bareCard ? ':bare' : ''}`;
  if (typeof code === 'string' && /^E[A-Z_]{2,20}$/.test(code)) return code.toLowerCase();
  return 'other';
}

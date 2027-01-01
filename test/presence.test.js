// presence.js — the frame-selection / rotation / large-image logic lifted out
// of daemon.js (which can't be imported under test). These are the most
// regression-prone bits of the Discord payload, previously untested.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { makeRotationCursor, pickFrames, selectFrame, resolveLargeImageKey, shouldShowGithubButton, pickActiveSession, throttleDecision,
  reconnectPlan, RECONNECT_BASE_MS, RECONNECT_CAP_MS, RECONNECT_ABSENT_CAP_MS } =
  await import('../src/presence.js');

// ── pickFrames ─────────────────────────────────────────────────────────
test('pickFrames: byStatus base + rotation renders base first', () => {
  const p = { byStatus: { idle: { details: 'Idle', state: 'S', largeImageText: 'L',
    rotation: [{ details: 'R1' }, { details: 'R2' }] } } };
  const { frames, largeImageTextTpl } = pickFrames(p, 'idle');
  assert.equal(frames.length, 3);
  assert.deepEqual(frames[0], { details: 'Idle', state: 'S', largeImageText: 'L' });
  assert.equal(frames[1].details, 'R1');
  assert.equal(largeImageTextTpl, 'L');
});

test('pickFrames: byStatus single frame (no rotation)', () => {
  const { frames } = pickFrames({ byStatus: { working: { details: 'W', state: 'X' } } }, 'working');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].details, 'W');
});

test('pickFrames: falls back to legacy top-level rotation, then a single frame', () => {
  assert.deepEqual(pickFrames({ rotation: [{ details: 'A' }] }, 'idle').frames, [{ details: 'A' }]);
  assert.deepEqual(pickFrames({ details: 'D', state: 'E' }, 'idle').frames, [{ details: 'D', state: 'E' }]);
});

// ── selectFrame ────────────────────────────────────────────────────────
const pass = () => true; // framePasses stub: every frame passes

test('selectFrame: first tick after a status change stays on the BASE frame (#5)', () => {
  const cursor = makeRotationCursor();
  const frames = [{ details: 'base' }, { details: 'r1' }, { details: 'r2' }];
  // Entering a new status: must render index 0, not immediately advance.
  const f = selectFrame(frames, {}, 'idle', cursor, 12000, pass, 1_000_000);
  assert.equal(f.details, 'base');
  assert.equal(cursor.index, 0);
});

test('selectFrame: advances once per interval, wraps around', () => {
  const cursor = makeRotationCursor();
  const frames = [{ details: 'a' }, { details: 'b' }];
  let now = 1_000_000;
  assert.equal(selectFrame(frames, {}, 'idle', cursor, 12000, pass, now).details, 'a'); // seed
  now += 5000;  // < interval: no advance
  assert.equal(selectFrame(frames, {}, 'idle', cursor, 12000, pass, now).details, 'a');
  now += 8000;  // crosses interval since lastAt
  assert.equal(selectFrame(frames, {}, 'idle', cursor, 12000, pass, now).details, 'b');
  now += 12000; // wraps back to a
  assert.equal(selectFrame(frames, {}, 'idle', cursor, 12000, pass, now).details, 'a');
});

test('selectFrame: a single frame never advances', () => {
  const cursor = makeRotationCursor();
  const f1 = selectFrame([{ details: 'solo' }], {}, 'working', cursor, 12000, pass, 0);
  const f2 = selectFrame([{ details: 'solo' }], {}, 'working', cursor, 12000, pass, 999999);
  assert.equal(f1.details, 'solo');
  assert.equal(f2.details, 'solo');
  assert.equal(cursor.index, 0);
});

test('selectFrame: filters by requires, keeping the base frame if all fail', () => {
  const cursor = makeRotationCursor();
  const frames = [{ details: 'base' }, { details: 'gated', requires: ['x'] }];
  const framePasses = (f) => !(f.requires && f.requires.length); // only the base passes
  const f = selectFrame(frames, {}, 'idle', cursor, 12000, framePasses, 0);
  assert.equal(f.details, 'base', 'gated frame dropped, base survives');
});

test('selectFrame: resets the cursor on a status transition', () => {
  const cursor = makeRotationCursor();
  // Advance within idle...
  let now = 0;
  selectFrame([{ details: 'a' }, { details: 'b' }], {}, 'idle', cursor, 10, pass, now);
  now += 100;
  selectFrame([{ details: 'a' }, { details: 'b' }], {}, 'idle', cursor, 10, pass, now);
  assert.equal(cursor.index, 1, 'advanced within idle');
  // ...switching to working resets to the base frame.
  const f = selectFrame([{ details: 'work' }], {}, 'working', cursor, 10, pass, now + 100);
  assert.equal(cursor.index, 0);
  assert.equal(cursor.status, 'working');
  assert.equal(f.details, 'work');
});

// ── resolveLargeImageKey ───────────────────────────────────────────────
test('resolveLargeImageKey: statusAssets > modelAssets > global', () => {
  const config = {
    statusAssets: { working: 'work-gif' },
    modelAssets: { opus: 'opus-art', sonnet: 'sonnet-art', default: 'default-art' },
  };
  const p = { largeImageKey: 'global' };
  // statusAssets wins.
  assert.equal(resolveLargeImageKey(config, p, 'working', 'claude-opus-4-8'), 'work-gif');
  // no statusAssets entry → modelAssets by tier.
  assert.equal(resolveLargeImageKey(config, p, 'idle', 'claude-opus-4-8'), 'opus-art');
  assert.equal(resolveLargeImageKey(config, p, 'idle', 'claude-sonnet-4-6'), 'sonnet-art');
  // unknown model tier → modelAssets.default.
  assert.equal(resolveLargeImageKey(config, p, 'idle', 'mystery'), 'default-art');
});

test('resolveLargeImageKey: never uses model art when stale; global fallback', () => {
  const config = { modelAssets: { opus: 'opus-art' } };
  assert.equal(resolveLargeImageKey(config, { largeImageKey: 'global' }, 'stale', 'claude-opus-4-8'), 'global');
  assert.equal(resolveLargeImageKey({}, { largeImageKey: 'global' }, 'idle', 'claude-opus-4-8'), 'global');
  assert.equal(resolveLargeImageKey({}, {}, 'idle', null), null);
});

// ── shouldShowGithubButton ─────────────────────────────────────────────
test('shouldShowGithubButton: default shows for a public, non-stale cwd', () => {
  assert.equal(shouldShowGithubButton({}, { status: 'working', _privacy: { visibility: 'public' } }), true);
  assert.equal(shouldShowGithubButton({}, { status: 'idle' }), true);
});

test('shouldShowGithubButton: presence.githubButton:false is an absolute off switch', () => {
  // The privacy fix: kills the button even on a public repo with no gh CLI.
  assert.equal(shouldShowGithubButton({ githubButton: false }, { status: 'working', _privacy: { visibility: 'public' } }), false);
});

test('shouldShowGithubButton: suppressed when stale or under any non-public privacy verdict', () => {
  assert.equal(shouldShowGithubButton({}, { status: 'stale' }), false);
  assert.equal(shouldShowGithubButton({}, { status: 'working', _privacy: { visibility: 'hidden' } }), false);
  assert.equal(shouldShowGithubButton({}, { status: 'working', _privacy: { visibility: 'name-only' } }), false);
});

// ── pickActiveSession (multi-session stickiness) ───────────────────────
const IDLE = 60_000;
test('pickActiveSession: empty → nulls', () => {
  assert.deepEqual(pickActiveSession([], null, 1_000_000, IDLE), { state: null, sessionId: null, liveCount: 0 });
});

test('pickActiveSession: single session is always shown', () => {
  const now = 1_000_000;
  const r = pickActiveSession([{ sessionId: 'a', lastActivity: now, cwd: '/a' }], null, now, IDLE);
  assert.equal(r.sessionId, 'a');
  assert.equal(r.liveCount, 1);
});

test('pickActiveSession: sticks to the shown session while it stays active', () => {
  const now = 1_000_000;
  const states = [
    { sessionId: 'a', lastActivity: now - 5_000 },  // shown, still active
    { sessionId: 'b', lastActivity: now - 1_000 },  // slightly more recent
  ];
  // Already showing 'a' and it's still within the idle window → DON'T thrash to b.
  const r = pickActiveSession(states, 'a', now, IDLE);
  assert.equal(r.sessionId, 'a', 'stays on a (no flip-flop while you work in it)');
  assert.equal(r.liveCount, 2);
});

test('pickActiveSession: switches once the shown session goes idle', () => {
  const now = 1_000_000;
  const states = [
    { sessionId: 'a', lastActivity: now - 90_000 }, // shown, now idle (> IDLE)
    { sessionId: 'b', lastActivity: now - 2_000 },  // active elsewhere
  ];
  const r = pickActiveSession(states, 'a', now, IDLE);
  assert.equal(r.sessionId, 'b', 'switches to where you are now active');
  assert.equal(r.liveCount, 1, 'only b is live');
});

test('pickActiveSession: with no prior selection, shows the most-recently-active', () => {
  const now = 1_000_000;
  const states = [
    { sessionId: 'a', lastActivity: now - 30_000 },
    { sessionId: 'b', lastActivity: now - 3_000 },
  ];
  assert.equal(pickActiveSession(states, null, now, IDLE).sessionId, 'b');
});

test('pickActiveSession: all idle → follows the most-recent rather than blanking', () => {
  const now = 1_000_000;
  const states = [
    { sessionId: 'a', lastActivity: now - 200_000 },
    { sessionId: 'b', lastActivity: now - 120_000 },
  ];
  const r = pickActiveSession(states, 'x', now, IDLE);
  assert.equal(r.sessionId, 'b', 'most-recent overall when none are live');
  assert.equal(r.liveCount, 0);
});

test('pickActiveSession: none live → prefers an open (not-closed) session over a fresher closed one', () => {
  // Window B fired SessionEnd (claudeClosed, fresher lastActivity); window A is
  // still open, just quiet. Following B would drag the card stale while A is up.
  const now = 1_000_000;
  const states = [
    { sessionId: 'a', lastActivity: now - 200_000, claudeClosed: false },
    { sessionId: 'b', lastActivity: now - 90_000, claudeClosed: true },
  ];
  const r = pickActiveSession(states, null, now, IDLE);
  assert.equal(r.sessionId, 'a', 'the open-but-idle window wins');
  assert.equal(r.liveCount, 0);
});

// ── throttleDecision (Discord SET_ACTIVITY rate-limit guard) ───────────
const GAP = 4000;

test('throttleDecision: identical hash → skip (wire already shows it)', () => {
  const d = throttleDecision({ hash: 'A', lastSentHash: 'A', lastSentAt: 1000, now: 9_999_999, gapMs: GAP, flushPending: false });
  assert.deepEqual(d, { action: 'skip', waitMs: 0 });
});

test('throttleDecision: first write ever (lastSentAt 0) sends immediately', () => {
  const d = throttleDecision({ hash: 'A', lastSentHash: '', lastSentAt: 0, now: 50_000, gapMs: GAP, flushPending: false });
  assert.equal(d.action, 'send');
});

test('throttleDecision: gap elapsed, nothing queued → send', () => {
  const now = 100_000;
  const d = throttleDecision({ hash: 'B', lastSentHash: 'A', lastSentAt: now - GAP, now, gapMs: GAP, flushPending: false });
  assert.equal(d.action, 'send');
});

test('throttleDecision: inside the gap → defer with the remaining wait', () => {
  const now = 100_000;
  const d = throttleDecision({ hash: 'B', lastSentHash: 'A', lastSentAt: now - 1000, now, gapMs: GAP, flushPending: false });
  assert.equal(d.action, 'defer');
  assert.equal(d.waitMs, GAP - 1000, 'flushes when the gap expires');
});

test('throttleDecision: gap elapsed but a flush is already queued → still defer (no double-send)', () => {
  const now = 100_000;
  const d = throttleDecision({ hash: 'C', lastSentHash: 'A', lastSentAt: now - GAP, now, gapMs: GAP, flushPending: true });
  assert.equal(d.action, 'defer');
  assert.equal(d.waitMs, 0, 'the armed flush fires this tick with the latest payload');
});

test('throttleDecision: a burst coalesces — each change re-defers to the latest, one flush', () => {
  // Simulate the daemon: first change sends (lastSentAt then becomes `base`);
  // the next changes within the gap all defer (the daemon overwrites
  // pendingSend with the latest each time and arms exactly one flush timer).
  const base = 1_000_000;
  const sent = throttleDecision({ hash: 'h1', lastSentHash: '', lastSentAt: 0, now: base, gapMs: GAP, flushPending: false });
  assert.equal(sent.action, 'send');
  let flushPending = false;
  for (let i = 2; i <= 10; i++) {
    const d = throttleDecision({ hash: `h${i}`, lastSentHash: 'h1', lastSentAt: base, now: base + i * 100, gapMs: GAP, flushPending });
    assert.equal(d.action, 'defer', `change ${i} defers rather than hammering Discord`);
    flushPending = true; // the daemon arms exactly one timer for the burst
  }
});

// ── throttleDecision: sliding-window cap ───────────────────────────────
// The per-write gap rides Discord's ~5-per-20s ceiling; the window cap is what
// keeps a 6th write (the one that EMPTIES the presence) from ever going out.
const WINDOW = 20_000;
const MAX = 4;

test('throttleDecision: window cap blocks a gap-eligible write once the window is full', () => {
  const now = 1_000_000;
  // Four writes already in the last 20s — at the cap. The gap has elapsed, so
  // gap-only logic would send; the window cap must defer instead.
  const recentSends = [now - 16_000, now - 12_000, now - 8_000, now - 4_000];
  const d = throttleDecision({
    hash: 'B', lastSentHash: 'A', lastSentAt: now - GAP, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
  });
  assert.equal(d.action, 'defer', 'a 5th write inside the window is held back');
  // Deferred until the oldest in-window write ages out of the 20s window.
  assert.equal(d.waitMs, (now - 16_000) + WINDOW - now, 'waits for the oldest to expire');
});

test('throttleDecision: window with room still sends when the gap allows', () => {
  const now = 1_000_000;
  const recentSends = [now - 18_000, now - 8_000, now - 4_000]; // 3 < MAX
  const d = throttleDecision({
    hash: 'B', lastSentHash: 'A', lastSentAt: now - GAP, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
  });
  assert.equal(d.action, 'send', 'under the cap → the gap governs and we send');
});

test('throttleDecision: writes that aged out of the window do not count toward the cap', () => {
  const now = 1_000_000;
  // Five recent sends but two are already older than the window — only three
  // remain in-window, so we are under the cap and may send.
  const recentSends = [now - 30_000, now - 21_000, now - 9_000, now - 6_000, now - 5_000];
  const d = throttleDecision({
    hash: 'B', lastSentHash: 'A', lastSentAt: now - GAP, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
  });
  assert.equal(d.action, 'send', 'expired writes are not counted');
});

test('throttleDecision: window cap never overrides an identical-hash skip', () => {
  const now = 1_000_000;
  const recentSends = [now - 1, now - 2, now - 3, now - 4]; // full window
  const d = throttleDecision({
    hash: 'A', lastSentHash: 'A', lastSentAt: now - 1, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
  });
  assert.deepEqual(d, { action: 'skip', waitMs: 0 }, 'nothing to send → no wait, no write');
});

test('throttleDecision: the larger of gap-wait and window-wait wins', () => {
  const now = 1_000_000;
  // Window is full and its expiry is far out; the gap also has not elapsed.
  // The decision must wait the longer of the two.
  const recentSends = [now - 2_000, now - 1_500, now - 1_000, now - 500];
  const d = throttleDecision({
    hash: 'B', lastSentHash: 'A', lastSentAt: now - 1_000, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
  });
  const windowWait = (now - 2_000) + WINDOW - now; // 18_000
  assert.equal(d.action, 'defer');
  assert.equal(d.waitMs, windowWait, 'window wait (18s) dominates the 3s gap wait');
});

// ── throttleDecision: keepalive re-assert ──────────────────────────────
// arRPC-style bridges (Vesktop/Equibop/web) lose the activity when their web
// client blips and never replay it — an identical frame skipped forever means
// a card that stays blank while every write is acked (#37). keepaliveMs
// re-opens the skip after that much wire silence.
const KEEPALIVE = 20_000;

test('throttleDecision: keepalive elapsed → identical hash sends again', () => {
  const now = 1_000_000;
  const d = throttleDecision({
    hash: 'A', lastSentHash: 'A', lastSentAt: now - KEEPALIVE, now,
    gapMs: GAP, flushPending: false, keepaliveMs: KEEPALIVE,
  });
  assert.equal(d.action, 'send', 'the wire may have dropped the frame — re-assert it');
});

test('throttleDecision: keepalive not yet due → identical hash still skips', () => {
  const now = 1_000_000;
  const d = throttleDecision({
    hash: 'A', lastSentHash: 'A', lastSentAt: now - KEEPALIVE + 1, now,
    gapMs: GAP, flushPending: false, keepaliveMs: KEEPALIVE,
  });
  assert.deepEqual(d, { action: 'skip', waitMs: 0 });
});

test('throttleDecision: keepalive omitted or 0 keeps the pure skip (back-compat)', () => {
  const now = 9_999_999;
  const omitted = throttleDecision({ hash: 'A', lastSentHash: 'A', lastSentAt: 1000, now, gapMs: GAP, flushPending: false });
  assert.deepEqual(omitted, { action: 'skip', waitMs: 0 });
  const zero = throttleDecision({ hash: 'A', lastSentHash: 'A', lastSentAt: 1000, now, gapMs: GAP, flushPending: false, keepaliveMs: 0 });
  assert.deepEqual(zero, { action: 'skip', waitMs: 0 });
});

test('throttleDecision: a keepalive re-assert still respects the window cap', () => {
  const now = 1_000_000;
  // Due for a keepalive, but the window is at the cap — the re-assert must
  // queue behind the rate limit like any other write, never breach it.
  const recentSends = [now - 19_000, now - 18_000, now - 2_000, now - 1_000];
  const d = throttleDecision({
    hash: 'A', lastSentHash: 'A', lastSentAt: now - KEEPALIVE, now,
    gapMs: GAP, flushPending: false, recentSends, windowMs: WINDOW, maxPerWindow: MAX,
    keepaliveMs: KEEPALIVE,
  });
  assert.equal(d.action, 'defer', 'keepalive is subject to the same cap');
});

test('throttleDecision: keepalive never fires before the first successful write', () => {
  // lastSentAt 0 + identical hash can only mean a fresh daemon whose state
  // matches the empty sentinel — nothing is on the wire to re-assert.
  const d = throttleDecision({
    hash: '', lastSentHash: '', lastSentAt: 0, now: 9_999_999,
    gapMs: GAP, flushPending: false, keepaliveMs: KEEPALIVE,
  });
  assert.deepEqual(d, { action: 'skip', waitMs: 0 });
});

// ── reconnectPlan (Discord reconnect pacing) ───────────────────────────
// Walk the plan the way the daemon does: feed nextDelayMs back in.
function walk(absent, steps) {
  const waits = [];
  let delayMs = RECONNECT_BASE_MS;
  for (let i = 0; i < steps; i++) {
    const p = reconnectPlan({ delayMs, absent, rand: 0.5 }); // 0.5 → no jitter
    waits.push(p.waitMs);
    delayMs = p.nextDelayMs;
  }
  return waits;
}

test('reconnectPlan: Discord not running polls fast forever', () => {
  // Opening Discord after Claude Code must show presence within ~15s, not
  // after a 5-minute backoff.
  const waits = walk(true, 12);
  assert.deepEqual(waits.slice(0, 3), [5_000, 10_000, 15_000]);
  assert.ok(waits.every((w) => w <= RECONNECT_ABSENT_CAP_MS));
  assert.equal(waits.at(-1), RECONNECT_ABSENT_CAP_MS);
});

test('reconnectPlan: a failing live client backs off to the cap', () => {
  const waits = walk(false, 10);
  assert.deepEqual(waits.slice(0, 4), [5_000, 10_000, 20_000, 40_000]);
  assert.equal(waits.at(-1), RECONNECT_CAP_MS);
});

test('reconnectPlan: a long backoff collapses once Discord is simply absent', () => {
  // Client crashed mid-backoff: the next probe finds no socket at all.
  const p = reconnectPlan({ delayMs: RECONNECT_CAP_MS, absent: true, rand: 0.5 });
  assert.equal(p.waitMs, RECONNECT_ABSENT_CAP_MS);
  assert.equal(p.nextDelayMs, RECONNECT_ABSENT_CAP_MS);
});

test('reconnectPlan: jitter stays within ±30% and never below base', () => {
  assert.equal(reconnectPlan({ delayMs: 10_000, absent: false, rand: 0 }).waitMs, 7_000);
  assert.equal(reconnectPlan({ delayMs: 10_000, absent: false, rand: 1 }).waitMs, 13_000);
  assert.equal(reconnectPlan({ delayMs: 0, absent: true, rand: 0.5 }).waitMs, RECONNECT_BASE_MS);
});

test('sanitizeActivity: drops fields Discord would reject the whole write over', async () => {
  const { sanitizeActivity } = await import('../src/presence.js');
  const out = sanitizeActivity({
    name: 'Claude Code', details: ' x ', state: 'ok state', largeImageText: '',
    buttons: [{ label: 'Repo', url: '' }, { label: '', url: 'https://a.b' }, { label: 'Site', url: 'https://claude-rpc.com' }],
  });
  assert.deepEqual(out, { name: 'Claude Code', state: 'ok state', buttons: [{ label: 'Site', url: 'https://claude-rpc.com' }] });
  assert.equal(sanitizeActivity({ buttons: [{ label: 'a', url: 'javascript:x' }] }).buttons, undefined);
});

test('sanitizeActivity: clamps by code point, never leaving a lone surrogate', async () => {
  const { sanitizeActivity } = await import('../src/presence.js');
  const s = sanitizeActivity({ details: 'a'.repeat(127) + '\u{1F600}\u{1F600}' }).details;
  assert.equal(Array.from(s).length, 128);
  assert.equal(s.at(-1), '\u{1F600}'.at(-1));
  assert.ok(!/[\uD800-\uDBFF]$/.test(s));
});

test('activityErrorKind: coarse, non-identifying classes', async () => {
  const { activityErrorKind } = await import('../src/presence.js');
  assert.equal(activityErrorKind({ code: 'ETIMEDOUT' }), 'timeout');
  assert.equal(activityErrorKind({ code: 4000 }), 'discord:4000');
  assert.equal(activityErrorKind({ code: 1000 }, { bareCard: true }), 'discord:1000:bare');
  assert.equal(activityErrorKind({ code: 'EPIPE' }), 'epipe');
  assert.equal(activityErrorKind(new Error('/home/me/secret')), 'other');
});

test('sanitizeActivity: drops bad image keys, type, timestamp and party instead of failing the write', async () => {
  const { sanitizeActivity } = await import('../src/presence.js');
  const out = sanitizeActivity({
    name: 'Claude Code', details: 'ok details', largeImageKey: '  ', smallImageKey: 'https://x/' + 'a'.repeat(300), smallImageText: 'hint',
    type: 4, startTimestamp: -5, partyId: 'claude-rpc', partySize: 3, partyMax: 2,
  });
  assert.deepEqual(out, { name: 'Claude Code', details: 'ok details', partyId: 'claude-rpc' });
  const ok = sanitizeActivity({ largeImageKey: 'opus', type: 3, startTimestamp: 1700000000000, partySize: 2, partyMax: 2 });
  assert.deepEqual(ok, { largeImageKey: 'opus', type: 3, startTimestamp: 1700000000000, partySize: 2, partyMax: 2 });
});

test('safeActivity: keeps only plain text + timer', async () => {
  const { safeActivity } = await import('../src/presence.js');
  assert.deepEqual(safeActivity({ name: 'Claude Code', details: 'd1', state: 's1', startTimestamp: 5, largeImageKey: 'x', buttons: [], partySize: 2 }),
    { name: 'Claude Code', details: 'd1', state: 's1', startTimestamp: 5 });
});

test('activityErrorField: only whitelisted field names, never message text', async () => {
  const { activityErrorField } = await import('../src/presence.js');
  const e = { code: 4000, message: 'child "activity" fails because [child "assets" fails because [child "large_image" fails because ["large_image" length must be less than or equal to 256 characters long]]]' };
  assert.equal(activityErrorField(e), 'assets.large_image');
  assert.equal(activityErrorField({ code: 1000, message: 'Unknown Error' }), null);
  assert.equal(activityErrorField({ message: '/home/secret/project state' }), 'state');
  assert.equal(activityErrorField(null), null);
});

test('dropUnknownImages: our own app only ever gets picture URLs', async () => {
  const { dropUnknownImages } = await import('../src/presence.js');
  const { DEFAULT_CONFIG } = await import('../src/default-config.js');
  const url = 'https://claude-rpc.com/img/clawd/clawd-sleeping.gif';
  const card = { details: 'x', largeImageKey: url, largeImageText: 'big', smallImageKey: 'working', smallImageText: 'small' };
  assert.deepEqual(dropUnknownImages(card, DEFAULT_CONFIG.clientId), { details: 'x', largeImageKey: url, largeImageText: 'big' });
  assert.deepEqual(dropUnknownImages({ smallImageKey: url, smallImageText: 'me' }, DEFAULT_CONFIG.clientId), { smallImageKey: url, smallImageText: 'me' });
  assert.deepEqual(dropUnknownImages(card, '42'), card, "someone's own app may have that picture");
});

test('a failed picture fetch is told apart from a bad card, and only the pictures go', async () => {
  const { isPictureFailure, withoutPictures } = await import('../src/presence.js');
  const card = { details: 'x', largeImageKey: 'https://x/y.gif', largeImageText: 'big', buttons: [{ label: 'a', url: 'https://x' }] };
  assert.equal(isPictureFailure(1000, card), true);
  assert.equal(isPictureFailure(4000, card), false, 'Discord named a real problem');
  assert.deepEqual(withoutPictures(card), { details: 'x', buttons: card.buttons });
  assert.equal(isPictureFailure(1000, withoutPictures(card)), false, 'no picture to blame');
});

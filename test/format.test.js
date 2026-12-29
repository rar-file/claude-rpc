// applyIdle and buildVars — the two functions every push tick depends on.
// applyIdle decides what the visible status is; buildVars produces the
// template-substitution table. Bugs here = wrong card text or stuck states.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { applyIdle, applyShipped, buildVars, fillTemplate, framePasses } = await import('../src/format.js');
// buildVars keys "today" via scanner's dayKey (LOCAL date). Fixtures must use
// the same helper, not a UTC ISO slice — otherwise on a runner east of UTC the
// local day and the UTC day differ and the fixture entry is never matched.
const { dayKey } = await import('../src/scanner.js');

const now = () => Date.now();

function baseState(overrides = {}) {
  return {
    sessionStart: now(),
    lastActivity: now(),
    status: 'working',
    cwd: '/tmp/proj',
    model: 'claude-opus-4-7',
    messages: 1,
    tools: 1,
    filesEdited: [],
    filesRead: [],
    filesOpened: [],
    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 },
    toolBreakdown: {},
    claudeClosed: false,
    ...overrides,
  };
}

// ── applyIdle ──────────────────────────────────────────────────────────

test('applyIdle: claudeClosed=true returns stale immediately', () => {
  const s = baseState({ claudeClosed: true, lastActivity: now() });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'stale');
  assert.equal(r.cwd, '');
  assert.equal(r.messages, 0);
  assert.equal(r.currentTool, null);
  assert.equal(r.claudeClosed, true, 'flag preserved through subsequent ticks');
});

test('applyIdle: claudeClosed defers to a live SIBLING in a different cwd', () => {
  // Session in /tmp/proj just closed (SessionEnd → claudeClosed), but a sibling
  // is mid-work in /tmp/other — adopt it instead of blanking the card.
  const s = baseState({ claudeClosed: true, cwd: '/tmp/proj',
    liveSessions: [{ cwd: '/tmp/other', mtime: now() - 5_000 }] });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'working', 'borrows the live sibling');
  assert.equal(r.cwd, '/tmp/other');
});

test('applyIdle: claudeClosed yields to a same-cwd transcript written well after the close', () => {
  const s = baseState({ claudeClosed: true, cwd: '/tmp/proj', lastActivity: now() - 60_000,
    liveSessions: [{ cwd: '/tmp/proj', mtime: now() }] });
  assert.equal(applyIdle(s).status, 'working');
});

test('applyIdle: claudeClosed still wipes when the only live transcript is the closed one', () => {
  // The just-closed session's own transcript is briefly still fresh (same cwd) —
  // it must NOT keep the card up.
  const s = baseState({ claudeClosed: true, cwd: '/tmp/proj',
    liveSessions: [{ cwd: '/tmp/proj', mtime: now() - 2_000 }] });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'stale', 'single-session close still clears');
});

test('applyIdle: an idle hooked session yields to a live transcript written after its last hook', () => {
  const s = baseState({ status: 'idle', cwd: '/tmp/proj', lastActivity: now() - 40_000,
    liveSessions: [{ cwd: '/tmp/unhooked', mtime: now() - 3_000 }] });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'working');
  assert.equal(r.cwd, '/tmp/unhooked');
});

test('applyIdle: idle stays idle when the live transcript is its own last turn', () => {
  const s = baseState({ status: 'idle', cwd: '/tmp/proj', lastActivity: now() - 20_000,
    liveSessions: [{ cwd: '/tmp/proj', mtime: now() - 18_000 }] });
  assert.equal(applyIdle(s, { staleSessionMin: 5 }).status, 'idle');
});

test('applyIdle: working stays working with fresh activity', () => {
  const s = baseState({ status: 'working' });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'working');
});

test('applyIdle: a running subagent keeps the session working past the idle timeout', () => {
  // Background subagent: main Stop ran long ago, no hook events, no top-level
  // transcript activity — the agent itself is still running.
  const s = baseState({
    status: 'working',
    lastActivity: now() - 10 * 60_000,
    liveSessions: [],
    claudeProcessAlive: true,
    activeSubagents: { a1: { type: 'Explore', startedAt: now() - 10 * 60_000, lastSeen: now() - 2 * 60_000 } },
  });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'working', 'active subagent holds working (not idle/stale)');
});

test('applyIdle: a running subagent revives idle and notification-expired states as working', () => {
  const active = { a1: { type: 'Explore', startedAt: now() - 5_000, lastSeen: now() - 1_000 } };
  const idle = baseState({ status: 'idle', lastActivity: now() - 30_000, liveSessions: [], claudeProcessAlive: true, activeSubagents: active });
  assert.equal(applyIdle(idle, { staleSessionMin: 5 }).status, 'working');
  const notif = baseState({ status: 'notification', lastNotification: now() - 30_000, claudeProcessAlive: true, activeSubagents: active });
  assert.equal(applyIdle(notif, { notificationWindowSec: 8, staleSessionMin: 5 }).status, 'working');
});

test('applyIdle: closing the terminal clears the card even with a subagent still recorded', () => {
  const activeSubagents = { a1: { type: 'Explore', startedAt: now() - 7 * 60_000, lastSeen: now() - 6 * 60_000 } };
  for (const claudeProcessAlive of [false, null]) {
    const s = baseState({ status: 'working', lastActivity: now() - 6 * 60_000, liveSessions: [], claudeProcessAlive, activeSubagents });
    assert.equal(applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 }).status, 'stale');
  }
});

test('applyIdle: an expired subagent entry stops holding the session working', () => {
  const s = baseState({
    status: 'working',
    lastActivity: now() - 2 * 60_000,
    liveSessions: [],
    claudeProcessAlive: true,
    // last hook from this subagent was over an hour ago → assumed dead.
    activeSubagents: { a1: { type: 'Explore', startedAt: now() - 3 * 60 * 60_000, lastSeen: now() - 2 * 60 * 60_000 } },
  });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'idle');
});

test('applyIdle: notification expires after window', () => {
  const past = now() - 30_000;
  const s = baseState({ status: 'notification', lastNotification: past });
  const r = applyIdle(s, { notificationWindowSec: 8, staleSessionMin: 5 });
  assert.notEqual(r.status, 'notification', 'should fall through after window');
});

test('applyIdle: notification→idle wipes current-activity slots', () => {
  const s = baseState({
    status: 'notification',
    lastNotification: now() - 30_000, // past the 8s window
    lastActivity: now() - 1_000,      // fresh → lands on idle, not stale
    currentTool: 'Bash', currentFile: 'a.js',
    filesEdited: ['a.js'], filesRead: ['b.js'], filesOpened: ['c.js'],
    liveSessions: [{ cwd: '/tmp/proj', mtime: now() }],
  });
  const r = applyIdle(s, { notificationWindowSec: 8, idleThresholdSec: 60, staleSessionMin: 5 });
  assert.equal(r.status, 'idle');
  assert.equal(r.currentTool, null);
  assert.equal(r.currentFile, null);
  assert.deepEqual(r.filesEdited, [], 'stale file list cleared on idle');
  assert.deepEqual(r.filesRead, []);
  assert.deepEqual(r.filesOpened, []);
});

test('applyIdle: stale when no activity AND no live sessions', () => {
  const past = now() - 10 * 60 * 1000; // 10 minutes ago
  const s = baseState({ lastActivity: past, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'stale');
});

test('applyIdle: borrows live transcript when local state stale', () => {
  const past = now() - 10 * 60 * 1000;
  const recent = now() - 30_000;
  const s = baseState({
    lastActivity: past,
    liveSessions: [{ cwd: '/tmp/other', mtime: recent }],
  });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'working', 'should resurrect from disk activity');
  assert.equal(r.cwd, '/tmp/other');
});

test('applyIdle: respects legacy state with no claudeClosed field', () => {
  const s = baseState();
  delete s.claudeClosed;
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'working', 'undefined flag is falsy, no crash');
});

// ── close-detection: fast clear vs idle-when-open (v0.9.1 default flip) ──
//
// SessionEnd doesn't fire on terminal-close / force-quit / crash, so "no
// transcripts are being written to disk" is the only passive signal that
// Claude Code is gone. DEFAULT (idleWhenOpen omitted/false): clear within
// ~90-120s of the transcript going quiet — closing the terminal shouldn't
// leave a card up for 5 minutes. Opt in with idleWhenOpen:true to instead
// linger as 'idle' until the staleMs backstop (keeps the card up through
// short pauses with the terminal still open).

test('applyIdle: status=idle + no live sessions → stale by default (fast clear)', () => {
  const s = baseState({ status: 'idle', lastActivity: now() - 30_000, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'stale', 'no transcripts ≡ Claude gone → clear');
  assert.equal(r.cwd, '', 'cwd wiped so {project} stops leaking');
});

test('applyIdle: status=idle + no live sessions + idleWhenOpen:true → stays idle', () => {
  const s = baseState({ status: 'idle', lastActivity: now() - 30_000, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60, idleWhenOpen: true });
  assert.equal(r.status, 'idle', 'opt-in keeps the card up through a pause');
});

test('applyIdle: status=idle WITH live sessions stays idle (even by default)', () => {
  const recent = now() - 30_000;
  const s = baseState({ status: 'idle', lastActivity: now() - 30_000,
    liveSessions: [{ cwd: '/p', mtime: recent }] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'idle', 'a live transcript means the user is still here');
});

test('applyIdle: working past idleMs + no live sessions → stale by default', () => {
  const past = now() - 90_000; // 90s ago, past idleMs=60s but well under staleMs=5min
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'stale', 'no transcripts → clear without waiting staleMs');
  assert.equal(r.cwd, '');
});

test('applyIdle: working past idleMs + no live sessions + idleWhenOpen:true → idle', () => {
  const past = now() - 90_000;
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60, idleWhenOpen: true });
  assert.equal(r.status, 'idle', 'opt-in: drops to idle instead of clearing');
});

test('applyIdle: dormant past staleMs → stale even with idleWhenOpen:true', () => {
  const past = now() - 6 * 60_000; // 6min, past staleMs=5min
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60, idleWhenOpen: true });
  assert.equal(r.status, 'stale', 'dormancy backstop clears even the opt-in idle-stay');
  assert.equal(r.cwd, '');
});

test('applyIdle: working past idleMs + live sessions present → idle (not stale)', () => {
  const past = now() - 90_000;
  const recent = now() - 30_000;
  const s = baseState({ status: 'working', lastActivity: past,
    liveSessions: [{ cwd: '/p', mtime: recent }] });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  // liveAgeMs (30s) <= idleMs (60s) → keep working, transcript is hot.
  assert.equal(r.status, 'working');
});

// ── OS-level process liveness (claudeProcessAlive, injected by the daemon) ──
//
// Transcripts and hooks both go silent when the user simply stops typing, so
// every "no live transcripts → stale" path was indistinguishable from a closed
// terminal — an open-but-untouched session cleared the card after
// staleSessionMin. claudeProcessAlive===true is the OS's answer: Claude Code
// is up, so quiet means 'idle', never 'stale'. Anything but true (false /
// null / absent) must leave the historical behavior untouched.

test('applyIdle: dormant past staleMs + process alive → idle, not stale', () => {
  const past = now() - 6 * 60_000; // past staleMs=5min, no transcripts anywhere
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [],
    claudeProcessAlive: true, currentTool: 'Bash', currentFile: 'x.js' });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'idle', 'process is up → user just walked away');
  assert.equal(r.cwd, '/tmp/proj', 'cwd kept so the card can say "Idle in proj"');
  assert.equal(r.currentTool, null, 'stale current-activity slots still wiped');
  assert.equal(r.currentFile, null);
});

test('applyIdle: status=idle + no live sessions + process alive → stays idle (default config)', () => {
  const s = baseState({ status: 'idle', lastActivity: now() - 30_000, liveSessions: [],
    claudeProcessAlive: true });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'idle', 'confirmed process beats the no-transcript heuristic');
});

test('applyIdle: working past idleMs + no live sessions + process alive → idle, not stale', () => {
  const past = now() - 90_000;
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [],
    claudeProcessAlive: true });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60 });
  assert.equal(r.status, 'idle');
});

test('applyIdle: process CONFIRMED gone (false) keeps historical behavior', () => {
  // false must behave exactly like the flag being absent — the stale paths run.
  const past = now() - 6 * 60_000;
  const s = baseState({ status: 'working', lastActivity: past, liveSessions: [],
    claudeProcessAlive: false });
  const r = applyIdle(s, { staleSessionMin: 5, idleThresholdSec: 60, idleWhenOpen: true });
  assert.equal(r.status, 'stale');
  assert.equal(r.cwd, '');
});

test('applyIdle: process alive does NOT override the authoritative SessionEnd close', () => {
  // SessionEnd said this session is over; another Claude window being open is
  // handled by per-session states / sibling borrow, not by resurrecting this one.
  const s = baseState({ claudeClosed: true, claudeProcessAlive: true, liveSessions: [] });
  const r = applyIdle(s, { staleSessionMin: 5 });
  assert.equal(r.status, 'stale');
});

// ── username-leak suppression (v0.6.2) ─────────────────────────────────

test('buildVars: cwd === home dir suppresses the username', () => {
  const origHome = process.env.HOME;
  const origUser = process.env.USER;
  process.env.HOME = '/home/lucas';
  process.env.USER = 'lucas';
  try {
    const s = baseState({ cwd: '/home/lucas' });
    const v = buildVars(s, { appName: 'Claude Code' }, {});
    assert.equal(v.project, 'Claude Code', 'home-dir cwd renders as appName');
    assert.notEqual(v.project, 'lucas', 'username never appears');
    assert.equal(v.cwd, '', 'raw cwd also suppressed (custom templates use {cwd})');
  } finally {
    process.env.HOME = origHome;
    process.env.USER = origUser;
  }
});

test('buildVars: basename(cwd) matching $USER also triggers suppression', () => {
  const origUser = process.env.USER;
  process.env.USER = 'lucas';
  try {
    const s = baseState({ cwd: '/anywhere/else/lucas' });
    const v = buildVars(s, { appName: 'Claude Code' }, {});
    assert.equal(v.project, 'Claude Code');
  } finally {
    process.env.USER = origUser;
  }
});

test('buildVars: real project name unaffected by the leak check', () => {
  const origUser = process.env.USER;
  process.env.USER = 'lucas';
  try {
    const s = baseState({ cwd: '/home/lucas/my-project' });
    const v = buildVars(s, {}, {});
    assert.equal(v.project, 'my-project');
    assert.equal(v.cwd, '/home/lucas/my-project');
  } finally {
    process.env.USER = origUser;
  }
});

test('buildVars: Windows-style USERPROFILE triggers suppression', () => {
  const origProfile = process.env.USERPROFILE;
  const origUsername = process.env.USERNAME;
  process.env.USERPROFILE = 'C:\\Users\\lucas';
  process.env.USERNAME = 'lucas';
  try {
    const s = baseState({ cwd: 'C:\\Users\\lucas' });
    const v = buildVars(s, {}, {});
    assert.equal(v.project, 'Claude Code', 'Windows home dir suppressed');
  } finally {
    process.env.USERPROFILE = origProfile;
    process.env.USERNAME = origUsername;
  }
});

// ── buildVars ──────────────────────────────────────────────────────────

test('buildVars: produces core session vars', () => {
  const s = baseState({ currentTool: 'Edit', currentFile: 'src/scanner.js' });
  const vars = buildVars(s, { appName: 'Claude Code' }, {});
  assert.equal(vars.project, 'proj');
  assert.equal(vars.modelPretty, 'Opus 4.7');
  assert.equal(vars.currentToolPretty, 'Edit');
  assert.equal(vars.currentFilePretty, 'src/scanner.js');
  assert.equal(vars.messages, 1);
  assert.equal(vars.appName, 'Claude Code');
});

test('buildVars: derives fileLang/fileExt from currentFile', () => {
  const s = baseState({ currentFile: 'src/foo/bar.tsx' });
  const vars = buildVars(s, {}, {});
  assert.equal(vars.fileExt, '.tsx');
  assert.equal(vars.fileLang, 'TypeScript');
  assert.equal(vars.fileLangUpper, 'TYPESCRIPT');
  assert.equal(vars.dirName, 'foo');
});

test('buildVars: token total includes cache', () => {
  const s = baseState({
    tokens: { input: 100, output: 50, cacheRead: 20, cacheWrite: 5 },
  });
  const vars = buildVars(s, {}, {});
  assert.equal(vars.tokens, 175, 'grand total includes all four buckets');
});

test('buildVars: aggregate vars zeroed when no aggregate', () => {
  const vars = buildVars(baseState(), {}, null);
  assert.equal(vars.allSessions, 0);
  assert.equal(vars.allHours, '0h');
  // Empty streak renders as "no streak" (the friendly fallback) rather than
  // a literal "0 days" — better for the card.
  assert.equal(vars.streakLabel, 'no streak');
});

// ── fillTemplate ───────────────────────────────────────────────────────

test('fillTemplate: substitutes known vars', () => {
  const out = fillTemplate('Hello {name}!', { name: 'world' });
  assert.equal(out, 'Hello world!');
});

test('fillTemplate: leaves unknown vars as-is', () => {
  const out = fillTemplate('Hello {unknown}', { name: 'world' });
  assert.equal(out, 'Hello {unknown}');
});

test('fillTemplate: passes non-string through', () => {
  assert.equal(fillTemplate(null, {}), null);
  assert.equal(fillTemplate(undefined, {}), undefined);
  assert.equal(fillTemplate(42, {}), 42);
});

test('fillTemplate: collapses orphan separators from empty vars', () => {
  // Bash has no file_path → currentFilePretty empty. tokensLabel empty
  // before any tokens accrue. The naive substitution would yield
  // "Bash ·  · " — the collapse turns that into just "Bash".
  const tpl = '{tool} · {file} · {tokens}';
  assert.equal(fillTemplate(tpl, { tool: 'Bash', file: '', tokens: '' }), 'Bash');
  assert.equal(fillTemplate(tpl, { tool: 'Bash', file: '', tokens: '2.3k tokens' }),
    'Bash · 2.3k tokens');
  assert.equal(fillTemplate(tpl, { tool: 'Edit', file: 'src/foo.js', tokens: '2.3k tokens' }),
    'Edit · src/foo.js · 2.3k tokens');
});

test('fillTemplate: template with no `·` is unchanged', () => {
  // The collapse only runs on `·`-separated templates so non-separator
  // templates pass through untouched (no accidental whitespace munging).
  assert.equal(fillTemplate('Hello {name}', { name: 'world' }), 'Hello world');
  assert.equal(fillTemplate('  spaces  preserved  ', {}), '  spaces  preserved  ');
});

test('buildVars: tokensLabel is empty when sessionTokens=0', () => {
  // The reason "Bash · · 0 tokens" used to render. tokensLabel now hides
  // the metric until it's meaningful.
  const s = baseState({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  const v = buildVars(s, {}, {});
  assert.equal(v.tokensLabel, '');
});

test('buildVars: tokensLabel renders "X tokens" when present', () => {
  const s = baseState({ tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 } });
  const v = buildVars(s, {}, {});
  assert.match(v.tokensLabel, /1\.5k tokens$/);
});

// ── compaction vars (v0.7) ─────────────────────────────────────────────

test('buildVars: compactTriggerLabel humanizes the trigger', () => {
  assert.equal(
    buildVars(baseState({ status: 'compacting', compactTrigger: 'auto' }), {}, {}).compactTriggerLabel,
    'auto-compaction',
  );
  assert.equal(
    buildVars(baseState({ status: 'compacting', compactTrigger: 'manual' }), {}, {}).compactTriggerLabel,
    'manual compaction',
  );
  // No trigger info still produces a usable label (avoids "Compacting · " orphans).
  assert.equal(
    buildVars(baseState({ status: 'compacting' }), {}, {}).compactTriggerLabel,
    'context squeeze',
  );
});

test('buildVars: compactMs measures elapsed since PreCompact', () => {
  const startedAt = Date.now() - 12_000;
  const v = buildVars(baseState({ status: 'compacting', compactStartedAt: startedAt }), {}, {});
  assert.ok(v.compactMs >= 11_000 && v.compactMs <= 13_000, 'elapsed within window');
  assert.match(v.compactDuration, /^12s$|^11s$|^13s$/, 'fmtDuration rendered the seconds');
});

test('buildVars: compactDuration empty when no compaction active', () => {
  const v = buildVars(baseState({ status: 'working', compactStartedAt: null }), {}, {});
  assert.equal(v.compactDuration, '', 'empty so it collapses out of templates');
  assert.equal(v.compactMs, 0);
});

test('buildVars: statusVerbose handles compacting', () => {
  const v = buildVars(baseState({ status: 'compacting' }), {}, {});
  assert.equal(v.statusVerbose, 'Compacting context');
});

// ── tool-duration spotlight (v0.7) ─────────────────────────────────────

const { fmtToolElapsed } = await import('../src/format.js');

test('fmtToolElapsed: sub-minute → bare seconds', () => {
  assert.equal(fmtToolElapsed(0), '');
  assert.equal(fmtToolElapsed(5_000), '5s');
  assert.equal(fmtToolElapsed(45_000), '45s');
  assert.equal(fmtToolElapsed(59_999), '59s');
});

test('fmtToolElapsed: sub-10min → decimal minutes', () => {
  assert.equal(fmtToolElapsed(60_000), '1.0min');
  assert.equal(fmtToolElapsed(90_000), '1.5min');
  assert.equal(fmtToolElapsed(150_000), '2.5min');
});

test('fmtToolElapsed: ≥10min → integer minutes', () => {
  assert.equal(fmtToolElapsed(600_000), '10min');
  assert.equal(fmtToolElapsed(900_000), '15min');
});

test('fmtToolElapsed: hour+ → "Xh Ym"', () => {
  assert.equal(fmtToolElapsed(3_600_000), '1h 0m');
  assert.equal(fmtToolElapsed(3_660_000), '1h 1m');
  assert.equal(fmtToolElapsed(7_200_000), '2h 0m');
});

test('buildVars: toolElapsed empty under 5s threshold', () => {
  const s = baseState({ status: 'working', toolStartedAt: Date.now() - 2_000 });
  const v = buildVars(s, {}, {});
  assert.equal(v.toolElapsed, '', 'quick tools never flicker on the card');
});

test('buildVars: toolElapsed populated past threshold', () => {
  const s = baseState({ status: 'working', toolStartedAt: Date.now() - 30_000 });
  const v = buildVars(s, {}, {});
  assert.match(v.toolElapsed, /^(2[89]|3[01])s$/, 'rendered seconds');
});

test('buildVars: toolElapsed empty when not working', () => {
  const s = baseState({ status: 'idle', toolStartedAt: Date.now() - 30_000 });
  const v = buildVars(s, {}, {});
  assert.equal(v.toolElapsed, '', 'idle state suppresses the timer');
});

// ── just-shipped overlay (v0.7) ────────────────────────────────────────

test('applyShipped: within window promotes status to shipped', () => {
  const s = baseState({ status: 'idle', justShipped: Date.now() - 10_000, justShippedKind: 'push' });
  const r = applyShipped(s, { shippedFrameSec: 60 });
  assert.equal(r.status, 'shipped');
});

test('applyShipped: past window falls back to underlying status', () => {
  const s = baseState({ status: 'idle', justShipped: Date.now() - 120_000, justShippedKind: 'push' });
  const r = applyShipped(s, { shippedFrameSec: 60 });
  assert.equal(r.status, 'idle', 'expired overlay leaves state unchanged');
});

test('applyShipped: stale always wins (no celebration when Claude is closed)', () => {
  const s = baseState({ status: 'stale', justShipped: Date.now() - 5_000, justShippedKind: 'push' });
  const r = applyShipped(s, { shippedFrameSec: 60 });
  assert.equal(r.status, 'stale');
});

test('applyShipped: no justShipped is a no-op', () => {
  const s = baseState({ status: 'working' });
  const r = applyShipped(s, { shippedFrameSec: 60 });
  assert.equal(r, s, 'returns the same object reference');
});

test('applyShipped: respects custom shippedFrameSec', () => {
  const s = baseState({ status: 'idle', justShipped: Date.now() - 20_000, justShippedKind: 'push' });
  // Window of 10s — 20s ago already expired.
  assert.equal(applyShipped(s, { shippedFrameSec: 10 }).status, 'idle');
  // Window of 30s — 20s ago still in.
  assert.equal(applyShipped(s, { shippedFrameSec: 30 }).status, 'shipped');
});

test('buildVars: justShippedLabel renders branch-aware verb', () => {
  const push = baseState({ justShippedKind: 'push', justShippedBranch: 'main' });
  assert.equal(buildVars(push, {}, {}).justShippedLabel, 'Pushed to main');

  const commit = baseState({ justShippedKind: 'commit', justShippedBranch: 'feat/x' });
  assert.equal(buildVars(commit, {}, {}).justShippedLabel, 'Committed on feat/x');

  // Detached HEAD / unknown branch — falls back to a bare verb.
  const detached = baseState({ justShippedKind: 'push', justShippedBranch: null });
  assert.equal(buildVars(detached, {}, {}).justShippedLabel, 'Pushed');

  // No kind set — empty (so the `·` collapse hides it in templates).
  assert.equal(buildVars(baseState(), {}, {}).justShippedLabel, '');
});

test('buildVars: lastCommit aliases justShippedSubject', () => {
  const s = baseState({ justShippedSubject: 'wire compaction frame' });
  assert.equal(buildVars(s, {}, {}).lastCommit, 'wire compaction frame');
});

// ── framePasses ────────────────────────────────────────────────────────

test('framePasses: no requires → always true', () => {
  assert.equal(framePasses({}, {}), true);
});

test('framePasses: requires array fails on any empty/zero value', () => {
  const vars = { a: 1, b: 0, c: '' };
  assert.equal(framePasses({ requires: 'a' }, vars), true);
  assert.equal(framePasses({ requires: 'b' }, vars), false, 'zero is falsy');
  assert.equal(framePasses({ requires: 'c' }, vars), false, 'empty string is falsy');
  assert.equal(framePasses({ requires: ['a', 'b'] }, vars), false, 'any falsy fails');
});

test('framePasses: em-dash counts as falsy (used for empty fallbacks)', () => {
  assert.equal(framePasses({ requires: 'x' }, { x: '—' }), false);
});

// ── humanModel / humanTool / humanProject ──────────────────────────────

const { humanModel, humanTool, humanProject, fmtNum, fmtDuration, fmtHours, plural } =
  await import('../src/format.js');

test('humanModel maps version-tagged ids to friendly names', () => {
  assert.equal(humanModel('claude-opus-4-7'), 'Opus 4.7');
  assert.equal(humanModel('claude-mythos-5-1'), 'Mythos 5.1');
  assert.equal(humanModel('claude-mythos'), 'Mythos');
  assert.equal(humanModel('claude-sonnet-4-6-20250514'), 'Sonnet 4.6');
  assert.equal(humanModel('claude-haiku-4-5'), 'Haiku 4.5');
});

test('humanModel falls back to tier-only when no version', () => {
  assert.equal(humanModel('claude-opus'), 'Opus');
  assert.equal(humanModel('unknown-model'), 'Claude');
  assert.equal(humanModel(''), 'Claude');
  assert.equal(humanModel(null), 'Claude');
});

test('humanTool strips MCP prefix and exposes server:action', () => {
  assert.equal(humanTool('mcp__claude_ai_Vercel__deploy_to_vercel'), 'Vercel:deploy_to_vercel');
  assert.equal(humanTool('mcp__github__list'), 'github:list');
  assert.equal(humanTool('Edit'), 'Edit');
  assert.equal(humanTool(''), '');
  assert.equal(humanTool(null), '');
});

test('humanProject strips date suffixes and slug shapes', () => {
  assert.equal(humanProject('/home/user/projects/my-app'), 'my-app');
  assert.equal(humanProject('archive-2026-04-25T185311Z'), 'archive');
  // Claude Code's slugs replace `/` with `-`, so a slug-shaped string
  // gets last-segment treatment. (Hyphenated project names like `my-app`
  // become ambiguous in this shape — see scanner.cleanProjectName for
  // the matching round-trip on the wire.)
  assert.equal(humanProject('-home-alice-projects-foo'), 'foo');
  assert.equal(humanProject(''), '');
});

test('fmtNum scales by suffix', () => {
  assert.equal(fmtNum(0), '0');
  assert.equal(fmtNum(999), '999');
  assert.equal(fmtNum(1500), '1.5k');
  assert.equal(fmtNum(1_500_000), '1.50M');
  assert.match(fmtNum(2_500_000_000), /^2\.\d+B$/);
  // Tier-boundary rounding: must promote, not render "1000.0k" / "1000.00M".
  assert.equal(fmtNum(999_999), '1.00M');
  assert.equal(fmtNum(999_999_999), '1.00B');
  // Community totals passed 1e12: "5.26T", not "5261.86B".
  assert.equal(fmtNum(5_261_861_234_567), '5.26T');
  assert.equal(fmtNum(999_999_999_999), '1.00T');
  // Negatives keep their sign (canonical fmt.js behaviour; the heatmap
  // local copy is pinned separately in test/heatmap.test.js).
  assert.equal(fmtNum(-1500), '-1.5k');
  assert.equal(fmtNum(-999), '-999');
});

test('fmtDuration uses hours/minutes/seconds', () => {
  assert.equal(fmtDuration(0), '0s');
  assert.equal(fmtDuration(45_000), '45s');
  assert.match(fmtDuration(3 * 60 * 1000), /^3m/);
  assert.match(fmtDuration(2 * 3600_000), /^2h/);
});

test('fmtHours: <1h → minutes, <10h → decimal, ≥10h → integer', () => {
  assert.equal(fmtHours(30 * 60_000), '30m');
  assert.equal(fmtHours(2.5 * 3600_000), '2.5h');
  assert.equal(fmtHours(12 * 3600_000), '12h');
  assert.equal(fmtHours(0), '0h');
  // 59.7 min must promote to "1.0h", not round up to "60m".
  assert.equal(fmtHours(59.7 * 60_000), '1.0h');
  assert.equal(fmtHours(59 * 60_000), '59m');
});

test('plural picks singular when n=1', () => {
  assert.equal(plural(1, 'prompt'), '1 prompt');
  assert.equal(plural(2, 'prompt'), '2 prompts');
  assert.equal(plural(0, 'prompt'), '0 prompts');
  assert.equal(plural(1, 'edit', 'edits'), '1 edit');
});

// ── v0.9 buildVars additions ───────────────────────────────────────────

test('buildVars: justShippedLabel covers pr / issue / tag', () => {
  const pr = buildVars(baseState({ justShippedKind: 'pr' }), {}, {});
  assert.equal(pr.justShippedLabel, 'Opened a pull request');
  const issue = buildVars(baseState({ justShippedKind: 'issue' }), {}, {});
  assert.equal(issue.justShippedLabel, 'Opened an issue');
  const tag = buildVars(baseState({ justShippedKind: 'tag', justShippedBranch: 'v1.0' }), {}, {});
  assert.equal(tag.justShippedLabel, 'Tagged v1.0');
});

test('buildVars: model split label from aggregate.modelSplit', () => {
  const agg = { modelSplit: [
    { model: 'opus',   cost: 90, costPct: 0.75, tokens: 100 },
    { model: 'sonnet', cost: 30, costPct: 0.25, tokens: 50 },
  ] };
  const v = buildVars(baseState(), {}, agg);
  assert.match(v.modelSplitLabel, /75%/);
  assert.match(v.modelSplitLabel, /25%/);
  assert.equal(v.topModelCostPct, 75);
  assert.ok(v.topModelShareLabel.includes('75% of spend'));
});

test('buildVars: hotspot aging label', () => {
  const mk = (days) => buildVars(baseState(), {}, { topEditedFiles: [{ path: '/a/page.js', count: 7, daysSinceLastEdit: days }] });
  assert.equal(mk(0).topEditedAgeLabel, 'edited today');
  assert.equal(mk(1).topEditedAgeLabel, 'edited yesterday');
  assert.equal(mk(14).topEditedAgeLabel, '14d since last edit');
  assert.equal(mk(0).topEditedDaysAgo, 0);
});

test('buildVars: billable-vs-cache breakdown', () => {
  const agg = { inputTokens: 100, outputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 0 };
  const v = buildVars(baseState(), {}, agg);
  assert.equal(v.allFreshTokens, 200);
  assert.equal(v.allCachePct, 80);
  assert.equal(v.allCachePctLabel, '80% from cache');
});

test('buildVars: tool mix vars from toolBreakdown (v1.2)', () => {
  const agg = { toolBreakdown: { Read: 60, Edit: 30, Bash: 10 } };
  const v = buildVars(baseState(), {}, agg);
  assert.equal(v.topTool, 'Read');
  assert.equal(v.topToolCount, 60);
  assert.equal(v.topToolLabel, 'Read × 60');
  assert.equal(v.toolMixLabel, 'Read 60% · Edit 30% · Bash 10%');
  const empty = buildVars(baseState(), {}, {});
  assert.equal(empty.topTool, '');
  assert.equal(empty.toolMixLabel, '');
});

test('buildVars: delegated work / rhythm / context vars (v1.2)', () => {
  const today = dayKey(Date.now());
  const agg = {
    subagentActiveMs: 2 * 3_600_000,
    byWeekday: { 2: { activeMs: 5 * 3_600_000 }, 5: { activeMs: 1 * 3_600_000 } },
    compactions: 12,
    compactionsByDay: { [today]: 3 },
  };
  const v = buildVars(baseState(), {}, agg);
  assert.equal(v.subagentHours, '2.0h');
  assert.equal(v.subagentHoursLabel, '2.0h delegated');
  assert.equal(v.peakWeekday, 'Tuesday');
  assert.equal(v.peakWeekdayLabel, 'busiest on Tuesdays');
  assert.equal(v.compactions, 12);
  assert.equal(v.compactionsToday, 3);
  assert.equal(v.compactionsTodayLabel, '3 context squeezes today');
  const empty = buildVars(baseState(), {}, {});
  assert.equal(empty.peakWeekday, '');
  assert.equal(empty.compactionsTodayLabel, '');
});

test('buildVars: cache savings estimate priced at top-model rates (v1.2)', () => {
  // 100M cache-read tokens at Opus 4.8 rates: (5.00 - 0.50) per 1M ≈ $450 saved.
  const agg = {
    cacheReadTokens: 100e6,
    modelSplit: [{ model: 'opus-4-8', cost: 90, costPct: 1, tokens: 100 }],
  };
  const v = buildVars(baseState(), {}, agg);
  assert.ok(Math.abs(v.cacheSavedUsd - 450) < 1, `expected ≈450, got ${v.cacheSavedUsd}`);
  assert.match(v.cacheSavedLabel, /saved by cache/);
  const none = buildVars(baseState(), {}, {});
  assert.equal(none.cacheSavedUsd, 0);
  assert.equal(none.cacheSavedLabel, '');
});

test('buildVars: session milestone fires within window, not outside', () => {
  // 2h + 1min into the session → milestone hit.
  const hit = buildVars(baseState({ sessionStart: now() - (2 * 3_600_000 + 60_000) }), {}, {});
  assert.equal(hit.sessionMilestoneHit, 1);
  assert.equal(hit.sessionMilestoneLabel, '2-hour session');
  // 2h + 10min → past the 5min window, no milestone.
  const miss = buildVars(baseState({ sessionStart: now() - (2 * 3_600_000 + 10 * 60_000) }), {}, {});
  assert.equal(miss.sessionMilestoneHit, 0);
  assert.equal(miss.sessionMilestoneLabel, '');
});

// ── v0.10: goals, budget, custom triggers ───────────────────────────────
const { applyTrigger } = await import('../src/format.js');

test('buildVars: daily goal progress label', () => {
  const today = dayKey(Date.now());
  const agg = { byDay: { [today]: { activeMs: 2 * 3.6e6, userMessages: 20 } } };
  const v = buildVars(baseState({ status: 'idle' }), { goals: { dailyHours: 4 } }, agg);
  assert.equal(v.goalLabel, '2.0h / 4h · 50%');
  assert.equal(v.goalHit, 0);
  const hit = buildVars(baseState({ status: 'idle' }), { goals: { dailyHours: 1 } }, agg);
  assert.equal(hit.goalHit, 1, '2h vs 1h goal → hit');
});

test('buildVars: monthly budget label + warn flag', () => {
  const today = dayKey(Date.now());
  const agg = { byDay: { [today]: { cost: 45 } } };
  const v = buildVars(baseState(), { budget: { monthly: 50, warnAtPct: 80 } }, agg);
  assert.equal(v.budgetLabel, '$45.00 / $50.00 · 90%');
  assert.equal(v.budgetWarn, 1, '90% ≥ 80% warn threshold');
  const under = buildVars(baseState(), { budget: { monthly: 1000, warnAtPct: 80 } }, agg);
  assert.equal(under.budgetWarn, 0);
});

test('applyTrigger: matches a command pattern within the window', () => {
  const cfg = { triggers: [{ match: 'npm (run )?test', details: 'Running tests in {project}', state: '{toolElapsed}' }], triggerFrameSec: 20 };
  const hit = applyTrigger({ status: 'working', cwd: '/p', lastBashCommand: 'npm run test', lastBashAt: Date.now() }, cfg);
  assert.equal(hit.status, 'trigger');
  assert.equal(hit._triggerFrame.details, 'Running tests in {project}');
});

test('applyTrigger: ignores expired commands, non-matches, and stale state', () => {
  const cfg = { triggers: [{ match: 'docker build', details: 'Building' }], triggerFrameSec: 20 };
  assert.equal(applyTrigger({ status: 'working', lastBashCommand: 'docker build .', lastBashAt: Date.now() - 60_000 }, cfg).status, 'working', 'expired');
  assert.equal(applyTrigger({ status: 'working', lastBashCommand: 'ls', lastBashAt: Date.now() }, cfg).status, 'working', 'no match');
  assert.equal(applyTrigger({ status: 'stale', lastBashCommand: 'docker build .', lastBashAt: Date.now() }, cfg).status, 'stale', 'never over stale');
  assert.equal(applyTrigger({ status: 'working' }, {}).status, 'working', 'no triggers configured');
});

test('humanModel: fable ids render as Fable 5 (no fake minor from date stamps)', () => {
  assert.equal(humanModel('claude-fable-5'), 'Fable 5');
  assert.equal(humanModel('claude-fable-5-20260301'), 'Fable 5', 'date suffix is not a minor version');
  assert.equal(humanModel('claude-opus-4-8'), 'Opus 4.8');
  // Legacy version-first ids still fall through to the bare tier name.
  assert.equal(humanModel('claude-3-5-sonnet-20241022'), 'Sonnet');
});

test('buildVars: concurrent list applies the username-leak guard', () => {
  const savedHome = process.env.HOME;
  process.env.HOME = '/home/secretuser';
  try {
    // A concurrent session whose cwd is the home dir must render as the app
    // name, never the home-dir basename (typically the OS username).
    const leaky = baseState({ liveSessions: [{ cwd: '/home/secretuser', mtime: now() }] });
    assert.equal(buildVars(leaky, { appName: 'MyApp' }, {}).concurrentListPretty, 'MyApp');
    // A normal project still shows its real name.
    const ok = baseState({ liveSessions: [{ cwd: '/work/cool-proj', mtime: now() }] });
    assert.equal(buildVars(ok, { appName: 'MyApp' }, {}).concurrentListPretty, 'cool-proj');
  } finally {
    process.env.HOME = savedHome;
  }
});

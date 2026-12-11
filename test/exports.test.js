// Coverage for public exports that were previously exercised only indirectly
// or not at all: the MCP stdio transport (runMcpServer), the SVG entry-point
// wrappers (calendarSvg/cardSvg/sessionCardSvg), the side-effecting notify
// helpers (postWebhook/desktopNotify), and runDoctor's exit-code contract.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';

const { runMcpServer, toolList } = await import('../src/mcp.js');
const { calendarSvg } = await import('../src/calendar.js');
const { cardSvg } = await import('../src/card.js');
const { sessionCardSvg } = await import('../src/session-card.js');
const { postWebhook, desktopNotify, sanitizeLabel } = await import('../src/notify.js');
const { runDoctor, fixPlan, classifyClientId, ipcStateFromLog, bridgeFromLog, classifyHookCommand,
  classifySessionState, STATE_FRESH_MS } = await import('../src/doctor.js');

const fakeAgg = {
  activeMs: 100 * 3_600_000,
  sessions: 50,
  userMessages: 1000,
  inputTokens: 1_000_000,
  outputTokens: 200_000,
  cacheReadTokens: 500_000,
  cacheWriteTokens: 50_000,
  linesAdded: 24_000,
  linesRemoved: 6_000,
  estimatedCost: 89.42,
  streak: 23,
  longestStreak: 30,
  daysSinceFirst: 53,
  topEditedFiles: [{ path: 'src/scanner.js', count: 32 }],
  languages: { JavaScript: { edits: 200, files: 12 } },
  byDay: {
    '2026-05-22': { activeMs: 4 * 3_600_000, userMessages: 18, linesAdded: 320, cost: 1.23, inputTokens: 12000, outputTokens: 6000, cacheReadTokens: 4000, cacheWriteTokens: 0, sessions: 1 },
  },
  byWeekday: { 1: { activeMs: 12 * 3_600_000 } },
  peakHour: { hour: 14, activeMs: 20 * 3_600_000 },
};

// ── runMcpServer (stdio JSON-RPC transport) ───────────────────────────
// Drive it with an in-memory PassThrough. We deliberately never end() the
// input stream — runMcpServer calls process.exit(0) on 'end'.
test('runMcpServer: handles initialize / tools.list / ping / unknown / tools.call', async () => {
  const input = new PassThrough();
  let out = '';
  const output = { write: (s) => { out += s; } };
  runMcpServer({ input, output });

  const reqs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'ping' },
    { jsonrpc: '2.0', id: 4, method: 'totally/bogus' },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_today' } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'no_such_tool' } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: {} }, // missing name
    { jsonrpc: '2.0', method: 'notifications/initialized' }, // notification: no reply
  ];
  for (const r of reqs) input.write(JSON.stringify(r) + '\n');
  await new Promise((r) => setTimeout(r, 60));

  const byId = Object.fromEntries(
    out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((m) => [m.id, m]),
  );
  assert.equal(byId[1].result.serverInfo.name, 'claude-rpc');
  assert.equal(byId[1].result.protocolVersion, '2024-11-05');
  assert.equal(byId[2].result.tools.length, toolList().length);
  assert.ok(byId[2].result.tools.length > 0);
  assert.deepEqual(byId[3].result, {});
  assert.equal(byId[4].error.code, -32601);
  // tools/call always replies with a content array (isError true OR false).
  assert.ok(Array.isArray(byId[5].result.content));
  // Unknown / missing tool name is a JSON-RPC error (-32602), NOT a tool that
  // ran and failed (which would be an isError content result).
  assert.equal(byId[6].error.code, -32602);
  assert.ok(!byId[6].result, 'unknown tool returns no result');
  assert.equal(byId[7].error.code, -32602);
  // Notifications get no reply, so no message carries id === undefined.
  assert.ok(!('undefined' in byId));

  input.destroy(); // emits 'close', not 'end' — won't trip the exit handler
});

// ── SVG entry-point wrappers ──────────────────────────────────────────
test('calendarSvg / cardSvg / sessionCardSvg delegate and return SVG markup', () => {
  const cal = calendarSvg({ aggregate: fakeAgg });
  assert.ok(cal.includes('<svg'), 'calendarSvg returns svg');

  const card = cardSvg({ aggregate: fakeAgg, range: 'month' });
  assert.ok(card.includes('<svg'), 'cardSvg returns svg');
  assert.ok(card.includes('month on claude'), 'cardSvg honors range');

  const sc = sessionCardSvg({ vars: { project: 'claude-rpc', todayHours: '2.5h' } });
  assert.ok(sc.includes('<svg'), 'sessionCardSvg returns svg');
});

// The cell shows todayCostFmt — the whole day across every session — so it
// must not read as this session's cost ("Est. cost" did).
test('sessionCardSvg labels the cost cell as today\'s cost', () => {
  const sc = sessionCardSvg({ vars: { project: 'p', todayCostFmt: '$4.20' } });
  assert.match(sc, />COST TODAY</);
  assert.doesNotMatch(sc, /EST\. COST/);
  assert.match(sc, /\$4\.20/);
});

test('SVG wrappers tolerate an empty/absent payload without throwing', () => {
  assert.doesNotThrow(() => cardSvg({ aggregate: {}, range: 'year' }));
  assert.doesNotThrow(() => calendarSvg({ aggregate: {} }));
  assert.doesNotThrow(() => sessionCardSvg({}));
});

// ── notify side-effects ───────────────────────────────────────────────
test('postWebhook: POSTs JSON to the url, swallows rejections, never throws', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => {
    calls.push({ url, opts });
    return Promise.reject(new Error('network down')); // must be swallowed
  };
  try {
    assert.doesNotThrow(() => postWebhook('https://example.test/hook', { status: 'working' }));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://example.test/hook');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[0].opts.body), { status: 'working' });
    // No url → no call.
    postWebhook('', { a: 1 });
    assert.equal(calls.length, 1);
    await new Promise((r) => setImmediate(r)); // let the rejected promise settle
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('desktopNotify: spawns the platform notifier with title/body and swallows errors', () => {
  // Inject a recording spawn so the test never fires a real OS toast (it used
  // to on every `npm test`), and assert the load-bearing argv + error listener.
  const calls = [];
  let errorListener = false;
  const fakeSpawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { on(ev) { if (ev === 'error') errorListener = true; }, unref() {} };
  };
  const result = desktopNotify('claude-rpc', 'test body', { spawn: fakeSpawn });
  assert.equal(result, true);
  assert.equal(calls.length, 1, 'spawned exactly one notifier');
  assert.ok(errorListener, 'attaches a no-op error listener so a missing binary cannot crash the daemon');
  const argv = JSON.stringify(calls[0].args);
  assert.ok(argv.includes('claude-rpc') && argv.includes('test body'), 'title + body reach the notifier');
  // Never throws, even if spawn itself blows up.
  assert.doesNotThrow(() => desktopNotify('x', 'y', { spawn: () => { throw new Error('boom'); } }));
});

test('desktopNotify: win32 balloon-tip script outlives ShowBalloonTip before disposing', () => {
  // ShowBalloonTip returns as soon as the toast is *queued*, not once it's
  // rendered — a script that exits right after tears down the NotifyIcon
  // before Windows draws the balloon, so it silently never appears. Assert
  // the script holds the process open (Start-Sleep) before Dispose().
  const calls = [];
  const fakeSpawn = (cmd, args) => {
    calls.push({ cmd, args });
    return { on() {}, unref() {} };
  };
  const result = desktopNotify('claude-rpc', 'test body', { spawn: fakeSpawn, platform: () => 'win32' });
  assert.equal(result, true);
  assert.equal(calls[0].cmd, 'powershell');
  const script = calls[0].args[calls[0].args.length - 1];
  assert.match(script, /ShowBalloonTip/);
  const sleepIdx = script.indexOf('Start-Sleep');
  const disposeIdx = script.indexOf('.Dispose()');
  assert.ok(sleepIdx > script.indexOf('ShowBalloonTip'), 'sleeps after queuing the toast');
  assert.ok(disposeIdx > sleepIdx, 'disposes only after the sleep, not immediately on script end');
});

test('sanitizeLabel: strips shell/PowerShell metacharacters, keeps readable text', () => {
  // The injection vector: a project dir named to trigger PowerShell evaluation.
  assert.equal(sanitizeLabel('proj$(calc.exe)'), 'projcalc.exe');
  assert.equal(sanitizeLabel('a`whoami`b'), 'awhoamib');
  assert.equal(sanitizeLabel('x"; rm -rf /'), 'x rm -rf ');
  // Benign names — including unicode — survive intact.
  assert.equal(sanitizeLabel('my-project_v2.0'), 'my-project_v2.0');
  assert.equal(sanitizeLabel('café'), 'café');
  assert.equal(sanitizeLabel(null), '');
});

// ── runDoctor ─────────────────────────────────────────────────────────
test('runDoctor: runs the full checklist and returns a 0|1 exit code', () => {
  const realLog = console.log;
  console.log = () => {}; // silence the checklist output during the test
  try {
    const code = runDoctor();
    assert.ok(code === 0 || code === 1, 'returns a documented exit code');
    // fixPlan reflects the run just performed: a deduped, ordered subset of the
    // known repair kinds (used by `doctor --fix`).
    const plan = fixPlan();
    assert.ok(Array.isArray(plan));
    const allowed = ['setup', 'rescan', 'daemon', 'discord'];
    assert.ok(plan.every((k) => allowed.includes(k)), 'only known fix kinds');
    assert.equal(new Set(plan).size, plan.length, 'deduped');
  } finally {
    console.log = realLog;
  }
});

// checkState used to read only the legacy global state.json (real sessions
// write state-<sid>.json) and passed "fresh" whatever its age.
test('classifySessionState: judges the active per-session state by age', () => {
  const now = 1_000_000_000_000;
  const none = classifySessionState({ sessionCount: 0, legacyExists: false, active: null, liveTranscripts: false, now });
  assert.equal(none.status, 'warn');

  const fresh = classifySessionState({ sessionCount: 2, legacyExists: false, active: { status: 'working', lastActivity: now - 60_000 }, liveTranscripts: true, now });
  assert.equal(fresh.status, 'pass');
  assert.match(fresh.detail, /2 sessions · status=working · last hook event 1\.0 min ago/);

  const stale = { status: 'working', lastActivity: now - 3 * 86_400_000 };
  const idle = classifySessionState({ sessionCount: 0, legacyExists: true, active: stale, liveTranscripts: false, now });
  assert.notEqual(idle.status, 'pass', 'a days-old state is not "fresh"');
  assert.equal(idle.status, 'info', 'but with no live Claude Code session that is just idle, not a failure');

  const broken = classifySessionState({ sessionCount: 1, legacyExists: false, active: stale, liveTranscripts: true, now });
  assert.equal(broken.status, 'warn', 'transcript being written but no hook event → hooks not firing');
  assert.equal(broken.fixKind, 'setup');

  const edge = classifySessionState({ sessionCount: 1, legacyExists: false, active: { status: 'idle', lastActivity: now - STATE_FRESH_MS - 1 }, liveTranscripts: true, now });
  assert.equal(edge.status, 'warn', 'threshold is exclusive past STATE_FRESH_MS');
});

test('classifyClientId: unset / placeholder / malformed / ok', () => {
  assert.equal(classifyClientId(''), 'unset');
  assert.equal(classifyClientId(null), 'unset');
  assert.equal(classifyClientId('1234567890123456789'), 'unset', 'the seed placeholder is not configured');
  assert.equal(classifyClientId('12345'), 'malformed', 'too short for a snowflake');
  assert.equal(classifyClientId('15064abc09406920948'), 'malformed', 'non-digits');
  assert.equal(classifyClientId('1506443909406920948'), 'ok');
});

test('classifyHookCommand: legacy / dead / stale / ok against each install mode', () => {
  const npm = {
    packaged: false, npm: true, platform: 'linux', // POSIX fixtures; win32 judges quotes differently
    hookScript: '/g/node_modules/claude-rpc/src/hook.js',
    exists: (p) => p !== '/gone/node',
  };
  // The pre-v0.19.1 shapes resolve their launcher through PATH — the exact
  // `claude-rpc: command not found` failure doctor previously scored as pass.
  assert.equal(classifyHookCommand('claude-rpc hook PreToolUse', npm), 'legacy');
  assert.equal(classifyHookCommand('claude-rpc.cmd hook PreToolUse', npm), 'legacy');
  assert.equal(classifyHookCommand('node "/repo/src/hook.js" PreToolUse', npm), 'legacy');
  // Healthy post-v0.19.1 npm shape — previously false-flagged as stale.
  assert.equal(classifyHookCommand('"/nvm/v24/bin/node" "/g/node_modules/claude-rpc/src/hook.js" PreToolUse', npm), 'ok');
  // Absolute, runnable, but wired against some other install of the package.
  assert.equal(classifyHookCommand('"/nvm/v24/bin/node" "/old/node_modules/claude-rpc/src/hook.js" PreToolUse', npm), 'stale');
  // The node the hooks were wired against was pruned (nvm uninstall).
  assert.equal(classifyHookCommand('"/gone/node" "/g/node_modules/claude-rpc/src/hook.js" PreToolUse', npm), 'dead');
  // Packaged: anything not pointing at the canonical exe is stale. The
  // fixture is POSIX here: on win32 the same quoted form is 'quoted' (see
  // below) — PowerShell rejects a leading quoted string.
  const pkg = { packaged: true, npm: false, canonicalExe: 'C:/rpc/claude-rpc.exe', exists: () => true, platform: 'linux' };
  assert.equal(classifyHookCommand('"C:/rpc/claude-rpc.exe" hook Stop', pkg), 'ok');
  assert.equal(classifyHookCommand('"C:/other/claude-rpc.exe" hook Stop', pkg), 'stale');
  // Dev mode: no install-path check, but PATH-dependence is still broken.
  const dev = { packaged: false, npm: false, exists: () => true, platform: 'linux' };
  assert.equal(classifyHookCommand('"/usr/bin/node" "/repo/src/hook.js" Stop', dev), 'ok');
  assert.equal(classifyHookCommand('claude-rpc hook Stop', dev), 'legacy');
  assert.equal(classifyHookCommand('', dev), 'ok', 'empty command is not ours to judge');
  // A leading quoted word is PowerShell-broken (#48) — win32 only; POSIX
  // hooks are quoted by design, so the same command is not 'quoted' there.
  assert.equal(classifyHookCommand('"C:/Program Files/nodejs/node.exe" "C:/x/hook.js" SessionStart', { ...npm, platform: 'win32' }), 'quoted');
  assert.equal(classifyHookCommand('"C:/Program Files/nodejs/node.exe" "C:/x/hook.js" SessionStart', { ...npm, platform: 'linux' }), 'stale');
  assert.equal(classifyHookCommand('"C:/rpc/claude-rpc.exe" hook Stop', { ...pkg, platform: 'win32' }), 'quoted', 'the packaged form is quoted-broken too when the path has spaces');
  assert.equal(classifyHookCommand('C:/rpc/claude-rpc.exe hook Stop', { ...pkg, platform: 'win32' }), 'ok', 'the bare packaged form is fine');
  const spaced = { ...npm, platform: 'win32', hookScript: 'C:/a b/hook.js' };
  assert.equal(classifyHookCommand('node "C:/a b/hook.js" Stop', spaced), 'ok', 'bare node + absolute script');
});

test('ipcStateFromLog: most-recent line wins (up / down / unknown)', () => {
  assert.equal(ipcStateFromLog(''), 'unknown');
  assert.equal(ipcStateFromLog('Discord RPC connected as foo'), 'up');
  assert.equal(ipcStateFromLog('Presence updated'), 'up');
  assert.equal(ipcStateFromLog('Discord disconnected — retry in 5s'), 'down');
  assert.equal(ipcStateFromLog(['login failed', 'Discord RPC connected'].join('\n')), 'up', 'reconnect after drop → up');
  assert.equal(ipcStateFromLog(['Discord RPC connected', 'retry in 10s'].join('\n')), 'down', 'drop after connect → down');
});

test('bridgeFromLog: identifies arRPC bridges from the connect line, most-recent wins', () => {
  assert.equal(bridgeFromLog(''), null, 'no connect line yet');
  assert.equal(bridgeFromLog('Discord RPC connected as rafii'), 'discord');
  // The daemon's bridge connect line (see daemon.js ready handler).
  assert.equal(bridgeFromLog('Discord RPC connected as arrpc — arRPC-style bridge (Vesktop/Equibop/web client).'), 'arrpc');
  assert.equal(
    bridgeFromLog(['Discord RPC connected as arrpc — arRPC-style bridge', 'Discord RPC connected as rafii'].join('\n')),
    'discord', 'switching from Vesktop to stock Discord drops the bridge caveat');
  assert.equal(
    bridgeFromLog(['Discord RPC connected as rafii', 'Discord RPC connected as arrpc — arRPC-style bridge'].join('\n')),
    'arrpc');
});

// installHooks marks the per-tool-call hooks async (so they never block a tool
// call) and ONLY those. Runs in a child with a temp HOME: installHooks writes
// the real ~/.claude/settings.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const INSTALL = fileURLToPath(new URL('../src/install.js', import.meta.url));

function install(home) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { installHooks } = await import(${JSON.stringify(pathToFileURL(INSTALL).href)}); installHooks('x', { silent: true });`],
  { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks;
}

test('installHooks: PreToolUse/PostToolUse are async, turn events stay sync', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-async-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const hooks = install(home);
  for (const [event, entries] of Object.entries(hooks)) {
    const ours = entries.flatMap((e) => e.hooks).find((h) => h._claudeRpc);
    const want = event === 'PreToolUse' || event === 'PostToolUse';
    assert.equal(ours.async === true, want, `${event} async should be ${want}`);
  }
});

test('installHooks: upgrading an existing sync entry adds async, keeps third-party hooks', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-async-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: '', hooks: [
      { type: 'command', command: 'claude-rpc hook PreToolUse', _claudeRpc: true },
      { type: 'command', command: 'other-tool check' },
    ] }],
    Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'claude-rpc hook Stop', async: true, _claudeRpc: true }] }],
  } }));
  const hooks = install(home);
  const pre = hooks.PreToolUse[0].hooks;
  assert.equal(pre[0].async, true);
  assert.deepEqual(pre[1], { type: 'command', command: 'other-tool check' }, 'third-party hook untouched');
  assert.equal('async' in hooks.Stop[0].hooks[0], false, 'a stray async on a turn event is removed');
});

function installAt(home, ccVersion) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { installHooks } = await import(${JSON.stringify(pathToFileURL(INSTALL).href)}); installHooks('x', { silent: true, ccVersion: ${JSON.stringify(ccVersion)} });`],
  { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks;
}

test('installHooks: newer events only for a Claude Code that knows them (an unknown event disables ALL hooks)', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-async-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal('StopFailure' in installAt(home, null), false, 'unknown version: none');
  let hooks = installAt(home, '2.1.296');
  for (const e of ['SubagentStart', 'PostToolUseFailure', 'PostCompact', 'StopFailure']) assert.ok(e in hooks, e);
  assert.equal(hooks.PostToolUseFailure[0].hooks[0].async, true);
  assert.equal('async' in hooks.SubagentStart[0].hooks[0], false, 'SubagentStart stays sync like other turn events');
  hooks = installAt(home, '2.1.77'); // downgrade: StopFailure must go again
  assert.equal('StopFailure' in hooks, false);
  assert.ok('PostCompact' in hooks);
  hooks = installAt(home, '2.0.43'); // SubagentStart exists from 2.0.43
  assert.ok('SubagentStart' in hooks);
  assert.equal('PostToolUseFailure' in hooks, false);
  hooks = installAt(home, '2.0.42');
  assert.equal('SubagentStart' in hooks, false, 'not before 2.0.43');
  hooks = installAt(home, '2.0.0');
  for (const e of ['SubagentStart', 'PostToolUseFailure', 'PostCompact', 'StopFailure']) assert.equal(e in hooks, false, e);
});

test('installHooks: the wired command runs through sh, like Claude Code\'s hook shell', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX shell check');
  const home = mkdtempSync(join(tmpdir(), 'rpc-async-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const hooks = install(home);
  const cmd = hooks.SessionStart[0].hooks[0].command.replace(/SessionStart$/, 'Notification');
  const r = spawnSync('/bin/sh', ['-c', cmd], { input: '{}', encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout.trim()).continue, true);
});

function installWithOpts(home, optsJson) {
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { installHooks } = await import(${JSON.stringify(pathToFileURL(INSTALL).href)}); try { installHooks('x', { silent: true, ...${optsJson} }); } catch (e) { console.error('CODE:' + e.code + ' ' + e.message); process.exit(42); }`],
  { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
}

test('installHooks: an unshortenable win32 node path wires bare `node`, not a quoted launcher (#48)', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-quoted-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // A path that doesn't exist has no 8.3 short name, even on real Windows.
  const r = installWithOpts(home, `{ platform: 'win32', node: 'C:/No Such Dir/node.exe', script: 'C:/Users/José X/claude-rpc/src/hook.js' }`);
  assert.equal(r.status, 0, r.stderr);
  const { hooks } = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
  assert.equal(hooks.Stop[0].hooks[0].command, 'node "C:/Users/José X/claude-rpc/src/hook.js" Stop');
});

test('installHooks: the same spaced path on POSIX wires normally (quoting is the norm there)', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-quoted-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = installWithOpts(home, `{ platform: 'linux', node: 'C:/Program Files/nodejs/node.exe' }`);
  assert.equal(r.status, 0, r.stderr);
  const hooks = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks;
  assert.ok(hooks.SessionStart, 'hooks wired');
});

// B2: a corrupt settings.json must be refused, never silently wiped.
test('installHooks: corrupt settings.json is refused and left byte-identical', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-corrupt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{invalid json');
  const r = installWithOpts(home, `{}`);
  assert.equal(r.status, 42, r.stderr);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), '{invalid json');
});

test('uninstallHooks: corrupt settings.json is refused and left byte-identical', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'rpc-corrupt-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{invalid json');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { uninstallHooks } = await import(${JSON.stringify(pathToFileURL(INSTALL).href)}); try { uninstallHooks(); } catch (e) { console.error('CODE:' + e.code + ' ' + e.message); process.exit(42); }`],
  { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8' });
  assert.equal(r.status, 42, r.stderr);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), '{invalid json');
});

// B2 shape guard: valid JSON that is not an object (`null`, `"x"`, `42`,
// `[]`) parses fine but is not settings — refuse it too, never write back.
for (const body of ['null', '"x"', '42', '[]']) {
  test(`installHooks: non-object settings.json (${body}) is refused and left byte-identical`, (t) => {
    const home = mkdtempSync(join(tmpdir(), 'rpc-shape-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), body);
    const r = installWithOpts(home, `{}`);
    assert.equal(r.status, 42, r.stderr);
    assert.match(r.stderr, /not a JSON object/);
    assert.equal(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'), body);
  });
}

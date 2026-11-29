import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isNewer, sameMajor, installKind, planUpdate, checkForUpdate, readUpdateState, installVersion } from '../src/updater.js';

test('isNewer: numeric compare, ignores prereleases and junk', () => {
  assert.ok(isNewer('1.10.0', '1.9.9'));
  assert.ok(isNewer('1.6.1', '1.6.0'));
  assert.ok(!isNewer('1.6.0', '1.6.0'));
  assert.ok(!isNewer('1.5.9', '1.6.0'));
  assert.ok(!isNewer('2.0.0-beta.1', '1.6.0'));
  assert.ok(!isNewer(null, '1.6.0'));
});

test('installKind: classifies how this copy was installed', () => {
  assert.equal(installKind({ packaged: true, npm: false, npx: false, root: '/x' }), 'packaged');
  assert.equal(installKind({ packaged: false, npm: true, npx: true, root: '/x/_npx/y' }), 'npx');
  assert.equal(installKind({ packaged: false, npm: true, npx: false, root: '/opt/Cellar/claude-rpc/1/lib/node_modules/claude-rpc' }), 'brew');
  assert.equal(installKind({ packaged: false, npm: true, npx: false, root: '/usr/lib/node_modules/claude-rpc' }), 'npm-global');
  assert.equal(installKind({ packaged: false, npm: false, npx: false, root: '/home/me/claude-rpc' }), 'dev');
});

test('planUpdate: installs only same-major, npm-global, auto-on, not recently failed', () => {
  const base = { current: '1.6.0', latest: '1.6.1', auto: true, kind: 'npm-global', cooldownMs: 0 };
  assert.equal(planUpdate(base).action, 'install');
  assert.equal(planUpdate({ ...base, latest: '1.6.0' }).action, 'none');
  assert.equal(planUpdate({ ...base, auto: false }).action, 'notify');
  assert.equal(planUpdate({ ...base, kind: 'brew' }).action, 'notify');
  assert.equal(planUpdate({ ...base, latest: '3.0.0' }).action, 'notify');
  const now = 1_000_000;
  assert.equal(planUpdate({ ...base, now, failed: { version: '1.6.1', at: now - 1000 } }).action, 'notify');
  assert.equal(planUpdate({ ...base, now: now + 25 * 3_600_000, failed: { version: '1.6.1', at: now } }).action, 'install');
  assert.equal(planUpdate({ ...base, now, failed: { version: '1.6.0', at: now - 1000 } }).action, 'install', 'a different version is retried');
});

test('checkForUpdate: installs a newer release, records it; failure is remembered', async () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update.json');
  const calls = [];
  const ok = await checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0,
    fetchLatestFn: async () => '1.6.1', install: async (v) => { calls.push(v); return { ok: true, output: '' }; }, verify: () => true, writable: () => true });
  assert.equal(ok.installed, true);
  assert.deepEqual(calls, ['1.6.1']);
  assert.equal(readUpdateState(statePath).updatedTo, '1.6.1');

  const bad = await checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0,
    fetchLatestFn: async () => '1.6.2', install: async () => ({ ok: false, output: 'EACCES' }), writable: () => true });
  assert.equal(bad.installed, false);
  assert.match(bad.error, /EACCES/);
  assert.equal(readUpdateState(statePath).failed.version, '1.6.2');
  // second attempt within the window does not call install again
  let again = 0;
  await checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0,
    fetchLatestFn: async () => '1.6.2', install: async () => { again++; return { ok: true, output: '' }; }, writable: () => true });
  assert.equal(again, 0);
});

test('checkForUpdate: registry unreachable is a quiet no-op', async () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update.json');
  const r = await checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0, fetchLatestFn: async () => null });
  assert.equal(r.plan.action, 'none');
  assert.equal(r.installed, false);
});

test('installVersion: refuses anything that is not a plain x.y.z (shell-safe)', async () => {
  const r = await installVersion('1.6.1; rm -rf /');
  assert.equal(r.ok, false);
});

test('cooldown: a new release is only installed after it has been seen for the cooldown', async () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update.json');
  let installs = 0;
  const run = (now) => checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, now, cooldownMs: 2 * 3_600_000,
    fetchLatestFn: async () => '1.6.1', install: async () => { installs++; return { ok: true, output: '' }; }, verify: () => true, writable: () => true });
  const t0 = 1_000_000;
  assert.equal((await run(t0)).installed, false);                    // first sighting
  assert.equal((await run(t0 + 3_600_000)).installed, false);        // 1h: still settling
  assert.equal((await run(t0 + 2 * 3_600_000)).installed, true);     // 2h: go
  assert.equal(installs, 1);
});

test('checkForUpdate: npm "success" that left this copy on the old version is a failure, not a restart loop', async () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update.json');
  let installs = 0;
  const run = () => checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0,
    fetchLatestFn: async () => '1.6.1', install: async () => { installs++; return { ok: true, output: '' }; },
    verify: () => false, writable: () => true });
  const r = await run();
  assert.equal(r.installed, false, 'never restart into the same old code');
  assert.match(r.error, /still v1\.6\.0/);
  assert.equal(readUpdateState(statePath).failed.version, '1.6.1');
  await run();
  assert.equal(installs, 1, 'the failed version is not retried immediately');
});

test('checkForUpdate: an unwritable global folder is a notice, never an install attempt', async () => {
  const statePath = join(mkdtempSync(join(tmpdir(), 'upd-')), 'update.json');
  let installs = 0;
  const r = await checkForUpdate({ current: '1.6.0', auto: true, kind: 'npm-global', statePath, cooldownMs: 0,
    fetchLatestFn: async () => '1.6.1', install: async () => { installs++; return { ok: true, output: '' }; }, writable: () => false });
  assert.equal(r.plan.action, 'notify');
  assert.match(r.plan.reason, /admin/);
  assert.equal(installs, 0);
  assert.equal(readUpdateState(statePath).lastPlan.action, 'notify', 'the reason is kept for `update status`');
});

import { createHash } from 'node:crypto';
import { writeFileSync as wfs, readFileSync as rfs, readdirSync } from 'node:fs';
import { checksumFor, installPackaged, packagedAsset, packagedSelfUpdatable } from '../src/updater.js';
import { canonicalIsNewer } from '../src/install.js';

test('planUpdate: packaged installs only when it can replace its canonical exe', () => {
  const base = { current: '1.10.0', latest: '1.10.1', auto: true, kind: 'packaged', cooldownMs: 0 };
  assert.equal(planUpdate(base).action, 'notify');
  assert.equal(planUpdate({ ...base, packagedOk: true }).action, 'install');
  assert.equal(planUpdate({ ...base, packagedOk: true, auto: false }).action, 'notify');
  assert.equal(planUpdate({ ...base, packagedOk: true, latest: '3.0.0' }).action, 'notify');
});

test('packagedAsset / packagedSelfUpdatable', () => {
  assert.equal(packagedAsset('win32', 'x64'), 'claude-rpc.exe');
  assert.equal(packagedAsset('darwin', 'arm64'), 'claude-rpc');
  assert.equal(packagedAsset('linux', 'x64'), null);
  assert.equal(packagedSelfUpdatable({ packaged: true, execPath: '/a/claude-rpc', canonical: '/a/claude-rpc', asset: 'claude-rpc' }), true);
  assert.equal(packagedSelfUpdatable({ packaged: true, execPath: '/tmp/Downloads/claude-rpc', canonical: '/a/claude-rpc', asset: 'claude-rpc' }), false);
  assert.equal(packagedSelfUpdatable({ packaged: false, execPath: '/a', canonical: '/a', asset: 'x' }), false);
});

test('checksumFor: sha256sum format, exact name match', () => {
  const h = 'a'.repeat(64);
  assert.equal(checksumFor(`${h}  claude-rpc.exe\n${'b'.repeat(64)}  claude-rpc-1.10.0-x64-setup.exe\n`, 'claude-rpc.exe'), h);
  assert.equal(checksumFor(`${h} *claude-rpc\r\n`, 'claude-rpc'), h);
  assert.equal(checksumFor(`${h}  claude-rpc.exe.blockmap\n`, 'claude-rpc.exe'), null);
});

test('installPackaged: verifies hash + --version before swapping; refuses otherwise', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crpc-pkg-'));
  const exe = join(dir, 'claude-rpc');
  wfs(exe, 'OLD');
  const bin = Buffer.from('NEW-BINARY');
  const good = createHash('sha256').update(bin).digest('hex');
  const fetcher = (sums) => async (url) => (url.endsWith('SHA256SUMS') ? Buffer.from(sums) : bin);
  const ok = await installPackaged('1.10.1', { exe, asset: 'claude-rpc', base: 'x', fetchFn: fetcher(`${good}  claude-rpc\n`), runVersion: async () => '1.10.1' });
  assert.equal(ok.ok, true, ok.output);
  assert.equal(rfs(exe, 'utf8'), 'NEW-BINARY');

  wfs(exe, 'OLD');
  const bad = await installPackaged('1.10.1', { exe, asset: 'claude-rpc', base: 'x', fetchFn: fetcher(`${'0'.repeat(64)}  claude-rpc\n`), runVersion: async () => '1.10.1' });
  assert.equal(bad.ok, false);
  assert.match(bad.output, /checksum mismatch/);
  assert.equal(rfs(exe, 'utf8'), 'OLD');

  const noSums = await installPackaged('1.10.1', { exe, asset: 'claude-rpc', base: 'x', fetchFn: async () => { throw new Error('HTTP 404'); }, runVersion: async () => '1.10.1' });
  assert.equal(noSums.ok, false);

  const wrongVer = await installPackaged('1.10.1', { exe, asset: 'claude-rpc', base: 'x', fetchFn: fetcher(`${good}  claude-rpc\n`), runVersion: async () => '1.9.0' });
  assert.equal(wrongVer.ok, false);
  assert.equal(rfs(exe, 'utf8'), 'OLD');
  // win32 parks the replaced exe as .old-<ts> (swept later by setup); only a stray .new is a bug.
  assert.deepEqual(readdirSync(dir).filter((f) => !/\.old-\d+$/.test(f)), ['claude-rpc'], 'no .new left behind');
});

test('canonicalIsNewer: setup never downgrades a self-updated canonical exe', () => {
  assert.equal(canonicalIsNewer('1.10.1', '1.10.0'), true);
  assert.equal(canonicalIsNewer('1.10.0', '1.10.0'), false);
  assert.equal(canonicalIsNewer('1.9.9', '1.10.0'), false);
});

import { majorJumpAllowed } from '../src/updater.js';
test('planUpdate: 1.x moves to 2.x unattended; other major jumps still notify', () => {
  const base = { current: '1.11.0', auto: true, kind: 'npm-global', cooldownMs: 0 };
  assert.equal(planUpdate({ ...base, latest: '2.0.0' }).action, 'install');
  assert.equal(planUpdate({ ...base, latest: '3.0.0' }).action, 'notify');
  assert.equal(planUpdate({ ...base, current: '2.0.0', latest: '3.0.0' }).action, 'notify');
  assert.equal(majorJumpAllowed('1.9.0', '2.1.0'), true);
  assert.equal(majorJumpAllowed('0.9.0', '1.0.0'), false);
});

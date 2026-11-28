import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { featureName, stampFeature, recentFeatures, updateOutcome } from '../src/feature-usage.js';

test('featureName: aliases fold, internal commands are never recorded', () => {
  assert.equal(featureName('logs'), 'tail');
  assert.equal(featureName('unpause'), 'resume');
  assert.equal(featureName('settings'), 'settings');
  for (const c of ['hook', 'daemon', 'scan-worker', '__complete', '--version', 'squad', 'bogus']) assert.equal(featureName(c), null, c);
});

test('stampFeature/recentFeatures: names only, 7-day window, hourly restamp throttle', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'crpc-feat-')), 'f.json');
  const D = 86_400_000, now = 100 * D;
  stampFeature('settings', { now: now - 8 * D, path });
  stampFeature('tui', { now, path });
  stampFeature('hook', { now, path });
  assert.deepEqual(recentFeatures({ now, path }), ['tui']);
  stampFeature('tui', { now: now + 60_000, path });
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).tui, now, 'throttled within the hour');
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(path, 'utf8'))).sort(), ['settings', 'tui']);
});

test('updateOutcome: maps update.json to a short code', () => {
  assert.equal(updateOutcome({}), 'unknown');
  assert.equal(updateOutcome({ lastPlan: { action: 'none', reason: 'up to date' } }), 'ok');
  assert.equal(updateOutcome({ lastPlan: { action: 'none', reason: 'registry unreachable' } }), 'unknown');
  assert.equal(updateOutcome({ lastPlan: { action: 'notify', reason: 'installed via packaged' } }), 'manual');
  assert.equal(updateOutcome({ lastPlan: { action: 'notify', reason: 'auto-update is off' } }), 'off');
  assert.equal(updateOutcome({ lastPlan: { action: 'notify', reason: 'the global npm folder needs admin rights — update manually' } }), 'perm');
  assert.equal(updateOutcome({ lastPlan: { action: 'notify', reason: 'new release is settling — installing after the cooldown' } }), 'pending');
  assert.equal(updateOutcome({ lastPlan: { action: 'install', latest: '1.10.0' }, failed: { version: '1.10.0' } }), 'failed');
  assert.equal(updateOutcome({ lastPlan: { action: 'install', latest: '1.10.0' }, failed: null, updatedTo: '1.10.0' }), 'ok');
});

import { recordHealth, setHealthFacts, healthSnapshot, ccMinor } from '../src/health.js';
test('health: rolling 24h counts, absent throttled, live facts', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'crpc-health-')), 'h.json');
  const H = 3_600_000, now = 1000 * H;
  recordHealth('boot', { now: now - 25 * H, path });
  recordHealth('boot', { now, path });
  recordHealth('drop', { now, path });
  recordHealth('absent', { now, path });
  recordHealth('absent', { now: now + 60_000, path });
  recordHealth('bogus', { now, path });
  setHealthFacts({ connected: true, cc: '2.1' }, { path });
  const snap = healthSnapshot({ now: now + 60_000, path });
  assert.deepEqual(snap, { boot: 1, drop: 1, loginFail: 0, absent: 1, actErr: 0, flushFail: 0, discord: true, cc: '2.1' });
  assert.equal(ccMinor('2.1.34'), '2.1');
  assert.equal(ccMinor('junk'), null);
});

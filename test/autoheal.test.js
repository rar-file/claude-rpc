import { test } from 'node:test';
import assert from 'node:assert/strict';
const { hooksNeedHeal } = await import('../src/autoheal.js');

const wired = (command) => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command, _claudeRpc: true }] }] } });

test('hooksNeedHeal: none of ours, or one that cannot run', () => {
  assert.equal(hooksNeedHeal({}), true);
  assert.equal(hooksNeedHeal({ hooks: { Stop: [{ hooks: [{ command: 'other-tool' }] }] } }), true);
  for (const cls of ['legacy', 'dead', 'quoted']) assert.equal(hooksNeedHeal(wired('x'), () => cls), true, cls);
});

test('hooksNeedHeal: leaves a working, partial, or other-install set alone', () => {
  for (const cls of ['ok', 'stale']) assert.equal(hooksNeedHeal(wired('x'), () => cls), false, cls);
});

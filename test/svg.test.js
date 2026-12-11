// Shared SVG escaper (src/svg.js): the canonical copy after consolidating
// the 7-way duplication. Pins the null/undefined → '' behaviour (two of the
// old copies printed the literal string "null" in a rendered card).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { escapeXml } = await import('../src/svg.js');

test('escapeXml escapes the five XML specials', () => {
  assert.equal(escapeXml('<a href="x">&\'b</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;\'b&lt;/a&gt;');
  assert.equal(escapeXml('plain'), 'plain');
  assert.equal(escapeXml(42), '42');
});

test('escapeXml: null/undefined → empty, never the literal "null"', () => {
  assert.equal(escapeXml(null), '');
  assert.equal(escapeXml(undefined), '');
});

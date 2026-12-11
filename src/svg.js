// Shared XML escaper for the SVG renderers (badge, card, profile,
// session-card, and the worker's badge/card copies). Import-free and pure,
// so the worker can bundle it the way it already imports ../../src/heatmap.js.
// (src/heatmap.js keeps a local copy: it is pinned import-free by
// test/heatmap.test.js — keep it in sync.)
//
// Canonical behaviour: null/undefined → '' (never the literal string
// "null" in a rendered card — two of the seven copies used plain String(s)
// and printed "null" for a missing value).
export function escapeXml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Vendored shields-style SVG renderer. Mirrors src/badge.js renderBadge
// from the main repo so the community badges share visual language with
// users' personal `claude-rpc badge` output. Kept as a copy because
// src/badge.js imports scanner.js (node:fs, node:os, paths.js), which would
// drag Node-only modules into the Worker bundle. The formatters and the XML
// escaper are NOT copies: fmt.js and svg.js are import-free, so wrangler
// bundles them straight in (the way index.js imports ../../src/heatmap.js).
import { escapeXml } from '../../src/svg.js';
export { fmtNum, fmtHours } from '../../src/fmt.js';

// Verdana 11px approximation — matches what shields.io uses.
function textWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    if (/[il1.\s]/.test(ch)) w += 4;
    else if (/[A-Z]/.test(ch)) w += 8;
    else w += 6.5;
  }
  return Math.ceil(w);
}

export function renderBadge({ label, value, color }) {
  const PAD = 8;
  const labelW = textWidth(label) + PAD * 2;
  const valueW = textWidth(value) + PAD * 2;
  const total = labelW + valueW;
  const leftColor = color?.left || '#555';
  const rightColor = color?.right || '#4c1';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <title>${escapeXml(label)}: ${escapeXml(value)}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r"><rect width="${total}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="20" fill="${leftColor}"/>
    <rect x="${labelW}" width="${valueW}" height="20" fill="${rightColor}"/>
    <rect width="${total}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">
    <text aria-hidden="true" x="${(labelW * 10) / 2}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(labelW - PAD * 2) * 10}">${escapeXml(label)}</text>
    <text x="${(labelW * 10) / 2}" y="140" transform="scale(.1)" fill="#fff" textLength="${(labelW - PAD * 2) * 10}">${escapeXml(label)}</text>
    <text aria-hidden="true" x="${(labelW + valueW / 2) * 10}" y="150" fill="#010101" fill-opacity=".3" transform="scale(.1)" textLength="${(valueW - PAD * 2) * 10}">${escapeXml(value)}</text>
    <text x="${(labelW + valueW / 2) * 10}" y="140" transform="scale(.1)" fill="#fff" textLength="${(valueW - PAD * 2) * 10}">${escapeXml(value)}</text>
  </g>
</svg>`;
}

#!/usr/bin/env node
// Stamps the ONE site top bar into every page of site/. The bar lives here and
// only here: each page carries it between <!-- site-nav --> markers, and this
// script rewrites that span (plus the /nav.css link) from the template below.
//
//   node scripts/sync-nav.mjs          rewrite pages in place
//   node scripts/sync-nav.mjs --check  exit 1 if any page has drifted (CI test)
//
// Adding a page: add it to PAGES with the section it belongs to, put an empty
// `<!-- site-nav --><!-- /site-nav -->` right after <body>, run this. Pages in
// subdirectories (blog/, examples/) need nothing extra: every URL the bar
// emits (/nav.css, the links) is root-absolute. The shared footer works the same
// way, between <!-- site-footer --> markers, on pages that have them.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');

export const LINKS = [
  ['docs', '/docs', 'Docs'],
  ['leaderboard', '/leaderboard', 'Leaderboard'],
  ['wrapped', '/wrapped', 'Wrapped'],
  ['community', '/community', 'Community'],
  ['posts', '/blog', 'Posts'],
  ['github', 'https://github.com/rar-file/claude-rpc', 'GitHub'],
];

// page → { active: LINKS key or null, overlay: float over a full-screen page }
export const PAGES = {
  'index.html':       { active: null },
  'docs.html':        { active: 'docs' },
  'leaderboard.html': { active: 'leaderboard' },
  'u.html':           { active: 'leaderboard' },
  'link.html':        { active: 'leaderboard' },
  'community.html':   { active: 'community' },
  'get.html':         { active: null },
  'wrapped.html':     { active: 'wrapped', overlay: true },
  'blog.html':        { active: 'posts' },
  'blog/how-it-works.html': { active: 'posts' },
  'blog/now-a-plugin.html': { active: 'posts' },
  'blog/ship-week.html':    { active: 'posts' },
  'blog/three-weeks.html':  { active: 'posts' },
  'blog/zero-deps.html':    { active: 'posts' },
  'examples/index.html':    { active: null },
  '404.html':         { active: null },
  // promo.html is deliberately absent: it's a chromeless 16:9 stage for
  // screen-recording the promo video, not a page people navigate.
};

const START = '<!-- site-nav -->';
const END = '<!-- /site-nav -->';
const FOOT_START = '<!-- site-footer -->';
const FOOT_END = '<!-- /site-footer -->';
const CSS = '<link rel="stylesheet" href="/nav.css" />';

const CLAWD = '<svg viewBox="0 0 15 10" shape-rendering="crispEdges" aria-hidden="true"><path fill="#de876b" d="M2 0h11v3h2v2h-2v2h-1v3h-1V7h-1v3H9V7H6v3H5V7H4v3H3V7H2V5H0V3h2z"/><path fill="#0b0b0b" d="M4 2h1v2H4zM10 2h1v2h-1z"/></svg>';

export function navHtml({ active = null, overlay = false } = {}, version) {
  const links = LINKS.map(([key, href, label]) => {
    const cur = key === active ? ' aria-current="page"' : '';
    return `      <a href="${href}"${cur}>${label}</a>`;
  }).join('\n');
  return `${START}
<nav class="site-nav${overlay ? ' sn-overlay' : ''}" aria-label="Site">
  <div class="sn-in">
    <a class="sn-brand" href="/">${CLAWD}claude-rpc <span class="sn-ver" id="nav-version">v${version}</span></a>
    <div class="sn-links">
${links}
    </div>
    <a class="sn-cta" href="/#download">Install</a>
  </div>
</nav>
${END}`;
}

export const FOOTER = `${FOOT_START}
<footer><div class="in">
  <a href="/docs">Docs</a>
  <a href="/examples">Cards</a>
  <a href="/link">Link a computer</a>
  <a href="https://github.com/rar-file/claude-rpc/releases">Releases</a>
  <a href="https://github.com/rar-file/claude-rpc/blob/main/SECURITY.md">Security</a>
  <a href="/discord?s=site">Discord</a>
  <a href="https://github.com/rar-file/claude-rpc">GitHub</a>
  <p>Free and open source, by rar-file. Not made by Anthropic or Discord. The crab drawings are edited from <a href="https://github.com/rullerzhou-afk/clawd-on-desk">Clawd on Desk</a> by rullerzhou-afk, and Clawd is Anthropic’s character.</p>
</div></footer>
${FOOT_END}`;

const between = (html, start, end, text) => {
  const a = html.indexOf(start), b = html.indexOf(end);
  return a < 0 || b < a ? null : html.slice(0, a) + text + html.slice(b + end.length);
};

// The footer is optional: the full-screen wrapped page has none.
export function syncPage(html, cfg, version) {
  let out = between(html, START, END, navHtml(cfg, version));
  if (out == null) throw new Error('missing <!-- site-nav --> markers');
  out = between(out, FOOT_START, FOOT_END, FOOTER) ?? out;
  if (!out.includes(CSS)) out = out.replace('</head>', `${CSS}\n</head>`);
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const drift = [];
  for (const [rel, cfg] of Object.entries(PAGES)) {
    const p = join(SITE, rel);
    const before = readFileSync(p, 'utf8');
    const after = syncPage(before, cfg, version);
    if (after === before) continue;
    if (check) drift.push(rel);
    else { writeFileSync(p, after); console.log(`  synced ${rel}`); }
  }
  if (check && drift.length) {
    console.error(`site nav out of sync in: ${drift.join(', ')}\nrun: node scripts/sync-nav.mjs`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

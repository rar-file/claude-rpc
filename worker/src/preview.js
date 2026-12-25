// Link previews. When someone pastes claude-rpc.com/u/<handle> or
// /wrapped/<handle>, the chat app fetches the page and reads its <head>. The
// site sends those fetches here (see `rewrites` in vercel.json); people with a
// browser still get the normal page.
//
//   card JSON  Discord draws it: GitHub picture, stats, the GIF, two buttons.
//   og: tags   everyone else, and Discord's fallback.
//   the GIF    a pixel beach with the person's numbers and a moving Clawd.
//
// The free plan gives a request 10ms of CPU, so only the first GIF frame is
// drawn per person. The rest is ready-made in preview-art.js, and never moves
// over anything drawn here.

import { header, frame, join } from './gif.js';
import * as ART from './preview-art.js';
import { fmtNum } from '../../src/fmt.js';
import { escapeXml } from '../../src/svg.js';
import { seriesValues, levelCutoffs, levelOf, HEATMAP_DAYS } from '../../src/heatmap.js';

const W = 800, H = 420, LEFT = 28;
const INK = 0, WHITE = 1, HEAT = 2, PAPER = 7; // palette slots every scene shares
export const NPX = 'npx claude-rpc@latest setup';

// ── drawing ─────────────────────────────────────────────────────────────

function unbase64(s) {
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const ready = new Map(); // unpacked art, kept for the life of the isolate

function scene(name) {
  if (!ready.has(name)) {
    const a = ART[name], rle = unbase64(a.still), px = new Uint8Array(W * H);
    for (let y = 0, i = 0; y < H; y++) {
      const row = y * W;
      if (rle[i] === 0) { px.copyWithin(row, row - W, row); i++; continue; }
      for (let x = 0; x < W; i += 2) { px.fill(rle[i + 1], row + x, row + x + rle[i]); x += rle[i]; }
    }
    ready.set(name, { px, head: header(W, H, a.palette), hold: a.hold, moves: unbase64(a.moves) });
  }
  const s = ready.get(name);
  return { ...s, px: s.px.slice() };
}

const box = (px, x, y, w, h, c) => { for (let r = y; r < y + h; r++) px.fill(c, r * W + x, r * W + x + w); };
const widthOf = (text, k) => [...text].reduce((a, ch) => a + ART.GLYPHS[ch][0], 0) * k;

// `y` is the top of the capitals, which are 10 units tall.
function write(px, text, x, y, k, c) {
  for (const ch of text) {
    const [adv, ...rows] = ART.GLYPHS[ch];
    rows.forEach((bits, r) => { for (let b = 0; bits >> b; b++) if ((bits >> b) & 1) box(px, x + b * k, y + (r - 3) * k, k, k, c); });
    x += adv * k;
  }
}

// The largest size that fits, then a cut with dots.
function fit(text, room, sizes) {
  const k = sizes.find((s) => widthOf(text, s) <= room);
  if (k) return [text, k];
  const last = sizes.at(-1);
  while (widthOf(`${text}...`, last) > room) text = text.slice(0, -1);
  return [`${text}...`, last];
}

function stats(px, list, y, c, room) {
  const k = [5, 4, 3].find((s) => list.reduce((a, [v, l]) => a + Math.max(widthOf(v, s), widthOf(l, 3)) + LEFT, -LEFT) <= room) || 3;
  let x = LEFT;
  for (const [v, label] of list) {
    write(px, v, x, y + (5 - k) * 10, k, c); write(px, label, x, y + 64, 3, c);
    x += Math.max(widthOf(v, k), widthOf(label, 3)) + LEFT;
  }
}

function heatmap(px, series) {
  const days = seriesValues(series, 'tokens', HEATMAP_DAYS), first = days.findIndex((v) => v > 0);
  if (first < 0) return;
  const cut = levelCutoffs(days), weeks = Math.min(32, Math.max(14, Math.ceil((days.length - first) / 7)));
  days.slice(-weeks * 7).forEach((v, i) => box(px, LEFT + Math.floor(i / 7) * 14, 308 + (i % 7) * 14, 12, 12, HEAT + levelOf(v, cut)));
}

const encode = (s) => join([s.head, frame(s.px, { w: W, h: H, ms: s.hold }), s.moves, Uint8Array.of(0x3b)]);

const drawable = (s) => [...s].every((ch) => ART.GLYPHS[ch]);
// The lettering is ASCII only, so any other name is drawn as the handle.
const drawnName = (p) => (p.displayName && drawable(p.displayName) ? p.displayName : p.handle);

// Three digits, rounded: 68.48B reads as 68.5B.
export const short = (n) => fmtNum(n).replace(/^\d+\.\d+/, (v) => String(Number(Number(v).toPrecision(3))));
// By hand, because toLocaleString costs 15ms the first time an isolate uses it.
const count = (n) => String(Math.round(n || 0)).replace(/\B(?=(\d{3})+$)/g, ',');
const hours = (ms) => (ms < 3_600_000 ? '<1' : count(ms / 3_600_000));
const plural = (n, one) => `${count(n)} ${one}${Math.round(n) === 1 ? '' : 's'}`;

export function profileGif(p, series) {
  const s = scene('PROFILE'), [name, k] = fit(drawnName(p), 744, [5, 4, 3]), w = widthOf(name, k);
  write(s.px, name, LEFT, 30, k, INK);
  if (w < 460) write(s.px, 'claude-rpc', W - LEFT - widthOf('claude-rpc', 3), 34, 3, INK);
  stats(s.px, [[short(p.tokens), 'tokens'], [hours(p.activeMs), 'hours'], p.streak > 1 ? [`${p.streak}d`, 'streak'] : [short(p.sessions), 'sessions']], 112, INK, 480);
  if (series) heatmap(s.px, series);
  return encode(s);
}

export function wrappedGif(p, year, d) {
  const s = scene('WRAPPED'), [name, k] = fit(`${drawnName(p)}'s ${year}`, 744, [4, 3]);
  write(s.px, name, LEFT, 28, k, WHITE);
  write(s.px, 'with Claude Code', LEFT, 82, 4, WHITE);
  stats(s.px, [[hours(d.activeMs), 'hours'], [count(d.prompts), 'prompts'], [`${d.streakBest || 0}d`, 'streak']], 150, WHITE, 480);
  write(s.px, 'claude-rpc.com', LEFT, 368, 3, WHITE);
  return encode(s);
}

export function homeGif() {
  const s = scene('HOME');
  ['Your Claude Code', 'session, live on', 'Discord'].forEach((l, i) => write(s.px, l, LEFT, 30 + i * 62, 5, INK));
  const w = widthOf(NPX, 2) + 32;
  box(s.px, LEFT, 218, w, 44, PAPER); write(s.px, NPX, LEFT + 16, 231, 2, INK);
  return encode(s);
}

// ── the <head> ──────────────────────────────────────────────────────────

// Names are typed by strangers. Without this one could ping people, fake a
// link or restyle the card.
const plain = (s) => String(s).replace(/[\\`*_~|[\]()<>#@:]/g, '\\$&');
const avatar = (p) => (p.verified && p.githubUser ? `https://avatars.githubusercontent.com/${encodeURIComponent(p.githubUser)}?size=128` : null);

export function discordCard({ title, line, url, gif, alt, picture, buttons, tint }) {
  const text = { type: 10, content: `## [${plain(title)}](${url})\n${line}` };
  return { component: { type: 17, accent_color: tint, components: [
    picture ? { type: 9, components: [text], accessory: { type: 11, media: { url: picture } } } : text,
    { type: 12, items: [{ media: { url: gif }, description: alt }] },
    { type: 10, content: `Get yours:\n\`\`\`\n${NPX}\n\`\`\`` },
    { type: 1, components: buttons.map(([label, to]) => ({ type: 2, style: 5, label, url: to })) },
  ] } };
}

export function previewPage(v) {
  const tag = (k, c) => `<meta ${k.startsWith('og:') ? 'property' : 'name'}="${k}" content="${escapeXml(c)}">`;
  const card = JSON.stringify(discordCard(v)).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeXml(v.title)}</title>
${[['description', v.line], ['og:site_name', 'claude-rpc'], ['og:title', v.title], ['og:description', `${v.line}. Get yours: ${NPX}`], ['og:url', v.url],
    ['og:image', v.gif], ['og:image:type', 'image/gif'], ['og:image:width', String(W)], ['og:image:height', String(H)], ['og:image:alt', v.alt],
    ['twitter:card', 'summary_large_image'], ['theme-color', `#${v.tint.toString(16).padStart(6, '0')}`]].map(([k, c]) => tag(k, c)).join('\n')}
<script id="discord:component-embed" type="application/json">${card}</script>
</head><body><p><a href="${escapeXml(v.url)}">${escapeXml(v.title)}</a>: ${escapeXml(v.line)}</p></body></html>`;
}

const shown = (p) => p.displayName || p.handle;
const list = (parts) => parts.filter(Boolean).join(', ');

// `v` in the picture's address changes when the numbers do, so chat apps that
// keep pictures for a long time still fetch a new one.
export function profileView(p, site) {
  const url = `${site}/u/${p.handle}`, line = list([`${short(p.tokens)} tokens`, p.activeMs < 3_600_000 ? 'under an hour' : plural(p.activeMs / 3_600_000, 'hour'), p.streak > 1 ? `${p.streak}-day streak` : plural(p.sessions, 'session')]);
  return { title: `${shown(p)} on Claude Code`, line, url, gif: `${site}/preview/u/${p.handle}.gif?v=${(p.tokens || 0).toString(36)}`, alt: `${line}. Pixel art of a crab typing on a beach.`,
    picture: avatar(p), tint: 0x2bb0b5, buttons: [['See the profile', url], ['Leaderboard', `${site}/leaderboard`]] };
}

export function wrappedView(p, year, d, site) {
  const url = `${site}/wrapped/${p.handle}?year=${year}`, line = list([d.activeMs < 3_600_000 ? 'Under an hour' : plural(d.activeMs / 3_600_000, 'hour'), plural(d.prompts || 0, 'prompt'), d.streakBest > 1 && `${d.streakBest}-day best streak`]);
  return { title: `${shown(p)}'s ${year} with Claude Code`, line, url, gif: `${site}/preview/wrapped/${p.handle}.gif?year=${year}&v=${(d.tokens || 0).toString(36)}`, alt: `${line}. Pixel art of a crab asleep on a beach at night.`,
    picture: avatar(p), tint: 0x275672, buttons: [['Watch it', url], ['See the profile', `${site}/u/${p.handle}`]] };
}

// A handle nobody has, or a Wrapped nobody published: preview claude-rpc itself.
export function homeView(site) {
  return { title: 'claude-rpc', line: 'Your Claude Code session, live on Discord', url: `${site}/`, gif: `${site}/img/preview.gif`, alt: 'Pixel art of a crab in a hard hat hammering on a beach.',
    picture: null, tint: 0x2bb0b5, buttons: [['Open the site', `${site}/`], ['GitHub', 'https://github.com/rar-file/claude-rpc']] };
}

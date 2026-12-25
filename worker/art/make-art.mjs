// Draws the link-preview art and writes worker/src/preview-art.js.
// Only needed when the art changes. Needs playwright and gifenc, which are not
// dependencies of this repo, so install them somewhere above it first:
//   node worker/art/make-art.mjs
// The beach is the site's own (site/site.js). The crab is clawd-*.png, next to this file.
import { chromium } from 'playwright'; import gifenc from 'gifenc'; import http from 'node:http'; import { readFileSync, writeFileSync } from 'node:fs';
import { frame } from '../src/gif.js';

const here = (p) => new URL(p, import.meta.url), FILES = { '/site.js': '../../site/site.js', '/type.png': 'clawd-type.png', '/sleep.png': 'clawd-sleep.png', '/build.png': 'clawd-build.png' };
const W = 800, H = 420, CLEAR = 63;
const TEXT = ['#0e2a38', '#ffffff'], HEAT = ['#dcc48e', '#f0bfa9', '#e39474', '#c4603f', '#7c2f1b'];
const FIXED = [...TEXT, ...HEAT, '#fffdf5']; // palette slots 0-1, 2-6 and 7, relied on by preview.js

// cell: size of one sprite frame. zoom: output pixels per sprite pixel. at: where the sprite sheet cell lands.
const SCENES = {
  profile: { beach: { state: 'work', castle: 0, sun: .6, sand: 62, sea: 24, clouds: 0 }, sheet: 'type', frames: 25, zoom: 1, at: [385, 12], ms: 120 },
  wrapped: { beach: { state: 'idle', castle: 0, sun: .9, sand: 32, sea: 34 }, sheet: 'sleep', frames: 25, zoom: 1, at: [365, 5], ms: 260 },
  home: { beach: { state: 'work', castle: .3, sun: .8, sand: 46, sea: 26, clouds: 0 }, sheet: 'build', frames: 15, zoom: 1, at: [365, 18], ms: 100 },
};

const srv = http.createServer((q, r) => { if (q.url === '/') { r.setHeader('content-type', 'text/html'); return r.end('<body></body>'); } r.end(FILES[q.url] ? readFileSync(here(FILES[q.url])) : ''); }).listen(0);
const base = `http://localhost:${srv.address().port}/`, b = await chromium.launch(), c = await b.newContext({ reducedMotion: 'reduce', viewport: { width: 900, height: 500 } });
const art = {};

await Promise.all(Object.entries(SCENES).map(async ([name, s]) => {
  const g = await c.newPage(); await g.goto(base); await g.addScriptTag({ url: base + 'site.js' });
  const shots = (await g.evaluate(async ([s, W, H]) => {
    const host = document.createElement('div'); host.style.cssText = 'position:absolute;width:400px;height:210px'; document.body.append(host);
    beach(host, { ...s.beach, px: 1 }); await new Promise((r) => setTimeout(r, 200));
    const img = new Image(); img.src = `/${s.sheet}.png`; await img.decode(); const cell = img.height, out = [];
    const cv = new OffscreenCanvas(W, H), x = cv.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = false;
    for (let i = 0; i < s.frames; i++) {
      x.drawImage(host.querySelector('canvas'), 0, 0, W, H); x.drawImage(img, i * cell, 0, cell, cell, ...s.at, cell * s.zoom, cell * s.zoom);
      const d = x.getImageData(0, 0, W, H).data; let t = ''; for (let k = 0; k < d.length; k += 32768) t += String.fromCharCode(...d.subarray(k, k + 32768)); out.push(btoa(t));
    }
    return out;
  }, [s, W, H])).map((t) => new Uint8Array(Buffer.from(t, 'base64')));

  // Flat scene colours stay exact; the crab's shaded edges get squeezed into what is left.
  const hex = (d, i) => '#' + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join(''), count = new Map();
  for (const d of shots) for (let i = 0; i < d.length; i += 4) { const h = hex(d, i); count.set(h, (count.get(h) || 0) + 1); }
  const common = [...count].sort((a, z) => z[1] - a[1]).map((e) => e[0]).filter((h) => !FIXED.includes(h)), exact = common.slice(0, 34), rest = common.slice(34);
  const n3 = (h) => [1, 3, 5].map((o) => parseInt(h.slice(o, o + 2), 16));
  const extra = rest.length ? gifenc.quantize(Uint8Array.from(rest.flatMap((h) => [...n3(h), 255])), CLEAR - FIXED.length - exact.length).map((p) => '#' + p.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('')) : [];
  const pal = [...FIXED, ...exact, ...extra].slice(0, CLEAR), near = new Map();
  const ix = (h) => { if (!near.has(h)) { const a = n3(h); let best = 0, bd = 1e9; pal.forEach((p, i) => { const q = n3(p), v = (a[0] - q[0]) ** 2 + (a[1] - q[1]) ** 2 + (a[2] - q[2]) ** 2; if (v < bd) { bd = v; best = i; } }); near.set(h, best); } return near.get(h); };
  const idx = shots.map((d) => Uint8Array.from({ length: W * H }, (_, i) => ix(hex(d, i * 4))));

  // Later frames carry only what changed, inside the smallest box around it.
  const moves = [], span = { x0: W, y0: H, x1: 0, y1: 0 }; let hold = s.ms;
  for (let f = 1; f < idx.length; f++) {
    let x0 = W, y0 = H, x1 = -1, y1 = -1; for (let i = 0; i < W * H; i++) if (idx[f][i] !== idx[f - 1][i]) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < 0) { if (moves.length) moves.at(-1).ms += s.ms; else hold += s.ms; continue; }
    const w = x1 - x0 + 1, h = y1 - y0 + 1, px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y + y0) * W + x + x0; px[y * w + x] = idx[f][i] === idx[f - 1][i] ? CLEAR : idx[f][i]; }
    moves.push({ px, o: { x: x0, y: y0, w, h, clear: CLEAR, ms: s.ms } }); span.x0 = Math.min(span.x0, x0); span.y0 = Math.min(span.y0, y0); span.x1 = Math.max(span.x1, x1); span.y1 = Math.max(span.y1, y1);
  }
  moves.forEach((m) => { m.o.ms = m.ms || m.o.ms; });
  // First frame: rows of (length, colour) pairs; 0 repeats the row above.
  const rle = []; for (let y = 0; y < H; y++) { const row = idx[0].subarray(y * W, y * W + W); if (y && row.every((v, x) => v === idx[0][(y - 1) * W + x])) { rle.push(0); continue; } for (let x = 0; x < W;) { let n = 1; while (n < 255 && row[x + n] === row[x] && x + n < W) n++; rle.push(n, row[x]); x += n; } }
  art[name] = { palette: pal, hold, still: Buffer.from(rle).toString('base64'), moves: Buffer.concat(moves.map((m) => frame(m.px, m.o))).toString('base64') };
  console.log(name, count.size, 'colours,', moves.length + 1, 'frames, still', rle.length, 'bytes, moves', Math.round(art[name].moves.length * .75), 'bytes, moving box', JSON.stringify(span));
}));

// The lettering: Jersey 10 sampled on its own grid (8 units wide, capitals 10
// tall), as [advance, ...17 rows], one bit per unit. Row 13 is the baseline.
const g = await c.newPage(); await g.setContent('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Jersey+10&display=block"><p style="font-family:Jersey 10">x</p>'); await g.evaluate(() => document.fonts.load('10px "Jersey 10"')); await g.waitForTimeout(300);
const glyphs = await g.evaluate(() => {
  if (![...document.fonts].some((f) => f.status === 'loaded')) throw new Error('font did not load');
  const U = 1000 / 18.6667, cv = new OffscreenCanvas(900, 1000), x = cv.getContext('2d', { willReadFrequently: true }), out = {}; x.font = '1000px "Jersey 10"';
  for (let c = 32; c < 127; c++) { const ch = String.fromCharCode(c), adv = Math.round(x.measureText(ch).width / U), rows = []; x.clearRect(0, 0, 900, 1000); x.fillText(ch, 0, U * 13); const d = x.getImageData(0, 0, 900, 1000).data;
    for (let y = 0; y < 17; y++) { let r = 0; for (let k = 0; k < 16; k++) if (d[(Math.round((y + .5) * U) * 900 + Math.round((k + .5) * U)) * 4 + 3] > 127) r |= 1 << k; rows.push(r); } out[ch] = [adv, ...rows]; }
  return out;
});
await b.close(); srv.close();
writeFileSync(here('../src/preview-art.js'), `// Generated by worker/art/make-art.mjs. Do not edit by hand.\n// Lettering: Jersey 10 by Sarah Cadigan-Fried, SIL Open Font License.\n/* eslint-disable */\nexport const GLYPHS = ${JSON.stringify(glyphs)};\n${Object.entries(art).map(([k, v]) => `export const ${k.toUpperCase()} = ${JSON.stringify(v)};`).join('\n')}\n`);

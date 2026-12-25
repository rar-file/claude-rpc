// Link previews: the GIF writer, the pictures, the page chat apps read, and the
// site rules that send them to it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lzw } from '../src/gif.js';
import { profileGif, wrappedGif, homeGif, previewPage, profileView, wrappedView, short, NPX } from '../src/preview.js';

const worker = (await import('../src/index.js')).default;
const ID = '11111111-2222-3333-4444-555555555555';
const DAY = { end: new Date().toISOString().slice(0, 10), tokens: Array.from({ length: 200 }, (_, i) => (i % 9) * 1e8), activeMin: [] };
const PROFILE = { handle: 'rar-file', displayName: null, githubUser: 'rar-file', verified: true, tokens: 68_481_580_696, sessions: 241, activeMs: 2_327_293_199, streak: 10 };
const WRAPPED = { activeMs: 440_534_709, prompts: 1418, tokens: 4_412_240_429, streakBest: 18, topProjects: [{ name: 'secret-client-work', activeMs: 5 }] };

// A plain GIF reader, written from the spec and not from the writer.
function unlzw(data, size) {
  const min = data[0]; let at = 1; const bytes = [];
  while (data[at]) { bytes.push(...data.subarray(at + 1, at + 1 + data[at])); at += data[at] + 1; }
  const clear = 1 << min, out = []; let table, width, prev = null, acc = 0, bits = 0, i = 0;
  const reset = () => { table = Array.from({ length: clear + 2 }, (_, k) => [k]); width = min + 1; prev = null; };
  reset();
  for (;;) {
    while (bits < width) { assert.ok(i < bytes.length, 'ran out of data'); acc |= bytes[i++] << bits; bits += 8; }
    const code = acc & ((1 << width) - 1); acc >>>= width; bits -= width;
    if (code === clear) { reset(); continue; }
    if (code === clear + 1) break;
    assert.ok(code < table.length || (prev && code === table.length), `bad code ${code}`);
    const s = table[code] || [...prev, prev[0]]; out.push(...s);
    if (prev && table.length < 4096) table.push([...prev, s[0]]);
    if (table.length === 1 << width && width < 12) width++;
    prev = s;
  }
  assert.equal(out.length, size); return { px: Uint8Array.from(out), end: at + 1 };
}
function read(gif) {
  assert.equal(String.fromCharCode(...gif.subarray(0, 6)), 'GIF89a');
  const u16 = (i) => gif[i] | (gif[i + 1] << 8), frames = []; let i = 13 + 192, ms = 0;
  while (gif[i] !== 0x3b) {
    if (gif[i] === 0x21) { if (gif[i + 1] === 0xf9) ms = u16(i + 4) * 10; i += 2; while (gif[i]) i += gif[i] + 1; i++; continue; }
    assert.equal(gif[i], 0x2c); const [x, y, w, h] = [1, 3, 5, 7].map((o) => u16(i + o)), r = unlzw(gif.subarray(i + 10), w * h);
    frames.push({ x, y, w, h, ms, px: r.px }); i += 10 + r.end;
  }
  assert.equal(i, gif.length - 1); return { w: u16(6), h: u16(8), frames };
}

test('lzw: noise, long runs and full code tables all read back exactly', () => {
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const cases = [Uint8Array.of(5), new Uint8Array(400_000).fill(3), Uint8Array.from({ length: 60_000 }, () => rnd() * 64),
    Uint8Array.from({ length: 90_000 }, (_, i) => (i >> 5) % 63), new Uint8Array(1001).subarray(1).fill(9)];
  const runs = []; while (runs.length < 80_000) runs.push(...Array(1 + Math.floor(rnd() ** 4 * 900)).fill(Math.floor(rnd() * 64))); cases.push(Uint8Array.from(runs));
  for (const px of cases) assert.deepEqual(unlzw(lzw(px), px.length).px, px);
});

test('pictures are 800x420, move, and stay small', () => {
  for (const gif of [profileGif(PROFILE, DAY), wrappedGif(PROFILE, 2026, WRAPPED), homeGif()]) {
    const g = read(gif); assert.deepEqual([g.w, g.h], [800, 420]); assert.ok(g.frames.length > 10); assert.ok(gif.length < 80_000);
    assert.deepEqual([g.frames[0].w, g.frames[0].h], [800, 420]);
  }
});

test('the moving crab never crosses anything drawn per person', () => {
  const big = { handle: 'm'.repeat(32), tokens: 888.8e9, sessions: 99_999, activeMs: 9_999 * 3.6e6, streak: 3650 }, none = { handle: 'ab', tokens: 0, sessions: 0, activeMs: 0, streak: 0 };
  const pairs = [[profileGif(big, DAY), profileGif(none, null)], [wrappedGif(big, 2026, { activeMs: 8_760 * 3.6e6, prompts: 888_888, streakBest: 366 }), wrappedGif(none, 2026, {})]];
  for (const [a, b] of pairs.map((p) => p.map(read))) for (const f of a.frames.slice(1)) for (let y = f.y; y < f.y + f.h; y++) {
    const row = (g) => g.frames[0].px.subarray(y * 800 + f.x, y * 800 + f.x + f.w); assert.deepEqual(row(a), row(b));
  }
});

test('short keeps three digits', () => {
  assert.deepEqual([0, 900, 1500, 68_481_580_696, 290_200_000_000, 4_412_240_429, 100e9].map(short), ['0', '900', '1.5k', '68.5B', '290B', '4.41B', '100B']);
});

const cardOf = (html) => JSON.parse(html.match(/<script id="discord:component-embed" type="application\/json">([\s\S]*?)<\/script>/)[1]).component;

test('profile page carries the GitHub picture, the GIF, the npx command and og: tags', () => {
  const html = previewPage(profileView(PROFILE, 'https://claude-rpc.com')), card = cardOf(html), [top, media, text, row] = card.components;
  assert.equal(card.type, 17);
  assert.equal(top.accessory.media.url, 'https://avatars.githubusercontent.com/rar-file?size=128');
  assert.match(top.components[0].content, /68\.5B tokens, 646 hours, 10-day streak/);
  assert.match(media.items[0].media.url, /^https:\/\/claude-rpc\.com\/preview\/u\/rar-file\.gif\?v=\w+$/);
  assert.ok(text.content.includes(NPX));
  for (const b of row.components) assert.deepEqual(Object.keys(b).sort(), ['label', 'style', 'type', 'url']); // Discord drops the card over any other key
  assert.match(html, /<meta property="og:image" content="https:\/\/claude-rpc\.com\/preview\/u\/rar-file\.gif/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
});

test('an unverified profile shows no GitHub picture', () => {
  assert.equal(cardOf(previewPage(profileView({ ...PROFILE, verified: false }, 'https://x.y'))).components[0].type, 10);
});

test('a hostile display name stays text and inside Discord\'s 3,000 bytes', () => {
  for (const name of ['</script><script>alert(1)</script>', '[free nitro](https://evil.example)', '"><img src=x onerror=1>', '<@123> **@everyone** `x` # hi', '\\'.repeat(40), '<'.repeat(40), '日'.repeat(40)]) {
    const p = { ...PROFILE, displayName: name }, html = previewPage(profileView(p, 'https://claude-rpc.com')), body = html.match(/application\/json">([\s\S]*?)<\/script>/)[1];
    assert.equal(html.split('<script').length, 2); assert.ok(!html.includes('<img')); assert.ok(Buffer.byteLength(body) < 3000, `${name}: ${Buffer.byteLength(body)}`);
    const heading = cardOf(html).components[0].components[0].content.split('\n')[0]; assert.ok(!/(^|[^\\])\]\(https:\/\/evil/.test(heading)); assert.ok(heading.endsWith('](https://claude-rpc.com/u/rar-file)'));
    read(profileGif(p, null)); // names the lettering can't draw fall back to the handle
  }
});

test('a Wrapped preview does not name projects', () => {
  const v = wrappedView(PROFILE, 2026, WRAPPED, 'https://claude-rpc.com'); assert.ok(!previewPage(v).includes('secret-client-work')); assert.match(v.line, /122 hours, 1,418 prompts, 18-day best streak/);
});

function env() {
  const kv = new Map([['handle:rar-file', ID], [`pf:${ID}`, JSON.stringify({ ...PROFILE, machines: { [ID]: { tokens: 1, daily: DAY } } })], [`wrapped:${ID}:2026`, JSON.stringify({ year: 2026, wrapped: WRAPPED })]]);
  return { TOTALS: { get: async (k) => kv.get(k) ?? null }, SITE_ORIGIN: 'https://claude-rpc.com' };
}
const get = (path) => worker.fetch(new Request(`https://w.example${path}`), env());

test('routes: pages, pictures and unknown handles', async () => {
  const page = await get('/preview/u/RAR-file'); assert.equal(page.status, 200); assert.match(page.headers.get('content-type'), /text\/html/);
  assert.equal(page.headers.get('cache-control'), 'private, no-store'); // shares its address with the page people open
  const html = await page.text(); assert.match(html, /rar-file on Claude Code/); assert.ok(!html.includes(ID));
  assert.match(await (await get('/preview/wrapped/rar-file?year=2026')).text(), /rar-file&#?\w*;s 2026|rar-file's 2026/);
  for (const path of ['/preview/u/rar-file.gif', '/preview/wrapped/rar-file.gif?year=2026']) {
    const r = await get(path); assert.equal(r.headers.get('content-type'), 'image/gif'); read(new Uint8Array(await r.arrayBuffer()));
  }
  for (const path of ['/preview/u/nobody', '/preview/wrapped/nobody', '/preview/wrapped/rar-file?year=2019', '/preview/u/%E0%A4%A']) {
    const r = await get(path); assert.equal(r.status, 200); assert.match(await r.text(), /og:image" content="https:\/\/claude-rpc\.com\/img\/preview\.gif/);
  }
  const lost = await get('/preview/u/nobody.gif'); assert.equal(lost.status, 302); assert.equal(lost.headers.get('location'), 'https://claude-rpc.com/img/preview.gif');
});

test('vercel.json sends chat apps to the preview and people to the page', () => {
  const { rewrites } = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const goes = (path, ua) => rewrites.find((r) => new RegExp(`^${r.source.replace(/:\w+\*/, '.*').replace(/:\w+/, '[^/]+')}$`).test(path) && (r.has || []).every((h) => h.key === 'user-agent' && new RegExp(`^${h.value}$`).test(ua))).destination;
  const people = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';
  for (const k of ['u', 'wrapped']) {
    for (const bot of ['Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'facebookexternalhit/1.1 Facebot Twitterbot/1.0', 'WhatsApp/2.23']) assert.match(goes(`/${k}/rar-file`, bot), new RegExp(`/preview/${k}/:handle$`));
    assert.equal(goes(`/${k}/rar-file`, people), `/${k}`);
  }
});

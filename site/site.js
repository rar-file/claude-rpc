// Shared by every page: the beach, the crab, the install box, the heatmap.
const WORKER = 'https://claude-rpc-totals.claude-rpc.workers.dev';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Three digits, rounded, as the link previews print them: 68.5B, 1.2k, 940.
const short = (n) => {
  const v = Math.abs(+n || 0);
  for (const [unit, size] of [['T', 1e12], ['B', 1e9], ['M', 1e6], ['k', 1e3]]) if (v >= size * .9995) return +(v / size).toPrecision(3) + unit;
  return String(Math.round(v));
};
const count = (n) => Math.round(+n || 0).toLocaleString('en');
const getJson = async (path, opts) => {
  const r = await fetch(WORKER + path, opts);
  if (!r.ok) throw Object.assign(new Error(path), { status: r.status });
  return r.json();
};

// Clawd as a small static drawing, in any colour.
const crab = (fill = '#de876b') => `<svg viewBox="0 0 15 10" shape-rendering="crispEdges" aria-hidden="true"><path fill="${fill}" d="M2 0h11v3h2v2h-2v2h-1v3h-1V7h-1v3H9V7H6v3H5V7H4v3H3V7H2V5H0V3h2z"/><path fill="#0b0b0b" d="M4 2h1v2H4zM10 2h1v2h-1z"/></svg>`;
const TINT = ['#de876b', '#e8b04a', '#6fb7c9', '#c98bb0', '#8fb573', '#d96c6c', '#b9a6e0', '#e59a5c'];
const crabFor = (handle) => crab(TINT[[...handle].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % TINT.length]);
// GitHub picture for verified accounts only: an unproven claim must not wear
// someone else's face. Everyone else, and a picture that fails, gets a crab.
const face = (p) => p.verified && p.githubUser
  ? `<img src="https://avatars.githubusercontent.com/${encodeURIComponent(p.githubUser)}?size=176" alt="" loading="lazy" data-h="${esc(p.handle)}">`
  : crabFor(p.handle);
document.addEventListener('error', (e) => { if (e.target.matches?.('img[data-h]')) e.target.outerHTML = crabFor(e.target.dataset.h); }, true);

// Pixel wave between two bands of water, in the colour of the lower one.
document.querySelectorAll('.band').forEach((b) => {
  const c = getComputedStyle(b).backgroundColor, h = [1, 1, 2, 3, 3, 4, 4, 4, 3, 3, 2, 1, 1, 0, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 1, 1, 0, 0, 0, 0, 0, 1];
  const d = h.map((v, x) => `M${x} ${4 - v}h1v${v}h-1z`).join('');
  b.style.setProperty('--edge', `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 4" shape-rendering="crispEdges"><path fill="${c}" d="${d}"/></svg>`)}")`);
});

// ── the beach ───────────────────────────────────────────────────────────
// Each status is a time of day. Colours fade between them a step at a time.
const DAY = {
  work:  { sky: ['#6fc6ea', '#93d9f1', '#b8e9f5', '#dcf6f6'], sun: '#fff2a8', cloud: '#ffffff', shade: '#cfeaf2', sea: ['#1b8f9b', '#2bb0b5', '#53cbc6'], foam: '#f1fffb', sand: '#f3d694', dark: '#e2bd74', wet: '#cfa765', castle: '#dcb062', castle2: '#b98a45', sunY: .2, star: 0, ink: '#0e2a38' },
  think: { sky: ['#f7b566', '#fbc981', '#fedd9f', '#fff0c7'], sun: '#fffbe0', cloud: '#fff4dc', shade: '#f6d3a2', sea: ['#2c7f8c', '#4a9d9f', '#8bbfae'], foam: '#fff6df', sand: '#efc985', dark: '#d9a960', wet: '#bb8c50', castle: '#d29d55', castle2: '#a5713a', sunY: .42, star: 0, ink: '#33190b' },
  wait:  { sky: ['#e8715f', '#f38b6d', '#fbab82', '#ffd0a1'], sun: '#fff0b8', cloud: '#ffc3a0', shade: '#e98a74', sea: ['#2f5674', '#4d6f88', '#c98f82'], foam: '#ffe3cb', sand: '#d9a878', dark: '#bd8860', wet: '#976a50', castle: '#b98058', castle2: '#8a5740', sunY: .74, star: 0, ink: '#2c0f14' },
  idle:  { sky: ['#0d1f38', '#13304e', '#1a4161', '#275672'], sun: '#f4f1d8', cloud: '#2f5470', shade: '#21425d', sea: ['#0c2c45', '#143d58', '#235a72'], foam: '#8fb9c4', sand: '#7f8792', dark: '#69717e', wet: '#525c6c', castle: '#6d7682', castle2: '#4d5666', sunY: .24, star: 1, ink: '#ffffff' },
};
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, k) => Array.isArray(a) ? a.map((v, i) => mix(v, b[i], k)) : typeof a === 'number' ? a + (b - a) * k
  : '#' + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * k).toString(16).padStart(2, '0')).join('');
const blend = (a, b, k) => Object.fromEntries(Object.keys(a).map((n) => [n, mix(a[n], b[n], k)]));
const rnd = (n) => { const v = Math.sin(n * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };

function beach(host, { state = 'work', px = 4, sand = 46, sea = 34, castle = .5, sun = .5, clouds = 1, built = 1, arc = false } = {}) {
  const cv = document.createElement('canvas'), x = cv.getContext('2d'); host.prepend(cv);
  let W = 0, H = 0, P = DAY[state], tick = 0, job = 0, goal = built;
  const r = (c, a, b, w, h) => { x.fillStyle = c; x.fillRect(Math.round(a), Math.round(b), Math.round(w), Math.round(h)); };
  const disc = (c, cx, cy, R) => { for (let y = -R; y <= R; y++) { const w = Math.floor(Math.sqrt(R * R + R - y * y)); r(c, cx - w, cy + y, w * 2 + 1, 1); } };
  const cloud = (cx, cy, s) => { r(P.shade, cx, cy + 3 * s, 22 * s, 2 * s); r(P.cloud, cx - s, cy + s, 24 * s, 2 * s); r(P.cloud, cx + 3 * s, cy - s, 15 * s, 2 * s); r(P.cloud, cx + 6 * s, cy - 3 * s, 7 * s, 2 * s); };
  function draw() {
    const hz = H - sand - sea, n = P.sky.length;
    for (let i = 0; i < n; i++) { const a = Math.round(hz * i / n), b = Math.round(hz * (i + 1) / n); r(P.sky[i], 0, a, W, b - a);
      if (i) for (let k = 0; k < 3; k++) for (let c = (k % 2); c < W; c += 2 + k * 2) r(P.sky[i], c, a - 1 - k, 1, 1); }
    if (P.star > .3) for (let i = 0; i < W / 4; i++) if (rnd(i + (tick >> 3)) > .12) r(i % 5 ? '#9fc3d6' : '#ffffff', rnd(i) * W, rnd(i + 99) * hz * .86, 1, 1);
    const sx = Math.round(W * sun), sy = Math.max(arc ? 32 : 14, Math.round(hz * P.sunY * (arc || W * px >= 700 ? 1 : .3))); disc(P.sun, sx, sy, 11);
    if (P.star > .5) disc(P.sky[0], sx + 5, sy - 3, 9);
    for (let i = 0; clouds && i < W / 70 + 1; i++) cloud(((rnd(i + 3) * W * 1.3 + i * 40 + tick * .12) % (W + 60)) - 40, 12 + rnd(i + 7) * hz * .55, i % 3 ? 1 : 2);
    r(P.sea[0], 0, hz, W, sea); r(P.sea[1], 0, hz + sea * .4, W, sea); r(P.sea[2], 0, hz + sea * .78, W, sea);
    for (let i = 0; i < W / 3; i++) { const y = hz + 1 + Math.floor(rnd(i + 20) ** 1.3 * (sea - 4)), w = 2 + rnd(i + 5) * (3 + (y - hz) / 3); if ((i + (tick >> 2)) % 3) r(P.sea[(y - hz) / sea > .55 ? 2 : 1], (rnd(i + 50) * W + Math.sin(tick / 9 + i) * 2 + W) % W, y, w, 1); }
    for (let y = 1; y < sea * .7; y += 2) { const w = 3 + rnd(y + (tick >> 1)) * 14; r(P.sun, sx - w / 2 + (rnd(y + tick) - .5) * 4, hz + y, w, 1); }
    const top = H - sand, lap = Math.sin(tick / 10) * 2;
    for (let c = 0; c < W; c++) { const e = Math.sin(c / 13) * 1.6 + Math.sin(c / 5.3) * .8, y = Math.round(top + e);
      r(P.foam, c, y - 2 + lap, 1, 2); r(P.wet, c, y + lap, 1, 5); r(P.sand, c, y + 4, 1, sand); }
    for (let i = 0; i < W * sand / 60; i++) r(P.dark, rnd(i + 300) * W, top + 8 + rnd(i + 700) * (sand - 9), rnd(i) > .7 ? 2 : 1, 1);
    // A castle still being built rises out of the sand: built goes from 0 to 1.
    if (castle && built) { x.save(); x.beginPath(); x.rect(0, top + 21 - 34 * built, W, 34 * built); x.clip(); const c = Math.round(W * castle), b = top + 19, T = (o, w, h) => { r(P.castle, c + o, b - h, w, h); r(P.castle2, c + o + w - 2, b - h, 2, h); for (let k = 0; k < w; k += 4) r(P.castle, c + o + k, b - h - 2, 2, 2); };
      r(P.dark, c - 19, b, 42, 2); T(-17, 10, 13); T(9, 10, 15); T(-8, 18, 20); r(P.castle2, c - 2, b - 8, 5, 8); r(P.castle2, c - 13, b - 9, 2, 3); r(P.castle2, c + 12, b - 10, 2, 3);
      r(P.castle2, c, b - 31, 1, 10); r('#5865f2', c + 1, b - 31, 7 - ((tick >> 2) % 2), 4); x.restore(); }
  }
  const size = () => { const b = host.getBoundingClientRect(); W = cv.width = Math.ceil(b.width / px); H = cv.height = Math.ceil(b.height / px); draw(); };
  new ResizeObserver(size).observe(host); size();
  let seen = true; new IntersectionObserver((e) => { seen = e[0].isIntersecting; }).observe(host);
  if (!still) setInterval(() => { if (seen && !document.hidden) { tick++; built = Math.min(goal, built + .02); draw(); } }, 160);
  host.style.setProperty('--sky-ink', P.ink);
  return (next, part = goal) => {
    goal = part; if (still || built > goal) built = goal;
    const from = P, to = DAY[next]; let k = 0; clearInterval(job); host.style.setProperty('--sky-ink', to.ink);
    if (still) { P = to; return draw(); }
    job = setInterval(() => { k += .125; P = k >= 1 ? to : blend(from, to, k); if (k >= 1) clearInterval(job); draw(); }, 55);
  };
}
// Headers that only need the picture say so in the markup: data-beach="think".
document.querySelectorAll('[data-beach]').forEach((h) => beach(h, { state: h.dataset.beach, castle: 0, sun: innerWidth < 760 ? .88 : .62, sand: 20, sea: 18 }));

// ── install box ─────────────────────────────────────────────────────────
const RELEASES = 'https://github.com/rar-file/claude-rpc/releases/latest';
const WAYS = [
  ['npx', 'npx claude-rpc@latest setup', 'Any system with Node 18 or newer. Connects Claude Code and starts the card.'],
  ['curl', 'curl -fsSL https://claude-rpc.com/install | sh', 'Mac and Linux, with Node 18 or newer.'],
  ['Homebrew', 'brew install rar-file/claude-rpc/claude-rpc && claude-rpc setup', 'Mac and Linux.'],
  ['Windows app', '', 'No Node needed. Windows may warn you, as the app isn’t signed: choose More info, then Run anyway.'],
];
// The button works straight away (it opens the release), then points at the
// installer itself once GitHub has answered.
let exe = null;
const installer = () => exe ??= fetch('https://api.github.com/repos/rar-file/claude-rpc/releases/latest').then((r) => r.json())
  .then((d) => d.assets.find((a) => /-setup\.exe$/i.test(a.name)).browser_download_url).catch(() => RELEASES);
async function copy(btn, text) {
  const was = btn.dataset.was ??= btn.textContent;
  try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; } catch { btn.textContent = 'Select and copy'; }
  clearTimeout(btn.timer); btn.timer = setTimeout(() => { btn.textContent = was; }, 1600);
}
document.querySelectorAll('.install').forEach((box, n) => {
  let at = 0;
  const show = () => {
    const [, cmd, note] = WAYS[at];
    box.innerHTML = `<div role="tablist" aria-label="Ways to install">${WAYS.map((w, i) => `<button role="tab" id="w${n}-${i}" aria-selected="${i === at}" tabindex="${i === at ? 0 : -1}">${w[0]}</button>`).join('')}</div><div class="cmd" role="tabpanel" aria-labelledby="w${n}-${at}">${cmd ? `<code>${esc(cmd)}</code><button class="px" data-copy>Copy</button>` : `<code>claude-rpc-setup.exe</code><a class="btn" href="${RELEASES}">Download</a>`}</div><small>${note}</small>`;
    if (!cmd) installer().then((u) => { const a = box.querySelector('.cmd a'); if (a) a.href = u; });
  };
  show();
  box.addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) { at = +t.id.split('-')[1]; show(); document.getElementById(`w${n}-${at}`).focus({ preventScroll: true }); } else if (e.target.closest('[data-copy]')) copy(e.target, WAYS[at][1]); });
  box.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d && e.target.role === 'tab') { at = (at + d + WAYS.length) % WAYS.length; show(); document.getElementById(`w${n}-${at}`).focus(); } });
});
// Any other code block with a Copy button. data-copy holds the text without the notes beside it.
document.querySelectorAll('.block').forEach((b) => { const btn = b.querySelector('button'); btn?.addEventListener('click', () => copy(btn, b.dataset.copy || b.querySelector('pre').textContent)); });

// ── heatmap ─────────────────────────────────────────────────────────────
// year: { end: 'YYYY-MM-DD', levels: '0123…' }. One column a week, Sunday first.
const heat = (el, year, weeks = 53) => {
  const last = new Date(`${year.end}T00:00:00Z`).getUTCDay();
  el.innerHTML = year.levels.slice(-((weeks - 1) * 7 + last + 1)).split('').map((l) => `<i data-l="${l}"></i>`).join('');
};
const dayName = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

// ── where people come from ──────────────────────────────────────────────
// ?ref=hn or ?utm_source=reddit adds one to that source's counter, once per
// browser. No cookie and nothing about the visitor.
{
  try {
    const q = new URLSearchParams(location.search), get = location.pathname.replace(/\/$/, '') === '/get';
    const src = (q.get('ref') || q.get('utm_source') || (get ? 'get' : '')).toLowerCase().replace(/[^a-z]/g, '').slice(0, 20);
    if (src && !localStorage.getItem('crpc_ref_' + src)) { localStorage.setItem('crpc_ref_' + src, '1'); new Image().src = `${WORKER}/ref?s=${encodeURIComponent(src)}`; }
  } catch { /* storage blocked */ }
}

// ── sign-in ─────────────────────────────────────────────────────────────
// After GitHub, the worker sends people back with #token=…&gh=…. Keep it, and
// take it out of the address bar.
const session = () => {
  const h = new URLSearchParams(location.hash.slice(1)), token = h.get('token');
  if (token) {
    localStorage.setItem('crpcTok', token);
    if (h.get('gh')) localStorage.setItem('crpcGh', h.get('gh'));
    history.replaceState(null, '', location.pathname + location.search);
  }
  return localStorage.getItem('crpcTok');
};

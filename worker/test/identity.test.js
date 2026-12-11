// Web login (auth.js + OAuth handlers), link codes and multi-machine merge — unit tests against the
// same in-memory KV stub style as index.test.js, with GitHub mocked out.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { mintToken, verifyToken, SESSION_TTL_MS } = await import('../src/auth.js');
const {
  handleProfile, handleProfileGet, handleLeaderboard,
  handleVerifyCheck, handleVerifyStart,
  handleAuthLogin, handleAuthCallback, handleAuthMe,
} = await import('../src/index.js');

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k).value : null; },
    async put(k, v, opts = {}) { store.set(k, { value: String(v), ttl: opts.expirationTtl || null }); },
    async delete(k) { store.delete(k); },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

const SECRET = 'unit-test-secret';
function makeEnv() {
  return {
    TOTALS: makeKv(),
    SESSION_SECRET: SECRET,
    GITHUB_CLIENT_ID: 'cid123',
    GITHUB_CLIENT_SECRET: 'shh',
    SITE_ORIGIN: 'https://claude-rpc.com',
  };
}

function post(path, body, headers = {}) {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const IDS = {
  alice: 'aaaaaaaa-1111-2222-3333-444444444444',
  bob:   'bbbbbbbb-1111-2222-3333-444444444444',
  carol: 'cccccccc-1111-2222-3333-444444444444',
  dave:  'dddddddd-1111-2222-3333-444444444444',
};

// Seed a published profile (clearing the per-endpoint rate marker afterwards
// so later re-publishes in the same test aren't throttled).
async function seedProfile(env, instanceId, handle, totals = {}) {
  const res = await handleProfile(post('/profile', {
    instanceId, handle, version: '0.15.0', osFamily: 'linux',
    tokens: 1000, sessions: 10, activeMs: 3_600_000, streak: 2, ...totals,
  }), env);
  assert.equal(res.status, 200, `seed profile ${handle}: ${await res.clone().text()}`);
  env.TOTALS.store.delete('rate:profile:' + instanceId);
  return res.json();
}

// ── auth.js tokens ───────────────────────────────────────────────────────

test('mint/verify round-trips and is kind-locked + expiry-checked', async () => {
  const t = await mintToken('sess', { gh: 'octocat' }, SECRET, SESSION_TTL_MS);
  const p = await verifyToken(t, 'sess', SECRET);
  assert.equal(p.gh, 'octocat');
  assert.equal(await verifyToken(t, 'state', SECRET), null, 'kind-locked');
  assert.equal(await verifyToken(t, 'sess', 'other-secret'), null, 'wrong secret');
  assert.equal(await verifyToken(t + 'x', 'sess', SECRET), null, 'tampered sig');
  const expired = await mintToken('sess', { gh: 'octocat' }, SECRET, -1);
  assert.equal(await verifyToken(expired, 'sess', SECRET), null, 'expired');
});

test('mintToken: caller claims cannot override kind or expiry (D1)', async () => {
  // A 'state' token carrying k:'sess' must still verify only as 'state'.
  const t = await mintToken('state', { k: 'sess', ret: '/x' }, SECRET, 60_000);
  assert.equal(await verifyToken(t, 'sess', SECRET), null, 'claims.k must not promote the kind');
  assert.notEqual(await verifyToken(t, 'state', SECRET), null);
  // An expired token carrying a far-future claims.exp must stay expired.
  const dead = await mintToken('sess', { exp: Date.now() + 3_600_000 }, SECRET, -1);
  assert.equal(await verifyToken(dead, 'sess', SECRET), null, 'claims.exp must not extend the lifetime');
});

// ── OAuth handlers ───────────────────────────────────────────────────────

test('auth/login redirects to GitHub with a signed state; bad return paths are pinned', async () => {
  const env = makeEnv();
  const res = await handleAuthLogin(new URL('http://localhost/auth/login?return=https://evil.example'), env);
  assert.equal(res.status, 302);
  const loc = new URL(res.headers.get('Location'));
  assert.equal(loc.hostname, 'github.com');
  assert.equal(loc.searchParams.get('client_id'), 'cid123');
  const state = await verifyToken(loc.searchParams.get('state'), 'state', SECRET);
  assert.equal(state.ret, '/leaderboard', 'open-redirect attempt pinned to default');
});

test('auth/login 503s when not configured', async () => {
  const env = { ...makeEnv(), GITHUB_CLIENT_ID: '' };
  const res = await handleAuthLogin(new URL('http://localhost/auth/login'), env);
  assert.equal(res.status, 503);
});

function githubMock(login) {
  return async (url) => {
    if (String(url).includes('login/oauth/access_token')) {
      return new Response(JSON.stringify({ access_token: 'gho_test' }), { status: 200 });
    }
    if (String(url).includes('api.github.com/user')) {
      return new Response(JSON.stringify({ login }), { status: 200 });
    }
    return new Response('nope', { status: 404 });
  };
}

test('auth/callback exchanges the code and redirects to the site with a session token', async () => {
  const env = makeEnv();
  const state = await mintToken('state', { ret: '/leaderboard' }, SECRET, 60_000);
  const url = new URL(`http://localhost/auth/callback?code=abc&state=${encodeURIComponent(state)}`);
  const res = await handleAuthCallback(url, env, githubMock('octocat'));
  assert.equal(res.status, 302);
  const dest = res.headers.get('Location');
  assert.ok(dest.startsWith('https://claude-rpc.com/leaderboard#token='), dest);
  const token = decodeURIComponent(dest.match(/#token=([^&]+)/)[1]);
  assert.equal((await verifyToken(token, 'sess', SECRET)).gh, 'octocat');
});

test('auth/callback rejects a forged or expired state', async () => {
  const env = makeEnv();
  const res = await handleAuthCallback(new URL('http://localhost/auth/callback?code=abc&state=garbage'), env, githubMock('octocat'));
  assert.equal(res.status, 400);
});

test('auth/me resolves a verified profile via the gh: index, backfilling from the board', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'alice');
  // Simulate a pre-index verification: profile verified on the board, no gh: key.
  const pf = JSON.parse(env.TOTALS.store.get('pf:' + IDS.alice).value);
  pf.verified = true; pf.githubUser = 'AliceGH';
  env.TOTALS.store.set('pf:' + IDS.alice, { value: JSON.stringify(pf), ttl: null });
  const idx = JSON.parse(env.TOTALS.store.get('board:index').value);
  idx[IDS.alice].verified = true; idx[IDS.alice].githubUser = 'AliceGH';
  env.TOTALS.store.set('board:index', { value: JSON.stringify(idx), ttl: null });

  const token = await mintToken('sess', { gh: 'alicegh' }, SECRET, 60_000);
  const res = await handleAuthMe(new Request('http://localhost/auth/me', { headers: { Authorization: `Bearer ${token}` } }), env);
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(j.linked, true);
  assert.equal(j.profile.handle, 'alice');
  assert.equal(await env.TOTALS.get('gh:alicegh'), IDS.alice, 'index backfilled');
});

test('verify/check writes the gh: reverse index', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.bob, 'bob');
  await handleVerifyStart(post('/verify/start', { instanceId: IDS.bob }), env);
  const pending = JSON.parse(env.TOTALS.store.get('verify:' + IDS.bob).value);
  const gistFetch = async (url) => {
    if (String(url).includes('/gists/')) {
      return new Response(JSON.stringify({
        owner: { login: 'BobGH' },
        files: { 'v.txt': { content: `proof ${pending.token}` } },
      }), { status: 200 });
    }
    return new Response('nope', { status: 404 });
  };
  const res = await handleVerifyCheck(post('/verify/check', { instanceId: IDS.bob, gistId: 'abcdef123456' }), env, gistFetch);
  assert.equal(res.status, 200);
  assert.equal(await env.TOTALS.get('gh:bobgh'), IDS.bob);
});

// ── CLI ↔ web pairing (link codes) ───────────────────────────────────────

const { handlePairStart, handlePairClaim } = await import('../src/index.js');

test('pair: web session mints a code, CLI claim verifies the profile end-to-end', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'alice');
  const sess = await mintToken('sess', { gh: 'AliceGH' }, SECRET, 60_000);
  const start = await handlePairStart(post('/pair/start', {}, { Authorization: `Bearer ${sess}` }), env);
  assert.equal(start.status, 200);
  const { code } = await start.json();
  assert.match(code, /^[2-9A-HJKMNP-Z]{6}$/);

  // CLI claims with lowercase + stray spaces — normalization handles it.
  const claim = await handlePairClaim(post('/pair/claim', { instanceId: IDS.alice, code: ` ${code.toLowerCase()} ` }), env);
  assert.equal(claim.status, 200, await claim.clone().text());
  const j = await claim.json();
  assert.equal(j.githubUser, 'AliceGH');
  assert.equal(j.verified, true);

  const prof = JSON.parse(env.TOTALS.store.get('pf:' + IDS.alice).value);
  assert.equal(prof.verified, true, 'profile now carries the ✓');
  assert.equal(prof.githubUser, 'AliceGH');
  assert.equal(env.TOTALS.store.get('pf:' + IDS.alice).ttl, null, 'verified → permanent (no TTL)');
  assert.equal(await env.TOTALS.get('gh:alicegh'), IDS.alice, 'web login now resolves to the profile');
  assert.equal(await env.TOTALS.get('pair:' + code), null, 'code is one-time');
});

test('pair: claim without a profile, with a bad code, or unauthenticated start all fail cleanly', async () => {
  const env = makeEnv();
  let res = await handlePairStart(post('/pair/start', {}), env);
  assert.equal(res.status, 401, 'no session → no code');

  const sess = await mintToken('sess', { gh: 'someone' }, SECRET, 60_000);
  const { code } = await (await handlePairStart(post('/pair/start', {}, { Authorization: `Bearer ${sess}` }), env)).json();
  // A machine with no profile anywhere no longer 409s — the claim MINTS the
  // identity (the `setup --link` one-liner). Verified, handle = login.
  res = await handlePairClaim(post('/pair/claim', { instanceId: IDS.carol, code }), env);
  assert.equal(res.status, 200, 'first contact mints the identity');
  const minted = await res.json();
  assert.equal(minted.created, true);
  assert.equal(minted.handle, 'someone');
  res = await handlePairClaim(post('/pair/claim', { instanceId: IDS.carol, code: 'AAAAAA' }), env);
  assert.equal(res.status, 404, 'unknown code → 404');
});

// Verify a profile the way the merge tests do elsewhere: a web session mints a
// pair code, the machine claims it. Leaves the machine verified + gh-linked.
async function verifyViaPair(env, instanceId, login) {
  const sess = await mintToken('sess', { gh: login }, SECRET, 60_000);
  const { code } = await (await handlePairStart(post('/pair/start', {}, { Authorization: `Bearer ${sess}` }), env)).json();
  const claim = await handlePairClaim(post('/pair/claim', { instanceId, code }), env);
  assert.equal(claim.status, 200, await claim.clone().text());
}

test('pair: a verified machine mints a code itself; a fresh machine claims it and merges', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'alice', { tokens: 100 });
  await verifyViaPair(env, IDS.alice, 'AliceGH');

  // No Bearer header — the machine's instanceId is the credential.
  const start = await handlePairStart(post('/pair/start', { instanceId: IDS.alice }), env);
  assert.equal(start.status, 200, await start.clone().text());
  const { code } = await start.json();
  assert.match(code, /^[2-9A-HJKMNP-Z]{6}$/);

  // Machine #2 claims → folds into alice's canonical identity.
  await seedProfile(env, IDS.bob, 'bob-laptop', { tokens: 7 });
  const claim = await handlePairClaim(post('/pair/claim', { instanceId: IDS.bob, code }), env);
  assert.equal(claim.status, 200, await claim.clone().text());
  const j = await claim.json();
  assert.equal(j.merged, true, 'second machine merges, never a rival identity');
  assert.equal(j.githubUser, 'AliceGH');
  assert.equal(j.handle, 'alice', 'canonical handle wins');
  assert.equal(await env.TOTALS.get('alias:' + IDS.bob), IDS.alice);
  const prof = JSON.parse(env.TOTALS.store.get('pf:' + IDS.alice).value);
  assert.equal(prof.tokens, 107, 'totals sum across machines');
});

test('pair: unverified or unknown machines cannot mint, and minting is throttled per machine', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.carol, 'carol'); // published but NOT verified
  let res = await handlePairStart(post('/pair/start', { instanceId: IDS.carol }), env);
  assert.equal(res.status, 403, 'unverified machine cannot mint — the ✓ must root in a proven identity');

  res = await handlePairStart(post('/pair/start', { instanceId: IDS.dave }), env);
  assert.equal(res.status, 403, 'machine with no profile cannot mint');

  await seedProfile(env, IDS.alice, 'alice');
  await verifyViaPair(env, IDS.alice, 'AliceGH');
  res = await handlePairStart(post('/pair/start', { instanceId: IDS.alice }), env);
  assert.equal(res.status, 200);
  res = await handlePairStart(post('/pair/start', { instanceId: IDS.alice }), env);
  assert.equal(res.status, 429, 'back-to-back mints from one machine are throttled');
});

test('verify/check sends authenticated GitHub API requests when app creds exist', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.bob, 'bob');
  await handleVerifyStart(post('/verify/start', { instanceId: IDS.bob }), env);
  const pending = JSON.parse(env.TOTALS.store.get('verify:' + IDS.bob).value);
  let sawAuth = null;
  const gistFetch = async (url, opts) => {
    sawAuth = opts?.headers?.Authorization || null;
    return new Response(JSON.stringify({
      owner: { login: 'BobGH' },
      files: { 'v.txt': { content: pending.token } },
    }), { status: 200 });
  };
  await handleVerifyCheck(post('/verify/check', { instanceId: IDS.bob, gistId: 'abcdef123456' }), env, gistFetch);
  assert.ok(sawAuth && sawAuth.startsWith('Basic '), 'OAuth-app Basic auth applied (shared-IP rate-limit fix)');
});

test('a verified profile claims its own GitHub-name handle from an unverified squatter', async () => {
  const env = makeEnv();
  // Squatter publishes first and takes the name.
  await seedProfile(env, IDS.bob, 'octocat', { tokens: 5 });
  // Claimant is verified AS GitHub user "octocat" (e.g. via pair/claim).
  await seedProfile(env, IDS.alice, 'tempname', { tokens: 100 });
  const pf = JSON.parse(env.TOTALS.store.get('pf:' + IDS.alice).value);
  pf.verified = true; pf.githubUser = 'octocat';
  env.TOTALS.store.set('pf:' + IDS.alice, { value: JSON.stringify(pf), ttl: null });

  const res = await handleProfile(post('/profile', {
    instanceId: IDS.alice, handle: 'octocat', version: '0.15.0', osFamily: 'linux', tokens: 100,
  }), env);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json()).profile.handle, 'octocat');
  assert.equal(await env.TOTALS.get('handle:octocat'), IDS.alice, 'verified identity wins the name');
  const displaced = JSON.parse(env.TOTALS.store.get('pf:' + IDS.bob).value);
  assert.match(displaced.handle, /^octocat-[0-9a-f]{4}/, 'squatter keeps stats under a derived handle');
  assert.equal(await env.TOTALS.get('handle:' + displaced.handle), IDS.bob);
});

test('an unverified claimant still cannot take a held handle', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.bob, 'octocat');
  const res = await handleProfile(post('/profile', {
    instanceId: IDS.alice, handle: 'octocat', version: '0.15.0', osFamily: 'linux', tokens: 1,
  }), env);
  assert.equal(res.status, 409);
});

// ── Multi-machine identity consolidation (canonical + aliases) ───────────

const pf = (env, id) => JSON.parse(env.TOTALS.store.get('pf:' + id).value);

// Mint a pairing code for `login`, then claim it from `instanceId`. Mirrors a
// `claude-rpc link <code>` against a logged-in browser session.
async function pairClaim(env, instanceId, login) {
  const sess = await mintToken('sess', { gh: login }, SECRET, 60_000);
  const { code } = await (await handlePairStart(post('/pair/start', {}, { Authorization: `Bearer ${sess}` }), env)).json();
  const res = await handlePairClaim(post('/pair/claim', { instanceId, code }), env);
  return { res, body: await res.json() };
}

// Verify a seeded profile as a GitHub login via the first link (no merge).
async function verifyAs(env, instanceId, login) {
  const { res } = await pairClaim(env, instanceId, login);
  assert.equal(res.status, 200, 'first verify should succeed');
  env.TOTALS.store.delete('rate:profile:' + instanceId);
}

test('merge on pair/claim: a second machine folds into the canonical, not a rival row', async () => {
  const env = makeEnv();
  // Machine W (canonical) is verified as rar-file with handle "rar-file".
  await seedProfile(env, IDS.alice, 'rar-file', { tokens: 4000, sessions: 40, streak: 7 });
  await verifyAs(env, IDS.alice, 'rar-file');
  // Machine R publishes unverified handle "rarfile".
  await seedProfile(env, IDS.bob, 'rarfile', { tokens: 1000, sessions: 10, streak: 3 });

  // R links as rar-file → must MERGE into W.
  const { res, body } = await pairClaim(env, IDS.bob, 'rar-file');
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.merged, true, 'response signals a merge');
  assert.equal(body.handle, 'rar-file', 'response carries the canonical handle');

  // R is now an alias of W.
  assert.equal(await env.TOTALS.get('alias:' + IDS.bob), IDS.alice, 'R aliases W');
  // R's standalone profile is gone; its old handle is released.
  assert.equal(env.TOTALS.store.get('pf:' + IDS.bob), undefined, 'pf:R deleted');
  assert.equal(await env.TOTALS.get('handle:rarfile'), null, 'rarfile handle released');

  // W now carries summed totals + max streak across both machines.
  const w = pf(env, IDS.alice);
  assert.equal(w.tokens, 5000, 'tokens summed (4000 + 1000)');
  assert.equal(w.sessions, 50, 'sessions summed (40 + 10)');
  assert.equal(w.streak, 7, 'streak is the MAX, not the sum');
  assert.ok(w.machines[IDS.alice] && w.machines[IDS.bob], 'both machine slices present');

  // Board shows exactly one row, the canonical "rar-file" ✓.
  const board = JSON.parse(env.TOTALS.store.get('board:index').value);
  assert.equal(board[IDS.bob], undefined, 'no rival board row for R');
  assert.equal(board[IDS.alice].handle, 'rar-file');
  assert.equal(board[IDS.alice].verified, true);
  assert.equal(board[IDS.alice].tokens, 5000);

  // The displaced handle 404s; the canonical resolves.
  const gone = await handleProfileGet(new URL('http://localhost/profile?handle=rarfile'), env);
  assert.equal(gone.status, 404);
  const ok = await handleProfileGet(new URL('http://localhost/profile?handle=rar-file'), env);
  assert.equal(ok.status, 200);
});

test('merge on pair/claim with NO profile on the new machine: one command, alias only', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'octo', { tokens: 2000 });
  await verifyAs(env, IDS.alice, 'octocat');

  // A brand-new machine (no pf:) links — must succeed without a profile dance.
  const { res, body } = await pairClaim(env, IDS.carol, 'octocat');
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.merged, true);
  assert.equal(body.handle, 'octo');
  assert.equal(await env.TOTALS.get('alias:' + IDS.carol), IDS.alice, 'new machine aliases canonical');
  // No slice yet — it appears on the new machine's first publish.
  const c = pf(env, IDS.alice);
  assert.equal(c.machines[IDS.carol], undefined, 'absent slice until first publish');
  assert.equal(c.tokens, 2000, 'totals unchanged by an empty link');
});

test('alias-routed /profile publish updates the aliased machine\'s slice only', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'me', { tokens: 3000, sessions: 30, streak: 5 });
  await verifyAs(env, IDS.alice, 'meGH');
  await pairClaim(env, IDS.carol, 'meGH'); // carol aliases alice, no slice yet
  env.TOTALS.store.delete('rate:profile:' + IDS.carol);

  // carol (the alias) publishes its own absolute totals.
  const res = await handleProfile(post('/profile', {
    instanceId: IDS.carol, handle: 'whatever', version: '0.15.0', osFamily: 'linux',
    tokens: 1500, sessions: 5, streak: 9,
  }), env);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  // The publish lands on the canonical row.
  assert.equal(body.profile.handle, 'me', 'alias publish keeps the canonical handle');
  assert.equal(body.profile.tokens, 4500, 'canonical tokens = 3000 + 1500');
  assert.equal(body.profile.sessions, 35, 'canonical sessions = 30 + 5');
  assert.equal(body.profile.streak, 9, 'streak is MAX across slices');

  const c = pf(env, IDS.alice);
  assert.equal(c.machines[IDS.alice].tokens, 3000, 'canonical machine slice untouched');
  assert.equal(c.machines[IDS.carol].tokens, 1500, 'alias slice recorded under its own id');
  assert.equal(c.handle, 'me', 'alias flush does not rename the shared identity');
  // The alias's stale local handle never registers a mapping or a rival row.
  assert.equal(await env.TOTALS.get('handle:whatever'), null, 'alias handle ignored, not claimed');
  assert.equal(env.TOTALS.store.get('pf:' + IDS.carol), undefined, 'no separate pf for the alias');
  const board = JSON.parse(env.TOTALS.store.get('board:index').value);
  assert.equal(board[IDS.carol], undefined, 'no separate board row for the alias');
});

test('multi-machine totals: per-slice clamping caps a machine, sum re-clamps the identity', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'big', { tokens: 100 });
  await verifyAs(env, IDS.alice, 'bigGH');
  await pairClaim(env, IDS.carol, 'bigGH');
  env.TOTALS.store.delete('rate:profile:' + IDS.carol);

  // The alias tries to publish an absurd token count — clamped to MAX_PF_TOKENS.
  const MAX_PF_TOKENS = 1_000_000_000_000;
  await handleProfile(post('/profile', {
    instanceId: IDS.carol, handle: 'big', version: '0.15.0', osFamily: 'linux',
    tokens: MAX_PF_TOKENS * 9,
  }), env);
  const c = pf(env, IDS.alice);
  assert.equal(c.machines[IDS.carol].tokens, MAX_PF_TOKENS, 'per-slice clamp applied');
  assert.equal(c.tokens, MAX_PF_TOKENS, 'identity total re-clamped to the ceiling, not 2x');
});

test('merge on gist verify/check folds the machine into an existing identity', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'gitcanon', { tokens: 8000 });
  await verifyAs(env, IDS.alice, 'GistGH');
  await seedProfile(env, IDS.bob, 'gitalias', { tokens: 2000 });

  // Machine R gist-verifies as the SAME GitHub login.
  await handleVerifyStart(post('/verify/start', { instanceId: IDS.bob }), env);
  const pending = JSON.parse(env.TOTALS.store.get('verify:' + IDS.bob).value);
  const gistFetch = async (url) => {
    if (String(url).includes('/gists/')) {
      return new Response(JSON.stringify({
        owner: { login: 'GistGH' },
        files: { 'v.txt': { content: `proof ${pending.token}` } },
      }), { status: 200 });
    }
    return new Response('nope', { status: 404 });
  };
  const res = await handleVerifyCheck(post('/verify/check', { instanceId: IDS.bob, gistId: 'abcdef123456' }), env, gistFetch);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.merged, true, 'gist verify merges into the canonical');
  assert.equal(body.handle, 'gitcanon');

  assert.equal(await env.TOTALS.get('alias:' + IDS.bob), IDS.alice, 'R aliases the canonical');
  assert.equal(env.TOTALS.store.get('pf:' + IDS.bob), undefined, 'standalone profile gone');
  assert.equal(pf(env, IDS.alice).tokens, 10_000, 'totals summed (8000 + 2000)');
});

test('rate-limit keys stay on the original machine id after a merge', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'rl', { tokens: 100 });
  await verifyAs(env, IDS.alice, 'rlGH');
  await seedProfile(env, IDS.bob, 'rl2', { tokens: 50 });
  await pairClaim(env, IDS.bob, 'rlGH'); // bob → alias of alice

  // A link-code mint from the alias rate-keys on the ORIGINAL id (bob), not
  // the canonical (alice), so alice's own mint budget is untouched.
  env.TOTALS.store.delete('rate:pair-start:' + IDS.alice);
  env.TOTALS.store.delete('rate:pair-start:' + IDS.bob);
  const r = await handlePairStart(post('/pair/start', { instanceId: IDS.bob }), env);
  assert.equal(r.status, 200, await r.clone().text());
  assert.ok(env.TOTALS.store.get('rate:pair-start:' + IDS.bob), 'rate marker on the original machine id');
  assert.equal(env.TOTALS.store.get('rate:pair-start:' + IDS.alice), undefined, 'canonical id not rate-marked');
});

test('publicProfile leaks neither the machines map nor instanceIds', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'priv', { tokens: 3000 });
  await verifyAs(env, IDS.alice, 'PrivGH');
  await seedProfile(env, IDS.bob, 'priv2', { tokens: 1000 });
  await pairClaim(env, IDS.bob, 'PrivGH'); // merge → machines map populated

  const got = await handleProfileGet(new URL('http://localhost/profile?handle=priv'), env);
  const text = await got.text();
  assert.ok(!text.includes('machines'), 'no machines map in the public profile');
  assert.ok(!text.includes(IDS.alice), 'canonical instanceId never leaks');
  assert.ok(!text.includes(IDS.bob), 'machine instanceId never leaks');

  // Leaderboard rows are equally clean.
  const lb = await handleLeaderboard(new URL('http://localhost/leaderboard'), env);
  const lbText = await lb.text();
  assert.ok(!lbText.includes('machines'), 'no machines map on the board');
  assert.ok(!lbText.includes(IDS.alice) && !lbText.includes(IDS.bob), 'no instanceIds on the board');
});

test('expired canonical (pf gone): pair/claim falls back to claiming the index for the new machine', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'ghost', { tokens: 1000 });
  await verifyAs(env, IDS.alice, 'GhostGH');
  // Simulate the canonical pf: expiring (TTL elapsed) while gh: lingers.
  env.TOTALS.store.delete('pf:' + IDS.alice);

  await seedProfile(env, IDS.bob, 'heir', { tokens: 2000 });
  const { res, body } = await pairClaim(env, IDS.bob, 'GhostGH');
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.notEqual(body.merged, true, 'no merge into a vanished identity');
  assert.equal(await env.TOTALS.get('alias:' + IDS.bob), null, 'no alias created');
  assert.equal(await env.TOTALS.get('gh:ghostgh'), IDS.bob, 'gh index repointed to the heir');
  assert.equal(pf(env, IDS.bob).verified, true, 'heir is verified');
});

// Pre-1.7.2 clients dropped transcripts Claude Code pruned (30-day cleanup)
// from their lifetime totals; a shrinking publish must not shrink the slice.
test('a machine slice\'s lifetime counters never go down; streak may reset', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'keeper', { tokens: 18_000, sessions: 50, activeMs: 9_000_000, streak: 7 });
  await seedProfile(env, IDS.alice, 'keeper', { tokens: 5_000, sessions: 20, activeMs: 1_000_000, streak: 1 });
  const p = pf(env, IDS.alice);
  assert.equal(p.tokens, 18_000);
  assert.equal(p.sessions, 50);
  assert.equal(p.activeMs, 9_000_000);
  assert.equal(p.streak, 1);
  await seedProfile(env, IDS.alice, 'keeper', { tokens: 20_000 });
  assert.equal(pf(env, IDS.alice).tokens, 20_000, 'growth still lands');
});

// A shrink used to FREEZE the slice (shown = max) until the client climbed back
// past its old peak. Growth after a confirmed shrink must count again.
test('slice: a persistent shrink re-bases, so new usage shows up instead of freezing', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'grower', { tokens: 18_000 });
  for (let i = 0; i < 3; i++) await seedProfile(env, IDS.alice, 'grower', { tokens: 5_000 }); // pruned history
  assert.equal(pf(env, IDS.alice).tokens, 18_000, 'never shrinks');
  await seedProfile(env, IDS.alice, 'grower', { tokens: 6_000 });
  assert.equal(pf(env, IDS.alice).tokens, 19_000, '+1000 of new usage lands even though 6000 < 18000');
});

test('slice: a one-off short read that recovers is not counted as growth', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'blip', { tokens: 18_000 });
  await seedProfile(env, IDS.alice, 'blip', { tokens: 2_000 });   // transient partial aggregate
  await seedProfile(env, IDS.alice, 'blip', { tokens: 18_500 });
  assert.equal(pf(env, IDS.alice).tokens, 18_500, 'only the real +500');
});

test('slice: a legacy slice (no client baseline) is never lowered and unfreezes on the next report', async () => {
  const env = makeEnv();
  await seedProfile(env, IDS.alice, 'legacy', { tokens: 1_000 });
  const p = pf(env, IDS.alice);
  p.machines[IDS.alice] = { tokens: 329_000, sessions: 20, activeMs: 1, streak: 0, updatedAt: 1 }; // pre-1.9 shape
  p.tokens = 329_000;
  env.TOTALS.store.set('pf:' + IDS.alice, { value: JSON.stringify(p), ttl: null });
  await seedProfile(env, IDS.alice, 'legacy', { tokens: 257_000 });
  assert.equal(pf(env, IDS.alice).tokens, 329_000);
  await seedProfile(env, IDS.alice, 'legacy', { tokens: 260_000 });
  assert.equal(pf(env, IDS.alice).tokens, 332_000);
});

test('POST /profile tells the publishing machine how many machines feed its identity', async () => {
  const env = makeEnv();
  const body = await seedProfile(env, IDS.alice, 'counted', { tokens: 4_000 });
  assert.equal(body.machines.length, 1);
  assert.equal(body.machines[0].self, true);
  assert.equal(body.machine.tokens, 4_000);
  assert.ok(!JSON.stringify(body).includes(IDS.alice), 'no instanceIds in the response');
});

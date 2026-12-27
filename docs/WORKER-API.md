# claude-rpc worker — HTTP API reference

The community layer is a single Cloudflare Worker ([`worker/src/index.js`](../worker/src/index.js))
backed by one KV namespace. It holds anonymous community totals, the opt-in
public leaderboard, GitHub-verified profiles,
referral counters, and the live README badge/card images.

Production base URL: `https://claude-rpc-totals.claude-rpc.workers.dev`

This file documents every route. The **GET** routes are the ones people embed in
READMEs and dashboards, so they are spelled out in full. The base URL, the path,
and the response *shape* of every route below are a **stable, additive-only
contract** as of 1.0.0 — see [`../VERSIONING.md`](../VERSIONING.md). New fields
and new routes may appear; existing paths, parameters, and field meanings will
not change or disappear within a major version.

Notes that apply to every route:

- **CORS:** JSON responses (success and error) and the per-user SVGs (`/badge`,
  `/card`, `/heatmap`, `/stats`, `/wrapped/<handle>.svg`) send
  `Access-Control-Allow-Origin: *`, so the site can fetch them cross-origin.
  Three routes don't: the community badges `/sessions.svg` and `/tokens.svg`,
  and `/health` — they're meant for `<img>` tags and uptime checks, not
  browser `fetch()`. (A successful `POST /report` reply also omits it; the CLI
  is its only client.)
- **Schema marker:** JSON responses carry a top-level `schemaVersion` (currently `1`).
- **Errors:** failures return `{ "ok": false, "error": "<message>" }` with a 4xx/5xx
  status. The image routes (`*.svg`) are the exception — they always return an SVG
  (a neutral placeholder for unknown input) so a README `<img>` never breaks.
- **Time:** JSON responses include a `ts` (epoch ms) where relevant.

---

## GET routes

### `GET /total.json`
Community-wide running totals. The canonical machine-readable feed.

Response:
```json
{ "schemaVersion": 1, "sessions": 123456, "tokens": 7890123456, "ts": 1718600000000 }
```
Cache: `public, max-age=60`.

### `GET /sessions.svg` &nbsp;·&nbsp; `GET /tokens.svg`
Shields-style community badges (the two at the top of the README). No params.
Returns `image/svg+xml`. Cache: `max-age=300`.

### `GET /badge/<handle>.svg`
Live per-user README badge rendered from a published public profile.

| Param | Where | Values | Default |
| ----- | ----- | ------ | ------- |
| `<handle>` | path | the profile handle (`/badge/rarfile.svg`) | — |
| `metric` | query | `tokens` \| `sessions` \| `hours` \| `streak` | `tokens` |
| `label` | query | custom left-side text (sanitized) | the metric's label |

Always returns an SVG. An unknown/unpublished handle renders a `no profile`
placeholder (short cache) so the image still resolves. Cache: `max-age=300`
(`60` for the placeholder).

### `GET /card/<handle>.svg`
Live per-user stat **card** — the richer sibling of the badge, showing the four
profile metrics (tokens, sessions, active hours, streak). Path param only.
Always returns an SVG; unknown handle renders a neutral placeholder card.
Cache: `max-age=300` (`60` placeholder).

### `GET /heatmap/<handle>.svg`
Live per-user **year heatmap** (GitHub-contributions style, 53 weeks ending
today) built from the per-day series the profile publishes. When one identity
has several linked machines, their days are **summed**: each machine's tokens
and minutes come from its own transcripts.

| Param | Where | Values | Default |
| ----- | ----- | ------ | ------- |
| `<handle>` | path | the profile handle | — |
| `metric` | query | `tokens` \| `hours` | `tokens` |

Shading is relative to the profile's own distribution (quartiles of active
days), so a light user and a heavy user both get a readable map. Always returns
an SVG: an unknown handle, or a profile whose client predates 1.5.0, renders an
empty grid with a hint. Cache: `max-age=300` (`60` when empty).

### `GET /stats/<handle>.svg`
Stats card **with the heatmap built in**: the four lifetime totals, the year
grid, and facts read off it (busiest day, average per active day, longest run,
best weekday). Same `metric` param and empty/caching behavior as `/heatmap`.

### `GET /wrapped?handle=<handle>&year=<y>`
A published **Claude Wrapped** year-in-review (powers the `/wrapped/<handle>`
page). `year` optional — defaults to the current UTC year, falling back to the
previous one (so January visitors still land on last year's wrapped).

A published year is a snapshot of the machines that ran the command. Fields the
profile also knows (`tokens`, `activeMs`, `sessions`, `daysActive`, `streakBest`,
`peakDay`, `peakWeekday`) are kept current from every linked machine's daily
numbers, and are never lower than what was published. `sessions` has no dates, so
it stays as published when a machine's history can't be split by year. When the
rest of the snapshot has fallen behind, `fresh` says which fields are newer:
`{ "at": <epoch ms>, "fields": ["tokens", ...] }`. It is absent otherwise, and
when the profile publishes no daily numbers.

Response (abridged):
```json
{
  "schemaVersion": 1,
  "handle": "rarfile", "displayName": "Archer", "githubUser": "rar-file", "verified": true,
  "year": 2026, "publishedAt": 1751700000000,
  "wrapped": {
    "activeMs": 0, "sessions": 0, "tokens": 0, "prompts": 0,
    "streakBest": 0, "daysActive": 0, "linesAdded": 0, "linesRemoved": 0,
    "ships": 0, "cachePct": 0, "peakHour": 0, "peakDay": { "date": "2026-03-14", "activeMs": 0 },
    "longestSessionMs": 0, "marathonPct": 0, "compactions": 0, "subagentActiveMs": 0, "costUsd": 0,
    "topProjects": [{ "name": "...", "activeMs": 0 }],
    "topLanguages": [{ "name": "...", "edits": 0 }], "topModels": [{ "name": "...", "pct": 0 }],
    "toolMix": [{ "name": "...", "pct": 0 }]
  },
  "ts": 1718600000000
}
```
`404` if the handle is unknown or nothing is published for that year. The blob
is exactly what the owner published (opt-in, privacy-valved client-side,
clamped server-side) — never derived from private data. Cache: `max-age=300,
stale-while-revalidate=3600`.

### `GET /wrapped/<handle>.svg?year=<y>`
The Wrapped **share card** (640×336) — poster-style headline numbers for link
unfurls, READMEs, and Discord embeds. Always returns an SVG; unknown handle or
unpublished year renders a neutral placeholder. Cache: `max-age=300` (`60`
placeholder).

### `GET /preview/u/<handle>` &nbsp;·&nbsp; `GET /preview/wrapped/<handle>?year=<y>`
The page a chat app reads to preview a link. `vercel.json` sends link crawlers
(Discord, X, Slack, WhatsApp and others) here from `claude-rpc.com/u/<handle>`
and `/wrapped/<handle>`; browsers get the normal page. Holds a Discord
[component embed](https://docs.discord.com/developers/link-previews/component-embeds)
plus `og:` tags for everyone else. A GitHub picture appears for verified
profiles only. An unknown handle previews claude-rpc itself, with status `200`.
Never cached, because it answers at the same address as the normal page.

### `GET /preview/u/<handle>.gif` &nbsp;·&nbsp; `GET /preview/wrapped/<handle>.gif?year=<y>`
The animated picture on that preview (800×420, about 40KB). An unknown handle
gets a `302` to the home page's picture. Cache: `max-age=3600`.

### `GET /profile?handle=<handle>`
A single public profile (powers the `/u/<handle>` pages on the site).

Response:
```json
{
  "schemaVersion": 1,
  "profile": {
    "handle": "rarfile",
    "displayName": "Archer",
    "githubUser": "rar-file",
    "verified": true,
    "tokens": 0, "sessions": 0, "activeMs": 0, "streak": 0
  },
  "year": {
    "end": "2026-12-25",
    "levels": "0012304…",
    "busiest": { "date": "2026-10-14", "value": 6540000000 },
    "longestRun": 52,
    "bestWeekday": "Wednesday"
  },
  "ts": 1718600000000
}
```
`year` is what `/heatmap/<handle>.svg` draws, as data: one digit (0 to 4) per
day, oldest first, the last one on `end`, plus the facts `/stats` prints. It is
`null` until a machine has synced its days. The token count of each day is not
included. `404` if the handle is unknown. `githubUser` is only ever present on `verified`
rows. The internal per-machine map is never exposed. Cache: `max-age=60`.

### `GET /leaderboard?metric=<m>&limit=<n>`
Top-N public profiles, verified-first ranking.

| Param | Values | Default |
| ----- | ------ | ------- |
| `metric` | `tokens` \| `sessions` \| `activems` \| `streak` | `tokens` |
| `limit` | `1`..`2000` (2000 is everyone) | `50` |

Response:
```json
{
  "schemaVersion": 1, "metric": "tokens", "count": 2,
  "leaderboard": [ { "rank": 1, "handle": "...", "verified": true, "tokens": 0, "sessions": 0, "activeMs": 0, "streak": 0, "displayName": null, "githubUser": null } ],
  "ts": 1718600000000
}
```
Cache: `max-age=60`.

### `GET /refs.json`
Referral breakdown by allowlisted source: `{ schemaVersion, refs: { discord: 12, ... }, total, ts }`.
Cache: `max-age=60`.

### `GET /ref?s=<source>`
Fire-and-forget referral beacon. Counts one hit for an allowlisted `s` (e.g.
`discord`, `badge`, `readme`, `npm`, `hn`); ignores anything else. Always
returns `204 No Content`, never an error surface. `Cache-Control: no-store`.

### `GET /health`
Liveness check: `{ "ok": true, "schemaVersion": 1 }`.

### Web login (GitHub OAuth) — browser-driven

| Route | Purpose |
| ----- | ------- |
| `GET /auth/login?return=<path>` | Start the GitHub OAuth dance; 302 to GitHub. `return` must be a same-site path. |
| `GET /auth/callback` | OAuth redirect target; mints a stateless session token and 302s back to the site. |
| `GET /auth/me` | Who am I + linked profile. Requires `Authorization: Bearer <session>`. |

These require the deployment to be configured with `GITHUB_CLIENT_ID` /
`GITHUB_CLIENT_SECRET` / `SESSION_SECRET`; otherwise `/auth/login` and
`/auth/callback` return `503`, and Bearer sessions are ignored everywhere
(`/auth/me` answers `401`). Sessions
carry only the public GitHub login — the browser never sees an `instanceId`.

---

## POST routes

All POST bodies are JSON. The CLI is the primary client; the site uses a subset
via Bearer sessions.

Rate limits (a `429` when exceeded). The per-IP limit is one fixed window of
20 accepted requests per IP per minute, **shared** across every route that
uses it; the per-instance limit is one request per `instanceId` per minute,
scoped per route.

| Limit | Routes |
| ----- | ------ |
| per-IP **and** per-instance | `/report`, `/profile`, `/wrapped`, `/pair/start` (the per-instance window applies on the `instanceId` path, not to Bearer sessions) |
| per-IP only | `/verify/start`, `/verify/check`, `/pair/claim` |

| Route | Body (key fields) | What it does |
| ----- | ----------------- | ------------ |
| `POST /report` | `instanceId`, `sessionsDelta`, `tokensDelta`, `version`, `osFamily`, `install?`, `upd?`, `feat?`, `h?`, `node?` | Add anonymous community deltas. This is the **entire telemetry payload** — see [`validateReport`](../worker/src/index.js) and [`SECURITY.md`](../SECURITY.md). |
| `POST /profile` | `instanceId`, `handle`, `tokens?`, `sessions?`, `activeMs?`, `streak?`, `displayName?`, `daily?`, `version`, `osFamily` | Upsert a public leaderboard profile (absolute totals, clamped). `verified`/`githubUser` are set only by the verify/link flow, never the client. `daily` is `{ end: 'YYYY-MM-DD', tokens: number[], activeMin: number[] }` (oldest → newest, ≤371 days, last value = `end`), stored per machine for `/heatmap` and `/stats`. A malformed `daily` is dropped, never a 400. Omitting it keeps the stored series; `null` clears it. `GET /profile` returns it only as heatmap levels, never the daily counts. |
| `POST /wrapped` | `instanceId`, `year`, `wrapped` (allowlisted blob — see `GET /wrapped`) | Publish a Claude Wrapped year-in-review under the caller's published profile handle (403 without one). Opt-in one-shot (`claude-rpc wrapped --publish`); values are clamped, unknown fields dropped. Each machine of a linked identity publishes its own slice: a publish replaces only that machine's slice, and `GET /wrapped` serves the merge of all of them. Returns the public page URL. |
| `POST /verify/start` | `instanceId`, `githubUser?` | Issue a one-time gist-verification token. |
| `POST /verify/check` | `instanceId`, optional `gistId`, `resumed`, `pendingSince` | Confirm the token appears in a public gist; grants the verified check (merges into the canonical identity if one exists). With `gistId` the worker reads that gist directly (the CLI always sends it); without it, it falls back to scanning the public gists of the `githubUser` hint given to `/verify/start` (no hint → `422`). `resumed: true` marks a verification completing an earlier consent (the CLI's background retry); the internal `verifiedAt` stamp is then back-dated to `pendingSince` (ms epoch), bounded to [profile `createdAt` − 2 days, now], or to `createdAt` when omitted. |
| `POST /pair/start` | Bearer session **or** verified `instanceId` | Mint a one-time machine-link code (10-min TTL). |
| `POST /pair/claim` | `instanceId`, `code` | Claim a link code on a new machine; grants the same verified check and merges machines into one identity. A machine with no profile anywhere gets one **minted on the spot** (verified, handle = the GitHub login, suffixed on collision; `created: true` in the response) — this is what makes `setup --link <code>` a one-liner. |

`OPTIONS` on any route returns `204` with CORS preflight headers.

---

## What is NOT a contract

The KV storage layout behind these routes (key names like `total:counters`,
`pf:<id>`, `handle:<h>`, `board:index`, `alias:<id>`, `gh:<login>`,
the rate-limit and seen keys) is an **internal implementation detail** and may
change between releases. Consume the HTTP responses, never the KV. The exact
pixels of the `*.svg` images (colors, layout) are presentation, not contract —
the routes and their inputs are stable; the rendering may be refined.

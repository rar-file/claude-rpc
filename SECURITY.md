# Security & behavior disclosure

claude-rpc is a Discord Rich Presence daemon for Claude Code. To do its job it
has to (a) register itself to start on login and (b) wire commands into Claude
Code's hook system. Both are legitimate, documented behaviors — but they are
also patterns that automated supply-chain scanners (e.g. Socket.dev) flag,
because malware persists and injects the same way. This document is the
audit trail: every sensitive thing the package does, where in the source it
lives, why it's there, its blast radius, and how to reverse or disable it.

Everything below is verifiable against the published source — there is no
minified bundle, no obfuscation, no `eval`/`new Function`, and no remote code
fetch-and-execute anywhere in `src/`.

## TL;DR for reviewers

| Behavior | Where | Scope | Reversible? |
| --- | --- | --- | --- |
| Startup persistence | `src/install.js` → `addStartupEntry` (Windows Run key, macOS LaunchAgent, Linux `systemd --user`) + `selfHealOnUpdate` (installs it on update); `src/hook.js` → `ensureDaemonRunning` (SessionStart self-heal) | Per-user login autostart (no admin/root/system service) + a detached daemon (re)launched when you start a Claude Code session | Yes — `claude-rpc uninstall` / `removeStartupEntry`; disable every auto-start path with `autostart:false` (or `CLAUDE_RPC_NO_AUTOSTART=1` in the environment for the SessionStart self-heal) |
| PATH entry (packaged installs only) | `src/cli-path.js` → `ensureCliOnPath` | Windows: appends `<config dir>\bin` to the **user** PATH (HKCU\Environment, original value kind kept). macOS/Linux: one symlink, `~/.local/bin/claude-rpc` (or `/usr/local/bin/claude-rpc` on macOS when only that is on PATH and writable). npm/Homebrew installs are already on PATH and get nothing. | Yes — `claude-rpc uninstall` removes only its own entry/link; `CLAUDE_RPC_NO_PATH=1` skips it |
| Hook injection | `src/install.js` → `installHooks` | Only into Claude Code's own `settings.json`, only our own commands | Yes — `uninstallHooks` removes exactly what it added |
| Outbound network | `src/community.js`, `src/gist.js`, `src/usage.js`, `src/notify.js`, `default-config.js` | Anonymous counters + (opt-in) profile/gist/webhook + own read-only OAuth-usage poll + GIF assets | Telemetry: `community off`. Profile: `profile off`. Gist/webhook: opt-in only. Usage: `usage.enabled:false`. |
| Local subprocess | `reg.exe`, `wscript`, the daemon itself (`node`/packaged exe — via the Run key and the SessionStart self-heal) and its short-lived scan worker, `git`, `gh`, `npm`, `claude`, `security`, notifiers | Static or escaped args, no shell interpolation of untrusted input | n/a |

No credential access beyond the read-only Claude Code OAuth-token read for usage
polling (§3d), no filesystem scanning outside `~/.claude-rpc` and Claude Code
transcripts, no keylogging, no clipboard access, no AV/EDR evasion.

## 1. Startup persistence (login autostart, all platforms)

**Source:** `src/install.js`, `addStartupEntry` / `removeStartupEntry`; the
on-update install path lives in `selfHealOnUpdate`.

On Windows, `setup` writes one value:

```
HKCU\Software\Microsoft\Windows\CurrentVersion\Run
  ClaudeRPC = "<path-to-exe>" daemon
```

- **Why:** the Discord presence is driven by a long-lived daemon. If it doesn't
  restart on login, your presence silently stops working after every reboot.
- **Scope:** `HKCU` (current user) only. No admin elevation, no `HKLM`, no
  service install, no scheduled task.
- **Reverse it:** `claude-rpc uninstall` deletes the value. You can also delete
  it by hand in `regedit` or with
  `reg delete "HKCU\...\Run" /v ClaudeRPC /f`.
- The value points at the canonical install path (`%LOCALAPPDATA%`-class dir),
  not at wherever you happened to run the installer from — see
  `ensureCanonicalExe`.

**macOS and Linux** now get login autostart too, at per-user parity with Windows:

```
macOS  ~/Library/LaunchAgents/com.claude-rpc.daemon.plist   (launchctl, RunAtLoad)
Linux  ~/.config/systemd/user/claude-rpc.service            (systemctl --user enable)
```

- **Scope:** per-user only — a user LaunchAgent / `systemctl --user` unit, never
  a root/system daemon, LaunchDaemon, or system-wide service. No admin, no `sudo`.
- **Reverse it:** `claude-rpc uninstall` removes the plist/unit and unloads it
  (`removeStartupEntry`); or delete the file and `launchctl unload` /
  `systemctl --user disable` by hand.

**A login-autostart entry can appear on UPDATE, not only at `setup`.** Because
npm runs no install script (see intro), an `npm update` reaches you through the
daemon: the first time it starts after an update, `selfHealOnUpdate` re-wires
hooks, migrates config, **and installs the login-autostart entry above** so the
daemon comes up at login on the new version. This is the one place a
background-start entry is created without an explicit `setup`. It is gated by
`autostart` (default on) — set `autostart:false` to opt out of every auto-start
path — and is best-effort: if `launchctl`/`systemctl`/`reg` fails, nothing
breaks (the session self-heal below still covers startup).

Underneath all of this, on every platform, the `SessionStart` hook also
**self-heals** the daemon: if none is running when you start a Claude Code
session, the hook spawns one (detached, windowless), so presence is restored
after a reboot, crash, or OS sleep exactly when you next use Claude. It is the
same long-lived daemon launched the same way (`src/ensure-daemon.js` →
`spawnDaemonDetached`), a no-op when a daemon is already running, and
cooldown-guarded against spawn storms; the daemon's atomic single-instance claim
reaps any duplicate. Disable everything with `autostart:false` in config (then
manage the daemon yourself via `claude-rpc start` / `stop`).

## 2. Hook injection into Claude Code

**Source:** `src/install.js`, `installHooks` / `uninstallHooks`.

`setup` adds command hooks to Claude Code's `settings.json` for nine lifecycle
events — `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
`Stop`, `SubagentStop`, `Notification`, `SessionEnd`, `PreCompact` — plus up to
four newer ones that are **version-gated**: `SubagentStart` (Claude Code
2.0.43+), `PostToolUseFailure` (2.0.56+), `PostCompact` (2.1.76+) and
`StopFailure` (2.1.78+). Claude Code
rejects the *whole* hooks block (yours included) when it sees an event name it
doesn't know, so each of the four is wired only once the installed Claude Code
version — read from the newest transcript (`detectClaudeCodeVersion`) — is known
to support it, and is removed again if it isn't. Each entry looks like:

```jsonc
{ "matcher": "", "hooks": [{ "type": "command", "command": "\"<exe>\" hook Stop", "_claudeRpc": true }] }
// the per-tool-call events (PreToolUse, PostToolUse, PostToolUseFailure) also run async:
{ "matcher": "", "hooks": [{ "type": "command", "command": "\"<exe>\" hook PostToolUse", "async": true, "_claudeRpc": true }] }
```

`<exe>` is the packaged binary. npm and from-source installs write
`"<absolute node>" "<absolute path to src/hook.js>" <Event>` instead, because
Claude Code's hook shell may have neither `claude-rpc` nor `node` on its `PATH`.
`"async": true` makes Claude Code run the per-tool-call hooks in the background
instead of holding up each tool call; the once-per-turn events stay synchronous
so status changes land in order. `"_claudeRpc": true` is the ownership marker
described under **Scope** below.

- **Why:** this *is* the integration. Claude Code's hook system is the
  supported, documented way for a tool to observe session lifecycle. The hook
  reads the event JSON on stdin, updates its session's state file in the temp
  dir (`<tmp>/claude-rpc/state-<session>.json`, §5), and prints
  `{"continue":true}`. It never blocks, rewrites, or vetoes a tool call — see
  `src/hook.js`, `processHookEvent`.
- **What the hook reads:** tool name, file path of the active tool, token usage
  counters, and `git push`/`git commit` detection (for the "just shipped"
  card). It writes only to local state/log files. It does not read file
  *contents*, prompts, or responses beyond the usage counters Claude provides.
- **`SessionStart` additionally self-heals the daemon:** if none is running it
  spawns the (detached) daemon so presence is assured cross-platform — see §1
  and `ensureDaemonRunning`. Best-effort, gated by `autostart` (default on). It
  is the **only** hook event that launches a process; every other event just
  writes state and acks.
- **Scope:** the installer only ever touches hook objects it owns
  (`isOurHook`): ones carrying its `"_claudeRpc": true` marker or — for entries
  written before the marker existed — whose command contains `claude-rpc` or
  the exact absolute path of *this* install's `src/hook.js` (never just any
  `hook.js`). It rewrites its own objects in place, leaves other hooks in the
  same matcher group alone, and will not modify, reorder, or delete anyone
  else's hooks.
- **Reverse it:** `claude-rpc uninstall` (or `uninstallHooks`) strips exactly
  the entries it added and leaves the rest of `settings.json` intact.

## 3. Outbound network

There are seven distinct network behaviors: community totals (3a), gist
publishing (3b), web login & the public profile (3c), subscription-usage polling (3d),
the cosmetic GIF assets (3e), the opt-in status webhook (3f), and the
CLI auto-update check (3h). Each is independently optional. The separate
desktop dashboard app, if installed, additionally auto-updates itself (3g).

### 3a. Community totals (telemetry) — ON by default for fresh installs

**Source:** `src/community.js`; endpoint in `src/default-config.js`
(`community.endpoint`); receiving end is the full Worker source in
[`worker/src/index.js`](worker/src/index.js).

A fresh install mints an anonymous UUID v4 and the daemon POSTs to
`https://claude-rpc-totals.claude-rpc.workers.dev/report` every 30 minutes.
The **complete** payload (see `buildPayload`, enforced by the Worker's
`validateReport`) is:

```json
{
  "instanceId": "<random UUID v4>",
  "sessionsDelta": 3,
  "tokensDelta": 142000,
  "version": "1.10.0",
  "osFamily": "win32",
  "install": "packaged",
  "upd": "ok",
  "feat": ["settings", "status", "tui"],
  "h": { "boot": 1, "drop": 0, "loginFail": 0, "absent": 2, "actErr": 0, "flushFail": 0, "discord": true, "cc": "2.1" },
  "node": "22",
  "ts": 1716500000000
}
```

The last three (1.10+, `usageFacts` in `src/community.js`, allowlisted by the
Worker's `usageFields`) say how this copy was installed (`npm-global` / `npx` /
`brew` / `packaged` / `dev`), how its last auto-update went (`ok` / `off` /
`manual` / `perm` / `failed` / `pending` / `unknown`), and the **names** of
claude-rpc commands used on this machine in the last 7 days. Never arguments,
counts, or timestamps. The local record is `feature-usage.json` in the state
directory (command name → last-used time).

`h` (1.11+, `src/health.js`) is a rolling 24-hour count of daemon starts,
Discord disconnects, failed Discord logins, "Discord isn't running" retries (at
most one per 10 minutes), failed presence writes and failed community reports,
plus whether Discord is connected right now and the Claude Code `major.minor`
version. After a failed presence write it adds `aek`, a short error class
(`timeout`, `discord:<code>` or an errno), and when Discord refused the card,
`aef`: the name of the field it objected to (`assets.large_image`), picked from
a fixed list of activity field names. `node` is the Node.js major version
(`sea` for the packaged exe). Counts and enums only, no error messages. The local record is `health.json` in
the state directory.

What is **not** sent, ever: prompts, responses, file paths, file contents,
project/repo names, models, cost figures, usernames, hostnames, IP (beyond what
any HTTP request inherently exposes to Cloudflare's edge), or absolute counter
values — only forward deltas since the last accepted report.

- **Opt out any time:** `claude-rpc community off`.
- **Upgraders are protected:** anyone upgrading from a pre-v0.7 config is
  written `community.enabled: false`; re-enabling requires the explicit consent
  flow `claude-rpc community on`, which prints the payload schema first.
- **Why on by default:** the live badges in the README aggregate these counters.
  The trade-off is disclosed here, in the README, and at install time.
- **Auditable:** for these reports the Worker persists only one
  `total:counters` value (the two running sums, `{sessions, tokens}`), a
  30-day `seen:<instanceId>` active-install marker (`{ts, first, version, osFamily, install, upd, feat, h, node}`,
  refreshed at most daily), and rate-limit keys that expire within a minute.
  The source is in this repo.

### 3b. Gist badge publishing — only on explicit command

**Source:** `src/gist.js`. Runs **only** when you run `claude-rpc badge --gist`.
Publishes a badge SVG to *your own* GitHub gist via the `gh` CLI or a
`GH_TOKEN` you supply with `gist` scope. Hits `api.github.com` /
`gist.github.com`. Never runs unattended, never on install, never from the
daemon.

### 3c. Web login & public profile — opt-in

**Source:** `worker/src/index.js` (+ `worker/src/auth.js`), `site/link.html`.

"Log in with GitHub" on the website is plain OAuth (no scopes — public
identity only; we never see email or repos). Sessions are stateless signed
tokens holding **only your public GitHub login**, stored in your browser's
localStorage and expiring after 7 days. The browser never receives an
`instanceId` — that remains the CLI's local credential; the worker resolves
GitHub login → profile via the link your own gist verification created.
Worker-side storage adds: `gh:<login>` → profile link.

When the opt-in public profile is enabled (`profile on` + a handle), the daemon
also POSTs to `<endpoint>/profile` on the same 30-minute timer. Unlike the
anonymous 3a report, this one carries your chosen public identity. The
**complete** payload (`buildProfilePayload`, enforced by the worker's
`validateProfile`) is:

```json
{
  "instanceId": "<your local UUID>",
  "handle": "ada",
  "displayName": "Ada L.",
  "githubUser": "ada",
  "tokens": 142000000,
  "sessions": 1200,
  "activeMs": 360000000,
  "streak": 23,
  "daily": { "end": "2026-10-02", "tokens": [0, 41200000, …], "activeMin": [0, 95, …] },
  "version": "1.5.0",
  "osFamily": "linux",
  "ts": 1716500000000
}
```

It sends absolute totals (not deltas) and is idempotent worker-side (a SET, not
an add). `profile off` stops it.

**Per-day series (v1.5).** `daily` holds up to 371 days of two numbers per
**local** calendar day: total tokens and active minutes. It contains no project,
file, model or prompt data. It feeds the public `/heatmap/<handle>.svg` and
`/stats/<handle>.svg` images, which show anyone *which days* you used Claude
Code and how heavily. That reveals more than lifetime totals do, so there's a
switch: `"profile": { "heatmap": false }` sends `daily: null`, which deletes
the stored series on the next flush and keeps it off from then on. The series
is never returned by `GET /profile` or `/leaderboard`.

**The setup-time "connect GitHub?" question.** Since v1.4, an interactive
`claude-rpc setup` ends with one explicit y/N: *connect GitHub?* Answering
**y** runs the standard opt-in flow above (public profile, handle defaulting
to your GitHub login, gist verification) — nothing beyond that flow's
documented payload. Answering **n** (or Enter, the default) sends nothing and
stores only a local `ghConnectAsked` marker so setup never asks again;
non-interactive setups are never asked. There is no private identity tier:
the only way claude-rpc ever learns a GitHub identity is this same public,
consented profile flow.

**Background retry of a consented verification (v1.4.3).** Answering **y**
(or running `profile verify`) records a local `profile.verifyPending` marker
before any network step. If the server can't confirm the verification right
then, the daemon retries the *same* gist flow in the background after its
profile flush — backing off from 30 minutes to 12 hours, reusing one proof
gist rather than publishing new ones, and going quiet after 14 days (the
marker keeps `gaveUpAt`; `profile verify` restarts it). It only ever proves the
GitHub login you connected: if the `gh` CLI is logged out or has switched to a
different account, it waits and sends nothing. `profile off` pauses it;
`link` or a successful verify clears it. Upgrading from 1.4.0–1.4.2 infers the
marker only for installs whose config shows setup's yes-path (asked, a GitHub
login stored, publishing on, never verified) — the installs whose connect
failed during the 2026-08-20 → 09-11 server outage. The retry adds two
optional fields to `/verify/check` — `resumed: true` and `pendingSince` (the
local consent timestamp) — which the worker uses only to back-date an
internal, non-public `verifiedAt` stamp.

**Claude Wrapped (opt-in one-shot, never automatic).** `claude-rpc wrapped
--publish` publishes a year-in-review blob under your profile handle to
`<endpoint>/wrapped`, rendered at `claude-rpc.com/wrapped/<handle>`. It never
runs on a timer — it is a single explicit command, and the CLI **prints the
exact payload and asks for confirmation** before sending (non-TTY requires
`--yes`). The complete payload (`buildWrappedPayload`, enforced by the
worker's `validateWrapped`/`sanitizeWrapped` allowlist) is year-scoped
aggregate numbers — active time, sessions, prompts, tokens, cache %, lines,
ships, streak/peaks, estimated cost — plus up to 5 top project **names**, 5
language names, 4 model names with share %, and 3 tool names with share %. No
file paths, no prompts, no per-day breakdowns. Project names respect the
privacy lists and `privacy.patterns` before they ever appear in the preview;
anything you see in the confirmation box is everything the server sees. Each
publish replaces the previous one *from the same machine*: with linked
machines, each one publishes its own slice and the page shows their merge.
Records expire worker-side after ~14 months unless re-published.

### 3d. Subscription usage — your own token, to its issuer, ON by default

**Source:** `src/usage.js`; consumed by the daemon poll, `claude-rpc usage`,
and the `{usageWeeklyPct}`-family template variables.

The daemon reads the OAuth access token Claude Code already stores on your
machine (`~/.claude/.credentials.json`; the login keychain on macOS) and calls
`GET https://api.anthropic.com/api/oauth/usage` — the same internal endpoint
Claude Code's own `/usage` screen uses — every 10 minutes **while a session is
live**. The response (session %, weekly %, reset times) is cached in
`$TMPDIR/claude-rpc/usage.json`.

The trust boundary is deliberately narrow:

- The token is sent **only to `api.anthropic.com` — the party that issued
  it**. It is never logged, never written anywhere new, and never sent to the
  claude-rpc worker or any other host. Only the daemon and the one-shot
  `claude-rpc usage` command touch credentials; every other surface reads the
  percentage cache.
- **Read-only:** the refresh token is never used or modified. If the access
  token expires, polling goes quiet until Claude Code itself refreshes it.
- The percentages stay local unless **you** template them into your Discord
  card (a default rotation frame does, and disappears whenever data is
  missing or stale).
- Installs without OAuth credentials (API key, enterprise gateways) are
  silently skipped — there is nothing to fetch.
- **Off switch:** `usage.enabled: false` in `config.json` stops the polling,
  the command's live fetch, and the card frame in one go.

### 3e. Presence GIF assets — Discord-side only

`default-config.js` references `https://claude-rpc.com/img/clawd/clawd-*.gif`.
These URLs are handed to Discord as image keys; **Discord's** client fetches them to render
the card. The daemon itself doesn't download them. Swap them for your own URLs
in `config.json` if you prefer.

### 3f. Status webhook — opt-in, OFF by default

**Source:** `src/notify.js` (`postWebhook`), fired from the daemon's
`fireStatusSideEffects` (`src/daemon.js`). Dormant unless you set `webhook.url`
and list statuses in `webhook.on`. On a matching status transition the daemon
POSTs to your configured URL (a Slack/Discord channel or your own endpoint):

```json
{ "status": "notification", "project": "my-app", "model": "claude-opus-4-8", "justShipped": null, "ts": 1716500000000 }
```

`project` is the cwd-derived name — redacted to `"Claude Code"` when the
directory is privacy=hidden, and run through `sanitizeLabel` (strips shell /
PowerShell metacharacters) first; `model` is always sent. The webhook is
suppressed entirely while the card is paused or privacy=hidden. Turn it off by
removing `webhook.url`.

### 3g. Desktop dashboard auto-update — the optional Electron app only

**Source:** `dashboard/main.js` (`initAutoUpdater`, electron-updater). The *separate* desktop dashboard app, if you
install it, polls GitHub Releases hourly and downloads + installs updates on
quit (`autoDownload` / `autoInstallOnAppQuit`) over HTTPS. The release binaries
are currently **unsigned**, so update integrity rests on GitHub Releases + TLS
rather than a code signature — a known gap tracked for provenance + published
checksums. Avoid it by not installing the dashboard.

### 3h. CLI auto-update — ON by default, npm global installs only

**Source:** `src/updater.js`, called from the daemon; settings in
`default-config.js` (`update`). Every ~6 hours the daemon sends one plain
`GET https://registry.npmjs.org/claude-rpc/latest` (no identifiers, no
payload) and reads the `version` field. If a newer **same-major** release
exists and this copy was installed with `npm install -g`, it runs
`npm install -g claude-rpc@<exact version>` and restarts itself — the same
package, same npm integrity and provenance checks as a manual install.
Homebrew, `npx`, the packaged exe and source checkouts are never modified (they
only log that an update exists). A new major version is never installed
unattended, a failed install is not retried for 24 hours, and the version
string is validated as `x.y.z` before it reaches the command line.
**Turn it off:** `claude-rpc update off` (or `update.auto: false`).
`claude-rpc update` checks by hand; `claude-rpc update now` installs.

## 4. Local subprocesses

Every binary the package can spawn, with its trigger and argument shape. All
arguments are static constants or values we control — none interpolate
untrusted or remote input into a shell:

- `npm install -g claude-rpc@<x.y.z>` — auto-update / `update now` (`src/updater.js`, 3h).
- `reg.exe add/delete` — the Windows Run key (`src/install.js`).
- `wscript.exe` — runs the generated windowless startup shim (`src/install.js`).
- `powershell.exe -NoProfile -NonInteractive -EncodedCommand …` — packaged
  Windows installs only: adds/removes `<config dir>\bin` in the user PATH
  (`src/cli-path.js`); the script is generated from that fixed path.
- `launchctl load/unload` — the macOS LaunchAgent (`src/install.js`); args are
  the fixed plist path.
- `systemctl --user enable/disable/daemon-reload` — the Linux user service
  (`src/install.js`); args are the fixed unit name.
- `chcp.com 65001` — set the console to UTF-8 on Windows TTYs (`src/cli.js`).
- the claude-rpc runtime itself, as a short-lived **scan worker** — the daemon
  runs each transcript scan in a child process (`"<exe>" scan-worker`, or
  `"<node>" "<absolute src/scan-worker.js>"`) so the parse memory goes back to
  the OS when it exits (`src/scan-worker.js`). Fixed args (plus `--force` for a
  rescan), no shell; it writes `aggregate.json`, prints one JSON summary line,
  and exits. If it can't run, the daemon scans in-process instead.
- `git` — read last commit subject / branch for the "just shipped" card
  (`src/git.js`).
- `gh repo view --json isPrivate` — auto-hide GitHub-private repos from the card
  (`src/privacy.js`); 1.5s timeout, silent skip if `gh` is absent.
- `ps -eo comm=,args=` (macOS/Linux) / `powershell.exe Get-CimInstance
  Win32_Process` filtered to `claude|node|bun|deno` (Windows) — the daemon's
  60-second "is Claude Code still running?" liveness poll (`src/claude-proc.js`),
  so an open-but-quiet session shows *idle* instead of vanishing. Read-only, the
  result is one boolean, nothing is logged or sent anywhere; disable with
  `processDetection: false`.
- `gh gist` / `gh --version` — gist badge publishing, only under 3b
  (`src/gist.js`).
- `npm root -g` / `npm install -g` — resolve / promote the global install during
  `setup` (`src/install.js`, `src/cli.js`).
- `claude mcp add/remove` — register / unregister the MCP server on
  `mcp install` / `mcp uninstall` (`src/install.js`).
- `security find-generic-password` — read Claude Code's OAuth token from the
  macOS login keychain for usage polling (`src/usage.js`, §3d). Read-only; may
  prompt for keychain access.
- `osascript` / `powershell` / `notify-send` — the opt-in desktop notification
  (`src/notify.js`); off unless `notify.enabled`. The project label is
  interpolated but sanitized first (`sanitizeLabel`).

No subprocess passes untrusted or remote input to a shell — arguments are
static or escaped. The historical `shell: true` paths (`verifyHookPipe`, and the
gist `gh` wrapper on Windows) use only trusted args.

## 4a. Local dashboard server — only while `serve`, `wrapped` or `settings` runs

**Source:** `src/server/index.js`, `src/server/settings.js`. The daemon serves
no HTTP. `claude-rpc serve` / `wrapped` / `settings` (and the desktop app, which
runs `serve` for its window) start a server bound to **127.0.0.1 only**, port
47474 (`CLAUDE_RPC_PORT`).

- **Host allowlist:** requests whose `Host` isn't `localhost` / `127.0.0.1` /
  `::1` get 403, which closes DNS rebinding.
- **Read routes** return your own stats and config to the page.
- **Write routes** (`POST /api/settings`, `/api/daemon`, `/api/workspaces`)
  save `config.json`, start/stop the daemon, and set per-project visibility.
  Because any site open in your browser can send requests to localhost, they
  are accepted only when the `Origin` header is this exact host and port and
  the body is `application/json` (which a cross-site form cannot send without a
  CORS preflight the server never answers). A save is validated and written
  atomically; it can only change the claude-rpc config file.
- The desktop app's window gets no extra access: no preload script, no IPC,
  `sandbox` on, `nodeIntegration` off. It is the same page a browser tab gets.

## 5. What it stores locally

Three per-user locations (paths are defined in `src/paths.js`):

- **Data dir — `~/.claude-rpc/` on every OS** (`DATA_DIR`): `aggregate.json`
  (all-time stats), `scan-cache.json` (per-transcript scan cache),
  `events.jsonl` (Notification / compaction events, rotated to `.1` at 5 MB),
  `private-list.json` (runtime privacy toggles; `CLAUDE_RPC_PRIVATE_LIST`
  overrides the path), `version` (the last version that ran the on-update
  self-heal), `community-cursor.json` (how far the 3a counters have been
  reported) and `nudge-state.json` (which share-a-milestone nudge was last
  shown).
- **Config dir — per OS** (`USER_CONFIG_DIR`): `$XDG_CONFIG_HOME/claude-rpc/`
  (default `~/.config/claude-rpc/`) on Linux, `~/Library/Application
  Support/claude-rpc/` on macOS, `%APPDATA%\claude-rpc\` on Windows. Holds
  `config.json` (a from-source checkout keeps it next to the source instead)
  and `bin/` — the packaged binary's canonical copy and, on Windows, the
  windowless `claude-rpc-daemon.vbs` startup shim.
- **Temp dir — `<tmp>/claude-rpc/`** (`os.tmpdir()`, so a reboot clears it by
  design): `state-<session>.json` per live Claude Code session (plus a
  short-lived `.lock`), `state.json` for events that carry no session id,
  `daemon.pid`, `daemon.log` (rotated at 5 MB), `pause.json`
  (`claude-rpc pause`) and `usage.json` (the 3d percentage cache).

Beyond these (and any file you name yourself with `--out`), claude-rpc writes
only what §1 and §2 describe — the login-autostart entry and its own hooks in
`~/.claude/settings.json` — plus, when `setup` runs from `npx`, the global
`npm install -g claude-rpc` it promotes itself to (§4), and, if you run
`mcp install`, the registration `claude mcp add` makes. The scanner reads
Claude Code's transcript files (`~/.claude/projects/**/*.jsonl`) to build the
aggregates; it never writes there.

None of these files is uploaded. What leaves your machine is exactly what §3
lists: the anonymous counters (3a, on by default); the public profile, its
per-day heatmap series and Wrapped (3c — opt-in); gist badges (3b) and
the status webhook (3f), only when you set them up; and for the usage poll
(3d) your own Claude Code OAuth token, sent only to `api.anthropic.com`.

## 6. Privacy controls

Independent of telemetry, the Discord card has a privacy valve (`src/privacy.js`):
per-project `.claude-rpc.json`, a runtime private-list, config glob patterns, and
`gh`-based auto-hide of private repos. Levels: `public` / `name-only` / `hidden`.
Local dashboards and aggregates are never redacted — privacy is a one-way valve
from local state to Discord only.

## Supported versions

Security fixes land on the latest release line only.

| Version | Supported |
| ------- | --------- |
| 1.5.x   | Yes |
| < 1.5   | No — upgrade (`npx claude-rpc@latest setup`, `brew upgrade claude-rpc`, or the [latest release](https://github.com/rar-file/claude-rpc/releases/latest)) |

The community worker is a single always-current deployment, so a worker fix
reaches everyone without an upgrade.

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it
privately through GitHub's private vulnerability reporting:
https://github.com/rar-file/claude-rpc/security/advisories/new — or, if that
isn't available to you, email c.archer.simmons@gmail.com. Please include the
version (`claude-rpc --version`), OS, and repro steps.

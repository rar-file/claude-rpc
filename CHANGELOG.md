# Changelog

All notable changes to claude-rpc. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [2.0.4] - 2027-01-01

**Fixed**
- **The card could get stuck or lose its picture for no clear reason.** Every card also named a small status icon that our Discord app doesn't have, so Discord re-downloaded the app's picture list for each update (about 300 times an hour while you work). Whenever one of those downloads failed, Discord refused the whole card with "Unknown Error". The missing icon is no longer sent, which takes it down to about one request an hour. If you use your own Discord app (`clientId`), your icons are still sent.
- If Discord can't fetch the main picture, the card is tried again, then shown without the picture for 2 minutes. Before, each refused card left the old one up, or dropped to a plain card without its button for 10 minutes.
- **The Mac app and the standalone Mac program didn't start.** The `claude-rpc` program inside them was signed in a way that stops Node from running, so it crashed before doing anything. npm and Homebrew installs were never affected.

## [2.0.3] - 2026-12-29

**Fixed**
- **A newly linked computer never sent its numbers.** `claude-rpc link <code>` and `setup --link` said "linked" but left publishing off, so a new profile stayed at 0 tokens and a second computer was never added. Linking now turns it on and publishes straight away. Profiles already stuck at 0 fix themselves after updating.
- **The session's token count left out its subagents.** Subagents run in their own transcript files, which the live count never read, so a session that leaned on them could show a small fraction of its real use. The card and every other screen now include them (updated with each rescan, every 5 minutes by default).
- **The terminal dashboard, `status`, `statusline` and the web dashboard showed 0 tokens and the wrong model.** Only the Discord card read the live transcript; the others showed the model the session started with, so a switch with `/model` never appeared. They all read it now.
- **Project token counts were far too low.** `claude-rpc projects` showed only input + output, leaving out cache (usually over 95% of all tokens), and no project total included work done by subagents. Both now count, so projects add up to your lifetime total. Project cost, tool calls and lines changed include subagents too, and the dashboard's project panel shows cached tokens.
- **The card said Idle while a background subagent was still working.** It now stays on Working until the last subagent finishes, and still clears if you close the terminal. Thanks to motionzlol (#58).

**Added**
- Opus 5.6 and Sonnet 5.6 in the price table. They were already counted under their own names, at 5.5's prices, which are the same.

**Changed**
- The presence GIFs now live in this repo (`site/img/clawd/`) and load from claude-rpc.com. Existing configs keep working as they are.

## [2.0.2] - 2026-12-11

**Fixed**
- A Claude Code session opened before setup (or before a hook repair) now shows on Discord. Claude Code loads hooks only when a session starts, so such a session used to stay invisible until Claude was restarted; the daemon now picks it up from its transcript.
- Auto-update installs a release shortly after its 2-hour settling window instead of waiting for the next 6-hourly check (up to 12 hours behind before).

## [2.0.1] - 2026-12-11

**Fixed**
- **Windows setup no longer gives up when the install path has spaces or accented letters.** 2.0.0 refused to wire hooks when Windows couldn't shorten the path, so setup stopped before starting the daemon and no card appeared. It now wires a form every hook shell can run.
- **A Discord connection that accepts but never answers no longer blocks the card.** The daemon used to retry that same connection forever; it now moves on to any other Discord connection on the machine, and waits at most a minute between retries instead of five.
- **Two daemons can no longer start at once on Windows.** A clock rounding difference could make a daemon that was just starting look dead, letting a second one start and fight it over the card.
- **It repairs itself.** The daemon checks every 10 minutes that its Claude Code hooks exist and can run, and re-wires them if not. A daemon that died mid-session restarts on your next prompt instead of your next session, and an update whose hook re-wire failed is retried.
- **Reopening Claude Code in the same folder shows the card again** even if its hooks aren't firing yet.

## [2.0.0] - 2026-12-11

2.0 keeps 1.x's config, hooks, data and commands: nothing to migrate. Installs on 1.11 or newer update themselves; older ones need `npm i -g claude-rpc@latest` (or a fresh download) once.

**Fixed**
- **An unresponsive Discord is handled properly.** Only one presence write waits for a reply at a time, the reconnect backoff resets only once Discord actually answers a write (it used to reset on connect, so a Discord that never answered was reconnected to every few seconds), and cleaning up our own connection is no longer counted as extra errors that hid the real cause. A login Discord closes early is no longer also counted as a dropped connection.
- **Claude Code detection finds npm/pnpm shims again, and stops mistaking the Desktop app for Code.** A `claude` binary hosted by node/bun/deno as argv[1] (including after space-separated flags like `--inspect` or `--max-old-space-size 4096`, and after `bun run` / `deno run`) is detected again; markers are only read from argv[0]/argv[1]; the Linux Desktop exclusion is restored (including a "Claude Desktop" directory with a space); directories merely containing "desktop" (desktop-tools, my-desktop) no longer veto a real Code binary; an empty command line no longer matches; and Unix detection is scoped to the current user. A `-e`/`--eval` argument is terminal — nothing after it is the binary.
- **A quoted hook on Windows now fails loudly instead of wiring a broken one.** When 8.3 short names are disabled and the install path contains spaces or non-ASCII, setup refuses to wire the PowerShell-broken quoted hook and tells you to install to a space-free path, instead of reporting success. Doctor reports the same case.
- **Corrupt settings are refused, never silently wiped.** Hook install/uninstall abort when `~/.claude/settings.json` exists but doesn't parse — or parses to something that isn't an object (`null`, `"x"`, `42`, `[]`) — instead of writing back an empty object and destroying your hooks, MCP servers and settings. The CLI does the same for `config.json`. All of these writes are now atomic.
- **A recycled pid can no longer be mistaken for the daemon.** Stop/replace require the heartbeat to name that pid (with a 2s grace for a daemon that claimed its pid file a moment ago and hasn't written its first heartbeat yet), so an unrelated process that reused the pid is never killed. The daemon's spawn-failure counter now actually records failures: a failed spawn throws (including a child with no pid, which is how Node reports a missing executable), a previous attempt that never produced a live daemon is recorded, and the counter is cleared only once a daemon is actually up. Doctor surfaces it after 3 consecutive failures.
- **Packaged auto-update swaps the running exe with retried renames**, so a transient lock no longer leaves the canonical exe missing.
- **Keepalive presence re-asserts are no longer dropped as duplicates**, and Discord IPC discovery retries the raw runtime directory before falling back to `/tmp`, so snap/flatpak sockets aren't lost when the runtime dir can't be resolved.

**Changed**
- **Caller claims can no longer override a token's kind or expiry.** `mintToken` spreads claims first, so a state token can never be replayed as a session and its lifetime can't be extended.
- **The adoption snapshot label is honest now.** "Active with first marker", not "since tracking began" — markers expire after 30 days of silence, so the count is installs still active with a first-seen marker, not a cumulative total.
- **The `/report` duplicate comment is corrected.** The worker's 60s rate window does not bound duplicates from a 30-minute flush — a crash-resend lands in a fresh window and counts in full. Exposure is one duplicate per crash; accepted for vanity totals.
- **GitHub usernames accept `@user` and profile URLs.** The worker normalizes them the same way the local code does, and resolve/link use the normalized login for the KV key and the stored profile.
- **One shared `escapeXml`, one canonical `fmtNum`/`fmtHours`.** The seven copies of the XML escaper are now a single import-free module (null renders as empty, never the literal "null"); the formatters come from `src/fmt.js` (the heatmap keeps its pinned import-free copies, now with the negative sign fixed: `fmtNum(-1500)` → `"-1.5k"`). `rangeToDays` clamps to 366 days and `rangeLabel` matches, so a badge never claims 99,999 days. The worker profile card is now `renderCommunityProfileCard` and the CLI's ASCII heatmap is `renderAsciiHeatmap`, so the names stop colliding.
- **npm publishes only after the Windows build succeeds**, and a macOS runner that never turns up no longer blocks the GitHub release. 1.11.2 and 1.11.3 reached npm without downloads for the desktop app, which left those installs unable to update.

## [1.11.3] - 2026-12-10

**Changed**
- **New-install counts are now measurable.** The anonymous seen marker records the first time an install is seen, so the owner-only adoption snapshot can now report new (or returning after 30+ days) installs in the last 24 hours / 7 days / since tracking began (2026-12-07), broken down by operating system. No new data leaves the machine — same anonymous counters, no messages or paths. `claude-rpc community off` still turns it all off.

**Fixed**
- **A failed read of the seen marker no longer rebirths an old install as new.** If the stored marker could not be read (a failed KV read or corrupt JSON), the marker was rewritten with a fresh first-seen time, permanently counting a pre-existing install as a new one. It is now rewritten without a first-seen time, so it is excluded from new-install counts instead.

## [1.11.2] - 2026-12-03

**Fixed**
- **A card Discord refuses no longer gets resent all day.** When Discord rejected a presence update, the daemon resent the same update on every push, up to hundreds of failed writes a day, and the card stayed blank. It now stops resending that update for 10 minutes and shows a plain card (name, details, state and timer) in its place.
- More fields are checked before sending: image keys (empty, or over 256 characters), activity type, start time and party size. A bad value is dropped on its own instead of failing the whole update.

**Changed**
- When Discord refuses the card, the anonymous report adds the name of the field it objected to (such as `assets.large_image`), taken from a fixed list of field names. It never includes values or message text.

## [1.11.1] - 2026-11-29

**Fixed**
- **One bad field no longer blanks your Discord card.** Discord rejects the whole presence update if any field is invalid, such as text shorter than 2 characters (often an empty template value) or a button with no `http(s)` link. The daemon then retried the same rejected frame on every push. Each field is now cleaned or dropped on its own, and text is cut by character, so an emoji at the 128-character limit isn't split in half.
- Process detection only treats the program itself (argv[0]) as the `claude` binary, so arguments that end in `/Claude` (like Linux Claude Desktop's profile directory) can't count.

**Changed**
- The anonymous report adds a short class for the last failed presence write (`timeout`, `discord:<code>` or an errno like `epipe`) so failures can be diagnosed. It contains no message text or paths.

## [1.11.0] - 2026-11-28

**Changed**

- **Ready for 2.0.** Auto-update now installs 2.x on a 1.x install by itself. Other major-version jumps still wait for you. 2.0 keeps 1.x's config, hooks and data, so nothing breaks.
- The anonymous community report adds daemon and Discord health: a 24-hour count of daemon restarts, Discord disconnects, failed Discord logins, failed card updates and failed reports, whether Discord is connected, and the Claude Code and Node versions. It's counts only, never messages or paths. Details are in SECURITY.md, and `claude-rpc community off` turns it all off.

## [1.10.0] - 2026-11-27

**Fixed**

- **The Windows exe and the macOS binary now update themselves.** Until now only npm installs auto-updated. The standalone `claude-rpc.exe`, and the copy the desktop app installs, only wrote "update available" to a log nobody reads, so they stayed on whatever version you first installed. The daemon now downloads the new binary from the GitHub release, checks it against the release's SHA256SUMS, test-runs it, swaps it in and restarts on it. `claude-rpc update off` turns it off. It starts working from this release onward, because older releases have no checksums.
- Re-running setup from an older desktop app no longer downgrades a binary that has already updated itself.

**Removed**

- **Squads.** Private weekly mini-boards are gone from the CLI, the website and the worker. `claude-rpc squad` no longer exists, the `/squad*` worker routes are retired, and old `/squads` links redirect to the leaderboard. Squad data has been deleted.

**Changed**

- The anonymous community report now also sends how claude-rpc was installed, how its last auto-update went, and the names (only) of claude-rpc commands used in the last 7 days, so effort goes to the features people actually use. Details are in SECURITY.md. `claude-rpc community off` turns the whole report off.

## [1.9.0] - 2026-11-18

**Fixed**

- **`claude-rpc stop` now stays stopped.** Stopping used to last only until the next Claude Code session opened, which started the daemon right back up. A stop now holds across sessions and reboots until `claude-rpc start` (or `restart`/`setup`). It waits for the daemon to actually exit, and a leftover second daemon exits within 30 seconds. The settings page and the desktop app's tray do the same.
- **Updates now actually take effect.** After `npm i -g`, an auto-update or a desktop-app update, the daemon kept running the old code until a reboot, because nothing restarted it. The daemon now notices new files on disk and restarts onto them, and the session hook and `setup` replace a daemon older than themselves. `claude-rpc status` shows when the running daemon is a different version.
- **Auto-update no longer leaves two daemons running.** The restart after an update deleted the new daemon's pid file, so `status` said "not running", the next session started a second daemon, and `stop` could only ever kill one of them.
- **Auto-update no longer reinstalls in a loop.** Where npm keeps its global packages somewhere other than claude-rpc's own folder (Volta, pnpm, a changed npm prefix), npm reported success, the daemon restarted on the same old version and installed again every 5 minutes. The installed version is now checked, and a mismatch is reported as a failure. A global folder that needs admin rights is now a one-line notice instead of a daily failed attempt.
- **`claude-rpc update status` shows what happened**: when it last checked, the latest version, why it didn't install, the last failure, and whether the running daemon is out of date.
- **`uninstall` stops the daemon.** A daemon left running after uninstall used to put the hooks and login autostart back the next time it updated.
- **No more phantom "running" daemon after a reboot or crash.** On Windows and macOS the old pid file survives a reboot; if that pid was reused by another process, the daemon looked alive and never restarted. A heartbeat now tells the difference.
- `autostart: false` is now respected by `setup`, `doctor --fix` and the desktop app (they used to re-enable login autostart).
- **The board keeps counting after a machine's local total drops.** Before 1.7.2, transcripts Claude Code deleted after 30 days were subtracted from your total, and a wiped scan cache or a reinstall does the same today. The board then froze that machine's number until its local count climbed back past the old peak. New usage now counts straight away, and the number never goes down.

**Added**

- **`claude-rpc profile` shows where your board number comes from**: this machine's tokens, the total across your linked machines, any linked machine that hasn't published in days, and a publish the board refused (with the fix). An unlinked second machine whose publishes are refused as "handle taken" used to fail silently forever.

## [1.8.0] - 2026-11-12

**Added**

- **Settings in the browser.** `claude-rpc settings` (or the Settings link on the dashboard) opens a page where you edit what the card says for each status, its images, extra frames and buttons, with a live preview; start, stop and restart the daemon and read its log; and choose per project whether it shows as public, name only or hidden. Saving writes only the fields you changed, so defaults keep updating with new releases.

**Changed**

- **The desktop app is now a thin shell.** Its own seven-tab settings window is gone; the app shows the same settings page as `claude-rpc settings`, and keeps what a browser tab can't do: running setup on first launch, the tray icon with daemon controls, and auto-update. About 1,900 lines of duplicate UI removed, and the window no longer has any privileged bridge into the system.
- `claude-rpc serve`, `wrapped` and `settings` now open the page in the dashboard that is already running instead of failing with "port in use".

## [1.7.4] - 2026-11-12

**Fixed**

- **New models show up under their own name and a sensible price.** A model released after the price table was written (Fable 5.2, say) used to be folded into the oldest row of its family: it appeared as "Fable 5" in the model mix and was priced at 5.0 rates. Stats are now grouped by the model's real version, and an unknown version borrows the price of its nearest earlier release instead of an old generic rate.
- **Prices updated** to the 2026-11-12 list: Fable 5.2 and Mythos 5.2 added ($8 / $40), Sonnet 5.5 cache reads corrected to $0.10. The first scan after updating re-reads your transcripts once so existing history is re-priced.

## [1.7.3] - 2026-11-12

**Fixed**

- **Presence shows up within about 15 seconds of opening Discord.** When Discord wasn't running, the daemon backed off to one connection attempt every 5 minutes, so opening Discord after Claude Code could leave the card missing for minutes. It now checks every 15 seconds while Discord is closed, and keeps the long backoff only for a Discord client that is running but failing.

## [1.7.2] - 2026-11-04

**Fixed**

- **Hooks work when Claude Code runs them through PowerShell** ([#48](https://github.com/rar-file/claude-rpc/issues/48)). On Windows the hook command started with a quoted path, which PowerShell reads as an expression, so every hook event failed. Paths with spaces now use their short 8.3 form unquoted (`C:/PROGRA~1/nodejs/node.exe`), which sh, cmd and PowerShell all run. `setup` now tests the hook through PowerShell rather than calling node directly, so it catches a broken command. Existing installs are rewired on update.
- **`npx claude-rpc@latest setup` wires hooks and autostart to the global install**, not npx's throwaway cache.
- **Lifetime totals no longer shrink.** Claude Code deletes transcripts older than 30 days, and their tokens, sessions and time used to drop out of your totals and your leaderboard profile with them. Deleted transcripts now keep counting, and the server never lowers a machine's lifetime numbers. History lost before this release can't be recovered.

## [1.7.1] - 2026-10-28

**Added**

- **`claude-rpc share`.** One command saves the poster PNG for the last week (or `month`, `year`, `all`) and copies a caption with your real numbers and a link to the clipboard. Nothing is posted; you paste it where you like.
- **Setup asks once about the Discord.** At the end of `setup`, a one-time y/N offers to open the community Discord invite. The answer is remembered and setup never asks again.

## [1.7.0] - 2026-10-28

**Added**

- **Auto-update.** On `npm install -g` installs (which is what `npx claude-rpc@latest setup` leaves you with) the daemon checks the npm registry every 6 hours and installs a newer release from the same major version, then restarts itself. A new release has to be seen for 2 hours before it is installed, a failed install isn't retried for 24 hours, and a new major version is never installed unattended. Homebrew, the standalone exe and source checkouts only get a notice. `claude-rpc update` checks by hand, `update now` installs, `update off` turns it off. Details in SECURITY.md §3h.
- **A Discord server.** Join from `claude-rpc.com/get` (install first, then the invite); `setup` ends with a pointer to it.

**Changed**

- **The "Get claude-rpc →" button on your Discord card now opens `claude-rpc.com/get`**, the install page, instead of the home page. Existing configs that still have the old default are migrated; a customised button is left alone.

## [1.6.0] - 2026-10-23

**Added**

- **Tab completion** for bash, zsh, fish and PowerShell: `claude-rpc completion install` (setup offers it once). Commands, sub-commands, flags, flag values, project names and file paths complete; zsh, fish and PowerShell show a one-line description next to each. The scripts ask claude-rpc for candidates, so new commands complete without reinstalling. `uninstall` removes it.
- **`claude-rpc statcards`**: every shareable card in one place. Run it bare for a menu (pick a card, then a live link, PNG or SVG), or script it: `statcards stats --link --md`, `statcards poster --png`, `statcards badge --metric streak --svg`. Live links print the URL, Markdown and an `<img>` tag and copy the Markdown to your clipboard; PNGs are 2× and drawn with whatever the machine already has (rsvg-convert, or Chrome / Edge / Brave / Chromium headless), so there is still nothing to install.
- **`claude-rpc help <command>`** (or `<command> --help`): options, choices and examples for one command.
- A mistyped command gets a "did you mean" (`claude-rpc stauts` → `status`).

**Changed**

- **`claude-rpc help` is rebuilt**: grouped into Get started / Your stats / Share / Privacy / Online / Daemon / Troubleshoot, one line per command, down from 52 rows.
- Fewer names to remember: `scan --force`, `week --compare`, `projects <name>`, `private off` / `private status`, `pause off`, `logs` and `statcards` are now the documented forms. `rescan`, `compare`, `project`, `public`, `privacy`, `resume`, `unpause`, `tail`, `log`, `dump`, `install`, `badge`, `card`, `github-stat`, `calendar`, `session-card` and `readme` all still work as before.
- **Releases are one command** (`npm run release -- minor --note "…"`): it bumps every version string, rolls the changelog, tests, tags and pushes, and CI does the rest. The Homebrew tap now updates itself from npm.

## [1.5.4] - 2026-10-22

1.5.3 was never published; its changes ship here.

**Changed — faster**

- **Every hook is ~10ms faster** (9–17%, about 60–67ms wall per event including Node start-up). The hook no longer loads `fs/promises`, the fs streams, `child_process` or `perf_hooks` it never uses.
- **Full transcript scans are ~25% faster** and use ~12% less memory; `claude-rpc --version`, `vars` and other light commands start 11–12% faster because each command now loads only the modules it uses.
- The Discord card is byte-for-byte unchanged (golden-tested across every status, model and rotation frame).

**Fixed**

- **`claude-rpc <command>` works after installing the exe or the desktop app.** Packaged installs copy themselves to `<config dir>/bin`, which no shell searches, so every command setup and the docs tell you to run (`claude-rpc doctor`, `backfill`, `link`, …) came back "command not found" / "is not recognized". Setup now puts `claude-rpc` on PATH: on Windows it adds that folder to your user PATH (open a new terminal); on macOS/Linux it links `~/.local/bin/claude-rpc` (or `/usr/local/bin` on macOS when that's the one on PATH) and tells you the one line to add if `~/.local/bin` isn't on PATH. `doctor` checks it and `doctor --fix` repairs it; `uninstall` removes it; `CLAUDE_RPC_NO_PATH=1` opts out. Setup's closing hints show a command that works in the current terminal, and "unknown command" now gives the update step for your install type (release download, Homebrew, npx or npm).
- `claude-rpc restart` waits for the new daemon and confirms it, like `start`, so a `stop` right after it no longer reports "not running" while leaving the new daemon up (`doctor --fix` restarts wait too).
- **Output tokens were under-counted by ~8%.** Claude Code writes one transcript line per content block of a reply, each repeating the reply's usage, and claude-rpc counted only the first. But `output_tokens` is still climbing while a reply streams, so the first line (often a thinking block) carries an early, smaller figure. Each reply now counts once at its final usage, in lifetime stats, cost and the card's live session count alike. Input and cache tokens, turns and the overall total barely move, since cache reads dominate them; cost rises slightly. History re-parses once on the next scan to pick this up.
- **Cost estimates:** Sonnet 5.5 cache reads are $0.20/MTok, not the $0.10 1.5.2 shipped, so Sonnet 5.5 costs read about half of the real figure; history is recomputed on the next scan. Claude Mythos 5 / 5.1 are priced at their Fable-tier rates (they fell back to Sonnet's) and named "Mythos 5.1" (was "Claude"); a newer Haiku 5.x no longer falls back to 4.x-era rates.
- **Community totals no longer inflate after a reboot.** The "already reported" cursor lived in the temp dir; a reboot or temp purge reset it and the next flush re-sent the install's whole lifetime. It now lives in `~/.claude-rpc`, is adopted once from the old location, and an install whose old cursor was already wiped reports only new growth. Share nudges also stop re-appearing after a reboot.
- **Privacy patterns ignore case everywhere**, as documented. A plain pattern whose case differed from the folder name hid it on the card but not from `wrapped --publish` (or the reverse).
- `claude-rpc private` / `public` now take effect even when the desktop app has a visibility setting for the same folder.
- **Desktop app:** saving settings no longer deletes the default "Get claude-rpc" button (or freezes other defaults into `config.json`): only fields you changed are written. One instance at a time; Dock click reopens the window on macOS; the header shows the real version; "Open web dashboard" opens one tab.
- **macOS auto-update feed:** releases now ship the zip that `latest-mac.yml` points the updater at (previously only the `.dmg` was listed). `builder-debug.yml` is no longer uploaded.
- **Web dashboard** follows per-session state again (the live rail only refreshed on rescans), its Discord preview shows the `byStatus` frames the card actually renders, a second `serve` on a busy port exits with a clear message instead of hanging, and heatmap clicks, "All time" charts and range totals are correct.
- **VS Code extension** reads per-session state files; real sessions no longer show "Away".
- **Discord IPC:** a login that timed out no longer leaves an orphaned socket that later knocked the healthy connection offline.
- `doctor` checks the per-session state files (it passed on a days-old legacy file); EPERM pids count as alive. `wrapped --publish --year` without a value errors instead of publishing "NaN". `config.json` writes are atomic. `recap`/MCP numbers format like everything else (`999999` → `1.00M`, was `1000.0k`).
- **Site:** `/examples` card images (404 since the clean-URL move), Linux/iOS download buttons, `/install` served as text, consistent fonts and number formatting across pages, `install.sh` swaps the binary in atomically and keeps setup's prompt under `curl | sh`.
- Plugin bootstrap: a clean no-op on native Windows, and it runs setup when claude-rpc is installed but its hooks were never wired.
- `npm test` no longer writes into your real `~/.claude-rpc` or temp state.

**Removed**

- Unused site images (735 KB), dead CSS/UI code (the web dashboard's theme toggle had no light theme), and renderer IPC nothing called.

## [1.5.2] - 2026-10-14

**Added — newer Claude Code**

- **Claude Code's newer hook events.** `PostToolUseFailure` (a failed tool call never fires `PostToolUse`, so the card kept saying "running Bash" until the next tool), `StopFailure` (a turn that ends on an API error never fires `Stop`, so the card stayed "working"), and `PostCompact`. A manual `/compact` now returns to idle, and an auto-compaction resumes work.
- **They're wired only when your Claude Code supports them.** On older Claude Code, one unknown event name in `settings.json` switches off *every* hook, the user's own included (checked on 2.0.0). claude-rpc reads the Claude Code version from your newest transcript and adds each event only from the release that introduced it: `PostToolUseFailure` 2.0.56, `PostCompact` 2.1.76, `StopFailure` 2.1.78. When Claude Code updates later, the hooks are re-wired on the next daemon start.
- **Cost estimates for the 5.x models:** Opus 5.5 ($4/$20), Opus 5, Sonnet 5.5 (cache reads $0.10), Sonnet 5, Haiku 5.5 ($0.10/$0.50) and Fable 5.1 (cache reads $0.25). They had been falling back to older per-tier rates, so Haiku 5.5 read 10x too high. `claude-opus-5-5[1m]` style ids now price as their model.
- Checked against Claude Code 2.1.296: subagents and parallel agents (including workflow agents, which run as subagents) count toward the parent session, appear under it in stats with their own model, and don't show up as extra concurrent sessions.

## [1.5.1] - 2026-10-14

**Changed — lighter**

- **Tool calls no longer wait on claude-rpc.** The `PreToolUse`/`PostToolUse` hooks fire twice per tool call and each cost a node start-up (~90ms), all of it blocking. They're now wired `"async": true`, so Claude Code runs them in the background. Late arrivals are ordered by when each hook was dispatched, so a slow one can't overwrite a newer status. Existing installs are re-wired automatically the first time the updated daemon starts.
- **The daemon idles at ~55MB instead of 120-290MB.** Transcript scans now run in a short-lived child process and read files in 1MB chunks instead of whole, so the parse memory goes back to the OS instead of staying with the always-on daemon. A cold scan of 155MB of transcripts used to leave the daemon at ~230MB.

**Added**

- `CLAUDE_RPC_NO_AUTOSTART=1` stops a session start from launching the daemon, for CI and containers where editing `config.json` isn't practical.

## [1.5.0] - 2026-10-14

**Added**

- **A live stats card with a 12-month heatmap for your README:** `GET /stats/<handle>.svg`. It shows lifetime tokens, sessions, hours and streak above a GitHub-style grid of the last year. Under the grid it lists your busiest day, average per active day, longest run and best weekday. `?metric=hours` shades by time instead of tokens. Paste it once and it refreshes itself. `claude-rpc readme` and your `/u/<handle>` page now lead with it.
- **`GET /heatmap/<handle>.svg`**: the grid on its own.
- **Shading is relative to your own year** (quartiles of your active days), so a 50M-a-day user and a 5B-a-day user both get a readable map.
- **Linked machines add up.** Each machine's days are stored separately and summed per date, the same way lifetime totals are merged.
- **`claude-rpc calendar --metric tokens|hours` and `--card`.** The local heatmap now uses the same renderer as the live endpoints, so a local render and the README card match. `--card` renders the stats + heatmap card offline, and `--gist` publishes either.
- The profile flush now carries `daily`: per-day tokens and active minutes for the last year, with nothing else per day. It costs no extra worker writes. Turn it off with `"profile": { "heatmap": false }`, which also deletes what's stored. See `SECURITY.md`.

**Changed**

- **Token counts past a trillion read as `T`.** The community total crossed 1e12 and every formatter topped out at `B`, so badges and pages showed `5261.86B`. The CLI, dashboard, MCP/recap output, worker badges and cards, and the site now say `5.26T`.
- `claude-rpc calendar` has a new look: month and weekday labels, quartile shading, and hover titles per day. Its default metric is still hours.

**Fixed**

- **The Windows dashboard opens again.** `port.js` was left out of the packaged `app.asar`, so 1.4.2 and 1.4.3 died on launch with a main-process error (#39). A test now fails if any file the dashboard `require()`s is missing from the package list.
- **Claude Desktop on Linux no longer counts as Claude Code.** Its Electron child processes carry `--user-data-dir=…/.config/Claude`, which process detection read as a `claude` binary, so the idle card never cleared while the desktop app sat in the tray (#40).

## [1.4.3] - 2026-09-14

**Fixed**

- **"Connect GitHub?" answers that hit a server error now finish on their own.** From 2026-08-20 to 2026-09-11 the leaderboard worker ran out of its daily storage-write quota by ~05:00 UTC every day, so for most of each day `/verify/start` failed for anyone who answered **y** to setup's connect question (or ran `profile verify`). Setup asks exactly once, so those installs were left publishing an *unverified* profile — ranked below every verified one and capped at 1B tokens — with no prompt to try again. Consent is now recorded locally (`profile.verifyPending`) before any network step, and the daemon retries the same public-gist verification in the background after its profile flush until it lands: 30-minute backoff doubling to 12 hours, one reused proof gist, silent after 14 days. It only proves the GitHub login you connected — a logged-out or switched `gh` account means it waits and sends nothing. **Upgrading from 1.4.0–1.4.2 picks this up automatically** for installs whose config shows setup's yes-path (asked, GitHub login stored, publishing on, never verified); there's nothing to run. `profile status` shows when a verification is pending. Details in `SECURITY.md` §3c.
- **Verifications that complete late are dated when you joined, not when the server caught up.** `/verify/check` accepts optional `resumed` + `pendingSince`, and the worker stamps a new internal `verifiedAt` (back-dated to the consent, bounded to the profile's first write − 2 days) and pulls `createdAt` back to match. Not shown publicly and not used for ranking.
- **`gh` calls now time out after 30s.** Every `gh` invocation was a `spawnSync` with no timeout; a stalled network or a locked keyring could hang `profile verify`/`badge --gist` indefinitely — and, now that the daemon verifies in the background, its event loop.
- `profile verify` now exits non-zero when the server itself fails (5xx/network) instead of printing the soft "not confirmed" hint meant for a gist that isn't public yet.

## [1.4.2] - 2026-08-08

**Fixed — Windows**

- **The local dashboard (`serve`) could go stale and stop live-updating on Windows.** Its SSE watcher only used `fs.watch`, which drops events from the atomic-rename writes every state/aggregate write uses — unlike the daemon's own watcher, it had no polling backstop, so a missed event left the page frozen until an unrelated change happened to fire a refresh. It now polls as a fallback, same as the daemon.
- **Desktop notifications could silently fail to appear on Windows.** The PowerShell toast script exited right after queuing the balloon tip instead of waiting for it to render, which could tear the notification icon down before Windows ever drew it.
- **Reconnecting to Discord could take up to ~15s longer than necessary on Windows** when the client wasn't running yet — the 10 candidate named pipes were probed one at a time instead of concurrently.
- **`writeState` could throw on Windows** under a transient rename lock (a watched directory briefly held by `ReadDirectoryChangesW` during an atomic rename) — this is now retried instead of failing the write.
- Windows now actually runs in CI (a `windows-latest` job in the test matrix) — previously every Windows-only code path here was only ever exercised by a human running the release-built `.exe`, so regressions like the above could ship unnoticed until someone hit them.

## [1.4.1] - 2026-08-01

**Fixed**

- **Presence no longer vanishes for good on Vesktop / Equibop / web clients (arRPC bridges)** ([#37](https://github.com/rar-file/claude-rpc/issues/37)). An unchanged frame was never re-sent — correct against Discord desktop, which holds an activity until told otherwise, but arRPC-style bridges *lose* the activity whenever their web client blips (an unfocused window getting background-throttled — the bspwm report in #37 — or a renderer reload) and never replay it: arRPC keeps no last-activity state. The daemon kept writing into a socket that acked everything, `doctor` read all-green, and the card stayed blank. The daemon now **re-asserts the current frame after a quiet interval**: 60s against Discord desktop (pure insurance), 20s when the handshake identifies a bridge — arRPC answers READY with its mock `arrpc` user, so detection is exact (`isBridgeUser` in `src/discord-ipc.js`). Re-asserts flow through the same gap + sliding-window rate limiting as every other write and never re-send an already-cleared presence. Tune with `presenceKeepaliveSec` (floored at 15; `0` disables). The honest limit: while the bridge's renderer is down, nothing *any* RPC app writes can display — the fix means the card is back within ~20s of the client being able to show it again, instead of whenever the frame next happened to change.
- **`doctor` now names the client that answered the handshake.** When the daemon log shows an arRPC bridge, doctor adds a `discord client` info line (Vesktop/Equibop/web, not Discord desktop) with the caveat above — previously that setup was indistinguishable from Discord desktop, and every check read green while the profile showed nothing.

## [1.4.0] - 2026-07-30

**Added**

- **`setup` ends with one explicit question: `connect GitHub? [y/N]`.** Answering **y** runs the same opt-in flow that already existed (`profile verify`): handle defaults to your GitHub login (renameable with `profile set --handle`), a first scan runs if needed so real totals land instead of zeros, and the gist dance verifies you via the `gh` CLI — no `gh` login and it prints the two ways to finish (claude-rpc.com/link, or `gh auth login` + `claude-rpc profile verify`). Answering **n** (or Enter, the default) sends nothing and stores only a local `ghConnectAsked` marker so setup never asks again. Non-interactive setups, `setup --link` (already a connect), and already-verified machines are never asked. The prompt says "public" because that's what it is — there is deliberately no private identity tier; both the question and that rule are documented in `SECURITY.md` §3c.
- `src/gist.js` gains `ghLogin()` (the account the `gh` CLI is authed as), and the gist-verification dance moved from `profileVerify` into a shared `gistVerifyDance` that reports failures instead of exiting — so a verify hiccup during setup ends with "setup itself is done, retry with `claude-rpc profile verify`" rather than a failed-looking install. `profile verify` behaves exactly as before.

## [1.3.1] - 2026-07-06

Four presence-liveness fixes adopted from a community fork — thanks
[@Teksya](https://github.com/Teksya) for the diagnosis, the
implementation groundwork, and the tests.

**Fixed**

- **An open-but-quiet Claude Code no longer clears the card.** The daemon's only "is Claude Code open?" signals were hook freshness and transcript mtimes, and both go silent the moment you stop typing — so a session left open at the prompt was declared stale after `staleSessionMin` and the presence vanished mid-use. The daemon now also asks the OS whether a Claude Code process exists (new `src/claude-proc.js`, one filtered process-table query per minute): process up → the card stays `idle` indefinitely; process gone → the existing stale paths clear it as before. Matching is deliberately conservative (native `claude`/`claude.exe`, npm installs via `@anthropic-ai/claude-code`, the version store) and explicitly excludes claude-rpc itself and the Claude *desktop* app, either of which would have pinned the card up forever. Failed/unsupported detection falls back to the old transcript-only behavior; kill switch: `processDetection: false`. Documented in `SECURITY.md` §4.
- **The card's token count no longer sticks at 0 after an in-session `cd`.** Token/model enrichment matched the live transcript by cwd alone, but `state.cwd` follows the hooks (re-stamped after a `cd`) while the transcript-head cwd is fixed at session start — any divergence silently dropped the match. Enrichment now matches by session id (the transcript IS `<sessionId>.jsonl`), remembers the id→path mapping so an idle card keeps its final count instead of zeroing after 90s of quiet, and keeps cwd as the fallback for borrowed/legacy states.
- **Multi-window: a closed session no longer outranks an open idle one.** With no session live, `pickActiveSession` followed the most-recent state even when that session had fired SessionEnd — dragging the card stale while another window sat open. Not-closed sessions now win the tie.
- **Windows login autostart actually starts the daemon on npm installs.** The Run-key `.vbs` shim hardcoded the packaged-exe launch shape, so npm/dev installs wrote `"node.exe" daemon` — no script path — and login started nothing. The shim now uses the same `daemonLaunch` command the macOS/Linux entries use.

## [1.3.0] - 2026-07-05

**Added — one-line onboarding, straight from the Wrapped page**

- **`npx claude-rpc@latest setup --link <code> [--wrapped]`** — ONE paste does everything: install, hook wiring, daemon, GitHub verification, board profile, first scan, totals publish, and (with `--wrapped`) your year-in-review live on the web. The code comes from **claude-rpc.com/wrapped**: sign in with GitHub (zero scopes) → "mint my one-liner" → copy. Codes last 10 minutes.
- **Worker: `/pair/claim` mints the identity on first contact.** A brand-new machine with no profile anywhere no longer gets "publish a profile first" — the claim creates a verified profile on the spot (handle = the GitHub login, id-suffixed if a live profile holds that name; `created: true` in the response). The login was OAuth-proven when the code was minted, so there was nothing left to wait for.
- **`claude-rpc link <code>` now finishes the job locally**: it adopts the server's handle and enables publishing when the local config has neither (explicit settings are always respected) — previously a linked-but-never-configured machine silently never uploaded its slice.

## [1.2.1] - 2026-07-05

**Changed — the web Wrapped is now the real Wrapped**

- **`claude-rpc.com/wrapped/<handle>` is the exact local story** — the same full-screen, auto-advancing, Spotify-style slides `claude-rpc wrapped` opens locally (progress bars, tap/arrow navigation, count-ups, watermark numbers, finale summary card), not a scroll page. The finale's card button links the worker share SVG; share hands out the public wrapped URL.
- The published payload now carries everything the story renders (worker accepts both old and new shapes): the hotspot file (basename only, privacy-filtered), peak weekday, current streak, days-since-first, per-language edit counts, and a model split by **spend** with humanized names — so a published Wrapped tells the same story the local one does.

## [1.2.0] - 2026-07-05

**Added — Claude Wrapped, on the web**

- **`claude-rpc wrapped --publish [--year N] [--yes]`** puts your year-in-review at **`claude-rpc.com/wrapped/<handle>`** — a scrolling story page (hours, sessions, tokens, best streak, ships, cache %, marathons, peak day, model mix, tool mix, top projects/languages) plus a **640×336 share card** at `/wrapped/<handle>.svg` for READMEs and link unfurls. Opt-in and one-shot: the CLI prints the exact payload and asks before sending (non-TTY needs `--yes`); project names pass the privacy lists/patterns before they even reach the preview; the worker clamps everything through an allowlist (`validateWrapped`/`sanitizeWrapped`). Requires a published profile; re-publishing overwrites; records expire after ~14 months. Payload documented in `SECURITY.md`, endpoints in `docs/WORKER-API.md`.
- **New commands:** `projects` (every project ranked by active time, `--limit N`), `project <name>` (full drilldown + last-14-days rhythm), `compare` (the complete this-week-vs-last-week diff: active/prompts/tools/sessions/tokens/lines/ships/cost).
- **New template vars:** `{topTool}`/`{topToolLabel}`/`{toolMixLabel}` (the actual Read/Edit/Bash mix — previously only the MCP split survived), `{subagentHours}`/`{subagentHoursLabel}` (delegated-agent time, measured since 0.19 but never rendered), `{peakWeekday}`/`{peakWeekdayLabel}`, `{compactions}`/`{compactionsToday}`/`{compactionsTodayLabel}`, and `{cacheSavedUsd}`/`{cacheSavedFmt}`/`{cacheSavedLabel}` — what cache reuse saved vs. fresh-input rates, priced at your top model.
- **Aggregate v2 dimensions (scan cache v7 — one automatic full rescan on update):** per-day model buckets (model mix can finally trend over time), a session-length histogram measured in **active** time (wall clock lies — a transcript left open a week is not a 170-hour session), and compaction counts from the PreCompact events that were logged since v0.8 but never aggregated.
- **CI on every push and PR** (`ci.yml`): the same Node 18/20/22 + worker test matrix the release gate runs, plus lint and typecheck — previously tests only ran at tag time.
- Site: new **`/docs`** page (install paths, verify-it-works, config + template-var reference, privacy controls, community/embeds, a troubleshooting section mirroring doctor's real checks, uninstall) and the **`/wrapped`** pages above; `wrapped`/`docs` in every nav, a `✦ Claude Wrapped` chip on `/u/<handle>` profiles, sitemap/JSON-LD refreshed.

**Fixed**

- **The live token count matches the lifetime aggregate now.** Claude Code repeats the same `usage` object on every content-block line of one assistant message; the live reader summed them all while the scanner deduped by `message.id`, so the card drifted high on multi-block turns. Both paths dedup identically now.
- **A mid-session `/model` switch shows on the card.** The model was captured only at SessionStart; the daemon now reads the newest turn's model from the transcript it already tails (render-time override — state files stay hook-owned).
- **Per-session state files are swept every 30 minutes**, not just at daemon boot — a weeks-old daemon re-parsed every dead session's file on every 4-second render tick.
- **Worker: `board:index` is hard-capped at 2000 entries.** Eviction is by value (lowest capped-token unverified rows first), never by key order and never a verified row — the single-blob index can no longer bloat toward KV's value ceiling.

## [1.1.4] - 2026-07-05

**Fixed**

- **`doctor` now catches the hook breakage it was blind to.** The hooks check still assumed the pre-0.19.1 npm shape (`claude-rpc hook <event>`) was correct — so on a machine with exactly those broken PATH-dependent hooks (every tool use erroring with `claude-rpc: command not found`), doctor reported **pass**, and on a healthy post-0.19.1 install it false-warned all 9 events as "pointing at an old binary path". Hook commands are now classified for real (`classifyHookCommand`): a PATH-dependent launcher or one that's gone from disk (nvm pruned the wired node) is a **fail** with the setup hint; wired-against-a-different-install stays a warn. `doctor --fix` picks the repair up via the existing `setup` fix kind.

## [1.1.3] - 2026-07-02

**Fixed — the macOS .dmg actually opens now**

- **The app bundle is ad-hoc signed** (free — no Apple developer account). `identity: null` had skipped signing entirely, shipping a bundle with no `_CodeSignature` anywhere — and Apple Silicon refuses to launch such apps outright: every macOS user got *"Claude RPC is damaged and can't be opened. You should move it to the Trash."* with no way through. With an ad-hoc seal the app launches, and Gatekeeper's warning becomes the standard *unverified developer* flow: System Settings → Privacy & Security → **Open Anyway** (once). A new `afterPack` hook signs and verifies every build, and CI now fails the release if the bundle's signature doesn't verify as ad-hoc.
- **The dmg explains itself** — it now carries an `OPEN ME IF MACOS BLOCKS THE APP.txt` alongside the app with the Open Anyway steps, the `xattr -cr` one-liner, and the brew alternative. The site's macOS card says the same up front.
- Full notarization (no warning at all) requires Apple's $99/yr program — this release is everything achievable without it.

## [1.1.2] - 2026-07-02

**Fixed — the Windows installer actually works now**

- **The desktop app runs `setup` automatically on first launch.** This was the wizard-exe bug: the NSIS installer put a settings GUI on disk that never wired Claude Code's hooks and never started the daemon — nothing you did in the wizard made a card appear, because the one step that matters only lived in the CLI. The packaged app now runs the bundled CLI's full idempotent `setup` (hooks + canonical exe + config seed + login autostart + daemon + a test-fired hook) on first launch and again after every app update, and reports the outcome right in the Daemon tab. Existing broken installs heal themselves: the auto-updater pulls this version, and the new build's first launch completes the setup that never ran.
- **A visible "Run setup" button** (Daemon tab) and tray menu entry — re-wiring is one click and safe to repeat, instead of a hidden CLI ritual.
- **The CLI can no longer be killed by a broken stdio handle.** Node's lazy `process.stdout` getter throws on some invalid inherited handles (children of GUI-subsystem parents, services, emulated consoles) — and a UI module probed it at import time, so the whole exe died before `main()`. All entrypoints now guard stdio first and degrade to silent output instead of crashing.
- **Every release now executes the exe it ships.** CI smoke-tests the built binary on its own OS — `--version`, a full hook round-trip, and `vars`, all through fully piped stdio exactly like the dashboard and Claude Code invoke it. A failing exe blocks both the GitHub Release and the npm publish. (The binaries were previously never run in CI on any platform.)
- Site: the Windows download card now says plainly that the exe is unsigned and SmartScreen's *More info → Run anyway* is expected.

## [1.1.1] - 2026-07-02

Sixteen logic fixes from a full-codebase review (three parallel deep passes over the pipeline, the CLI, and the worker), plus two funnel fixes. No behavior was intentionally changed beyond what's listed.

**Fixed — presence pipeline**

- **Compaction no longer resets the session.** Claude Code re-fires SessionStart with `source:'compact'` after every compaction; the hook treated it as a brand-new session, wiping the elapsed timer and message/tool/file counters mid-turn. It now just clears the compacting marker and carries on.
- **The state watcher watches the right files.** Hooks write per-session `state-<sid>.json`, but the daemon's instant watcher and mtime-poll only tracked the legacy `state.json` — every status change waited for the next poll tick instead of firing immediately. Both paths now cover the whole state family.
- **A finishing subagent no longer idles the card.** SubagentStop flipped the parent session to "Standing by" while sibling agents (or the parent's own generation) were still running.
- **Borrowed sessions stop restarting the elapsed timer.** When presence borrows a live hookless session, its start anchor is a moving transcript mtime; the daemon now pins the timer to the first observation.
- **Notebook edits count.** PostToolUse ignored `notebook_path`, so NotebookEdit never incremented the live files-edited counter (the scanner side already counted them).

**Fixed — scanner (cache v6; first scan after updating re-parses once)**

- **Symlinked project dirs no longer double every stat.** Alt roots (e.g. `~/.config/claude` symlinked to `~/.claude`) were deduped by path string, not real path — every transcript parsed twice, exactly doubling sessions/hours/tokens.
- **Day buckets now record first/last activity**, so "started 09:14"-style labels render (the fields were declared and merged but never assigned).
- **Concurrent scans can't corrupt the cache** — scan-cache/aggregate tmp files are pid-suffixed like state.json, so a daemon rescan overlapping a user-run `scan` can't land a half-written file.

**Fixed — CLI**

- **`badge --gist`, `calendar --gist`, and `github-stat --gist` no longer overwrite each other.** All three published to the same `claude.svg`; each artifact kind now keeps its own stable file in the shared gist (existing badge URLs keep working).
- **`--flag=value` works everywhere** the error hint suggested it (badge, card, github-stat, statusline, calendar, session-card, export), and `export --out` validates its value instead of swallowing the next flag.
- **`community report` exits non-zero when the flush fails**, so `claude-rpc community report || alert` actually alerts.
- **Chart labels align:** the hour histogram's labels drifted a column per group (a 4-char pitch under 1-char bars) and the heatmap's month header drifted a column per week — plus Mar/May both truncated to "Ma". Both now render on the true column pitch with full month names.
- **`profile set --github` keeps the ✓ on a case-only respelling** of the same GitHub account.
- **SVG stamps use your local date** — card/calendar/profile/session-card footers stamped the UTC day, mislabeling the window for any non-UTC user.
- **Share nudges unstick:** a standing streak record permanently suppressed every other milestone; shown nudges are now remembered individually so the next-best one surfaces.

**Fixed — worker** (identity/merge hygiene; deployed)

- Re-linking a machine that was previously verified under a different GitHub login now releases the old `gh:` mapping instead of letting that login resolve into the new identity.
- Merging a canonical that had absorbed other machines now repoints those machines' aliases and folds their slices exactly once (they used to strand on a deleted profile).
- A verified user with a long GitHub name (≥28 chars) can now reclaim their handle from an unverified squatter (the suffixed alternate always overflowed the 32-char cap and 409'd).
- Pair codes re-roll on collision instead of silently rebinding an in-flight claim to the wrong login; the leaderboard's displayed token count for unverified rows is bounded by the same cap it ranks at; the OAuth `return` guard also rejects `//host` and `..` forms.

**Site**

- The download section now also lists Homebrew and the `curl | sh` one-liner; sitemap `/examples` entry no longer 308s.

## [1.1.0] - 2026-07-02

**Added**

- **`claude-rpc recap` — the standup answer.** One command that says what you actually did: active time, sessions, prompts, projects touched (with time per project), what shipped (commits / pushes / PRs / issues / releases), code churn, and tokens/cost. Defaults to yesterday, and an inactive yesterday falls back to your most recent active day — so a Monday standup covers Friday. `recap today|week|YYYY-MM-DD` picks the range; `--md` prints paste-ready markdown, `--json` the raw numbers. Also exposed as an MCP tool (`get_recap`), so with the MCP server wired you can ask Claude "what did I work on this week?" mid-session.
- The scanner now records **ships per day** (the same git/gh classification the celebration frame uses, shared via `src/ships.js`) and attributes **per-day project activity** in `aggregate.json`. First scan after updating re-parses history once to backfill (same as `rescan`).

## [1.0.3] - 2026-07-02

**Changed**

- **The project lives at [claude-rpc.com](https://claude-rpc.com) now.** Every URL the project emits — CLI hints (`profile`, `link`, `squad`), the SVG card/badge/calendar/poster footers, the worker's OAuth redirect and error messages, the site's canonical/OG tags, sitemap, install one-liner, README, Homebrew formula, and the VS Code extension — points at the new domain. The old `claude-rpc.vercel.app` address 301-redirects to claude-rpc.com, so existing links, badges, and the previous `curl … /install | sh` one-liner keep working.

## [1.0.2] - 2026-06-19

**Fixed**

- **Discord presence no longer blanks out under bursty activity.** Added a hard sliding-window rate cap (default 4 writes / 20s) on top of the existing inter-write gap, so a burst of triggers (a finishing scan + a live-session change + a config reload landing together) can no longer push a 6th write into Discord's 5-per-20s window and make it empty the card down to a bare app name + timer. The daemon keeps a `recentSends` ledger that counts both set and clear and deliberately survives `resetTransmit`. Both knobs are config-tunable; the gap-only behavior is preserved when the new params are omitted.
- **Windows: child processes no longer flash a console window.** `windowsHide` is now set on every Windows-reachable child spawn. The recurring background flasher was the privacy/username-leak `gh` probe; the same fix also covers the gist publish, `claude mcp add/remove`, the `npm install -g` / `npm view` self-promote + staleness checks, and the dashboard browser-opener.

## [1.0.1] - 2026-06-18

First stable release — the public surface is now a semver-governed contract.

**Added**

- **`VERSIONING.md`** — names the stable contracts (worker HTTP API; CLI commands, flags, and exit codes; the `config.json` schema; the `claude-rpc vars` template variables; and the local data formats `aggregate.json` / `/total.json` / `export`) versus the internal ones (daemon internals, scan cache, worker KV layout, exact insight wording). From 1.0 on, breaking a stable surface requires a major bump.
- **`docs/WORKER-API.md`** — full HTTP reference for the community worker (every path, param, and response). All existing paths are unchanged; the worker stays additive-only.

**Changed**

- **README + ROADMAP refreshed to reality** — the web layer, the live `/badge/<handle>.svg` and `/card/<handle>.svg` endpoints, the Claude Code plugin, the MCP server, and the subscription-usage readout are now documented. A new Platform support note marks macOS/Linux first-class and honestly describes the Windows `fs.watch`→mtime-poll fallback. The deliberate "never" list is unchanged.

No code or behavior changed from 0.24.1 — this release is the stability commitment and its documentation.

## [0.24.1] - 2026-06-18

**Fixed**

- **`insights` now actually rotates.** In 0.24.0 the high-weight headlines (a big week trend, an active streak) were sticky — the small jitter couldn't move them — so the first few lines looked the same every run. Selection is now a **weighted random draw without replacement**: a line's weight still sets how often and how early it tends to appear, but every run is a genuinely fresh mix, top line included. Deterministic with `opts.seed`; topic de-dup unchanged.

## [0.24.0] - 2026-06-18

**Changed**

- **`claude-rpc insights` is far richer and now rotates.** The engine went from 8 fixed checks (printed in the same order every run) to ~20 generators covering chronotype (night-owl / early-bird from your peak hour), personal-best day, weekend-vs-weekday rhythm, output as book pages, top project, top tool, top shell command, model mix, cache-reuse %, tenure/anniversary milestones, session cadence, and more — on top of the originals (trend, peak weekday, cost pace, hotspot, streak, language, subagents, notifications). Each line carries a priority weight plus a small seeded jitter, so the strongest signals still lead but the mid-tier **rotates — a fresh mix each run** instead of the same five. Near-duplicates (two streak lines, peak-weekday + weekday-rhythm) are de-duplicated by topic. Same surfaces as before (the `insights` command, the web `/api/insights` route, and the TUI); pass a seed for a deterministic order.

## [0.23.0] - 2026-06-18

**Added**

- **Live, auto-updating stat CARD for your README.** New worker endpoint `GET /card/<handle>.svg` renders a paper/terracotta card (tokens · sessions · active hours · streak, plus your handle and a verified ✓ stamp) straight from your published profile — the bigger sibling of the per-user badge. Paste the markdown once and it refreshes itself as the daemon flushes (~every 30 min); no gist, no `gh`, no local re-running. An unknown handle renders a neutral placeholder card so a README `<img>` never breaks. `claude-rpc readme` now leads with the card, the profile page `/u/<handle>` previews it with one-click copy, and the card image is read-only (adds no KV writes).

## [0.22.1] - 2026-06-18

**Fixed**

- **`npx claude-rpc@latest setup` now actually upgrades an existing older global install.** The self-promote step checked whether claude-rpc was "already current" by running `claude-rpc --version` through PATH — but while setup runs under `npx claude-rpc@latest`, npx prepends its own throwaway cache (the newest version) to PATH, so that check always matched and the step skipped the real `npm install -g`. An existing older global (e.g. 0.20.4) was left untouched: setup printed "✓ global install" while the `claude-rpc` on PATH stayed stale, and `claude-rpc <new-command>` then failed with "unknown command." It now reads the globally-installed version directly off disk (`npm root -g`), immune to npx's PATH shadowing, so an out-of-date global is correctly replaced.

## [0.22.0] - 2026-06-18

**Added**

- **Live, paste-once README badges — no gist, no `gh`, nothing to re-run.** A public profile (`claude-rpc profile on`) is now served as always-current shields-style badges straight from the community worker: `GET /badge/<handle>.svg?metric=tokens|sessions|hours|streak` (optional `&label=` to retitle). Paste the markdown once and it refreshes itself as the daemon flushes your profile (~every 30 min). An unknown handle returns a neutral placeholder SVG (never a broken-image icon). The existing `badge --gist` self-hosting path is unchanged for users who prefer it.
- **`claude-rpc readme`** — prints paste-ready README badge markdown for your profile (the live worker badges above, plus the gist/card alternatives). `claude-rpc readme --raw` emits just the markdown so you can pipe it straight to a clipboard tool (`claude-rpc readme --raw | pbcopy`).
- **One-click "copy" on your profile page.** `/u/<handle>` now shows an "Embed in your README" block with a live badge preview and a copy button for the same markdown.

**Changed**

- **Worker: ~30% fewer KV writes per flush** (infra only — keeps the totals worker comfortably inside Cloudflare's free-tier 1,000-writes/day cap, which it was crossing 50% of on busy days). The `seen:` active-install marker now refreshes at most once a day instead of every flush; the `handle:`→id mapping is only rewritten when it actually changes; and the community totals moved from two keys (`total:sessions` + `total:tokens`) into one (`total:counters`), so a `/report` does a single write. Legacy split keys are read as a one-time seed, so historical totals carry over with no migration. The new per-user badge endpoint is read-only and adds no writes.

## [0.21.0] - 2026-06-16

**Added**

- **Updates now self-heal — no `setup` re-run needed.** npm runs no install script (by design — `npm install` must run nothing), so an `npm update` used to swap the files but re-wire nothing: a long-lived install kept stale hook commands and old config and never got the new behavior (the "I updated but the daemon didn't start / nothing changed" reports). The daemon — itself brought up by the `SessionStart` self-heal — now carries the update forward on its first start after an update: it re-wires the Claude Code hooks, migrates config to the current shape, and stamps the version (`~/.claude-rpc/version`). A since-0.1.0 install converges to the current experience the first time it's used after updating.
- **Login autostart on macOS and Linux — parity with Windows.** Windows already started the daemon at login via a Run-key; macOS and Linux now do too — a per-user LaunchAgent (`~/Library/LaunchAgents/com.claude-rpc.daemon.plist`) and a `systemd --user` service (`~/.config/systemd/user/claude-rpc.service`), so the daemon is up at login, before you open Claude Code. Per-user only — never a root/system service, no admin. Installed at `setup` and, like the rest of the self-heal, **ensured on update** (so existing installs get login autostart without a manual `setup`). Gated by `autostart` (default on); `autostart:false` opts out of every auto-start path. Best-effort: if `launchctl`/`systemctl`/`reg` fails, the `SessionStart` self-heal still starts the daemon. Fully disclosed in SECURITY.md §1 — including that this is the one place a background-start entry can appear without an explicit `setup`.

## [0.20.4] - 2026-06-15

**Changed**

- **The interactive `claude-rpc status` dashboard is a full redesign.** It went from a thin column pinned to the top-left into a full-screen, two-column framed dashboard on the alternate screen buffer (your terminal is restored on quit), centered and size-capped so it reads as a tidy panel on a large window instead of a strip glued to the edge. The header has room to breathe and the tab bar is centered. NO_COLOR still degrades to box-only, and the static `status --dump` output is unchanged.
- **Week tab now shows a rolling last 7 days** — a daily bar with hours for each of the past seven days, plus a 7-day totals panel including spend — instead of a Mon–Sun calendar grid that was mostly empty `—` early in the week.
- **Cost tab adds per-project spend** — a "by project" table alongside "by model", plus a today / week / month-to-date / forecast strip.

## [0.20.3] - 2026-06-15

**Fixed**

- **Notification counts no longer drop a day when the events log rotates.** `events.jsonl` rotates to `.1` at 5 MB, but the scanner only read the live file — so lifetime notification counts silently lost everything in the rotated half. It now reads both halves (oldest first).
- **Idle frames no longer show stale file/tool names after a notification.** When a `Notification` state expired to idle, the current-tool / current-file / edited-files slots were left populated, so an idle rotation frame could still display the last file you touched. They're now cleared on that transition, matching the normal idle path.
- **Daemon-liveness check no longer misreads a permission error as "not running."** The CLI carried its own `process.kill(pid, 0)` probe whose `catch` treated `EPERM` (process exists but owned by another user) as dead; it now uses the shared `daemonAlive` helper (`EPERM` → alive) — the same one the self-heal and single-instance guard already use.

## [0.20.2] - 2026-06-15

**Fixed**

- **Lifetime stats can no longer be silently corrupted by a rewritten transcript.** The scanner's incremental-append fast-path only checked that a file was at least as large as the last *consumed offset*, so a transcript rewritten to a size between that offset and its previous size was treated as an append onto now-stale counts — quietly carrying dead data into your all-time totals with no recovery short of `rescan`. It now requires the file to be at least as large as it was at the previous parse (the same guard `readSessionTokens` already used) and falls back to a full re-parse otherwise.

**Added**

- **`subagentActiveMs` — delegated active time is tracked on its own.** Subagent runs already contributed their tokens/cost/lines to lifetime totals, but their active time was dropped entirely (a naive sum would double-count, since subagent wall-time overlaps the parent session). The aggregate now exposes subagent active time as its own field, leaving `activeMs` an honest interactive-session measure.

**Performance**

- **Faster CLI startup for the common commands.** `claude-rpc --version` / `--help` / `start` / `stop` / `restart` no longer eagerly load the full stats/format/install module graph they never use (~60ms of imports); it's lazy-loaded only for commands that actually fan out into it.

**Leaderboard service** (deployed separately, not part of the npm package)

- Duplicate-handle repair never drops a contested row — it prefers the verified claim when the `handle:` pointer is unresolvable, instead of dropping every row for the handle. Community deltas must now be whole integers. The per-machine squad index dedups on write, and squad/profile reads fan out concurrently instead of one serial KV get at a time.

## [0.20.1] - 2026-06-15

**Added**

- **Self-healing startup — the daemon comes up whenever you use Claude Code, on every platform.** Until now the daemon started only from `setup`/`start` or, on Windows, a login Run-key entry — macOS/Linux had no autostart at all, and a reboot, crash, or OS sleep on *any* platform left the card silently dark until you manually restarted it (the "startup is iffy" reports). The `SessionStart` hook now self-heals: if no daemon is running when a session begins, it spawns one (detached, windowless, best-effort). Presence is assured exactly when it matters — when you're using Claude — with no 24/7 background daemon required. It's a no-op when a daemon is already up and is cooldown-guarded against spawn storms. Opt out with the new `autostart` config key (default `true`) and manage the daemon yourself.

**Fixed**

- **Two daemons can no longer start at once.** The single-instance guard did a non-atomic read-then-write of the pid file, so two launchers firing in the same instant (a manual `start` racing the new self-heal, or several concurrent sessions' hooks) could both see "no live owner" and both run — two daemons fighting over the card every ~4s and double-counting community totals. It's now an atomic exclusive-create claim (`ensure-daemon.claimSingleInstance`): exactly one daemon wins, the rest detect it and exit, and a stale pid from a crashed daemon is reclaimed.
- **The daemon no longer dies silently on an unexpected error.** It had no `uncaughtException` / `unhandledRejection` handlers, so a stray throw in any path could end hours of uptime with nothing in the log. Both are now caught, logged, and survived — a presence daemon is best-effort and should stay up.
- **`claude-rpc start` tells the truth.** It spawned the daemon detached and printed "launched" even if the process died a millisecond later (bad path, single-instance loss, startup throw), and a spawn `ENOENT` could bubble as an unhandled crash. The spawn recipe is now shared with the hook, spawn errors are caught, and `start` confirms the daemon actually came up (polling the pid file) before reporting success.

## [0.19.2] - 2026-06-15

**Fixed**

- **The card no longer goes blank or sticks on a stale frame during active work — the daemon now respects Discord's activity rate limit.** Discord hard-limits `SET_ACTIVITY` (~5 writes per 20s) and *punishes* a burst: ~10 writes in 5s makes the client **empty the presence and stop updating** until the writes stop ([discord-api-docs#668](https://github.com/discord/discord-api-docs/issues/668)). The Game SDK claims to coalesce for you; we speak **raw IPC** (zero cushion) and were writing on *every* hook-driven state change — so a flurry of quick `Read`/`Edit`/`Bash` tools (each firing `PreToolUse`+`PostToolUse`, flipping `currentTool`/`currentFile`) drove several writes a second, far past the limit. That is the "it sometimes seems a bit buggy" users saw: the card froze, blanked, or lagged behind reality. The daemon now throttles itself with a leading+trailing coalescer — the first change after a quiet gap writes immediately (snappy `idle`→`thinking`→`working`), and changes inside the gap collapse to the **latest** and flush once when it expires, so the final state of every burst always lands at a wire rate that stays under the limit (a pathological 200-changes-in-20s run drops from 200 writes to ~6). Tunable via the new `minActivityGapMs` config key (default `4000`).
- **A dropped or rate-limited presence write is now retried instead of being stranded.** `pushPresence` advanced its payload-dedup hash *before* awaiting the write and only reset it on connection errors — so a write that failed for any other reason (a rate-limit rejection, a transient app error) was recorded as if it had succeeded, and the card stuck on the previous frame until the state next changed. The hash now advances **only after a confirmed write**, so the periodic tick re-sends the current frame on the next pass; this compounded the rate-limit blanking above.

## [0.19.1] - 2026-06-15

**Fixed**

- **Hooks no longer fail with `claude-rpc: command not found` under nvm.** Claude Code runs hooks through `/bin/sh`, whose minimal PATH — under nvm — contains neither `claude-rpc` nor `node` (there's no system node). The wired commands (`claude-rpc hook <event>` for npm installs, bare `node "<hook.js>"` for dev) both depend on PATH, so every Pre/PostToolUse hook errored. `setup` now writes the **absolute** node (`process.execPath`) + absolute `hook.js` for npm and dev installs alike (the packaged exe was already self-contained) — PATH-independent, and it also moots the old Windows PATHEXT/`.cmd` shell workaround in `verifyHookPipe`. Survives `npm update` and nvm version switches; re-run `setup` only if the node version used at setup is later removed.

## [0.19.0] - 2026-06-15

Audit-remainder cleanup pass — the reliability/security tail the v0.17 sweep left behind, plus DRY/test-hardening to slim the surface. One live crash fixed.

**Fixed**

- **Config-mutating commands no longer crash.** `writeUserConfig` (introduced in v0.17.0) called itself instead of writing the file, so `community on/off`, `profile set`, `link`, and the gist/profile config writers stack-overflowed and never persisted. Restored the write and added a subprocess regression test (cli.js has no importable seam, which is why it shipped).
- **`claude-rpc status`, the web dashboard, and the TUI no longer show an empty session mid-work.** Since v0.18.0 hooks write per-session `state-<id>.json` and only the daemon resolved the active one; the inspection surfaces still read the legacy global `state.json` (which per-session hooks never write), so they showed "Standing by / no project / 0 messages" while the Discord card was correct. A shared `readActiveState()` now resolves the active session for all of them. *(Found by running the daemon + dashboard against a live session, not by the test suite.)*
- **Live presence works on relocated installs** — `findLiveSessions` now scans the same alternate project dirs (XDG, AppData, Library) the scanner already discovers, not just `~/.claude/projects`.
- **The dashboard connection badge tells the truth** — it follows the EventSource `onopen`/`readyState` (showing `offline` when the daemon is actually down) instead of a blind 4s timer that always flipped back to "live"; the SSE stream now sends a ~20s heartbeat so half-open connections get reaped.
- **discord-ipc** gains a per-candidate connect timeout (a socket that accepts then stalls can't wedge discovery of the real one), and the daemon's `connect()` is guarded so the watchdog can't spawn a competing client mid-login.
- **`detectGithubPrivate` no longer blocks the daemon** — the 1.5s `gh` probe moved off the render path (async, fills the cache for the next tick).
- **The installer won't disturb a third-party hook** — our hook entries are tagged (`_claudeRpc`) and install/uninstall key off the tag, so a foreign `…/hook.js` is never rewritten or deleted; `verifyHookPipe` parses the ack instead of substring-matching `"continue"`.
- **The dashboard heatmap** shows a fixed 90-day window regardless of the range pill and color-normalizes against only the cells it draws (it was blanking on 7d/30d and dimming against off-window peaks).
- **`gh -R owner/repo pr create`** is recognized by the "just shipped" detector (global flags skipped); the concurrent-session list no longer leaks a `$HOME`-named project as the OS username.
- Renderer/usage hardening: out-of-range `peakHour`/weekday are dropped rather than rendering `99:00`/blank labels; a future-dated usage cache reads as stale; the token-expiry check gains a 30s skew margin; the MCP stdio server caps an unterminated line, attaches an `error` listener, and echoes a recognized client `protocolVersion`.
- **`fmtNum`/`fmtHours` tier-boundary rounding** — `999_999` now formats as `1.00M` (not `1000.0k`) and `59.7m` as `1.0h` (not `60m`), consistently everywhere.

**Security**

- **The leaderboard worker** strips bidi/zero-width/C1 characters from display names (shared-board visual spoofing) and, in the no-gistId verify fallback, takes the verified owner from the gist itself, sends no client credentials to the public raw URL, and fetches only from `gist.githubusercontent.com`. *(Ships on the next `wrangler deploy`, together with the v0.17.0 board-impersonation fix, which is not yet live.)*

**Internal**

- `fmtNum`/`fmtHours` consolidated into `src/fmt.js` (six diverging copies → one; the worker keeps a byte-for-byte mirror) and the Monday-week grid into `src/week.js` — both unit-tested. Doctor's clientId classification and daemon-log IPC inference are now pure, tested helpers. `desktopNotify` takes an injectable spawn so `npm test` no longer fires a real OS toast. Removed a stray NUL byte that made `install.js` read as a binary file.

## [0.18.0] - 2026-06-14

**Added**

- **Per-session presence — the card no longer thrashes when several Claude sessions run at once.** Every concurrent session used to write one shared `state.json`, so the card jumped between projects, the elapsed timer reset (it followed whichever session pinged last), message/tool counters summed across sessions, and the "N sessions" count wobbled. Now each session writes its own `state-<sessionId>.json` (from the hook's `session_id`; subagent hooks carry the parent's id, so they roll up), and the daemon shows one session with **stickiness** — it stays on the session you're actively working in and only switches once that one goes idle, then jumps to wherever you're now active. The elapsed timer and the GitHub button follow the shown session (so both stay stable), counters are per-session, the party count is derived from the same per-session list so it stays consistent with the card, and a just-ended session drops out immediately. Single-session behavior is byte-identical, and a hook payload without a session id falls back to the old global state file. Per-session files also remove the cross-session lock contention and are swept once they age out.

## [0.17.2] - 2026-06-14

**Fixed**

- **The usage rotation frame printed the weekly % twice.** v0.17.0 added the weekly percentage to `{usageStateLabel}` (the frame's lower/state line), but that frame's details line already reads `Usage · {usageWeeklyPct}% weekly` — so the card showed weekly twice. The state line now complements the header (session % + reset day) and only falls back to weekly % when the session % is absent.

## [0.17.1] - 2026-06-14

**Fixed**

- **A private repo's GitHub link could appear on the Discord card.** The "View on GitHub →" button URL is read straight from `.git/config` (no tooling required), but auto-hiding a *private* repo relies on the `gh` CLI (`gh repo view --json isPrivate`). On a machine without `gh` installed/authenticated, claude-rpc couldn't tell the repo was private, fell back to treating it as public, and showed the button — leaking the repo. Two changes close the gap: a new **`presence.githubButton: false`** kill switch that suppresses the auto button unconditionally (no `gh` needed), and a **`doctor` warning** ("private-repo guard") that fires when the current directory is a GitHub repo, the button would show, and `gh` can't confirm the repo is public — pointing at `gh auth login`, the new toggle, or `claude-rpc private`. The button-visibility decision moved into `src/presence.js` (`shouldShowGithubButton`) with unit coverage. Workarounds for an affected repo without upgrading: `gh auth login`, `claude-rpc private`, or a `.claude-rpc.json` with `{ "visibility": "name-only" }`.

## [0.17.0] - 2026-06-14

A broad correctness, reliability, and security pass driven by a full-codebase audit — 34 findings fixed across the daemon, hook, scanner, CLI, local server, Cloudflare worker, and docs — plus testability work (the presence-render core and the rotation logic are now unit-tested).

**Added**

- **Existing users finally receive new default rotation frames.** `migrateConfig` now backfills default frames shipped *after* a user's first install — the v0.16 `Usage`, `Cost`, `Code churn`, `Daily goal`, and `Monthly budget` frames — onto any rotation that's still default-derived, leaving customized rotations untouched. Rotation arrays were seeded once and never reconciled (arrays replace on merge), so these frames had only ever reached fresh installs.
- **The dashboard range stat card shows a real "vs prior" delta** (current window vs the preceding identical window) instead of a permanently blank `—`.

**Fixed**

- **Desktop notifications & webhooks no longer fire while paused or `privacy=hidden`** — they were defeating the snooze and the hidden flag.
- **A `SessionEnd` from one session no longer blanks the card while a sibling session is mid-work** — the daemon adopts the live sibling instead. (Single-session close still clears, unchanged.)
- **Single-instance daemon guard** — a second daemon now steps aside when a live one owns the PID file, instead of fighting over `setActivity` and double-counting community totals; `restart` polls for the old daemon to exit rather than guessing with a fixed sleep that could leave *no* daemon running.
- **Hook acks survive a state-write failure** — the documented `{continue:true}` contract is always honored, so a full/unwritable tmpdir can't surface an error in the user's turn.
- **The local dashboard is crash-resistant:** `/api/aggregate?range=<huge>` is clamped (it could spin the event loop ~100M iterations), and a thrown `/api` handler returns 500 instead of crashing the whole `serve` process.
- **Windows reliability:** `gh` is detected for `badge --gist` (was falling through to a token error); the login-startup entry launches windowless via a `.vbs` shim (no persistent console window); `IS_PACKAGED` no longer misfires on a `nodejs`/`node24` binary (which broke `CONFIG_PATH`/hooks on those installs); and a maliciously-named project directory can't inject into the PowerShell notifier.
- **The presence base frame is shown on entering a status** instead of being immediately skipped to a rotation frame.
- Network calls across community / gist / notify / squad now time out; `squad`/`link` failures exit cleanly instead of dumping an undici stack, with a top-level rejection floor for the exit-code contract.
- `MultiEdit` now counts toward churn, hotspots, and language stats; the model-less cost bucket no longer renders a `null` bar; GitHub detection survives a bracketed `git config` comment; the MCP server returns proper JSON-RPC errors for unknown tools and a "run scan" hint when there's no data; `doctor` no longer prints `null%`; CLI flag parsers reject a missing value (`badge --out --gist` no longer writes a file named `--gist`); config-mutating commands work before `setup`; `PreCompact` is wired so the `compacting` state is reachable (and the dead `PostToolUse`/`PostCompact` code is gone); `--help` documents `mcp uninstall` and `status --dump`.

**Security**

- **The public leaderboard worker no longer trusts a client-supplied `githubUser`** — only the verify/link flow can set it, blocking board impersonation; verified-only emission also sanitizes legacy rows. *(Ships on the next `wrangler deploy`.)*
- **`SECURITY.md` is byte-accurate again:** documents the status webhook (a sixth network destination) with its exact payload, the recurring `/profile` flush, and the desktop dashboard's auto-update; the subprocess inventory now lists every spawnable binary (`npm`, `claude`, `security`, `osascript`/`powershell`/`notify-send`, `wscript`, `chcp`).

**Internal**

- The presence-render core (`pickFrames` / `selectFrame` / `resolveLargeImageKey`) is extracted into a side-effect-free `src/presence.js` and unit-tested — it previously lived inside `daemon.js`, which can't be imported under test. Dead code removed; orphaned per-pid `state.json.<pid>.tmp` files are swept on daemon startup.

## [0.16.2] - 2026-06-14

**Fixed**

- **Windows: file-watch events the OS drops now recover in ~3s instead of 30s, and `pause`/`config` changes can no longer get stranded.** The daemon reacts to its four on-disk inputs — `state.json`, `pause.json`, `config.json`, `aggregate.json` — with a directory watcher *and* an mtime-poll fallback, because `fs.watch` drops events on Windows when the writer commits via atomic rename (which all four writers do). Two gaps closed: the fallback only ever polled `state.json` and `aggregate.json`, so a missed `pause.json` or `config.json` event had **no** backstop and could hang until the next unrelated change (a `claude-rpc pause` that never cleared the card, an edited config the daemon never reloaded); and the single 30s interval left Windows — where the watcher is the *unreliable* party — with a 30s worst-case lag instead of the sub-second latency macOS/Linux get from inotify/FSEvents. The poll now covers all four inputs and runs every 3s on Windows (still a lazy 30s elsewhere, where it's pure belt-and-suspenders). The watcher and poll now share one last-seen-mtime baseline, so the poll fires — and logs — only for events the watcher genuinely missed, rather than re-handling and re-pushing every change it already caught. Decision logic lives in `src/watch-poll.js` with unit coverage.

## [0.16.1] - 2026-06-12

**Fixed**

- **`claude-rpc preview` previews the frames the daemon actually renders.** It still read only the legacy top-level `presence.rotation` — dead config for anyone on the v0.3.6+ `byStatus` shape — so new frames (like the v0.16.0 usage frame) were invisible in preview while rendering fine on Discord. Preview now walks `byStatus` (base frame + rotation, grouped per status, current status marked) and falls back to the legacy rotation only for old configs.

## [0.16.0] - 2026-06-12

**Added**

- **Subscription usage on the card — "Usage · 34% weekly".** claude-rpc now surfaces the exact numbers Claude Code's own `/usage` screen shows (5-hour session %, weekly %, per-model weekly buckets). The daemon reads the OAuth token Claude Code already stores locally and polls Anthropic's own usage endpoint every 10 minutes while a session is live; the token is sent **only to its issuer**, never logged or forwarded, and the refresh token is never touched (`SECURITY.md` §3d documents the exact request). New pieces: a default rotation frame (`Usage · {usageWeeklyPct}% weekly` — vanishes whenever data is missing or stale), template vars `{usageSessionPct}` `{usageWeeklyPct}` `{usageStateLabel}` `{usageWeeklyResets}` `{usagePlan}` and friends, a `claude-rpc usage` command with heat-graded bars (works without the daemon — falls back to a one-shot live fetch), a `claude usage` box in `status`, and a `doctor` row. Installs without OAuth credentials (API key / enterprise) are silently skipped; kill switch: `usage.enabled: false`.

## [0.15.6] - 2026-06-12

**Fixed**

- **`npx claude-rpc@latest setup` no longer opens a visible terminal running the daemon on Windows 11 — and no longer runs it from the npx cache.** The npx branch launched the daemon as `claude-rpc daemon` through a shell: PATH inside an npx run resolves that bare name back into npm's throwaway `_npx` cache (the very copy setup promotes away from), and the `cmd → .cmd shim → node` chain meant the hide/detach flags only applied to the first hop — the detached cmd loses its console, the grandchild node allocates a fresh one, and Windows 11 surfaces it as a visible Windows Terminal window. Closing that window killed the daemon; an `npm cache clean` would have stranded its source. Setup now resolves the global install explicitly (`npm root -g`) and spawns `node <global daemon.js>` directly — detached, windowless, cache-eviction-proof — falling back to a direct (still windowless) spawn of the npx copy only if npm can't be asked.

## [0.15.5] - 2026-06-12

**Changed**

- **Numbers now answer "is that a lot?" on their own.** `today` and `status` carry a ▲/▼ against your trailing 7-day average on active time, prompts, and tokens; standout days earn a percentile callout ("top 10% day", "best day yet"); the box gains today's estimated cost + lines added and a heat-colored 14-day sparkline. `week` compares against last week and marks the peak day with ◆. Down-arrows render gray, not red — a quiet day isn't a failure. All context lines disappear gracefully on fresh installs with no history to compare against.
- **Every bar, histogram, and heatmap is heat-graded.** One shared intensity ramp (calm green → amber → rust, matching the site palette) colors the weekly breakdown, hour-of-day histogram (your peak hour glows), the 13-week activity heatmap, and every ranked bar chart in `status` and the TUI — replacing the uniform magenta/green. Degrades to the exact previous monochrome output with `NO_COLOR` or piped output.
- **One milestone line on days that deserve it.** `today` prints a single ✶ line when you cross a round lifetime-token number that day (1B, 10B, …) or hit a day-N anniversary (50, 100, 365…). Complements the existing share nudges (which own streak records and round session/hour counts) without overlapping them.

## [0.15.4] - 2026-06-12

**Added**

- **`claude-rpc link` is now two-sided — link machines without a browser.** On a machine that's already verified, bare `claude-rpc link` mints the one-time code itself (the worker trusts its instanceId, which already proves the identity); `claude-rpc link <code>` on the new machine claims it, exactly as before. No GitHub login, no website — your main machine IS the code generator. The worker's `/pair/start` accepts the new machine credential alongside web sessions, with its own per-machine rate window; unverified machines are refused (the ✓ a claim grants must root in a proven identity). *(Needs a `wrangler deploy`.)*
- **Machine linking moved off the squads page to a dedicated `/link` page.** Linking installs is an identity operation, not a squads feature — it only lived there because that's where web login landed first. `claude-rpc.vercel.app/link` now owns both the first-time CLI connection and the add-a-machine code generator (and leads with the terminal-only path); `/squads` keeps a pointer and still notices a completed link on its own. Every CLI hint that said "log in at /squads" now teaches the two-sided `link` flow, and `setup` closes with a one-liner for multi-machine users.

## [0.15.3] - 2026-06-12

**Added**

- **One GitHub identity = one leaderboard identity, across machines.** Linking a second (third, …) install as the same GitHub user now MERGES it into your canonical profile instead of creating a parallel row: the board shows one entry whose tokens/sessions/hours are summed across machines (streak = your best machine), the extra handle is released, and every machine manages the same squads. A brand-new machine links with just `claude-rpc link <code>` — no profile dance first. Each machine's stats stay tracked as its own slice, so a flush from one never clobbers another.

## [0.15.2] - 2026-06-12

**Changed**

- **`setup` is loud when it works, one line when it doesn't.** A re-run where everything is already in place collapses to `✓ already set up — config current · hooks wired (8 events) · hook pipe verified` instead of re-printing the whole checklist; the closing "what now" block only renders when something changed; the npx→global promotion is skipped (silently) when the global bin is already this version, which also drops npm's install chatter; hooks only rewrite `~/.claude/settings.json` when the commands actually differ.

## [0.15.1] - 2026-06-12

**Changed**

- **The CLI's human-facing output got a full visual rework.** One symbol vocabulary and aligned columns everywhere; `claude-rpc setup` is now a phased checklist (binary → config → claude code → daemon) closing with a single "what now" block; profile mutations print a one-line confirmation plus a pointer at the next step instead of re-rendering the whole dashboard twice; the profile checklist teaches the web pairing flow (`claude-rpc link <code>`) with the gist dance as the no-browser fallback; failure hints are contextual — `doctor` is only suggested for problems it can actually diagnose; the unknown-command error explains version skew on its own line.

## [0.15.0] - 2026-06-12

**Added**

- **Squads — private mini-leaderboards with friends, with weekly resets.** `claude-rpc squad create "the night shift"` mints an invite code + link; friends join with `claude-rpc squad join SQ-XXXXXX` or **entirely in the browser**. Standings race on weekly deltas (reset Monday 00:00 UTC, lazily snapshotted — no cron) with lifetime alongside, at `claude-rpc.vercel.app/squad/<id>`. Capped (20 members, 5 squads each), code-gated, built on the stats profiles already publish — joining sends nothing new.
- **`claude-rpc link <code>`** — one-command web pairing. The /squads page shows a one-time code while you're logged in with GitHub; claiming it from the CLI verifies your profile (same ✓ as the gist flow, proven more directly) and unlocks browser-side squad management. The setup panels generate copy-on-click commands with YOUR GitHub login pre-filled as the handle, and the page detects the link landing automatically.
- **Web login.** "Log in with GitHub" on the site (no scopes — public identity only). The gist verification you already did doubles as account linking: the worker resolves your GitHub login to your profile, so squads can be created, joined, and managed without touching a terminal. Sessions are stateless signed tokens carrying only the public GitHub login; the browser never sees an instanceId. New worker routes: `/auth/login|callback|me`, `/squad/*`, `/squads/mine`.
- **VS Code extension** (`vscode-extension/`) — Claude Code's live status in the editor's status bar: working / thinking / **needs you** (highlighted when a permission prompt waits) / shipped / idle, with session tokens in the label and a hover card showing model, session stats, today's hours, and streak. Click for a menu: pause/resume the Discord card (writes the same `pause.json` marker as the CLI), open the dashboard (offers to start the server if it's down), start the daemon. It's a *viewer* over the existing state files — zero dependencies, no network surface, and it tracks **Claude Code only**, never your editor activity. Reads `state.json` directly, so it works even with the Discord daemon stopped. Build with `cd vscode-extension && npm run package`; not part of the npm package.

## [0.14.0] - 2026-06-11

**Added**

- **`claude-rpc pause [30m|2h]` / `claude-rpc resume`** — a global presence snooze. Privacy controls are per-project; this is the "I'm screen-sharing for an hour" switch that clears the Discord card everywhere, then resumes automatically when the timer expires (default 1h). The marker lives in the tmp state dir, so a reboot can't leave you paused forever.
- **`claude-rpc export [--csv] [--out <file>]`** — dump the full aggregate as JSON, or the per-day breakdown as CSV, straight from the CLI. Same data the dashboard's export routes serve, without starting the server.
- **Concurrent sessions show as a native Discord party** — with two or more live sessions the card now reads "(2 of 2)" via Discord's party field, instead of relying on a rotation frame. Opt out with `showPartySize: false`.

**Fixed**

- **Worker: profile publishes were silently rate-limited on almost every flush.** `/report` and `/profile` shared one per-instance rate key, and the daemon flushes community totals then the profile back-to-back — so whenever community had a delta, the profile publish 429'd and the board only updated on cycles with nothing to report. Rate keys are now scoped per endpoint. *(Needs a `wrangler deploy`.)*
- **Worker: expired profiles no longer squat their handle forever.** Unverified profiles expire after 90 days, but the `handle:` mapping had no TTL — the handle stayed claimed by a dead row and every new claimant got 409 "handle taken". An orphaned handle is now released on the next claim (and cleaned up when a profile lookup 404s).
- **Worktrees and submodules get branch / repo / GitHub-button detection.** `git.js` assumed `.git` is a directory; in a linked worktree it's a `gitdir:` pointer file, so detection silently vanished — increasingly common now that agents work in worktrees. The pointer (and the worktree's `commondir`) is now followed for HEAD, config, and the just-shipped commit subject.
- **Fable 5 is recognized end-to-end.** `claude-fable-5` previously rendered as just "Claude" on the card, billed at Sonnet rates in cost estimates, and missed `modelAssets` art. Now: "Fable 5", $10/$50 per MTok, and a `modelAssets.fable` slot. Opus 4.6+ pricing also updated to current list rates ($5/$25 — it had been sitting at the 4.1-era $15/$75) and `claude-opus-4-8` added.
- **Quoted shell separators can't fake a ship celebration.** `echo "run git push && rejoice"` split on the `&&` inside the quotes and classified as a push; quoted spans are now blanked before splitting.
- **Stale comments in `applyIdle` contradicted the actual `idleWhenOpen` default** (false); they now describe the real behavior.

**Changed**

- **Scans skip disk writes when nothing changed.** The 5-minute rescan rewrote the full scan cache (potentially tens of MB) and recomputed + rewrote the aggregate even when zero transcripts changed. No-op scans now return the existing aggregate untouched — recomputing only when data changed or the local day rolled (streaks and "today" fields go stale at midnight).
- **Active transcripts parse incrementally.** A live session's growing JSONL was fully re-read and re-parsed on every rescan; the scan cache now records a byte offset per transcript and parses only the appended tail (the same append-only trick `readSessionTokens` already used). Anything that breaks the append assumption falls back to a full parse.
- **The daemon watches directories, not files.** `state.json` and `aggregate.json` are written via atomic rename, which kills an inode-based file watcher after the first write; the 4s tick and 30s poll were silently carrying the load. Directory watchers survive renames, work before the file first exists, and also pick up `pause.json` instantly.
- **The daemon's per-transcript caches are LRU-capped** (512 entries) instead of growing one entry per file ever observed across a weeks-long run.

## [0.13.7] - 2026-06-06

**Fixed**

- **Dashboard auto-update works again (and release binaries carry the right version).** The Electron dashboard's own `package.json` had sat at `0.5.0` since the 0.5 days, and electron-builder takes both artifact names and the auto-update feed (`latest*.yml`) from it — so every release since shipped `claude-rpc-0.5.0-*` binaries and a feed that told installed dashboards they were already current. Auto-update never fired. The release build now syncs the dashboard version from the root package before building, so this can't drift again; installed dashboards will see this release as an update.

## [0.13.6] - 2026-06-06

**Security**

- **Dashboard tables escape HTML.** Project, file, bash-command, web-domain, model, language, and subagent names are interpolated into the local dashboard via `innerHTML` — and they ultimately come from directory/file names on disk, so a repo named like an HTML tag could inject markup into the stats page. All such values now pass through an escape helper before rendering. (The year-in-review page already escaped consistently.)
- **The local stats server rejects non-local `Host` headers.** Binding to `127.0.0.1` blocks the LAN but not DNS rebinding: a malicious website could point its own hostname at `127.0.0.1`, become "same-origin" with the dashboard, and read your full aggregate via `/api/export.json`. Requests whose `Host` isn't `localhost`/`127.0.0.1`/`::1` now get a 403.
- **The Electron dashboard only opens web URLs.** The `open-external` IPC channel passed any renderer-supplied string to `shell.openExternal`; it now parses the URL and allows only `http:`/`https:`.
- **Worker: `/verify/check` is rate-limited and its gist scan is bounded.** The endpoint triggers outbound GitHub fetches (up to ~21 on the no-gistId fallback) with no rate limit, making the worker an unauthenticated outbound-request amplifier. It now shares the per-IP limiter with `/verify/start`, and the fallback scan is capped at 10 raw-file fetches.
- **Worker: `/leaderboard` bounds its KV fan-out.** The handler listed every `pf:` key (instanceIds are mintable, so unbounded) and did one KV read per profile — past ~1000 profiles a single request would blow the Workers subrequest cap. The list is now capped at 500 profiles per request.

**Fixed**

- **A torn-down Discord connection no longer strands in-flight presence updates.** `destroy()` cleared pending requests without rejecting them, so a `setActivity` awaited at the moment the watchdog bounced the client hung forever. Requests also gained a 10s reply deadline: a half-open pipe that acks writes but never answers previously froze presence on a stale frame with no self-heal — a timeout now surfaces as a connection error and forces a reconnect.
- **`releaseLock` can no longer delete a sibling's reclaimed lock.** If a state-write held the lock past the 2s staleness window and another process reclaimed it, the first writer's release would unlink the new owner's lock by path, collapsing mutual exclusion for a third writer. Release now verifies inode ownership before unlinking.
- **`cleanDisplayName`'s control-character regex is written in escaped form.** The source contained literal control bytes (0x00–0x1F) inside the regex class — functionally correct, but invisible in terminals and diffs, where it rendered as `[ -]` and read as "strip spaces and dashes" (it fooled two automated reviews into reporting a bug that wasn't there). Now written as `\u0000-\u001f\u007f` escapes, with regression tests pinning that spaces and punctuation survive.

## [0.13.5] - 2026-06-05

**Changed**

- **Zero runtime dependencies.** Dropped the last runtime dependency, `@xhayper/discord-rpc`, by hand-rolling the small slice of Discord Rich Presence we actually use — the local IPC client in [`src/discord-ipc.js`](src/discord-ipc.js). That library pulled in ~10 transitive packages (undici, ws, the `@discordjs/*` stack) to talk to a local socket; presence over IPC is, on the wire, an 8-byte header plus a JSON blob. The activity → payload mapping is a faithful copy of the old library's, so the rendered card is unchanged. The published package now installs **nothing** beyond its own source — the smallest possible supply-chain surface.

**Security / supply chain**

- **CI Actions are pinned to full commit SHAs** (with a Dependabot group to keep them current). The release pipeline holds `id-token: write` plus the npm token, so a moved tag on a third-party action was a real injection path; SHA pins close it. Publishing also declares `provenance` in `publishConfig`, so every release must carry its SLSA provenance attestation, not just when the `--provenance` flag is remembered.

## [0.13.4] - 2026-06-05

**Fixed**

- **Heavy users are no longer silently dropped from community totals.** The community report sends a delta against a cursor, so the *first* report carried your entire lifetime token total as one delta. For anyone past the 5B per-report cap (cache-read tokens add up fast) that report 400'd — and since the cursor only advances on success, it would 400 *forever*, excluding every heavy user from the totals. The client now **clamps each report's delta to the per-report cap and streams the backfill** over successive flushes, so any lifetime total gets counted no matter how large, while the per-report cap still bounds abuse. (The leaderboard *profile* cap is a separate, generous 1-trillion ceiling — it was never the issue here.)

## [0.13.3] - 2026-06-05

**Fixed**

- **Publishing a profile no longer fails with HTTP 400 for established users.** The profile flush sent *deltas* against a cursor, so the first publish carried your entire lifetime total as one delta — which blew past the worker's per-report cap for anyone with billions of tokens (cache-read tokens add up fast). Profiles now report **absolute lifetime totals**, which the worker **stores directly** (idempotent, no cursor, no double-count) clamped to a generous plausibility ceiling. The board now matches your real aggregate exactly, and a multi-billion-token total goes through fine.
- **`profile verify` now publishes your profile first**, so it can't fail with "create your profile first" if you verify before publishing.

## [0.13.2] - 2026-06-05

**Fixed**

- **GitHub verification is now instant and foolproof.** It previously scanned GitHub's gist-*list* API (which lags for brand-new gists) for a token under a self-asserted username — so it perpetually missed, and silently failed if the gist landed under a different account than the one you set. Now the CLI hands the worker the gist ID it just created; the worker fetches **that gist directly** (no indexing lag) and reads its **real owner**, which becomes the verified identity. Whatever account `gh`/`GH_TOKEN` actually owns the gist is the one that gets the ✓ — no guessing, no waiting, works on the first try. The verification token is also reused across retries instead of regenerated.

**Added**

- **`claude-rpc profile publish`** — a one-shot publish so you appear on the leaderboard immediately, instead of waiting for the daemon's next flush.
- A real **empty-state** on `/leaderboard` (a "be the first builder" panel with the exact commands) instead of a bare table row.

## [0.13.1] - 2026-06-04

**Added**

- **Easier install.** A one-liner `curl -fsSL https://claude-rpc.vercel.app/install | sh` (detects Node → npm, or falls back to the prebuilt Apple-Silicon binary, then runs `setup`), plus a Homebrew formula (`brew install rar-file/claude-rpc/claude-rpc`).
- **`claude-rpc doctor --fix` is now targeted.** It applies only the repairs the checklist actually flagged — re-wire hooks, rebuild the aggregate, (re)start the daemon — in dependency order, reporting each, instead of blindly re-running setup. Discord-desktop issues are surfaced as advice (not auto-fixable).
- **Public leaderboard + profiles (opt-in).** `claude-rpc profile [set|on|off|verify]` publishes a public profile (handle, name, optional GitHub) to a leaderboard at [`/leaderboard`](https://claude-rpc.vercel.app/leaderboard), with shareable `/u/<handle>` pages. **Hybrid trust model:** anyone can appear, but a GitHub-verified profile (proved via a public gist) earns a ✓ and ranks first; unverified entries are capped and greyed. The worker accepts only server-validated deltas with plausibility caps + per-IP/per-instance rate limits — self-reported usage can't be made fraud-proof, so the design makes cheating bounded and attributable. Off by default; nothing publishes until you opt in.

**Fixed**

- **Concurrent hooks no longer lose counter updates.** Claude Code fires lifecycle hooks in bursts, and subagents / parallel sessions run several `claude-rpc hook` processes at once. Each did a read-modify-write of `state.json` with no cross-process lock, so the last writer won and the others' message / tool / token increments were silently dropped. Writes now serialize through an exclusive lock file (best-effort, with stale-lock reclaim), and each writer uses a per-PID temp file so the atomic rename can't clobber a sibling mid-write.
- **The daemon could crash at startup when `config.json` didn't exist yet.** `fs.watch` on the missing config path threw `ENOENT` — exactly the case the config loader was already hardened against. The watcher is now guarded and attaches once the file appears.
- **Streaks and "days since first" could be off by one around daylight-saving transitions.** The day math subtracted local-midnight timestamps, which span 23 or 25 hours across a DST change; it now uses DST-immune calendar day indices. The scanner also rejects malformed / implausible transcript timestamps before they can inflate lifetime totals.
- **The "shipped" celebration false-fired on quoted mentions of git.** `echo "remember to git push"` or `git commit -m "prep for git push"` could trip the ship animation. Detection now tokenizes each shell segment and only fires when the segment's actual leading command is `git`/`gh` (handling env prefixes, `sudo`, binary paths, and git global flags like `-C`).
- **A missing desktop-notify binary could crash the daemon.** `desktopNotify` spawned the OS notifier (`notify-send` etc.) without an `error` listener, so an absent binary surfaced as an uncaught async exception. It's now swallowed — the helper truly never throws.
- **Project names with a segment literally named `C` were mangled** in the rare path-slug fallback (a Windows drive-letter filter was too broad).

**Performance**

- **The scanner stops reading whole transcripts when it doesn't need to.** Resolving a live session's cwd now reads only the file head instead of the entire multi-MB transcript; the live token count parses only the appended tail from a cached byte offset instead of re-reading the whole growing file on every 4-second daemon tick; and full parses iterate lines lazily rather than materializing a second copy of the file.
- **The daemon resolves presence state once per tick** (idle / shipped / trigger / privacy overlays + live-token enrichment) instead of running the chain twice — removing wasted work and a path where the clear-vs-push decision and the rendered frame could disagree.

**Infrastructure**

- **Community-totals worker:** added a per-IP rate limit on the report endpoint (the per-instance limit alone was defeatable by rotating anonymous IDs) and removed an inaccurate code comment.
- **Release CI** now gates the npm publish behind the binary build, asserts the pushed tag matches `package.json`, runs the worker's own test suite, and runs across Node 18 / 20 / 22.
- **Dev tooling:** ESLint + Prettier configs, `jsconfig` / `npm run typecheck`, plus `CONTRIBUTING.md`, a code of conduct, and issue / PR templates.
- **Landing page** loads its changelog live from the GitHub releases API (no more stale version stamps) and now sends security headers (CSP, `nosniff`, `Referrer-Policy`, `X-Frame-Options`).

## [0.13.0] - 2026-06-04

**Added**

- **`npx claude-rpc setup` — a true one-command install.** Previously you had to `npm install -g` first, then `setup`, then `start`. Now a single `npx claude-rpc setup` does everything. Because npx runs from npm's throwaway `_npx` cache (which is deleted the moment npx exits), a hook wired to the PATH-resolved `claude-rpc` bin would dangle — so setup now detects npx (new `IS_NPX`) and self-promotes to a real global install before wiring anything.
- **`setup` auto-starts the daemon.** No more separate `claude-rpc start` after setup — the card shows up immediately. In npx mode the daemon is launched from the freshly-promoted global bin (our own script tree is the ephemeral cache). Best-effort: a start hiccup never makes `setup` look failed. Manage it afterward with `claude-rpc start | stop | status`.
- **Claude Wrapped finale now has a real Share button.** The old "copy link" copied the local `localhost:47474` dashboard URL — useless to anyone you shared it with. The new Share uses the native share sheet (mobile) and falls back to copying a stats summary plus the public install link.

**Changed**

- **The Discord presence button is now an install call-to-action.** The card on your profile is the project's main distribution surface, so the default button changed from a bare repo link labelled "Claude Code" to **"Get claude-rpc →"** pointing at the landing page (`?ref=discord` for attribution). Existing configs are migrated automatically; customized buttons are left untouched. When the cwd is a github repo, the auto "View on GitHub →" button still shows alongside it.
- **Shareable artifacts point home.** Every poster / calendar / profile / session card footer now carries `claude-rpc.vercel.app`, so anyone who sees a shared image knows where to get it. The landing page and README lead with the `npx` one-liner.

**Fixed**

- **The MCP `get_today` tool showed the wrong day for anyone not on UTC.** The scanner *writes* `byDay` buckets keyed by local date (`dayKey`) and `format.js` reads them the same way, but the MCP "today" tool keyed by a UTC date slice — so once local and UTC dates diverged (e.g. evening in CEST), it surfaced the wrong or an empty bucket. Now keyed by the same local `dayKey`.
- **CI `npm publish` no longer fails the release run.** The publish job 403'd on every release because the version was already published manually before the tag push. It now checks the registry first and skips cleanly when the version already exists.

## [0.12.1] - 2026-06-02

**Added**

- **`claude-rpc mcp install` — one-command MCP setup.** Wiring the stats MCP server into Claude Code used to mean hand-typing `claude mcp add claude-rpc -- claude-rpc mcp`. Now `claude-rpc mcp install` does it for you: it resolves the right invocation for your install mode (packaged exe / npm bin / dev source) and runs `claude mcp add` under the hood (idempotent — re-running replaces the old entry). `--project`/`--local` to change scope (default `user`); `claude-rpc mcp uninstall` removes it. Falls back to printing the exact manual command if the `claude` CLI isn't on PATH.

## [0.12.0] - 2026-06-02

**Fixed**

- **Token and cost totals were inflated ~2–3× by duplicate `usage` accounting.** Claude Code records a single assistant message (one `message.id`) across several JSONL lines — one per content block (thinking / text / tool_use) — and repeats the *same* `usage` object on every line. The scanner summed it each time, so a 3-block turn counted its input/output/cache tokens (and its turn + per-model split) three times. Usage, cost, turns, and the model split are now counted **once per `message.id`**; content blocks (tool calls, edits, lines) still count per line since those are distinct. Scanner cache version bumped 3 → 4 — the next scan re-parses every transcript once to correct historical totals.

## [0.11.2] - 2026-06-02

**Changed**

- **Claude Wrapped got a visual glow-up.** Flat slide backgrounds are now bold duotone gradients; each stat slide carries a giant faded background number/word (the headline stat, e.g. a huge "53" behind your hours); a soft floating glow sits behind the content; and slide content blur-rises in instead of a plain fade. Purely cosmetic — same data, same flow.

## [0.11.1] - 2026-06-02

**Fixed**

- **Claude Wrapped's finale buttons (replay / poster / copy link) now work.** The full-screen tap/arrow navigation zones (`z-index: 20`) were layered on top of the finale's action buttons, so every click hit the nav layer instead of the button. The summary card + actions now sit above the tap zones (`z-index: 24`).

## [0.11.0] - 2026-06-02

**Added**

- **Claude Wrapped — a fully-animated year-in-review.** Visit `/wrapped` on the local dashboard (or run `claude-rpc wrapped`) for a Spotify-Wrapped-style story: an animated intro, count-up stat slides (hours, sessions, prompts, tokens), then your top language, hotspot file, peak day/hour, model split (animated bars), lines written, and a shareable summary card you can screenshot. Story-style progress bars, auto-advance, click/arrow-key navigation, and space-to-pause. Backed by a new `GET /api/wrapped` endpoint; assets in `src/server/assets/wrapped.*`. The dashboard header now links to it (✦ Wrapped).

## [0.10.0] - 2026-06-02

**Added — ten features**

- **MCP server — `claude-rpc mcp`.** Exposes your own Claude Code stats to Claude as MCP tools (`get_lifetime_stats`, `get_today`, `get_top_files`, `get_model_split`), so mid-session you can ask "how long have I worked today?" or "what's my hottest file?". Wire it up: `claude mcp add claude-rpc -- claude-rpc mcp`. Minimal stdio JSON-RPC, no SDK dependency.
- **Status webhooks.** When `webhook.url` is set, the daemon POSTs a small JSON body on status transitions you opt into (`webhook.on`, default `["shipped","notification"]`) — pair it with a Slack/Discord incoming webhook or your own endpoint. Best-effort, fire-and-forget.
- **Desktop notifications.** `notify.enabled: true` raises a native OS notification (notify-send / osascript / PowerShell toast) when Claude needs you, so a permission prompt isn't missed while you're tabbed away.
- **Goals & targets.** Set `goals.dailyHours` / `dailyPrompts` / `weeklyHours`; a presence frame shows progress ("2.1h / 4h · 52%") via `{goalLabel}` / `{goalHit}`.
- **`claude-rpc statusline`.** A one-line status for tmux / starship / shell prompts and Claude Code's own statusline. `--template` to customize.
- **`claude-rpc session-card`.** A shareable SVG recap of the current session (project, model, duration, prompts, tools, files, tokens, cost).
- **`claude-rpc calendar`.** A GitHub-contributions-style year activity heatmap as an embeddable SVG (`--out` / `--gist`).
- **Cost budget + alerts.** Set `budget.monthly`; `{budgetLabel}` / `{budgetWarn}` and the dashboard warn as month-to-date spend approaches it.
- **Custom command triggers.** `triggers: [{ match, details, state }]` maps a regex against the Bash command Claude runs to a brief presence frame — generalizes ship-detection (e.g. `npm test` → "Running tests in {project}").
- **`claude-rpc doctor --fix`.** Auto-repairs the common breakages doctor flags: re-runs setup (re-seeds/migrates config, re-wires hooks) and restarts the daemon.

## [0.9.1] - 2026-06-02

**Changed**

- **`idleWhenOpen` now defaults to `false` — a closed terminal clears the card fast.** Closing a terminal kills Claude Code without firing its `SessionEnd` hook, so the daemon can't distinguish "closed" from "paused" — it only sees the transcript stop. The 0.8.0 default (`true`) lingered as `idle` for the full `staleSessionMin` (5 min) in that case. The new default clears within ~90s of the transcript going quiet, matching most people's "I just close the terminal" workflow. Opt back into the pause-friendly behavior (card stays `idle` through short pauses, clears at the 5-min backstop) with `"idleWhenOpen": true`. A graceful exit (Ctrl+C / `/exit`) still clears instantly via `SessionEnd`, and a live transcript anywhere still keeps the card up.

## [0.9.0] - 2026-06-02

**Added**

- **`claude-rpc github-stat` — an embeddable profile stat card.** Renders a compact paper/terracotta SVG of your all-time stats (time with Claude, sessions, streak, prompts, tokens, net lines, top language, cost) sized for a GitHub profile README. `--handle <name>` stamps your handle, `--out <file>` writes the SVG, and `--gist` publishes to a gist so the README image auto-refreshes when you re-run it (same gist plumbing as `badge --gist`).
- **Session-duration milestones.** A celebratory frame pops for ~5 minutes when a live session crosses 1h/2h/3h/5h/8h/12h ("2-hour session"). New `{sessionMilestoneHit}` / `{sessionMilestoneLabel}` template vars; stateless (derived from elapsed time).
- **PR / issue / release "shipped" detection.** The just-shipped overlay now recognizes `gh pr create`, `gh issue create`, and `gh release create` alongside `git push`/`commit`. `{justShippedLabel}` adapts: "Opened a pull request", "Opened an issue", "Tagged v1.0". `classifyShip()` is exported and tested.
- **Model split.** The scanner now tracks per-model turns/tokens/cost (`aggregate.modelSplit`, `byModel`). New `{modelSplitLabel}` ("Opus 72% · Sonnet 28%"), `{topModelPretty}`, `{topModelShareLabel}` vars, plus a "Model split" idle frame.
- **Hotspot aging.** Top edited files carry `lastEditedTs` / `daysSinceLastEdit`; the Hotspot frame now reads "73 edits · 3d since last edit" via `{topEditedAgeLabel}` / `{topEditedDaysAgo}`.
- **Billable-vs-cache token clarity.** New `{allFreshTokens}` (input+output), `{allCachePct}`, `{allCachePctLabel}` ("82% from cache") so the lumped token total isn't mistaken for billable spend.

**Changed**

- Scanner cache version bumped 2 → 3 — the next scan re-parses every transcript once to populate the new per-model and last-edit fields. Automatic; no action needed.
- The website's hero install command is now a true one-liner: `npm install -g claude-rpc && claude-rpc setup && claude-rpc start`.

## [0.8.1] - 2026-06-02

**Fixed**

- **Upgrades now actually update the presence button.** The 0.8.0 default-button change (→ project repo) never reached existing users: their `config.json` carries its own `buttons` array, and config arrays *replace* rather than deep-merge, so the new default was always overridden. The daemon now runs `migrateConfig()` on startup, which rewrites a button still pointing at the old `claude.com/claude-code` URL to the repo — so a plain `npm i -g claude-rpc@latest` + `claude-rpc stop && start` picks it up, no `setup` re-run needed. Only the verbatim old default is touched; any button you've customized (label or URL) is left alone. `migrateConfig` gained a `silent` option so the startup run stays quiet in the daemon log unless it actually changes something.

## [0.8.0] - 2026-06-02

**Reliability**

- **The card now stays as `idle` while a Claude Code session is open but paused, instead of vanishing.** Previously, once no transcript was being written anywhere on disk, `applyIdle` went straight to `stale` (and `hideWhenStale` cleared the card) within ~90–120s — so stepping away for a couple of minutes with the session still open dropped your presence entirely. Now an open-but-quiet session resolves to `idle`; only an authoritative `SessionEnd` hook or the full `staleSessionMin` (5min) dormancy window drops to `stale`. New `idleWhenOpen` config flag (default `true`) — set it `false` to restore the old aggressive clear.
- **Auto-healing Discord RPC connection.** The daemon already reconnected on `disconnected` events and login failures, but two silent-death modes slipped through: a `setActivity` call failing on a broken IPC pipe (Discord restart / socket reset / OS sleep) left `connected=true` and the daemon dark forever, and a half-open client (connected flag set, user handle gone) never recovered. `setActivity` failures that look connection-level now tear down and force a backoff reconnect, and a 30s **watchdog** guarantees the daemon always converges back to a live connection (forces a reconnect on half-open clients and whenever it's down with no retry pending). This is the most common "it just stopped showing up" failure — the daemon now self-heals instead of needing a manual restart.

**Changed**

- **Default presence button now points at the project repo** (`github.com/rar-file/claude-rpc`) instead of the Claude Code website, so people who see your card can find the tool.

## [0.7.4] - 2026-05-24

**Docs / transparency**

- **Added [`SECURITY.md`](SECURITY.md) — a full behavior disclosure.** Documents every sensitive thing claude-rpc does and why: the `HKCU` Run-key startup entry, the hook commands wired into Claude Code's `settings.json`, all outbound network (community totals, opt-in gist publishing, Discord-side GIF assets), every local subprocess, and the exact telemetry payload (cross-checked against the Worker's `validateReport`). It exists so supply-chain scanners (Socket.dev et al.) and security-conscious users have a single auditable reference — the flagged persistence and hook-injection behaviors are inherent to the tool, `HKCU`-scoped, and reversible (`claude-rpc uninstall`). README now links it from both the `install` callout and the community-totals section, and it ships in the npm tarball (`files`).

**Fixed**

- **`doctor` no longer false-warns on a healthy Discord connection.** The IPC check grepped the log only for a recent "Discord RPC connected" line, but the daemon connects once and stays connected without re-logging — so a long-lived, actively-pushing daemon read as a warning. It now also treats recent "Presence updated" / "Presence cleared" lines as proof of a live connection (both only log after the daemon's `connected` guard), and respects a later "retry in Ns" / "login failed" / "disconnected" as a drop.

## [0.7.3] - 2026-05-24

**Features**

- **System tray for the Electron app.** Closing the window now hides to a tray icon instead of quitting; a right-click menu offers Open settings, Open web dashboard, Start/Stop/Restart daemon (label reflects live status), and Quit. The daemon actions reuse the in-window control path, and the tray label stays in sync whether you drive the daemon from the tray or the Daemon tab. Ships a small on-brand diamond icon (`dashboard/tray.png`).
- **Data export (web + GUI).** New `GET /api/export.json` (raw aggregate) and `GET /api/export.csv` (daily rows: active time, sessions, prompts, tools, lines, cost, tokens, notifications) with `content-disposition: attachment`; footer links on the web dashboard. The Electron Stats tab gains ⬇ JSON / ⬇ CSV buttons that save via a native dialog. CSV columns are shared by `aggregateToCsv` (server) and the GUI's converter.
- **Native chart hover tooltips.** The activity chart and churn sparkline now show exact per-day numbers on hover — a cursor-following tooltip that maps pointer position to a data point. No charting library: the SVG charts are still hand-rolled, so the offline/SEA/no-deps guarantees are untouched.
- **Privacy / Workspaces tab in the GUI.** Lists discovered projects (real cwds recovered from transcript heads) with a Public / Name-only / Hidden toggle each. Toggles write a central path→visibility map in `~/.claude-rpc/private-list.json` — no files are written into your project directories. `src/privacy.js` resolution gains this map as a runtime layer just under per-project `.claude-rpc.json`, where an explicit `public` also opts a repo out of `gh` auto-hide. `setCwdVisibility` / `listVisibility` are the new programmatic surface.

**Internals**

- **Web dashboard assets split out of `src/server/page.js`.** The ~1,260-line string monolith (CSS + HTML + client JS as one file) is now three real, tool-friendly files under `src/server/assets/` — `dashboard.css`, `dashboard.html` (with `{{STYLES}}` / `{{SCRIPT}}` / `{{PORT}}` tokens), and `dashboard.client.js`. `page.js` shrinks to a ~30-line composer. A new `src/server/assets.js` `loadAsset()` reads from disk in dev/npm and from the SEA blob (via `node:sea` `getAsset()`) in the packaged exe — so the single-binary, no-runtime-deps, works-offline guarantees hold. `sea-config.json` gains an `assets` map. Rendered HTML is byte-for-byte identical to before; no user-facing change.

## [0.7.2] - 2026-05-24

**Design**

- **Web dashboard + Electron GUI reskinned** to match the landing page's warm-paper / terracotta "brutalist" look: hard offset shadows (`--shadow*` now solid `Npx Npx 0`), 2px ink borders, dashed dividers, rotated tape-label accents (the live rail wears a "LIVE PREVIEW" tag), and display/mono type via Space Grotesk + JetBrains Mono. The dashboard drops its dark/light toggle and `html.light` theme — paper is the only mode now; backwards-compat `--bg`/`--text`/etc. vars are mapped onto the new palette so existing markup resolves unchanged. CSS-only; no HTML/JS structure changed.

## [0.7.1] - 2026-05-24

**Install / first-run**

- **Community totals on by default for fresh installs.** `seedConfig` now mints an anonymous `instanceId` at the same time it writes the freshly-seeded config, so the new `community.enabled: true` default in `DEFAULT_CONFIG` is immediately actionable — without an id, `flushCommunity` bails with `no-instance-id` and the badge counters would never see fresh installs. Users who want out: `claude-rpc community off`.
- **Pre-v0.7 upgraders preserved off.** `migrateConfig` writes an explicit `community: { enabled: false }` into any user config that has no `community` block, so the deep-merge in `loadConfig` does NOT silently flip them on. The existing `claude-rpc community on` consent flow remains the only path to enable for these users — the v0.7.0 privacy claim is preserved verbatim.
- **`claude-rpc setup` and `claude-rpc install` are now aliases.** Both register Claude Code hooks AND the Windows startup entry (`HKCU\…\Run\ClaudeRPC`). Previously `setup` skipped the startup step; in practice users expected one command to do both. Non-Windows: the existing one-line warning still prints, no functional change.

**Tests**

- 210 → 216 in the main suite (worker suite unchanged at 19). New coverage in `test/install.test.js`: `migrate` writes `enabled:false` for pre-v0.7 upgraders, leaves explicit user community blocks untouched, doesn't flip an opted-out user back on; `seed` mints an instanceId when the default is `enabled:true`, never overwrites a pre-existing id, doesn't mint when disabled.

## [0.7.0] - 2026-05-24

**New presence frames**

- **Compaction-only state.** Claude Code's `PreCompact` hook now drives a dedicated `byStatus.compacting` template — "Compacting context in {project}" with the trigger (manual/auto) on the large image. Previously a context squeeze rendered as "Thinking…" for the 10-60s it can take. `PostCompact` clears the marker and the card returns to idle until the next real hook. The trigger surfaces as `{compactTrigger}` / `{compactTriggerLabel}` and elapsed as `{compactDuration}`.
- **Tool-duration spotlight.** `PreToolUse` now stamps `state.toolStartedAt`; `format.fmtToolElapsed` derives a `{toolElapsed}` var, populated only when the running tool has exceeded a 5-second threshold (no flicker on quick reads). The default working frame became `{currentToolPretty} · {currentFilePretty} · {toolElapsed} · {tokensLabel}` — so a long `npm test` reads "Bash · 2.5min" without the empty-separator collapse from v0.6.3 having to do extra work.
- **Just-shipped overlay.** `PostToolUse` on a Bash command containing `git push` or `git commit` (chains like `git add . && git commit` included) stamps `state.justShipped` + branch + commit subject (read from `.git/COMMIT_EDITMSG` with a fallback to `.git/logs/HEAD`). A new `applyShipped(state, cfg)` helper promotes status to `'shipped'` for the next `shippedFrameSec` (default 60) seconds, then yields back to the underlying status. The new `byStatus.shipped` frame reads "Just shipped in {project}" with `{justShippedLabel}` ("Pushed to main" / "Committed on feat/x") on the image. Stale always wins — no celebration when Claude is closed.

**Shareable badges**

- **`claude-rpc badge --gist`.** Publishes the rendered badge SVG to your own GitHub gist; raw URL is README-ready. First successful publish records `gist.id` + `gist.owner` in `config.json` so subsequent runs *update* the same gist — the README URL stays stable across re-runs. Uses `gh` when available (no token plumbing), falls back to GitHub REST with `GH_TOKEN`/`GITHUB_TOKEN` (scope: `gist`).

**Community totals (opt-in)**

- **Cloudflare Worker at [`worker/`](worker/).** A small Worker (one file + a vendored badge renderer, no deps) accepts opt-in counter reports and serves `GET /sessions.svg` / `GET /tokens.svg` for the claude-rpc README. Source lives in this repo so the privacy story is auditable. KV namespace `TOTALS` holds two running sums plus a 30-day `seen:<id>` dedup marker and a 60-second rate-limiter. `validateReport` strictly enforces the schema; the request payload has no room for IPs, paths, prompts, models, repos, or costs.
- **`claude-rpc community on|off|status|report`.** Disabled by default. `on` prints the exact payload that will be sent and asks for explicit `y` confirmation before flipping `community.enabled` + minting a UUID v4 instance id. The daemon flushes deltas every `community.flushIntervalMin` (default 30 min) via `flushCommunity()` — best-effort, the cursor only advances on a successful POST so a network outage doesn't lose deltas. `report` does a one-shot manual flush for testing.

**Internals**

- `src/git.js` gains `detectLastCommitSubject(cwd, max)` — reads `.git/COMMIT_EDITMSG` first, falls back to parsing the last line of `.git/logs/HEAD`. Not cached (the only caller is the just-shipped hook flow, which needs the fresh value).
- New `src/gist.js` (~150 LOC) — `gh`-first publisher with a REST fallback, exports `publishGistFile`, `rawGistUrl`, `gistMarkdown`, `parseGistUrl`, `hasGh`. Tests cover the pure helpers; spawn/fetch paths are exercised manually since they need real auth.
- New `src/community.js` (~120 LOC) — opt-in flush client. `flushCommunity` accepts an injected `fetchImpl` for hermetic tests against an in-memory KV stub.
- `state.js` gains `compactStartedAt`, `compactTrigger`, `toolStartedAt`, `justShipped` (+ kind / subject / branch). All cleared on `SessionStart`.
- `default-config.js` adds `statusAssets.compacting`, `statusAssets.shipped`, `statusIcons` for both, the `byStatus.compacting` and `byStatus.shipped` templates, and the new `shippedFrameSec` / `gist` / `community` config blocks.

**Tests**

- 134 → 203 tests in the main suite plus 19 in the new `worker/test/`. Coverage includes the PreCompact/PostCompact flow, the just-shipped detection (including chained Bash), `applyShipped` under every status, `fmtToolElapsed` at boundaries, the gist URL parser + markdown builder, the community payload builder + every flush branch (no-delta / 429 / 5xx / network), and every worker route handler.

## [0.6.3] - 2026-05-23

**Fixed**

- Working-state card no longer renders `Bash · · 0 tokens`. Two contributing bugs:
  - `{currentFilePretty}` is empty for tools without a `file_path` (Bash, WebFetch, Task) — that left orphan ` · ` separators. `fillTemplate` now collapses empty separator runs: split on `·`, trim, drop empties, rejoin. Templates without `·` pass through untouched.
  - `{tokensFmt}` rendered `0` before any session tokens had accrued. New `{tokensLabel}` var returns `'2.3k tokens'` when tokens > 0 and an empty string otherwise. Combined with the collapse, the working frame degrades gracefully: `Bash` alone before tokens, then `Bash · 2.3k tokens`, then `Edit · src/foo.js · 2.3k tokens` once a file is being edited.
- `migrateConfig` migrates the verbatim old `working` / `thinking` state templates to the new `{tokensLabel}` form. Customized templates are left untouched.

## [0.6.2] - 2026-05-23

**Security / privacy**

- **Username no longer leaks to Discord when `cwd` is the home directory.** A user running Claude Code from `C:\Users\lucas` or `/home/lucas` would see the card render as "Idle in lucas" — exposing their OS account name to anyone with friends-list visibility. The buildVars now detects when `cwd` equals `$HOME` / `$USERPROFILE` or when `basename(cwd)` matches `$USER` / `$USERNAME`, and falls back to `appName` ("Idle in Claude Code"). Both the displayed `{project}` and the raw `{cwd}` template var are sanitised. Path separators normalised so the check works cross-platform.

**Resilience**

- **Stale-detection fast path.** `applyIdle` now goes straight to `stale` (clearing the card via `hideWhenStale`) when no transcripts have been written anywhere on disk in the last 90s, instead of waiting the full `staleSessionMin` (default 5min). Catches force-quit / OS-sleep / crash cases where `SessionEnd` doesn't fire — the card clears in ~90–120s of close instead of 5min. Paused-but-open Claude (transcripts still being written) is unaffected. The `staleSessionMin` 5-min fallback is still in place for the edge case where transcript mtime is fresh but the hook channel is silent.

Combined effect: Lucas's friends never see "Idle in lucas" again, and the card disappears within ~2min of him closing Claude even if SessionEnd didn't fire.

## [0.6.1] - 2026-05-23

**Fixed**

- Windows + npm-install setup logged `hook pipe ✗ spawn error: spawnSync claude-rpc ENOENT` after install. The setup test-fire was calling `spawnSync('claude-rpc', [...])` raw, and Node doesn't apply `PATHEXT` on Windows — `claude-rpc.cmd` (the npm-shipped shim) couldn't be resolved without going through `cmd.exe`. The fix sets `shell: true` on the verify spawn under npm-install + Windows, mirroring how Claude Code actually invokes the hook string at runtime. Real hook firing was always fine; only the post-install verification probe was broken. Regression test pins the source-level fix.

**Docs**

- README rewritten to match the project's voice (lowercase headings, "built solo on weekends" framing) and to actually represent what claude-rpc is. Adds an inline card-poster preview, surfaces privacy as a first-class section instead of a single row, drops the drift-prone configuration-reference + template-variables tables in favour of pointers to `src/default-config.js` and `claude-rpc vars`. The five generated example cards in `site/examples/` are linked from the README so the reader sees what `claude-rpc card` actually produces.

## [0.6.0] - 2026-05-23

Polish pass. Install once, never think about it again.

**Highlights**

- Default Discord clientId ships working. `setup` test-fires a real `SessionStart` hook through the same launcher Claude Code uses and prints `hook pipe ✓ …` on success — a broken hook command can't hide until the next session.
- `claude-rpc` with no args is now a one-screen overview (daemon state, today/streak, four most useful next-step commands). Full help moved to `--help`.
- `--version` / `-V` / `-v` print `claude-rpc <version>`, sourced from `package.json` with a baked fallback for SEA builds.
- `claude-rpc upgrade-config` exposes the idempotent config migration directly.
- Unknown commands exit 1 with a hint to `--help` (was silently exit 0 with the help dump).
- Every failure surface (`backfill`, `badge`, `card`, unknown command, missing aggregate) prints a `↳` hint pointing at the next step — usually `claude-rpc doctor`.
- Exit codes documented in `--help`: 0 ok / 1 user error / 2 system error / 3 wrong state.

**Resilience**

- Bad / missing `config.json` no longer hard-exits the daemon. Parse errors log one line and fall back to baked defaults — a mid-edit save from the Electron GUI can't brick anything.
- Discord reconnect uses exponential backoff (5s → 10s → 20s → … cap 5min) with ±30% jitter, resetting to base on a successful connect. The old fixed 10s loop pounded the IPC socket forever when Discord was closed.
- `daemon.log` rotates at 5MB to `daemon.log.1` — same policy `events.jsonl` already used.
- A 30s mtime-poll fallback alongside `fs.watch` catches state/aggregate changes when Windows drops watcher events on atomic-rename writes.

**Internals**

- `loadConfig` deep-merges the user's `config.json` over `DEFAULT_CONFIG` (objects merge, arrays replace) — user file can be `{ "clientId": "..." }` and everything else picks up shipped defaults.
- `config.example.json` trimmed to a comment + clientId.
- `pricingKeyFor` anchored on the explicit `opus`/`sonnet`/`haiku` token between dashes instead of `String.includes`. A hypothetical `claude-sonneteer-x` model id no longer silently routes to sonnet pricing via a substring match; dated `-YYYYMMDD` suffixes are ignored.
- `src/ui.js` centralises the SYM_OK/SYM_FAIL/SYM_WARN/SYM_INFO + colour table that `doctor.js` already had; `cli.js` and `doctor.js` now share it.
- Image-precedence cascade (statusAssets → modelAssets → presence.largeImageKey) documented in one place at the resolution site.
- `card` poster's tape sticker reads the current version instead of the hardcoded `v0.4`.
- Every empty `catch {}` in `src/` carries a one-line justification comment (no silent failures without intent).
- `src/server/page.js` (1,277 LOC, four sibling string blocks) gained a TOC at the top and §1–§4 section markers.

**README**

- Rewritten. First 200 words are what / who / install. One install path leads (Windows portable exe — 4 lines to working presence); other platforms and "use your own Discord app" moved to `<details>`. Drift-prone "What's new in v0.2.0" callout removed. Command table reconciled — added `doctor`, `card`, `backfill`, `private`/`public`/`privacy`, `upgrade-config`. Troubleshooting leads with `claude-rpc doctor`.

**Tests**

- 81 → 134 tests. New coverage for `format.humanModel / humanTool / humanProject / fmtNum / fmtDuration / fmtHours / plural`, `languages.languageOf`, `insights.generateInsights`, `scanner.dayKey / weekKey / hourKey`, `state.readState / writeState / updateState / resetState`, `server/api.windowedAggregate / rangeToDays`, `server/page.buildHtml`, and a live route-walker over the dashboard. Every public `src/*.js` export is exercised at least once.

[Unreleased]: https://github.com/rar-file/claude-rpc/compare/v2.0.4...HEAD
[2.0.4]: https://github.com/rar-file/claude-rpc/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/rar-file/claude-rpc/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/rar-file/claude-rpc/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/rar-file/claude-rpc/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/rar-file/claude-rpc/compare/v1.11.3...v2.0.0
[1.11.3]: https://github.com/rar-file/claude-rpc/compare/v1.11.2...v1.11.3
[1.11.2]: https://github.com/rar-file/claude-rpc/compare/v1.11.1...v1.11.2
[1.11.1]: https://github.com/rar-file/claude-rpc/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/rar-file/claude-rpc/compare/v1.10.0...v1.11.0
[1.10.0]: https://github.com/rar-file/claude-rpc/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/rar-file/claude-rpc/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/rar-file/claude-rpc/compare/v1.7.4...v1.8.0
[1.7.4]: https://github.com/rar-file/claude-rpc/compare/v1.7.3...v1.7.4
[1.7.3]: https://github.com/rar-file/claude-rpc/compare/v1.7.2...v1.7.3
[1.7.2]: https://github.com/rar-file/claude-rpc/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/rar-file/claude-rpc/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/rar-file/claude-rpc/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/rar-file/claude-rpc/compare/v1.5.4...v1.6.0
[1.5.4]: https://github.com/rar-file/claude-rpc/compare/v1.5.2...v1.5.4
[1.5.2]: https://github.com/rar-file/claude-rpc/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/rar-file/claude-rpc/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/rar-file/claude-rpc/compare/v1.4.3...v1.5.0
[1.4.3]: https://github.com/rar-file/claude-rpc/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/rar-file/claude-rpc/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/rar-file/claude-rpc/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/rar-file/claude-rpc/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/rar-file/claude-rpc/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/rar-file/claude-rpc/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/rar-file/claude-rpc/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/rar-file/claude-rpc/compare/v1.1.4...v1.2.0
[1.1.4]: https://github.com/rar-file/claude-rpc/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/rar-file/claude-rpc/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/rar-file/claude-rpc/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/rar-file/claude-rpc/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/rar-file/claude-rpc/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/rar-file/claude-rpc/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/rar-file/claude-rpc/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/rar-file/claude-rpc/compare/v0.24.1...v1.0.1
[0.24.1]: https://github.com/rar-file/claude-rpc/compare/v0.24.0...v0.24.1
[0.24.0]: https://github.com/rar-file/claude-rpc/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/rar-file/claude-rpc/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/rar-file/claude-rpc/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/rar-file/claude-rpc/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/rar-file/claude-rpc/compare/v0.20.4...v0.21.0
[0.20.4]: https://github.com/rar-file/claude-rpc/compare/v0.20.3...v0.20.4
[0.20.3]: https://github.com/rar-file/claude-rpc/compare/v0.20.2...v0.20.3
[0.20.2]: https://github.com/rar-file/claude-rpc/compare/v0.20.1...v0.20.2
[0.20.1]: https://github.com/rar-file/claude-rpc/compare/v0.19.1...v0.20.1
[0.19.1]: https://github.com/rar-file/claude-rpc/compare/v0.18.0...v0.19.1
[0.18.0]: https://github.com/rar-file/claude-rpc/compare/v0.17.2...v0.18.0
[0.17.2]: https://github.com/rar-file/claude-rpc/compare/v0.17.1...v0.17.2
[0.17.1]: https://github.com/rar-file/claude-rpc/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/rar-file/claude-rpc/compare/v0.16.2...v0.17.0
[0.16.2]: https://github.com/rar-file/claude-rpc/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/rar-file/claude-rpc/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/rar-file/claude-rpc/compare/v0.15.6...v0.16.0
[0.15.6]: https://github.com/rar-file/claude-rpc/compare/v0.15.5...v0.15.6
[0.15.5]: https://github.com/rar-file/claude-rpc/compare/v0.15.4...v0.15.5
[0.15.4]: https://github.com/rar-file/claude-rpc/compare/v0.15.3...v0.15.4
[0.15.3]: https://github.com/rar-file/claude-rpc/compare/v0.15.2...v0.15.3
[0.15.2]: https://github.com/rar-file/claude-rpc/compare/v0.15.1...v0.15.2
[0.15.1]: https://github.com/rar-file/claude-rpc/compare/v0.15.0...v0.15.1
[0.15.0]: https://github.com/rar-file/claude-rpc/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/rar-file/claude-rpc/compare/v0.13.7...v0.14.0
[0.13.7]: https://github.com/rar-file/claude-rpc/compare/v0.13.6...v0.13.7
[0.13.6]: https://github.com/rar-file/claude-rpc/compare/v0.13.5...v0.13.6
[0.13.5]: https://github.com/rar-file/claude-rpc/compare/v0.13.4...v0.13.5
[0.13.4]: https://github.com/rar-file/claude-rpc/compare/v0.13.3...v0.13.4
[0.13.3]: https://github.com/rar-file/claude-rpc/compare/v0.13.2...v0.13.3
[0.13.2]: https://github.com/rar-file/claude-rpc/compare/v0.13.1...v0.13.2
[0.13.1]: https://github.com/rar-file/claude-rpc/compare/v0.12.1...v0.13.1
[0.12.1]: https://github.com/rar-file/claude-rpc/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/rar-file/claude-rpc/compare/v0.11.2...v0.12.0
[0.11.2]: https://github.com/rar-file/claude-rpc/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/rar-file/claude-rpc/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/rar-file/claude-rpc/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/rar-file/claude-rpc/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/rar-file/claude-rpc/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/rar-file/claude-rpc/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/rar-file/claude-rpc/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/rar-file/claude-rpc/compare/v0.7.4...v0.8.0
[0.7.4]: https://github.com/rar-file/claude-rpc/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/rar-file/claude-rpc/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/rar-file/claude-rpc/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/rar-file/claude-rpc/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/rar-file/claude-rpc/compare/v0.6.3...v0.7.0
[0.6.3]: https://github.com/rar-file/claude-rpc/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/rar-file/claude-rpc/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/rar-file/claude-rpc/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/rar-file/claude-rpc/compare/v0.5.0...v0.6.0

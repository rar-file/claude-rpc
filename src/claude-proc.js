// "Is Claude Code actually running?" — process-level liveness detection.
//
// The daemon's only passive signals for "Claude Code is open" were hook
// freshness (state.lastActivity) and transcript mtimes (findLiveSessions).
// Both go quiet the moment the user stops typing: a session left open at the
// prompt writes NOTHING to disk, so after staleSessionMin the daemon concluded
// "Claude Code not running" and cleared the card — even with idleWhenOpen:true,
// whose staleMs backstop exists precisely because transcript silence was
// previously indistinguishable from a closed terminal. Asking the OS whether a
// Claude Code process exists removes that ambiguity: alive → the card stays up
// as 'idle' indefinitely; gone → the existing stale paths clear it.
//
// Detection is deliberately conservative about what counts as Claude Code:
//   - a process literally named `claude` / `claude.exe` (native installer)
//   - a runtime (node/bun/deno) whose command line points into the
//     `@anthropic-ai/claude-code` package (npm/npx installs)
//   - a binary run from the native installer's version store
//     (~/.local/share/claude/versions/<v>)
// It must NOT match claude-rpc itself (this daemon is `node .../claude-rpc/
// src/daemon.js` — a bare /claude/ substring test would make the daemon see
// itself as Claude Code and the card would never clear). Every pattern below
// therefore requires a word boundary right after "claude".
//
// Adopted from the Teksya fork's groundwork (fork commit 46b62a5).
import { execFile } from 'node:child_process';

// One process-table query per call is the whole cost model; the daemon calls
// on a slow timer (see CLAUDE_PROC_POLL_MS in daemon.js), so no caching here.
const EXEC_TIMEOUT_MS = 15_000;

// Does this (name, command line) pair look like a Claude Code process?
// Exported for tests. `name` is the executable name where the platform gives
// us one (Win32_Process.Name / ps comm); `cmdline` is the full command line.
//
// Detection is deliberately conservative about what counts as Claude Code:
//   - a process literally named `claude` / `claude.exe` (native installer)
//   - a runtime (node/bun/deno) whose command line points into the
//     `@anthropic-ai/claude-code` package (npm/npx installs), or whose
//     argv[1] is a `claude` binary (npm/pnpm global .bin shim — the shim
//     path carries no package marker)
//   - a binary run from the native installer's version store
//     (~/.local/share/claude/versions/<v>)
// It must NOT match claude-rpc itself (this daemon is `node .../claude-rpc/
// src/daemon.js` — a bare /claude/ substring test would make the daemon see
// itself as Claude Code and the card would never clear). Identity is read
// from argv[0]/argv[1] only: a marker in a later argument is data, not the
// binary (Linux Claude Desktop helpers run as `… --user-data-dir=~/.config/
// Claude`, and `--flag=value` tokens are stripped first so their values
// can't contribute either).
export function looksLikeClaudeCode(name, cmdline) {
  const n = String(name || '').toLowerCase();
  const c = String(cmdline || '').replace(/\\/g, '/').toLowerCase();
  // The Claude DESKTOP app's binary is ALSO named claude(.exe) — Windows
  // installs under …/AnthropicClaude/, macOS ships as Claude.app, Linux
  // builds as …/claude-desktop/claude-desktop. It is not Claude Code;
  // matching it would pin the card up whenever the chat app is open. The
  // exclusion runs first so nothing below can re-admit it. A renamed macOS
  // bundle ("Claude Desktop.app") is still a bundle, and a Desktop install
  // under a "Claude Desktop" directory is still Desktop.
  if (c.includes('anthropicclaude') || c.includes('claude.app/') || c.includes('/claude-desktop')) return false;
  if (/\.app\//.test(c)) return false;
  // A Desktop binary under a "Claude Desktop" directory (space, not hyphen —
  // the /claude-desktop check above misses it) is still Desktop. The segment
  // must contain BOTH words: a bare ~/Desktop is where Code legitimately
  // runs from, and a directory merely containing "desktop" (desktop-tools,
  // my-desktop) is not a Desktop install. Only the head of the command line
  // is checked (up to the first ' --'): a flag value under a "Claude
  // Desktop" directory must not veto a genuine Code match. A bare later
  // argument there still vetoes — false negative only (transcript fallback).
  // Whole-cmdline, like the other Desktop exclusions above: argv[0] can't
  // be split reliably when the directory itself contains a space.
  if (/(^|\/)claude[^/]*desktop[^/]*\//.test(c.split(' --')[0])) return false;
  // No command line to inspect (Windows CIM CommandLine can be null): the
  // process name alone cannot tell Code from Desktop — both binaries are
  // named claude(.exe) — so this is not a match. A false positive here pins
  // the card up forever; a false negative just falls back to transcript-only
  // liveness for that poll.
  if (!c) return false;
  // `--flag=value` tokens are data, not the binary: drop them first so a
  // profile path in an argument can't contribute a marker.
  const stripped = c.replace(/(^|\s)--?[\w-]+=("([^"]*)"|\S*)/g, '$1');
  const [first, rest] = splitArgv0(stripped);
  const exe = first.split('/').pop();
  const host = exe.toLowerCase();
  // Space-separated runtime flags (`node --inspect --max-old-space-size 4096
  // …`) also precede argv[1]: skip them so `second` is the real argv[1],
  // not a flag. A flag known to take a value consumes the next token too.
  let afterFlags = skipFlags(rest);
  let second = argv0(afterFlags);
  // `bun run <script>` / `deno run <script>`: the subcommand precedes the script.
  if ((host === 'bun' || host === 'bun.exe' || host === 'deno' || host === 'deno.exe') && second === 'run') {
    const [, afterRun] = splitArgv0(afterFlags);
    afterFlags = skipFlags(afterRun);
    second = argv0(afterFlags);
  }
  // npm / npx install, and the native-install version store — argv[0] or
  // argv[1] only: a marker in a later argument is data, not the binary.
  if (first.includes('@anthropic-ai/claude-code/') || first.includes('/share/claude/versions/')) return true;
  if (second.includes('@anthropic-ai/claude-code/') || second.includes('/share/claude/versions/')) return true;
  // The process name itself is `claude` — on Unix the process-table name is
  // the executable's basename, so it counts even when argv[0] is unparseable
  // (a path with spaces). Safe here because the Desktop exclusions above
  // already ran and an empty command line returns false above.
  if (n === 'claude' || n === 'claude.exe') return true;
  // The program itself (argv[0]) is `claude` / `claude.exe` — bare as typed
  // in a shell, or the tail of a path. Only argv[0] counts: an argument that
  // merely ends in /claude is data, not the binary. The exact basename is
  // also what keeps claude-rpc from matching.
  if (exe === 'claude' || exe === 'claude.exe') return true;
  // npm/pnpm global shim: a runtime hosting a `claude` binary as argv[1].
  // The shim path carries no @anthropic-ai/claude-code marker, so the
  // package check above can't see it.
  if (host === 'node' || host === 'node.exe' || host === 'bun' || host === 'bun.exe' || host === 'deno' || host === 'deno.exe') {
    const exe2 = second.split('/').pop();
    if (exe2 === 'claude' || exe2 === 'claude.exe') return true;
  }
  return false;
}

// Skip leading runtime-flag tokens (`--inspect`, `--max-old-space-size 4096`,
// `--config /x`) so the caller sees the real argv[1]. Flags known to take a
// space-separated value consume the next token too; anything else is skipped
// bare. Best-effort: an unknown value-taking flag leaves its value as the
// next token, which simply won't match a marker (today's false negative).
// `-e` / `--eval` are terminal, not value flags: after them there is no
// script file — everything that follows is data for the inline script, so
// there is no argv[1] at all (returning '' instead of consuming one token
// and continuing, which used to false-positive on a claude path after -e).
const VALUE_FLAGS = new Set([
  '--max-old-space-size', '--max-semi-space-size', '--max-heap-size',
  '--config', '--require', '-r', '--import', '--loader', '--experimental-loader',
  '--cpu-prof-name', '--cpu-prof-dir', '--heap-prof-name', '--heap-prof-dir',
  '--diagnostic-dir', '--inspect-port', '--redirect-warnings', '--env-file',
  '--input-type', '--title', '--conditions', '-C',
  '--test-reporter', '--test-name-pattern', '--test-concurrency', '--test-timeout',
  '--watch-path', '--policy', '--experimental-policy', '--experimental-sea-config',
  '--allow-fs-read', '--allow-fs-write',
  '--cpu-prof-interval', '--heap-prof-interval', '--disable-warning',
]);
function skipFlags(s) {
  let r = String(s || '').trimStart();
  for (;;) {
    if (!r.startsWith('-')) return r;
    const [flag, after] = splitArgv0(r);
    if (flag === '-e' || flag === '--eval') return '';
    r = after.trimStart();
    if (!flag.includes('=') && VALUE_FLAGS.has(flag)) {
      const [, afterValue] = splitArgv0(r);
      r = afterValue.trimStart();
    }
  }
}

// Split a command line into argv[0] and the remainder, honouring quotes and
// unquoted Windows paths with spaces (which run to `.exe`).
function splitArgv0(c) {
  const t = c.trimStart();
  if (t[0] === '"' || t[0] === "'") {
    const end = t.indexOf(t[0], 1);
    if (end === -1) return [t.slice(1), ''];
    return [t.slice(1, end), t.slice(end + 1)];
  }
  const e = t.indexOf('.exe');
  if (e !== -1 && (t.length === e + 4 || /\s/.test(t[e + 4]))) return [t.slice(0, e + 4), t.slice(e + 4)];
  const sp = t.search(/\s/);
  if (sp === -1) return [t, ''];
  return [t.slice(0, sp), t.slice(sp + 1)];
}

// First word of a (lowercased, forward-slashed) command line. Quoted paths are
// taken whole; an unquoted Windows path with spaces runs to its `.exe`.
function argv0(c) {
  return splitArgv0(c)[0];
}

function execText(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: EXEC_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve(err ? null : String(stdout || '')));
  });
}

// Resolve to true/false when the platform answered, null when the query itself
// failed (missing tool, timeout, unsupported platform) — null means "unknown"
// and callers must fall back to the old transcript-only behavior. Never throws.
export async function detectClaudeProcess() {
  if (process.platform === 'win32') {
    // Only the names that can host Claude Code — a full process dump with
    // command lines is much slower than this filtered CIM query.
    // Known limitation (A7): unlike the Unix branch below, this is NOT
    // scoped to the current user — Win32_Process carries no owner in the
    // query, and per-process GetOwner calls would need one CIM round-trip
    // per candidate. Another user's claude.exe can therefore pin this
    // user's card on a shared Windows box; accepted, no small fix.
    const script = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe' OR Name='node.exe' OR Name='bun.exe' OR Name='deno.exe'\" | ForEach-Object { $_.Name + [char]9 + $_.CommandLine }";
    const out = await execText('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
    if (out === null) return null;
    for (const line of out.split('\n')) {
      const tab = line.indexOf('\t');
      const name = tab === -1 ? line.trim() : line.slice(0, tab).trim();
      const cmd = tab === -1 ? '' : line.slice(tab + 1);
      if (looksLikeClaudeCode(name, cmd)) return true;
    }
    return false;
  }
  // macOS / Linux. comm is the executable name (first token); args follows.
  // Scoped to the current user (A7): another user's `claude` process must
  // not pin this user's card. `uid=` is supported by both Linux procps and
  // macOS ps; if the format ever fails, execText returns null and callers
  // fall back to transcript-only liveness.
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const out = await execText('ps', ['-eo', 'uid=,comm=,args=']);
  if (out === null) return null;
  return parseUnixProcList(out, uid);
}

// Parse `ps -eo uid=,comm=,args=` output: true when a process owned by `uid`
// looks like Claude Code, false otherwise. Exported for tests. A null uid
// means the current user could not be determined — do not filter then.
export function parseUnixProcList(out, uid) {
  for (const line of String(out || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (uid != null && parts[0] !== String(uid)) continue;
    const comm = parts[1] || '';
    const args = parts.slice(2).join(' ');
    // comm may be a path on some ps builds — compare its basename.
    const base = comm.slice(comm.lastIndexOf('/') + 1);
    if (looksLikeClaudeCode(base, args)) return true;
  }
  return false;
}

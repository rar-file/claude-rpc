// looksLikeClaudeCode — the matcher behind OS-level "is Claude Code running?"
// detection. The stakes are asymmetric: a false NEGATIVE just falls back to
// the old transcript-only behavior (card clears while idle), but a false
// POSITIVE — most dangerously, matching the claude-rpc daemon itself — would
// keep the card up forever after Claude Code exits.

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { looksLikeClaudeCode, parseUnixProcList } = await import('../src/claude-proc.js');

test('no command line means no match, even for a bare claude process name', () => {
  // A bare name cannot tell Code from Desktop — both binaries are named
  // claude(.exe), and Windows CIM CommandLine can be null. A false positive
  // here pins the card up forever; a false negative just falls back to
  // transcript-only liveness for that poll.
  assert.equal(looksLikeClaudeCode('claude.exe', ''), false);
  assert.equal(looksLikeClaudeCode('claude', ''), false);
  assert.equal(looksLikeClaudeCode('CLAUDE.EXE', null), false, 'case-insensitive');
});

test('matches a bare `claude` command line (argv[0] as typed in a shell)', () => {
  assert.equal(looksLikeClaudeCode('claude', 'claude'), true);
  assert.equal(looksLikeClaudeCode('claude.exe', 'claude --continue'), true);
});

test('does NOT match the Claude DESKTOP app (also named claude.exe)', () => {
  assert.equal(looksLikeClaudeCode('claude.exe',
    '"C:\\Users\\o\\AppData\\Local\\AnthropicClaude\\app-0.9.2\\claude.exe" --autostart'), false);
  assert.equal(looksLikeClaudeCode('Claude',
    '/Applications/Claude.app/Contents/MacOS/Claude'), false);
});

test('matches npm/npx installs by @anthropic-ai/claude-code in the command line', () => {
  assert.equal(looksLikeClaudeCode('node.exe',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\o\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"'), true);
  assert.equal(looksLikeClaudeCode('node',
    'node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js --resume'), true);
});

test('matches a native-binary command line path ending in claude(.exe)', () => {
  assert.equal(looksLikeClaudeCode('node.exe', 'C:\\Users\\o\\.local\\bin\\claude.exe'), true);
  assert.equal(looksLikeClaudeCode('', '"/Users/o/.local/bin/claude" --continue'), true);
});

test('matches the native installer version store', () => {
  assert.equal(looksLikeClaudeCode('2.1.39',
    '/home/o/.local/share/claude/versions/2.1.39 --print'), true);
});

test('does NOT match claude-rpc itself (daemon, hook, cli)', () => {
  assert.equal(looksLikeClaudeCode('node.exe',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\o\\Documents\\GitHub\\claude-rpc\\src\\daemon.js"'), false);
  assert.equal(looksLikeClaudeCode('node',
    'node /home/o/node_modules/claude-rpc/src/hook.js SessionStart'), false);
  assert.equal(looksLikeClaudeCode('claude-rpc.exe',
    'C:\\Users\\o\\AppData\\Roaming\\claude-rpc\\bin\\claude-rpc.exe daemon'), false);
});

test('does NOT match unrelated processes or a bare "claude" substring', () => {
  assert.equal(looksLikeClaudeCode('node.exe', 'node C:\\work\\my-claude-tools\\index.js'), false);
  assert.equal(looksLikeClaudeCode('chrome.exe', '"C:\\Program Files\\chrome.exe" https://claude.ai'), false);
  assert.equal(looksLikeClaudeCode('', ''), false);
  assert.equal(looksLikeClaudeCode(null, null), false);
});

test('does NOT match Claude Desktop helpers on Linux (profile dir ends in /Claude)', () => {
  assert.equal(looksLikeClaudeCode('claude-desktop',
    '/usr/lib/claude-desktop/claude-desktop --type=renderer --user-data-dir=/home/o/.config/Claude --lang=en-US'), false);
  assert.equal(looksLikeClaudeCode('electron',
    '/usr/lib/electron/electron /usr/lib/claude-desktop/app.asar --user-data-dir /home/o/.config/Claude'), false);
  assert.equal(looksLikeClaudeCode('node', 'node /home/o/scripts/run.js /home/o/bin/claude'), false, 'claude as an argument is not the binary');
});

test('argv[0] parsing handles quoted and unquoted Windows paths with spaces', () => {
  assert.equal(looksLikeClaudeCode('claude.exe', 'C:\\Program Files\\Claude Code\\claude.exe --resume'), true);
  assert.equal(looksLikeClaudeCode('claude.exe', '"C:\\Program Files\\Claude Code\\claude.exe" --resume'), true);
});

test('matches an npm/pnpm global .bin/claude shim hosted by node/bun/deno (A1)', () => {
  assert.equal(looksLikeClaudeCode('node', 'node /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('node', 'node /home/o/.npm-global/bin/claude --continue'), true);
  assert.equal(looksLikeClaudeCode('bun', 'bun /home/o/.local/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('deno', 'deno /home/o/.deno/bin/claude.exe'), true);
  // Flags before the shim are skipped, not mistaken for the binary.
  assert.equal(looksLikeClaudeCode('node', 'node --max-old-space-size=4096 /home/o/.npm-global/bin/claude'), true);
  // Space-separated flags too (the value-taking ones consume the next token).
  assert.equal(looksLikeClaudeCode('node', 'node --max-old-space-size 4096 /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('node', 'node --inspect /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), true);
  assert.equal(looksLikeClaudeCode('node', 'node --config /x/y /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), true);
  assert.equal(looksLikeClaudeCode('node', 'node --title mytitle /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('node', 'node --test-reporter spec /home/o/.npm-global/bin/claude'), true);
  // `-e` / `--eval` are terminal: everything after is script data, not a binary.
  assert.equal(looksLikeClaudeCode('node', 'node -e "x" /home/o/.npm-global/bin/claude'), false);
  assert.equal(looksLikeClaudeCode('node', 'node --eval "x" /home/o/.npm-global/bin/claude'), false);
  // `bun run` / `deno run` subcommands precede the script (`node` has none).
  assert.equal(looksLikeClaudeCode('deno', 'deno run /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('bun', 'bun run /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('deno', 'deno run --allow-all /home/o/.npm-global/bin/claude'), true);
  assert.equal(looksLikeClaudeCode('node', 'node run /home/o/.npm-global/bin/claude'), false);
});

test('does NOT match a package/version marker in a later argument (A2)', () => {
  assert.equal(looksLikeClaudeCode('node', 'node run.js /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), false);
  assert.equal(looksLikeClaudeCode('node', 'node run.js /home/o/.local/share/claude/versions/2.1.39'), false);
  // A marker in argv[1] still matches, even after a --flag=value token.
  assert.equal(looksLikeClaudeCode('node', 'node --config=/x/y /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), true);
});

test('does NOT match Linux Desktop installs, including a claude binary under one (A3)', () => {
  assert.equal(looksLikeClaudeCode('claude', '/usr/lib/claude-desktop/claude --type=renderer'), false);
  assert.equal(looksLikeClaudeCode('claude', '/usr/lib/claude-desktop/claude --user-data-dir=/home/o/.config/Claude'), false);
});

test('does NOT match a renamed macOS bundle or a Desktop parent directory', () => {
  assert.equal(looksLikeClaudeCode('Claude',
    '/Applications/Claude Desktop.app/Contents/MacOS/Claude'), false);
  assert.equal(looksLikeClaudeCode('claude.exe',
    'C:\\Program Files\\Claude Desktop\\claude.exe'), false);
  // "Claude Desktop" with a space (not a hyphen) is still the Desktop app.
  assert.equal(looksLikeClaudeCode('claude', '/home/o/Claude Desktop/claude'), false);
  // A bare ~/Desktop is not the Desktop app — Code can run from there.
  assert.equal(looksLikeClaudeCode('claude', '/home/o/Desktop/claude'), true);
  // …and neither is a directory merely containing "desktop".
  assert.equal(looksLikeClaudeCode('claude', '/home/o/desktop-tools/claude'), true);
  assert.equal(looksLikeClaudeCode('claude', '/home/o/my-desktop/claude --continue'), true);
  // A flag value under a "Claude Desktop" directory must not veto a real match…
  assert.equal(looksLikeClaudeCode('node', 'node /home/o/.npm-global/bin/claude --config /home/o/Claude Desktop/x'), true);
  assert.equal(looksLikeClaudeCode('claude', '/home/o/.local/bin/claude --user-data-dir=/home/o/Claude Desktop/x'), true);
  // …but a bare later argument there still vetoes (known limitation: false
  // negative only — transcript-only liveness for that poll).
  assert.equal(looksLikeClaudeCode('claude', 'claude /home/o/Claude Desktop/notes.md'), false);
});

test('matches when the process name is claude but argv[0] has spaces (A6)', () => {
  assert.equal(looksLikeClaudeCode('claude', '/home/u/My Apps/claude --continue'), true);
  assert.equal(looksLikeClaudeCode('claude', '/home/u/My Apps/claude'), true);
});

test('parseUnixProcList scopes to the current user (A7)', () => {
  const out = [
    ' 1000 claude /home/o/.local/bin/claude --continue',
    ' 1001 claude /home/p/.local/bin/claude --continue',
    ' 1000 node /home/o/scripts/run.js',
  ].join('\n');
  assert.equal(parseUnixProcList(out, 1000), true);
  assert.equal(parseUnixProcList(out, 1001), true);
  assert.equal(parseUnixProcList(out, 1002), false);
  assert.equal(parseUnixProcList(out, null), true, 'null uid does not filter');
});

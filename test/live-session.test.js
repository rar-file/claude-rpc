// The live session's model and token count, and that every surface shows them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

import { withLiveSession } from '../src/live-session.js';
import { aggregateFrom, findTranscript, parseTranscript } from '../src/scanner.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SID = '11111111-2222-3333-4444-555555555555';
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const turn = (id, model, cacheRead, msAgo = 1000) => ({
  type: 'assistant', sessionId: SID, uuid: `u-${id}`, timestamp: iso(msAgo),
  message: { id, model, usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 3 } },
});
const jsonl = (path, records) => writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
const total = (t) => t.input + t.output + t.cacheRead + t.cacheWrite;

// A session started on Opus 5.5, switched to 5.6 with /model, that ran a subagent.
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'live-session-'));
  const projects = join(home, '.claude', 'projects');
  const proj = join(projects, '-tmp-proj');
  const main = join(proj, `${SID}.jsonl`);
  const subDir = join(proj, SID, 'subagents');
  const sub = join(subDir, 'agent-a1.jsonl');
  mkdirSync(subDir, { recursive: true });
  jsonl(main, [
    { type: 'user', sessionId: SID, uuid: 'u-0', cwd: '/tmp/proj', timestamp: iso(5000), message: { content: 'go' } },
    turn('m1', 'claude-opus-5-5', 1_000_000, 4000),
    turn('m2', 'claude-opus-5-6', 2_000_000, 2000),
  ]);
  jsonl(sub, [turn('s1', 'claude-sonnet-5-6', 40_000_000)]);
  const aggregate = () => {
    const s = parseTranscript(sub);
    s.isSubagent = true;
    return aggregateFrom({ files: { [main]: parseTranscript(main), [sub]: s } });
  };
  return { home, projects, main, sub, aggregate, done: () => rmSync(home, { recursive: true, force: true }) };
}

test('withLiveSession: current model, and the session\'s own tokens plus its subagents\'', () => {
  const f = fixture();
  const hookState = { sessionId: SID, model: 'claude-opus-5-5', tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, liveSessions: [{ path: f.main, cwd: '/tmp/proj' }] };
  const s = withLiveSession(hookState, f.aggregate());
  assert.equal(s.model, 'claude-opus-5-6', 'the model after /model, not the one the session started on');
  assert.equal(s.tokens.cacheRead, 43_000_000);
  assert.equal(total(s.tokens), 43_000_000 + 3 * 6);
  assert.equal(hookState.model, 'claude-opus-5-5', 'input state is not mutated');
  // No scan yet → the session's own turns alone, never NaN.
  assert.equal(withLiveSession(hookState, null).tokens.cacheRead, 3_000_000);
  f.done();
});

test('withLiveSession: a "<synthetic>" error line does not become the model', () => {
  const f = fixture();
  jsonl(f.main, [turn('m1', 'claude-opus-5-6', 10), turn('m2', '<synthetic>', 0)]);
  const s = withLiveSession({ sessionId: SID, liveSessions: [{ path: f.main }] }, null);
  assert.equal(s.model, 'claude-opus-5-6');
  f.done();
});

test('withLiveSession: borrowed state follows the adopted transcript; no transcript leaves state alone', () => {
  const f = fixture();
  const live = [{ path: f.main, cwd: '/tmp/Proj' }];
  const borrowed = withLiveSession({ sessionId: 'quiet-one', borrowed: true, cwd: '/tmp/proj', liveSessions: live }, f.aggregate());
  assert.equal(borrowed.tokens.cacheRead, 43_000_000, 'subagents are looked up by the transcript, not the quiet session');
  const none = { sessionId: 'no-such-session', cwd: '/elsewhere', liveSessions: live };
  assert.equal(withLiveSession(none, f.aggregate()), none);
  const big = { sessionId: SID, liveSessions: live };
  assert.equal(withLiveSession(big, null, { maxBytes: 10 }), big, 'over maxBytes → untouched');
  f.done();
});

test('findTranscript: by id under any root, and never outside it', () => {
  const f = fixture();
  assert.equal(findTranscript(SID, { projectsDirs: [join(f.home, 'nope'), f.projects] }), f.main);
  assert.equal(findTranscript('unknown', { projectsDirs: [f.projects] }), null);
  assert.equal(findTranscript(`../-tmp-proj/${SID}`, { projectsDirs: [f.projects] }), null);
  assert.equal(findTranscript(undefined, { projectsDirs: [f.projects] }), null);
  f.done();
});

test('aggregateFrom: subagentTokens keeps only recent sessions', () => {
  const f = fixture();
  assert.equal(total(f.aggregate().subagentTokens[SID]), 40_000_006);
  jsonl(f.sub, [turn('s1', 'claude-sonnet-5-6', 40_000_000, 30 * 86_400_000)]);
  assert.deepEqual(f.aggregate().subagentTokens, {});
  f.done();
});

// The report this came from: the terminal said "Opus 5.5 · 0 tokens" two hours
// into a session that had moved to 5.6. Runs the real CLI and TUI loader.
test('status and the TUI show the live model and tokens, not the hook state\'s', () => {
  const f = fixture();
  const stateDir = join(f.home, 'claude-rpc');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, `state-${SID}.json`), JSON.stringify({
    status: 'working', cwd: '/tmp/proj', model: 'claude-opus-5-5', messages: 17, tools: 298,
    sessionStart: Date.now() - 7_680_000, lastActivity: Date.now(),
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
  const env = {
    ...process.env, HOME: f.home, USERPROFILE: f.home, APPDATA: f.home, XDG_CONFIG_HOME: join(f.home, '.config'),
    TMPDIR: f.home, TEMP: f.home, TMP: f.home, NO_COLOR: '1',
  };
  const run = (args) => spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(run(['src/cli.js', 'scan']).status, 0);

  const status = run(['src/cli.js', 'status']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /model\s+Opus 5\.6/);
  assert.match(status.stdout, /tokens\s+43\.00M/);

  const tui = run(['--input-type=module', '-e',
    'const { loadSnapshot } = await import("./src/tui.js"); const { vars } = loadSnapshot(); console.log(JSON.stringify([vars.modelPretty, vars.tokensFmt])); process.exit(0);']);
  assert.deepEqual(JSON.parse(tui.stdout.trim().split('\n').at(-1)), ['Opus 5.6', '43.00M'], tui.stderr);

  const line = run(['src/cli.js', 'statusline']);
  assert.match(line.stdout, /Opus 5\.6 · 43\.00M tokens/);
  f.done();
});

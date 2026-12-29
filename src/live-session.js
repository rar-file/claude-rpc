// The displayed session's live numbers: its current model and token count.
//
// Hook payloads carry neither. A state file knows only the model the session
// STARTED with (a mid-session /model switch never reaches it) and its token
// count is always zero, so both come from the transcript. Every surface that
// shows a session (Discord card, TUI, `status`, dashboard) goes through here;
// when only the daemon did, the others showed 0 tokens and a stale model.

import { statSync } from 'node:fs';
import { basename } from 'node:path';
import { findTranscript, readSessionTokens, readSessionModel } from './scanner.js';

const idOf = (path) => basename(path || '', '.jsonl');

// session id → transcript path, so a long-lived caller doesn't search the
// projects folders again on every tick. Bounded; the hot set is a few sessions.
const pathMemo = new Map();
const MEMO_MAX = 64;

// The transcript behind `state`. By SESSION ID first: the file is named
// <sessionId>.jsonl, so that is exact, and it keeps working after the session
// drops out of the live window (>90s quiet). cwd is only the fallback, for
// borrowed states (whose sessionId belongs to the QUIET session, not the
// transcript we adopted) and legacy states with no id; it can't be the primary
// key because state.cwd follows every in-session `cd` while the live session's
// cwd is read from the transcript head.
function transcriptOf(state) {
  const live = state.liveSessions || [];
  if (state.sessionId && !state.borrowed) {
    const id = state.sessionId;
    const path = live.find((s) => idOf(s.path) === id)?.path || pathMemo.get(id) || findTranscript(id);
    if (path) {
      if (!pathMemo.has(id) && pathMemo.size >= MEMO_MAX) pathMemo.delete(pathMemo.keys().next().value);
      pathMemo.set(id, path);
      return path;
    }
  }
  if (!state.cwd) return null;
  const cwd = state.cwd.toLowerCase();
  return live.find((s) => (s.cwd || '').toLowerCase() === cwd)?.path || null;
}

// Returns `state` with `tokens` and `model` read from the transcript, or
// unchanged when there is none. Tokens = the session's own turns (live) plus its
// subagents' as of the last scan: those run in separate files, often hundreds,
// so re-reading them on every tick would cost far more than being a few minutes
// behind. `maxBytes` lets a one-shot caller skip a transcript too big to parse
// from cold.
export function withLiveSession(state, aggregate, { maxBytes = Infinity } = {}) {
  const path = transcriptOf(state);
  if (!path) return state;
  if (maxBytes !== Infinity) {
    try { if (statSync(path).size > maxBytes) return state; } catch { return state; }
  }
  const own = readSessionTokens(path);
  if (!own) return state;
  const sub = aggregate?.subagentTokens?.[idOf(path)];
  const add = (k) => (own[k] || 0) + (sub?.[k] || 0);
  return {
    ...state,
    tokens: { input: add('input'), output: add('output'), cacheRead: add('cacheRead'), cacheWrite: add('cacheWrite') },
    model: readSessionModel(path) || state.model,
  };
}

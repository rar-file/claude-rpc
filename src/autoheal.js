// Repairs the daemon makes on its own, so a broken install doesn't wait for
// someone to run `claude-rpc doctor --fix`.
import { existsSync, readFileSync } from 'node:fs';
import { CLAUDE_SETTINGS, CANONICAL_EXE, IS_INSTALLED, IS_NPX, IS_PACKAGED } from './paths.js';
import { EVENTS, installHooks, isOurHook } from './install.js';
import { classifyHookCommand } from './doctor.js';

// Pure: do these settings need our hooks rewritten? Only when NONE of them are
// there or one can't run. A partial set may be the user's choice, and a 'stale'
// command belongs to another working install: rewriting either would fight them.
export function hooksNeedHeal(settings, classify = classifyHookCommand) {
  const ours = EVENTS.flatMap((ev) => {
    const bucket = settings?.hooks?.[ev];
    return (Array.isArray(bucket) ? bucket : []).flatMap((e) => e?.hooks || []).filter(isOurHook);
  });
  return !ours.length || ours.some((h) => ['legacy', 'dead', 'quoted'].includes(classify(h.command)));
}

// → true when the hooks were rewritten. Throws only if settings.json can't be
// read or written; the caller logs it.
export function healHooks() {
  if (!IS_INSTALLED || IS_NPX) return false; // a dev checkout must not hijack a real install's hooks
  const settings = existsSync(CLAUDE_SETTINGS) ? JSON.parse(readFileSync(CLAUDE_SETTINGS, 'utf8')) : {};
  if (!hooksNeedHeal(settings)) return false;
  return installHooks(IS_PACKAGED && existsSync(CANONICAL_EXE) ? CANONICAL_EXE : process.execPath, { silent: true });
}

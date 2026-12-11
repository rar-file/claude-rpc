// Auto-update for npm global installs.
//
// The daemon checks the npm registry every few hours; when a newer release in
// the SAME major line exists it runs `npm install -g claude-rpc@<exact
// version>`, then restarts itself. Hooks and config follow on their own — the
// daemon's self-heal-on-update (daemon.js) re-wires them on first boot of the
// new version. Everything else (brew, npx, the packaged exe, a source checkout)
// is never touched: those get a one-line "update available" with the right
// command. A new MAJOR is never installed unattended.
//
// The packaged binary (claude-rpc.exe / the macOS arm64 binary — what the
// desktop app and the standalone download install as the canonical exe) also
// self-updates since 1.10: it downloads the release asset from GitHub, checks
// it against the release's SHA256SUMS, test-runs it, and swaps it in place. A
// release without SHA256SUMS (anything before 1.10) is never installed.
//
// Pure decision functions up top (unit-tested); side effects below.

import { readFileSync, writeFileSync, mkdirSync, accessSync, chmodSync, unlinkSync, existsSync, constants as fsConstants } from 'node:fs';
import { join, dirname, delimiter } from 'node:path';
import { createHash } from 'node:crypto';
import { STATE_DIR, ROOT, IS_PACKAGED, IS_NPM_INSTALL, IS_NPX, CANONICAL_EXE } from './paths.js';
import { renameSyncRetry } from './atomic-rename.js';

export const UPDATE_STATE_PATH = join(STATE_DIR, 'update.json');
export const REGISTRY_URL = 'https://registry.npmjs.org/claude-rpc/latest';
const RETRY_FAILED_MS = 24 * 3_600_000;   // don't hammer a version that failed to install
const COOLDOWN_MS = 2 * 3_600_000;        // a release must be seen this long before it's installed — a yank window
const INSTALL_TIMEOUT_MS = 180_000;
export const RELEASE_BASE = 'https://github.com/rar-file/claude-rpc/releases/download';
const MAX_ASSET_BYTES = 250 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 8_000;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;   // no prereleases: only stable tags are ever considered

export function parseVersion(v) {
  const m = SEMVER.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(latest, current) {
  const a = parseVersion(latest), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// Major upgrades that are safe to install unattended. 2.0 keeps 1.x's config,
// hooks, state and data formats, so 1.x installs move to it on their own
// (1.11+). Anything else across a major boundary still needs a human.
const UNATTENDED_MAJOR_JUMPS = new Set(['1->2']);
export function majorJumpAllowed(current, latest) {
  const a = parseVersion(current), b = parseVersion(latest);
  return !!a && !!b && UNATTENDED_MAJOR_JUMPS.has(`${a[0]}->${b[0]}`);
}

export function sameMajor(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  return !!x && !!y && x[0] === y[0];
}

// How this copy was installed → whether we may update it ourselves and what to
// tell the user otherwise.
export function installKind({ packaged = IS_PACKAGED, npm = IS_NPM_INSTALL, npx = IS_NPX, root = ROOT } = {}) {
  if (packaged) return 'packaged';
  if (npx) return 'npx';
  if (/[\\/]Cellar[\\/]/.test(root)) return 'brew';
  if (npm) return 'npm-global';
  return 'dev';
}

export function updateCommand(kind) {
  switch (kind) {
    case 'packaged': return 'download the latest release from https://github.com/rar-file/claude-rpc/releases/latest';
    case 'npx': return 'npx claude-rpc@latest setup';
    case 'brew': return 'brew upgrade claude-rpc';
    case 'dev': return 'git pull';
    default: return 'npm install -g claude-rpc@latest';
  }
}

// The release asset a packaged build of this platform updates from, or null
// when no prebuilt binary is published for it (those only get a notice).
export function packagedAsset(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && arch === 'x64') return 'claude-rpc.exe';
  if (platform === 'darwin' && arch === 'arm64') return 'claude-rpc';
  return null;
}

// Can this packaged process replace itself? Only when it IS the canonical exe
// (the copy hooks + autostart launch) and a binary exists for this platform.
export function packagedSelfUpdatable({ packaged = IS_PACKAGED, execPath = process.execPath, canonical = CANONICAL_EXE, asset = packagedAsset() } = {}) {
  if (!packaged || !asset) return false;
  const norm = (x) => (process.platform === 'win32' ? String(x).toLowerCase() : String(x));
  return norm(execPath) === norm(canonical);
}

// → { action: 'none' | 'notify' | 'install', reason }
export function planUpdate({ current, latest, auto = true, kind, writable = true, failed = null, seen = null, cooldownMs = COOLDOWN_MS, now = Date.now(), packagedOk = false }) {
  if (!isNewer(latest, current)) return { action: 'none', reason: 'up to date' };
  const selfUpdating = kind === 'npm-global' || (kind === 'packaged' && packagedOk);
  if (!selfUpdating) return { action: 'notify', reason: `installed via ${kind}` };
  if (!auto) return { action: 'notify', reason: 'auto-update is off' };
  // A root-owned global (system node, `sudo npm i -g`) fails with EACCES every
  // single attempt — say so once instead of failing silently every day.
  if (!writable) return { action: 'notify', reason: kind === 'packaged' ? 'the install folder is not writable — update manually' : 'the global npm folder needs admin rights — update manually' };
  if (!sameMajor(latest, current) && !majorJumpAllowed(current, latest)) return { action: 'notify', reason: 'new major version — update manually' };
  if (failed && failed.version === latest && now - failed.at < RETRY_FAILED_MS) {
    return { action: 'notify', reason: 'last install attempt failed — retrying later' };
  }
  if (cooldownMs > 0 && !(seen && seen.version === latest && now - seen.at >= cooldownMs)) {
    return { action: 'notify', reason: 'new release is settling — installing after the cooldown' };
  }
  return { action: 'install', reason: 'newer release available' };
}

export function readUpdateState(path = UPDATE_STATE_PATH) {
  try { return JSON.parse(readFileSync(path, 'utf8')) || {}; } catch { return {}; }
}
export function writeUpdateState(patch, path = UPDATE_STATE_PATH) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    writeFileSync(path, JSON.stringify({ ...readUpdateState(path), ...patch }));
  } catch { /* best-effort: state is advisory */ }
}

// Latest published version, or null on any failure. Only the version string is
// read; nothing about this machine is sent (a bare GET to the public registry).
export async function fetchLatest({ url = REGISTRY_URL, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const v = (await res.json())?.version;
    return parseVersion(v) ? v : null;
  } catch { return null; }
}

// Install exactly `version` globally. Resolves { ok, output }. `npm` is a .cmd
// shim on Windows, which only spawns through a shell.
export async function installVersion(version) {
  if (!parseVersion(version)) return { ok: false, output: 'bad version' };   // also keeps the shell arg safe
  const { spawn } = await import('node:child_process');
  return new Promise((resolve) => {
    let out = '';
    const win = process.platform === 'win32';
    const child = spawn(win ? 'npm.cmd' : 'npm', ['install', '-g', `claude-rpc@${version}`, '--no-fund', '--no-audit'],
      // Put the running node's own dir first so `npm` is the one that belongs to
      // this node (nvm/fnm/volta installs; a login-launched daemon often has a
      // bare PATH) — i.e. the npm that created the global we're replacing.
      { shell: win, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}` } });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, INSTALL_TIMEOUT_MS);
    const take = (d) => { out = (out + d).slice(-2000); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, output: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, output: out.trim() }); });
  });
}

// Pure: the hex digest SHA256SUMS lists for `name` (sha256sum format:
// "<hex>  <name>" or "<hex> *<name>"), or null.
export function checksumFor(sums, name) {
  for (const line of String(sums || '').split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

async function fetchBuffer(url, { timeoutMs, maxBytes }) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('/').slice(-2).join('/')}`);
  const len = Number(res.headers.get('content-length') || 0);
  if (len > maxBytes) throw new Error('download too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('download too large');
  return buf;
}

// Replace the packaged canonical exe with release `version`. Resolves
// { ok, output }. Nothing is swapped unless the download matches SHA256SUMS
// AND the new binary answers `--version` with exactly `version`. Windows can't
// overwrite a running exe but can rename it, so the running copy is moved to
// .old-<ts> (setup's sweepStaleCanonicalBackups removes it later).
export async function installPackaged(version, { exe = CANONICAL_EXE, asset = packagedAsset(), base = RELEASE_BASE, fetchFn = fetchBuffer, runVersion = runExeVersion } = {}) {
  if (!parseVersion(version)) return { ok: false, output: 'bad version' };
  if (!asset) return { ok: false, output: 'no prebuilt binary for this platform' };
  const tmp = `${exe}.new`;
  try {
    const sums = (await fetchFn(`${base}/v${version}/SHA256SUMS`, { timeoutMs: 15_000, maxBytes: 64 * 1024 })).toString('utf8');
    const want = checksumFor(sums, asset);
    if (!want) return { ok: false, output: `SHA256SUMS for v${version} has no entry for ${asset}` };
    const bin = await fetchFn(`${base}/v${version}/${asset}`, { timeoutMs: INSTALL_TIMEOUT_MS, maxBytes: MAX_ASSET_BYTES });
    const got = createHash('sha256').update(bin).digest('hex');
    if (got !== want) return { ok: false, output: `checksum mismatch for ${asset} (got ${got.slice(0, 12)}…, want ${want.slice(0, 12)}…)` };
    writeFileSync(tmp, bin);
    if (process.platform !== 'win32') chmodSync(tmp, 0o755);
    const said = await runVersion(tmp);
    if (said !== version) throw new Error(`downloaded binary reports ${said || 'nothing'}, expected ${version}`);
    if (process.platform === 'win32' && existsSync(exe)) renameSyncRetry(exe, `${exe}.old-${Date.now()}`);
    renameSyncRetry(tmp, exe);
    return { ok: true, output: `replaced ${exe}` };
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* never written */ }
    return { ok: false, output: String(e?.message || e) };
  }
}

// `<exe> --version` → "1.2.3" or null.
export async function runExeVersion(exe) {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    execFile(exe, ['--version'], { timeout: 20_000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const m = /(\d+\.\d+\.\d+)/.exec(String(stdout));
      resolve(m ? m[1] : null);
    });
  });
}

// Can this process replace its own package? (npm writes the new copy into the
// folder that holds ours: …/lib/node_modules on POSIX, %AppData%\npm\node_modules.)
export function installDirWritable(root = ROOT) {
  try { accessSync(dirname(root), fsConstants.W_OK); return true; } catch { return false; }
}

// The version now on disk where THIS copy lives. npm exiting 0 doesn't mean it
// replaced us: with a different npm prefix (volta, pnpm/yarn/bun globals, a
// changed `npm config prefix`) it installs somewhere else, the restart comes
// back up on the old code, and the daemon reinstalled again every 5 minutes.
export function installedVersion(root = ROOT) {
  try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version || null; } catch { return null; }
}

// One check cycle. Returns { plan, latest, installed }. `install`, `verify`
// and `writable` are injectable for tests; callers restart the daemon when
// `installed` is true.
export async function checkForUpdate({ current, auto, kind = installKind(), packagedOk = kind === 'packaged' && packagedSelfUpdatable(), fetchLatestFn = fetchLatest, install = kind === 'packaged' ? installPackaged : installVersion, verify = kind === 'packaged' ? () => true : (v) => installedVersion() === v, writable = kind === 'packaged' ? () => installDirWritable(CANONICAL_EXE) : installDirWritable, now = Date.now(), cooldownMs = COOLDOWN_MS, statePath = UPDATE_STATE_PATH } = {}) {
  const latest = await fetchLatestFn();
  writeUpdateState({ checkedAt: now, ...(latest ? { latest } : {}) }, statePath);
  if (!latest) return { plan: { action: 'none', reason: 'registry unreachable' }, latest: null, installed: false };
  let state = readUpdateState(statePath);
  if (state.seen?.version !== latest) {            // first sighting starts the cooldown clock
    writeUpdateState({ seen: { version: latest, at: now } }, statePath);
    state = readUpdateState(statePath);
  }
  const selfUpdating = kind === 'npm-global' || (kind === 'packaged' && packagedOk);
  const plan = planUpdate({ current, latest, auto, kind, packagedOk, writable: selfUpdating ? writable() : true, failed: state.failed || null, seen: state.seen || null, cooldownMs, now });
  writeUpdateState({ lastPlan: { action: plan.action, reason: plan.reason, latest, at: now } }, statePath);
  if (plan.action !== 'install') return { plan, latest, installed: false };
  const res = await install(latest);
  if (res.ok && !verify(latest)) {
    res.ok = false;
    res.output = `npm reported success but this copy (${ROOT}) is still v${current} — npm installs its globals somewhere else here (npm prefix / volta / pnpm). Update with the tool that installed claude-rpc.`;
  }
  if (res.ok) {
    writeUpdateState({ updatedFrom: current, updatedTo: latest, updatedAt: now, failed: null }, statePath);
    return { plan, latest, installed: true };
  }
  writeUpdateState({ failed: { version: latest, at: now, output: res.output.slice(-300) } }, statePath);
  return { plan: { action: 'notify', reason: 'install failed' }, latest, installed: false, error: res.output };
}

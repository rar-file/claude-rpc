import { readdirSync, readFileSync, statSync, existsSync, writeFileSync, mkdirSync, openSync, readSync, closeSync, realpathSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { CLAUDE_PROJECTS, SCAN_CACHE_PATH, AGGREGATE_PATH, DATA_DIR, EVENTS_LOG_PATH } from './paths.js';
import { languageOf } from './languages.js';
import { costFor, modelKeyFor } from './pricing.js';
import { classifyShip } from './ships.js';
import { renameSyncRetry } from './atomic-rename.js';
import { localDateStamp } from './fmt.js';

// Bumping this forces a full re-parse on next scan. Increment whenever the
// per-transcript summary schema changes in a way old caches can't satisfy.
// v5: per-day ships/shipKinds + per-day project attribution (recap).
// v6: day/week/hour buckets carry firstTs/lastTs (they were declared but
//     never assigned, leaving {startTimeLabel} permanently blank).
// v7: per-day byModel buckets in transcript summaries — bump forces the one
// full rescan that backfills model-mix history for already-scanned files.
// v8: usage counted at each message's final values (usageDelta), not its first
//     line's — re-parse to correct output tokens/cost in existing history.
// v9: model buckets keyed by the model's real version (modelKeyFor) and the
//     2026-11 price table (Fable 5.2, Sonnet 5.5 cache reads) — re-parse so
//     history stops showing e.g. Fable 5.2 as "Fable 5" at 5.0 rates.
// v10: records deduped by uuid across the whole file (issue #57: Claude Code
//     re-appends history after /compact, and copies beyond the 200-id usage
//     window counted again — tokens, cost, tool calls, ships, active time).
//     Re-parse so inflated histories correct themselves; _parse also gains
//     the recentUuids window the append path uses to spot a re-append.
const CACHE_VERSION = 10;

// Cap counted gap between consecutive timestamps. Anything larger is treated
// as the user walking away — we count only what's plausibly active time.
const ACTIVE_GAP_CAP_MS = 5 * 60 * 1000;

// Local-time YYYY-MM-DD key for bucketing.
function dayKey(ts) {
  return localDateStamp(new Date(ts));
}

// Day key `offsetDays` local calendar days before the day containing `now`.
// Steps with setDate from local midnight, so a 23h/25h DST day can't skip or
// repeat a key the way subtracting 24h spans would.
function dayKeyAt(now, offsetDays) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - offsetDays);
  return dayKey(d.getTime());
}

// ISO week key like "2026-W21" using local time. Monday-start.
function weekKey(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  // ISO 8601: week starts Monday; week 1 contains Jan 4.
  const day = (d.getDay() + 6) % 7; // Mon = 0
  d.setDate(d.getDate() - day + 3); // move to Thursday of this week
  const firstThursday = new Date(d.getFullYear(), 0, 4);
  const week = 1 + Math.round(((d - firstThursday) / 86_400_000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7);
  return `${d.getFullYear()}-W${String(week).padStart(2, '0')}`;
}

function hourKey(ts) {
  return new Date(ts).getHours();
}

// All three bucket keys for one record, from a single Date. weekKey depends
// only on the local calendar day (it floors to midnight first), so it's
// memoized per day key — building its three Dates for every record was the
// costliest step of bucketing.
const weekKeyByDay = new Map();
function bucketKeys(ts) {
  const d = new Date(ts);
  const day = localDateStamp(d);
  let week = weekKeyByDay.get(day);
  if (week === undefined) weekKeyByDay.set(day, (week = weekKey(ts)));
  return { ts, day, week, hour: d.getHours() };
}

// Reject malformed or implausible transcript timestamps before they poison
// firstTs/lastTs (which drive wallMs) and the day/week/hour buckets. A NaN from
// a bad string, a year-0 epoch artifact, or a far-future entry from a skewed
// clock would otherwise inflate lifetime totals. Floor: before Claude Code
// could plausibly exist. Ceiling: now + a generous clock-skew margin.
const TS_FLOOR = Date.UTC(2020, 0, 1);
const TS_SKEW_MS = 48 * 60 * 60 * 1000;
function parseTs(raw) {
  if (!raw) return null;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return null;
  if (t < TS_FLOOR || t > Date.now() + TS_SKEW_MS) return null;
  return t;
}

// Calendar day index (whole days since the Unix epoch) anchored at UTC noon.
// Subtracting two of these always yields an exact number of calendar days —
// immune to DST, where subtracting two local-midnight Dates gives a 23h or 25h
// span that Math.floor/Math.round can turn into an off-by-one day.
function dayNum(y, mZeroBased, d) {
  return Math.floor(Date.UTC(y, mZeroBased, d, 12) / 86_400_000);
}
function dayKeyNum(key) {
  const [y, m, d] = key.split('-').map(Number);
  return dayNum(y, m - 1, d);
}

const EDITING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// First non-env token of a shell command. `FOO=bar git status` → `git`.
// Strips `sudo`, `time`, and tee-style decorators that aren't the "real" command.
function firstShellToken(cmd) {
  if (!cmd || typeof cmd !== 'string') return '';
  // Strip leading whitespace + env assignments (VAR=value chains).
  const stripped = cmd.replace(/^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)+/, '').trim();
  // First token, then strip path: `/usr/bin/python3` → `python3`.
  let first = stripped.split(/\s+/)[0] || '';
  if (first === 'sudo' || first === 'time') {
    const rest = stripped.slice(first.length).trim();
    return firstShellToken(rest);
  }
  // Drop pipe/redirect prefix oddities and trailing chars.
  first = first.replace(/^[`(]+|[`)]+$/g, '');
  const slash = first.lastIndexOf('/');
  if (slash !== -1) first = first.slice(slash + 1);
  return first.toLowerCase();
}

function domainOf(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '');
  } catch {
    const m = url.match(/^https?:\/\/([^/?#]+)/i);
    return m ? m[1].replace(/^www\./, '') : '';
  }
}

function countLines(text) {
  if (!text || typeof text !== 'string') return 0;
  // Treat empty trailing newline as not contributing — line count is the
  // number of "\n"-separated chunks that actually have content, plus one for
  // the final segment if non-empty.
  const lines = text.split('\n');
  // Drop a single trailing empty string from a trailing newline.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

// Trailing ISO-ish datetime suffix (e.g. "-2026-04-25T185311Z"). When a cwd's
// basename ends with one of these, collapse it so all "archive-*" snapshots
// aggregate under a single project name.
export const DATE_SUFFIX_RE = /[-_.]\d{4}[-_.]?\d{2}[-_.]?\d{2}(?:[Tt._-]?\d{0,6})?Z?$/;
export function cleanProjectName(name) {
  if (!name) return name;
  return name.replace(DATE_SUFFIX_RE, '') || name;
}

function blankDay() {
  return {
    activeMs: 0,
    userMessages: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    sessions: 0,
    linesAdded: 0,
    linesRemoved: 0,
    cost: 0,
    notifications: 0,
    ships: 0,
    firstTs: null,
    lastTs: null,
    // Day buckets may also lazily carry:
    //   shipKinds — { push|commit|pr|issue|tag → count } (only when a ship lands)
    //   projects  — { name → { activeMs, tokens } } (aggregate-level only,
    //               attributed at merge time where the file's project is known)
    //   byModel   — { pricingKey → { turns, tokens, cost } } (day buckets only —
    //               week/hour stay lean; powers model-mix-over-time)
  };
}

function mergeDay(target, src) {
  target.activeMs += src.activeMs || 0;
  target.userMessages += src.userMessages || 0;
  target.toolCalls += src.toolCalls || 0;
  target.inputTokens += src.inputTokens || 0;
  target.outputTokens += src.outputTokens || 0;
  target.cacheReadTokens += src.cacheReadTokens || 0;
  target.cacheWriteTokens += src.cacheWriteTokens || 0;
  target.sessions += src.sessions || 0;
  target.linesAdded += src.linesAdded || 0;
  target.linesRemoved += src.linesRemoved || 0;
  target.cost += src.cost || 0;
  target.notifications += src.notifications || 0;
  target.ships += src.ships || 0;
  for (const [k, n] of Object.entries(src.shipKinds || {})) {
    (target.shipKinds ||= {})[k] = (target.shipKinds[k] || 0) + n;
  }
  for (const [m, v] of Object.entries(src.byModel || {})) {
    const t = ((target.byModel ||= {})[m] ||= { turns: 0, tokens: 0, cost: 0 });
    t.turns += v.turns || 0;
    t.tokens += v.tokens || 0;
    t.cost += v.cost || 0;
  }
  if (src.firstTs && (!target.firstTs || src.firstTs < target.firstTs)) target.firstTs = src.firstTs;
  if (src.lastTs && (!target.lastTs || src.lastTs > target.lastTs)) target.lastTs = src.lastTs;
}

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

function safeJson(line) {
  try { return JSON.parse(line); } catch { return null; }
}

function isRealUserMessage(record) {
  if (record.type !== 'user' || record.isMeta) return false;
  const c = record.message?.content;
  if (typeof c === 'string') {
    if (c.startsWith('<local-command') || c.startsWith('<system-reminder') || c.startsWith('<command-')) return false;
    return c.trim().length > 0;
  }
  if (Array.isArray(c)) {
    const hasToolResult = c.some((b) => b.type === 'tool_result');
    if (hasToolResult) return false;
    return c.some((b) => b.type === 'text' && String(b.text || '').trim().length > 0);
  }
  return false;
}

function collectFilePath(input = {}) {
  return input.file_path || input.path || input.notebook_path || null;
}

// Iterate newline-delimited lines of a string without materializing the full
// `.split('\n')` array (a second full-size copy of the file). Peak overhead is
// one line slice instead of N strings — meaningful for multi-MB transcripts.
function* iterLines(raw) {
  let start = 0;
  let nl;
  while ((nl = raw.indexOf('\n', start)) !== -1) {
    yield raw.slice(start, nl);
    start = nl + 1;
  }
  if (start < raw.length) yield raw.slice(start);
}

// Read up to `maxBytes` from the head of a file without loading the whole
// thing. Used to pull the cwd from a transcript's first lines — reading a
// multi-MB transcript in full just to inspect its head was pure waste.
function readHead(path, maxBytes = 65536) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, n);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
}

function blankTranscriptSummary() {
  return {
    sessionId: null,
    project: null,
    cwd: null,
    model: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    userMessages: 0,
    toolCalls: 0,
    toolBreakdown: {},
    files: [],
    firstTs: null,
    lastTs: null,
    activeMs: 0,
    byDay: {},     // day-key → blankDay
    byWeek: {},    // ISO week key → blankDay
    byHour: {},    // hour-of-day (0..23) → blankDay
    fileEdits: {}, // absolute path → edit count
    fileEditTs: {}, // absolute path → most-recent edit timestamp (hotspot aging)
    // Phase 1 enrichments
    linesAdded: 0,
    linesRemoved: 0,
    bashCommands: {},     // first token → count
    webDomains: {},       // hostname → count
    subagents: {},        // subagent_type → count
    ships: 0,             // shipped-command count (git commit/push, gh pr/issue/release create)
    shipKinds: {},        // ship kind → count
    cost: 0,              // estimated USD
    costByModel: {},      // pricing key → USD
    modelsUsed: {},       // raw model id → assistant turns
    byModel: {},          // pricing key → { turns, tokens, cost } (model split)
  };
}

// Sliding window for assistant message-id dedup (see parseChunkInto). Blocks
// of one message land on ADJACENT lines, so a small window catches every real
// split while staying cheap to persist in the scan cache.
const RECENT_IDS_MAX = 200;

// Record-level dedup (issue #57). Claude Code can re-append earlier history
// to a transcript (seen after /compact): exact copies of old lines, same
// uuid, message.id, usage and timestamp, thousands of lines later. The
// 200-id usage window above can't see copies that far back, and tool calls /
// ships / user messages on those lines had no dedup at all. A full parse
// therefore skips any record whose uuid it has already seen in the file.
// Split content-block lines of one message carry distinct uuids, so the
// usageDelta final-usage logic is untouched; lines with no uuid keep their
// old behaviour. Keyed with sessionId so a uuid reused across sessions in
// one file (shouldn't happen) can't suppress a different session's record.
function recordKey(r) {
  return r.uuid ? `${r.sessionId || ''}:${r.uuid}` : null;
}

// Persisting every uuid in the scan cache would add megabytes per large
// transcript, so the incremental append path only carries a window of the
// most recent record keys — the same size as the usage window. An appended
// record whose key is in that window is a proven re-append copy; one whose
// timestamp is far older than the last record already counted is the
// re-append signature for copies beyond the window. Either way the append
// is abandoned and the file is re-parsed from scratch, where the in-memory
// uuid set dedupes everything. The skew tolerance keeps ordinary
// out-of-order writes (records are already sorted within a chunk) from
// forcing that re-parse; a false positive costs one full re-parse of one
// file and still produces correct counts.
const RECENT_UUIDS_MAX = 200;
const REAPPEND_SKEW_MS = ACTIVE_GAP_CAP_MS;

// How much of this line's usage hasn't been counted yet for its message.id.
// Claude Code writes one line per content block of an assistant message, each
// repeating that message's usage. Input and cache counts repeat unchanged, but
// output_tokens is a running count while the message streams, so a later line
// can carry a larger value than the first (seen on Claude Code 2.1: counting
// only the first line under-counted output by ~8%). Each message.id is
// therefore counted once at its largest, final usage: the first line adds its
// whole usage, later lines only what grew. `recent` holds
// [id, input, output, cacheRead, cacheWrite] entries. Returns { first, delta }
// with delta in API usage shape, or null when nothing new is left to count.
function usageDelta(recent, msgId, u) {
  const cur = [u?.input_tokens || 0, u?.output_tokens || 0, u?.cache_read_input_tokens || 0, u?.cache_creation_input_tokens || 0];
  const shape = (v) => ({ input_tokens: v[0], output_tokens: v[1], cache_read_input_tokens: v[2], cache_creation_input_tokens: v[3] });
  if (!msgId) return { first: true, delta: shape(cur) };
  const hit = recent.find((e) => e[0] === msgId);
  if (!hit) {
    recent.push([msgId, ...cur]);
    if (recent.length > RECENT_IDS_MAX) recent.shift();
    return { first: true, delta: shape(cur) };
  }
  const grew = cur.map((v, i) => Math.max(0, v - hit[i + 1]));
  if (!grew.some(Boolean)) return null;
  for (let i = 0; i < 4; i++) hit[i + 1] = Math.max(hit[i + 1], cur[i]);
  return { first: false, delta: shape(grew) };
}

// Parse complete JSONL lines into `summary`, mutating it in place. `pstate`
// carries the cross-chunk bookkeeping that incremental (append-only) parsing
// needs to behave exactly like a full parse:
//   recentIds — recently counted assistant messages, [id, ...usage counted]
//               (see usageDelta). Claude Code splits one assistant message (a
//               single message.id) across several JSONL lines — one per
//               content block — repeating its `usage` on every line. Tokens
//               and cost count once per message.id at its final usage, turns
//               once per message.id, or a 3-block turn counts 3×. Content
//               blocks themselves are distinct per line, so those stay
//               counted per line.
//   lastRec   — the previous chunk's final timestamped record, so the
//               active-time gap across a chunk boundary still accrues.
//   seenUuids — record keys (see recordKey) already counted. On a full
//               parse this covers the whole file, so re-appended copies are
//               skipped wherever they land. On an append parse it is seeded
//               with the persisted recentUuids window and grows over the
//               appended chunk, which dedupes copies of records in the same
//               chunk; priorUuids keeps the seeded set apart so a copy of a
//               record counted by an EARLIER parse can be recognised.
//   recentUuids — the last RECENT_UUIDS_MAX record keys, persisted in
//               _parse to seed the next append parse.
//   appendBaseTs / reappend — append parses only: the newest timestamp
//               counted before this append, and the flag set when the
//               appended bytes look like re-appended history (see
//               REAPPEND_SKEW_MS). parseTranscript then discards the append
//               and re-parses the file from scratch.
function parseChunkInto(text, summary, pstate) {
  const fileSet = new Set(summary.files || []);
  // Records in their original order, retaining timestamps for per-day bucketing.
  const records = [];

  for (const line of iterLines(text)) {
    if (!line) continue;
    const r = safeJson(line);
    if (!r) continue;
    const key = recordKey(r);
    if (key) {
      if (pstate.seenUuids.has(key)) {
        // A copy of a record an earlier parse already counted means the
        // appended block is re-appended history, and copies beyond the
        // window may already have slipped through — abandon the append.
        // A copy of a record from this same chunk is simply skipped: the
        // original was counted moments ago and nothing else is tainted.
        if (pstate.priorUuids?.has(key)) { pstate.reappend = true; return; }
        continue;
      }
      pstate.seenUuids.add(key);
      pstate.recentUuids.push(key);
      if (pstate.recentUuids.length > RECENT_UUIDS_MAX) pstate.recentUuids.shift();
    }
    if (pstate.appendBaseTs) {
      const ts0 = parseTs(r.timestamp);
      if (ts0 && ts0 < pstate.appendBaseTs - REAPPEND_SKEW_MS) {
        pstate.reappend = true;
        return;
      }
    }
    if (r.sessionId && !summary.sessionId) summary.sessionId = r.sessionId;
    if (r.cwd && !summary.cwd) {
      summary.cwd = r.cwd;
      summary.project = cleanProjectName(basename(r.cwd));
    }
    const ts = parseTs(r.timestamp);
    const rec = ts ? bucketKeys(ts) : null; // { ts, day, week, hour }
    const dayBucket  = rec ? (summary.byDay[rec.day]   ||= blankDay()) : null;
    const weekBucket = rec ? (summary.byWeek[rec.week] ||= blankDay()) : null;
    const hourBucket = rec ? (summary.byHour[rec.hour] ||= blankDay()) : null;
    const allBuckets = rec ? [dayBucket, weekBucket, hourBucket] : [];
    // First/last activity within each bucket — blankDay declares these and
    // mergeDay merges them, but nothing assigned them, so "started 09:14"-style
    // labels never rendered.
    if (ts) {
      for (const bucket of allBuckets) {
        if (!bucket.firstTs || ts < bucket.firstTs) bucket.firstTs = ts;
        if (!bucket.lastTs || ts > bucket.lastTs) bucket.lastTs = ts;
      }
    }

    if (r.type === 'assistant') {
      const turnModel = r.message?.model || summary.model;
      // Count the turn once per message.id and its usage once, at the
      // message's final values (see usageDelta). No id (rare/legacy) → count
      // every line.
      const counted = usageDelta(pstate.recentIds, r.message?.id, r.message?.usage);
      const firstSeen = !!counted?.first;
      const u = r.message?.usage ? counted?.delta : null;
      // Per-model split bucket, keyed by the model's own version (not its
      // pricing row) so a release newer than the price table keeps its name.
      const mkey = turnModel ? modelKeyFor(turnModel) : null;
      const mb = mkey ? (summary.byModel[mkey] ||= { turns: 0, tokens: 0, cost: 0 }) : null;
      // Per-day model split (day granularity only — week/hour stay lean).
      // Powers model-mix-over-time; the all-time byModel can't trend.
      const dm = (firstSeen || u) && mkey && dayBucket
        ? ((dayBucket.byModel ||= {})[mkey] ||= { turns: 0, tokens: 0, cost: 0 })
        : null;
      if (u) {
        summary.inputTokens += u.input_tokens || 0;
        summary.outputTokens += u.output_tokens || 0;
        summary.cacheReadTokens += u.cache_read_input_tokens || 0;
        summary.cacheWriteTokens += u.cache_creation_input_tokens || 0;
        for (const bucket of allBuckets) {
          bucket.inputTokens += u.input_tokens || 0;
          bucket.outputTokens += u.output_tokens || 0;
          bucket.cacheReadTokens += u.cache_read_input_tokens || 0;
          bucket.cacheWriteTokens += u.cache_creation_input_tokens || 0;
        }
        const turnTokens = (u.input_tokens || 0) + (u.output_tokens || 0)
                         + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        if (mb) mb.tokens += turnTokens;
        if (dm) dm.tokens += turnTokens;
        // Per-turn cost — uses this turn's model id, not the session's first-seen one.
        const turnCost = costFor({ model: turnModel, usage: u });
        if (turnCost > 0) {
          summary.cost += turnCost;
          // When the turn has no model id, mkey is null but costFor charged it
          // at sonnet rates (pricing's default) — bucket it under 'sonnet', not
          // a literal "null" key that renders as a "null" bar on the dashboard.
          const ck = mkey || 'sonnet';
          summary.costByModel[ck] = (summary.costByModel[ck] || 0) + turnCost;
          if (mb) mb.cost += turnCost;
          if (dayBucket) {
            ((dayBucket.byModel ||= {})[ck] ||= { turns: 0, tokens: 0, cost: 0 }).cost += turnCost;
          }
          for (const bucket of allBuckets) bucket.cost += turnCost;
        }
      }
      if (turnModel) {
        if (!summary.model) summary.model = turnModel;
        if (firstSeen) {
          summary.modelsUsed[turnModel] = (summary.modelsUsed[turnModel] || 0) + 1;
          if (mb) mb.turns += 1;
          if (dm) dm.turns += 1;
        }
      }
      const blocks = r.message?.content || [];
      for (const b of blocks) {
        if (b.type === 'tool_use') {
          summary.toolCalls += 1;
          summary.toolBreakdown[b.name] = (summary.toolBreakdown[b.name] || 0) + 1;
          for (const bucket of allBuckets) bucket.toolCalls += 1;
          const input = b.input || {};
          const f = collectFilePath(input);
          if (f) {
            fileSet.add(f);
            if (EDITING_TOOLS.has(b.name)) {
              summary.fileEdits[f] = (summary.fileEdits[f] || 0) + 1;
              if (ts && ts > (summary.fileEditTs[f] || 0)) summary.fileEditTs[f] = ts;
            }
          }
          // Code churn — lines added/removed. For Edit, we count
          // new_string / old_string lines once; `replace_all` would technically
          // multiply by the number of occurrences in the target file, but we
          // can't see file contents here, so we under-count those uniformly.
          if (b.name === 'Edit') {
            const adds = countLines(input.new_string);
            const rems = countLines(input.old_string);
            summary.linesAdded += adds;
            summary.linesRemoved += rems;
            for (const bucket of allBuckets) {
              bucket.linesAdded += adds;
              bucket.linesRemoved += rems;
            }
          } else if (b.name === 'MultiEdit') {
            // One MultiEdit carries N independent edits; sum their churn the
            // same way Edit does. (File-edit count above already credited it
            // once, the right granularity for hotspots.)
            for (const e of (Array.isArray(input.edits) ? input.edits : [])) {
              const adds = countLines(e.new_string);
              const rems = countLines(e.old_string);
              summary.linesAdded += adds;
              summary.linesRemoved += rems;
              for (const bucket of allBuckets) {
                bucket.linesAdded += adds;
                bucket.linesRemoved += rems;
              }
            }
          } else if (b.name === 'Write') {
            const adds = countLines(input.content);
            summary.linesAdded += adds;
            for (const bucket of allBuckets) bucket.linesAdded += adds;
          } else if (b.name === 'NotebookEdit') {
            const adds = countLines(input.new_source);
            summary.linesAdded += adds;
            for (const bucket of allBuckets) bucket.linesAdded += adds;
          } else if (b.name === 'Bash') {
            const cmd = firstShellToken(input.command);
            if (cmd) summary.bashCommands[cmd] = (summary.bashCommands[cmd] || 0) + 1;
            const shipKind = classifyShip(input.command);
            if (shipKind) {
              summary.ships = (summary.ships || 0) + 1;
              summary.shipKinds[shipKind] = (summary.shipKinds[shipKind] || 0) + 1;
              for (const bucket of allBuckets) bucket.ships = (bucket.ships || 0) + 1;
              if (dayBucket) (dayBucket.shipKinds ||= {})[shipKind] = (dayBucket.shipKinds[shipKind] || 0) + 1;
            }
          } else if (b.name === 'WebFetch' || b.name === 'WebSearch') {
            const host = b.name === 'WebFetch' ? domainOf(input.url) : '';
            if (host) summary.webDomains[host] = (summary.webDomains[host] || 0) + 1;
          } else if (b.name === 'Agent' || b.name === 'Task') {
            const kind = input.subagent_type || 'general-purpose';
            summary.subagents[kind] = (summary.subagents[kind] || 0) + 1;
          }
        }
      }
    } else if (isRealUserMessage(r)) {
      summary.userMessages += 1;
      for (const bucket of allBuckets) bucket.userMessages += 1;
    }
    if (rec) records.push(rec);
  }

  summary.files = Array.from(fileSet);
  if (records.length) {
    records.sort((a, b) => a.ts - b.ts);
    if (!summary.firstTs || records[0].ts < summary.firstTs) summary.firstTs = records[0].ts;
    const chunkLast = records[records.length - 1].ts;
    if (!summary.lastTs || chunkLast > summary.lastTs) summary.lastTs = chunkLast;
    // Charge each gap's active time to the day/week/hour of the earlier
    // record. The first record's "earlier" is the previous chunk's last.
    let prev = pstate.lastRec;
    for (const rec of records) {
      if (prev) {
        const gap = rec.ts - prev.ts;
        if (gap > 0 && gap < ACTIVE_GAP_CAP_MS) {
          summary.activeMs += gap;
          if (prev.day)  (summary.byDay[prev.day]   ||= blankDay()).activeMs += gap;
          if (prev.week) (summary.byWeek[prev.week] ||= blankDay()).activeMs += gap;
          if (prev.hour !== null && prev.hour !== undefined) {
            (summary.byHour[prev.hour] ||= blankDay()).activeMs += gap;
          }
        }
      }
      prev = rec;
    }
    pstate.lastRec = prev;
  }
}

// Parse a single transcript JSONL into a per-file summary.
//
// With a prior cache entry (`prev`), parses only the bytes appended since the
// last scan — transcripts are append-only, and an active session's multi-MB
// file otherwise gets fully re-read every rescan tick. The entry carries
// `_offset` (bytes consumed through the last complete line) and `_parse`
// (the cross-chunk bookkeeping for parseChunkInto); anything that breaks the
// append assumption (file shrank, entry predates these fields, `_offset`
// null) falls back to a from-scratch parse. So does an append that turns out
// to be re-appended history (issue #57, see recordKey).
const TRANSCRIPT_CHUNK_BYTES = 1024 * 1024;

export function parseTranscript(filePath, prev = null, { chunkBytes = TRANSCRIPT_CHUNK_BYTES } = {}) {
  const st = statSync(filePath);
  // Append only if this is the SAME file that grew: the current size must be
  // >= the size at the last parse (mirrors readSessionTokens). The old check,
  // `st.size >= prev._offset`, was too weak — a rewrite to a size between the
  // consumed offset and the prior file size would wrongly append onto stale
  // counts (the leading bytes are now different content), silently corrupting
  // lifetime stats. A cache entry predating _size has no size to compare, so it
  // falls back to a full re-parse (which then stamps _size going forward).
  const canAppend = !!(prev && prev._parse && typeof prev._offset === 'number'
    && typeof prev._size === 'number' && st.size >= prev._size);
  const summary = canAppend ? structuredClone(prev) : blankTranscriptSummary();
  const priorUuids = canAppend ? new Set(prev._parse.recentUuids || []) : null;
  const pstate = canAppend
    ? { recentIds: (prev._parse.recentIds || []).map((e) => e.slice()),
        lastRec: prev._parse.lastRec || null,
        seenUuids: new Set(priorUuids), priorUuids,
        recentUuids: [...priorUuids],
        appendBaseTs: prev._parse.lastRec?.ts || prev.lastTs || null,
        reappend: false }
    : { recentIds: [], lastRec: null, seenUuids: new Set(), priorUuids: null,
        recentUuids: [], appendBaseTs: null, reappend: false };
  const startOffset = canAppend ? prev._offset : 0;

  // Read in fixed chunks rather than the whole file at once: a cold scan walks
  // every transcript (some are 25MB+), and one full-size Buffer + string per
  // file pushed the daemon's RSS past 250MB — memory the allocator then kept.
  // Lines are cut at the last \n BYTE of each chunk; \n is single-byte ASCII
  // and never occurs inside a multi-byte UTF-8 sequence, so no character is
  // ever split. A line longer than a chunk just carries over until it ends.
  let offset = startOffset; // bytes consumed through the last complete line
  let carry = Buffer.alloc(0);
  if (st.size > startOffset) {
    let fd;
    try {
      fd = openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(Math.min(chunkBytes, st.size - startOffset));
      let pos = startOffset;
      while (pos < st.size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
        if (n <= 0) break;
        pos += n;
        const data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
        const nl = data.lastIndexOf(0x0a);
        if (nl !== -1) {
          parseChunkInto(data.toString('utf8', 0, nl + 1), summary, pstate);
          offset += nl + 1;
          // Re-appended history spotted: the counts so far are tainted by
          // any beyond-window copies, so stop reading and let the caller
          // below redo this as a full parse.
          if (pstate.reappend) break;
        }
        carry = Buffer.from(data.subarray(nl + 1)); // copy: `buf` is reused next read
      }
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
    }
  }
  const remainder = carry.toString('utf8');
  if (!pstate.reappend && remainder.trim()) {
    if (safeJson(remainder) !== null) {
      // A complete final line that just isn't newline-terminated (fully
      // written file). Count it, but mark the entry non-appendable — if more
      // bytes ever land we can't tell whether they extend this line.
      parseChunkInto(remainder, summary, pstate);
      offset = null;
    }
    // else: a partial line mid-write — leave it for the next (append) read.
  }
  // Append parse spotted re-appended history: discard it and re-parse from
  // scratch, where the in-memory uuid set dedupes every copy (issue #57).
  // Only an append parse can set this — a full parse has no priorUuids and
  // no appendBaseTs — so the retry cannot recurse further.
  if (pstate.reappend) return parseTranscript(filePath, null, { chunkBytes });
  summary._offset = offset;
  summary._size = st.size; // file size at this parse — guards the append fast-path above
  summary._parse = { recentIds: pstate.recentIds, lastRec: pstate.lastRec, recentUuids: pstate.recentUuids };
  return summary;
}

function listTranscripts(projectsDir) {
  if (!existsSync(projectsDir)) return [];
  const results = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) results.push(full);
    }
  };
  walk(projectsDir);
  return results;
}

// Walk multiple project roots in one pass. Used by scan() for its
// projectsDirs / extraDirs options — the latter is how `claude-rpc backfill
// <path>` adds an ad-hoc import root. Deduplicates by absolute path so
// overlapping roots don't double-count.
function listAllTranscripts(dirs) {
  const all = new Set();
  for (const d of dirs) {
    for (const fp of listTranscripts(d)) all.add(fp);
  }
  return Array.from(all);
}

function isSubagentPath(p) {
  return /[\\/]subagents[\\/]/.test(p);
}

// The daemon runs for weeks; these per-transcript caches would otherwise grow
// one entry per file ever observed. LRU with a generous cap — the hot set is
// the handful of live sessions, so an eviction just costs one re-read.
const CACHE_MAX_ENTRIES = 512;
function lruTouch(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_MAX_ENTRIES) map.delete(map.keys().next().value);
}

// Pull the real cwd from the head of a transcript so live sessions can show
// "my-app" instead of the slugified directory name.
const cwdCache = new Map(); // path → { mtime, cwd }
function readTranscriptCwd(path, mtimeMs) {
  const cached = cwdCache.get(path);
  if (cached && cached.mtime === mtimeMs) {
    lruTouch(cwdCache, path, cached);
    return cached.cwd;
  }
  let cwd = null;
  try {
    let seen = 0;
    for (const line of iterLines(readHead(path))) {
      if (++seen > 25) break;
      if (!line) continue;
      const r = safeJson(line);
      if (r?.cwd) { cwd = r.cwd; break; }
    }
  } catch { /* transcript head unreadable — cwd stays null, project name falls back to slug */ }
  lruTouch(cwdCache, path, { mtime: mtimeMs, cwd });
  return cwd;
}

// Per-transcript token cache. Reading a multi-MB .jsonl on every push tick
// (4s) would be wasteful, so we only re-parse when the file's mtime has
// advanced since the last read.
const sessionTokenCache = new Map();  // path → { mtime, size, offset, tokens, seenIds, model, recentUuids, lastTs }

// Accumulate assistant-usage tokens from a chunk of complete JSONL lines.
// Claude Code repeats a message's `usage` on every content-block line of that
// assistant message, so count each message.id once at its final usage
// (`seenIds`, the same usageDelta window parseChunkInto uses) — otherwise the
// live count drifts away from the lifetime aggregate. Lines with no id
// (rare/legacy) are counted every time, matching the full scanner. Also
// captures the newest turn's model so a mid-session /model switch is visible.
// Record-level uuid dedup mirrors parseChunkInto (issue #57): meta carries
// the seen/prior/recent uuid bookkeeping and the append base timestamp, and
// meta.reappend tells readSessionTokens to discard an append read that
// turned out to be re-appended history and re-read the file from scratch.
function sumUsageLines(text, tokens, seenIds, meta) {
  for (const line of iterLines(text)) {
    if (!line) continue;
    const r = safeJson(line);
    if (!r || r.type !== 'assistant') continue;
    if (meta) {
      const key = recordKey(r);
      if (key) {
        if (meta.seenUuids.has(key)) {
          if (meta.priorUuids?.has(key)) { meta.reappend = true; return; }
          continue;
        }
        meta.seenUuids.add(key);
        meta.recentUuids.push(key);
        if (meta.recentUuids.length > RECENT_UUIDS_MAX) meta.recentUuids.shift();
      }
      const ts = parseTs(r.timestamp);
      if (ts) {
        if (meta.appendBaseTs && ts < meta.appendBaseTs - REAPPEND_SKEW_MS) {
          meta.reappend = true;
          return;
        }
        if (!meta.lastTs || ts > meta.lastTs) meta.lastTs = ts;
      }
      // "<synthetic>" marks lines Claude Code writes itself (API errors): no model ran.
      if (r.message?.model && r.message.model !== '<synthetic>') meta.model = r.message.model;
    }
    if (!r.message?.usage) continue;
    const counted = usageDelta(seenIds || [], r.message?.id, r.message.usage);
    if (!counted) continue;
    const u = counted.delta;
    tokens.input      += u.input_tokens || 0;
    tokens.output     += u.output_tokens || 0;
    tokens.cacheRead  += u.cache_read_input_tokens || 0;
    tokens.cacheWrite += u.cache_creation_input_tokens || 0;
  }
}

// Sum input/output/cache tokens from a single transcript JSONL.
//
// We need this because Claude Code's hook payloads don't carry usage data —
// tokens are an assistant-message field, not a tool-call field, so PostToolUse
// hooks fire with no `usage` block to capture. The live transcript is the
// only source of truth for the current session's running token count.
//
// Returns null when the file can't be read; { input, output, cacheRead,
// cacheWrite } otherwise. Cached by mtime — repeat calls with no file
// activity are O(1).
export function readSessionTokens(path) {
  let st;
  try { st = statSync(path); } catch { return null; }
  const cached = sessionTokenCache.get(path);
  if (cached && cached.mtime === st.mtimeMs) {
    lruTouch(sessionTokenCache, path, cached);
    return cached.tokens;
  }

  // Transcripts are append-only JSONL. If the file only grew since the last
  // read, parse just the appended tail from the cached byte offset instead of
  // re-reading the whole (growing) file on every 4s daemon tick. Anything else
  // (shrunk/truncated/rewritten) falls back to a full re-read.
  const canAppend = cached && st.size >= cached.size && cached.offset <= st.size;
  const tokens = canAppend
    ? { ...cached.tokens }
    : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const seenIds = canAppend ? (cached.seenIds || []) : [];
  const priorUuids = canAppend ? new Set(cached.recentUuids || []) : null;
  const meta = {
    model: canAppend ? cached.model : null,
    seenUuids: new Set(priorUuids || []),
    priorUuids,
    recentUuids: [...(priorUuids || [])],
    appendBaseTs: canAppend ? (cached.lastTs || null) : null,
    lastTs: canAppend ? (cached.lastTs || null) : null,
    reappend: false,
  };
  const startOffset = canAppend ? cached.offset : 0;
  let newOffset = startOffset;

  let fd;
  try {
    fd = openSync(path, 'r');
    const len = st.size - startOffset;
    if (len > 0) {
      const buf = Buffer.allocUnsafe(len);
      const n = readSync(fd, buf, 0, len, startOffset);
      const text = buf.toString('utf8', 0, n);
      // Only consume through the last newline; a trailing partial line is left
      // for a later read (offset stays before it). \n is single-byte ASCII so
      // the boundary is exact even with multi-byte content in the lines.
      const lastNl = text.lastIndexOf('\n');
      if (lastNl !== -1) {
        const complete = text.slice(0, lastNl + 1);
        newOffset = startOffset + Buffer.byteLength(complete, 'utf8');
        sumUsageLines(complete, tokens, seenIds, meta);
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }

  // Append read spotted re-appended history (issue #57): drop the cache
  // entry and re-read from scratch, where the uuid set dedupes every copy.
  // The retry is a full read, which cannot set the flag again.
  if (meta.reappend) {
    sessionTokenCache.delete(path);
    return readSessionTokens(path);
  }
  lruTouch(sessionTokenCache, path, { mtime: st.mtimeMs, size: st.size, offset: newOffset, tokens, seenIds, model: meta.model, recentUuids: meta.recentUuids, lastTs: meta.lastTs });
  return tokens;
}

// Latest assistant-turn model seen in a transcript — the live answer to "which
// model is this session on NOW". SessionStart is the only hook that carries a
// model, so a mid-session /model switch never reaches the state file; the
// transcript is the only source of truth. Piggybacks on readSessionTokens'
// cache entry (same parse, same mtime discipline) — call it AFTER
// readSessionTokens for O(1); standalone calls populate the cache themselves.
export function readSessionModel(path) {
  const cached = sessionTokenCache.get(path);
  let mtime;
  try { mtime = statSync(path).mtimeMs; } catch { return null; }
  if (!cached || cached.mtime !== mtime) {
    if (readSessionTokens(path) === null) return null;
  }
  return sessionTokenCache.get(path)?.model || null;
}

// The transcript of one session, by id, wherever it lives under the scanned
// roots (null when there is none). Files are named <sessionId>.jsonl.
export function findTranscript(sessionId, { projectsDirs } = {}) {
  if (!/^[\w-]+$/.test(sessionId || '')) return null; // it becomes a path segment
  for (const root of projectsDirs || [CLAUDE_PROJECTS, ...discoverAltProjectDirs()]) {
    let projects;
    try { projects = readdirSync(root); } catch { continue; }
    for (const proj of projects) {
      const full = join(root, proj, `${sessionId}.jsonl`);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

// Detect live sessions by transcript mtime. Returns array of { path, project, cwd, mtime, ageSec }.
// A session is "live" if its .jsonl was modified within thresholdMs.
// Roots default to the same set scan() uses — the canonical ~/.claude/projects
// plus any discovered alt locations — so live presence, concurrent-session
// detection, the web API, doctor and the TUI don't go silent on XDG-strict /
// AppData / Library-relocated installs. Legacy single-root `projectsDir` and
// explicit multi-root `projectsDirs` are both still accepted.
export function findLiveSessions({ projectsDir, projectsDirs, thresholdMs = 90_000 } = {}) {
  const dirs = projectsDirs && projectsDirs.length ? projectsDirs
    : projectsDir ? [projectsDir]
    : [CLAUDE_PROJECTS, ...discoverAltProjectDirs()];
  const now = Date.now();
  const live = [];
  for (const root of dirs) {
    if (!existsSync(root)) continue;
    let projects;
    try { projects = readdirSync(root); } catch { continue; }
    for (const proj of projects) {
      const projPath = join(root, proj);
      let entries;
      try { entries = readdirSync(projPath, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        // Only top-level transcripts count as sessions, not subagent files.
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
        const full = join(projPath, e.name);
        let st;
        try { st = statSync(full); } catch { continue; }
        const age = now - st.mtimeMs;
        if (age <= thresholdMs) {
          const cwd = readTranscriptCwd(full, st.mtimeMs);
          const project = cleanProjectName(cwd ? basename(cwd) : proj);
          live.push({ path: full, project, cwd: cwd || '', mtime: st.mtimeMs, ageSec: Math.round(age / 1000) });
        }
      }
    }
  }
  live.sort((a, b) => b.mtime - a.mtime);
  return live;
}

function readCache() {
  ensureDataDir();
  if (!existsSync(SCAN_CACHE_PATH)) return { _v: CACHE_VERSION, files: {} };
  try {
    const raw = JSON.parse(readFileSync(SCAN_CACHE_PATH, 'utf8'));
    if (!raw || typeof raw.files !== 'object') return { _v: CACHE_VERSION, files: {} };
    if (raw._v === CACHE_VERSION) return raw;
    // A version bump re-parses everything still on disk, but `_gone` entries
    // (transcripts Claude Code already pruned) can't be re-parsed — carry them
    // over or the bump erases that history for good.
    const files = {};
    for (const [k, v] of Object.entries(raw.files || {})) if (v && v._gone) files[k] = v;
    return { _v: CACHE_VERSION, files };
  } catch { return { _v: CACHE_VERSION, files: {} }; }
}

function writeCache(cache) {
  ensureDataDir();
  cache._v = CACHE_VERSION;
  // Pid-suffixed like state.js: the daemon's background rescan and a user-run
  // `claude-rpc scan` can overlap, and a shared tmp name lets one writer's
  // rename land a half-written file (or ENOENT the other's rename).
  const tmp = `${SCAN_CACHE_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cache));
  renameSyncRetry(tmp, SCAN_CACHE_PATH);
}

// Per-day notification counts come from a hook-side append log, since
// transcripts don't carry Notification events reliably.
function readEventsByDay() {
  const out = { notifications: {}, compactions: {} };
  // The hook rotates events.jsonl to `.1` at 5MB; read both (oldest first) so a
  // rotation doesn't silently drop a day's counts. PreCompact events have been
  // appended since the hook first shipped them — counting them here finally
  // surfaces how hard sessions push context.
  for (const path of [EVENTS_LOG_PATH + '.1', EVENTS_LOG_PATH]) {
    if (!existsSync(path)) continue;
    try {
      const raw = readFileSync(path, 'utf8');
      for (const line of raw.split('\n')) {
        if (!line) continue;
        const e = safeJson(line);
        if (!e || !e.ts) continue;
        const bucket = e.type === 'notification' ? out.notifications
          : e.type === 'precompact' ? out.compactions
          : null;
        if (!bucket) continue;
        const k = dayKey(e.ts);
        bucket[k] = (bucket[k] || 0) + 1;
      }
    } catch { /* a rotation file unreadable/truncated — count what we can */ }
  }
  return out;
}

function writeAggregate(agg) {
  ensureDataDir();
  const tmp = `${AGGREGATE_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(agg, null, 2));
  renameSyncRetry(tmp, AGGREGATE_PATH);
}

export function readAggregate() {
  if (!existsSync(AGGREGATE_PATH)) return null;
  try { return JSON.parse(readFileSync(AGGREGATE_PATH, 'utf8')); }
  catch { return null; }
}

export { dayKey, dayKeyAt, weekKey, hourKey };

// Work a transcript did for its project. Subagents count here just as they do
// in the lifetime totals; sessions, prompts and active time belong to the
// top-level session only and are added by the caller.
function addProjectWork(agg, project, s) {
  const p = agg.projects[project] ||= {
    sessions: 0, activeMs: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    userMessages: 0, toolCalls: 0, linesAdded: 0, linesRemoved: 0, cost: 0,
  };
  p.inputTokens += s.inputTokens || 0;
  p.outputTokens += s.outputTokens || 0;
  p.cacheReadTokens += s.cacheReadTokens || 0;
  p.cacheWriteTokens += s.cacheWriteTokens || 0;
  p.toolCalls += s.toolCalls || 0;
  p.linesAdded += s.linesAdded || 0;
  p.linesRemoved += s.linesRemoved || 0;
  p.cost += s.cost || 0;
  return p;
}

// What each recent session's subagents used, by the session's id: the live
// session count adds this to the session's own turns (live-session.js). Only
// recent ones, so a year of history doesn't grow the aggregate.
const SUBAGENT_TOKENS_MAX_AGE_MS = 7 * 86_400_000;
function addSubagentTokens(agg, s, now) {
  if (!s.sessionId || !(s.lastTs > now - SUBAGENT_TOKENS_MAX_AGE_MS)) return;
  const t = agg.subagentTokens[s.sessionId] ||= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  t.input += s.inputTokens || 0;
  t.output += s.outputTokens || 0;
  t.cacheRead += s.cacheReadTokens || 0;
  t.cacheWrite += s.cacheWriteTokens || 0;
}

// Per-day project attribution. Presence in the map means "touched that day",
// even if activeMs rounded to 0.
function addProjectDay(target, project, day) {
  const p = (target.projects ||= {})[project] ||= { activeMs: 0, tokens: 0 };
  p.tokens += (day.inputTokens || 0) + (day.outputTokens || 0) + (day.cacheReadTokens || 0) + (day.cacheWriteTokens || 0);
  return p;
}

export function aggregateFrom(cache) {
  const agg = {
    sessions: 0,
    subagentRuns: 0,
    subagentActiveMs: 0,
    // Session-length distribution (ACTIVE time, top-level sessions only —
    // subagents overlap their parent). Wall clock was tried first and lies:
    // a transcript left open across a week reads as a 170h "session".
    // activeMs already excludes ≥5-min gaps, so it measures the sitting, not
    // the tab. Histogram, not raw durations, to keep aggregate.json lean.
    sessionLengths: {
      count: 0, totalMs: 0, longestMs: 0,
      buckets: { lt15m: 0, m15to30: 0, m30to60: 0, h1to2: 0, h2to4: 0, gt4h: 0 },
    },
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    userMessages: 0,
    toolCalls: 0,
    toolBreakdown: {},
    projects: {},
    activeMs: 0,
    wallMs: 0,
    uniqueFiles: 0,
    firstTs: null,
    lastTs: null,
    byDay: {},
    byWeek: {},
    byHour: {},
    byWeekday: {},
    fileEdits: {},
    fileEditTs: {},
    streak: 0,
    longestStreak: 0,
    daysSinceFirst: 0,
    bestDay: null,
    peakHour: null,
    topEditedFiles: [],
    // Phase 1 enrichments
    linesAdded: 0,
    linesRemoved: 0,
    linesNet: 0,
    ships: 0,
    shipKinds: {},
    bashCommands: {},
    webDomains: {},
    subagents: {},
    subagentTokens: {},
    languages: {},
    mcpToolCalls: 0,
    builtinToolCalls: 0,
    estimatedCost: 0,
    costByModel: {},
    modelsUsed: {},
    byModel: {},
    modelSplit: [],
    notifications: 0,
    generatedAt: Date.now(),
    _v: CACHE_VERSION,
  };
  const fileSet = new Set();
  // A subagent's work belongs to the project of the session that started it (its
  // transcript carries that session's id); its own cwd can be a throwaway worktree.
  const projectOfSession = new Map();
  for (const [path, s] of Object.entries(cache.files)) {
    if (s?.sessionId && s.project && !(s.isSubagent ?? isSubagentPath(path))) projectOfSession.set(s.sessionId, s.project);
  }
  for (const [path, summary] of Object.entries(cache.files)) {
    if (!summary) continue;
    const isSub = summary.isSubagent ?? isSubagentPath(path);
    // Tokens and tools always count.
    agg.inputTokens += summary.inputTokens || 0;
    agg.outputTokens += summary.outputTokens || 0;
    agg.cacheReadTokens += summary.cacheReadTokens || 0;
    agg.cacheWriteTokens += summary.cacheWriteTokens || 0;
    agg.toolCalls += summary.toolCalls || 0;
    for (const [name, count] of Object.entries(summary.toolBreakdown || {})) {
      agg.toolBreakdown[name] = (agg.toolBreakdown[name] || 0) + count;
    }
    for (const f of summary.files || []) fileSet.add(f);
    // Lines/cost from this transcript roll up regardless of subagent vs top-level
    // — they represent real work done by Claude.
    agg.linesAdded += summary.linesAdded || 0;
    agg.linesRemoved += summary.linesRemoved || 0;
    agg.ships += summary.ships || 0;
    for (const [k, n] of Object.entries(summary.shipKinds || {})) {
      agg.shipKinds[k] = (agg.shipKinds[k] || 0) + n;
    }
    agg.estimatedCost += summary.cost || 0;
    for (const [m, v] of Object.entries(summary.costByModel || {})) {
      agg.costByModel[m] = (agg.costByModel[m] || 0) + v;
    }
    for (const [m, v] of Object.entries(summary.modelsUsed || {})) {
      agg.modelsUsed[m] = (agg.modelsUsed[m] || 0) + v;
    }
    for (const [m, v] of Object.entries(summary.byModel || {})) {
      const t = agg.byModel[m] ||= { turns: 0, tokens: 0, cost: 0 };
      t.turns += v.turns || 0;
      t.tokens += v.tokens || 0;
      t.cost += v.cost || 0;
    }
    for (const [f, t] of Object.entries(summary.fileEditTs || {})) {
      if (t > (agg.fileEditTs[f] || 0)) agg.fileEditTs[f] = t;
    }
    for (const [c, n] of Object.entries(summary.bashCommands || {})) {
      agg.bashCommands[c] = (agg.bashCommands[c] || 0) + n;
    }
    for (const [d, n] of Object.entries(summary.webDomains || {})) {
      agg.webDomains[d] = (agg.webDomains[d] || 0) + n;
    }
    for (const [k, n] of Object.entries(summary.subagents || {})) {
      agg.subagents[k] = (agg.subagents[k] || 0) + n;
    }
    if (isSub) {
      agg.subagentRuns += 1;
      // Subagent active time is tracked separately and deliberately NOT folded
      // into agg.activeMs. A subagent's wall-time overlaps its parent session
      // (and parallel subagents overlap each other), and gaps >=5min are already
      // excluded from the parent's activeMs (see ACTIVE_GAP_CAP_MS) — so summing
      // the scalar would double-count short subagents. agg.activeMs stays an
      // interactive-session measure; subagentActiveMs exposes delegated work as
      // its own honest number. A single unified figure would need interval-union
      // across parent+subagents, not scalar sums.
      agg.subagentActiveMs += summary.activeMs || 0;
      // Subagents still contribute tokens/tools/lines/cost to per-day/week/hour buckets.
      const mergeSubBuckets = (srcMap, destMap) => {
        for (const [k, src] of Object.entries(srcMap || {})) {
          const target = destMap[k] ||= blankDay();
          target.inputTokens += src.inputTokens || 0;
          target.outputTokens += src.outputTokens || 0;
          target.cacheReadTokens += src.cacheReadTokens || 0;
          target.cacheWriteTokens += src.cacheWriteTokens || 0;
          target.toolCalls += src.toolCalls || 0;
          target.linesAdded += src.linesAdded || 0;
          target.linesRemoved += src.linesRemoved || 0;
          target.cost += src.cost || 0;
          target.ships += src.ships || 0;
          for (const [kind, n] of Object.entries(src.shipKinds || {})) {
            (target.shipKinds ||= {})[kind] = (target.shipKinds[kind] || 0) + n;
          }
          for (const [m, v] of Object.entries(src.byModel || {})) {
            const t = ((target.byModel ||= {})[m] ||= { turns: 0, tokens: 0, cost: 0 });
            t.turns += v.turns || 0;
            t.tokens += v.tokens || 0;
            t.cost += v.cost || 0;
          }
        }
      };
      mergeSubBuckets(summary.byDay, agg.byDay);
      mergeSubBuckets(summary.byWeek, agg.byWeek);
      mergeSubBuckets(summary.byHour, agg.byHour);
      addSubagentTokens(agg, summary, agg.generatedAt);
      const project = projectOfSession.get(summary.sessionId);
      if (project) {
        addProjectWork(agg, project, summary);
        for (const [k, day] of Object.entries(summary.byDay || {})) addProjectDay(agg.byDay[k], project, day);
      }
      // Subagent file edits also count toward hotspots.
      for (const [f, n] of Object.entries(summary.fileEdits || {})) {
        agg.fileEdits[f] = (agg.fileEdits[f] || 0) + n;
      }
    } else {
      // Top-level sessions only — these are the real "chats".
      agg.sessions += 1;
      agg.userMessages += summary.userMessages || 0;
      agg.activeMs += summary.activeMs || 0;
      if (summary.firstTs && summary.lastTs) agg.wallMs += summary.lastTs - summary.firstTs;
      const durMs = summary.activeMs || 0;
      if (durMs > 0) {
        const sl = agg.sessionLengths;
        sl.count += 1;
        sl.totalMs += durMs;
        if (durMs > sl.longestMs) sl.longestMs = durMs;
        const mins = durMs / 60_000;
        const bucket = mins < 15 ? 'lt15m' : mins < 30 ? 'm15to30' : mins < 60 ? 'm30to60'
          : mins < 120 ? 'h1to2' : mins < 240 ? 'h2to4' : 'gt4h';
        sl.buckets[bucket] += 1;
      }
      if (summary.project) {
        const p = addProjectWork(agg, summary.project, summary);
        p.sessions += 1;
        p.activeMs += summary.activeMs || 0;
        p.userMessages += summary.userMessages || 0;
      }
      if (summary.firstTs) agg.firstTs = agg.firstTs ? Math.min(agg.firstTs, summary.firstTs) : summary.firstTs;
      if (summary.lastTs) agg.lastTs = agg.lastTs ? Math.max(agg.lastTs, summary.lastTs) : summary.lastTs;
      // Full per-day/week/hour merge for top-level sessions.
      for (const [k, day] of Object.entries(summary.byDay || {})) {
        const target = agg.byDay[k] ||= blankDay();
        mergeDay(target, day);
        if (summary.project) addProjectDay(target, summary.project, day).activeMs += day.activeMs || 0;
      }
      for (const [k, w] of Object.entries(summary.byWeek || {})) {
        mergeDay(agg.byWeek[k] ||= blankDay(), w);
      }
      for (const [k, h] of Object.entries(summary.byHour || {})) {
        mergeDay(agg.byHour[k] ||= blankDay(), h);
      }
      // Bump session count on the day, week, and hour where the session started.
      if (summary.firstTs) {
        (agg.byDay[dayKey(summary.firstTs)]   ||= blankDay()).sessions += 1;
        (agg.byWeek[weekKey(summary.firstTs)] ||= blankDay()).sessions += 1;
        (agg.byHour[hourKey(summary.firstTs)] ||= blankDay()).sessions += 1;
      }
      // File hotspots — top-level sessions.
      for (const [f, n] of Object.entries(summary.fileEdits || {})) {
        agg.fileEdits[f] = (agg.fileEdits[f] || 0) + n;
      }
    }
  }
  agg.uniqueFiles = fileSet.size;

  // Derived: streak (consecutive days with activity ending today or yesterday),
  // longest streak, days since first, best day.
  const days = Object.keys(agg.byDay).sort();
  if (days.length) {
    // Best day by activeMs.
    let best = null;
    for (const k of days) {
      const d = agg.byDay[k];
      if (!best || d.activeMs > best.activeMs) best = { day: k, ...d };
    }
    agg.bestDay = best;

    // Days since first — computed on DST-immune calendar day indices.
    const now = new Date();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayNum = dayNum(now.getFullYear(), now.getMonth(), now.getDate());
    agg.daysSinceFirst = todayNum - dayKeyNum(days[0]) + 1;

    // Current streak: walk back from today.
    const has = (offset) => !!agg.byDay[dayKeyAt(today, offset)];
    let streak = 0;
    let offset = has(0) ? 0 : 1; // if no activity today, start from yesterday
    while (has(offset)) { streak += 1; offset += 1; }
    agg.streak = streak;

    // Longest streak across all history.
    let longest = 0;
    let run = 0;
    let prev = null;
    for (const k of days) {
      if (prev) {
        const diff = dayKeyNum(k) - dayKeyNum(prev);
        run = diff === 1 ? run + 1 : 1;
      } else {
        run = 1;
      }
      if (run > longest) longest = run;
      prev = k;
    }
    agg.longestStreak = longest;
  }

  // Peak hour-of-day across all-time (by activeMs).
  const hourEntries = Object.entries(agg.byHour);
  if (hourEntries.length) {
    let bestHour = null;
    for (const [h, data] of hourEntries) {
      if (!bestHour || data.activeMs > bestHour.activeMs) bestHour = { hour: Number(h), ...data };
    }
    agg.peakHour = bestHour;
  }

  // Top edited files (paths + counts), descending. Carries last-edit time and
  // age in days so the dashboard / insights can flag a hotspot cooling off.
  const nowMs = Date.now();
  agg.topEditedFiles = Object.entries(agg.fileEdits)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([path, count]) => {
      const lastTs = agg.fileEditTs[path] || 0;
      return {
        path,
        count,
        lastEditedTs: lastTs || null,
        daysSinceLastEdit: lastTs ? Math.floor((nowMs - lastTs) / 86_400_000) : null,
      };
    });

  // Model split — per pricing key, sorted by cost. Each entry carries its share
  // of total cost so the dashboard / card can show "Sonnet · 61% of spend".
  const splitCostTotal = Object.values(agg.byModel).reduce((s, v) => s + (v.cost || 0), 0);
  const splitTokenTotal = Object.values(agg.byModel).reduce((s, v) => s + (v.tokens || 0), 0);
  agg.modelSplit = Object.entries(agg.byModel)
    .map(([model, v]) => ({
      model,
      turns: v.turns || 0,
      tokens: v.tokens || 0,
      cost: v.cost || 0,
      costPct: splitCostTotal > 0 ? (v.cost || 0) / splitCostTotal : 0,
      tokenPct: splitTokenTotal > 0 ? (v.tokens || 0) / splitTokenTotal : 0,
    }))
    .sort((a, b) => b.cost - a.cost);

  // Languages: bucket file edits by extension via languages.js.
  for (const [path, count] of Object.entries(agg.fileEdits)) {
    const lang = languageOf(path);
    if (!lang) continue;
    const bucket = agg.languages[lang] = agg.languages[lang] || { files: 0, edits: 0 };
    bucket.files += 1;
    bucket.edits += count;
  }

  // MCP vs built-in tool split. mcp__server__action → MCP, everything else built-in.
  for (const [name, count] of Object.entries(agg.toolBreakdown || {})) {
    if (name.startsWith('mcp__')) agg.mcpToolCalls += count;
    else agg.builtinToolCalls += count;
  }

  // Day-of-week fold (Sun=0..Sat=6). Aggregates active time + prompts.
  for (const [k, day] of Object.entries(agg.byDay)) {
    const d = new Date(k + 'T00:00:00');
    const wd = d.getDay();
    const target = agg.byWeekday[wd] ||= blankDay();
    mergeDay(target, day);
  }

  // Folded line totals.
  agg.linesNet = (agg.linesAdded || 0) - (agg.linesRemoved || 0);

  // Notifications + compactions from the hook-side append log.
  const events = readEventsByDay();
  let notifTotal = 0;
  for (const [k, n] of Object.entries(events.notifications)) {
    const d = agg.byDay[k] ||= blankDay();
    d.notifications = (d.notifications || 0) + n;
    notifTotal += n;
  }
  agg.notifications = notifTotal;
  let compactTotal = 0;
  agg.compactionsByDay = {};
  for (const [k, n] of Object.entries(events.compactions)) {
    agg.compactionsByDay[k] = n;
    compactTotal += n;
  }
  agg.compactions = compactTotal;

  return agg;
}

// Known alternate locations Claude Code transcripts could live in besides
// ~/.claude/projects. Returned filtered to those that actually exist. Most
// installs only use the default; this is for older Claude Code versions,
// XDG-strict setups, or restored backups.
export function discoverAltProjectDirs() {
  const home = homedir();
  const candidates = [
    join(home, '.config', 'claude', 'projects'),
    join(home, '.local', 'share', 'claude', 'projects'),
    join(home, 'AppData', 'Roaming', 'claude', 'projects'),
    join(home, 'AppData', 'Local', 'claude', 'projects'),
    join(home, 'Library', 'Application Support', 'claude', 'projects'),
  ];
  return candidates.filter((p) => existsSync(p) && p !== CLAUDE_PROJECTS);
}

// Incremental scan: re-parse only changed files. Returns {aggregate, scanned, skipped, removed}.
//
// Accepts either:
//   { projectsDir: '/path' }       — single root (legacy)
//   { projectsDirs: ['a', 'b'] }   — multi-root (backfill/import)
// When neither is set, defaults to [CLAUDE_PROJECTS, ...discoverAltProjectDirs()].
// Auto-discovery is cheap (existsSync per known location) so it runs every
// scan — a freshly-restored backup at one of the alt paths gets picked up
// without any user action.
export function scan({ projectsDir, projectsDirs, onProgress, force = false, extraDirs = [] } = {}) {
  const dirs = [];
  if (projectsDirs && projectsDirs.length) dirs.push(...projectsDirs);
  else if (projectsDir) dirs.push(projectsDir);
  else {
    dirs.push(CLAUDE_PROJECTS);
    dirs.push(...discoverAltProjectDirs());
  }
  // Dedupe by REAL path, not path string: a symlinked alt location (e.g.
  // ~/.config/claude → ~/.claude) otherwise walks the same transcripts twice
  // under two absolute paths and exactly doubles every lifetime stat.
  {
    const seen = new Set();
    for (let i = 0; i < dirs.length; i++) {
      let key = dirs[i];
      try { key = realpathSync(key); } catch { /* missing dir — keep literal */ }
      if (seen.has(key)) { dirs.splice(i, 1); i--; continue; }
      seen.add(key);
    }
  }
  for (const d of extraDirs) if (!dirs.includes(d)) dirs.push(d);

  const cache = readCache();
  cache.files = cache.files || {};
  const seen = new Set();
  const transcripts = listAllTranscripts(dirs);
  let scanned = 0;
  let skipped = 0;
  for (const fp of transcripts) {
    seen.add(fp);
    let st;
    try { st = statSync(fp); } catch { continue; }
    const sig = `${st.mtimeMs}:${st.size}`;
    if (!force && cache.files[fp]?._sig === sig && !cache.files[fp]._gone) {
      skipped += 1;
      continue;
    }
    try {
      // Hand the prior entry to parseTranscript so an active session's
      // growing transcript parses only its appended tail (force = from scratch).
      const summary = parseTranscript(fp, force ? null : cache.files[fp]);
      summary._sig = sig;
      summary.isSubagent = isSubagentPath(fp);
      cache.files[fp] = summary;
      scanned += 1;
      if (onProgress) onProgress({ scanned, skipped, total: transcripts.length, file: fp });
    } catch {
      // skip corrupt file but keep prior cache entry
    }
  }
  // Transcripts that disappeared from disk are KEPT as `_gone` entries, not
  // deleted. Claude Code prunes transcripts older than cleanupPeriodDays (30 by
  // default), and dropping them made every "lifetime" total — and the profile
  // slice the worker SETs from it — shrink as history aged out. A gone entry is
  // dropped only when the same transcript is still on disk under another path (a
  // moved/renamed project dir), which would otherwise count it twice. Only
  // entries under the dirs we just scanned are touched, so a one-off backfill
  // against a subset of dirs leaves unrelated paths alone.
  let removed = 0;
  const sep = process.platform === 'win32' ? '\\' : '/';
  const dirPrefixes = dirs.map((d) => d.replace(/[/\\]+$/, '') + sep);
  // Transcript basenames are the session (or subagent) id, so they survive a move.
  const baseOf = (p) => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
  const liveNames = new Set([...seen].map(baseOf));
  for (const key of Object.keys(cache.files)) {
    if (seen.has(key)) continue;
    if (!dirPrefixes.some((p) => key.startsWith(p))) continue;
    const entry = cache.files[key];
    if (!entry || liveNames.has(baseOf(key))) {
      delete cache.files[key];
      removed += 1;
    } else if (!entry._gone) {
      // Append-parse bookkeeping is useless for a file that no longer exists.
      const { _parse, _offset, _size, ...kept } = entry;
      cache.files[key] = { ...kept, _gone: true };
      removed += 1;
    }
  }
  const changed = scanned > 0 || removed > 0;
  if (changed) {
    writeCache(cache);
  } else {
    // Nothing parsed, nothing removed — the cache on disk is byte-identical,
    // so skip rewriting it (it can be tens of MB) AND skip the aggregate
    // recompute, UNLESS the local day has rolled since the aggregate was
    // generated: streak / daysSinceFirst / hotspot-aging are derived from
    // "today" and go stale at midnight even with no new data.
    const existing = readAggregate();
    if (existing && existing._v === CACHE_VERSION
        && dayKey(existing.generatedAt || 0) === dayKey(Date.now())) {
      return { aggregate: existing, scanned, skipped, removed, total: transcripts.length, dirs };
    }
  }
  const aggregate = aggregateFrom(cache);
  writeAggregate(aggregate);
  return { aggregate, scanned, skipped, removed, total: transcripts.length, dirs };
}

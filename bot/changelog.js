// Release embeds for #github-feed: parse CHANGELOG.md into entries and turn one
// into a compact Discord embed (one line per change, linked to the full notes).
// Used by the bot's release poller and by `node changelog.js --backfill`, which
// posts every past entry oldest-first with its original release date.

const REPO = 'rar-file/claude-rpc';
const BRAND = 0xd97757;

// → [{ version, date, intro, sections: [{ name, items: [string] }] }], newest first.
export function parseChangelog(md) {
  const out = [];
  const blocks = md.split(/^## \[/m).slice(1);
  for (const b of blocks) {
    const m = b.match(/^([^\]]+)\]\s*-\s*(\d{4}-\d{2}-\d{2})/);
    if (!m) continue; // [Unreleased]
    const entry = { version: m[1], date: m[2], intro: '', sections: [] };
    let cur = null;
    const intro = [];
    for (const line of b.split('\n').slice(1)) {
      const head = line.match(/^\*\*([^*]+)\*\*\s*$/) || line.match(/^###\s+(.+)$/);
      if (head) { cur = { name: head[1].trim(), items: [] }; entry.sections.push(cur); continue; }
      const item = line.match(/^[-*]\s+(.+)$/);
      if (item) {
        if (!cur) { cur = { name: 'Changes', items: [] }; entry.sections.push(cur); }
        cur.items.push(item[1].trim());
      } else if (!cur && line.trim()) intro.push(line.trim());
    }
    entry.intro = intro.join(' ');
    out.push(entry);
  }
  return out;
}

// One short line per change: the bold lead if the bullet has one, else its first sentence.
export function shortItem(text, max = 170) {
  let s = text;
  const lead = s.match(/^\*\*(.+?)\*\*/);
  if (lead) s = lead[1];
  else {
    const cut = s.search(/\.\s(?=[A-Z`(])/);
    if (cut > 20) s = s.slice(0, cut);
  }
  s = s.replace(/\.$/, '').trim();
  if (s.length > max) s = s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return s;
}

function bump(version) {
  const [maj, min, pat] = version.split('.').map(Number);
  if (pat) return 'Patch release';
  if (min) return 'Minor release';
  return maj ? 'Major release' : 'Release';
}

// summary: the one-line "what changed" from the release commit (optional).
// releaseUrl: GitHub release page if one exists. timestamp: ISO publish time.
export function buildEmbed(entry, { summary, releaseUrl, timestamp } = {}) {
  const url = releaseUrl || `https://github.com/${REPO}/blob/main/CHANGELOG.md`;
  const lead = (summary || entry.intro || '').trim();
  const parts = [];
  if (lead) parts.push(lead.length > 600 ? lead.slice(0, 599).replace(/\s+\S*$/, '') + '…' : lead);
  const LIMIT = 3800;
  let used = parts.join('').length, dropped = 0;
  for (const sec of entry.sections) {
    if (!sec.items.length) continue;
    const lines = [];
    for (const it of sec.items) {
      const line = `• ${shortItem(it)}`;
      if (used + line.length + sec.name.length + 10 > LIMIT) { dropped++; continue; }
      lines.push(line); used += line.length + 1;
    }
    if (lines.length) { parts.push(`**${sec.name}**\n${lines.join('\n')}`); used += sec.name.length + 6; }
  }
  if (dropped) parts.push(`*…and ${dropped} more*`);
  parts.push(`[Full release notes](${url})`);
  return {
    author: { name: 'claude-rpc', url: `https://github.com/${REPO}`, icon_url: 'https://github.com/rar-file.png' },
    title: `v${entry.version}`,
    url,
    description: parts.join('\n\n'),
    color: BRAND,
    footer: { text: `${bump(entry.version)} · npm i -g claude-rpc@latest` },
    timestamp: timestamp || `${entry.date}T12:00:00.000Z`,
  };
}

// The release commit's subject is "release: X.Y.Z — summary"; return the summary.
export function summaryFromCommit(message) {
  const m = String(message || '').split('\n')[0].match(/^release:\s*\S+\s*[—-]\s*(.+)$/);
  return m ? m[1].trim() : '';
}

// ── backfill CLI ───────────────────────────────────────────────────────
// node changelog.js --backfill <channelId> [--dry]
// Needs DISCORD_BOT_TOKEN; reads ../CHANGELOG.md, git log and `gh release list`.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.argv.includes('--backfill')) {
  const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const { execSync } = await import('node:child_process');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = dirname(fileURLToPath(import.meta.url));
  const channel = process.argv[process.argv.indexOf('--backfill') + 1];
  const dry = process.argv.includes('--dry');
  const entries = parseChangelog(readFileSync(join(here, '..', 'CHANGELOG.md'), 'utf8')).reverse();
  const summaries = {};
  for (const line of execSync('git log --format=%s', { cwd: here, encoding: 'utf8' }).split('\n')) {
    const v = line.match(/^release:\s*(\S+)/)?.[1];
    if (v && !summaries[v]) summaries[v] = summaryFromCommit(line);
  }
  const releases = {};
  for (const r of JSON.parse(execSync(`gh release list -R ${REPO} -L 500 --json tagName,publishedAt`, { encoding: 'utf8' }))) releases[r.tagName] = r.publishedAt;
  const statePath = process.env.BOT_STATE || join(here, 'state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  state.postedReleases = state.postedReleases || [];
  for (const e of entries) {
    const tag = `v${e.version}`;
    if (state.postedReleases.includes(tag)) continue;
    const embed = buildEmbed(e, {
      summary: summaries[e.version],
      releaseUrl: releases[tag] ? `https://github.com/${REPO}/releases/tag/${tag}` : undefined,
      timestamp: releases[tag],
    });
    if (dry) { console.log(JSON.stringify(embed, null, 1)); continue; }
    for (;;) {
      const res = await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
      });
      if (res.status === 429) { const wait = ((await res.json()).retry_after || 2) * 1000 + 200; await new Promise((r) => setTimeout(r, wait)); continue; }
      if (!res.ok) throw new Error(`${tag}: ${res.status} ${await res.text()}`);
      break;
    }
    state.postedReleases.push(tag);
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    console.log('posted', tag);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

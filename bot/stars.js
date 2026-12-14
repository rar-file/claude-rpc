// #stars: one embed per GitHub star, crediting the user. `node stars.js
// --backfill <channelId>` posts every existing star oldest-first with its
// original starred_at time (needs `gh` logged in); the bot's pollStars()
// posts new ones after that.

export const REPO = 'rar-file/claude-rpc';
const STAR = String.fromCodePoint(0x2b50);

export function buildStarEmbed(login, starredAt, n) {
  return {
    author: { name: login, url: `https://github.com/${login}`, icon_url: `https://github.com/${login}.png?size=64` },
    title: `${STAR} ${login} starred claude-rpc`,
    url: `https://github.com/${REPO}`,
    description: `Star **#${n}**. Thank you, [@${login}](https://github.com/${login})!`,
    color: 0xf5c518,
    footer: { text: `github.com/${REPO}` },
    timestamp: starredAt,
  };
}

// GitHub's stargazers list needs a login now, so the live path reads the public
// repo events feed (no token): WatchEvent = someone starred. → [{ login, starredAt }]
// oldest first. Also returns the current total so new stars get their #N.
export async function fetchNewStars(get) {
  const h = { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'claude-rpc-bot' } };
  const ev = await get(`https://api.github.com/repos/${REPO}/events?per_page=100`, h);
  if (!ev.ok) throw new Error(`events → ${ev.status}`);
  const stars = (await ev.json()).filter((e) => e.type === 'WatchEvent')
    .map((e) => ({ login: e.actor.login, starredAt: e.created_at })).reverse();
  const repo = await get(`https://api.github.com/repos/${REPO}`, h);
  return { stars, total: repo.ok ? (await repo.json()).stargazers_count : null };
}

if (process.argv[1]?.endsWith('stars.js') && process.argv.includes('--backfill')) {
  const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = dirname(fileURLToPath(import.meta.url));
  const channel = process.argv[process.argv.indexOf('--backfill') + 1];
  const statePath = process.env.BOT_STATE || join(here, 'state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {};
  state.starsPosted = state.starsPosted || [];
  const { execSync } = await import('node:child_process');
  // Backfill runs by hand, so it can use the maintainer's `gh` login.
  const stars = execSync(`gh api -H "Accept: application/vnd.github.star+json" "repos/${REPO}/stargazers?per_page=100" --paginate --jq '.[] | "\\(.starred_at) \\(.user.login)"'`, { encoding: 'utf8' })
    .trim().split('\n').map((l) => { const [starredAt, login] = l.split(' '); return { login, starredAt }; });
  let n = 0;
  for (const s of stars) {
    n++;
    if (state.starsPosted.includes(s.login)) continue;
    for (;;) {
      const res = await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ embeds: [buildStarEmbed(s.login, s.starredAt, n)], allowed_mentions: { parse: [] } }),
      });
      if (res.status === 429) { const wait = ((await res.json()).retry_after || 2) * 1000 + 200; await new Promise((r) => setTimeout(r, wait)); continue; }
      if (!res.ok) throw new Error(`${s.login}: ${res.status} ${await res.text()}`);
      break;
    }
    state.starsPosted.push(s.login);
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    console.log('posted', n, s.login);
    await new Promise((r) => setTimeout(r, 1200));
  }
}

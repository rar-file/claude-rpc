<div align="center">

<img src="https://raw.githubusercontent.com/rar-file/claude-rpc/main/site/img/readme-banner.gif" width="820" alt="claude-rpc: a pixel crab in a hard hat hammers on a beach next to a Discord card that says Working in my-app, Opus 5.6, 48.2k tokens" />

[claude-rpc.com](https://claude-rpc.com) · [Docs](https://claude-rpc.com/docs) · [Leaderboard](https://claude-rpc.com/leaderboard) · [Discord](https://claude-rpc.com/discord?s=readme)

[![npm version](https://img.shields.io/npm/v/claude-rpc?label=npm&color=0b6f79)](https://www.npmjs.com/package/claude-rpc) [![npm downloads](https://img.shields.io/npm/dm/claude-rpc?label=downloads&color=0b6f79)](https://www.npmjs.com/package/claude-rpc) [![MIT license](https://img.shields.io/badge/license-MIT-0b6f79)](LICENSE)

</div>

claude-rpc puts your live [Claude Code](https://claude.com/claude-code) session on your Discord profile: the project, the model, the tokens and how long you've been at it. It also turns the transcripts Claude Code already keeps into lifetime stats on your own computer.

## Install

```sh
npx claude-rpc@latest setup
```

Then open Claude Code. The card shows up within a second or so. You need Node 18 or newer and the Discord **desktop** app, because the browser version can't show it.

| Other ways | |
| --- | --- |
| Mac or Linux | `curl -fsSL https://claude-rpc.com/install \| sh` (needs Node 18 too) |
| Homebrew | `brew install rar-file/claude-rpc/claude-rpc && claude-rpc setup` |
| Windows, no Node | [Download the app](https://github.com/rar-file/claude-rpc/releases/latest) |
| Inside Claude Code | `/plugin marketplace add rar-file/claude-rpc`, then `/plugin install claude-rpc@claude-rpc` |

Something not working? `claude-rpc doctor --fix` finds and repairs the usual problems.

## What you get

**On Discord:** a card that follows what Claude is doing, with a different crab for working, thinking, waiting on you and idle. In a GitHub repo it adds a View on GitHub button. It clears when you close Claude Code.

**In a link:** post your `claude-rpc.com/u/you` page in Discord and it unfolds into an animated card with your numbers and GitHub picture.

**On your computer:**

```sh
claude-rpc serve      # dashboard in your browser, updates as you work
claude-rpc status     # the same stats in your terminal
claude-rpc recap      # what you did yesterday, ready for standup
claude-rpc projects   # every project by time spent
claude-rpc usage      # how much of your plan's limits is gone
claude-rpc wrapped    # your year in review
claude-rpc settings   # change what the card says
```

**In your README:** a card that keeps itself up to date, like this one. Run `claude-rpc profile on` once, then `claude-rpc statcards` gives you the line to paste.

<a href="https://claude-rpc.com/u/rar-file"><img src="https://claude-rpc-totals.claude-rpc.workers.dev/stats/rar-file.svg" width="680" alt="Live stats card for rar-file: tokens, sessions, hours, streak and a heatmap of the year" /></a>

## Privacy

Your prompts, code and file paths are never sent to this project.

- **Discord** gets the card. Run `claude-rpc private` in a folder to hide it. Private GitHub repos hide themselves if you use the `gh` tool.
- **This project** gets anonymous counts every 30 minutes, on by default: new sessions and tokens, versions, your operating system, how you installed it, which claude-rpc commands you used that week, and error counts. `claude-rpc community off` stops it.
- **Anthropic** gets a check of your plan usage with the login Claude Code already has. Turn it off with `"usage": { "enabled": false }`.
- **npm** gets a check for new versions, which install themselves. `claude-rpc update off` stops that.
- **Public profiles and Wrapped** are off until you publish one. Wrapped includes project names.

Setup adds hooks to Claude Code's `settings.json` and starts claude-rpc when you log in. `claude-rpc uninstall` removes both and keeps your stats. [SECURITY.md](SECURITY.md) lists every request it makes.

## How it works

Claude Code runs a small script on each event, which writes a state file. A background process reads that file and updates Discord. A scanner reads your transcripts for the lifetime numbers. It's plain JSON on disk, with no database and no npm dependencies.

## More

- [Docs](https://claude-rpc.com/docs): installing, changing the card, fixing problems
- [Guide](docs/GUIDE.md): every command, the files it keeps, removing it completely
- [ROADMAP.md](ROADMAP.md) and [CHANGELOG.md](CHANGELOG.md)
- [CONTRIBUTING.md](CONTRIBUTING.md): how to run it from source and send a change

## Credits

The code is [MIT](LICENSE) © rar-file. That doesn't cover the crab: the drawings are edited from [Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) by rullerzhou-afk, and Clawd is Anthropic's character. claude-rpc isn't made or endorsed by Anthropic or Discord.

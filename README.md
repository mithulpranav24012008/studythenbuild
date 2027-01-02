# studythenbuild

A `/search` skill for AI coding agents. Describe anything you want to build (website, app, game, tool, library, bot), and the agent researches it before writing code:

```
/search I wanna make a habit tracker app with streaks, reminders and friends
/search I wanna make a command-line tool that cleans messy CSV files
/search I wanna make an fps game with wall running and online multiplayer
```

1. Finds similar products, free and paid, in the stores and directories that fit your request, plus open source projects.
2. Works out what they are built with, layer by layer. What cannot be detected is inferred, and marked as a guess. Installed apps and live websites are examined with REA. For paid products you do not own, it uses public information.
3. Finds an open source agent skill for each technology separately, reads it and checks it.
4. Shows you the projects, the stack and the skills, and asks before installing.
5. Builds your project using those skills.

## Example

This is the result of a real run:

```
/search I wanna make a habit tracker web app
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo-dark.png">
  <img src="docs/demo-light.png" alt="The finished habit tracker, with sample data. Each habit is a chain of linked days ending in a large circle for today, above a map of the last year.">
</picture>

**What it studied.** Seven habit trackers, by reading the scripts of live web apps and the code of open source ones. Among them: [DoHabit](https://dohabit.app), Habitify, Habitica and [Iotawise](https://github.com/redpangilinan/iotawise).

**What it learned.**

- Two of the open source trackers count only back-to-back days, so a Monday, Wednesday and Friday habit would lose its streak every week.
- In a [Hacker News discussion](https://news.ycombinator.com/item?id=40893866), people asked for days that end later than midnight and a way to mark past days.

**What it chose.** React, TypeScript, Vite and Dexie, with no server or account. For skills: [datetime-correctness](https://github.com/ajwann/datetime-correctness) for the streak rules and [vitest](https://github.com/antfu/skills) for testing them, plus a design skill that was already installed. It turned down a skill with no license and one that was out of date.

**What it built,** after a yes to that plan: streaks that respect days off and skipped days, a day that can end as late as 6 am, a map of the year, calendar reminders, backup and restore, and offline use. It tested the features in a browser and ran the streak tests in several time zones.

[Try the app](https://mithulpranav24012008.github.io/habit-tracker/) or [see its code](https://github.com/mithulpranav24012008/habit-tracker).

## Install

You need [Node](https://nodejs.org) 22.13 or newer. Then run this on Windows, Mac or Linux:

```bash
npx skills add mithulpranav24012008/studythenbuild -g
```

It asks which of your agents should get it (Claude Code, Codex, Cursor and others). Start a new session and type:

```
/search check
```

That tells you what works, what is missing and how to fix it. There is nothing else to set up: no account, no API key.

To update later: `npx skills update search -g`. The skill tells you, at most once a day, when a new version is out.

<details>
<summary>Other ways to install</summary>

As a Claude Code plugin. Its command is then `/studythenbuild:search`:

```
/plugin install studythenbuild --marketplace mithulpranav24012008/studythenbuild
```

By hand: copy the folder `skills/search` into the folder your agent reads skills from, for Claude Code `~/.claude/skills`.

</details>

**Optional, for more:**

- Signing in with the [GitHub CLI](https://cli.github.com) (`gh auth login`) raises GitHub's rate limits.
- [Ollama](https://ollama.com) with `ollama pull nomic-embed-text` makes searches by meaning slightly better.
- The [REA](https://github.com/morluto/rea) MCP server allows a deep look at installed apps. Without it, the skill uses file names, page scripts and public information.

## Three ways to use it

| Type | For |
|---|---|
| `/search` and your idea | The full study described above, for something you care about |
| `/search quick` and your idea | Small ideas: a short look at similar projects and skills, a ten-line plan, then it builds |
| `/search check` | Testing your setup |

## The script

The skill drives `skills/search/scripts/scout.mjs`, which also works alone:

| Command | Does |
|---|---|
| `check` | Shows what works here, what is missing and how to fix it |
| `products "<query>" ...` | Finds apps and launches on the App Store, Flathub and Show HN |
| `games --tag "<tag>" "<query>" ...` | Finds similar games on Steam, itch.io and the App Store |
| `packages "<query>" ...` | Finds libraries and tools on npm and crates.io |
| `installed "<word>" ...` | Finds matching apps on this computer (`--games` for all games) |
| `shipped <app or folder> ...` | Spots frameworks and libraries in an installed app or game |
| `web <url> ...` | Spots frameworks and libraries in a website's scripts |
| `projects "<query>" ...` | Finds similar GitHub projects |
| `similar "<wish> \| <phrasing> \| ..." ...` | Finds popular repositories by meaning, in a local index |
| `index` | Downloads the latest version of that index |
| `index --skills` | Downloads the latest skill index |
| `stack <owner/repo> ...` | Lists the technologies a project uses |
| `skills "<technology>" ...` | Finds skills for each technology separately, in the local index first and then online, and names those without one |
| `inspect <owner/repo/skill> ...` | Reads and checks a skill without installing it |
| `install <owner/repo/skill@commit> ...` | Installs the exact version inspected |

## The local indexes

Every `/search` looks in two databases on your computer before it goes online: one of agent skills, one of popular repositories.

### Skills

136,000 skills from GitHub, with their descriptions, licenses and popularity. The first `/search` downloads it (49 MB); there is nothing to set up.

- It is an index, not a copy: it holds each skill's name and description and points to the original. A skill is always read and checked at its source before it is installed.
- A technology with fewer than two skills by that name is also searched online.
- `index --skills` downloads the latest file. `index --skills --rebuild` collects everything yourself, from the [skills.sh](https://www.skills.sh) sitemap and GitHub; it takes an hour or two and can be stopped and continued.

### Repositories

118,000 GitHub repositories with 500 or more stars, so the agent can find projects by describing them. The first `/search` downloads it (38 MB).

- It holds names, descriptions, topics, licenses and stars. It does not hold source code or README text.
- `index` downloads the latest file. `index --rebuild` collects it yourself with `gh auth login`; it takes an hour or more, can be stopped and continued, and stops by itself before your disk gets full. `--min-stars 500` sets how far down it goes (1,000 by default), and `--readmes 1000` adds README excerpts to your own copy.

Both lists are updated at the start of every month by [a job on GitHub](.github/workflows/update-lists.yml). When your copy is over 30 days old, the next `/search` downloads the new one by itself. An index you collected yourself is never replaced.

Both are searched by meaning, not only by words. Without Ollama, the skill works out what each word means from the entries that use it, on your computer. On 30 test descriptions it had not been tuned on, each with four phrasings, this was the result:

| | Right project first | Right project in the top 5 | Expected projects found in the top 10 |
|---|---|---|---|
| Words only (version 0.1) | 33% | 70% | 39% |
| Without Ollama | 47% | 73% | 46% |
| With Ollama | 57% | 73% | 48% |

Ollama is started for a search and stopped after it if it was not already running. The files are in `~/.cache/studythenbuild`. Delete them whenever you like.

Is your work listed and you want it removed? Open an issue.

## Safety

Skills are instructions your agent will follow, so a bad one can do harm. `inspect` looks for patterns such as hidden characters, requests to keep things from you, credential access and downloads piped into a shell. `install` refuses unpinned skills, skills with high-risk findings, and overwriting an existing skill. These checks catch obvious problems. They do not prove that a skill is safe. They can also raise false alarms: this skill's own checker is flagged, because it contains the patterns it looks for.

Your queries are sent to the sources searched (Apple, Flathub, Hacker News search, Steam, itch.io, npm, crates.io, GitHub, skills.sh) and your agent's web search. Your GitHub token is sent only to `api.github.com`. Once a day it reads this repository's version number from GitHub, and sends nothing about you; `STUDYTHENBUILD_UPDATES=off` turns that off.

The skill analyzes only copies you have lawfully, does not work around copy protection or anti-cheat, and does not copy a product's code or assets. App names found on your computer become part of your conversation with the agent, so the skill looks only for relevant ones.

## Test

```bash
npm test
```

Every change is tested on Windows, Mac and Linux, including a fresh install and a real search.

## License

MIT

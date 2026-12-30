# studythenbuild

A `/search` skill for AI coding agents. Describe anything you want to build (website, app, game, tool, library, bot), and the agent researches it before writing code:

```
/search I wanna make a habit tracker app with streaks, reminders and friends
/search I wanna make a command-line tool that cleans messy CSV files
/search I wanna make an fps game with wall running and online multiplayer
```

1. Finds similar products, free and paid, in the stores and directories that fit your request, plus open source projects.
2. Analyzes what they are built with. Installed apps and live websites are examined with REA. For paid products you do not own, it uses public information.
3. Finds open source agent skills for those technologies, reads them and checks them.
4. Shows you the projects, the stack and the skills, and asks before installing.
5. Builds your project using those skills.

## Install

For Claude Code:

```bash
git clone https://github.com/mithulpranav24012008/studythenbuild.git
mkdir -p ~/.claude/skills
ln -s "$PWD/studythenbuild/skills/search" ~/.claude/skills/search
```

Start a new session, then type `/search` and what you want to make. For another agent, copy `skills/search` into the folder it reads skills from.

Needs Node 21+. No dependencies or API keys. Signing in with the GitHub CLI (`gh auth login`) raises GitHub's rate limits.

Deep analysis of shipped software needs the [REA](https://github.com/morluto/rea) MCP server, installed separately. Without it, the skill falls back to file names, page scripts and public information.

## The script

The skill drives `skills/search/scripts/scout.mjs`, which also works alone:

| Command | Does |
|---|---|
| `products "<query>" ...` | Finds apps and launches on the App Store, Flathub and Show HN |
| `games --tag "<tag>" "<query>" ...` | Finds similar games on Steam, itch.io and the App Store |
| `packages "<query>" ...` | Finds libraries and tools on npm and crates.io |
| `installed "<word>" ...` | Finds matching apps on this computer (`--games` for all games) |
| `shipped <app or folder> ...` | Spots frameworks and libraries in an installed app or game |
| `web <url> ...` | Spots frameworks and libraries in a website's scripts |
| `projects "<query>" ...` | Finds similar GitHub projects |
| `stack <owner/repo> ...` | Lists the technologies a project uses |
| `skills "<technology>" ...` | Finds skills on skills.sh and GitHub |
| `inspect <owner/repo/skill> ...` | Reads and checks a skill without installing it |
| `install <owner/repo/skill@commit> ...` | Installs the exact version inspected |

## Safety

Skills are instructions your agent will follow, so a bad one can do harm. `inspect` looks for patterns such as hidden characters, requests to keep things from you, credential access and downloads piped into a shell. `install` refuses unpinned skills, skills with high-risk findings, and overwriting an existing skill. These checks catch obvious problems. They do not prove that a skill is safe. They can also raise false alarms: this skill's own checker is flagged, because it contains the patterns it looks for.

Your queries are sent to the sources searched (Apple, Flathub, Hacker News search, Steam, itch.io, npm, crates.io, GitHub, skills.sh) and your agent's web search. Your GitHub token is sent only to `api.github.com`.

The skill analyzes only copies you have lawfully, does not work around copy protection or anti-cheat, and does not copy a product's code or assets. App names found on your computer become part of your conversation with the agent, so the skill looks only for relevant ones.

## Test

```bash
npm test
```

## License

MIT

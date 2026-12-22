# Orchestrator

A Mac app that runs your Claude Code and Gemini (Antigravity) chats side by side on a live map, lets them ask each other, and keeps each task's code edits on its own git branch.

![Four tasks running in parallel with their own teams on separate branches, a band of shared chats in the middle that all tasks ask, and teams asking each other](docs/many-at-once.png)

Several tasks run at the same time, each with its own team, branch and worktree. Shared chats read the codebase or traces once and answer every task, across projects too as your settings allow.

Teams ask each other directly when their work overlaps, instead of passing context through you. You answer when a chat needs you, and merging stays yours (pushing too, unless allowed in Settings).

## One task, close up

![Add dark mode on task/add-dark-mode: Lead on Claude Work manages Coder on Claude Personal and Reviewer on Gemini as they message each other](docs/what-it-does.png)

Inside a task, one coder chat writes code in the task's worktree; the lead and reviewer have edit tools off, including in their subagents.

## Why several chats, and when a subagent

![Chat vs subagent: a Gemini Reviewer chat keeps context across follow-up reviews, while a subagent answers Find every use of theme.ts and ends](docs/chat-or-subagent.png)

Several chats keep each area's context separate, work in parallel, and can use different models or accounts. A chat is for another provider, a task's coder, or a helper you will ask again, like the Gemini Reviewer after fixing button contrast.

A subagent fits a quick lookup where only the answer matters, like finding every use of `theme.ts`: it is cheaper and shows live under its chat. A new chat costs a full start, and a cold large chat re-reads its context, so chats are told to take the cheapest way that works.

## In the app

![Live map of AI agent in demo mode: Cut token cost and Add evals for tool calls running in parallel with nested subagents, a waiting permission, shared Trace guide and Code guide chats, and messages travelling between tasks and shared chats](docs/map-live.webp)

*Demo data (`npm run app -- --demo`), not real chats.*

- **Isolated tasks**: shared chats read only; each task gets a git worktree with one coder, and merging is yours (pushing too, unless allowed in Settings).
- **Several accounts side by side**: run work Claude, personal Claude, Gemini and local models (Ollama on this Mac or a server address) together, watch live limits, and move chats manually or automatically when a limit hits. **Set up accounts**, in four steps, previews every link and file before touching account folders and lets you keep any account separate. One exception: before each chat on an extra Gemini account, the app brings the safety rules, hooks, `.zshenv` and `.gitconfig` in that account's folder up to date from `~/.gemini`, also when nothing is shared. Local models only answer: Claude and Gemini chats give them work, never the other way round.
- **One home screen**: permission requests, questions, crashes and quiet chats of all projects come first, each with its reason, and you answer right there. Below them is what is at work, and beside it what happened since you last looked.
- **Real CLI screens**: type directly inside Claude Code or Antigravity in the app, or switch to the drawn terminal view.
- **From your own terminal**: `orch claude` or `orch agy` opens a chat in that terminal window and on the map at once, and you type in either (install it in Settings). If you switch it on there, plain `claude` and `agy` do the same.
- **Live settings**: set allowed accounts, defaults, effort caps and instructions per app, project or task; open chats pick up changes on their next turn.
- **Chats you have open elsewhere**: Claude and Gemini chats in your terminals show on the map by themselves, live and read only. **Continue here** goes on with one in the app, on its real screen, in **Auto**: it does not ask before each command.
- **Local only**: your own CLIs run as you, the engine listens on `127.0.0.1` only, and there is no telemetry.

![Home on a busy day in demo mode: lines from you to the chats that wait for you, one of them asking to run a command with Allow and Deny, and beside them who else waits, what came out and what is at work](docs/home.png)

## Start

Needs macOS 13 or newer, Node.js 22.16+, git, and your own signed-in `claude` (tested with `2.1.352`–`2.1.354`); `agy` (`1.6.0`–`1.6.2`) is optional for Gemini.

```sh
npm install
npm run app              # builds and opens out/Orchestrator.app; the first time it also downloads Electron (about 100 MB)
npm run app -- --demo    # try with demo data (nothing runs, nothing spent)
```

## Limits

- macOS only, runs from source (no installer yet), and requires your own signed-in CLIs (never installs CLIs, stores credentials or handles billing).
- Not a sandbox: edit tools are off for reading chats, but shell commands and your own Claude MCP servers can still change files or run git.
- Grok and Codex are not supported.
- Multiple accounts are meant for your own Claude and Gemini subscriptions.

## Docs

- [Setup, accounts, data and removal](docs/setup-and-accounts.md)
- [How chats, subagents, tasks and Git work](docs/chats-and-tasks.md)
- [A record of the work, as files](docs/record.md)
- [Company rules: limits that only an administrator can change](docs/company-rules.md)
- [Screens, subagents, chats open elsewhere, shell and shortcuts](docs/interface.md)
- [The real test, for people who change the code](docs/real-test.md)
- [The load test, for people who change the code](docs/load-test.md)
- [Does the engine still do the same? For people who change the code](docs/same.md)

MIT licence, see [LICENSE](LICENSE).

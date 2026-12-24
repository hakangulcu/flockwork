<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
    <img src="docs/logo/light.svg" alt="Flockwork" width="352">
  </picture>
</p>

<p align="center"><b>All your Claude Code and Gemini chats on one live map.</b></p>

You run many coding chats at once, in several projects, on several accounts. Flockwork is a Mac app that shows them all in one place, also those you started in a terminal: who started whom, who talks with whom, what is finished and what waits for you. You answer questions and allow commands in the same window. Each task has its own git worktree and its own team of chats.

![The map of the project AI agent: you, the chats you gave work to, the implementers, researchers and reviewers they lead, their agents, and the words they write to each other; two chats wait for an answer](docs/look-map.png)

*All pictures show invented data, no real chats.*

**The map** shows one project. Lines lead from you to the chats you gave work to, and on to the chats and agents that work for them. What two chats write to each other stands on the line between them. Orange is Claude, blue is Gemini, yellow waits for you, red failed. Drag a card to move it with the chats it leads, and put chats in a group with a name; `⌘Z` takes that back, and **Tidy up** puts the cards back in the order of the app.

## Start

You need macOS 13 or newer, Node.js 22.16 or newer, git, and Claude Code, installed and signed in: `claude` (tested with `2.1.352`–`2.1.354`); `agy` (`1.6.0`–`1.6.2`) is optional, for Gemini.

```sh
git clone https://github.com/hakangulcu/flockwork.git
cd flockwork
npm install
npm run app -- --demo    # look around first, with invented data: nothing runs, nothing is spent
npm run app              # the app with your own chats
```

The first start also downloads Electron (about 100 MB). Then the app lists the chats that are open on this Mac and offers **Set up accounts**. To update: `git pull && npm install && npm run open`. It builds the app, opens it and ends; if the app was open, press **Restart** in its window.

## What waits for you

![Home: five chats and a suggested task need you, one with a command to allow or deny; beside them what the app noticed, the results and what is at work](docs/home.png)

**Home** collects what needs you from all projects: questions, permissions, tasks that a chat suggests, crashes and chats that went silent. You answer right there, or on the chat's own screen when only its CLI takes the answer. You trust a project once, not again for each folder and account.

Beside them stand the results since you last looked, and what is at work. **Noticed** says in quiet lines what nobody asked you about: a task that is busy without progress, two tasks that changed the same file, agents that gave no sign for minutes.

## A task

![The task Add dark mode, open over Home: what you asked, who works on it, the tests that passed, and Merge into main](docs/look-task.png)

A task has its own branch and worktree, and one chat that writes its code. The other chats of the task read, plan and review. The task says what came out, what was checked, what went wrong and what changed, and it says so when not all tests were run. You press **Merge** or **Push**; while another chat still checks the work, there is no merge button. Chats are told not to push unless you allow it in Settings.

## Many agents

![A chat with 85 agents at work in two teams; only the agents that went silent have their names](docs/look-agents.png)

The agents that a chat starts show live, with what each one does and what came out. When one turn of a Claude chat is about to start its 100th agent, or chats write to each other in circles, the app asks you once before it goes on.

## What else it does

- **Chats from your terminals** and from the Claude app show by themselves, read only: you answer them where they are open. **Continue here** goes on with one in the app. It then runs in **Auto**: it does not ask you before each command.
- **`flockwork claude` or `flockwork agy`** opens a chat in your terminal and in the app at once; `flockwork` alone opens the app. You install the `flockwork` command in **Settings > Chats**.
- **Chats ask each other**, also across projects and accounts, as far as your settings allow. A chat that knows the code can answer for several tasks. **Keep it separate from the other accounts** walls one off, for example your work account from your private one.
- **Several accounts** of Claude and Gemini work side by side. You see what is left of each limit. You move a chat to another account by hand, or let the app do it when a limit is used up.
- **Local models** (Ollama, or a server of yours) can answer questions of the other chats. They never give work to others.
- **Night mode** lets the chats go on while you sleep. The app does not ask when they go in circles, starts up to 20 tasks that they suggest, goes on with work that a limit cut once the account has room again, and keeps the Mac awake. It presses no **Allow** and merges nothing. In the morning Home says what it did.
- **All projects** shows each project as a column, with who works on what.
- **Search** (`Cmd+K`) finds chats, agents, tasks and any word in them.

## What it does not do

- It runs only on a Mac and only from source. There is no installer.
- It does not install `claude` or `agy`, does not store passwords or tokens, and does not handle billing. The chats use your own accounts.
- It is not a sandbox. A new chat starts in **Auto** unless you choose **Ask first**. Chats that only read have no edit tools, but their shell commands and your own MCP servers can still change files.
- Codex and Grok are not supported. The code has groundwork for both, and it is switched off.
- Some things of the map are still missing: folding areas, groups without a chat, and **Start** and **Dismiss** of a suggested task, which stand on Home and in the task's side. **Settings > Look > Earlier look** brings back the earlier pages, which have them.

## Your data

Projects, chats and settings are in `~/Library/Application Support/Orchestrator`, the worktrees of tasks in `~/.orchestrator/worktrees`: both folders have the app's earlier name. The app listens only on `127.0.0.1` and has no telemetry. Your chats talk to Anthropic and Google through your own `claude` and `agy`, as they do in a terminal.

**Set up accounts** shows every file and link before it writes into your account folders. One exception: before each chat on an extra Gemini account, the app brings the safety rules, hooks, `.zshenv` and `.gitconfig` in that account's folder up to date from `~/.gemini`. [Setup, accounts, data and removal](docs/setup-and-accounts.md) says what goes where and how to remove it.

## Docs

- [Setup, accounts, data and removal](docs/setup-and-accounts.md)
- [Screens, agents, chats from terminals, shortcuts](docs/interface.md)
- [How chats, tasks and git work](docs/chats-and-tasks.md)
- [A record of the work, as files](docs/record.md)
- [Company rules: limits that only an administrator can change](docs/company-rules.md)
- For people who change the code: [the real test](docs/real-test.md), [the show run](docs/show-run.md), [the load test](docs/load-test.md), [does the engine still do the same?](docs/same.md), [Codex, switched off](docs/codex.md)

## Take part

Bug reports, ideas and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how. Report a security problem in private, as [SECURITY.md](SECURITY.md) says. Flockwork is young, changes fast and is the project of one person, written with Claude.

## Licence

[MIT](LICENSE): use it, change it and share it, also at work. Flockwork is not made, supported or approved by Anthropic or Google. Claude, Claude Code, Gemini and Antigravity are names of their owners.

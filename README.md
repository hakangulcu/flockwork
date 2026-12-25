<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
    <img src="docs/logo/light.svg" alt="Flockwork" width="352">
  </picture>
</p>

<p align="center"><b>All your Claude Code and Gemini chats on one live map.</b><br>A Mac app for people who run many of them at once.</p>

![A film of the app: four tasks of one project grow to 13 chats and 54 agents on the map, then one task from near, all projects side by side, a question answered on Home, and a merge](docs/flockwork.webp)

*A real run with real chats on the cheapest models, cut short: 21 chats and 91 agents, in under three minutes. The projects in the film and in all pictures are invented.*

## Why I built it

I run many Claude Code and Gemini chats at the same time, and I lost track of them: who works for whom, who is stuck, who waits for me. I could not find a terminal that showed this in a way I liked to look at, so I built one for myself.

I use it every day for my own development, on my own Mac. Nothing is hosted: there is no server, no sign-up and no paid version. You run it from source on your Mac, with the accounts that you already have. Maybe it fits you too.

## Is it for you?

**Yes, if** you keep five, ten or more chats open; if your chats start agents, and those start more; if you work with several accounts, or with Claude and Gemini side by side; or if you keep finding a chat that waited an hour for one "yes".

**Not yet, if** you work with one chat at a time (a terminal is all you need), if you are not on a Mac, or if you want an installer.

## What you see

**The map** shows one project, live. Here four tasks go on at once: each has a lead and a small team, and nearly every chat has agents of its own. Lines lead from you to the chats you gave work to, and on to the chats and agents that work for them. What two chats write to each other stands on the line between them. Orange is Claude, blue is Gemini, yellow waits for you, red failed.

![The map of the project Mosstrail: you, a code guide and four tasks, each with a lead and its team; 11 of 13 chats and 54 agents at work, with the words they write to each other on the lines](docs/flock-map.png)

**Go near** and read what each one does: who asked for what, and what came back. Press a chat, and its agents show with their names and what each one does.

![The task Offline maps from near: its lead, its implementer and its reviewer; beside the reviewer its five agents by name, each with what it does now, and what a sixth one found](docs/flock-task.png)

**All projects** stand side by side, each as a column with who works on what.

![All projects: Mosstrail, Suppershelf, Starporch and Joglark side by side, 15 chats and 66 agents at work; in Joglark a chat waits for an answer](docs/flock-projects.png)

**Home** collects what needs you from all projects: questions, permissions, suggested tasks, crashes, and chats that went silent. You answer right there. Beside it stand the results since you last looked, and what the app noticed by itself: a task that is busy without progress, two tasks that changed the same file, or a pull request of somebody else at the files of a task.

![Home: the chat Running coach asks what the plan should do after a missed run, with three answers to choose from; beside it three new results and what is at work, each with how many of its agents finished](docs/flock-home.png)

**A task** has its own branch and worktree, and one chat that writes its code. The others plan, read and review. The task says what came out, what was checked and what went wrong, and it says so when not all tests were run. You press **Merge**, or **Push** and then open its pull request on GitHub, all in the app. The task then shows its checks, reviews and comments, and you choose which of the failed checks and comments the implementer gets. While its implementer still works it already says who else changes the same files on GitHub, and whether that would conflict. And beside **Merge** you read, in the agent's own words, what an agent warned of and nobody seems to have told you; it can miss things.

**Switches** put the ready tasks of a project together in one running product before anything is merged: each task has a switch, you look at the product in your browser, and one press merges what is on ([how it works](docs/chats-and-tasks.md#tasks-and-git)).

![The task Add dark mode, open over Home: what you asked, who works on it, the tests that passed, and Merge into main](docs/look-task.png)

**The small window** (`⌘B`) is a narrow list beside your editor, in front of the other windows if you like: who needs you, what is finished, who is at work.

<img src="docs/look-small.png" width="300" alt="The small window: two chats need you, four results, four chats at work">

## If you run swarms

![A chat with 85 agents at work in two teams; only the agents that went silent have their names](docs/look-agents.png)

- **You see every agent**, also the agents of agents: what each one does now, what it brought back, and which ones went silent.
- **It asks before it gets out of hand.** When one turn of a Claude chat is about to start its 100th agent, or chats write to each other in circles, the app asks you once before it goes on.
- **Chats ask each other**, also across projects and accounts, as far as your settings allow. A chat that knows the code can answer for several tasks, so nobody reads the same files again.
- **Several accounts** work side by side. You see what is left of each limit, and the app can move a chat to another account when one is used up.
- **Night mode** lets the chats go on while you sleep. It goes on with work that a limit cut, starts up to 20 tasks that your chats suggest, and keeps the Mac awake. It presses no **Allow** and merges nothing. In the morning Home says what it did.

The app does not lead your swarm. You and your chats do; it shows you what is going on and brings you the questions.

## Try it

You need macOS 13 or newer, Node.js 22.16 or newer, git, and Claude Code, installed and signed in: `claude` (tested with `2.1.352`–`2.1.358`); `agy` (`1.6.0`–`1.6.4`) is optional, for Gemini.

```sh
git clone https://github.com/hakangulcu/flockwork.git
cd flockwork
npm install
npm run app -- --demo    # look around first, with invented data: nothing runs, nothing is spent
npm run app              # the app with your own chats
```

The first start also downloads Electron (about 100 MB). Then the app lists the chats that are open on this Mac and offers **Set up accounts**.

To update: `git pull && npm install && npm run open`. It builds the app, opens it and ends; if the app was open, press **Restart** in its window.

## What else it does

- **Chats from your terminals** and from the Claude app show by themselves, read only: you answer them where they are open. **Continue here** goes on with one in the app. It then runs in **Auto**: it does not ask you before each command.
- **`flockwork claude`** or **`flockwork agy`** opens a chat in your terminal and in the app at once. You install the command in **Settings > Chats**.
- **Keep it separate from the other accounts** walls an account off, for example your work account from your private one.
- **Local models** (Ollama, or a server of yours) can answer questions of the other chats. They never give work to others.
- **Build both, then choose**: a chat asks "A or B?" and you do not know. It builds the one, and a copy of it builds the other in a second task. You look at the two side by side and keep one.
- **Search** (`⌘K`) finds chats, agents, tasks and any word in them.
- **Who heard this?**, on any sentence, shows on the map which chats have it and by which way it came. You correct it once for all of them.

## What it does not do

- It is not a sandbox. A new chat starts in **Auto** unless you choose **Ask first**. Chats that only read have no edit tools, but their shell commands and your own MCP servers can still change files. Chats are told not to push unless you allow it in Settings.
- It does not install `claude` or `agy`, does not store passwords or tokens, and does not handle billing.
- Codex and Grok are not supported. The code has groundwork for both, and it is switched off.
- Some things of the map are still missing: folding areas, and groups without a chat. **Settings > Look > Earlier look** brings back the earlier pages, which have them.

## Your data

All of it stays on your Mac. Projects, chats and settings are in `~/Library/Application Support/Orchestrator`, the worktrees of tasks in `~/.orchestrator/worktrees`: both folders have the app's earlier name. The app listens only on `127.0.0.1` and has no telemetry. Your chats talk to Anthropic and Google through your own `claude` and `agy`, as they do in a terminal. The app itself asks a model in one case: when a task is ready that a Claude chat leads, it asks Sonnet once, on the account of that chat, [whether an agent warned of something that nobody told you](docs/chats-and-tasks.md#what-an-agent-warned-of-and-you-may-not-have-heard). This uses that account's limits, at most 20 times a day, and can be switched off. After an update it asks nothing about work that was there before.

Before you press **Trust** for a project, the app runs nothing of its repository. A Claude or Gemini chat on its own screen asks you there by itself, unless you trusted the folder in that CLI before. In a project folder without a git repository of its own the app asks for your trust itself, before a Claude chat starts. **Set up accounts** shows every file and link before it writes into your account folders. One exception: before each chat on an extra Gemini account, the app brings the safety rules, hooks, `.zshenv` and `.gitconfig` in that account's folder up to date from `~/.gemini`. [Setup, accounts, data and removal](docs/setup-and-accounts.md) says what goes where and how to remove it.

## Docs

- [Setup, accounts, data and removal](docs/setup-and-accounts.md)
- [Screens, agents, chats from terminals, shortcuts](docs/interface.md)
- [How chats, tasks and git work](docs/chats-and-tasks.md)
- [A record of the work, as files](docs/record.md)
- [Company rules: limits that only an administrator can change](docs/company-rules.md)
- For people who change the code: [the real test](docs/real-test.md), [the show run](docs/show-run.md), [the load test](docs/load-test.md), [does the engine still do the same?](docs/same.md), [Codex, switched off](docs/codex.md)

## Take part

Bug reports, ideas and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how. You can also just write to me: [cshakangulcu@gmail.com](mailto:cshakangulcu@gmail.com). Report a security problem in private, as [SECURITY.md](SECURITY.md) says.

Flockwork is young, changes fast, and is the project of one person, written with Claude.

## Licence

[MIT](LICENSE): use it, change it and share it, also at work. Flockwork is not made, supported or approved by Anthropic or Google. Claude, Claude Code, Gemini and Antigravity are names of their owners.

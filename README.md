<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
    <img src="docs/logo/light.svg" alt="Flockwork" width="352">
  </picture>
</p>

<p align="center"><b>All your Claude Code and Gemini chats on one live map.</b><br>A Mac app for people who run many of them at once.</p>

![A film of the app: four branches of one project grow to 13 chats and 54 agents on the map, then one branch from near, all projects side by side, a question answered on Home, and a merge](docs/flockwork.webp)

*A real run with real chats on the cheapest models, cut short: 21 chats and 91 agents, in under three minutes. The projects in the film and in all pictures are invented.*

## Why I built it

I run many Claude Code and Gemini chats at the same time, and I lost track of them: who works for whom, who is stuck, who waits for me. I could not find a terminal that showed this in a way I liked to look at, so I built one for myself.

I watch my own Claude and Gemini chats with it every day, on my own Mac. Nothing is hosted: there is no server, no sign-up and no paid version. You run it from source on your Mac, with the accounts that you already have. Maybe it fits you too.

## Is it for you?

**Yes, if** you keep five, ten or more chats open, if your chats start agents, if you work with several accounts, or if you keep finding a chat that waited an hour for one "yes".

**Not yet, if** you work with one chat at a time (a terminal is all you need), if you are not on a Mac, or if you want an installer.

## At a glance

- [The map](#the-map): who works for whom, live, and what they write to each other.
- [Home](#home): everything that waits for you, from all projects, answered in one place.
- [All projects](#all-projects): every project as a column, side by side.
- [Branches](#a-branch-and-its-worktree): each has a worktree of its own, and one chat that writes its code.
- [You may not have heard](#you-may-not-have-heard): what an agent did or warned of, and nobody told you.
- [GitHub's answers](#githubs-answers): failed checks, reviews and comments, in the branch they belong to.
- [Meanwhile](#meanwhile): who else changes the same files, and whether that would conflict.
- [Switches](#switches): try the ready branches together in one running product, before you merge.
- [Build both](#build-both-then-choose): cannot choose between A and B? See both, keep one.
- [Who heard this?](#when-you-told-a-chat-something-wrong): which chats have a wrong sentence, and one correction for all.
- [Several accounts](#several-accounts): work and private side by side, with what is left of each limit.
- [Night mode](#night-mode): the chats go on while you sleep, and Home says what happened.
- [The small window](#the-small-window): a narrow list beside your editor.

## What you see

### The map

It shows one project, live. Lines lead from you to the chats you gave work to, and on to the chats and agents that work for them. What two chats write to each other stands on the line between them. Orange is Claude, blue is Gemini, yellow waits for you, red failed.

![The map of the project Mosstrail: you, a code guide and four branches, each with a lead and its team; 11 of 13 chats and 54 agents at work, with the words they write to each other on the lines](docs/flock-map.png)

**Go near** and read what each one does: who asked for what, and what came back. Press a chat, and its agents show with their names and what each one does.

![The branch Offline maps from near: its lead, its implementer and its reviewer; beside the reviewer its five agents by name, each with what it does now, and what a sixth one found](docs/flock-task.png)

### Home

It collects what needs you from all projects: questions, permissions, suggested branches and crashes. You answer right there. Chats that went silent stand on their own below. Beside it stand the results since you last looked, and what the app noticed by itself, such as a branch that is busy without progress.

![Home: the chat Running coach asks what the plan should do after a missed run, with three answers to choose from; beside it three new results and what is at work, each with how many of its agents finished](docs/flock-home.png)

### All projects

They stand side by side, each with how it goes, a strip of the day that shows when its chats were at work, and what came of it.

![All projects: Mosstrail, Suppershelf, Starporch and Joglark side by side, 15 chats and 66 agents at work; in Joglark a chat waits for an answer](docs/flock-projects.png)

## Before you merge

### A branch and its worktree

Each branch has a worktree of its own, and one chat that writes its code. The others plan, read and review. The branch says what came out, what was checked and what went wrong, and it says so when not all tests were run. You read the change there and write comments on its lines. Then you press **Merge**; in a project with a remote you press **Push** and open the pull request, also in the app ([more](docs/chats-and-tasks.md#branches-and-git)).

### You may not have heard

Agents do things and do not say so. One leaves a case out, takes a test away or makes up a value, and its report says only "done". Another does warn "never tried with a real card", but only the chat that leads it reads that, and tells you "it is ready".

So when a branch is ready, the app lets Sonnet compare the reports and the change with what you were told. What you seem not to have heard stands at the top of the branch, below **Merge**: a warning in the agent's own words, or what an agent did without a word, with the line that shows it. You send it back, ask the chat that leads, or press **I know**.

![The branch Refunds over two cards: below its first line with Merge into main, part of a refund is dropped without an error, a test was taken out, and it was "never tried for real", each with where it stands and what you can do about it](docs/look-unheard.png)

It is on by default and uses some of your limits: about $0.30 at list price for a usual branch, at most 20 times a day. It works where a Claude chat leads the branch. It also looks at each other branch that a Claude chat pushes, also one outside the app, and says what it found on the card of that chat and on Home. **It misses some**: on 58 finished branches of this project it found 7 or 8 of the 11 clear warnings that nobody had passed on. That number is for warnings in reports; for what was done without a word the trials are still small, and the docs have the numbers. When no line stands here, there may still be something ([more](docs/chats-and-tasks.md#what-an-agent-warned-of-or-did-and-you-may-not-have-heard)).

### GitHub's answers

Once the pull request is open, its checks, reviews and open comments show in the branch. You choose which failed checks and comments the implementer gets; it gets none by itself. The app never merges on GitHub ([more](docs/chats-and-tasks.md#branches-and-git)).

### Meanwhile

Who else changes the same files: a pull request on GitHub, another branch of yours, or a commit that came into the base. Git says whether that would conflict, for what is committed. You see it while the work still goes on ([more](docs/chats-and-tasks.md#branches-and-git)).

![The branch Refunds in two parts, open over Home: 2 checks of pull request 212 failed on GitHub, mira-k asked for changes, and 4 comments are open; below that, pull request 214 of mira-k would conflict, because both change split.ts](docs/look-github.png)

### Switches

They put the ready branches of a project together in one running product, before anything is merged. You look at it in your browser and switch off what you do not like. One press then merges, or pushes, exactly what is on ([more](docs/chats-and-tasks.md#branches-and-git)).

![Switches: four of six ready branches are on, and Small cart does not fit while Dark mode is on; beside them the product runs at localhost:5173; below them Merge 4 into main](docs/look-switches.png)

### Build both, then choose

The Claude chat that writes a branch's code asks "A or B?", and you do not know. It builds the one, and a copy of it builds the other. Both use your limits. You look at both side by side and keep one ([more](docs/chats-and-tasks.md#both-answers-of-a-question)).

![The question "Dialog or side panel?", with both answers finished side by side: what came out, the tests, 4 changed files against 9, and "Keep this one" below each](docs/look-both.png)

## When you told a chat something wrong

It told others, and now it has spread. Right-click the sentence and ask **Who heard this?**: the map shows which chats have it, which may have it, and how it got there. You write the correction once, for all that you tick. The app looks for the same words, not for the same thing said differently ([more](docs/interface.md#who-heard-this)).

![The map lit for the words "14 days": whole lines lead to the chats that have them, broken lines to those that may; at the right where each got them, and a field for the correction](docs/look-heard.png)

## If you run swarms

![A chat with 85 agents at work in two teams; only the agents that went silent have their names](docs/look-agents.png)

- **You see every agent**, also the agents of agents, and which ones went silent.
- **It asks before it gets out of hand.** When one turn of a Claude chat is about to start its 100th agent, or chats write to each other in circles, the app asks you once before it goes on.
- **Chats ask each other**, also across projects and accounts, as far as your settings allow. A chat that knows the code can answer for several branches.

The app does not lead your swarm. You and your chats do; it shows you what is going on and brings you the questions.

### Several accounts

They work side by side. You see what is left of each limit, and the app can move a chat to another account when one is used up. **Keep it separate from the other accounts** walls an account off, for example your work account from your private one ([more](docs/setup-and-accounts.md#accounts)).

### Night mode

It lets the chats go on while you sleep. It does not stop to ask whether a swarm may go on, takes up work that a limit cut, starts up to 20 branches that your chats suggest, and keeps the Mac awake. It presses no **Allow** and merges nothing. In the morning Home says what it did ([more](docs/chats-and-tasks.md#messaging-between-chats)).

## The small window

`⌘B` makes the window a narrow list beside your editor: who needs you, what is finished, who is at work ([more](docs/interface.md#the-small-window)).

<img src="docs/look-small.png" width="300" alt="The small window: two chats need you, four results, four chats at work">

## Try it

You need macOS 13 or newer, Node.js 22.16 or newer, git, and Claude Code, installed and signed in: `claude` (tested with `2.1.352`–`2.1.358`); `agy` (`1.6.0`–`1.6.4`) is optional, for Gemini. `2.1.355` and `2.1.356` were not tried.

```sh
git clone https://github.com/hakangulcu/flockwork.git
cd flockwork
npm install
npm run app -- --demo    # look around first, with invented data: nothing runs, nothing is spent
npm run app              # the app with your own chats
```

The first start also downloads Electron (about 100 MB). Then the app lists the chats that are open on this Mac and offers **Set up accounts**.

To update: `git pull && npm install && npm run open`. If the app was open, press **Restart** in its window.

## What else it does

- **Chats from your terminals** and from the Claude app show by themselves, read only: you answer them where they are open. With a setting you also see [the real terminal](docs/interface.md#see-the-real-terminal-of-a-chat-that-you-start-yourself) of those that you start yourself. **Continue here** goes on with one in the app. It then runs in **Auto**: it does not ask you before each command.
- **`flockwork claude`** or **`flockwork agy`** opens a chat in your terminal and in the app at once ([more](docs/interface.md#the-flockwork-command-a-chat-in-your-own-terminal)).
- **Local models** (Ollama, or a server of yours) can answer questions of the other chats. They never give work to others.
- **Search** (`⌘K`) finds chats, agents, branches and any word in them. The button at the left of the top bar (`⌘F`) shows the list of all chats; on the map of a project it folds to a strip of their signs.

## What it does not do

- It is not a sandbox. A new chat starts in **Auto** unless you choose **Ask first**. Chats that only read have no edit tools, or the app refuses them (Gemini without a screen), but their shell commands and your own MCP servers can still change files. Chats are told not to push unless you allow it in Settings.
- It does not install `claude` or `agy`, does not store passwords or tokens, and does not handle billing.
- Codex and Grok are not supported. The code has groundwork for both, and it is switched off.
- The map does not fold areas. **Settings > Look > Earlier look** does.

## Your data

All of it stays on your Mac. Projects, chats and settings are in `~/Library/Application Support/Orchestrator`, the worktrees of branches in `~/.orchestrator/worktrees`: both folders have the app's earlier name. The app listens only on `127.0.0.1` and has no telemetry. Your chats talk to Anthropic and Google through your own `claude` and `agy`, as they do in a terminal. The app asks your project's remote and GitHub about new commits and pull requests, with your own `git` and `gh`. By itself it asks a model only for what you may not have heard: Sonnet, on the account of the Claude chat that leads the branch, that pushed it, or that let agents work without one. It gets the reports, what you wrote and were told, the change and the commands of that work. You can switch that off in **Settings > Chats**. Only when you press **Sort into tasks…** it also asks Haiku, on one of your Claude accounts, with the names and first orders of the chats that are in no task.

Before you press **Trust** for a project, the app runs nothing of its repository. A Claude or Gemini chat on its own screen asks you there by itself, unless you trusted the folder in that CLI before. In a project folder without a git repository of its own the app asks for your trust itself, before a Claude chat starts. **Set up accounts** shows every file and link before it writes into your account folders. One exception: before each chat on an extra Gemini account the app brings that account's [safety files](docs/setup-and-accounts.md#accounts) up to date by itself. [Setup, accounts, data and removal](docs/setup-and-accounts.md) says what goes where and how to remove it.

## Docs

- [Setup, accounts, data and removal](docs/setup-and-accounts.md)
- [Screens, agents, chats from terminals, shortcuts](docs/interface.md)
- [How chats, branches and git work](docs/chats-and-tasks.md)
- [A record of the work, as files](docs/record.md)
- [Company rules: limits that only an administrator can change](docs/company-rules.md)
- For people who change the code: [the real test](docs/real-test.md), [the show run](docs/show-run.md), [the load test](docs/load-test.md), [does the engine still do the same?](docs/same.md), [Codex, switched off](docs/codex.md)

## Take part

Bug reports, ideas and pull requests are welcome: [CONTRIBUTING.md](CONTRIBUTING.md) says how. You can also just write to me: [cshakangulcu@gmail.com](mailto:cshakangulcu@gmail.com). Report a security problem in private, as [SECURITY.md](SECURITY.md) says.

Flockwork is young, changes fast, and is the project of one person, written with Claude.

## Licence

[MIT](LICENSE): use it, change it and share it, also at work. Flockwork is not made, supported or approved by Anthropic or Google. Claude, Claude Code, Gemini and Antigravity are names of their owners.

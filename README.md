<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/dark.svg">
    <img src="docs/logo/light.svg" alt="Flockwork" width="320">
  </picture>
</p>

<p align="center"><b>All your Claude Code and Gemini chats on one live map.</b><br>See who works for whom, answer who waits, and merge what is ready. A Mac app.</p>

![A film of the app, 36 seconds: the map of a project grows to 13 chats on three accounts, and their agents fill it; one task from near, where Gemini finds a fault in the work of Claude, and Claude fixes it; a question is answered on Home; a finished branch is merged](docs/flockwork.webp)

*A real run on three accounts with the cheapest models: five minutes, cut to 36 seconds. It followed a script, the projects are invented, and the two task names were added in the cut.*

*The pictures below show the app with invented data. The terminal and the browser window in them are drawn.*

## Why

You start ten chats, and they start agents of their own. One has waited an hour for a "yes". One failed. One says "done" and left a case out. One account is used up. In ten terminal tabs you find out late.

I built Flockwork because I lost track of my own chats, and I use it every day. If you work with one chat at a time, a terminal is all you need.

## Every chat on one map

Lines lead to the chats that you gave work to, on to the chats they lead, and to the agents of each one. What two chats write to each other stands between them. You see chats from your terminals and from the Claude app there too, without importing anything.

![The map of the project Moon lander: 25 chats, most of them in six tasks side by side, and 60 agents at work. On the lines between the chats stand their words: a Gemini reviewer found a fault, a question waits for its answer, and two answers went from one task to another. In Rough ground a chat asks for permission, in Upgrades one failed, and in Faults before launch one chat has five jobs of agents](docs/look-map.png)

- **Tasks** are small maps of their own on one open ground. Make one with **New task** and drag its name to where you want it, or press **Sort into tasks**, and a small Claude model suggests them. **Tidy up** puts all in order again.
- **Zoom** as far as you like. It is the same map at every size: from afar you see who needs you, from near what each one does.
- **Jobs.** When a chat sends five agents to five branches, each one is a line of its own, with how it ended and its pull request.

## Press a chat, and you are in its terminal

It is the real one: Claude Code or `agy`, beside the map, and you type there. **Chat** at the top, or `⌘T`, shows the same chat as a talk that reads easily; **Terminal**, or `⌘T` again, brings you back.

![The task Softer landings on the map, and at the right the terminal of Fuel implementer, a Claude Code chat that runs six agents. The mouse presses Chat, and the same work stands there as a talk; it presses Terminal, and the terminal is back; then it closes the chat and opens it again from the map](docs/look-terminal.webp)

You can go on starting chats in your own terminal. Press **Add them** once in **Settings > Chats**, and the app shows the real terminal of these chats too, in every terminal window that you open after that. There you only look; you type where you started them.

## One page for everything that waits for you

**Home** collects questions, permissions, failures and new results from all projects and accounts. You answer there.

![Home: four chats need you. One wants to run a command, with Allow and Deny; one asks whose words come first, with two answers; one failed, with Restart. Beside them four new results, two of them ready to merge, and under Noticed a command that failed five times in a row](docs/home.png)

- **It says what goes wrong while a chat works**: the same command failed three times, a command runs for more than an hour, a test was switched off, an agent ended without a report. It reads that from what the chats do, and asks no model.
- **It says how the work stands**, with the same words on every page: "Ready to merge", "Ready to merge, no test run was seen", "Not ready: 2 checks failed".

**All projects** shows the same for every project at once, with a strip of the day.

![All projects: Moon lander, Live interpreter and Night mechanic side by side, each with how many chats ask, failed or work, a strip that shows when they worked, and what waits for you](docs/look-projects.png)

## What your agents did not tell you

An agent drops a case or takes out a test, and you read only "done". So before you merge, Sonnet compares the reports and the change with what you were told. What is missing stands above the change, with the line that shows it.

![The branch One engine out: ready to merge, with 3 things you may not have heard. Two dead engines are not handled, with the line of code; a test for a slope was taken out; it was never tried with dust on the camera](docs/look-unheard.png)

It also looks at branches that a Claude chat pushed by itself, and at work of agents that ended without a push. A chat can ask first: tell it to run [`flockwork unheard`](docs/interface.md#flockwork-unheard-for-a-chat-that-leads-work) before it asks you for the merge.

**It misses some.** On 58 finished branches of this project it found 7 or 8 of 11 clear warnings. [How it works, and how good it is](docs/chats-and-tasks.md#what-an-agent-warned-of-or-did-and-you-may-not-have-heard)

## Several accounts, one team

A chat on your work account can ask one on your private account, or let Gemini review what Claude wrote. You see what is left of each account, and move a chat before its limit stops it. If you allow it, chats move by themselves when a limit is used up. You can also [keep an account apart](docs/setup-and-accounts.md#accounts) from all others.

![The dialog "Move Engine implementer to another account": Claude Work has 58% of its 5 hours left, Gemini 26% of its week; the whole conversation goes with it](docs/look-move.png)

## Try the work before you merge it

Each branch has a worktree of its own, and one chat that writes its code. **Switches** put the ready branches together in one running product. Look at it in your browser, switch off what you do not like, and merge the rest. In a project with a remote the app pushes the branches instead, and you open the pull requests from there.

![Switches: four branches of the Moon lander are on, and Softer touchdown does not fit, because it changed the same file as Half the fuel; beside them the lander runs in a browser](docs/look-switches.png)

## More that helps

<details><summary><b>What GitHub says</b>: failed checks, reviews and comments in the branch they belong to, and who else changes the same files</summary>

You choose what goes back to the chat that writes the code.

![The branch Engine out on a slope: 2 checks failed on GitHub, mira-k asked for changes, and another pull request would conflict](docs/look-github.png)

</details>

<details><summary><b>Build both</b>: a chat asks "A or B?", and you do not know</summary>

The chat builds one, and a copy of it the other. You compare them and keep one. Both use your limits.

![Legs or airbags? Both answers finished, side by side: what came out, the tests, the changed files, and Keep this one below each](docs/look-both.png)

</details>

<details><summary><b>Who heard this?</b> You told a chat something wrong, and it told others</summary>

Right-click the sentence. The map shows who has these words and how they got there, and you correct all of them at once. It finds the same words, not the same thing said differently.

![The map for the words "5 m/s": three chats have them, one may have them, with the way they went](docs/look-heard.png)

</details>

<details><summary><b>Many agents</b>: teams, and the names of those that went silent</summary>

Before one turn of a Claude chat starts its 100th agent, the app asks you.

![A chat with 85 agents in two teams; the ones that went silent stand there by name](docs/look-agents.png)

</details>

- **Your own terminal**: [`flockwork claude`](docs/interface.md#the-flockwork-command-a-chat-in-your-own-terminal) or `flockwork agy` opens a chat there and in the app at once. **Continue here** goes on in the app with a chat that you started outside it.
- **Messages**: one quiet line shows who wrote to whom last. A press lists all of them, with the answers and who still waits.
- **Night mode**: chats go on while you sleep. It presses no **Allow** and merges nothing, and Home says what happened.
- **Runs from scripts**: when a chat starts `claude -p` or `agy -p`, also in the background, that run shows under it.
- **Small window**: `⌘B` makes the app a [narrow list](docs/interface.md#the-small-window) beside your editor.
- **Local models**: a model on your Mac (Ollama) can answer the other chats. It gives no work.
- **Search**: `⌘K` finds chats, agents, branches and words in them.
- **Light**: with 18 played chats at work, 16 of them outside the app, it took about a fifth of one core on my Mac, and about 1 % at rest (31 December 2026).

## Try it

You need macOS 13 or newer, Node.js 22.16 or newer, git, and Claude Code, installed and signed in: `claude` (tested with `2.1.352`–`2.1.358`); `agy` (`1.6.0`–`1.6.7`) is optional, for Gemini. `2.1.355` and `2.1.356` were not tried, nor were `1.6.5` and `1.6.6`.

```sh
git clone https://github.com/hakangulcu/flockwork.git
cd flockwork
npm install
npm run app -- --demo    # look around with invented data: nothing runs, nothing is spent
npm run app              # the app with your own chats
```

The first start also downloads Electron (about 100 MB). To update: `git pull && npm install && npm run open`.

## What it does not do

- **It has no installer.** You run it from source, on a Mac only.
- **It works with Claude Code and Gemini only.** The code for Codex and Grok is switched off.
- **It is not a sandbox.** New chats start in **Auto**, which does not ask you before each command. Choose **Ask first** if you want that. Chats that only read can still change files with a shell command.
- **It does not lead your chats.** You and your chats do. There is no limit on what they spend, so keep an eye on what is left.

## Your data

There is no server, no sign-up and no telemetry. What the app keeps stays on your Mac, and it stores no passwords or tokens. Your chats talk to Anthropic and Google through your own `claude` and `agy`, and the app asks GitHub with your own `git` and `gh`. Before you press **Trust** for a project, the app runs nothing of its repository.

**What the app asks a model by itself:** only what you may not have heard. That question gets the reports, your words, the change and the commands of that work. It runs on the Claude account of the chat that leads it, costs about $0.40 at list price for a usual branch, and runs at most 20 times a day. You can change that number or switch it off in **Settings > Chats**.

[Where everything lies, and how to remove it](docs/setup-and-accounts.md#where-your-data-lives)

## Docs

- [Screens, map, terminals and shortcuts](docs/interface.md)
- [How chats, branches and git work](docs/chats-and-tasks.md)
- [Setup, accounts, data and removal](docs/setup-and-accounts.md)
- [A record of the work, as files](docs/record.md), and [company rules](docs/company-rules.md)
- For people who change the code: [AGENTS.md](AGENTS.md), [the real test](docs/real-test.md), [the show run](docs/show-run.md), [the load test](docs/load-test.md), [does the engine still do the same?](docs/same.md), [Codex, switched off](docs/codex.md)

## Take part

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md), or write to me at [cshakangulcu@gmail.com](mailto:cshakangulcu@gmail.com). Report a security problem in private, as [SECURITY.md](SECURITY.md) says. Flockwork is young, changes fast, and is the work of one person with Claude.

## Licence

[MIT](LICENSE). Flockwork is not made, supported or approved by Anthropic or Google. Claude, Claude Code, Gemini and Antigravity are names of their owners.

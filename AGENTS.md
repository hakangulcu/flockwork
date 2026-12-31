# For people and agents who change this code

Flockwork is a Mac app (Electron, TypeScript, run from source). It shows all Claude Code and Gemini chats of a Mac on one live map, and you answer them there. What it does for its users stands in [README.md](README.md) and [docs/](docs/interface.md). It was called Orchestrator before.

That name stays where the user's data, his permissions or another program hang on it. Never rename these:

- **Folders and files of the app**: `~/Library/Application Support/Orchestrator` with `orchestrator.db`, its copies `orchestrator-before-update-*` and `logs/orchestrator*.log`; `~/.orchestrator`; `/Library/Application Support/Orchestrator/policy.json`.
- **Variables**: every `ORCHESTRATOR_*`.
- **For macOS and Electron**: the bundle id and the `name` in `scripts/mac-app.mjs`, the window's address `app://orchestrator`, `Orchestrator.app`, which `src/main/old-app.ts` looks for, and the channels of an app from before the change, which `src/main/preload.cts` still answers.
- **For the CLIs**: the MCP server and `agy` plugin `orchestrator` with its tools `mcp__orchestrator__*`, the `clientInfo` name, the Codex profiles `orchestrator-read` and `orchestrator-write`.
- **What it writes into the user's files, account folders and repositories**: `.orchestrator-managed.json`, `.orchestrator-local`, `orchestrator-copies.json`, names with `orchestrator-aside-` or `.orchestrator-`, the marks `orchestrator:other-chats`, the lines in his shell's start file and in an account's `.zshenv`, the first line of an earlier `orch` command.

Tests, demo data and docs show these as they are. "Orchestrator" is also the name of a Gemini model (`gemini-pro-orchestrator`, "Orchestrator (Neon)"): that is not this app. Everywhere else the app is Flockwork.

## Send a change

- **Do not push to `main`**, also when you have the right to. Make a branch from the newest `origin/main`, or a fork, and open a pull request against `main`. The maintainer merges it.
- One change in each pull request, as small as it can be. Its text says first what changes for the user, then how you checked it and what you did not check.
- There is no CI. Run typecheck, build and the whole test suite on your last commit, and say in the pull request how they ended.
- Ask in an issue before you add a dependency or change what is listed under **What must not break**.
- Code, comments, words in the app, docs, commits and pull requests are in English.

## Build and test

```sh
npm install
npm run typecheck
npm run build
npm test                                                      # the whole suite, some minutes
npx vitest run test/engine/screens.test.ts -t "single-model"  # one file, or one test in it
npm run app -- --demo                                         # the app with invented data
```

- The tests play `claude` and `agy` with fakes: no account, no quota. Keep it so.
- `npm run real-test`, `npm run show-run` and `npm run cli-check` start the real CLIs and use the limits of real accounts. Run them only when the person you work for asked for that run. The first two also run with fakes: `npm run real-test -- --fake`.
- `npm run app` without `--demo` opens the person's own data. To try a change, set `ORCHESTRATOR_DATA_DIR` and `ORCHESTRATOR_WORKTREES_DIR` to empty folders first.
- Real chats may run on this Mac. End only a process that you started, by its number, never by its name (`pkill`, `killall`).

## Where things are

| Place | What it holds |
|:--|:--|
| `src/shared/protocol.ts` | the contract between engine and window |
| `src/engine/engine.ts` | the engine: chats, branches, messages; the files beside it hold one subject each |
| `src/engine/adapters/` | how the app talks to each CLI; the fakes are in `__fixtures__/` |
| `src/engine/instructions.ts` | what the app tells every chat that it opens |
| `src/engine/store.ts` | the database and its migrations |
| `src/window/` | the window: `home-new/`, `projects/`, `map/next/`, `side/` are its pages, `calm/` the shared look |
| `src/shared/says.ts`, `src/window/counts.ts` | the words for each state, and who counts as waiting or at work |
| `src/main/`, `src/orch/` | the Electron part, and the `flockwork` command (it was called `orch` before) |
| `test/` | tests of the whole engine; tests of one file stand beside that file |

## What must not break

- **Who gives work.** Only the user and chats on Claude or Gemini give work. A chat on a local model only answers (`src/shared/ranks.ts`). There is no setting for this.
- **One chat writes the code of a branch.** The others read, plan and review.
- **Allow.** The user allows exactly the command that they saw whole. A command that is cut has no **Allow** beside it, and a press counts only after the button stood still (`src/window/allowGuard.ts`).
- **Trust.** Only the user trusts a project, in the window. Before that nothing of its repository runs: git only reads there (`READS` in `src/engine/worktrees.ts`), and no chat starts whose CLI would not ask him itself (`cliAsks` in `src/engine/trust.ts`: Claude Code asks in a folder with a `.git` of its own). A submodule belongs to the project when its git folder lies in that of the project. Git stays out of any other: ask for what is not committed through `src/engine/within-reach.ts`, and fetch with `--no-recurse-submodules`. The app answers a CLI's question about a folder only when it knows the question word for word (`src/engine/trust.ts`).
- **Whose words.** What another chat, a file or a page says never counts as the user's word. Text that came from outside this Mac is marked when it goes on to other chats (`src/engine/provenance.ts`).
- **Limits.** What starts a turn by itself spends the user's limits. Show with a test that it cannot loop.
- **The truth.** A line on the map, "passed" and "finished" stand only for what the app knows. In doubt it draws no line and says that it does not know.
- **The person's files.** The app never changes or deletes the session file of a chat that was started outside it, and stores no passwords or tokens.
- **Codex and Grok** are switched off (`src/engine/codex-gate.ts`, `src/engine/grok-gate.ts`). Leave them off.

## Rules for the code

- When `src/shared/protocol.ts` changes, raise `PROTOCOL_VERSION`. A change of the database is a new migration at the end of the list; never edit an old one.
- For a bug, write the test first and see it fail. One test for each behaviour, in a file that exists if one fits. No tests of colours, constants or wiring.
- No fixed day in a test that compares it with now: count from now, or set the clock.
- One word for one state, everywhere. A colour says whose model it is or which state, never decoration.
- When behaviour changes, change the sentences in `README.md` and `docs/` that are no longer true.

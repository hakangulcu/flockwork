# The real test

For people who change the code. `npm test` uses fake CLIs. This test uses the real ones: fifteen chats on the cheapest models do small jobs in three small repositories, and at the end a check says whether the app showed the truth. It spends the limits of your accounts, so nothing runs it but you.

```bash
npm run real-test -- --fake --dir ~/flockwork-real-test-1                             # the whole of it with fake CLIs: no account, no quota
npm run real-test -- --accounts ~/real-test-accounts.json --dir ~/flockwork-real-test-2
```

The accounts file names two Claude accounts and one Gemini account, by name and folder only (`null` is the CLI's default folder):

```json
[
  { "name": "Claude Work", "provider": "claude", "configDir": null },
  { "name": "Claude Personal", "provider": "claude", "configDir": "~/.claude-personal" },
  { "name": "Gemini", "provider": "gemini", "configDir": null }
]
```

- **Before it starts** it shows the accounts, their limits now, the models, the number of turns and the brake, and waits until you type `yes`. No chat runs before that.
- **An app of its own.** It starts the built engine on a data folder inside `--dir`, with a window at an address that it prints.
- **Your running app** gets nothing from the test, but it looks for open chats by itself. So it shows the Claude chats of this run and their folders too, and keeps them in its data. If you do not want that, switch "Chats that are open in your terminals show here" off in it for the time, or quit it.
- **Take a new folder for each run.** In the folder of an earlier run the CLIs know the projects and do not ask whether you trust them. Then the app may show no question, and the run ends after 2 minutes, because the project with the branch needs your Trust.
- **You press `Trust` once for each project**, three times and all at the beginning, in that window. The test names the chats that wait and never presses it for you. For the project with the branch a chat without an order asks first, and leaves when you have answered: a branch needs your trust before it starts. A `Trust` that you do not press within 10 minutes ends the run, before any order went out.
- **Fifteen chats, five in each project**: five on each Claude account, four on Gemini, one on the made-up account. The script opens ten. Three of them, one on each account, are told to open the other five with the app's tool `open_chat`, with the account, the model and the effort in their order. They give each its first job and wait for the answer. A chat that comes on another model than planned, or that nobody asked for, is stopped at once, and the report names it.
- **Every chat starts at least two subagents**, and in five chats, on all three accounts, subagents start subagents. A model cannot be forced to. So the script looks in the CLIs' files, and a chat that started fewer than two gets that part of its order once more, in stricter words. So does a master that opened no chat. What is still missing then, the table names.
- **Trust again.** The five start in projects that you have trusted by then, one of them on an account that is new in that folder. If one asks you, that is a fault.
- **Made to be watched.** Each subagent works about 30 to 45 seconds, one below another subagent 20 to 30: it reads a file, waits with `node wait.mjs`, reads the next. Those that a chat starts side by side wait for different times, but for the two halves in "Tool checks". A chat that another one asks takes 10 to 20 seconds before it answers. No Gemini chat gets a command to run, as `agy` may ask before one: its subagents read five or six files, one at a time, which takes 20 to 30 seconds. All ten chats begin at once, then each project goes on for itself, one case after the other. The map writes the names and steps of the subagents of one chat in each project, and of the others only how many work: open a project, and it is the chat with the most at work there, or click on another one.
- **Turns.** The plan needs about 53. Claude Code starts subagents in the background by itself, and each report then wakes the chat for a turn more. One case keeps that, because it is what users have; the other orders ask for `run_in_background: false`. If the model ignores that everywhere, the run takes about 87 turns. The table counts the turns that a report woke.
- **The brake.** At most 100 turns (`--turns`), counted from the CLIs' files, so with the chats in the terminal and by a command. And at most 10 points of any limit more than at the start (`--points`), whatever used them: the Gemini chats alone take about 2. Both are checked before each order and all the time between. A reading of the limits that is older than 11 minutes while chats work also stops the run. At the brake all chats stop. Ctrl+C does the same. No order goes out twice. In a run that was stopped, the check does not judge what is missing from the last 15 seconds before the stop.
- **A stop in the middle.** "Lib reader" stands under "Lib lead". While a command of 95 seconds runs in it, the script writes to it as you, and then "Lib lead" ends its turn with the app's tool `interrupt`. The command must end within seconds, your message must be answered once, in the next turn, and nothing of the stopped order may go on, neither on the map nor in the CLI's file.
- **An order that takes longer than 10 minutes** (the longest one of the plan needs about 4) is given up: its chat is stopped, and the case is "not done". While a chat asks you something, this time stands still for all of them.
- **A question that you do not answer** ends the run too: when none was answered for 30 minutes, all chats stop, and the report says which chat waited for what. Each answer of yours gives it 30 minutes more.
- **The limit is made up.** One Claude account is a folder inside `--dir` whose settings send its CLI to a small server of the test, which answers as at a limit. The chat then goes on under your first Claude account.
- **The check** reads the session files that the CLIs wrote for these chats, and compares them with what a window gets from the engine: chats, subagents, messages, answers, steps, ends. Each fault has the chat, the time and the proof. "Not done" in the table means that a model did something else than it was told, or that the run was stopped: that says nothing about the app. The report also says which model answered in each chat, and names one that was not the planned one.
- **What does not end** gets a signal, if it is a process that this run started. The command of the chat whose process the script kills is ended by the script at once: that CLI cannot do it any more. The report names each of these, and what still runs.
- **Afterwards** `--dir` has `report.txt` and `report.json`. The report lists what stays on your Mac, with the commands to remove it. The test removes nothing.

While it looks for the chat that runs in a plain terminal, its app finds, shows and keeps only chats that work in a folder below `--dir`. Your other open chats are not in its window, its lists or its data (`ORCHESTRATOR_ONLY_CHATS_BELOW`, which only this test and the show run set).

What it used in the last run with real accounts, on 24 December, in which all 15 cases passed:

| Account | Turns | Subagents | Tokens | Limits |
| --- | --- | --- | --- | --- |
| First Claude account (Haiku) | 23 | 30 | 6.0 million, most of them read again from the cache | did not move |
| Second Claude account (Haiku) | 13 | 26 | 4.1 million, the same | did not move |
| Gemini (Helium, low) | 16 | 9 | 1.3 million | 1 % of a 5-hour limit |

Gemini has more turns than orders, because the reports of its subagents wake its chats. The waiting itself costs nothing. If all subagents go to the background, each Claude account reads some more, mostly from the cache.

The code is in `test/real/`: the chats, their orders and the cases in `plan.ts`, the reader of the CLIs' files in `files.ts`, the comparison in `check.ts`.

## After an update of a CLI: `npm run cli-check`

Run it when the app calls a CLI version untested. In a few seconds and without quota it compares the flags in the CLI's help, and the lines that your own chats of that version already wrote, with what the adapters read, and ends with a verdict per CLI. It shows names of fields and counts, never what your chats say.
"fine": `npm run cli-check -- --accept` adds the version to the tested ones in the source. "new things": see what they are for, then read them in the adapter or add them to `test/real/cli-shapes.ts`. "broken": the line names the field and our file that reads it. "cannot tell yet": your chats of that version did too little, and the line says what is missing, for example a command that a Gemini chat ran to its end.
It cannot see the CLIs' own screens and hooks. `--real` adds one small real turn for each CLI (it asks before each), and the real test above covers the rest.

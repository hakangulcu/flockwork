# The real test

For people who change the code. `npm test` uses fake CLIs. This test uses the real ones: ten chats on the cheapest models do small jobs in three small repositories, and at the end a check says whether the app showed the truth. It spends the limits of your accounts, so nothing runs it but you.

```bash
npm run real-test -- --fake --dir ~/orchestrator-real-test-1                             # the whole of it with fake CLIs: no account, no quota
npm run real-test -- --accounts ~/real-test-accounts.json --dir ~/orchestrator-real-test-2
```

The accounts file names two Claude accounts and one Gemini account, by name and folder only (`null` is the CLI's default folder):

```json
[
  { "name": "Claude", "provider": "claude", "configDir": null },
  { "name": "Claude Personal", "provider": "claude", "configDir": "~/.claude-personal" },
  { "name": "Gemini", "provider": "gemini", "configDir": null }
]
```

- **Before it starts** it shows the accounts, their limits now, the models, the number of turns and the brake, and waits until you type `yes`. No chat runs before that.
- **An app of its own.** It starts the built engine on a data folder inside `--dir`, with a window at an address that it prints.
- **Your running app** gets nothing from the test, but it looks for open chats by itself. So it shows the Claude chats of this run and their folders too, and keeps them in its data. If you do not want that, switch "Chats that are open in your terminals show here" off in it for the time, or quit it.
- **You press `Trust` once for each project**, three times and all at the beginning, in that window. The test names the chats that wait and never presses it for you.
- **Turns.** The plan needs about 41. Claude Code starts subagents in the background by itself, and each report then wakes the chat for a turn more. One case keeps that, because it is what users have; the other orders ask for `run_in_background: false`. If the model ignores that everywhere, the run takes about 78 turns. The table counts the turns that a report woke.
- **The brake.** At most 85 turns (`--turns`), counted from the CLIs' files, so with the chats in the terminal and by a command. And at most 8 points of any limit more than at the start (`--points`), whatever used them: the Gemini chats alone may take 3 to 5. Both are checked before each order and all the time between. A reading of the limits that is older than 11 minutes while chats work also stops the run. At the brake all chats stop. Ctrl+C does the same. No order goes out twice. In a run that was stopped, the check does not judge what is missing from the last 15 seconds before the stop.
- **A stop in the middle.** "Lib reader" stands under "Lib lead". While a command of 95 seconds runs in it, the script writes to it as you, and then "Lib lead" ends its turn with the app's tool `interrupt`. The command must end within seconds, your message must be answered once, in the next turn, and nothing of the stopped order may go on, neither on the map nor in the CLI's file.
- **An order that takes longer than 10 minutes** is given up: its chat is stopped, and the case is "not done".
- **The limit is made up.** One Claude account is a folder inside `--dir` whose settings send its CLI to a small server of the test, which answers as at a limit. The chat then goes on under your first Claude account.
- **The check** reads the session files that the CLIs wrote for these chats, and compares them with what a window gets from the engine: chats, subagents, messages, answers, steps, ends. Each fault has the chat, the time and the proof. "Not done" in the table means that a model did something else than it was told, or that the run was stopped: that says nothing about the app. The report also says which model answered in each chat, and names one that was not the planned one.
- **What does not end** gets a signal, if it is a process that this run started. The command of the chat whose process the script kills is ended by the script at once: that CLI cannot do it any more. The report names each of these, and what still runs.
- **Afterwards** `--dir` has `report.txt` and `report.json`. The report lists what stays on your Mac, with the commands to remove it. The test removes nothing.

While it looks for the chat that runs in a plain terminal, its app finds, shows and keeps only chats that work in a folder below `--dir`. Your other open chats are not in its window, its lists or its data (`ORCHESTRATOR_ONLY_CHATS_BELOW`, which only this test sets).

What it costs, from the number of steps (the fake run counts them) and the tokens of earlier small runs. The real test itself was not measured yet:

| Account | Turns | Subagents | Tokens | About |
| --- | --- | --- | --- | --- |
| First Claude account (Haiku) | 23 | 23 | 2 to 3.5 million, most of them read again from the cache | $0.10 to $0.20 at list price |
| Second Claude account (Haiku) | 10 | 24 | 1.5 to 3 million, the same | $0.10 to $0.20 at list price |
| Gemini (Helium, low) | 6 | 2 | 0.25 to 0.4 million | $0.40 to $0.60 at list price, 3 to 5 % of a 5-hour limit |

If all subagents go to the background, each Claude account reads up to 4 million tokens, still for less than $0.20. What share of a Claude limit this is, nobody has measured.

The code is in `test/real/`: the chats, their orders and the cases in `plan.ts`, the reader of the CLIs' files in `files.ts`, the comparison in `check.ts`.

## After an update of a CLI: `npm run cli-check`

Run it when the app calls a CLI version untested. In a few seconds and without quota it compares the flags in the CLI's help, and the lines that your own chats of that version already wrote, with what the adapters read, and ends with a verdict per CLI. It shows names of fields and counts, never what your chats say.
"fine": `npm run cli-check -- --accept` adds the version to the tested ones in the source. "new things": see what they are for, then read them in the adapter or add them to `test/real/cli-shapes.ts`. "broken": the line names the field and our file that reads it.
It cannot see the CLIs' own screens and hooks. `--real` adds one small real turn (it asks first), and the real test above covers the rest.

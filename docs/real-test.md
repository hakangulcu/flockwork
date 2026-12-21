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
- **An app of its own.** It starts the built engine on a data folder inside `--dir`, with a window at an address that it prints. Your running app is not touched.
- **You answer the trust questions**, up to eight and all at the beginning, in that window. The test names the chats that wait and never answers for you.
- **The brake.** At most 60 turns (`--turns`), and at most 5 points of any limit more than at the start (`--points`), whatever used them. Both are checked before each order and all the time between. At the brake all chats stop. Ctrl+C does the same. No order goes out twice.
- **The limit is made up.** One Claude account is a folder inside `--dir` whose settings send its CLI to a small server of the test, which answers as at a limit. The chat then goes on under your first Claude account.
- **The check** reads the session files that the CLIs wrote for these chats, and compares them with what a window gets from the engine: chats, subagents, messages, answers, steps, ends. Each fault has the chat, the time and the proof. "Not done" in the table means that a model did something else than it was told, or that the run was stopped: that says nothing about the app.
- **Afterwards** `--dir` has `report.txt` and `report.json`. The report lists what stays on your Mac, with the commands to remove it. The test removes nothing.

While it looks for the chat that runs in a plain terminal, its app also shows your other open chats of these accounts and keeps a copy of their text in `--dir`.

What it costs, from the number of steps (the fake run counts them) and the tokens of earlier small runs. The real test itself was not measured yet:

| Account | Turns | Subagents | Tokens | About |
| --- | --- | --- | --- | --- |
| First Claude account (Haiku) | 12 | 23 | 2 to 3 million, most of them read again from the cache | $0.10 to $0.20 at list price |
| Second Claude account (Haiku) | 10 | 24 | 2 to 3 million, the same | $0.10 to $0.20 at list price |
| Gemini (Helium, low) | 6 | 2 | 0.25 to 0.4 million | $0.40 to $0.60 at list price, 3 to 5 % of a 5-hour limit |

Gemini can come close to the default brake of 5 points: `--points 8` gives it room.

The code is in `test/real/`: the chats, their orders and the cases in `plan.ts`, the reader of the CLIs' files in `files.ts`, the comparison in `check.ts`.

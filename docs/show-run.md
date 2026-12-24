# The show run

For people who change the code or show the app. Fourteen chats do developer work in three invented projects: an online shop, its pages and its help pages. It is made to be filmed, so the map shows what the app is for. `docs/real-test.md` is its sister: that one looks for faults, this one shows the product.

```bash
npm run show-run -- --fake --dir ~/orchestrator-show-1                                 # the rehearsal: no account, no quota, about 3 minutes
npm run show-run -- --accounts ~/real-test-accounts.json --dir ~/orchestrator-show-2   # with your accounts
```

The accounts file is the one of the real test. For the chat on a local model, Ollama must run and have the model (`--local`, `qwen3.5:4b` by itself). The script starts no Ollama and gets no model: it says which command helps.

What the map shows, in `test/show/plan.ts` with the words that each chat gets:

- **Code guide**, a shared chat, reads the Shop API once with five subagents. The implementers of all tasks ask it, also from the other projects.
- **Leads** open their implementer and reviewer themselves, on the other accounts: Claude asks Claude, Claude asks Gemini, Gemini asks Claude.
- **Lead** asks you something. The script answers after 12 seconds, as you would in the window.
- **The limit is made up**: "Claude Extra" is a folder inside `--dir` whose settings send its CLI to a small server of the script, which answers as at a limit. The move of its chat to your second Claude account is real.
- **Small jobs** runs on the model on your Mac and writes a release note. It only answers.
- **Nightly import** starts in a plain terminal, and the app finds it with its subagents.
- **Two tasks are merged** when `npm test`, run by the script, is green in their worktrees.

How it runs:

- It says first what it will do, and starts when you type `yes`. Its app has its own data in `--dir`, and a window at an address that it prints. That window is what you film. It stays open for 20 seconds after the last event.
- A small model may leave out a step. The script then reminds that chat once, in your name. What is still missing, the report names.
- A chat that nobody planned, or on another model, is stopped at once. All chats stop at 140 turns (`--turns`), when an account has used 10 points more of a limit than at the start (`--points`), and at Ctrl+C.
- **Trust**: the script never presses it. In a new folder the app asks you once for each of the three projects, all at the beginning: their tasks start after that. To be asked less, use the folders of an earlier real test: move out all of its `--dir` but `limited-account`, and name them with `--folders lib,tool,texts`. They take the place of the shop, its pages and its help pages.
- Your own running app finds the Claude chats of this run too. Switch "Show the chats that are open on this Mac" off in it for the time, or quit it.

Afterwards `--dir` has `report.txt` (scenes, steps left out, turns, tokens and limits, models that answered, what stays on your Mac) and `scenes.json`: each thing that happened, with its time and the seconds since the start, to cut the film by.

What it costs: the plan has about 40 turns and 20 subagents, on Haiku and Gemini Helium with low effort. It has not run with real accounts yet, so there is no measured number. The real test, with more subagents, took about 1 point of a 5-hour limit on 23 December.

# The show run

For people who change the code or show the app. Chats do developer work in invented projects. It is made to be filmed, so the map shows what the app is for. `docs/real-test.md` is its sister: that one looks for faults, this one shows the product, and says at its end whether the app showed the truth.

There are two shows. **The shop** is the one that starts by itself: thirteen chats in an online shop, its pages and its help pages. **The flock** (`--show flock`) is the app at full work: twenty-one chats in four invented apps, and more than fifty subagents at once in one of them.

```bash
npm run show-run -- --fake --dir ~/orchestrator-show-1                                 # the rehearsal: no account, no quota, about 3 minutes
npm run show-run -- --accounts ~/real-test-accounts.json --dir ~/orchestrator-show-2   # with your accounts
npm run show-run -- --show flock --fake --dir ~/orchestrator-show-3                    # the flock, the same two ways
```

The accounts file is the one of the real test. For the chat on a local model, Ollama must run and have the model (`--local`, `qwen3.5:4b` by itself). The script starts no Ollama and gets no model: it says which command helps.

## The shop

What the map shows, in `test/show/plan.ts` with the words that each chat gets:

- **Code guide**, a shared chat, reads the Shop API once with five subagents. The implementers of all branches ask it, also from the other projects.
- **Leads** open the chats that work for them, on the other accounts: Claude asks Claude, Claude asks Gemini, Gemini asks Claude. Only "Page implementer" is opened by the script.
- **Lead** asks you something. The script answers after 12 seconds, as you would in the window.
- **The limit is made up**: "Claude Extra" is a folder inside `--dir` whose settings send its CLI to a small server of the script, which answers as at a limit. The move of its chat to your second Claude account is real.
- **Small jobs** runs on the model on your Mac and writes a release note. It only answers.
- **Nightly import** starts in a plain terminal, and the app finds it with its subagents.
- **Two branches are merged** when `npm test`, run by the script, is green in their worktrees.

## The flock

Its plan is `test/show/flock.ts`. A small model follows it, so each step is written out: the chats of a lead find theirs in `plans/<task>.md` of their repository, with the code that they put in.

- **Mosstrail**, hiking maps, has four branches at once, each with a lead, somebody who writes or scouts, and a reviewer, on both Claude accounts and Gemini. "Faster trail search" is under review, "Offline maps" gets a fault mended that its reviewer found, "Share a route" is being written, and "Rain on the route" only reads. A shared **Code guide** answers all of them.
- **Suppershelf** (recipes), **Starporch** (the sky tonight) and **Joglark** (running) have one or two smaller pieces of work each. In Starporch the model on your Mac writes a note, and in Joglark a chat asks you something.
- **The peak**: the subagents walk trails, cook and watch the sky in small programs of the repositories (`sim/`), which take their time and cost no tokens. When fifty of those in Mosstrail have worked for 50 seconds, or their number has not grown for 45 after the last order, the script writes the file `evening` into `--dir`, and all of them come home. It does so at the latest 210 seconds after the orders.
- **Then** the script answers the question and merges four branches, each after its tests are green. "Planets of tonight" stays ready to merge, so Home has something in each group.

## How it runs

- It says first what it will do, and starts when you type `yes`. Its app has its own data in `--dir`, and a window at an address that it prints. That window is what you film. It stays open for 20 seconds after the last event.
- A small model may leave out a step. The script then reminds that chat once, in your name. What is still missing, the report names.
- A chat that nobody planned, or on another model, is stopped at once. All chats stop at 140 turns, in the flock at 160 (`--turns`), when an account has used 10 points more of a limit than at the start, in the flock 12 (`--points`), and at Ctrl+C.
- **Trust**: the script never presses it. In a new folder the app asks you once for each project, all at the beginning: their branches start after that. Take new folders: in those of an earlier run the CLIs do not ask, and the run ends after 2 minutes, because each project with a branch needs your Trust. A Trust that you do not press within 10 minutes ends it too, before any order went out.
- **Any other question** of a chat waits for you, but for the one in the plan, which the script answers. When none was answered for 30 minutes, the run ends, and the report says which chat waited for what.
- Your own running app finds the Claude chats of this run too. Switch "Chats that are open in your terminals show here" off in its Settings for the time, or quit it.

Afterwards `--dir` has `report.txt` (scenes, steps left out, turns, tokens and limits, models that answered, whether the app showed the truth, what stays on your Mac), `check.json` (that last comparison) and `scenes.json`: each thing that happened, with its time and the seconds since the start, to cut the film by.

## Did the app show the truth?

At the end the script compares what a new window gets from the app with the files that the CLIs wrote, by the check of the real test (`test/real/check.ts`), and with git (`test/show/check.ts`). Each difference is a line in the report, and the run ends with an error.

- From the CLIs' files: which chats there are and on which account, who opened whom, the state of each at the end, all subagents with their chat and state, all messages and answers between chats, each step, and in Claude chats whether it failed, the last words of each chat, and that each message of the user arrived once.
- From git: the commits of each branch, and whether its work is in `main`.
- Not compared: how the app looked while the chats worked, only what it has at the end; what the map draws; the tests, which the script runs itself before a merge. With `--fake` also the chat on the local model, whose fake writes no file.

## What it costs

- The shop's plan has about 40 turns and 15 subagents, on Haiku and Gemini Helium with low effort. It ran once with real accounts, on 23 December: 51 turns and 52 subagents, as chats started more than the plan names. It read and wrote 6.3 million tokens on the first Claude account, 7.4 on the second and 0.5 on Gemini.
- The flock ran twice with real accounts, on 24 December, with the same models. The first run took 174 seconds from the start to the last merge, 45 turns, 91 subagents, 54 of them at once in Mosstrail. It read and wrote 8.8 million tokens on the first Claude account, 6.9 on the second and 2 on Gemini, most of them read again from the cache. No weekly limit went up, and the 5-hour limit of Gemini went from 1 to 2 %. Those of the Claude accounts began anew during the run, so what it took of them is not known. In the second run 91 subagents worked again, but only 44 of them at once, so the peak was missed.

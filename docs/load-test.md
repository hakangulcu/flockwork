# The load test

For people who change the code. It runs the built app, engine and window, with many chats at once, and says how fast the map follows them, how much the app costs, and whether every message, chat and agent is there once and right.

```sh
npm run build
npm run load -- --chats 20 --agents 100 --minutes 2     # small: about 5 minutes in all
npm run load                                            # 200 chats, 1,000 agents at work at once, 5 minutes
```

The CLIs are played by the test, so it costs no quota. It has a home, a data folder and repositories of its own in a folder for temporary files, never shows a window, and does not touch the app you have open. It is not part of `npm test`.

| Option | Default | |
|---|---|---|
| `--chats` | 200 | 65 % chats of the app, 25 % in terminals, 10 % that a command starts (at least 5) |
| `--agents` | 1000 | how many agents work at the same time, at most 50 under one chat and three levels deep |
| `--minutes` | 5 | how long they work; the start, the last turns and the comparison come on top |
| `--idle` | 60 | seconds in which nothing happens, to measure the app at rest |
| `--seed` | 1 | the same seed makes the same chats and the same choices; the moments still differ a little |
| `--out` | `out/load-<time>.json` | all numbers |
| `--keep` | off | keeps the run's folder, with the app's log and database |
| `--max-gb` | 8 | the brake: it stops when its processes use more memory |

It also stops when the disk has less than 10 GB free. However it ends, it ends every process it started and says so. The exit code is 0 only when all targets are met.

## What happens in it

Three projects with six tasks each, on two Claude accounts and one Gemini account. Every chat does a step of 1 to 5 seconds after the other, some with 100 KB or 1 MB of output. The chats ask and tell each other all the time, also in a circle, and also chats that work, are at their limit or are stopped. At a known share of the time: many chats start at once, a CLI dies, the window is closed and opened, the user stops a chat, an account reaches its limit and its chats move, a session file gets a broken line and another one is cut, the engine is killed, a terminal is closed.

## What it compares

- **Delay**: from the moment a chat or an agent begins a step until that step, or a newer one, stands on the map of the project in front.
- **Pauses**: gaps between two frames and long tasks in the window; a timer that comes late in the engine. A block of the engine with little work in it was a wait: for the disk, for a process to start, or for a Mac that is too busy.
- **Truth**: the test writes down what it did (`played.mjs`) and compares it with the app's messages, its events and the cards on the map (`truth.mjs`). Each fault names the chat, the message and the time. To follow one, run with `--keep` and search the run's folder for its mark, for example `M-12 `: it stands in the session files and in the database.

Close other heavy programs first: on a busy Mac the delays are not the app's own. The report says how long the test itself stood still.

## What it cannot say

The window is never shown, so what the screen itself costs is not in the numbers. Chats on Gemini's own screen are not played: Gemini chats of the app run without one here. The CLIs only write what the test knows of the real ones.

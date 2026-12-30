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

Three projects with six branches each, on two Claude accounts and one Gemini account. Every chat does a step of 1 to 5 seconds after the other, some with 100 KB or 1 MB of output. The chats ask and tell each other all the time, also in a circle, and also chats that work, are at their limit or are stopped. At a known share of the time: many chats start at once, a CLI dies, the window is closed and opened, the user stops a chat, an account reaches its limit and its chats move, a session file gets a broken line and another one is cut, the engine is killed, a terminal is closed.

The user goes from project to project meanwhile, to **All projects** and to Home. On a map he does one of three things in turn: he presses the card of the chat with most agents, so that it opens at the side and its agents unfold; he looks at all of the map with **Fit**, small when it is large; or he opens a chat, closes it, moves and zooms the map for four seconds and presses **Fit**. On the other two pages he scrolls.

It measures the look that is on by default. The earlier look (**Settings, Look**) is not measured any more.

## How it reads the map

The map is painted on a canvas. The test reads it in two ways, and the app has no code for either (`page.js`):

- **What is painted**: each word that the map writes on its canvas, and on which card. So a delay ends with the picture that shows it, and only cards in the window count.
- **What is said**: the names of the buttons that lie over the map for the keyboard and for screen readers. They name every chat of the project, also those outside the window, but the app renews them only when the map comes to rest. They serve for the comparison at the end. While the chats work, the report says how many of the painted cards had a button with another number of agents, and for how long.

## What it compares

- **Delay**: from the moment something begins until the map of the project in front shows it, or something newer: the number of agents of a chat at work, on its card, and the step of a chat or an agent. The map writes a step only where it has room and nothing better to say: on the card of a chat that has said nothing yet, and beside some agents. So a step counts only when the step before it stood there; the report says how many were left out for this. Nothing counts while another page or project is in front, while the card is outside the window, or while the chat is open and its agents stand beside it by name instead of a number. 95 % of all have to come within one second, and 95 % of each kind within two, which is what [the docs of the map](interface.md#live-subagents) say of chats in terminals.
- **What never came, or stood there wrongly**: whatever did not come although its card was in the window for five seconds or more is a fault, and so is an agent that stands beside its chat for that long in a state that it does not have, or twice.
- **Pauses**: gaps between two frames and long tasks in the window; a timer that comes late in the engine. If the window drew almost no frames, the report says "not measured", and that is a miss. The map, **All projects** and Home have their own numbers: frames a second, the longest pause, the long tasks, and how soon the page stood there after the key. A block of the engine with little work in it was a wait: for the disk, for a process to start, or for a Mac that is too busy.
- **Truth**: the test writes down what it did (`played.mjs`) and compares it with the app's messages, its events and the pages (`truth.mjs`). When all is done it looks at each project. Each chat must be on the map once, at rest, under the user or not, and lead as many chats as it opened; where it says how many agents finished, the number must be right; each agent that stands there must be one of its own and have ended. With **Fit** each chat must have one card in the window, or be counted at its edge. In **All projects** each branch with chats, and each chat outside a branch that no other chat opened, must have one row in its project, and neither that page nor Home may say that somebody works. After the new start it compares the maps once more. Each fault names the chat, the message and the time. To follow one, run with `--keep` and search the run's folder for its mark, for example `M-12 `: it stands in the session files and in the database.

Close other heavy programs first: on a busy Mac the delays are not the app's own. The report says how long the test itself stood still.

## What it cannot say

The window is never shown, so what the screen itself costs is not in the numbers. It reads words, not lines: which chat leads which stands on the map as a line, so there it checks only the number, and the parent in what the engine says. It does not see whether one thing covers another. How fast **All projects**, Home and the side follow is not measured, only how smooth the window stays there; at the end the first two are compared, the side is not. Chats on Gemini's own screen are not played: Gemini chats of the app run without one here. The CLIs only write what the test knows of the real ones.

The line that a chat writes right after its session file was cut goes onto the half line that is left, so nobody can read it. The app has to say that it could not read a part.

## Long chats

```sh
npm run build
node test/load/long.mjs --walk
```

It makes a database with three chats of made-up work (200, 5,000 and 50,000 lines), opens each in the hidden window, and says how long that took, how much the engine sent, how long the engine and the window stood still, and what the window holds. With `--walk` it then scrolls up through the last one while the chat writes and the connection breaks once, and says how far the text jumped and whether anything was missing, doubled or out of order. About a minute.

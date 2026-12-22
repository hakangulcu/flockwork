# A record of the work

Who gave which work to whom, when, on which account, and what came of it: as two files that you can keep, read or give to somebody.

**Write a record…** is in the **⋯** menu of a task, in the menu of a project (right-click its tab) and at the end of **Settings** (everything). You choose the time and the folder. The app writes two new files there, never over one that exists, says where they are, and sends them nowhere:

- `record-<name>-<from>-to-<to>.md`, to read: a sum per account, then each task with its orders in order of time.
- The same name with `.jsonl`, for programs: one fact on each line, as described below.

## What is in it

- **Orders**: what you asked a chat, what chats asked or told each other, and chats that a command of a chat ran. For each: who gave it to whom, the account and model, how it ended, how long it took from start to result, its tokens, its agents, how many files it changed, how many commands it ran, and which of them commit, merge or push. An order counts at the time it was given, with all that came of it later.
- **Chats that a chat opened**, and **merges** of a task's branch into its base branch.
- **With the texts**, only when you tick it: the orders and answers, the names of agents, the commands and the file paths. Without it the files have names (of accounts, projects, tasks, chats, models and branches), times, counts and tokens.
- **Tokens, keys and environment values never.** The app takes out what it knows by its form or by the name in front of it, such as `TOKEN=…` or `password: …`. A password in the middle of a sentence looks like any other word, so read a record with texts before you give it to somebody.

## What is left out

- **An account that you keep separate, and a project that you removed**, unless you choose them by name. This also holds for an order between such a chat and another one. The files say how many accounts and projects are left out, not which.
- **What the app does not have.** It keeps its copy of a chat in a terminal for 14 days after you closed it, and only the last part of a long one.
- Your own shell commands (`!command`), questions and permissions, and what was only read.

## What it says when the app does not know

- **Tokens not reported**: the CLI said nothing, as for every chat outside the app, or the order was read in the middle of other work and is counted there. **At least**: one of its turns did not say.
- **Model not recorded**: turns from before this version, and turns outside the app, do not say their model. The files have the model that the chat is on now, as `modelNow`.
- **An account that is not known any more**: the chat moved more than once, and the order is older than its last two moves.
- **Probably**: the app is not sure which chat started this one with a command.
- **Not done**: it was stopped, or the app did not see its end.
- Files that a command changed are not counted, because only edit tools report them.

## The lines of the `.jsonl` file

Version 1. Each line is a JSON object, and `fact` says what it is. Times are UTC, durations milliseconds. An unknown value is `null`. The ids are the app's own and hold across records. The first line is `record`; the last one is `end`, and a file without it is not whole. New fields can come without a new version; a version goes up when a field changes its meaning.

| `fact` | Fields |
|---|---|
| `record` | `version`, `writtenAt`, `of` (`task`, `project` or `everything`) and its `id`, `from`, `to`, `texts`, `leftOut` (how many `accounts` and `projects`) |
| `account` | `id`, `name`, `provider` |
| `project` | `id`, `name`, `removed`; with texts `path` |
| `task` | `id`, `name`, `project`, `status`, `branch`, `base`, `createdAt` |
| `chat` | `id`, `name`, `account` and `modelNow` (as of now), `project`, `task` (`null`: outside tasks), `outside` (the app only shows it), `removed` |
| `order` | `id`; `kind`: `order` (from the user, or the app itself), `ask`, `tell`, or `command` (a command of a chat ran the other one); `at`; `by` (a chat, `user` or `app`); `to`; `partOf` (the order it was given for, when that is in the file); `probably`; `state`: `done`, `failed`, `stopped`, `working`, `waiting` or `queued`; `ms`; `tokens` (`input`, `output`, `atLeast`); `ranOn` (a list of `account` and `model`, in order); `fromSessionFile`; `whole` (`false`: too long, a part is missing); `notes`; with texts `text` and `answer` |
| `agent` | `order`, `kind`, `state`, `ms`; with texts `name` |
| `file` | `order`, `edits`, lines `added` and `removed`; with texts `path` |
| `command` | `order`, `runs`, `state`; with texts `command` |
| `git` | the same for a command that commits, merges or pushes, and `does`, for example `["commit", "push"]` |
| `opened` | `at`, `by`, `chat`; with texts `why` |
| `merge` | `at`, `task`, `branch`, `into`, `commit` (the last commit of its own) |
| `end` | `orders`, `tokens`, `ordersWithoutTokens`, `turnsWithoutOrder` (turns that the app found no order for; they are not counted) |

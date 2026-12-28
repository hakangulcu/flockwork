# A record of the work

Who gave which work to whom, when, on which account, and what came of it: as two files that you can keep, read or give to somebody.

**Write a record…** is in the **⋯** menu of a task, in the menu of a project (right-click its tab) and at the end of **Settings** (everything). You choose the time and the folder. The app writes two new files there, never over one that exists, says where they are, and sends them nowhere. If iCloud, Dropbox, Google Drive, OneDrive or Box keeps the folder in step, the dialog says so before you write, because that service then uploads the record:

- `record-<name>-<from>-to-<to>.md`, to read: a sum per account, then each task with its orders in order of time.
- The same name with `.jsonl`, for programs: one fact on each line, as described below.

While it writes, the files have hidden names that end in `.partial`. They get their own names when both are whole. When the app closes or something fails, they are removed. The last line of both files says that it is the end.

## What is in it

- **Orders**: what you asked a chat, what chats asked or told each other, and chats that a command of a chat ran. For each: who gave it to whom, the account and model, how it ended, how long it took from start to result, its tokens, its agents, how many files it changed, how many commands it ran, and which of them commit, merge or push. An order counts at the time it was given, with all that came of it later.
- **Chats that a chat opened**, and **merges** of a task's branch into its base branch.
- **With the texts**, only when you tick it: the orders and answers, the names of agents, the commands and the file paths. Without it the files have names (of accounts, projects, tasks, chats, models and branches), times, counts and tokens.
- **Names, without the texts.** Many chats and tasks are named after the first words of an order, or by the chat that opened or suggested them. Such a name does not come in: the chat is "A chat of 22 Dec, 13:05", the task "A task of 22 Dec, 13:05", and the task's branch is left out. A chat from outside the app keeps its name only when you or the CLI gave it a title and the app saw that; if the app cannot tell, the name stays out. The app compares a name with the first three orders of a chat, so a name that somebody made of a later order, or in other words, is not noticed.

## Passwords and keys in the texts

The app takes out what it can know as a secret, and when it is not sure it takes out more:

- what stands behind a name such as `password`, `pwd`, `passphrase`, `DB_PASS`, `token`, `api key`, `secret` or `şifre`, with `:` or `=`, in quotes, in JSON and in JSON inside a text, as a pair of `"name"` and `"value"`, in XML, and in the row or the column of a table;
- values of environment variables: `NAME=value`, `export`, `set -x`, `docker run -e`, `"env": { … }` and `env:` in YAML. Only in the body of a script (a heredoc for `python3`, `node` and the like, or what stands behind `python -c`) a call or a list in the same form, as `s=open(p).read()`, stays, without what may be a secret in it;
- passwords in commands (`curl -u`, `mysql -p`, `sshpass -p`, `docker login -p` and others), in addresses (`user:password@host`) and in `.netrc` lines;
- `Cookie`, `Set-Cookie` and `Authorization` lines, private keys, webhook addresses of Slack and others;
- keys with a known beginning (`sk-`, `ghp_`, `AKIA`, `whsec_`, `glpat-` and others), long strings of random letters and digits, and the values of the app's own environment that are named like a secret.

**It does not promise to find every secret.** A password in the middle of a sentence ("use hunter2 for the test server"), one in a picture, or one behind a name that the app does not know, looks like any other word. A key that is cut into pieces can stay too. Read a record with texts before you give it to somebody.

## What is left out

- **An account that you keep separate, and a project that you removed**, unless you choose them by name. What counts is the account at the time of the order, of the chat that gave it and of the one that got it, also when a chat moved to another account later. The files say how many accounts and projects are left out, not which.
- **The name, the branch and the merges of a task** in which a chat had a part that ever was on such an account, or when nobody knows any more who had a part. The same holds for the name of a chat that was once on one. The files say how many.
- **Orders whose account is not known**, while an account is kept separate: they may be from it. The files say how many, and the sums then say "at least".
- **What the app does not have.** It keeps its copy of a chat in a terminal for 14 days after you closed it, and only the last part of a long one.
- Your own shell commands (`!command`), questions and permissions, and what was only read.

## What it says when the app does not know

- **Tokens not reported**: the CLI said nothing, as for every chat outside the app, or the order was read in the middle of other work and is counted there. **At least**: one of its turns did not say.
- **Model not recorded**: turns from before this version, and turns outside the app, do not say their model. The files have the model that the chat is on now, as `modelNow`.
- **Account not known**: the chat is or was one of the Claude app, whose session file does not say for certain which account it uses. Or it moved more than once, and the order is older than its last two moves. While an account is kept separate, such an order is left out instead.
- **Delivered; what came of it is not known**: a chat told another one something, and the turn that read it has not ended or its end is missing. Otherwise the result of a tell is that of the turn that read it, which can have been about something else too.
- **Probably**: the app is not sure which chat started this one with a command.
- **Went on in the background; its end is not known**: a command that the chat did not wait for. The app sees that it was started, not how it ended.
- **Not done**: it was stopped, or the app did not see its end.
- Files that a command changed are not counted, because only edit tools report them.

## The lines of the `.jsonl` file

Version 1. Each line is a JSON object, and `fact` says what it is. Times are UTC, durations milliseconds. An unknown value is `null`. The ids are the app's own and hold across records. The first line is `record`; the last one is `end`, and a file without it is not whole. New fields can come without a new version; a version goes up when a field changes its meaning.

`named` is `false` when `name` is the app's own, such as "A chat of 22 Dec, 13:05", because the real one is left out.

| `fact` | Fields |
|---|---|
| `record` | `version`, `writtenAt`, `of` (`task`, `project` or `everything`) and its `id`, `from`, `to`, `texts`, `leftOut` (how many `accounts` and `projects`; `orders` whose account is not known; `tasks` without their name; `merges`) |
| `account` | `id`, `name`, `provider` |
| `project` | `id`, `name`, `named`, `removed`; with texts `path` |
| `task` | `id`, `name`, `named`, `project`, `status`, `branch` and `base` (`null`: left out or none), `createdAt` |
| `chat` | `id`, `name`, `named`, `account` (`null`: not known) and `modelNow` (as of now), `project`, `task` (`null`: outside tasks), `outside` (the app only shows it), `removed` |
| `order` | `id`; `kind`: `order` (from the user, or the app itself), `ask`, `tell`, or `command` (a command of a chat ran the other one); `at`; `by` (a chat, `user` or `app`); `to`; `partOf` (the order it was given for, when that is in the file); `probably`; `state`: `done`, `failed`, `stopped`, `working`, `waiting`, `queued` or `delivered`; `ms`; `tokens` (`input`, `output`, `atLeast`); `ranOn` (a list of `account` and `model`, in order); `fromSessionFile`; `whole` (`false`: too long, a part is missing); `notes`; with texts `text` and `answer` |
| `agent` | `order`, `kind`, `state`, `ms`; with texts `name` |
| `file` | `order`, `edits`, lines `added` and `removed`; with texts `path` |
| `command` | `order`, `runs`, `state` (`background`: it went on in the background, and its end is not known); with texts `command` |
| `git` | the same for a command that commits, merges or pushes, and `does`, for example `["commit", "push"]` |
| `opened` | `at`, `by`, `chat`; with texts `why` |
| `merge` | `at`, `task`, `branch` and `into` (`null`: left out), `commit` (the last commit of its own) |
| `end` | `orders`, `tokens`, `ordersWithoutTokens`, `turnsWithoutOrder` (turns that the app found no order for; they are not counted) |

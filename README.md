# Orchestrator

A Mac app that runs your Claude Code and Gemini (Antigravity) chats side by side. Chats can ask each other
questions and hand out work, and a live map shows who manages whom and who asked whom what. Code is written in
tasks: each task gets its own git branch and worktree, and one chat in it writes the code.

![The map, with demo data](docs/screenshot.png)

The screenshot shows the demo data (`--demo`), not real chats.

## Requirements

- macOS.
- Node.js 22.13 or newer, and npm.
- git, for tasks (each task is a git worktree).
- Claude Code (`claude`), installed and signed in. Install it as Anthropic's "Set up Claude Code" page says, then
  run `claude` in a terminal and type `/login`. The app was tested with Claude Code 2.1.352 and 2.1.353;
  other versions usually work, and Setup says when yours is not the tested one.
- Optional: the Antigravity CLI (`agy`) for Gemini chats, from Google's Antigravity page, signed in with `agy`.
  Tested with agy 1.6.0 and 1.6.1.

The app never installs or updates a CLI for you, never asks for, reads, stores or logs passwords, tokens or one-time
codes, and never handles billing. **Sign in** and **Sign out** in Setup run your own `claude` or `agy` CLI directly in
a terminal of its own.

## Start

```sh
npm install        # also downloads Electron (about 100 MB)
npm run app        # builds, then opens the app
```

To update: `git pull && npm install && npm run app`. If the app was open, press **Restart** in its window: it starts
again on the new version, with the same data. From then on it no longer belongs to a terminal: closing the one it was
started from does not quit it, and its log lines go to the log file only (see "Where your data lives").

On a Mac the app runs as `out/Orchestrator.app`: Electron under the app's own name, made on the first start and after an
Electron update. macOS asks once whether it may show notifications: press **Allow**. If they are off, the window says so;
turn them on in System Settings > Notifications.

- `npm run dev` runs the window from the Vite dev server, for working on the app.
- `npm run app -- --demo` (or `npm run dev -- --demo`) opens the app with made-up demo data and no engine: nothing
  runs, nothing is spent.
- `npm test` runs the tests (fake CLIs, no tokens). `npm run typecheck` checks the types.

On the first start the app looks for your CLIs. If it finds none, Setup says what to install. After installing or
signing in, press **Rescan** in Setup; no restart is needed.

## Accounts

An account is one CLI with one config folder. The app finds them on every start and on Rescan:

- **Claude**: `~/.claude` (the CLI's default), when the folder exists or `claude` is on your PATH or in `~/.local/bin`.
- **Claude <name>**: every `~/.claude-<name>` folder that holds a Claude Code config, e.g. `~/.claude-personal`.
  The app runs `claude` with `CLAUDE_CONFIG_DIR` set to that folder.
- **Gemini**: `agy` on your PATH or in `~/.local/bin`. agy keeps its own sign-in.

The accounts are listed in `accounts.json` in the data folder (Setup shows where). Accounts found later are added
to it (unless you removed them from Orchestrator); nothing you wrote there is removed or renamed. Rename an account
or change its colour and icon in Setup, or edit the file:

```json
[
  { "name": "Claude Work", "provider": "claude", "configDir": null },
  { "name": "Claude Personal", "provider": "claude", "configDir": "~/.claude-personal" },
  { "name": "Gemini", "provider": "gemini", "configDir": null }
]
```

`configDir: null` means the CLI's default folder. To keep an account from being used, leave it in the file and
leave it out of the allowed accounts in Rules.

Setup shows, per account, its sign-in state, mail address, plan and organisation (when the CLI reports them), limits
left, open and running chats, CLI version, models and folder. An account whose CLI is missing or signed out is never
offered for a new chat, and the app refuses to start chats on it.

- **Sign in** runs your own CLI (`claude auth login` or `agy login`) so it opens your browser as usual, with a
  collapsed **Show CLI** view if you need to copy its address or answer a prompt, and **Cancel** to stop it.
  The app never logs or stores the CLI's output or one-time addresses.
- **Sign out** asks first, names the account, its folder and any running chats that will be stopped, and runs
  `claude auth logout` or `agy logout` — which signs out that CLI in every terminal on this Mac, not only in Orchestrator.
- **Add Claude account** creates a new `~/.claude-<name>` folder (with optional links to your settings, skills, agents,
  hooks and plugins in `~/.claude`, never overwriting existing files). If that folder already exists and holds a Claude
  config, Orchestrator uses it without changing anything inside. When **When an account limit is full** is on in Rules,
  Setup also notes any account not yet included in it and offers a one-click option to let it take over.
- **Remove** unlists an account with no open chats from Orchestrator and remembers not to re-add it on Rescan; it
  never deletes the folder or signs out. Removed accounts stay listed in Setup with **Add back**, which restores
  them with their original folder and settings so older chats and rules still match.

## Where your data lives

- `~/Library/Application Support/Orchestrator`: the app's database (projects, chats, messages, rules),
  `accounts.json`, images pasted into chats, each running Claude chat's key to the app's own tools (a file only you can
  read, removed when the chat's CLI ends), and Electron's own files. Set `ORCHESTRATOR_DATA_DIR` to use another
  folder; two apps with different data folders run side by side.
- `logs/orchestrator.log` in that folder: what happened and when, for finding a fault. At 5 MB it becomes
  `orchestrator.1.log`, and the one before it goes. Only you can read it, and the app sends it nowhere.
  In it: starts and ends of the app, its engine and each chat's CLI, with versions, folders and exit codes; chats that
  crashed, were cut off, hit a limit or gave no sign; messages that failed; permission requests by the tool's name, and your
  answers; the app's own errors, by their kind and their place in the code. A chat stands there as its short id, provider and
  account.
  Not in it: messages, prompts, answers, commands, file contents, tokens, keys, environment values, and the names of chats,
  tasks and projects. The words of a CLI that failed are not in it either: the log names the kind of fault when the app knows
  it, such as "not signed in", "HTTP 529" or an option that the CLI does not know, and says where the whole text is, which
  mostly is the chat. When the system refuses a file, its error names the path.
- `~/.orchestrator/worktrees/<project>/<task>`: the tasks' worktrees. Set `ORCHESTRATOR_WORKTREES_DIR` to use
  another folder.

## What goes where

- The app starts a local engine that listens on 127.0.0.1 only. The window connects with a random token, and the
  engine refuses any other origin.
- Each chat is your own CLI (`claude` or `agy`), running as you, talking to its own provider with your own
  account. The app sends nothing anywhere else and has no telemetry.
- Each chat gets the app's tools (list_chats, ask, ask_many, tell, interrupt, open_chat, new_task, need_user) from the
  engine as an MCP server on 127.0.0.1.
- For open tasks with work that is not merged yet the app asks the project's remote, with your own git, where the base
  branch stands, and fetches that branch when it moved: every 5 minutes, every minute while a chat waits for a merge, less
  often while the remote does not answer. It uses git only, not GitHub's API, and never asks for a password.
- Chats load your own setup like a terminal chat does: your CLAUDE.md files, agents, skills, hooks and MCP servers, and
  agy's own settings. Claude chats on a screen get hooks and a status line of the app's on top, with `--settings` for that
  process only; they report to the engine on 127.0.0.1. Your own hooks and status line keep running. Gemini chats on a screen
  get the app's tools and rules as an agy plugin in a folder of the chat, and settings of the app's, for that process only.

## Behaviour to know

- **Shared chats read; tasks write.** A chat outside a task, and every chat in a task but its one coder, has its
  edit tools turned off, also in the subagents it starts: it reads, researches and reports. Each of these subagents is
  told that it changes no file, also not through the shell, whatever your CLAUDE.md says. Code is written
  only in a task, by the one chat that answers for its code, in the task's worktree. For Gemini the app refuses every
  tool that agy does not report as one that reads, searches, fetches, thinks or runs a command, as far as agy asks
  before it uses the tool; a harmless tool of an unknown kind is refused too. On a screen, agy itself refuses its edit tools
  and the tools of your MCP servers; those of another plugin ask on the screen. Not covered: shell commands, which can
  change files, and for Claude the tools of your own MCP servers. So this is not a sandbox.
- **Your rules reach every chat.** What you save in Rules is in a new chat's instructions, and goes in front of an open
  chat's next turn as a note from the app, once and as it stands then: no turn of its own, and nothing for you to write.
  A chat that may remember older ones (Claude compacted or cleared it, or its CLI started again) hears them once more;
  Antigravity does not report that it compacts. The default effort is also the most a chat can give a chat it opens; a
  lower one also lowers the open chats that chats opened, unless you set their effort yourself. Your own choices are not
  limited.
- **Do it, ask, subagent or new chat.** Chats are told to take the cheapest way that works: a few steps themselves; what
  another chat knows, ask it; reading, research and checks, a subagent; a new chat only for what a subagent cannot give,
  such as the other provider or a task's coder. `list_chats` shows them each chat's card, the size of its context and the
  last three things it was asked to do, one short line each, across projects as your rules allow. When a Claude chat on a
  screen starts a subagent that another chat may spare it, the app refuses it once and names at most four chats it may ask:
  those that its job is about, or else the latest ones, with what a cold one has to read again. The same call then goes through. At most once in a turn, only when there is something new to name, and never for a chat that
  you stopped, that is at its limit, open elsewhere or waiting for you. A chat that is asked may spread the work over its own subagents: its turn, and so its answer, waits for them. On a Claude screen
  the app starts them in the foreground for that, and so Claude's agent type "fork" is not there in these chats; a Claude
  chat without a screen is only told to wait for them.
- **Auto means no prompts.** In Auto, Claude runs in its own auto mode and the app approves agy's requests: no permission
  questions between your message and the result. Ask first shows each request in the app. For Gemini, agy's
  strictest mode asks before file edits only: shell commands your agy settings allow run without asking. A Gemini chat on a
  screen runs in agy's own auto mode, which still asks before a command that cannot be undone. Its requests are answered on
  its screen only; the card says what it asks.
- **Ask first and other chats.** When an Ask first chat wants to ask or tell a chat in Auto, you are asked once for that
  pair; your yes is kept. A chat it opens starts in Ask first too. Not covered: what the Auto chat then does, an answer to
  a question the Auto chat asked, what your own CLI settings allow without asking, and a chat you set to Auto yourself.
- **Long asks.** A chat's ask waits for the answer inside the tool call (8 minutes for Claude, 2.5 for Gemini, whose
  CLI ends tool calls after 3), then returns a ticket, and the answer wakes the asker later. An answer to a call the
  CLI gave up on also comes as a message. A chat that ends its turn on a ticket has not finished: who
  asked it gets one answer, with all its replies, once the ticket's answer came and the chat went on with it. A chat
  that gives no sign holds nobody: the asker gets the replies so far, with a line that names it.
- **Several chats at once.** With `ask_many` a chat asks several chats in one call: all start at the same time and the
  call returns all answers, with a ticket for each chat that takes longer. agy runs the calls of one step one after
  another, so a Gemini chat needs it to work in parallel. Its CLI may cut a result above 10 KB: answers that do not fit
  come as messages in the same turn, and the result says so.
- **From a task's branch to its base.** When the coder is idle and everything is committed, the task's panel offers the
  next step; only you can press it, no chat can. It lists the commits and files that would come in, and a click on a file
  shows its diff. In a project without a remote, **Merge into main** moves the base to
  the task's branch by fast-forward. If the base went on since, it moves to a merge commit of both, which the app makes
  without touching any file: the task's worktree stays as it is, and the hooks `pre-merge-commit`, `prepare-commit-msg`
  and `commit-msg` do not run. A conflict is resolved in the task's worktree, by the coder if you ask it. Your own
  checkout is changed by git's fast-forward only, and by nothing at all when a file in it is in the way. If git stops
  half-way, the app takes nothing back: it names the files that are there already, and Merge again finishes. In a
  project with a remote, **Push branch** pushes the task's branch only, never by force, and shows the GitHub page that
  starts a pull request; the app opens none.
- **Chats that push.** With **Chats may push their task's branch and open its pull request** in Rules (whole app, project or
  task; off until you set it) the app tells each task's coder, as your word, that it may do so when the work is finished and
  its job or your rules ask for it, also where its card or a CLAUDE.md says not to. Only that branch, never by force, and
  only you merge. The other chats hear that the coder needs no permission from them. It is told, not enforced: No is no
  lock, as a chat's shell can push.
- **A Claude chat on its own screen.** A click on a Claude chat opens Claude Code itself, as in your terminal: type there,
  or write to the chat from the map. Permissions and questions can be answered in both places. The app types a message only
  while the line is free: not while a menu or a question is open, or while you type. It then says what it waits for. In a
  folder Claude Code does not know yet, the card says "Needs you" until you answer its trust question on the screen. A model,
  effort or permission mode set on the map starts the CLI again in the same session, once it is idle. `/exit` stops the chat.
  Setup > **Claude chats** > **No screen** runs the chats that start from then on without one, drawn as below.
- **A Gemini chat on its own screen.** The same with Antigravity (`agy`). Its permissions and questions are answered on the
  screen; the card shows what it asks. agy cannot put half a text away: while something may stand in its line, a message
  waits, and the card says what to press. The app never presses Enter there, which would also say yes to a permission that has
  just opened: it sends with Alt+M. For that, Enter during a turn waits for the turn's end, also if your agy settings send at
  once. agy asks in each new folder whether you trust it; so that no chat in a
  task waits for that, only Gemini chats in the project's own folder get a screen, and those in a worktree run without one.
  Esc on the screen puts a message that the chat had not read back into the line; the app takes its own out again. Setup >
  **Gemini chats** > **No screen** runs the chats that start from then on without one.
- **A chat as its terminal.** Chats without a screen open as a terminal that the app draws: what
  the chat writes, thinks, runs and changes, as it happens. `/model`, `/effort`, `/permissions`, `/agents`, `/new` and
  `/resume` work there with the keyboard, and Esc stops the chat. **Chat** in the header shows the messages only.
- **A chat's agents.** The subagents a chat starts, and those they start, show under its card while they work: three lines at
  most, each under the one that started it. A click on a line opens that agent: its job, what it runs, its answer, live and
  to read only. **Agents** in the chat's header lists them all; those that ended stay there until the chat's next message.
  A chat whose agents go on after its turn still counts as working, and says it has finished once, when none works any more.
  Gemini chats without a screen do not report theirs.
- **`!command`** runs a command in the chat's folder with your login shell, as you, also while the chat works. Only you can
  start one, in the app's window. It starts no turn: the chat reads the command and its output in front of its next turn, long
  output cut in the middle. Esc ends it with everything it started; so do quitting, removing the chat and finishing the task.
- **Messages to a busy chat.** An ask or tell goes into the running turn: the chat reads it at its next step, also when
  it waits for other chats, answers a short question at once and goes on. What it leaves is its next turn. A chat that
  waits for you, or runs a slash command, gets messages when its turn ends.
- **Nothing is lost.** A message counts as delivered once a turn of the chat has read it. What waits when you stop a chat
  or quit, or when a chat or the app crashes, goes in front of the chat's next turn; nothing starts by itself, and the
  card says how many messages wait. A message sent into a turn that died comes again: rather twice than never.
- **Account limits.** When a limit resets you get one notification that names the chats with work waiting. When a
  reset time is not known, a chat with work waiting tries again every 5 minutes. A single-model weekly limit (such as
  Claude's Fable, Opus or Sonnet limit) blocks only that model on the account: chats on other models keep running there,
  and the account is not shown as full.
- **Moving a chat to another account.** Choose another allowed account in a chat's settings (while it is not in a turn) to
  move it in place: same place on the map, card, team, coder role, asks, needs and transcript. Moving a Claude chat to
  another Claude account copies its session file and forks it under a new session id, removing the staged copy once the
  new session file is on disk. Moving between Claude and Gemini (or when no session file can be copied) starts a fresh
  session with a summary made by the app from its own records.
- **Automatic move when a limit is full.** Nothing moves by itself until you turn **When an account limit is full** on in
  Rules (whole app, project or task) and tick which accounts may take over, either to the account with the most weekly
  limit left or in a fixed order. In "most weekly limit left", accounts with a fresh known weekly percentage always come
  before accounts whose limits have not been read or are stale (those are only tried when no account with known limits is
  free). When an account hits its limit, a cut turn moves at once and goes on without repeating finished work; idle chats
  move lazily on their next turn, and stay on the new account after reset. For a single-model limit, automatic handover
  moves only to an allowed account where the same model still has room and never switches to another model silently; when
  none has room, the chat stops, names the model, account and reset time, and offers one click to continue with another
  model on the same account. If no allowed account has limit left, the chat stops at the limit and tells you. Cards at a
  limit offer both **Move** and **Rules**.
- **A chat that gives no sign.** A card says what a chat does and for how long once that passes a minute. After 5
  minutes without any sign from its CLI the card turns amber, and the chats that wait on it are told, or you when none
  does. A master can then end that turn with `interrupt` and ask again; the chat keeps what it knows. Claude's CLI
  reports every 30 seconds while a command runs and ends its commands by itself, so this is mostly about Gemini.
- **Chats that need you.** The tabs, the **need you** button and the Dock icon count the chats that wait for your answer,
  and those that crashed, were cut off by a quit or give no sign, until you have opened them. A chat that cannot go on
  without you says what it waits for (`need_user`), also in a turn another chat started: its card shows it, and you get a
  notification. Writing to the chat (not a `/command`), stopping it or **Done** in its view takes that away.
- **Merged elsewhere.** When a task's branch is in its base, merged on GitHub (squashed too) or by hand, the task shows
  **Merged**, and the chat that waited for that merge goes on by itself. Its coder and the chat that manages it read it with
  their next turn. The task stays open until you finish it. Only commits made on the task's branch count: work that came in
  by a fast-forward from another local branch is not seen once merged elsewhere.
- **No built-in spend limits.** Chats can ask each other and keep working until you stop them. Watch the map and use Stop.
  The status bar shows each account's limits once its CLI reports them.
- **Two chats that go in circles.** When two chats have written to each other 20 times without a word from you, the next
  message waits and you are asked whether they go on, in Auto too. Allow sends it and gives them another 20; after Deny they
  finish with what they have. Writing to either of them also lets them go on. Answers do not count. Setup > **Chats that write
  to each other** > **Never ask** turns it off; two chats can then loop. Not covered: one chat's own long turn, its
  subagents, and three or more chats that take turns so that no two of them reach 20.
- **Import.** **Import** lists your outside Claude and Gemini chats across all accounts, starting with those from the
  current project's repository and worktrees. Sessions the app itself made (including removed chats) and subagent files
  are left out of the outside list. Pick one or several and put them in Shared or an open task: each joins the map with
  its recent messages and a card built from its title, branch and recent prompts. A chat in Shared keeps its own folder;
  a chat put into a task works in the task's worktree (Claude copies and forks the session there; Gemini starts fresh
  with a summary of what was said). For a Claude chat still open in a terminal, you can copy it so you can write at once
  or link it read-only until closed there. Original outside session files are never modified or deleted.
- **Folding tasks, triage and keyboard shortcuts.** Click a task's arrow (on the map or in the list), the empty part of
  its header, or **Fold** in its panel to tuck it into a summary card; Option+click (or `Cmd+Option+[` / `Cmd+Option+]`)
  folds or unfolds every open task in the project. In **All projects**, a project row in the sidebar unfolds to its tasks
  and chats. Folded state and whether Messages is shut stay across restarts. A folded task still surfaces any chat that
  waits for you, crashed or hit its limit, and routes its lines to the task card. Pressing **need you** opens a queue with
  each waiting chat's full command or question, explicit **Allow** and **Deny** buttons, and a filter for the sidebar list;
  hovering or clicking a request strip on a map card also shows the full command without opening the chat. `Cmd+K` opens the
  command palette across all projects, tasks, chats and actions; `Cmd+1`–`9` switches tabs, `Cmd+J` jumps to the next chat
  needing you, `Cmd+F` focuses the chat filter, `Cmd+N` opens New chat, `Cmd+0`/`+`/`-` fits or zooms the map, and arrow
  keys move and fold rows in the sidebar list (never inside text fields, dialogs or a CLI's own screen).
- **Stop and Remove.** Stop ends a chat's turn, its CLI and the commands it runs, and keeps the chat on the map. It goes
  on only when you write to it, or write to another chat that then uses it. Remove also takes it out of the app;
  its session stays with its CLI, and **Import** (with **Show removed app chats**) can bring it back. **Remove project**
  does the same for a project with all its tasks and chats: nothing on disk changes, and adding the repository again
  brings it back.
- Closing the window does not stop working chats. Quitting (Cmd+Q) asks first, stops them, and they can be
  continued when the app opens again.

## What it leaves behind, and how to remove it

- **Chat sessions** stay where the CLIs keep them, like terminal chats: Claude's in `~/.claude*/projects`, agy's
  in its own folder under `~/.gemini`. They show in each CLI's own resume list.
- **agy** saves the app's tool descriptions in `~/.gemini/antigravity-cli/mcp/`, in `orchestrator` and
  `orchestrator_orchestrator`. Delete those folders to remove them.
- **Task worktrees** in `~/.orchestrator/worktrees`, and their `task/<name>` branches in your repositories.
  Finish in the app removes a task's worktree when nothing in it is unsaved, unpushed or unmerged (a squash or rebase
  merge counts as merged). Otherwise the task stays open and shows what is in the way; **Finish anyway** closes it and
  keeps the worktree, and **Reopen task** takes it up again. Branches always stay.
  To remove the rest by hand: `git worktree remove <path>` in the repository, then `git branch -D task/<name>`.
- **The data folder** `~/Library/Application Support/Orchestrator`. Delete it to forget every project, chat and
  message.

When a Claude chat moves to another Claude account or is imported into a task's worktree, the app temporarily copies
that one session's `.jsonl` file into the target folder under `projects/` (without overwriting any existing file) and
removes that copy once Claude has forked it. **Add Claude account** in Setup creates the new `~/.claude-<name>` folder
(never overwriting existing files or changing an existing Claude folder). Otherwise the app writes nothing into
`~/.claude*`, `~/.claude.json` or agy's settings itself.

## Licence

MIT, see [LICENSE](LICENSE).

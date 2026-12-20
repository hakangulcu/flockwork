# How chats, subagents, tasks and Git work

Reference for read/write boundaries, delegation between chats and subagents, rules, messaging guarantees, permissions and Git merge/push behaviour.

## Shared chats read; tasks write

A chat outside a task, and every chat in a task except its one coder, has its edit tools turned off, including inside subagents it starts: it reads, researches and reports. Each of those subagents is told not to change files, including through the shell, whatever your `CLAUDE.md` says. Code is written only inside a task, by the one chat that answers for its code, inside the task's worktree.

- **For Gemini**, the app refuses every tool that `agy` does not report as read, search, fetch, think or execute, whenever `agy` asks before using it; a harmless tool of an unknown kind is refused too. On a screen, `agy` itself refuses its edit tools and the tools of your MCP servers; tools from another plugin ask on the screen.
- **Not a sandbox**: shell commands can still change files, and for Claude the tools of your own MCP servers stay available.

## Do it, ask, subagent or new chat

Chats are instructed to take the cheapest way that works (`src/engine/instructions.ts`):

1. **A few steps**: do it yourself.
2. **Something another chat already knows**: ask that chat (`ask` or `ask_many`). If it is cold with a large context and your question is small, take a subagent instead.
3. **Reading, research, checks or reviews where only the result matters**: start a subagent (on a lighter model when only reading or searching).
4. **Open a new chat (`open_chat`)**: only for what a subagent cannot give — another provider or account, a task's coder, or a helper that you or other chats must reach or that must outlive the turn. Reuse open chats first.

How the app supports this:

- **`list_chats`** shows each chat's card, its context size, cache state (warm/cold) and the last three things it was asked to do (one short line each), across projects as your rules allow.
- **Subagent nudge (Claude on a screen)**: when a Claude chat on its own screen starts a subagent that an existing chat may spare it, the app refuses the call once and names up to four open chats it could ask (matching its job, or else the latest ones), noting what a cold one would have to re-read. Repeating the same call then goes through. This fires at most once per turn, only when there is something new to name, and never names a chat that you stopped, that is at its limit, open elsewhere or waiting for you.
- **Waiting for subagents**: a chat that was asked something may spread work across its own subagents; its turn, and therefore its answer, waits for them. On a Claude screen the app runs them in the foreground for this, so Claude's agent type `"fork"` is not available in those chats. A Claude chat without a screen is instructed to wait for its subagents.

## Rules

Rules can be set for the **whole app**, a **project** or a **task** (a lower level adds to a higher one and wins on a clash).

- **Immediate reach**: saved rules go into every new chat's instructions and appear in front of each open chat's next turn as a `[Note from the app]`, once and as they stand then — no extra turn of its own, and nothing for you to write. A chat that may remember older rules (Claude compacted or cleared it, or its CLI restarted) hears them once more; Antigravity does not report compaction.
- **Default effort cap**: the default effort in Rules is also the maximum effort a chat may give a chat it opens. Lowering it lowers open chats that were opened by another chat, unless you set their effort yourself. Your own choices are never limited.
- **Chats that push**: turning on **Chats may push their task's branch and open its pull request** (app, project or task; off by default) tells each task's coder, as your word, that it may push its task branch and open a pull request when finished and asked to by its job or rules — even where its card or a `CLAUDE.md` says not to. Only that branch, never with force, and merging stays yours. Other chats hear that the coder needs no permission from them. This is told, not enforced: **No** is not a lock because a chat's shell can still run git commands.

## Messaging between chats

- **Long asks.** An `ask` waits inside the tool call (8 minutes for Claude, 2.5 minutes for Gemini, whose CLI ends tool calls after 3 minutes), then returns a ticket; the answer wakes the asker later. An answer to a call the CLI gave up on also arrives as a message. A chat that ends its turn waiting on a ticket has not finished: whoever asked it gets one combined answer once the ticket arrives and the chat continues with it. A chat that gives no sign blocks nobody: the asker gets the replies so far plus a note naming the quiet chat.
- **Several chats at once (`ask_many`).** Asks several chats in parallel in one call and returns all answers (with tickets for any that take longer). Because `agy` runs tool calls within one step one after another, Gemini chats need `ask_many` to work in parallel. `agy` may cut tool results above 10 KB, so the app caps the returned result at 9 KB and delivers overflow answers as messages in the same turn, noting this in the result.
- **Messages to a busy chat.** An `ask` or `tell` enters the running turn: the chat reads it at its next step (also while waiting on other chats), can answer a short question right away and continue. Anything left over becomes its next turn. A chat waiting for you or running a slash command gets messages when its turn ends.
- **Nothing is lost.** A message counts as delivered once a turn of the chat has read it. Anything waiting when you stop a chat, quit, or when a chat or the app crashes goes ahead of the chat's next turn; nothing starts by itself, and the card shows how many messages wait. A message sent into a turn that died is sent again: rather twice than never.
- **A chat that gives no sign.** A card shows what a chat is doing and for how long once a step passes a minute. After 5 minutes without any sign from its CLI, the card turns amber and waiting chats are told (or you, if none wait). A manager chat can end that turn with `interrupt` and ask again; the chat keeps what it knows. Claude's CLI reports every 30 seconds while a command runs and ends commands itself, so this mostly affects Gemini.
- **Two chats that go in circles.** When two chats have written to each other 20 times without a word from you, the next message waits and asks whether they may go on (in **Auto** too). **Allow** sends it and gives them another 20; after **Deny**, they finish with what they have. Writing to either chat also resets the count and lets them go on. Answers do not count. **Setup > Chats that write to each other > Never ask** turns this brake off; two chats can then loop. Not covered: one chat's own long turn, its subagents, and three or more chats taking turns so that no pair reaches 20.
- **No built-in spend limits.** Chats can keep asking each other until you stop them. Watch the map, use **Stop**, and keep an eye on account limits in the status bar.

## Permissions

- **Auto, Accept edits and Ask first.** In **Auto**, Claude runs in its own auto mode and the app approves `agy`'s requests: no permission prompts between your message and the result. **Accept edits** lets Claude Code edit files and run simple file commands inside the folder without asking; other shell commands still ask. **Ask first** shows each request in the app. For Gemini, `agy`'s strictest mode (`default`) asks before file edits and commands not allowed by your `agy` settings; shell commands your `agy` settings allow still run without asking. A Gemini chat on its own screen runs in `agy`'s own auto mode, which still asks before an irreversible command; its requests are answered on its screen only, while the card shows what it asks.
- **Ask first and other chats.** When an **Ask first** chat wants to `ask` or `tell` a more permissive chat (**Accept edits** or **Auto**), you are asked once for that pair; your yes is kept. Any chat it opens starts in **Ask first** too. Not covered: what the target chat then does, a reply to a question it asked, what your own CLI settings allow without asking, and a chat you switch yourself.
- **Local models.** They only answer: a local chat gets none of the app's tools, manages no chat, reads a question that comes during its turn in its next turn, and its answer reaches other chats marked as material to check. The engine enforces this and no setting changes it; it is not a sandbox, so a script a local model runs, or a file it writes in a shared worktree, can still be read by other chats. Local accounts offer only **Accept edits** and **Ask first** (never Auto or bypass); an `open_chat` from an Auto chat gets **Accept edits** if it writes code, otherwise **Ask first**. After three refused requests in one turn, the app ends the turn with a plain note. Context uses the live size from Ollama `/api/ps` (else the account's number) with auto-compacting off: from 75% the card and `list_chats` warn, and from 85% other chats stop sending new work there while you can keep writing or press **Start fresh with a summary**. Turning **Small jobs: try a local model first** on in Rules (off by default) tells chats to try a local model first for small jobs (one to three files with a runnable check or quotable line) and return to a frontier model after two failed checks.

## Tasks and Git

- **Suggested tasks (`new_task`).** A chat can suggest a new task on the map; you choose **Start** (which creates its branch and worktree) or **Dismiss**.
- **From a task's branch to its base.** When the coder is idle and everything is committed, the task's panel offers the next step; only you can press the button in the app (no chat has a merge or push tool, though pushing from the coder's shell can be allowed in Rules). It lists the commits and files coming in, and clicking a file shows its diff.
  - **Without a remote**: **Merge into `<base>`** (for example `Merge into main`) moves the base branch to the task's branch by fast-forward. If the base moved ahead since, it creates a merge commit of both in git's object store without touching any file: the task's worktree stays untouched, and `pre-merge-commit`, `prepare-commit-msg` and `commit-msg` hooks do not run. Conflicts are resolved in the task's worktree (by the coder if you ask it). Your main checkout is updated by git fast-forward only, and not at all if a file in it is in the way. If git stops half-way, the app takes nothing back: it lists the files already in place, and pressing Merge again finishes.
  - **With a remote**: **Push branch** pushes only the task's branch, never with force, and gives the GitHub URL to start a pull request; the app does not open PRs itself.
- **Merged elsewhere.** When a task's branch is in its base — merged on GitHub (squashed or rebased too) or by hand — the task shows **Merged**, and any chat waiting on that merge continues automatically. Its coder and manager read the news on their next turn. The task stays open until you finish it. Only commits made on the task's branch count: work brought in by fast-forward from another local branch is not detected once merged elsewhere.
- **Finishing and reopening a task.** See [What it leaves behind](setup-and-accounts.md#what-it-leaves-behind-and-how-to-remove-it) for **Finish task**, **Finish anyway** and **Reopen task**.

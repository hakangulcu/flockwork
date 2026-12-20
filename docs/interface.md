# Screens, subagents, import, shell and shortcuts

Reference for CLI screens inside the app, drawn terminals, live subagents, `!command`, importing existing chats, triage, folding, keyboard shortcuts and chat lifecycle.

## Own CLI screens and drawn terminals

- **A Claude chat on its own screen.** Clicking a Claude chat opens Claude Code itself, as in your terminal: type directly there or write from the map. Permissions and questions can be answered in either place. The app sends a message only while the input line is free — not while a menu or question is open or while you type — and tells you what it is waiting for. In a folder Claude Code does not know yet, the card says "Needs you" until you answer its trust prompt on the screen. Changing model, effort or permission mode from the map restarts the CLI in the same session once idle. `/branch` or `/fork` on a Claude screen keeps the chat going on the new session while still knowing everything above. `/exit` stops the chat. **Setup > Claude chats > No screen** runs chats started from then on without a screen.
- **A Gemini chat on its own screen.** Works the same way with Antigravity (`agy`). Its permissions and questions are answered on the screen, while the card shows what it asks. Because `agy` cannot stash half-typed text, incoming messages wait while anything may be in the input line, and the card tells you what to press. The app sends with `Alt+M` rather than `Enter` (which could accidentally accept a permission prompt that just opened); `Enter` during a turn therefore waits for the turn to end even if your `agy` settings send immediately. Because `agy` asks for folder trust in every new directory, only Gemini chats in the project's own folder get a screen; Gemini chats in a task worktree run without one. Pressing `Esc` on the screen puts an unread message back in the input line, and the app clears its own messages back out. **Setup > Gemini chats > No screen** runs chats started from then on without a screen.
- **A chat as its terminal (No screen).** Chats without a screen render as a terminal drawn by the app, showing what the chat writes, thinks, runs and changes live. `/model`, `/effort`, `/permissions`, `/agents`, `/new` and `/resume` work with the keyboard, and `Esc` stops the chat. **Chat** in the header switches to messages only.

## Live subagents

Subagents started by a chat — and nested subagents they start — appear directly under the chat's card while working: up to three lines, each indented under the agent that started it (two agent lines when the card also shows `writes the code`). Clicking a line opens that agent live and read-only: its job, tool calls and answer. **Agents** in the chat's header lists them all; finished agents stay listed until the chat's next message. A chat whose subagents keep running after its turn still counts as working and reports finished once none are left. Gemini chats without a screen do not report their subagents.

## Running shell commands (`!command`)

Typing `!command` runs a command in the chat's folder with your login shell, as you, even while the chat is working. Only you can start one, from the app window. It starts no turn: the command and its output are placed ahead of the chat's next turn, with long output trimmed in the middle. `Esc` ends it together with everything it started; quitting, removing the chat or finishing the task does the same.

## Importing outside chats

**Import** lists your outside Claude and Gemini chats across all accounts, starting with those from the current project's repository and worktrees. Sessions created by Orchestrator (including removed chats) and subagent files are left out of the outside list.

- Pick one or several chats and place them in **Shared** or an open task: each joins the map with its recent messages and a card built from its title, branch and recent prompts.
- A chat placed in **Shared** keeps its own folder. A chat placed into a task works in the task's worktree: Claude copies and forks the session there, while Gemini starts fresh with a summary of what was said.
- For a Claude chat still open in a terminal, you can **copy** it so you can write right away, or **link** it read-only until you close it in the terminal.
- A chat that is open in a terminal, or that a script runs with `agy -p`, is **live and read only** here: the Terminal view shows each step as the CLI writes it, and what it does now in the last line. Text that is still being typed or streamed is not in its files, so it is not shown.
- This works each time the chat is opened outside again, also after it went on in the app: the app ends its own idle CLI then, and sends what waits once the chat is closed there. When it is opened outside in the middle of a turn of the app, that turn ends first.
- When an outside chat calls a Claude or Gemini chat that is not in the app, by its session id, its panel offers to **Add** it.
- Original outside session files are never modified or deleted.

## Triage and chats that need you

- **Counts and badges.** Project tabs, the **need you** button and the Dock icon count every chat waiting for your answer, as well as chats that crashed, were cut off by a quit or gave no sign, until you open them.
- **`need_user`.** A chat that cannot continue without you calls `need_user` — also during a turn started by another chat — showing what it waits for on its card and triggering a notification. Writing to the chat (not a `/command`), stopping it or pressing **Done** in its view clears the need.
- **`need you` queue and card previews.** Pressing **need you** opens a queue with each waiting chat's full command or question, explicit **Allow** and **Deny** buttons, and a **Filter list** toggle for the sidebar. Hovering or clicking a request strip on a map card also shows the full command without opening the chat.

## Folding tasks and keyboard shortcuts

- **Folding tasks.** Click a task's disclosure arrow (on the map or in the sidebar), the empty part of its header, or **Fold** in its panel to tuck it into a summary card. `Option+click` (or `Cmd+Option+[` / `Cmd+Option+]`) folds or unfolds every open task in the project. In **All projects**, a project row in the sidebar unfolds to its tasks and chats. Folded state and whether **Messages** is shut persist across restarts. A folded task still surfaces any chat that waits for you, crashed or hit its limit, and routes message lines to the task card.
- **Keyboard shortcuts** (never captured inside text fields, dialogs or a CLI's own screen):

| Shortcut | Action |
|:--|:--|
| `Cmd+K` | Open command palette across all projects, tasks, chats and actions |
| `Cmd+1`–`9` | Switch project tabs |
| `Cmd+J` | Jump to the next chat needing you |
| `Cmd+F` | Focus the sidebar chat filter |
| `Cmd+N` | Open **New chat** |
| `Cmd+0` / `Cmd++` / `Cmd+-` | Fit or zoom the map |
| `Cmd+Option+[` / `Cmd+Option+]` | Fold or unfold every open task in the project |
| Arrow keys | Move and fold rows in the sidebar list |
| `Esc` | Close full-size view or panel; in a drawn terminal, stop the chat or `!command` |

## Stop, remove and quit

- **Stop** ends a chat's turn, its CLI and any commands it runs, while keeping the chat on the map. It resumes only when you write to it, or when you write to another chat that then uses it.
- **Remove** also takes the chat off the map and out of the app; its session stays with its CLI, and **Import** (with **Show removed app chats**) can bring it back.
- **Remove project** does the same for a project with all its tasks and chats: nothing on disk changes, and adding the repository again brings it back.
- **Closing the window vs quitting.** Closing the window does not stop working chats. Quitting (`Cmd+Q`) asks first when chats are running, stops them cleanly, and lets you continue them when you open the app again.

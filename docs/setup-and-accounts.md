# Setup, accounts, data and removal

Reference for running Orchestrator, managing accounts and limits, checking where data and logs live, and removing what the app leaves behind.

## Requirements

- macOS.
- Node.js 22.13 or newer, and npm.
- git, for tasks (each task has its own git branch and worktree).
- Claude Code (`claude`), installed and signed in. Install it as Anthropic's "Set up Claude Code" page says, then run `claude` in a terminal and type `/login`. Tested with Claude Code `2.1.352` and `2.1.353`; other versions usually work, and Setup tells you when yours is not a tested one.
- Optional: the Antigravity CLI (`agy`) for Gemini chats, from Google's Antigravity page, signed in with `agy`. Tested with `agy` `1.6.0` and `1.6.1`.

The app never installs or updates a CLI for you, never asks for, reads, stores or logs passwords, tokens or one-time codes, and never handles billing. **Sign in** and **Sign out** in Setup run your own `claude` or `agy` CLI directly in a terminal of its own.

## Running, updating and notifications

```sh
npm install        # also downloads Electron (about 100 MB)
npm run app        # builds, then opens the app
```

To update: `git pull && npm install && npm run app`. If the app was already open, press **Restart** in its window: it starts again on the new version with the same data. From then on it no longer belongs to a terminal: closing the terminal you started it from does not quit it, and its log lines go to the log file only (see [Where your data lives](#where-your-data-lives)).

On macOS the app runs as `out/Orchestrator.app`: an APFS clone of Electron under the app's own name and bundle ID, built on the first start and after an Electron update. macOS asks once whether it may show notifications: press **Allow**. If notifications are off, the window says so; turn them on in **System Settings > Notifications**.

Other commands:

- `npm run dev` runs the window from the Vite dev server, for working on the app.
- `npm run app -- --demo` (or `npm run dev -- --demo`) opens the app with made-up demo data and no engine: nothing runs, nothing is spent.
- `npm test` runs the test suite (fake CLIs, no tokens).
- `npm run typecheck` checks TypeScript types.

On the first start the app scans for your CLIs. If it finds none, Setup says what to install. After installing or signing in, press **Rescan** in Setup; no restart is needed.

## Accounts

An account is one CLI paired with one config folder: `~/.claude` and `~/.claude-<name>` for Claude (`CLAUDE_CONFIG_DIR`), `~/.gemini` and `~/.gemini-<name>` for Gemini (`agy` runs with `HOME` set to that folder, keeping extra logins in the folder via `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`), or an isolated `~/.claude-local-<name>` folder for a local model (Ollama on this Mac or a server address, with no sign-in and no shared files). Accounts are listed in `accounts.json` in the data folder; newly found Claude/Gemini folders are added on start or **Rescan** without changing anything inside them.

On a fresh start with no projects, **Guided setup** walks through four steps—scan, sign in or queue new folders, choose what accounts share, and review every folder, link and `.pre-share` set-aside—and writes nothing to `~/.claude*` or `~/.gemini*` before **Apply and start** (unless you click **Sign in** or **Add local model** in step 2). Installs already in use can open **Guided setup** or edit any account's sharing anytime in **Setup**, using the same preview before writing. Existing files are never overwritten: conflicts are set aside to `<name>.pre-share`, recorded in `.orchestrator-managed.json`, and restored byte for byte if you untick the option later. Existing links to the main folder show as **Linked already**.

| What is shared | What it does | Start value |
| --- | --- | --- |
| **Settings and rules** | Claude: links `settings.json`, `hooks`, `CLAUDE.md`. Gemini: syncs `allow` rules and `AGENTS.md`, and links `rules` folders. Deny/ask rules, sandbox switches and hooks from `~/.gemini` always stay on. | On (new), off (existing) |
| **Skills, plugins and tools** | Claude: links `skills`, `agents`, `plugins` (MCP servers in `.claude.json` stay separate). Gemini: writes `mcp_config.json` and links `plugins`, `skills`, `workflows`. | On (new), off (existing) |
| **Chats talking across accounts** | Lets chats in the app message across accounts (work chat text can reach a personal account). | On |
| **Terminal Claude sessions seeing each other** | Extra Claude folders only: links `sessions` to `~/.claude/sessions` (shares local sockets and keys). Skipped while that folder holds running sessions. | Off |
| **Move chats at a limit** | Lets a limited chat continue on another ticked account via session copy or summary. | Off |
| **Terminal Claude chats work for each other** | Every Claude account whose `CLAUDE.md` is its own (one linked to `~/.claude/CLAUDE.md` gets it from there): adds a marked "My other chats" block to that `CLAUDE.md` (a symlink is written at its target, shown in the preview), so a message from another of your Claude chats on this Mac counts as your request for read-only work, and still asks you for anything else. The full text shows before anything is written; unticking removes exactly that block. If the file already has your own "My other chats" heading (any level), nothing is written. Terminal chats that are already open read it after they restart. The rule only matters for accounts whose terminal sessions can reach each other (the same account, or accounts with **Terminal Claude sessions seeing each other**). | Off |

**Keep separate** (per account) turns off disk sharing for that account, excludes it from handover, and walls off chat tools (`list_chats`, `ask`, `ask_many`, `tell`, `open_chat`, `interrupt`, moving chats) in both directions. For a local model, only **Chats talking across accounts** and **Keep separate** apply (keeping a local account separate also excludes it from the "Small jobs: try a local model first" rule). Your own messages to any chat are never blocked. The wall holds for what waits, too: a message, answer or summary that a chat has not been given yet when the wall goes up does not reach it; an asker reads that its ask ended, without the text.

- **Sign in / Sign out**: runs `claude auth login/logout` or `agy login/logout` directly in a terminal of its own (**Copy sign-in link**, **Show CLI**, **Cancel**). Extra Gemini folders require signing in from Setup (or `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` in a terminal). Duplicate Gemini emails are flagged.
- **Local models**: add **Ollama on this Mac** (`http://127.0.0.1:11434`) or a **Server address** without a key (plain `http` is refused outside this Mac and the local network; off-Mac addresses warn once that chat text and files go there). Orchestrator never starts Ollama or downloads models: when offline or empty, Setup shows a copyable `ollama serve` or `ollama pull` command. Models come from `/api/tags` or `/v1/models` with no prices, limits or effort levels; one turn runs at a time by default (`maxConcurrent: 1`, editable in Setup), and local accounts are never included in automatic handover unless you tick them in Rules. Each runs `claude` with an allow-listed environment, `--setting-sources user`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, endpoint/token/model pinned in env and `--settings`, the app's own deny rules for the CLIs of other AI tools (`claude`, `agy`, `codex`, `gemini`, `grok`, `orch`), and user/repo `permissions.deny`, `permissions.ask` and hooks carried in (refusing to start if unreadable; never carrying `env`, `allow` or helper commands; repo `CLAUDE.md` is passed capped at ~2,000 words).
- **Remove / Add back**: unlists an account with no open chats without deleting its folder or signing out, and restores it with its original ID and settings.
- **Accounts file and warnings**: edit `accounts.json` directly or rename/recolour in Setup (`configDir: null` uses the default folder). Setup warns if `ANTHROPIC_API_KEY` is set or if a secondary Gemini `hooks.json` is weaker than `~/.gemini`'s (which blocks Auto mode).

## Account limits, moving chats and automatic handover

- **Account limits.** The status bar shows each account's remaining limits once its CLI reports them. Reset times show the weekday when the reset is not today. When a limit resets, you get one notification naming the chats with work waiting. When a reset time is not known, a chat with work waiting tries again every 5 minutes.
- **Per-model limits.** A limit on one model (Claude has weekly per-model limits, for example for Fable) blocks only that model on the account: chats on other models keep running there and the account is not shown as full. With automatic moves on, the chat moves to an allowed account where that same model has room; the app never switches the model by itself. If none has room, the chat stops, names the model, the account and the reset time, and offers one click to continue with another model on the same account.
- **Moving a chat to another account.** Choose another allowed account in a chat's settings (while it is not in a turn) to move it in place: same place on the map, card, team, coder role, asks, needs and transcript. Moving a Claude chat to another Claude account copies its session file and forks it under a new session ID, removing the staged copy once the new session file is on disk. The new account then has the whole conversation, with the files that Claude read in it. On a screen of its own, Claude asks about that twice when the moved chat starts ("This session belongs to another account", then "Copy this session to …?"); the app answers both for you, once ("Copy to … and continue", then "Continue"), unless you type there first or a question reads differently. It answers no other question Claude asks at its start. Moving a Gemini chat to another Gemini account makes a consistent copy of its conversation SQLite database (WAL included) and `brain` folder without touching the original or overwriting unknown files; when a chat returns to an account whose older copy was untouched since it left, Orchestrator sets that older copy aside in the same folder, puts the newer one in place, deletes the set-aside copy once the chat takes up work there, and puts the old copy back (falling back to the app's summary) if `agy` cannot open the new one. Moving between Claude and Gemini (or when no session file can be copied) starts a fresh session with a summary made by the app from its own records; a chat without a turn yet just moves.
- **Automatic move when a limit is full.** Nothing moves by itself until you turn **When an account limit is full** on in **Rules** (whole app, project or task) and tick which accounts may take over, either to the account with the most weekly limit left or in a fixed order. In "most weekly limit left", accounts with a fresh known weekly percentage always come before accounts whose limits have not been read or are stale (those are tried only when no account with known limits is free). When an account hits its limit, a cut turn moves at once and continues without repeating finished work; idle chats move lazily on their next turn, and stay on the new account after reset. Turning the rule on, or ticking another account, also moves the chats that already stand at the limit with work waiting (a cut turn or unread messages), and they go on at once. If no allowed account has limit left, the chat stops at the limit and tells you. Cards at a limit offer **Move** (when another allowed account is free) and **Rules**.

## Where your data lives

- **`~/Library/Application Support/Orchestrator`**: the SQLite database (`orchestrator.db` with projects, chats, messages and rules), `accounts.json`, images pasted into chats, per-chat MCP key files (and hook/plugin config for running screen chats, readable only by you and removed when the chat's CLI ends) and Electron's own files. Set `ORCHESTRATOR_DATA_DIR` to use another folder; two instances with different data folders run side by side.
- **`orch/door`** inside that folder: the socket the `orch` command connects to while the app is open. Only your macOS user can open it.
- **`logs/orchestrator.log`** inside that folder: what happened and when, for finding a fault. At 5 MB it rotates to `orchestrator.1.log`, replacing the previous rotated file. Only you can read it, and the app sends it nowhere.
  - **In it**: starts and ends of the app (with checkout folder), its engine (with data folder) and each chat's CLI (with versions and exit codes); chats that crashed, were cut off, hit a limit or gave no sign; messages that failed; permission requests by tool name and your answers; the app's own errors by kind and place in the code. A chat appears only as its short ID, provider and account. When the OS refuses a file, its error names the path.
  - **Not in it**: messages, prompts, answers, commands, file contents, tokens, keys, environment values, or the names of chats, tasks and projects. Raw output from a failed CLI is not logged either: the log names the kind of fault when the app recognizes it (such as "not signed in", "HTTP 529" or an unknown option) and points to where the full text is (usually the chat).
- **`~/.orchestrator/worktrees/<project>/<task>`**: the git worktrees for tasks. Set `ORCHESTRATOR_WORKTREES_DIR` to use another folder.

## What goes where

- **Local only.** The app starts a local engine listening on `127.0.0.1` only. The window connects with a random token, and the engine refuses any other origin.
- **The `orch` command** uses a Unix socket in the data folder, not the window's port or token. Over it a terminal can open one new chat and then see, type in and size that chat, nothing else. A command that one of the app's chats runs by the way is refused. A chat that sets out to get around that can, for example with `/usr/bin/script`, launchd or `osascript`; it gains nothing it could not already do as you (see "Not a sandbox" in the README).
- **Your own CLIs, no telemetry.** Each chat is your own CLI (`claude` or `agy`), running as you, talking directly to its provider with your own account. Orchestrator sends nothing anywhere else and collects no telemetry.
- **MCP tools on `127.0.0.1`.** Each chat, except those on a local model, receives the app's tools (`list_chats`, `ask`, `ask_many`, `tell`, `interrupt`, `open_chat`, `new_task`, `need_user`) from the local engine as an MCP server on `127.0.0.1`.
- **Git remote polling.** For open tasks with unmerged work, the app asks the project's remote, using your own `git`, where the base branch stands and fetches it when it moves: every 5 minutes, every minute while a chat waits for a merge, and less often when the remote does not answer. It uses git only, never GitHub's API, and never prompts for a password.
- **Your own CLI setup stays active.** Chats load your setup just like terminal chats: your `CLAUDE.md` files, agents, skills, hooks and MCP servers, and `agy`'s own settings. Claude chats on a screen add hooks and a status line via `--settings` for that process only, reporting to the engine on `127.0.0.1`; your own hooks and status line keep running. Gemini chats on a screen load the app's tools and rules as an `agy` plugin and per-process settings in a temporary chat folder.

## What it leaves behind, and how to remove it

- **Chat sessions** stay where each CLI stores them, like terminal chats: Claude's in `~/.claude*/projects`, `agy`'s under `~/.gemini`. They appear in each CLI's own resume list.
- **`agy` tool caches**: `agy` saves the app's tool descriptions in `~/.gemini/antigravity-cli/mcp/`, under `orchestrator` and `orchestrator_orchestrator`. Delete those two folders to remove them.
- **Task worktrees and branches**: worktrees live in `~/.orchestrator/worktrees`, and their `task/<name>` branches live in your repositories. **Finish task** in the app removes a task's worktree when nothing in it is unsaved, unpushed or unmerged (a squash or rebase merge counts as merged). Otherwise the task stays open and shows what is in the way; **Finish anyway** closes it while keeping the worktree, and **Reopen task** takes it up again. Branches are never deleted by the app. To remove the rest by hand, run `git worktree remove <path>` in the repository, then `git branch -D task/<name>`.
- **The `orch` command**: one small file, usually `~/.local/bin/orch`. **Setup > The orch command > Remove** deletes it, or delete it yourself. The app never edits your shell's settings.
- **The data folder**: delete `~/Library/Application Support/Orchestrator` to forget every project, chat, rule and message.

When a Claude chat moves to another Claude account or is imported into a task's worktree, the app temporarily copies that one session's `.jsonl` file into the target account's `projects/` folder (never overwriting an existing file) and deletes that staged copy once Claude has forked it. When a Gemini chat moves to another Gemini account, the app copies its `conversations/<id>.db` and `brain/<id>` into the target account without modifying the original or overwriting unknown files (setting aside only an untouched older copy this chat itself left behind when returning to that account). Account folders created or updated through Guided setup or Setup record their links, managed file hashes and `.pre-share` set-asides in `.orchestrator-managed.json` so unticking restores them cleanly; `projects/`, `history.jsonl`, `.claude.json`, credentials, `conversations/` and `brain/` are never touched.

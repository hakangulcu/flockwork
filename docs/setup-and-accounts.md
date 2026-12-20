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

An account is one CLI paired with one config folder. The app scans for them on every start and on **Rescan**:

- **Claude**: `~/.claude` (the CLI's default), when the folder exists or `claude` is on your `PATH` or in `~/.local/bin`.
- **Claude `<name>`**: every `~/.claude-<name>` folder that holds a Claude Code config (for example `~/.claude-personal`). The app runs `claude` with `CLAUDE_CONFIG_DIR` set to that folder.
- **Gemini**: `agy` on your `PATH` or in `~/.local/bin` (default folder `~/.gemini`, `configDir: null`).
- **Gemini `<name>`**: every `~/.gemini-<name>` folder that holds an `agy` config (`.gemini/antigravity-cli` or `.gemini/config`). The app runs `agy` with `HOME` set to that folder; managed `<account>/.zshenv` restores your real `HOME` outside `agy --sandbox`, and `<account>/.gitconfig` carries harmless git identity inside the sandbox.

Accounts are listed in `accounts.json` inside the data folder (Setup shows the exact path). Accounts discovered later are appended unless you removed them from Orchestrator; nothing you wrote in `accounts.json` is removed or renamed. Rename an account or change its colour and icon in Setup, or edit the file directly:

```json
[
  { "name": "Claude Work", "provider": "claude", "configDir": null },
  { "name": "Claude Personal", "provider": "claude", "configDir": "~/.claude-personal" },
  { "name": "Gemini", "provider": "gemini", "configDir": null },
  { "name": "Gemini Personal", "provider": "gemini", "configDir": "~/.gemini-personal" }
]
```

`configDir: null` uses the CLI's default folder. To keep an account from being used, leave it in `accounts.json` and exclude it from the allowed accounts in **Rules**.

Setup shows, per account: sign-in state, email address, plan and organisation (when the CLI reports them), limits left, open and running chats, CLI version (and whether it is a tested version), models and folder. An account whose CLI is missing or signed out is never offered for a new chat, and the app refuses to start chats on it. If `ANTHROPIC_API_KEY` is set in the environment where the app started, Setup warns that Claude chats may bill that key instead of your plan.

### Managing accounts in Setup

- **Sign in** runs your own CLI (`claude auth login` or `agy login`) so it opens your browser as usual, with a **Copy sign-in link** button (which asks Google to show the account picker so you can choose another Google account), a collapsed **Show CLI** view if you need to copy an address or answer a prompt, and **Cancel** to stop it. The app never logs or stores CLI output or one-time addresses. If two Gemini accounts end up signed in with the same Google email, Setup flags it plainly on the later one and offers **Sign in with another account** (which runs `agy login` directly without signing out).
- **Sign out** asks first, names the account, its folder, any other Gemini account sharing the same Google email (which may be signed out too), and any running chats that will be stopped, then runs `claude auth logout` or `agy logout`. That signs out that CLI in every terminal on this Mac, not only in Orchestrator.
- **Add Claude account** creates a new `~/.claude-<name>` folder (with optional symlinks to your `settings.json`, `skills`, `agents`, `hooks`, `plugins`, `sessions` and `CLAUDE.md` in `~/.claude`, never overwriting existing files and never sharing `projects/`, `history.jsonl` or `.claude.json`). If that folder already exists and holds a Claude config, Orchestrator uses it without changing anything inside.
- **Add Gemini account** creates a new `~/.gemini-<name>` folder (used as `agy`'s `HOME`). Folder trust, model, sign-in and conversations stay separate per account. Orchestrator has `agy` keep that account's sign-in in its own folder instead of the macOS keychain, which such a folder does not have (without this, macOS shows "Keychain Not Found"). So sign in from Setup: an earlier `HOME=~/.gemini-<name> agy login` in a terminal does not count there, and for `agy` in a terminal on that account put `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` in front. Before every start, Orchestrator writes your deny/ask rules and sandbox switches (`enableTerminalSandbox`, `allowNonWorkspaceAccess`) from `~/.gemini` into that account's `settings.json` (plus allow rules when sharing is on, keeping all other keys untouched and dropping rules you later remove from `~/.gemini`). Folders found on disk default to not sharing until you turn **Share settings with ~/.gemini** on in Setup > Edit; turning sharing off removes unchanged managed `mcp_config.json`, `AGENTS.md`, app-added allow rules and shared folder links pointing to `~/.gemini`. Folders you edit (`config/hooks`, and optionally `config/plugins`, skills and rules) are symlinked; `hooks.json`, `.zshenv` and `.gitconfig` (and optionally `mcp_config.json` and `AGENTS.md`) are written atomically (`0600`) and only updated while unmodified outside Orchestrator. If `hooks.json` is weaker than `~/.gemini`'s, Setup warns and blocks Auto mode chats on that account. When **When an account limit is full** is on in **Rules**, Setup also flags any account not yet included and offers a one-click option to let it take over.
- **Add local model** adds **Ollama on this Mac** (`http://127.0.0.1:11434`) or a **Server address** without a key. Plain `http` is refused for hosts outside this Mac and the local network, and any address outside this Mac warns once that chat text and files go there. Orchestrator never starts Ollama or downloads models: when Ollama is offline or empty, Setup shows the state and a copyable `ollama serve` or `ollama pull` command. Models come from `/api/tags` (with size on disk) or `/v1/models`; no prices, limits or effort levels apply. Each local account gets an isolated `~/.claude-local-<name>` folder without sign-in, runs `claude` with an allow-listed environment, `--setting-sources user`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and the endpoint, token and model names pinned in both the environment and `--settings` (so no repository `env` can redirect traffic to Anthropic). Your `~/.claude/settings.json` `permissions.deny`, `permissions.ask` and `PreToolUse` hooks (and never its `allow`, `env` or helper commands) are carried into `--settings` at every start too, and the chat refuses to start if the file cannot be read. Repository `permissions.deny`, `permissions.ask` and `hooks` from `.claude/settings.json` and `.claude/settings.local.json` are carried into `--settings` at start (never `env`, `allow` or helper commands; if either file cannot be read, the chat does not start), and the repository's `CLAUDE.md` is passed with the app's instructions (cut at about 2,000 words with a note where the rest is). Existing `~/.claude-*` folders pointing at a local address are left untouched. By default one turn runs at a time per Ollama account (`maxConcurrent: 1`, editable in Setup); waiting chats queue first in, first out. Local accounts are never included in automatic limit handover unless you tick them in Rules.
- **Remove** unlists an account with no open chats from Orchestrator and remembers not to re-add it on Rescan. It never deletes the folder or signs out. Removed accounts stay listed in Setup with **Add back**, which restores them with their original ID, folder and settings so older chats and rules still match.

## Account limits, moving chats and automatic handover

- **Account limits.** The status bar shows each account's remaining limits once its CLI reports them. Reset times show the weekday when the reset is not today. When a limit resets, you get one notification naming the chats with work waiting. When a reset time is not known, a chat with work waiting tries again every 5 minutes.
- **Per-model limits.** A limit on one model (Claude has weekly per-model limits, for example for Fable) blocks only that model on the account: chats on other models keep running there and the account is not shown as full. With automatic moves on, the chat moves to an allowed account where that same model has room; the app never switches the model by itself. If none has room, the chat stops, names the model, the account and the reset time, and offers one click to continue with another model on the same account.
- **Moving a chat to another account.** Choose another allowed account in a chat's settings (while it is not in a turn) to move it in place: same place on the map, card, team, coder role, asks, needs and transcript. Moving a Claude chat to another Claude account copies its session file and forks it under a new session ID, removing the staged copy once the new session file is on disk. Moving a Gemini chat to another Gemini account makes a consistent copy of its conversation SQLite database (WAL included) and `brain` folder without touching the original or overwriting unknown files; when a chat returns to an account whose older copy was untouched since it left, Orchestrator sets that older copy aside in the same folder, puts the newer one in place, deletes the set-aside copy once the chat takes up work there, and puts the old copy back (falling back to the app's summary) if `agy` cannot open the new one. Moving between Claude and Gemini (or when no session file can be copied) starts a fresh session with a summary made by the app from its own records.
- **Automatic move when a limit is full.** Nothing moves by itself until you turn **When an account limit is full** on in **Rules** (whole app, project or task) and tick which accounts may take over, either to the account with the most weekly limit left or in a fixed order. In "most weekly limit left", accounts with a fresh known weekly percentage always come before accounts whose limits have not been read or are stale (those are tried only when no account with known limits is free). When an account hits its limit, a cut turn moves at once and continues without repeating finished work; idle chats move lazily on their next turn, and stay on the new account after reset. If no allowed account has limit left, the chat stops at the limit and tells you. Cards at a limit offer **Move** (when another allowed account is free) and **Rules**.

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
- **MCP tools on `127.0.0.1`.** Each chat receives the app's tools (`list_chats`, `ask`, `ask_many`, `tell`, `interrupt`, `open_chat`, `new_task`, `need_user`) from the local engine as an MCP server on `127.0.0.1`.
- **Git remote polling.** For open tasks with unmerged work, the app asks the project's remote, using your own `git`, where the base branch stands and fetches it when it moves: every 5 minutes, every minute while a chat waits for a merge, and less often when the remote does not answer. It uses git only, never GitHub's API, and never prompts for a password.
- **Your own CLI setup stays active.** Chats load your setup just like terminal chats: your `CLAUDE.md` files, agents, skills, hooks and MCP servers, and `agy`'s own settings. Claude chats on a screen add hooks and a status line via `--settings` for that process only, reporting to the engine on `127.0.0.1`; your own hooks and status line keep running. Gemini chats on a screen load the app's tools and rules as an `agy` plugin and per-process settings in a temporary chat folder.

## What it leaves behind, and how to remove it

- **Chat sessions** stay where each CLI stores them, like terminal chats: Claude's in `~/.claude*/projects`, `agy`'s under `~/.gemini`. They appear in each CLI's own resume list.
- **`agy` tool caches**: `agy` saves the app's tool descriptions in `~/.gemini/antigravity-cli/mcp/`, under `orchestrator` and `orchestrator_orchestrator`. Delete those two folders to remove them.
- **Task worktrees and branches**: worktrees live in `~/.orchestrator/worktrees`, and their `task/<name>` branches live in your repositories. **Finish task** in the app removes a task's worktree when nothing in it is unsaved, unpushed or unmerged (a squash or rebase merge counts as merged). Otherwise the task stays open and shows what is in the way; **Finish anyway** closes it while keeping the worktree, and **Reopen task** takes it up again. Branches are never deleted by the app. To remove the rest by hand, run `git worktree remove <path>` in the repository, then `git branch -D task/<name>`.
- **The `orch` command**: one small file, usually `~/.local/bin/orch`. **Setup > The orch command > Remove** deletes it, or delete it yourself. The app never edits your shell's settings.
- **The data folder**: delete `~/Library/Application Support/Orchestrator` to forget every project, chat, rule and message.

When a Claude chat moves to another Claude account or is imported into a task's worktree, the app temporarily copies that one session's `.jsonl` file into the target account's `projects/` folder (never overwriting an existing file) and deletes that staged copy once Claude has forked it. When a Gemini chat moves to another Gemini account, the app copies its `conversations/<id>.db` and `brain/<id>` into the target account without modifying the original or overwriting unknown files (setting aside only an untouched older copy this chat itself left behind when returning to that account). **Add Claude account** and **Add Gemini account** in Setup create their `~/.claude-<name>` or `~/.gemini-<name>` folders without overwriting existing files or changing an existing folder. On secondary Gemini accounts, Orchestrator keeps protections synced in `settings.json` and manages `hooks.json`, `mcp_config.json`, `AGENTS.md`, `.zshenv` and `.gitconfig` (only replacing managed files it wrote itself that were not modified since). Otherwise the app writes nothing into `~/.claude*`, `~/.claude.json` or `~/.gemini` itself.

# Company rules

A company, or one careful user, can set limits that nobody loosens by accident or with a click. They are in one file that only an administrator can write:

```
/Library/Application Support/Orchestrator/policy.json
```

The folder has the app's earlier name. The app reads this file and never writes it. Without the file nothing changes. The rules lie over your own settings and only make them tighter: no project, branch, chat or setting can allow what the file does not. The app takes up a change within a minute.

## An example

```json
{
  "version": 1,
  "note": "Questions: it@acme.com",
  "vendors": ["claude", "gemini"],
  "accounts": [
    { "vendor": "claude", "organisation": "Acme" },
    { "vendor": "gemini", "emailDomain": "acme.com" }
  ],
  "models": ["*sonnet*", "*haiku*", "gemini-*"],
  "askNothing": false,
  "acrossAccounts": false,
  "moveToOtherVendor": false,
  "keepRecord": true,
  "folders": [{ "path": "~/work/bank", "vendors": ["claude"], "permissionModes": ["manual"], "push": false }]
}
```

To put it there, and to look at it afterwards in **Settings** under **Permissions**, where each rule shows as fixed:

```
sudo mkdir -p "/Library/Application Support/Orchestrator"
sudo install -m 644 -o root -g wheel policy.json "/Library/Application Support/Orchestrator/policy.json"
```

## What it can say

Only `version` is needed. What is left out has no rule.

| Word | Meaning |
|---|---|
| `version` | `1` |
| `note` | A text that Settings shows with the rules, and that each refusal ends with, such as whom to ask |
| `vendors` | Any of `"claude"`, `"gemini"`, `"grok"`, `"codex"`, `"local"` (models on this Mac or a server) |
| `accounts` | An account must fit one entry. In an entry all of these must be true: `vendor`, `emailDomain`, `organisation`, `plan` (as Settings shows it), `server` (the host of a local model's address), `name` |
| `models` | Model ids or names; `*` stands for any letters |
| `permissionModes` | Any of `"auto"` (Auto), `"accept_edits"` (Accept edits), `"manual"` (Ask first). Ask first is always allowed |
| `askNothing` | `false`: no chat works in Auto, the mode that asks nothing |
| `push` | `false`: chats may not push or open pull requests. You still can, with the button in a branch's panel |
| `acrossAccounts` | `false`: chats do not see chats on another account, and cannot write to them |
| `moveToOtherAccount`, `moveToOtherVendor` | `false`: no chat and no master role moves there, by hand or at a limit |
| `keepRecord` | `true`: the app deletes no copy of a chat. It otherwise drops its copy of a chat from a terminal 14 days after that was closed |
| `compareReports` | `false`: the app does not ask a model by itself [whether an agent's warning reached the user, nor whether something was done that nobody told him](chats-and-tasks.md#what-an-agent-warned-of-or-did-and-you-may-not-have-heard) |
| `folders` | Rules for the repositories in a folder, with their worktrees: `path` and any of the first group (`vendors` to `push`). They count besides the general ones |

## What happens

- **Something is not allowed.** The app does not do it, and says which rule of the company says so: for you, for other chats, for the `flockwork` command, and for imported chats. A chat in a mode that is not allowed any more goes to the next one that asks more.
- **The file cannot be used**, because it is broken, cannot be read, is for a newer version of the app or has a word that the app does not know. No new work starts, and every refusal says why. Turns that run go on, under the last rules that the app could read, and so do the questions that chats asked each other before.
- **The rules change while a chat works.** Its turn goes on. Its next one starts only if the new rules allow it, also one that the CLI begins by itself or that you type on its screen. Where it needs that, the app first starts its CLI again: what is half typed there and its background tasks end then.
- **A chat is taken from a folder with rules into a branch of another project.** The rules of that folder stay with it, also when it moves to another account.

## What it cannot do

It guards the app, not the Mac. Someone who wants to get around it can.

- **A CLI that is started by hand** in a terminal (`claude`, `agy`, `grok`, `codex`) is outside its reach, and so is one that a chat starts with a shell command. For Claude Code, set its own managed settings too. Where the rules refuse a chat, the `claude` of the shell setup starts plain Claude Code.
- **The app runs from source.** Who changes its code can take the check out.
- **An account's name proves little.** The app gives a name in `accounts` to no other account, but a folder with such a name, or `accounts.json`, can be changed by hand. Use `organisation` or `emailDomain`: the CLI reports them, and the app asks again before a chat's CLI starts and before it refuses one for its sign-in, at most once a minute. Where the CLI gives no answer, no chat starts there. If you sign in as somebody else while a chat runs, the app sees that only when its CLI starts the next time, or when it next checks the account.
- **Claude Code's own settings files can hold a key or another server** (`env`, `apiKeyHelper`) or put another model behind a name, which it then uses in place of what the app set. The app checks only the environment it was started in. Managed settings of Claude Code can fix these.
- **A push is hard to stop.** Every chat is told not to push. Claude, and Gemini on its own screen, also refuse `git push` and `gh pr create`. Grok, Codex and a Gemini chat without a screen are only told, and nothing stops one that does not listen. A script that pushes gets through too. Protect the branches on the server.
- **Chats work beyond their folder.** A rule for a folder counts for chats that start in it, or in a folder that holds it. A shell command elsewhere can still read it, and a second copy of the repository elsewhere has no rule.
- **Subagents choose their model themselves**, and the app does not stop that.
- **The record is a file of the user's**, who can delete it.

If Settings says that the file can be changed without an administrator, set its owner to root as above.

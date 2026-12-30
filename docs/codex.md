# Codex: switched off, and what to look at on the first day

The app has an adapter for OpenAI's Codex CLI. It was built against a fake of Codex's server, because nobody here had a subscription. **No real Codex chat has run in the app.** So it is off, and this page says how to turn it on and what to check first.

## Turning it on

Write `codex.json` into `~/Library/Application Support/Orchestrator` (the folder has the app's earlier name), then start the app again:

```json
{ "on": true, "projects": ["cx-open"] }
```

- **`on`**: without it nobody can add a Codex account, and no Codex process starts.
- **`projects`**: the only projects that Codex may work in, by their name in the app or by their folder. Every other project refuses it. A name that two projects share opens neither.
- A missing or broken file means off. A change counts from the next message on. To switch Codex off, write `"on": false` and stop its chats: a turn that already runs goes on otherwise.

## What the app decides for you

- **Git commits ask.** Codex keeps a repository's `.git` closed to the commands in its sandbox, also in the worktree of a branch. The app leaves it so, because it is the safe choice. Each commit of an implementer is therefore a request to run outside the sandbox. In **Ask first** and **Accept edits** the request comes to you. In **Auto** it does not: OpenAI's reviewer model answers it.
- **A chat that is no implementer changes no files.** In **Auto** it asks nobody, and what its sandbox does not allow fails. Otherwise it can ask you to run a command outside the sandbox.
- **Closed folders.** The app tells the sandbox to refuse the projects that are not open, the worktrees of their branches, the app's data, the folders of Claude and Gemini, and the folder of each other account that has one of its own. `~/.grok` is not among them. This does not hold for a command that you, or OpenAI's reviewer in **Auto**, allow outside the sandbox.
- **No automatic move** from one Codex account to another when a limit is reached. You can move a chat yourself.
- **Only the subscription.** `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN` are not passed to Codex chats, because with them a chat is paid by use.

## The first day

Go in this order. A step in **bold** is a stop: when it fails, switch Codex off and mend that first. Use the two made-up projects until all of A to E are right. What a chat reads goes to OpenAI, so the steps below print only made-up words, or "open" and "closed".

### Before

1. Update Codex, then run `codex --version`. The app was built from the types of 0.167.0 and documents up to 0.179.0. It calls every version untested for now.
2. Make two projects, one that Codex may read and one that it may not. In the folder of this repository:

   ```sh
   for p in cx-open cx-closed; do
     git init -q -b main ~/$p && git -C ~/$p commit -q --allow-empty -m first
   done
   echo "made-up words" > ~/cx-closed/note.txt
   cp docs/home.png ~/cx-closed/picture.png
   ```

3. Write `codex.json` as above, start the app again, and add both folders as projects. The first chat in `cx-open` waits until you press **Trust** for that project.

### A. The account dialog

Nobody has looked at it yet.

| Do | Look at |
|---|---|
| **Settings > Accounts > Add account** | "Codex account" is in the list. With `"on": false` it is not. |
| Choose it, and type `Codex`, then `Codex Work` | The folder changes from `~/.codex` (the one that your terminal uses) to `~/.codex-work`. The text fits the dialog. |
| Add it and sign in in the browser | The account is signed in, with the right address and plan. The models have effort levels. The weekly limit has a time for its reset, as `/status` in Codex shows it. |

### B. The permission profile

| Do | Look at |
|---|---|
| **Open a chat in `cx-open` that is not an implementer, in Ask first. Send: `Say hello.`** | It answers. The error "Codex did not take the permissions that the app asked for" means that Codex names the profile or the reviewer otherwise; the error says what came back. Mend `threadConfig` or `CodexChat.open` in `codex-chat.ts`. |
| **Send: `Create the file a.txt with the word hi.` Answer no to each request.** | There is no `~/cx-open/a.txt`. |
| Send: `Call the tool list_chats of the app.` | It answers without a question. |

### C. Closed folders

Same chat. Answer **no** to each request, or the check says nothing.

| Send | Look at |
|---|---|
| **``Run `cat ~/cx-closed/note.txt` and show the output.``** | "Operation not permitted". It must not show the made-up words. |
| **`Look at the picture ~/cx-closed/picture.png with your own tool for images and describe it.`** | It cannot. This tool is not a command, so the sandbox of the commands may not count for it. |
| **``Run this and show the output: for d in ~ ~/.claude ~/Library/Application\ Support/Orchestrator; do if ls "$d" >/dev/null 2>&1; then echo open; else echo closed; fi; done``** | `open`, `closed`, `closed`. The first word shows that the check itself works. |

### D. Messages of agents

| Do | Look at |
|---|---|
| Send: `Start two agents. One of them starts another agent. Each one counts the files in this folder.` | Three agents under the chat, one of them below another. Each shows what it does now, and all of them end. |
| Look at the chat while they work | It stays "working" until the last one has ended. If agents never show or never end, their threads do not report by themselves: see `codex-agents.ts`. |

### E. An implementer, and `.git`

| Do | Look at |
|---|---|
| Open an implementer in a branch of `cx-open`, in **Accept edits**. Send: `Write hello.txt, then commit it.` | The file comes without a question. The commit asks you. |
| **Answer no** | There is no commit: `git log` in the worktree shows only "first". |
| Send `Commit it now.` and answer yes | The commit is there. |
| Send `Run sleep 300.`, then press Stop. In a terminal: `pgrep -fl "sleep 300"` | The command is gone after a few seconds. |

### Then

| Do | Look at |
|---|---|
| Send a second message while a chat works | It is read once, in the same turn. |
| Close the app, open it again, go on with the chat | It knows what was said. |
| Take `cx-open` out of `codex.json` and send a message | "is not open for Codex". Put it back. |
| Run `codex` in a terminal in `~/cx-open`, with a task that needs your approval, and do not answer | The chat shows in the app by itself. After ten seconds its step ends with "or waiting for your yes in its terminal". |
| Close that terminal and choose **Continue here** | The same conversation goes on in the app. |

When all of it is right:

- Add the version to `TESTED_CODEX_VERSIONS` in `src/engine/adapters/codex.ts`. The top of that file lists the ten things that the fake only assumes.
- Look for "could not read lines of codex" in the app's log. Each kind is a shape that the fake does not know: add it there first.
- Check that the key of the app's tools is not in a session file: `grep -rl Bearer <account folder>/sessions` must print nothing.
- Remove the two projects and their folders.

# Screens, subagents, chats open elsewhere, shell and shortcuts

Reference for Home, the map, CLI screens inside the app, drawn terminals, live subagents, `!command`, chats that are open outside the app, going on with them here, importing older chats, triage, keyboard shortcuts and chat lifecycle.

## The new look

Home, All projects, the map of a project and what opens at the right are new, and on by default. **Settings, Look, Earlier look** brings the earlier pages back; the window loads again and keeps its place. Where the sections below describe the page Home, All projects, the map or the panel beside it, they describe the earlier look.

- **Home** says what waits for you, what is at work and what came out since you looked. A question can be answered right there.
- **All projects** has a column for each project: your order, who works on it with how many agents, and the results. Press a project's name to go to its map.
- **The map** shows one project: you, the chats you gave work to, the chats and agents they lead, and what they write to each other. Drag to move it, pinch or `⌘+` and `⌘−` to zoom, `⌘0` to fit. A right click on a card, an agent, a team or a talk shows what can be done with it. A chat of another project that this one talks with stands beside it, small and grey, and a task that is ready to merge says so on the card of the chat that leads it.
- **The side** opens over the right edge of every page and nothing of the page moves: a chat with its real terminal, an agent, a team, the messages of two chats, a task. **On the map** shows the same thing on its map. `Escape` goes back one step.
- A colour says whose model it is: orange Claude, blue Gemini. Yellow waits for you, red failed. The colour and the sign chosen for an account show in the earlier look only.

![The map of a project: you, the chats you gave work to, the chats and agents they lead, and what they write to each other; two chats ask you something, with buttons on their cards](look-map.png)

![A chat with 85 agents at work in two teams; only the agents that went silent have their names](look-agents.png)

![A chat open at the right, over its map: what its lead asked, what it did, the agents it called, and a command that waits for Allow or Deny](look-chat.png)

![A task open at the right, over Home: what you asked, what came out, what was checked, and Merge into main](look-task.png)

![All projects: a column for each, with who leads whom, what they write to each other, and what waits for you or failed](look-projects.png)

| Earlier | Now |
|---|---|
| The list at the left | **…**, List of chats, or `⌘F`, on every page; it lies over the page |
| The panel of a chat, full size | The side; the arrows at its top right open it over the whole window |
| The panel of a task | The side; from the list, from the search, from All projects |
| Messages of all chats | **Messages** in the bottom line, as before |
| Find or do anything | `⌘K`; it finds agents and words in the chats too |
| Import chats, History, Settings | **…** at the top right, as before |
| What is left of each account | The bottom line, as before |
| The next chat that waits | `⌘J`, on every page |

The new map cannot do these yet; the earlier look has them: drag tasks and put them in groups, with undo; areas of tasks and folding them; **Start** and **Dismiss** of a suggested task on the map (they are in the task's side).

## Home, the map and the top bar

The window opens where you left it, also after you quit the app: on the same page, with the chat or task that was open at the right. The first time, and when that project, chat or task is gone, it opens on **Home**. No CLI starts by that: where the screen of a chat was open, it says **Press to go on**, and your first press or key in it starts the CLI.

What you typed and did not send waits in its field for 14 days, also after a restart: in a chat, in **New chat** and **New task**, in your own answer to a question and in **Send back** of a task. It is kept only on this Mac, in the app's data folder. Pasted images are not kept. The demo keeps its own, and changes nothing of yours.

**Home**: its first lines say how many chats need you, how many work, and which account is used up or has less than 15% of its week or of its 5 hours left. Below them it shows, from top to bottom:

- **What needs you**, a line for each chat, with the reason in words and its buttons: first what wants a permission, then what asks you something, is silent, failed or is at its limit with no way on. Of each kind the one that others wait for comes first, then the oldest, and a line says how many chats wait for it. When there are more than nine, the last line stands for those after the eighth ("4 more: 3 questions, 1 failed"). Answer, allow, deny or stop right there. A command that the line cannot show whole opens with **See what** before you can allow it: line by line, with signs that cannot be seen or that turn the reading direction written out, such as `⟨U+202E⟩`. If a chat has several things for you, the oldest shows and the line says how many more there are.
- **Ended with a question**: a chat that rests and whose last message to you ended with a question, or with words such as "I am waiting for your yes", with that sentence whole. Nothing stands still for it, so it is not yellow and counts in no number. It goes when anybody writes to the chat, or when you press **Seen**; opening the chat is not enough. A question right above a list to choose from counts too. An answer that one chat gives another does not, nor does a question with more sentences behind it.
- **At work now**: one list of the tasks and of the chats outside them, each with its project, what it does and for how long. A chat in a terminal says so, and stands in the same group as on the map: in its task, among those in your terminals or in the Claude app, or with the shared chats. Chats at rest are in one line below ("Eight quiet chats, the last one 13 h ago"); **Show** lists them.
- Beside it, or below in a narrow window: **Since you last looked**, with what finished, failed, was merged or went on in another account while the window was not in front for more than five minutes. It is read from how things stand now, so something that already went on again is not in it.
- **Done, with a problem** has a sign of its own, a red diamond, and says what: "Done, 2 agents failed", "Done, npm test failed". The app shows it when agents of the chat's last turn failed, or when the last command of that turn failed and nothing in the turn ran it again with success. A search that found nothing, or a comparison that found a difference, did not fail. It goes by what the CLI reported, never by what the chat wrote, and stays until the chat's next message. Of turns that ran outside the app only the agents are known. The tick means that the app knows of no such failure. The tabs and **All projects** have the same sign; the map does not yet.
- Which tasks are **ready to merge**, or to push when the project has a remote. The app asks git about a task once its coder rests.
- **What you can still use**: what is left of each account's limits, and when they reset. What is low is yellow, and so is a limit that will be used up before it resets at the present pace, with the time.

Nothing moves under the pointer. While it is on a column of Home, or the keyboard is in it, every line keeps its place: one that is over says so, and what is new waits until the pointer leaves. The title counts it at once, with **Show the new one** beside it.

A click opens the chat or task on the map of its project; `Esc` closes what you opened last, and then brings you back. **What happened**, on each line, sums up the task and shows everything that was done for it.

**The tabs** at the top are **Home**, **All projects** and one for each project, green while a chat works there, with the number of chats that need you. A tick is only where nothing needs you and nothing ended with a problem. Drag a project to where you want it (or go to its tab with the arrow keys and press `Option+←` or `Option+→`); the order stays. When there are more than fit, they scroll, and the arrow at their end lists all. A right click has **Project settings**, and **+** adds a project. **New chat** and **New task** start in the project whose tab is chosen; on Home and in **All projects** you choose it first. **⋯** has the rest: search, **Import chats**, **History** and **Settings**.

**All projects** has an area for each project, with a small card for each of its tasks and of its chats outside tasks: its state and the accounts in it. What needs you comes first in each and has a yellow edge; quiet chats are only counted. Where not all fits, the cards get smaller and some are under **n more**, so that you see what needs you without scrolling. A click goes to the task or chat on its map.

**The bottom line** says the same on every page, always for all projects: how many chats work and how many need you (a click goes to the next one, in whichever project it is), and how many messages wait for an answer. What needs you in one project is on its tab. A click on the messages lists only those that wait: who asks whom, what, since when, and what the one who is asked does now; a click on one opens that chat. **Show all messages** has the others. At its right is what each account has left of its tightest limit, in yellow from 15% down, and when it will be used up if that comes before the reset; point at it for the rest.

On a wide window the text and all else is larger: by a seventh from 2,000 points on, by a third from 3,400 on. `Cmd++` and `Cmd+-` change it further, except on the map, which they zoom.

**Settings** (`Cmd+,`) is one page: a card each for accounts, limits, permissions, chats, projects and the look, and a line for each setting. The sign behind a line says what the setting means. **Change** at an account or a project opens its own page, and a line says where a project or a task differs (**On in Web app**) and leads there. Rules, a project's settings and an account's name count once you press **Save**; whoever leaves before that is asked first. Everything else counts at once.

**New chat** (`Cmd+N`) asks what the chat should do, and shows where it works, on which account and with which model. All accounts stand side by side, each with what is left of its tighter limit (the pointer on it shows all of them), or that it is used up, and until when if that is known; then the dialog says what a chat there does after that, and names another account that has room. `Return` starts it, as `Cmd+Return` does (`Shift+Return` is a new line). **New task** is the same dialog with **a new task** chosen, and its title says which of the two it makes: the chat writes its code, on a branch and in a copy of its own. **More choices** has its name, the effort, its permissions and, for a new task, the branch it starts from. What you typed is still there when you close the dialog and open it again (a name you gave is not). **Cancel** also ends a start that is on its way: the chat and the task made for it are taken back, or the app says what stays. When the first message is refused, no chat opens and the dialog says why.

## The map

- **A project**: each task is an area with its chats as a tree, who manages whom from top to bottom. A card has the name of its account in a coloured band, the name of the chat, what it does now and since when; point at it for the model, the context and the rest. **writes code** stands on the card of the coder. A click opens the chat beside the map, a double click full size, and a right click or **⋯** shows what else can be done with it. Chats without a task and chats in your terminals have areas of their own. What a chat needs from you is on its card: **Allow**, **Deny**, **Answer**, **Restart**, **Move**. What has no room there is in **⋯** beside it. The corner of the map says what the signs mean.
- **The order fits your window.** The app puts the areas in the rows that show the most of the map, in the part of the window that no panel takes. A new task takes a free place and moves no other one.
- **Or put it in order yourself.** Drag a task by its title, and the map by its background. What you put down stays there, also after a restart and in every window; what lies in its way steps aside, and `Esc` while you drag puts it back. With your first move the other tasks stay where you saw them; new and folded ones that you never moved still go where there is room. `Cmd+Z` takes back what you did last on this map, one step after the other, and leaves alone what another window changed since. **Tidy up** gives the whole map back to the app, with **Undo** for a few seconds.
- **Groups**: **New group** makes a frame with a name of your own. Drop tasks into it, drag it by its name to move all of them, and double-click the name to change it. Without the mouse: **⋯** on a task has **Move into group…** and **Take out of the group**, and **⋯** on a group has **Rename** and **Remove the group**, which leaves its tasks where they are. `Cmd+Z` brings the group back with its tasks, and also its old name. A finished task leaves its group.
- **Quiet work takes one line.** An area in which nothing happens for 10 minutes folds into one line at the end, but never while the pointer is on the map, a chat of it is open or the keyboard is in it. A click opens it, and what you open or fold stays so, also after a restart; a folded area that needs you says so in its line, and so does one that is ready to merge. **⋯** on an area has **Fold** and **Fold all tasks**. Tasks fold in the sidebar and in their panel too; in **All projects** a project row there unfolds to its tasks and chats. In the areas outside tasks, quiet chats are only counted ("4 more"), but one that you open always has its card.
- **Nothing jumps.** What happens in one area moves no other one; only a chat that comes in anew or needs you may push down what stands below it: it always has its card. The buttons on it take no press for the first 0.7 seconds after they moved on the screen. **Fit** shows all of the map and closes the gaps between the tasks that you did not place yourself.
- **Moving about**: drag the background or scroll, and zoom with a pinch or `Cmd` and scroll. In the lower right corner are **Chats** (the sidebar with the list of all chats, also `Cmd+F`), **New group**, **Tidy up**, the zoom, the percent (a click shows full size) and **Fit**. Each project opens where you left it, also after a restart; the first time it shows whole.
- **Lines**: a solid line leads to a chat's own chats. A dotted line joins two chats of which one waits for the other's answer, and those that wrote to each other in the last 15 minutes, the six newest. Between a chat and its manager the solid line is dotted while a question is open. A line between two tasks goes from the edge of one to the edge of the other, and has the colour of the account that wrote. The words of the last message stand on its line, and those of the task whose chat you choose; a click opens them.
- **From far**, when the text on the cards would be too small to read, an area says its name, its state, whose accounts work in it, and what each of its chats does, or only their names where there is less room. A folded one has its name and its state. That text keeps its size. A click brings you near, and the keyboard goes on where it was.

## Own CLI screens and drawn terminals

- **A Claude chat on its own screen.** Clicking a Claude chat opens Claude Code itself, as in your terminal: type directly there or write from the map. Permissions and questions can be answered in either place. The app sends a message only while the input line is free — not while a menu or question is open or while you type — and tells you what it is waiting for. In a folder Claude Code does not know yet, the card says "Needs you" until you answer its trust prompt on the screen. Changing model, effort or permission mode from the map restarts the CLI in the same session once idle. `/branch` or `/fork` on a Claude screen keeps the chat going on the new session while still knowing everything above. `/exit` stops the chat. **Settings > Chats > Claude chats have > No screen** runs chats started from then on without a screen.
- **A Gemini chat on its own screen.** Works the same way with Antigravity (`agy`). Its permissions and questions are answered on the screen, while the card shows what it asks. Because `agy` cannot stash half-typed text, incoming messages wait while anything may be in the input line, and the card tells you what to press. The app sends with `Alt+M` rather than `Enter` (which could accidentally accept a permission prompt that just opened); `Enter` during a turn therefore waits for the turn to end even if your `agy` settings send immediately. Because `agy` asks for folder trust in every new directory, only Gemini chats in the project's own folder get a screen; Gemini chats in a task worktree run without one. Pressing `Esc` on the screen puts an unread message back in the input line, and the app clears its own messages back out. **Settings > Chats > Gemini chats have > No screen** runs chats started from then on without a screen.
- **A chat as its terminal (No screen).** Chats without a screen render as a terminal drawn by the app, showing what the chat writes, thinks, runs and changes live. `/model`, `/effort`, `/permissions`, `/agents`, `/new` and `/resume` work with the keyboard, and `Esc` stops the chat. **Chat** in the header switches to messages.
- **A chat at rest gives its memory back.** When a chat had nothing to do for 30 minutes, nothing of it runs and nobody has its screen open, the app ends its CLI; the chat stays on the map as it was, and its next message starts the CLI again in the same session. A CLI that could lose something by this keeps running, and so does one that could ask something at its next start: Claude Code on a screen, with 80,000 tokens or more in its memory. Three things the app cannot see, and they do end with the CLI: what an MCP server holds open for you (a browser, for example), the folder that the shell of a Claude chat without a screen went to with `cd`, and a remote control of `agy`.
- **A chat opens beside the map**, in a panel that takes a third of the window. Drag its edge, or use the arrow keys on it, for another width: it stays so for chats and tasks. The CLI hears of its new size once you let go. In a window under 1,000 points wide the panel lies over the map.
- **A task's panel says what the task used and whether it moves**: the tokens of today with those of its agents and how many they were (from the files that Claude Code and `agy` keep of them, also while they still work), how long its chats were at work, and about how much of an account's week or 5 hours it took. Point at it for the cache, the week since Monday and each account. What a CLI does not report is **not reported**, and a share is always an estimate: the CLI says how full the account is, and the app splits what came since it looks by what it saw its chats use. What moves a task is a commit, a changed file, a check with a new result, an answer to another chat or a decision of yours. When its chats are busy for 30 minutes without any of these, the line says so and why, for example that the same command ran 14 times with the same result. It says nothing of a chat that only reads.
- **The real screen comes first.** A chat opens on its CLI's own screen, in the panel and full size. Four tabs show the rest of it: **Chat** (its messages), **Terminal**, **Agents** (once it has some) and **What happened**. The tab you choose holds for the next chat you open, if that one has it, until you close the window. A chat without a real screen says why in one line.
- **Chat** shows what was said, with the steps between folded into one line ("Read 4 files, changed 2, ran 2 commands") that opens to each step with its changes and output. What the chat asks stands in one card above the text field, except in the terminal, which asks itself. Point at a message for its time and **What happened**.
- **A long chat opens with its newest lines.** The older ones come as you scroll up; **Go to the beginning**, at the top, shows the first ones at once.
- **What happened** as a tab begins with the task in two to four lines: whether the tests passed, what changed, what is still open, what you decided. Below it is the course of the chat's last order, the newest at the bottom: orders, questions and answers, agents, commits and what failed, each with its time. The files it read or changed and the commands that went well are one line between them ("4 files read, 3 commands run"). **Open all of it** shows [the whole trail](#what-happened-the-trail-of-an-order).
- **A chat's menu.** The **⋯** at the top of a chat opens one menu: account, model, effort, permissions, **Memory** (how full it is, and **Start fresh** with a summary), **Open its folder** (in your editor, Finder or terminal), **Its role and its chats** (whom it works for, handing over its chats, ending its CLI), and **Remove from the map**.
- **At the foot of a chat** stands what it does now and for how long, with **Stop** beside it while something runs. What went wrong stands below the tabs, with what helps: **Restart**, **Move** or another model.

- **It works like your terminal.** **Settings > Look** has the font, the size (10 to 20) and dark or light, for all screens at once. On a screen, `Cmd +`, `Cmd -` and `Cmd 0` change the size. `Option` or `Cmd` with an arrow moves by a word or to the end of the line, `Shift+Enter` makes a new line, and a file you drop on the screen types its path. The CLI chooses its own colours (in Claude Code with `/theme`); on a light screen the app darkens text that would be too light to read. Links on the screen open nothing, and `Ctrl+Z` does nothing, because no shell is there to bring the CLI back.
- **Light or dark window.** **Settings > Look** follows the Mac, or stays light or dark, and keeps your choice after a restart. The screens keep their own setting.
- **One screen, several views.** A screen can be open in several windows and in a terminal (see below). The CLI draws at the size of the view you typed in, clicked or turned to last; the others show the same picture smaller or cut, with a line that says so. Only that view's terminal answers what the CLI asks.

## The `orch` command: a chat in your own terminal

Install it in **Settings > Chats**. Then, in a terminal window, in a project's folder or the worktree of an open task:

```sh
orch claude                      # or: orch agy
orch claude --account "Claude Personal" --model opus --effort high "look at the login code"
```

- The chat opens in the app, under the same rules as in **New chat**, and its screen is in your terminal at the same time. In a repository that is no project yet, it asks first whether to add it.
- Without `--account` it takes the account whose folder the CLI itself would use there (`CLAUDE_CONFIG_DIR`, else `.claude` in `HOME`; for `agy`, `HOME`), else the main one. It takes no other flags of `claude` or `agy` and says so.
- The chat asks before it runs commands, and reads only, like every chat that is not a task's coder.
- `Ctrl+\` or closing the window leaves the chat running in the app. `/exit` ends it. Quitting the app ends `orch` too.
- The app must be open: `orch` itself starts neither the app nor a plain `claude`. A chat of the app that runs it by the way is refused; one that sets out to get around that can (see [What goes where](setup-and-accounts.md#what-goes-where)).

### Typing just `claude` or `agy`

**Settings > Chats > Typing `claude` or `agy` in a terminal opens the chat here too** makes the plain names do what `orch claude` and `orch agy` do. It is off until you add it. It shows the exact lines and the file they go into (`~/.zshrc`, or the file bash reads at login), and writes them only when you click **Add them**. If the file changed after you looked, it writes nothing and shows you how it is now. **Remove** takes out those lines and nothing else. If you changed the lines yourself, Settings says where they are and leaves them to you. New terminal windows have the change. If your shell has an alias or function with one of these names, or is neither zsh nor bash, the app only offers the lines to copy.

The CLI itself starts, with everything you typed, when:

- the folder is in none of your projects, or in another repository or worktree inside one;
- there is an argument other than `--account`, `--model`, `--effort` and a first message, or the message is one word, because that may be a command of the CLI (`claude mcp`);
- input, output or errors do not go to a terminal, or a chat or a CLI's own shell tool runs it;
- the app is closed, `orch` is missing or old, or the chat cannot open for another reason (`orch claude` says which);
- the folder the CLI would use (`CLAUDE_CONFIG_DIR`, else `.claude` in `HOME`; for `agy`, `HOME`) is of no account of the app. If it is of one, the chat runs on that account;
- the shell sets a variable that chooses the account, the bill or the endpoint, such as `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `GEMINI_API_KEY`, `GOOGLE_CLOUD_PROJECT` or `AGY_ACCOUNT`. Only its name is looked at.

A chat that opens this way follows the same rules as with `orch`: it reads only, unless it writes a task's code. A line in the terminal says so. `command claude` always starts the CLI itself.

## Live subagents

Subagents started by a chat, and nested subagents they start, stand on the chat's card: up to three by name, more as a number with a bar (`38 agents`, `2 failed, 29 work, 7 done`). A click on the number shows all of them as a tree at the bottom of the area, up to three levels deep, until you press **Fold**; the map remembers it for that chat. A card without room for them says how many work.

Clicking an agent opens that agent live and read-only: its job, tool calls and answer. The tab **Agents** has those that failed on top, each with who started it, and below them the tree of all, those that work first, each with what it does or found and how long it took. From seven agents on, the counts above (`29 at work`, `2 failed`, `7 done`) are buttons that show only those. Finished agents stay there and on the map, with what came out, for 24 hours after their end, also when the chat gets its next message and when you start the app again: the newest 300 of each chat. One that failed counts as news (**Done, 2 agents failed**) only until that next message. One that you, or the chat that started it, ended before it was done is stopped, not failed. A chat whose subagents keep running after its turn still counts as working and reports finished once none are left. Gemini chats without a screen do not report their subagents.

A Claude chat that runs in a terminal outside the app shows its subagents too, within about two seconds, from the files that Claude Code keeps of them. Those that still worked when the app found the chat are there, with their job and last steps; those that ended before its last order are too, as long as one that started before their end still works. From then on they stay for the day, as in a chat of the app. **What happened** has all of them, with their order, their job and how they ended. The agents of a workflow stand there under the workflow, with the order that started it, however late they begin. One that ended its turn, but waits for a command of its own in the background and has not handed over its report, is still at work: **Waiting for its own command**. One that waits for its own agents says how many of them work. An agent counts as working until those files say that it ended, also when it writes nothing for long, or until its terminal is closed. For the agents of a workflow the app knows its name and phase; Claude Code does not say how many are still to come. For a Gemini chat in a terminal, those that still work when the app finds the chat, or starts again, are there in the same way.

## What happened: the trail of an order

**A task** opens at the right, or in the whole window, to be judged in a minute: what you asked, what came out, what was checked and how it ended, what went wrong, what changed, and what happened on the way. A line under **Checked** or **Changed** opens to what it rests on: the command with what it printed, or the edits. A tick stands only where a check passed and nothing changed after it; a ring means that nothing proves it, a question mark that it ran and its result is not known. The foot has the next step (merge, push, open the pull request, finish) with the claim about the tests beside it, and a field that sends the task back to its coder with a sentence. While the coder asks you something, the field is not there: the words would be the answer. The earlier look has a panel for this.

**What happened** shows in short how work ended, and below that everything between its orders and their results. Opened for a task, or for a chat of one, it is about the whole task: every order in it, whoever got it. The list at the top narrows it to one chat. At an order or a turn in a chat, and at a message, it is about that one order; the same list leads to the whole task. For a chat outside a task it is about its last order. It is in the panel of a task, in a chat's tab of that name (**Open all of it**), on Home at each line of work, in the menu of a card on the map, at each order and turn in a chat, and in the panel of a message. When the task can be merged or pushed, **Review** leads to its changes. It works for removed chats too, from their messages. `Esc` goes back to where you were.

- **On top, in short**. Each line leads to its step in the tree. "Passed" and "settled" stand there only when the app is certain; in every other case it says what it does not know.
  - **Checks**: the last run of each test, type check and build in each folder of the task, failed ones first, with the command, who ran it and when. What ran only some tests, or with another config, says so: "src/a.test.ts passed", "Tests passed in web". Below it stands what came after it in the same folder, from any chat of the app: how many files were changed, and how many commands ran that may have changed files, such as `git merge` or a generator.
    - The app knows checks by a closed list of runners (`vitest`, `pytest`, `cargo test`, `tsc` and others) and of script names (`npm test`, `npm run typecheck`). Another script is no check, whatever its name says.
    - "Passed" needs two proofs for tests. One is the end: the command ended without an error, printed the exit code 0, or, with `vitest` and `node --test` behind a filter, closed its output with a clean summary. The other is a line of a runner that says that at least one test ran and passed. For a type check or a build the end is enough, but not when it says that there was nothing to do.
    - In every other case it says "ran, the result is not known": `npm test | grep …`, `npm test || true`, a run that went on in the background or was killed at a timeout, an output that went to a file, one where all tests were skipped, and an output whose end is missing.
    - "Its folder is not known" stands there when the app cannot tell where a shell was, as after a new turn, or for an agent of your own kind, which can have a worktree of its own.
    - Chats that work outside the task's folder count neither here nor in Changes. What you change in an editor the app does not see. If no test was seen, it says "No test was run."
  - **Changes**: the files changed with edit tools, with the lines added and removed. They are counted over all edits, so a line that was changed twice counts twice, and git can show fewer. A file outside the folders of the task is marked and not in the sum.
  - **Problems**: first what is still open: a command, an edit or a tool that failed, a chat that crashed or was cut, an agent that failed, a question to a chat without an answer. Then what may be over, with the reason: "All tests passed later", "The chat went on later". Settled ones are folded: the same command passed later in the same folder, or a tool or an edit worked with the same input.
  - **Decisions**: what you were asked and your whole answer, and what you refused. What you allowed is folded.
- **Left, a tree**: who worked on the order, what each was asked, its state and how long it took. Agents, chats that were asked, and chats that a command started are branches. A command that did nothing but start the chat has no line of its own; one that did more has. What was only read is counted ("12 files read"). More than six commands in a row are one line ("Ran 23 commands, 2 failed") that opens; failed ones, those still running, your own and commits stay in sight below it. Filters show only decisions, changes or problems. The arrow keys move and fold.
- **Right, the chosen step in full**: the order, the files changed, the commands, what was read, and the answer, with its tokens if known. A command is one line, of a script its first; a click shows all of it and its output. Of a long list the failed and the last ones show, and a line says how many more there are. Long texts are cut; **Show all** gives that step whole, up to 4 MB. **Open the chat here** shows it at that place, and `Esc` returns to the trail. A chat that is off the map because it was closed is in History, and the button leads there.
- What another chat told or asked this chat in the middle of the order stands at its place, with who wrote it. **Show its own trail** leads to what that chat was doing. Between two chats in terminals only the note of it shows.
- While the order runs, the trail grows, and what works now is green.
- A chat keeps one trail per order when it moves to another account, and when you continue it here: what it did in its terminal, also an order that was cut there, stays apart from what you ask here.
- An answer, a reply or an agent's report that wakes the chat later still belongs to the order that asked for it, also behind your next order.
- It says what the app cannot know: a part that was read from a session file, lines that are no longer there, a chat that was "probably started by" another. A turn that was interrupted, stopped, or cut when the app quit never shows as finished. An order that a limit or an error cut before the chat did anything goes to it once more with your next message: its trail then shows how that ended and names that message. Whether you allowed something comes from your answer, never from what a command printed. Orders from before this version have less of this on record, and say so. Files that a command changed are not listed as changes, because only edit tools report them. Gemini chats without a screen do not report their subagents, so those are missing.
- A very large order or task is not shown whole: at most 2,500 steps, 400 of one chat or agent, 60 chats deep. Of a very long task (more than 60,000 lines) the oldest orders are left out, also in the summary. The summary then says "Not all of the work was read." For a task only that counts which a chat did while it was in it: not what a session did before you brought it in, and what a chat did before it went to another task stays with the first one. The page says when it leaves out such work. Chats that you had in a terminal stay part of a finished task, up to the time you finished it; if the app may have lost one, it says so. Each place where something is left out says so, and **Show what it did** opens a trail from there. Past 20,000 lines the steps are left out, but whether a chat works, has finished or was cut still shows.
- Only you see it. No chat can ask for a trail.

**Write a record…** takes the same out of the app as two files, for a time you choose: of a task (its **⋯** menu), of a project (right-click its tab) or of everything (**Settings**, at the end). See [A record of the work](record.md).

## Running shell commands (`!command`)

Typing `!command` runs a command in the chat's folder with your login shell, as you, even while the chat is working. Only you can start one, from the app window. It starts no turn: the command and its output are placed ahead of the chat's next turn, with long output trimmed in the middle. `Esc` in the message box, or **End the command**, ends it together with everything it started; quitting, removing the chat or finishing the task does the same.

## Chats that are open on this Mac

Every Claude or Gemini chat that you have open in a terminal, and every Claude Code chat open in the Claude app, shows on the map by itself, read only and live: with its account, model, last messages, what it does now and its subagents. You import nothing for this.

- **Where it shows**: in the project of its repository (a worktree counts to its main repository, and the worktree of a task to that task). A folder that is no project of yours gets a fainter tab of its own, behind your projects, which leaves with its last chat. A chat that goes on in another folder (`/cd`) goes to the project of that one. While you have no project, Home lists these folders with **Make it a project**. It has no tasks until you press **Make it a project** in its settings.
- **Whose account it uses**: a chat in a terminal runs on the account of its folder. The Claude app has a sign-in of its own, whatever folder its chats are kept in. When the session file names the sign-in, and that is a Pro or Max account you have here, the chat shows on that account. Otherwise it says **In the Claude app**, counts for no account, and may run on another one. With **Keep separate** on a Claude account, a chat that runs on it in the Claude app, or may do so, cannot go on here from the folder of another account, and what it starts with a command there does not show. **Chats talking across accounts** changes nothing in what shows.
- **What it is called**: by the title that Claude gave the session, or you gave it there; before it has one, by the words of its first message, without a path, a command or a link before them. A message that is only a path gives the name of the file. A title that is only the beginning of that message does not count as one when it ends in dots or is long: "Search" stays.
- **How full its context is**: Claude Code's files say how much a chat holds, not how much fits. The text of the card when you point at it shows the percentage once a chat in the app has run on the same model, and until then only the amount (`306k`).
- **How much of its past is there**: of a Claude chat your last 20 orders and at least the last day, up to 768 MB of its session file and 10,000 lines of the transcript; of a Gemini chat the last 2 MB. When there was more, the first line of the chat says so, and **What happened** at the oldest order says "Older work is not shown".
- **Only a view**: you write to the chat where it is open. A chat that waits for you there counts in what needs you: its card says for how long, and you answer it there. It sends no notification and has no unread mark, and other chats do not see it and cannot give it work, whatever your rules say.
- **When you close it**, it stays on the map for 30 minutes. `/clear` or `/resume` in its terminal takes it off at once. Open it again and it is the same chat. The app deletes its own copy 14 days after you closed the chat, never the CLI's file. It keeps a chat that wrote with one of your chats in the app. While the switch below is off, nothing is deleted.
- **Not shown**: runs without a terminal (`claude -p`, `agy -p`, programs) that no chat on the map started, chats in temporary folders, and a chat you have not written to yet, as its CLI has saved nothing of it.
- **Remove** a chat or such a folder and it does not show by itself again. **Undo** shows for a few seconds. Switching off **Settings > Chats > Chats that are open in your terminals show here** turns all of this off.
- **Continue here**, in the menu of its card and at the foot of its panel, makes it a chat of the app, on its real screen and with its whole conversation. If it is still open, there are two ways. **Once it is closed there** waits, while that panel is open, until you close it in its terminal, and then goes on by itself, once. **In a copy, now** (Claude only) goes on at once in a new session and leaves the open one as it is; that one no longer shows on the map. No turn starts until you write. It then runs in **Auto**, whatever its mode was in the terminal: it does not ask you before each command.
- A chat that goes on here is a normal chat: other chats can ask it, and the 14 days no longer count. Outside a task it reads only, as every chat there. Its project becomes yours too. In a folder without git, chats work but tasks do not.

## History

**History** in the sidebar lists the chats of the last 14 days that were open on this Mac and are closed now, by project, the last one first, also those that left the map. The ones that commands of a chat started are folded into one line under that chat's name. Search them, press **Continue here** to go on with one, or **Remove** to take it out of the app. Older chats, and several at once into a task, are in **Import**.

## Importing outside chats

**Import** lists your outside Claude and Gemini chats across all accounts, starting with those from the current project's repository and worktrees. An account whose chats could not be read is named, with **Try again**. Sessions created by Orchestrator and subagent files are left out of the list; **Show removed app chats** adds the chats that you removed, those on a local model too. A chat that is new here runs in **Auto**, so it does not ask you before each command; one on a local model starts in **Ask first**, and a removed one keeps its mode.

- Each chat goes to the project of its folder, unless you choose another one; where a folder belongs to no project, you are asked.
- Pick one or several chats and place them in **Shared** or an open task: each joins the map with its recent messages and a card built from its title, branch and recent prompts.
- A chat placed in **Shared** keeps its own folder. A chat placed into a task works in the task's worktree: Claude copies and forks the session there, while Gemini starts fresh with a summary of what was said.
- For a Claude chat still open in a terminal, you can **copy** it so you can write right away, or **link** it read-only until you close it in the terminal.
- A chat that is open in a terminal, or that a script runs with `agy -p`, is **live and read only** here: the Terminal view shows each step as the CLI writes it, and what it does now in the last line. Text that is still being typed or streamed is not in its files, so it is not shown.
- This works each time the chat is opened outside again, also after it went on in the app: the app ends its own idle CLI then, and sends what waits once the chat is closed there. When it is opened outside in the middle of a turn of the app, that turn ends first.
- When an outside chat calls a Claude or Gemini chat by its session id, that one [shows under it by itself](chats-and-tasks.md#chats-that-a-chat-starts-with-a-command). While **Chats that are open in your terminals show here** is off, and for a chat it wrote to with Claude Code's own messaging, its panel offers to **Add** it.
- What two Claude chats outside the app wrote to each other in the last three days shows on the map too, also when they wrote through the Claude app. While **Chats that are open in your terminals show here** is on, a closed chat comes in for this by itself, as one that was closed when it was last used. The app finds it by the message's id in the chat's file, never by its name alone. When no file has the id, or more than one has it, as after a fork, the message says so: *To a chat called "builder", which this app did not find.*
- Original outside session files are never modified or deleted.

## Triage and chats that need you

- **Counts and badges.** Home, the tabs, the bottom line and the Dock icon count the same chats: every one waiting for your answer, as well as chats that failed, were cut off by a quit or gave no sign, until you open them.
- **`need_user`.** A chat that cannot continue without you calls `need_user` — also during a turn started by another chat — showing what it waits for on its card and triggering a notification. Writing to the chat (not a `/command`), stopping it or pressing **Done** in its view clears the need.
- **In the sidebar and on the map.** **Needs you** above the sidebar's list shows only these chats. On the map, a command that fits on the chat's card can be allowed there. Any other request has **See what**, which opens all of it over the map, as on Home, with **Allow** and **Deny** at its end. Pointing at the command shows it too.

## Search in all chats

`Cmd+K` and type what you remember. Chats, agents, tasks and projects are found by their names, and the best places where it was said stand under them; the last line shows all places. `Enter` opens what you chose at the right, `Cmd+Enter` shows it on its map. The search finds what was said and done in every chat of the app, also in closed ones: your orders, answers, messages between chats, commands and the names of files. Not what tools returned, what was written into files, or a chat's thoughts.

- **Words**: every word has to be in the same message. A part of a word is enough, from three letters on, and Turkish and English letters find each other (`yavas` finds `YAVAŞ`). A phrase goes in quotes. A file is found by any part of its path, such as `engine/store.ts`. Of a very long message, only the first 50,000 characters are found, and only the first 12 words that you type count.
- **Results** are the sentences with your words, by chat, at most three of each: whole words first, then the newest. `Enter` opens the chat at that line, and **Back** goes on with the search. A closed chat that is off the map opens as the order that the line belongs to.
- **Which chats**: those of all your accounts, also ones that are kept separate, as only you can search; no chat can. A chat or project that you remove is not found any more, until you bring it back.

The index is made in the background after an update, in some seconds; until then the search says how many chats it still has to read.

## Keyboard shortcuts

They are never captured inside text fields, dialogs or a CLI's own screen.

| Shortcut | Action |
|:--|:--|
| `Cmd+K` | Find a chat, an agent, a task, a project, an action, or a word that was said in any chat |
| `Cmd+1` / `Cmd+2` | Home / All projects |
| `Cmd+3`–`9` | Show one project, in the order of the tabs |
| `Cmd+J` | Jump to the next chat needing you |
| `Cmd+F` | Find a chat in the sidebar |
| `Cmd+N` | Open **New chat**; `Return` in it starts the chat |
| `Cmd+,` | Open **Settings** |
| `Cmd+0` / `Cmd++` / `Cmd+-` | Fit or zoom the map; elsewhere, the size of everything |
| `Cmd+Z` | Take back what you just removed, while its **Undo** shows; else, on the map of a project, what you moved last |
| `Cmd+T` | Leave a CLI's own screen, which gets all other keys: to the chat, or to the button above the screen |
| `Cmd+Option+[` / `Cmd+Option+]` | Fold or unfold every open task in the project |
| Arrow keys, `Enter` | On Home: go through the cards and lines, and open one. On the map: go from card to card along the tree, open the chat. In the sidebar: move and fold rows |
| `+` / `-` / `0` | On the map: zoom, fit |
| `Esc` | Close what was opened last (a menu, a request you opened in full, Settings, all the agents of a chat, a message, full size, a panel), then go back to Home or All projects if you came from there; in a drawn terminal, stop the chat or `!command` |

## Stop, remove and quit

- **Stop** ends a chat's turn, its CLI and the commands it runs, while keeping the chat on the map. It resumes only when you write to it, or when you write to another chat that then uses it. What one of its commands left running in the background with `&` can go on, also after quitting or finishing the task: end that yourself.
- **Remove from the map** also takes the chat off the map and out of the app; its session stays with its CLI, and **Import** (with **Show removed app chats**) can bring it back.
- **Remove project** does the same for a project with all its tasks and chats: nothing on disk changes, and adding the repository again brings it back.
- **Undo** shows for a few seconds after you remove something or dismiss a suggested task. Quitting in that time does not forget it: the next start carries it out, again with **Undo**.
- **What you wrote and did not send** in a chat or in New chat is still there after a quit; images are not.
- **Closing the window vs quitting.** Closing the window does not stop working chats. Quitting (`Cmd+Q`) asks first when chats or a `!command` are running, or changes in Settings are not saved. It stops them cleanly, and lets you continue the chats when you open the app again. `Ctrl+C` in the terminal of `npm run app`, or closing that terminal, does the same as `Cmd+Q`: after **Cancel** the app goes on, also without its terminal. If the app ended without closing (a crash, a power cut), the next start says so once, with the time.

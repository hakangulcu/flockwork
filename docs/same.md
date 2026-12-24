# Does the engine still do the same?

For people who change the code of the engine without wanting to change what it does. `npm run same -- <folder of another checkout, or of a build of it>` plays 40 made-up days on both engines and compares all that leaves them: events to the window, writes to the database, what the CLIs are told, tool results, git and shell commands, the log. It prints `same`, or the first line that differs with what came before it.
The days are in `test/same/` (`run.mjs` says the options). They have a clock, ids and processes of their own, fake CLIs and real git, so one build always gives the same record; they cost no quota and do not touch the app. When the engine learns something new, add a step for it to `day.mjs` or `clis.mjs`; `npm run same -- --coverage` says which lines of the engine the days run.
Not played: the window's connection (`server.ts`), the `flockwork` command (`door.ts`) and the adapters of the real CLIs.

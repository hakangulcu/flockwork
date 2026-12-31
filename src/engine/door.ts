// The door of the `flockwork` command: a Unix socket that only the user can open. A connection opens one new chat, as the
// New chat dialog does, and then sees, types in and sizes that chat's screen. It gets nothing else: no list, no
// transcript, no chat that was there before, no request card, no setting, and never the window's token.
// Beside that one narrow slit, for a chat: `unheard` gives the chat that calls the findings of the branches that it led itself, as a text, and then
// the connection ends. Which chat calls the app finds out from the process (caller.ts), and in doubt it gives nothing. It opens, answers and
// changes nothing, and no other message is let through by it.
// And one that goes the other way: the companion of a chat that the user started in his own terminal shows that terminal here
// (`shows`, terminal-copies.ts). It gets one line back, and nothing of the app. What it sends is a picture for the windows, never a word of the user.

import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { appError, oneLine } from '../shared/clean.js';
import { BRANCH_MAX, BRANCHES_MAX, LINE_MAX, MESSAGE_MAX, NOT_UNDERSTOOD, ORCH_VERSION, OTHER_VERSION, START_MAX, WATCHING, doorDir, doorPath, lineReader, pathFits, placesPath, type FromCompanion, type FromDoor, type OrchStart, type OrchUnheard, type ToDoor } from '../shared/orch.js';
import type { Account, Chat, ChatNews, Effort, EngineEvent, Id, Project } from '../shared/protocol.js';
import { startsOnScreen } from '../shared/screen.js';
import { cutTo } from '../shared/text.js';
import { claudeConfigRoot } from './adapters/claude-common.js';
import { expandHome, realPath } from './adapters/common.js';
import { geminiHome } from './adapters/gemini-common.js';
import { callerChat, callerRefusal, showRefusal } from './caller.js';
import type { Engine } from './engine.js';
import { nameKey, plainName } from './letters.js';
import { policyModel } from './policy.js';
import { accountRefusal, type MergedRules } from './rules.js';
import { gitPlace, listBranches } from './repos.js';
import type { Viewer } from './screens.js';
import { TerminalCopy } from './terminal-copies.js';
import { repoProblem } from './worktrees.js';

const MAX_OPEN = 32; // terminals at a time
const MAX_SHOWN = 100; // the user's own ones, each up to a million characters
const START_MS = 10_000; // a caller says within this what it wants
const ANSWER_MS = 10 * 60_000; // and answers a question within this
const NO_CLI_MS = 2_000; // a CLI that is started again is back, or says so, within this
const ERROR_MS = 50; // the error comes right after the state
const PLACES_MS = 200; // changes come in groups
const SIZE_MAX = 10_000; // of a terminal's columns or rows
const NAME_MAX = 40; // as in the New chat dialog

export interface DoorOptions {
  engine: Engine;
  dataDir: string;
  home?: string;
  log?: (line: string) => void;
  refusal?: (socket: net.Socket) => Promise<string | null>; // tests: who calls
  caller?: (socket: net.Socket) => Promise<Id | null>; // the same: in which chat's shell
  showing?: (socket: net.Socket, holder: number) => Promise<string | null>; // the same: does it run what it shows?
}

export interface Door {
  close(): Promise<void>;
}

const text = (v: unknown, max = 4_000): string | null => {
  if (v === null || (typeof v === 'string' && v.length <= max)) return v;
  throw new Error(NOT_UNDERSTOOD); // never goes on without what was asked for
};
const isCount = (n: unknown): boolean => Number.isInteger(n) && (n as number) > 0 && (n as number) <= SIZE_MAX;
const isSize = (m: { cols: unknown; rows: unknown }): boolean => isCount(m.cols) && isCount(m.rows); // the screen keeps it within what it takes
const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

// Null: not from a companion, or of a kind that this app does not know.
function readShown(line: string): FromCompanion | null {
  try {
    const m = JSON.parse(line) as FromCompanion;
    if (m.type === 'shows') return m.form === 1 && Number.isInteger(m.pid) && m.pid > 1 ? m : null;
    if (m.type === 'data') return typeof m.data === 'string' ? m : null;
    if (m.type === 'size' || m.type === 'gap') return isSize(m) ? m : null;
    return m.type === 'suspended' && typeof m.on === 'boolean' ? m : null;
  } catch {
    return null;
  }
}

// Null: not from the `flockwork` command.
function readMessage(line: string): ToDoor | null {
  let m: ToDoor;
  try {
    m = JSON.parse(line) as ToDoor;
  } catch {
    return null;
  }
  switch (m?.type) {
    case 'start':
    case 'could':
    case 'unheard':
      return m; // checked once its version is known
    case 'add_project':
    case 'focus':
      return m;
    case 'keys':
      return typeof m.data === 'string' ? m : null;
    case 'size':
      return isSize(m) ? m : null;
    default:
      return null;
  }
}

function checkedStart(m: OrchStart): OrchStart {
  if (m.version !== ORCH_VERSION) throw new Error(OTHER_VERSION);
  const cwd = text(m.cwd);
  if (!['claude', 'agy'].includes(m.cli) || !cwd || !path.isAbsolute(cwd) || !isSize(m)) throw new Error(NOT_UNDERSTOOD);
  if (typeof m.message === 'string' && m.message.length > MESSAGE_MAX) throw new Error(`The first message is longer than ${MESSAGE_MAX.toLocaleString('en-US')} characters.`);
  return { ...m, cwd, configDir: text(m.configDir), account: text(m.account), model: text(m.model), effort: text(m.effort), message: text(m.message, MESSAGE_MAX) };
}

function checkedUnheard({ version, branches, all }: OrchUnheard): Pick<OrchUnheard, 'branches' | 'all'> {
  if (version !== ORCH_VERSION) throw new Error(OTHER_VERSION);
  if (typeof all !== 'boolean' || !Array.isArray(branches) || branches.length > BRANCHES_MAX || !branches.every((b) => typeof b === 'string' && b && b.length <= BRANCH_MAX)) throw new Error(NOT_UNDERSTOOD);
  return { branches, all };
}

// The project and task a folder is in. `add`: the repository that would first have to become a project.
async function placeOf(engine: Engine, cwd: string, home: string): Promise<{ project: Project; taskId: Id | null } | { add: string }> {
  const dir = realPath(cwd);
  const git = await gitPlace(dir, realPath(home));
  if (!git) throw new Error((await repoProblem(dir)) ?? `${dir} cannot be a project. Go to the folder of one repository.`);
  const { projects, tasks } = engine.places();
  if (git.worktreePath !== git.repoPath) {
    const task = tasks.find((t) => t.worktreePath && realPath(t.worktreePath) === git.worktreePath);
    const project = task && projects.find((p) => p.id === task.projectId);
    if (!project) throw new Error(`${git.worktreePath} is a git worktree that belongs to no branch of the app. Run flockwork in ${git.repoPath}, or in the worktree of a branch of the app.`);
    return { project, taskId: task.id };
  }
  const [project] = projects
    .filter((p) => !p.found && inside(dir, realPath(p.repoPath)) && inside(realPath(p.repoPath), git.repoPath))
    .sort((a, b) => b.repoPath.length - a.repoPath.length);
  return project ? { project, taskId: null } : { add: git.repoPath };
}

async function addProject(engine: Engine, folder: string): Promise<Project> {
  const before = engine.removedProjectAt(folder);
  const branches = before ? null : await listBranches(folder, null, false);
  if (branches?.problem) throw new Error(branches.problem);
  return (await engine.handleCommand({
    id: '',
    type: 'create_project',
    name: before?.name ?? (plainName(path.basename(folder)) || 'Project'),
    repoPath: folder,
    baseBranch: before?.baseBranch ?? branches!.base ?? branches!.branches[0]!,
  })) as Project;
}

// What names an account in a terminal: Claude's config folder, or the HOME agy runs with.
const folderOf = (a: Account, home: string): string => (a.provider === 'claude' ? claudeConfigRoot(a, home) : geminiHome(a, home));
const CLI = { claude: 'claude', gemini: 'agy', local: null, grok: null, codex: null }; // null: `flockwork` starts none of these

// The text of the file at placesPath.
function placesText(engine: Engine, home: string): string {
  const { projects, tasks, accounts } = engine.places();
  const own = projects.filter((p) => !p.found);
  const folders = [...own.map((p) => p.repoPath), ...tasks.flatMap((t) => (t.worktreePath && own.some((p) => p.id === t.projectId) ? [t.worktreePath] : []))];
  return [
    ...folders.map((f) => `folder ${realPath(f)}`),
    ...accounts.flatMap((a) => (CLI[a.provider] ? [`${CLI[a.provider]} ${realPath(folderOf(a, home))}`] : [])),
  ]
    .filter((line) => !line.includes('\n'))
    .map((line) => `${line}\n`)
    .join('');
}

// note: what the user may not expect.
function accountFor(accounts: Account[], start: OrchStart, home: string): { account: Account; note: string } {
  const [provider, cli] = start.cli === 'claude' ? (['claude', 'Claude'] as const) : (['gemini', 'Gemini'] as const);
  const mine = accounts.filter((a) => a.provider === provider);
  if (start.account !== null) {
    const account = mine.find((a) => nameKey(a.name) === nameKey(start.account!));
    if (!account) throw new Error(`No ${cli} account of the app is called "${plainName(start.account)}". Settings shows their names.`);
    return { account, note: '' };
  }
  const dir = start.configDir ? realPath(path.resolve(start.cwd, expandHome(start.configDir, home))) : null;
  const named = dir && mine.find((a) => realPath(folderOf(a, home)) === dir);
  if (named) return { account: named, note: '' };
  const main = mine.find((a) => !a.configDir);
  if (!main) throw new Error(`The app has no main ${cli} account. Name one with --account; Settings shows their names.`);
  return { account: main, note: dir ? ` (the folder ${start.cli} would use here is of no account of the app)` : '' };
}

function modelFor(account: Account, start: OrchStart, { defaults, policy }: Pick<MergedRules, 'defaults' | 'policy'>): { model: string; effort: Effort | null } {
  const { models } = account;
  if (!models.length) {
    if (start.model || start.effort) throw new Error(`The models of ${account.name} are not known now, so ${start.model ? `model "${plainName(start.model)}"` : `effort "${plainName(start.effort!)}"`} cannot be checked. Leave it out, or try again in a moment.`);
    return { model: '', effort: defaults.effort ?? 'high' }; // the engine takes the default, as far as it is offered
  }
  const wanted = start.model && nameKey(start.model);
  const may = models.filter((m) => !policyModel(policy, account, m.id));
  const model = wanted ? models.find((m) => nameKey(m.id) === wanted || nameKey(m.label) === wanted) : (may.find((m) => m.id === defaults.model) ?? may[0] ?? models[0]!);
  if (!model) throw new Error(`${account.name} has no model "${plainName(start.model!)}". It has: ${models.map((m) => m.id).join(', ')}.`);
  const { efforts } = model;
  if (start.effort && !efforts.includes(start.effort as Effort)) {
    throw new Error(`${model.label} has no effort "${plainName(start.effort)}". It has: ${efforts.join(', ') || 'none to choose'}.`);
  }
  // As the New chat dialog offers it.
  const effort = (start.effort as Effort | null) ?? [defaults.effort, 'high' as const].find((e) => e && efforts.includes(e)) ?? efforts.at(-1) ?? null;
  return { model: model.id, effort };
}

function nameFor(chats: Chat[], message: string | null): string {
  const about = plainName(cutTo(message ?? '', 200));
  const name = cutTo(about ? `Terminal: ${about}` : 'Terminal', NAME_MAX).trim();
  const taken = new Set(chats.map((c) => nameKey(c.name)));
  for (let i = 1; ; i++) {
    const next = i === 1 ? name : `${cutTo(name, NAME_MAX - 4)} ${i}`;
    if (!taken.has(nameKey(next))) return next;
  }
}

// What the chat would run as. Throws why there can be none.
function planChat(engine: Engine, state: ReturnType<Engine['places']>, start: OrchStart, { project, taskId }: { project: Project; taskId: Id | null }, home: string) {
  const { accounts, tasks, ownScreen } = state;
  const { account, note } = accountFor(accounts, start, home);
  const cwd = tasks.find((t) => t.id === taskId)?.worktreePath ?? project.repoPath;
  if (!startsOnScreen(ownScreen, account.provider, { cwd }, project)) {
    throw new Error(
      ownScreen[account.provider]
        ? `Gemini chats in a branch run without a screen. Run flockwork agy in ${project.repoPath}, or open the chat in the app.`
        : `Settings has "No screen" for these chats, so there is nothing to show here. Choose "Own screen" there.`,
    );
  }
  return { account, note, cwd, ...modelFor(account, start, engine.rulesFor(project.id, taskId)) };
}

// Without git and without a process: only from what the app holds.
function couldOpen(engine: Engine, start: OrchStart, home: string): boolean {
  const state = engine.places();
  const dir = realPath(start.cwd);
  const own = state.projects.filter((p) => !p.found);
  const task = state.tasks.find((t) => t.worktreePath && inside(dir, realPath(t.worktreePath)) && own.some((p) => p.id === t.projectId));
  const project = task ? own.find((p) => p.id === task.projectId) : own.find((p) => inside(dir, realPath(p.repoPath)));
  if (!project) return false;
  try {
    const { account, note } = planChat(engine, state, start, { project, taskId: task?.id ?? null }, home);
    return !note && !accountRefusal(engine.rulesFor(project.id, task?.id ?? null), account);
  } catch {
    return false;
  }
}

async function openChat(engine: Engine, start: OrchStart, place: { project: Project; taskId: Id | null }, home: string): Promise<{ chat: Chat; text: string }> {
  const { project, taskId } = place;
  const state = engine.places();
  const { account, note, cwd, model, effort } = planChat(engine, state, start, place, home);
  const chat = (await engine.handleCommand({
    id: '',
    type: 'open_chat',
    projectId: project.id,
    taskId,
    parentId: null,
    name: nameFor(state.chats, start.message),
    accountId: account.id,
    model,
    effort,
    permissionMode: 'manual', // it asks first, as both CLIs do by themselves; the user can change it on the screen
    firstMessage: start.message?.trim() || null,
  })) as Chat;
  return { chat, text: `"${chat.name}" on ${account.name}${note}, in ${cwd}. It reads only, like every chat that does not write a branch's code. Ctrl+\\ leaves it running in the app.` };
}

export async function openDoor(options: DoorOptions): Promise<Door | null> {
  const { engine, dataDir } = options;
  const home = options.home ?? os.homedir();
  const log = options.log ?? (() => {});
  const refusal = options.refusal ?? callerRefusal;
  const showing = options.showing ?? showRefusal;
  const caller = options.caller ?? ((socket) => callerChat(socket, (processes) => engine.chatsIn(processes)));
  const socketPath = doorPath(dataDir);
  if (!pathFits(socketPath)) {
    log('the flockwork command cannot be used: the path of the data folder is too long for a socket');
    return null;
  }
  const dir = doorDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!()) throw new Error('The folder of the flockwork command\'s door is not the user\'s.');
  chmodSync(dir, 0o700);
  rmSync(socketPath, { force: true }); // of an engine that was killed: the data folder's lock is ours

  const visits = new Set<(end: FromDoor) => void>();
  const shown = new Set<net.Socket>();

  const visit = (socket: net.Socket): void => {
    let state: 'new' | 'busy' | 'asks' | 'open' | 'over' = 'new';
    let start: OrchStart;
    let chatId: Id | null = null;
    let error = ''; // the chat's last one
    let unsubscribe = (): void => {};
    let timer: NodeJS.Timeout | undefined;
    const within = (ms: number, then: () => void) => {
      clearTimeout(timer);
      timer = setTimeout(then, ms);
      timer.unref();
    };
    const send = (m: FromDoor): void => {
      if (socket.writable) socket.write(`${JSON.stringify(m)}\n`);
    };
    const viewer: Viewer = {
      send: (e) => e.type === 'screen' && e.chatId === chatId && send({ type: 'screen', data: e.data, ...(e.start ? { start: e.start } : {}), ...(e.size ? { size: e.size } : {}) }),
      waiting: () => socket.writableLength,
    };
    const leave = (): void => {
      state = 'over';
      clearTimeout(timer);
      unsubscribe();
      engine.screens.left(viewer);
      visits.delete(finish);
    };
    const finish = (end: FromDoor): void => {
      if (state === 'over') return;
      leave();
      send(end);
      socket.end();
      setTimeout(() => socket.destroy(), 2_000).unref();
    };
    const refuse = (why: string): void => finish({ type: 'end', ok: false, text: why });
    visits.add(finish);

    // Has the CLI ended? One that is started again has the state 'starting' until it runs.
    const look = (chat: ChatNews): void => {
      clearTimeout(timer);
      const name = `"${chat.name}"`;
      if (chat.removedAt) return finish({ type: 'end', ok: true, text: `${name} was removed in the app.` });
      if (chat.runs || chat.state === 'starting') return;
      if (chat.state === 'crashed') return within(ERROR_MS, () => refuse(`${name} ended with an error, and is in the app${error ? `: ${oneLine(error)}` : '.'}`));
      const ended = () => finish({ type: 'end', ok: true, text: `${name} ended. It is in the app, where you can go on with it.` });
      if (chat.state === 'stopped') ended();
      else within(NO_CLI_MS, ended);
    };
    const onEvent = (e: EngineEvent): void => {
      if (e.type === 'chat' && e.chat.id === chatId) look(e.chat);
      else if (e.type === 'transcript' && e.event.chatId === chatId && e.event.item.type === 'error') error = e.event.item.text;
      else if (e.type === 'snapshot' && !e.state.chats.some((c) => c.id === chatId)) finish({ type: 'end', ok: true, text: 'Its project was removed in the app.' });
    };

    const begin = async (add: string | null): Promise<void> => {
      const project = add ? await addProject(engine, add) : null;
      const place = project ? { project, taskId: null } : await placeOf(engine, start.cwd, home);
      if (state === 'over') return;
      if ('add' in place) {
        const problem = (await repoProblem(place.add)) ?? (engine.removedProjectAt(place.add) ? null : (await listBranches(place.add, null, false)).problem);
        if (problem) return refuse(problem);
        folder = place.add;
        state = 'asks';
        within(ANSWER_MS, () => refuse('Nobody answered, so nothing was opened.'));
        return send({ type: 'ask_project', folder });
      }
      const { chat, text: about } = await openChat(engine, start, place, home);
      log(`a terminal opened chat ${chat.id.slice(0, 8)} with flockwork`);
      if ((state as string) === 'over') return; // the chat goes on in the app
      chatId = chat.id;
      state = 'open';
      send({ type: 'opened', text: about });
      unsubscribe = engine.onEvent(onEvent);
      engine.screens.open(chat.id, viewer, { cols: start.cols, rows: start.rows });
      look(chat);
    };
    let folder: string | null = null;

    // From here on the connection belongs to the copy.
    let copy: TerminalCopy | null = null;
    const show = async (holder: number): Promise<void> => {
      const why = shown.size >= MAX_SHOWN ? 'The app shows no more terminals.' : await showing(socket, holder);
      if (why) return refuse(why);
      if (state === 'over' || socket.destroyed) return;
      leave();
      copy = new TerminalCopy(holder);
      engine.terminals.came(copy);
      shown.add(socket);
      socket.write(`${JSON.stringify(WATCHING)}\n`);
    };

    const onLine = (line: string): void => {
      if (copy) {
        try {
          const m = readShown(line);
          if (m) copy.hear(m);
        } catch {
          socket.destroy(); // its companion shows it anew
        }
        return;
      }
      if (state === 'over') return;
      const shows = state === 'new' ? readShown(line) : null;
      if (shows?.type === 'shows') {
        state = 'busy';
        clearTimeout(timer);
        void show(shows.pid).catch(() => refuse('It did not work.'));
        return;
      }
      const m = readMessage(line);
      if (state === 'open' && chatId && m) {
        try {
          if (m.type === 'keys') return engine.screens.type(chatId, m.data, viewer);
          if (m.type === 'size') return engine.screens.resize(chatId, m.cols, m.rows, viewer);
          if (m.type === 'focus') return engine.screens.focus(chatId, viewer);
        } catch {
          return; // its CLI does not run just now
        }
      }
      if (state === 'new' && m?.type === 'could') {
        // Before it is known who calls: the answer names nothing.
        let could = false;
        try {
          could = couldOpen(engine, checkedStart(m), home);
        } catch {
          // no
        }
        return could ? send({ type: 'could' }) : refuse('No chat can open here.');
      }
      let next: () => Promise<void>;
      if (state === 'new' && m?.type === 'unheard') {
        next = async () => {
          const { branches, all } = checkedUnheard(m);
          const chat = await caller(socket).catch(() => null);
          if (!chat) log('the door of the flockwork command did not know which chat asked what the user was not told');
          const gone = () => (state as string) === 'over';
          const answer = await engine.unheardOf(chat, branches, all, gone);
          if (gone()) return;
          if (!answer.ok) return refuse(answer.text);
          finish({ type: 'unheard', text: answer.text });
          answer.got();
        };
      } else if (state === 'new' && m?.type === 'start') {
        next = async () => {
          const why = await refusal(socket);
          if (why) {
            log('the door of the flockwork command refused a call: from a chat of the app, or from no terminal');
            return refuse(why);
          }
          start = checkedStart(m);
          return begin(null);
        };
      } else if (state === 'asks' && m?.type === 'add_project') next = () => begin(folder);
      else return refuse(NOT_UNDERSTOOD);
      state = 'busy';
      clearTimeout(timer);
      next().catch((err: unknown) => refuse(err instanceof Error ? oneLine(err.message) : 'It did not work.'));
    };

    const decoder = new StringDecoder('utf8');
    const read = lineReader(onLine, () => (state === 'new' ? START_MAX : LINE_MAX));
    socket.on('data', (chunk) => {
      if (state === 'over' && !copy) return;
      if (!read(decoder.write(chunk))) socket.destroy();
    });
    socket.on('error', () => {}); // 'close' follows
    socket.on('close', () => {
      if (copy) engine.terminals.gone(copy);
      shown.delete(socket);
      if (state !== 'over') leave();
    });
    within(START_MS, () => refuse('The flockwork command said nothing.'));
    if (visits.size > MAX_OPEN) refuse(`The app shows its chats in ${MAX_OPEN} terminals at most.`);
  };

  const server = net.createServer(visit);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  server.on('error', (err) => log(`the door of the flockwork command failed: ${appError(err)}`));
  chmodSync(socketPath, 0o600);

  const places = placesPath(dataDir);
  let written: string | null = null;
  const writePlaces = (): void => {
    try {
      const next = placesText(engine, home);
      if (next === written) return;
      writeFileSync(`${places}.next`, next, { mode: 0o600 });
      renameSync(`${places}.next`, places); // whoever reads it now has the old one or the new one, whole
      written = next;
    } catch (err) {
      log(`the folders for the flockwork command could not be written: ${appError(err)}`);
    }
  };
  let soon: NodeJS.Timeout | null = null;
  const unsubscribe = engine.onEvent((e) => {
    if (!['snapshot', 'project', 'task', 'account', 'account_removed'].includes(e.type)) return;
    soon ??= setTimeout(() => {
      soon = null;
      writePlaces();
    }, PLACES_MS);
    soon.unref();
  });
  writePlaces();
  return {
    close: () =>
      new Promise((resolve) => {
        unsubscribe();
        if (soon) clearTimeout(soon);
        rmSync(places, { force: true });
        server.close(() => resolve());
        for (const socket of shown) socket.destroy(); // its companion calls again
        for (const finish of [...visits]) finish({ type: 'end', ok: false, text: 'Flockwork closed, and its chats stopped. You can go on with this one in the app.' });
      }),
  };
}

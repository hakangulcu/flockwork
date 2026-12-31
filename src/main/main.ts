// The Electron main process: starts the engine, opens the window, restarts the engine if it dies,
// keeps both alive while the window is closed, and stops the engine (and waits for it) on quit.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, Notification, app, dialog, ipcMain, nativeTheme, net, powerMonitor, powerSaveBlocker, protocol, screen, shell, systemPreferences } from 'electron';
import { appError, windowError } from '../shared/clean.js';
import { dataDirOf } from '../shared/orch.js';
import { CHANNELS, type ConnectionInfo, type EngineState, type NewBuild, type NotesOff } from './bridge.js';
import { fingerprint, readyBuild } from './build.js';
import { OtherVersion, launchEngine, type EngineProcess } from './engine.js';
import { startRun } from './last-run.js';
import { openLog } from './log.js';
import { appOf, oldApp, passOn, removeOldApp } from './old-app.js';
import { followApp, installOrch, lookAtOrch, removeOrch } from './orch-command.js';
import { addressOf } from './pages.js';
import { placeOf } from './product.js';
import { keepPlaces, type Places } from './places.js';
import { quitQuestion } from './quit.js';
import { addLines, lookAtLines, removeLines } from './shell-lines.js';
import { followFront, frontDir, restFront, withoutFront, writeFront } from './terminal-front.js';
import { timesOf } from './times.js';

const here = path.dirname(fileURLToPath(import.meta.url)); // dist/main
const dist = path.resolve(here, '..');
const windowDir = path.join(dist, 'window');
const enginePath = path.join(dist, 'engine', 'main.js');
const folder = path.dirname(dist); // the checkout this app runs from
const devUrl = process.env.ORCHESTRATOR_DEV_URL || null;
const forceDemo = process.argv.includes('--demo');
const APP_ORIGIN = 'app://orchestrator';
const pageOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;
const RESTARTS = 4; // attempts before the window says the engine failed
const BACKOFF_MS = [1000, 2000, 4000, 8000];
const STABLE_MS = 30_000; // an engine that ran this long gets a fresh set of attempts
const RELOADS = 3; // a minute, when the window's process dies; then the next click on the Dock icon loads it
const ownApp = appOf(process.execPath); // made by scripts/mac-app.mjs
const OLD_APP_MS = 60_000; // how often to look whether the app under its earlier name still runs
const STARTING_PAGE =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><meta name="color-scheme" content="light dark"><title>Flockwork</title>' +
      '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:13px -apple-system,system-ui,sans-serif;color:GrayText;-webkit-app-region:drag">' +
      'Starting the engine…</body>',
  );

// This start's arguments, with the app's own path made absolute (`electron dist/main/main.js` gives a relative one).
const sameArgs = process.argv.slice(1);
const ownPath = sameArgs.findIndex((a) => !a.startsWith('-'));
if (ownPath >= 0) sameArgs[ownPath] = path.resolve(sameArgs[ownPath]!);

// The page may only connect to the engine it was loaded for; a restarted engine reloads the page.
const csp = (connection: ConnectionInfo) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", // blob: the window's own object URLs for images it loaded from the engine
    `connect-src ${connection.mode === 'engine' ? `ws://127.0.0.1:${connection.port}` : "'none'"}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setName('Flockwork');

// One app per data folder: Electron keeps its own files next to the engine's data, so an app on another
// ORCHESTRATOR_DATA_DIR runs beside this one. Set before anything uses it: by itself Electron takes a folder with the
// app's name, and the user's data stays in the one that has the earlier name.
app.setPath('userData', dataDirOf(process.env));
const write = openLog(path.join(app.getPath('userData'), 'logs')); // only the one app of a data folder writes
const log = (line: string) => write(`[app] ${line}`);
// Where the open app runs from, for a second start to read. Not there: an app that has no Restart button.
const folderFile = path.join(app.getPath('userData'), 'app-folder');
if (passOn({ binary: process.execPath, folder, args: sameArgs })) {
  app.exit(0); // the new app opens, and takes the lock
} else if (!app.requestSingleInstanceLock({ folder })) {
  console.error(alreadyOpen());
  app.quit(); // one app, one engine
} else {
  try {
    mkdirSync(path.dirname(folderFile), { recursive: true });
    if (devUrl) rmSync(folderFile, { force: true });
    else writeFileSync(folderFile, forceDemo ? `${folder}\n--demo` : folder);
  } catch (e) {
    log(`could not write ${folderFile}: ${appError(e)}`);
  }
  main();
}

function alreadyOpen(): string {
  let openFolder: string | null = null;
  let demo: string | undefined;
  try {
    [openFolder, demo] = readFileSync(folderFile, 'utf8').split('\n') as [string, string?];
  } catch {
    // an older app, or one from `npm run dev`
  }
  const [from, next] =
    openFolder === folder && !!demo !== forceDemo
      ? ['', demo ? 'It shows demo data. For your own chats, quit it (Cmd+Q) and start again.' : 'It shows your own chats. For the demo, quit it (Cmd+Q) and start again.']
      : openFolder === folder
        ? ['', 'If you just built a newer version, press Restart in its window.']
        : openFolder
          ? [`, from ${openFolder}`, `To use the one in ${folder}, quit the open app (Cmd+Q) and start again.`]
          : ['', 'To use a version you just built, quit the open app (Cmd+Q) and start again.'];
  return `Flockwork is already open${from}. Its window is in front now. ${next}\nTo run another beside it, give it its own ORCHESTRATOR_DATA_DIR.`;
}

// The commit of the checkout; the build in it can be older.
function commit(): string {
  try {
    return execFileSync('git', ['-C', folder, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 1_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'unknown';
  }
}

const macSwitch = (key: string) => systemPreferences.getUserDefault(key, 'boolean');
const macTimes = () => timesOf(app.getSystemLocale(), macSwitch('AppleICUForce24HourTime'), macSwitch('AppleICUForce12HourTime'));

function main() {
  log(`app started from ${folder}, commit ${commit()}, Electron ${process.versions.electron}, macOS ${process.getSystemVersion()} (${process.arch})`);
  // The app can outlive its terminal: each line would be an error then, and that a line again, without end.
  for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
  process.on('uncaughtExceptionMonitor', (e) => log(`uncaught: ${appError(e)}`)); // what happens then stays as it is
  process.on('unhandledRejection', (e) => log(`unhandled rejection: ${appError(e)}`)); // Electron only prints a warning
  // The GPU's process and other helpers; the window's own has its line in createWindow.
  app.on('child-process-gone', (_e, { type, reason, exitCode, serviceName }) => {
    if (reason !== 'clean-exit') log(`a helper process ended: ${serviceName ?? type}, ${reason} (code ${exitCode})`);
  });
  const run = startRun(app.getPath('userData'), log);
  let lastRun = run.notice && `${run.notice} Your chats are kept. The log is in ${path.join(app.getPath('userData'), 'logs')}.`; // until the window has it
  let win: BrowserWindow | null = null;
  let places: Places | null = null; // of that window: small beside the editor, and whole
  let isSmall = false;
  let zoom = 1; // of the page
  let engine: EngineProcess | null = null; // kept until it has exited, also while it starts
  let connection: ConnectionInfo | null = null;
  let firstConnection!: () => void;
  const connected = new Promise<void>((resolve) => (firstConnection = resolve));
  let attempts = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let awake: number | null = null; // what keeps the Mac awake
  let running = 0; // chats that would stop on quit, reported by the window
  let unsaved = false; // changes in Settings that nobody saved, reported by the window
  let quitting = false; // no restarts from here on
  let asking = false;
  let askAbort: AbortController | null = null; // closes the quit dialog
  let noAsking: string | null = null; // SIGTERM, logout or shutdown: quit like a confirmed Cmd+Q, without the dialog
  let stopping = false;
  let startAgain = false; // the app was started again while it stops
  let exitNow = false;
  let build: string | null = null; // the one this app runs
  try {
    if (!devUrl) build = fingerprint(dist);
  } catch {
    // started while a build was being written: the finished one counts as new
  }
  let newBuild: string | null = null; // a newer one that is ready, as the window was told
  const notes = new Set<Notification>(); // a notification nobody references can lose its click
  let notesOff: NotesOff | null = null; // once macOS refused one, until it shows one
  let needing: Set<string> | null = null; // the chats and tasks that stand still for the user, as the window said

  const tell = (state: EngineState) => win?.webContents.send(CHANNELS.engineState, state);
  const setConnection = (next: ConnectionInfo) => {
    const reload = connection !== null;
    connection = next;
    firstConnection();
    if (reload && win) win.webContents.reload(); // new port: new CSP, new connection
  };

  async function start() {
    if (quitting) return;
    if (forceDemo) return setConnection({ mode: 'demo', reason: 'Started with --demo.' });
    if (!existsSync(enginePath)) return setConnection({ mode: 'demo', reason: 'The engine is not built yet.' });
    let lastLine = ''; // why it ended, for the window: what it says before it is ready, or Node's own words when it dies later
    let isReady = false;
    let otherVersion = '';
    const proc = launchEngine({
      enginePath,
      env: { ORCHESTRATOR_TIMES: macTimes() },
      allowedOrigins: [pageOrigin],
      log: (line) => {
        const text = line.replace(/^\[engine\] /, '');
        if (!isReady || (text === line && !/warning/i.test(line))) lastLine = text;
        write(`[engine] ${text}`);
      },
    });
    engine = proc;
    const startedAt = Date.now();
    void proc.exited.then(({ code, signal }) => {
      log(`engine exited (${signal ?? `code ${code}`})`);
      if (engine === proc) engine = null;
      keepAwake(false); // no chat works any more
      if (quitting) return;
      if (otherVersion) return giveUp(otherVersion);
      if (Date.now() - startedAt > STABLE_MS) attempts = 0;
      restartEngine(`The engine stopped (${signal ?? `code ${code}`})${lastLine ? `: ${lastLine}` : ''}.`);
    });
    try {
      const ready = await proc.ready;
      isReady = true;
      lastLine = '';
      if (quitting) return;
      log(`engine ready on port ${ready.port}`);
      setConnection({ mode: 'engine', port: ready.port, token: ready.token });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (e instanceof OtherVersion) otherVersion = why;
      log(`engine did not start: ${why.split(': ')[0]}`); // what follows is a line that it did not expect;
      // The window opens now and says so; the exit handler above schedules the next attempt.
      if (connection === null) {
        connection = { mode: 'failed', reason: why, retrying: true };
        firstConnection();
      }
    }
  }

  function restartEngine(reason: string) {
    if (quitting || restartTimer) return;
    if (attempts >= RESTARTS) {
      log(`giving up after ${attempts} attempts`);
      return giveUp(`${reason} It did not start again after ${attempts} attempts.`);
    }
    const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)]!;
    attempts++;
    log(`restarting the engine in ${wait} ms (attempt ${attempts} of ${RESTARTS})`);
    tell({ state: 'restarting', attempt: attempts, of: RESTARTS, reason });
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void start();
    }, wait);
  }

  function giveUp(why: string) {
    connection = { mode: 'failed', reason: why, retrying: false };
    firstConnection();
    tell({ state: 'failed', reason: why });
  }

  const told = (startedAgain: boolean): NewBuild | null => (newBuild ? { id: newBuild, startedAgain } : null);

  // Looks for a newer build, when the window gets focus or the app is started again. False while one is being written.
  async function checkBuild(startedAgain = false): Promise<boolean> {
    const ready = await readyBuild(dist, [build, newBuild]);
    if (ready === null) return false;
    const next = ready === build ? null : ready;
    const changed = next !== newBuild;
    newBuild = next;
    if (changed && next) log('a newer build is ready');
    if (changed || (next && startedAgain)) win?.webContents.send(CHANNELS.newBuild, told(startedAgain));
    return true;
  }

  async function restartApp() {
    if (await checkBuild()) {
      if (!quitting) await stopAndQuit(true);
    } else if (win) {
      await dialog.showMessageBox(win, { message: 'The new version is still being built.', detail: 'Press Restart again when the build is done.' });
    }
  }

  function keepAwake(on: boolean) {
    if (on === (awake !== null)) return;
    if (awake !== null) powerSaveBlocker.stop(awake);
    awake = on ? powerSaveBlocker.start('prevent-app-suspension') : null;
    log(on ? 'the Mac stays awake: Night mode is on and a chat works' : 'the Mac may go to sleep again');
  }

  const fromWindow = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!win && e.sender === win.webContents;

  ipcMain.handle(CHANNELS.connection, async (e) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    await connected;
    return connection;
  });
  ipcMain.on(CHANNELS.running, (e, n: unknown) => {
    if (fromWindow(e) && typeof n === 'number' && Number.isFinite(n)) running = Math.max(0, Math.floor(n));
  });
  // The screen may go dark. A closed lid and an empty battery end it all the same.
  ipcMain.on(CHANNELS.awake, (e, on: unknown) => {
    if (fromWindow(e)) keepAwake(on === true);
  });
  ipcMain.on(CHANNELS.unsaved, (e, on: unknown) => {
    if (fromWindow(e)) unsaved = on === true;
  });
  ipcMain.on(CHANNELS.retryEngine, (e) => {
    if (!fromWindow(e) || engine || restartTimer) return;
    attempts = 0;
    restartEngine('Trying again.');
  });
  ipcMain.on(CHANNELS.useDemo, (e) => {
    if (!fromWindow(e) || connection?.mode !== 'failed') return;
    setConnection({ mode: 'demo', reason: 'You chose demo data because the engine did not start.' });
  });
  ipcMain.handle(CHANNELS.pickFolder, async (e, what: unknown) => {
    if (!fromWindow(e) || !win?.isVisible()) return null; // a test's window is hidden: no dialog
    const r = await dialog.showOpenDialog(win, {
      title: what === 'record' ? 'Choose where the record goes' : 'Choose the repository folder',
      buttonLabel: 'Choose',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle(CHANNELS.openPage, async (e, which: unknown) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    const address = addressOf(which);
    if (win?.isVisible()) await shell.openExternal(address); // a test's window is hidden: no browser
  });
  ipcMain.handle(CHANNELS.openProduct, async (e, projectId: unknown, what: unknown) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    if (connection?.mode !== 'engine') throw new Error('No product runs here.');
    const place = await placeOf(connection, projectId, what);
    if (!win?.isVisible()) return;
    if (what === 'folder') shell.showItemInFolder(place); // shown in its place, not opened: a folder can have a name that makes macOS start it
    else await shell.openExternal(place);
  });
  const orchPlace = () => ({ home: app.getPath('home'), pathEnv: withoutFront(process.env.PATH ?? ''), binary: process.execPath, folder, dataDir: app.getPath('userData') });
  const frontPlace = () => ({ binary: process.execPath, dataDir: app.getPath('userData') });
  if (!forceDemo) {
    try {
      followFront(frontPlace());
    } catch (e) {
      log(`the terminals that you start show as the version before showed them: ${appError(e)}`);
    }
  }
  // The app under its earlier name goes once nothing needs it: no command of ours starts it, and nothing runs from it.
  function leaveOldApp() {
    if (ownApp !== 'new' || forceDemo || devUrl || !existsSync(oldApp(folder))) return;
    try {
      if (!followApp(orchPlace(), oldApp(folder))) return log('the app under its earlier name stays: the command in the user\'s terminal starts it, and is not as this app would write it');
      if (removeOldApp(folder)) log('the app under its earlier name is gone');
      else setTimeout(leaveOldApp, OLD_APP_MS);
    } catch (e) {
      log(`the app under its earlier name stays: ${appError(e)}`);
    }
  }
  // The demo looks at this Mac, but never writes to it.
  const onlyLooks = (action: unknown) => {
    if (forceDemo && !['look', 'preview'].includes(String(action))) throw new Error('This is the demo: it changes nothing on this Mac. Start the app without --demo for this.');
  };
  ipcMain.handle(CHANNELS.orchCommand, (e, action: unknown) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    onlyLooks(action);
    const command = (action === 'install' ? installOrch : action === 'remove' ? removeOrch : lookAtOrch)(orchPlace());
    if (action !== 'look') leaveOldApp(); // one that was not as this app writes it may have been what kept that
    return command;
  });
  ipcMain.handle(CHANNELS.shellLines, async (e, action: unknown, stamp: unknown, of: unknown) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    onlyLooks(action);
    const home = app.getPath('home');
    const orch = lookAtOrch(orchPlace()).file ?? path.join(home, '.local', 'bin', 'flockwork');
    const place = { home, shell: os.userInfo().shell || process.env.SHELL || '', env: process.env, orch, ...(of === 'shows' ? { front: frontDir(frontPlace().dataDir) } : {}) };
    if (action !== 'add' && action !== 'remove') return lookAtLines(place, action === 'preview');
    if (action === 'add' && of === 'shows') writeFront(frontPlace()); // first: the lines lead there
    const after = action === 'add' ? await addLines(place, String(stamp)) : await removeLines(place);
    if (of === 'shows' && after.state === 'none') restFront(frontPlace().dataDir);
    return after;
  });
  ipcMain.handle(CHANNELS.newBuild, (e) => (fromWindow(e) ? told(false) : null));
  ipcMain.on(CHANNELS.restart, (e) => {
    if (fromWindow(e) && newBuild && !quitting) void restartApp();
  });
  // The Mac draws the three buttons of the window: they stay in the middle of the top bar, whose size is the page's.
  const buttons = () => win?.setWindowButtonPosition(isSmall ? { x: Math.round(14 * zoom), y: Math.round(20 * zoom) - 6 } : { x: Math.round(24 * zoom), y: Math.round(28 * zoom) - 6 });
  ipcMain.on(CHANNELS.zoomed, (e, to: unknown) => {
    if (!fromWindow(e) || typeof to !== 'number' || !(to > 0 && to < 10)) return;
    zoom = to;
    buttons();
  });
  ipcMain.on(CHANNELS.small, (e, on: unknown) => {
    if (fromWindow(e)) places?.go(on === true ? 'small' : 'whole');
  });
  ipcMain.on(CHANNELS.pin, (e, on: unknown) => {
    if (!fromWindow(e)) return;
    places?.pin(on === true);
    win?.webContents.send(CHANNELS.pin, on === true);
  });
  ipcMain.handle(CHANNELS.pin, (e) => fromWindow(e) && !!places?.pinned);
  ipcMain.on(CHANNELS.notify, (e, n: unknown) => {
    if (!fromWindow(e) || !Notification.isSupported()) return;
    const { chatId, title, body } = (n ?? {}) as Record<string, unknown>;
    if (typeof chatId !== 'string' || typeof title !== 'string' || typeof body !== 'string') return;
    const note = new Notification({ title, body });
    notes.add(note);
    note.on('click', () => {
      notes.delete(note);
      show();
      win?.webContents.send(CHANNELS.openChat, chatId);
    });
    note.on('close', () => notes.delete(note));
    note.on('show', () => setNotesOff(null));
    note.on('failed', (_e, why) => {
      notes.delete(note);
      log(`macOS refused a notification: ${why}`);
      setNotesOff(ownApp ? 'settings' : 'stock');
    });
    note.show();
  });
  function setNotesOff(next: NotesOff | null) {
    if (next === notesOff) return;
    notesOff = next;
    win?.webContents.send(CHANNELS.notesOff, next);
  }
  ipcMain.handle(CHANNELS.notesOff, (e) => (fromWindow(e) ? notesOff : null));
  // The real screens of the chats write their words out for it. Only while it is on: that costs time at every line drawn.
  app.on('accessibility-support-changed', (_e, on) => win?.webContents.send(CHANNELS.reader, on));
  ipcMain.handle(CHANNELS.reader, (e) => fromWindow(e) && app.isAccessibilitySupportEnabled());
  ipcMain.handle(CHANNELS.lastRun, (e) => {
    if (!fromWindow(e)) return null;
    const text = lastRun;
    lastRun = null;
    return text;
  });
  ipcMain.on(CHANNELS.needsYou, (e, ids: unknown, more: unknown) => {
    if (!fromWindow(e) || !Array.isArray(ids)) return;
    const before = needing;
    needing = new Set(ids.map(String));
    const all = needing.size + (Number(more) || 0);
    app.dock?.setBadge(all ? String(all) : '');
    // The first list after a start is old news: the badge is enough.
    if (before && !win?.isFocused() && [...needing].some((id) => !before.has(id))) app.dock?.bounce();
  });

  function show() {
    if (!win) createWindow();
    else {
      if (win.webContents.isCrashed()) win.webContents.reload();
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  function createWindow() {
    win = new BrowserWindow({
      name: 'main', // Electron keeps this window's size and place under it, and brings it back onto a screen that is there
      windowStatePersistence: true,
      width: 1440,
      height: 900,
      minWidth: 280, // below 640 it is the small window
      minHeight: 480,
      show: false,
      title: 'Flockwork',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 24, y: 22 },
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181d' : '#e9ecf1',
      webPreferences: {
        preload: path.join(here, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [`--times=${macTimes()}`, `--home=${os.homedir()}`, '--channels=flockwork'], // the last: how CHANNELS begin (preload.cts)
      },
    });
    const free = (d: Electron.Display) => d.workArea;
    places = keepPlaces(
      win,
      { all: () => screen.getAllDisplays().map(free), at: (p) => free(screen.getDisplayMatching(p)) },
      path.join(app.getPath('userData'), 'window.json'),
      (is) => {
        isSmall = is === 'small';
        buttons();
      },
      (e) => log(`could not keep the place of the window: ${appError(e)}`),
    );
    win.once('ready-to-show', () => win?.show());
    let lastError = ''; // one that comes again and again is written once
    win.webContents.on('console-message', (e) => {
      const error = e.level === 'error' && windowError(e.message);
      if (!error || error === lastError) return;
      lastError = error;
      log(`uncaught in the window: ${error} (${path.basename(e.sourceId)}:${e.lineNumber})`);
    });
    let reloads: number[] = [];
    win.webContents.on('render-process-gone', (_e, { reason, exitCode }) => {
      log(`the window's process ended: ${reason} (code ${exitCode})`);
      keepAwake(false); // the window says it again once it has loaded
      if (stopping || exitNow) return;
      reloads = reloads.filter((at) => Date.now() - at < 60_000);
      if (reloads.length >= RELOADS) return log('it ended too often: a click on the Dock icon loads the window again');
      reloads.push(Date.now());
      win?.webContents.reload();
    });
    // The first use of Notification makes macOS ask for permission: now, while the user looks at the app.
    win.once('show', () => Notification.isSupported());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Only the window itself may load again, for the switch between the looks.
    win.webContents.on('will-navigate', (e) => {
      if (e.url !== win?.webContents.getURL()) e.preventDefault();
    });
    // Closing the window only hides it: the engine and its chats keep running, the Dock icon reopens it.
    win.on('close', (e) => {
      if (exitNow) return;
      e.preventDefault();
      win?.hide();
    });
    win.on('closed', () => (win = null));
    if (!devUrl) win.on('focus', () => void checkBuild());
    // The page's CSP names the engine's port, so it loads once the engine is ready (or has failed).
    // Until then a static page says what is happening, so the window shows at once.
    if (connection === null) void win.loadURL(STARTING_PAGE);
    void connected.then(() => win?.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`));
  }

  // With restart, the app starts again once everything has stopped.
  async function stopAndQuit(restart = false) {
    quitting = true; // no restart from here on
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const proc = engine;
    if (proc?.running) {
      const n = connection?.mode === 'engine' ? running : 0;
      const question = quitQuestion({ chats: n, unsaved, restart });
      if (question && !noAsking) {
        asking = true;
        askAbort = new AbortController();
        const { response } = await dialog.showMessageBox({
          signal: askAbort.signal,
          type: 'question',
          cancelId: 1,
          ...question,
        });
        asking = false;
        askAbort = null;
        if (response === 1 && !noAsking) {
          quitting = false;
          if (!engine) restartEngine('The engine stopped.');
          return;
        }
      }
      stopping = true;
      log(`stopping the engine${n ? ` and ${n} working ${n === 1 ? 'chat' : 'chats'}` : ''}`);
      if (n > 0) {
        win?.show();
        tell({ state: 'stopping', chats: n, restart });
      }
      win?.webContents.session.flushStorageData(); // what the window still has to do at the next start (state/leaving.ts)
      await proc.stop(10_000); // SIGTERM, then SIGKILL: no engine outlives the app
      log('engine stopped');
    }
    exitNow = true;
    if ((restart || startAgain) && !noAsking) {
      log('starting again');
      app.relaunch({ args: sameArgs }); // starts once this process is gone, so both locks are free
    }
    run.end(noAsking ?? (restart ? 'restart for a new version' : 'quit by the user'));
    app.exit(0);
  }

  app.on('second-instance', (_e, _argv, _cwd, from) => {
    if (stopping && !devUrl) startAgain = true; // it was told that the app is open
    show();
    // Only a start from this app's own folder was told to press Restart here.
    if (!devUrl) void checkBuild((from as { folder?: unknown } | null)?.folder === folder);
  });
  app.on('activate', show);
  app.on('before-quit', (e) => {
    if (exitNow) return;
    e.preventDefault();
    if (asking || stopping) return; // a second Cmd+Q waits for the first
    void stopAndQuit();
  });
  app.on('window-all-closed', () => {
    // stay in the Dock; the engine keeps working
  });
  // A SIGTERM (kill) or a logout or shutdown is no one at the keyboard: stop the chats and quit as a confirmed Cmd+Q does,
  // without the dialog. One that comes while the dialog shows closes it and quits.
  const quitWithoutAsking = (why: string) => {
    log(`${why}: quitting without asking`);
    noAsking = why;
    if (exitNow || stopping) return;
    if (asking) askAbort?.abort();
    else void stopAndQuit();
  };

  void app.whenReady().then(() => {
    // Electron's own SIGTERM handler, set while it starts, quits like Cmd+Q (and so asks); this one replaces it.
    process.on('SIGTERM', () => quitWithoutAsking('SIGTERM'));
    // Ctrl+C in the terminal of `npm run app`, or that terminal closes: a Cmd+Q, which asks. Electron's own handlers would
    // end the app at the second one, whatever is open, and a terminal that closes sends more than one.
    for (const signal of ['SIGINT', 'SIGHUP'] as const) {
      process.on(signal, () => {
        log(`${signal} from the terminal: quitting`);
        app.focus({ steal: true }); // the question would stay behind the terminal
        app.quit();
      });
    }
    // macOS asks for a logout or shutdown with a quit Apple event, not a SIGTERM: alone, that is a Cmd+Q, which asks
    // (and a dialog left open blocks the logout). powerMonitor's 'shutdown' (macOS and Linux) says why the quit comes.
    // No preventDefault: before-quit already keeps the app alive until the stop ends in app.exit.
    powerMonitor.on('shutdown', () => quitWithoutAsking('logout or shutdown'));
    protocol.handle('app', async (req) => {
      const url = new URL(req.url);
      const file = path.normalize(path.join(windowDir, decodeURIComponent(url.pathname)));
      if (url.host !== 'orchestrator' || !file.startsWith(windowDir + path.sep)) return new Response('Not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', csp(connection ?? { mode: 'demo', reason: '' }));
      return new Response(res.body, { status: res.status, headers });
    });
    createWindow();
    void start();
    leaveOldApp();
  });
}

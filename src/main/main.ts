// The Electron main process: starts the engine, opens the window, restarts the engine if it dies,
// keeps both alive while the window is closed, and stops the engine (and waits for it) on quit.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, Notification, app, dialog, ipcMain, nativeTheme, net, powerMonitor, protocol } from 'electron';
import { CHANNELS, type ConnectionInfo, type EngineState } from './bridge.js';
import { launchEngine, type EngineProcess } from './engine.js';
import { readRepo } from './git.js';

const here = path.dirname(fileURLToPath(import.meta.url)); // dist/main
const dist = path.resolve(here, '..');
const windowDir = path.join(dist, 'window');
const enginePath = path.join(dist, 'engine', 'main.js');
const devUrl = process.env.ORCHESTRATOR_DEV_URL || null;
const forceDemo = process.argv.includes('--demo');
const APP_ORIGIN = 'app://orchestrator';
const pageOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;
const RESTARTS = 4; // attempts before the window says the engine failed
const BACKOFF_MS = [1000, 2000, 4000, 8000];
const STABLE_MS = 30_000; // an engine that ran this long gets a fresh set of attempts
const log = (line: string) => console.log(`[app] ${line}`);
const STARTING_PAGE =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    '<!doctype html><meta name="color-scheme" content="light dark"><title>Orchestrator</title>' +
      '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font:13px -apple-system,system-ui,sans-serif;color:GrayText;-webkit-app-region:drag">' +
      'Starting the engine…</body>',
  );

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
app.setName('Orchestrator');

// One app per data folder: Electron keeps its own files next to the engine's data (the default folder
// is the same for both), so an app on another ORCHESTRATOR_DATA_DIR runs beside this one.
if (process.env.ORCHESTRATOR_DATA_DIR) app.setPath('userData', path.resolve(process.env.ORCHESTRATOR_DATA_DIR));
if (!app.requestSingleInstanceLock()) {
  console.error(
    `Orchestrator already runs with its data in ${app.getPath('userData')}, so this one quits. ` +
      'To run another beside it, give it its own ORCHESTRATOR_DATA_DIR.',
  );
  app.quit(); // one app, one engine
} else {
  main();
}

function main() {
  let win: BrowserWindow | null = null;
  let engine: EngineProcess | null = null; // kept until it has exited, also while it starts
  let connection: ConnectionInfo | null = null;
  let firstConnection!: () => void;
  const connected = new Promise<void>((resolve) => (firstConnection = resolve));
  let attempts = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let running = 0; // chats that would stop on quit, reported by the window
  let quitting = false; // no restarts from here on
  let asking = false;
  let askAbort: AbortController | null = null; // closes the quit dialog
  let noAsking = false; // a SIGTERM, logout or shutdown: quit like a confirmed Cmd+Q, without the dialog
  let stopping = false;
  let exitNow = false;
  const notes = new Set<Notification>(); // a notification nobody references can lose its click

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
    let lastLine = '';
    const proc = launchEngine({
      enginePath,
      allowedOrigins: [pageOrigin],
      log: (line) => {
        lastLine = line.replace(/^\[engine\] /, '');
        console.log(`[engine] ${lastLine}`);
      },
    });
    engine = proc;
    const startedAt = Date.now();
    void proc.exited.then(({ code, signal }) => {
      log(`engine exited (${signal ?? `code ${code}`})`);
      if (engine === proc) engine = null;
      if (quitting) return;
      if (Date.now() - startedAt > STABLE_MS) attempts = 0;
      restart(`The engine stopped (${signal ?? `code ${code}`})${lastLine ? `: ${lastLine}` : ''}.`);
    });
    try {
      const ready = await proc.ready;
      if (quitting) return;
      log(`engine ready on port ${ready.port}`);
      setConnection({ mode: 'engine', port: ready.port, token: ready.token });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      log(`engine did not start: ${why}`);
      // The window opens now and says so; the exit handler above schedules the next attempt.
      if (connection === null) {
        connection = { mode: 'failed', reason: why, retrying: true };
        firstConnection();
      }
    }
  }

  function restart(reason: string) {
    if (quitting || restartTimer) return;
    if (attempts >= RESTARTS) {
      log(`giving up after ${attempts} attempts`);
      const why = `${reason} It did not start again after ${attempts} attempts.`;
      connection = { mode: 'failed', reason: why, retrying: false };
      firstConnection();
      tell({ state: 'failed', reason: why });
      return;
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

  const fromWindow = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!win && e.sender === win.webContents;

  ipcMain.handle(CHANNELS.connection, async (e) => {
    if (!fromWindow(e)) throw new Error('Unknown sender');
    await connected;
    return connection;
  });
  ipcMain.on(CHANNELS.running, (e, n: unknown) => {
    if (fromWindow(e) && typeof n === 'number' && Number.isFinite(n)) running = Math.max(0, Math.floor(n));
  });
  ipcMain.on(CHANNELS.retryEngine, (e) => {
    if (!fromWindow(e) || engine || restartTimer) return;
    attempts = 0;
    restart('Trying again.');
  });
  ipcMain.on(CHANNELS.useDemo, (e) => {
    if (!fromWindow(e) || connection?.mode !== 'failed') return;
    setConnection({ mode: 'demo', reason: 'You chose demo data because the engine did not start.' });
  });
  ipcMain.handle(CHANNELS.pickFolder, async (e) => {
    if (!fromWindow(e) || !win) return null;
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose the repository folder',
      buttonLabel: 'Choose',
      properties: ['openDirectory', 'createDirectory'],
    });
    const dir = r.canceled ? undefined : r.filePaths[0];
    if (!dir) return null;
    return { path: dir, ...(await readRepo(dir)) };
  });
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
    note.show();
  });

  function show() {
    if (!win) createWindow();
    else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: 'Orchestrator',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 12 },
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff',
      webPreferences: {
        preload: path.join(here, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    win.once('ready-to-show', () => win?.show());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    // Closing the window only hides it: the engine and its chats keep running, the Dock icon reopens it.
    win.on('close', (e) => {
      if (exitNow) return;
      e.preventDefault();
      win?.hide();
    });
    win.on('closed', () => (win = null));
    // The page's CSP names the engine's port, so it loads once the engine is ready (or has failed).
    // Until then a static page says what is happening, so the window shows at once.
    if (connection === null) void win.loadURL(STARTING_PAGE);
    void connected.then(() => win?.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`));
  }

  async function stopAndQuit() {
    quitting = true; // no restart from here on
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const proc = engine;
    if (proc?.running) {
      const n = connection?.mode === 'engine' ? running : 0;
      if (n > 0 && !noAsking) {
        asking = true;
        askAbort = new AbortController();
        const { response } = await dialog.showMessageBox({
          signal: askAbort.signal,
          type: 'question',
          buttons: ['Stop and quit', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          message: `Stop ${n} working ${n === 1 ? 'chat' : 'chats'} and quit?`,
          detail: 'They can be continued when you open the app again.',
        });
        asking = false;
        askAbort = null;
        if (response === 1 && !noAsking) {
          quitting = false;
          if (!engine) restart('The engine stopped.');
          return;
        }
      }
      stopping = true;
      log(`stopping the engine${n ? ` and ${n} working ${n === 1 ? 'chat' : 'chats'}` : ''}`);
      if (n > 0) {
        win?.show();
        tell({ state: 'stopping', chats: n });
      }
      await proc.stop(10_000); // SIGTERM, then SIGKILL: no engine outlives the app
      log('engine stopped');
    }
    exitNow = true;
    app.exit(0);
  }

  app.on('second-instance', show);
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
    noAsking = true;
    if (exitNow || stopping) return;
    if (asking) askAbort?.abort();
    else void stopAndQuit();
  };

  void app.whenReady().then(() => {
    // Electron's own SIGTERM handler, set while it starts, quits like Cmd+Q (and so asks); this one replaces it.
    process.on('SIGTERM', () => quitWithoutAsking('SIGTERM'));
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
  });
}

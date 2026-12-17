// The Electron main process: starts the engine, opens the window, keeps both alive while the window
// is closed, and stops the engine gently on Cmd+Q.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, Notification, app, dialog, ipcMain, nativeTheme, net, protocol, type IpcMainEvent } from 'electron';
import { CHANNELS, type ConnectionInfo } from './bridge.js';
import { startEngine, type EngineHandle } from './engine.js';

const here = path.dirname(fileURLToPath(import.meta.url)); // dist/main
const dist = path.resolve(here, '..');
const windowDir = path.join(dist, 'window');
const enginePath = path.join(dist, 'engine', 'main.js');
const devUrl = process.env.ORCHESTRATOR_DEV_URL || null;
const forceDemo = process.argv.includes('--demo');
const APP_ORIGIN = 'app://orchestrator';
const pageOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  'connect-src ws://127.0.0.1:*',
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setName('Orchestrator');

if (!app.requestSingleInstanceLock()) {
  app.quit(); // one app, one engine
} else {
  main();
}

function main() {
  let win: BrowserWindow | null = null;
  let engine: EngineHandle | null = null;
  let running = 0; // chats that would stop on quit, reported by the window
  let quitting = false;
  let asking = false;

  const connection: Promise<ConnectionInfo> = (async () => {
    await app.whenReady();
    if (forceDemo) return { mode: 'demo', reason: 'Started with --demo.' };
    if (!existsSync(enginePath)) return { mode: 'demo', reason: 'The engine is not built yet.' };
    try {
      engine = await startEngine({ enginePath, allowedOrigins: [pageOrigin] });
      engine.onExit((code, signal) => {
        console.log(`[engine] exited (${signal ?? `code ${code}`})`);
        engine = null;
      });
      return { mode: 'engine', port: engine.ready.port, token: engine.ready.token };
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      console.error(`[engine] ${why}`);
      return { mode: 'demo', reason: `The engine did not start: ${why}` };
    }
  })();

  const fromWindow = (e: IpcMainEvent | Electron.IpcMainInvokeEvent) => !!win && e.sender === win.webContents;

  ipcMain.handle(CHANNELS.connection, (e) => (fromWindow(e) ? connection : Promise.reject(new Error('Unknown sender'))));
  ipcMain.on(CHANNELS.running, (e, n: unknown) => {
    if (fromWindow(e) && typeof n === 'number' && Number.isFinite(n)) running = Math.max(0, Math.floor(n));
  });
  ipcMain.on(CHANNELS.notify, (e, n: unknown) => {
    if (!fromWindow(e) || !Notification.isSupported()) return;
    const { chatId, title, body } = (n ?? {}) as Record<string, unknown>;
    if (typeof chatId !== 'string' || typeof title !== 'string' || typeof body !== 'string') return;
    const note = new Notification({ title, body });
    note.on('click', () => {
      show();
      win?.webContents.send(CHANNELS.openChat, chatId);
    });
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
      if (quitting) return;
      e.preventDefault();
      win?.hide();
    });
    win.on('closed', () => (win = null));
    void win.loadURL(devUrl ?? `${APP_ORIGIN}/index.html`);
  }

  async function stopAndQuit() {
    if (asking) return;
    asking = true;
    try {
      if (engine && running > 0) {
        const { response } = await dialog.showMessageBox({
          type: 'question',
          buttons: ['Stop and quit', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          message: `Stop ${running} working ${running === 1 ? 'chat' : 'chats'} and quit?`,
          detail: 'They can be continued when you open the app again.',
        });
        if (response === 1) return;
      }
      quitting = true;
      const e = engine;
      engine = null;
      await e?.stop();
      setImmediate(() => app.quit()); // a quit asked for inside a cancelled one can be dropped
    } finally {
      asking = false;
    }
  }

  app.on('second-instance', show);
  app.on('activate', show);
  app.on('before-quit', (e) => {
    if (!engine) {
      quitting = true; // nothing to stop: quit now
      return;
    }
    e.preventDefault();
    void stopAndQuit();
  });
  app.on('window-all-closed', () => {
    // stay in the Dock; the engine keeps working
  });

  void app.whenReady().then(() => {
    protocol.handle('app', async (req) => {
      const url = new URL(req.url);
      const file = path.normalize(path.join(windowDir, decodeURIComponent(url.pathname)));
      if (url.host !== 'orchestrator' || !file.startsWith(windowDir + path.sep)) return new Response('Not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', CSP);
      return new Response(res.body, { status: res.status, headers });
    });
    createWindow();
  });
}

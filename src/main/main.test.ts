// The main process as it is, with a stand-in for Electron and for the engine's process.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CHANNELS } from './bridge.js';

const w = vi.hoisted(() => ({ electron: {} as Record<string, unknown>, engine: {} as object }));
vi.mock('electron', () => new Proxy({} as Record<string, unknown>, { get: (_, k) => w.electron[k as string], has: () => true }));
vi.mock('./engine.js', () => ({ launchEngine: () => w.engine }));
// The compiled engine that main.ts looks for beside itself.
vi.mock('node:fs', async (real) => {
  const fs = await real<typeof import('node:fs')>();
  return { ...fs, existsSync: (p: string) => /engine[/\\]main\.js$/.test(String(p)) || fs.existsSync(p) };
});

type Emitter = EventEmitter & Record<string, unknown>;
const emitter = (more: object) => Object.assign(new EventEmitter(), more) as unknown as Emitter;
const tick = () => new Promise((r) => setTimeout(r, 20));

let dir: string;
let page: Emitter;
let app: Emitter;
let opens: (d: object) => unknown;
let serve: (r: Request) => Promise<Response>;
let ended: () => void;
const stop = vi.fn();
const question = vi.fn();
const exit = vi.fn();

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'orch-main-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  Object.assign(process, { getSystemVersion: () => '0' });
  stop.mockReset().mockReturnValue(new Promise<void>((r) => (ended = r)));
  question.mockReset();
  exit.mockReset();
  app = emitter({ exit, setName() {}, setPath() {}, getPath: () => dir, getSystemLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: async () => {} });
  page = emitter({ session: { flushStorageData() {} }, send() {}, getURL: () => 'app://orchestrator/index.html', setWindowOpenHandler: (f: typeof opens) => (opens = f) });
  const ipcMain = emitter({ handle() {} });
  w.electron = {
    app,
    ipcMain,
    powerMonitor: emitter({}),
    BrowserWindow: class extends EventEmitter {
      webContents = page;
      show() {}
      async loadURL() {}
    },
    Notification: { isSupported: () => false },
    dialog: { showMessageBox: question },
    nativeTheme: { shouldUseDarkColors: false },
    systemPreferences: { getUserDefault: () => false },
    net: { fetch: async () => new Response('<p>') },
    protocol: { registerSchemesAsPrivileged() {}, handle: (_: string, f: typeof serve) => (serve = f) },
  };
  w.engine = { running: true, ready: Promise.resolve({ type: 'ready', port: 4567, token: 't' }), exited: new Promise(() => {}), stop };
  vi.resetModules();
  await import('./main.js');
  await tick();
  ipcMain.emit(CHANNELS.running, { sender: page }, 2);
});
afterEach(() => {
  process.removeAllListeners('SIGTERM');
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it('a quit while chats work asks first: Cancel stops nothing, and after a yes the app ends only once the engine has', async () => {
  const quit = async (response: number) => {
    question.mockResolvedValueOnce({ response });
    app.emit('before-quit', { preventDefault() {} });
    await tick();
    return [question, stop, exit].map((f) => f.mock.calls.length);
  };
  expect(await quit(1)).toEqual([1, 0, 0]);
  expect(await quit(0)).toEqual([2, 1, 0]);
  ended();
  await tick();
  expect(exit).toHaveBeenCalledTimes(1);
});

it('the page opens no window, goes to no other address, runs only its own scripts and connects only to the engine', async () => {
  expect(opens({ url: 'https://evil.test' })).toEqual({ action: 'deny' });
  const preventDefault = vi.fn();
  page.emit('will-navigate', { preventDefault, url: 'https://evil.test' });
  expect(preventDefault).toHaveBeenCalled();
  const rules = (await serve(new Request('app://orchestrator/index.html'))).headers.get('Content-Security-Policy')?.split('; ');
  expect(rules).toEqual(expect.arrayContaining(["default-src 'self'", "script-src 'self'", 'connect-src ws://127.0.0.1:4567']));
});

// The main process as it is, with a stand-in for Electron and for the engine's process.
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CHANNELS } from './bridge.js';

const w = vi.hoisted(() => ({ electron: {} as Record<string, unknown>, engine: {} as object }));
vi.mock('electron', () => new Proxy({} as Record<string, unknown>, { get: (_, k) => w.electron[k as string], has: () => true }));
vi.mock('./engine.js', () => ({ launchEngine: () => w.engine }));
vi.mock('./product.js', () => ({ placeOf: async (_: unknown, id: unknown, what: unknown) => `${what} of ${id}, as the engine says` }));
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
let front: boolean[]; // whether the window stays in front of others, each time that it is said
let app: Emitter;
let opens: (d: object) => unknown;
let serve: (r: Request) => Promise<Response>;
let answers: Map<string, (e: object, ...args: unknown[]) => unknown>;
let ended: () => void;
let over: (e: object) => void; // of the engine's process
const stop = vi.fn();
const question = vi.fn();
const exit = vi.fn();
const browser = vi.fn();
const finder = vi.fn();
const awake: string[] = [];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'orch-main-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  Object.assign(process, { getSystemVersion: () => '0' });
  stop.mockReset().mockReturnValue(new Promise<void>((r) => (ended = r)));
  question.mockReset();
  exit.mockReset();
  vi.stubEnv('HOME', dir);
  vi.stubEnv('ORCHESTRATOR_DATA_DIR', undefined);
  // As in Electron: the name decides the folder until somebody sets it.
  let name = 'Electron';
  let userData: string | null = null;
  const getPath = (what: string) => (what === 'userData' ? (userData ?? path.join(dir, 'Library', 'Application Support', name)) : dir);
  app = emitter({ exit, setName: (n: string) => (name = n), setPath: (_: string, to: string) => (userData = to), getPath, getSystemLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: async () => {} });
  page = emitter({ session: { flushStorageData() {} }, send() {}, reload() {}, getURL: () => 'app://orchestrator/index.html', setWindowOpenHandler: (f: typeof opens) => (opens = f) });
  answers = new Map();
  browser.mockReset().mockResolvedValue(undefined);
  finder.mockReset();
  front = [];
  const ipcMain = emitter({ handle: (channel: string, f: () => unknown) => void answers.set(channel, f) });
  w.electron = {
    app,
    ipcMain,
    powerMonitor: emitter({}),
    powerSaveBlocker: { start: (what: string) => awake.push(what) + 6, stop: (id: number) => void awake.push(`stop ${id}`) },
    BrowserWindow: class extends EventEmitter {
      webContents = page;
      show() {}
      isVisible = () => true;
      isFullScreen = () => false;
      at = { x: 0, y: 0, width: 1440, height: 900 };
      getBounds = () => this.at;
      setBounds = (to: typeof this.at) => ((this.at = to), this.emit('resize'));
      setAlwaysOnTop = (on: boolean) => front.push(on);
      setWindowButtonPosition() {}
      async loadURL() {}
    },
    Notification: { isSupported: () => false },
    dialog: { showMessageBox: question },
    shell: { openExternal: browser, showItemInFolder: finder },
    nativeTheme: { shouldUseDarkColors: false },
    systemPreferences: { getUserDefault: () => false },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1800, height: 1100 } }], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1800, height: 1100 } }) },
    net: { fetch: async () => new Response('<p>') },
    protocol: { registerSchemesAsPrivileged() {}, handle: (_: string, f: typeof serve) => (serve = f) },
  };
  w.engine = { running: true, ready: Promise.resolve({ type: 'ready', port: 4567, token: 't' }), exited: new Promise((r) => (over = r)), stop };
  vi.resetModules();
  await import('./main.js');
  await tick();
  ipcMain.emit(CHANNELS.running, { sender: page }, 2);
});
afterEach(() => {
  process.removeAllListeners('SIGTERM');
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('keeps its data in the folder that has the app\'s earlier name, whatever the app is called', () => {
  const support = path.join(dir, 'Library', 'Application Support');
  expect(existsSync(path.join(support, 'Orchestrator', 'app-folder'))).toBe(true);
  expect(existsSync(path.join(support, 'Orchestrator', 'logs', 'orchestrator.log'))).toBe(true);
  expect(readdirSync(support)).toEqual(['Orchestrator']); // an app that looks elsewhere starts empty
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

it('the Mac stays awake from when the window says so until it says no, or the window or the engine is gone', async () => {
  const ipcMain = w.electron.ipcMain as Emitter;
  const say = (on: unknown, sender: object = page) => ipcMain.emit(CHANNELS.awake, { sender }, on);
  say(true, {});
  expect(awake).toEqual([]);
  say(true);
  say(true);
  expect(awake).toEqual(['prevent-app-suspension']);
  say(false);
  say(false);
  expect(awake).toEqual(['prevent-app-suspension', 'stop 7']);
  say(true);
  page.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 });
  expect(awake.splice(0)).toEqual(['prevent-app-suspension', 'stop 7', 'prevent-app-suspension', 'stop 9']);
  say(true); // the window that loaded again
  over({ code: 1, signal: null });
  await tick();
  expect(awake).toEqual(['prevent-app-suspension', 'stop 7']);
});

it('the page opens no window, goes to no other address, runs only its own scripts and connects only to the engine', async () => {
  expect(opens({ url: 'https://evil.test' })).toEqual({ action: 'deny' });
  const preventDefault = vi.fn();
  page.emit('will-navigate', { preventDefault, url: 'https://evil.test' });
  expect(preventDefault).toHaveBeenCalled();
  const rules = (await serve(new Request('app://orchestrator/index.html'))).headers.get('Content-Security-Policy')?.split('; ');
  expect(rules).toEqual(expect.arrayContaining(["default-src 'self'", "script-src 'self'", 'connect-src ws://127.0.0.1:4567']));
});

it('of the pages outside the app only the two official ones open, each by its name: no address comes from the window', async () => {
  const open = async (which: unknown, sender: object = page) => answers.get('orchestrator:open-page')!({ sender }, which);
  for (const which of ['https://evil.test', 'file:///etc/passwd', 'constructor', '', undefined, ['claude']]) await expect(open(which)).rejects.toThrow('not a page');
  await expect(open('claude', {})).rejects.toThrow('Unknown sender');
  expect(browser).not.toHaveBeenCalled();
  await open('claude');
  await open('antigravity');
  expect(browser.mock.calls.map(([url]) => new URL(url as string).origin)).toEqual(['https://code.claude.com', 'https://antigravity.google']);
});

it('of the product that runs it opens what the engine says, and only shows its folder', async () => {
  const open = async (what: unknown, sender: object = page) => answers.get(CHANNELS.openProduct)!({ sender }, 'p1', what);
  await expect(open('address', {})).rejects.toThrow('Unknown sender');
  await open('address');
  await open('folder');
  expect([browser.mock.calls, finder.mock.calls]).toEqual([[['address of p1, as the engine says']], [['folder of p1, as the engine says']]]);
});

it('only the page itself makes the window small and sets the pin, and the whole one is never in front', () => {
  const ipcMain = w.electron.ipcMain as Emitter;
  const say = (channel: string, on: unknown, sender: object = page) => ipcMain.emit(channel, { sender }, on);
  say(CHANNELS.small, true, {});
  expect(front).toEqual([false]);
  say(CHANNELS.small, true);
  expect(front.at(-1)).toBe(true);
  say(CHANNELS.pin, false, {});
  expect([front.at(-1), answers.get(CHANNELS.pin)!({ sender: page })]).toEqual([true, true]);
  say(CHANNELS.small, false);
  expect(front.at(-1)).toBe(false);
  say(CHANNELS.pin, true);
  expect(front.at(-1)).toBe(false);
});

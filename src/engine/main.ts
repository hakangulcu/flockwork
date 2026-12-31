// The engine process. The window starts it and reads the first stdout line: EngineReady JSON.
// Everything else it says goes to stderr.

import { chmodSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { openLog } from '../main/log.js';
import { appError, oneLine } from '../shared/clean.js';
import { IN_CHAT, dataDirOf } from '../shared/orch.js';
import { PROTOCOL_VERSION, type EngineReady } from '../shared/protocol.js';
import { createAdapters } from './adapters/index.js';
import { ENGINE_MARK } from './adapters/own-group.js';
import type { Adapters } from './adapters/types.js';
import { addAccountEntry, loadAccountEntries, normalizedAccountKey, parseHiddenAccounts, parseRemovedAccounts, removeAccountEntry, updateAccountEntry } from './accounts.js';
import { openDoor, type Door } from './door.js';
import { Engine } from './engine.js';
import { findGit } from './git-command.js';
import { acquireLock, cleanEnv, watchParent } from './lifecycle.js';
import { macPrograms } from './open-in.js';
import { parseOrigins, startServer } from './server.js';
import { addShellPath } from './shell.js';
import { Store } from './store.js';

// The heap may double before V8 looks through all of it again. By itself V8 lets the heap of a quiet process grow by a tenth:
// that was a full look every few seconds. Set here, as an engine whose command line has a flag that its V8 does not know
// ends at once; here V8 only says so on stderr.
try {
  setFlagsFromString('--heap-growing-percent=100');
} catch {
  // it runs as V8 likes it
}

let writeLog: ((line: string) => void) | null = null; // the log file itself, once the app that wrote it is gone
const log = (line: string): void => {
  const text = `[engine] ${oneLine(line)}`;
  if (writeLog) writeLog(text);
  else process.stderr.write(`${text}\n`);
};
// The app went away with its end of the pipe: an error for each line would be a line again, without end.
process.stderr.on('error', () => {});

async function main(): Promise<void> {
  cleanEnv(process.env);
  const git = findGit();
  process.env[ENGINE_MARK] = String(process.pid);
  process.env[IN_CHAT] = '1'; // every chat's commands get it: `flockwork` refuses there
  // Absolute: the CLIs get files in it by name, and run in the projects' folders.
  const dataDir = dataDirOf(process.env);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // It holds every chat's words and images. Outside ~/Library nothing else keeps the Mac's other users out.
  try {
    chmodSync(dataDir, 0o700);
  } catch (err) {
    log(`other users of this Mac may be able to read ${dataDir}: ${appError(err)}`);
  }
  // One engine per data folder, checked before anything is opened or printed.
  const lock = acquireLock(dataDir);
  if (!lock.ok) {
    log(`another engine is already running on ${dataDir} (pid ${lock.holder.pid}, started ${lock.holder.startedAt}); exiting`);
    process.exit(1);
  }
  process.on('exit', () => lock.release());
  const store = new Store(dataDir);
  if (store.updated) log(store.updated);
  const home = os.homedir();
  const initialHidden = new Set([
    ...parseHiddenAccounts(store.setting('hiddenAccounts')),
    ...parseRemovedAccounts(store.setting('removedAccounts')).map((r) => normalizedAccountKey(r, home)),
  ]);
  const accounts = loadAccountEntries(dataDir, home, process.env.PATH ?? '', initialHidden);

  let adapters: Partial<Adapters> = {};
  try {
    adapters = createAdapters({ claude: { configDir: path.join(dataDir, 'chat-configs') }, gemini: { configDir: path.join(dataDir, 'gemini-chats') }, local: { configDir: path.join(dataDir, 'local-chats') } });
  } catch (err) {
    log(`no providers: ${appError(err)}`);
  }

  const engine = new Engine({
    store,
    adapters,
    accounts,
    log,
    onlyChatsBelow: process.env.ORCHESTRATOR_ONLY_CHATS_BELOW,
    chatsGit: await git,
    imagesDir: path.join(dataDir, 'images'),
    saveAccount: (entry) => updateAccountEntry(dataDir, entry),
    addAccountEntry: (entry) => addAccountEntry(dataDir, entry, home),
    removeAccountEntry: (entry) => removeAccountEntry(dataDir, entry, home),
    beforeRescan: () => addShellPath(process.env), // for finding the CLIs, and for the chats
    rescanAccounts: (hidden) => loadAccountEntries(dataDir, home, process.env.PATH ?? '', hidden),
    accountsFile: path.join(dataDir, 'accounts.json'),
    programs: process.platform === 'darwin' ? macPrograms(home) : undefined,
    gh: { command: 'gh' },
    grokFile: path.join(dataDir, 'grok.json'),
    codexFile: path.join(dataDir, 'codex.json'),
  });
  const token = randomBytes(32).toString('hex');
  const server = await startServer({
    engine,
    token,
    allowedOrigins: parseOrigins(process.env.ORCHESTRATOR_ALLOWED_ORIGINS),
    log,
  });
  engine.setMcpBase(`http://127.0.0.1:${server.port}`);

  const ready: EngineReady = { type: 'ready', port: server.port, token, protocolVersion: PROTOCOL_VERSION };
  process.stdout.write(JSON.stringify(ready) + '\n');
  log(`data in ${dataDir}; ${accounts.length} account(s)`);
  void engine.probeAccounts();
  let door: Door | null = null; // the app works without it
  openDoor({ engine, dataDir, log }).then(
    (opened) => (door = opened),
    (err: unknown) => log(`the flockwork command cannot be used: ${appError(err)}`),
  );

  // Each chat gets 5 s to stop (in parallel); the engine exits after 8 s whatever hangs, and at once on a second signal.
  // The pipe of an app that ends during that is none: the chats still get their time.
  let closing = false;
  let signals = 0;
  const close = async (why: string, signal = true): Promise<void> => {
    if (signal && ++signals > 1) {
      log('second signal: exiting now');
      process.exit(1);
    }
    if (closing) return;
    closing = true;
    setTimeout(() => {
      log('shutdown took too long: exiting');
      process.exit(1);
    }, 8_000).unref();
    try {
      void door?.close(); // first: what a terminal then says is that the app quit
      await engine.shutdown();
      await server.close();
      store.close();
    } catch (err) {
      log(`shutdown failed: ${appError(err)}`);
    }
    log(`ended: ${why}`);
    process.exit(0);
  };
  process.on('SIGTERM', () => void close('SIGTERM'));
  process.on('SIGINT', () => void close('SIGINT'));
  // Started by the app with stdin as a pipe: when the app goes away (even kill -9), stdin ends and the engine follows.
  if (watchParent(process.stdin, () => {
    writeLog = openLog(path.join(dataDir, 'logs'), { print: () => {} });
    log('the app closed its pipe: shutting down');
    void close('the app closed its pipe', false);
  })) {
    log('watching the app through stdin');
  }
  // A bug must not take the chats' engine down silently.
  process.on('uncaughtException', (err) => log(`uncaught: ${appError(err)}`));
  process.on('unhandledRejection', (err) => log(`unhandled rejection: ${appError(err)}`));
}

main().catch((err: unknown) => {
  log(`failed to start: ${appError(err)}`);
  // The window shows the last line. No chat runs yet: it is about the app's own files.
  log(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

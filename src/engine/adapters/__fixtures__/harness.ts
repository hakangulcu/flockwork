// Test helpers: scenario files for the fake CLIs and an event recorder for chat processes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Account, ImageRef, LocalAccountConfig, Provider } from '../../../shared/protocol.js';
import type { ChatProcess, ChatProcessEvent } from '../types.js';

export const FAKE_CLAUDE = path.join(import.meta.dirname, 'fake-claude.mjs');
export const FAKE_AGY = path.join(import.meta.dirname, 'fake-agy.mjs');
export const FAKE_GROK = path.join(import.meta.dirname, 'fake-grok.mjs');
export const FAKE_CODEX = path.join(import.meta.dirname, 'fake-codex.mjs');

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'orch-test-'));
}

// Writes a scenario and returns its path plus a reader for what the fake recorded.
export function scenario(dir: string, body: Record<string, unknown>) {
  const file = path.join(dir, `scenario-${Math.random().toString(36).slice(2)}.json`);
  const record = `${file}.record`;
  fs.writeFileSync(file, JSON.stringify({ ...body, record }));
  return {
    file,
    letAgentsEnd: () => fs.writeFileSync(`${record}.end`, ''),
    records: (): any[] =>
      fs.existsSync(record) ? fs.readFileSync(record, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : [], // whole lines only: the fake may be writing one
  };
}

export function account(provider: Provider, configDir: string | null = null, local?: LocalAccountConfig): Account {
  return {
    id: `${provider}-account`,
    name: provider === 'local' ? 'Ollama' : 'Test account',
    provider,
    configDir,
    look: { color: provider === 'local' ? 'teal' : 'blue', icon: provider === 'local' ? 'server' : 'person' },
    installed: null,
    signedIn: null,
    plan: null,
    email: null,
    orgName: null,
    loginExpiresAt: null,
    ...(local ? { local } : {}),
    models: [],
    cliVersion: null,
    testedVersion: null,
  };
}

export function recorder(chat: ChatProcess) {
  const events: ChatProcessEvent[] = [];
  let works = 0;
  chat.on((e) => {
    if (e.type === 'works') works++;
    else if (e.type !== 'alive') events.push(e); // one per line of the CLI: noise here
  });
  const waitFor = async (match: (e: ChatProcessEvent) => boolean, timeoutMs = 45_000): Promise<ChatProcessEvent> => {
    const started = Date.now();
    for (;;) {
      const found = events.find(match);
      if (found) return found;
      if (Date.now() - started > timeoutMs) throw new Error(`event not seen; got ${JSON.stringify(events)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { events, waitFor, works: () => works };
}

// A stand-in for the engine's image store: keeps what it was given, refuses images over `maxBytes`.
export function imageSaver(maxBytes = 1024 * 1024) {
  const saved: { ref: ImageRef; data: string }[] = [];
  const saveImage = (mimeType: string, data: string): ImageRef | null => {
    const bytes = Math.floor((data.length * 3) / 4);
    if (bytes > maxBytes) return null;
    const ref = { id: `img-${saved.length + 1}`, mimeType, bytes };
    saved.push({ ref, data });
    return ref;
  };
  return { saveImage, saved };
}

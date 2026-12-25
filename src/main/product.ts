// Where the product of Switches is: its address, or its folder. The window names only the project, and the engine says where that is.
// Of an address only one of this Mac passes: whatever runs there wrote it.
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type EngineEvent, type MixState } from '../shared/protocol.js';

const LIMIT_MS = 10_000;

export async function placeOf(engine: { port: number; token: string }, projectId: unknown, what: unknown): Promise<string> {
  if (what !== 'address' && what !== 'folder') throw new Error('That is not something the app opens.');
  const mix = (await mixesOf(engine)).find((m) => m.projectId === projectId);
  if (what === 'address') return ofThisMac(mix?.run?.address);
  if (!mix?.folder) throw new Error('There is no such folder.');
  return mix.folder;
}

function ofThisMac(address: string | null | undefined): string {
  const url = address ? URL.parse(address) : null;
  if (!url || url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.username || url.password) throw new Error('That is not an address of this Mac.');
  return url.href;
}

// The first thing that the engine tells whoever connects is all of its state.
function mixesOf({ port, token }: { port: number; token: string }): Promise<MixState[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}&protocol=${PROTOCOL_VERSION}`);
    const late = setTimeout(() => ws.terminate(), LIMIT_MS);
    ws.once('message', (data) => {
      try {
        const event = JSON.parse(String(data)) as EngineEvent;
        resolve(event.type === 'snapshot' ? (event.state.mixes ?? []) : []);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
      ws.terminate();
    });
    ws.on('error', reject);
    ws.once('close', () => {
      clearTimeout(late);
      reject(new Error('The engine did not answer.')); // it did, when a message came first
    });
  });
}

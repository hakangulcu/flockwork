import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { afterEach, expect, it } from 'vitest';
import { placeOf } from './product.js';

let engine: WebSocketServer | undefined;
afterEach(() => new Promise<void>((r) => (engine ? engine.close(() => r()) : r())));

// What the product that runs wrote is taken from the engine, and opens only when it is a page of this Mac.
it('the address of a product comes from the engine, and only http on this Mac passes', async () => {
  let address: string | null = null;
  engine = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const asked: (string | null)[] = [];
  engine.on('connection', (ws, req) => {
    asked.push(new URL(req.url!, 'http://x').searchParams.get('token'));
    ws.send(JSON.stringify({ type: 'snapshot', state: { mixes: [{ projectId: 'p1', folder: '/w/_mixes/shop', run: { address } }] } }));
  });
  await new Promise((r) => engine!.once('listening', r));
  const at = { port: (engine.address() as AddressInfo).port, token: 'key' };
  const open = (is: string | null, projectId = 'p1') => ((address = is), placeOf(at, projectId, 'address'));
  expect(await open('http://localhost:5173/shop')).toBe('http://localhost:5173/shop');
  expect(await open('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000/');
  for (const bad of [null, 'https://localhost:5173/', 'http://localhost.evil.test/', 'http://localhost@evil.test/', 'http://user:key@localhost/', 'file:///etc/passwd', 'javascript:alert(1)']) await expect(open(bad)).rejects.toThrow('not an address of this Mac');
  await expect(open('http://localhost:5173/', 'other')).rejects.toThrow('not an address of this Mac');
  expect(await placeOf(at, 'p1', 'folder')).toBe('/w/_mixes/shop');
  await expect(placeOf(at, 'p1', 'http://evil.test')).rejects.toThrow('not something the app opens');
  expect(new Set(asked)).toEqual(new Set(['key']));
});

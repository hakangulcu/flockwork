import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { EngineEvent } from '../../src/shared/protocol.js';
import { CHAT_TOOLS } from '../../src/shared/protocol.js';
import { startHarness, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

function connect(query: string, origin?: string): Promise<EngineEvent> {
  const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?${query}`, origin ? { origin } : {});
  return new Promise((resolve, reject) => {
    ws.once('message', (data) => {
      resolve(JSON.parse(String(data)) as EngineEvent);
      ws.close();
    });
    ws.once('error', reject);
  });
}

const rpc = (url: string, headers: Record<string, string>, body: unknown) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });

describe('the window connection', () => {
  it('refuses a wrong token and an unlisted Origin, and sends a snapshot otherwise', async () => {
    h = await startHarness({ allowedOrigins: ['file://'] });
    await expect(connect('token=wrong')).rejects.toThrow('401');
    await expect(connect('')).rejects.toThrow('401');
    await expect(connect(`token=${h.token}`, 'http://evil.test')).rejects.toThrow('403');
    const first = await connect(`token=${h.token}`, 'file://');
    expect(first.type).toBe('snapshot');
  });
});

describe('the chats MCP server', () => {
  it('answers server/discover with a JSON-RPC error, so a client falls back to initialize and gets the tools', async () => {
    h = await startHarness();
    await h.setup({ Lead: 'Gemini' });
    const { url, headers } = h.gemini.started[0]!.options.mcp;
    const mcpHeaders = { ...headers, 'mcp-protocol-version': '2026-07-28' };

    const discover = await rpc(url, mcpHeaders, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} });
    expect(discover.status).toBe(200);
    expect(await discover.json()).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32601 } });

    const init = await rpc(url, headers, {
      jsonrpc: '2.0',
      id: 2,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
    });
    expect(init.status).toBe(200);
    expect(await init.json()).toMatchObject({ id: 2, result: { serverInfo: { name: 'orchestrator' } } });

    const list = await rpc(url, headers, { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
    const tools = ((await list.json()) as { result: { tools: { name: string; _meta: Record<string, unknown> }[] } }).result.tools;
    expect(tools.map((t) => t.name)).toEqual([...CHAT_TOOLS]);
    expect(tools.every((t) => t._meta['anthropic/alwaysLoad'] === true)).toBe(true);
  });

  it("a chat's token cannot act as another chat", async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Claude Personal' });
    const a = h.claude.started.find((s) => s.name === 'A')!.options.mcp;
    const b = h.claude.started.find((s) => s.name === 'B')!.options.mcp;
    const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    expect((await rpc(b.url, a.headers, list)).status).toBe(401);
    expect((await rpc(b.url, {}, list)).status).toBe(401);
    expect((await rpc(b.url, b.headers, list)).status).toBe(200);
  });
});

describe('restart', () => {
  it('lists every chat without starting a process, and continues a chat with its session on its first message', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Gemini' });
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'remember 7' });
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'A finished');
    const before = h.engine.snapshot().chats;
    const dataDir = h.dataDir;
    await h.close(true);

    h = await startHarness({ dataDir });
    const after = h.engine.snapshot().chats;
    expect(after.map((c) => c.id).sort()).toEqual(before.map((c) => c.id).sort());
    expect(h.claude.started.length + h.gemini.started.length).toBe(0);

    const a = after.find((c) => c.name === 'A')!;
    await h.cmd({ type: 'send', chatId: a.id, text: 'what was it?' });
    await h.waitFor(() => h.claude.started[0], 'A started');
    expect(h.claude.started[0]!.options.resumeSessionId).toBe(a.sessionId);
    expect(a.sessionId).not.toBeNull();
    expect(h.gemini.started).toHaveLength(0);
  });
});

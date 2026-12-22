import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { Account, EngineEvent, WindowCommandBody } from '../../src/shared/protocol.js';
import { createClaudeAccountFolder, createGeminiAccountFolder, loadAccountEntries } from '../../src/engine/accounts.js';
import { claudeConfigRoot, encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { HookServer } from '../../src/engine/adapters/claude-hooks.js';
import { isPidAlive, processStart } from '../../src/engine/adapters/common.js';
import { Store } from '../../src/engine/store.js';
import { CHAT_TOOLS, PROTOCOL_VERSION } from '../../src/shared/protocol.js';
import { fakeAuthProcess, gate, git, startHarness, type Harness } from './harness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined!; // a test without one closes none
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

// A command over the WebSocket, built as the window's client builds it; resolves with the reply's data.
function windowCommand(body: WindowCommandBody): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}`);
  const id = 'window-1';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no reply')), 2000);
    ws.once('open', () => ws.send(JSON.stringify({ id, ...body })));
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)) as EngineEvent;
      if (m.type !== 'reply' || m.id !== id) return;
      clearTimeout(timer);
      ws.close();
      if (m.ok) resolve(m.data);
      else reject(new Error(m.error));
    });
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

  it('brings what the user was to hear before the first window was there, once', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work' });
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'the job' });
    await h.waitFor(() => h.events.some((e) => e.type === 'notify'), 'its end');
    const window = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}`);
      const got: EngineEvent[] = [];
      ws.on('message', (data) => got.push(JSON.parse(String(data)) as EngineEvent));
      await h.waitFor(() => got.length, 'the snapshot');
      await new Promise((r) => setTimeout(r, 50));
      ws.close();
      return got.map((e) => (e.type === 'notify' ? e.title : e.type));
    };
    expect(await window()).toEqual(['snapshot', 'A finished']);
    expect(await window()).toEqual(['snapshot']);
  });

  it('gives every window the events of a turn as the engine told them: each once, in order, whole', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work' });
    const texts = ['größer \u2028 "1"\n'.repeat(20_000), `${'x'.repeat(599)}😀${'größer "1" \n'.repeat(300)}`.slice(0, 4_001) + '\ud83d']; // the last one is cut in the middle of a letter
    h.scripts.set('A', (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 't1', name: 'Bash', input: { command: 'make "all"' }, subagentOf: null } });
      ctx.emit({ type: 'item', item: { type: 'tool_result', callId: 't1', ok: true, text: texts[0]! } });
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 't2', name: 'Bash', input: { command: 'make' }, subagentOf: null } });
      ctx.emit({ type: 'item', item: { type: 'tool_result', callId: 't2', ok: true, text: texts[1]! } });
      return 'done';
    });
    const windows = [0, 1].map(() => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}`);
      const got: EngineEvent[] = [];
      ws.on('message', (data) => got.push(JSON.parse(String(data)) as EngineEvent));
      return { ws, got };
    });
    await h.waitFor(() => windows.every((w) => w.got.length), 'the snapshots');
    const told = h.events.length;
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'the job' });
    const ends = (events: EngineEvent[]) => events.some((e) => e.type === 'notify');
    await h.waitFor(() => ends(h.events.slice(told)) && windows.every((w) => ends(w.got) && w.got.length > h.events.length - told), 'the end of the turn');
    // The engine's own are not copied: a later step can have changed them.
    const kept = (events: EngineEvent[]) => events.map((e) => (e.type === 'transcript' ? JSON.stringify(e) : e.type));
    const all = kept(h.events.slice(told));
    expect(all.filter((e) => e.startsWith('{')).length).toBeGreaterThan(3);
    for (const { ws, got } of windows) {
      expect(kept(got.slice(1, 1 + all.length))).toEqual(all);
      ws.close();
    }

    // They are stored packed, and come back letter for letter, also after a restart.
    const { db } = h.engine['store'];
    const stored = () => Number((db.prepare("SELECT sum(length(item)) AS n FROM transcript WHERE json_extract(item, '$.type') = 'tool_result'").get() as { n: number }).n);
    await h.waitFor(() => stored() < 3_000, 'the very long one to be packed');
    const older = db.prepare("SELECT json_extract(item, '$.text') AS text FROM transcript WHERE json_extract(item, '$.callId') = 't2' AND json_extract(item, '$.type') = 'tool_result'").get() as { text: string };
    expect(older.text.slice(-60)).toMatch(/… \(the rest needs a newer version of the app\)$/);
    const { id: chatId } = h.chat('A');
    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir });
    const back = await h.cmd<{ item: { type: string; text: string } }[]>({ type: 'get_transcript', chatId, afterSeq: 0 });
    expect(back.flatMap(({ item }) => (item.type === 'tool_result' ? [item.text] : []))).toEqual(texts);
  });
});

// A raw request, so odd paths reach the server as written.
const raw = (path: string, headers: Record<string, string> = {}): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: h.server.port, path, headers });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });

const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };

describe('from outside', () => {
  // Where the servers listen is written down, and they are kept on 127.0.0.1 whatever they ask for: a red run opens nothing.
  const listensOn = () => {
    const hosts: unknown[] = [];
    const listen = net.Server.prototype.listen as (...a: unknown[]) => net.Server;
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server, port: unknown, host: unknown, ...rest: unknown[]) {
      hosts.push(host);
      return listen.call(this, port, '127.0.0.1', ...rest);
    } as never);
    return hosts;
  };
  afterEach(() => void vi.restoreAllMocks());

  it("nobody reaches the engine: it listens on 127.0.0.1 only, and refuses another host name and a web page, also with the right key", async () => {
    const hosts = listensOn();
    h = await startHarness();
    await h.setup({ A: 'Claude Work' });
    expect(hosts).toEqual(['127.0.0.1']);
    const evil = { host: `evil.test:${h.server.port}` };
    const window = `/?token=${h.token}`;
    expect([await raw(window, upgrade), await raw(window, { ...upgrade, ...evil })]).toEqual([101, 403]);
    const { url, headers } = h.proc('A').options.mcp;
    const mcp = new URL(url).pathname;
    expect(await raw(mcp, headers)).not.toBe(403);
    expect([await raw(mcp, { ...headers, ...evil }), await raw(mcp, { ...headers, origin: 'http://evil.test' })]).toEqual([403, 403]);
  });

  it("nobody calls Claude's hooks: they listen on 127.0.0.1 only, and take nothing without the secret of a chat", async () => {
    const hosts = listensOn();
    const server = new HookServer();
    const events: string[] = [];
    const { secret } = server.add((call) => (events.push(call.event), call.reply()));
    const url = await server.url();
    expect(hosts).toEqual(['127.0.0.1']);
    const post = async (headers: Record<string, string>) => (await fetch(`${url}/hook`, { method: 'POST', headers: { ...headers, connection: 'close' }, body: '{"hook_event_name":"Stop"}' })).status;
    expect([await post({}), await post({ authorization: 'Bearer 00' }), await post({ authorization: `Bearer ${secret}` })]).toEqual([403, 403, 200]);
    expect(events).toEqual(['Stop']);
  });
});

describe('bad requests', () => {
  it('get a 400 and leave the engine running, on the MCP and WebSocket paths', async () => {
    h = await startHarness();
    expect(await raw('/mcp/%E0')).toBe(400);
    expect(await raw('//')).toBe(400);
    expect(await raw('//', upgrade)).toBe(400);
    expect(await raw('/mcp/%E0', upgrade)).toBe(404);
    expect((await connect(`token=${h.token}`)).type).toBe('snapshot');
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
    type Listed = { name: string; annotations?: { readOnlyHint?: boolean }; _meta: Record<string, unknown>; inputSchema: { properties?: Record<string, unknown>; required?: string[] } };
    const tools = ((await list.json()) as { result: { tools: Listed[] } }).result.tools;
    expect(tools.map((t) => t.name)).toEqual([...CHAT_TOOLS]);
    // Gemini is told every tool's arguments, as the tools take them, so it calls them without reading schema files.
    const signature = (t: Listed) => {
      const all = Object.keys(t.inputSchema.properties ?? {});
      const required = t.inputSchema.required ?? [];
      return `${t.name} {${[...required, ...all.filter((a) => !required.includes(a)).map((a) => a + '?')].join(', ')}}`;
    };
    expect(h.gemini.started[0]!.options.instructions).toContain(tools.map(signature).join('; '));
    expect(tools.every((t) => t._meta['anthropic/alwaysLoad'] === true)).toBe(true);
    // Claude's CLI runs only the marked calls of one step side by side: two asks must start together.
    expect(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(['list_chats', 'ask', 'ask_many', 'tell', 'need_user']);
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

describe('stopping chats', () => {
  it('an app that closed does not act on a limit that resets later', async () => {
    // The clock passes the reset only after the close, however long that takes.
    let now = Date.now();
    h = await startHarness({ now: () => now });
    await h.setup({ A: 'Claude Work' });
    h.proc('A').emit({ type: 'account_limit', resetsAt: new Date(now + 20).toISOString() });
    const looks = Date.now() + 1_020; // the app looks one second after the reset
    const a = h.chat('A');
    const { dataDir } = h;
    await h.close(true);
    now += 60_000;
    h = await startHarness({ dataDir });
    await h.waitFor(() => Date.now() > looks + 80, 'the time it would look');
    expect(a.state).toBe('account_limit');
  });

  it('a chat stopped while it starts runs again on the next message, and a failing stop does not hurt the engine', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const starting = gate();
    h.claude.startGate = starting.promise;
    h.claude.stopBehaviour = 'reject';
    const chat = await h.cmd<{ id: string }>({
      type: 'open_chat',
      projectId,
      taskId: null,
      parentId: null,
      name: 'A',
      accountId: h.account('Claude Work').id,
      model: 'sonnet',
      effort: null,
      permissionMode: 'auto',
      firstMessage: null,
    });
    const stopped = h.cmd({ type: 'stop_chat', chatId: chat.id });
    await h.cmd({ type: 'send', chatId: chat.id, text: 'hello' });
    expect(h.claude.started).toHaveLength(1); // the next CLI waits for the end of the one that still starts
    starting.open();
    await stopped;
    const turn = await h.waitFor(() => h.turns.find((t) => t.chat === 'A' && t.result), 'A answered');
    expect(turn.prompt).toBe('hello');
    expect(h.chat('A').state).toBe('finished_unread');
    h.claude.stopBehaviour = 'ok';
  });

  it('shutdown stops chats that are still starting and does not hang on a stop', async () => {
    h = await startHarness({ stopTimeoutMs: 50 });
    await h.setup({ Hangs: 'Claude Work' });
    h.claude.stopBehaviour = 'hang';
    const starting = gate();
    h.gemini.startGate = starting.promise;
    const project = h.engine.snapshot().projects[0]!;
    await h.cmd({
      type: 'open_chat',
      projectId: project.id,
      taskId: null,
      parentId: null,
      name: 'Late',
      accountId: h.account('Gemini').id,
      model: 'gemini-neon',
      effort: null,
      permissionMode: 'auto',
      firstMessage: null,
    });
    const done = h.engine.shutdown();
    starting.open();
    await done;
    expect(h.proc('Hangs').stopCalls).toBe(1);
    expect(h.proc('Late').stopCalls).toBe(1);
    // A process that does not stop in time is killed with everything it started; one that stopped is not.
    expect(h.proc('Hangs').killCalls).toBe(1);
    expect(h.proc('Late').killCalls).toBe(0);
  });
});

describe('CLIs a dead engine left behind', () => {
  it('are ended when the engine starts, with all they run, before their chat starts again; a process that only has the pid of one is left alone', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Claude Work' });
    const { dataDir } = h;
    const [a, b] = [h.chat('A').id, h.chat('B').id];
    await h.close(true);
    // Like a CLI: in its own group, with a command in a group of its own, and no reaction to SIGTERM. The command ends by
    // itself after two minutes: a test run that is killed does not get to the cleanup below.
    const pidFile = path.join(dataDir, 'command.pid');
    const cli = spawn('sh', ['-c', 'trap "" TERM; set -m; sh -c \'trap "" TERM; echo $$ > "$0"; exec sleep 120\' "$0" & wait', pidFile], { detached: true, stdio: 'ignore' });
    const terminal = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    try {
      const command = await h.waitFor(() => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8')), 'the command runs');
      const store = new Store(dataDir);
      const engine = { pid: process.pid, startedAt: 'Thu Jan  1 00:00:00 2026' }; // dead: its pid is another process's now
      store.putProcess({ chatId: a, pid: cli.pid!, startedAt: (await processStart(cli.pid!))!, engine });
      store.putProcess({ chatId: b, pid: terminal.pid!, startedAt: 'Thu Jan  1 00:00:00 2026', engine });
      store.close();
      h = await startHarness({ dataDir });
      let alive: boolean[] | null = null;
      h.scripts.set('A', () => ((alive = [cli.pid!, command].map(isPidAlive)), 'ok'));
      await h.cmd({ type: 'send', chatId: a, text: 'go on' });
      expect(await h.waitFor(() => alive, 'A works again')).toEqual([false, false]);
      expect(isPidAlive(terminal.pid!)).toBe(true);
    } finally {
      const command = existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8'));
      for (const group of [cli.pid!, terminal.pid!, command]) {
        try {
          if (group) process.kill(-group, 'SIGKILL');
        } catch {
          // gone, as it should be
        }
      }
    }
  });

  it('a CLI is on record from its start to its end, and an engine on a copy of the data leaves it alone while its own engine lives', async () => {
    h = await startHarness();
    const cli = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    const store = new Store(h.dataDir);
    let two: Harness | null = null;
    try {
      h.claude.pid = cli.pid!;
      await h.setup({ A: 'Claude Work' });
      expect(await h.waitFor(() => store.listProcesses()[0], 'the record')).toMatchObject({ pid: cli.pid, chatId: h.chat('A').id });
      store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const copy = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-test-'));
      copyFileSync(path.join(h.dataDir, 'orchestrator.db'), path.join(copy, 'orchestrator.db'));
      two = await startHarness({ dataDir: copy });
      await two.cmd({ type: 'send', chatId: two.chat('A').id, text: 'go' });
      await two.waitFor(() => two!.turns[0], 'the second engine has looked at the record'); // a chat starts only then
      expect(isPidAlive(cli.pid!)).toBe(true);
      await h.cmd({ type: 'stop_chat', chatId: h.chat('A').id });
      expect(store.listProcesses()).toEqual([]);
    } finally {
      store.close();
      await two?.close();
      cli.kill('SIGKILL');
    }
  });
});

describe('a project that comes back', () => {
  it('its chats are stopped, not stopping, and run again on the word of the user, also those of an older version', async () => {
    h = await startHarness({ stopTimeoutMs: 100 });
    const { projectId } = await h.setup({ Lead: 'Claude Work', Hangs: 'Claude Work' });
    h.claude.stopBehaviour = 'hang';
    void h.cmd({ type: 'remove_project', projectId });
    const { dataDir, repo } = h;
    await h.close(true);
    const store = new Store(dataDir);
    const chats = store.listChats();
    expect(chats.find((c) => c.name === 'Hangs')!.stopping).toBe(true); // the app quit meanwhile
    for (const c of chats) store.putChat({ ...c, stoppedAt: undefined }); // the older version did not keep it
    store.close();
    h = await startHarness({ dataDir });
    await h.cmd({ type: 'create_project', name: 'Demo', repoPath: repo, baseBranch: 'main' });
    expect(h.chat('Hangs')).toMatchObject({ state: 'stopped', stopping: false });
    h.scripts.set('Lead', async (_p, ctx) => (await ctx.call('ask', { chat: 'Hangs', message: 'hi' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'use Hangs again' });
    expect((await h.waitFor(() => h.turns.find((t) => t.chat === 'Lead' && t.result), 'Lead result')).result).toContain('hi');
  });
});

describe('removing chats', () => {
  const open = (projectId: string, name: string, over: Record<string, unknown> = {}) =>
    h.cmd<{ id: string }>({
      type: 'open_chat', projectId, taskId: null, parentId: null, name, accountId: h.account('Claude Work').id,
      model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, ...over,
    });

  it('a removed chat is gone for the user and for other chats, also after a restart; the ask to it ends; its name is free', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Asker: 'Claude Work', Gone: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Gone', async () => {
      await hold.promise;
      return 'too late';
    });
    h.scripts.set('Asker', async (p, ctx) => (await ctx.call(p === 'list' ? 'list_chats' : 'ask', p === 'list' ? {} : { chat: 'Gone', message: p })).text);
    const asked = async (text: string) => {
      await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text });
      return (await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && t.prompt === text && t.result !== null), text)).result;
    };
    const gone = h.chat('Gone').id;
    const waiting = asked('first?');
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Gone'), 'Gone works on it');
    await h.cmd({ type: 'remove_chat', chatId: gone });
    expect(h.proc('Gone').stopCalls).toBe(1);
    expect(await waiting).toBe('The user removed "Gone" from the app.');
    hold.open();

    const isGone = async () => {
      expect(h.engine.snapshot().chats.map((c) => c.name)).not.toContain('Gone');
      expect(h.engine.snapshot().removedChats.map((c) => c.id)).toEqual([gone]); // still names its old messages
      expect(await asked('list')).not.toContain(gone);
      expect(await asked('second?')).toBe('The user removed "Gone" from the app. Use list_chats.');
      for (const cmd of [{ type: 'send', chatId: gone, text: 'hi' }, { type: 'restart_chat', chatId: gone }, { type: 'set_model', chatId: gone, model: 'haiku' }] as const) {
        await expect(h.cmd(cmd)).rejects.toThrow('"Gone" was removed from the app. Existing chats can bring it back.');
      }
      await expect(h.cmd({ type: 'hand_over_master', fromChatId: h.chat('Asker').id, toChatId: gone })).rejects.toThrow('was removed');
      await expect(open(projectId, 'Under it', { parentId: gone })).rejects.toThrow('was removed');
    };
    await isGone();
    const dataDir = h.dataDir;
    const scripts = h.scripts;
    await h.close(true);
    h = await startHarness({ dataDir });
    for (const [k, v] of scripts) h.scripts.set(k, v);
    await isGone();
    expect(h.claude.started.map((s) => s.name)).not.toContain('Gone');
    h.scripts.set('Asker', async (_p, ctx) => (await ctx.call('open_chat', { name: 'Gone', account: 'Claude Work', purpose: 'a new one' })).text);
    expect(await asked('reopen')).toMatch(/^Opened "Gone"/);
  });

  it('a message queued for it before a restart is never delivered once it is removed', async () => {
    h = await startHarness();
    await h.setup({ Teller: 'Claude Work', Busy: 'Claude Personal' });
    const hold = gate();
    h.scripts.set('Busy', async () => {
      await hold.promise;
      return 'ok';
    });
    h.scripts.set('Teller', async (_p, ctx) => (await ctx.call('tell', { chat: 'Busy', message: 'for later' })).text);
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    await h.holdForUser('Busy');
    await h.cmd({ type: 'send', chatId: h.chat('Teller').id, text: 'go' });
    const queued = () => h.engine.snapshot().messages.find((m) => m.text === 'for later');
    await h.waitFor(() => queued()?.status === 'queued', 'tell queued');
    const dataDir = h.dataDir;
    await h.close(true);
    h = await startHarness({ dataDir });
    expect(queued()!.status).toBe('queued');
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Busy').id });
    expect(queued()).toMatchObject({ status: 'failed', statusReason: 'The user removed "Busy" from the app.' });
    expect(h.claude.started).toEqual([]);
  });

  it.each(['at once', 'after a restart'])('its asks still in a queue never run, %s; what it told stays', async (when) => {
    h = await startHarness();
    const { projectId } = await h.setup({ Gone: 'Claude Work', Stopped: 'Claude Work', 'With its project': 'Claude Work' });
    const other = path.join(h.dataDir, 'other');
    git(h.dataDir, 'clone', '--quiet', h.origin, other);
    const { id: otherId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Other', repoPath: other, baseBranch: 'main' });
    const busy = (await open(otherId, 'Busy')).id;
    const hold = gate();
    h.scripts.set('Busy', async (p) => {
      if (p === 'long job') await hold.promise;
      return 'ok';
    });
    await h.cmd({ type: 'send', chatId: busy, text: 'long job' });
    await h.holdForUser('Busy');
    const sent = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text);
    for (const name of ['Gone', 'Stopped', 'With its project']) {
      h.scripts.set(name, async (_p, ctx) => {
        const answer = ctx.call('ask', { chat: 'Busy', message: `question from ${name}` });
        answer.catch(() => {}); // the removal can end it before the tell below returns
        await h.waitFor(() => sent(`question from ${name}`)?.status === 'queued', `${name} asked`);
        await ctx.call('tell', { chat: 'Busy', message: `news from ${name}` }); // behind the question in Busy's queue
        return (await answer).text;
      });
      await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'go' });
      await h.waitFor(() => sent(`news from ${name}`)?.status === 'queued', `${name} asked and told`);
    }
    if (when === 'after a restart') {
      const { dataDir, scripts } = h;
      await h.close(true);
      h = await startHarness({ dataDir });
      for (const [k, v] of scripts) h.scripts.set(k, v);
    }
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Gone').id });
    await h.cmd({ type: 'stop_chat', chatId: h.chat('Stopped').id }); // stopped first, removed later
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Stopped').id });
    await h.cmd({ type: 'remove_project', projectId });
    hold.open();
    await h.cmd({ type: 'send', chatId: busy, text: 'go on' }); // after a restart its queue waits for this
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Busy' && t.prompt.includes('news from With its project') && t.result !== null), 'Busy through its queue');
    const read = h.turns.filter((t) => t.chat === 'Busy').map((t) => t.prompt).join('\n');
    for (const name of ['Gone', 'Stopped', 'With its project']) {
      expect(read).toContain(`news from ${name}`);
      expect(read).not.toContain(`question from ${name}`);
      expect(sent(`question from ${name}`)!.status).toBe('failed');
    }
  });

  it('its chats move up to its master, and its task can get another coder', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({}, { task: true });
    const { id: top } = await open(projectId, 'Top', { taskId });
    const { id: mid } = await open(projectId, 'Mid', { taskId, parentId: top, coder: true });
    await open(projectId, 'Kid', { taskId, parentId: mid });
    await h.cmd({ type: 'remove_chat', chatId: mid });
    expect(h.chat('Kid').parentId).toBe(top);
    const task = () => h.engine.snapshot().tasks.find((t) => t.id === taskId)!;
    expect(task()).toMatchObject({ coderChatId: null, status: 'open' });
    expect(existsSync(task().worktreePath!)).toBe(true);
    await h.cmd({ type: 'remove_chat', chatId: top });
    expect(h.chat('Kid').parentId).toBeNull();
    const next = await open(projectId, 'Next coder', { taskId, coder: true });
    expect(task().coderChatId).toBe(next.id);
  });
});

describe('removing a project', () => {
  it('its tab, tasks and chats leave, stay out after a restart with nothing started, and adding the repository brings them back', async () => {
    h = await startHarness();
    const { projectId, taskId } = await h.setup({ Worker: 'Claude Work', Alone: 'Claude Work' }, { task: true });
    const other = path.join(h.dataDir, 'other');
    git(h.dataDir, 'clone', '--quiet', h.origin, other);
    const { id: otherId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Other', repoPath: other, baseBranch: 'main' });
    const outside = (name: string, parentId: string | null) =>
      h.cmd<{ id: string }>({
        type: 'open_chat', projectId: otherId, taskId: null, parentId, name, accountId: h.account('Claude Work').id,
        model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null,
      });
    const worker = h.chat('Worker').id;
    await outside('Asker', worker);
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'npm ci', copyFiles: [] });
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Alone').id });
    const { worktreePath, branch } = h.engine.snapshot().tasks.find((t) => t.id === taskId)!;
    writeFileSync(path.join(worktreePath!, 'half-done.txt'), 'not committed');

    const hold = gate();
    h.scripts.set('Worker', async () => {
      await hold.promise;
      return 'too late';
    });
    h.scripts.set('Asker', async (p, ctx) => (await ctx.call(p === 'list' ? 'list_chats' : 'ask', p === 'list' ? {} : { chat: 'Worker', message: p })).text);
    const asked = async (text: string) => {
      await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text });
      return (await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && t.prompt === text && t.result !== null), text)).result;
    };
    const waiting = asked('first?');
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Worker'), 'Worker works on it');
    await h.cmd({ type: 'remove_project', projectId });
    expect(h.proc('Worker').stopCalls).toBe(1);
    expect(await waiting).toBe('The user removed "Worker" from the app with its project.');
    hold.open();

    const isGone = async () => {
      const s = h.engine.snapshot();
      expect([s.projects.map((p) => p.name), s.tasks, s.chats.map((c) => [c.name, c.parentId])]).toEqual([['Other'], [], [['Asker', null]]]);
      expect(await asked('list')).not.toContain(worker);
      expect(await asked('second?')).toBe('The user removed "Worker" from the app with its project. Use list_chats.');
      for (const cmd of [
        { type: 'send', chatId: worker, text: 'hi' },
        { type: 'create_task', projectId, name: 'More' },
        { type: 'finish_task', taskId: taskId! },
      ] as const) {
        await expect(h.cmd(cmd)).rejects.toThrow('Project "Demo" was removed from the app. Add its repository again to bring it back.');
      }
    };
    await isGone();
    const { dataDir, scripts, repo } = h;
    await h.close(true);
    h = await startHarness({ dataDir });
    for (const [k, v] of scripts) h.scripts.set(k, v);
    await isGone();
    expect(h.claude.started.map((x) => x.name)).toEqual(['Asker']);
    expect(git(worktreePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch);
    expect(existsSync(path.join(worktreePath!, 'half-done.txt'))).toBe(true);

    const back = await h.cmd({ type: 'create_project', name: 'Demo two', repoPath: repo + '/', baseBranch: 'main' });
    expect(back).toMatchObject({ id: projectId, name: 'Demo two', setupCommand: 'npm ci' });
    const s = h.engine.snapshot();
    expect(s.tasks.map((t) => [t.id, t.status, t.worktreePath])).toEqual([[taskId, 'open', worktreePath]]);
    expect(s.chats.filter((c) => c.projectId === projectId).map((c) => [c.id, c.state])).toEqual([[worker, 'stopped']]);
    expect(s.removedChats.map((c) => c.name)).toEqual(['Alone']);
    expect(h.claude.started.map((x) => x.name)).toEqual(['Asker']);
  });

  it('a task still setting up starts no chat once its project is removed', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: 'sleep 30', copyFiles: [] });
    const task = await h.cmd<{ id: string }>({ type: 'create_task', projectId, name: 'Slow setup' });
    await h.cmd({
      type: 'open_chat', projectId, taskId: task.id, parentId: null, name: 'Waits', accountId: h.account('Claude Work').id,
      model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null,
    });
    await h.cmd({ type: 'remove_project', projectId });
    // The chat's start waited for the setup: look once that is over. Its end shows in the task's log when the project is back.
    await h.cmd({ type: 'create_project', name: 'Demo', repoPath: h.repo, baseBranch: 'main' });
    await h.waitFor(() => h.engine.snapshot().tasks[0]!.log.some((l) => l.text.startsWith('Stopped the setup command')), 'setup over');
    await new Promise((r) => setImmediate(r));
    expect(h.claude.started).toEqual([]);
  });

  it('a task whose worktree is still being made does not come back on its own, nor run its setup command', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const file = (name: string) => path.join(h.dataDir, name);
    // git runs this when the worktree is there, and is held in it.
    const hook = path.join(h.repo, '.git', 'hooks', 'post-checkout');
    mkdirSync(path.dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\ntouch '${file('making')}'\ni=0; while [ ! -e '${file('go')}' ] && [ $((i+=1)) -lt 5000 ]; do sleep 0.02; done\n`, { mode: 0o755 });
    await h.cmd({ type: 'update_project', projectId, baseBranch: 'main', setupCommand: `touch '${file('set-up')}'`, copyFiles: [] });
    const making = h.cmd({ type: 'create_task', projectId, name: 'Half made' }).then(() => 'made', (e: Error) => e.message);
    await h.waitFor(() => existsSync(file('making')), 'git at work');
    await h.cmd({ type: 'remove_project', projectId });
    writeFileSync(file('go'), '');
    expect(await making).toContain('Project "Demo" was removed from the app.');
    expect(h.engine.snapshot().tasks).toEqual([]);

    await h.cmd({ type: 'create_project', name: 'Demo', repoPath: h.repo, baseBranch: 'main' });
    const [task] = h.engine.snapshot().tasks;
    expect(task).toMatchObject({ name: 'Half made', status: 'open' });
    expect(existsSync(task!.worktreePath!)).toBe(true);
    expect(existsSync(file('set-up'))).toBe(false);
    expect(task!.log.at(-1)).toMatchObject({ level: 'warning', text: expect.stringMatching(/setup command .* did not run/) });
  });

  it("continuing a removed project's chat is refused and says how to get it back", async () => {
    h = await startHarness();
    const { projectId } = await h.setup({});
    const other = path.join(h.dataDir, 'other');
    git(h.dataDir, 'clone', '--quiet', h.origin, other);
    const { id: otherId } = await h.cmd<{ id: string }>({ type: 'create_project', name: 'Other', repoPath: other, baseBranch: 'main' });
    const accountId = h.account('Claude Work').id;
    const session = { accountId, sessionId: 's-1', cwd: h.repo, title: 'Old work', model: 'sonnet', lastUsedAt: '2026-01-01T00:00:00Z', openElsewhere: false };
    h.claude.existing = [session];
    await h.cmd({ type: 'continue_chat', accountId, sessionId: 's-1', projectId, taskId: null });
    await h.cmd({ type: 'remove_project', projectId });
    expect(await h.cmd({ type: 'list_existing_chats', accountId })).toMatchObject([{ sessionId: 's-1', inAppChat: null, removedProject: 'Demo' }]);
    await expect(h.cmd({ type: 'continue_chat', accountId, sessionId: 's-1', projectId: otherId, taskId: null })).rejects.toThrow('That chat is in project "Demo", which was removed from the app');
  });
});

describe('window commands', () => {
  it('says that an API key is set in the environment, never the key', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'made-up-key');
    h = await startHarness();
    const state = h.engine.snapshot();
    vi.unstubAllEnvs();
    expect(state.apiKeySet).toBe(true);
    expect(JSON.stringify(state)).not.toContain('made-up-key');
  });
});

describe('the full-size chat view', () => {
  it('keeps pasted images as files and sends them with the text; refuses large ones and chats without image input', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', G: 'Gemini' });
    // The type comes from the bytes, not from the name or what the window says.
    const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const pngOf = (size: number) => Buffer.concat([Buffer.from(PNG_HEAD), Buffer.alloc(size - PNG_HEAD.length)]).toString('base64');
    const png = pngOf(11);
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'What is this?', images: [{ mimeType: 'image/jpeg', data: png }] });
    const turn = await h.waitFor(() => h.turns.find((t) => t.chat === 'A' && t.result !== null));
    expect(turn.images).toEqual([{ mimeType: 'image/png', data: png }]);
    const items = await h.cmd<{ item: { type: string; images?: { id: string }[] } }[]>({ type: 'get_transcript', chatId: h.chat('A').id, afterSeq: 0 });
    const said = items.find((e) => e.item.type === 'user_text')!.item;
    expect(said.images).toEqual([{ id: expect.any(String), mimeType: 'image/png', bytes: 11 }]);
    // A file in the data folder, not a row: the window loads it by id.
    expect(readdirSync(path.join(h.dataDir, 'images'))).toEqual([`${said.images![0]!.id}.png`]);
    // Over the window's connection, as the window sends commands: its own id first, then the body.
    expect(await windowCommand({ type: 'get_image', imageId: said.images![0]!.id })).toEqual({ mimeType: 'image/png', data: png });
    await expect(h.cmd({ type: 'get_image', imageId: '../orchestrator.db' })).rejects.toThrow('No such image.');

    // Base64 of at most 5 MB reaches the model: 3.75 MB of image.
    const send = (data: string, mimeType = 'image/png') => h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'x', images: [{ mimeType, data }] });
    await expect(send(pngOf(3.75 * 1024 * 1024 + 1))).rejects.toThrow('The image is 3.8 MB; images up to 3.75 MB can be sent.');
    await expect(send(Buffer.from('a text file').toString('base64'))).rejects.toThrow('That file is not a PNG, JPEG, GIF or WebP image.');
    h.proc('G').emit({ type: 'image_input', supported: false });
    await expect(h.cmd({ type: 'send', chatId: h.chat('G').id, text: 'x', images: [{ mimeType: 'image/png', data: png }] })).rejects.toThrow(/does not take images/);
    expect(readdirSync(path.join(h.dataDir, 'images'))).toHaveLength(1);
  });

  it('tells the window that a chat has no commands any more, also when it told it nothing of them since its start', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work' });
    h.proc('A').emit({ type: 'commands', commands: [{ name: 'compact', description: '', hint: '' }] });
    const { dataDir } = h;
    await h.close(true);
    h = await startHarness({ dataDir });
    const chatId = h.chat('A').id;
    expect(h.chat('A').commands).toHaveLength(1); // in the snapshot
    await h.cmd({ type: 'move_chat_account', chatId, accountId: h.account('Gemini').id });
    await h.waitFor(() => h.events.some((e) => e.type === 'commands'), 'the news');
    expect(h.events.find((e) => e.type === 'commands')).toEqual({ type: 'commands', chatId, commands: [] });
  });

  it('offers the slash commands the CLI reports minus the ones the app refuses, and refuses those when sent', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', G: 'Gemini' });
    const command = (name: string) => ({ name, description: `${name} it`, hint: '' });
    h.proc('A').emit({ type: 'commands', commands: ['compact', 'logout', 'clear', 'review', '__internal'].map(command) });
    expect(h.chat('A').commands).toEqual([command('compact'), command('review')]);
    // They go to the window once, not with every step; a window of another protocol gets them with the chat.
    const heard = (protocol: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}${protocol}`);
      const events: EngineEvent[] = [];
      ws.on('message', (data) => events.push(JSON.parse(String(data)) as EngineEvent));
      return { ws, events, chats: () => events.flatMap((e) => (e.type === 'chat' && e.chat.id === h.chat('A').id ? [e.chat] : [])) };
    };
    const [now, old] = [heard(`&protocol=${PROTOCOL_VERSION}`), heard('')];
    await h.waitFor(() => now.events.length && old.events.length, 'both snapshots');
    h.proc('A').emit({ type: 'commands', commands: [command('compact')] });
    h.proc('A').emit({ type: 'image_input', supported: false });
    await h.waitFor(() => now.chats().length >= 2 && old.chats().length >= 2, 'the news');
    expect(now.chats().every((c) => !('commands' in c))).toBe(true);
    expect(now.events.filter((e) => e.type === 'commands')).toEqual([{ type: 'commands', chatId: h.chat('A').id, commands: [command('compact')] }]);
    expect(old.chats().map((c) => c.commands)).toEqual(old.chats().map(() => [command('compact')]));
    now.ws.close();
    old.ws.close();

    await expect(h.cmd({ type: 'send', chatId: h.chat('A').id, text: '/logout' })).rejects.toThrow('/logout does not run in the app. The app never handles logins');
    await expect(h.cmd({ type: 'send', chatId: h.chat('A').id, text: '/clear' })).rejects.toThrow(/open a new chat instead/);
    // Commands that would take the chat out of the app's hands, by any of their names, and the CLI's internal ones.
    for (const text of ['/goal tests pass', '/loop 5m /compact', '/proactive', '/fast', '/advisor', '/output-style', '/usage-credits', '/plan', '/allowed-tools', '/__remote-workflow']) {
      await expect(h.cmd({ type: 'send', chatId: h.chat('A').id, text }), text).rejects.toThrow('does not run in the app.');
    }
    // agy's own list: what would run the chat on its own, change its mode or agy's settings is refused.
    const agy = ['goal', 'compact', 'schedule', 'browser', 'plan', 'grill-me', 'teamwork', 'learn', 'boost', 'agy-customizations', 'antigravity-guide', 'run-workflow', 'swarm', 'usage'];
    h.proc('G').emit({ type: 'commands', commands: agy.map(command) });
    expect(h.chat('G').commands.map((c) => c.name)).toEqual(agy.filter((n) => !['goal', 'schedule', 'plan', 'agy-customizations'].includes(n)));
    // A command the CLI lists under a new name with a refused alias is refused by its new name too.
    h.proc('A').emit({ type: 'commands', commands: [...['compact', 'review'].map(command), { ...command('fresh-start'), aliases: ['clear'] }] });
    expect(h.chat('A').commands.map((c) => c.name)).toEqual(['compact', 'review']);
    await expect(h.cmd({ type: 'send', chatId: h.chat('A').id, text: '/fresh-start' })).rejects.toThrow('/fresh-start does not run in the app. It would start a conversation');
    // While it asks the user, text is the answer; one of its commands is not.
    const question = { question: 'Which format?', header: '', options: [{ label: 'ISO', description: '' }], multiSelect: false };
    h.proc('A').emit({ type: 'item', item: { type: 'question', requestId: 'q1', questions: [question] } });
    await expect(h.cmd({ type: 'send', chatId: h.chat('A').id, text: '/compact keep the plan' })).rejects.toThrow(/answer its question first/);
    expect(h.proc('A').answers).toEqual([]);
    await h.cmd({ type: 'answer_question', chatId: h.chat('A').id, requestId: 'q1', answers: { 'Which format?': 'ISO' } });
    // A note from the app waiting for A's next turn is not glued in front of a command: it goes with the next message.
    const b = await h.cmd<{ id: string }>({ type: 'open_chat', projectId: h.chat('A').projectId, taskId: null, parentId: h.chat('A').id, name: 'B', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await h.waitFor(() => h.chat('B').state === 'idle', 'B started');
    await h.cmd({ type: 'send', chatId: b.id, text: 'use ISO dates' });
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: '/compact keep the plan' });
    expect(await h.waitFor(() => h.turns.find((t) => t.chat === 'A' && t.result))).toMatchObject({ prompt: '/compact keep the plan' });
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'A finished');
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go on' });
    const next = await h.waitFor(() => h.turns.filter((t) => t.chat === 'A')[1]);
    expect(next.prompt).toMatch(/^\[Note from the app\] The user wrote to your chat "B": use ISO dates\n\ngo on$/);
  });
});

describe('accounts', () => {
  it('rename_account renames an account and its look in accounts.json, keeping its id and the other entries', async () => {
    h = await startHarness();
    const file = path.join(h.dataDir, 'accounts.json');
    writeFileSync(file, JSON.stringify([{ name: 'Claude Work', provider: 'claude', configDir: null, note: 'mine' }, { name: 'Gemini', provider: 'gemini', configDir: null }]));
    const work = h.account('Claude Work');
    const look = { color: 'purple', icon: 'star' } as const;
    const renamed = await h.cmd<Account>({ type: 'rename_account', accountId: work.id, name: ' Office ', look });
    expect(renamed).toMatchObject({ id: work.id, name: 'Office', look });
    expect(h.events).toContainEqual({ type: 'account', account: expect.objectContaining({ id: work.id, name: 'Office' }) });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([
      { name: 'Office', provider: 'claude', configDir: null, note: 'mine', look },
      { name: 'Gemini', provider: 'gemini', configDir: null },
    ]);
    expect(loadAccountEntries(h.dataDir, h.dataDir, '')[0]).toMatchObject({ name: 'Office', look });
    await expect(h.cmd({ type: 'rename_account', accountId: work.id, name: 'gemini', look })).rejects.toThrow('already called "Gemini"');
    await expect(h.cmd({ type: 'rename_account', accountId: work.id, name: '  ', look })).rejects.toThrow('needs a name');
  });

  // A Mac home with the default Claude folder, a ~/.claude-personal with a config, and agy in ~/.local/bin.
  const fakeHome = () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-home-'));
    mkdirSync(path.join(home, '.claude'));
    mkdirSync(path.join(home, '.claude-personal'));
    writeFileSync(path.join(home, '.claude-personal', 'settings.json'), '{}');
    mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    writeFileSync(path.join(home, '.local', 'bin', 'agy'), '#!/bin/sh\n');
    chmodSync(path.join(home, '.local', 'bin', 'agy'), 0o755);
    return home;
  };

  it('adds the accounts found on this Mac that accounts.json lacks, on every start and on a rescan, keeping what the user wrote', async () => {
    const home = fakeHome();
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-data-'));
    const file = path.join(dataDir, 'accounts.json');
    // Written on a first start before anything was installed: it must not freeze detection.
    writeFileSync(file, '[]');
    expect(loadAccountEntries(dataDir, home, '').map((a) => [a.name, a.configDir, a.look])).toEqual([
      ['Claude', null, { color: 'blue', icon: 'briefcase' }],
      ['Claude Personal', path.join(home, '.claude-personal'), { color: 'orange', icon: 'person' }],
      ['Gemini', null, { color: 'green', icon: 'star' }],
    ]);
    // A partial file the user wrote: their entry and its own fields stay, the same folder is not added twice,
    // and an entry without a look gets the one of its provider and folder, not of its position.
    writeFileSync(file, JSON.stringify([{ name: 'Home', provider: 'claude', configDir: '~/.claude-personal', note: 'mine' }]));
    const entries = loadAccountEntries(dataDir, home, '');
    expect(entries.map((a) => [a.name, a.look.icon])).toEqual([['Home', 'person'], ['Claude', 'briefcase'], ['Gemini', 'star']]);
    expect(JSON.parse(readFileSync(file, 'utf8'))[0]).toEqual({ name: 'Home', provider: 'claude', configDir: '~/.claude-personal', note: 'mine' });
    expect(loadAccountEntries(dataDir, home, '')).toEqual(entries);
    // A folder named through a link is the same folder.
    symlinkSync(path.join(home, '.claude-personal'), path.join(dataDir, 'personal-link'));
    writeFileSync(file, JSON.stringify([{ name: 'Linked', provider: 'claude', configDir: path.join(dataDir, 'personal-link') }]));
    expect(loadAccountEntries(dataDir, home, '').map((a) => a.name)).toEqual(['Linked', 'Claude', 'Gemini']);

    // Nothing found at start; Rescan in Setup adds what was installed since, without a restart, and checks it.
    const bare = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-home-'));
    let scanHome = bare;
    h = await startHarness({ accounts: [], rescanAccounts: () => loadAccountEntries(h.dataDir, scanHome, '') });
    expect(h.engine.snapshot().accounts).toEqual([]);
    scanHome = home;
    const found = await h.cmd<Account[]>({ type: 'rescan_accounts' });
    expect(found.map((a) => [a.name, a.installed, a.signedIn])).toEqual([['Claude', true, true], ['Claude Personal', true, true], ['Gemini', true, true]]);
    expect(h.events.filter((e) => e.type === 'account').length).toBeGreaterThanOrEqual(3);
  });

  it('never starts a chat on an account whose CLI is missing or signed out, and says why and what to do', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Master: 'Claude Work', Helper: 'Claude Personal' });
    h.claude.probeAs['Claude Personal'] = { installed: false, signedIn: false, models: [], cliVersion: null };
    h.gemini.probeAs['Gemini'] = { signedIn: false, models: [] };
    const accounts = await h.cmd<Account[]>({ type: 'rescan_accounts' });
    expect(accounts.find((a) => a.name === 'Claude Personal')).toMatchObject({ installed: false, signedIn: false, cliVersion: null });
    const open = (account: string, name: string) =>
      h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name, accountId: h.account(account).id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null });
    await expect(open('Claude Personal', 'A')).rejects.toThrow('Chats on Claude Personal cannot run: Claude Code (claude) is not installed.');
    await expect(open('Gemini', 'B')).rejects.toThrow('Gemini is not signed in. Press Sign in in Settings, or sign in from a terminal and press Rescan.');
    expect(h.claude.started.map((s) => s.name)).toEqual(['Master', 'Helper']);
    expect(h.gemini.started).toEqual([]);

    // Masters: list_chats leaves them out of the usable accounts, open_chat and asks are refused with the reason.
    const listed = JSON.parse(h.engine.toolListChats(h.chat('Master').id).text);
    expect(listed.limitsLeft.map((l: { account: string }) => l.account)).toEqual(['Claude Work']);
    expect(listed.limitsLeft[0]).toMatchObject({ fiveHour: 'not known yet', weekly: 'not known yet' });
    expect(listed.accountsThatCannotRun.map((a: { account: string }) => a.account)).toEqual(['Claude Personal', 'Gemini']);
    expect(() => h.engine.toolOpenChat(h.chat('Master').id, { name: 'C', account: 'Gemini', purpose: 'p', reason: 'r' })).toThrow('Gemini is not signed in');

    // A crashed chat on that account restarts only once its CLI is back.
    h.proc('Helper').emit({ type: 'exit', code: 1, error: 'boom' });
    await expect(h.cmd({ type: 'send', chatId: h.chat('Helper').id, text: 'hi' })).rejects.toThrow('Claude Code (claude) is not installed');
    await expect(h.cmd({ type: 'restart_chat', chatId: h.chat('Helper').id })).rejects.toThrow('Claude Code (claude) is not installed');
    expect(h.claude.started.map((s) => s.name)).toEqual(['Master', 'Helper']);
    h.claude.probeAs = {};
    await h.cmd({ type: 'rescan_accounts' });
    await h.cmd({ type: 'restart_chat', chatId: h.chat('Helper').id });
    await h.waitFor(() => h.chat('Helper').state === 'idle', 'Helper restarted');
    expect(h.claude.started.map((s) => s.name)).toEqual(['Master', 'Helper', 'Helper']);

    // A probe that fails or throws says nothing about the sign-in: "could not check", and chats still open.
    h.gemini.probeAs = { Gemini: { signedIn: null, models: [] } };
    expect((await h.cmd<Account[]>({ type: 'rescan_accounts' })).find((a) => a.name === 'Gemini')).toMatchObject({ installed: true, signedIn: null });
    h.gemini.probeAs = {};
    h.gemini.probeFails.add('Gemini');
    expect((await h.cmd<Account[]>({ type: 'rescan_accounts' })).find((a) => a.name === 'Gemini')).toMatchObject({ installed: true, signedIn: null });
    await open('Gemini', 'B');
    expect(h.gemini.started.map((s) => s.name)).toEqual(['B']);

    // A limit window the CLI does not report is "not reported", not "not known yet".
    h.proc('Master').emit({ type: 'limits', fiveHour: null, weekly: { usedPct: 30, resetsAt: null } });
    const after = JSON.parse(h.engine.toolListChats(h.chat('Master').id).text);
    expect(after.limitsLeft.find((l: { account: string }) => l.account === 'Claude Work')).toMatchObject({ fiveHour: 'not reported', weekly: { leftPct: 70 } });
  });

  it('adds a Claude account safely without overwriting existing files, and removes accounts without deleting folders or signing out', async () => {
    const home = fakeHome();
    // Put shared files in ~/.claude so shareSettings links only what exists (never projects/ or .claude.json).
    writeFileSync(path.join(home, '.claude', 'settings.json'), '{"theme":"dark"}');
    writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# rules');
    writeFileSync(path.join(home, '.claude', '.claude.json'), '{"secret":true}');
    mkdirSync(path.join(home, '.claude', 'skills'));
    // A non-Claude folder and a regular file that must never be overwritten.
    mkdirSync(path.join(home, '.claude-taken'));
    writeFileSync(path.join(home, '.claude-taken', 'notes.txt'), 'keep');
    writeFileSync(path.join(home, '.claude-file'), 'keep');
    // An existing Claude folder that must be reused untouched.
    mkdirSync(path.join(home, '.claude-existing'));
    writeFileSync(path.join(home, '.claude-existing', 'settings.json'), '{"own":true}');

    h = await startHarness({
      home,
      accounts: [{ name: 'Claude', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } }],
      rescanAccounts: (hidden) => loadAccountEntries(h.dataDir, home, '', hidden),
    });

    // Refuses non-Claude directory and regular file without modifying them.
    await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'Taken', shareSettings: true, signIn: false })).rejects.toThrow('not a Claude config folder');
    expect(readFileSync(path.join(home, '.claude-taken', 'notes.txt'), 'utf8')).toBe('keep');
    await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'File', shareSettings: true, signIn: false })).rejects.toThrow('not a folder');
    expect(readFileSync(path.join(home, '.claude-file'), 'utf8')).toBe('keep');

    // Creates a brand-new ~/.claude-work2 folder with symlinks for existing shared items only.
    const added = await h.cmd<Account>({ type: 'add_account', provider: 'claude', name: 'Claude Work 2', shareSettings: true, signIn: false });
    const dir = path.join(home, '.claude-work-2');
    expect(added.configDir).toBe(dir);
    expect(lstatSync(path.join(dir, 'projects')).isDirectory()).toBe(true);
    expect(lstatSync(path.join(dir, 'settings.json')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(dir, 'settings.json'))).toBe(path.join(home, '.claude', 'settings.json'));
    expect(lstatSync(path.join(dir, 'skills')).isSymbolicLink()).toBe(true);
    expect(lstatSync(path.join(dir, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(existsSync(path.join(dir, 'agents'))).toBe(false); // missing in ~/.claude -> not linked
    expect(existsSync(path.join(dir, '.claude.json'))).toBe(false); // never symlinked

    // Reuses an existing Claude folder without changing anything inside, storing its real on-disk path.
    const reused = await h.cmd<Account>({ type: 'add_account', provider: 'claude', name: 'Existing', shareSettings: true, signIn: false });
    expect(reused.configDir).toBe(realpathSync.native(path.join(home, '.claude-existing')));
    expect(lstatSync(path.join(home, '.claude-existing', 'settings.json')).isSymbolicLink()).toBe(false);
    expect(readFileSync(path.join(home, '.claude-existing', 'settings.json'), 'utf8')).toBe('{"own":true}');
    expect(existsSync(path.join(home, '.claude-existing', 'CLAUDE.md'))).toBe(false);

    // Duplicate folder is refused.
    await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'Claude Existing', shareSettings: false, signIn: false })).rejects.toThrow('already uses');

    // Remove refuses when live chats exist.
    const { projectId } = await h.setup({ Bot: 'Claude Work 2' });
    await expect(h.cmd({ type: 'remove_account', accountId: added.id })).rejects.toThrow('Stop and remove its 1 chat first, or sign out instead.');

    // After removing its chat, Remove unlists the account without deleting the folder or signing out, and Rescan keeps it hidden.
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Bot').id });
    await h.cmd({ type: 'remove_account', accountId: added.id });
    expect(h.events).toContainEqual(expect.objectContaining({ type: 'account_removed', accountId: added.id }));
    expect(existsSync(dir)).toBe(true);
    expect(h.claude.signOutCalls).toEqual([]);
    const afterRescan = await h.cmd<Account[]>({ type: 'rescan_accounts' });
    expect(afterRescan.some((a) => a.configDir === dir)).toBe(false);
    expect(projectId).toBeTruthy();

    // Explicitly adding the same folder again brings back the removed account with its original id and configDir.
    const back = await h.cmd<Account>({ type: 'add_account', provider: 'claude', name: 'Claude Work 2', shareSettings: false, signIn: false });
    expect(back.id).toBe(added.id);
    expect(back.configDir).toBe(dir);
    expect(h.engine.snapshot().accounts.some((a) => a.id === back.id)).toBe(true);
  });

  it('brings back removed Gemini, default ~/.claude, and ~/.claude-personal accounts with their original id, configDir and look', async () => {
    const home = fakeHome();
    h = await startHarness({
      home,
      accounts: [
        { name: 'Claude', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
      ],
      rescanAccounts: (hidden) => loadAccountEntries(h.dataDir, home, '', hidden),
    });
    const claudeOrig = h.account('Claude');
    const personalOrig = h.account('Claude Personal');
    const geminiOrig = h.account('Gemini');

    await h.cmd({ type: 'remove_account', accountId: claudeOrig.id });
    await h.cmd({ type: 'remove_account', accountId: personalOrig.id });
    await h.cmd({ type: 'remove_account', accountId: geminiOrig.id });
    expect(h.engine.snapshot().removedAccounts.map((a) => a.id).sort()).toEqual([claudeOrig.id, personalOrig.id, geminiOrig.id].sort());
    // Rescan keeps all three hidden.
    expect(await h.cmd<Account[]>({ type: 'rescan_accounts' })).toEqual([]);

    // 1. Removed Gemini comes back via Add back (restore_account) with original id, configDir: null, name, look.
    const geminiBack = await h.cmd<Account>({ type: 'restore_account', accountId: geminiOrig.id });
    expect(geminiBack).toMatchObject({ id: geminiOrig.id, name: 'Gemini', configDir: null, look: geminiOrig.look });

    // 2. Removed default ~/.claude comes back as itself via add_account("Claude") — NOT a new ~/.claude-claude folder.
    const claudeBack = await h.cmd<Account>({ type: 'add_account', provider: 'claude', name: 'Claude', shareSettings: true, signIn: false });
    expect(claudeBack).toMatchObject({ id: claudeOrig.id, name: 'Claude', configDir: null, look: claudeOrig.look });
    expect(existsSync(path.join(home, '.claude-claude'))).toBe(false);

    // 3. Removed "~/.claude-personal" comes back via add_account("Claude Personal") keeping original id and "~/.claude-personal" spelling.
    const personalBack = await h.cmd<Account>({ type: 'add_account', provider: 'claude', name: 'Claude Personal', shareSettings: true, signIn: false });
    expect(personalBack).toMatchObject({ id: personalOrig.id, name: 'Claude Personal', configDir: '~/.claude-personal', look: personalOrig.look });
    expect(h.engine.snapshot().removedAccounts).toEqual([]);
    const saved = JSON.parse(readFileSync(path.join(h.dataDir, 'accounts.json'), 'utf8')) as { configDir: string | null }[];
    expect(saved.some((a) => a.configDir === '~/.claude-personal')).toBe(true);
  });

  it('gives an account the folder and sign-in of a removed one only when it is called the same', async () => {
    h = await startHarness();
    const add = (name: string) => h.cmd<Account>({ type: 'add_account', provider: 'claude', name, shareSettings: false, signIn: false });
    const old = await add('Клиент API');
    await h.cmd({ type: 'remove_account', accountId: old.id });
    await expect(add('Проект API')).rejects.toThrow('~/.claude-api belongs to "Клиент API", which you removed.');
    expect((await add('Claude клиент api')).id).toBe(old.id);
  });

  it('runs sign-in where status decides, handles concurrency/cancel/timeout/window-close/shutdown, and never logs URLs', async () => {
    const logs: string[] = [];
    const auths = new Map<string, ReturnType<typeof fakeAuthProcess>>();
    h = await startHarness({ log: (l) => logs.push(l), authTimeoutMs: 120 });
    h.claude.probeAs['Claude Work'] = { signedIn: false, email: null, plan: null, models: [] };
    h.gemini.probeAs['Gemini'] = { signedIn: false, email: null, plan: null, models: [] };
    await h.cmd({ type: 'rescan_accounts' });

    const spawnFake = (account: Account) => {
      const f = fakeAuthProcess(`Opening browser...\r\nhttps://oauth.example/cb?code=TOP_SECRET_ONE_TIME_${account.provider}\r\n`);
      auths.set(account.id, f);
      return Promise.resolve(f.proc);
    };
    h.claude.onSignIn = spawnFake;
    h.gemini.onSignIn = spawnFake;

    const work = h.account('Claude Work');
    const gem = h.account('Gemini');

    // Start two sign-ins on DIFFERENT accounts concurrently; a second on the SAME account is refused.
    await h.cmd({ type: 'sign_in_account', accountId: work.id });
    await expect(h.cmd({ type: 'sign_in_account', accountId: work.id })).rejects.toThrow('already signing in');
    await h.cmd({ type: 'sign_in_account', accountId: gem.id });

    // Window opens auth screen, types into CLI PTY, disconnects (sign-in keeps running), reconnects and gets screen replay.
    const seen: EngineEvent[] = [];
    const viewer = { send: (ev: EngineEvent) => seen.push(ev), waiting: () => 0 };
    await h.engine.handleCommand({ id: '1', type: 'open_auth_screen', accountId: work.id }, viewer);
    expect(seen.some((e) => e.type === 'auth_screen' && e.accountId === work.id && e.data.includes('TOP_SECRET_ONE_TIME_claude'))).toBe(true);
    await h.engine.handleCommand({ id: '2', type: 'type_auth_screen', accountId: work.id, data: 'my-code\r' }, viewer);
    expect(auths.get(work.id)!.typed).toContain('my-code\r');
    h.engine.auth.screens.left(viewer);
    expect(h.account('Claude Work').auth?.kind).toBe('signing_in'); // closing window did not cancel sign-in
    expect(h.engine.snapshot().accounts.find((a) => a.id === work.id)?.auth?.kind).toBe('signing_in');

    // Status decides, not exit code: exit 0 while probe still reports signedIn: false -> ok: false.
    auths.get(work.id)!.finish(0);
    await h.waitFor(() => h.events.some((e) => e.type === 'account_auth_done' && e.accountId === work.id), 'work sign-in finished');
    expect(h.events.find((e) => e.type === 'account_auth_done' && e.accountId === work.id)).toMatchObject({ kind: 'sign_in', ok: false });

    // Cancel ends the other sign-in cleanly.
    await h.cmd({ type: 'cancel_account_auth', accountId: gem.id });
    expect(auths.get(gem.id)!.wasCancelled()).toBe(true);
    expect(h.events.find((e) => e.type === 'account_auth_done' && e.accountId === gem.id)).toMatchObject({ kind: 'sign_in', ok: false, message: 'Sign-in cancelled.' });

    // Timeout cancels a lingering sign-in.
    await h.cmd({ type: 'sign_in_account', accountId: gem.id });
    await h.waitFor(
      () => h.events.filter((e) => e.type === 'account_auth_done' && e.accountId === gem.id).length === 2,
      'timed out sign-in',
    );
    expect(h.events.filter((e) => e.type === 'account_auth_done' && e.accountId === gem.id).at(-1)).toMatchObject({
      ok: false,
      message: 'Sign-in timed out after 5 minutes.',
    });

    // Shutdown cancels any active sign-in so no OAuth listener lingers.
    await h.cmd({ type: 'sign_in_account', accountId: work.id });
    const lingering = auths.get(work.id)!;
    await h.engine.shutdown();
    expect(lingering.wasCancelled()).toBe(true);

    // One-time URL and PTY output NEVER appear in logs.
    expect(logs.join('\n')).not.toContain('TOP_SECRET_ONE_TIME');
    expect(logs.join('\n')).not.toContain('oauth.example');
  });

  it('signs out only after stopping running chats, blocks chat starts during sign-out, and clears cached limits', async () => {
    h = await startHarness();
    const { projectId } = await h.setup({ Worker: 'Claude Work' });
    const work = h.account('Claude Work');
    // Seed cached limits.
    h.proc('Worker').emit({ type: 'limits', fiveHour: { usedPct: 50, resetsAt: null }, weekly: null });
    expect(h.engine.snapshot().limits.some((l) => l.accountId === work.id)).toBe(true);

    // Refuses when chats are running without stopRunning.
    await expect(h.cmd({ type: 'sign_out_account', accountId: work.id, stopRunning: false })).rejects.toThrow('while chats are running: Worker');

    // Hold signOut in flight so we can verify chats cannot start meanwhile.
    const hold = gate();
    h.claude.onSignOut = async () => {
      await hold.promise;
      h.claude.probeAs['Claude Work'] = { signedIn: false, email: null, plan: null, models: [] };
    };
    const signingOut = h.cmd<Account>({ type: 'sign_out_account', accountId: work.id, stopRunning: true });
    await h.waitFor(() => h.account('Claude Work').auth?.kind === 'signing_out', 'signing_out state');
    await expect(
      h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Sneaky', accountId: work.id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null }),
    ).rejects.toThrow('while it is signing out');

    hold.open();
    const out = await signingOut;
    expect(out.signedIn).toBe(false);
    expect(h.chat('Worker').state).toBe('stopped');
    expect(h.engine.snapshot().limits.some((l) => l.accountId === work.id)).toBe(false);
    expect(h.events).toContainEqual({ type: 'account_auth_done', accountId: work.id, kind: 'sign_out', ok: true, message: 'Signed out of Claude Work.' });
  });

  it('re-probes on mid-turn auth expiry, notifies the user, and lets chats resume cleanly after signing back in', async () => {
    h = await startHarness();
    await h.setup({ Alice: 'Claude Work', Bob: 'Claude Work' });
    const work = h.account('Claude Work');

    // Give Alice a real turn first so it has a sessionId.
    await h.cmd({ type: 'send', chatId: h.chat('Alice').id, text: 'hello' });
    await h.waitFor(() => h.chat('Alice').state === 'finished_unread', 'first turn done');
    const savedSession = h.chat('Alice').sessionId;
    expect(savedSession).toBeTruthy();
    const bobProcBefore = h.proc('Bob');

    // Simulate OAuth token expiring mid-turn on Alice.
    h.claude.probeAs['Claude Work'] = { signedIn: false, email: null, plan: null, models: [] };
    const turnGate = gate();
    h.scripts.set('Alice', async () => {
      await turnGate.promise;
      return 'never';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Alice').id, text: 'second' });
    await h.waitFor(() => h.chat('Alice').state === 'working', 'second turn started');
    h.proc('Alice').breakOff({ type: 'item', item: { type: 'error', text: 'API Error 401: OAuth token has expired. Please run /login.' } });

    await h.waitFor(() => h.account('Claude Work').signedIn === false, 'probed signed out');
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: 'notify',
        body: "Claude Work's sign-in expired. Open Settings and press Sign in; your chats can continue once you are signed in.",
      }),
    );
    expect(h.chat('Alice').sessionId).toBe(savedSession);

    // Sign back in via Setup: stale idle process on Bob is dropped, and Alice resumes with its saved session.
    h.claude.onSignIn = async () => {
      const f = fakeAuthProcess();
      h.claude.probeAs['Claude Work'] = { signedIn: true, email: 'fresh@example.com', plan: 'max' };
      queueMicrotask(() => f.finish(0));
      return f.proc;
    };
    await h.cmd({ type: 'sign_in_account', accountId: work.id });
    await h.waitFor(() => h.events.some((e) => e.type === 'account_auth_done' && e.accountId === work.id && e.ok), 'signed back in');
    expect(bobProcBefore.stopCalls).toBe(1); // stale idle CLI ended so next turn uses fresh credentials

    h.scripts.set('Alice', () => 'back online');
    await h.cmd({ type: 'send', chatId: h.chat('Alice').id, text: 'continue' });
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Alice' && t.result === 'back online'), 'Alice resumed');
    expect(h.chat('Alice').sessionId).toBe(savedSession);
  });

  it('drops stale probes after sign-out, allows Cancel during post-sign-in probe, serializes same-tick sign-in, blocks case-duplicate folders, and cleans up partial folder creation', async () => {
    // Fault 7: partial folder creation cleans up what it created so retry succeeds with all links.
    const tmpHome = fakeHome();
    writeFileSync(path.join(tmpHome, '.claude', 'settings.json'), '{}');
    writeFileSync(path.join(tmpHome, '.claude', 'CLAUDE.md'), '# hi');
    const partialDir = path.join(tmpHome, '.claude-partial');
    let links = 0;
    expect(() =>
      createClaudeAccountFolder(partialDir, tmpHome, true, {
        symlink: () => {
          if (++links === 2) throw new Error('boom link');
          return symlinkSync(path.join(tmpHome, '.claude', 'settings.json'), path.join(partialDir, 'settings.json'));
        },
      }),
    ).toThrow('boom link');
    expect(existsSync(partialDir)).toBe(false);
    const created = createClaudeAccountFolder(partialDir, tmpHome, true);
    expect(created.created).toBe(true);
    expect(lstatSync(path.join(partialDir, 'CLAUDE.md')).isSymbolicLink()).toBe(true);

    // Fault 5: case-only duplicate folder on macOS is refused, and reusing an existing folder stores its real on-disk path.
    const caseDir = path.join(tmpHome, '.claude-Work');
    mkdirSync(caseDir);
    writeFileSync(path.join(caseDir, 'settings.json'), '{}');
    h = await startHarness({
      home: tmpHome,
      accounts: [
        { name: 'Claude', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Work', provider: 'claude', configDir: caseDir, look: { color: 'purple', icon: 'circle' } },
      ],
    });
    await expect(h.cmd({ type: 'add_account', provider: 'claude', name: 'Work', shareSettings: false, signIn: false })).rejects.toThrow('already uses');

    // Fault 6: two sign_in_account commands in one tick only start one CLI; the second is refused.
    const slowStart = gate();
    let signInCalls = 0;
    let firstAuth: ReturnType<typeof fakeAuthProcess> | null = null;
    h.claude.onSignIn = async () => {
      signInCalls++;
      await slowStart.promise;
      firstAuth = fakeAuthProcess();
      return firstAuth.proc;
    };
    const claudeAcc = h.account('Claude');
    const p1 = h.cmd({ type: 'sign_in_account', accountId: claudeAcc.id });
    const p2 = h.cmd({ type: 'sign_in_account', accountId: claudeAcc.id });
    await expect(p2).rejects.toThrow('already signing in');
    slowStart.open();
    await p1;
    expect(signInCalls).toBe(1);

    // Fault 4b: while the post-sign-in probe is running, Cancel still cancels and clears account.auth.
    const probeHold = gate();
    h.claude.probeGate = probeHold.promise;
    firstAuth!.finish(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.account('Claude').auth?.kind).toBe('signing_in');
    await h.cmd({ type: 'cancel_account_auth', accountId: claudeAcc.id });
    expect(h.account('Claude').auth).toBeNull();
    probeHold.open();
    h.claude.probeGate = null;

    // Fault 3: a Rescan probe started before sign-out cannot overwrite sign-out's result when it finishes later.
    const oldProbeGate = gate();
    h.claude.probeGate = oldProbeGate.promise;
    h.claude.probeAs['Claude'] = { signedIn: true, email: 'stale@example.com', plan: 'max' };
    const staleRescan = h.cmd({ type: 'rescan_accounts' });
    await new Promise((r) => setTimeout(r, 20));
    h.claude.probeGate = null; // sign-out's own probe does not block on the old gate
    h.claude.onSignOut = async () => {
      h.claude.probeAs['Claude'] = { signedIn: false, email: null, plan: null, models: [] };
    };
    await h.cmd({ type: 'sign_out_account', accountId: claudeAcc.id, stopRunning: true });
    expect(h.account('Claude').signedIn).toBe(false);
    oldProbeGate.open();
    await staleRescan;
    expect(h.account('Claude').signedIn).toBe(false);
    expect(h.account('Claude').email).toBeNull();
  });

  it('keeps staged forks working when source account is removed before the first turn', async () => {
    const home = fakeHome();
    mkdirSync(path.join(home, '.claude-extra'));
    writeFileSync(path.join(home, '.claude-extra', 'settings.json'), '{}');
    h = await startHarness({
      home,
      accounts: [
        { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
        { name: 'Claude Personal', provider: 'claude', configDir: path.join(home, '.claude-personal'), look: { color: 'orange', icon: 'person' } },
        { name: 'Claude Extra', provider: 'claude', configDir: path.join(home, '.claude-extra'), look: { color: 'purple', icon: 'circle' } },
      ],
    });
    await h.setup({ Chat1: 'Claude Work' });
    // Give Chat1 one turn on Claude Work and write its .jsonl transcript on disk as real Claude does.
    await h.cmd({ type: 'send', chatId: h.chat('Chat1').id, text: 'hello' });
    await h.waitFor(() => h.chat('Chat1').state === 'finished_unread', 'turn 1');
    const work = h.account('Claude Work');
    const personal = h.account('Claude Personal');
    const extra = h.account('Claude Extra');
    const srcDir = path.join(claudeConfigRoot(work, home), 'projects', encodeClaudeFolder(h.chat('Chat1').cwd));
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(path.join(srcDir, `${h.chat('Chat1').sessionId!}.jsonl`), '{"type":"user","message":{"role":"user","content":"hello"}}\n');

    // Move Chat1 to Claude Personal (stages a fork, no turn on Personal yet), then remove the source account Claude Work.
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Chat1').id, accountId: personal.id });
    expect(h.chat('Chat1').moved?.mode).toBe('fork');
    await h.cmd({ type: 'remove_account', accountId: work.id });

    // Move Chat1 again to Claude Extra before any turn ran on Personal: must still fork from Work's untouched folder on disk!
    await h.cmd({ type: 'move_chat_account', chatId: h.chat('Chat1').id, accountId: extra.id });
    expect(h.chat('Chat1').moved?.mode).toBe('fork');
    expect(h.chat('Chat1').accountId).toBe(extra.id);
  });

  it('retries the next handover account when a picked target starts signing out during the move', async () => {
    h = await startHarness();
    await h.setup({ Bot: 'Claude Work' });
    const work = h.account('Claude Work');
    const personal = h.account('Claude Personal');
    const gem = h.account('Gemini');
    await h.cmd({
      type: 'set_rules',
      rules: {
        scope: { level: 'app' },
        allowedAccounts: null,
        allowedProviders: null,
        defaults: { accountId: work.id, model: null, effort: null },
        mayPublish: null,
        maxChatAgeMinutes: null,
        handover: { mode: 'order', accounts: [personal.id, gem.id] },
        text: '',
      },
    });

    // Hold Personal's stop/sign-out while Bot hits limit on Work and moveChatAccount awaits Work's exit.
    const stopGate = gate();
    const origStop = h.proc('Bot').stop.bind(h.proc('Bot'));
    h.proc('Bot').stop = async () => {
      // Trigger sign-out on Personal right after handover picked Personal and began stopping Work's CLI!
      const holdSignOut = gate();
      h.claude.onSignOut = async () => {
        await holdSignOut.promise;
        h.claude.probeAs['Claude Personal'] = { signedIn: false, email: null, plan: null, models: [] };
      };
      void h.cmd({ type: 'sign_out_account', accountId: personal.id, stopRunning: true }).catch(() => {});
      await h.waitFor(() => h.account('Claude Personal').auth?.kind === 'signing_out', 'Personal signing out');
      stopGate.open();
      await origStop();
      holdSignOut.open();
    };

    h.claude.silent = true;
    h.scripts.set('Bot', (_p, ctx) => {
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    h.gemini.silent = false;
    h.scripts.set('Bot', (p, ctx) => {
      if (ctx.cwd && h.chat('Bot').accountId === work.id) {
        ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
        return '';
      }
      return `answered on gemini: ${p}`;
    });
    await h.cmd({ type: 'send', chatId: h.chat('Bot').id, text: 'do work' });
    await h.waitFor(
      () => h.turns.some((t) => t.chat === 'Bot' && t.result?.startsWith('answered on gemini:') && t.result.includes('do work')),
      'Bot moved to Gemini after Personal started signing out',
    );
    expect(h.chat('Bot').accountId).toBe(gem.id);
  });

  it('aborts and awaits /usage before sign-out starts, drops stale readings, and clears limits on remove', async () => {
    h = await startHarness();
    const work = h.account('Claude Work');
    let usageAborted = false;
    let usageExited = false;
    const usageStarted = gate();
    const usageFinish = gate();
    h.claude.readLimits = async (_acc, opts) => {
      usageStarted.open();
      await new Promise<void>((resolve) => {
        opts?.signal?.addEventListener('abort', () => {
          usageAborted = true;
          // Simulate brief CLI cleanup before exit.
          setTimeout(() => {
            usageExited = true;
            resolve();
          }, 30);
        });
        void usageFinish.promise.then(resolve);
      });
      return { fiveHour: { usedPct: 25, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 10, resetsAt: '2099-01-07T00:00:00Z' } };
    };

    let exitedBeforeSignOut = false;
    h.claude.onSignOut = async () => {
      exitedBeforeSignOut = usageExited;
      h.claude.probeAs['Claude Work'] = { signedIn: false, email: null, plan: null, models: [] };
    };

    // Trigger /usage via rescan, wait until it is in flight, then sign out.
    void h.cmd({ type: 'rescan_accounts' });
    await usageStarted.promise;
    await h.cmd({ type: 'sign_out_account', accountId: work.id, stopRunning: true });
    expect(usageAborted).toBe(true);
    expect(exitedBeforeSignOut).toBe(true);
    expect(h.engine.snapshot().limits.some((l) => l.accountId === work.id)).toBe(false);
  });

  it('reads limits after sign-in and wakes chats stuck at "no allowed account has limit left"', async () => {
    h = await startHarness();
    const work = h.account('Claude Work');
    const personal = h.account('Claude Personal');
    // Personal starts signed out; handover allows [Work, Personal].
    h.claude.probeAs['Claude Personal'] = { signedIn: false, email: null, plan: null, models: [] };
    await h.cmd({ type: 'rescan_accounts' });
    await h.setup({ Stuck: 'Claude Work' });
    await h.cmd({
      type: 'set_rules',
      rules: {
        scope: { level: 'app' },
        allowedAccounts: null,
        allowedProviders: null,
        defaults: { accountId: work.id, model: null, effort: null },
        mayPublish: null,
        maxChatAgeMinutes: null,
        handover: { mode: 'order', accounts: [personal.id] },
        text: '',
      },
    });

    // Work hits its limit while Personal is signed out -> Stuck stands at "No allowed account has limit left".
    h.claude.silent = true;
    h.scripts.set('Stuck', (_p, ctx) => {
      if (h.chat('Stuck').accountId !== work.id) return 'went on';
      ctx.emit({ type: 'account_limit', resetsAt: '2099-01-01T00:00:00Z' });
      return '';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Stuck').id, text: 'blocked' });
    await h.waitFor(() => h.chat('Stuck').state === 'account_limit', 'Stuck at limit');
    expect(h.chat('Stuck').accountId).toBe(work.id);

    // Now sign in to Personal: its limits are read and Stuck automatically moves off Work onto Personal and goes on without needing a new message.
    let readPersonalLimits = 0;
    h.claude.readLimits = async (acc) => {
      if (acc.id === personal.id) readPersonalLimits++;
      return { fiveHour: { usedPct: 5, resetsAt: '2099-01-01T00:00:00Z' }, weekly: { usedPct: 10, resetsAt: '2099-01-07T00:00:00Z' } };
    };
    h.claude.onSignIn = async () => {
      const f = fakeAuthProcess();
      h.claude.probeAs['Claude Personal'] = { signedIn: true, email: 'personal@example.com', plan: 'max' };
      queueMicrotask(() => f.finish(0));
      return f.proc;
    };
    await h.cmd({ type: 'sign_in_account', accountId: personal.id });
    await h.waitFor(() => h.chat('Stuck').accountId === personal.id, 'Stuck moved to Personal after sign-in');
    expect(readPersonalLimits).toBeGreaterThanOrEqual(1);
    await h.waitFor(() => h.turns.some((t) => t.chat === 'Stuck' && t.result === 'went on'), 'Stuck goes on');
    expect(h.turns.map((t) => t.prompt)).toEqual(['blocked', expect.stringMatching(/blocked$/)]);
  });

  it('preserves removed accounts in saved handover rules so Add back restores them cleanly', async () => {
    h = await startHarness();
    const work = h.account('Claude Work');
    const personal = h.account('Claude Personal');
    const gem = h.account('Gemini');
    await h.cmd({
      type: 'set_rules',
      rules: {
        scope: { level: 'app' },
        allowedAccounts: [work.id, personal.id, gem.id],
        allowedProviders: null,
        defaults: { accountId: work.id, model: null, effort: null },
        mayPublish: null,
        maxChatAgeMinutes: null,
        handover: { mode: 'order', accounts: [work.id, personal.id, gem.id] },
        text: 'v1',
      },
    });

    // Remove Personal, then simulate the window saving Rules (which strips removed accounts from handover.accounts).
    await h.cmd({ type: 'remove_account', accountId: personal.id });
    const saved = await h.cmd<{ handover: { accounts: string[] } | null }>({
      type: 'set_rules',
      rules: {
        scope: { level: 'app' },
        allowedAccounts: [work.id, personal.id, gem.id],
        allowedProviders: null,
        defaults: { accountId: work.id, model: null, effort: null },
        mayPublish: null,
        maxChatAgeMinutes: null,
        handover: { mode: 'order', accounts: [work.id, gem.id] },
        text: 'v2',
      },
    });
    expect(saved.handover?.accounts).toEqual([work.id, personal.id, gem.id]);

    // Add Personal back: handover picks Personal again in its original slot.
    await h.cmd({ type: 'restore_account', accountId: personal.id });
    const rulesNow = h.engine.snapshot().rules.find((r) => r.scope.level === 'app')!;
    expect(rulesNow.handover?.accounts).toEqual([work.id, personal.id, gem.id]);
    expect(rulesNow.allowedAccounts).toEqual([work.id, personal.id, gem.id]);
  });

  it('refuses completing an import if its account is removed mid-import, and keeps imported chats linked after remove + Add back', async () => {
    const home = fakeHome();
    h = await startHarness({ home });
    const { projectId } = await h.setup({});
    const work = h.account('Claude Work');
    const sid = 'ext-session-1234';
    h.claude.existing.push({
      accountId: work.id,
      sessionId: sid,
      cwd: h.repo,
      title: 'Outside chat',
      model: 'sonnet',
      lastUsedAt: '2026-12-20T10:00:00Z',
      openElsewhere: false,
    });

    // Mid-import race: account is removed while readTranscript is awaiting -> import must fail, not attach a chat to a removed account.
    const hold = gate();
    const reading = gate();
    h.claude.onReadTranscript = async () => {
      reading.open();
      await hold.promise;
      return { entries: [], userPrompts: [], model: 'sonnet', truncated: false };
    };
    const importing = h.cmd({ type: 'continue_chat', accountId: work.id, sessionId: sid, projectId, taskId: null });
    await reading.promise;
    await h.cmd({ type: 'remove_account', accountId: work.id });
    hold.open();
    await expect(importing).rejects.toThrow(`No account ${work.id}`);
    expect(h.engine.snapshot().chats).toEqual([]);

    // Restore account, import chat, remove chat + account, Add back -> same account id still links the removed imported chat.
    h.claude.onReadTranscript = undefined;
    await h.cmd({ type: 'restore_account', accountId: work.id });
    const imported = await h.cmd<{ id: string; accountId: string; sessionId: string | null }>({
      type: 'continue_chat',
      accountId: work.id,
      sessionId: sid,
      projectId,
      taskId: null,
    });
    expect(imported.accountId).toBe(work.id);
    await h.cmd({ type: 'remove_chat', chatId: imported.id });
    await h.cmd({ type: 'remove_account', accountId: work.id });
    await h.cmd({ type: 'restore_account', accountId: work.id });
    const listed = await h.cmd<{ sessionId: string; removedChat?: string | null }[]>({ type: 'list_existing_chats', accountId: work.id });
    expect(listed.find((e) => e.sessionId === sid)?.removedChat).toBeTruthy();
  });

  it('adds, discovers, removes and restores Gemini accounts safely, rolls back partial creation, and rejects ~/.gemini configDir', async () => {
    const home = fakeHome();
    mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    mkdirSync(path.join(home, '.gemini', 'config', 'hooks'), { recursive: true });
    mkdirSync(path.join(home, '.gemini', 'config', 'plugins'), { recursive: true });
    writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm *)'] }, trustedWorkspaces: ['/repo'] }));
    writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'), 'DO_NOT_COPY');
    writeFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify({ PreToolUse: [{ hooks: [{ type: 'command', command: 'echo ok' }] }] }));
    writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { tool: { command: 'node', args: ['a.js'] } } }));
    writeFileSync(path.join(home, '.gemini', 'config', 'AGENTS.md'), '# rules\n');

    // Auto-discovery picks up ~/.gemini-existing (has .gemini/antigravity-cli) and ignores unrelated ~/.gemini-notes.
    mkdirSync(path.join(home, '.gemini-existing', '.gemini', 'antigravity-cli'), { recursive: true });
    writeFileSync(path.join(home, '.gemini-existing', '.gemini', 'antigravity-cli', 'settings.json'), '{"own":true}');
    mkdirSync(path.join(home, '.gemini-notes'));
    writeFileSync(path.join(home, '.gemini-notes', 'notes.txt'), 'keep');
    writeFileSync(path.join(home, '.gemini-file'), 'keep');

    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'orchestrator-gem-'));
    // Rejects configDir pointing to ~/.gemini in accounts.json.
    writeFileSync(path.join(dataDir, 'accounts.json'), JSON.stringify([{ name: 'Bad', provider: 'gemini', configDir: '~/.gemini' }]));
    expect(() => loadAccountEntries(dataDir, home, '')).toThrow(/configDir to ~\/\.gemini/);

    // Auto-discovers ~/.gemini-existing beside default Gemini.
    writeFileSync(path.join(dataDir, 'accounts.json'), '[]');
    const discovered = loadAccountEntries(dataDir, home, '');
    expect(discovered.filter((a) => a.provider === 'gemini').map((a) => [a.name, a.configDir])).toEqual([
      ['Gemini', null],
      ['Gemini Existing', path.join(home, '.gemini-existing')],
    ]);

    // Rollback on partial creation: cleans up created directory so retry succeeds.
    const partialDir = path.join(home, '.gemini-partial');
    expect(() =>
      createGeminiAccountFolder(partialDir, home, true, {
        symlink: () => {
          throw new Error('boom link');
        },
      }),
    ).toThrow('boom link');
    expect(existsSync(partialDir)).toBe(false);

    h = await startHarness({
      home,
      accounts: [{ name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } }],
      rescanAccounts: (hidden) => loadAccountEntries(h.dataDir, home, '', hidden),
    });

    // Refuses non-Gemini folder and regular file without modifying them.
    await expect(h.cmd({ type: 'add_account', provider: 'gemini', name: 'Notes', shareSettings: true, signIn: false })).rejects.toThrow('not a Gemini config folder');
    expect(readFileSync(path.join(home, '.gemini-notes', 'notes.txt'), 'utf8')).toBe('keep');
    await expect(h.cmd({ type: 'add_account', provider: 'gemini', name: 'File', shareSettings: true, signIn: false })).rejects.toThrow('not a folder');
    expect(readFileSync(path.join(home, '.gemini-file'), 'utf8')).toBe('keep');

    // Adds a brand-new Gemini account with distinct look, managed files (0600), protections in settings.json (never trustedWorkspaces or token), linked dirs.
    const added = await h.cmd<Account>({ type: 'add_account', provider: 'gemini', name: 'Gemini Personal', shareSettings: true, signIn: false });
    const dir = path.join(home, '.gemini-personal');
    expect(added.configDir).toBe(dir);
    expect(added.look).toEqual({ color: 'teal', icon: 'diamond' });
    const secSettings = JSON.parse(readFileSync(path.join(dir, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
    expect(lstatSync(path.join(dir, '.gemini', 'antigravity-cli', 'settings.json')).isSymbolicLink()).toBe(false);
    expect(secSettings.permissions.deny).toEqual(['Bash(rm *)']);
    expect(secSettings.trustedWorkspaces).toBeUndefined();
    expect(existsSync(path.join(dir, '.zshenv'))).toBe(true);
    expect(existsSync(path.join(dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified'))).toBe(false);
    expect(lstatSync(path.join(dir, '.gemini', 'config', 'hooks')).isSymbolicLink()).toBe(true);
    expect(lstatSync(path.join(dir, '.gemini', 'config', 'plugins')).isSymbolicLink()).toBe(true);
    expect(lstatSync(path.join(dir, '.gemini', 'config', 'mcp_config.json')).isSymbolicLink()).toBe(false);
    expect(JSON.parse(readFileSync(path.join(dir, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.tool.env.HOME).toBe(home);
    expect(readFileSync(path.join(dir, '.gemini', 'config', 'AGENTS.md'), 'utf8')).toBe('# rules\n');

    // Unknown command to the engine is refused with its name (never ok: true / null).
    await expect(h.engine.handleCommand({ id: 'bad-1', type: 'send_message' } as never)).rejects.toThrow('Unknown command "send_message".');

    // Reuses existing valid ~/.gemini-existing without touching owner files, and records shareSettings in the manifest.
    const reused = await h.cmd<Account>({ type: 'add_account', provider: 'gemini', name: 'Existing', shareSettings: false, signIn: false });
    expect(reused.configDir).toBe(realpathSync.native(path.join(home, '.gemini-existing')));
    expect(readFileSync(path.join(home, '.gemini-existing', '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')).toBe('{"own":true}');
    expect(existsSync(path.join(home, '.gemini-existing', '.gemini', 'config', 'AGENTS.md'))).toBe(false);
    expect(JSON.parse(readFileSync(path.join(home, '.gemini-existing', '.gemini', 'config', '.orchestrator-managed.json'), 'utf8')).shareSettings).toBe(false);

    // Toggling sharing in Edit (rename_account) turns sharing ON and back OFF, cleaning up managed files & links.
    const toggledOn = await h.cmd<Account>({ type: 'rename_account', accountId: reused.id, name: 'Existing', look: reused.look, shareSettings: true });
    expect(toggledOn.shareSettings).toBe(true);
    expect(existsSync(path.join(home, '.gemini-existing', '.gemini', 'config', 'AGENTS.md'))).toBe(true);
    const toggledOff = await h.cmd<Account>({ type: 'rename_account', accountId: reused.id, name: 'Existing', look: reused.look, shareSettings: false });
    expect(toggledOff.shareSettings).toBe(false);
    expect(existsSync(path.join(home, '.gemini-existing', '.gemini', 'config', 'AGENTS.md'))).toBe(false);

    // Duplicate folder is refused; remove hides without deleting; re-adding restores original id and configDir.
    await expect(h.cmd({ type: 'add_account', provider: 'gemini', name: 'Gemini Existing', shareSettings: false, signIn: false })).rejects.toThrow('already uses');
    await h.cmd({ type: 'remove_account', accountId: added.id });
    expect(existsSync(dir)).toBe(true);
    const back = await h.cmd<Account>({ type: 'add_account', provider: 'gemini', name: 'Gemini Personal', shareSettings: false, signIn: false });
    expect(back.id).toBe(added.id);
    expect(back.configDir).toBe(dir);
  });

  it('emits ephemeral auth_url without logging it, warns on duplicate Google email after sign-in, and re-probes siblings on sign-out', async () => {
    const logs: string[] = [];
    const home = fakeHome();
    const secondDir = path.join(home, '.gemini-two');
    mkdirSync(path.join(secondDir, '.gemini', 'antigravity-cli'), { recursive: true });
    h = await startHarness({
      home,
      log: (l) => logs.push(l),
      accounts: [
        { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
        { name: 'Gemini 2', provider: 'gemini', configDir: secondDir, look: { color: 'teal', icon: 'diamond' } },
      ],
    });
    h.gemini.probeAs['Gemini'] = { signedIn: true, email: 'same@example.com' };
    h.gemini.probeAs['Gemini 2'] = { signedIn: false, email: null, plan: null, models: [] };
    await h.cmd({ type: 'rescan_accounts' });

    const gem2 = h.account('Gemini 2');
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?prompt=consent&state=EPHEMERAL_SECRET_TOKEN';
    let fakeProc: ReturnType<typeof fakeAuthProcess> | null = null;
    h.gemini.onSignIn = async () => {
      fakeProc = fakeAuthProcess(`Opening browser...\r\n${authUrl}\r\n`);
      return fakeProc.proc;
    };

    await h.cmd({ type: 'sign_in_account', accountId: gem2.id });
    await h.waitFor(() => h.events.some((e) => e.type === 'auth_url' && e.accountId === gem2.id), 'auth_url emitted');
    expect(h.events.find((e) => e.type === 'auth_url' && e.accountId === gem2.id)).toEqual({
      type: 'auth_url',
      accountId: gem2.id,
      url: 'https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account%20consent&state=EPHEMERAL_SECRET_TOKEN',
    });
    expect(logs.join('\n')).not.toContain('EPHEMERAL_SECRET_TOKEN');
    expect(logs.join('\n')).not.toContain('accounts.google.com');

    // Finish sign-in with the SAME Google email as Gemini: app warns plainly and never calls signOut automatically.
    h.gemini.probeAs['Gemini 2'] = { signedIn: true, email: 'same@example.com' };
    fakeProc!.finish(0);
    await h.waitFor(() => h.events.some((e) => e.type === 'account_auth_done' && e.accountId === gem2.id), 'sign-in done');
    const done = h.events.find((e) => e.type === 'account_auth_done' && e.accountId === gem2.id);
    expect(done).toMatchObject({ kind: 'sign_in', ok: true });
    expect(done && done.type === 'account_auth_done' ? done.message : '').toContain('same Google account as Gemini');
    expect(h.gemini.signOutCalls).toEqual([]);

    // Sign out Gemini 2 while Gemini shares the same email: Google revokes both, and engine re-probes Gemini automatically.
    h.gemini.onSignOut = async () => {
      h.gemini.probeAs['Gemini 2'] = { signedIn: false, email: null, plan: null, models: [] };
      h.gemini.probeAs['Gemini'] = { signedIn: false, email: null, plan: null, models: [] };
    };
    await h.cmd({ type: 'sign_out_account', accountId: gem2.id, stopRunning: true });
    expect(h.account('Gemini 2').signedIn).toBe(false);
    expect(h.account('Gemini').signedIn).toBe(false);
  });
});

describe('restart', () => {
  it('lists every chat without starting a process, and continues a chat with its session on its first message', async () => {
    h = await startHarness();
    await h.setup({ A: 'Claude Work', B: 'Gemini' });
    h.claude.turnUsage = { sessionCostUsd: 0.3 };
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
    expect(h.claude.started[0]!.options.sessionCostUsd).toBe(0.3); // its first turn costs only what it adds
    expect(a.sessionId).not.toBeNull();
    expect(h.gemini.started).toHaveLength(0);
  });

  it('after a restart a delivered tell stays done, queued messages go in front of their chat\'s next turn, and only a cut ask is lost', async () => {
    h = await startHarness();
    await h.setup({ Asker: 'Claude Work', Busy: 'Claude Personal', Teller: 'Claude Work', Slow: 'Gemini' });
    const hold = gate();
    h.scripts.set('Busy', async (p) => {
      if (p === 'long job') await hold.promise;
      return `busy did: ${p.split('\n').at(-1)}`;
    });
    h.scripts.set('Slow', async () => {
      await hold.promise;
      return 'slow done';
    });
    h.scripts.set('Asker', async (p, ctx) => (p === 'go' ? (await ctx.call('ask', { chat: 'Busy', message: 'status?' })).text : `asker read: ${p}`));
    h.scripts.set('Teller', async (p, ctx) => {
      if (p !== 'go') return 'ok';
      await ctx.call('tell', { chat: 'Asker', message: 'fyi, done earlier' }); // delivered: Asker is free
      await ctx.call('tell', { chat: 'Busy', message: 'ready when you are' }); // queued: Busy waits for the user in its long job
      await ctx.call('ask', { chat: 'Slow', message: 'cut me' }).catch(() => null); // delivered, then cut by the quit
      return 'told';
    });
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'long job' });
    await h.holdForUser('Busy');
    await h.cmd({ type: 'send', chatId: h.chat('Teller').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'ask' && m.text === 'cut me'), 'Teller asked Slow');
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && t.result), 'Asker took the tell');
    await h.cmd({ type: 'send', chatId: h.chat('Asker').id, text: 'go' });
    await h.waitFor(() => h.engine.snapshot().messages.find((m) => m.kind === 'ask' && m.text === 'status?'), 'ask queued');
    const dataDir = h.dataDir;
    await h.close(true);

    h = await startHarness({ dataDir });
    const status = (text: string) => h.engine.snapshot().messages.find((m) => m.text === text)!.status;
    expect([status('fyi, done earlier'), status('ready when you are'), status('status?'), status('cut me')]).toEqual(['answered', 'queued', 'queued', 'failed']); // Asker's turn replied to the first tell
    const notes = h.engine.snapshot().messages.filter((m) => m.kind === 'note');
    const noteTo = (name: string) => notes.filter((n) => n.to === h.chat(name).id).map((n) => n.text);
    expect(notes).toHaveLength(2);
    expect(noteTo('Asker')[0]).toMatch(/^Your ask to "Busy" still waits/);
    expect(noteTo('Teller')[0]).toMatch(/^Your ask to "Slow" was lost when the app closed/);
    expect(h.claude.started.length + h.gemini.started.length).toBe(0);

    // Busy runs again when the user writes: the tell and the ask that waited go in front of their message, in one
    // turn (no stale turn of their own after it); its answer wakes the asker.
    await h.cmd({ type: 'send', chatId: h.chat('Busy').id, text: 'next' });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Busy' && t.result), 'Busy took the ask');
    await new Promise((r) => setTimeout(r, 50));
    const busy = h.turns.filter((t) => t.chat === 'Busy');
    expect(busy).toHaveLength(1);
    expect(busy[0]!.prompt).toMatch(/ready when you are[^]*status\?[^]*\n\nnext$/);
    expect(status('ready when you are')).toBe('answered'); // with the reply of that turn
    const woken = await h.waitFor(() => h.turns.find((t) => t.chat === 'Asker' && t.prompt.includes('[Answer to your ask')), 'Asker woken');
    expect(woken.prompt).toContain('From chat "Busy"'); // a fresh harness: Busy answers "done: <its prompt>"
    expect(woken.prompt).toContain('status?');
    expect(status('status?')).toBe('answered');
  });
});

// What the engine does when its database cannot be written.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../src/engine/store.js';
import type { Chat } from '../../src/shared/protocol.js';
import { gate, git, startHarness, type Harness, type Script } from './harness.js';

let h: Harness;
const after: (() => void)[] = [];
afterEach(async () => {
  for (const undo of after.splice(0)) undo();
  await h?.close();
  h = undefined as never;
});

const storeOf = (x: Harness): Store => (x.engine as unknown as { store: Store }).store;

// From here on no transaction can be kept: its COMMIT fails, as on a full disk. A key that points nowhere does it.
function commitsFail(x: Harness, tables = ['chats', 'messages', 'transcript', 'settings', 'processes']): () => void {
  const { db } = storeOf(x);
  db.exec(`PRAGMA foreign_keys = ON;
    CREATE TEMP TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY);
    CREATE TEMP TABLE IF NOT EXISTS full (id INTEGER REFERENCES room (id) DEFERRABLE INITIALLY DEFERRED);`);
  for (const t of tables) for (const on of ['INSERT', 'UPDATE', 'DELETE']) db.exec(`CREATE TEMP TRIGGER full_${t}_${on} AFTER ${on} ON main.${t} BEGIN INSERT INTO full VALUES (1); END`);
  const undo = () => {
    for (const t of tables) for (const on of ['INSERT', 'UPDATE', 'DELETE']) db.exec(`DROP TRIGGER IF EXISTS full_${t}_${on}`);
  };
  after.push(undo);
  return undo;
}

// Chats in a turn that ends once the gate opens. Their CLIs have a pid, which the engine keeps.
async function working(names: string[], scripts: Record<string, Script> = {}) {
  h = await startHarness();
  const real = spawn('sleep', ['60']);
  after.push(() => void real.kill());
  h.claude.pid = real.pid!;
  await h.setup(Object.fromEntries(names.map((n) => [n, 'Claude Work'])));
  const answer = gate();
  for (const n of names) {
    h.scripts.set(n, scripts[n] ?? (async (_p, ctx) => {
      if (h.turns.filter((t) => t.chat === n).length > 1) return 'SECOND';
      await answer.promise;
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'I count' } });
      return 'FIRST';
    }));
    await h.cmd({ type: 'send', chatId: h.chat(n).id, text: 'go' });
  }
  await h.waitFor(() => names.every((n) => ['working', 'waiting_for_chat'].includes(h.chat(n).state)) && storeOf(h).listProcesses().length, 'they work');
  return { id: h.chat('A').id, answer };
}

describe('the disk is full', () => {
  // midway: the first writes of the stop still fitted, the end of the turn did not.
  it.each([['at its first write', undefined], ['midway', ['transcript']]])('Stop ends the CLI all the same (full %s), the chat shows it and who asked it hears it, and with room again it starts in one CLI', async (_when, tables) => {
    let got = '';
    const { id } = await working(['A', 'B'], { B: async (_p, ctx) => (got = (await ctx.call('ask', { chat: 'A', message: '1+1?' })).text) });
    await h.waitFor(() => h.chat('B').waitingFor === id, 'B waits for A');
    const first = h.proc('A');
    const room = commitsFail(h, tables);
    await h.cmd({ type: 'stop_chat', chatId: id }).catch(() => {}); // it says that the disk is full
    await h.waitFor(() => first.stopCalls === 1 && !first.used, 'its CLI has ended');
    await h.waitFor(() => got, 'B hears it');
    expect(got).toContain('The user stopped "A"');
    expect(h.events.findLast((e) => e.type === 'chat' && e.chat.id === id)).toMatchObject({ chat: { state: 'stopped' } });
    room();
    await h.cmd({ type: 'send', chatId: id, text: 'again' });
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'it goes on');
    expect(h.claude.processes.filter((p) => p.name === 'A')).toHaveLength(2);
  });

  it('a CLI whose number cannot be kept runs on, and the log says it', async () => {
    const log: string[] = [];
    h = await startHarness({ log: (line) => void log.push(line) });
    const real = spawn('sleep', ['60']);
    after.push(() => void real.kill());
    h.claude.pid = real.pid!;
    await h.setup({ A: 'Claude Work' });
    storeOf(h).putProcess = () => {
      throw new Error('database or disk is full');
    };
    await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go' });
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'its turn ends');
    await h.waitFor(() => log.some((l) => l.includes('keeping the number of a process failed')), 'the log says it'); // nobody catches it there: it would be an unhandled rejection
  });

  // The session file has the turn, as the CLI's own. Read as new, it would look like one from outside the app.
  it.each([
    ['its turn ends, and the app looks at the file while the disk is still full', false, true],
    ['its turn ends, and the next message is the first to ask', false, false],
    ['the user stops it', true, true],
  ])('a turn of the app does not come in a second time from the session file: %s', async (_when, stops, looks) => {
    const over = gate();
    // It says nothing before its end: that is then the first write to fail.
    const { id } = await working(['A'], { A: async (p) => (p === 'go' && (await over.promise), 'FIRST') });
    const file = path.join(h.dataDir, 'session.jsonl');
    const line = (type: string, content: unknown) => JSON.stringify({ type, uuid: type, timestamp: new Date().toISOString(), message: { role: type, content } });
    writeFileSync(file, `${line('user', 'go')}\n${line('assistant', [{ type: 'text', text: 'I count' }])}\n`);
    h.claude.onSessionFile = () => file;
    const first = h.proc('A');
    const room = commitsFail(h);
    if (stops) await h.cmd({ type: 'stop_chat', chatId: id }).catch(() => {}); // it says that the disk is full
    else over.open();
    await h.waitFor(() => h.chat('A').state === (stops ? 'stopped' : 'finished_unread'), 'the turn is over');
    if (stops) await h.waitFor(() => first.stopCalls === 1 && !first.used, 'its CLI has ended');
    if (looks) await (h.engine as unknown as { outside: { look(): Promise<void> } }).outside.look();
    room();
    await h.cmd({ type: 'send', chatId: id, text: 'again' });
    await h.waitFor(() => h.turns.length === 2 && h.chat('A').state === 'finished_unread', 'the next turn');
    const said = h.events.flatMap((e) => (e.type === 'transcript' && e.event.item.type === 'user_text' ? [e.event.item.text] : []));
    expect(said).toEqual(['go', 'again']);
    expect(h.claude.processes).toHaveLength(stops ? 2 : 1); // a CLI that rests is not ended for lines of its own
  });

  it('a quit waits until every CLI has ended', async () => {
    await working(['A', 'B']);
    let ended = false;
    const b = h.proc('B');
    const stop = b.stop.bind(b);
    b.stop = async () => {
      await new Promise((r) => setTimeout(r, 200));
      await stop();
      ended = true;
    };
    commitsFail(h);
    await h.engine.shutdown();
    expect(ended).toBe(true);
  });

  it('the user hears once that nothing is kept, and no line after it has the number of one that the window got', async () => {
    const { id, answer } = await working(['A']);
    const room = commitsFail(h);
    answer.open();
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the turn ended');
    await (h.engine as unknown as { outside: { look(): Promise<void> } }).outside.look(); // from a timer: nobody would catch it
    room();
    await h.cmd({ type: 'send', chatId: id, text: 'still there?' });
    await h.waitFor(() => h.turns.length === 2 && h.chat('A').state === 'finished_unread', 'the next turn');
    const seqs = h.events.flatMap((e) => (e.type === 'transcript' ? [e.event.seq] : []));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(h.events.filter((e) => e.type === 'notify' && e.chatId === '')).toMatchObject([{ title: 'The app cannot save' }]);
  });
});

it('a restart has the projects and chats in the order they came, whatever was written last', async () => {
  h = await startHarness();
  const { projectId } = await h.setup({ A: 'Claude Work', B: 'Claude Work' });
  const repoPath = path.join(h.dataDir, 'git', 'Two');
  mkdirSync(repoPath);
  git(repoPath, 'init', '-b', 'main');
  git(repoPath, 'commit', '--allow-empty', '-m', 'x');
  await h.cmd({ type: 'create_project', name: 'Two', repoPath, baseBranch: 'main' });
  await h.cmd({ type: 'tidy_map', projectId });
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'hi' });
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'A finished');
  const { dataDir } = h;
  await h.close(true);
  h = await startHarness({ dataDir });
  const { projects, chats } = h.engine.snapshot();
  expect([...projects, ...chats].map((x) => x.name)).toEqual(['Demo', 'Two', 'A', 'B']);
});

it('a start prepares no statement again for each chat', async () => {
  h = await startHarness();
  const names = Array.from({ length: 12 }, (_, n) => `C${n}`);
  await h.setup(Object.fromEntries(names.map((n) => [n, 'Claude Work'])));
  const { dataDir } = h;
  const ids = names.map((n) => h.chat(n).id);
  await h.close(true);
  const store = new Store(dataDir);
  const at = new Date().toISOString();
  for (const id of ids) {
    store.appendTranscript(id, at, { type: 'user_text', text: 'hi', from: 'user' });
    store.putMessage({ id: `m-${id}`, from: 'user', to: id, kind: 'user', text: 'hi', replyTo: null, status: 'queued', reason: null, at });
  }
  store.close();
  const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare');
  h = await startHarness({ dataDir });
  const times = new Map<string, number>();
  for (const [sql] of prepared.mock.calls) times.set(sql, (times.get(sql) ?? 0) + 1);
  prepared.mockRestore();
  expect([...times].filter(([, n]) => n >= names.length)).toEqual([]);
});

it('lines whose chat never came are gone after a start, and one that has none deletes nothing', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'orch-ahead-'));
  after.push(() => rmSync(dir, { recursive: true, force: true }));
  let store = new Store(dir);
  const id = await store.linesAhead([{ at: new Date().toISOString(), item: { type: 'note', text: 'from before' } }]);
  store.close();
  const ran = vi.spyOn(DatabaseSync.prototype, 'exec');
  const deletes = () => ran.mock.calls.splice(0).filter(([sql]) => sql.includes('DELETE FROM transcript')).length;
  store = new Store(dir);
  expect([store.lastSeq(id), store.settingsFrom('ahead:'), deletes()]).toEqual([0, [], 1]);
  store.close();
  store = new Store(dir);
  store.close();
  const again = deletes();
  ran.mockRestore();
  expect(again).toBe(0);
});

it('chats with equal slash commands share one list after a start, and one that gets others leaves the rest as they were', async () => {
  h = await startHarness();
  await h.setup({ A: 'Claude Work', B: 'Claude Work', C: 'Claude Work' });
  const list = (...names: string[]) => names.map((name) => ({ name, description: `${name} it`, hint: '' }));
  const says = (name: string, ...names: string[]) => h.proc(name).emit({ type: 'commands', commands: list(...names) });
  says('A', 'compact', 'review');
  says('B', 'compact', 'review');
  says('C', 'compact', 'test');
  const { dataDir } = h;
  await h.close(true);
  h = await startHarness({ dataDir });
  const of = () => ['A', 'B', 'C'].map((n) => h.chat(n).commands);
  expect(of()).toEqual([list('compact', 'review'), list('compact', 'review'), list('compact', 'test')]);
  expect(of()[0]).toBe(of()[1]);
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'hi' });
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'A finished');
  says('A', 'compact');
  expect(of()).toEqual([list('compact'), list('compact', 'review'), list('compact', 'test')]);
});

// B's ask waits in A for the next turn when A's turn ends in a database that takes no write.
describe('the end of a turn that cannot be written', () => {
  // Another program holds the write lock.
  function locked(x: Harness): () => void {
    storeOf(x).db.exec('PRAGMA busy_timeout = 50');
    const other = new DatabaseSync(path.join(x.dataDir, 'orchestrator.db'));
    other.exec('BEGIN IMMEDIATE');
    const free = () => {
      if (other.isOpen) other.close();
    };
    after.push(free);
    return free;
  }
  const turnEnds = () => storeOf(h).lastTranscriptEvents(h.chat('A').id, 50).filter((e) => e.item.type === 'turn_end').length;

  it.each([
    ['another program has it', locked, 1],
    ['the disk is full', commitsFail, 0], // the memory has the end, the disk does not
  ])('%s: with the next write that works the turn is over, once, and what waited gets its own', async (_why, block, kept) => {
    const got: string[] = [];
    const { id, answer } = await working(['A', 'B'], { B: async (_p, ctx) => (got.push((await ctx.call('ask', { chat: 'A', message: '1+1?' })).text), 'thanks') });
    await h.waitFor(() => h.chat('B').waitingFor === id, 'B waits for A');
    const room = block(h);
    answer.open();
    await new Promise((r) => setTimeout(r, 700)); // longer than the wait for the next try
    expect(h.turns.filter((t) => t.chat === 'A')).toHaveLength(1);
    room();
    await h.waitFor(() => h.chat('A').state === 'finished_unread' && h.turns.filter((t) => t.chat === 'A').length === 2, 'the next turn of A');
    await h.waitFor(() => got.length, 'B has its answer');
    expect(got[0]).toContain('SECOND');
    expect(turnEnds()).toBe(kept + 1);
    expect(h.turns.filter((t) => t.chat === 'A')).toHaveLength(2);
  });

  it('what comes when the database is free again and the end still waits goes into no turn that is over: it gets the next one', async () => {
    const asks = gate();
    let got = '';
    const { id, answer } = await working(['A', 'B'], { B: async (_p, ctx) => (await asks.promise, (got = (await ctx.call('ask', { chat: 'A', message: '1+1?' })).text)) });
    const free = locked(h);
    answer.open();
    await h.waitFor(() => (h.engine as unknown as { held: { waits(id: string): boolean } }).held.waits(id), 'the end waits');
    free();
    asks.open();
    await h.cmd({ type: 'send', chatId: id, text: 'and then?' });
    await h.waitFor(() => got && h.chat('A').state === 'finished_unread', 'both have their answer');
    expect(got).toContain('SECOND');
    expect(h.proc('A').sentNow).toEqual([]);
    const turns = h.turns.filter((t) => t.chat === 'A');
    expect(turns.filter((t) => t.prompt.includes('and then?'))).toHaveLength(1);
    expect(turnEnds()).toBe(turns.length);
  });

  it('where a turn ended is still to be saved when another program takes the database: the app does not stand still at every look', async () => {
    const { answer } = await working(['A']);
    commitsFail(h);
    answer.open();
    await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the turn is over');
    locked(h);
    storeOf(h).db.exec('PRAGMA busy_timeout = 2000'); // as in the app: a write stops the whole engine for that long
    const from = performance.now();
    await (h.engine as unknown as { outside: { look(): Promise<void> } }).outside.look();
    expect(performance.now() - from).toBeLessThan(1_000);
  });

  it('a CLI that ends meanwhile has crashed, after the end of its turn', async () => {
    const { answer } = await working(['A']);
    const free = locked(h);
    answer.open();
    await new Promise((r) => setTimeout(r, 200));
    h.proc('A').emit({ type: 'exit', code: 1, error: 'gone' });
    await new Promise((r) => setTimeout(r, 200));
    expect(h.chat('A').state).toBe('working');
    free();
    await h.waitFor(() => h.chat('A').state === 'crashed', 'its end is known');
    expect(turnEnds()).toBe(1);
  });
});

// The user has A's session open in a terminal while the app cannot save where A's own turn ended.
describe('an ask waits for a chat that is open in a terminal, and where its last turn ended is not saved', () => {
  // asked: how often the app heard that the session is open there.
  function terminal() {
    const own = { asked: 0, open: () => {}, close: () => void (h.claude.existing = []) };
    own.open = () => void (h.claude.existing = [{ accountId: h.chat('A').accountId, sessionId: h.chat('A').sessionId!, cwd: h.repo, title: 'A', model: null, lastUsedAt: new Date().toISOString(), openElsewhere: true }]);
    const list = h.claude.listExisting.bind(h.claude);
    h.claude.listExisting = async (account) => {
      const found = await list(account);
      if (found.length) own.asked++;
      return found;
    };
    return own;
  }
  async function asked() {
    const asks = gate();
    const got: string[] = [];
    const { id, answer } = await working(['A', 'B'], { B: async (_p, ctx) => (await asks.promise, got.push((await ctx.call('ask', { chat: 'A', message: '1+1?' })).text), 'thanks') });
    return { id, answer, asks, got, waits: () => h.waitFor(() => h.chat('B').waitingFor === id, 'B waits for A') };
  }

  it.each([
    ['the terminal closes while the disk is still full', false, true],
    ['the terminal closes just after there is room', false, false],
    ['its CLI has ended, and the ask comes just after there is room', true, false],
  ])('%s: B has its answer all the same', async (_when, asleep, closesFirst) => {
    const { id, answer, asks, got, waits } = await asked();
    const { chats } = h.engine as unknown as { chats: Map<string, Chat> };
    const term = terminal();
    let room: () => void;
    if (asleep) {
      room = commitsFail(h);
      answer.open();
      await h.waitFor(() => h.chat('A').state === 'finished_unread', 'the turn of A is over');
      const first = h.proc('A');
      expect(() => (h.engine as unknown as { endIdle(chat: Chat): void }).endIdle(chats.get(id)!)).toThrow(); // that it rests cannot be saved either
      await h.waitFor(() => first.stopCalls === 1 && !first.used, 'its CLI has ended');
      term.open();
      room();
      asks.open();
    } else {
      asks.open();
      await waits();
      term.open();
      room = commitsFail(h);
      answer.open();
    }
    await h.waitFor(() => term.asked, 'the app hears of the terminal');
    if (closesFirst) term.close();
    room();
    term.close();
    await h.waitFor(() => got.length, 'B has its answer');
    expect(got[0]).toContain('SECOND');
    expect(h.turns.filter((t) => t.chat === 'A')).toHaveLength(2);
  });

  it('the app asks now and then until it is saved, then shows the chat as open there and asks no more for it', async () => {
    const { answer, asks, got, waits } = await asked();
    asks.open();
    await waits();
    const term = terminal();
    term.open();
    const { db } = storeOf(h);
    db.exec("CREATE TEMP TRIGGER no_mark BEFORE INSERT ON main.settings WHEN NEW.key LIKE 'follow:%' BEGIN SELECT RAISE(ABORT, 'no'); END"); // this write alone fails: every other works
    answer.open();
    await h.waitFor(() => term.asked, 'the app hears of the terminal');
    await new Promise((r) => setTimeout(r, 1_200));
    expect(term.asked).toBeLessThan(5);
    db.exec('DROP TRIGGER no_mark');
    await h.waitFor(() => h.chat('A').openElsewhere, 'A is shown as open elsewhere');
    expect(got).toEqual([]);
    term.close();
    await h.waitFor(() => got.length, 'B has its answer');
    expect(got[0]).toContain('SECOND');
  });
});

it('a CLI that started on a full disk is kept for the next engine once there is room', async () => {
  h = await startHarness();
  const real = spawn('sleep', ['60']);
  after.push(() => void real.kill());
  h.claude.pid = real.pid!;
  const room = commitsFail(h, ['processes']);
  await h.setup({ A: 'Claude Work' });
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'go' });
  await h.waitFor(() => h.chat('A').state === 'finished_unread', 'A finished');
  await new Promise((r) => setTimeout(r, 300));
  expect(storeOf(h).listProcesses()).toEqual([]);
  room();
  await h.waitFor(() => storeOf(h).listProcesses().some((p) => p.pid === real.pid), 'its process is kept');
});

it.each([
  ['chats', ['B'], '1 chat'],
  ['projects', [], '1 project'],
])('one row in %s that cannot be read is left out and told, and stays', async (table, chats, said) => {
  h = await startHarness();
  await h.setup({ A: 'Claude Work', B: 'Claude Work' });
  const { dataDir } = h;
  await h.close(true);
  const file = path.join(dataDir, 'orchestrator.db');
  const row = `SELECT data FROM ${table} WHERE rowid = 1`;
  let db = new DatabaseSync(file);
  db.exec(`UPDATE ${table} SET data = substr(data, 1, 40) WHERE rowid = 1`);
  const before = db.prepare(row).get();
  const count = (d: DatabaseSync) => ['projects', 'chats', 'transcript', 'messages'].map((t) => d.prepare(`SELECT count(*) AS n FROM ${t}`).get()!.n);
  const rows = count(db);
  db.close();
  h = await startHarness({ dataDir });
  expect(h.chats().map((c) => c.name)).toEqual(chats);
  await h.waitFor(() => h.events.some((e) => e.type === 'notify' && e.body.includes(`without ${said}.`)), 'the user hears it');
  await h.close(true);
  db = new DatabaseSync(file);
  expect(db.prepare(row).get()).toEqual(before);
  expect(count(db)).toEqual(rows);
  db.close();
  h = undefined as never;
});

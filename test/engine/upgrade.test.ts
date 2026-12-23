// An update of the app costs the user nothing, and an older version cannot harm what a newer one wrote.
// stores/schema-9.json is what the app of 22 Dec 2026 (98fd16a) left when it was killed in the middle of a day with the fakes:
// chats of all providers, one moved, removed, stopped, at its limit, found in a terminal; orders on their way, an open
// permission, long results, a task of each kind, places, groups, rules, a hidden and a separate account.
// After a change of the schema that has gone out, add a store of that version.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { unpacked } from '../../src/engine/packed.js';
import { Store } from '../../src/engine/store.js';
import type { TranscriptEvent } from '../../src/shared/protocol.js';
import { WITH_OLLAMA, startHarness, type Harness } from './harness.js';

type Rows = Record<string, Record<string, unknown>>;

let home: string;
let dataDir: string;
let file: string;
let h: Harness | null = null;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-upgrade-')));
  dataDir = path.join(home, 'data');
  file = path.join(dataDir, 'orchestrator.db');
  fs.mkdirSync(dataDir);
  const text = fs.readFileSync(path.join(import.meta.dirname, 'stores/schema-9.json'), 'utf8');
  const old = JSON.parse(text.replaceAll('{{HOME}}', home).replaceAll('{{ENC}}', encodeClaudeFolder(home))) as { schema: number; sql: string[]; rows: Record<string, unknown[][]> };
  const db = new DatabaseSync(file);
  db.exec(`${old.sql.join(';')}; PRAGMA user_version = ${old.schema}; BEGIN`);
  for (const [table, rows] of Object.entries(old.rows)) for (const row of rows) db.prepare(`INSERT INTO ${table} VALUES (${row.map(() => '?').join(', ')})`).run(...(row as string[]));
  db.exec('COMMIT');
  db.close();
});
afterEach(async () => {
  await h?.close();
  h = null;
  fs.rmSync(home, { recursive: true, force: true });
});

const start = async () => {
  const accounts = WITH_OLLAMA.map((a) => (a.name === 'Claude Personal' ? { ...a, configDir: path.join(home, '.claude-personal') } : a));
  return (h = await startHarness({ home, dataDir, accounts }));
};

// All that is stored, by table and key.
const TABLES = { accounts: 'id', projects: 'id', tasks: 'id', chats: 'id', messages: 'id', pairs: "a || ' ' || b", rules: 'scope', transcript: "chat_id || ' ' || seq", limits: 'account_id', settings: 'key', told_rules: 'chat_id', chat_handoff: 'chat_id' };
// What a chat does just now: each start sets it anew.
const NOW = ['state', 'step', 'runs', 'waitingFor', 'unread', 'openRequests', 'limitModel', 'stopping', 'screenWaits', 'openElsewhere', 'closedAt', 'outside'];
function stored(at = file): Record<keyof typeof TABLES, Rows> {
  const db = new DatabaseSync(at, { readOnly: true });
  const table = ([name, key]: [string, string]) => {
    const rows = db.prepare(`SELECT ${key} AS its_key, * FROM ${name}`).all() as Record<string, unknown>[];
    return [
      name,
      Object.fromEntries(
        rows.map(({ its_key, ...row }) => {
          if (row.data) row.data = JSON.parse(String(row.data));
          if (row.item) row.item = { ...unpacked(String(row.item)) };
          if (name === 'chats') for (const k of NOW) delete (row.data as Record<string, unknown>)[k];
          return [String(its_key), row];
        }),
      ),
    ];
  };
  const all = Object.fromEntries(Object.entries(TABLES).map(table));
  db.close();
  return all;
}

it('after an update all of it is there and says the same, what waited goes on once, and the next start changes nothing', async () => {
  const old = stored();
  for (const r of Object.values(old.chats)) fs.mkdirSync((r.data as { cwd: string }).cwd, { recursive: true });
  await start();
  await h!.close(true);
  const first = stored();
  for (const [name, rows] of Object.entries(old)) expect(first[name as keyof typeof TABLES], name).toMatchObject(rows);

  await start();
  // Nothing by itself, and all that is stored reaches the window.
  expect([...h!.claude.started, ...h!.gemini.started, ...h!.turns]).toEqual([]);
  const { projects, tasks } = h!.engine.snapshot();
  expect(projects.map((p) => [p.name, Object.keys(p.places ?? {}).length, p.groups?.map((g) => g.name)])).toEqual([['Demo', 3, ['Checkout']]]);
  expect(tasks.map((t) => `${t.name}: ${t.status}`).sort()).toEqual(['Card payment: open', 'Old thing: done', 'Split the parser: suggested', 'fix-import: open']);
  for (const chat of h!.chats()) {
    const lines = await h!.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: chat.id, afterSeq: 0 });
    const before = Object.values(old.transcript).filter((r) => r.chat_id === chat.id);
    expect(lines.slice(0, before.length).map((l) => ({ ...l.item })), chat.name).toEqual(before.map((r) => r.item));
  }
  await h!.close(true);
  expect(stored()).toEqual(first);

  // Their folder is a worktree of the project's repository, as the app makes it.
  const { cwd } = Object.values(old.chats).map((r) => r.data as { name: string; cwd: string }).find((c) => c.name === 'Gem')!;
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-C', path.join(dataDir, 'git/repo'), ...args]);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('worktree', 'add', '-q', '--detach', cwd);

  await start();
  const gem = h!.chat('Gem');
  await h!.cmd({ type: 'send', chatId: gem.id, text: 'go on' });
  // It ran before the app asked this of a chat without a screen: he is asked once, and then it goes on.
  await h!.waitFor(() => gem.screenWaits === 'Trust the project Demo?', 'the question');
  expect(h!.gemini.started).toEqual([]);
  await h!.trust(gem.projectId);
  await h!.waitFor(() => h!.turns.some((t) => t.chat === 'Gem' && t.prompt.includes('go on') && t.result !== null), 'Gem went on');
  await h!.waitFor(() => h!.chats().every((c) => c.state !== 'working' && c.state !== 'starting'), 'all at rest');
  const read = h!.turns.filter((t) => t.chat === 'Gem').map((t) => t.prompt).join('\n');
  for (const text of ['one more thing', 'when done, the list?']) expect(read.split(text)).toHaveLength(2);
});

it('an update that fails leaves the data as it was', () => {
  const old = stored();
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE search_text (x)'); // the second step stumbles over it
  db.close();
  expect(() => new Store(dataDir)).toThrow('search_text');
  expect(stored()).toEqual(old);
  const after = new DatabaseSync(file);
  expect(after.prepare("SELECT (SELECT user_version FROM pragma_user_version) AS schema, count(*) AS n FROM sqlite_master WHERE name = 'used'").get()).toEqual({ schema: 9, n: 0 });
  after.close();
});

it('an older version refuses the data of a newer one and changes nothing; the copy from before the update is the way back', () => {
  const old = stored();
  fs.writeFileSync(path.join(dataDir, 'accounts.json'), '[]');
  new Store(dataDir).close();
  const updated = stored();

  // The first that the versions up to schema 9 do, which do not look at the number.
  const db = new DatabaseSync(file);
  const upsert = db.prepare('INSERT INTO accounts (id, key, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET key = excluded.key, data = excluded.data');
  const { id, key } = Object.values(old.accounts)[0]!;
  expect(() => upsert.run(id as string, key as string, '{}')).toThrow(/^A newer version of Flockwork has changed your data.*if orchestrator-before-update-9\.db is still there/);
  // And one that does.
  const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  db.exec(`PRAGMA user_version = ${user_version + 1}`);
  db.close();
  expect(() => new Store(dataDir)).toThrow('A newer version of Flockwork has changed your data');
  expect(stored()).toEqual(updated);

  for (const f of fs.readdirSync(dataDir)) if (f.startsWith('orchestrator.db')) fs.rmSync(path.join(dataDir, f));
  fs.renameSync(path.join(dataDir, 'orchestrator-before-update-9.db'), file);
  expect(fs.readFileSync(path.join(dataDir, 'orchestrator-before-update-9.accounts.json'), 'utf8')).toBe('[]');
  expect(stored()).toEqual(old);
  new Store(dataDir).close(); // and the newer one takes it again
  expect(stored()).toEqual(updated);
});

it('makes no copy that would lack the newest lines', () => {
  const other = new DatabaseSync(file);
  other.exec("PRAGMA journal_mode = WAL; INSERT INTO settings VALUES ('x', 'y'); BEGIN; SELECT * FROM settings"); // it reads, and so keeps the newest writes in their own file
  const store = new Store(dataDir);
  expect(store.updated).toContain('no copy of it as it was: another program has the database open');
  store.close();
  other.close();
  expect(fs.readdirSync(dataDir).filter((f) => f.includes('before-update'))).toEqual([]);
});

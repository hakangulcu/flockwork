// The search in all chats: what it finds, in which order, and that the index follows the app.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChatSearcher } from '../../src/engine/search.js';
import { Store } from '../../src/engine/store.js';
import type { ChatSearch, TranscriptItem } from '../../src/shared/protocol.js';
import { ACCOUNTS, startHarness, type Harness } from './harness.js';

describe('the index', () => {
  let dir: string;
  let store: Store;
  let search: ChatSearcher;
  let ids: string[];
  let now: number;
  const log: string[] = [];
  const open = () => {
    search = new ChatSearcher({ store, chats: () => [...ids], log: (line) => log.push(line) });
    search.start();
  };
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'orch-search-'));
    store = new Store(dir);
    ids = [];
    log.length = 0;
    now = Date.parse('2026-12-21T10:00:00.000Z');
    open();
  });
  afterEach(() => {
    search.shutdown();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const put = (chatId: string, ...items: TranscriptItem[]) => {
    if (!ids.includes(chatId)) ids.push(chatId);
    for (const item of items) store.appendTranscript(chatId, new Date((now += 1000)).toISOString(), item);
  };
  const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const call = (name: string, input: unknown): TranscriptItem => ({ type: 'tool_call', callId: 'c', name, input, subagentOf: null });
  const all = (text: string): ChatSearch => {
    let found = search.search(text);
    for (let n = 0; found.unread && n < 200; n++) found = search.search(text);
    return found;
  };
  // "chat/line [the words found]"
  const drawn = (text: string) => all(text).chats.flatMap((c) => c.places.map((p) => `${c.chatId}/${p.seq} [${p.marks.map(([a, b]) => p.text.slice(a, b)).join('|')}]`));

  it('finds Turkish and English words by any of their letters, parts of words, names of files and phrases', () => {
    put('tr', says('Derleme YAVAŞ, çünkü önbellek kapalı.\nIŞIK ve ılık İstanbul dağı'));
    put('en', says('The BUILD is slow because the cache is off'), call('Edit', { file_path: '/r/src/engine/store.ts', old_string: 'secretword', new_string: 'x' }), call('run_command', { CommandLine: 'npm run build-all && ls .github/workflows' }));
    put('mac', says('Kapak s\u0327ablonu')); // as macOS writes the name of a file
    expect(drawn('yavas')).toEqual(['tr/1 [YAVAŞ]']);
    expect(drawn('ışık')).toEqual(['tr/1 [IŞIK]']);
    expect(drawn('isik ILIK istanbul dagi')).toEqual(['tr/1 [IŞIK|ılık|İstanbul|dağı]']);
    expect(drawn('ONBELLEĞ')).toEqual([]);
    expect(drawn('ŞABLON')).toEqual(['mac/1 [şablon]']);
    expect(drawn('uil')).toEqual(['en/3 [uil]', 'en/1 [UIL]']);
    expect(drawn('why the build?')).toEqual([]);
    expect(drawn('slow build?')).toEqual(['en/1 [BUILD|slow]']);
    expect(drawn('engine/store.ts')).toEqual(['en/2 [engine/store.ts]']);
    expect(drawn('.github/')).toEqual(['en/3 [.github/]']);
    expect(drawn('“build is slow”')).toEqual(['en/1 [BUILD is slow]']);
    expect(drawn('"slow build"')).toEqual([]);
    expect(drawn('secretword')).toEqual([]); // what a file gets
    expect(drawn('is')).toEqual([]);
    expect(drawn('100%_"')).toEqual([]);
  });

  it('gives the sentence, who said it and when; the best first, the newest of those, three for a chat', () => {
    put('old', says('One. The cache is cold! Three.'), { type: 'user_text', from: 'user', text: 'Warm the cache' }, { type: 'user_text', from: 'other', text: '[From chat "Cache boss", project P, account A]\nIs the cache warm?' });
    put('many', ...Array.from({ length: 5 }, (_, i) => says(`The cache, look ${i}`)));
    put('inside', says('precached'));
    const { chats, more } = all('cache');
    expect(chats.map((c) => [c.chatId, c.places.map((p) => p.seq)])).toEqual([['many', [5, 4, 3]], ['old', [3, 2, 1]], ['inside', [1]]]);
    expect(more).toBe(true);
    expect(chats[1]!.places).toMatchObject([
      { from: 'other', text: 'Is the cache warm?', marks: [[7, 12]] },
      { from: 'user', text: 'Warm the cache' },
      { from: 'old', text: 'The cache is cold!', at: '2026-12-21T10:00:01.000Z' },
    ]);
    put('long', says(`${'word '.repeat(300)}needle ${'word '.repeat(300)}`));
    const [place] = all('needle').chats[0]!.places;
    expect(place!.text.length).toBeLessThan(260);
    expect(place!.text.slice(...place!.marks[0]!)).toBe('needle');
  });

  it('knows a line at once, goes on after a restart, and forgets a chat that left until it comes back', () => {
    // More than one piece, more than one step.
    const long = (word: string) => says(`${word} ${Array.from({ length: 700 }, (_, i) => `w${i * 7919}`).join(' ')}`);
    put('a', ...Array.from({ length: 30 }, (_, i) => long(`alpha${i}x`)));
    put('b', says('beta'));
    expect(drawn('alpha0x')).toEqual(['a/1 [alpha0x]']);
    put('a', says('gamma one'));
    expect(drawn('gamma')).toEqual(['a/31 [gamma]']);
    search.shutdown();
    put('a', says('gamma two'));
    open();
    expect(drawn('gamma')).toEqual(['a/32 [gamma]', 'a/31 [gamma]']);
    expect(drawn('alpha29x')).toEqual(['a/30 [alpha29x]']);

    // The data of the version before the search, and before what the chats used was kept (schema 9): all of it stays.
    search.shutdown();
    store.putSetting('loopBrake', 'off');
    const rows = () => store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'search_%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({ name }) => [name, store.db.prepare(`SELECT * FROM ${name}`).all()]);
    const before = rows();
    store.db.exec('DROP TABLE search_text; DROP TABLE search_pieces; DROP TABLE used; DROP TABLE agent_files; DROP TABLE worked; DROP TABLE limit_marks; DROP TABLE task_progress; PRAGMA user_version = 9');
    store.close();
    store = new Store(dir);
    expect(store.schemaVersion).toBe(11);
    expect(rows()).toEqual(before);
    open();
    expect(drawn('alpha3x')).toEqual(['a/4 [alpha3x]']);

    ids = ['b'];
    expect(drawn('gamma')).toEqual([]);
    for (let n = 0; n < 20; n++) search.search('beta');
    const kept = () => (store.db.prepare("SELECT (SELECT count(*) FROM search_pieces WHERE chat_id = 'a') AS pieces, (SELECT count(*) FROM search_text WHERE search_text MATCH '\"gam\"') AS texts").get());
    expect(kept()).toEqual({ pieces: 0, texts: 0 });
    ids = ['b', 'a'];
    expect(drawn('gamma')).toHaveLength(2);
    expect(drawn('alpha7x')).toEqual(['a/8 [alpha7x]']);
  });

  it('makes an index that broke again', () => {
    put('a', says('alpha'));
    expect(drawn('alpha')).toHaveLength(1);
    store.db.exec('PRAGMA writable_schema = ON; DELETE FROM search_text_data; PRAGMA writable_schema = OFF');
    expect(() => search.search('alpha')).toThrow('Try again');
    expect(log.join()).toContain('search in all chats failed');
    expect(drawn('alpha')).toHaveLength(1);
  });
});

describe('in the app', () => {
  let h: Harness;
  let home: string;
  afterEach(async () => {
    await h.close();
    rmSync(home, { recursive: true, force: true });
  });
  const find = async (text: string) => {
    const { chats } = await h.cmd<ChatSearch>({ type: 'search_chats', text });
    return chats.map((c) => h.engine.snapshot().chats.find((x) => x.id === c.chatId)?.name).sort();
  };

  it('finds an order, its answer and what chats wrote to each other, also of an account kept separate; not what was removed', async () => {
    home = mkdtempSync(path.join(os.tmpdir(), 'orch-search-home-'));
    const personal = path.join(home, '.claude-personal');
    mkdirSync(personal);
    const accounts = ACCOUNTS.map((a) => (a.configDir ? { ...a, configDir: personal } : a));
    h = await startHarness({ home, accounts });
    h.scripts.set('Lead', async (prompt, ctx) => (prompt.includes('zeppelin') ? (await ctx.call('ask', { chat: 'Helper', message: 'Which hangar?', reason: 'It knows' })).text : 'ok'));
    h.scripts.set('Helper', (_, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'The big hangar in Friedrichshafen' } });
      return 'The big hangar';
    });
    const { projectId } = await h.setup({ Lead: 'Claude Work', Helper: 'Claude Personal' });
    await h.cmd({ type: 'send', chatId: h.chat('Lead').id, text: 'Find the zeppelin' });
    await h.waitFor(() => h.turns.find((t) => t.chat === 'Lead' && t.result !== null), 'the turn');
    const choices = { settings: false, tools: false, sessions: false, separate: true, handover: false };
    const target = { accountId: h.account('Claude Personal').id, choices };
    const [plan] = await h.cmd<{ fingerprint: string }[]>({ type: 'plan_sharing', targets: [target] });
    await h.cmd({ type: 'apply_sharing', plans: [{ target, fingerprint: plan!.fingerprint }] });

    expect(await find('zeppelin')).toEqual(['Lead']);
    expect(await find('which hangar')).toEqual(['Helper']);
    expect(await find('friedrichshafen')).toEqual(['Helper']);
    await h.cmd({ type: 'remove_chat', chatId: h.chat('Helper').id });
    expect(await find('which hangar')).toEqual([]);
    await h.cmd({ type: 'remove_project', projectId });
    expect(await find('zeppelin')).toEqual([]);
  });
});

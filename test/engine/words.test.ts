// The few words of each chat that a page shows without its transcript (src/engine/words.ts): of the app's own chats and of
// one that is open in a terminal, after each line and after a restart.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { processStart, type Process } from '../../src/engine/adapters/common.js';
import type { ChatProcessEvent } from '../../src/engine/adapters/types.js';
import { Store } from '../../src/engine/store.js';
import { wholeName } from '../../src/engine/words.js';
import { chatSays, endedAsking, isNew, nameOf } from '../../src/shared/says.js';
import { startHarness, type Harness } from './harness.js';

let h: Harness;
let open: Harness | undefined; // the one to close
let home: string;
let cli: ChildProcess;
beforeEach(() => void (home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-words-')))));
afterEach(async () => {
  await open?.close();
  open = undefined;
  cli?.kill('SIGKILL');
  fs.rmSync(home, { recursive: true, force: true });
});

it('keeps them of a chat in a terminal, line by line and over a restart, and of a chat of the app', async () => {
  const dir = path.join(home, 'shop');
  const file = path.join(home, '.claude/projects', encodeClaudeFolder(dir), 's-1.jsonl');
  for (const d of [dir, path.dirname(file), path.join(home, '.claude/sessions')]) fs.mkdirSync(d, { recursive: true });
  let last = 0; // no two lines in one millisecond
  const write = (...lines: object[]) => fs.appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: new Date((last = Math.max(Date.now(), last + 1))).toISOString(), cwd: dir, ...l })}\n`).join(''));
  const said = (uuid: string, content: unknown) => ({ type: 'user', uuid, message: { role: 'user', content } });
  const wrote = (uuid: string, content: object[], stop_reason: string | null = 'end_turn') => ({ type: 'assistant', uuid, message: { model: 'claude-opus-5-5', stop_reason, content } });
  const long = 'Read the rules for invoices in the folder of the shop and say which of them the export does not follow yet. Change nothing.';
  write(said('1', long), wrote('2', [{ type: 'text', text: 'Eleven of the fourteen rules are followed, three are not. I list them below.' }]), { type: 'system', uuid: '3', subtype: 'turn_duration', durationMs: 5 });

  cli = spawn('sleep', ['60'], { stdio: 'ignore' });
  const startedAt = (await processStart(cli.pid!))!;
  const processes: Process[] = [{ pid: cli.pid!, ppid: 1, tty: 'ttys001', startedAt, command: 'claude' }];
  fs.writeFileSync(path.join(home, '.claude/sessions', `${cli.pid}.json`), JSON.stringify({ pid: cli.pid, sessionId: 's-1', cwd: dir, procStart: startedAt, kind: 'interactive', entrypoint: 'cli', status: 'idle', updatedAt: Date.now() }));
  const opts = { home, dataDir: path.join(home, 'data'), processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20 };
  const found = () => h.engine.snapshot().chats.find((c) => c.found)!;
  const says = () => chatSays(found());
  h = open = await startHarness(opts);
  await h.waitFor(() => found()?.words?.said, 'its words');
  expect(says()).toMatchObject({ kind: 'said', text: 'Eleven of the fourteen rules are followed, three are not. I list them below.' });
  expect(found().name).toMatch(/^Read the rules.*…$/);
  expect(nameOf(found())).toBe('Read the rules for invoices in the folder of the shop and say which of them the export does not follow yet.');

  // Read here, it is not new any more; what it says after that is.
  expect(isNew([found()])).toBe(true);
  await h.cmd({ type: 'mark_read', chatId: found().id });
  expect(isNew([found()])).toBe(false);

  write(said('4', 'Repair the three.'), wrote('5', [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: { questions: [{ question: 'What shall I do with orders without a country?', header: 'Country', options: [], multiSelect: false }] } }], 'tool_use'));
  await h.waitFor(() => says()?.kind === 'asks', 'its question');
  expect(says()!.text).toBe('What shall I do with orders without a country?');
  write(said('6', [{ type: 'tool_result', tool_use_id: 'q', content: 'Leave them out' }]), wrote('7', [{ type: 'text', text: 'All fourteen rules are followed now. Orders without a country are left out.' }]), { type: 'system', uuid: '8', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => says()?.kind === 'said' && isNew([found()]), 'its answer');
  const { text } = says()!;
  expect(text).toBe('All fourteen rules are followed now. Orders without a country are left out.');

  const { projectId } = await h.setup({});
  await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Own', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: false });
  h.scripts.set('Own', (_p, ctx) => {
    const text = 'The menu fits on small screens now, also with long names.';
    ctx.emit({ type: 'item', item: { type: 'assistant_text', text } });
    return text;
  });
  await h.cmd({ type: 'send', chatId: h.chat('Own').id, text: 'Make the menu fit on small screens.' });
  await h.waitFor(() => h.chat('Own').state === 'finished_unread' && h.chat('Own').words?.said, 'the answer');
  expect(chatSays(h.chat('Own'))).toMatchObject({ kind: 'said', text: 'The menu fits on small screens now, also with long names.' });

  // Another chat on this Mac writes to it: what it said before that is not about the message.
  write({ ...said('9', '<cross-session-message from="uds:/tmp/a.sock">Look at the prices too.</cross-session-message>'), isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/a.sock', msg_id: 'm-1', verifiedPeerPid: 1, name: 'Lead', body: 'Look at the prices too.' } });
  await h.waitFor(() => says()?.old, 'the message counts as an order');
  write(wrote('10', [{ type: 'text', text }]), { type: 'system', uuid: '11', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => says() && !says()!.old, 'its answer to that');

  // It ends with a question to the user, and other chats write to it: they do not answer it, and their words are not his.
  const peer = (n: number, body: string) => ({ ...said(`p${n}`, `<cross-session-message from="uds:/tmp/a.sock">${body}</cross-session-message>`), isMeta: true, origin: { kind: 'peer', from: 'uds:/tmp/a.sock', msg_id: `m-p${n}`, verifiedPeerPid: 1, name: 'Lead', body } });
  const { userAt } = found().words!;
  write(peer(1, 'Send it when you can.'), wrote('12', [{ type: 'text', text: 'It is ready. May I send it to the shop?' }], null)); // a line can lack its stop_reason
  await h.waitFor(() => found().words!.answeredAt! > found().words!.orderAt!, 'the line');
  write({ type: 'system', uuid: '12a', subtype: 'turn_duration', durationMs: 5 }); // only this says that it was the end
  await h.waitFor(() => endedAsking(found()), 'its question');
  expect(found().words!.said!.midWork).toBeUndefined();
  // One of the middle of a turn can lack it too.
  write(peer(2, 'Look at the names too.'), wrote('12b', [{ type: 'text', text: 'Which name comes first?' }], null), wrote('13', [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: 'a' } }], 'tool_use'));
  await h.waitFor(() => found().words!.calls?.length, 'its work on that');
  expect([endedAsking(found())?.text, found().words!.orderBy, found().words!.userAt]).toEqual(['May I send it to the shop?', 'chat', userAt]);
  write(said('14', [{ type: 'tool_result', tool_use_id: 'r', content: 'ok' }]), wrote('15', [{ type: 'text', text: 'The names are right.' }]));
  await h.waitFor(() => !found().words!.calls?.length && found().words!.answeredAt! > found().words!.orderAt!, 'its answer to the other chat');
  expect(endedAsking(found())?.text).toBe('May I send it to the shop?');
  write(said('16', 'Yes, send it.'), wrote('17', [{ type: 'text', text }]));
  await h.waitFor(() => found().words!.userAt !== userAt && says()?.text === text, 'its answer to the user');
  expect([endedAsking(found()), found().words!.orderBy]).toEqual([null, 'user']);

  // The user goes to another session on the screen of a chat: nothing of the one before stands under it.
  h.proc('Own').emit({ type: 'session', sessionId: 'another' });
  await h.waitFor(() => !chatSays(h.chat('Own')), 'no word of the session before');

  // A project that comes back has the words of its chats, also of a version that kept none.
  h.scripts.set('Own', (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'The menu has a search now, also on the phone.' } }), 'ok'));
  await h.cmd({ type: 'send', chatId: h.chat('Own').id, text: 'Add a search.' });
  await h.waitFor(() => h.chat('Own').state === 'finished_unread' && chatSays(h.chat('Own')), 'the second answer');
  expect(isNew([h.chat('Own')])).toBe(true);
  const { name, repoPath, baseBranch } = h.engine.snapshot().projects.find((p) => p.id === projectId)!;
  const { id: ownId } = h.chat('Own');
  const own = (h.engine as unknown as { chats: Map<string, { words?: object }> }).chats.get(ownId)!;
  await h.cmd({ type: 'remove_project', projectId });
  delete own.words;
  await h.cmd({ type: 'create_project', name, repoPath, baseBranch });
  await h.waitFor(() => chatSays(h.chat('Own')), 'its words again');
  expect(chatSays(h.chat('Own'))!.text).toBe('The menu has a search now, also on the phone.');

  await h.close(true);
  const store = new Store(h.dataDir); // of a version that did not know the tags of the CLI
  const old = store.listChats().find((c) => c.id === ownId)!;
  store.putChat({ ...old, words: { ...old.words!, asked: { text: '<bash-input>npm test</bash-input>', at: old.words!.asked!.at } } });
  store.putSetting('tagsRead', '');
  store.close();
  h = open = await startHarness(opts);
  await h.waitFor(() => found(), 'the chat after a restart');
  await h.waitFor(() => h.chat('Own').words?.asked?.text === 'Add a search.', 'what the user asked, without the tags');
  expect(says()!.text).toBe(text);
  expect(isNew([found()])).toBe(true);
  expect(chatSays(h.chat('Own'))!.text).toBe('The menu has a search now, also on the phone.');
});

it('keeps the question that a message to the user ended with, not one that a chat asks another, until he has seen it', async () => {
  const opts = { home, dataDir: path.join(home, 'data') };
  h = open = await startHarness(opts);
  await h.setup({ Alpha: 'Claude Work', Beta: 'Claude Work', Gamma: 'Gemini' });
  const says = (text: string) => (_p: string, ctx: { emit(e: ChatProcessEvent): void }) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text } }), text);
  const asks = 'The menu is short now. Shall I merge it?';
  h.scripts.set('Beta', async (prompt, ctx) => {
    await h.waitFor(() => h.chat('Alpha').state === 'finished_unread', 'the end of the turn that told it'); // else the reply goes into that
    return says('Do you mean the large menu?')(prompt, ctx);
  });
  h.scripts.set('Alpha', async (prompt, ctx) => {
    if (prompt.includes('large menu')) return says(asks)(prompt, ctx);
    return (await ctx.call('tell', { chat: 'Beta', message: 'Is the menu short enough?' })).text;
  });
  h.scripts.set('Gamma', says(asks));
  for (const name of ['Alpha', 'Gamma']) await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'Make the menu shorter.' });
  for (const name of ['Gamma', 'Alpha']) await h.waitFor(() => endedAsking(h.chat(name)), `the question of ${name}`);
  expect(endedAsking(h.chat('Alpha'))!.text).toBe('Shall I merge it?');
  expect([h.chat('Beta').words!.said!.text, endedAsking(h.chat('Beta'))]).toEqual(['Do you mean the large menu?', null]); // that went to Alpha

  // Read, it still waits. Kept by a version that did not know such questions, it is found again.
  for (const name of ['Alpha', 'Gamma']) await h.cmd({ type: 'mark_read', chatId: h.chat(name).id });
  await h.close(true);
  const store = new Store(opts.dataDir);
  const gamma = store.listChats().find((c) => c.name === 'Gamma')!;
  delete gamma.words!.ends;
  store.putChat(gamma);
  store.putSetting('endsKept', '');
  store.close();
  h = open = await startHarness(opts);
  for (const name of ['Gamma', 'Alpha']) await h.waitFor(() => endedAsking(h.chat(name)), `the question of ${name} after a restart`);

  await h.cmd({ type: 'close_need', chatId: h.chat('Alpha').id, needId: h.chat('Alpha').words!.ends!.id });
  expect(endedAsking(h.chat('Alpha'))).toBeNull();

  // One that also says what it needs: seen once is seen.
  h.scripts.set('Gamma', async (prompt, ctx) => {
    await ctx.call('need_user', { what: 'Allow the deploy' });
    return says(asks)(prompt, ctx);
  });
  const { id } = h.chat('Gamma');
  await h.cmd({ type: 'send', chatId: id, text: 'Deploy it.' });
  const need = await h.waitFor(() => h.chat('Gamma').state === 'finished_unread' && h.chat('Gamma').words?.ends && h.chat('Gamma').needs?.[0], 'its need');
  await h.cmd({ type: 'close_need', chatId: id, needId: need.id });
  expect([h.chat('Gamma').needs, endedAsking(h.chat('Gamma'))]).toEqual([[], null]);
});

it('keeps a Seen over a restart, also of a chat whose sentence names a tag of the CLI', async () => {
  const opts = { home, dataDir: path.join(home, 'data') };
  h = open = await startHarness(opts);
  await h.setup({ Alpha: 'Claude Work', Beta: 'Claude Work' });
  const text = 'I strip `<bash-stdout>` from the words now. Shall I merge it?';
  for (const name of ['Alpha', 'Beta']) {
    h.scripts.set(name, (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text } }), text));
    await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'Strip the tags.' });
    await h.waitFor(() => endedAsking(h.chat(name)), `the question of ${name}`);
  }
  await h.cmd({ type: 'close_need', chatId: h.chat('Alpha').id, needId: h.chat('Alpha').words!.ends!.id });

  // The second time as after a version that kept the tags: then the words are read once more.
  for (const again of [false, true]) {
    await h.close(true);
    if (again) {
      const store = new Store(opts.dataDir);
      store.putSetting('tagsRead', '');
      store.close();
    }
    h = open = await startHarness(opts);
    for (const name of ['Alpha', 'Beta']) await h.waitFor(() => h.chat(name).words?.said, `the words of ${name}`);
    expect(['Alpha', 'Beta'].map((name) => endedAsking(h.chat(name))?.text ?? null)).toEqual([null, 'Shall I merge it?']);
  }
  await h.close(true);
  open = undefined;
  const store = new Store(opts.dataDir);
  expect(store.setting('tagsRead')).toBeTruthy(); // so it is not done at every start
  store.close();
});

it('brings back no question that had gone before a question stayed until he answers it, and lets none go from then on', async () => {
  const opts = { home, dataDir: path.join(home, 'data') };
  const names = ['Gone', 'Behind', 'Rests', 'Lately'];
  h = open = await startHarness(opts);
  await h.setup(Object.fromEntries(names.map((name) => [name, 'Claude Work'])));
  const asks = 'The menu is short now. Shall I merge it?';
  for (const name of names) {
    h.scripts.set(name, (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text: asks } }), asks));
    await h.cmd({ type: 'send', chatId: h.chat(name).id, text: 'Make the menu shorter.' });
    await h.waitFor(() => endedAsking(h.chat(name)) && h.chat(name).state === 'finished_unread', `the question of ${name}`);
  }
  const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const change = (change: (store: Store, chat: ReturnType<Store['listChats']>[number]) => void) => {
    const store = new Store(opts.dataDir);
    for (const chat of store.listChats()) change(store, chat);
    store.close();
  };
  const stillOpen = () => names.filter((name) => endedAsking(h.chat(name)));
  await h.close(true);
  change((store, c) => {
    const asked = days(c.name === 'Lately' ? 2 : 8);
    const later = { Gone: days(7), Lately: days(1) }[c.name];
    store.putChat({ ...c, words: { ...c.words!, answeredAt: later ?? asked, orderAt: later ?? asked, orderBy: later ? 'chat' : 'user', ends: { ...c.words!.ends!, at: asked, over: true } } });
    // Written while the app was closed: no version has read it yet.
    if (c.name === 'Behind') for (const item of [{ type: 'user_text', text: 'Look at the prices.', from: 'chat' }, { type: 'assistant_text', text: 'The prices are right.' }] as const) store.appendTranscript(c.id, days(7), item as Parameters<Store['appendTranscript']>[2]);
    store.putSetting('endsStay', '');
  });
  h = open = await startHarness(opts);
  await h.waitFor(() => h.chat('Behind').words?.said?.text === 'The prices are right.', 'what was written meanwhile');
  expect(stillOpen()).toEqual(['Rests', 'Lately']);

  await h.close(true);
  change((store, c) => c.name === 'Rests' && store.putChat({ ...c, words: { ...c.words!, answeredAt: days(0), orderAt: days(0), orderBy: 'chat' } }));
  h = open = await startHarness(opts);
  expect(stillOpen()).toEqual(['Rests', 'Lately']);
});

it('finds them in a store from before, where the last order stands behind a thousand lines of work', () => {
  const store = new Store(path.join(home, 'old'));
  const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  let i = 0;
  const add = (item: Parameters<Store['appendTranscript']>[2]) => store.appendTranscript('c', at(++i), item);
  add({ type: 'user_text', from: 'user', text: 'Sort the price list by name.' });
  add({ type: 'assistant_text', text: 'The price list is sorted by name.' });
  for (let n = 0; n < 1000; n++) add(n % 2 ? { type: 'tool_result', callId: `t${n - 1}`, ok: true, text: 'x' } : { type: 'tool_call', callId: `t${n}`, name: 'Read', input: {}, subagentOf: null });
  const kept = store.saidSince('c', 0);
  expect(kept.length).toBeLessThan(100);
  expect(kept.map((e) => e.seq)).toEqual(kept.map((e) => e.seq).sort((a, b) => a - b));
  expect(kept.slice(0, 2).map((e) => e.item.type)).toEqual(['user_text', 'assistant_text']);
  store.close();
});

it('knows a name that is only the start of the first order', () => {
  const order = '/Users/a/shop/START.md\n\nSort the price list by name and keep the filter as it is. Test it.';
  const whole = 'Sort the price list by name and keep the filter as it is.';
  expect(wholeName('Sort the price list by name and keep…', () => order)).toBe(whole);
  expect(wholeName('Sort the price list by name and keep the', () => order)).toBe(whole); // as the window cuts it
  expect(wholeName('Sort the price list by name… (2)', () => order)).toBe(`${whole} (2)`);
  expect(wholeName('Sort the price list', () => order)).toBeNull(); // the user's own words: there was room for more
  expect(wholeName('Another name…', () => order)).toBeNull();
});

it('forgets why a chat failed once it was started again, and not when that start failed too', async () => {
  h = open = await startHarness();
  await h.setup({ Coder: 'Claude Work' });
  const coder = () => h.chat('Coder');
  await h.cmd({ type: 'send', chatId: coder().id, text: 'Go' });
  await h.waitFor(() => coder().state === 'finished_unread', 'the turn');
  const fails = async (error: string) => {
    h.proc('Coder').emit({ type: 'exit', code: 1, error });
    await h.waitFor(() => coder().state === 'crashed' && coder().words?.failed, error);
    return chatSays(coder());
  };
  expect(await fails('The first one.')).toMatchObject({ kind: 'failed', text: expect.stringContaining('The first one') });
  await h.cmd({ type: 'restart_chat', chatId: coder().id });
  await h.waitFor(() => !['crashed', 'starting'].includes(coder().state), 'it runs again');
  expect([coder().words?.failed, chatSays(coder())?.kind === 'failed']).toEqual([undefined, false]);
  expect(await fails('The second one.')).toMatchObject({ kind: 'failed', text: expect.stringContaining('The second one') });
});

// Who heard this?: which chats have a sentence, which may have it, by which way, and the user's correction to those that he chose.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WhoHeardIt } from '../../src/engine/heard.js';
import { Store } from '../../src/engine/store.js';
import { correctionLine } from '../../src/shared/correction.js';
import { tellingParts } from '../../src/shared/heard.js';
import type { Chat, HeardOf, HeardTold, HeardWork, Message, Task, TranscriptEvent, TranscriptItem, WhoHeard, WindowCommandBody } from '../../src/shared/protocol.js';
import { gate, startHarness, type Harness } from './harness.js';

const RULE = 'Cancel unpaid orders after 14 days.';

describe('what it finds', () => {
  let dir: string;
  let store: Store;
  let now: number;
  let firstMs: number | undefined;
  const chats = new Map<string, Chat>();
  const tasks = new Map<string, Task & { is: HeardWork['is'] | null }>();
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'orch-heard-'));
    store = new Store(dir);
    now = Date.parse('2026-12-21T09:00:00.000Z');
    firstMs = undefined;
    chats.clear();
    tasks.clear();
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const tick = () => new Date((now += 60_000)).toISOString();
  const chat = (id: string, x: Partial<Chat> = {}) => void chats.set(id, { id, name: id, accountId: 'a', cwd: '/r', state: 'idle', createdAt: '2026-12-01T00:00:00.000Z', ...x } as Chat);
  const lines = (chatId: string, ...items: TranscriptItem[]) => items.map((item) => (chats.has(chatId) || chat(chatId), store.appendTranscript(chatId, tick(), item).seq))[0]!;
  const user = (text: string): TranscriptItem => ({ type: 'user_text', text, from: 'user' });
  const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const call = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
  const back = (callId: string, text: string): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text });
  const agent = (callId: string, status: 'started' | 'done', text?: string): TranscriptItem => ({ type: 'subagent', callId, status, description: '', ...(status === 'started' ? { agentId: `id-${callId}` } : {}), ...(text ? { text } : {}) });
  // A message, with the call that sends it and the line that it comes in.
  const sends = (id: string, from: string, to: string, kind: Message['kind'], text: string, x: Partial<Message> = {}, comes = true) => {
    if (kind !== 'answer') lines(from, call(id, `mcp__orchestrator__${kind}`, { chat: to, message: text }));
    store.putMessage({ id, from, to, kind, text, replyTo: null, status: 'delivered', reason: null, at: tick(), ...x });
    if (comes) lines(to, { type: 'user_text', text: `[From chat "${from}", project P, account A]\n${text}`, from, messageId: id });
  };
  const known = {
    chat: (id: string) => chats.get(id),
    task: (id: string) => tasks.get(id),
    chats: () => chats.values(),
  };
  const heard = () => new WhoHeardIt({ store, ownServer: 'orchestrator', ...known, onMap: (id) => !chats.get(id)?.removedAt, worktreesOf: () => ['/w'], isOver: (t) => tasks.get(t.id)!.is, tell: (id) => (chats.get(id)!.removedAt ? { how: 'not', why: 'It was removed.' } : { how: 'next', rests: true }), firstMs });
  // The number beside a part is how many chats have it once he asks with it, whatever way it came.
  const ask = async (chatId: string, seq: number, text = RULE) => {
    const w = await heard().ask({ chatId, seq, text }, true);
    for (const { text: part, chats: n, waits = 0 } of w.parts) {
      const by = await heard().ask({ chatId, seq, text, part }, true);
      const has = by.chats.filter((c) => c.heard === 'has');
      expect([part, has.filter((c) => c.place).length, has.filter((c) => !c.place && c.waits).length, by.parts]).toEqual([part, n, waits, w.parts]);
    }
    return w;
  };
  // "Beta has it at 3 from Lead by ask"
  const drawn = (w: WhoHeard) =>
    w.chats.map((c) => [c.chatId, c.heard, ...(c.place ? [`at ${c.place.seq}`] : []), ...(c.way ? [`from ${c.way.from} by ${c.way.kind}`] : []), ...(c.waits ? ['waits'] : []), ...(c.onlyAgents ? ['only agents'] : []), ...(c.agents ?? []).map((a) => `[${a.under ? `${a.under}/` : ''}${a.name} ${a.heard} at ${a.seq}]`)].join(' '));

  it('has it by an order, and by an answer over two chats; may have it over a chat that said it in other words', async () => {
    sends('early', 'Lead', 'Before', 'tell', RULE); // before the moment
    const seq = lines('Lead', user(RULE));
    sends('m1', 'Lead', 'Beta', 'ask', 'New rule: cancel  UNPAID orders after **14 days**, please.');
    sends('m2', 'Beta', 'Gamma', 'ask', 'What is our rule for orders that nobody pays?');
    lines('Gamma', says('I look at the page.'));
    // Gamma asks Delta, whose answer has the words. It comes as the result of the call, and has no line of its own.
    sends('m3', 'Gamma', 'Delta', 'ask', 'Do you know the rule?');
    lines('Delta', says(`It is: ${RULE}`));
    sends('m4', 'Delta', 'Gamma', 'answer', `It is: ${RULE}`, { replyTo: 'm3' }, false);
    const answer = lines('Gamma', back('m3', `It is: ${RULE}`));
    sends('m5', 'Gamma', 'Help', 'tell', 'Zahlung nach zwei Wochen, sonst Storno.'); // the same in other words
    sends('m6', 'Help', 'Site', 'tell', 'Please update the page.');
    lines('Alone', says('Nobody told me anything.'));
    const w = await ask('Lead', seq);
    expect(drawn(w)).toEqual([
      `Lead has at ${seq}`,
      'Beta has at 1 from Lead by ask',
      'Delta has at 2 from Gamma by ask', // it said the words itself, after that message
      `Gamma has at ${answer} from Delta by answer`,
      'Help may from Gamma by tell',
      'Site may from Help by tell',
    ]);
    expect(w.chats[1]!.place).toMatchObject({ from: 'Lead', text: 'New rule: cancel  UNPAID orders after **14 days**, please.', marks: [[10, 47]] });
    expect(w).toMatchObject({ said: { from: 'user' }, whole: true, looked: { chats: 7, left: 0 } });
    expect(w.chats[4]!.way).toMatchObject({ messageId: 'm5', holds: false, seq: 1 });
    expect(w.chats[3]!.way!.seq).toBe(answer); // it came as the result of a call

    // The same from the other end: it counts from when Lead wrote it to Beta, and Lead has it.
    expect(drawn(await ask('Beta', 1, 'unpaid orders after 14 days')).slice(0, 2)).toEqual(['Beta has at 1 from Lead by ask', 'Lead has at 3']);
  });

  it('says what it looked at when nobody else has it, and does not take a part of a number or a word for it', async () => {
    const seq = lines('Lead', user('Wait 4 days'));
    lines('Beta', says('It took 14 days, or 4 daystogether'), says('v1.4 days'));
    const w = await ask('Lead', seq, 'Wait 4 days');
    expect(drawn(w)).toEqual([`Lead has at ${seq}`]);
    expect(w.looked).toEqual({ chats: 2, lines: 3, left: 0 });
    expect(w.parts).toEqual([{ text: '4 days', chats: 2 }]); // "4 daystogether" begins with it, as a word with an ending does
    await expect(ask('Lead', seq, '4 d')).rejects.toThrow('Mark a little more');
  });

  it('counts agents under their chat, also one below another, and an answer that comes back up', async () => {
    const seq = lines('Lead', user('Set it to `EXPIRY = 14`'));
    lines('Lead', call('a', 'Agent', { description: 'Find it', prompt: 'Where do we cancel?' }), agent('a', 'started'), call('b', 'Agent', { description: 'Write it', prompt: 'Put expiry = 14 there' }, 'a'), agent('b', 'started'));
    lines('Lead', agent('b', 'done', 'Written'), agent('a', 'done', 'All is there'));
    lines('Other', user('Look around'), call('x', 'Agent', { description: 'Look', prompt: 'Look around' }), agent('x', 'started'), call('y', 'Edit', { file_path: '/r/a.ts', old_string: 'x', new_string: 'const EXPIRY = 14;' }, 'x'));
    expect(drawn(await ask('Lead', seq, 'EXPIRY = 14'))).toEqual([
      `Lead has at ${seq} [Find it has at 4] [a/Write it has at 4]`,
      'Other has at 4 only agents [Look has at 4]',
    ]);
    lines('Other', agent('x', 'done', 'I changed it'));
    expect(drawn(await ask('Lead', seq, 'EXPIRY = 14'))[1]).toBe('Other has at 4 [Look has at 4]'); // it may have it now
  });

  it('names finished work with its files, what may have been built on it, and what a later edit took out again', async () => {
    const task = (id: string, is: HeardWork['is'] | null) => {
      tasks.set(id, { id, status: 'open', createdAt: '2026-12-01T00:00:00.000Z', is } as Task & { is: typeof is });
      chat(`${id}-coder`, { taskId: id, cwd: '/w' });
    };
    task('merged', 'merged');
    task('ready', 'ready');
    task('open', null);
    chat('Lead', { cwd: '/r' });
    const seq = lines('Lead', user(RULE));
    const edit = (file: string, was: string, is: string) => call('e', 'Edit', { file_path: `/w/${file}`, old_string: was, new_string: is });
    lines('ready-coder', edit('early.ts', 'a', 'b')); // it has not heard of it yet
    for (const id of ['merged', 'ready', 'open']) sends(`to-${id}`, 'Lead', `${id}-coder`, 'tell', RULE);
    lines('merged-coder', edit('src/expiry.ts', '', '// cancel unpaid orders after 14 days'), edit('help.md', 'x', RULE), edit('help.md', RULE, 'after 30 days'));
    lines('open-coder', edit('src/expiry.ts', '', RULE));
    lines('ready-coder', edit('src/a.ts', 'a', 'b'));
    const w = await ask('Lead', seq);
    expect(w.work).toEqual([
      { taskId: 'merged', is: 'merged', holds: true, files: [{ path: 'src/expiry.ts', chatId: 'merged-coder', seq: 2 }, { path: 'help.md', chatId: 'merged-coder', seq: 3, out: true }] },
      { taskId: 'ready', is: 'ready', holds: false, files: [] },
    ]);
    expect(w.chats.find((c) => c.chatId === 'merged-coder')!.files).toEqual(['src/expiry.ts', 'help.md']);
  });

  it('an edit that failed or was refused is in no file and no work, but the chat that wrote it knows the words', async () => {
    tasks.set('T', { id: 'T', status: 'done', createdAt: '2026-12-01T00:00:00.000Z', is: 'merged' } as Task & { is: 'merged' });
    chat('Coder', { taskId: 'T', cwd: '/w' });
    const seq = lines('Lead', user(RULE));
    const edit = (callId: string, file: string, was: string, is: string, ok: boolean) => [call(callId, 'Edit', { file_path: `/w/${file}`, old_string: was, new_string: is }), { type: 'tool_result', callId, ok, text: ok ? 'x'.repeat(5_000) : 'Refused' } as TranscriptItem];
    lines('Coder', ...edit('e1', 'refused.ts', '', RULE, false));
    const only = await ask('Lead', seq);
    expect(only.work).toEqual([]);
    expect(only.chats[1]).toMatchObject({ chatId: 'Coder', heard: 'has', place: { seq: 1, tool: 'Edit' } });
    expect([only.chats[1]!.files, only.chats[1]!.place!.file]).toEqual([undefined, undefined]);
    // The same call id again, one that worked, and one that failed to take the words out.
    lines('Coder', ...edit('e1', 'a.ts', '', RULE, true), ...edit('e2', 'a.ts', RULE, 'x', false));
    const both = await ask('Lead', seq);
    expect(both.work).toEqual([{ taskId: 'T', is: 'merged', holds: true, files: [{ path: 'a.ts', chatId: 'Coder', seq: 3 }] }]);
    expect(both.chats[1]!.files).toEqual(['a.ts']);
  });

  it('knows from the record what a chat had from outside when it wrote a line', async () => {
    const end: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
    const web = (id: string, by: string | null = null) => call(id, 'WebFetch', { url: 'https://example.com' }, by);
    const from = async (chatId: string) => (await heard().ask({ chatId, seq: lines(chatId, says(RULE)), text: RULE }, false)).said.outside?.what;
    // His order begins a turn: what was read before it does not count.
    lines('New', user('Look'), web('w'), back('w', ''), end, { type: 'note', text: 'x' }, user('Now the tests'));
    expect(await from('New')).toBeUndefined();
    // Words into the running turn, a command, and an order behind a cut turn begin none.
    for (const [id, ...order] of [['Into', user('Hurry')], ['Slash', end, user('/compact')], ['Cut', { ...end, cut: 'limit' }, user('Go on')]] as [string, ...TranscriptItem[]][]) {
      lines(id, user('Look'), web('w'), back('w', ''), ...order);
      expect([id, await from(id)]).toEqual([id, 'the web']);
    }
    // An agent of before his order brings it back after it.
    lines('Agent', user('Look'), call('a', 'Agent', { description: 'Read', prompt: 'Read it' }), agent('a', 'started'), web('w', 'a'), back('w', ''), end, user('Now the tests'), agent('a', 'done', 'It says so'));
    expect(await from('Agent')).toBe('the web');
    // Another chat had it, and its answer came as the result of a call.
    lines('Asks', user('Ask them'), call('q', 'mcp__orchestrator__ask', { chat: 'Other', message: 'And?' }));
    sends('r', 'Other', 'Asks', 'answer', 'It says so', { readOutside: { what: 'the web' } }, false);
    expect(await from('Asks')).toBe('the web, through another chat');
  });

  it('gives the parts that tell something, and in how many chats each stands', async () => {
    const parts = (text: string) => tellingParts(text).map((p) => p.text);
    expect(parts('Cancel unpaid orders after 14 days in `orders.expiry`, see src/orders/expiry.ts and "never paid" for Stripe.')).toEqual(['orders.expiry', 'never paid', 'src/orders/expiry.ts', '14 days', 'Stripe']);
    expect(parts('Ödenmeyen siparişleri 14 gün sonra iptal et, MAX_AGE_DAYS = 14 yap, %30 değil $72')).toEqual(['MAX_AGE_DAYS = 14', '14 gün', '%30', '$72']);
    expect(parts('Please do it now')).toEqual([]);
    // One long word takes no time, and does not hide the rest.
    const from = performance.now();
    expect(parts(`${'a_'.repeat(1_200)}é after 14 days`)).toEqual(['14 days']);
    expect(performance.now() - from).toBeLessThan(500);

    const seq = lines('Lead', user('Cancel unpaid orders after 14 days, says Tom.'));
    for (const id of ['A', 'B', 'C']) lines(id, says('Tom wants something.'));
    lines('Help', says('The page says 14  days now.'));
    const w = await ask('Lead', seq, 'Cancel unpaid orders after 14 days, says Tom.');
    expect(w.chats).toHaveLength(1);
    expect(w.parts).toEqual([{ text: '14 days', chats: 2 }]); // a name that most of them use tells nothing
    const { text, chats: found } = await heard().ask({ chatId: 'Lead', seq, text: 'Cancel unpaid orders after 14 days, says Tom.', part: '14 days' }, true);
    expect([text, found.map((c) => c.chatId)]).toEqual(['14 days', ['Lead', 'Help']]);
  });

  it('answers at once with what it knows, goes on from there, and says of a chat what it has not read or cannot get', async () => {
    const seq = lines('Lead', user(RULE));
    chat('Rests');
    chat('Gone', { removedAt: '2026-12-22T00:00:00.000Z' });
    sends('m1', 'Lead', 'Gone', 'tell', RULE);
    sends('m2', 'Lead', 'Rests', 'tell', RULE, { status: 'queued' }, false);
    sends('m3', 'Lead', 'Lost', 'tell', RULE, { status: 'failed' }, false);
    lines('Far', says(RULE));
    firstMs = 0;
    const hearer = heard();
    const of: HeardOf = { chatId: 'Lead', seq, text: RULE };
    const first = await hearer.ask(of, false);
    expect(first).toMatchObject({ whole: false, looked: { chats: 0, left: 4 } });
    expect(drawn(first)).toEqual([`Lead has at ${seq}`, 'Gone has at 1 from Lead by tell', 'Rests has from Lead by tell waits']);
    const all = await hearer.ask(of, true);
    expect(drawn(all)).toEqual([`Lead has at ${seq}`, 'Gone has at 1 from Lead by tell', 'Rests has from Lead by tell waits', 'Far has at 1']);
    expect(all.whole).toBe(true);
    expect(all.chats.map((c) => c.name)).toEqual([undefined, 'Gone', undefined, undefined]); // the window does not know that one any more
    expect(all.chats[1]!.tell).toEqual({ how: 'not', why: 'It was removed.' });
    // A message that waits, also to one that may have it already; and the numbers of the parts.
    sends('m4', 'Lead', 'Else', 'tell', 'In other words');
    sends('m5', 'Lead', 'Else', 'tell', RULE, { status: 'queued' }, false);
    const waits = await ask('Lead', seq);
    expect(drawn(waits).at(-1)).toBe('Else has from Lead by tell waits');
    expect(waits.parts).toEqual([{ text: '14 days', chats: 3, waits: 2 }]);
    expect(waits.chats.at(-1)!.way!.seq).toBeUndefined();
    // What came since the last answer is read too.
    store.putMessage({ ...store.getMessage('m2')!, status: 'delivered' });
    lines('Rests', { type: 'user_text', text: RULE, from: 'Lead', messageId: 'm2' });
    expect(drawn(await hearer.ask(of, true))).toContain('Rests has at 1 from Lead by tell');
  });
});

describe('the correction', () => {
  let h: Harness;
  const window = { send: () => {} };
  const cmd = <T>(body: WindowCommandBody) => h.engine.handleCommand({ id: 'x', ...body } as never, window as never) as Promise<T>;
  beforeEach(async () => void (h = await startHarness()));
  afterEach(() => h.close());
  const turnsOf = (name: string) => h.turns.filter((t) => t.chat === name);
  const send = (name: string, text: string) => h.cmd({ type: 'send', chatId: h.chat(name).id, text });
  const of = (name: string, seq = 1): HeardOf => ({ chatId: h.chat(name).id, seq, text: '14 days' });
  const tell = async (from: string, text: string, ...to: (string | { start: string })[]) => {
    const { chats } = await cmd<HeardTold>({ type: 'tell_heard', of: of(from), text, to: to.map((t) => (typeof t === 'string' ? { chatId: h.chat(t).id } : { chatId: h.chat(t.start).id, start: true })) });
    return chats.map((c) => c.did);
  };
  const LINE = 'This corrects what I said before: "14 days"\n\nIt is 30 days, see @docs/rule.md';
  const TEXT = 'It is 30 days, see @docs/rule.md';

  it('goes into the turn that runs, wakes only the one that was ticked, and goes to each once, also after a restart', async () => {
    const { projectId } = await h.setup({ Lead: 'Claude Work', Busy: 'Claude Work', Rests: 'Gemini', Ticked: 'Claude Work', Gone: 'Claude Work' });
    const work = gate();
    h.scripts.set('Busy', async () => (await work.promise, 'done'));
    await send('Lead', 'Cancel after 14 days');
    await send('Busy', 'Build it, 14 days');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread' && h.chat('Busy').state === 'working');
    const gone = h.chat('Gone').id;
    await h.cmd({ type: 'remove_chat', chatId: gone });

    const asked = await cmd<WhoHeard>({ type: 'who_heard', of: of('Lead'), whole: true });
    expect(asked.chats.map((c) => [c.chatId, c.tell])).toEqual([[h.chat('Lead').id, { how: 'next', rests: true }], [h.chat('Busy').id, { how: 'now' }]]);
    expect(h.turns).toHaveLength(2); // asking starts and sends nothing

    const to = [{ chatId: h.chat('Busy').id }, { chatId: h.chat('Rests').id }, { chatId: h.chat('Ticked').id, start: true }, { chatId: gone, start: true }];
    const press = () => cmd<HeardTold>({ type: 'tell_heard', of: of('Lead'), text: TEXT, to });
    const [one, two] = await Promise.all([press(), press()]);
    expect(one.chats.map((c) => c.did)).toEqual(['now', 'next', 'started', 'not']);
    expect(one.chats[3]).toMatchObject({ why: expect.stringContaining('removed "Gone"'), code: 'removed' });
    expect(two.chats.map((c) => c.did)).toEqual(['before', 'before', 'before', 'not']);
    expect(h.proc('Busy').sentNow).toEqual([LINE]); // his own words as he wrote them
    await h.waitFor(() => turnsOf('Ticked')[0]?.result);
    expect(turnsOf('Ticked').map((t) => t.prompt)).toEqual([LINE]);
    work.open();
    await h.waitFor(() => h.chat('Busy').state === 'finished_unread');

    // Its quote is no sign that a chat has the old words, and the answer says who was told and has read it.
    const later = await cmd<WhoHeard>({ type: 'who_heard', of: of('Lead'), whole: true });
    expect(later.chats.map((c) => [c.chatId, c.told?.read])).toEqual([[h.chat('Lead').id, undefined], [h.chat('Busy').id, true]]);
    expect(later.corrected).toEqual({ text: TEXT, at: expect.any(String) });

    await h.close(true);
    h = await startHarness({ dataDir: h.dataDir });
    expect(await tell('Lead', TEXT, 'Rests', 'Busy')).toEqual(['before', 'before']);
    await new Promise((r) => setTimeout(r, 100));
    expect(h.turns).toEqual([]);
    await send('Rests', 'Go on');
    await h.waitFor(() => turnsOf('Rests')[0]?.result);
    expect(turnsOf('Rests').map((t) => t.prompt)).toEqual([expect.stringMatching(/This corrects what I said before: "14 days"[^]*\n\nGo on$/)]);
    expect(h.chat('Rests').projectId).toBe(projectId);
    // Changed twice since then: the first one counts again.
    expect(await tell('Lead', 'It is 60 days', 'Rests')).toEqual(['next']);
    expect(await tell('Lead', TEXT, 'Rests')).toEqual(['next']);
    // Told already and still waiting: a tick lets it start with that, once.
    expect(await tell('Lead', TEXT, { start: 'Rests' })).toEqual(['started']);
    await h.waitFor(() => turnsOf('Rests')[1]?.result);
    expect(turnsOf('Rests')[1]!.prompt.split(TEXT)).toHaveLength(2);
    expect(h.turns).toHaveLength(2);
  });

  it('starts no turn when the turn it went into is interrupted before it was read, and is no answer to a question', async () => {
    await h.setup({ Lead: 'Claude Work', Busy: 'Claude Work', Asks: 'Claude Work' });
    const never = gate();
    h.scripts.set('Busy', async () => (await never.promise, ''));
    h.scripts.set('Asks', async (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'question', requestId: 'q', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } }), await never.promise, ''));
    h.scripts.set('Lead', async (_p, ctx) => (await ctx.call('interrupt', { chat: 'Busy', reason: 'Stop that' })).text);
    await send('Busy', 'Build it, 14 days');
    await send('Asks', 'Build it too');
    await h.waitFor(() => h.chat('Busy').state === 'working' && h.chat('Asks').state === 'asked_you');
    expect(await tell('Busy', TEXT, 'Busy', { start: 'Asks' })).toEqual(['now', 'next']);
    expect(h.proc('Asks').answers).toEqual([]);
    h.claude.untaken = [LINE];
    await send('Lead', 'Interrupt it');
    await h.waitFor(() => turnsOf('Lead')[0]?.result);
    await new Promise((r) => setTimeout(r, 100));
    expect(turnsOf('Busy')).toHaveLength(1);
    const { chats } = await cmd<WhoHeard>({ type: 'who_heard', of: of('Busy'), whole: true });
    expect(chats[0]!.told).toMatchObject({ read: false });
  });

  it('asked with a part it still quotes the whole sentence, and marks what came from outside', async () => {
    await h.setup({ Lead: 'Claude Work', Beta: 'Claude Work' });
    const text = 'The page says 14 days';
    h.scripts.set('Lead', async (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'tool_call', callId: 'w', name: 'WebFetch', input: { url: 'https://example.com' }, subagentOf: null } });
      ctx.emit({ type: 'item', item: { type: 'tool_result', callId: 'w', ok: true, text: '14 days' } });
      ctx.emit({ type: 'item', item: { type: 'assistant_text', text } });
      return text;
    });
    await send('Lead', 'Look it up');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread');
    const lines = await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: h.chat('Lead').id, afterSeq: 0 });
    const seq = lines.find((e) => e.item.type === 'assistant_text')!.seq;
    const words: HeardOf = { chatId: h.chat('Lead').id, seq, text, part: '14 days' };
    // A later order of his to that chat changes nothing of what it had read when it wrote this. What it writes after that order is its own.
    h.scripts.set('Lead', async (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'The tests take 20 days' } }), 'ok'));
    await send('Lead', 'Thanks, go on with the tests');
    await h.waitFor(() => turnsOf('Lead')[1]?.result && h.chat('Lead').state === 'finished_unread');
    const saidOf = async (x: HeardOf) => (await cmd<WhoHeard>({ type: 'who_heard', of: x, whole: true })).said;
    expect(await saidOf(words)).toMatchObject({ from: words.chatId, outside: { what: 'the web' } });
    const later = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: words.chatId, afterSeq: seq })).find((e) => e.item.type === 'assistant_text')!;
    expect((await saidOf({ chatId: words.chatId, seq: later.seq, text: '20 days' })).outside).toBeUndefined();
    await cmd({ type: 'tell_heard', of: words, text: TEXT, to: [{ chatId: h.chat('Beta').id, start: true }] });
    await h.waitFor(() => turnsOf('Beta')[0]);
    expect(h.engine.snapshot().messages.find((m) => m.corrects)!.readOutside).toEqual({ what: 'the web, through another chat' });
    expect(turnsOf('Beta')[0]!.prompt).toContain(correctionLine(text, false));
    // Told before, whichever part he asks with.
    const { chats, corrected } = await cmd<WhoHeard>({ type: 'who_heard', of: { ...words, part: undefined }, whole: true });
    expect([chats.length, corrected?.text]).toEqual([1, TEXT]);
    expect((await cmd<HeardTold>({ type: 'tell_heard', of: { ...words, part: undefined }, text: TEXT, to: [{ chatId: h.chat('Beta').id }] })).chats[0]!.did).toBe('before');
  });

  it('while it waits, a command of his starts no turn with it, and his next words still go into the running turn', async () => {
    await h.setup({ Lead: 'Claude Work', Rests: 'Claude Work', Busy: 'Claude Work' });
    await send('Lead', 'Cancel after 14 days');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread');
    expect(await tell('Lead', TEXT, 'Rests')).toEqual(['next']);
    await send('Rests', '/compact');
    await h.waitFor(() => turnsOf('Rests')[0]?.result);
    await new Promise((r) => setTimeout(r, 100));
    expect(turnsOf('Rests').map((t) => t.prompt)).toEqual(['/compact']);

    const work = gate();
    h.scripts.set('Busy', async (_p, ctx) => (ctx.emit({ type: 'item', item: { type: 'question', requestId: 'q', questions: [{ question: 'Which?', header: '', options: [], multiSelect: false }] } }), await work.promise, 'done'));
    await send('Busy', 'Build it');
    await h.waitFor(() => h.chat('Busy').state === 'asked_you');
    expect(await tell('Lead', TEXT, 'Busy')).toEqual(['next']);
    await h.cmd({ type: 'answer_question', chatId: h.chat('Busy').id, requestId: 'q', answers: { 'Which?': 'this' } });
    await h.waitFor(() => h.chat('Busy').state === 'working');
    await send('Busy', 'STOP, not that file');
    expect(h.proc('Busy').sentNow).toEqual(['STOP, not that file']);
    work.open();
  });

  it('does not answer a question that is still open after the turn, also when it is ticked', async () => {
    await h.setup({ Lead: 'Claude Work', Asks: 'Claude Work' });
    await send('Lead', 'Cancel after 14 days');
    h.scripts.set('Asks', async (_p, ctx) => {
      ctx.emit({ type: 'item', item: { type: 'question', requestId: 'q', questions: [{ question: 'Delete the table?', header: '', options: [], multiSelect: false }] } });
      ctx.emit({ type: 'turn_end', resultText: 'x', open: ['q'], usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0, contextTokens: 10, contextWindow: 1000 } });
      return new Promise<string>(() => {});
    });
    await send('Asks', 'Build it, 14 days');
    await h.waitFor(() => h.chat('Asks').state === 'asked_you' && h.chat('Lead').state === 'finished_unread');
    await new Promise((r) => setTimeout(r, 50));
    expect((await cmd<WhoHeard>({ type: 'who_heard', of: of('Lead'), whole: true })).chats[1]!.tell).toEqual({ how: 'next' });
    expect(await tell('Lead', TEXT, { start: 'Asks' })).toEqual(['next']);
    expect(h.proc('Asks').answers).toEqual([]);
  });

  it('corrects one thing, another one, and the first again: it is told once', async () => {
    await h.setup({ Lead: 'Claude Work', Rests: 'Claude Work' });
    await send('Lead', 'Cancel after 14 days, and mail after 3 days');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread');
    const press = async (text: string, words: string) => (await cmd<HeardTold>({ type: 'tell_heard', of: { ...of('Lead'), text: words }, text, to: [{ chatId: h.chat('Rests').id }] })).chats[0]!.did;
    expect([await press(TEXT, '14 days'), await press('Mail after 5 days', '3 days'), await press(TEXT, '14 days'), await press('Mail after 5 days', '3 days')]).toEqual(['next', 'next', 'before', 'before']);
  });

  it('names what others wrote on GitHub and he gave to a chat as theirs, and his own words beside it as his', async () => {
    await h.setup({ Lead: 'Claude Work' });
    const text = 'Look at these comments.\n\n[From GitHub: pull request 4 of o/r. It ends at the line with ab12cd.]\nComment of Ann\n> Cancel after 14 days\n[End of GitHub ab12cd]';
    const store = (h.engine as unknown as { store: Store }).store;
    const chatId = h.chat('Lead').id;
    store.putMessage({ id: 'g', from: 'user', to: chatId, kind: 'user', text, replyTo: null, status: 'delivered', reason: null, at: new Date().toISOString(), readOutside: { what: 'a pull request on GitHub' } });
    const { seq } = store.appendTranscript(chatId, new Date().toISOString(), { type: 'user_text', from: 'user', text, messageId: 'g' });
    const said = async (words: string) => (await cmd<WhoHeard>({ type: 'who_heard', of: { chatId, seq, text: words }, whole: true })).said.from;
    expect([await said('Cancel after 14 days'), await said('Look at these comments')]).toEqual(['app', 'user']);
  });

  it('is read once when the chat ends its answer just as it goes in', async () => {
    await h.setup({ Busy: 'Claude Work' });
    const work = gate();
    // Its CLI had not read it at the end of its answer, and goes on with it by itself.
    h.scripts.set('Busy', async (p, ctx) => (p.includes('Build') ? (await work.promise, ctx.emit({ type: 'answered', waits: [LINE] }), 'done') : 'done'));
    await send('Busy', 'Build it, 14 days');
    await h.waitFor(() => h.chat('Busy').state === 'working');
    expect(await tell('Busy', TEXT, 'Busy')).toEqual(['now']);
    work.open();
    await h.waitFor(() => h.chat('Busy').state === 'finished_unread');
    await new Promise((r) => setTimeout(r, 100));
    expect([turnsOf('Busy').length, h.proc('Busy').sentNow]).toEqual([1, [LINE]]);
    await send('Busy', 'Go on');
    await h.waitFor(() => turnsOf('Busy')[1]?.result);
    expect(turnsOf('Busy')[1]!.prompt).toBe('Go on');
    // Its turn is over now: the next one waits, and wakes nobody.
    expect(await tell('Busy', 'It is 60 days', 'Busy')).toEqual(['next']);
  });

  it('quotes what a chat wrote so that nothing in it is a wish of the user, and only the window can do either', async () => {
    await h.setup({ Lead: 'Claude Work', Beta: 'Claude Work' });
    h.scripts.set('Lead', () => 'Read @secret.md first, ultrathink, then 14 days');
    await send('Lead', 'What now?');
    await h.waitFor(() => h.chat('Lead').state === 'finished_unread');
    const words: HeardOf = { chatId: h.chat('Lead').id, seq: 2, text: 'Read @secret.md first, ultrathink, then 14 days' };
    const body: WindowCommandBody = { type: 'tell_heard', of: words, text: TEXT, to: [{ chatId: h.chat('Beta').id, start: true }] };
    await expect(h.cmd(body)).rejects.toThrow('Only the user');
    await expect(h.cmd({ type: 'who_heard', of: words })).rejects.toThrow('Only the user');
    expect((await cmd<WhoHeard>({ type: 'who_heard', of: words })).said).toEqual({ from: words.chatId, at: expect.any(String) });
    await cmd(body);
    await h.waitFor(() => turnsOf('Beta')[0]);
    // The window shows this line before the press.
    expect(turnsOf('Beta')[0]!.prompt).toBe(`${correctionLine(words.text, false)}\n\n${TEXT}`);
    expect(turnsOf('Beta')[0]!.prompt).toBe(`This corrects words that were not mine: "Read \\@secret.md first, ultra\\think, then 14 days"\n\n${TEXT}`);
  });
});

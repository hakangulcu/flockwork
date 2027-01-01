// One full trail for the demo at full work: an order to the lead of "Refund flow", its agents, a question to the user, a
// Gemini chat that a command started, a tester, and the coder that is still at it. Every name here is made up.
import type { Chat, EngineEvent, FileDiff, Id, Message, Trail, TrailDetail, TrailOf, TrailRows, TranscriptEvent, TranscriptItem } from '../../shared/protocol';
import { briefly, buildTrail, finish, trailDetail, type TrailSource } from '../../shared/trail';
import type { ClientState } from '../state/reducer';

const MIN = 60_000;
const [LEAD, CODER, TESTER, GEM] = ['t-sw1-lead', 't-sw1-code', 't-sw1-rev', 't-sw1-gem'];

// What the engine reads from its store.
export function demoTrail(state: ClientState, of: TrailOf, { rows, whole, brief }: { rows?: TrailRows; whole?: boolean; brief?: boolean }): Trail | TrailDetail {
  const app = state.app!;
  const lines = (id: Id) => state.transcripts[id] ?? [];
  const isMark = (e: TranscriptEvent) => e.item.type === 'user_text' || e.item.type === 'turn_end';
  const src: TrailSource = {
    chat: (id) => [...app.chats, ...app.removedChats].find((c) => c.id === id),
    task: (id) => {
      const t = app.tasks.find((x) => x.id === id);
      return t && { chats: [...app.chats, ...app.removedChats].filter((c) => c.taskId === id).map((c) => c.id), folders: [t.worktreePath ?? app.chats.find((c) => c.taskId === id)?.cwd ?? null, t.codeWorktreePath].filter((f) => f !== null) };
    },
    near: (folders) => [...app.chats, ...app.removedChats].filter((c) => folders.some((f) => c.cwd === f || c.cwd.startsWith(`${f}/`))).map((c) => c.id),
    message: (id) => app.messages.find((m) => m.id === id),
    answerTo: (id) => app.messages.find((m) => m.kind === 'answer' && m.replyTo === id),
    sentBy: (id, from, to, limit, newest) => {
      const all = app.messages.filter((m) => m.from === id && (!from || m.at >= from) && (!to || m.at <= to)).sort((a, b) => a.at.localeCompare(b.at));
      return newest ? all.slice(-limit) : all.slice(0, limit);
    },
    rows: (id, from, to, limit) => lines(id).filter((e) => e.seq >= from && e.seq <= to).slice(0, limit),
    full: (id, from, to, limit) => lines(id).filter((e) => e.seq >= from && e.seq <= to).slice(0, limit),
    lastAt: (id, at, from, to) => lines(id).findLast((e) => e.seq >= from && e.seq <= to && e.at <= at)?.seq ?? 0,
    startOf: (id, callId, before) => lines(id).findLast((e) => e.seq <= before && e.item.type === 'subagent' && e.item.callId === callId && e.item.status === 'started')?.seq ?? 0,
    marks: (id, from, limit) => lines(id).filter((e) => e.seq >= from && isMark(e)).slice(0, limit),
    markBefore: (id, seq) => lines(id).findLast((e) => e.seq <= seq && isMark(e)),
    seqAt: (id, at) => lines(id).findLast((e) => isMark(e) && e.at <= at)?.seq ?? (lines(id)[0] && lines(id)[0]!.at <= at ? lines(id)[0]!.seq : 0),
  };
  return rows ? finish(trailDetail(src, rows, whole)) : finish(brief ? briefly(buildTrail(src, of)) : buildTrail(src, of));
}

const diff = (path: string, start: number, ...lines: string[]): FileDiff => ({ path, created: false, truncated: false, hunks: [{ oldStart: start, newStart: start, lines }] });
const call = (callId: string, name: string, input: unknown, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const back = (callId: string, text: string, ok = true, diffs?: FileDiff[]): TranscriptItem => ({ type: 'tool_result', callId, ok, text, ...(diffs ? { diffs } : {}) });
const started = (callId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description: '', agentId: callId });
const done = (callId: string, text: string): TranscriptItem => ({ type: 'subagent', callId, status: 'done', description: '', text });
const user = (text: string, from: Id | 'user' = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const end = (inputTokens: number, outputTokens: number): TranscriptItem => ({ type: 'turn_end', costUsd: null, inputTokens, outputTokens });

export interface Story {
  chats: Chat[]; // more of them, beside the ones of the map
  messages: Message[];
  transcripts: EngineEvent[];
  live: EngineEvent[][];
}

export function refundStory(lead: Chat, now: number): Story {
  const where = lead.cwd;
  const transcripts: EngineEvent[] = [];
  const messages: Message[] = [];
  const next = new Map<Id, number>();
  // Lines of a chat, each so many minutes ago.
  const lines = (chatId: Id, ...list: [number, TranscriptItem][]) => {
    for (const [min, item] of list) {
      const seq = (next.get(chatId) ?? 0) + 1;
      next.set(chatId, seq);
      transcripts.push({ type: 'transcript', event: { chatId, seq, at: new Date(now - min * MIN).toISOString(), item } });
    }
  };
  const send = (id: Id, from: Id | 'user', to: Id, kind: Message['kind'], text: string, min: number, x: Partial<Message> = {}) =>
    messages.push({ id, from, to, kind, text, replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: new Date(now - min * MIN).toISOString(), ...x });
  const letter = (text: string) => `[From chat "${lead.name}", project Shop, account Claude Work]\n${text}`;

  const order = 'Refunds fail for orders that were paid with two cards. Find out why, fix it, and tell me when it is ready.';
  const review = 'Read src/refunds/split.ts and docs/refunds.md. A refund over two cards goes back in the order of the charges. What breaks first?';
  const askTests = 'Which cases of a refund over two cards have no test yet? List them, and write the ones that are missing.';
  const askFix = 'Fix `refund()` in src/refunds/refund.ts: it only reads the first charge. Split the amount over all charges, in the order they were made. The tests of Tester have to pass.';
  send('rf-order', 'user', LEAD, 'user', order, 41);
  lines(
    LEAD,
    [41, user(order)],
    [40.9, call('l1', 'Grep', { pattern: 'refund\\(' })],
    [40.8, back('l1', '14 matches')],
    [40.7, call('l2', 'Read', { file_path: `${where}/src/refunds/refund.ts` })],
    [40.6, back('l2', 'export async function refund(order: Order, amount: Cents) {')],
    [40.5, call('la', 'Agent', { description: 'Find every caller of refund()', subagent_type: 'Explore', prompt: 'Find every place that calls `refund()` and say which ones can get an order with more than one charge.\n\nReport the file, the line, and what the caller does with an error.' })],
    [40.5, started('la')],
    [40.4, call('lb', 'Agent', { description: 'Rules of the card provider', subagent_type: 'general-purpose', prompt: 'Read the pages of the card provider about refunds over several charges. What is allowed, and what does an error look like?' })],
    [40.4, started('lb')],
    [40.2, call('la1', 'Grep', { pattern: 'refund(' }, 'la')],
    [40.1, back('la1', '14 matches')],
    [40, call('la2', 'Read', { file_path: `${where}/src/admin/orders.ts` }, 'la')],
    [39.9, back('la2', '…')],
    [39.8, call('lb1', 'WebFetch', { url: 'https://docs.example.com/cards/refunds' }, 'lb')],
    [39.7, call('lc', 'Agent', { description: 'Read the tests of orders', subagent_type: 'Explore', prompt: 'Which tests use an order with two charges?' }, 'la')],
    [39.7, started('lc')],
    [39.5, back('lb1', 'A refund belongs to one charge.')],
    [39.4, call('lc1', 'Read', { file_path: `${where}/test/orders.test.ts` }, 'lc')],
    [39.3, back('lc1', '…')],
    [39, call('lb2', 'WebFetch', { url: 'https://docs.example.com/cards/errors' }, 'lb')],
    [38.8, back('lb2', 'charge_already_refunded')],
    [38.6, done('lc', 'None. Every order in the tests has one charge.')],
    [38, done('la', 'Three callers can get two charges: the admin page, the return desk and the nightly job.\n\n- `src/admin/orders.ts:88` shows the error to the user\n- `src/returns/desk.ts:41` tries again, so it could refund twice\n- `src/jobs/late-returns.ts:19` only writes it to the log')],
    [37.9, back('la', 'Three callers can get two charges.')],
    [37.5, done('lb', 'A refund belongs to **one** charge and can be no larger than it. To pay back more, make one refund per charge.')],
    [37.4, back('lb', 'A refund belongs to one charge.')],
    [37, { type: 'question', requestId: 'rf-q', questions: [{ question: 'Which card gets its money back first?', header: 'Order', options: [{ label: 'The one charged first', description: '' }, { label: 'The one charged last', description: '' }], multiSelect: false }] }],
    [33, { type: 'question_answered', requestId: 'rf-q', text: 'The one charged first' }],
    [32.8, call('l3', 'Write', { file_path: `${where}/docs/refunds.md` })],
    [32.7, back('l3', '', true, [{ ...diff(`${where}/docs/refunds.md`, 1, '+# Refunds over several cards', '+', '+The card that was charged first gets its money back first.', '+One refund per charge, never more than the charge.'), created: true }])],
    [32.5, call('l4', 'Bash', { command: `agy -p "${review.slice(0, 40)}"` })],
  );
  send('run-t-sw1-gem-1', LEAD, GEM, 'ask', review, 32.4);
  lines(GEM, [32.4, user(review)], [32.2, call('g1', 'view_file', { AbsolutePath: `${where}/src/refunds/split.ts` })], [32.1, back('g1', '…')], [32, call('g2', 'view_file', { AbsolutePath: `${where}/docs/refunds.md` })], [31.9, back('g2', '…')], [31.5, call('g3', 'run_command', { CommandLine: 'npm test -- refunds' })], [31, back('g3', 'Command exited with code 0.\n\nCommand output:\n6 passed')], [30.6, says('The rounding breaks first. With 10.01 over two cards, both halves round up and the second refund is one cent too large, so the provider refuses it.\n\nGive the last charge what is left, not its share.')]);
  send('run-t-sw1-gem-1-answer', GEM, LEAD, 'answer', 'The rounding breaks first. With 10.01 over two cards, both halves round up and the second refund is one cent too large, so the provider refuses it.\n\nGive the last charge what is left, not its share.', 30.6, { replyTo: 'run-t-sw1-gem-1' });
  lines(LEAD, [30.5, back('l4', 'The rounding breaks first.')], [30.2, call('l5', 'mcp__orchestrator__ask', { chat: 'Tester', message: askTests, summary: 'List and write the missing tests for two cards.' })]);
  send('rf-tests', LEAD, TESTER, 'ask', askTests, 30.1, { summary: 'List and write the missing tests for two cards.', reason: 'It wrote the tests of the orders.' });
  lines(
    TESTER,
    [30, user(letter(askTests), LEAD)],
    [29.8, call('t1', 'Read', { file_path: `${where}/test/refunds.test.ts` })],
    [29.7, back('t1', '…')],
    [28.5, call('t2', 'Edit', { file_path: `${where}/test/refunds.test.ts` })],
    [28.4, back('t2', '', true, [diff(`${where}/test/refunds.test.ts`, 40, " describe('refund', () => {", "+  it('pays back over two cards, the first one first', async () => {", '+    const order = await paidWith(700, 301);', '+    expect(await refund(order, 1001)).toEqual([700, 301]);', '+  });')])],
    [28, call('t3', 'Bash', { command: 'npm test -- refunds' })],
    [27.5, back('t3', 'FAIL  test/refunds.test.ts\n  expected [ 700 ] to equal [ 700, 301 ]', false)],
    [27, says('Three cases had no test: two cards, a part of the second card, and a cent that does not divide. I wrote them. All three fail now, as they should.')],
    [27, end(48_000, 2_100)],
  );
  send('rf-tests-answer', TESTER, LEAD, 'answer', 'Three cases had no test: two cards, a part of the second card, and a cent that does not divide. I wrote them. All three fail now, as they should.', 27, { replyTo: 'rf-tests' });
  lines(LEAD, [26.9, back('l5', 'Three cases had no test.')], [26.5, { type: 'note', text: 'Moved from Claude Personal to Claude Work (Claude Personal hit its limit). Session copied. Now on Opus 5.5, high.' }], [26.2, call('l6', 'mcp__orchestrator__ask', { chat: 'Implementer', message: askFix, summary: 'Split a refund over all charges.' })]);
  send('rf-fix', LEAD, CODER, 'ask', askFix, 26.1, { summary: 'Split a refund over all charges.', status: 'delivered', reason: 'It writes the code of this task.' });
  lines(
    CODER,
    [26, user(letter(askFix), LEAD)],
    [25.8, call('c1', 'Read', { file_path: `${where}/src/refunds/refund.ts` })],
    [25.7, back('c1', '…')],
    [24, call('c2', 'Edit', { file_path: `${where}/src/refunds/refund.ts` })],
    [23.9, back('c2', '', true, [diff(`${where}/src/refunds/refund.ts`, 12, ' export async function refund(order: Order, amount: Cents) {', '-  const [charge] = order.charges;', '-  return [await pay(charge, amount)];', '+  const parts = split(amount, order.charges);', '+  return Promise.all(parts.map((p) => pay(p.charge, p.amount)));')])],
    [23, call('c3', 'Bash', { command: 'npm test -- refunds' })],
    [22.4, back('c3', 'FAIL  a cent that does not divide\n  expected 501 to equal 500', false)],
    [20, call('c4', 'Edit', { file_path: `${where}/src/refunds/split.ts` })],
    [19.9, back('c4', '', true, [diff(`${where}/src/refunds/split.ts`, 5, '-  return charges.map((c) => share(c, amount));', '+  // The last one gets what is left, so the cents add up.', '+  return charges.map((c, i) => (i < charges.length - 1 ? share(c, amount) : rest(c)));')])],
    [19, call('c5', 'Bash', { command: 'npm test -- refunds' })],
    [18.3, back('c5', '      Tests  9 passed (9)')],
    [18.28, call('k1', 'Bash', { command: 'npm run typecheck' })],
    [18.26, back('k1', 'No errors')],
    [18.25, call('k2', 'Bash', { command: 'npm run lint' })],
    [18.23, back('k2', 'src/refunds/split.ts:9  error  This condition is always true', false)],
    [18.22, call('k3', 'Bash', { command: 'npm run lint -- --fix' })],
    [18.2, back('k3', 'No problems')],
    [18.19, call('k4', 'Bash', { command: 'npm run build' })],
    [18.18, back('k4', 'Built in 2 s')],
    [18.17, call('k5', 'Bash', { command: "python3 - <<'EOF'\nfrom cents import split\n\nfor total in (1001, 999, 1):\n    parts = split(total, 2)\n    assert sum(parts) == total\nprint('all add up')\nEOF" })],
    [18.15, back('k5', 'all add up')],
    [18.14, call('k6', 'Bash', { command: 'npm test -- orders' })],
    [18.08, back('k6', '      Tests  31 passed (31)')],
    [18.07, call('k7', 'Bash', { command: 'npm test -- cents' })],
    [18.06, back('k7', '      Tests  12 passed (12)')],
    [18, call('c6', 'Bash', { command: 'git commit -am "Split a refund over all charges"' })],
    [17.9, back('c6', '[task/refund-flow 4c1d2ab] Split a refund over all charges')],
    [17, { type: 'permission_request', requestId: 'rf-p', tool: 'Bash', input: { command: 'git push origin task/refund-flow' } }],
    [17, call('c7', 'Bash', { command: 'git push origin task/refund-flow' })],
    [15, { type: 'permission_closed', requestId: 'rf-p', allow: false }],
    [15, back('c7', 'The user refused this in Flockwork.', false)],
    [14, call('c8', 'Edit', { file_path: `${where}/src/returns/desk.ts` })],
    [13.9, back('c8', '', true, [diff(`${where}/src/returns/desk.ts`, 41, '-    return retry(() => refund(order, amount));', '+    return refund(order, amount); // a second try could pay twice')])],
  );
  // The coder goes on while the user looks.
  const more = (item: TranscriptItem): EngineEvent => ({ type: 'transcript', event: { chatId: CODER, seq: 0, at: '', item } });
  const live = [
    [more(call('c9', 'Bash', { command: 'npm test' }))],
    [],
    [],
    [],
    [],
    [more(back('c9', '      Tests  412 passed (412)'))],
    [more(call('c10', 'Read', { file_path: `${where}/src/jobs/late-returns.ts` }))],
    [more(back('c10', '…'))],
    [more(call('c11', 'Edit', { file_path: `${where}/src/jobs/late-returns.ts` }))],
    [more(back('c11', '', true, [diff(`${where}/src/jobs/late-returns.ts`, 19, '-    log(error);', '+    await report(order, error);')]))],
  ];
  const gem: Chat = { ...lead, id: GEM, name: 'Second opinion', accountId: 'acc-gemini', parentId: LEAD, model: 'gemini-4-neon', effort: null, sessionId: `demo-${GEM}`, state: 'idle', waitingFor: null, step: null, found: 'command', closedAt: new Date(now - 30 * MIN).toISOString(), agents: undefined, unread: false };
  return { chats: [gem], messages, transcripts, live };
}

export interface Finished {
  order: string;
  question: string;
  said: string; // what the user answered
  files: [string, string, string]; // the code, its test, the docs
  tests: string; // the command
  last: string; // the last words of the coder
  way?: typeof WAY; // what it did on the way; a limit in a shop, unless it says so
}
const WAY = {
  edit: ['-  return all;', '+  const found = all.filter(fits);', '+  return found.slice(0, limit);'],
  test: ["+it('stops at the limit', () => {", '+  expect(run(limit + 1)).toHaveLength(limit);', '+});'],
  failed: 'expected 301 to equal 300',
  mended: ['-  const found = all.filter(fits);', '+  const found = [...all].filter(fits);'],
  install: 'npm install --save-dev autocannon',
  measure: 'npx autocannon http://localhost:3000',
  docs: '+The limit holds for each shop, not for each key.',
  commit: 'Add the limit and its test',
};
export const LANDER_WAY: typeof WAY = {
  edit: ['-  return spots[0];', '+  const flat = spots.filter(fits);', '+  return flat.sort(nearest)[0];'],
  test: ["+it('keeps away from the edge', () => {", '+  expect(land(edge).distance).toBeGreaterThan(3);', '+});'],
  failed: 'expected 2.9 to be greater than 3',
  mended: ['-  const flat = spots.filter(fits);', '+  const flat = spots.filter((s) => fits(s, lander));'],
  install: 'npm install --save-dev tinybench',
  measure: 'node bench/land.js http://localhost:3000',
  docs: '+The distance counts from the feet of the lander, not from its middle.',
  commit: 'Take the nearest flat spot',
};

// A task whose work ended so many minutes ago: a test failed and passes now, a measurement never ran, and the docs changed
// after the last test.
export function finishedStory(of: Finished, lead: Chat, coder: Chat, now: number, ended: number): { messages: Message[]; events: EngineEvent[] } {
  const at = (min: number) => new Date(now - (ended + min) * MIN).toISOString();
  const lines = (chatId: Id, ...list: [number, TranscriptItem][]) => list.map(([min, item], i): EngineEvent => ({ type: 'transcript', event: { chatId, seq: i + 1, at: at(min), item } }));
  const [code, test, docs] = of.files.map((f) => `${coder.cwd}/${f}`) as [string, string, string];
  const id = `${coder.id}-ask`;
  const ask: Message = { id, from: lead.id, to: coder.id, kind: 'ask', text: of.order, replyTo: null, status: 'answered', reason: 'It writes the code of this task.', at: at(28) };
  const requestId = `${coder.id}-allow`;
  const way = of.way ?? WAY;
  const install = { command: way.install };
  return {
    messages: [ask, { ...ask, id: `${id}-answer`, from: coder.id, to: lead.id, kind: 'answer', text: of.last, replyTo: id, status: 'delivered', reason: null, at: at(1) }],
    events: [
      ...lines(
        lead.id,
        [32, user(of.order)],
        [31, { type: 'question', requestId: `${lead.id}-q`, questions: [{ question: of.question, header: 'Question', options: [], multiSelect: false }] }],
        [29, { type: 'question_answered', requestId: `${lead.id}-q`, text: of.said }],
        [28, call('l1', 'mcp__orchestrator__ask', { chat: coder.name, message: of.order })],
        [1, back('l1', of.last)],
        [0, says('It is ready for you.')],
        [0, end(52_000, 1_900)],
      ),
      ...lines(
        coder.id,
        [28, { type: 'user_text', text: `[From chat "${lead.name}"]\n${of.order}`, from: lead.id, messageId: id }],
        [26, call('c1', 'Edit', { file_path: code })],
        [26, back('c1', '', true, [diff(code, 12, ...way.edit)])],
        [24, call('c2', 'Write', { file_path: test })],
        [24, back('c2', '', true, [{ ...diff(test, 1, ...way.test), created: true }])],
        [22, call('c3', 'Bash', { command: of.tests })],
        [21, back('c3', `FAIL  ${of.files[1]}\n  ${way.failed}`, false)],
        [18, call('c4', 'Edit', { file_path: code })],
        [18, back('c4', '', true, [diff(code, 13, ...way.mended)])],
        [16, call('c5', 'Bash', { command: of.tests })],
        [15, back('c5', '      Tests  14 passed (14)')],
        [14, { type: 'permission_request', requestId, tool: 'Bash', input: install }],
        [14, call('c6', 'Bash', install)],
        [12, { type: 'permission_closed', requestId, allow: true }],
        [12, back('c6', 'added 1 package')],
        [11, call('c7', 'Bash', { command: way.measure })],
        [10, back('c7', 'Error: connect ECONNREFUSED 127.0.0.1:3000', false)],
        [8, call('c8', 'Bash', { command: 'npm run typecheck && npm test' })],
        [6, back('c8', ' Test Files  31 passed (31)\n      Tests  412 passed (412)\n   Duration  41 s')],
        [4, call('c9', 'Edit', { file_path: docs })],
        [4, back('c9', '', true, [diff(docs, 40, way.docs)])],
        [2, call('c10', 'Bash', { command: `git commit -am "${way.commit}"` })],
        [2, back('c10', '3 files changed')],
        [1, says(of.last)],
        [1, end(120_000, 8_400)],
      ),
    ],
  };
}

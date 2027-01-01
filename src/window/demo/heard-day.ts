// Days to ask "Who heard this?" on: a sentence that he gave the lead of "Order expiry" at 9:10 went to eight chats in other words, into
// two finished tasks, and maybe to more. Every name and word here is made up. The answers are read from the lines (who-heard.ts).
import { correction } from '../../shared/correction';
import type { Chat, ChatAgent, EngineEvent, Id, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { heard as words } from '../../shared/says';
import type { DemoData } from './data';

// few: a map of four chats. none: he said it a moment ago. sixty: a map of sixty. agents: only agents of another chat have it.
// lander: a map of four in another invented project, whose chats build the software of a lander for the Moon; he marks "5 m/s" there.
// outside: a chat had it from GitHub. again: he corrected it before. looking: the app is slow, and has not read all chats at first.
export const HEARD_DAYS = ['usual', 'few', 'none', 'sixty', 'agents', 'outside', 'again', 'looking', 'lander'] as const;
export type HeardDay = (typeof HEARD_DAYS)[number];

export const SENTENCE = 'Cancel unpaid orders after 14 days, and set the number in orders.expiry';
const P = 'h-shop';
const APP = 'h-app';
const RULE = `${SENTENCE}. Orders that wait for a bank transfer stay as they are.`;
const over: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 21_000, outputTokens: 1_400 };
const me = (text: string): TranscriptItem => ({ type: 'user_text', text, from: 'user' });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
type Line = [hm: string, item: TranscriptItem];

export function withHeardDay(data: DemoData, which: HeardDay, now = Date.now()): DemoData {
  // The times are those of a morning at 11:41, which is now.
  const at = (hm: string): string => {
    const [h, m] = hm.split(':').map(Number) as [number, number];
    return new Date(now - (11 * 60 + 41 - h * 60 - m) * 60_000).toISOString();
  };
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const base = snap.state.chats[0]!;
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name.toLowerCase().replace(' ', '-')}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  const lines: Record<Id, Line[]> = {};
  const [chats, tasks, messages]: [Chat[], Task[], Message[]] = [[], [], []];
  const task = (id: Id, name: string, x: Partial<Task> = {}) => tasks.push({ id, projectId: P, name, status: 'open', baseBranch: 'main', worktreePath: `/Users/demo/wt/${id}`, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: `/Users/demo/wt/${id}`, coderChatId: null, suggestedBy: null, reason: null, log: [], createdAt: at('09:00'), ...x });
  const chat = (id: Id, name: string, on: 'work' | 'personal' | 'gemini', last: string, x: Partial<Chat> = {}, of: Line[] = []) => {
    lines[id] = of;
    const accountId = `acc-${on}`;
    chats.push({ ...base, id, name, accountId, projectId: P, taskId: null, parentId: null, isCoder: false, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id, cwd: '/Users/demo/code/web-shop', sessionId: `demo-${id}`, state: 'idle', waitingFor: null, step: null, agents: undefined, needs: [], quietSince: null, limitResetsAt: null, unread: false, openReason: null, openRequests: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: at('08:50'), lastTurnAt: at(last), words: of.reduce<Chat['words']>((w, [t, item], i) => words(w, item, at(t), i + 1), undefined), ...x });
  };
  const doing = (text: string, since: string): Partial<Chat> => ({ state: 'working', step: { text, since: at(since) } });
  let n = 0;
  const say = (from: Id | 'user', to: Id, hm: string, text: string, kind: Message['kind'] = 'tell', summary?: string) => {
    messages.push({ id: `h-m${++n}`, from, to, kind: from === 'user' ? 'user' : kind, text, ...(summary && { summary }), replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: at(hm) });
    if (from !== 'user') lines[to]!.push([hm, { type: 'user_text', text: `[From chat "${chats.find((c) => c.id === from)!.name}"]\n${summary ? `For the user: ${summary}\n` : ''}${text}`, from, messageId: `h-m${n}` }]);
  };
  const use = (id: Id, hm: string, callId: string, name: string, input: unknown, by: string | null = null) => lines[id]!.push([hm, { type: 'tool_call', callId, name, input, subagentOf: by }]);
  const calls = (id: Id, hm: string, callId: string, name: string, prompt: string, by: string | null = null) => {
    use(id, hm, callId, 'Agent', { description: name, subagent_type: 'Explore', prompt }, by);
    lines[id]!.push([hm, { type: 'subagent', callId, status: 'started', description: name, agentId: callId }]);
  };
  const edit = (id: Id, hm: string, file: string, was: string, is: string, by: string | null = null) => {
    use(id, hm, `h-e${++n}`, 'Edit', { file_path: `${chats.find((c) => c.id === id)!.cwd}/${file}`, old_string: was, new_string: is }, by);
    lines[id]!.push([hm, { type: 'tool_result', callId: `h-e${n}`, ok: true, text: 'Done' }]);
  };
  const agent = (id: Id, name: string, state: ChatAgent['state'], from: string, step: string | null, parentId: Id | null = null): ChatAgent => ({ id, parentId, callId: id, name, kind: 'Explore', state, step, startedAt: at(from), endedAt: state === 'working' ? null : at('10:20'), lastAt: at(state === 'working' ? '11:40' : '10:20') });

  if (which === 'lander') {
    chat('soft', 'Softer touchdown', 'work', '11:40', { cwd: '/Users/demo/wt/soft', ...doing('Running npm test -- touchdown', '11:40') }, [
      ['09:10', me('The lander may touch down at 5 m/s. Build what it needs for that.')],
      ['09:12', says('I brake later then, and I tell **Choose the legs** how hard it lands.')],
      ['09:12', over],
    ]);
    chat('legs', 'Choose the legs', 'personal', '11:38', doing('Reading legs.js', '11:38'));
    chat('drops', 'Drop tests', 'work', '11:39', doing('Running npm run drop', '11:39'));
    chat('voice', 'Call out the height', 'gemini', '11:02');
  } else if (which === 'few') {
    task('t-exp', 'Order expiry');
    chat('exp-lead', 'Lead', 'work', '11:39', { taskId: 't-exp', state: 'waiting_for_chat', waitingFor: 'exp-code' }, [['09:10', me(RULE)]]);
    chat('exp-code', 'Implementer', 'work', '11:40', { taskId: 't-exp', parentId: 'exp-lead', isCoder: true, ...doing('Running npm test -- expiry', '11:40') });
    chat('exp-rev', 'Reviewer', 'gemini', '10:44', { taskId: 't-exp', parentId: 'exp-lead' });
    chat('help', 'Help page', 'personal', '10:58');
  } else {
    task('t-exp', 'Order expiry', { coderChatId: 'exp-code', merged: { head: 'a1', at: at('10:50') } });
    task('t-mail', 'Customer mails');
    task('t-search', 'Faster search');
    task('t-refund', 'Refund form');
    task('t-old', 'Old order clean-up', { status: 'done' });
    task('t-date', 'Date of the end', { projectId: APP, coderChatId: 'app-orders', merged: { head: 'b2', at: at('10:44') } });
    chat('exp-lead', 'Lead', 'work', '11:39', { taskId: 't-exp', state: 'waiting_for_chat', waitingFor: 'exp-code' }, [
      ['09:02', me('Look at the open orders first. How many of them are older than a week?')],
      ['09:06', says('412 orders are open. 96 of them are older than a week, and nobody has paid since.')],
      ['09:06', over],
      [which === 'none' ? '11:38' : '09:10', me(RULE)],
      ...(which === 'none' ? [] : ([
      ['09:12', says('I open two chats for it: one that builds the job, and one that reads the change before you see it. The mails to customers say the date too, so I tell **Customer mails**.')],
      ['10:51', says('The job is merged. It cancels unpaid orders each night. The reminder and the help page follow.')],
      ['10:51', over],
      ] satisfies Line[])),
    ]);
    chat('exp-code', 'Implementer', 'work', '11:40', { taskId: 't-exp', parentId: 'exp-lead', isCoder: true, cwd: '/Users/demo/wt/t-exp', ...doing('Running npm test -- expiry', '11:40'), agents: [agent('ag-mig', 'Write the migration', 'done', '09:20', null), agent('ag-test', 'Test the nightly job', 'working', '11:20', 'Running npm test -- expiry'), agent('ag-old', 'Count the old orders', 'working', '11:31', 'Reading orders.sql', 'ag-test')] });
    chat('exp-rev', 'Reviewer', 'gemini', '10:44', { taskId: 't-exp', parentId: 'exp-lead', ...(which === 'outside' && { readOutside: { what: 'a command with gh' } }) });
    chat('mail-lead', 'Lead', 'personal', '11:36', { taskId: 't-mail', state: 'waiting_for_chat', waitingFor: 'mail-code' });
    chat('mail-code', 'Implementer', 'work', '11:40', { taskId: 't-mail', parentId: 'mail-lead', isCoder: true, ...doing('Editing reminder.mjml', '11:40') });
    chat('mail-tr', 'Translator', 'gemini', '10:12', { taskId: 't-mail', parentId: 'mail-lead' });
    chat('help', 'Help page', 'personal', '10:58');
    chat('night', 'Nightly report', 'gemini', '11:02');
    chat('stock', 'Stock warnings', 'work', '11:38', doing('Reading stock.ts', '11:38'));
    chat('search-lead', 'Lead', 'work', '11:33', { taskId: 't-search', state: 'waiting_for_chat', waitingFor: 'search-code' });
    chat('search-code', 'Implementer', 'gemini', '11:33', { taskId: 't-search', parentId: 'search-lead', isCoder: true, state: 'needs_permission' }, [['11:33', { type: 'permission_request', requestId: 'h-p', tool: 'Bash', input: { command: 'npm run index:rebuild' } }]]);
    chat('ref-lead', 'Lead', 'personal', '11:20', { taskId: 't-refund', state: 'waiting_for_chat', waitingFor: 'ref-code' });
    chat('ref-code', 'Implementer', 'work', '11:40', { taskId: 't-refund', parentId: 'ref-lead', isCoder: true, ...doing('Editing RefundForm.tsx', '11:40') });
    chat('dead', 'Find dead code', 'work', '11:39', { ...doing('Thinking', '11:39'), agents: Array.from({ length: 6 }, (_, i) => agent(`d${i}`, `Read part ${i + 1}`, 'working', '11:30', 'Searching the code')) });
    chat('app-orders', 'Orders screen', 'work', '10:40', { projectId: APP, taskId: 't-date', isCoder: true, cwd: '/Users/demo/wt/t-date' });
    chat('old-code', 'Implementer', 'personal', '10:36', { taskId: 't-old', isCoder: true });
  }
  if (which === 'lander') {
    say('user', 'legs', '08:52', 'Find legs that hold every landing.');
    say('user', 'drops', '08:53', 'Drop the lander until something breaks.');
    say('user', 'voice', '08:54', 'Say the height aloud.');
    edit('soft', '09:26', 'src/control/brake.js', '', '// 5 m/s on the ground is soft enough.\nexport const TOUCHDOWN = 5;');
    say('soft', 'legs', '09:31', 'The legs must hold 5 m/s.');
    say('legs', 'drops', '09:52', 'Drop them so that they hit at 5 m/s.');
    say('soft', 'voice', '10:12', 'The last metres go faster now.');
  } else if (which === 'agents' || which === 'none') say('exp-lead', 'exp-code', '09:04', 'Build the job as it stands in the ticket.', 'ask');
  else say('exp-lead', 'exp-code', '09:14', 'Build the job that cancels unpaid orders after 14 days. The number stands in orders.expiry, nowhere else.', 'ask', 'Build the job that cancels unpaid orders');
  if (which === 'agents') {
    calls('exp-code', '09:16', 'ag-mig', 'Write the migration', 'Write the migration that the ticket asks for.');
    edit('exp-code', '09:20', 'db/0412_expiry.sql', '', `-- ${SENTENCE}\nalter table orders add column expiry int;`, 'ag-mig');
  } else if (!['none', 'few', 'lander'].includes(which)) {
    calls('exp-code', '09:20', 'ag-mig', 'Write the migration', 'Add the column orders.expiry. An order without a payment ends after 14 days.');
    edit('exp-code', '09:26', 'src/orders/expiry.ts', '', '// The number stands in orders.expiry: unpaid orders end after 14 days.\nexport const expiryDays = () => setting("orders.expiry");');
    edit('exp-code', '09:31', 'test/expiry.test.ts', '', 'it("cancels an unpaid order after 14 days", () => {});');
    calls('exp-code', '11:20', 'ag-test', 'Test the nightly job', 'Run the job on a copy: only orders older than 14 days may go.');
    calls('exp-code', '11:31', 'ag-old', 'Count the old orders', 'Count the orders that nobody paid.', 'ag-test');
  }
  if (!['agents', 'none', 'lander'].includes(which)) say('exp-lead', 'exp-rev', '09:52', which === 'outside' ? 'Read the change of the expiry job, and what they say about it on GitHub.' : 'Read the change of the expiry job. Orders older than 14 days without a payment must go, all others must stay.', 'ask', 'Read the change of the expiry job');
  if (which === 'outside') {
    lines['exp-rev']!.push(['10:44', says(`A comment on GitHub asks for this: ${SENTENCE}. I would do it.`)]);
    say('exp-rev', 'exp-lead', '10:46', `A comment on GitHub asks for this: ${SENTENCE}.`);
  }
  if (which === 'few') say('exp-lead', 'help', '10:05', 'The job is in, please write the help page.', 'ask');
  if (!['few', 'none', 'agents', 'outside', 'lander'].includes(which)) {
    say('exp-lead', 'mail-lead', '09:31', 'Unpaid orders are cancelled after 14 days now, so the reminder has to go out before that.', 'tell', 'The reminder has to go out earlier');
    say('mail-lead', 'mail-code', '09:36', 'Send the reminder on day 10. The order is gone after 14 days. The name of the setting is orders.expiry.', 'ask', 'Send the reminder on day 10');
    edit('mail-code', '09:50', 'mails/reminder.mjml', 'Please pay soon.', 'Please pay soon: after 14 days your order is cancelled.');
    say('mail-lead', 'mail-tr', '09:41', 'Translate the two reminder mails into Turkish and German.', 'ask', 'Translate the two reminder mails');
    say('mail-lead', 'app-orders', '10:20', 'An open order is cancelled after 14 days. The app should say the date.', 'tell', 'An open order has an end now');
    edit('app-orders', '10:31', 'app/OrderScreen.tsx', '', 'const END = 14 * DAY; // an unpaid order ends after 14 days');
    say('exp-lead', 'help', '10:05', 'Unpaid orders are cancelled after 14 days. Please say so on the help page.', 'ask', 'Say on the help page when an order is cancelled');
    say('exp-lead', 'old-code', '10:35', 'Orders older than 14 days are cancelled by the new job, so stop the clean-up by hand.', 'tell', 'Stop the clean-up by hand');
    say('exp-code', 'stock', '10:12', 'The job gives the pieces of a cancelled order back to the stock. Your warnings will see them.', 'tell', 'Cancelled orders go back to the stock');
    say('exp-code', 'night', '10:31', 'There is a new column cancelled_at in the orders. The report can count it.', 'tell', 'A new column in the orders');
  }
  if (which !== 'few' && which !== 'lander') {
    say('user', 'mail-lead', '08:55', 'Make the mails to customers shorter.');
    for (const [id, text] of [['search-lead', 'The search must answer in 100 ms.'], ['ref-lead', 'Build the refund form for two cards.'], ['stock', 'Warn me when a product runs out.'], ['night', 'Send the numbers of the day at 6 in the morning.'], ['dead', 'Find code that nobody uses.'], ['help', 'Bring the help pages up to date.']] as const) say('user', id, '08:52', text);
    say('search-lead', 'search-code', '09:20', 'Build the index anew each night.', 'ask');
    say('ref-lead', 'ref-code', '09:25', 'Build the form.', 'ask');
  }
  if (which === 'sixty') sixty(at, chat, task, say);
  // Who works got it at once, who rests reads it with its next turn.
  if (which === 'again')
    for (const id of ['exp-lead', 'exp-code', 'mail-lead', 'mail-code', 'exp-rev', 'help', 'app-orders']) {
      const now = chats.find((c) => c.id === id)!.state !== 'idle';
      const text = correction(SENTENCE, true, 'It is 30 days now, not 14');
      messages.push({ id: `h-told-${id}`, from: 'user', to: id, kind: 'user', text, replyTo: null, status: now ? 'delivered' : 'queued', reason: null, at: at('11:32'), corrects: SENTENCE });
      if (now) lines[id]!.push(['11:32', { ...me(text), messageId: `h-told-${id}` } as TranscriptItem]);
    }
  for (const of of Object.values(lines)) of.sort((a, b) => a[0].localeCompare(b[0]));
  const events = Object.entries(lines).flatMap(([chatId, of]) => of.map(([hm, item], i): EngineEvent => ({ type: 'transcript', event: { chatId, seq: i + 1, at: at(hm), item } })));
  const state = { ...snap.state, projects: which === 'lander' ? [project(P, 'Moon lander'), project(APP, 'Night mechanic')] : [project(P, 'web-shop'), project(APP, 'phone-app')], tasks, chats: chats.filter((c) => c.id !== 'old-code'), messages: messages.sort((a, b) => a.at.localeCompare(b.at)), messagesHidden: 0, pairs: [], removedChats: chats.filter((c) => c.id === 'old-code'), rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, lookedAt: at('11:30'), ready: which === 'few' || which === 'lander' ? [] : ['t-mail'], ...(which === 'looking' && { looksMs: 6_000 }) };
}

const JOBS = ['Invoice page', 'Basket', 'Gift cards', 'Order export', 'Shop of Izmir', 'Bank transfers', 'Tax lines', 'Seller page', 'Warehouse list', 'Order search', 'Coupon rules', 'Return labels', 'Order history', 'Payment links', 'Fraud check', 'Day report', 'Kargo sayfası', 'Partner API'];
const ROLES = ['Lead', 'Implementer', 'Reviewer', 'Tester'];
type Chatting = (id: Id, name: string, on: 'work' | 'personal' | 'gemini', last: string, x?: Partial<Chat>) => void;
function sixty(at: (hm: string) => string, chat: Chatting, task: (id: Id, name: string) => void, say: (from: Id | 'user', to: Id, hm: string, text: string, kind?: Message['kind']) => void): void {
  let left = 50;
  JOBS.forEach((job, i) => {
    const id = `j${i}`;
    if (left <= 0) return;
    task(id, job);
    const k = Math.min(left, 2 + (i % 3));
    left -= k;
    ROLES.slice(0, k).forEach((role, j) => chat(`${id}-${j}`, role, (['work', 'gemini', 'personal'] as const)[(i + j) % 3]!, '11:30', { taskId: id, parentId: j ? `${id}-0` : null, isCoder: j === 1, ...(j === 1 && i % 3 === 0 ? { state: 'working', step: { text: 'Editing', since: at('11:38') } } : {}) }));
    say('user', `${id}-0`, '08:58', `${job}: go on.`);
    say('exp-lead', `${id}-0`, i % 2 ? '10:22' : '10:24', i % 3 === 1 ? 'Orders can go away now, so look at your part again.' : 'Unpaid orders are cancelled after 14 days now.');
    for (let j = 1; j < k; j++) say(`${id}-0`, `${id}-${j}`, '10:40', i % 4 ? 'Look at your part again, orders can go away now.' : 'Unpaid orders go after 14 days.', 'ask');
  });
}

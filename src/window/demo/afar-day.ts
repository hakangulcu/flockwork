// Several pieces of work at once in one project, to look at them from afar (?afar=four, lead, many, shape): every name and word here is made up.
import type { Chat, ChatAgent, EngineEvent, Id, ChatWords, MergeState, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';

const MIN = 60_000;
type Acc = 'acc-work' | 'acc-personal' | 'acc-gemini';
interface Who { n: string; a: Acc; by?: string; says?: [number, string][]; order?: [number, string]; x?: Partial<Chat>; items?: TranscriptItem[]; agents?: string[]; done?: string[]; coder?: boolean; words?: Partial<ChatWords> }
interface Work { id: string; name: string | null; who: Who[]; task?: Partial<Task>; merge?: Partial<MergeState>; under?: string }

// One chat with a plan, agents and short questions to Gemini, one that helps it, and two that are done.
const say4: [string, Id, Id, number, string][] = [['s1', 'look-fresh-look-at-the-checkout', 'data-order-data', 31, 'How many gift cards were used twice?'], ['s2', 'data-order-data', 'look-fresh-look-at-the-checkout', 4, '31 gift cards were used twice in the last 90 days.'], ['s3', 'prices-autumn-prices', 'release-release-of-the-week', 36, 'The six prices are right now.']];
function shapeOf(ago: (min: number) => string): Work[] {
  const ask = ['Is the lock on gift cards enough?', 'May tax be rounded twice?', 'Can a mail go out twice?', 'Is the bill complete?', 'What if the bank answers late?', 'Who may change an order?', 'Is the basket safe with two pages open?'];
  const step = (text: string, state: 'open' | 'now' | 'done') => ({ text, state });
  return [
    { id: 'prices', name: null, who: [{ n: 'Autumn prices', a: 'acc-work', order: [150, 'Compare the new price list with what the page shows.'], says: [[42, 'I compared all 214 prices with the new list. Six differ, and five of them are gift cards.'], [36, 'The six prices are right now, and the page shows them.']] }] },
    { id: 'release', name: null, who: [
      { n: 'Release of the week', a: 'acc-work', order: [169, 'Bring the double orders to an end this week.'], says: [[45, 'The fix for double orders is live. No order came twice since then.']] },
      { n: 'Order tests', a: 'acc-gemini', by: 'Release of the week', says: [[50, 'All 38 order tests pass, also with a slow network.']] },
    ] },
    { id: 'look', name: null, who: [
      { n: 'Fresh look at the checkout', a: 'acc-work', order: [47, 'Look at the checkout with fresh eyes and tell me the worst faults.'], says: [[19, 'The first fault is confirmed: a gift card can be used twice when two pages are open.'], [7, 'Tax is rounded per line and again for the sum, so some bills are one cent too high.'], [3, 'I am waiting for the last three answers.']], agents: ['Try it with two pages', 'Read the bills', 'Read the basket', 'Read the payment', 'Read the mails'], x: { startedBy: { chatId: 'release-release-of-the-week', name: 'Release of the week' }, state: 'working', step: { text: 'Reading answers', since: ago(1) }, plan: { at: ago(4), callId: 'p', steps: [step('Read the checkout', 'done'), step('Try it with two pages', 'done'), step('Collect the findings', 'now'), step('Check the five worst ones', 'open'), step('Write them down', 'open'), step('Ask for a second look', 'open'), step('Say what to mend first', 'open')] } } },
      ...ask.map((text, i): Who => ({ n: `Q${i + 1}`, a: 'acc-gemini', by: 'Fresh look at the checkout', x: { found: 'command', createdAt: ago(i < 3 ? 2 + 2 * i : 30), ...(i < 3 ? { state: 'working' as const } : { lastTurnAt: ago(10 + 4 * i) }) }, words: { seq: 1, asked: { text, at: ago(30), byChat: true }, ...(i < 3 ? {} : { answeredAt: ago(10 + 4 * i) }) } })),
    ] },
    { id: 'data', name: null, who: [{ n: 'Order data', a: 'acc-work', order: [124, 'Give me the orders of last month as a table.'], says: [[94, 'The table of last month stands in orders.csv: 4,812 orders.'], [4, '31 gift cards were used twice in the last 90 days. The list is ready.']], x: { state: 'working', step: { text: 'Reading the bills of last month', since: ago(1) } }, words: { orderAt: ago(31), orderBy: 'chat' } }] },
  ];
}

export function withAfarDay(data: DemoData, which: string, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const works: Work[] = which === 'shape' ? shapeOf(ago) : [
    {
      id: 'refunds', name: 'Refunds over two cards', task: { pull: { repo: 'demo/app', number: 212 } },
      who: [
        { n: 'Lead', a: 'acc-work', order: [96, 'Refunds fail for orders that were paid with two cards. Find out why and mend it.'], says: [[14, 'The card that was charged first gets its money back first. The engineer builds that now.']], x: { state: 'waiting_for_chat' } },
        { n: 'Payments engineer', a: 'acc-work', by: 'Lead', coder: true, says: [[6, 'The last card takes what is left, so the cents add up. I run it against the copy of all shops next.']], x: { state: 'needs_permission' }, items: [{ type: 'permission_request', requestId: 'r1', tool: 'Bash', input: { command: 'npm run refunds -- --all-shops' } }] },
        { n: 'Reviewer', a: 'acc-gemini', by: 'Lead', says: [[21, 'Read split.ts twice. One case is missing: a card that was refunded in part before.']] },
      ],
    },
    {
      id: 'delivery', name: 'Delivery page in four sizes',
      who: [
        { n: 'Lead', a: 'acc-work', order: [74, 'Show the delivery page right on all four screen sizes. Long addresses may not run over.'], says: [[3, 'Three of four sizes stand. The narrow one still breaks long street names.']], x: { state: 'working', step: { text: 'Reading delivery.tsx', since: ago(1) } }, agents: ['Measure the narrow page', 'Try long street names', 'Check the old phone', 'Read the address test', 'Look at the summary box', 'Compare both headers', 'Test with large letters'], done: ['List every breakpoint', 'Find who uses the box'] },
        { n: 'UI engineer', a: 'acc-gemini', by: 'Lead', coder: true, says: [[2, 'Long addresses break into two lines now. I look at the narrow size next.']], x: { state: 'working', step: { text: 'Editing delivery.css', since: ago(1) } }, agents: ['Take pictures of all sizes', 'Check right to left', 'Test the slow phone'] },
        { n: 'Tester', a: 'acc-personal', by: 'Lead', says: [[17, 'Eleven of twelve pages pass at every size. The one that fails is the summary.']] },
      ],
    },
    {
      id: 'import', name: 'Nightly import', 
      who: [
        { n: 'Lead', a: 'acc-gemini', order: [140, 'The import stops every night at the same table. Find out why.'], says: [[52, 'The table with late orders is locked at two in the night. The engineer moves it to the end.']], x: { state: 'waiting_for_chat' } },
        { n: 'Data engineer', a: 'acc-personal', by: 'Lead', coder: true, says: [[33, 'The order of the tables is changed. I start the import on the copy.']], x: { state: 'crashed', lastTurnAt: ago(31) } },
      ],
    },
    {
      id: 'limits', name: 'Limits for each shop', task: { pull: { repo: 'demo/app', number: 208 } }, merge: { way: 'push', base: 'origin/main', step: 'pushed', link: 'https://github.com/demo/app/compare/main...task/limits?expand=1' },
      who: [
        { n: 'Lead', a: 'acc-work', order: [190, 'Let one shop send at most so many requests a minute, and say so in the docs.'], says: [[47, 'One shop can send 300 requests a minute. The next one gets a clear answer with the time to wait.']] },
        { n: 'Implementer', a: 'acc-work', by: 'Lead', coder: true, says: [[49, 'All 412 tests pass, and the limit holds for each shop.']] },
      ],
    },
  ];
  if (which === 'many') {
    const names = ['Colours of the invoice', 'Slow search', 'Address book', 'Text of the mails', 'Old coupons', 'Print on two sides', 'Names with accents', 'Stock on the page', 'Sort by date', 'Basket on the phone', 'Unused styles', 'Dead links', 'Price with tax', 'Login on two devices', 'Photos too large', 'Export as a table', 'Help texts', 'Time zones', 'Empty results', 'Order by phone', 'Free delivery', 'Gift cards', 'Late parcels', 'Footer', 'Icons', 'Return label'];
    names.forEach((n, i) => works.push({ id: `one${i}`, name: null, who: [{ n, a: i % 3 ? 'acc-work' : 'acc-gemini', order: [300 + i * 9, `Look at this: ${n.toLowerCase()}.`], says: [[4 + i, 'It is done, and the tests pass.']], x: i % 7 === 3 ? { state: 'working', step: { text: 'Reading', since: ago(1) } } : {} }] }));
  }
  if (which === 'lead') {
    works.unshift({ id: 'main', name: null, who: [{ n: 'Shop release', a: 'acc-work', order: [200, 'Bring all four parts of the release home this week.'], says: [[5, 'Three parts go on. The limits are done and wait on GitHub.']], x: { state: 'working', step: { text: 'Reading the open tasks', since: ago(1) } } }] });
    for (const w of works.slice(1)) w.under = 'main-shop-release';
  }
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  const base = snap.state.chats[0]!;
  const [events, messages, chats, tasks]: [EngineEvent[], Message[], Chat[], Task[]] = [[], [], [], []];
  const merges: Record<Id, Partial<MergeState>> = {};
  const idOf = (w: Work, n: string) => `${w.id}-${n.toLowerCase().replace(/ /g, '-')}`;
  for (const w of works) {
    const cwd = `/Users/demo/.orchestrator/worktrees/${w.id}`;
    w.who.forEach((q, i) => {
      const id = idOf(w, q.n);
      const last = q.says?.at(-1)?.[0] ?? 5;
      const agent = (name: string, k: number, done: boolean): ChatAgent => ({ id: `${id}-${done ? 'd' : 'a'}${k}`, parentId: null, callId: `${id}-${name}`, name, kind: 'general-purpose', state: done ? 'done' : 'working', step: done ? null : 'Reading', startedAt: ago(20 - k), endedAt: done ? ago(9 + k) : null, lastAt: ago(1), ...(done ? { result: 'Found four places, all in delivery.css.' } : {}) }) as ChatAgent;
      const chat: Chat = {
        ...base, id, name: q.n, accountId: q.a, projectId: 'p-shop', taskId: w.name ? w.id : null, parentId: q.by ? idOf(w, q.by) : (w.under ?? null), isCoder: !!q.coder, cwd, sessionId: `demo-${id}`, model: snap.state.accounts.find((a) => a.id === q.a)!.models[0]!.id,
        state: 'idle', waitingFor: null, step: null, agents: q.agents ? [...q.agents.map((n, k) => agent(n, k, false)), ...(q.done ?? []).map((n, k) => agent(n, k, true))] : undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, plan: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago((w.who[0]!.order?.[0] ?? 90) - i), lastTurnAt: ago(last), ...q.x,
      };
      if (chat.state === 'waiting_for_chat') chat.waitingFor = idOf(w, w.who[1]!.n);
      const lines: [number, TranscriptItem][] = [...(q.order ? [[q.order[0], { type: 'user_text', text: q.order[1], from: 'user' } as TranscriptItem] as [number, TranscriptItem]] : []), ...(q.says ?? []).map(([m, text]): [number, TranscriptItem] => [m, { type: 'assistant_text', text } as TranscriptItem]), ...(q.items ?? []).map((it): [number, TranscriptItem] => [4, it])];
      if (chat.state === 'crashed') lines.push([31, { type: 'error', text: 'The connection to the copy of the shop was lost.' }]);
      lines.forEach(([m, item], n) => {
        chat.words = heard(chat.words, item, ago(m), n + 1);
        events.push({ type: 'transcript', event: { chatId: id, seq: n + 1, at: ago(m), item } });
      });
      if (chat.state === 'crashed') chat.words = { ...chat.words!, failed: { text: 'The connection to the copy of the shop was lost.', at: ago(31) } };
      if (q.order) messages.push({ id: `o-${id}`, from: 'user', to: id, kind: 'user', text: q.order[1], replyTo: null, status: 'delivered', reason: null, at: ago(q.order[0]) });
      if (q.words) chat.words = { ...chat.words!, ...q.words };
      chats.push(chat);
    });
    if (w.name) {
      tasks.push({ id: w.id, projectId: 'p-shop', name: w.name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${w.id}`, codeBranch: `task/${w.id}`, codeWorktreePath: cwd, coderChatId: idOf(w, w.who.find((q) => q.coder)!.n), suggestedBy: null, reason: null, log: [], createdAt: ago(w.who[0]!.order![0]), ...w.task });
      merges[w.id] = w.merge ?? { step: 'blocked', blocker: { text: 'Somebody is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } };
    }
  }
  const say = (id: string, from: string, to: string, min: number, text: string): Message => ({ id, from, to, kind: 'tell', text, replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  if (which === 'shape') messages.push(...say4.map((x) => say(...x)));
  else messages.push(say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.'), say('m2', 'refunds-reviewer', 'refunds-lead', 21, 'One case is missing: a card that was refunded in part before.'), say('m3', 'delivery-ui-engineer', 'delivery-lead', 4, 'Two lines for long addresses.'));
  const state = { ...snap.state, projects: [project('p-shop', 'web-shop'), project('p-bot', 'help-bot')], tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges };
}

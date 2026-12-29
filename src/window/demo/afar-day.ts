// Several pieces of work at once in one project, to look at them from afar (?afar=four, lead, many, shape, nine, full, groups, and those of jobs-day.ts): every name and word here is made up.
import type { AgentJob, Chat, ChatAgent, EngineEvent, Id, ChatWords, MergeState, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { faults, JOB_DAYS, jobsOn, WORDS, type JobSpec } from './jobs-day';

const MIN = 60_000;
type Acc = 'acc-work' | 'acc-personal' | 'acc-gemini';
interface Who { n: string; a: Acc; by?: string; says?: [number, string][]; order?: [number, string]; x?: Partial<Chat>; items?: TranscriptItem[]; agents?: string[]; done?: string[]; coder?: boolean; words?: Partial<ChatWords>; jobs?: JobSpec[] }
interface Work { id: string; name: string | null; who: Who[]; task?: Partial<Task>; merge?: Partial<MergeState>; under?: string }

// One chat with a plan, agents and short questions to Gemini, one that helps it, and two that are done.
const say4: [string, Id, Id, number, string][] = [['s1', 'look-checkout-before-the-sale', 'data-order-data', 31, 'How many gift cards were used twice?'], ['s2', 'data-order-data', 'look-checkout-before-the-sale', 4, '31 gift cards were used twice in the last 90 days.'], ['s3', 'prices-autumn-prices', 'release-release-of-the-week', 36, 'The six prices are right now.']];
function shapeOf(ago: (min: number) => string): Work[] {
  const ask = ['Is the lock on gift cards enough?', 'May tax be rounded twice?', 'Can a mail go out twice?', 'Is the bill complete?', 'What if the bank answers late?', 'Who may change an order?', 'Is the basket safe with two pages open?'];
  const step = (text: string, state: 'open' | 'now' | 'done') => ({ text, state });
  return [
    { id: 'prices', name: null, who: [{ n: 'Autumn prices', a: 'acc-work', order: [150, 'Compare the new price list with what the page shows.'], says: [[42, 'I compared all 214 prices with the new list. Six differ, and five of them are gift cards.'], [36, 'The six prices are right now, and the page shows them.']] }] },
    { id: 'release', name: null, who: [
      { n: 'Release of the week', a: 'acc-work', order: [169, 'Some orders come twice. Repair it before Friday.'], says: [[45, 'The button waits now. Of 1,200 orders none came twice.']] },
      { n: 'Order tests', a: 'acc-gemini', by: 'Release of the week', says: [[50, 'All 38 order tests pass, also with a slow network.']] },
    ] },
    { id: 'look', name: null, who: [
      { n: 'Checkout before the sale', a: 'acc-work', order: [47, 'Try the whole checkout before the sale starts on Friday.'], says: [[19, 'A gift card can be used twice when two pages are open.'], [7, 'Tax is rounded per line and again for the sum, so some bills are one cent too high.'], [3, 'I am waiting for the others.']], agents: ['Try it with two pages', 'Read the bills', 'Read the basket', 'Read the payment', 'Read the mails'], x: { startedBy: { chatId: 'release-release-of-the-week', name: 'Release of the week' }, state: 'working', step: { text: 'Paying with a gift card', since: ago(1) }, plan: { at: ago(4), callId: 'p', steps: [step('Fill a basket', 'done'), step('Try each way to pay', 'now'), step('Pay with a bad network', 'open'), step('Cancel an order', 'open'), step('Read the mails', 'open'), step('Try it on a phone', 'open')] } } },
      ...ask.map((text, i): Who => ({ n: `Q${i + 1}`, a: 'acc-gemini', by: 'Checkout before the sale', x: { found: 'command', createdAt: ago(i < 3 ? 2 + 2 * i : 30), ...(i < 3 ? { state: 'working' as const } : { lastTurnAt: ago(10 + 4 * i) }) }, words: { seq: 1, asked: { text, at: ago(30), byChat: true }, ...(i < 3 ? {} : { answeredAt: ago(10 + 4 * i) }) } })),
    ] },
    { id: 'data', name: null, who: [{ n: 'Order data', a: 'acc-work', order: [124, 'Give me the orders of last month as a table.'], says: [[94, 'The table of last month stands in orders.csv: 4,812 orders.'], [4, '31 gift cards were used twice in the last 90 days. The list is ready.']], x: { state: 'working', step: { text: 'Reading the bills of last month', since: ago(1) } }, words: { orderAt: ago(31), orderBy: 'chat' } }] },
  ];
}


// The shape of a usual day: nine chats, most of them done, that hardly lead each other.
const sayNine: [string, Id, Id, number, string][] = [['n1', 'stock-stock-on-the-page', 'costs-costs-of-the-pictures', 95, 'Look again for pictures that nobody uses.'], ['n2', 'letters-letters-to-shops', 'letters2-letters-to-shops-2', 41, 'Which shops got the letter twice?'], ['n3', 'cards-gift-cards', 'bills-bills-of-last-month', 22, 'Are the cards of October in the bills too?']];
const nineOf = (ago: (min: number) => string): Work[] => {
  const w = (id: string, n: string, order: [number, string] | undefined, says: [number, string][], x: Partial<Chat> = {}, more: Partial<Who> = {}): Work => ({ id, name: null, who: [{ n, a: 'acc-personal', ...(order ? { order } : {}), says, x, ...more }] });
  return [
    w('costs', 'Costs of the pictures', undefined, [[92, 'I looked at all pictures again and changed nothing. 1,140 of them are used by nobody.']]),
    w('stock', 'Stock on the page', [120, 'Show how many are left, but only below ten.'], [[98, 'The page shows the number below ten now.']], {}, { done: ['Read the stock table', 'Find every page with stock', 'Try it with zero left', 'Read the old test'] }),
    w('letters2', 'Letters to shops (2)', [70, 'Send me the list of shops before anything goes out.'], [[39, 'Twelve shops got the letter twice. The list is ready.']], {}, { done: ['Read the list', 'Compare the names'] }),
    w('titles', 'Titles with accents', undefined, [[30, 'Titles with accents are found now. The pull request is open.']], {}, { done: ['Try 40 titles'] }),
    w('letters', 'Letters to shops', [12, 'Make the letter shorter, and say the date first.'], [[3, 'The new letter has six lines and begins with the date.']], { state: 'working', step: { text: 'Reading the last letter', since: ago(1) } }, { agents: ['Check the names of the shops'] }),
    w('bills', 'Bills of last month', [64, 'Which bills of last month are wrong?'], [[20, 'Seven bills are wrong, all with two gift cards.']]),
    w('cards', 'Gift cards', [58, 'Can a gift card be used twice?'], [[25, 'No. A second use is refused, also with two pages open.']], {}, { agents: ['Try it with two pages'] }),
    w('mails', 'Mails in Turkish', [150, 'Read the Turkish mails and mend the letters.'], [[84, 'All nine mails have the right letters now.']]),
    w('sort', 'Sort by date', [200, 'The newest order should stand first.'], [[77, 'The newest order stands first. Should I do the same on the page of returns?']]),
  ];
};

export function withAfarDay(data: DemoData, which: string, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const works: Work[] = which === 'shape' ? shapeOf(ago) : which === 'nine' ? nineOf(ago) : [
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
  const full = which === 'full';
  const groups = which === 'groups';
  if (full || groups) which = 'jobsday';
  const withJobs = JOB_DAYS.includes(which);
  if (withJobs) {
    const pages = works.find((w) => w.id === 'delivery')!;
    Object.assign(pages.who[0]!, { agents: ['Test with large letters', 'Compare both headers'], done: undefined });
    pages.who[1]!.agents = undefined;
    const lead: Who = {
      ...{ n: 'Faults before the sale', a: 'acc-work', order: [58, 'Mend the five faults of the checkout before the sale. Each one on a branch of its own.'], jobs: faults(which) },
      says: [[52, 'Each fault has an agent and a branch of its own now. I read what they bring.'], [7, 'The tax is right now. I look at why the mails failed.']],
      agents: ['Read the orders of last year', 'Read the rules of the bank', 'Read the mails of last week'],
      ...(which === 'jobsask'
        ? { x: { state: 'needs_permission' }, items: [{ type: 'permission_request', requestId: 'r2', tool: 'Bash', input: { command: 'npm run try-bank -- --slow' } }] }
        : { x: { state: 'working', step: { text: 'Reading the log of the mails', since: ago(1) }, found: 'claude_app' } }),
    };
    const words: Who = { n: 'Words on the pages', a: 'acc-work', order: [180, 'Clean up the words on four pages.'], says: [[33, 'All four pages have the new words. Three wait on GitHub.']], jobs: WORDS };
    const others: Work[] = which === 'jobsday' ? [...works.filter((w) => w !== pages), { id: 'words', name: null, who: [words] }] : [];
    if (full) others.push(...nineOf(ago).filter((w) => ['stock', 'titles', 'letters', 'bills', 'cards', 'sort'].includes(w.id)));
    if (groups) {
      const imp = others.find((w) => w.id === 'import')!;
      imp.who[1]!.x = { state: 'working', step: { text: 'Running the import on the copy', since: ago(2) } };
      others.push(...nineOf(ago).filter((w) => ['letters', 'bills'].includes(w.id)), ...nineOf(ago).filter((w) => w.id === 'sort').map((w) => ({ ...w, who: w.who.map((q) => ({ ...q, order: [40, q.order![1]] as [number, string], says: [[7, q.says![0]![1]] as [number, string]] })) })));
    }
    works.splice(0, works.length, ...others, { id: 'faults', name: null, who: [lead] }, ...(which === 'jobsmany' ? [] : [pages]));
  }
  if (which === 'many') {
    const names = ['Colours of the invoice', 'Slow search', 'Address book', 'Text of the mails', 'Old coupons', 'Print on two sides', 'Names with accents', 'Stock on the page', 'Sort by date', 'Basket on the phone', 'Unused styles', 'Dead links', 'Price with tax', 'Login on two devices', 'Photos too large', 'Export as a table', 'Help texts', 'Time zones', 'Empty results', 'Order by phone', 'Free delivery', 'Gift cards', 'Late parcels', 'Footer', 'Icons', 'Return label'];
    names.forEach((n, i) => works.push({ id: `one${i}`, name: null, who: [{ n, a: i % 3 ? 'acc-work' : 'acc-gemini', order: [300 + i * 9, `Look at this: ${n.toLowerCase()}.`], says: [[4 + i, 'It is done, and the tests pass.']], x: i % 7 === 3 ? { state: 'working', step: { text: 'Reading', since: ago(1) } } : {} }] }));
  }
  if (which === 'lead') {
    works.unshift({ id: 'main', name: null, who: [{ n: 'Shop release', a: 'acc-work', order: [200, 'Bring all four parts of the release home this week.'], says: [[5, 'Three parts go on. The limits are done and wait on GitHub.']], x: { state: 'working', step: { text: 'Reading the open tasks', since: ago(1) } } }] });
    for (const w of works.slice(1)) w.under = 'main-shop-release';
  }
  const jobs: AgentJob[] = [];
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
      const own = q.jobs && jobsOn(id, q.jobs, ago);
      if (own) {
        chat.agents = [...own.agents, ...(chat.agents ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        jobs.push(...own.jobs);
      }
      if (chat.state === 'waiting_for_chat') chat.waitingFor = idOf(w, w.who[1]!.n);
      const lines: [number, TranscriptItem][] = [...(q.order ? [[q.order[0], { type: 'user_text', text: q.order[1], from: 'user' } as TranscriptItem] as [number, TranscriptItem]] : []), ...(q.says ?? []).map(([m, text]): [number, TranscriptItem] => [m, { type: 'assistant_text', text } as TranscriptItem]), ...(q.items ?? []).map((it): [number, TranscriptItem] => [4, it]), ...(own?.lines ?? [])];
      if (own) lines.sort(([a], [b]) => b - a);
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
  else if (which === 'nine') messages.push(...sayNine.map((x) => say(...x)));
  else if (withJobs) messages.push(...(groups ? [say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.')] : full ? [say(...sayNine[2]!), say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.')] : []), say('m3', 'delivery-ui-engineer', 'delivery-lead', 4, 'Two lines for long addresses.'));
  else messages.push(say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.'), say('m2', 'refunds-reviewer', 'refunds-lead', 21, 'One case is missing: a card that was refunded in part before.'), say('m3', 'delivery-ui-engineer', 'delivery-lead', 4, 'Two lines for long addresses.'));
  const state = { ...snap.state, projects: [{ ...project('p-shop', 'web-shop'), ...(jobs.length ? { jobs } : {}) }, project('p-bot', 'help-bot')], tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges };
}

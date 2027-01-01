// Several pieces of work at once in one project, to look at them from afar (?afar=four, lead, many, shape, nine, full, usual, lander, and those of jobs-day.ts): with &tasks they stand in his tasks. Every name and word here is made up.
import type { AgentJob, Chat, ChatAgent, EngineEvent, Id, ChatWords, MergeState, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { faults, JOB_DAYS, jobsOn, WORDS, type JobSpec } from './jobs-day';
import { fuelScreen } from './claude-screen';
import { LANDER_FREE, LANDER_PLAN, LANDER_PROJECTS, landerOf, landerSays } from './lander-day';

const MIN = 60_000;
type Acc = 'acc-work' | 'acc-personal' | 'acc-gemini';
export interface Who { n: string; a: Acc; by?: string; says?: [number, string][]; order?: [number, string]; x?: Partial<Chat>; items?: TranscriptItem[]; talk?: [number, TranscriptItem][]; agents?: (string | [name: string, own: string[]])[]; done?: string[]; coder?: boolean; words?: Partial<ChatWords>; jobs?: JobSpec[]; failed?: string; tested?: true }
export interface Work { id: string; name: string | null; project?: Id; who: Who[]; task?: Partial<Task>; merge?: Partial<MergeState>; under?: string }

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

// The usual day. Twelve chats, all started outside the app, few lead others, most at rest.
const TERM: Partial<Chat> = { found: 'terminal' };
const APPC: Partial<Chat> = { found: 'claude_app' };
const usualOf = (ago: (min: number) => string): Work[] => {
  const on = (text: string, x: Partial<Chat> = TERM): Partial<Chat> => ({ ...x, state: 'working', step: { text, since: ago(1) } });
  const w = (id: string, who: Who[]): Work => ({ id, name: null, who });
  return [
    w('bill', [{ n: 'Bill of November', a: 'acc-work', order: [128, 'Why is the AWS bill of November 900 dollars higher?'], says: [[36, 'Old pictures cost 610 dollars a month, and two test servers were never switched off.']], x: TERM }]),
    w('pics', [{ n: 'Old pictures to cold storage', a: 'acc-personal', order: [34, 'Move pictures that nobody opened for a year.'], says: [[9, 'Of 48,000 pictures 31,200 can go.']], x: on('Counting the pictures of 2024') }]),
    w('serv', [{ n: 'Servers at night', a: 'acc-gemini', order: [96, 'Which servers can sleep at night?'], says: [[58, 'Three of seven can sleep from 11 PM to 6 AM. That saves 140 dollars a month.']], x: TERM }]),
    w('texts', [
      { n: 'Product texts', a: 'acc-work', order: [74, 'Write the texts of all products anew, and check each one.'], says: [[12, '1,900 of 4,100 texts are written. The checker sends back one of twenty.']], x: on('Reading what came back') },
      { n: 'Checker', a: 'acc-gemini', by: 'Product texts', says: [[4, 'Two texts name a wrong size.']], x: on('Reading texts 1,900 to 1,950') },
      { n: 'Sizes and colours', a: 'acc-work', by: 'Product texts', says: [[27, 'All sizes come from the stock table now.']], x: TERM },
    ]),
    w('two', [{ n: 'Compare two models', a: 'acc-personal', order: [152, 'Which model writes better texts for less money?'], says: [[66, 'The small one is as good for short texts, at a fifth of the price.']], x: APPC }]),
    w('gift', [{ n: 'Gift card used twice', a: 'acc-work', order: [48, 'A gift card can be used twice. Find out how.'], says: [[15, 'It happens when two pages are open. The test shows it.']], x: { ...TERM, state: 'needs_permission' }, items: [{ type: 'permission_request', requestId: 'r7', tool: 'Bash', input: { command: 'npm run try-cards -- --two-pages' } }] }]),
    w('tax', [{ n: 'Tax is rounded twice', a: 'acc-work', order: [83, 'Some bills are one cent too high.'], says: [[41, 'The tax is rounded once now. 1,200 old bills come out right.']], x: TERM }]),
    w('git', [{ n: 'Clean up old branches', a: 'acc-personal', order: [110, 'Which branches can go?'], says: [[104, 'Nineteen branches are merged and can go.']], x: TERM }]),
    w('accents', [{ n: 'Titles with accents', a: 'acc-gemini', order: [142, 'Search does not find titles with accents.'], says: [[90, 'Titles with accents are found now.']], x: TERM }]),
  ];
};
const sayUsual: [string, Id, Id, number, string][] = [['u1', 'texts-checker', 'texts-product-texts', 4, 'Two texts name a wrong size.'], ['u2', 'bill-bill-of-november', 'pics-old-pictures-to-cold-storage', 33, 'The old pictures cost 610 dollars a month.'], ['u3', 'bill-bill-of-november', 'texts-product-texts', 41, 'The calls to the model cost 210 dollars in November.'], ['u4', 'tax-tax-is-rounded-twice', 'texts-product-texts', 58, 'Say in no text that a price is without tax.']];

// His tasks on such a day (&tasks): the name of each, and with what the works in it begin. All others are in none.
const PLAN: Record<string, [name: string, works: string[]][]> = {
  lander: LANDER_PLAN,
  usual: [['AWS costs', ['pics', 'bill', 'serv']], ['AI pipeline', ['texts', 'two']], ['Checkout faults', ['gift', 'tax']]],
  full: [['Checkout before the sale', ['faults', 'cards']], ['Refunds', ['refunds', 'bills']], ['Delivery', ['delivery']], ['Night import', ['import', 'limits']], ['Words and letters', ['words', 'letters']], ['Search', ['titles', 'sort']]],
};
function inTasks(which: string, project: Project, works: readonly Work[], tasks: readonly Task[], chats: readonly Chat[]): Project {
  const plan = PLAN[which] ?? [];
  const inGroup: Record<string, Id> = {};
  plan.forEach(([, ids], i) => {
    for (const w of works) {
      if (!ids.includes(w.id)) continue;
      const task = tasks.find((t) => t.id === w.id);
      if (task) task.groupId = `t${i}`;
      else for (const q of w.who) inGroup[`chat:${chats.find((c) => c.name === q.n)!.id}`] = `t${i}`;
    }
  });
  return { ...project, groups: plan.map(([name], i) => ({ id: `t${i}`, name, at: null })), inGroup };
}

export function withAfarDay(data: DemoData, which: string, now = Date.now(), withTasks = false): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const works: Work[] = which === 'shape' ? shapeOf(ago) : which === 'nine' ? nineOf(ago) : which === 'usual' ? usualOf(ago) : which === 'lander' ? landerOf(ago) : [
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
  if (full) which = 'jobsday';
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
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name.toLowerCase().replaceAll(' ', '-')}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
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
      // One that has agents of its own, and these behind it.
      const both = (n: string | [string, string[]], k: number): ChatAgent[] => (typeof n === 'string' ? [agent(n, k, false)] : [{ ...agent(n[0], k, false), step: 'Running a subagent' }, ...n[1].map((own, j) => ({ ...agent(own, k + 10 * (j + 1), false), parentId: `${id}-a${k}`, startedAt: ago(8 - j) }))]);
      const chat: Chat = {
        ...base, id, name: q.n, accountId: q.a, projectId: w.project ?? 'p-shop', taskId: w.name ? w.id : null, parentId: q.by ? idOf(w, q.by) : (w.under ?? null), isCoder: !!q.coder, cwd, sessionId: `demo-${id}`, model: snap.state.accounts.find((a) => a.id === q.a)!.models[0]!.id,
        state: 'idle', waitingFor: null, step: null, agents: q.agents ? [...q.agents.flatMap(both), ...(q.done ?? []).map((n, k) => agent(n, k, true))] : undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, plan: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago((w.who[0]!.order?.[0] ?? 90) - i), lastTurnAt: ago(last), ...q.x,
      };
      const own = q.jobs && jobsOn(id, q.jobs, ago);
      if (own) {
        chat.agents = [...own.agents, ...(chat.agents ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        jobs.push(...own.jobs);
      }
      if (chat.state === 'waiting_for_chat') chat.waitingFor = idOf(w, w.who[1]!.n);
      const lines: [number, TranscriptItem][] = [...(q.order ? [[q.order[0], { type: 'user_text', text: q.order[1], from: 'user' } as TranscriptItem] as [number, TranscriptItem]] : []), ...(q.says ?? []).map(([m, text]): [number, TranscriptItem] => [m, { type: 'assistant_text', text } as TranscriptItem]), ...(q.items ?? []).map((it): [number, TranscriptItem] => [4, it]), ...(own?.lines ?? []), ...(q.talk ?? [])];
      if (q.tested) lines.splice(-1, 0, [last + 1, { type: 'tool_call', callId: `${id}-t`, name: 'Bash', input: { command: 'npm test' }, subagentOf: null }], [last + 1, { type: 'tool_result', callId: `${id}-t`, ok: true, text: 'Test Files  9 passed (9)\n     Tests  38 passed (38)' }]);
      if (own) lines.sort(([a], [b]) => b - a);
      const failed = q.failed ?? 'The connection to the copy of the shop was lost.';
      if (chat.state === 'crashed') lines.push([q.failed ? 21 : 31, { type: 'error', text: failed }]);
      lines.forEach(([m, item], n) => {
        chat.words = heard(chat.words, item, ago(m), n + 1);
        events.push({ type: 'transcript', event: { chatId: id, seq: n + 1, at: ago(m), item } });
      });
      if (chat.state === 'crashed') chat.words = { ...chat.words!, failed: { text: failed, at: ago(q.failed ? 21 : 31) } };
      if (q.order) messages.push({ id: `o-${id}`, from: 'user', to: id, kind: 'user', text: q.order[1], replyTo: null, status: 'delivered', reason: null, at: ago(q.order[0]) });
      if (q.words) chat.words = { ...chat.words!, ...q.words };
      chats.push(chat);
    });
    if (w.name) {
      tasks.push({ id: w.id, projectId: w.project ?? 'p-shop', name: w.name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${w.id}`, codeBranch: `task/${w.id}`, codeWorktreePath: cwd, coderChatId: idOf(w, w.who.find((q) => q.coder)!.n), suggestedBy: null, reason: null, log: [], createdAt: ago(w.who[0]!.order![0]), ...w.task });
      merges[w.id] = w.merge ?? { step: 'blocked', blocker: { text: 'Somebody is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } };
    }
  }
  const say = (id: string, from: string, to: string, min: number, text: string): Message => ({ id, from, to, kind: 'tell', text, replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  if (which === 'shape') messages.push(...say4.map((x) => say(...x)));
  else if (which === 'usual') messages.push(...sayUsual.map((x) => say(...x)));
  else if (which === 'lander') messages.push(...landerSays(ago));
  else if (which === 'nine') messages.push(...sayNine.map((x) => say(...x)));
  else if (withJobs) messages.push(...(full ? [...(withTasks ? [say('m6', 'letters-letters-to-shops', 'delivery-lead', 47, 'The letter needs the new delivery page.')] : []), say(...sayNine[2]!), say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.')] : []), say('m3', 'delivery-ui-engineer', 'delivery-lead', 4, 'Two lines for long addresses.'));
  else messages.push(say('m1', 'limits-lead', 'import-lead', 9, 'The import counts as one shop too: it may send 300 a minute.'), say('m2', 'refunds-reviewer', 'refunds-lead', 21, 'One case is missing: a card that was refunded in part before.'), say('m3', 'delivery-ui-engineer', 'delivery-lead', 4, 'Two lines for long addresses.'));
  const lander = which === 'lander';
  const shop: Project = { ...project('p-shop', lander ? 'Moon lander' : 'web-shop'), ...(jobs.length ? { jobs } : {}), ...(lander ? { free: LANDER_FREE } : {}) };
  const state = { ...snap.state, projects: [withTasks ? inTasks(full ? 'full' : which, shop, works, tasks, chats) : shop, ...(lander ? LANDER_PROJECTS.map(([id, name]) => project(id, name)) : [project('p-bot', 'help-bot')])], tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], ...(lander ? { limits: snap.state.limits.map((l) => (l.accountId === 'acc-gemini' ? { ...l, fiveHour: { ...l.fiveHour!, usedPct: 36 } } : l)) } : {}), rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges, ...(lander ? { screens: { 'fuel-fuel-implementer': fuelScreen } } : {}) };
}

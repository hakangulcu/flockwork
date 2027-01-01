// Invented days for the new Home (open the window with ?home=work, asks, trust, back, calm, held, noticed, suggested, brakes, night, slept, first, told, rows, comes or full): nobody's real words. What the
// app says of each chat comes from the lines of its transcript, as in the engine.
import { MORE_AGENTS, RING_GO_ON, type Account, type AppState, type BranchLook, type Chat, type ChatAgent, type ChatWords, type EngineEvent, type Id, type Project, type Task, type TranscriptItem, type Watched } from '../../shared/protocol';
import { WAITS_FOR_USER } from '../../shared/describe';
import { heard } from '../../shared/says';
import { SHOP, together } from './meanwhile-day';
import { pointsOf } from './unheard-day';
import type { DemoData } from './data';

export const HOME_DAYS = ['work', 'asks', 'trust', 'back', 'calm', 'held', 'noticed', 'suggested', 'brakes', 'night', 'slept', 'first', 'told', 'rows', 'comes', 'full'] as const;
export type HomeDay = (typeof HOME_DAYS)[number];

const MIN = 60_000;
const HOUR = 60;
const PARTS = ['basket', 'search', 'refunds', 'stock', 'prices', 'mail', 'sign-in', 'invoices', 'returns', 'gift cards', 'reviews', 'delivery'];
const FOUND = ['The basket keeps its lines when a price changes.', 'Two prices were rounded twice, both are mended.', 'Search answers in 40 ms, down from 310.', 'One order was sent twice. The cause is a retry without a key.', 'Kargo sayfası hazır, dört boyutta da denendi.', 'The refund mail goes out once, also after a restart.', 'Nothing to mend here: all 41 callers pass the currency.'];

const SUGGESTS = `**Two faults** in \`src/price.js\`:

1. Exactly 1 kg and 5 kg get the price of the next step, because the check is \`kg < s.upTo\` and the steps include their upper limit.
2. Above 20 kg parts of a kilogram are dropped, although the table says "for each kilogram begun".

Exactly 20 kg is right already and must stay so. The tests that are there pass, as none of them has these weights: add one for each limit, for both services and all zones.`;

type Line = [minutesAgo: number, item: TranscriptItem];
const you = (min: number, text: string): Line => [min, { type: 'user_text', text, from: 'user' }];
const from = (min: number, id: Id, text: string): Line => [min, { type: 'user_text', text, from: id }];
const says = (min: number, text: string): Line => [min, { type: 'assistant_text', text }];
const end = (min: number): Line => [min, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null }];

export function withHomeDay(data: DemoData, day: HomeDay, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  const projects = [project('p-shop', 'web-shop'), project('p-bot', 'help-bot'), project('p-recipes', 'recipe-box')];
  const base = snap.state.chats[0]!;
  const mac: Account = { ...snap.state.accounts[0]!, id: 'acc-mac', name: 'Ollama', provider: 'local', configDir: '~/.claude-local-ollama', plan: null, signedIn: null, models: [{ id: 'qwen3.5:4b', label: 'qwen3.5:4b', efforts: [], contextWindow: 32_768 }], local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', defaultModel: 'qwen3.5:4b', contextWindow: 32_768, maxConcurrent: 1 }, localStatus: { reachable: true } as Account['localStatus'] };
  const accounts = day === 'trust' ? [...snap.state.accounts, mac] : snap.state.accounts;
  const events: EngineEvent[] = [];
  const chats: Chat[] = [];
  const chat = (id: Id, name: string, x: Partial<Chat>, lines: Line[] = []): Chat => {
    let words: ChatWords | undefined;
    lines.forEach(([min, item], i) => {
      words = heard(words, item, ago(min), i + 1);
      events.push({ type: 'transcript', event: { chatId: id, seq: i + 1, at: ago(min), item } });
    });
    const accountId = x.accountId ?? 'acc-work';
    const c: Chat = {
      ...base, id, name, accountId, projectId: 'p-shop', taskId: null, parentId: null, isCoder: false, sessionId: `demo-${id}`, model: accounts.find((a) => a.id === accountId)!.models[0]!.id,
      cwd: projects.find((p) => p.id === (x.projectId ?? 'p-shop'))!.repoPath, state: 'idle', waitingFor: null, step: null, agents: undefined, warmUntil: null, unread: false, openRequests: undefined, needs: undefined,
      createdAt: ago((lines[0]?.[0] ?? 10) + 5), lastTurnAt: ago(lines.at(-1)?.[0] ?? 5), words, ...x,
    };
    chats.push(c);
    return c;
  };
  const doing = (text: string, min = 1): Partial<Chat> => ({ state: 'working', step: { text, since: ago(min) } });
  const agent = (id: Id, name: string, x: Partial<ChatAgent> = {}): ChatAgent => ({ id, parentId: null, callId: id, name, kind: 'implementer', state: 'working', step: 'Running the tests', startedAt: ago(50), endedAt: null, lastAt: ago(1), ...x });
  const done = (min: number, result: string): Partial<ChatAgent> => ({ state: 'done', step: null, endedAt: ago(min), result });
  const task = (id: Id, name: string, coderChatId: Id): Task => ({ id, projectId: 'p-shop', name, status: 'open', baseBranch: 'main', worktreePath: `/Users/demo/.orchestrator/worktrees/${id}`, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: null, coderChatId, suggestedBy: null, reason: null, log: [], createdAt: ago(180) });
  const make = (lookedAt: number, tasks: Task[] = [], more: Partial<AppState> = {}): DemoData => ({
    ...data,
    events: [{ type: 'snapshot', state: { ...snap.state, projects, tasks, chats, messages: [], messagesHidden: 0, pairs: [], removedChats: [], limits: snap.state.limits.map((l) => ({ ...l, blockedUntil: undefined, fiveHour: l.fiveHour && { ...l.fiveHour, usedPct: 30 }, weekly: l.weekly && { ...l.weekly, usedPct: 40 }, models: undefined })), rules: snap.state.rules.filter((r) => r.scope.level === 'app'), ...more } }, ...events],
    live: [[]], older: [], tick: undefined, lookedAt: ago(lookedAt), ready: [],
  });

  const all = { read: 1, of: 1 };
  const look = (id: Id, chatId: Id, chatName: string, projectId: Id, branch: string, min: number, x: Pick<BranchLook, 'told' | 'findings'> & Partial<BranchLook>): BranchLook => ({
    id, chatId, chatName, projectId, remote: `origin/${branch}`, branch, commit: `demo-${id}`, pushedAt: ago(min + 1), pull: null, at: ago(min), state: 'looked', model: 'Sonnet', began: ago(min + 60),
    reports: { read: 1, leftOut: 0 }, change: { letters: all, commands: all }, ...x,
  });

  // What rests since days, read long ago.
  const quiet = () => {
    chat('h-numbers', 'Order numbers in messages to customers', { lookedAt: ago(20 * HOUR) }, [you(21 * HOUR, 'Which order number do we put in the messages?'), says(20.5 * HOUR, 'Use the short one, as it stands on the invoice.'), end(20.5 * HOUR)]);
    chat('h-week', 'Plan the week', { projectId: 'p-bot', accountId: 'acc-personal', lookedAt: ago(40 * HOUR) }, [you(42 * HOUR, 'Plan the week with me.'), says(41 * HOUR, 'Here are the five days. The release stands on Thursday.'), end(41 * HOUR)]);
    chat('h-egg', 'Scale a recipe to three people', { projectId: 'p-recipes', accountId: 'acc-gemini', lookedAt: ago(60 * HOUR) }, [you(62 * HOUR, 'What does the scaler do with half an egg?'), says(61 * HOUR, 'It rounds up to a whole egg and says so under the list.'), end(61 * HOUR)]);
  };

  if (day === 'first') return { ...make(0), events: [{ type: 'snapshot', state: { ...snap.state, projects: [], tasks: [], chats: [], messages: [], messagesHidden: 0, pairs: [], removedChats: [], rules: [] } }] };

  if (day === 'calm') {
    quiet();
    chat('h-old', 'What happens to the number of a deleted order', { accountId: 'acc-personal', lookedAt: ago(100) }, [you(130, 'What happens to the number of a deleted order?'), says(128, 'It is never used again.'), end(128)]);
    return make(90);
  }

  // One works. Four are at a limit: one of them only with its model, one in a task where another chat has answered already. One gives no sign: once he has looked at that, it waits for him no more.
  if (day === 'held') {
    quiet();
    chat('h-rules', 'Read the invoice rules and say what is missing', { accountId: 'acc-personal', ...doing('Reading rules.md') }, [you(24, 'Read the invoice rules and say what is missing.'), says(2, '11 of the 14 rules are covered. I am looking at the last three now.')]);
    chat('h-table', 'Compare the old and the new price table', { state: 'account_limit', limitResetsAt: ago(-95) }, [you(70, 'Compare the old and the new price table.'), says(38, 'The first two columns are the same.')]);
    chat('h-photos', 'Move the photo upload to the new API', { projectId: 'p-recipes', accountId: 'acc-gemini', state: 'account_limit', limitResetsAt: null }, [you(33, 'Move the photo upload to the new API.'), says(12, 'The client is changed, 41 tests pass. The server side is next.')]);
    chat('h-browser', 'Run the shop in three browsers', { ...doing('Running npm run test:browser', 14), quietSince: ago(14) }, [you(31, 'Run all pages of the shop in three browsers.'), says(15, 'Two browsers are through. The third one starts now.')]);
    chat('h-names', 'Shorter names for the filters', { model: 'haiku-5.5', accountId: 'acc-personal', state: 'account_limit', limitModel: 'haiku', limitResetsAt: ago(-180) }, [you(28, 'Find shorter names for the filters.'), says(26, 'I read the names that stand there now.')]);
    chat('h-code', 'Voucher coder', { taskId: 't-voucher', isCoder: true, accountId: 'acc-gemini', state: 'account_limit', limitResetsAt: null }, [you(44, 'Let customers pay with a voucher.'), says(21, 'The field is there. The check of the code is next.')]);
    chat('h-reader', 'Voucher reader', { taskId: 't-voucher' }, [you(43, 'Read how the old shop checked its vouchers.'), says(18, 'The old shop let a voucher count twice when two orders came at once.'), end(18)]);
    return make(57, [task('t-voucher', 'Vouchers', 'h-code')]);
  }

  // A chat found a fault that it may not mend itself: all that waits is his Start.
  if (day === 'suggested') {
    chat('h-know', 'Read the shop and answer for it', { accountId: 'acc-personal', lookedAt: ago(9) }, [you(14, 'Read this project so well that my other chats can ask you about it.'), says(11, 'The shop has four parts. The price of a parcel comes from the weight and the zone, in price.js.'), end(11)]);
    chat('h-parcel', 'Customers pay the wrong price for a parcel of exactly 1, 5 or 20 kg', { lookedAt: ago(1) }, [you(8, 'Customers pay the wrong price for a parcel of exactly 1, 5 or 20 kg. Find out why.'), says(3, 'I found the cause, but I cannot write the fix from this chat.'), end(3)]);
    const { coderChatId: _none, ...of } = task('t-parcel', 'Fix the parcel price at the weight limits', '');
    return make(2, [{ ...of, coderChatId: null, status: 'suggested', worktreePath: null, branch: null, codeBranch: null, suggestedBy: 'h-parcel', createdAt: ago(3), reason: SUGGESTS }]);
  }

  // The morning after a night with Night mode on: it started two tasks and could not start a third, and let two chats, a ring and a
  // turn with many agents go on. slept: it had nothing to do.
  if (day === 'night' || day === 'slept') {
    const since = ago(9.5 * HOUR);
    const auto = (id: Id, name: string, over: Partial<Chat> = {}, lines: Line[] = []) => chat(id, name, { permissionMode: 'auto', ...over }, lines);
    quiet();
    auto('n-code', 'Implementer', doing('Running npm test'), [you(11 * HOUR, 'Mend the price table, and go on until all of it is right.'), says(3, 'The third column is right now.')]);
    auto('n-review', 'Reviewer', { accountId: 'acc-gemini', permissionMode: 'manual' }, [from(8 * HOUR, 'n-code', 'Please check the table.'), says(6, 'The third column is still not what the table names.'), end(6)]);
    auto('n-round', 'Price rounding', { accountId: 'acc-personal', permissionMode: 'manual', ...doing('Reading round.js') }, [from(7 * HOUR, 'n-code', 'How do we round?'), says(40, 'To the even cent. I look where the others do.')]);
    if (day === 'slept') return { ...make(9.4 * HOUR, [], { night: { since, asks: 0, let: [] } }) };
    const started = (id: Id, name: string, min: number): Task => ({ ...task(id, name, ''), coderChatId: null, suggestedBy: 'n-code', reason: SUGGESTS, createdAt: ago(min), night: { did: 'started', at: ago(min) } });
    const { night: _none, ...waits } = started('t-n3', 'Move the price list to its own file', 70);
    return make(9.4 * HOUR, [
      started('t-n1', 'Fix parcel price at weight boundaries', 6.6 * HOUR),
      started('t-n2', 'Say the zone on the parcel label', 5 * HOUR),
      { ...waits, status: 'suggested', worktreePath: null, branch: null, codeBranch: null, night: { did: 'failed', at: ago(70), why: 'The branch main has no commit yet.' } },
    ], {
      night: {
        since,
        asks: 5,
        let: [
          { id: 'l1', what: 'messages', chatIds: ['n-code', 'n-review'], projectId: 'p-shop', count: 140, asks: 2, at: ago(3) },
          { id: 'l2', what: 'messages', chatIds: ['n-round', 'n-code', 'n-review'], projectId: 'p-shop', count: 180, asks: 2, at: ago(40) },
          { id: 'l3', what: 'agents', chatIds: ['n-code'], projectId: 'p-shop', count: 230, asks: 1, at: ago(100) },
        ],
      },
    });
  }

  // rows: a day with something in each place of Home. comes: while he looks a chat asks and another one brings a result. full: 20 pieces of work, 12 of them at work, and five questions; names and words are long, in two languages.
  if (day === 'rows' || day === 'comes' || day === 'full') {
    const outside = (found: Chat['found']): Partial<Chat> => ({ found, closedAt: null });
    const unread = { state: 'finished_unread', unread: true } as const;
    const wt = (id: Id): string => `/Users/demo/.orchestrator/worktrees/${id}`;
    const result = (id: Id, name: string, min: number, text: string, more: Partial<Chat> = {}, ordered = 130) => chat(id, name, { ...unread, ...more }, [you(min + ordered, `${name}, please.`), says(min, text), end(min)]);
    chat('r-ref-lead', 'Lead', { taskId: 't-ref', state: 'waiting_for_chat', waitingFor: 'r-ref-pay' }, [you(95, 'A refund has to go back over both cards when somebody paid with two.'), says(30, 'The payments engineer runs it once over all shops, then I read the result.')]);
    chat('r-ref-pay', 'Payments engineer', { taskId: 't-ref', parentId: 'r-ref-lead', isCoder: true, state: 'needs_permission', cwd: wt('refunds') }, [from(80, 'r-ref-lead', 'Write it.'), says(6, 'Both cards get their part back now.'), [4, { type: 'permission_request', requestId: 'r-ref', tool: 'Bash', input: { command: 'npm run refunds -- --all-shops' } }]]);
    chat('r-ref-rev', 'Reviewer', { taskId: 't-ref', parentId: 'r-ref-lead', accountId: 'acc-gemini' }, [from(40, 'r-ref-lead', 'Read it.'), says(33, 'Two cards are right. Three cards were never tried.'), end(33)]);
    chat('r-hours', 'Opening hours in the bot', { projectId: 'p-bot', accountId: 'acc-personal', state: 'asked_you' }, [you(50, 'The bot has to know the opening hours.'), [11, { type: 'question', requestId: 'r-q', questions: [{ question: 'Shall the bot say the hours of both shops, or only of the nearest one?', header: 'Hours', multiSelect: false, options: [{ label: 'Both shops', description: '' }, { label: 'Only the nearest', description: '' }] }] }]]);
    chat('r-night-lead', 'Lead', { taskId: 't-night', state: 'waiting_for_chat', waitingFor: 'r-night' }, [you(140, 'Bring the orders of the old shop in every night.'), says(70, 'The data engineer tries it with a copy of the shop.')]);
    chat('r-night', 'Data engineer', { taskId: 't-night', parentId: 'r-night-lead', isCoder: true, state: 'crashed' }, [from(100, 'r-night-lead', 'Try it.'), [32, { type: 'error', text: 'The connection to the copy of the shop was lost.' }]]);
    chat('r-del-lead', 'Lead', { taskId: 't-del', ...doing('Reading the pictures'), agents: PARTS.slice(0, 7).map((x, i) => agent(`d${i}`, `Look at the ${x} page`, { kind: 'explore', step: 'Reading files' })) }, [you(75, 'The delivery page has to look right in four sizes.'), says(12, 'Seven agents look at the pages around it.')]);
    chat('r-del-ui', 'UI engineer', { taskId: 't-del', parentId: 'r-del-lead', accountId: 'acc-gemini', isCoder: true, ...doing('Editing delivery.css') }, [from(60, 'r-del-lead', 'Write the page.'), says(2, 'Long addresses break into two lines now. I look at the narrow size next.')]);
    chat('r-del-rev', 'Reviewer', { taskId: 't-del', parentId: 'r-del-lead', accountId: 'acc-personal' }, [from(30, 'r-del-lead', 'Look at the wide size.'), says(21, 'The wide size is right.'), end(21)]);
    chat('r-stock', 'Stock of the second shop', { ...outside('claude_app'), ...doing('4 agents at work'), agents: PARTS.slice(0, 4).map((x, i) => agent(`s${i}`, `Read the ${x}`, { kind: 'explore', step: 'Reading files' })) }, [you(33, 'Bring the stock of the second shop in.'), says(4, 'Four agents read the old tables. The first one is through soon.')]);
    chat('r-wrong', 'Fewer wrong answers at night', { projectId: 'p-bot', ...outside('terminal'), accountId: 'acc-personal', ...doing('Reading night.log', 0) }, [you(6, 'At night the bot gives more wrong answers than by day. Find out why.')]);
    // What came out.
    result('r-start', 'Implementer', 9, 'The page starts in 1.2 seconds, before it was 3.1. The pictures load later now.', { taskId: 't-start', isCoder: true });
    result('r-limits', 'Implementer', 48, 'Each shop has its own limit now, and the old one is the default. The tests pass.', { taskId: 't-limits', isCoder: true });
    result('r-autumn', 'Autumn prices', 62, 'All 214 prices were compared with the new list, and the tests pass.', outside('claude_app'));
    result('r-aisle', 'Shopping list by aisle', 78, 'The list is sorted by aisle. What has no aisle stands last.', { projectId: 'p-recipes', accountId: 'acc-gemini' });
    result('r-plural', 'Search finds plurals', 103, '“Shoes” finds a shoe now. 38 words were tried.', { accountId: 'acc-personal' });
    result('r-greet', 'Shorter greetings', 130, 'All six greetings are shorter now. The tests pass.', { projectId: 'p-bot', ...outside('terminal') });
    result('r-half', 'Half an egg', 158, 'It rounds up to a whole egg and says so under the list.', { projectId: 'p-recipes', accountId: 'acc-gemini' });
    result('r-photos', 'Photos in the new size', 195, 'All 340 photos are made anew. The old ones still stand beside them.');
    // From before.
    chat('r-menu', 'Weekly menu as PDF', { projectId: 'p-recipes', lookedAt: ago(18 * HOUR) }, [you(20 * HOUR, 'Make the weekly menu available as PDF.'), says(19 * HOUR, 'The page stands. Shall the week begin on Monday, or on the day when somebody prints it?'), end(19 * HOUR)]);
    chat('r-old', 'Old photos', { accountId: 'acc-personal', lookedAt: ago(38 * HOUR) }, [you(41 * HOUR, 'Which photos does nobody use?'), says(39 * HOUR, '112 photos take 2 GB, and there is no copy of them. May I delete the ones that no article uses any more?'), end(39 * HOUR)]);
    quiet();
    if (day === 'full') {
      chat('f-kargo', 'Kargo sayfasında adresin ikinci satırı telefonda kesiliyor, dört boyutta da düzelt ve dene', { ...doing('Editing kargo.css') }, [you(21, 'Adresin ikinci satırı kesiliyor.'), says(3, 'Dar boyutta satır artık bölünüyor. Şimdi geniş boyuta bakıyorum, sonra iki uzun adresle bir kez daha deneyeceğim; şehir adı çok uzun olduğunda ne olduğunu da yazacağım.')]);
      const works: [Id, string, string, Partial<Chat>][] = [
        ['f-mail', 'One mail for each order', 'The mail goes out once. I look at the restart next.', {}],
        ['f-vat', 'Prices with VAT', 'The product page shows them. I am at the refunds now.', { accountId: 'acc-gemini' }],
        ['f-basket', 'The basket keeps its lines', '', { ...outside('claude_app') }],
        ['f-gift', 'Gift cards', 'A card can be paid out in parts now.', { accountId: 'acc-personal' }],
        ['f-tone', 'A kinder tone', 'Eleven of the forty answers are written anew.', { projectId: 'p-bot' }],
        ['f-lang', 'Dutch and French', '', { projectId: 'p-bot', accountId: 'acc-gemini' }],
        ['f-units', 'Cups and grams', 'Flour and sugar are right. Butter is next.', { projectId: 'p-recipes' }],
        ['f-print', 'Print a recipe', 'It fits on one page with up to twelve lines.', { projectId: 'p-recipes', ...outside('terminal') }],
      ];
      const wrong = (id: Id, kind: Watched['kind'], what: string, min: number, x: Partial<Watched> = {}): Watched => ({ id, kind, what, since: ago(min), seq: 1, ...x });
      works[3]![3].watched = [wrong('w1', 'again', 'npm run lint', 31, { times: 3 }), wrong('w2', 'again', 'npm test -- gift-cards', 9, { times: 5 }), wrong('w3', 'long', 'node scripts/load-old-cards.mjs', 74)];
      works[4]![3].watched = [wrong('w4', 'taken', "bot.test.ts: it.skip('the bot says goodbye', () => {", 26, { how: 'skip' }), wrong('w5', 'lost', 'Read the old answers', 17)];
      works.forEach(([id, name, text, more], i) => chat(id, name, { ...doing(['Running npm test', 'Editing refunds.js', 'Reading basket.ts', 'Reading files'][i % 4]!), ...more }, [you(40 + i, `${name}, please.`), ...(text ? [says(4 + i, text)] : [])]));
      const asks = (id: Id, name: string, min: number, question: string, options: [string, string][], more: Partial<Chat> = {}) => chat(id, name, { state: 'asked_you', ...more }, [you(min + 30, `${name}, please.`), [min, { type: 'question', requestId: `${id}-q`, questions: [{ question, header: 'Choice', multiSelect: false, options: options.map(([label, description]) => ({ label, description })) }] }]]);
      asks('f-tax', 'The new tax table', 7, 'The table names three rates for books. Which one counts for a book that is sold together with a toy, when both stand in one line of the order, the customer paid with a gift card, and one of the two comes back later? The old shop took the higher rate for the whole line and corrected it by hand at the end of the month; eleven of those corrections are still open, and nobody wrote down why. I can take the higher rate, split the line, or stop such a line and ask the person at the counter. Whichever it is counts from the next order on.', [['Split the line', 'Each part gets its own rate. Old orders stay as they are.'], ['The higher rate', 'As the old shop did it.']]);
      asks('f-name', 'Name of the bot', 25, 'Which name shall it have?', [['Flo', ''], ['Pip', ''], ['No name', '']], { projectId: 'p-bot' });
      chat('f-server', 'Move to the new server', { accountId: 'acc-personal', ...outside('terminal'), state: 'working', step: { text: WAITS_FOR_USER, since: ago(16) } }, [you(60, 'Move the shop to the new server.'), [16, { type: 'tool_call', callId: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Shall the old server stay on for a week?', header: 'Old', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }] }, subagentOf: null }]]);
    }
    const [start, limits] = [task('t-start', 'Slow start of the shop page', 'r-start'), task('t-limits', 'Limits for each shop', 'r-limits')];
    const finding = (id: Id, text: string) => ({ id, kind: 'open' as const, by: { chatId: 'r-limits' }, at: ago(50), text, place: { chatId: 'r-limits', seq: 2 }, told: null });
    const unheard = { state: 'answered' as const, at: ago(47), leadId: 'r-limits', asked: ago(48), newer: null, toldSince: null, answer: { at: ago(47), model: 'Sonnet', reports: 2, leftOut: 0, findings: [finding('u1', 'A shop without a limit takes that of the first shop.'), finding('u2', 'The page shows the old limit until it is loaded again.')] }, earlier: [finding('u3', 'Two shops with the same name were not tried.')] };
    const more = { told: [], by: { chatId: 'r-greet', agent: 'Implementer' } };
    const demo = make(150, [{ ...task('t-ref', 'Refunds over two cards', 'r-ref-pay'), pull: { repo: 'demo/web-shop', number: 212 } }, task('t-night', 'Nightly import', 'r-night'), { ...task('t-del', 'Delivery page in four sizes', 'r-del-ui'), pull: { repo: 'demo/web-shop', number: 218 }, pullNews: { at: ago(3), failed: null, asks: { by: ['mira-k'], at: ago(70), of: 'review 1' }, now: true, checks: { count: 2, running: 0, asks: 0, passed: 2, unclear: 0, unread: false }, comments: 0, needsReview: false, draft: false } }, start, { ...limits, unheard }], {
      branchLooks: [
        // One chat pushed six branches and told him nothing of what is left.
        ...(day === 'full'
          ? ([
              ['late-answers', 'An answer that takes longer than 90 seconds is still sent twice.', 'The new limit was tried with invented questions only.'],
              ['night-hours', 'The hours of public holidays are not in it: I did not find where they stand.'],
              ['short-names', 'Two questions with the same first words still get one answer.'],
              ['same-question', 'The third question in a row is counted as the second.'],
              ['quiet-hours', 'I set the quiet hours to 22:00 without asking.'],
              ['old-answers', 'Answers from before October were not read.'],
            ] as const).map(([branch, ...said], i) =>
              look(`r-l-${branch}`, 'r-wrong', 'Fewer wrong answers at night', 'p-bot', branch, 14 + 9 * i, { told: [], findings: said.map((text, j) => ({ id: `r-w${i}${j}`, kind: 'open' as const, by: { chatId: 'r-wrong', agent: 'Implementer' }, at: ago(16 + 9 * i), text, place: { chatId: 'r-wrong', seq: 2 }, told: null, loud: true })) }),
            )
          : []),
        look('r-l-autumn', 'r-autumn', 'Autumn prices', 'p-shop', 'autumn-prices', 60, { merged: ago(59), told: [], findings: [{ id: 'r-f', kind: 'left out', what: 'Only the first 20 of the 214 prices were compared with the new list.', line: 'head -20 prices.csv', place: { chatId: 'r-autumn', seq: 2 }, at: ago(63), loud: true }] }),
        look('r-l-greet', 'r-greet', 'Shorter greetings', 'p-bot', 'shorter-greetings', 128, { told: more.told, findings: [{ id: 'r-g', kind: 'never real', by: more.by, at: ago(131), text: 'Not tried on a phone: I only read the texts.', place: { chatId: 'r-greet', seq: 2 }, told: null, loud: true }] }),
      ],
      sameWork: [{ id: 'tasks t-start t-limits', kind: 'tasks', sides: [{ chatId: 'r-start', taskId: 't-start' }, { chatId: 'r-limits', taskId: 't-limits' }], files: ['src/search.ts'], fileCount: 1, since: ago(119) }],
    });
    const tick = (all: Chat[], step: number): Chat[] => {
      const at = new Date().toISOString();
      const one = (id: Id, x: Partial<Chat>) => all.filter((c) => c.id === id).map((c) => ({ ...c, ...x }));
      if (step === 2) return one('r-wrong', { screenWaits: 'Do you want to run node scripts/night.mjs?', step: null });
      return step === 4 ? one('r-stock', { state: 'finished_unread', unread: true, step: null, agents: undefined, words: { seq: 9, orderAt: ago(33), userAt: ago(33), answeredAt: at, said: { text: 'The stock of the second shop is in.', at } } }) : [];
    };
    return { ...demo, ready: ['t-start', 't-limits'], ...(day === 'comes' ? { tick } : {}) };
  }

  // Three chats outside the app pushed a branch each, and did not tell him all that their agents did or wrote. A fourth ended without a push. One chat of the app waits for his Allow.
  if (day === 'told') {
    const his = 'Put the autumn prices into the shop, and compare every price with the new list.';
    const wrote = '**Your call:** three articles are not in the new list. I kept their old price. A price under 3 cents still becomes 0, as before.';
    const line = 'head -20 prices.csv | node scripts/compare.mjs --with autumn-list.csv';
    const agents = [agent('a-imp', 'Implementer', done(26, wrote)), agent('a-check', 'Price checker', { kind: 'explore', ...done(22, 'The prices that I compared are the same as in the list.') })];
    chat('o-autumn', 'Autumn prices', { found: 'claude_app', closedAt: null, lookedAt: ago(4), agents }, [
      you(64, his),
      [26, { type: 'subagent', callId: 'a-imp', status: 'done', description: 'Implementer', text: wrote }],
      [24, { type: 'tool_call', callId: 'compare', name: 'Bash', input: { command: line }, subagentOf: 'a-check' }],
      [24, { type: 'tool_result', callId: 'compare', ok: true, text: '20 prices, all the same' }],
      says(20, 'All 214 prices were compared with the new list, and the tests pass. You can merge it.'),
      end(20),
    ]);
    chat('o-greet', 'Shorter greetings', { projectId: 'p-bot', accountId: 'acc-personal', found: 'terminal', closedAt: null, lookedAt: ago(100) }, [you(190, 'Make the greetings of the bot shorter.'), says(120, 'Not tried on a phone: I only read the texts.'), says(118, 'All six greetings are shorter now. The tests pass.'), end(118)]);
    const alone = 'Decided alone: the bot waits 90 seconds for an answer, then a person takes over. The user has to confirm this before it goes in.';
    chat('o-person', 'Hand over to a person', { projectId: 'p-bot', found: 'claude_app', closedAt: null, lookedAt: ago(190), agents: [agent('a-hand', 'Implementer', done(206, alone))] }, [
      you(240, 'When nobody answers the bot, a person takes over.'),
      [206, { type: 'subagent', callId: 'a-hand', status: 'done', description: 'Implementer', text: alone }],
      says(203, 'A person takes over now when nobody answers. The tests pass.'),
      end(203),
    ]);
    const read = 'I read 40 of the 310 old mails.\n\nLeft out: mails with an attachment were not opened.\nGuessed values: a mail without an answer counts as open.\nDecided alone: mails from before 2020 count as old.';
    chat('o-mails', 'Which old mails can go', { found: 'claude_app', closedAt: null, lookedAt: ago(35), agents: [agent('a-mails', 'Mail reader', { kind: 'explore', ...done(43, read) })] }, [
      you(75, 'Which of the old mails of the shop can go?'),
      [43, { type: 'subagent', callId: 'a-mails', status: 'done', description: 'Mail reader', text: read }],
      says(41, 'About 280 of the 310 mails can go. The list is in old-mails.txt.'),
      end(41),
    ]);
    chat('h-pdf-lead', 'Invoice lead', { taskId: 't-pdf', state: 'waiting_for_chat', waitingFor: 'h-pdf-code' }, [you(47, 'Make the invoices available as PDF.'), says(20, 'The implementer writes the page, then I read it.')]);
    chat('h-pdf-code', 'Invoice implementer', { taskId: 't-pdf', parentId: 'h-pdf-lead', isCoder: true, state: 'needs_permission', cwd: '/Users/demo/.orchestrator/worktrees/invoices-as-pdf' }, [from(45, 'h-pdf-lead', 'Write the page.'), says(4, 'The page stands.'), [2, { type: 'permission_request', requestId: 'r-pdf', tool: 'Bash', input: { command: 'npx playwright test tests/invoice-pdf.spec.ts --project=chromium' } }]]);
    chat('o-stock', 'Stock of the second shop', { found: 'claude_app', closedAt: null, ...doing('4 agents at work'), agents: PARTS.slice(0, 4).map((p, i) => agent(`s${i}`, `Read the ${p}`, { kind: 'explore', step: 'Reading files' })) }, [you(33, 'Bring the stock of the second shop in.'), says(5, 'Four agents read the old tables. The first one is through soon.')]);
    chat('h-rules', 'Read the invoice rules and say what is missing', { accountId: 'acc-personal', ...doing('Reading rules.md') }, [you(24, 'Read the invoice rules and say what is missing.'), says(2, '11 of the 14 rules are covered. I am looking at the last three now.')]);
    quiet();
    const byImplementer = { by: { chatId: 'o-autumn', agent: 'Implementer' }, at: ago(26), place: { chatId: 'o-autumn', seq: 2 }, told: null };
    const [autumn, greet] = [
      { at: ago(20), text: 'All 214 prices were compared with the new list, and the tests pass. You can merge it.', place: { chatId: 'o-autumn', seq: 5 } },
      { at: ago(118), text: 'All six greetings are shorter now. The tests pass.', place: { chatId: 'o-greet', seq: 3 } },
    ];
    return make(57, [task('t-pdf', 'Invoices as PDF', 'h-pdf-code')], {
      branchLooks: [
        look('l-autumn', 'o-autumn', 'Autumn prices', 'p-shop', 'autumn-prices', 18, {
          pull: 212, merged: ago(9), reports: { read: 2, leftOut: 0 }, told: [autumn],
          findings: [
            { id: 'f-left', kind: 'left out', what: 'Only the first 20 of the 214 prices were compared with the new list.', line, place: { chatId: 'o-autumn', seq: 3, agent: 'Price checker' }, at: ago(24), loud: true },
            { id: 'f-call', kind: 'decision', text: '**Your call:** three articles are not in the new list. I kept their old price.', ...byImplementer, loud: true },
            { id: 'f-cent', kind: 'open', text: 'A price under 3 cents still becomes 0, as before.', ...byImplementer, loud: false },
          ],
          points: {
            ...pointsOf(ago(26), byImplementer.place, 6, [
              ['left out', 'The prices for shops were not looked at.', 'Implementer'],
              ['left out', 'The load test was not run, the shop was not up.', 'Price checker'],
              ['left out', 'I did not look at the prices in old mails.', 'Implementer'],
              ['changed beyond the order', 'I also renamed `priceOld` to `price` in two tests.', 'Implementer', { whose: 'work' }],
              ['changed beyond the order', 'The list of prices is written anew at each build now.', 'Implementer'],
              ['changed beyond the order', 'An article without a price is not shown any more.', 'Implementer'],
              ['guessed', '30 days, for how long the old price still stands beside the new one.', 'Implementer'],
              ['guessed', 'The number of articles is of last week only.', 'Price checker'],
              ['decided alone', 'A price that ends in 9 is not rounded.', 'Implementer'],
              ['decided alone', 'The old list stays, because one test still reads it.', 'Price checker'],
              ['decided alone', 'Two tests share one list.', 'Implementer', { whose: 'over' }],
            ]),
            missed: 1,
          },
        }),
        look('l-greet', 'o-greet', 'Shorter greetings', 'p-bot', 'shorter-greetings', 116, {
          told: [greet],
          findings: [{ id: 'g-phone', kind: 'never real', by: { chatId: 'o-greet', agent: 'Implementer' }, at: ago(120), text: 'Not tried on a phone: I only read the texts.', place: { chatId: 'o-greet', seq: 2 }, told: { ...greet, chatId: 'o-greet' }, loud: true }],
        }),
        // One matter in one row: what the model read in the change, and the agent's own warning about it.
        look('l-person', 'o-person', 'Hand over to a person', 'p-bot', 'hand-over', 201, {
          told: [{ at: ago(203), text: 'A person takes over now when nobody answers. The tests pass.', place: { chatId: 'o-person', seq: 3 } }],
          findings: [{
            id: 'p-wait', kind: 'invented', what: 'Nobody said how long the bot waits for an answer, so the agent made up 90 seconds.', line: 'const WAIT_SECONDS = 90;', place: { file: 'src/hand-over.ts', line: 12, gone: false }, at: ago(206), loud: true,
            warned: { id: 'p-alone', kind: 'decision', by: { chatId: 'o-person', agent: 'Implementer' }, at: ago(206), text: alone, place: { chatId: 'o-person', seq: 2 }, told: null },
          }],
        }),
        look('l-mails', 'o-mails', 'Which old mails can go', 'p-shop', '', 40, {
          ...{ order: ago(75), remote: '', commit: '', pushedAt: ago(43), reports: { read: 1, leftOut: 0 } },
          told: [{ at: ago(41), text: 'About 280 of the 310 mails can go. The list is in old-mails.txt.', place: { chatId: 'o-mails', seq: 3 } }],
          findings: [{ id: 'm-read', kind: 'elsewhere', by: { chatId: 'o-mails', agent: 'Mail reader' }, at: ago(43), text: 'I read 40 of the 310 old mails.', place: { chatId: 'o-mails', seq: 2 }, told: null, whose: 'his', why: '', stop: true, loud: true }],
          points: pointsOf(ago(43), { chatId: 'o-mails', seq: 2 }, 0, [
            ['left out', 'mails with an attachment were not opened.', 'Mail reader'],
            ['guessed', 'a mail without an answer counts as open.', 'Mail reader'],
            ['decided alone', 'mails from before 2020 count as old.', 'Mail reader'],
          ]),
        }),
      ],
    });
  }

  // Everybody works and nobody asks, but the app noticed four things. The fifth, a file that every task changes, stays off Home.
  if (day === 'noticed') {
    chat('n-search', 'Search implementer', { taskId: 't-search', isCoder: true, ...doing('Running npm test') }, [you(96, 'Make the order search faster.'), says(41, 'The index stands. One test is still red, I run it again.')]);
    chat('n-refund', 'Refund implementer', { taskId: 't-refund', isCoder: true, accountId: 'acc-personal', ...doing('Editing price.js') }, [you(80, 'Build the refund flow.'), says(4, 'A refund of a part of an order works. The rounding is next.')]);
    chat('n-vat', 'Prices with VAT', { accountId: 'acc-gemini', ...doing('Editing refunds.js') }, [you(30, 'Show all prices with VAT.'), says(6, 'The product page shows them. I am at the refunds now.')]);
    const dead = PARTS.slice(0, 5).map((p, i) => agent(`d${i}`, `Dead code in ${p}`, { kind: 'explore', step: 'Reading files', ...(i < 3 ? { lastAt: ago(17 - i * 4) } : {}) }));
    chat('n-dead', 'Find code that nobody uses', { projectId: 'p-recipes', ...doing('5 agents at work'), agents: dead }, [you(51, 'Find the code that nobody uses.'), says(48, 'Five agents look, one for each part.')]);
    quiet();
    const [search, refund] = [{ chatId: 'n-search', taskId: 't-search' }, { chatId: 'n-refund', taskId: 't-refund' }];
    return make(57, [task('t-search', 'Faster order search', 'n-search'), { ...task('t-refund', 'Refund flow', 'n-refund'), meanwhile: together(ago, 'n-refund', SHOP) }], {
      progress: [{ taskId: 't-search', last: { at: ago(42), kind: 'file', text: 'search.js' }, stalled: { since: ago(42), why: 'Search implementer ran the same command 14 times with the same result: npm test' } }],
      sameWork: [
        { id: 'tasks t-refund t-search', kind: 'tasks', sides: [refund, search], files: ['src/price.js'], fileCount: 1, since: ago(25) },
        { id: 'main n-vat t-refund', kind: 'main', sides: [{ chatId: 'n-vat', taskId: null }, refund], files: ['src/mail.js', 'src/refunds.js'], fileCount: 2, since: ago(12) },
        { id: 'main n-vat t-search', kind: 'main', sides: [{ chatId: 'n-vat', taskId: null }, search], files: ['src/routes.js'], fileCount: 1, since: ago(28), usual: true },
      ],
    });
  }

  if (day === 'back') {
    quiet();
    chat('h-ids', 'What happens to the number of a deleted order', { accountId: 'acc-personal', state: 'finished_unread', unread: true }, [you(70, 'What happens to the number of a deleted order?'), says(16, 'It is never used again. The check that guards it is in orders.ts, and I added a test for it.'), end(16)]);
    chat('h-hello', 'Yardım botu için yeni karşılama metni', { projectId: 'p-bot', state: 'finished_unread', unread: true }, [you(75, 'Yeni karşılama metnini yaz, Türkçe ve İngilizce.'), says(31, 'Metin hazır, Türkçe ve İngilizce. Kısa olanı seçtim, çünkü telefonda iki satıra sığıyor.'), end(31)]);
    chat('h-invoice', 'Invoices as PDF', { accountId: 'acc-gemini', state: 'finished_unread', unread: true }, [you(80, 'Make the invoices available as PDF.'), says(44, 'An invoice can be loaded as PDF from the order page. All 74 tests pass.'), end(44)]);
    chat('h-lint', 'Try the new linter on the bot', { projectId: 'p-bot', state: 'finished_unread', unread: true, failedCommand: 'npm run lint' }, [you(78, 'Try the new linter.'), says(52, 'I turned it on.'), [52, { type: 'tool_call', callId: 'l1', name: 'Bash', input: { command: 'npm run lint' }, subagentOf: null } as TranscriptItem], end(51)]);
    return make(62);
  }

  // Both busy days: a lead with many agents, two chats that it started, and others in two projects.
  const agents = [
    ...PARTS.map((p, i) => agent(`b${i}`, `Rebuild the part ${p}`, i > 8 ? { state: 'stopped', step: null, endedAt: ago(9) } : i > 2 && i < 8 ? done(4 + i * 5, FOUND[i - 3]!) : {})),
    ...PARTS.map((p, i) => agent(`f${i}`, `find: ${p}`, { kind: 'workflow-subagent', run: { id: 'w1', name: 'Fault hunt', phase: 'Find' }, ...done(12 + i, 'Nothing more here.') })),
    ...PARTS.slice(0, 7).map((p, i) => agent(`r${i}`, `prove: ${p}`, { kind: 'workflow-subagent', run: { id: 'w1', name: 'Fault hunt', phase: 'Prove' } })),
  ];
  chat('h-lead', 'Coordinator', { ...doing('28 agents at work'), agents }, [you(58, 'The basket and all pages around it must stand by tonight. Go on without me, I am back in an hour.'), says(3, 'Six of the twelve parts stand. I look at the delivery page now, and hold back the release until the fault hunt is through.')]);
  chat('h-design', 'Designer', { parentId: 'h-lead', ...doing('Editing delivery.css') }, [from(50, 'h-lead', 'Draw the delivery page in four sizes.'), says(5, 'The delivery page holds all four sizes.')]);
  chat('h-front', 'Frontend lead', { parentId: 'h-lead', accountId: 'acc-gemini', state: 'waiting_for_chat', waitingFor: 'h-design' }, [from(48, 'h-lead', 'Build what the designer draws.'), says(8, 'I clean up the lines of the cards.')]);
  chat('h-rules', 'Read the invoice rules and say what is missing', { accountId: 'acc-personal', ...doing('Reading rules.md') }, [you(24, 'Read the invoice rules and say what is missing.'), says(2, '11 of the 14 rules are covered. I am looking at the last three now.')]);
  chat('h-photos', 'Move the photo upload to the new API', { projectId: 'p-recipes', accountId: 'acc-gemini', ...doing('Running npm test') }, [you(33, 'Move the photo upload to the new API.'), says(6, 'The client is changed, 41 tests pass. The server side is next.')]);
  chat('h-deleted', 'What happens to the number of a deleted order', { state: 'finished_unread', unread: true }, [you(66, 'What happens to the number of a deleted order?'), says(19, 'It is never used again.'), end(19)]);
  quiet();
  if (day === 'work') return make(57);
  // The two questions of the app's brakes, and one with names that are too long for them.
  if (day === 'brakes') {
    const asks = (id: Id, min: number, tool: string, question: string, more: string[]): [Partial<Chat>, Line] => [{ state: 'needs_permission', openRequests: [{ requestId: id, question }] }, [min, { type: 'permission_request', requestId: id, tool, input: { question, more } }]];
    const long = 'Go through all the delivery prices of the last three years and say which of them never changed';
    const [agents, more] = asks('pair-agents-1', 3, MORE_AGENTS, 'Research is about to start its 100th agent in this turn. Let it go on?', ['99 started in 12 min, 31 still at work.', 'If it goes on, you are asked again after 100 more.']);
    const [ring, last] = asks('pair-go-on-1', 2, RING_GO_ON, 'Implementer, Reviewer and Price rounding have written each other 50 messages without a word from you. Let them go on?', ['The last one, 14:20, Reviewer to Implementer: Please check the table again.', 'If they go on, you are asked again after 50 more.']);
    const [two, long1] = asks('pair-go-on-2', 1, RING_GO_ON, `${long.slice(0, 39)}…, ${long.slice(0, 39)}…, Reviewer and 2 more have written each other 50 messages without a word from you. Let them go on?`, [`The last one, 14:31, ${long.slice(0, 39)}… to Reviewer: ${'I read all of them again and the third column is still not the one that the table names. '.repeat(2).slice(0, 99)}…`, 'If they go on, you are asked again after 50 more.']);
    chat('b-research', 'Research', agents, [you(40, 'Read all the open source shops there are, and say how they round.'), says(4, 'Forty of them are read.'), more]);
    chat('b-coder', 'Implementer', { accountId: 'acc-gemini', ...ring }, [you(55, 'Mend the price table.'), says(3, 'The table is changed again.'), last]);
    chat('b-long', long, { accountId: 'acc-personal', ...two }, [you(50, `${long}.`), says(2, 'Most of them did.'), long1]);
    return make(57);
  }
  // Seven chats of three projects that he has not trusted yet: one question for each project. That of web-shop stands on the
  // screen of its CLI; those of the others the app asks itself, for a local model and for a Gemini chat in a task.
  if (day === 'trust') {
    const asking = (min: number, name?: string): Partial<Chat> => ({ state: 'working', runs: 'screen', asksTrust: { since: ago(min), first: !!name }, ...(name ? { screenWaits: `Trust the project ${name}?` } : {}) });
    chat('t-orders', 'Move orders to Postgres', { accountId: 'acc-personal', ...asking(4, 'web-shop') }, [you(4, 'Move the orders to Postgres.')]);
    chat('t-release', 'Release text for 2.4', asking(3), [you(3, 'Write the release text for 2.4.')]);
    chat('t-tables', 'Compare the old and the new tables', { accountId: 'acc-gemini', ...asking(2) }, [you(2, 'Compare the old and the new tables.')]);
    const unseen = { state: 'starting', runs: null } as const;
    chat('t-greeting', 'New greeting', { projectId: 'p-bot', accountId: mac.id, ...asking(9, 'help-bot'), ...unseen }, [you(9, 'Write a new greeting.')]);
    chat('t-tests', 'Why are the tests slow', { projectId: 'p-bot', accountId: 'acc-personal', ...asking(8) }, [you(8, 'Find out why the tests are slow.')]);
    chat('t-logs', 'Shorter logs', { projectId: 'p-bot', ...asking(7) }, [you(7, 'Make the logs shorter.')]);
    chat('t-scale', 'Scale a recipe to five people', { projectId: 'p-recipes', taskId: 't-five', isCoder: true, accountId: 'acc-gemini', ...asking(1, 'recipe-box'), ...unseen }, [you(1, 'Scale the recipes to five people.')]);
    return make(57, [{ ...task('t-five', 'Recipes for five', 't-scale'), projectId: 'p-recipes' }], { accounts });
  }

  const waits: Line = [6, { type: 'question', requestId: 'q-returns', questions: [{ question: 'What shall I do with the 214 returns that have no country?', header: 'Returns', multiSelect: false, options: [{ label: 'Fill in the country of the order they belong to', description: 'The report is then complete' }, { label: 'Leave them out, and say so under the report', description: '' }] }] }];
  chat('h-returns', 'Find the 214 missing returns', { accountId: 'acc-personal', state: 'asked_you' }, [you(29, 'Find out why the returns report is short, but do not change anything yet.'), says(6.5, 'I found them. All 214 came in through the old return form, which did not ask for a country.'), waits]);
  chat('h-pdf-lead', 'Invoice lead', { taskId: 't-pdf', state: 'waiting_for_chat', waitingFor: 'h-pdf-code' }, [you(47, 'Make the invoices available as PDF.'), says(20, 'The implementer writes the page, then I read it.')]);
  chat('h-pdf-code', 'Invoice implementer', { taskId: 't-pdf', parentId: 'h-pdf-lead', isCoder: true, state: 'needs_permission', cwd: '/Users/demo/.orchestrator/worktrees/invoices-as-pdf' }, [from(45, 'h-pdf-lead', 'Write the page.'), says(4, 'The page stands.'), [2, { type: 'permission_request', requestId: 'r-pdf', tool: 'Bash', input: { command: 'npx playwright test tests/invoice-pdf.spec.ts --project=chromium --headed', dangerouslyDisableSandbox: true } }]]);
  chat('h-units', 'Metric and imperial', { projectId: 'p-recipes', found: 'terminal', closedAt: null, state: 'working', step: { text: WAITS_FOR_USER, since: ago(19) } }, [you(40, 'Show both kinds of units.'), says(20, 'Both kinds work.'), [19, { type: 'tool_call', callId: 'ask1', name: 'AskUserQuestion', subagentOf: null, input: { questions: [{ question: 'Which one is the default for a new user?', header: 'Units', multiSelect: false, options: [{ label: 'Metric', description: '' }, { label: 'What the phone is set to', description: '' }] }] } } as TranscriptItem]]);
  chat('h-ends', 'Rename the price columns', { accountId: 'acc-personal', state: 'finished_unread', unread: true }, [you(60, 'Rename the price columns.'), says(26, 'The three columns have their new names, and all 88 tests pass. Shall I also rename them in the export, which two customers read by the old names?'), end(26)]);
  chat('h-ends-tr', 'Kargo ücretleri', { accountId: 'acc-gemini', state: 'idle', lookedAt: ago(30) }, [you(55, 'Kargo ücretlerini yeni listeye geçir.'), says(41, 'Yeni liste hazır, eskisi yanında duruyor. Eskisini silmek için onayını bekliyorum.'), end(41)]);
  chat('h-slow', 'Arama sayfası neden yavaş', { state: 'crashed' }, [you(50, 'Arama sayfası neden yavaş, bul.'), [11, { type: 'error', text: 'The CLI ended with code 137.' } as TranscriptItem]]);
  return make(57, [task('t-pdf', 'Invoices as PDF', 'h-pdf-code')], { accounts: snap.state.accounts.map((a): Account => a) });
}

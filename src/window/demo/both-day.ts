// A question with two answers that the user cannot choose between yet, and the two tasks that came of it (?both=<name>): before the
// press, each reason why it cannot be done, each step while it is made, and the pair afterwards. &on=<what is open at the right>.
// &led=0: nobody leads the chat that asked. Every name and word here is made up.
import type { BothWhy, Chat, ChatAgent, ChatBoth, EngineEvent, FileDiff, FinishBlocker, Id, IsoTime, MergeState, Message, MixState, Project, Task, TaskPair, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { answerName, toldTwin } from '../../shared/both';
import { heard } from '../../shared/says';
import type { Thing } from '../side/thing';
import type { DemoData } from './data';
import { OFF, demoMix } from './mix';

const MIN = 60_000;
export const QUESTION = 'both-q';
const ASKED = 'The cart opens from the header now. Dialog or side panel?';
const OPTIONS = [
  { label: 'Dialog (Recommended)', description: 'Opens over the page and closes with Esc. The page behind it stands still.' },
  { label: 'Side panel', description: 'Slides in at the right. The page stays in use beside it.' },
];
// lander: both are done, as at rest, in the other invented project: chats that build the software of a lander for the Moon.
const LANDER = {
  project: { id: 'p-lander', name: 'Moon lander', folder: 'moon-lander', other: { id: 'p-mechanic', name: 'Night mechanic', folder: 'night-mechanic' } },
  name: 'Softer touchdown',
  slugs: ['softer-touchdown', 'softer-touchdown-airbags'],
  order: 'It touches down too hard. Build something that takes the blow.',
  asked: 'Legs or airbags?',
  header: 'Landing',
  options: [
    { label: 'Legs (Recommended)', description: 'Four legs that give way a little. It stands upright and can start again.' },
    { label: 'Airbags', description: 'It drops the last metres and bounces until it lies still.' },
  ],
  came: [
    'It lands on four legs that give way when they touch the ground. It stood upright after every landing in the tests, so it can start again.\n\nOne thing to know: the legs break above 3\u00a0m/s.',
    'It drops the last metres onto airbags. A hard landing does no harm: nothing broke, even at 12\u00a0m/s.\n\nOne thing to know: with airbags it bounces twice, up to 4\u00a0m, and it can come to rest on its side.',
  ],
  parts: ['legs', 'airbags'],
  code: (part: string) => `src/parts/${part}.js`,
  test: (part: string) => `test/${part}.test.js`,
  runs: 'npm test -- landing',
  late: 'src/page/scene.js',
  first: { read: 'src/lander.js', edits: ['src/control/brake.js', 'src/control/touch.js'], said: 'It knows now when it touches the ground, and how hard. What is left is the part that takes the blow.' },
  ready: 'It is ready: it lands on four legs.',
  changed: [
    [['src/parts/legs.js', 118, 0], ['src/control/brake.js', 6, 1], ['src/page/scene.js', 9, 2], ['test/legs.test.js', 64, 0]],
    [['src/parts/airbags.js', 141, 0], ['src/control/brake.js', 31, 24], ['src/control/touch.js', 12, 8], ['src/page/scene.js', 40, 31], ['src/lander.js', 18, 9], ['src/page/replay.js', 7, 5], ['src/sight/ground.js', 7, 5], ['test/airbags.test.js', 71, 0], ['test/brake.test.js', 6, 6]],
  ],
  beside: {
    task: ['One engine out', 'one-engine-out'],
    lead: ['When an engine dies on the way down, it must still land.', 'It turns over, because the others push on as before. Implementer mends it.'],
    coder: ['Keep it level with the engines that are left', 'Nine of eleven cases pass. The last two are on a slope.'],
    runs: 'Running npm test -- engines',
    slow: ['Why is the replay slow', 'The replay is slow since Monday. Find out why.', 'It read the whole log for every picture. Now it reads it once: 40 ms and not 310 ms.'],
  },
};
const FIVE = [...OPTIONS, { label: 'A small list under the icon', description: 'Three lines and the sum. The basket page has the rest.' }, { label: 'The basket page', description: 'As today, only faster.' }, { label: 'Nothing on the phone', description: 'The header there has no room for it.' }];
const FOUR = [
  { label: 'Dialog (Recommended)', description: 'Opens over the page and closes with Esc. The page behind it stands still, and the keyboard goes back to the icon afterwards.' },
  { label: 'Side panel', description: 'Slides in at the right, and the page stays in use beside it. Under 900 px it takes the whole width, as on the phone.' },
  { label: 'A small list under the icon', description: 'Shows the last three lines and the sum. For everything else one goes on to the basket page, which stays as it is.' },
  { label: 'The basket page, only faster', description: 'Nothing opens over the page. The basket page is loaded when the pointer comes near the icon, so that it stands there at once.' },
];
const LONG_ASKED = 'Sepet artık başlıktan açılıyor. Ürün sayfasında, arama sonuçlarında ve ödeme adımında aynı yoldan mı açılsın, yoksa ödeme adımında müşteri formu kaybetmesin diye başka bir yoldan mı?';
const LONG = [
  { label: 'Her sayfada aynı pencere, ödeme adımında da (Önerilen)', description: 'Müşteri tek bir yol öğrenir. Ödeme formunda yazdıkları pencerenin arkasında durur ve kapatınca geri gelir.' },
  { label: 'Ödeme adımında yandan açılan bölüm, öbür sayfalarda pencere', description: 'Form her zaman görünür kalır, ama iki ayrı yol çizilir ve denenir.' },
];

// Before both have their answer: what the chat says of its question.
const BEFORE: Record<string, (ago: (min: number) => IsoTime) => Omit<ChatBoth, 'requestId'> | undefined> = {
  soon: () => undefined, // the engine has not looked yet
  ask: () => ({ can: true }),
  task: (ago) => ({ can: true, making: { since: ago(0.7), step: 'task' } }),
  files: (ago) => ({ can: true, making: { since: ago(0.8), step: 'files' } }),
  chat: (ago) => ({ can: true, making: { since: ago(0.9), step: 'chat' } }),
  answer: (ago) => ({ can: true, making: { since: ago(1), step: 'answer' } }),
  failed: (ago) => ({ can: true, failed: { at: ago(0.5), says: 'npm ci ended with code 1 in its folder.' } }),
  short: () => ({ can: true }), // the answers stand on the card of the map
  four: () => ({ can: true }),
  five: () => ({ can: true }),
  long: () => ({ can: true }), // Turkish, with long names
};
export const WHY: Record<BothWhy, string> = {
  provider: 'Only a chat of Claude can be copied.',
  coder: 'This chat does not write the code of a branch.',
  parts: 'It asks more than one thing.',
  options: 'There are no two answers to choose from.',
  agents: 'Its agent "Read the header" is still at work.',
  busy: '"Reviewer" is still at work in this branch.',
  pair: 'This branch is one of two already.',
  trust: 'You have not trusted this project yet.',
  session: 'This chat has no session yet that could be copied.',
  account: 'Claude Work is used up until 16:40.',
  rules: "Your company's rules do not allow this model.",
};
// Afterwards: how each of the two stands. work: both at work; half: the first is done; rest: both are; bad: the first failed; again: the second asks;
// more: other tasks are ready beside them; turkish: both are done, with long names; loses: the second holds work that is nowhere else;
// left: an agent of the first warned of something before the question, and the second ended with a question; none: the second changed nothing.
export const PAIRS = ['work', 'half', 'rest', 'lander', 'bad', 'again', 'more', 'turkish', 'loses', 'left', 'none'] as const;
export const BOTH_DAYS = [...Object.keys(BEFORE), ...Object.keys(WHY), ...PAIRS];

type Line = [min: number, item: TranscriptItem];
export function withBothDay(data: DemoData, which: string, now = Date.now(), { led = true } = {}): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number): IsoTime => new Date(now - min * MIN).toISOString();
  const two = PAIRS.some((p) => p === which);
  const why = Object.hasOwn(WHY, which) ? (which as BothWhy) : undefined;
  const turkish = which === 'long' || which === 'turkish';
  const moon = which === 'lander' ? LANDER : null;
  const options = moon ? moon.options : turkish ? LONG : which === 'five' ? FIVE : which === 'four' ? FOUR : which === 'short' ? OPTIONS.map((o) => ({ label: answerName(o.label), description: '' })) : OPTIONS;
  const question = moon ? moon.asked : turkish ? LONG_ASKED : ASKED;
  const asked = two ? 214 : 3; // minutes ago
  const base = snap.state.chats[0]!;
  const at = moon?.project ?? { id: 'p-shop', name: 'web-shop', folder: 'web-shop', other: { id: 'p-bot', name: 'help-bot', folder: 'help-bot' } };
  const project: Project = { id: at.id, name: at.name, repoPath: `/Users/demo/code/${at.folder}`, baseBranch: 'main', setupCommand: 'npm ci', copyFiles: [] };
  const bot: Project = { ...project, id: at.other.id, name: at.other.name, repoPath: `/Users/demo/code/${at.other.folder}` };
  const folder = (name: string): string => `/Users/demo/.orchestrator/worktrees/${at.folder}/${name}`;
  const slugs = moon?.slugs ?? ['cart-from-the-header', 'cart-from-the-header-side-panel'];
  const [first, second] = [folder(slugs[0]!), folder(slugs[1]!)];
  const [code, test, runs] = moon ? [moon.code, moon.test, moon.runs] : [(part: string) => `src/cart/${part}.tsx`, (part: string) => `test/${part}.test.tsx`, 'npm test -- cart'];
  const lines: EngineEvent[] = [];
  const chat = (id: Id, name: string, on: 'acc-work' | 'acc-personal' | 'acc-gemini', more: Partial<Chat>, told: Line[]): Chat => {
    lines.push(...told.map(([min, item], i): EngineEvent => ({ type: 'transcript', event: { chatId: id, seq: i + 1, at: ago(min), item } })));
    const words = told.reduce<Chat['words']>((w, [min, item], i) => heard(w, item, ago(min), i + 1), undefined);
    return {
      ...{ ...base, id, name, accountId: on, projectId: project.id, taskId: null, parentId: null, isCoder: false, cwd: project.repoPath, sessionId: `demo-${id}`, model: snap.state.accounts.find((a) => a.id === on)!.models[0]!.id },
      ...{ state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words, found: null, closedAt: null, openElsewhere: false, createdAt: ago(asked + 30), lastTurnAt: ago(told.at(-1)?.[0] ?? 1) },
      ...more,
    };
  };
  const orders = (text: string, from: Id | 'user' | 'app' = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
  const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const over: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 61_000, outputTokens: 5_400 };
  const asks = (requestId: string, header: string, text: string, answers: UserQuestion['options']): TranscriptItem => ({ type: 'question', requestId, questions: [{ header, question: text, multiSelect: false, options: answers }] });
  const doing = (text: string, min = 2): Partial<Chat> => ({ state: 'working', step: { text, since: ago(min) } });
  let calls = 0;
  const did = (min: number, tool: string, input: unknown, text = 'ok', ok = true, diffs?: FileDiff[]): Line[] => {
    const callId = `b${++calls}`;
    return [[min, { type: 'tool_call', callId, name: tool, input, subagentOf: null }], [min - 0.1, { type: 'tool_result', callId, ok, text, ...(diffs ? { diffs } : {}) }]];
  };
  const edit = (min: number, file: string, plus: number): Line[] => did(min, 'Edit', { file_path: file }, '', true, [{ path: file, created: false, truncated: false, hunks: [{ oldStart: 1, newStart: 1, lines: Array.from({ length: plus }, () => '+line') }] }]);
  // What one of the two did after the answer. late: it changed a file after its last run of the tests.
  const builds = (dir: string, part: string, end: number, said: string, late: boolean): Line[] => [
    ...edit(end + 60, `${dir}/${code(part)}`, 40),
    ...edit(end + 40, `${dir}/${test(part)}`, 30),
    ...did(end + 20, 'Bash', { command: runs }, '1 failed', false),
    ...edit(end + 14, `${dir}/${code(part)}`, 9),
    ...did(end + 8, 'Bash', { command: 'npm run typecheck && npm test' }, ' Test Files  34 passed (34)\n      Tests  431 passed (431)\n   Duration  38 s'),
    ...(late ? edit(end + 5, `${dir}/${moon?.late ?? 'src/header/header.css'}`, 12) : []),
    ...did(end + 3, 'Bash', { command: `git commit -am "${part}"` }, `[task ${part}] 4 files changed`),
    [end + 1, says(said)],
    [end + 1, over],
  ];

  const both = !two ? (why ? { can: false, why, says: WHY[why] } : BEFORE[which]?.(ago)) : undefined;
  const order = moon ? moon.order : turkish ? 'Sepeti her sayfadan, başlıktan açabilelim. Telefonda bugünkü sepet sayfası kalsın.' : 'Let people open the cart from the header on every page. Keep the basket page on the phone.';
  const came = moon ? moon.came : turkish
    ? ['Sepet her sayfada aynı pencerede açılıyor. Ödeme adımında yazılanlar yerinde duruyor; pencere kapanınca imleç kaldığı alana dönüyor.\n\nBir şey kaldı: çok dar ekranlarda pencere klavyenin altında kalıyor.', 'Ödeme adımında sepet yandan açılıyor ve form görünür kalıyor. Öbür sayfalarda pencere var.\n\nİki yol olduğu için denemeler de iki kat: 12 yeni deneme yazdım.']
    : ['The cart opens as a dialog on every page. Esc and a press beside it close it, and the keyboard goes back to the icon. It shows the same lines as the basket page, so prices and vouchers are the same.\n\nOne thing to know: at checkout it covers the sum while it is open.', 'The cart slides in at the right, and the page stays in use beside it. Under 900 px it takes the whole width.\n\nThe header had a fixed width, which I had to take out on all pages. I looked at six of them; I did not open the help pages.'];
  const one = chat('b-one', 'Implementer', 'acc-work', {
    ...{ taskId: 'b-cart', cwd: first, parentId: led ? 'b-lead' : null, isCoder: true },
    ...(!two ? { state: 'asked_you', openRequests: [{ requestId: QUESTION, question }], ...(both ? { both: { requestId: QUESTION, ...both } } : {}) } : which === 'work' ? doing('Editing CartDialog.tsx') : which === 'bad' ? { state: 'crashed' } : {}),
  }, [
    [asked + 28, orders(order, led ? 'b-lead' : 'user')],
    ...did(asked + 26, 'Read', { file_path: `${first}/${moon?.first.read ?? 'src/header/Header.tsx'}` }),
    ...edit(asked + 18, `${first}/${moon?.first.edits[0] ?? 'src/cart/useCart.ts'}`, 14),
    ...edit(asked + 14, `${first}/${moon?.first.edits[1] ?? 'src/header/CartIcon.tsx'}`, 22),
    ...did(asked + 9, 'Bash', { command: runs }, '      Tests  38 passed (38)'),
    [asked + 1, says(moon ? moon.first.said : turkish ? 'Simge ve sayısı başlıkta duruyor, sepet verisi tek bir yerden geliyor. Açılan bölümün kendisi kaldı.' : 'The icon with its count stands in the header, and the cart has one source now. What is left is the part that opens.')],
    [asked, asks(QUESTION, moon ? moon.header : turkish ? 'Sepet' : 'Cart', question, options)],
    ...(!two ? [] : ([[asked - 0.3, { type: 'question_answered', requestId: QUESTION, text: options[0]!.label }], ...(which === 'work' ? [...edit(20, `${first}/src/cart/CartDialog.tsx`, 40), [6, says('The dialog opens on every page. I look at the keyboard now: where it goes when the dialog shuts.')]] : which === 'bad' ? [...edit(100, `${first}/src/cart/CartDialog.tsx`, 40), [70, says('The dialog opens. I write its tests now.')], [62, { type: 'error', text: 'The CLI ended by itself (exit code 137)' }]] : builds(first, moon?.parts[0] ?? 'CartDialog', 21, came[0]!, false))] as Line[])),
  ]);
  const works = two && one.state === 'working';
  const lead = chat('b-lead', 'Lead', 'acc-work', { taskId: 'b-cart', cwd: first, createdAt: ago(asked + 40), ...(two && !works ? {} : { state: 'waiting_for_chat', waitingFor: one.id }) }, [
    [asked + 40, orders(order)],
    [asked + 29, says('I gave the work to Implementer, and Reviewer looks at it at the end.')],
    ...((two && !works ? [[21, says(moon ? moon.ready : turkish ? 'Hazır: sepet her sayfada aynı pencerede açılıyor.' : 'It is ready: the cart opens as a dialog on every page.')], [21, over]] : []) as Line[]),
  ]);
  const width = 'The panel is 420 px wide. Shall people be able to drag it wider?';
  const twin = chat('b-two', 'Implementer 2', 'acc-work', { taskId: 'b-cart2', cwd: second, isCoder: true, createdAt: ago(asked), ...(which === 'work' || which === 'half' ? doing('Running npm test -- cart') : which === 'again' ? { state: 'asked_you', openRequests: [{ requestId: 'both-q2', question: width }], both: { requestId: 'both-q2', can: false, why: 'pair', says: WHY.pair } } : {}) }, [
    [asked, orders(toldTwin({ question, options: options.map((o) => o.label), here: 1, there: 0, folder: second, branch: `task/${slugs[1]}`, first, at: '10:42' }), 'app')],
    ...((which === 'work' || which === 'half' || which === 'again'
      ? [...edit(30, `${second}/src/cart/CartPanel.tsx`, 60), [9, says('The panel stands. The header has a fixed width that is in its way: I take it out on all pages.')], ...(which === 'again' ? [[4, asks('both-q2', 'Width', width, [{ label: 'Yes', description: '' }, { label: 'No', description: '' }])]] : [])]
      : builds(second, moon?.parts[1] ?? 'CartPanel', 8, `${came[1]!}${which === 'left' ? '\n\nShall I open the help pages too?' : ''}`, true)) as Line[]),
  ]);
  // Others at work beside them, so that the map and Home are what they are on a day.
  const agents = Array.from({ length: 8 }, (_, i) => ({ id: `b-part${i}`, parentId: null, callId: `b-part${i}`, name: `Read part ${i + 1}`, kind: 'Explore', state: i < 3 ? 'done' : 'working', step: i < 3 ? null : 'Searching the code', result: i < 3 ? 'Two files that nobody imports' : undefined, startedAt: ago(9), endedAt: i < 3 ? ago(3) : null, lastAt: ago(1) }) as ChatAgent);
  const by = moon?.beside ?? {
    task: ['Refunds over two cards', 'refunds'],
    lead: ['Refunds fail for orders that were paid with two cards. Find out why and mend it.', 'The refund reads only the first card. Implementer mends it.'],
    coder: ['Split the amount over all cards', 'Nine of eleven cases pass. The last two are about cents.'],
    runs: 'Running npm test -- refunds',
    slow: ['Arama sayfası neden yavaş', 'Arama sayfası pazartesiden beri yavaş. Nedenini bul.', 'Sayfa her satır için veritabanına bir kez soruyordu. Şimdi bir kez soruyor: 310 ms yerine 40 ms.'],
  };
  const beside = [
    ...(which === 'busy' ? [chat('b-rev', 'Reviewer', 'acc-gemini', { taskId: 'b-cart', cwd: first, ...(led ? { parentId: 'b-lead' } : {}), ...doing('Reading Header.tsx') }, [[8, orders('Look at the header', led ? 'b-lead' : 'user')], [2, says('Two things in the header so far.')]])] : []),
    chat('b-refunds', 'Lead', 'acc-personal', { taskId: 'b-ref', state: 'waiting_for_chat', waitingFor: 'b-refunds2', createdAt: ago(130) }, [[130, orders(by.lead[0]!)], [120, says(by.lead[1]!)]]),
    chat('b-refunds2', 'Implementer', 'acc-gemini', { taskId: 'b-ref', parentId: 'b-refunds', isCoder: true, createdAt: ago(119), ...doing(by.runs) }, [[119, orders(by.coder[0]!, 'b-refunds')], [7, says(by.coder[1]!)]]),
    chat('b-dead', 'Find dead code', 'acc-work', { agents, createdAt: ago(12), ...doing('Reading the reports of its agents') }, [[12, orders('Find code that nobody uses.')], [2, says('Three of eight parts are read.')]]),
    chat('b-slow', by.slow[0]!, 'acc-personal', { createdAt: ago(200) }, [[200, orders(by.slow[1]!)], [96, says(by.slow[2]!)], [96, over]]),
  ];
  const others = which === 'more' ? (['Dark mode', 'Related products'] as const).map((name, i) => ({ id: `b-more${i}`, name, chat: chat(`b-more${i}-code`, 'Implementer', 'acc-work', { taskId: `b-more${i}`, isCoder: true, createdAt: ago(300) }, [[300, orders(i ? 'Show four related products below each product.' : 'Follow the light or dark setting of the Mac.')], [250 - i, says('It is done, and every test passes.')], [250 - i, over]]) })) : [];
  const task = (id: Id, name: string, cwd: string, coder: Id, pair?: TaskPair): Task => {
    const branch = `task/${cwd.split('/').at(-1)}`;
    return { id, projectId: project.id, name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch, codeBranch: branch, codeWorktreePath: cwd, coderChatId: coder, suggestedBy: null, reason: null, log: [{ at: ago(asked + 30), level: 'info', text: `Made the worktree at ${cwd} on ${branch}.` }], createdAt: ago(pair?.made ? asked : asked + 40), ...(pair ? { pair } : {}) };
  };
  const [pairOne, pairTwo] = demoPair({ first: 'b-cart', second: 'b-cart2', question, here: options[0]!, there: options[1]!, since: ago(asked) });
  const file = (path: string, added: number, removed: number) => ({ path, added, removed });
  pairOne.changed = { files: [file('src/cart/CartDialog.tsx', 118, 0), file('src/cart/useCart.ts', 6, 1), file('src/header/Header.tsx', 9, 2), file('test/cart-dialog.test.tsx', 64, 0)] };
  pairTwo.changed = { files: [file('src/cart/CartPanel.tsx', 141, 0), file('src/checkout/Checkout.tsx', 12, 8), file('src/header/Header.tsx', 31, 24), file('src/header/header.css', 40, 31), file('src/layout/Page.tsx', 18, 9), file('src/product/ProductPage.tsx', 7, 5), file('src/search/Results.tsx', 7, 5), file('test/cart-panel.test.tsx', 71, 0), file('test/header.test.tsx', 6, 6)] };
  if (moon) [pairOne.changed, pairTwo.changed] = moon.changed.map((files) => ({ files: files.map(([path, added, removed]) => file(path as string, added as number, removed as number)) })) as [TaskPair['changed'], TaskPair['changed']];
  if (which === 'none') pairTwo.changed = { files: [] };
  const name = moon ? moon.name : turkish ? 'Sepet başlıktan açılsın' : 'Cart from the header';
  const tasks = [task('b-cart', name, first, one.id, two ? pairOne : undefined), ...(two ? [task('b-cart2', `${name}: ${answerName(options[1]!.label)}`, second, twin.id, pairTwo)] : []), task('b-ref', by.task[0]!, folder(by.task[1]!), 'b-refunds2'), ...others.map((o) => task(o.id, o.name, folder(o.id), o.chat.id))];
  if (which === 'left') {
    const [at, place] = [ago(asked + 6), { chatId: 'b-one', seq: 6 }];
    const text = 'The count beside the icon is read once: a second tab goes on showing the old number.';
    tasks[0]!.unheard = { state: 'answered', at, leadId: 'b-lead', asked: at, newer: null, toldSince: null, earlier: [], answer: { at, model: 'Sonnet', reports: 2, leftOut: 0, findings: [{ id: 'b-tab', kind: 'open', by: { chatId: 'b-one', agent: 'Review the header' }, at, text, place, told: null }] } };
    if (tasks[1]?.pair) {
      const now = ago(3); // when it was looked at
      const line = "it.skip('keeps the count when a product is taken out', () => {";
      const findings = [{ id: 'b-skip', kind: 'test' as const, what: 'A test of the header is skipped since the panel is there.', line, place: { file: 'test/header.test.tsx', line: 24, gone: false }, at: now }];
      tasks[1].unheard = { state: 'not', why: 'none', at: now, leadId: 'b-lead', asked: null, newer: null, toldSince: null, earlier: [], answer: null, done: { state: 'looked', at: now, toldSince: null, earlier: [], answer: { at: now, model: 'Sonnet', commit: 'demo', letters: { read: 21_000, of: 21_000 }, commands: { read: 9, of: 9 }, findings } } };
    }
  }
  // Nothing is on yet, and none of them conflicts with another one.
  const mixOf = (all: Task[]): MixState => {
    const atWork = (t: Task) => (t.id === 'b-ref' || (t.id === 'b-cart' && which === 'work') || (t.id === 'b-cart2' && twin.state !== 'idle') ? '"Implementer" is still at work' : null);
    const mixed = demoMix(project.id, all, ago(0));
    return { ...mixed, folder: null, commit: null, baseAt: null, changed: [], setup: null, ran: false, run: OFF, tasks: all.map((t) => ({ taskId: t.id, on: false, is: atWork(t) ? 'not_ready' : 'ready', waits: atWork(t), files: [], commit: null, newer: null, unfit: null })) };
  };
  const blocked: Partial<MergeState> = { step: 'blocked', blocker: { text: '"Implementer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } };
  const message = (id: Id, to: Id, text: string, min: number): Message => ({ id, from: 'user', to, kind: 'user', text, replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  const messages = [message('b-m1', led ? 'b-lead' : 'b-one', order, asked + 40), ...(two ? [message('b-m2', 'b-two', answerName(options[1]!.label), asked)] : [])];
  const state = { ...snap.state, projects: [project, bot], tasks, chats: [...(led ? [lead] : []), one, ...(two ? [twin] : []), ...beside, ...others.map((o) => o.chat)], messages, messagesHidden: 0, pairs: [], removedChats: [], sameWork: undefined, mixes: two ? [mixOf(tasks)] : undefined, rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  const lost: FinishBlocker = { text: 'the worktree has uncommitted changes (2)', items: ['src/header/header.css', 'test/cart-panel.test.tsx'], fix: 'Commit them, or ask the implementer to; delete what nobody needs.' };
  return {
    ...{ ...data, events: [{ type: 'snapshot', state }, ...lines], live: [[]], older: [], tick: undefined, lookedAt: ago(two ? 230 : 30) },
    merges: { 'b-cart': works || !two || which === 'bad' ? blocked : { step: 'ready', commits: 4 }, 'b-cart2': twin.state === 'idle' ? { step: 'ready', commits: 5 } : blocked, 'b-ref': blocked, ...Object.fromEntries(others.map((o) => [o.id, { step: 'ready' as const, commits: 3 }])) },
    ...(which === 'loses' ? { keeps: { 'b-cart2': lost } } : {}),
  };
}

// What is open at the right when the window opens.
export function openBothDay(on: string): void {
  const things: Record<string, Thing> = { chat: { kind: 'chat', id: 'b-one' }, chat2: { kind: 'chat', id: 'b-two' }, task: { kind: 'task', id: 'b-cart' }, task2: { kind: 'task', id: 'b-cart2' }, pair: { kind: 'pair', id: 'b-cart', other: 'b-cart2' } };
  const path = things[on] ? [things[on]] : [];
  sessionStorage.setItem('side:paths', JSON.stringify({ home: path, all: path, 'p-shop': path, [LANDER.project.id]: path }));
}

type Option = { label: string; description: string };
export function demoPair(x: { first: Id; second: Id; question: string; here: Option; there: Option; since: IsoTime }): [TaskPair, TaskPair] {
  const { question, here, there, since } = x;
  return [
    { other: x.second, question, here: here.label, there: there.label, about: { here: here.description, there: there.description }, since, made: false },
    { other: x.first, question, here: there.label, there: here.label, about: { here: there.description, there: here.description }, since, made: true, left: ['.env.local', 'data/', 'node_modules/'] },
  ];
}

// What a press makes: the first task with its half of the pair, the new one, and the copy of the chat that writes there.
export function demoGoesBoth(chat: Chat, task: Task, q: UserQuestion, here: string, there: string, now: IsoTime): { tasks: [Task, Task]; chat: Chat; told: string } {
  const [mine, others] = [here, there].map((label) => q.options.find((o) => o.label === label) ?? { label, description: '' }) as [Option, Option];
  const name = answerName(there);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const [folder, branch, id] = [`${task.worktreePath}-${slug}`, `${task.branch}-${slug}`, `${task.id}-${slug}`];
  const copy: Chat = { ...chat, id: `${chat.id}-${slug}`, name: `${chat.name} 2`, taskId: id, parentId: null, cwd: folder, state: 'working', step: { text: 'Thinking', since: now }, openRequests: undefined, both: undefined, createdAt: now };
  const [one, two] = demoPair({ first: task.id, second: id, question: q.question, here: mine, there: others, since: now });
  const second: Task = { ...task, id, name: `${task.name}: ${name}`, worktreePath: folder, codeWorktreePath: folder, branch, codeBranch: branch, coderChatId: copy.id, log: [], createdAt: now, pair: two };
  return { tasks: [{ ...task, pair: one }, second], chat: copy, told: toldTwin({ question: q.question, options: [here, there], here: 1, there: 0, folder, branch, first: task.worktreePath!, at: '10:42' }) };
}

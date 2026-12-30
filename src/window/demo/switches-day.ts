// Days for the page of Switches, with an invented shop: ?switches=usual, or another one of DAYS, opens it. Its switches, Start and
// Merge work, as mix.ts plays them; Dark mode and Small cart changed the same lines.
import type { Chat, EngineEvent, Id, MergeState, Message, MixRun, MixState, MixTask, Project, Task, Unheard, UnheardDone } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { finishedStory, type Finished } from './trail';

const MIN = 60_000;
const PROJECT = 'p-shop';
interface Asked {
  id: Id;
  name: string;
  asked: string;
}
const T = (id: string, name: string, asked: string): Asked => ({ id, name, asked });
const TASKS: Asked[] = [
  T('dark', 'Dark mode', 'Let the shop follow the light or dark setting of the Mac, and keep it when somebody chooses himself.'),
  T('related', 'Related products', 'Show four related products below each product, only those that are in stock.'),
  T('cart', 'Small cart', 'Open the cart at the side, so that nobody has to leave the page he is on.'),
  T('search', 'Search as you type', 'The search shows the first five results with a picture while one types.'),
  T('cargo', 'Shipping page in four sizes', 'Show the shipping page well on four screen sizes. Long addresses must not run over.'),
  T('visits', 'Count visitors', 'Count the visitors of each page, without cookies and without another service.'),
  T('refunds', 'Refunds over two cards', 'Refunds fail for orders that were paid with two cards. Find out why, and mend it.'),
  T('limits', 'Rate limits', 'Let one shop send at most so many requests a minute, and say so in the docs.'),
];
const MORE: Asked[] = [
  T('gift', 'Gift cards', 'Sell gift cards of 10, 25 and 50, and take them at the till.'),
  T('mail', 'Mail when it is in stock again', 'Who left his address gets one mail when the product is there again.'),
  T('pay', 'Upgrade the payment library to version 5 and move every page that still uses the old way to pay', 'Move to version 5 of the payment library before the old one stops in January, and do not change what the customer sees.'),
  T('stars', 'Stars and reviews', 'Show the reviews below the product, the newest first, and let the owner answer.'),
  T('address', 'Address from the postcode', 'Fill in street and town once the postcode is there, and let him change both.'),
  T('images', 'Faster pictures', 'The product pictures load late on a phone. Make them small enough, and load the first one at once.'),
];

export function withSwitchesDay(data: DemoData, day: string, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const project = (id: Id, name: string): Project => ({ id, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: 'npm ci', copyFiles: [] });
  const base = snap.state.chats[0]!;
  const [events, messages, chats, tasks]: [EngineEvent[], Message[], Chat[], Task[]] = [[], [], [], []];
  const merges: Record<Id, Partial<MergeState>> = {};
  const push = day === 'push' || day === 'pushed';
  const then = day === 'stopped' || day === 'done' ? DAYS[day]! : null; // it goes when the page opens, and ends so
  (day === 'twelve' ? [...TASKS, ...MORE] : TASKS).forEach(({ id, name, asked }, i) => {
    const cwd = `/Users/demo/.orchestrator/worktrees/web-shop/${id}`;
    const chat = (who: string, accountId: Id, more: Partial<Chat>): Chat => ({
      ...base, id: `sw-${id}-${who.toLowerCase().replace(' ', '-')}`, name: who, accountId, projectId: PROJECT, taskId: id, parentId: null, isCoder: false, cwd, sessionId: `demo-${id}-${who}`, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id,
      state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago(300), lastTurnAt: ago(20 + i * 9), ...more,
    });
    const lead = chat('Lead', 'acc-work', day === 'trust' && !i ? { state: 'starting', asksTrust: { since: ago(20), first: true } } : {});
    const busy = id === 'limits';
    const looked = id === 'refunds'; // by a reviewer
    const coder = chat('Implementer', i % 2 ? 'acc-gemini' : 'acc-personal', { parentId: lead.id, isCoder: true, ...(busy ? { state: 'working' as const, step: { text: 'Running npm test', since: ago(1) } } : {}) });
    const of: Finished = { order: asked, question: 'Is there a drawing of it?', said: 'No, keep it like the rest of the shop', files: ['src/cart/Cart.tsx', `test/${id}.test.ts`, 'docs/shop.md'], tests: `npm test -- ${id}`, last: 'It is done, and every test passes. I looked at it at two widths, not on a phone.' };
    const story = finishedStory(of, lead, coder, now, 20 + i * 9);
    for (const c of [lead, coder]) for (const e of story.events) if (e.type === 'transcript' && e.event.chatId === c.id) c.words = heard(c.words, e.event.item, e.event.at, e.event.seq);
    chats.push(lead, coder);
    messages.push(...story.messages);
    events.push(...story.events);
    tasks.push({ id, projectId: PROJECT, name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: cwd, coderChatId: coder.id, suggestedBy: null, reason: null, log: [], createdAt: ago(300), ...(day === 'warned' && WARNS[id] ? { unheard: { ...warned(WARNS[id], coder.id, lead.id, ago(5)), ...(DID[id] ? { done: DID[id](ago(5)) } : {}) } } : {}) });
    merges[id] = looked ? { step: 'blocked', blocker: { text: '"Reviewer" is still at it', items: [], fix: 'It can be merged once it is done.', ask: null } } : busy ? { step: 'blocked', blocker: { text: '"Implementer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } } : push ? { way: 'push', base: 'origin/main', step: 'ready' } : { step: 'ready' };
  });
  const state = { ...snap.state, projects: [project(PROJECT, 'web-shop'), project('p-bot', 'help-bot')], tasks, chats, messages, messagesHidden: 0, pairs: [], mixes: DAYS[day] ? [then ? DAYS.merging! : DAYS[day]!] : [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app').map((r) => (day === 'stays' ? { ...r, switches: false } : r)) };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges, ...(then ? { stream: { everyMs: 2000, next: (app, n) => ({ type: 'mix', mix: n ? app.mixes![0]! : then }) } } : {}) };
}

// What agents warned of, and what one did, one task whose reports are still compared, and one whose change nobody could read.
const WARNS: Record<Id, string[]> = {
  dark: ['I tried it only with the demo page, not in the shop itself.', 'The old theme still shows for a moment when the page loads.'],
  related: ['Products without a picture were not tried.'],
  search: [],
};
const DID: Record<Id, (at: string) => UnheardDone> = {
  dark: (at) => ({ state: 'looked', at, toldSince: null, earlier: [], answer: { at, model: 'Sonnet', commit: 'demo', letters: { read: 9_000, of: 9_000 }, commands: { read: 9, of: 9 }, findings: [{ id: 'dark-left', kind: 'left out', what: 'The page for paying keeps the light theme.', line: "if (page === 'checkout') return light;", place: { file: 'src/theme.ts', line: 18, gone: false }, at }] } }),
  related: (at) => ({ state: 'not', why: 'refused', at, toldSince: null, earlier: [], answer: null }),
};
const warned = (texts: string[], chatId: Id, leadId: Id, at: string): Unheard => ({
  state: texts.length ? 'answered' : 'asking', at, leadId, asked: at, newer: null, toldSince: null, earlier: [],
  answer: texts.length ? { at, model: 'Sonnet', reports: 2, leftOut: 0, findings: texts.map((text, i) => ({ id: `${chatId}-${i}`, kind: i ? 'open' : 'never real', by: { chatId }, at, text, place: { chatId, seq: 1 }, told: null })) } : null,
});

// Always the same time of day in the pictures.
const at = (h: number, m: number) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const task = (taskId: Id, on = false, more: Partial<MixTask> = {}): MixTask => ({ taskId, on, is: 'ready', waits: null, files: [], commit: on ? `c-${taskId}` : null, newer: null, unfit: null, ...more });
const REVIEWS: Partial<MixTask> = { is: 'not_ready', waits: '"Reviewer" is still at it' };
const WORKS: Partial<MixTask> = { is: 'not_ready', waits: '"Implementer" is still at work' };
const CART = 'src/cart/Cart.tsx';
const OFFER = { command: 'npm run dev', runs: 'vite --port 5173', unclear: false, file: 'package.json' };
const RUNS: MixRun = { command: 'npm run dev', offer: OFFER, confirm: null, is: 'running', at: at(14, 4), address: 'http://localhost:5173', behind: false, since: null, code: null, why: null, last: '' };
const usual: MixState = {
  projectId: PROJECT, at: at(14, 20), way: 'merge', base: 'main', folder: '/Users/demo/.orchestrator/worktrees/_mixes/web-shop', commit: 'ab12cd3',
  tasks: [task('dark', true), task('related', true), task('cart'), task('search', true), task('cargo', true), task('visits'), task('refunds', false, REVIEWS), task('limits', false, WORKS)],
  baseNewer: false, gone: [], changed: [], notes: [], problem: null, doing: null, setup: { command: 'npm ci', is: 'done', at: at(14, 3), text: '' }, merged: null, loses: [], ran: true, run: RUNS, baseAt: at(14, 2),
};
const put = (more: Record<Id, Partial<MixTask>>, rest: Partial<MixState> = {}): MixState => ({ ...usual, tasks: usual.tasks.map((t) => ({ ...t, ...more[t.taskId] })), ...rest });
const off = usual.tasks.map((t) => ({ ...t, on: false, commit: null }));
const NEXT_ENV = 'next-env.d.ts';

const DAYS: Record<string, MixState> = {
  usual,
  unfit: put({ cart: { unfit: { with: 'tasks', others: [{ taskId: 'dark', files: [CART] }], files: [CART], text: '', by: 'on' } } }),
  // every other reason, one below the other
  reasons: put({
    related: { unfit: { with: 'tasks', others: [{ taskId: 'search', files: ['src/search/Results.tsx'] }], files: ['src/search/Results.tsx', 'src/search/order.ts', 'src/api/products.ts'], text: '', by: 'on' }, on: false },
    cart: { unfit: { with: 'together', others: [{ taskId: 'dark', files: [] }, { taskId: 'cargo', files: [] }], files: [CART], text: '', by: 'on' } },
    visits: { unfit: { with: 'files', others: [], files: [NEXT_ENV], text: '', by: 'on' } },
    refunds: { waits: 'the worktree has uncommitted changes', files: ['src/refunds/split.ts', 'src/refunds/cents.ts'] },
    limits: { waits: 'it conflicts with main', files: ['src/api/limit.ts'], unfit: { with: 'base', others: [], files: ['src/api/limit.ts'], text: '', by: 'on' } },
  }, { changed: [NEXT_ENV] }),
  newer: put({ search: { newer: 'commits' } }, { baseNewer: true, gone: [{ taskId: 'old', name: 'Old banner' }] }),
  behind: put({ search: { on: false }, visits: { on: true } }, { ran: false, run: { ...RUNS, behind: true, since: { in: ['visits'], out: ['search'], newer: [], base: false } } }),
  updated: put({}, { ran: false, baseAt: at(14, 28), changed: [NEXT_ENV], run: { ...RUNS, behind: true, since: { in: ['cargo'], out: ['visits'], newer: ['search'], base: true } } }),
  refused: put({ dark: { unfit: { with: 'base', others: [{ taskId: 'cargo', files: [] }], files: ['src/pages/shipping.tsx'], text: '', by: 'off' } } }),
  stuck: put({ search: { newer: 'commits', unfit: { with: 'tasks', others: [{ taskId: 'related', files: [] }], files: ['src/search/Results.tsx'], text: '', by: 'update' } } }),
  never: put({}, { ran: false, run: { ...RUNS, is: 'off', at: null, address: null } }),
  confirm: put({}, { ran: false, run: { ...RUNS, is: 'off', at: null, address: null, confirm: { file: 'package.json', was: 'vite --port 5173', runs: 'node scripts/seed.mjs && vite --port 5173 --host 0.0.0.0', unclear: false } } }),
  held: put({ refunds: { on: true } }),
  merging: put({}, { doing: 'merge', merged: { at: at(14, 31), way: 'merge', done: ['dark', 'related'], stopped: null } }),
  stopped: { ...put({ search: { ...WORKS } }), tasks: put({ search: { ...WORKS } }).tasks.slice(2), baseAt: at(14, 31), merged: { at: at(14, 31), way: 'merge', done: ['dark', 'related'], stopped: { taskId: 'search', why: '"Implementer" is still at work' } } },
  done: { ...usual, baseAt: at(14, 31), tasks: usual.tasks.filter((t) => !t.on), merged: { at: at(14, 31), way: 'merge', done: ['dark', 'related', 'search', 'cargo'], stopped: null } },
  push: { ...usual, way: 'push', base: 'origin/main' },
  pushed: { ...put({ dark: { is: 'pushed' }, related: { is: 'pushed' }, search: { is: 'pushed' }, cargo: { is: 'pushed' } }), way: 'push', base: 'origin/main', merged: { at: at(14, 31), way: 'push', done: ['dark', 'related', 'search', 'cargo'], stopped: null } },
  first: { ...usual, folder: null, commit: null, baseAt: null, tasks: off, setup: null, run: { ...RUNS, command: null, offer: OFFER, is: 'off', at: null, address: null } },
  warned: usual,
  installs: { ...usual, tasks: usual.tasks.map((t, i) => (i ? { ...t, on: false, commit: null } : t)), setup: { command: 'npm ci', is: 'running', at: at(14, 19), text: '' }, ran: false, run: { ...RUNS, command: null, is: 'off', at: null, address: null } },
  signs: put({ cargo: { on: false, is: 'not_ready', waits: '"Implementer" is still at work' } }),
  off: { ...usual, run: { ...RUNS, is: 'off', at: null, address: null } },
  waits: { ...usual, setup: { command: 'npm ci', is: 'running', at: at(14, 19), text: '' }, run: { ...RUNS, is: 'waits', address: null } },
  early: { ...usual, run: { ...RUNS, address: null } },
  setup: { ...usual, setup: { command: 'npm ci', is: 'failed', at: at(14, 19), text: 'npm error code ERESOLVE\nnpm error ERESOLVE could not resolve\nnpm error While resolving: web-shop@2.4.0\nnpm error Found: react@19.1.0\nnpm error Could not resolve dependency: peer react@"^18" from old-carousel@3.2.1\nSetup command "npm ci" failed (exit 1).' }, run: { ...RUNS, is: 'off', at: null, address: null } },
  ended: { ...usual, run: { ...RUNS, is: 'ended', at: at(14, 21), address: null, code: 1, last: '> web-shop@2.4.0 dev\n> vite\n\nerror when starting dev server:\nError: Port 5173 is already in use\n    at Server.onError (node_modules/vite/dist/node/chunks/dep.js:45596:18)' } },
  none: { ...usual, folder: null, commit: null, baseAt: null, tasks: [task('refunds', false, REVIEWS), task('limits', false, WORKS), task('cart', false, { is: 'not_ready', waits: 'the worktree has uncommitted changes', files: [CART] })], setup: null, run: { ...RUNS, is: 'off', at: null, address: null } },
  empty: { ...usual, folder: null, commit: null, baseAt: null, tasks: [], setup: null, run: { ...RUNS, is: 'off', at: null, address: null } },
  one: { ...usual, tasks: [task('dark', true)] },
  twelve: { ...usual, tasks: [...usual.tasks.slice(0, 6), ...MORE.map((t, i) => task(t.id, i % 2 === 0)), ...usual.tasks.slice(6)] },
  problem: { ...usual, problem: 'Another commit (1a2b3c4) is checked out in the folder. Keep what you need of it on a branch (`git branch <name> 1a2b3c4`), then take the folder away and switch the branches on again.' },
  stays: { ...usual, off: true, run: { ...RUNS, is: 'off', at: null, address: null }, loses: ['uploads/a.png', 'data/shop.sqlite'] }, // see Settings
  loses: { ...usual, loses: ['uploads/a.png', 'data/shop.sqlite'] },
};

// The window opens on the page, unless he went on since.
export function openSwitchesDay(): void {
  if (sessionStorage.getItem('page')) return;
  sessionStorage.setItem('page', JSON.stringify('switches'));
  sessionStorage.setItem('view', JSON.stringify(PROJECT));
}

// Days for the page of Switches, with an invented Moon lander: ?switches=usual, or another one of DAYS, opens it. Its switches, Start and
// Merge work, as mix.ts plays them; Half the fuel and Softer touchdown changed the same lines.
import type { Chat, EngineEvent, Id, MergeState, Message, MixRun, MixState, MixTask, Project, Task, Unheard, UnheardDone } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { finishedStory, type Finished, LANDER_WAY } from './trail';

const MIN = 60_000;
const BRAKE = 'src/control/brake.js';
const PROJECT = 'p-lander';
interface Asked {
  id: Id;
  name: string;
  asked: string;
}
const T = (id: string, name: string, asked: string): Asked => ({ id, name, asked });
const TASKS: Asked[] = [
  T('fuel', 'Half the fuel', 'Let it fall first and brake late, so that a landing takes half the fuel.'),
  T('boulder', 'Dodge a boulder', 'When a boulder shows at the last second, step aside and land beside it.'),
  T('soft', 'Softer touchdown', 'Brake earlier, so that it touches down no faster than a person walks.'),
  T('engine', 'One engine out', 'When an engine dies on the way down, land with the others.'),
  T('watch', 'Watch it land', 'Draw every landing in the browser, with its height, speed and fuel.'),
  T('voice', 'Call out the height', 'Say height and speed aloud over the last hundred metres.'),
  T('slope', 'Land on a slope', 'It tips over on steep ground. Find out from which slope on, and mend it.'),
  T('flat', 'Find flat ground', 'Look for the flattest spot in reach, and steer there.'),
];
const MORE: Asked[] = [
  T('flag', 'Plant a flag', 'Put up a flag when it stands, in the colour that I choose.'),
  T('replay', 'See the last landing again', 'Keep the last ten landings, and play one of them again.'),
  T('physics', 'Upgrade the physics library to version 5 and move every landing that still uses the old way to count fuel', 'Move to version 5 of the physics library before the old one stops in January, and do not change how it lands.'),
  T('stars', 'Stars and the Earth', 'Show the stars that stand there at that hour, and the Earth where it is.'),
  T('names', 'Names of the craters', 'Write the name of the crater below the lander, and let me choose another one.'),
  T('start', 'Faster start', 'The page loads late on a phone. Draw the ground first, and the rest after it.'),
];

export function withSwitchesDay(data: DemoData, day: string, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const project = (id: Id, name: string, folder: string): Project => ({ id, name, repoPath: `/Users/demo/code/${folder}`, baseBranch: 'main', setupCommand: 'npm ci', copyFiles: [] });
  const base = snap.state.chats[0]!;
  const [events, messages, chats, tasks]: [EngineEvent[], Message[], Chat[], Task[]] = [[], [], [], []];
  const merges: Record<Id, Partial<MergeState>> = {};
  const push = day === 'push' || day === 'pushed';
  const then = day === 'stopped' || day === 'done' ? DAYS[day]! : null; // it goes when the page opens, and ends so
  (day === 'twelve' ? [...TASKS, ...MORE] : TASKS).forEach(({ id, name, asked }, i) => {
    const cwd = `/Users/demo/.orchestrator/worktrees/moon-lander/${id}`;
    const chat = (who: string, accountId: Id, more: Partial<Chat>): Chat => ({
      ...base, id: `sw-${id}-${who.toLowerCase().replace(' ', '-')}`, name: who, accountId, projectId: PROJECT, taskId: id, parentId: null, isCoder: false, cwd, sessionId: `demo-${id}-${who}`, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id,
      state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago(300), lastTurnAt: ago(20 + i * 9), ...more,
    });
    const lead = chat('Lead', 'acc-work', day === 'trust' && !i ? { state: 'starting', asksTrust: { since: ago(20), first: true } } : {});
    const busy = id === 'flat';
    const looked = id === 'slope'; // by a reviewer
    const coder = chat('Implementer', i % 2 ? 'acc-gemini' : 'acc-personal', { parentId: lead.id, isCoder: true, ...(busy ? { state: 'working' as const, step: { text: 'Running npm test', since: ago(1) } } : {}) });
    const of: Finished = { order: asked, question: 'In which craters shall I try it?', said: 'Tycho, Plato and Copernicus', files: [BRAKE, `test/${id}.test.js`, 'docs/landing.md'], tests: `npm test -- ${id}`, way: LANDER_WAY, last: 'It is done, and every test passes. I tried it in three craters, not in the others.' };
    const story = finishedStory(of, lead, coder, now, 20 + i * 9);
    for (const c of [lead, coder]) for (const e of story.events) if (e.type === 'transcript' && e.event.chatId === c.id) c.words = heard(c.words, e.event.item, e.event.at, e.event.seq);
    chats.push(lead, coder);
    messages.push(...story.messages);
    events.push(...story.events);
    tasks.push({ id, projectId: PROJECT, name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: cwd, coderChatId: coder.id, suggestedBy: null, reason: null, log: [], createdAt: ago(300), ...(day === 'warned' && WARNS[id] ? { unheard: { ...warned(WARNS[id], coder.id, lead.id, ago(5)), ...(DID[id] ? { done: DID[id](ago(5)) } : {}) } } : {}) });
    merges[id] = looked ? { step: 'blocked', blocker: { text: '"Reviewer" is still at it', items: [], fix: 'It can be merged once it is done.', ask: null } } : busy ? { step: 'blocked', blocker: { text: '"Implementer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } } : push ? { way: 'push', base: 'origin/main', step: 'ready' } : { step: 'ready' };
  });
  const state = { ...snap.state, projects: [project(PROJECT, 'Moon lander', 'moon-lander'), project('p-mechanic', 'Night mechanic', 'night-mechanic')], tasks, chats, messages, messagesHidden: 0, pairs: [], mixes: DAYS[day] ? [then ? DAYS.merging! : DAYS[day]!] : [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app').map((r) => (day === 'stays' ? { ...r, switches: false } : r)) };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges, ...(then ? { stream: { everyMs: 2000, next: (app, n) => ({ type: 'mix', mix: n ? app.mixes![0]! : then }) } } : {}) };
}

// What agents warned of, and what one did, one task whose reports are still compared, and one whose change nobody could read.
const WARNS: Record<Id, string[]> = {
  fuel: ['I tried it only with full tanks, never with a leak.', 'The flame still shows for a moment after the engines are off.'],
  boulder: ['Boulders in the shade were not tried.'],
  engine: [],
};
const DID: Record<Id, (at: string) => UnheardDone> = {
  fuel: (at) => ({ state: 'looked', at, toldSince: null, earlier: [], answer: { at, model: 'Sonnet', commit: 'demo', letters: { read: 9_000, of: 9_000 }, commands: { read: 9, of: 9 }, findings: [{ id: 'fuel-left', kind: 'left out', what: 'With less than 5 % fuel it still brakes the old way.', line: 'if (fuel < 0.05) return brakeEarly(lander);', place: { file: BRAKE, line: 18, gone: false }, at }] } }),
  boulder: (at) => ({ state: 'not', why: 'refused', at, toldSince: null, earlier: [], answer: null }),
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
const OFFER = { command: 'npm run dev', runs: 'vite --port 5173', unclear: false, file: 'package.json' };
const RUNS: MixRun = { command: 'npm run dev', offer: OFFER, confirm: null, is: 'running', at: at(14, 4), address: 'http://localhost:5173', behind: false, since: null, code: null, why: null, last: '' };
const usual: MixState = {
  projectId: PROJECT, at: at(14, 20), way: 'merge', base: 'main', folder: '/Users/demo/.orchestrator/worktrees/_mixes/moon-lander', commit: 'ab12cd3',
  tasks: [task('fuel', true), task('boulder', true), task('soft'), task('engine', true), task('watch', true), task('voice'), task('slope', false, REVIEWS), task('flat', false, WORKS)],
  baseNewer: false, gone: [], changed: [], notes: [], problem: null, doing: null, setup: { command: 'npm ci', is: 'done', at: at(14, 3), text: '' }, merged: null, loses: [], ran: true, run: RUNS, baseAt: at(14, 2),
};
const put = (more: Record<Id, Partial<MixTask>>, rest: Partial<MixState> = {}): MixState => ({ ...usual, tasks: usual.tasks.map((t) => ({ ...t, ...more[t.taskId] })), ...rest });
const off = usual.tasks.map((t) => ({ ...t, on: false, commit: null }));
const NEXT_ENV = 'next-env.d.ts';

const DAYS: Record<string, MixState> = {
  usual,
  unfit: put({ soft: { unfit: { with: 'tasks', others: [{ taskId: 'fuel', files: [BRAKE] }], files: [BRAKE], text: '', by: 'on' } } }),
  // every other reason, one below the other
  reasons: put({
    boulder: { unfit: { with: 'tasks', others: [{ taskId: 'engine', files: ['src/control/engines.js'] }], files: ['src/control/engines.js', 'src/control/level.js', 'src/sight/boulder.js'], text: '', by: 'on' }, on: false },
    soft: { unfit: { with: 'together', others: [{ taskId: 'fuel', files: [] }, { taskId: 'watch', files: [] }], files: [BRAKE], text: '', by: 'on' } },
    voice: { unfit: { with: 'files', others: [], files: [NEXT_ENV], text: '', by: 'on' } },
    slope: { waits: 'the worktree has uncommitted changes', files: ['src/control/slope.js', 'src/sight/tilt.js'] },
    flat: { waits: 'it conflicts with main', files: ['src/sight/ground.js'], unfit: { with: 'base', others: [], files: ['src/sight/ground.js'], text: '', by: 'on' } },
  }, { changed: [NEXT_ENV] }),
  newer: put({ engine: { newer: 'commits' } }, { baseNewer: true, gone: [{ taskId: 'old', name: 'Old gauge' }] }),
  behind: put({ engine: { on: false }, voice: { on: true } }, { ran: false, run: { ...RUNS, behind: true, since: { in: ['voice'], out: ['engine'], newer: [], base: false } } }),
  updated: put({}, { ran: false, baseAt: at(14, 28), changed: [NEXT_ENV], run: { ...RUNS, behind: true, since: { in: ['watch'], out: ['voice'], newer: ['engine'], base: true } } }),
  refused: put({ fuel: { unfit: { with: 'base', others: [{ taskId: 'watch', files: [] }], files: ['src/page/scene.js'], text: '', by: 'off' } } }),
  stuck: put({ engine: { newer: 'commits', unfit: { with: 'tasks', others: [{ taskId: 'boulder', files: [] }], files: ['src/control/engines.js'], text: '', by: 'update' } } }),
  never: put({}, { ran: false, run: { ...RUNS, is: 'off', at: null, address: null } }),
  confirm: put({}, { ran: false, run: { ...RUNS, is: 'off', at: null, address: null, confirm: { file: 'package.json', was: 'vite --port 5173', runs: 'node scripts/seed.mjs && vite --port 5173 --host 0.0.0.0', unclear: false } } }),
  held: put({ slope: { on: true } }),
  merging: put({}, { doing: 'merge', merged: { at: at(14, 31), way: 'merge', done: ['fuel', 'boulder'], stopped: null } }),
  stopped: { ...put({ engine: { ...WORKS } }), tasks: put({ engine: { ...WORKS } }).tasks.slice(2), baseAt: at(14, 31), merged: { at: at(14, 31), way: 'merge', done: ['fuel', 'boulder'], stopped: { taskId: 'engine', why: '"Implementer" is still at work' } } },
  done: { ...usual, baseAt: at(14, 31), tasks: usual.tasks.filter((t) => !t.on), merged: { at: at(14, 31), way: 'merge', done: ['fuel', 'boulder', 'engine', 'watch'], stopped: null } },
  push: { ...usual, way: 'push', base: 'origin/main' },
  pushed: { ...put({ fuel: { is: 'pushed' }, boulder: { is: 'pushed' }, engine: { is: 'pushed' }, watch: { is: 'pushed' } }), way: 'push', base: 'origin/main', merged: { at: at(14, 31), way: 'push', done: ['fuel', 'boulder', 'engine', 'watch'], stopped: null } },
  first: { ...usual, folder: null, commit: null, baseAt: null, tasks: off, setup: null, run: { ...RUNS, command: null, offer: OFFER, is: 'off', at: null, address: null } },
  warned: usual,
  installs: { ...usual, tasks: usual.tasks.map((t, i) => (i ? { ...t, on: false, commit: null } : t)), setup: { command: 'npm ci', is: 'running', at: at(14, 19), text: '' }, ran: false, run: { ...RUNS, command: null, is: 'off', at: null, address: null } },
  signs: put({ watch: { on: false, is: 'not_ready', waits: '"Implementer" is still at work' } }),
  off: { ...usual, run: { ...RUNS, is: 'off', at: null, address: null } },
  waits: { ...usual, setup: { command: 'npm ci', is: 'running', at: at(14, 19), text: '' }, run: { ...RUNS, is: 'waits', address: null } },
  early: { ...usual, run: { ...RUNS, address: null } },
  setup: { ...usual, setup: { command: 'npm ci', is: 'failed', at: at(14, 19), text: 'npm error code ERESOLVE\nnpm error ERESOLVE could not resolve\nnpm error While resolving: moon-lander@1.4.0\nnpm error Found: react@19.1.0\nnpm error Could not resolve dependency: peer react@"^18" from old-chart@3.2.1\nSetup command "npm ci" failed (exit 1).' }, run: { ...RUNS, is: 'off', at: null, address: null } },
  ended: { ...usual, run: { ...RUNS, is: 'ended', at: at(14, 21), address: null, code: 1, last: '> moon-lander@1.4.0 dev\n> vite\n\nerror when starting dev server:\nError: Port 5173 is already in use\n    at Server.onError (node_modules/vite/dist/node/chunks/dep.js:45596:18)' } },
  none: { ...usual, folder: null, commit: null, baseAt: null, tasks: [task('slope', false, REVIEWS), task('flat', false, WORKS), task('soft', false, { is: 'not_ready', waits: 'the worktree has uncommitted changes', files: [BRAKE] })], setup: null, run: { ...RUNS, is: 'off', at: null, address: null } },
  empty: { ...usual, folder: null, commit: null, baseAt: null, tasks: [], setup: null, run: { ...RUNS, is: 'off', at: null, address: null } },
  one: { ...usual, tasks: [task('fuel', true)] },
  twelve: { ...usual, tasks: [...usual.tasks.slice(0, 6), ...MORE.map((t, i) => task(t.id, i % 2 === 0)), ...usual.tasks.slice(6)] },
  problem: { ...usual, problem: 'Another commit (1a2b3c4) is checked out in the folder. Keep what you need of it on a branch (`git branch <name> 1a2b3c4`), then take the folder away and switch the branches on again.' },
  stays: { ...usual, off: true, run: { ...RUNS, is: 'off', at: null, address: null }, loses: ['uploads/a.png', 'data/landings.sqlite'] }, // see Settings
  loses: { ...usual, loses: ['uploads/a.png', 'data/landings.sqlite'] },
};

// The window opens on the page, unless he went on since.
export function openSwitchesDay(): void {
  if (sessionStorage.getItem('page')) return;
  sessionStorage.setItem('page', JSON.stringify('switches'));
  sessionStorage.setItem('view', JSON.stringify(PROJECT));
}

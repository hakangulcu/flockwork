// Tasks to look at one by one (?task=work, waits, ready, conflict, finished, review, answers, passed, many or bare opens that one at the right; &tasks sorts them into tasks of the map): every
// name and word here is made up: chats build the software of a lander that sets down on the Moon by itself.
import type { Chat, EngineEvent, Id, MergeState, Message, Project, SameWork, Task, TranscriptItem } from '../../shared/protocol';
import { heard } from '../../shared/says';
import type { DemoData } from './data';
import { answersPull, passedNews, passedPull } from './pull-day';
import { alone, clashed, early, MEANWHILE, noGh, silent, together } from './meanwhile-day';
import { finishedStory, LANDER_WAY, type Finished } from './trail';
import { UNHEARD, unheardDay } from './unheard-day';

const MIN = 60_000;
const PROJECT = 'p-lander';
// His tasks on the map (&tasks): the name of each, and which branches are in it.
const GROUPS: [name: string, branches: (typeof TASK_DAYS)[number][]][] = [['Softer landings', ['ready', 'answers']], ['Rough ground', ['work', 'review', 'passed']], ['Upgrades', ['many', 'conflict']], ['Before launch', ['waits', 'finished', 'bare']]];
export const TASK_DAYS = ['work', 'waits', 'ready', 'conflict', 'finished', 'review', 'answers', 'passed', 'many', 'bare'] as const;

const ENGINE: Finished = { order: 'When an engine dies on the way down, it must still land. Find out what goes wrong, mend it, and tell me when it is ready.', question: 'Shall it land, or fly back up?', said: 'It lands, on the flattest spot in reach', files: ['src/control/engines.js', 'test/engines.test.js', 'docs/engines.md'], tests: 'npm test -- engines', way: LANDER_WAY, last: 'When an engine dies, the one across from it goes off too, and the others push harder, so the lander stays level. Three cases have a test that failed before.\n\n**Never tried with dust on the camera:** every landing in the tests had a clear view of the ground.\n\nI did not look at landings with almost no fuel left.' };
const SLOPE: Finished = { ...ENGINE, order: 'When an engine dies over a slope, the lander tips over. Find out why, and mend it.', question: 'How steep may the ground be?', said: 'Eight degrees', last: 'When an engine dies over a slope, the lander turns its feet to the slope before it sets down. Two cases have a test that failed before.\n\n**Never tried on loose ground:** every slope in the tests was hard rock, without any sand or dust on it.\n\nI did not look at slopes that also have boulders.' };
const UPGRADE: Finished = { ...ENGINE, order: 'Move to version 5 of the physics library, and change every landing that still counts fuel the old way.', question: 'All landings at once, or one crater after the other?', said: 'All at once', tests: 'npm test -- fuel', last: 'Version 5 counts fuel in kilograms, not in litres. I moved every landing to it, and the numbers of some craters are still off.' };
const BOULDER: Finished = { order: 'When a boulder shows at the last second, step aside, and say in the docs how far.', question: 'How close may it land to a boulder?', said: 'Three metres', files: ['src/sight/boulder.js', 'test/boulder.test.js', 'docs/sight.md'], tests: 'npm test -- boulder', way: LANDER_WAY, last: 'It steps aside and lands three metres or more from the next boulder. Where there is no room, it takes the flattest spot and says so.' };
const SCREEN: Finished = { order: 'İniş ekranını dört ekran boyutunda da düzgün göster. Uzun krater adları taşmasın.', question: 'Uzun adlar iki satıra mı bölünsün, kısalsın mı?', said: 'İki satıra bölünsün', files: ['src/pages/inis.js', 'test/inis.test.js', 'docs/ekranlar.md'], tests: 'npm test -- inis', way: LANDER_WAY, last: 'İniş ekranı dört boyutta da düzgün görünüyor. Uzun krater adları iki satıra bölünüyor.' };

export function withTaskDay(data: DemoData, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const project = (id: Id, name: string, folder: string): Project => ({ id, name, repoPath: `/Users/demo/code/${folder}`, baseBranch: 'main', setupCommand: null, copyFiles: [] });
  const base = snap.state.chats[0]!;
  const [events, messages, chats, tasks]: [EngineEvent[], Message[], Chat[], Task[]] = [[], [], [], []];
  const merges: Record<Id, Partial<MergeState>> = {};
  const make = (id: (typeof TASK_DAYS)[number], name: string, x: { of?: Finished; ended?: number; upTo?: number; coder?: Partial<Chat>; more?: TranscriptItem[]; task?: Partial<Task>; merge?: Partial<MergeState> }) => {
    const cwd = `/Users/demo/.orchestrator/worktrees/${id}`;
    const chat = (who: string, accountId: Id, more: Partial<Chat>): Chat => ({
      ...base, id: `td-${id}-${who.toLowerCase().replace(' ', '-')}`, name: who, accountId, projectId: PROJECT, taskId: `td-${id}`, parentId: null, isCoder: false, cwd, sessionId: `demo-${id}-${who}`, model: snap.state.accounts.find((a) => a.id === accountId)!.models[0]!.id,
      state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words: undefined, found: null, closedAt: null, openElsewhere: false, createdAt: ago(240), lastTurnAt: ago(x.ended ?? 1), ...more,
    });
    const lead = chat('Lead', 'acc-work', {});
    const coder = chat('Implementer', 'acc-gemini', { parentId: lead.id, isCoder: true, ...x.coder });
    const story = x.of ? finishedStory(x.of, lead, coder, now, x.ended ?? 1) : { messages: [], events: [] };
    const cut = now - (x.upTo ?? 0) * MIN;
    const told = story.events.filter((e) => e.type === 'transcript' && Date.parse(e.event.at) <= cut);
    const seq = told.filter((e) => e.type === 'transcript' && e.event.chatId === coder.id).length;
    told.push(...(x.more ?? []).map((item, i): EngineEvent => ({ type: 'transcript', event: { chatId: coder.id, seq: seq + i + 1, at: ago(1), item } })));
    for (const c of [lead, coder]) for (const e of told) if (e.type === 'transcript' && e.event.chatId === c.id) c.words = heard(c.words, e.event.item, e.event.at, e.event.seq);
    if (x.upTo) lead.state = 'waiting_for_chat';
    if (x.upTo) lead.waitingFor = coder.id;
    chats.push(lead, coder);
    messages.push(...story.messages.filter((m) => Date.parse(m.at) <= cut).map((m): Message => (x.upTo && m.kind === 'ask' ? { ...m, status: 'delivered' } : m)));
    events.push(...told);
    tasks.push({ id: `td-${id}`, projectId: PROJECT, name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch: `task/${id}`, codeBranch: `task/${id}`, codeWorktreePath: cwd, coderChatId: coder.id, suggestedBy: null, reason: null, log: [{ at: ago(240), level: 'info', text: `Made the worktree at ${cwd} on task/${id}.` }], createdAt: ago(240), ...x.task });
    merges[`td-${id}`] = x.merge ?? { step: 'ready' };
  };
  const busy = { state: 'working', step: { text: 'Running npm test -- boulder', since: ago(1) } } as const;
  make('work', 'Dodge a boulder', { of: BOULDER, ended: -18, upTo: 0.01, coder: busy, task: { meanwhile: early(ago) }, merge: { step: 'blocked', blocker: { text: '"Implementer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } } });
  make('waits', 'Clean up old landings', { of: { ...ENGINE, order: 'Take the landings from before version 2 out of the copy of the log, and tell me how many there were.' }, ended: -14, upTo: 0.01, coder: { state: 'needs_permission', accountId: 'acc-personal' }, more: [{ type: 'permission_request', requestId: 'td-p', tool: 'Bash', input: { command: 'psql "$LOG_COPY" -f scripts/remove-landings-before-v2.sql' }, about: { place: 'Moon lander · Clean up old landings', folder: '/Users/demo/code/moon-lander', branch: 'task/waits', why: null, order: null, waits: [], facts: [], tellsAll: false } }], merge: { step: 'empty' } });
  make('ready', 'One engine out', { of: ENGINE, ended: 12, task: { meanwhile: alone(ago) }, merge: { step: 'ready', behind: true } });
  make('conflict', 'İniş ekranı dört boyutta', { of: SCREEN, ended: 34, task: { meanwhile: clashed(ago, 'src/pages/krater-adı.js', 'src/pages/inis.js') }, merge: { step: 'conflict', behind: true, conflicts: ['src/pages/inis.js', 'src/pages/krater-adı.js'] } });
  make('review', 'Boulders in the shade', { of: BOULDER, ended: 70, task: { meanwhile: noGh(ago) }, merge: { way: 'push', base: 'origin/main', step: 'pushed', link: 'https://github.com/demo/app/compare/main...task/review?expand=1' } });
  const pushed = (id: string) => ({ way: 'push', base: 'origin/main', step: 'pushed', link: `https://github.com/demo/app/compare/main...task/${id}?expand=1` }) as const;
  const answers = answersPull(ago(6));
  const pulls = { 'td-answers': answers.said, 'td-passed': passedPull(ago(3)) };
  make('answers', 'Engine out on a slope', { of: SLOPE, ended: 45, task: { pull: { repo: 'demo/app', number: 212 }, pullNews: answers.news, meanwhile: together(ago, 'td-answers-implementer') }, merge: pushed('answers') });
  make('passed', 'See boulders earlier', { of: BOULDER, ended: 50, task: { pull: { repo: 'demo/app', number: 208 }, pullNews: passedNews(ago(3)), meanwhile: silent(ago) }, merge: pushed('passed') });
  make('finished', 'Round the height once', { of: { ...BOULDER, order: 'Round the height only once, at the end.', question: 'Half up, or half to even?', said: 'Half up', last: 'The height is rounded once, half up, when it is shown.' }, ended: 190, task: { status: 'done', worktreePath: null, codeWorktreePath: null, log: [{ at: ago(180), level: 'info', text: 'Removed the worktree; nothing in it was unsaved. The branch task/finished stays.' }] }, merge: { step: 'landed' } });
  make('many', 'Upgrade the physics library to version 5 and move every landing that still uses the old way to count fuel', { of: { ...UPGRADE, order: `${UPGRADE.order} `.repeat(9) }, ended: 20, more: [{ type: 'user_text', text: 'Now run the tests of every crater on its own.', from: 'user' } as TranscriptItem, ...Array.from({ length: 40 }, (_, i): TranscriptItem[] => [{ type: 'tool_call', callId: `m${i}`, name: 'Bash', input: { command: `npm test -- test/craters/crater-${i + 1}-with-a-rather-long-name.test.js` }, subagentOf: null }, { type: 'tool_result', callId: `m${i}`, ok: i % 9 !== 4, text: i % 9 === 4 ? 'FAIL  expected 501 to equal 500' : '      Tests  9 passed (9)' }]).flat()], merge: { step: 'ready' } });
  make('bare', 'Plant a flag', { merge: { step: 'empty' } });
  const which = new URLSearchParams(globalThis.location?.search).get('meanwhile'); // here: another task alone
  if (which) for (const t of tasks) if (t.status === 'open') t.meanwhile = MEANWHILE[which]?.(ago, t.coderChatId!);
  const quiet = new URLSearchParams(globalThis.location?.search).get('unheard') ?? '';
  for (const t of tasks) if (t.status === 'open') t.unheard = UNHEARD[quiet]?.(ago, t) ?? unheardDay(ago, t);
  const pair: SameWork = { id: 'tasks td-many td-ready', kind: 'tasks', sides: [{ chatId: 'td-ready-implementer', taskId: 'td-ready' }, { chatId: 'td-many-implementer', taskId: 'td-many' }], files: ['src/control/engines.js'], fileCount: 1, since: ago(25) };
  const lander = project(PROJECT, 'Moon lander', 'moon-lander');
  if (new URLSearchParams(globalThis.location?.search).has('tasks')) {
    Object.assign(lander, { groups: GROUPS.map(([name], i) => ({ id: `t${i}`, name, at: null })), free: { said: true } });
    for (const t of tasks) t.groupId = `t${GROUPS.findIndex(([, ids]) => ids.some((id) => t.id === `td-${id}`))}`;
  }
  const state = { ...snap.state, projects: [lander, project('p-mechanic', 'Night mechanic', 'night-mechanic')], tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app'), ...(which === 'here' || which === 'many' ? { sameWork: [pair] } : {}) };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, merges, pulls };
}

// Before the window draws: the side has that task open, on whatever page shows first.
export function openTaskDay(which: string): void {
  const path = [{ kind: 'task', id: `td-${TASK_DAYS.find((d) => d === which) ?? 'ready'}` }];
  sessionStorage.setItem('side:paths', JSON.stringify({ home: path, all: path, [PROJECT]: path }));
}

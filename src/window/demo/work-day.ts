// A whole day of work for All projects (?projects=work, busy): what asks, failed, works and ended, with the hours in which it went on.
// And what the engine of the demo says of such hours. Every name and word is made up.
import { atWork } from '../../shared/map-data';
import type { AppState, BranchLook, Chat, ChatAgent, Id, IsoTime, Project, ProjectDay, Task, TranscriptEvent } from '../../shared/protocol';
import type { DemoData } from './data';

const MIN = 60_000;

// spans: minutes ago, from and to; no end: until now.
interface Work {
  n: string;
  who?: string;
  a?: 'w' | 'p' | 'g';
  spans: [from: number, to?: number][];
  says?: string;
  ends?: string; // the question that its last words end with
  asks?: [question: string, ...answers: string[]];
  runs?: string;
  failed?: string;
  doing?: string;
  agents?: number;
  with?: string; // another chat of it, that ended
  task?: 'ready' | 'heard' | 'merged' | 'finished';
  heard?: number;
  seen?: true;
}
const DAYS: Record<string, { order: [string, number]; works: Work[]; old: number }> = {
  'web-shop': {
    order: ['Bring the stock of the second shop in.', 33],
    old: 146,
    works: [
      { n: 'Refunds over two cards', who: 'Payments engineer', spans: [[95, 4]], runs: 'npm run refunds -- --all-shops', task: 'finished' },
      { n: 'Nightly import', who: 'Data engineer', spans: [[140, 32]], failed: 'The connection to the copy of the shop was lost.', task: 'finished' },
      { n: 'Delivery page in four sizes', who: 'UI engineer', with: 'Reviewer', spans: [[75]], says: 'Long addresses break into two lines now. I look at the narrow size next.', agents: 7, task: 'finished' },
      { n: 'Stock of the second shop', spans: [[33]], says: 'Four agents read the old tables. The first one is through soon.', agents: 4 },
      { n: 'Slow start of the shop page', spans: [[61, 9]], says: 'The page starts in half the time.', task: 'ready' },
      { n: 'Limits for each shop', spans: [[80, 48]], says: 'Each shop has its own limit now.', task: 'heard', heard: 3 },
      { n: 'Autumn prices', spans: [[131, 69]], says: 'All 214 prices are in.', task: 'merged', heard: 1 },
      { n: 'Search finds plurals', spans: [[212, 118]], says: '“Shoes” finds a shoe now. 38 words were tried.', task: 'merged', seen: true },
      { n: 'Photos in the new size', a: 'g', spans: [[296, 240], [226, 195]], says: 'All 340 photos are made anew. The old ones still stand beside them.', seen: true },
      { n: 'Shorter addresses', a: 'p', spans: [[305, 262]], says: "The street stands without the shop's name now.", seen: true },
    ],
  },
  'help-bot': {
    order: ['At night the bot gives more wrong answers than by day. Find out why.', 6],
    old: 34,
    works: [
      { n: 'Opening hours in the bot', spans: [[50, 11]], asks: ['Shall the bot say the hours of both shops, or only of the nearest one?', 'Both shops', 'Only the nearest'] },
      { n: 'Fewer wrong answers at night', spans: [[6]], doing: 'Reading night.log' },
      { n: 'Shorter greetings', spans: [[190, 130]], says: 'The bot greets in one line.', task: 'heard', heard: 1 },
      { n: 'Answers in Dutch', a: 'g', spans: [[248, 171]], says: 'The bot answers in Dutch when the question is in Dutch. 24 questions were tried.', seen: true },
    ],
  },
  'recipe-box': { order: ['Sort the list as the shop is built.', 100], old: 9, works: [{ n: 'Shopping list by aisle', spans: [[99]], says: 'Milk and eggs stand together now.' }] },
  'field-notes': { order: ['An index, so that I find things again.', 80], old: 12, works: [{ n: 'Index of the notes', spans: [[80, 20]], asks: ['Birds by their name or by the day?', 'By name', 'By day'] }, { n: 'Dates in German', spans: [[200, 150]], says: 'Every date has its weekday.', ends: 'Shall the months stand in words too?' }] },
  'tool-box': { order: ['The logs are too long.', 60], old: 5, works: [{ n: 'Shorter logs: only what failed, with ten lines around it, and never the same line twice in a row', spans: [[60, 25]], says: 'Aynı satır artık iki kez yazılmıyor; kayıtlar yarı yarıya kısaldı.' }] },
};
const NAMES = ['web-shop', 'help-bot', 'recipe-box', 'field-notes', 'tool-box', 'old-site'];
const QUIET: Record<string, [string, number]> = { 'recipe-box': ['Shopping list by aisle', 2.4], 'field-notes': ['Index of the notes', 3], 'tool-box': ['Shorter logs', 4], 'old-site': ['Redirects of the old pages', 16] };
const OLD = ['Tidy the release script', 'Eski kayıtları temizle', 'Why is the build slow', 'Retry on a lost network', 'Email texts in German', 'Two prices were wrong', 'A map of the shops'];

let hours: Record<Id, [from: number, to?: number][]> = {};

export function workDay(data: DemoData, state: AppState, busy: number, now: number): DemoData {
  const ago = (min: number): IsoTime => new Date(now - min * MIN).toISOString();
  const [like, likeTask] = [state.chats[0]!, state.tasks[0]!];
  const projects: Project[] = NAMES.map((name) => ({ id: name, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: null, copyFiles: [] }));
  const accounts = { w: 'acc-work', p: 'acc-personal', g: 'acc-gemini' };
  const [chats, tasks, lines]: [Chat[], Task[], TranscriptEvent[]] = [[], [], []];
  const ready: Id[] = [];
  const looks: BranchLook[] = [];
  hours = {};
  const chat = (projectId: Id, id: Id, name: string, x: Partial<Chat>): Chat => ({
    ...like, id, name, projectId, accountId: 'acc-work', taskId: null, parentId: null, startedBy: null, isCoder: false, state: 'idle', waitingFor: null, step: null, quietSince: null, agents: undefined, openRequests: undefined,
    needs: undefined, called: undefined, failedCommand: null, found: null, closedAt: null, unread: false, screenWaits: null, limitResetsAt: null, openElsewhere: false, moved: null, stoppedAt: null, words: undefined, ...x,
  });
  NAMES.slice(0, busy).forEach((project) => {
    const day = DAYS[project]!;
    day.works.forEach((w, i) => {
      const id = `${project}-${i}`;
      const [from, to] = [w.spans[0]![0], w.spans.at(-1)![1]];
      const goes = to === undefined;
      const end = to ?? 2 * (i % 3);
      const taskId = w.task ? `t-${id}` : null;
      const text = w.says ?? '';
      const agent = (k: number): ChatAgent => ({ id: `${id}a${k}`, parentId: null, callId: `${id}a${k}`, name: `Look at part ${k + 1}`, kind: 'Explore', state: 'working', step: null, startedAt: ago(20), endedAt: null, lastAt: ago(1) });
      const asked = day.order[1] === from ? day.order[0] : `${w.n}, please.`;
      chats.push(
        chat(project, id, w.task ? (w.who ?? 'Engineer') : w.n, {
          accountId: accounts[w.a ?? 'w'], taskId, isCoder: !!taskId, createdAt: ago(from), lastTurnAt: ago(end), lookedAt: w.seen ? ago(end - 1) : undefined,
          state: w.runs ? 'needs_permission' : w.asks ? 'asked_you' : w.failed ? 'crashed' : goes ? 'working' : 'idle',
          step: goes ? { text: w.doing ?? 'Running npm test', since: ago(1) } : null,
          agents: w.agents ? Array.from({ length: w.agents }, (_, k) => agent(k)) : undefined,
          words: {
            seq: 9, asked: { text: asked, at: ago(from) }, orderAt: ago(from), userAt: ago(from), ...(goes ? {} : { answeredAt: ago(end) }), ...(text && { said: { text, at: ago(end) } }),
            ...(w.ends && { ends: { id: `ends:${id}`, text: w.ends, at: ago(end), over: true as const } }),
            ...(w.asks && { asks: { id: 'q', text: w.asks[0], at: ago(end) } }), ...(w.failed && { failed: { text: w.failed, at: ago(end) } }),
          },
        }),
      );
      hours[id] = w.spans;
      if (w.with && taskId) {
        chats.push(chat(project, `${id}-with`, w.with, { taskId, parentId: id, createdAt: ago(from - 20), lastTurnAt: ago(28), words: { seq: 3, orderAt: ago(40), answeredAt: ago(28), said: { text: 'The wide size is right.', at: ago(28) } } }));
        hours[`${id}-with`] = [[40, 28]];
      }
      if (taskId) {
        const found = Array.from({ length: w.heard ?? 0 }, (_, k) => ({ id: `f${k}`, kind: 'open' as const, by: { chatId: id, agent: 'Check the limits' }, at: ago(end), text: `Requests of part ${k + 1} that come in the same second are counted once.`, place: { chatId: id, seq: 1 }, told: null }));
        tasks.push({
          ...likeTask, id: taskId, projectId: project, name: w.n, status: 'open', branch: `task/${id}`, codeBranch: `task/${id}`, baseBranch: 'main', coderChatId: id, suggestedBy: null, reason: null, log: [], createdAt: ago(from),
          merged: w.task === 'merged' ? { head: 'abc', at: ago(end) } : null, pull: null, checks: { failed: 0, kinds: [{ kind: 'test', is: 'passed', at: ago(end), files: 0 }] }, pullNews: undefined, meanwhile: undefined, pair: undefined,
          unheard: found.length && w.task !== 'merged' ? { state: 'answered', at: ago(end), leadId: id, asked: ago(end), newer: null, toldSince: null, answer: { at: ago(end), model: 'Sonnet', reports: 2, leftOut: 0, findings: found }, earlier: [] } : undefined,
        });
        const all = { read: 1, of: 1 };
        if (found.length && w.task === 'merged')
          looks.push({
            id: `l-${id}`, chatId: id, chatName: w.n, projectId: project, remote: `origin/${id}`, branch: id, commit: `demo-${id}`, pushedAt: ago(end + 1), pull: 212, merged: ago(end), at: ago(end), state: 'looked', model: 'Sonnet', began: ago(from),
            reports: { read: 1, leftOut: 0 }, change: { letters: all, commands: all }, told: [], findings: found.map((f) => ({ ...f, loud: true })),
          });
        if (w.task === 'ready' || w.task === 'heard') ready.push(taskId);
      }
      const line = (item: TranscriptEvent['item']) => lines.push({ chatId: id, seq: 1, at: ago(end), item });
      if (w.runs) line({ type: 'permission_request', requestId: 'r', tool: 'Bash', input: { command: w.runs } });
      if (w.asks) line({ type: 'question', requestId: 'q', questions: [{ header: '', question: w.asks[0], multiSelect: false, options: w.asks.slice(1).map((label) => ({ label, description: '' })) }] });
    });
  });
  NAMES.forEach((project, k) => {
    const [last, days] = k < busy ? ['', 1] : QUIET[project]!;
    for (let i = 0; i < (DAYS[project]?.old ?? 4); i++) {
      const min = (k < busy ? 1 + Math.floor(i / 3) : days + i) * 24 * 60 + i;
      const id = `${project}-old-${i}`;
      const n = Math.floor(i / OLD.length);
      chats.push(chat(project, id, i || !last ? `${OLD[(i + k) % OLD.length]}${n ? ` ${n + 1}` : ''}` : last, { createdAt: ago(min + 60), lastTurnAt: ago(min), lookedAt: ago(min - 1), words: { seq: 4, asked: { text: 'Look at this one, please.', at: ago(min + 40) }, orderAt: ago(min + 40), answeredAt: ago(min), said: { text: 'The cause is found, and a test holds it.', at: ago(min) } } }));
      hours[id] = [[min + 40, min]];
    }
  });
  const next: AppState = { ...state, projects, tasks, chats, messages: [], removedChats: [], messagesHidden: 0, pairs: [], branchLooks: looks, mixes: [] };
  return { ...data, events: [{ type: 'snapshot', state: next }, ...lines.map((event) => ({ type: 'transcript' as const, event }))], live: [[]], tick: undefined, ready };
}

// When the chats were at work, as the engine would say it: what the day above tells, else from the last order to the answer.
export function demoDay(app: AppState, projectId: Id, since: IsoTime): ProjectDay {
  const now = Date.now();
  const first = Date.parse(since);
  const chats = app.chats.flatMap((c) => {
    if (c.projectId !== projectId) return [];
    const open = atWork(c);
    const told = hours[c.id]?.map(([a, b]) => ({ from: began - a * MIN, to: b === undefined ? null : began - b * MIN }));
    const all = told ?? (c.words?.orderAt ? [{ from: Date.parse(c.words.orderAt), to: open ? null : Date.parse(c.words.answeredAt ?? c.lastTurnAt ?? c.words.orderAt) }] : []);
    const spans = all.flatMap(({ from, to }) => ((to ?? now) < first ? [] : [{ from: new Date(Math.max(first, from)).toISOString(), to: new Date(to ?? now).toISOString(), ...(to === null && open ? { open: true as const } : {}) }]));
    return spans.length ? [{ chatId: c.id, spans }] : [];
  });
  return { projectId, from: since, to: new Date(now).toISOString(), chats };
}
const began = Date.now(); // the page made its day then

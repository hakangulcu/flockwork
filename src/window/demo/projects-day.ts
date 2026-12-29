// Days to look at All projects with (?projects=three, five, one, hidden, agents, eleven, idle, talk, work, busy): every name and word here is made up.
// 'full' is the size of a real one, and it runs (full-day.ts). 'work' has the pieces of a whole day in two projects, 'busy' in five (work-day.ts).
import type { AppState, Chat, ChatAgent, EngineEvent, Id, Message, Project, TranscriptEvent } from '../../shared/protocol';
import type { DemoData } from './data';
import { FULL, MANY, runs } from './full-day';
import { workDay } from './work-day';

export const DAYS = ['three', 'five', 'one', 'hidden', 'agents', 'eleven', 'idle', 'talk', 'full', 'work', 'busy'] as const;
export type ProjectsDay = (typeof DAYS)[number];

const MIN = 60_000;
const NAMES = ['harbor', 'atlas', 'little-shop', 'field-notes', 'tooling', 'docs-site', 'phone-app', 'billing', 'playground', 'school', 'website'];
const OLD = ['Tidy the release script', 'Eski kayıtları temizle', 'Yazdırma görünümü', 'Why is the build slow', 'Retry on a lost network', 'Cut the bundle in two', 'Sepet toplamı yanlış', 'Email texts in German', 'Fix the flaky date test', 'Rename the env vars', 'Which cache do we need?', 'Ask about the licence', 'Compare the two queues', 'Test data for refunds', 'First look at the API', 'Icons for dark mode'];
const SAID = ['All 14 have the new names, in the code and in the docs.', 'The cause is found: the cache was read before it was written.', 'Üç dosyadan ikisi hazır, sonuncusu testte.', 'Two prices were rounded twice, both are mended.', 'Every example runs again.'];
const JOBS = ['Read the error log of last night', 'Check the time zones', 'Find every caller of parseDate', 'Write the failing test first', 'Compare the two exports', 'Try the upgrade on a copy', 'Test on a slow network', 'Rename the settings keys', 'Read the docs of the API'];

const ORDERS: Record<string, string> = { harbor: 'Work without a network by Friday. Nothing may get lost.', atlas: 'Filtreler bugün bitsin, import gece çalışsın.', 'little-shop': 'Every screen in dark, and the costs of each day.', tooling: 'Bring payments to version 5 this week. Nothing may change on old receipts.' };

export interface Who {
  n: string;
  a?: 'w' | 'p' | 'g';
  by?: string;
  says?: string;
  asks?: string;
  runs?: string; // it asks whether it may run this
  min?: number; // since it said that
  is?: Chat['state'];
  waits?: string;
  quiet?: number;
  crashed?: boolean;
  limit?: number; // min until its account has room again
  agents?: readonly [working: number, done: number];
}
const BUSY: Record<string, { who: Who[]; talks?: [from: string, to: string, text: string, min: number][] }> = {
  harbor: {
    who: [
      { n: 'Offline sync', says: 'Two of three parts are done; the last one waits for the test run.', agents: [2, 7] },
      { n: 'Sign-in flow', a: 'g', by: 'Offline sync', says: 'Owner, admin and member can sign in now.', agents: [2, 1], min: 2 },
      { n: 'Crash on resume', a: 'p', says: 'Tests pass. I write the summary now.', min: 14 },
    ],
    talks: [['Offline sync', 'Sign-in flow', 'Which roles are there?', 9], ['Sign-in flow', 'Offline sync', 'Owner, admin and member can sign in.', 1]],
  },
  atlas: {
    who: [
      { n: 'Nightly import', says: 'Üç dosyadan ikisi hazır, sonuncusu testte.', agents: [4, 2] },
      { n: 'Search filters', a: 'g', asks: 'Keep the old token table for one more release?', agents: [2, 0], min: 6 },
      { n: 'Filter tests', by: 'Search filters', waits: 'Search filters', says: 'The cases for the old table are ready.', min: 12 },
    ],
    talks: [['Search filters', 'Nightly import', 'Which table do I read tomorrow?', 11], ['Nightly import', 'Search filters', 'The import writes the new table from tonight', 7]],
  },
  'little-shop': {
    who: [
      { n: 'Dark theme', a: 'g', says: 'The cause is found: the cache was read before it was written.', agents: [8, 9] },
      { n: 'Cost report', says: 'Every day has one line now. I write the sum below them.', agents: [1, 0], min: 3 },
      { n: 'Push alerts', a: 'p', says: 'Alerts arrive once, not twice.', quiet: 14, min: 16 },
      { n: 'Price rounding', crashed: true, says: 'I look at the last cent.', min: 40 },
    ],
    talks: [['Cost report', 'Nightly import', 'Does the importer keep the payer?', 4]],
  },
  'field-notes': { who: [{ n: 'Schema checks', says: 'Two of three parts are done; the last one waits for the test run.' }, { n: 'Labels in German', a: 'g', limit: 95 }] },
  'docs-site': { who: [{ n: 'Preview of the docs', runs: 'npm run docs:build -- --out /tmp/docs-preview --base /preview/\nnpx serve /tmp/docs-preview', min: 3 }] },
  tooling: { who: [{ n: 'Upgrade the payment library to version 5', a: 'g', says: 'The cause is found: the cache was read before it was written.', agents: [4, 3] }] },
};
// 'talk': long words, three that talk, one that has been silent for ten minutes soon, and one to which a letter comes after 25 s.
const TALKS: Record<string, [from: string, to: string, text: string, min: number][]> = {
  harbor: [
    ['Offline sync', 'Sign-in flow', 'Which roles are there, and may a member of two teams have two of them?', 9.7],
    ['Sign-in flow', 'Offline sync', 'Owner, admin and member. A member of two teams has the higher one of both, on every page and in every export', 9.4],
    ['Sign-in flow', 'Crash on resume', 'Do you still change resume.ts?', 3],
    ['Crash on resume', 'Sign-in flow', 'No, it is yours.', 2],
  ],
  atlas: [['Search filters', 'Nightly import', 'Which table do I read tomorrow?', 31], ['Nightly import', 'Search filters', 'The import writes the new table from tonight', 27]],
  'little-shop': [['Dark theme', 'Cost report', 'src/window/report/DayTotalsByPersonAndProject.tsx is mine', 3], ['Cost report', 'Dark theme', 'Look at src/window/report/DayTotalsByPersonAndProject.tsx', 2]],
};
const SWARM: Who[] = [
  { n: 'Find and prove every fault before the release', says: '31 areas are read, 54 are still open. Nine faults are proved so far; two of them lose data, and both have a test that fails.', agents: [85, 0] },
  { n: 'Release notes', a: 'g', by: 'Find and prove every fault before the release', says: 'The notes hold what is proved, and nothing else.', min: 5 },
];

export function withProjects(data: DemoData, day: ProjectsDay, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  if (day === 'work' || day === 'busy') return workDay(data, snap.state, day === 'busy' ? 5 : 2, now);
  const { state } = snap;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const names = NAMES.slice(0, { three: 3, five: 5, one: 1, hidden: 4, agents: 2, eleven: 11, idle: 3, talk: 5, full: 6 }[day as Exclude<ProjectsDay, 'work' | 'busy'>]);
  const projects: Project[] = names.map((name) => ({ id: name, name, repoPath: `/Users/demo/code/${name}`, baseBranch: 'main', setupCommand: null, copyFiles: [] }));
  const accounts = { w: 'acc-work', p: 'acc-personal', g: 'acc-gemini' };
  const like = state.chats[0]!;
  let nr = 0;
  const chat = (projectId: Id, name: string, x: Partial<Chat>): Chat => ({
    ...like, id: `${projectId}-${++nr}`, name, projectId, accountId: 'acc-work', taskId: null, parentId: null, startedBy: null, isCoder: false, state: 'idle', waitingFor: null, step: null, quietSince: null, agents: undefined, openRequests: undefined,
    needs: undefined, called: undefined, failedCommand: null, found: null, closedAt: null, unread: false, screenWaits: null, limitResetsAt: null, openElsewhere: false, moved: null, stoppedAt: null, words: undefined, createdAt: ago(300 - nr), lastTurnAt: ago(5), ...x,
  });
  const agent = (id: Id, i: number, done: boolean): ChatAgent => ({ id: `${id}a${i}`, parentId: null, callId: `${id}a${i}`, name: `${JOBS[i % JOBS.length]}${i < JOBS.length ? '' : ` ${1 + Math.floor(i / JOBS.length)}`}`, kind: i % 3 ? 'implementer' : 'Explore', state: done ? 'done' : 'working', step: done ? null : 'Running the unit tests', startedAt: ago(30), endedAt: done ? ago(4) : null, lastAt: ago(done ? 4 : i % 7 === 5 ? 9 : 1) });
  const chats: Chat[] = [];
  const messages: Message[] = [];
  const idOf = (name: string) => chats.find((c) => c.name === name)!.id;
  // Two projects of 'three' work, the third is quiet.
  const busy = (name: string): Who[] => (day === 'idle' ? [] : day === 'full' ? (FULL[name] ?? []) : day === 'agents' && name === 'harbor' ? SWARM : day === 'three' && name === 'little-shop' ? [] : (BUSY[name]?.who ?? []));
  for (const p of projects) {
    for (const w of busy(p.name)) {
      const min = w.min ?? 1;
      const c = chat(p.id, w.n, {
        accountId: accounts[w.a ?? 'w'],
        parentId: w.by ? idOf(w.by) : null,
        state: w.runs ? 'needs_permission' : w.asks ? 'asked_you' : w.waits ? 'waiting_for_chat' : w.crashed ? 'crashed' : w.limit ? 'account_limit' : 'working',
        waitingFor: w.waits ? idOf(w.waits) : null,
        limitResetsAt: w.limit ? ago(-w.limit) : null,
        step: w.runs || w.asks || w.waits || w.crashed || w.limit ? null : { text: 'Running npm test', since: ago(1) },
        quietSince: w.quiet ? ago(w.quiet) : null,
        lastTurnAt: ago(min),
        words: { seq: 9, asked: { text: ORDERS[p.name] ?? 'Look at this one, please.', at: ago(w.by ? 95 : 90), ...(w.by && { byChat: true as const }) }, orderAt: ago(90), answeredAt: ago(min), userAt: ago(90), ...(w.says && { said: { text: w.says, at: ago(min) } }), ...(w.asks && { asks: { id: 'q', text: w.asks, at: ago(min) } }), ...(w.crashed && { failed: { text: 'the CLI ended with code 1.', at: ago(min) } }) },
      });
      if (w.agents) c.agents = Array.from({ length: w.agents[0] + w.agents[1] }, (_, i) => agent(c.id, i, i % 2 === 1 ? i < 2 * w.agents![1] : i >= 2 * w.agents![0]));
      chats.push(c);
    }
  }
  for (const p of projects) for (const [from, to, text, min] of busy(p.name).length ? ((day === 'talk' ? TALKS[p.name] : BUSY[p.name]?.talks) ?? []) : [])
    if (chats.some((c) => c.name === from) && chats.some((c) => c.name === to)) messages.push({ id: `m${messages.length}`, from: idOf(from), to: idOf(to), kind: 'tell', text, summary: text, replyTo: null, status: 'delivered', reason: null, at: ago(min) } as Message);
  const many = { three: [31, 24, 18], five: [96, 71, 58, 41, 24], one: [12], hidden: [31, 24, 18, 9], agents: [22, 14], idle: [31, 24, 18], talk: [96, 71, 58, 41, 24], eleven: [31, 58, 62, 112, 24, 9, 7, 5, 3, 2, 1], full: MANY }[day as Exclude<ProjectsDay, 'work' | 'busy'>];
  projects.forEach((p, k) => {
    for (let i = 0; i < many[k]!; i++) {
      const min = k * 700 + 60 + i * i * 47 + i * 300;
      const fresh = i === 0 && k % 2 === 0;
      chats.push(chat(p.id, `${OLD[(i + 5 * k) % OLD.length]}${i < OLD.length ? '' : ` ${1 + Math.floor(i / OLD.length)}`}`, { accountId: Object.values(accounts)[i % 3]!, createdAt: ago(min + 60), lastTurnAt: ago(min), words: { seq: 9, answeredAt: ago(min), orderAt: ago(min + 30), said: { text: SAID[(i + k) % SAID.length]!, at: ago(min) } }, lookedAt: fresh ? ago(min + 40) : ago(1) }));
    }
  });
  const letter = (app: AppState, n: number): EngineEvent => {
    const last = messages.find((m) => m.text.startsWith('The import writes'))!;
    return n ? { type: 'chat', chat: app.chats[0]! } : { type: 'message', message: { ...last, id: 'later', text: 'The old table goes on Friday', summary: 'The old table goes on Friday', at: new Date().toISOString() } };
  };
  const next: AppState = { ...state, projects, tasks: [], chats, messages, removedChats: [], messagesHidden: 0, pairs: [] };
  // Its question has answers to pick.
  const asker = chats.find((c) => c.state === 'asked_you');
  const question = asker && { type: 'question' as const, requestId: 'q', questions: [{ header: 'Old tokens', question: asker.words!.asks!.text, multiSelect: false, options: [{ label: 'Yes, for one release', description: '' }, { label: 'No', description: '' }] }] };
  const lines = chats.flatMap((c): TranscriptEvent[] => (c.state === 'needs_permission' ? [{ chatId: c.id, seq: 1, at: ago(3), item: { type: 'permission_request', requestId: 'r', tool: 'Bash', input: { command: BUSY['docs-site']!.who[0]!.runs } } }] : c === asker ? [{ chatId: c.id, seq: 1, at: ago(6), item: question! }] : c.state === 'crashed' ? [{ chatId: c.id, seq: 1, at: ago(40), item: { type: 'error' as const, text: 'The CLI ended with code 1.' } }] : []));
  return { ...data, events: [{ type: 'snapshot', state: next }, ...lines.map((event) => ({ type: 'transcript' as const, event }))], live: [[]], tick: undefined, ...(day === 'full' && runs(chats, messages, now)), ...(day === 'talk' && { stream: { everyMs: 25_000, next: letter } }) };
}

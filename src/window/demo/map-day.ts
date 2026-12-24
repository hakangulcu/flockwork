// A day to look at the map with (open the window with ?day): three projects, 16 tasks, about 50 chats and 60 agents, with
// something of everything the map draws: a chat that is silent, ones that ask, a crash, chats that write to each other within a
// task, across tasks and across projects, chats in terminals, and work that has been quiet for hours. ?day=200 has that many
// chats, and ?day=few three projects without a task, with ten chats that run outside the app. Every name here is made up.
import type { Chat, ChatAgent, EngineEvent, Id, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { USER_LINE } from '../../shared/protocol';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { DemoData } from './data';
import { finishedStory } from './trail';

const MIN = 60_000;
type Acc = 'w' | 'p' | 'g'; // Claude Work, Claude Personal, Gemini
interface Who {
  n: string;
  a: Acc;
  by?: string; // the chat that manages it
  does?: string; // it works on this
  waits?: string; // for this chat
  said?: string; // it is done, with these last words
  asks?: string; // a question to the user
  runs?: string; // it wants to run this command
  quiet?: number; // no sign for so many minutes
  crashed?: string;
  agents?: number;
  failed?: number;
  broke?: string; // the last command of its turn, which failed
  found?: 'terminal' | 'command';
  rest?: number; // minutes since its last turn
}
const writes = (x: Who): boolean => x.n === 'Implementer' || x.n.endsWith(' engineer'); // the code of its task
interface Work {
  t: string | null; // a task, or null: outside every task
  g?: string; // the user put it into this group
  at?: [number, number]; // and there, in rem; without: the app orders it. null and at: the chats in terminals
  who: Who[];
}

const SHOP: Work[] = [
  { t: 'Checkout errors', who: [{ n: 'Lead', a: 'g', waits: 'Web engineer' }, { n: 'Web engineer', a: 'w', by: 'Lead', does: 'Running npm run test:browser', quiet: 14 }, { n: 'Log reader', a: 'g', by: 'Lead', said: 'Found two causes', rest: 9 }] },
  { t: 'Search filters', who: [{ n: 'Lead', a: 'w', waits: 'Implementer' }, { n: 'Implementer', a: 'w', by: 'Lead', runs: 'npm run index:rebuild -- --all-shops' }, { n: 'Tester', a: 'g', by: 'Lead', waits: 'Implementer' }] },
  { t: 'Refund flow', g: 'Payments', who: [{ n: 'Lead', a: 'p', waits: 'Payments engineer' }, { n: 'Reviewer', a: 'g', by: 'Lead', does: 'Reading refunds.ts' }, { n: 'Payments engineer', a: 'w', by: 'Lead', does: 'Running the refund tests', agents: 3 }] },
  { t: 'Price rounding', g: 'Payments', who: [{ n: 'Lead', a: 'w', waits: 'Implementer' }, { n: 'Implementer', a: 'g', by: 'Lead', does: 'Editing round.ts' }, { n: 'Tester', a: 'p', by: 'Lead', said: '18 cases pass', rest: 6 }] },
  {
    t: 'Move orders to Postgres',
    g: 'Storage',
    who: [
      { n: 'Lead', a: 'w', waits: 'Database engineer' },
      { n: 'Table checker', a: 'w', by: 'Lead', does: 'Comparing the tables', agents: 38, failed: 2 },
      { n: 'Planner', a: 'g', by: 'Lead', does: 'Reading orders.sql' },
      { n: 'Schema reader', a: 'g', by: 'Lead', said: 'Found 3 unused columns', rest: 12 },
      { n: 'Database engineer', a: 'w', by: 'Lead', does: 'Editing schema.ts' },
      { n: 'Reviewer', a: 'g', by: 'Database engineer', does: 'Reading schema.ts' },
      { n: 'Tester', a: 'p', by: 'Database engineer', does: 'Running npm test' },
    ],
  },
  { t: 'Rate limits', g: 'Storage', who: [{ n: 'Lead', a: 'w', said: 'Ready for you to merge', rest: 95 }, { n: 'Implementer', a: 'g', by: 'Lead', said: 'All tests pass', rest: 97 }] },
  {
    t: null,
    who: [
      { n: 'Tidy the release script', a: 'w', found: 'terminal', does: WAITS_FOR_USER },
      { n: 'Find dead code', a: 'w', found: 'terminal', does: 'Thinking', agents: 12 },
      { n: 'Why is the build slow', a: 'w', found: 'terminal', waits: 'Check the plan' },
      { n: 'Check the plan', a: 'g', by: 'Why is the build slow', found: 'command', does: 'Reading build.log' },
      ...['Rename the env vars', 'Compare the two queues', 'Try the new linter', 'Explain the cache'].map((n, i): Who => ({ n, a: i % 2 ? 'p' : 'w', found: 'terminal', rest: 50 + 30 * i })),
    ],
  },
];
// Arranged by hand.
const PHONE: Work[] = [
  { t: 'Push alerts', at: [0, 0], who: [{ n: 'Lead', a: 'p', asks: 'Keep the old token table for one more release?' }, { n: 'Implementer', a: 'w', by: 'Lead', waits: 'Lead' }] },
  { t: 'Offline mode', at: [22, 0], who: [{ n: 'Lead', a: 'w', waits: 'Sync engineer' }, { n: 'Sync engineer', a: 'w', by: 'Lead', does: 'Editing sync.ts', agents: 4 }, { n: 'Tester', a: 'g', by: 'Lead', said: 'Two cases fail offline', broke: 'npm test -- offline', rest: 8 }] },
  { t: 'New sign-in', g: 'Version 5', at: [57, 3.5], who: [{ n: 'Lead', a: 'p', waits: 'Mobile engineer' }, { n: 'Mobile engineer', a: 'w', by: 'Lead', does: 'Editing session.ts' }, { n: 'Designer', a: 'g', by: 'Lead', does: 'Reading the sketches' }] },
  { t: 'Upgrade the payment library to version 5', g: 'Version 5', at: [57, 29], who: [{ n: 'Lead', a: 'w', waits: 'Implementer' }, { n: 'Implementer', a: 'g', by: 'Lead', does: 'Running npm test' }] },
  { t: 'Dark theme', who: [{ n: 'UI engineer', a: 'w', said: 'All screens done', rest: 200 }] },
  { t: null, at: [0, 28], who: [{ n: 'Update the icons', a: 'p', found: 'terminal', does: 'Editing icons.ts' }, { n: 'Design notes', a: 'p', rest: 140 }] },
];
const DATA: Work[] = [
  { t: 'Nightly import', who: [{ n: 'Lead', a: 'w', waits: 'Data engineer' }, { n: 'Data engineer', a: 'p', by: 'Lead', crashed: 'The CLI ended with code 1.' }] },
  { t: 'Late events', who: [{ n: 'Lead', a: 'g', asks: 'How long do we wait for late events?' }, { n: 'Implementer', a: 'w', by: 'Lead', waits: 'Lead' }] },
  { t: 'Access rules', who: [{ n: 'Lead', a: 'w', waits: 'Security engineer' }, { n: 'Security engineer', a: 'w', by: 'Lead', does: 'Editing roles.sql', agents: 3 }, { n: 'Tester', a: 'p', by: 'Lead', does: 'Running pytest' }] },
  { t: 'Cost report', who: [{ n: 'Implementer', a: 'g', said: 'The report is in reports/cost.md', broke: 'npm run lint', rest: 180 }] },
  { t: 'Schema checks', who: [{ n: 'Lead', a: 'w', rest: 300 }, { n: 'Implementer', a: 'g', by: 'Lead', rest: 310 }] },
  { t: null, who: [{ n: 'Compare two queues', a: 'p', found: 'terminal', does: 'Reading queue.ts' }, { n: 'Query helper', a: 'w', does: 'Reading schema.sql' }, { n: 'On-call log', a: 'g', rest: 400 }] },
];
const DAY = [
  { id: 'p-shop', name: 'Shop', dir: 'shop', works: SHOP },
  { id: 'p-app', name: 'Phone app', dir: 'phone-app', works: PHONE },
  { id: 'p-data', name: 'Data platform', dir: 'data-platform', works: DATA },
];
const outside = (n: string, a: Acc, more: Partial<Who>): Who => ({ n, a, found: 'terminal', ...more });
const FEW: typeof DAY = [
  { id: 'p-shop', name: 'Shop', dir: 'shop', works: [{ t: null, who: [outside('Why are the tests slow', 'w', { does: 'Reading vitest.config.ts', agents: 12 }), outside('Read the old notes', 'p', { said: 'The plan is in notes/plan.md', rest: 4 })] }] },
  { id: 'p-data', name: 'Data platform', dir: 'data-platform', works: [{ t: null, who: [outside('Find the slow query, issue 2041', 'w', { does: WAITS_FOR_USER }), outside('Count the late events', 'w', { does: 'Running pytest' }), outside('Compare two queues', 'g', { said: 'The second one is faster', rest: 45 })] }] },
  { id: 'p-app', name: 'Phone app', dir: 'phone-app', works: [{ t: null, who: ['Update the icons', 'Explain the cache', 'Try the new linter', 'Rename the env vars', 'Draft the release notes'].map((n, i) => outside(n, i % 2 ? 'p' : 'w', { said: ['All icons are new', 'It is kept for a day', 'It finds 40 more places', 'All renamed', 'The draft is in notes.md'][i]!, rest: 3 + 20 * i })) }] },
];
// from, to, minutes ago, the question, and what it is about
const TALK: [string, string, number, string][] = [
  ['Refund flow/Payments engineer', 'Price rounding/Implementer', 2, 'How do you round: per line or per order?'],
  ['Move orders to Postgres/Database engineer', 'Price rounding/Implementer', 6, 'Which type holds a rounded price?'],
  ['Checkout errors/Log reader', 'Checkout errors/Web engineer', 9, 'Does the first error come from the cart?'],
  ['Why is the build slow', 'Check the plan', 3, 'Which step of this plan is the slowest?'],
  ['New sign-in/Mobile engineer', 'Access rules/Security engineer', 4, 'Which roles may start a session?'],
  ['Offline mode/Sync engineer', 'New sign-in/Mobile engineer', 5, 'How long is a session good without a network?'],
  ['Rate limits/Implementer', 'Move orders to Postgres/Lead', 100, 'Do the limits move to Postgres as well?'],
];
const JOBS = ['Find every caller', 'List the refund rules', 'Write cases for two refunds', 'Compare order_items of 2023', 'Compare refunds of 2024', 'Compare payments', 'Count the rows per month', 'Compare the currencies', 'Check the indexes', 'Read the failing log'];

export function withMapDay(data: DemoData, now = Date.now(), size: number | 'few' = 0): DemoData {
  const day = size === 'few' ? FEW : DAY;
  const least = size === 'few' ? 0 : size;
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const projects: Project[] = day.map((p) => ({ id: p.id, name: p.name, repoPath: `/Users/demo/code/${p.dir}`, baseBranch: 'main', setupCommand: null, copyFiles: [] }));
  const tasks: Task[] = [];
  const chats: Chat[] = [];
  const events: EngineEvent[] = [];
  const messages: Message[] = [];
  const say = (chatId: Id, ...items: TranscriptItem[]) => events.push(...items.map((item, i): EngineEvent => ({ type: 'transcript', event: { chatId, seq: i + 1, at: ago(3), item } })));
  const agentsOf = (chatId: Id, n: number, failed: number): ChatAgent[] =>
    Array.from({ length: n }, (_, k) => {
      const state = failed && (k === 12 || k === 21) ? 'failed' : k % 5 === (n > 6 ? 3 : 0) ? 'done' : 'working';
      const at = `${chatId}-s`;
      const parent = n > 6 && k > n - 5 ? (k > n - 3 ? n - 4 : 5) : null; // three levels
      return { id: at + k, parentId: parent === null ? null : at + parent, callId: at + k, name: `${JOBS[k % JOBS.length]}${k < JOBS.length ? '' : ` ${Math.floor(k / JOBS.length) + 1}`}`, kind: 'Explore', state, step: state === 'working' ? 'Searching the code' : null, startedAt: ago(5), endedAt: state === 'working' ? null : ago(1) };
    });
  const byPath = new Map<string, Id>();

  const add = (project: Project, w: Work, round: number) => {
    const tid = w.t && `day-t${tasks.length}`;
    const suffix = round ? ` ${round + 1}` : '';
    const slug = (w.t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-') + (round ? `-${round + 1}` : '');
    const where = w.t ? `/Users/demo/.orchestrator/worktrees/${project.id.slice(2)}/${slug}` : project.repoPath;
    const ids = new Map<string, Id>();
    for (const x of w.who) ids.set(x.n, `day-${chats.length + ids.size}`);
    for (const x of w.who) {
      const id = ids.get(x.n)!;
      const n = chats.length;
      if (!round) byPath.set(w.t ? `${w.t}/${x.n}` : x.n, id);
      const state: Chat['state'] = x.waits ? 'waiting_for_chat' : x.runs ? 'needs_permission' : x.asks ? 'asked_you' : x.crashed ? 'crashed' : x.does ? 'working' : 'idle';
      const accountId = { w: 'acc-work', p: 'acc-personal', g: 'acc-gemini' }[x.a];
      chats.push({
        id,
        name: x.n + (w.t ? '' : suffix),
        accountId,
        projectId: project.id,
        taskId: tid,
        parentId: x.by ? ids.get(x.by)! : null,
        isCoder: writes(x),
        model: x.a === 'g' ? 'gemini-4-neon' : n % 3 ? 'opus-5.5' : 'sonnet-5.5',
        effort: 'high',
        permissionMode: 'auto',
        cwd: where,
        sessionId: `demo-${id}`,
        state,
        waitingFor: x.waits ? ids.get(x.waits)! : null,
        step: x.does ? { text: x.does, since: ago(x.quiet ?? n % 4) } : null,
        quietSince: x.quiet ? ago(x.quiet) : null,
        ...(x.agents ? { agents: agentsOf(id, x.agents, x.failed ?? 0) } : {}),
        ...(x.broke ? { failedCommand: x.broke } : {}),
        card: { knows: x.n.toLowerCase(), sendMe: 'One question per message.', asksUserFirst: 'Pushing.' },
        contextTokens: 30_000 + 11_000 * (n % 20),
        contextWindow: x.a === 'g' ? 1_000_000 : 400_000,
        lastTurnAt: ago(x.rest ?? 2),
        warmUntil: x.a === 'g' ? null : ago((x.rest ?? 0) - 4),
        openElsewhere: !!x.found && !x.rest,
        ...(x.found ? { found: x.found, closedAt: x.rest ? ago(x.rest) : null } : {}),
        limitResetsAt: null,
        unread: false,
        openReason: null,
        commands: [],
        imageInput: x.a !== 'g',
        createdAt: ago(400 - (n % 100)),
        removedAt: null,
      });
      if (x.runs) say(id, { type: 'permission_request', requestId: `perm-${id}`, tool: 'Bash', input: { command: x.runs } });
      if (x.asks) say(id, { type: 'question', requestId: `q-${id}`, questions: [{ question: x.asks, header: 'Question', options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }], multiSelect: false }] });
      if (x.crashed) say(id, { type: 'error', text: x.crashed });
      if (x.said) say(id, { type: 'user_text', text: 'Go on.', from: 'user' }, { type: 'assistant_text', text: x.said }, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null });
    }
    if (w.t) tasks.push({ id: tid!, projectId: project.id, name: w.t + suffix, status: 'open', baseBranch: 'main', worktreePath: where, branch: `task/${slug}`, codeBranch: `task/${slug}`, codeWorktreePath: where, coderChatId: ids.get(w.who.find(writes)?.n ?? '') ?? null, suggestedBy: null, reason: null, log: [], createdAt: ago(400) });
  };
  for (let round = 0; !round || chats.length < least; round++) for (const [i, p] of day.entries()) for (const w of p.works) if (!round || chats.length < least) add(projects[i]!, w, round);
  for (const [i, { works }] of day.entries()) {
    const p = projects[i]!;
    const task = (w: Work) => tasks.find((t) => t.projectId === p.id && t.name === w.t);
    p.groups = [...new Set(works.flatMap((w) => w.g ?? []))].map((name) => ({ id: `day-g-${name}`, name, at: null }));
    p.places = Object.fromEntries(works.flatMap((w) => (w.at ? [[task(w)?.id ?? `term:${p.id}`, { x: w.at[0], y: w.at[1] }]] : [])));
    for (const w of works) if (w.g) task(w)!.groupId = `day-g-${w.g}`;
  }

  TALK.forEach(([from, to, min, text], i) => {
    const [a, b] = [byPath.get(from), byPath.get(to)];
    if (!a || !b) return;
    const ask: Message = { id: `day-m${i}`, from: a, to: b, kind: 'ask', text: `${USER_LINE}${text}\n${text}`, summary: text, replyTo: null, status: 'answered', reason: null, at: ago(min) };
    messages.push(ask, { id: `day-a${i}`, from: b, to: a, kind: 'answer', text: 'Per line, half up.', replyTo: ask.id, status: 'delivered', reason: null, at: ago(min - 0.5) });
  });

  // What happened in one that is ready.
  const [lead, coder] = ['Rate limits/Lead', 'Rate limits/Implementer'].map((x) => chats.find((c) => c.id === byPath.get(x)));
  if (lead && coder) {
    const story = finishedStory({ order: 'Let one shop send at most so many requests a minute, and say so in the docs.', question: 'How many requests a minute may one shop send?', said: '300', files: ['src/api/limit.ts', 'test/limit.test.ts', 'docs/api.md'], tests: 'npm test -- limit', last: 'All tests pass' }, lead, coder, now, 95);
    messages.push(...story.messages);
    events.splice(0, events.length, ...events.filter((e) => e.type !== 'transcript' || ![lead.id, coder.id].includes(e.event.chatId)), ...story.events);
  }

  const state = { ...snap.state, projects, tasks, chats, messages: messages.sort((a, b) => a.at.localeCompare(b.at)), messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: (all, n) => stepOn(all, n) };
}

const STEPS = ['Searching the code', 'Thinking', 'Running npm test', 'Editing schema.sql', 'Running git diff'];
// One moment later one chat at work does something else, and one agent ends.
function stepOn(chats: Chat[], n: number): Chat[] {
  const busy = chats.filter((c) => c.state === 'working' && !c.quietSince && c.step?.text !== WAITS_FOR_USER);
  const c = busy[n % Math.max(1, busy.length)];
  if (!c) return [];
  const since = new Date().toISOString();
  const ends = c.agents?.findLast((a) => a.state === 'working')?.id;
  return [{ ...c, step: { text: STEPS[n % STEPS.length]!, since }, ...(c.agents ? { agents: c.agents.map((a) => (a.id === ends ? { ...a, state: 'done' as const, step: null, endedAt: since } : a)) } : {}) }];
}

// The demo at full work (open the window with ?swarm): three projects, 16 tasks and about 50 chats in every state; one chat has 50
// agents on three levels, others 2 to 6, and agents start and end while you watch. Two more are only shown: they are open outside
// the app, one of them in a folder that is no project. Every name here is made up.
import type { Chat, ChatAgent, ChatState, EngineEvent, Id, Message, MessageKind, Project, Task, TranscriptItem } from '../../shared/protocol';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { DemoData } from './data';
import { refundStory } from './trail';
import { expiryStory } from './who-heard';

const MIN = 60_000;
const PROJECTS: { id: Id; name: string; dir: string; tasks: string[]; shared: string[] }[] = [
  { id: 'p-shop', name: 'Shop', dir: 'shop', tasks: ['Move orders to Postgres', 'Refund flow', 'Search filters', 'Checkout errors', 'Rate limits', 'Price rounding'], shared: ['Codebase guide', 'Release notes'] },
  { id: 'p-app', name: 'Phone app', dir: 'phone-app', tasks: ['Offline mode', 'Push alerts', 'New sign-in', 'Dark theme', 'Crash on resume'], shared: ['Design notes', 'Store listing'] },
  { id: 'p-data', name: 'Data platform', dir: 'data-platform', tasks: ['Nightly import', 'Cost report', 'Schema checks', 'Event replay', 'Access rules'], shared: ['Query helper', 'On-call log'] },
];
// The chats of the tasks in turn, so that every state shows somewhere: lead, coder and, in most, a third one.
const LEADS: ChatState[] = ['working', 'waiting_for_chat', 'working', 'idle', 'waiting_for_chat', 'finished_unread'];
const CODERS: ChatState[] = ['working', 'working', 'needs_permission', 'finished_unread', 'working', 'idle', 'crashed'];
const THIRDS: ChatState[] = ['idle', 'working', 'asked_you', 'idle', 'finished_unread', 'account_limit', 'stopped'];
const JOBS = ['Find every caller', 'Read the schema', 'Write the migration', 'Check the indexes', 'Compare both results', 'Test the rollback', 'List open edge cases', 'Read the failing log', 'Measure the slow query', 'Review the change'];
const STEPS = ['Searching the code', 'Reading orders.ts', 'Running npm test', 'Editing schema.sql', 'Thinking', 'Reading import.log', 'Running git diff'];

const agentOf = (chatId: Id, n: number, parentId: Id | null, at: string): ChatAgent => ({
  id: `${chatId}-s${n}`,
  parentId,
  callId: `${chatId}-s${n}`,
  name: `${JOBS[n % JOBS.length]}${n < JOBS.length ? '' : ` ${Math.floor(n / JOBS.length) + 1}`}`,
  kind: n % 3 ? 'Explore' : 'general-purpose',
  state: 'working',
  step: STEPS[n % STEPS.length]!,
  startedAt: at,
  endedAt: null,
});
const ended = (a: ChatAgent, at: string, n: number): ChatAgent => ({ ...a, state: n % 9 === 4 ? 'failed' : 'done', step: null, endedAt: at });
// Five agents of the chat itself, three of each of these, and then two of each of those: 5 + 15 + 30.
const starter = (chatId: Id, n: number, most: number): Id | null => {
  const at = most < 10 ? (n < 3 ? null : n - 3) : n < 5 ? null : n < 20 ? (n - 5) % 5 : 5 + ((n - 20) % 15);
  return at === null ? null : `${chatId}-s${at}`;
};

export function withSwarm(data: DemoData, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const projects: Project[] = PROJECTS.map((p) => ({ id: p.id, name: p.name, repoPath: `/Users/demo/code/${p.dir}`, baseBranch: 'main', setupCommand: null, copyFiles: [] }));
  const tasks: Task[] = [];
  const chats: Chat[] = [];
  const messages: Message[] = [];
  const transcripts: EngineEvent[] = [];
  const most = new Map<Id, number>(); // how many agents a chat starts in a turn

  const chat = (id: Id, name: string, project: Project, task: Task | null, parentId: Id | null, state: ChatState, x: Partial<Chat> = {}): Chat => {
    const n = chats.length;
    const accountId = ['acc-work', 'acc-personal', 'acc-work', 'acc-gemini'][n % 4]!;
    const gemini = accountId === 'acc-gemini';
    const c: Chat = {
      id,
      name,
      accountId,
      projectId: project.id,
      taskId: task?.id ?? null,
      parentId,
      isCoder: false,
      model: gemini ? 'gemini-4-neon' : n % 3 ? 'sonnet-5.5' : 'opus-5.5',
      effort: n % 2 ? 'high' : 'medium',
      permissionMode: 'auto',
      cwd: task?.worktreePath ?? project.repoPath,
      sessionId: `demo-${id}`,
      state,
      waitingFor: null,
      step: state === 'working' ? { text: STEPS[n % STEPS.length]!, since: ago(n % 6) } : null,
      quietSince: null,
      card: { knows: name.toLowerCase(), sendMe: 'One question per message.', asksUserFirst: 'Pushing.' },
      contextTokens: 20_000 + 9_000 * (n % 14),
      contextWindow: gemini ? 1_000_000 : 400_000,
      lastTurnAt: ago(2 + (n % 30)),
      warmUntil: gemini ? null : ago((n % 9) - 4),
      openElsewhere: false,
      limitResetsAt: state === 'account_limit' ? ago(-95) : null,
      unread: state === 'finished_unread',
      openReason: null,
      commands: [],
      imageInput: !gemini,
      createdAt: ago(240 - n),
      removedAt: null,
      ...x,
    };
    chats.push(c);
    return c;
  };
  const say = (chatId: Id, ...items: TranscriptItem[]) => transcripts.push(...items.map((item, i): EngineEvent => ({ type: 'transcript', event: { chatId, seq: i + 1, at: ago(3), item } })));
  const send = (from: Id, to: Id, kind: MessageKind, text: string, min: number) =>
    messages.push({ id: `sw${messages.length}`, from, to, kind, text, replyTo: null, status: kind === 'ask' ? 'answered' : 'delivered', reason: null, at: ago(min) });

  PROJECTS.forEach((p, pi) => {
    const project = projects[pi]!;
    p.shared.forEach((name, i) => chat(`${p.id}-x${i}`, name, project, null, null, i ? 'idle' : 'working', i && pi === 1 ? { lastTurnAt: null, contextTokens: null, warmUntil: null } : {}));
    p.tasks.forEach((name) => {
      const n = tasks.length;
      const branch = `task/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      const where = `/Users/demo/.orchestrator/worktrees/${p.dir}/${branch.slice(5)}`;
      const id = `t-sw${n}`;
      const task: Task = { id, projectId: p.id, name, status: 'open', baseBranch: 'main', worktreePath: where, branch, codeBranch: branch, codeWorktreePath: where, coderChatId: `${id}-code`, suggestedBy: null, reason: null, log: [], createdAt: ago(200 - n) };
      tasks.push(task);
      const big = n === 0;
      const leads = big ? 'working' : LEADS[n % LEADS.length]!;
      const lead = chat(`${id}-lead`, big ? 'Migration lead' : 'Lead', project, task, null, leads, leads === 'waiting_for_chat' ? { waitingFor: `${id}-code` } : {});
      const coder = chat(`${id}-code`, 'Implementer', project, task, lead.id, CODERS[n % CODERS.length]!, { isCoder: true });
      send(lead.id, coder.id, 'tell', `Start with ${name.toLowerCase()}: the smallest change first.`, 60 - n);
      if (big) most.set(lead.id, 50);
      else if (lead.state === 'working') most.set(lead.id, 2 + (n % 5));
      if (coder.state === 'working') most.set(coder.id, 2 + ((n * 3) % 5));
      if (coder.state === 'needs_permission') say(coder.id, { type: 'permission_request', requestId: `perm-${id}`, tool: 'Bash', input: { command: 'npm run migrate -- --dry-run' } });
      if (coder.state === 'crashed') say(coder.id, { type: 'error', text: 'The CLI ended with code 1.' });
      if (coder.state === 'finished_unread') say(coder.id, { type: 'assistant_text', text: `${name}: all tests pass, ready for a look.` });
      if (n % 8 !== 7) {
        const third = chat(`${id}-rev`, n % 2 ? 'Tester' : 'Reviewer', project, task, lead.id, THIRDS[n % THIRDS.length]!);
        if (third.state === 'asked_you') say(third.id, { type: 'question', requestId: `q-${id}`, questions: [{ question: 'Keep the old endpoint for one more release?', header: 'Endpoint', options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }], multiSelect: false }] });
        if (third.state === 'finished_unread') say(third.id, { type: 'assistant_text', text: 'Two small notes, nothing that blocks.' });
        if (n !== 1) send(third.id, coder.id, 'ask', 'Which test covers the empty case?', 30 - n);
      }
    });
    send(`${p.id}-x0`, `${tasks.at(-1)!.id}-lead`, 'ask', 'Is the old config still read anywhere?', 8);
  });

  const found: Project = { id: 'found-notes', name: 'notes', repoPath: '/Users/demo/notes', baseBranch: 'main', setupCommand: null, copyFiles: [], found: true };
  projects.push(found);
  chat('found-1', 'Why is the build slow', projects[0]!, null, null, 'working', { found: 'terminal', openElsewhere: true, card: undefined });
  chat('found-2', 'Plan the week', found, null, null, 'working', { found: 'claude_app', openElsewhere: true, card: undefined, accountId: 'acc-personal', model: 'sonnet-5.5', step: { text: WAITS_FOR_USER, since: ago(4) } });

  chat('found-6', 'Review the plan', projects[0]!, null, 'found-1', 'working', { found: 'command', openElsewhere: true, card: undefined });
  send('found-1', 'found-6', 'ask', 'Review the plan', 2);

  const closed = { found: 'terminal', card: undefined } as const;
  chat('found-3', 'Rename the env vars', projects[0]!, null, null, 'idle', { ...closed, closedAt: ago(6) });
  // Off the map: only in the history.
  const left = [
    chat('found-4', 'Compare the two queues', projects[0]!, null, null, 'idle', { ...closed, closedAt: ago(180), leftAt: ago(150) }),
    chat('found-5', 'Try the new linter', { ...found, id: 'found-tools', repoPath: '/Users/demo/code/tools' }, null, null, 'idle', { ...closed, closedAt: ago(2_900), leftAt: ago(2_870) }),
    ...[1, 2, 3].map((k) => chat(`found-run-${k}`, `Check part ${k}`, projects[0]!, null, 'found-1', 'idle', { found: 'command', card: undefined, closedAt: ago(100 * k), leftAt: ago(100 * k - 30) })),
  ];
  chats.splice(-left.length);

  // What happened in one of the tasks, line by line (trail.ts).
  const story = refundStory(chats.find((c) => c.id === 't-sw1-lead')!, now);
  chats.push(...story.chats);
  messages.push(...story.messages);
  transcripts.push(...story.transcripts);
  for (const id of ['t-sw1-lead', 't-sw1-code', 't-sw1-rev']) most.delete(id);

  // A rule that went from one chat to others (who-heard.ts).
  const rule = expiryStory(chats, now);
  messages.push(...rule.messages);
  transcripts.push(...rule.events);

  for (const [id, n] of most) {
    const c = chats.find((x) => x.id === id)!;
    c.agents = Array.from({ length: n }, (_, k) => {
      const a = agentOf(id, k, starter(id, k, n), ago(12 - (k * 10) / n));
      return k % 5 === 1 || (n > 10 && k % 11 === 4) ? ended(a, ago(1), k) : a;
    });
  }

  const state = { ...snap.state, projects, tasks, chats, messages: messages.sort((a, b) => a.at.localeCompare(b.at)), messagesHidden: 0, pairs: [], removedChats: left, rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...transcripts], live: story.live, older: [], tick: (all, n) => turnOn(all, n, most) };
}

// One moment later: in each of these chats some agents go on, one ends, new ones start. When all have ended the chat rests,
// and after a while it gets its next message.
function turnOn(chats: Chat[], n: number, most: Map<Id, number>): Chat[] {
  const at = new Date().toISOString();
  return chats.flatMap((c, i): Chat[] => {
    const max = most.get(c.id);
    if (!max || (max < 10 && (n + i) % 7)) return [];
    const agents = c.agents ?? [];
    const works = agents.filter((a) => a.state === 'working');
    if (c.state !== 'working') {
      const next = !works.length && c.state === 'finished_unread' && (n + i) % 5 === 0;
      return next ? [{ ...c, state: 'working', unread: false, step: { text: 'Thinking', since: at }, agents: undefined }] : [];
    }
    if (agents.length === max && !works.length) return [{ ...c, state: 'finished_unread', unread: true, step: null, lastTurnAt: at }];
    const ends = agents.length === max || n % 2 ? works[n % Math.max(1, works.length)]?.id : undefined;
    const going = agents.map((a, k) => (a.id === ends ? ended(a, at, k) : a.state === 'working' && (k + n) % 4 === 0 ? { ...a, step: STEPS[(k + n) % STEPS.length]! } : a));
    const more = Array.from({ length: Math.min(max > 10 ? 3 : 1, max - agents.length) }, (_, k) => agentOf(c.id, agents.length + k, starter(c.id, agents.length + k, max), at));
    return [{ ...c, agents: [...going, ...more] }];
  });
}

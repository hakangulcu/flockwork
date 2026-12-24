// A quiet day, as most days are (open the window with ?day=quiet): no task at work, ten chats in terminals, most of them quiet for
// days, with names that are sentences or a path. One waits for an answer in its terminal, one has an agent at work. Of five
// accounts one has 7% of its week left, and one is not signed in. Every name here is made up.
import type { Account, AccountLimits, Chat, EngineEvent, Id, Message, Project, Task, TranscriptItem } from '../../shared/protocol';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { DemoData } from './data';
import { finishedStory } from './trail';

const MIN = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

interface Open {
  id: Id;
  name: string;
  in: Id; // its project
  on: Id; // its account
  rest?: number; // minutes since its last turn, else it does something
  does?: string;
  since?: number; // for so many minutes
  agent?: string;
  // Where it is open. A chat that the app had already, and that the user opened in a terminal, was not found there ('taken').
  at: 'terminal' | 'claude_app' | 'taken';
  order: string;
  said: string;
}
const OPEN: Open[] = [
  { id: 'q-returns', name: 'Returns of last month: find why 214 rows are missing', in: 'p-shop', on: 'acc-personal', at: 'taken', does: WAITS_FOR_USER, since: 6, order: 'Find why 214 rows are missing in the returns of last month.', said: 'The rows are in the old table. Shall I copy them?' },
  { id: 'q-plan', name: 'read this and say what is missing', in: 'p-shop', on: 'acc-work', at: 'taken', does: '1 agent at work', since: 3, agent: 'Read the plan of the search', order: '/Users/demo/Desktop/shop/docs/plan-for-the-new-search.md read this and say what is missing', said: 'One agent reads the plan now.' },
  { id: 'q-ids', name: 'Order numbers for messages', in: 'p-shop', on: 'acc-work', at: 'taken', rest: 22 * HOUR, order: 'Which order number do we put in the messages?', said: 'The short one, as on the invoice.' },
  { id: 'q-bot', name: 'Yardım botu için yeni karşılama metni', in: 'p-bot', on: 'acc-work', at: 'terminal', rest: 13 * HOUR, order: 'Yeni karşılama metnini yaz.', said: 'Metin hazır.' },
  { id: 'q-ids-2', name: 'Order numbers for messages and what happens to deleted ones', in: 'p-shop', on: 'acc-personal', at: 'terminal', rest: 3 * DAY, order: 'What happens to the numbers of deleted orders?', said: 'They are never used again.' },
  { id: 'q-week', name: 'Plan the week', in: 'p-bot', on: 'acc-personal', at: 'claude_app', rest: 2 * DAY, order: 'Plan the week with me.', said: 'Here are the five days.' },
  { id: 'q-ids-3', name: 'Order numbers for cross-shop messages, second try', in: 'p-shop', on: 'acc-work', at: 'taken', rest: 4 * DAY, order: 'Try it again with one number for all shops.', said: 'One number works for all shops.' },
  { id: 'q-tone', name: 'Is the tone of the bot right for people who write in anger?', in: 'p-bot', on: 'acc-gemini', at: 'terminal', rest: 4 * DAY, order: 'Is the tone right for angry people?', said: 'It should say sorry first.' },
  { id: 'q-costs', name: 'Costs', in: 'p-notes', on: 'acc-personal', at: 'terminal', rest: 5 * DAY, order: 'Add up the costs of November.', said: 'The sum is in costs.md.' },
  { id: 'q-lint', name: 'Try the new linter', in: 'p-bot', on: 'acc-work', at: 'terminal', rest: 6 * DAY, order: 'Try the new linter.', said: 'It finds 40 more places.' },
];

export function withQuietDay(data: DemoData, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const later = (min: number) => ago(-min);
  const project = (id: Id, name: string, dir: string, found = false): Project => ({ id, name, repoPath: `/Users/demo/${dir}`, baseBranch: 'main', setupCommand: null, copyFiles: [], ...(found ? { found } : {}) });
  const projects = [project('p-shop', 'web-shop', 'Desktop/shop'), project('p-bot', 'support-bot', 'code/support-bot'), project('p-notes', 'notes', 'notes', true)];

  const gemini = snap.state.accounts.find((a) => a.id === 'acc-gemini')!;
  const more = (id: Id, name: string, x: Partial<Account>): Account => ({ ...gemini, id, name, configDir: `/Users/demo/.${id}`, look: { color: 'purple', icon: 'diamond' }, ...x });
  const accounts = [...snap.state.accounts, more('acc-gemini-2', 'Gemini Second', { email: 'alex@second.example' }), more('acc-gemini-3', 'Gemini Third', { look: { color: 'gray', icon: 'diamond' }, signedIn: false, email: null, plan: null, models: [] })];
  const limit = (accountId: Id, fiveHour: number, weekly: number, week: number): AccountLimits => ({ accountId, fiveHour: { usedPct: fiveHour, resetsAt: later(200) }, weekly: { usedPct: weekly, resetsAt: later(week) }, updatedAt: ago(2) });
  const limits = [limit('acc-work', 2, 73, 11 * HOUR), limit('acc-personal', 0, 93, 7 * HOUR), limit('acc-gemini', 0, 0, 6 * DAY), limit('acc-gemini-2', 0, 9, 6 * DAY)];

  const base = snap.state.chats[0]!;
  const chat = (id: Id, name: string, accountId: Id, projectId: Id, x: Partial<Chat>): Chat => ({
    ...base,
    id,
    name,
    accountId,
    projectId,
    taskId: null,
    parentId: null,
    isCoder: false,
    model: accounts.find((a) => a.id === accountId)!.models[0]!.id,
    cwd: projects.find((p) => p.id === projectId)!.repoPath,
    sessionId: `demo-${id}`,
    state: 'idle',
    waitingFor: null,
    step: null,
    agents: undefined,
    warmUntil: null,
    createdAt: ago(6 * DAY),
    ...x,
  });
  const chats = OPEN.map((o) =>
    chat(o.id, o.name, o.on, o.in, {
      openElsewhere: true,
      ...(o.at === 'taken' ? {} : { found: o.at, closedAt: null, card: undefined }),
      ...(o.does ? { state: 'working', step: { text: o.does, since: ago(o.since!) } } : {}),
      ...(o.agent ? { agents: [{ id: `${o.id}-a`, parentId: null, callId: `${o.id}-a`, name: o.agent, kind: 'Explore', state: 'working', step: 'Searching the code', startedAt: ago(o.since!), endedAt: null }] } : {}),
      lastTurnAt: ago(o.rest ?? o.since!),
      createdAt: ago((o.rest ?? 0) + DAY),
    }),
  );
  // Two tasks whose work ended days ago.
  const tasks = ['Faster search', 'Short answers'].map((name, i): Task => {
    const branch = `task/${name.toLowerCase().replace(' ', '-')}`;
    const where = `/Users/demo/.orchestrator/worktrees/${branch.slice(5)}`;
    const of = { taskId: `q-t${i}`, cwd: where };
    const projectId = projects[i]!.id;
    chats.push(chat(`q-t${i}-lead`, 'Lead', 'acc-work', projectId, { ...of, lastTurnAt: ago((2 + i) * DAY) }), chat(`q-t${i}-code`, 'Implementer', 'acc-gemini', projectId, { ...of, parentId: `q-t${i}-lead`, isCoder: true, lastTurnAt: ago((2 + i) * DAY + 5), ...(i ? { failedCommand: 'npm run lint' } : {}) }));
    return { id: `q-t${i}`, projectId, name, status: 'open', baseBranch: 'main', worktreePath: where, branch, codeBranch: branch, codeWorktreePath: where, coderChatId: `q-t${i}-code`, suggestedBy: null, reason: null, log: [], createdAt: ago(6 * DAY) };
  });

  const story = (o: Open): TranscriptItem[] => [
    { type: 'user_text', text: o.order, from: 'user' },
    { type: 'assistant_text', text: o.said },
    ...(o.does ? [] : [{ type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null } as const]),
  ];
  const events = OPEN.flatMap((o) => story(o).map((item, i): EngineEvent => ({ type: 'transcript', event: { chatId: o.id, seq: i + 1, at: ago(o.rest ?? o.since!), item } })));
  const asked: Message = { id: 'q-m1', from: 'q-ids-3', to: 'q-ids', kind: 'ask', text: 'Which order number do the messages carry?', replyTo: null, status: 'answered', reason: null, at: ago(4 * DAY) };
  const messages: Message[] = [asked, { ...asked, id: 'q-a1', from: 'q-ids', to: 'q-ids-3', kind: 'answer', text: 'The short one, as on the invoice.', replyTo: 'q-m1', status: 'delivered', at: ago(4 * DAY - 2) }];

  const [lead, coder] = ['q-t0-lead', 'q-t0-code'].map((id) => chats.find((c) => c.id === id)!);
  const search = finishedStory({ order: 'Make the search answer in less than 100 ms.', question: 'May it show at most 50 results?', said: 'Yes, 50 are enough', files: ['src/search/find.ts', 'test/find.test.ts', 'docs/search.md'], tests: 'npm test -- find', last: 'The search answers in 40 ms here.' }, lead!, coder!, now, 2 * DAY);
  messages.push(...search.messages);
  events.push(...search.events);

  const state = { ...snap.state, accounts, limits, projects, tasks, chats, messages, messagesHidden: 0, pairs: [], removedChats: [], rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...events], live: [[]], older: [], tick: undefined, lookedAt: ago(14 * HOUR), ready: [] };
}

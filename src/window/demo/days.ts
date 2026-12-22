// Three days for the home screen, made from the demo at full work: ?swarm is a heavy one, ?swarm=calm one on which nothing
// needs the user, ?swarm=first the first start, with only chats that the app found.
import type { AccountLimits, AppState, Chat, EngineEvent, Id, TranscriptItem } from '../../shared/protocol';
import { WAITS_FOR_USER } from '../../shared/describe';
import type { DemoData } from './data';

export type Day = 'heavy' | 'calm' | 'first';
const MIN = 60_000;

export function withDay(data: DemoData, day: Day, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const { state } = snap;
  const base = state.chats.find((c) => c.id === 'found-1')!;
  const found = (id: Id, name: string, accountId: Id, x: Partial<Chat>): Chat => ({
    ...base,
    id,
    name,
    accountId,
    sessionId: `demo-${id}`,
    model: state.accounts.find((a) => a.id === accountId)!.models[0]!.id,
    step: null,
    agents: undefined,
    lastTurnAt: ago(12),
    ...x,
  });
  const doing = (text: string, min = 2) => ({ state: 'working' as const, step: { text, since: ago(min) } });
  const agents = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `fa-${i}`, parentId: null, callId: `fa-${i}`, name: `Read part ${i + 1}`, kind: 'Explore', state: 'working' as const, step: 'Searching the code', startedAt: ago(4), endedAt: null }));
  const lookedAt = ago(95);
  const with_ = (next: Partial<AppState>, events: EngineEvent[], more: Partial<DemoData> = {}): DemoData => ({ ...data, lookedAt, events: [{ type: 'snapshot', state: { ...state, ...next } }, ...events], ...more });

  if (day === 'first') {
    const folders = [
      { id: 'found-shop', name: 'shop', repoPath: '/Users/demo/code/shop' },
      { id: 'found-app', name: 'phone-app', repoPath: '/Users/demo/code/phone-app' },
      { id: 'found-scripts', name: 'scripts', repoPath: '/Users/demo/scripts' },
    ].map((p) => ({ ...p, baseBranch: 'main', setupCommand: null, copyFiles: [], found: true }));
    const at = (projectId: Id, i: number) => ({ projectId, cwd: folders.find((f) => f.id === projectId)!.repoPath, createdAt: ago(200 - i) });
    const chats = [
      found('f-1', 'Fix the login redirect', 'acc-work', { ...at('found-shop', 0), ...doing(WAITS_FOR_USER, 4) }),
      found('f-2', 'Find slow queries', 'acc-work', { ...at('found-shop', 1), ...doing('Thinking'), agents: agents(5) }),
      found('f-3', 'Clean up the test data', 'acc-personal', { ...at('found-shop', 2), ...doing('Running npm test', 0) }),
      found('f-4', 'Plan the search page', 'acc-work', { ...at('found-shop', 3), state: 'idle' }),
      found('f-5', 'Update the icons', 'acc-personal', { ...at('found-app', 4), ...doing('Editing icons.ts', 0) }),
      found('f-6', 'Rename photos by date', 'acc-personal', { ...at('found-scripts', 5), state: 'idle', lastTurnAt: ago(26) }),
    ];
    return with_({ projects: folders, tasks: [], chats, messages: [], removedChats: [] }, [], { tick: undefined, live: [[]] });
  }

  const taskOf = (name: string) => state.tasks.find((t) => t.name === name)!.id;
  const terminals = [
    found('found-7', 'Find dead code', 'acc-work', { ...doing('Thinking'), agents: agents(24) }),
    found('found-8', 'Read the crash logs', 'acc-gemini', { ...doing('Reading crash-412.log'), projectId: 'p-app' }),
    found('found-9', 'Compare two queues', 'acc-personal', { ...doing('Reading queue.ts'), projectId: 'p-data' }),
  ];
  const merged = (name: string, min: number) => (t: AppState['tasks'][number]) => (t.name === name ? { ...t, merged: { head: 'a1', at: ago(min) } } : t);
  const moved = { fromAccountId: 'acc-personal', at: ago(40), why: 'limit' as const, mode: 'fork' as const };

  if (day === 'calm') {
    const works = ['Move orders to Postgres', 'Refund flow', 'Price rounding', 'Offline mode'].map(taskOf);
    const steps = ['', 'Running npm test -- refunds', 'Editing round.ts', 'Editing sync.ts'];
    const chats = state.chats
      .filter((c) => c.id !== 'found-2')
      .map((c): Chat => {
        const n = works.indexOf(c.taskId ?? '');
        const rest = { ...c, state: 'idle' as const, step: null, waitingFor: null, agents: undefined, unread: false, limitResetsAt: null, lastTurnAt: ago(180) };
        if (n < 0) return c.found ? c : c.taskId === taskOf('Rate limits') || c.taskId === taskOf('Cost report') ? { ...rest, lastTurnAt: ago(25) } : rest;
        if (!c.isCoder) return n || !c.agents ? rest : { ...c, agents: c.agents.map((a) => (a.state === 'failed' ? { ...a, endedAt: ago(70) } : a)) };
        return n ? { ...c, ...doing(steps[n]!, 0), agents: undefined, ...(n === 3 ? { accountId: 'acc-work', model: 'sonnet-5.5', moved } : {}) } : rest;
      });
    const limits = state.limits.map((l): AccountLimits => (l.accountId === 'acc-gemini' ? { ...l, fiveHour: { usedPct: 67, resetsAt: l.fiveHour!.resetsAt } } : l));
    // Nothing asks today; "Refund flow" keeps its story, with the question that was answered.
    const said = data.events.slice(1).filter((e) => e.type === 'transcript' && (e.event.chatId.startsWith('t-sw1-') || !['question', 'permission_request'].includes(e.event.item.type)));
    // The orders behind the lines of "Since you last looked", and what came of them.
    const told = (chat: Chat | undefined, from: number, to: number | null, order: string, answer: string): EngineEvent[] => {
      const items: [number, TranscriptItem][] = [[from, { type: 'user_text', text: order, from: 'user' }], [to ?? from - 1, { type: 'assistant_text', text: answer }]];
      if (to !== null) items.push([to, { type: 'turn_end', costUsd: null, inputTokens: 41_000, outputTokens: 2_300 }]);
      return chat && !said.some((e) => e.type === 'transcript' && e.event.chatId === chat.id) ? items.map(([min, item], i) => ({ type: 'transcript', event: { chatId: chat.id, seq: i + 1, at: ago(min), item } })) : [];
    };
    const agentsOf = chats.find((c) => c.taskId === works[0] && c.agents);
    const story = [
      ...told(chats.find((c) => c.id === state.tasks.find((t) => t.name === 'Cost report')!.coderChatId), 58, 25, 'Add a report of the cost of each day, by account.', 'The report is in: one line for each day and account, with a sum below. The tests pass.'),
      ...told(chats.find((c) => c.name === 'Rename the env vars'), 41, 27, 'Rename the env vars so that all of them start with SHOP_.', 'All 14 have the new names, in the code and in the docs.'),
      ...told(agentsOf, 95, null, 'Move the orders to Postgres. Read every caller first.', 'I read the callers with one agent for each part.'),
    ];
    return with_({ chats: [...chats, ...terminals], limits, tasks: state.tasks.map(merged('Rate limits', 12)) }, [...said, ...story], { tick: undefined, live: [[]], ready: [taskOf('Cost report')] });
  }

  const alerts = state.tasks.find((t) => t.name === 'Push alerts')!;
  const stuck = state.tasks.find((t) => t.name === 'Checkout errors')!.coderChatId;
  const filters = state.tasks.find((t) => t.name === 'Search filters')!.coderChatId!;
  const offline = state.tasks.find((t) => t.name === 'Offline mode')!;
  const asked: TranscriptItem = {
    type: 'question',
    requestId: 'q-alerts',
    questions: [{ question: 'Keep the old token table for one more release?', header: 'Old tokens', options: [{ label: 'Keep it', description: 'Old app versions go on getting alerts' }, { label: 'Drop it', description: 'One table less to look after' }], multiSelect: false }],
  };
  const chats = state.chats.map((c): Chat => {
    if (c.id === stuck) return { ...c, ...doing('Running npm run test:browser', 14), quietSince: ago(14), unread: false };
    if (c.id === alerts.coderChatId) return { ...c, state: 'asked_you', step: null, agents: undefined };
    if (c.taskId === alerts.id) return { ...c, state: 'waiting_for_chat', step: null, agents: undefined, waitingFor: alerts.coderChatId };
    if (c.name === 'Release notes') return { ...c, failedCommand: 'npm run docs:check' };
    if (c.id === offline.coderChatId) return { ...c, ...doing('Editing sync.ts'), accountId: 'acc-work', model: 'sonnet-5.5', limitResetsAt: null, moved };
    return c;
  });
  const events = data.events.slice(1).map((e): EngineEvent => (e.type === 'transcript' && e.event.chatId === filters && e.event.item.type === 'permission_request' ? { ...e, event: { ...e.event, item: { ...e.event.item, input: { command: 'npm run index:rebuild' } } } } : e));
  const limits = state.limits.map((l): AccountLimits => (l.accountId === 'acc-personal' ? { ...l, fiveHour: { usedPct: 100, resetsAt: l.fiveHour!.resetsAt } } : l.accountId === 'acc-gemini' ? { ...l, fiveHour: { usedPct: 67, resetsAt: l.fiveHour!.resetsAt } } : l));
  return with_({ chats: [...chats, ...terminals], limits, tasks: state.tasks.map(merged('Rate limits', 12)) }, [...events, { type: 'transcript', event: { chatId: alerts.coderChatId!, seq: 1, at: ago(9), item: asked } }]);
}

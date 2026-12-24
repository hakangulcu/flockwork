// A question with two answers that the user cannot choose between yet, and the two tasks that came of it (?both=<name>): before the
// press, each reason why it cannot be done, each step while it is made, and the pair afterwards. Every name and word here is made up.
import type { BothWhy, Chat, ChatBoth, EngineEvent, Id, IsoTime, MergeState, Project, Task, TaskPair, TranscriptItem, UserQuestion } from '../../shared/protocol';
import { answerName, toldTwin } from '../../shared/both';
import { heard } from '../../shared/says';
import type { DemoData } from './data';

const MIN = 60_000;
export const QUESTION = 'both-q';
const ASKED = 'The cart opens from the header now. Dialog or side panel?';
const OPTIONS = [
  { label: 'Dialog (Recommended)', description: 'Opens over the page and closes with Esc. The page behind it stands still.' },
  { label: 'Side panel', description: 'Slides in at the right. The page stays in use beside it.' },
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
};
export const WHY: Record<BothWhy, string> = {
  provider: 'Only a chat of Claude can be copied.',
  coder: 'This chat does not write the code of a task.',
  parts: 'It asks more than one thing.',
  options: 'There are no two answers to choose from.',
  agents: 'Its agent "Read the header" is still at work.',
  busy: '"Reviewer" is still at work in this task.',
  pair: 'This task is one of two already.',
  trust: 'You have not trusted this project yet.',
  session: 'This chat has no session yet that could be copied.',
  account: 'Claude Work is used up until 16:40.',
  rules: "Your company's rules do not allow this model.",
};
// Afterwards: how each of the two stands. work: both at work; half: the first is done; rest: both are; bad: the first failed; again: the second asks.
export const PAIRS = ['work', 'half', 'rest', 'bad', 'again'] as const;
export const BOTH_DAYS = [...Object.keys(BEFORE), ...Object.keys(WHY), ...PAIRS];

export function withBothDay(data: DemoData, which: string, now = Date.now()): DemoData {
  const snap = data.events[0];
  if (snap?.type !== 'snapshot') return data;
  const ago = (min: number): IsoTime => new Date(now - min * MIN).toISOString();
  const two = PAIRS.some((p) => p === which);
  const why = Object.hasOwn(WHY, which) ? (which as BothWhy) : undefined;
  const asked = two ? 214 : 3;
  const base = snap.state.chats[0]!;
  const project: Project = { id: 'p-shop', name: 'web-shop', repoPath: '/Users/demo/code/web-shop', baseBranch: 'main', setupCommand: 'npm ci', copyFiles: [] };
  const folder = (name: string): string => `/Users/demo/.orchestrator/worktrees/web-shop/${name}`;
  const [first, second] = [folder('cart-from-the-header'), folder('cart-from-the-header-side-panel')];
  const lines: EngineEvent[] = [];
  const chat = (id: Id, name: string, taskId: Id, cwd: string, more: Partial<Chat>, told: [number, TranscriptItem][]): Chat => {
    lines.push(...told.map(([min, item], i): EngineEvent => ({ type: 'transcript', event: { chatId: id, seq: i + 1, at: ago(min), item } })));
    const words = told.reduce<Chat['words']>((w, [min, item], i) => heard(w, item, ago(min), i + 1), undefined);
    return {
      ...{ ...base, id, name, accountId: 'acc-work', projectId: project.id, taskId, parentId: null, isCoder: false, cwd, sessionId: `demo-${id}`, model: snap.state.accounts.find((a) => a.id === 'acc-work')!.models[0]!.id },
      ...{ state: 'idle', waitingFor: null, step: null, agents: undefined, unread: false, openRequests: undefined, needs: undefined, limitResetsAt: null, quietSince: null, words, found: null, closedAt: null, openElsewhere: false, createdAt: ago(asked + 30), lastTurnAt: ago(told.at(-1)?.[0] ?? 1) },
      ...more,
    };
  };
  const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
  const over: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: 61_000, outputTokens: 5_400 };
  const question: TranscriptItem = { type: 'question', requestId: QUESTION, questions: [{ header: 'Cart', question: ASKED, multiSelect: false, options: OPTIONS }] };
  const doing = (text: string): Partial<Chat> => ({ state: 'working', step: { text, since: ago(2) } });
  const both = !two ? (why ? { can: false, why, says: WHY[why] } : BEFORE[which]?.(ago)) : undefined;

  const ends: [number, TranscriptItem][] = [[21, says('The cart opens as a dialog on every page. Esc and a press beside it close it.\n\nOne thing to know: at checkout it covers the sum while it is open.')], [21, over]];
  const one = chat('b-one', 'Implementer', 'b-cart', first, {
    ...{ parentId: 'b-lead', isCoder: true },
    ...(!two ? { state: 'asked_you', openRequests: [{ requestId: QUESTION, question: ASKED }], ...(both ? { both: { requestId: QUESTION, ...both } } : {}) } : which === 'work' ? doing('Editing CartDialog.tsx') : which === 'bad' ? { state: 'crashed' } : {}),
  }, [
    [asked + 28, { type: 'user_text', text: 'Let people open the cart from the header on every page. Keep the basket page on the phone.', from: 'b-lead' }],
    [asked + 1, says('The icon with its count stands in the header. What is left is the part that opens.')],
    [asked, question],
    ...(two ? ([[asked - 0.3, { type: 'question_answered', requestId: QUESTION, text: OPTIONS[0]!.label }], ...(which === 'work' ? [[6, says('The dialog opens on every page. I look at the keyboard now.')]] : which === 'bad' ? [[62, { type: 'error', text: 'The CLI ended by itself (exit code 137)' }]] : ends)] as [number, TranscriptItem][]) : []),
  ]);
  const works = two && one.state === 'working';
  const lead = chat('b-lead', 'Lead', 'b-cart', first, two && !works ? {} : { state: 'waiting_for_chat', waitingFor: one.id }, [[asked + 30, { type: 'user_text', text: 'Let people open the cart from the header on every page.', from: 'user' }], [asked + 29, says('I gave the work to Implementer.')]]);
  const width = 'The panel is 420 px wide. Shall people be able to drag it wider?';
  const twin = chat('b-two', 'Implementer 2', 'b-cart2', second, { isCoder: true, createdAt: ago(asked), ...(which === 'work' || which === 'half' ? doing('Running npm test -- cart') : which === 'again' ? { state: 'asked_you', openRequests: [{ requestId: 'both-q2', question: width }], both: { requestId: 'both-q2', can: false, why: 'pair', says: WHY.pair } } : {}) }, [
    [asked, { type: 'user_text', text: toldTwin({ question: ASKED, here: OPTIONS[1]!.label, there: OPTIONS[0]!.label, folder: second, branch: 'task/cart-from-the-header-side-panel', first }), from: 'app' }],
    [9, says('The panel stands. The header has a fixed width that is in its way: I take it out on all pages.')],
    ...((which === 'again' ? [[4, { type: 'question', requestId: 'both-q2', questions: [{ header: 'Width', question: width, multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }] }]] : which === 'rest' || which === 'bad' ? [[8, says('The cart slides in at the right, and the page stays in use beside it. I did not open the help pages.')], [8, over]] : []) as [number, TranscriptItem][]),
  ]);
  const task = (id: Id, name: string, cwd: string, coder: Id, pair?: TaskPair): Task => {
    const branch = `task/${cwd.split('/').at(-1)}`;
    return { id, projectId: project.id, name, status: 'open', baseBranch: 'main', worktreePath: cwd, branch, codeBranch: branch, codeWorktreePath: cwd, coderChatId: coder, suggestedBy: null, reason: null, log: [{ at: ago(asked + 30), level: 'info', text: `Made the worktree at ${cwd} on ${branch}.` }], createdAt: ago(pair?.made ? asked : asked + 30), ...(pair ? { pair } : {}) };
  };
  const [pairOne, pairTwo] = demoPair({ first: 'b-cart', second: 'b-cart2', one: one.id, two: twin.id, question: ASKED, here: OPTIONS[0]!, there: OPTIONS[1]!, since: ago(asked) });
  const file = (path: string, added: number, removed: number) => ({ path, added, removed });
  pairOne.changed = { files: [file('src/cart/CartDialog.tsx', 118, 0), file('src/cart/useCart.ts', 6, 1), file('src/header/Header.tsx', 9, 2), file('test/cart-dialog.test.tsx', 64, 0)] };
  pairTwo.changed = { files: [file('src/cart/CartPanel.tsx', 141, 0), file('src/checkout/Checkout.tsx', 12, 8), file('src/header/Header.tsx', 31, 24), file('src/header/header.css', 40, 31), file('test/cart-panel.test.tsx', 71, 0)], more: 3 };
  const name = 'Cart from the header';
  const tasks = [task('b-cart', name, first, one.id, two ? pairOne : undefined), ...(two ? [task('b-cart2', `${name}: ${OPTIONS[1]!.label}`, second, twin.id, pairTwo)] : [])];
  const blocked: Partial<MergeState> = { step: 'blocked', blocker: { text: '"Implementer" is still at work', items: [], fix: 'It can be merged once it is done.', ask: null } };
  const state = { ...snap.state, projects: [project], tasks, chats: [lead, one, ...(two ? [twin] : [])], messages: [], messagesHidden: 0, pairs: [], removedChats: [], sameWork: undefined, mixes: undefined, rules: snap.state.rules.filter((r) => r.scope.level === 'app') };
  return { ...data, events: [{ type: 'snapshot', state }, ...lines], live: [[]], older: [], tick: undefined, merges: { 'b-cart': works || !two || which === 'bad' ? blocked : { step: 'ready' }, 'b-cart2': twin.state === 'idle' ? { step: 'ready' } : blocked } };
}

type Option = { label: string; description: string };
export function demoPair(x: { first: Id; second: Id; one: Id; two: Id; question: string; here: Option; there: Option; since: IsoTime }): [TaskPair, TaskPair] {
  const { question, here, there, since } = x;
  return [
    { other: x.second, chatId: x.one, question, here: here.label, there: there.label, about: { here: here.description, there: there.description }, since, made: false },
    { other: x.first, chatId: x.two, question, here: there.label, there: here.label, about: { here: there.description, there: here.description }, since, made: true, left: ['.env.local', 'data/cart.sqlite'] },
  ];
}

// What a press makes: the first task with its half of the pair, the new one, and the copy of the chat that writes there.
export function demoGoesBoth(chat: Chat, task: Task, q: UserQuestion, here: string, there: string, now: IsoTime): { tasks: [Task, Task]; chat: Chat; told: string } {
  const [mine, others] = [here, there].map((label) => q.options.find((o) => o.label === label) ?? { label, description: '' }) as [Option, Option];
  const name = answerName(there);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const [folder, branch, id] = [`${task.worktreePath}-${slug}`, `${task.branch}-${slug}`, `${task.id}-${slug}`];
  const copy: Chat = { ...chat, id: `${chat.id}-${slug}`, name: `${chat.name} 2`, taskId: id, parentId: null, cwd: folder, state: 'working', step: { text: 'Thinking', since: now }, openRequests: undefined, both: undefined, createdAt: now };
  const [one, two] = demoPair({ first: task.id, second: id, one: chat.id, two: copy.id, question: q.question, here: mine, there: others, since: now });
  const second: Task = { ...task, id, name: `${task.name}: ${name}`, worktreePath: folder, codeWorktreePath: folder, branch, codeBranch: branch, coderChatId: copy.id, log: [], createdAt: now, pair: two };
  return { tasks: [{ ...task, pair: one }, second], chat: copy, told: toldTwin({ question: q.question, here: there, there: here, folder, branch, first: task.worktreePath! }) };
}

// A day on which the chats write a lot to each other (open the window with ?messages): two tasks whose leads ask their chats, and a
// chat that lets its commands ask Gemini seven short questions. Every name and word here is made up.
import type { Chat, Id, Message, Task } from '../../shared/protocol';
import type { DemoData } from './data';
import { withHomeDay } from './home-days';

const RULES = 'Read files only. Do not run commands.\n\n';
const SHORT: [min: number, name: string, question: string, answer?: string][] = [
  [4, 'Two numbers', 'What happens to an article that stands in both shops with two numbers?'],
  [4.2, 'Newer table', 'Which of the two tables is newer when both have a date?'],
  [5, 'Below zero', 'Can the stock of a shop fall below zero in the old tables?'],
  [10, 'Returned articles', 'Is a returned article counted at once or only after the check?', 'Only after the check. The old shop has a column for it.'],
  [11, 'Column res', 'What does the column “res” mean?', 'Reserved: somebody has it in the basket.'],
  [13, 'Unique numbers', 'Are the numbers of the second shop unique?', 'Yes, but 14 of them stand in the first shop too.'],
  [14, 'Old table', 'How often is the old table written?', 'Every night at three, whole.'],
];

export function withMessagesDay(data: DemoData, now = Date.now()): DemoData {
  const day = withHomeDay(data, 'told', now);
  const snap = day.events[0];
  if (snap?.type !== 'snapshot') return day;
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const { chats: before, tasks, ...state } = snap.state;
  const base = before.find((c) => c.id === 'h-rules')!;
  const task = (id: Id, name: string, coderChatId: Id): Task => ({ ...tasks[0]!, id, name, coderChatId, branch: `task/${id}`, codeBranch: `task/${id}`, worktreePath: `/Users/demo/.orchestrator/worktrees/${id}` });
  const chat = (id: Id, name: string, on: Id, x: Partial<Chat> = {}): Chat => ({ ...base, id, name, accountId: on, sessionId: `demo-${id}`, state: 'idle', step: null, words: undefined, createdAt: ago(90), lastTurnAt: ago(20), ...x });
  const works = (text: string): Partial<Chat> => ({ state: 'working', step: { text, since: ago(1) } });
  const [del, ref] = [{ taskId: 't-del' }, { taskId: 't-ref' }];
  const runs = SHORT.map(([min, name, , answer], i) =>
    chat(`m-run${i}`, name, 'acc-gemini', { parentId: 'o-stock', found: 'command', openElsewhere: !answer, createdAt: ago(min), lastTurnAt: ago(min - 1), ...(answer ? { closedAt: ago(min - 1) } : works('Thinking')) }));
  const chats = [
    ...before,
    chat('m-del', 'Lead', 'acc-work', { ...del, ...works('Reading the pictures') }),
    chat('m-ui', 'UI engineer', 'acc-gemini', { ...del, parentId: 'm-del', isCoder: true, ...works('Editing delivery.css') }),
    chat('m-look', 'Reviewer', 'acc-personal', { ...del, parentId: 'm-del' }),
    chat('m-ref', 'Lead', 'acc-work', ref),
    chat('m-pay', 'Payments engineer', 'acc-work', { ...ref, parentId: 'm-ref', isCoder: true }),
    chat('m-read', 'Reviewer', 'acc-gemini', { ...ref, parentId: 'm-ref' }),
    ...runs,
  ];
  const messages: Message[] = [];
  const said = (from: Id, to: Id, min: number, text: string, answer?: string, x: Partial<Message> = {}): void => {
    const id = x.id ?? `m${messages.length}`;
    messages.push({ id, from, to, kind: 'ask', text, replyTo: null, status: answer ? 'answered' : 'delivered', reason: null, at: ago(min), ...x });
    if (answer) messages.push({ id: `${id}-answer`, from: to, to: from, kind: 'answer', text: answer, replyTo: id, status: 'delivered', reason: null, at: ago(min - 1) });
  };
  said('h-pdf-lead', 'o-greet', 190, 'How do you greet somebody whose invoice is late?', 'With the same words as everybody else.');
  said('m-ref', 'm-look', 64, 'Does the page of a refund need the four sizes too?', undefined, { status: 'failed', statusReason: 'Reviewer is at its limit until 16:00.' });
  said('m-ref', 'm-pay', 40, 'The shops have different rounding. Take the one of the order.', undefined, { kind: 'tell' });
  said('m-ref', 'm-read', 34, 'Do both cards get the right part back?', 'Two cards are right. Three cards were never tried.');
  said('m-del', 'm-look', 22, 'Is the wide size right with and without the map?', 'The wide size is right. Without the map the address stands alone.');
  for (const [i, [min, , question, answer]] of [...SHORT.entries()].reverse()) said('o-stock', `m-run${i}`, min, RULES + question, answer, i ? {} : { id: 'run-m-run0-1', reason: 'Its agent "Read the stock" ran the command.' });
  said('m-del', 'm-ui', 2, 'Does a long street name still fit beside the map on the narrow size?');
  const events = [{ ...snap, state: { ...state, chats, tasks: [...tasks, task('t-del', 'Delivery page in four sizes', 'm-ui'), task('t-ref', 'Refunds over two cards', 'm-pay')], messages } }, ...day.events.slice(1)];
  return { ...day, events };
}

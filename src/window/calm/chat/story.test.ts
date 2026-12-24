import { expect, it } from 'vitest';
import type { ChatAgent, TranscriptEvent, TranscriptItem } from '../../../shared/protocol';
import { buildRows } from '../../rows';
import { sayOf } from '../../steps';
import { storyOf, type StoryOf } from './story';

const events = (...items: TranscriptItem[]): TranscriptEvent[] => items.map((item, i) => ({ chatId: 'c', seq: i + 1, at: `2026-12-22T10:${String(i).padStart(2, '0')}:00Z`, item }));
const asks = (text: string, from = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
const says = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const did = (callId: string, name: string, input: unknown, ok = true): TranscriptItem[] => [{ type: 'tool_call', callId, name, input, subagentOf: null }, { type: 'tool_result', callId, ok, text: 'x' }];
const read = (id: string) => did(id, 'Read', { file_path: `/a/${id}.ts` });
const agent = (id: string, x: Partial<ChatAgent> = {}): ChatAgent => ({ id, parentId: null, callId: `call-${id}`, name: `Look at ${id}`, kind: '', state: 'done', step: null, startedAt: '', endedAt: null, ...x });

const story = (list: TranscriptEvent[], more: Partial<StoryOf> = {}) =>
  storyOf({ c: { id: 'c', parentId: null }, rows: buildRows(list, true), events: list, chatNamed: (n) => (n === 'Coder' ? 'c2' : undefined), ...more }).map((r) => {
    if (r.kind === 'did') return `${r.what}${r.tried ? ` ${r.tried}` : ''} ${r.names.join('+') || r.chat || ''}: ${r.text}`.trim();
    if (r.kind === 'steps') return sayOf(r.steps).text;
    if (r.kind === 'fold') return `${r.n} ${r.open ? 'open' : 'folded'}`;
    return 'text' in r ? `${r.kind} ${r.text}` : r.kind;
  });

const two = events(asks('One'), ...read('1'), says('a'), ...read('2'), says('b'), ...read('3'), says('First answer'), { type: 'error', text: 'It broke' }, asks('Two'), ...read('4'), says('c'), ...read('5'), says('d'), ...read('6'), says('Second answer'));

it('folds an order that is over to its last answer and what broke after it; the present one stands whole', () => {
  expect(story(two)).toEqual(['mine One', '5 folded', 'said First answer', 'error It broke', 'mine Two', 'Read 4.ts', 'said c', 'Read 5.ts', 'said d', 'Read 6.ts', 'said Second answer']);
});

it('shows a folded order whole when he unfolds it or comes for a line of it, and never folds one that was open before him', () => {
  const whole = ['mine One', 'Read 1.ts', 'said a', 'Read 2.ts', 'said b', 'Read 3.ts', 'said First answer', 'error It broke'];
  const open = [whole[0], '5 open', ...whole.slice(1)];
  expect(story(two, { open: () => true }).slice(0, 9)).toEqual(open);
  expect(story(two, { place: 7 }).slice(0, 9)).toEqual(open);
  expect(story(two, { since: 'c/s:1' }).slice(0, 8)).toEqual(whole);
});

it('says at its time who was written to, called and came back, and keeps the steps between in one line', () => {
  const agents = [agent('mail'), agent('tax', { state: 'stopped' })];
  const list = events(
    asks('Go'),
    ...read('1'),
    ...did('m1', 'mcp__orchestrator__tell', { chat: 'Coder', message: 'Long text', summary: 'Start now' }),
    ...did('m2', 'mcp__orchestrator__ask', { chat: 'Nobody', message: 'Are you there?' }, false),
    ...did('m3', 'Agent', { description: 'Look at stock' }, false),
    { type: 'tool_call', callId: 'call-mail', name: 'Agent', input: {}, subagentOf: null },
    { type: 'tool_call', callId: 'call-tax', name: 'Agent', input: {}, subagentOf: null },
    { type: 'subagent', callId: 'call-mail', status: 'done', description: 'Look at mail', text: 'Two are wrong.' },
    { type: 'subagent', callId: 'call-tax', status: 'failed', description: 'Look at tax', stopped: true },
    asks('[From chat "Coder"]\nDone', 'c2'),
  );
  expect(story(list, { c: { id: 'c', parentId: null, agents } })).toEqual([
    'mine Go',
    'Read 1.ts',
    'to Coder: Start now',
    'failed to Nobody: Are you there?',
    'failed called Look at stock:',
    'called Look at mail+Look at tax:',
    'back Look at mail: Two are wrong.',
    'stopped Look at tax:',
    'from c2: [From chat "Coder"]\nDone',
  ]);
  expect(story(list, { c: { id: 'c', parentId: 'c2', agents } }).at(-1)).toBe('mine [From chat "Coder"]\nDone'); // from the chat that leads it: an order
});

it('says quietly that the app held a subagent back once, and calls only that no failure', () => {
  const hint = 'PreToolUse:Agent hook error: [From the app] Not started yet. "Tool lead" seems to know this already, ask it first:\n- "Tool lead": lately asked: "Plan it"\nIt has the context.';
  const starts = (callId: string, text: string, ok = false): TranscriptItem[] => [{ type: 'tool_call', callId, name: 'Agent', input: { description: 'Study the plan' }, subagentOf: null }, { type: 'tool_result', callId, ok, text }];
  const list = events(asks('Go'), ...starts('a1', hint), ...starts('a2', 'Done.', true), ...starts('a3', `The agent said: ${hint}`), { type: 'tool_call', callId: 'b1', name: 'Bash', input: { command: 'cat log' }, subagentOf: null }, { type: 'tool_result', callId: 'b1', ok: false, text: hint });
  expect(story(list)).toEqual(['mine Go', 'held Study the plan: "Tool lead" may know it already', 'called Study the plan:', 'failed called Study the plan:', 'Ran cat log']);
  expect(buildRows(list, true).flatMap((r) => (r.kind === 'tool' ? [r.tool.status] : []))).toEqual(['held', 'ok', 'failed', 'failed']);
});

it('names whom it wrote to, never by an id', () => {
  const app = 'local_4fbd5629-b744-4c1e-9a53-0d5f2f6f1c11';
  const list = events(
    asks('Go'),
    { type: 'tool_call', callId: 'call-1', name: 'Agent', input: {}, subagentOf: null },
    { type: 'subagent', callId: 'call-1', status: 'started', description: 'Look at mail', agentId: 'a86e9d98f8a89098c' },
    ...did('m1', 'SendMessage', { to: 'a86e9d98f8a89098c', message: 'One' }), // it left the list of the chat
    ...did('m2', 'SendMessage', { to: 'a1111111111111111', message: 'Two' }),
    ...did('m3', 'SendMessage', { to: app, message: 'Three' }),
    ...did('m4', 'mcp__sessions__send_message', { session_id: app, message: 'Four' }),
  );
  const chatNamed = (_: string, text: string) => (text === 'Three' ? 'c2' : undefined);
  expect(story(list, { chatNamed, nameOf: () => 'Designer' }).slice(2)).toEqual(['to Look at mail: One', 'to an agent: Two', 'to Designer: Three', 'to another chat: Four']);
});

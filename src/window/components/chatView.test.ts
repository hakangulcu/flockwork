import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chat, TranscriptItem } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { openedByHim } from '../state/opened';
import { Conversation } from '../calm/chat/Conversation';
import { ChatView, type ChatViewProps } from './ChatView';

beforeAll(() => void vi.stubGlobal('ResizeObserver', class {}));

const NOW = Date.parse('2026-12-17T12:00:00Z');
const demo = makeDemo(NOW).events.reduce(reduce, initialState);
const drawn = (x: Partial<Chat>, items: TranscriptItem[] = [], props: Partial<ChatViewProps> = {}) => {
  const c = { ...demo.app!.chats.find((y) => y.id === 'c-guide')!, needs: undefined, agents: undefined, step: null, ...x };
  const events = items.map((item, i) => ({ chatId: c.id, seq: i + 1, at: '2026-12-17T11:00:00Z', item }));
  const model = new Model({ ...demo.app!, chats: demo.app!.chats.map((y) => (y.id === c.id ? c : y)) }, { ...demo.transcripts, [c.id]: events }, new Set(), NOW);
  const all = { model, c, run: async () => null, full: false, tab: 'chat', draft: '', agentId: null, onAgent() {}, goOn: { busy: false, waits: false, onContinue() {}, onWait() {} }, ...props };
  return renderToStaticMarkup(createElement(ChatView, all as unknown as ChatViewProps));
};
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

it('has Stop beside what runs, away from Close, and only while something runs; what else can be done stands with what is wrong', () => {
  const head = (html: string) => /<header.*?<\/header>/s.exec(html)![0];
  const works = drawn({ state: 'working', step: { text: 'Running npm test', since: '2026-12-17T11:59:00Z' } });
  expect(text(works)).toMatch(/Running npm test · [^ ]+ (min|s)[^·]*Stop /);
  expect(head(works)).toContain('aria-label="Close"');
  expect(text(head(works))).not.toContain('Stop');
  expect(text(drawn({ state: 'idle' }))).not.toContain('Stop');
  expect(text(drawn({ state: 'crashed' }))).toMatch(/Failed\..*Restart/);
  expect(text(drawn({ state: 'account_limit', limitResetsAt: null }))).toMatch(/is used up\..*Move to Claude Personal/);
  // One that is open elsewhere says where, on every tab, beside the way to go on here.
  for (const tab of ['chat', 'terminal', 'agents', 'happened'] as const) expect(text(drawn({ state: 'working', openElsewhere: true, found: 'terminal' }, [], { tab }))).toMatch(/Open in your terminal\..*Continue here/);
});

it('starts no CLI for a chat that only stands where he left it: its screen waits for his press', () => {
  vi.stubGlobal('document', { activeElement: null });
  const { ownScreen } = demo.app!;
  demo.app!.ownScreen = { ...ownScreen, claude: true };
  const screen = () => text(drawn({ state: 'idle', runs: null }, [], { tab: 'terminal' }));
  expect(screen()).toContain('Press to go on.');
  openedByHim('c-guide');
  expect(screen()).toContain('Starting Claude');
  demo.app!.ownScreen = ownScreen;
  vi.stubGlobal('document', undefined);
});

it('opens the one command that he came for, so far that the words of it show that he came for', () => {
  const ran = (n: number, prints: string): TranscriptItem[] => [
    { type: 'tool_call', callId: `r${n}`, name: 'Bash', input: { command: `node job${n}.js` }, subagentOf: null },
    { type: 'tool_result', callId: `r${n}`, ok: true, text: prints },
  ];
  const long = Array.from({ length: 30 }, (_, i) => `customer ${i + 1}: ${i === 24 ? 'left out' : 'written'}`).join('\n');
  const items = [...ran(1, 'first is done'), ...ran(2, long), ...ran(3, 'third is done')];
  const shows = (id: string, items: TranscriptItem[], place: number, words?: string) => {
    const c = { ...demo.app!.chats.find((y) => y.id === 'c-guide')!, id };
    const events = items.map((item, i) => ({ chatId: id, seq: i + 1, at: '2026-12-17T11:00:00Z', item }));
    const model = new Model({ ...demo.app!, chats: [...demo.app!.chats, c] }, { ...demo.transcripts, [id]: events }, new Set(), NOW);
    return text(renderToStaticMarkup(createElement(Conversation, { model, c, run: async () => null, place, words, onGo() {} })));
  };
  expect(shows('one of three', items, 3)).not.toContain('customer');
  const html = shows('one of three', items, 3, 'customer 25: left out');
  expect(html).toContain('customer 25: left out');
  expect(html).not.toMatch(/first is done|third is done/);
  expect(shows('alone', ran(4, 'nothing written'), 1, 'nothing written')).toContain('nothing written');
});

it('lists the agents that failed, then the tree with those that work first, and what the others found', () => {
  const agent = (id: string, state: 'working' | 'done' | 'failed', x = {}) => ({ id, callId: id, parentId: null, name: `Job ${id}`, kind: '', state, step: state === 'working' ? 'Reading auth.ts' : null, startedAt: '2026-12-17T11:00:00Z', endedAt: state === 'working' ? null : '2026-12-17T11:00:20Z', ...x });
  const found: TranscriptItem = { type: 'subagent', callId: 'a', status: 'done', description: '', text: 'Four calls must change. The rest is fine and can stay.' };
  // The one under a finished one works too: that one comes first with it.
  const html = text(drawn({ state: 'working', agents: [agent('a', 'done'), agent('b', 'done'), agent('c', 'working', { parentId: 'b' })] }, [found], { tab: 'agents' }));
  expect(html).toMatch(/Agents 3 .*Job b.*Job c Reading auth\.ts · .*Job a Four calls must change\. .*· 20 s/);
  // Those that failed stand above the tree, each with who started it, and still have their place in it.
  const failed = text(drawn({ name: 'Lead', state: 'working', agents: [agent('a', 'working'), agent('b', 'failed', { parentId: 'a' }), agent('c', 'failed')] }, [], { tab: 'agents' }));
  expect(failed).toMatch(/Failed Job b Started by Job a, did not finish .*Job c Started by Lead, did not finish .*All agents Job a .*Job b Did not finish .*Job c Did not finish/);
});

describe('the text field while the chat asks', () => {
  const question: TranscriptItem = { type: 'question', requestId: 'q1', questions: [{ question: 'Delete the old table?', header: 'DB', options: [], multiSelect: false }] };
  const field = (html: string) => /<textarea[^>]*placeholder="([^"]*)"/.exec(html)![1];

  it('answers only a question that shows, and says which', () => {
    expect(field(drawn({ state: 'asked_you' }, [question]))).toContain('Delete the old table?');
    const both = drawn({ state: 'needs_permission' }, [question, { type: 'permission_request', requestId: 'p1', tool: 'Bash', input: { command: 'npm ci' } }]);
    expect(both).not.toContain('Delete the old table?');
    expect(field(both)).toBe('Allow or deny the request first');
  });
});

it('opens at the step that the user came for, not at the first of its line', () => {
  const steps = Array.from({ length: 30 }, (_, i): TranscriptItem[] => [
    { type: 'tool_call', callId: `b${i}`, name: 'Bash', input: { command: `run ${i}` }, subagentOf: null },
    { type: 'tool_result', callId: `b${i}`, ok: i !== 20, text: 'x' },
  ]).flat();
  const here = /<div class="here"[^>]*>(.*?)<\/button>/s.exec(drawn({}, steps, { place: 41 }))![1]!;
  expect(here).toContain('run 20');
  expect(here).not.toContain('30 commands');
});

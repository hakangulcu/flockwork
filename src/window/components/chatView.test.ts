import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Chat, TranscriptItem } from '../../shared/protocol';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { initialState, reduce } from '../state/reducer';
import { ChatView, type ChatViewProps } from './ChatView';

beforeAll(() => void vi.stubGlobal('ResizeObserver', class {}));

const NOW = Date.parse('2026-12-17T12:00:00Z');
const demo = makeDemo(NOW).events.reduce(reduce, initialState);
const drawn = (x: Partial<Chat>, items: TranscriptItem[] = [], props: Partial<ChatViewProps> = {}) => {
  const c = { ...demo.app!.chats.find((y) => y.id === 'c-guide')!, needs: undefined, agents: undefined, step: null, ...x };
  const events = items.map((item, i) => ({ chatId: c.id, seq: i + 1, at: '2026-12-17T11:00:00Z', item }));
  const model = new Model({ ...demo.app!, chats: demo.app!.chats.map((y) => (y.id === c.id ? c : y)) }, { ...demo.transcripts, [c.id]: events }, new Set(), NOW);
  const all = { model, c, run: async () => null, full: false, term: false, draft: '', agents: { agentId: undefined, onAgent() {} }, goOn: { busy: false, waits: false, onContinue() {}, onWait() {} }, ...props };
  return renderToStaticMarkup(createElement(ChatView, all as unknown as ChatViewProps));
};
const buttons = (html: string) => [.../<header.*?<\/header>/s.exec(html)![0].matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, '')).filter(Boolean);

describe('the head of a chat', () => {
  it.each<[Partial<Chat>, string | undefined]>([
    [{ state: 'working' }, undefined],
    [{ state: 'idle' }, undefined],
    [{ state: 'crashed' }, 'Restart'],
    [{ state: 'account_limit', limitResetsAt: null }, 'Move to Claude Personal'],
  ])('keeps Stop in its place, and has what else can be done before it: %o', (x, other) => {
    const all = buttons(drawn(x));
    expect(all.slice(0, all.indexOf('Close') + 1)).toEqual([...(other ? [other] : []), 'Stop', 'Close']);
  });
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

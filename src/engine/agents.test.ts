import { expect, it } from 'vitest';
import type { TranscriptItem } from '../shared/protocol.js';
import { AgentTree } from './agents.js';

const call = (callId: string, name: string, input: object, subagentOf: string | null = null): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf });
const started = (callId: string, agentId: string): TranscriptItem => ({ type: 'subagent', callId, status: 'started', description: '', agentId });

function tree(...items: TranscriptItem[]) {
  const t = new AgentTree(() => '2026-12-19T00:00:00.000Z');
  for (const i of items) t.follow(i);
  return t;
}
const states = (t: AgentTree) => (t.shown ?? []).map((a) => `${a.parentId ?? '-'} > ${a.id} (${a.name}): ${a.state}`);

it('keeps an agent that ended past the next message while others still work under it', () => {
  const t = tree(
    started('c1', 'a'), // the CLI can tell of an agent before its call
    call('c1', 'Agent', { description: 'top', subagent_type: 'Plan' }),
    call('c2', 'Agent', { description: 'under' }, 'c1'),
    started('c2', 'b'),
    call('c3', 'Agent', { description: 'other' }),
    started('c3', 'c'),
    { type: 'subagent', callId: 'c1', status: 'done', description: '' },
    { type: 'subagent', callId: 'c3', status: 'done', description: '' },
  );
  t.nextMessage();
  expect(states(t)).toEqual(['- > a (top): done', 'a > b (under): working']);
  t.follow({ type: 'subagent', callId: 'c2', status: 'done', description: '' });
  t.nextMessage();
  expect(t.shown).toBeUndefined();
});

it('an agent whose call failed has failed, and one that is written to again works again', () => {
  const t = tree(call('c1', 'Task', { description: 'top' }), started('c1', 'a'), { type: 'tool_result', callId: 'c1', ok: false, text: 'interrupted' });
  expect(states(t)).toEqual(['- > a (top): failed']);
  t.follow(started('c1', 'a'));
  t.follow(call('x', 'Bash', { command: 'ls' }, 'c1'));
  expect(t.shown).toMatchObject([{ state: 'working', step: 'Running ls', endedAt: null }]);
  t.follow({ type: 'tool_result', callId: 'x', ok: true, text: '' });
  expect(t.shown).toMatchObject([{ step: 'Thinking' }]);
});

import { describe, expect, it } from 'vitest';
import { agentLines, doingOf, groupText, heldLines, lastSigns } from './agents';
import type { ChatAgent } from '../shared/protocol';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const agent = (id: string, x: Partial<ChatAgent> = {}): ChatAgent => ({ id, name: id, parentId: null, callId: id, kind: '', state: 'working', step: 'Thinking', startedAt: ago(10), lastAt: ago(0), endedAt: null, ...x });
const over = (id: string, min: number, x: Partial<ChatAgent> = {}) => agent(id, { state: 'done', step: null, endedAt: ago(min), ...x });
const run = (phase: string) => ({ run: { id: 'wf', name: 'hunt', phase } });
const show = (agents: ChatAgent[], open: string[] = []) => agentLines(agents, { now: NOW, open }).map((l) => `${'-'.repeat(l.depth)}${l.a ? l.a.id : Object.values(groupText(l)).filter(Boolean).join(': ')}`);

describe('the list of agents', () => {
  it('has those that failed first, then those without a sign, the longest first, then who works by its start, and who ended last, the newest first', () => {
    const agents = [over('old', 9), agent('late', { startedAt: ago(2) }), agent('early', { startedAt: ago(20) }), over('new', 1, { state: 'stopped' }), agent('quiet', { lastAt: ago(6) }), agent('silent', { lastAt: ago(30) }), over('bad', 3, { state: 'failed' })];
    expect(show(agents)).toEqual(['bad', 'silent', 'quiet', 'early', 'late', 'new', 'old']);
  });

  it('has each under the one that started it, which stands where the most urgent of them does and is as silent as they are', () => {
    const agents = [agent('a', { startedAt: ago(30) }), over('lead', 5), agent('waits', { lastAt: ago(40) }), agent('kid', { parentId: 'waits', lastAt: ago(1) }), over('bad', 2, { state: 'failed', parentId: 'lead' })];
    expect(show(agents)).toEqual(['lead', '-bad', 'a', 'waits', '-kid']);
    expect(doingOf(agents[2]!, NOW, lastSigns(agents, NOW).get('waits')).text).toBe('Thinking');
  });

  it('keeps those of a workflow together, phase by phase, and folds what ended from five on', () => {
    const find = Array.from({ length: 7 }, (_, i) => (i < 2 ? agent(`f${i}`, run('Find')) : over(`f${i}`, i, run('Find'))));
    const agents = [agent('own', { startedAt: ago(1) }), ...find, over('done', 1)];
    expect(show(agents)).toEqual(['hunt, Find: 2 at work, 5 done', '-f0', '-f1', '-5 done', 'own', 'done']);
    expect(show(agents, ['ended:run:wf:Find']).slice(3, 6)).toEqual(['-5 done', '-f2', '-f3']);
    // A phase that is over is one line.
    expect(show([agent('own'), ...find.slice(2)])).toEqual(['own', 'hunt, Find: 5 done']);
  });

  it('moves nothing while it is held, says what its agents do now, and has new ones apart', () => {
    const agents = [agent('a', { startedAt: ago(9) }), agent('b', { startedAt: ago(8) })];
    const lines = agentLines(agents, { now: NOW });
    const later = [over('a', 0, { result: 'Fine.' }), agents[1]!, agent('c', { startedAt: ago(12) })];
    const held = heldLines(lines, later);
    expect(held.lines.map((l) => [l.key, doingOf(l.a!, NOW).text])).toEqual([['a', 'Fine.'], ['b', 'Thinking']]);
    expect(held.more.map((l) => l.key)).toEqual(['c']);
    expect(show(later)).toEqual(['c', 'b', 'a']);
  });
});

it('one line of an agent says what it does and since when, that it gives no sign, or what it brought back', () => {
  const says = (a: ChatAgent) => Object.values(doingOf(a, NOW)).join(' | ');
  expect(says(agent('a', { step: 'Running npm test', wokenAt: ago(4) }))).toBe('Running npm test | 4 min');
  expect(says(agent('a', { step: 'Running npm test', lastAt: ago(7) }))).toBe('No sign for 7 min: Running npm test | 10 min');
  expect(says(over('a', 3, { state: 'failed', result: 'No network.' }))).toBe('Failed: No network. | 3 min ago');
});

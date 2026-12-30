// What the agents of a chat brought back stays with it for the day: past its next message, and over a restart of the app.
import { afterEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, type Chat, type ChatAgent, type EngineEvent, type TranscriptItem } from '../../src/shared/protocol.js';
import { failedSinceOrder } from '../../src/shared/says.js';
import { AgentTree } from '../../src/engine/agents.js';
import { startHarness, type Harness } from './harness.js';

let h: Harness | undefined;
afterEach(() => h?.close());

const HOUR = 60 * 60_000;
const said = (n: number) => `Agent ${n} read the module and found that nothing of it calls the old way any more.`;
const run = (from: number, to: number, emit: (item: TranscriptItem) => void) => {
  for (let n = from; n < to; n++) {
    emit({ type: 'tool_call', callId: `c${n}`, name: 'Agent', input: { description: `Read module ${n}`, subagent_type: 'Explore' }, subagentOf: null });
    emit({ type: 'subagent', callId: `c${n}`, status: 'started', description: '', agentId: `a${n}` });
    emit({ type: 'subagent', callId: `c${n}`, status: 'done', description: '', text: `${said(n)} More of it.` });
  }
};
async function turn(text: string): Promise<void> {
  const n = h!.turns.length;
  await h!.cmd({ type: 'send', chatId: h!.chat('Lead').id, text });
  await h!.waitFor(() => h!.turns[n]?.result && ['idle', 'finished_unread'].includes(h!.chat('Lead').state), text);
}

for (const account of ['Claude Work', 'Gemini'])
  it(`keeps what the agents brought back past the next message and a restart, for a day: ${account}`, async () => {
    let now = Date.now();
    const options = { now: () => now, quietCheckMs: 20 };
    h = await startHarness(options);
    await h.setup({ Lead: account });
    h.scripts.set('Lead', (text, ctx) => {
      if (text.includes('three')) run(0, 3, (item) => ctx.emit({ type: 'item', item }));
      return 'done';
    });
    await turn('Start three');
    const were = h.chat('Lead').agents!;
    expect(were).toMatchObject([0, 1, 2].map((n) => ({ id: `a${n}`, name: `Read module ${n}`, kind: 'Explore', state: 'done', result: said(n) })));
    now += HOUR;
    await turn('Next');
    expect(h.chat('Lead').agents).toEqual(were);
    expect(were.every((a) => a.endedAt! <= h!.chat('Lead').agentsFrom!)).toBe(true); // no news any more
    await h.close(true);
    h = await startHarness({ ...options, dataDir: h.dataDir });
    expect(h.chat('Lead').agents).toEqual(were);
    await turn('Next');
    expect(h.chat('Lead').agents).toEqual(were);
    now += 24 * HOUR;
    await h.waitFor(() => !h!.chat('Lead').agents, 'they leave after a day');
    await h.close(true);
    h = await startHarness({ ...options, dataDir: h.dataDir });
    expect(h.chat('Lead').agents).toBeUndefined();
  });

it('knows after a restart too which agents failed since the last order of the user, also in the moment of that order', async () => {
  let now = Date.now(); // it stands still between the steps
  h = await startHarness({ now: () => now });
  await h.setup({ Lead: 'Claude Work' });
  const work: Parameters<Harness['scripts']['set']>[1] = (text, ctx) => {
    if (!text.includes('Start')) return 'done';
    const id = text;
    ctx.emit({ type: 'item', item: { type: 'tool_call', callId: id, name: 'Agent', input: { description: 'Read the module', subagent_type: 'Explore' }, subagentOf: null } });
    ctx.emit({ type: 'item', item: { type: 'subagent', callId: id, status: 'started', description: '', agentId: id } });
    if (text.includes('slow')) now += 1_000;
    ctx.emit({ type: 'item', item: { type: 'subagent', callId: id, status: 'failed', description: '', agentId: id } });
    return 'done';
  };
  h.scripts.set('Lead', work);
  const failed = () => failedSinceOrder([h!.chat('Lead')]).map((a) => a.name);
  await turn('Start one');
  expect(failed()).toEqual(['Read the module']); // it began with that order
  await h.close(true);
  h = await startHarness({ dataDir: h.dataDir, now: () => now });
  h.scripts.set('Lead', work);
  expect(failed()).toEqual(['Read the module']);
  now += 1_000;
  await turn('Read the module again');
  expect(failed()).toEqual([]);
  // One that began before the order and failed in its moment is of the work before.
  now += 1_000;
  await turn('Start a slow one');
  expect(failed()).toEqual(['Read the module']);
  await turn('Read the module again');
  expect(failed()).toEqual([]);
});

it('tells a window at each step of the chat only that its agents are as it has them', async () => {
  h = await startHarness();
  await h.setup({ Lead: 'Claude Work' });
  const ws = new WebSocket(`ws://127.0.0.1:${h.server.port}/?token=${h.token}&protocol=${PROTOCOL_VERSION}`);
  let agents: ChatAgent[] | undefined; // as a window keeps them
  let steps = 0;
  let large = 0;
  ws.on('message', (data) => {
    const e = JSON.parse(String(data)) as EngineEvent;
    if (e.type === 'chat' && !e.sameAgents) agents = e.chat.agents;
    if (e.type === 'agents') agents = [...new Map([...(agents ?? []), ...e.agents].map((a) => [a.id, a])).values()];
    if (e.type !== 'chat') return;
    steps++;
    if (e.chat.agents) large++;
  });
  await new Promise((r) => ws.once('open', r));
  h.scripts.set('Lead', (text, ctx) => {
    if (text.includes('many')) run(0, 300, (item) => ctx.emit({ type: 'item', item }));
    if (text.includes('one more')) run(300, 301, (item) => ctx.emit({ type: 'item', item }));
    for (let n = 0; n < 10; n++) ctx.emit({ type: 'item', item: { type: 'tool_call', callId: `${text}${n}`, name: 'Read', input: { file_path: `${n}.ts` }, subagentOf: null } });
    return 'done';
  });
  const same = () => JSON.stringify(agents) === JSON.stringify(h!.chat('Lead').agents);
  await turn('Start many');
  await h.waitFor(same, 'the first three hundred');
  [steps, large] = [0, 0];
  await turn('Start one more');
  await turn('Next');
  await h.waitFor(same, 'the same after them');
  expect(h.chat('Lead')).toMatchObject({ agentsMore: 1 });
  expect(agents).toHaveLength(300);
  expect(steps).toBeGreaterThan(20);
  expect(large).toBeLessThanOrEqual(1); // when the oldest left
  ws.close();
});

it('lets only those go whose day is over, also when others ended while the chat was open in a terminal', async () => {
  let now = Date.now();
  h = await startHarness({ now: () => now, quietCheckMs: 20 });
  await h.setup({ Lead: 'Claude Work' });
  h.scripts.set('Lead', (text, ctx) => {
    const n = Number(/agent (\d)/.exec(text)![1]);
    run(n, n + 1, (item) => ctx.emit({ type: 'item', item }));
    return 'done';
  });
  const ids = () => h!.chat('Lead').agents?.map((a) => a.id).join(' ');
  await turn('Start agent 0');
  now += HOUR;
  await turn('Start agent 1');
  // As the follower tells it while the chat is open outside: it has a tree of its own.
  const { id } = h.chat('Lead');
  const engine = h.engine as unknown as { chats: Map<string, Chat>; endedAgents: { into(t: AgentTree, id: string): void }; tellAgents(c: Chat, t: AgentTree): void };
  const tree = new AgentTree(() => new Date(now).toISOString());
  engine.endedAgents.into(tree, id);
  now += HOUR;
  run(7, 8, (item) => tree.follow(item));
  engine.tellAgents(engine.chats.get(id)!, tree);
  expect(ids()).toBe('a0 a1 a7');
  now += 22.1 * HOUR;
  await h.waitFor(() => !ids()?.includes('a0'), 'the first leaves');
  expect(ids()).toBe('a1 a7');
});

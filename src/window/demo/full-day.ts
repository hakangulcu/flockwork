// A real day's size (?projects=full): 6 projects, 200 chats of which 12 work and 2 ask, one with 100 agents, and an event every
// 50 ms, as the engine sends them: most are lines of a chat, then what a chat or an agent does now, now and then a message.
// ?projects=full&ms=5 runs faster, to see what a long day leaves behind. Every name and word here is made up.
import type { AppState, Chat, EngineEvent, Message, TranscriptItem } from '../../shared/protocol';
import type { DemoData } from './data';
import type { Who } from './projects-day';

export const FULL: Record<string, Who[]> = {
  harbor: [
    { n: 'Find every fault before the release', says: '31 areas are read, 54 are still open. Nine faults are proved so far.', agents: [70, 30] },
    { n: 'Sign-in flow', a: 'g', by: 'Find every fault before the release', says: 'Owner, admin and member can sign in now.', agents: [2, 1] },
    { n: 'Offline sync', by: 'Find every fault before the release', says: 'Two of three parts are done.', agents: [3, 7] },
  ],
  atlas: [
    { n: 'Search page', says: 'The filter works, the order does not yet.', agents: [4, 3] },
    { n: 'Write search tests', a: 'p', by: 'Search page', says: 'Six of nine cases are there.' },
    { n: 'Move the settings', a: 'p', asks: 'Shall the old settings file stay for one more version?' },
  ],
  'little-shop': [
    { n: 'Cost report', a: 'w', says: 'The monthly sums agree with the bank now.', agents: [2, 5] },
    { n: 'Nightly import', a: 'g', says: 'The importer keeps the payer.' },
    { n: 'Refund rules', a: 'p', asks: 'May a refund be larger than one part of the payment?' },
  ],
  'field-notes': [{ n: 'Schema checks', says: 'The last part waits for the test run.' }, { n: 'Photo upload', a: 'g', says: 'Large photos are cut to size first.' }],
  tooling: [{ n: 'Upgrade the payment library', a: 'g', says: 'The cause is found: the cache was read too early.', agents: [4, 3] }, { n: 'Quicker builds', says: 'Half of the time goes into one step.' }],
  'docs-site': [{ n: 'New start page', a: 'p', says: 'The text stands, the pictures come next.' }],
};
export const MANY = [70, 50, 30, 20, 10, 6]; // at rest, per project

const DOES = ['Running npm test', 'Reading import.ts', 'Editing cost.ts', 'Thinking', 'Searching for parseDate', 'Running the type check'];
const SAYS = ['The first half is done and its tests pass. The rest follows the same way.', 'The cause is found: a date was read in the wrong zone.', 'Üç dosyadan ikisi hazır, sonuncusu testte.', 'Every example runs again.'];

export function runs(chats: Chat[], messages: Message[], now: number): Partial<DemoData> {
  const busy = chats.filter((c) => c.state === 'working').map((c) => c.id);
  const swarm = chats.find((c) => (c.agents?.length ?? 0) >= 100)!.id;
  const seq: Record<string, number> = {};
  const item = (n: number): TranscriptItem =>
    n % 4 === 3
      ? { type: 'assistant_text', text: SAYS[n % SAYS.length]! }
      : n % 2
        ? { type: 'tool_result', callId: `c${n - 1}`, ok: true, text: 'ok\n'.repeat(20) }
        : { type: 'tool_call', callId: `c${n}`, name: 'Bash', input: { command: `npm test -- part-${n}` }, subagentOf: null };
  const line = (chatId: string, at: string): EngineEvent => {
    const s = (seq[chatId] = (seq[chatId] ?? 0) + 1);
    return { type: 'transcript', event: { chatId, seq: s, at, item: item(s) } };
  };
  const message = (n: number, at: string): Message => ({ id: `run${n}`, from: busy[n % busy.length]!, to: busy[(n + 1) % busy.length]!, kind: 'tell', text: SAYS[n % 4]!, summary: SAYS[n % 4]!, replyTo: null, status: 'delivered', reason: null, at }) as Message;
  for (let i = 300; i > 0; i--) messages.push(message(-i + 1200, new Date(now - i * 60_000).toISOString()));
  const everyMs = Number(new URLSearchParams(globalThis.location?.search).get('ms')) || 50;
  const next = (app: AppState, n: number): EngineEvent => {
    const at = new Date().toISOString();
    const id = busy[Math.floor(n / 3) % busy.length]!;
    const { commands: _, ...chat } = app.chats.find((c) => c.id === id)!; // the engine sends them apart
    const text = DOES[n % DOES.length]!;
    if (n % 100 === 50) return { type: 'message', message: message(2000 + n, at) };
    if (n % 100 === 75) return { type: 'chat', chat: { ...chat, words: { ...chat.words!, said: { text: SAYS[(n / 25) % 4]!, at } } } };
    if (n % 10 === 3 || n % 10 === 7) return { type: 'chat', chat: { ...chat, step: { text, since: at } } };
    if (n % 10 === 5) {
      const agents = app.chats.find((c) => c.id === swarm)!.agents!.filter((a) => a.state === 'working');
      return { type: 'agents', chatId: swarm, agents: [{ ...agents[n % agents.length]!, step: text, lastAt: at }] };
    }
    return line(id, at);
  };
  return { stream: { everyMs, next } };
}

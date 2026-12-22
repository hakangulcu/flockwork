// Invented days for the new map, and what happens on them: nobody's real words. A day is a state as the reducer has it, so
// what did not change stays the same object.
import type { MapAgent, MapChat, MapState } from '../../shared/map-data';
import type { Account, Message, TranscriptEvent } from '../../shared/protocol';

export const CASES = ['swarm', 'alone', 'four', 'many', 'stress', 'empty', 'led', 'rest', 'three'] as const;
export type Case = (typeof CASES)[number];
export interface Day {
  app: MapState;
  transcripts: Record<string, TranscriptEvent[]>;
}
const MIN = 60_000;
const many = <T>(n: number, one: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => one(i));
const PARTS = ['basket', 'search', 'refunds', 'stock', 'prices', 'mail', 'sign-in', 'invoices', 'returns', 'gift cards', 'reviews', 'delivery'];
const part = (i: number) => PARTS[i % PARTS.length]! + (i < PARTS.length ? '' : ` ${1 + Math.floor(i / PARTS.length)}`);
const WORDS = ['The basket keeps its lines now', 'Which tax counts for a gift card?', 'Two prices were rounded twice, both mended', 'Stop here: he wants to see it first', 'The delivery page is ready to look at', 'Take the shorter form of the address', 'Kargo sayfası hazır, bakabilirsin', 'One order was sent twice, I look for the cause'];

const accounts = [{ id: 'c', name: 'Claude Work', provider: 'claude' }, { id: 'g', name: 'Gemini', provider: 'gemini' }, { id: 'x', name: 'Codex', provider: 'codex' }] as unknown as Account[];

export function dayOf(which: Case, now = Date.now()): Day {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const chat = (id: string, name: string, x: Partial<MapChat> = {}): MapChat => ({
    id, name, accountId: 'c', projectId: 'shop', taskId: null, parentId: null, isCoder: false, model: 'm', effort: null, permissionMode: 'auto', cwd: '/shop', sessionId: null,
    state: 'working', waitingFor: null, step: { text: 'Reading prices.ts', since: ago(2) }, quietSince: null, card: { knows: '', sendMe: '', asksUserFirst: '' }, contextTokens: null, contextWindow: null, lastTurnAt: ago(3), warmUntil: null,
    openElsewhere: false, limitResetsAt: null, unread: false, openReason: null, commands: [], imageInput: null, createdAt: ago(70), removedAt: null, ...x,
  });
  const agent = (id: string, name: string, x: Partial<MapAgent> = {}): MapAgent => {
    const state = x.state ?? 'working';
    return { id, parentId: null, callId: id, name, kind: 'implementer', state, step: state === 'working' ? 'Running the tests' : null, startedAt: ago(30), endedAt: state === 'working' ? null : ago(3), lastAt: ago(1), ...(state === 'done' && { result: `${WORDS[id.length % WORDS.length]}.` }), ...x };
  };
  const msg = (id: string, from: string, to: string, min: number, i: number): Message => ({ id, from, to, kind: from === 'user' ? 'user' : 'tell', text: WORDS[i % WORDS.length]!, replyTo: null, status: 'delivered', reason: null, at: ago(min) });
  const said = (id: string, text: string): TranscriptEvent[] => [{ chatId: id, seq: 1, at: ago(2), item: { type: 'assistant_text', text } } as unknown as TranscriptEvent];
  const make = (chats: MapChat[], messages: Message[], transcripts: Day['transcripts'] = {}): Day => ({ app: { accounts, limits: [], projects: [], rules: [], tasks: [], chats, removedChats: [], messages, pairs: [] }, transcripts });

  if (which === 'led' || which === 'rest' || which === 'three') return smaller(which, { chat, agent, msg, make, ago });
  if (which === 'empty') return make([], []);
  if (which === 'alone') return make([chat('lead', 'Why are two prices different on the invoice?')], [msg('o', 'user', 'lead', 6, 1)], { lead: talk(now, [30, 'The invoice adds the tax twice when a line has a discount. I look where that happens.'], [18, 'Found: the discount is taken off before the rounding in one place and after it in the other.'], [9, 'Both places use one function now, and the old invoices still read the same.'], [2, 'Two prices were rounded twice. I mend both and run the tests of the invoices, because the export uses the same numbers.']) });
  if (which === 'four') {
    const leads = ['Basket', 'Delivery page', 'Ödeme sayfasındaki yuvarlama hatasını bul ve düzelt', 'Search'];
    const chats = leads.flatMap((name, i) => [
      chat(`l${i}`, name, { createdAt: ago(60 - i), agents: many([1, 6, 3, 2][i]!, (k) => agent(`l${i}a${k}`, `Look at ${part(i * 3 + k)}`)), ...(i === 2 && { state: 'asked_you', openRequests: [{ requestId: 'r', question: 'Who gets the last cent when 10.00 is split by three?' }], step: null }) }),
      chat(`k${i}`, `${name.slice(0, 20)}: second reader`, { parentId: `l${i}`, accountId: 'g', createdAt: ago(50 - i) }),
    ]);
    return make(chats, leads.flatMap((_, i) => [msg(`o${i}`, 'user', `l${i}`, 20 + i, i), msg(`t${i}`, `l${i}`, `k${i}`, 4 * i + 1, i + 2)]));
  }
  if (which === 'many') {
    const old = many(296, (i) => chat(`o${i}`, `${WORDS[i % WORDS.length]} (${part(i)})`, { state: 'idle', step: null, createdAt: ago(3000 + i * 60), lastTurnAt: ago(2000 + i * 60) }));
    return make([...old, ...dayOf('four', now).app.chats.slice(0, 4)], dayOf('four', now).app.messages.slice(0, 4));
  }
  if (which === 'stress') {
    const chats = many(40, (i) => chat(`s${i}`, `Work on ${part(i)}`, { parentId: i < 6 ? null : `s${i % 6}`, createdAt: ago(70 - i), ...(i % 5 === 1 && { agents: many(3, (k) => agent(`s${i}a${k}`, `Check ${part(i + k)}`)) }) }));
    return make(chats, many(40, (i) => msg(`t${i}`, `s${i}`, `s${(i + 6) % 40}`, (i % 9) + 1, i)));
  }
  const agents = [
    agent('adviser', 'Adviser: how to go on', { kind: 'general-purpose' }),
    ...many(34, (i) => agent(`b${i}`, `Build the part ${part(i)}`, { lastAt: ago(i === 5 ? 9 : 1), ...(i > 30 ? { state: 'stopped' as const } : i > 18 ? { state: 'done' as const } : {}) })),
    ...many(24, (i) => agent(`f${i}`, `find:${part(i)}`, { kind: 'workflow-subagent', run: { id: 'w', name: 'Fault hunt', phase: 'Find' }, ...(i < 20 ? { state: 'done' as const } : i === 20 ? { state: 'failed' as const } : {}) })),
    ...many(11, (i) => agent(`r${i}`, `reproduce:${part(i)}`, { kind: 'workflow-subagent', run: { id: 'w', name: 'Fault hunt', phase: 'Reproduce' } })),
    ...many(6, (i) => agent(`e${i}`, `Fresh reader, page ${i}`, { kind: 'Explore', parentId: 'adviser', state: 'done' })),
    ...many(9, (i) => agent(`g${i}`, `Look at ${part(i)} again`, { kind: i < 5 ? 'general-purpose' : 'researcher' })),
  ];
  return make(
    [chat('lead', 'Coordinator', { agents }), chat('design', 'Designer', { parentId: 'lead', createdAt: ago(50), step: { text: 'Editing the delivery page', since: ago(1) } }), chat('front', 'Frontend lead', { startedBy: { chatId: 'lead', name: 'Coordinator' }, accountId: 'g', createdAt: ago(49) })],
    [msg('o', 'user', 'lead', 16, 3), ...many(40, (i) => {
      const [from, to] = [['design', 'front'], ['front', 'design'], ['lead', 'design'], ['front', 'lead']][i % 4] as [string, string];
      return msg(`m${i}`, from, to, 42 - i, i);
    })],
    { lead: said('lead', 'Six of the pages stand. I look at the delivery page now.'), design: said('design', 'The delivery page holds all four sizes.'), front: said('front', 'I clean up the lines of the cards.') },
  );
}

const talk = (now: number, ...all: [min: number, text: string][]): TranscriptEvent[] =>
  all.map(([min, text], i) => ({ chatId: '', seq: i + 1, at: new Date(now - min * MIN).toISOString(), item: { type: 'assistant_text', text } }) as unknown as TranscriptEvent);

// One chat that leads four, with what calls him: a question, a limit, what failed. The same after all is done. Three that stand beside each other.
function smaller(
  which: 'led' | 'rest' | 'three',
  { chat, agent, msg, make, ago }: {
    chat(id: string, name: string, x?: Partial<MapChat>): MapChat;
    agent(id: string, name: string, x?: Partial<MapAgent>): MapAgent;
    msg(id: string, from: string, to: string, min: number, i: number): Message;
    make(chats: MapChat[], messages: Message[], transcripts?: Day['transcripts']): Day;
    ago(min: number): string;
  },
): Day {
  const now = Date.parse(ago(0));
  const words = (id: string, from: string, to: string, min: number, text: string): Message => ({ ...msg(id, from, to, min, 0), text });
  if (which === 'three')
    return make(
      [
        chat('a', 'Text for the winter sale', { state: 'idle', step: null, createdAt: ago(80), lastTurnAt: ago(50) }),
        chat('b', 'Takvimde kayan günler', { accountId: 'g', createdAt: ago(70), agents: many(2, (i) => agent(`b${i}`, ['Eski sürümlerde dene', 'Read the calendar test'][i]!)) }),
        chat('c', 'Which font fits the labels?', { accountId: 'x', state: 'idle', step: null, createdAt: ago(60), lastTurnAt: ago(40) }),
      ],
      [words('o1', 'user', 'a', 78, 'Write the text for the winter sale, not more than ten lines.'), words('o2', 'user', 'b', 69, 'Günler bir gün kayıyor. Nedenini bul ve düzelt.'), words('o3', 'user', 'c', 59, 'Which of the three fonts fits the labels? Change nothing.')],
      { a: talk(now, [50, 'The text stands in docs/winter.md: nine lines, and it names all four offers.']), b: talk(now, [20, 'Nedeni yaz saati. Tek satırlık düzeltme hazır, testiyle birlikte.'], [1, 'Eski sürümlerde de deniyorum; iki cihazdan biri tamam.']), c: talk(now, [40, 'Take the one that is there: the two others have no narrow form, and the labels need one.']) },
    );
  const over = which === 'rest';
  const team = (id: string, names: string[], x: (i: number) => Partial<MapAgent> = () => ({})) => ({ agents: names.map((n, i) => agent(id + i, n, over ? { state: 'done', startedAt: ago(170), endedAt: ago(130 - i) } : x(i))) });
  const still = over ? { state: 'idle' as const, step: null, lastTurnAt: ago(126) } : {};
  return make(
    [
      chat('l', 'The shop in three languages', { createdAt: ago(180), ...still, ...team('l', ['Read the words of the old shop', 'List the pages without a text']) }),
      chat('p', 'Move the prices to the new table', { parentId: 'l', createdAt: ago(175), ...still, ...team('p', ['Compare both tables', 'Write the failing test first', 'Read the old import', 'Look for unused columns', 'Check the currency list', 'Measure the first page'], (i) => (i === 1 ? { state: 'done' } : i === 4 ? { lastAt: ago(11) } : {})) }),
      chat('q', 'Labels: Turkish and German', { parentId: 'l', accountId: 'g', createdAt: ago(174), ...(over ? still : { state: 'account_limit' as const, step: null, limitResetsAt: new Date(now + 95 * MIN).toISOString() }), ...team('q', ['Kullanılmayan çevirileri bul', 'Sort the icons', 'Check the empty page'], () => ({ state: 'stopped' })) }),
      chat('s', 'One rule for rounding', { parentId: 'l', accountId: 'x', createdAt: ago(173), ...still, ...team('s', ['Find every place that rounds']) }),
      chat('u', 'Receipts: every date and tax line reads right in both languages', { parentId: 'l', createdAt: ago(172), ...(over ? still : { state: 'needs_permission' as const, step: null, openRequests: [{ requestId: 'r', kind: 'permission' as const, question: 'Wants to run npm run receipts -- --all' } as never] }), ...team('u', ['Read ten old receipts', 'Test on a slow network', 'Try the second printer'], (i) => (i === 1 ? { state: 'failed' } : {})) }),
    ],
    [
      words('o', 'user', 'l', 178, 'Bring the shop into Turkish and German this week. Nothing may change on old receipts.'),
      ...(
        [['s', 'q', 128, 'Good, then I read only the new table'], ['q', 's', 129, 'Per line, half up. It stands in round.ts'], ['p', 'l', 127, 'The numbers agree for orders and customers']] as const
      ).map(([a, b, min, text], i) => words(`m${i}`, a, b, over ? min : [2, 6, 14][i]!, text)),
    ],
    {
      l: talk(now, [over ? 126 : 3, over ? 'All four parts are in and tested. Nothing is open; you can merge when you like.' : 'The rule for rounding is settled: per line, half up. I read the new table next.']),
      p: talk(now, [over ? 127 : 1, over ? 'All three tables are over, and the numbers agree.' : 'Two of three tables are over and the numbers agree. The third is large, so I copy it in parts.']),
      q: talk(now, [over ? 129 : 7, over ? 'Every label reads right in both languages. 38 tests pass.' : 'I change the two labels that were cut in German.']),
      s: talk(now, [over ? 128 : 2, 'The rule stands in one place now, with twelve cases from real receipts.']),
      u: talk(now, [over ? 126 : 4, 'The tax line stood twice on receipts with two rates.']),
    },
  );
}

/* ---------- what happens ---------- */

let nr = 0;
const with1 = (d: Day, id: string, change: (c: MapChat) => Partial<MapChat>): Day => ({ ...d, app: { ...d.app, chats: d.app.chats.map((c) => (c.id === id ? { ...c, ...change(c) } : c)) } });
const iso = () => new Date().toISOString();

export function say(d: Day, from: string, to: string, text = WORDS[nr % WORDS.length]!): Day {
  const m: Message = { id: `n${++nr}`, from, to, kind: from === 'user' ? 'user' : 'tell', text, replyTo: null, status: 'delivered', reason: null, at: iso() };
  return { ...d, app: { ...d.app, messages: [...d.app.messages, m] } };
}
export const step = (d: Day, id: string, text: string): Day => with1(d, id, () => ({ step: { text, since: iso() } }));
export function come(d: Day, chat: string, name = `Look at ${part(++nr)} once more`, x: Partial<MapAgent> = {}): Day {
  const at = iso();
  return with1(d, chat, (c) => ({ agents: [...(c.agents ?? []), { id: `n${++nr}`, parentId: null, callId: '', name, kind: 'general-purpose', state: 'working', step: 'Reading', startedAt: at, endedAt: null, lastAt: at, ...x }] }));
}
export function give(d: Day, chat: string, n = 1): Day {
  let left = n;
  return with1(d, chat, (c) => ({ agents: c.agents?.map((a) => (a.state === 'working' && left-- > 0 ? { ...a, state: 'done', step: null, endedAt: iso(), result: `${WORDS[nr++ % WORDS.length]}.` } : a)) }));
}
export function newChat(d: Day, by: string | null, name = `Work on ${part(++nr)}`): Day {
  const like = d.app.chats[0] ?? dayOf('alone').app.chats[0]!;
  const { agents: _, ...c } = like;
  return { ...d, app: { ...d.app, chats: [...d.app.chats, { ...c, id: `n${++nr}`, name, parentId: by, state: 'working', step: { text: 'Reading', since: iso() }, createdAt: iso(), lastTurnAt: null, unread: false }] } };
}
export function write(d: Day, id: string, text: string): Day {
  const was = d.transcripts[id] ?? [];
  return { ...d, transcripts: { ...d.transcripts, [id]: [...was, { chatId: id, seq: was.length + 1, at: iso(), item: { type: 'assistant_text', text } } as unknown as TranscriptEvent] } };
}

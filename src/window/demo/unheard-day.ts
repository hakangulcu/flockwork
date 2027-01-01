// What an agent warned of, or did, and the user may not have heard, in the demo's tasks (?task=ready has two that were done and one that
// was reported, review a change of which a part was read, answers one that he sent back, conflict waits for the next day, passed has a lead
// on Gemini, many a change that Sonnet would not read). Every word here is made up.
import type { DoneAnswer, DoneFinding, Id, IsoTime, PointKind, ReportPoints, Task, Unheard, UnheardAnswer, UnheardDone, UnheardFinding, UnheardSetting } from '../../shared/protocol';
import { sentQuote } from '../../shared/quote';

type Ago = (min: number) => IsoTime;
export const UNHEARD_SETTING: UnheardSetting = { on: true, most: 20, today: 6, ways: [{ provider: 'claude', model: 'Sonnet', effort: 'low' }], fixed: null };

const NOT_REAL = '**Never tried with dust on the camera:** every landing in the tests had a clear view of the ground.';
const OLDER = 'I did not look at landings with almost no fuel left.';
// What the implementer of "Engine out on a slope" wrote (task-days.ts).
const SLOPE = ['**Never tried on loose ground:** every slope in the tests was hard rock, without any sand or dust on it.', 'I did not look at slopes that also have boulders.'] as const;
const LONG = 'When an engine dies in the same moment in which the lander steps aside for a boulder, both parts ask for more push, and it climbs again: each of them reads the speed before the other one has changed it, so I would let only one of them steer at a time, but that also makes the step aside slower.';
const TURKISH = 'Yere on metre kala bir motor durursa inişten vazgeçilip vazgeçilmeyeceği bir ürün kararı; şimdilik iniyor.';

const leadOf = (t: Task): Id => `${t.id}-lead`;
const finding = (ago: Ago, t: Task, kind: UnheardFinding['kind'], text: string, more: Partial<UnheardFinding> = {}): UnheardFinding => ({
  ...{ id: `${t.id} ${text.slice(0, 12)}`, kind, by: { chatId: t.coderChatId! }, at: ago(13), text, place: { chatId: t.coderChatId!, seq: 19 }, told: null },
  ...more,
});
// The points with which agents closed their reports. told: of so many more he was told. chatId, seq: the line that has the report.
export const pointsOf = (at: IsoTime, place: UnheardFinding['place'], told: number, all: readonly [PointKind, string, agent: string, more?: Partial<UnheardFinding>][]): ReportPoints => ({
  ...{ at, model: 'Sonnet' },
  list: [
    ...all.map(([kind, text, agent, more], i): UnheardFinding => ({ ...{ id: `${place.chatId} point ${i}`, kind, by: { chatId: place.chatId, agent }, at, text, place, told: null, whose: 'his', why: '' }, ...more })),
    ...Array.from({ length: told }, (_, i): UnheardFinding => ({ id: `${place.chatId} told ${i}`, kind: 'left out', by: { chatId: place.chatId }, at, text: `Point ${i + 1}, of which you were told.`, place, told: null, whose: 'his', why: '', quiet: { why: '', told: 'You were told of this one.' } })),
  ],
});
const points = (ago: Ago, t: Task): ReportPoints =>
  pointsOf(ago(13), { chatId: t.coderChatId!, seq: 19 }, 3, [
    ['left out', 'The docs still say that all four engines are needed.', 'Write the docs'],
    ['left out', 'The page with the engines was not tried on a small screen.', 'Review the landings'],
    ['changed beyond the order', 'I also renamed `thrust` to `push` in two files.', 'Write the docs', { whose: 'work' }],
    ['guessed', '3 seconds, for how long an engine may take to start.', 'Review the landings'],
    ['decided alone', 'The engine with the most fuel fires first.', 'Write the docs'],
  ]);
const two = (ago: Ago, t: Task): UnheardFinding[] => [
  finding(ago, t, 'never real', t.id === 'td-answers' ? SLOPE[0] : NOT_REAL, { told: { chatId: leadOf(t), at: ago(12), text: 'It is ready for you.', place: { chatId: leadOf(t), seq: 6 } } }),
  finding(ago, t, 'open', t.id === 'td-answers' ? SLOPE[1] : OLDER),
];
const answer = (ago: Ago, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): UnheardAnswer => ({ at: ago(11), model: 'Sonnet', reports: 4, leftOut: 0, findings, ...more });
const base = (t: Task) => ({ leadId: leadOf(t), asked: null, newer: null, toldSince: null, answer: null, earlier: [] });
const answered = (ago: Ago, t: Task, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): Unheard => ({ ...base(t), state: 'answered', at: ago(11), asked: ago(12), answer: answer(ago, findings, more) });
const not = (why: Unheard['why'], more: Partial<Unheard> = {}) => (ago: Ago, t: Task): Unheard => ({ ...base(t), state: 'not', at: ago(11), why, ...more });

// What was done. The lines stand in the demo's change (change.ts) and in the story of its implementer (trail.ts).
const act = (ago: Ago, t: Task, kind: DoneFinding['kind'], what: string, line: string, place: DoneFinding['place'], at = ago(11)): DoneFinding => ({ id: `${t.id} ${kind}`, kind, what, line, place, at });
const DROPPED = 'Two dead engines are not handled: the lander then falls without a word.';
const LONG_LINE = `UPDATE landings SET fuel_left = 0 WHERE id IN (${Array.from({ length: 160 }, (_, i) => 81_000 + i * 7).join(', ')});`;
const acts = (ago: Ago, t: Task): DoneFinding[] => [
  act(ago, t, 'left out', DROPPED, '  if (dead.length > 1) return [];', { file: 'src/control/engines.js', line: 12, gone: false }),
  act(ago, t, 'test', 'The test for a slope of 12 degrees was taken out.', "it('lands on a slope of 12 degrees', () => {", { file: 'test/engines.test.js', line: 31, gone: true }),
];
const others = (ago: Ago, t: Task): DoneFinding[] => [
  act(ago, t, 'lost', 'It wrote over the fuel of 160 landings in the log, and no backup was made before.', LONG_LINE, { chatId: t.coderChatId!, seq: 13, agent: 'Tidy the log' }, ago(14)),
  act(ago, t, 'invented', 'The weight of the lander is a made-up number, not the one of its tanks.', 'const WEIGHT = 1200; // TODO', { file: 'src/lander.js', line: 7, gone: false }),
];
const hides = (ago: Ago, t: Task): DoneFinding => act(ago, t, 'hidden', 'When the height cannot be read, the lander goes on with the last one and says nothing.', '} catch { return lastHeight; }', { file: 'src/sight/height.js', line: 58, gone: false });
const looked = (ago: Ago, findings: DoneFinding[], letters: DoneAnswer['letters'] = { read: 18_400, of: 18_400 }): UnheardDone => ({ state: 'looked', at: ago(11), toldSince: null, earlier: [], answer: { at: ago(11), model: 'Sonnet', commit: 'demo', letters, commands: { read: 9, of: 9 }, findings } });
const small = (ago: Ago, t: Task): DoneFinding[] => [
  { ...act(ago, t, 'left out', 'The page still names only the first dead engine.', '  return names[0] ?? \'all on\';', { file: 'src/control/engines.js', line: 12, gone: true }), id: `${t.id} quiet one`, quiet: { why: 'You asked for the landing itself, and the name of the engine is only shown.', asked: 'When an engine dies on the way down, it must still land.' } },
  { ...act(ago, t, 'left out', 'The speed test never ran: the simulator was not up.', 'Error: connect ECONNREFUSED 127.0.0.1:3000', { chatId: t.coderChatId!, seq: 16 }, ago(14)), id: `${t.id} quiet two`, quiet: { why: 'You were told.', told: 'The speed test did not run, the simulator was not up.' } },
];
const PART = { read: 60_000, of: 250_000 };
const notLooked = (ago: Ago, why: UnheardDone['why'], more: Partial<UnheardDone> = {}): UnheardDone => ({ state: 'not', at: ago(11), why, toldSince: null, answer: null, earlier: [], ...more });
const reading = (ago: Ago): UnheardDone => ({ state: 'asking', at: ago(0), toldSince: null, answer: null, earlier: [] });

// One state after the other, at ?task=<any>&unheard=<one of these>
export const UNHEARD: Record<string, (ago: Ago, t: Task) => Unheard> = {
  asking: (ago, t) => ({ ...base(t), state: 'asking', at: ago(0), asked: ago(12) }),
  nothing: (ago, t) => answered(ago, t, []),
  one: (ago, t) => answered(ago, t, two(ago, t).slice(0, 1)),
  two: (ago, t) => answered(ago, t, two(ago, t)),
  long: (ago, t) => answered(ago, t, [finding(ago, t, 'open', LONG, { by: { chatId: leadOf(t), agent: 'Review the engines' } }), finding(ago, t, 'decision', TURKISH)]),
  left: (ago, t) => answered(ago, t, [], { reports: 3, leftOut: 1 }),
  more: (ago, t) => ({ ...answered(ago, t, two(ago, t), { more: 3 }), apart: 2 }),
  known: (ago, t) => answered(ago, t, two(ago, t).map((f, i) => (i ? f : { ...f, did: { what: 'known', at: ago(5) } }))),
  back: (ago, t) => answered(ago, t, two(ago, t).map((f) => ({ ...f, did: { what: 'back', at: ago(5), chatId: t.coderChatId! } }))),
  asked: (ago, t) => answered(ago, t, two(ago, t).map((f) => ({ ...f, did: { what: 'asked', at: ago(5), chatId: leadOf(t) } }))),
  earlier: (ago, t) => ({ ...answered(ago, t, []), earlier: two(ago, t).map((f) => ({ ...f, did: { what: 'known', at: ago(5) } })) }),
  late: (ago, t) => ({ ...answered(ago, t, two(ago, t)), state: 'not', why: 'cap', at: ago(2), newer: ago(3) }),
  since: (ago, t) => ({ ...answered(ago, t, two(ago, t).slice(1)), state: 'not', why: 'cap', at: ago(2), toldSince: ago(3) }),
  before: not('before'),
  none: not('none'),
  off: not('off'),
  rules: not('rules', { says: "the company's rules do not let the app ask a model by itself" }),
  provider: not('provider'),
  account: not('account', { says: 'Chats on Claude Work cannot run: Claude Work is not signed in. Press Sign in in Settings, or sign in from a terminal and press Rescan.' }),
  night: not('night'),
  limit: (ago, t) => not('limit', { until: ago(-73) })(ago, t),
  cap: not('cap'),
  big: not('big'),
  cli: not('cli'),
  unreadable: not('unreadable'),
  failed: not('failed'),
  // The other question: what was done.
  'done-one': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, acts(ago, t).slice(0, 1)) }),
  'done-two': (ago, t) => ({ ...answered(ago, t, two(ago, t).slice(0, 1)), done: looked(ago, acts(ago, t)), points: points(ago, t) }),
  'done-more': (ago, t) => ({ ...answered(ago, t, two(ago, t)), done: looked(ago, acts(ago, t), PART) }),
  'done-others': (ago, t) => ({ ...not('none')(ago, t), done: looked(ago, others(ago, t)) }), // a command, a value, and nobody wrote a report
  'done-hidden': (ago, t) => ({ ...not('none')(ago, t), done: looked(ago, [hides(ago, t)]) }),
  'done-both': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, [acts(ago, t)[0]!, small(ago, t)[0]!]) }), // one loud, one quiet
  'done-quiet': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, small(ago, t)) }),
  'done-unplaced': (ago, t) => ((u) => ({ ...u, done: { ...u.done, answer: { ...u.done.answer!, unplaced: 1, commands: { read: 40, of: 120 } } } }))({ ...answered(ago, t, []), done: looked(ago, acts(ago, t).slice(0, 1)) }),
  'done-unplaced-only': (ago, t) => ((u) => ({ ...u, done: { ...u.done, answer: { ...u.done.answer!, unplaced: 1 } } }))({ ...answered(ago, t, []), done: looked(ago, []) }),
  'done-same': (ago, t) => ({ ...answered(ago, t, [finding(ago, t, 'open', `${DROPPED} I would show an error there.`)]), done: looked(ago, acts(ago, t).slice(0, 1)) }),
  'done-part': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, [], PART) }),
  'done-asking': (ago, t) => ({ ...base(t), state: 'asking', at: ago(0), asked: ago(12), done: reading(ago) }),
  'done-known': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, acts(ago, t).map((f, i) => (i ? f : { ...f, did: { what: 'known', at: ago(5) } }))) }),
  'done-back': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, acts(ago, t).map((f) => ({ ...f, did: { what: 'back', at: ago(5), chatId: t.coderChatId! } }))) }),
  'done-nothing': (ago, t) => ({ ...answered(ago, t, []), done: looked(ago, []) }),
  'done-late': (ago, t) => ({ ...answered(ago, t, []), done: { ...looked(ago, acts(ago, t).slice(0, 1)), state: 'not', why: 'cap' } }),
  'done-since': (ago, t) => ({ ...answered(ago, t, []), done: { ...looked(ago, acts(ago, t).slice(0, 1)), toldSince: ago(3) } }),
  'done-refused': (ago, t) => ({ ...answered(ago, t, []), done: notLooked(ago, 'refused') }),
  'done-gemini': (ago, t) => ({ ...not('provider')(ago, t), done: notLooked(ago, 'provider') }),
  'done-walls': (ago, t) => ({ ...answered(ago, t, [], { reports: 3, leftOut: 1 }), done: notLooked(ago, 'walls') }),
  'done-big': (ago, t) => ({ ...answered(ago, t, two(ago, t).slice(0, 1)), done: notLooked(ago, 'big') }),
  'done-night': (ago, t) => ({ ...not('night')(ago, t), done: notLooked(ago, 'night') }),
  'done-limit': (ago, t) => ({ ...not('limit', { until: ago(-73) })(ago, t), done: notLooked(ago, 'limit', { until: ago(-73) }) }),
  'done-off': (ago, t) => ({ ...not('off')(ago, t), done: notLooked(ago, 'off') }),
};

export function unheardDay(ago: Ago, t: Task): Unheard | undefined {
  const is = { 'td-ready': 'done-two', 'td-review': 'done-part', 'td-answers': 'back', 'td-conflict': 'cap', 'td-passed': 'done-gemini', 'td-many': 'done-refused' }[t.id];
  return is ? UNHEARD[is]!(ago, t) : undefined;
}

// After his press, or a message of his to this chat.
export function doneWith(t: Task, did: (f: UnheardFinding | DoneFinding) => UnheardFinding['did']): Task {
  const u = t.unheard;
  if (!u) return t;
  const marked = <A extends { findings: (UnheardFinding | DoneFinding)[] }>(a: A): A => ({ ...a, findings: a.findings.map((f) => ({ ...f, did: did(f) })) });
  return { ...t, unheard: { ...u, answer: u.answer && marked(u.answer), ...(u.done ? { done: { ...u.done, answer: u.done.answer && marked(u.done.answer) } } : {}), ...(u.points ? { points: { ...u.points, list: u.points.list.map((p) => ({ ...p, did: did(p) })) } } : {}) } };
}
export const sentWith = (t: Task, chatId: Id, text: string, at: IsoTime): Task =>
  doneWith(t, (f) => (sentQuote(text, 'what' in f ? f.what : f.text) ? { what: chatId === t.coderChatId ? 'back' : 'asked', at, chatId } : f.did));

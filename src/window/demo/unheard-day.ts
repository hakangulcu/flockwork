// What an agent warned of, or did, and the user may not have heard, in the demo's tasks (?task=ready has two that were done and one that
// was reported, review a change of which a part was read, answers one that he sent back, conflict waits for the next day, passed has a lead
// on Gemini, many a change that Sonnet would not read). Every word here is made up.
import type { DoneAnswer, DoneFinding, Id, IsoTime, PointKind, ReportPoints, Task, Unheard, UnheardAnswer, UnheardDone, UnheardFinding, UnheardSetting } from '../../shared/protocol';
import { sentQuote } from '../../shared/quote';

type Ago = (min: number) => IsoTime;
export const UNHEARD_SETTING: UnheardSetting = { on: true, most: 20, today: 6, ways: [{ provider: 'claude', model: 'Sonnet', effort: 'low' }], fixed: null };

const NOT_REAL = '**Not tried for real:** all of it ran against the test mode of the payment provider. No real card was charged.';
const OLDER = 'I did not look at orders that are older than the second card provider.';
const LONG = 'When two people press Refund for the same order at once, both presses go through, and the customer gets the money twice: the check of what was paid back already reads the order before the first refund is written, so I would lock the order there, but that also holds up the page of the shop.';
const TURKISH = 'Süresi geçmiş bir karta iade yapılıp yapılmayacağı bir ürün kararı; şimdilik iade ediliyor.';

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
    ['left out', 'The mail to the customer still names only one card.', 'Write the mails'],
    ['left out', 'The page for the shop was not tried on a small screen.', 'Review the refunds'],
    ['changed beyond the order', 'I also renamed `payBack` to `refund` in two files.', 'Write the mails', { whose: 'work' }],
    ['guessed', '30 days, for how long a refund can be asked for.', 'Review the refunds'],
    ['decided alone', 'The card with the larger amount gets its money back first.', 'Write the mails'],
  ]);
const two = (ago: Ago, t: Task): UnheardFinding[] => [
  finding(ago, t, 'never real', NOT_REAL, { told: { chatId: leadOf(t), at: ago(12), text: 'It is ready for you.', place: { chatId: leadOf(t), seq: 6 } } }),
  finding(ago, t, 'open', OLDER),
];
const answer = (ago: Ago, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): UnheardAnswer => ({ at: ago(11), model: 'Sonnet', reports: 4, leftOut: 0, findings, ...more });
const base = (t: Task) => ({ leadId: leadOf(t), asked: null, newer: null, toldSince: null, answer: null, earlier: [] });
const answered = (ago: Ago, t: Task, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): Unheard => ({ ...base(t), state: 'answered', at: ago(11), asked: ago(12), answer: answer(ago, findings, more) });
const not = (why: Unheard['why'], more: Partial<Unheard> = {}) => (ago: Ago, t: Task): Unheard => ({ ...base(t), state: 'not', at: ago(11), why, ...more });

// What was done. The lines stand in the demo's change (change.ts) and in the story of its implementer (trail.ts).
const act = (ago: Ago, t: Task, kind: DoneFinding['kind'], what: string, line: string, place: DoneFinding['place'], at = ago(11)): DoneFinding => ({ id: `${t.id} ${kind}`, kind, what, line, place, at });
const DROPPED = 'When the cards of an order cannot take the whole refund back, the rest is dropped, and nobody gets an error.';
const LONG_LINE = `UPDATE orders SET refunded_at = now() WHERE id IN (${Array.from({ length: 160 }, (_, i) => 81_000 + i * 7).join(', ')});`;
const acts = (ago: Ago, t: Task): DoneFinding[] => [
  act(ago, t, 'left out', DROPPED, '    if (back <= 0) continue;', { file: 'src/refunds/split.ts', line: 13, gone: false }),
  act(ago, t, 'test', 'The test for an amount below zero was taken out.', "it('refuses an amount below zero', () => {", { file: 'test/split.test.ts', line: 31, gone: true }),
];
const others = (ago: Ago, t: Task): DoneFinding[] => [
  act(ago, t, 'lost', 'It wrote over the refund dates of 160 orders in the copy of the shop, and no backup was made before.', LONG_LINE, { chatId: t.coderChatId!, seq: 13, agent: 'Move the old refunds' }, ago(14)),
  act(ago, t, 'invented', 'The exchange rate for Swiss francs is a fixed number, not the one of the day.', 'const CHF = 0.94; // TODO', { file: 'src/refunds/rates.ts', line: 7, gone: false }),
];
const hides = (ago: Ago, t: Task): DoneFinding => act(ago, t, 'hidden', 'When the payment provider refuses a refund, the shop sees it as paid back.', '} catch { return refunds; }', { file: 'src/refunds/split.ts', line: 58, gone: false });
const looked = (ago: Ago, findings: DoneFinding[], letters: DoneAnswer['letters'] = { read: 18_400, of: 18_400 }): UnheardDone => ({ state: 'looked', at: ago(11), toldSince: null, earlier: [], answer: { at: ago(11), model: 'Sonnet', commit: 'demo', letters, commands: { read: 9, of: 9 }, findings } });
const small = (ago: Ago, t: Task): DoneFinding[] => [
  { ...act(ago, t, 'left out', 'The page of an order still names only the first card.', '  return names[0] ?? \'no card\';', { file: 'src/refunds/split.ts', line: 11, gone: true }), id: `${t.id} quiet one`, quiet: { why: 'You asked for the refund itself, and the name of the card is only shown.', asked: 'Refunds fail for orders that were paid with two cards.' } },
  { ...act(ago, t, 'left out', 'The load test never ran: the shop was not up.', 'Error: connect ECONNREFUSED 127.0.0.1:3000', { chatId: t.coderChatId!, seq: 16 }, ago(14)), id: `${t.id} quiet two`, quiet: { why: 'You were told.', told: 'The load test did not run, the shop was not up.' } },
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
  long: (ago, t) => answered(ago, t, [finding(ago, t, 'open', LONG, { by: { chatId: leadOf(t), agent: 'Review the refunds' } }), finding(ago, t, 'decision', TURKISH)]),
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

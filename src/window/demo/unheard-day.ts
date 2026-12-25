// What an agent warned of and the user may not have heard, in the demo's tasks (?task=ready has two, review none, answers one that he sent
// back, conflict waits for the next day). Every word here is made up.
import type { Id, IsoTime, Task, Unheard, UnheardAnswer, UnheardFinding, UnheardSetting } from '../../shared/protocol';
import { holdsQuote } from '../../shared/quote';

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
const two = (ago: Ago, t: Task): UnheardFinding[] => [
  finding(ago, t, 'never real', NOT_REAL, { told: { chatId: leadOf(t), at: ago(12), text: 'It is ready for you.', place: { chatId: leadOf(t), seq: 6 } } }),
  finding(ago, t, 'open', OLDER),
];
const answer = (ago: Ago, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): UnheardAnswer => ({ at: ago(11), model: 'Sonnet', reports: 4, leftOut: 0, findings, ...more });
const base = (t: Task) => ({ leadId: leadOf(t), asked: null, newer: null, toldSince: null, answer: null, earlier: [] });
const answered = (ago: Ago, t: Task, findings: UnheardFinding[], more: Partial<UnheardAnswer> = {}): Unheard => ({ ...base(t), state: 'answered', at: ago(11), asked: ago(12), answer: answer(ago, findings, more) });
const not = (why: Unheard['why'], more: Partial<Unheard> = {}) => (ago: Ago, t: Task): Unheard => ({ ...base(t), state: 'not', at: ago(11), why, ...more });

// One state after the other, at ?task=<any>&unheard=<one of these>
export const UNHEARD: Record<string, (ago: Ago, t: Task) => Unheard> = {
  asking: (ago, t) => ({ ...base(t), state: 'asking', at: ago(0), asked: ago(12) }),
  nothing: (ago, t) => answered(ago, t, []),
  one: (ago, t) => answered(ago, t, two(ago, t).slice(0, 1)),
  two: (ago, t) => answered(ago, t, two(ago, t)),
  long: (ago, t) => answered(ago, t, [finding(ago, t, 'open', LONG, { by: { chatId: leadOf(t), agent: 'Review the refunds' } }), finding(ago, t, 'decision', TURKISH)]),
  left: (ago, t) => answered(ago, t, [], { reports: 3, leftOut: 1 }),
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
};

export function unheardDay(ago: Ago, t: Task): Unheard | undefined {
  const is = { 'td-ready': 'two', 'td-review': 'nothing', 'td-answers': 'back', 'td-conflict': 'cap', 'td-passed': 'nothing' }[t.id];
  return is ? UNHEARD[is]!(ago, t) : undefined;
}

// After his press, or a message of his to this chat.
export function doneWith(t: Task, did: (f: UnheardFinding) => UnheardFinding['did']): Task {
  const u = t.unheard;
  if (!u?.answer) return t;
  return { ...t, unheard: { ...u, answer: { ...u.answer, findings: u.answer.findings.map((f) => ({ ...f, did: did(f) })) } } };
}
export const sentWith = (t: Task, chatId: Id, text: string, at: IsoTime): Task =>
  doneWith(t, (f) => (holdsQuote(text, f.text) ? { what: chatId === t.coderChatId ? 'back' : 'asked', at, chatId } : f.did));

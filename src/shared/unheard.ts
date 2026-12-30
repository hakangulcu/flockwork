// What the window and the engine both say of what the user may not have heard: the words for each kind, and which findings are one matter. Pure.
import type { BranchFinding, BranchLook, DoneFinding, PointKind, ReportPoints, UnheardFinding } from './protocol.js';
import { holdsQuote } from './quote.js';

// Behind whose words it is, when the app cannot tell for which of several branches that agent worked.
export const UNPLACED = 'it can be about another branch';

export type Finding = UnheardFinding | DoneFinding;
export const isDone = (f: object): f is DoneFinding => 'what' in f;

export const KIND: Record<Finding['kind'], string> = {
  ...{ 'never real': 'Never tried for real', open: 'Can still go wrong', decision: 'For you to decide' },
  ...{ 'changed beyond the order': 'Changed beyond the order', guessed: 'Guessed', 'decided alone': 'Decided alone', elsewhere: 'Also in a report' },
  ...{ 'left out': 'Left out', test: 'A test was changed', invented: 'Made-up value', hidden: 'An error is hidden', lost: 'Deleted or overwritten' },
};

/* ---------- the same matter in both answers ---------- */

// Only when each word that counts of the one stands in what the agent wrote, and no "not" stands there beside it: in doubt both show.
// The agent's own words stay then, with the line of the other one (proofOf).
const SMALL = new Set(['were', 'been', 'have', 'that', 'this', 'with', 'from', 'they', 'them', 'there', 'which', 'when']);
const NOT_SO = new Set(['not', 'no', 'never', 'none', 'nor', 'nothing', 'without', 'cannot', 't', 'değil', 'yok', 'hiç']);
const tokens = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
function within(part: string, whole: string): boolean {
  const [small, large] = [tokens(part), new Set(tokens(whole))];
  const count = new Set(small.filter((w) => /\p{N}/u.test(w) || (w.length > 3 && !SMALL.has(w))));
  return count.size > 3 && [...count].every((w) => large.has(w)) && [...NOT_SO].every((w) => large.has(w) === small.includes(w));
}
export const same = (f: DoneFinding, r: UnheardFinding): boolean => within(f.what, r.text) || within(f.line, r.text);

/* ---------- the points of the reports ---------- */

// In the order in which he reads them.
export const POINT_KINDS: readonly PointKind[] = ['left out', 'changed beyond the order', 'guessed', 'decided alone', 'elsewhere'];
export const isPoint = (f: Finding): f is UnheardFinding => !isDone(f) && POINT_KINDS.some((k) => k === f.kind);

const isTwin = (f: Finding, p: UnheardFinding): boolean =>
  isDone(f) ? same(f, p) || (!!f.warned && isTwin(f.warned, p)) : f.at === p.at && f.place.seq === p.place.seq && f.place.chatId === p.place.chatId && holdsQuote(f.text, p.text);
// Those that nobody told him, without what stands by itself: `found` are the other findings beside them, and a point that says more than one of these
// stays. his: what the program does or shows.
// rest: mended since, or only about how the agents worked. known: he said so of them.
export function untoldIn(points: ReportPoints | undefined, found: readonly Finding[]): Record<'his' | 'rest' | 'known', UnheardFinding[]> {
  const all = (points?.list ?? []).filter((p) => !p.stop && !p.quiet?.told && !found.some((f) => isTwin(f, p)));
  const open = all.filter((p) => !p.did);
  return { his: open.filter((p) => p.whose === 'his' || !p.whose), rest: open.filter((p) => !!p.whose && p.whose !== 'his'), known: all.filter((p) => !!p.did) };
}
// What the app could not use, in half sentences: never dropped without a word.
export function pointsLeft({ missed, elsewhere, unplaced, why }: ReportPoints, model: string): string[] {
  const are = (n: number, what = 'point') => `${n} ${what}${n === 1 ? '' : 's'}`;
  return [
    ...(missed && !why ? [`${model} gave no answer on ${are(missed)} of the reports`] : []),
    ...(elsewhere ? [`${are(elsewhere)} of the reports ${elsewhere === 1 ? 'stands' : 'stand'} at another branch or order`] : []),
    ...(unplaced ? [`${model} named ${unplaced} more in the reports that the app could not place`] : []),
  ];
}

/* ---------- a branch that belongs to no task ---------- */

// What was found about it (told.ts), without what an agent reported of the same matter: his words stay then, with the line of the other
// one (proofFor). But one that shows by itself never goes for one that does not, and none that has an agent's warning with it: his words
// stand nowhere else.
export const onceOf = (l: BranchLook): BranchFinding[] => l.findings.filter((f) => !isDone(f) || !!f.did || !!f.warned || !l.findings.some((r) => !isDone(r) && r.loud >= f.loud && same(f, r)));

// The app looked once more whether he was told, and he was of something: a quiet report was not asked about then, so that nobody told him of it is
// not known any more.
export const mayBeTold = (l: BranchLook, f: BranchFinding): boolean => !f.loud && !isDone(f) && l.asked?.check === 'over' && l.findings.some((x) => !!x.quiet?.told);

const TELLS_MS = 10 * 60_000;
// The chat that led it has asked for the findings (`flockwork unheard`) and may be telling him just now: they are not new to him on the map and on
// Home until the app has looked whether he was told, and no longer than this.
export const leadTells = ({ asked }: BranchLook, now: number): boolean => !!asked && asked.check !== 'over' && now < Date.parse(asked.at) + TELLS_MS;

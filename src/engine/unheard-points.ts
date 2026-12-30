// The third question of unheard.ts: of all that agents close their reports with, what was the user told? Many people let their agents end a
// report with four lines: what was left out, what was changed beyond the order, what was guessed and what was decided alone. The app reads
// these lines itself, so that no model can pass one over, and cuts them into single points. The model says only of each whether he was told,
// whom it concerns and whether it is worth a stop. A report without such lines is no fault: then the model names what stands in it. Pure.
import { randomUUID } from 'node:crypto';
import type { IsoTime, PointKind, ReportPoints, UnheardFinding } from '../shared/protocol.js';
import { holdsQuote, sameQuote } from '../shared/quote.js';
import { cutTo } from '../shared/text.js';
import { isMap, isNumber, isText } from './saved.js';
import { DOUBT, inside } from './unheard-done.js';
import type { LoneAnswer } from './adapters/types.js';
import { type HeardReport, type ToldWords, wordsIn } from './unheard.js';

// Of one question. The lead's words go in whole: words that are cut make "not told" wrong. The longest one of the trial had 65,785 letters and 48 points.
const ROOM = { letters: 240_000, points: 60 };
const STOPS = 2; // of each look
const ELSE = 3;
const WHY = 200; // letters

/* ---------- the closing lines ---------- */

interface Closing {
  points: { kind: PointKind; text: string }[]; // words of the report, as they stand there
  rest: string; // the report without these lines
  closes: boolean; // it has such lines, also when all of them say "none"
}

const LABELS: readonly [RegExp, PointKind][] = [
  [/^left/i, 'left out'],
  [/beyond/i, 'changed beyond the order'],
  [/guessed/i, 'guessed'],
  [/alone$/i, 'decided alone'],
];
const LABEL = 'left out(?: or (?:un|not )finished)?|(?:changed|done) beyond the order|(?:stand-in or )?guessed values|(?:open points )?decided alone';
// "Left out: …", "**Left out or unfinished:** …", "1. Left out …:", "## Left out". Without a colon it counts only when it stands alone.
const HEAD = new RegExp(`^\\s*(?:#{1,6}\\s+)?(?:[-*+]\\s+|\\d[.)]\\s+)?(?:\\*\\*|__)?(?:\\d[.)]\\s+)?(${LABEL})\\s*(?:(?:\\*\\*|__)\\s*:|:\\s*(?:\\*\\*|__)?|(?:\\*\\*|__)|(?=$))\\s*(.*)$`, 'i');
const ITEM = /^(\s*)(?:[-*+]|\d{1,2}[.)])\s+(?=\S)/;
const OTHER = /^\s*(?:#{1,6}\s|(?:\*\*|__)[^*_]+(?:\*\*|__)|\|)|^\s*[A-Z][\w ]{2,40}:(?:\s|$)/; // begins something else
const FENCE = /^\s*(?:```|~~~)/;

interface Item {
  kind: PointKind;
  text: string;
  own: boolean; // it stands behind the label itself
  indent: number;
}

export function closingOf(report: string): Closing {
  const items: Item[] = [];
  const rest: string[] = [];
  let now: { kind: PointKind; item: Item | null } | null = null;
  let [fenced, blank, closes] = [false, false, false];
  const add = (item: Item) => void (items.push(item), (now!.item = item), (blank = false));
  for (const line of report.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    const head = fenced ? null : HEAD.exec(line);
    if (head) {
      const kind = LABELS.find(([of]) => of.test(head[1]!))![1];
      now = { kind, item: null };
      closes = true;
      if (head[2]!.trim()) add({ kind, text: head[2]!, own: true, indent: -1 });
      blank = false;
      continue;
    }
    if (now && !fenced && !FENCE.test(line)) {
      const { kind, item }: { kind: PointKind; item: Item | null } = now;
      if (!line.trim()) {
        blank = true;
        continue;
      }
      const li = ITEM.exec(line);
      const waits = !item || (item.own && /:\s*$/.test(item.text)); // for its list
      if (li && item && !item.own && li[1]!.length > item.indent) {
        item.text += `\n${line}`;
        blank = false;
        continue;
      }
      if (li && (waits || !blank || !item.own)) {
        add({ kind, text: line.slice(li[0].length), own: false, indent: li[1]!.length });
        continue;
      }
      if (!li && !OTHER.test(line) && (!item || !blank)) {
        if (item) item.text += `\n${line}`;
        else add({ kind, text: line.trim(), own: false, indent: 0 });
        continue;
      }
    }
    now = null;
    rest.push(line);
  }
  const points = items.flatMap((x, i) => {
    const said = numbered(x.text).flatMap(pointsIn);
    // "Two things:" says nothing beside the list that it begins.
    if (x.own && said.length && /:$/.test(said.at(-1)!) && items[i + 1]?.kind === x.kind && !items[i + 1]!.own) said.pop();
    return said.map((text) => ({ kind: x.kind, text }));
  });
  return { points, rest: rest.join('\n').trim(), closes };
}

const numbered = (text: string): string[] => (/\(1\)[\s\S]*\(2\)/.test(text) ? text.split(/\s*\(\d\)\s+/) : [text]);

// "none", with or without a word on where, but not "none of the pages was tried" and not "none, but …".
const NOTHING = /^(?:none|n\/a|no|nothing)(?:$|\s*[.,;:!(–—-]|\s+(?:else|more|new|known|of (?:the order|it|them)(?=\W*$)|left|open|guessed|unfinished|that i know|in (?:the|my|this)|to (?:say|report|add|decide)|beyond)\b)(?![\s\S]*\b(?:but|except|apart from)\b)[\s\S]{0,60}$/i;
// Words that only point back belong to the sentence before.
const DOES = "(?:is|are|was|were|has|have|had|does|do|did|can|cannot|could|will|would|may|might|must|should|means?|needs?|stays?|stands?|says?|shows?|comes?|goes|makes?|holds?|keeps?|costs?|takes?|gives?|works?|happens?|only|also|now|all|both|too|isn't|wasn't|doesn't|didn't|can't|won't)";
const BACK = new RegExp(`^(?:it|they|there|so|you|its|their|now|say if)\\b|^(?:that|this|these|those)\\s+${DOES}\\b|^(?:that|this)\\s+\\w+s\\b|^I (?:think|mean|would|can|could|recommend|suggest|expect|ask)\\b|^I\\b.*(?:\\b(?:it|them|there|this|these|those)\\b|\\bthat[.,;)])`, 'is');
const pointsBack = (text: string): boolean => BACK.test(text) || /^also\b/.test(text);
const SHORT = /(?:\be\.g|\bi\.e|\betc|\bvs|\bNo|\bapprox|\bca)\.$/;
const wordsOf = (text: string): number => text.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;

// The single points of one line: each sentence, each part between semicolons, and both halves of "…, and …" when each could stand alone. Never
// inside of `code`, quote marks or brackets. What only points back stays with what stands before it. Each is a piece of the text itself.
function pointsIn(text: string): string[] {
  const out: { from: number; to: number; nothing: boolean }[] = [];
  let [from, tick, quote, deep] = [0, false, false, 0];
  const end = (to: number) => {
    const piece = text.slice(from, to);
    const [a, b] = [from + piece.length - piece.trimStart().length, from + piece.replace(/[\s;]+$/, '').length];
    from = to;
    if (b <= a || !/[\p{L}\p{N}]/u.test(text.slice(a, b))) return;
    const words = text.slice(a, b);
    const last = out.at(-1);
    if (last && !last.nothing && (pointsBack(words) || wordsOf(words) < 3)) last.to = b;
    else out.push({ from: a, to: b, nothing: NOTHING.test(words) });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '`') tick = !tick;
    if (tick) continue;
    if (c === '"') quote = !quote;
    else if (c === '“') quote = true;
    else if (c === '”') quote = false;
    else if ('(['.includes(c)) deep++;
    else if (')]'.includes(c)) deep = Math.max(0, deep - 1);
    if (deep) continue;
    const next = /^\s*(.?)/su.exec(text.slice(i + 1, i + 12))![1]!;
    const space = i + 1 === text.length || /\s/.test(text[i + 1]!);
    const over = '.!?'.includes(c) ? !quote : /["”]/.test(c) && !quote && /[.!?]/.test(text[i - 1] ?? '') && /\p{Lu}/u.test(next);
    if (over && space && !/\p{Ll}/u.test(next) && !SHORT.test(text.slice(from, i + 1))) end(i + 1);
    else if (quote) continue;
    else if (c === ';') end(i + 1);
    else if (c === ',' && isBoth(text.slice(from, i), text.slice(i + 1))) {
      end(i);
      from += /^,\s+and\s+/.exec(text.slice(i))![0].length;
      i = from - 1;
    }
  }
  end(text.length);
  return out.flatMap((p) => (p.nothing ? [] : [text.slice(p.from, p.to)]));
}

// Two whole sentences with ", and" between them: the second one begins with somebody or something of its own, and says what that does.
const SECOND = new RegExp('^\\s+and\\s+(?:I|the|a|an|no|nobody|nothing|each|every|both|one|two|three|\\d+|`[^`\\n]+`|"[^"\\n]+"|“[^”\\n]+”|\\p{Lu}[\\w-]+)\\s(?:[^.;,\\s]+\\s){0,6}?(?:is|are|was|were|has|have|had|does|do|did|can|cannot|could|will|would|may|might|must|should|stays?|says?|shows?|keeps?|needs?|goes|gets?|takes?|stands?|comes?|tried|left|kept|made|took|added|changed)\\b', 'u');
const FIRST = /\s(?:is|are|was|were|has|have|had|does|do|did|can|cannot|could|will|would|may|might|must|should|stays?|says?|shows?|keeps?|needs?|goes|gets?|takes?|stands?|comes?|\w{3,}ed|left|kept|made|took)\b/;
const isBoth = (before: string, behind: string): boolean => {
  if (!SECOND.test(behind) || !FIRST.test(before) || /\b(?:it|them|there|this|these|those)\b/i.test(behind.split(/[.;]/)[0]!)) return false;
  return !/^\s*(?:if|when|while|because|although|as|since|where|unless|until)\b[^,]*$/i.test(before); // "If the list is long, and the …"
};

/* ---------- the question ---------- */

const clock = (at: IsoTime): string => new Date(at).toTimeString().slice(0, 5);
const name = (text: string): string => inside(cutTo(text.replace(/\s+/g, ' '), 80));

// One point, where it stands. was: as the look before had it.
export interface Asked {
  report: HeardReport;
  kind: PointKind;
  text: string;
  was?: UnheardFinding;
}
export interface PointsMaterial {
  text: string; // '': there is nothing to ask
  big?: true; // the lead's words and the points alone are too many
  was: readonly UnheardFinding[]; // what the look before has of these reports
  asked: readonly Asked[];
  // Those that are not asked about: told, known, or without room.
  kept: UnheardFinding[];
  noRoom: number;
  elsewhere: number;
  order: readonly string[]; // all points as they stand in the reports, the oldest first (keyOf)
  reports: readonly HeardReport[];
  told: readonly ToldWords[];
}

export type Line = Pick<UnheardFinding, 'at' | 'text' | 'place'>; // of a report
const isAt = (f: Line, { report: r, text }: Pick<Asked, 'report' | 'text'>): boolean => f.place.seq === r.place.seq && f.place.chatId === r.place.chatId && f.at === r.at && f.text === text;

const keyOf = ({ at, place, text }: Line): string => `${at} ${place.chatId} ${place.seq} ${text}`;

// What goes into it. was: the points that the look before of the same work has; those that he was told, or knows, are not asked about again.
// others: what looks at other branches have of them: a line of a report is asked about once, and shown at one of them. Null: nobody reported a point.
export function pointsMaterial(m: { title: string; reports: readonly HeardReport[]; told: readonly ToldWords[] }, before: readonly UnheardFinding[] = [], others: readonly Line[] = []): PointsMaterial | null {
  // Not of a report that is of other work, or that this account may not see any more.
  const was = before.filter((f) => m.reports.some((r) => r.at === f.at && r.place.seq === f.place.seq && r.place.chatId === f.place.chatId));
  const read = m.reports.map((report) => ({ report, ...closingOf(report.text) }));
  const all: Asked[] = [];
  const kept: UnheardFinding[] = [];
  let elsewhere = 0;
  // An agent says the same again in its next report: then the newest one counts.
  const later = (x: Asked) => all.some((y) => y.kind === x.kind && y.report.name === x.report.name && y.report.by.chatId === x.report.by.chatId && y.report !== x.report && holdsQuote(y.text, x.text) && holdsQuote(x.text, y.text));
  for (const { report, points } of read.toReversed()) {
    for (const p of points) {
      const x: Asked = { report, ...p };
      const old = was.find((f) => isAt(f, x));
      if (later(x) || all.some((y) => y.report === report && y.text === x.text)) continue;
      if (!old && others.some((f) => isAt(f, x))) elsewhere++;
      else if (old && (old.did || old.quiet?.told)) kept.push(old);
      else all.push({ ...x, ...(old ? { was: old } : {}) });
    }
  }
  // What the model itself named the last time, and he was not told then.
  for (const f of was) {
    const report = f.kind === 'elsewhere' && m.reports.find((r) => r.at === f.at && r.place.seq === f.place.seq && r.place.chatId === f.place.chatId);
    if (report && (f.did || f.quiet?.told)) kept.push(f);
    else if (report) all.push({ report, kind: f.kind as PointKind, text: f.text, was: f });
  }
  const order = read.flatMap(({ report: r, points }) => points.map(({ text }) => keyOf({ at: r.at, place: r.place, text })));
  if (!all.length && read.every((r) => r.closes)) return kept.length || elsewhere ? { text: '', was, asked: [], kept, noRoom: 0, elsewhere, order, reports: [], told: [] } : null;
  const asked = all.slice(0, ROOM.points).sort((a, b) => a.report.at.localeCompare(b.report.at));
  const told = m.told.map((w) => `[${clock(w.at)}] ${w.name === null ? '' : `${name(w.name)}: `}${inside(w.text)}`).join('\n\n') || '(nothing)';
  const points = asked.map((p, i) => `${i + 1}. [${p.kind === 'elsewhere' ? 'elsewhere in a report' : p.kind}] ${inside(p.text.replace(/\s+/g, ' '))}`).join('\n') || '(none: the reports have no such lines)';
  let left = ROOM.letters - told.length - points.length;
  if (left < 0) return { text: '', big: true, was, asked, kept, noRoom: all.length - asked.length, elsewhere, order, reports: [], told: [] };
  // Of the rest of the reports the newest first, as far as there is room.
  const rests = read.toReversed().flatMap(({ report, rest }) => ((left -= rest.length) < 0 ? [] : [{ report, rest }])).reverse();
  const text = [
    `TASK: ${name(m.title)}\n`,
    `===== THE POINTS =====\n${points}\n`,
    ...rests.map(({ report: r, rest }, i) => `===== REST OF AGENT REPORT ${i + 1} of ${rests.length} (${name(r.name)}, ${clock(r.at)}${r.unplaced === 'doubt' ? DOUBT : ''}) =====\n${inside(rest)}\n`),
    `===== WHAT THE LEAD TOLD THE USER =====\n${told}`,
    '\n===== END =====',
  ].join('\n');
  return { text, was, asked, kept, noRoom: all.length - asked.length, elsewhere, order, reports: rests.map((r) => r.report), told: m.told };
}

/* ---------- the answer ---------- */

const WHOSE: readonly NonNullable<UnheardFinding['whose']>[] = ['his', 'over', 'work'];
const sentence = (x: unknown): string => (isText(x) ? cutTo(x.replace(/\s+/g, ' ').trim(), WHY) : '');

// The words that told him, as the lead wrote them. The model often begins them with a capital letter of its own, or with a small one.
function toldBy(told: readonly ToldWords[], quote: unknown): string | null {
  if (!isText(quote)) return null;
  const words = quote.trim();
  const [first = ''] = words;
  const all = new Set([first, first.toLowerCase(), first.toUpperCase(), first.toLocaleLowerCase('tr'), first.toLocaleUpperCase('tr')]);
  for (const w of told.toReversed())
    for (const f of all) {
      const text = wordsIn(w.text, f + words.slice(first.length));
      if (text) return text;
    }
  return null;
}

export interface PointsRead {
  list: UnheardFinding[]; // `stop` only at those that he was not told
  missed: number; // points without an answer
  unplaced: number; // what it named and the app cannot place
}
// Every point that was asked about has its answer, or is counted. That he was told counts only by words that stand there. Of the points that
// are worth a stop two are, and of what the model names itself three. Null: it cannot be read.
export function pointsRead(answer: string, { asked, reports, told }: Pick<PointsMaterial, 'asked' | 'reports' | 'told'>): PointsRead | null {
  let got: { points?: unknown; else?: unknown };
  try {
    got = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as typeof got;
  } catch {
    return null;
  }
  if (!Array.isArray(got.points)) return null;
  const answers = got.points.filter(isMap);
  const numbers = new Set(answers.map((x) => x.n));
  let [missed, stops] = [0, 0];
  let unplaced = got.points.length - answers.length + [...numbers].filter((n) => !isNumber(n) || !asked[n - 1]).length;
  const mayStop = () => stops < STOPS && !!++stops;
  const of = ({ report: r, kind, text, was }: Asked, x: Record<string, unknown>): UnheardFinding => {
    const heard = toldBy(told, x.told);
    const stop = !heard && x.stop === true && mayStop();
    return {
      ...{ id: was?.id ?? randomUUID(), kind, by: r.by, at: r.at, text, place: r.place, told: null },
      ...{ whose: WHOSE.find((w) => w === x.whose) ?? 'his', why: sentence(x.why) },
      ...(stop ? { stop } : {}),
      ...(heard ? { quiet: { why: '', told: heard } } : {}),
      ...(r.unplaced === 'doubt' ? { unplaced: true } : {}),
    };
  };
  const list = asked.flatMap((p, i) => {
    const x = answers.find((a) => a.n === i + 1);
    if (x) return [of(p, x)];
    missed++;
    if (!p.was) return [];
    const { stop, ...was } = p.was;
    return [{ ...was, ...(stop && mayStop() ? { stop } : {}) }];
  });
  const more = Array.isArray(got.else) ? got.else : [];
  for (const x of more.slice(0, ELSE)) {
    const from = isMap(x) ? reports.toReversed().flatMap((report) => (wordsIn(report.text, x.agent_words) ? [{ report, text: wordsIn(report.text, x.agent_words)! }] : []))[0] : undefined;
    if (!from) unplaced++;
    else if (!list.some((p) => p.place.seq === from.report.place.seq && p.place.chatId === from.report.place.chatId && sameQuote(p.text, from.text))) list.push(of({ ...from, kind: 'elsewhere' }, x as Record<string, unknown>));
  }
  unplaced += Math.max(0, more.length - ELSE);
  return { list, missed, unplaced };
}

// What is kept of it. An answer that did not come, or cannot be read, leaves the points as the look before had them.
export function pointsOf(m: PointsMaterial, got: LoneAnswer | null, at: IsoTime, model: string): ReportPoints {
  const read = got && !('why' in got) ? pointsRead(got.text, m) : null;
  const elsewhere = m.elsewhere ? { elsewhere: m.elsewhere } : {};
  if (m.big || (got && !read)) return { at, model, list: [...m.was], missed: m.asked.length + m.noRoom, ...elsewhere, why: m.big ? 'big' : got && 'why' in got ? got.why : 'unreadable' };
  const missed = m.noRoom + (read?.missed ?? 0);
  const places = new Map(m.order.map((key, i) => [key, i]));
  const placeOf = (p: Line) => places.get(keyOf(p)) ?? places.size; // what the model named comes last
  return { at, model, list: [...m.kept, ...(read?.list ?? [])].sort((a, b) => placeOf(a) - placeOf(b)), ...(missed ? { missed } : {}), ...elsewhere, ...(read?.unplaced ? { unplaced: read.unplaced } : {}) };
}

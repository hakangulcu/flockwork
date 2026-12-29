// What stands in the small window, worked out from the same pieces of work and the same numbers as Home: who needs him, what is
// finished, what is at work, and the rest of the week. One piece stands in one group only. Pure.
import { staysCutOff } from '../../shared/cuts';
import type { Chat, Id, Provider } from '../../shared/protocol';
import { usedAccount } from '../../shared/protocol';
import { FAILED, nameOf, SILENT } from '../../shared/says';
import { cutTo } from '../../shared/text';
import { limitSays } from '../accountWords';
import { BOTH, LOOK } from '../both/words';
import { countOf, needsHim, onlyFailed } from '../counts';
import { openAt, type Merges } from '../home';
import { endedOf } from '../home-new/ended';
import { inOneLine, lowAccounts, ofWhom, piecesOf, SEEN_FOR, whenOf, type Out, type Piece, type Waiting } from '../home-new/brought';
import { modelLimitLabel, STILL_READING, type Model } from '../model';
import { nightHint, nightOn } from '../night';
import type { Thing } from '../side/thing';

export type Group = 'waits' | 'done' | 'work' | 'seen';
export interface Row {
  key: string;
  is: 'asks' | 'ended' | 'failed' | 'silent' | 'works' | 'cut' | Out['is']; // its sign. ended: with a question to him
  isNew: boolean;
  over?: true; // it is not so any more, and stays only while he points into the window
  vendor: Provider | null;
  lit?: Provider | null; // whose colour the sign of one at work has (pieceAtWork)
  project: string;
  name: string;
  word: string; // why it waits, or what is left to do
  time: string;
  title: string; // whole, each on its own line
  label: string; // for a screen reader
  thing: Thing;
  marks: Id[]; // the chats that he has seen with it, all of them: it can stand for the results of several
  opens: Id[]; // those whose result a press on it shows
}
export interface FootLine {
  key: string;
  vendor: Provider | null;
  text: string;
  title: string;
}
export interface Small {
  offline: boolean;
  single: boolean; // one project: its name is nowhere
  empty: boolean; // no project yet
  reads: string; // the first look at the open chats goes on: nobody knows yet that there is nothing
  needs: number;
  asks: boolean; // somebody asks him, also at the end of a turn, so the number is yellow. Not for one that only failed
  rows: Record<Group, Row[]>;
  held: number; // of those at work, at their limit
  silent: number; // and without a sign for long
  by: string[]; // those at work in one sentence: "Parcel rates 3"
  foot: FootLine[];
}

const MIN = 60_000;
// "now", "12 min", "2 h", "3 days": no minutes behind the hours.
export function ageOf(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / MIN);
  return m < 1 ? 'now' : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h` : `${Math.round(m / 1440)} days`;
}

const WORDS: Record<string, string> = { permission: 'Permission', question: 'Question', stuck: SILENT, crashed: FAILED, cut: 'Cut off' };
const NAMES: Record<Provider, string> = { claude: 'Claude', gemini: 'Gemini', local: 'A model on this Mac', codex: 'Codex', grok: 'Grok' };
const LEFT = 'Left a question';
const LONG = 1000; // letters of a command in a tooltip
const PROJECT = 24; // letters of its name in the sentence
const FOOT = 3; // lines

// Whose it is: the chat that asks, else the one that writes the code, else the one that leads.
const whoOf = (model: Model, p: Piece, asks?: Id): Chat | undefined => model.chat(asks) ?? p.chats.flatMap((id) => model.chat(id) ?? []).find((c) => c.isCoder) ?? model.chat(p.chats[0]);
const vendorOf = (model: Model, c: Chat): Provider => model.account(c.accountId).provider;
const saysWho = (model: Model, c: Chat): string => [usedAccount(c) ? model.accountOf(c).name : NAMES[vendorOf(model, c)], openAt(c)].filter(Boolean).join(', ');
// "Claude 2, in your terminal"; with chats of another maker in it, who is who.
function whoseOf(model: Model, p: Piece, who: Chat | undefined): string[] {
  if (!who) return p.account ? [p.account] : [];
  const others = p.chats.flatMap((id) => model.chat(id) ?? []).filter((c) => vendorOf(model, c) !== vendorOf(model, who));
  if (!others.length) return [saysWho(model, who)];
  const shown = others.slice(0, 3).map((c) => `${nameOf(c)}, ${saysWho(model, c)}`);
  return [`${who.isCoder ? 'Implementer' : nameOf(who)}: ${saysWho(model, who)}`, `Also here: ${[...shown, ...(others.length > 3 ? [`${others.length - 3} more`] : [])].join('; ')}`];
}

const wordOn = ({ verdict }: Piece): string => verdict?.words ?? ''; // on its task: ready, or what holds it back
const toTask = (p: Piece): boolean => !!p.taskId && !!(p.verdict ?? p.ready);

// When he gave it. One that no word of his began: when its first chat came. What a chat says moves nothing.
function beganAt(model: Model, p: Piece): number {
  const chats = p.chats.flatMap((id) => model.chat(id) ?? []);
  const his = chats.flatMap((c) => (c.words?.userAt ? [Date.parse(c.words.userAt)] : []));
  return his.length ? Math.max(...his) : Math.min(...chats.map((c) => Date.parse(c.createdAt)));
}

// model: as it is now. before: the same as it was when the app was last connected. projects: in the order of the tabs.
export function smallOf(model: Model, before: Model, merges: Merges, opened: ReadonlySet<string>, projects: readonly Id[]): Small {
  const { now } = before;
  const counts = countOf(before);
  const { offline } = model;
  const single = before.projects.length === 1;
  const at = new Map(endedOf(before).map((x) => [x.chatId, x]));

  const row = (p: Piece, x: Pick<Row, 'key' | 'is' | 'lit' | 'word' | 'time' | 'thing'> & { asks?: Id; more: string[]; says: string[]; isNew?: boolean; marks?: Id[]; opens?: Id[] }): Row => {
    const { asks, more, says, isNew = false, marks = [], opens = [], ...rest } = x;
    const who = whoOf(before, p, asks);
    const vendor = who ? vendorOf(before, who) : p.vendor;
    return {
      ...rest, isNew, marks, opens, vendor, project: p.project.name, name: p.name,
      title: cutTo([p.project.name, p.name, ...whoseOf(before, p, who), ...more].filter(Boolean).join('\n'), LONG),
      label: [!single && p.project.name, p.name, vendor && NAMES[vendor], ...says].filter(Boolean).join(', '),
    };
  };
  const asking = (p: Piece, w: Waiting): Row => {
    // What asks in its terminal, or whether he trusts the project: nobody knows it as a permission.
    const word = w.offer ? 'Suggested' : w.card.screen || w.card.trust ? WORDS.question! : (WORDS[w.card.kind] ?? w.card.word);
    const time = offline || !w.at ? '' : ageOf(now - Date.parse(w.at));
    return row(p, {
      key: w.key, is: w.is === 'waits' ? 'asks' : w.is, word, time, asks: w.card?.id,
      thing: w.offer ? { kind: 'task', id: w.offer.taskId } : { kind: 'chat', id: w.card.id },
      more: [w.offer ? `${w.offer.by}: ${w.offer.why}` : inOneLine(w), w.where && `It waits in ${w.where}. Answer it there.`],
      says: [word.toLowerCase(), time],
    });
  };
  const working = (p: Piece): Row => {
    const held = p.is === 'limit' && before.chat(p.chatId);
    const only = held && held.limitModel; // another model has room there
    const word = held ? (only ? ofWhom(modelLimitLabel(only), limitSays(before, held)) : limitSays(before, held)) : p.is === 'silent' ? SILENT : ''; // then the row is of that chat
    const time = offline || word ? '' : ageOf(now - beganAt(before, p));
    const ready = wordOn(p); // his to do, so it goes before what one chat of it waits for
    return row(p, { key: p.key, is: word ? 'silent' : 'works', lit: p.lit, word: ready || word, time: ready ? '' : time, asks: word ? p.chatId : undefined, thing: toTask(p) ? { kind: 'task', id: p.taskId! } : (p.pair ?? { kind: 'chat', id: p.chatId }), more: word ? [p.says] : [], says: [ready.toLowerCase(), (word || 'At work').toLowerCase(), time] });
  };

  // One that ended with a question: a row of its own, wherever the piece of that chat stands.
  const asked = (p: Piece, id: Id): Row => {
    const time = offline ? '' : ageOf(now - Date.parse(at.get(id)!.at));
    return row(p, { key: `ended:${id}`, is: 'ended', word: LEFT, time, asks: id, thing: { kind: 'chat', id }, more: [at.get(id)!.text], says: [LEFT.toLowerCase(), time] });
  };

  const rows: Small['rows'] = { waits: [], done: [], work: [], seen: [] };
  const turn: number[] = [];
  const work: { p: Piece; at: number }[] = [];
  const over: { r: Row; todo: boolean; at: number }[] = [];
  const pieces = piecesOf(before, merges, opened);
  for (const p of pieces) {
    if (p.waits.length) {
      for (const w of p.waits) {
        rows.waits.push(asking(p, w));
        turn.push(w.turn);
      }
    } else if (p.is !== 'rests') work.push({ p, at: beganAt(before, p) });
    // One that never got an order, or stands behind his trust in the project, did not end.
    else if (p.out && p.out.is !== 'made') {
      const news = [p.out, ...p.inside].filter((x) => x.isNew && !x.asks); // a question to him stands among those that need him
      const shown = news[0] ?? p.out;
      if (p.out.asks && !news.length && !p.verdict) continue;
      const chat = shown.is === 'stopped' && shown.thing.kind === 'chat' ? before.chat(shown.thing.id) : undefined;
      const is = chat && staysCutOff(chat) ? 'cut' : shown.is;
      const bad = is === 'failed' ? FAILED : is === 'cut' ? WORDS.cut! : is === 'stopped' ? 'Stopped' : '';
      const left = p.verdict ? wordOn(p) : p.pair && p.out.is === 'came' ? (p.out.text.startsWith(BOTH) ? BOTH : LOOK) : '';
      const when = whenOf(shown.at, now);
      const word = left || bad;
      over.push({
        at: Date.parse(shown.at),
        todo: news.length > 0 || !!left,
        r: row(p, {
          key: p.key, is, isNew: news.length > 0, word, time: word && !single ? '' : when,
          thing: toTask(p) ? { kind: 'task', id: p.taskId! } : shown.thing,
          marks: [...new Set(news.flatMap((x) => x.marks))],
          // The side of a task shows the one result of the task, not that of each of its chats.
          opens: (toTask(p) ? [p.out] : [shown]).flatMap((x) => (x.isNew ? x.marks : [])),
          more: [p.pair ? p.out.text : `${bad || 'Finished'} ${when === 'Yesterday' ? 'yesterday' : when}`],
          says: [bad ? bad.toLowerCase() : 'finished', news.length ? 'new' : '', left.toLowerCase(), left ? '' : when],
        }),
      });
    }
  }
  rows.waits = rows.waits.map((r, i) => ({ r, at: turn[i]! })).sort((a, b) => a.at - b.at).map((x) => x.r);
  // As on Home below the others, the newest first.
  rows.waits.push(...counts.ended.flatMap(({ id }) => pieces.filter((p) => p.chats.includes(id)).slice(0, 1).map((p) => asked(p, id))));
  const place = new Map(projects.map((id, i) => [id, i]));
  const placeOf = (p: Piece) => place.get(p.project.id) ?? Infinity;
  work.sort((a, b) => placeOf(a.p) - placeOf(b.p) || a.at - b.at || a.p.key.localeCompare(b.p.key));
  rows.work = work.map((x) => working(x.p));
  over.sort((a, b) => b.at - a.at || a.r.key.localeCompare(b.r.key));
  rows.done = over.filter((x) => x.todo).map((x) => x.r);
  rows.seen = over.filter((x) => !x.todo && now - x.at < SEEN_FOR).map((x) => x.r);

  const per = new Map<string, number>();
  for (const { p } of work) per.set(p.project.name, (per.get(p.project.name) ?? 0) + 1);
  return {
    offline,
    single,
    empty: !before.projects.length && !counts.reads,
    reads: counts.reads ? STILL_READING : '',
    needs: needsHim(counts),
    asks: !offline && !onlyFailed(counts),
    rows,
    held: work.filter((x) => x.p.is === 'limit').length,
    silent: work.filter((x) => x.p.is === 'silent').length,
    by: single ? [] : [...per].map(([name, n]) => `${name.length > PROJECT ? `${cutTo(name, PROJECT).trimEnd()}…` : name} ${n}`),
    foot: offline ? [] : footOf(model),
  };
}

function footOf(model: Model): FootLine[] {
  const night = nightOn(model) ? [{ key: 'night', vendor: null, text: 'Night mode is on', title: nightHint(model) }] : [];
  const low = lowAccounts(model).map((x) => ({ key: x.id, vendor: x.vendor, text: x.short, title: x.says }));
  const room = FOOT - night.length;
  const shown = low.length > room ? low.slice(0, room - 1) : low;
  const rest = low.slice(shown.length);
  return [...shown, ...(rest.length ? [{ key: 'more', vendor: null, text: `${rest.length} more accounts are low`, title: rest.map((x) => x.title).join('\n') }] : []), ...night];
}

/* ---------- the heads ---------- */

export interface Head {
  says: string;
  more: { says: string; is: 'new' | 'failed' | '' }[];
}
export function headOf(s: Small, group: Exclude<Group, 'waits'>): Head | null {
  const rows = s.rows[group];
  const n = rows.length;
  if (!n) return null;
  if (group === 'work') {
    const { held, silent } = s;
    const goes = n - held - silent;
    const [first, ...more] = [
      goes && `${goes} ${s.offline ? (goes > 1 ? 'were at work' : 'was at work') : 'at work'}`,
      held && `${held} used up`,
      silent && `${silent} silent`,
    ].filter((x) => !!x) as [string, ...string[]];
    return { says: first, more: more.map((says) => ({ says, is: '' })) };
  }
  // What failed or was stopped did not finish.
  const of = (is: Row['is']) => rows.filter((r) => r.is === is).length;
  const [failed, stopped, cut, news] = [of('failed'), of('stopped'), of('cut'), rows.filter((r) => r.isNew).length];
  const well = n - failed - stopped - cut;
  const parts = [
    ...(well || !(failed + stopped + cut) ? [{ says: `${well} finished${group === 'seen' ? ' and seen' : ''}`, is: '' as const }] : []),
    ...(failed ? [{ says: `${failed} failed`, is: 'failed' as const }] : []),
    ...(stopped ? [{ says: `${stopped} stopped`, is: '' as const }] : []),
    ...(cut ? [{ says: `${cut} cut off`, is: '' as const }] : []),
  ];
  return { says: parts[0]!.says, more: [...parts.slice(1), ...(news ? [{ says: n === 1 ? 'new' : news === n ? 'all new' : `${news} new`, is: 'new' as const }] : [])] };
}

/* ---------- when there is little room ---------- */

export interface Sizes {
  room: number; // for all of it
  top: number; // over the rows of who waits: the head with what stands around it
  heads: number; // the other heads, with the room around each
  waits: number[]; // how high each row is
  done: number[];
  work: number[];
  by: number; // the sentence in place of those at work
  more: number; // a line such as "5 more"
}
export interface Folded {
  waits: number; // rows of who waits that stand in sight whole; the others are reached by scrolling
  done: number;
  work: 'rows' | 'by' | 'head';
}

const sum = (list: readonly number[]) => list.reduce((n, x) => n + x, 0);
// A line that stands for one row saves no room.
export const cutAt = (n: number, most: number): number => (n > most + 1 ? most : n);
const MOST = 8;

// Who works gets shorter first, then what is finished, then of who works only the number stays. Who waits never folds.
export function foldTo(s: Sizes): Folded {
  const few = s.work.length < 3;
  const works = { rows: sum(s.work), by: few ? sum(s.work) : s.by, head: 0 };
  const all = s.done.length;
  const levels: Omit<Folded, 'waits'>[] = [
    { work: 'rows', done: all },
    { work: 'by', done: all },
    ...Array.from({ length: MOST + 1 }, (_, i) => ({ work: 'by' as const, done: cutAt(all, MOST - i) })),
    { work: 'head', done: 0 },
  ];
  const waits = sum(s.waits);
  const high = (l: (typeof levels)[number]) => s.top + s.heads + waits + works[l.work] + sum(s.done.slice(0, l.done)) + (l.done && l.done < all ? s.more : 0);
  const level = levels.find((l) => high(l) <= s.room) ?? levels.at(-1)!;
  const found = { ...level, ...(few && level.work === 'by' ? { work: 'rows' as const } : {}) };
  const left = s.room - s.top - s.heads;
  if (waits <= left) return { ...found, waits: s.waits.length };
  let [n, y] = [0, 0];
  while (n < s.waits.length && y + s.waits[n]! <= left - s.more) y += s.waits[n++]!;
  return { ...found, waits: Math.max(1, n) };
}

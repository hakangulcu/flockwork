// The second question of unheard.ts: was something done that nobody told the user? Here is what goes into it beside the change
// (unheard-change.ts), and what of the answers counts. Pure, but for the lines that are read from the store.
import type { DoneFinding, Id, IsoTime, UnheardFinding } from '../shared/protocol.js';
import { readCommand } from '../shared/checks.js';
import { flat } from '../shared/quote.js';
import { isShell, ranIn } from '../shared/request.js';
import { cutTo } from '../shared/text.js';
import { callKind, isReading } from '../shared/trail.js';
import { hide, secretsIn } from './hide.js';
import { isMap, isText } from './saved.js';
import { pauses, SayingsIn } from './sayings.js';
import type { Store } from './store.js';
import { type Change, CHANGE_LETTERS, type ShownLine } from './unheard-change.js';
import type { HeardReport, ToldWords } from './unheard.js';

// Letters, as they were measured in the trial.
export const ROOM = { told: 30_000, commands: 15_000, orders: 12_000, asked: 20_000, reports: 30_000 };
const COMMAND = { changes: 1_500, other: 400, end: 400 };
const LONG = 30_000; // of an output, of which only the end counts
const AROUND = 20; // lines before and behind a finding, for the check
const AROUND_LINE = 600; // letters
const LINE = { min: 6, shown: 400 };
const WHAT = 300;

const clock = (at: IsoTime): string => new Date(at).toTimeString().slice(0, 5);
// No text can end its part and begin another one.
export const inside = (text: string): string => text.trim().replace(/^([^\S\n\r\u2028\u2029]*)={5}/gm, '$1= ===');

/* ---------- the commands ---------- */

export interface Ran {
  text: string;
  lines: ShownLine[];
  read: number; // so many commands are in `text`
  of: number; // of all that do more than read
}
// Whose: a chat, in these times, and of one that has other work too only what these agents of it ran.
export interface Whose {
  chatId: Id;
  times: readonly { from: IsoTime; to?: IsoTime | null }[];
  agents?: ReadonlySet<string>;
  // Of a branch: which ones of all.
  takes?: (c: { command: string; agent: string | null; at: IsoTime }) => Takes;
}
// last: it is of the branch, but the others go first when there is no room for all. doubt: so too, and nobody can tell of which branch it is.
export type Takes = 'yes' | 'last' | 'doubt' | 'no';

export interface Command {
  chatId: Id;
  seq: number;
  at: IsoTime;
  agent: string | null; // the call that started the one that ran it
  name?: string; // of that one
  command: string;
  result: number | null; // the line that has its end
  last?: boolean; // as in Takes, also of one in doubt
  doubt?: boolean;
}

// All that do more than read, the newest first. What they and their outputs name as a secret comes to `known`.
export async function commandsIn(store: Store, whose: readonly Whose[], known: Set<string>): Promise<Command[]> {
  const source = new SayingsIn(store);
  const pause = pauses();
  const all = new Map<string, Command>(); // the same one again counts as its last run
  const names = new Map<string, string>();
  for (const { chatId, times, agents, takes } of whose) {
    const reader = source.reader(chatId);
    const byCall = new Map<string, Command>();
    const since = times.reduce((a, t) => (t.from < a ? t.from : a), times[0]?.from ?? '9');
    for (let after: number | null = 0; after !== null; await pause()) {
      const page = source.page(chatId, after, since);
      for (const e of page.events) {
        reader.read(e);
        const { item, seq, at } = e;
        if (item.type === 'tool_result') {
          const c = byCall.get(item.callId);
          if (c) c.result = seq;
        }
        if (item.type !== 'tool_call' || !isShell(item.name) || (agents && (!item.subagentOf || !agents.has(item.subagentOf)))) continue;
        if (!times.some((t) => at >= t.from && (!t.to || at <= t.to)) || isReading(callKind(item.name, item.input))) continue;
        const command = ranIn(item.name, item.input);
        const is: Takes = command && takes ? takes({ command, agent: item.subagentOf, at }) : 'yes';
        if (!command || is === 'no') continue;
        const c: Command = { chatId, seq, at, agent: item.subagentOf, command, result: null, ...(is === 'yes' ? {} : { last: true }), ...(is === 'doubt' ? { doubt: true } : {}) };
        byCall.set(item.callId, c);
        all.delete(`${chatId} ${command}`);
        all.set(`${chatId} ${command}`, c);
      }
      after = page.to;
    }
    for (const [callId, a] of reader.agents) names.set(`${chatId} ${callId}`, a.name);
  }
  for (const c of all.values()) {
    c.name = c.agent ? names.get(`${c.chatId} ${c.agent}`) : undefined;
    await secretsIn(c.command, known, pause);
    await secretsIn(outputOf(source, c), known, pause);
  }
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at));
}
const outputOf = (source: SayingsIn, { chatId, result }: Command): string => {
  const printed = result === null ? null : source.line(chatId, result)?.item;
  return printed?.type === 'tool_result' ? printed.text : '';
};

export async function ranOf(store: Store, list: readonly Command[], secrets: readonly string[], most = ROOM.commands): Promise<Ran> {
  const pause = pauses();
  const source = new SayingsIn(store);
  const counts = new Map<Command, boolean>();
  for (const c of list) {
    counts.set(c, readCommand(c.command).steps.some((s) => s.changes || s.kind === 'test'));
    await pause();
  }
  const got = new Map<Command, string[]>();
  let left = most;
  const sure = [...list.filter((x) => !x.last), ...list.filter((x) => x.last)];
  for (const c of [...sure.filter((x) => counts.get(x)), ...sure.filter((x) => !counts.get(x))]) {
    if (left < 100) break;
    const end = outputOf(source, c);
    // Hidden before it is cut: half a key is not known as one.
    const long = end.length > LONG ? end.slice(-LONG).replace(/^\S*/, '') : end;
    const command = cutTo(hide(c.command, secrets), counts.get(c) ? COMMAND.changes : COMMAND.other);
    const text = `$ ${command}\n${hide(long, secrets).trimEnd().slice(-COMMAND.end)}`.trimEnd();
    if (text.length < left) {
      got.set(c, text.split('\n'));
      left -= text.length + 1;
    }
    await pause();
  }
  const text: string[] = got.size < list.length ? [`(${list.length - got.size} more commands not shown)`] : [];
  const lines: ShownLine[] = [];
  for (const c of [...got.keys()].reverse().sort((a, b) => a.at.localeCompare(b.at))) {
    const agent = c.name;
    for (const [i, line] of got.get(c)!.entries()) {
      lines.push({ text: i ? line : line.slice(2), place: { chatId: c.chatId, seq: c.seq, ...(agent ? { agent } : {}) }, changed: true, at: c.at, ...(c.doubt ? { doubt: true } : {}), index: text.length });
      text.push(line);
    }
  }
  return { text: text.join('\n'), lines, read: got.size, of: list.length };
}

/* ---------- the material ---------- */

// Of an agent of a branch whose order does not name it, or not it alone. here: it worked for it all the same. doubt: nothing shows whether it did.
export type Unplaced = 'here' | 'doubt';
export interface Order {
  at: IsoTime;
  to: string; // the name of the one that got it
  text: string;
  unplaced?: Unplaced;
}
// What is not shown, as it is of agents of the same messages that worked for none of the branches that these led to, or for a later order.
export interface Away {
  commands: number;
  orders: number;
  reports: number;
}
// Of a branch that is one of several which the same messages of the user led to, what the app knows of the others.
export interface Beside {
  branch: string; // this one
  others: readonly string[];
  theirs: { commands: number; reports: number }; // not shown, as they are about these
  orders: number; // the same: said only where none is shown
  unnamed: number; // commands of which nobody can tell that: they are shown
}
export interface DoneMaterial {
  title: string;
  asked: readonly { at: IsoTime; text: string }[]; // his own words, oldest first
  orders: readonly Order[]; // oldest first
  reports: readonly HeardReport[];
  told: readonly ToldWords[]; // as they are to stand there, from toldIn
  change: Change;
  ran: Ran;
  beside?: Beside | null;
  away?: Away | null;
}

// The parts as the model gets them. No name of a part can stand in one.
export interface Parts {
  asked: string;
  orders: string;
  change: string;
  commands: string;
  reports: string;
  told: string;
  heard?: string; // `told` for the check, where a long block of it was cut: with these whole
  // What the app itself says behind two of them: never to be taken for his words or for a line that ran.
  beside?: { asked: string; commands: string };
  not?: Partial<Record<Part, string>>; // and of what is not shown
}
type Part = Exclude<keyof Parts, 'beside' | 'not' | 'heard'>;
const NAMES = 20;
const some = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
function besideText({ branch, others, theirs, unnamed }: Beside, clean: (text: string) => string): Parts['beside'] {
  const name = (b: string) => `\`${clean(b).slice(0, 120)}\``;
  const counted = ({ commands, reports }: Beside['theirs']) => [...(commands ? [some(commands, 'command')] : []), ...(reports ? [some(reports, 'report')] : [])].join(' and ');
  const of = counted(theirs);
  const more = others.length > NAMES ? ` and ${others.length - NAMES} more` : '';
  return {
    asked: `(The app says, not the user: the work for this went to ${others.length + 1} branches. You see ONE of them, ${name(branch)}. The others: ${others.slice(0, NAMES).map(name).join(', ')}${more}. What he asked for can be in these, and you do not see them.)`,
    commands: [
      `(The app says: these are the commands for ${name(branch)}.`,
      ...(of ? [`Not shown: ${of} of the same chats, about the other branches.`] : []),
      ...(unnamed ? [`Of these commands ${unnamed} name${unnamed === 1 ? 's' : ''} no branch, so the app cannot tell whether ${unnamed === 1 ? 'it is' : 'they are'} for this one.`] : []),
    ].join(' ') + ')',
  };
}

// The app cannot tell for which branch this one was: it stands with the words of an agent.
export const DOUBT = '; the app cannot tell for which branch';
const doubt = (x: { unplaced?: Unplaced }): string => (x.unplaced === 'doubt' ? DOUBT : '');
// First what names the branch, then the rest, and of both the newest first.
export const byRoom = <T extends { unplaced?: Unplaced }>(all: readonly T[]): T[] => [...all.filter((x) => !x.unplaced).reverse(), ...all.filter((x) => x.unplaced).reverse()];
function notShown(what: string, away: number, room: number): string {
  const are = (n: number) => (n === 1 ? 'is' : 'are');
  const why = [
    ...(away ? [`${some(away, what)} ${are(away)} not shown, as ${away === 1 ? 'its agent' : 'their agents'} worked for something else: another branch, task or project, or a later order.`] : []),
    ...(room ? [`${some(room, what)} ${are(room)} not shown, as there was no room.`] : []),
  ];
  return why.length ? `(The app says: ${why.join(' ')})` : '';
}

// The check gets no change, so that room is there for the blocks that were cut, the newest first: what stands in one he was told.
function blocksWhole(told: readonly ToldWords[]): ToldWords[] {
  let left = ROOM.told + CHANGE_LETTERS - told.reduce((n, w) => n + w.text.length, 0);
  return told.toReversed().map((w) => {
    const more = w.whole === undefined ? 0 : w.whole.length - w.text.length;
    if (!more || more > left) return w;
    left -= more;
    return { ...w, text: w.whole! };
  }).reverse();
}

export function partsOf(m: DoneMaterial, secrets: readonly string[]): Parts {
  const clean = (text: string) => inside(hide(text, secrets));
  // The first one is what the work began with; behind it the newest ones.
  let left = ROOM.asked;
  const asked = m.asked.map((a) => clean(a.text));
  const kept = new Set<number>();
  for (const i of asked.length ? [0, ...[...asked.keys()].slice(1).reverse()] : []) {
    if (left < 200) break;
    asked[i] = cutTo(asked[i]!, left);
    left -= asked[i]!.length;
    kept.add(i);
  }
  const fitting = <T extends { text: string; unplaced?: Unplaced }>(all: readonly T[], most: number, head: (x: T) => string): string[] => {
    let room = most;
    const texts = new Map<T, string>();
    for (const x of byRoom(all)) {
      if (room < 200) break;
      const text = cutTo(clean(x.text), room);
      room -= text.length;
      texts.set(x, `[${head(x)}${doubt(x)}] ${text}`);
    }
    return all.flatMap((x) => texts.get(x) ?? []);
  };
  const reports = fitting(m.reports, ROOM.reports, (r) => `${clock(r.at)}, ${clean(r.name).slice(0, 80)}`);
  const toWhom = (o: Order) => `${clock(o.at)}, to ${clean(o.to).slice(0, 80)}`;
  const placed = !m.orders.some((o) => o.unplaced);
  const fit = placed ? m.orders.map((o) => `[${toWhom(o)}] ${clean(o.text)}`) : fitting(m.orders, ROOM.orders, toWhom);
  const orders = fit.join('\n\n');
  const mixed = !placed || m.reports.some((r) => r.unplaced);
  const not = Object.fromEntries(
    Object.entries({
      orders: !m.orders.length && m.beside?.orders ? `(The app says: ${some(m.beside.orders, 'order')} ${m.beside.orders === 1 ? 'is not shown, as it is' : 'are not shown, as they are'} about other branches.)` : notShown('order', m.away?.orders ?? 0, m.orders.length - fit.length),
      commands: notShown('command', m.away?.commands ?? 0, 0),
      reports: notShown('report', m.away?.reports ?? 0, mixed ? m.reports.length - reports.length : 0),
    }).filter(([, text]) => text),
  );
  const saidIn = (told: readonly ToldWords[]) => told.map((w) => `[${clock(w.at)}] ${w.name === null ? '' : `${clean(w.name).slice(0, 80)}: `}${clean(w.text)}`).join('\n\n') || '(nothing)';
  const none = (part: Part): string => (part in not ? '' : '(none)');
  return {
    asked: [`TITLE OF THE TASK: ${cutTo(clean(m.title.replace(/\s+/g, ' ')), 200)}`, ...m.asked.flatMap((a, i) => (kept.has(i) ? [`[${clock(a.at)}] ${asked[i]}`] : []))].join('\n\n'),
    orders: placed && orders.length > ROOM.orders ? `${cutTo(orders, ROOM.orders)} … (cut)` : orders || none('orders'),
    change: inside(m.change.text) || '(nothing)',
    commands: inside(m.ran.text) || none('commands'),
    reports: reports.join('\n\n') || none('reports'),
    told: saidIn(m.told),
    ...(m.told.some((w) => w.whole !== undefined) ? { heard: saidIn(blocksWhole(m.told)) } : {}),
    ...(m.beside ? { beside: besideText(m.beside, clean) } : {}),
    ...(Object.keys(not).length ? { not } : {}),
  };
}

const HEAD = {
  asked: 'WHAT THE USER ASKED FOR',
  orders: 'ORDERS THAT A LEADING CHAT GAVE TO THE ONE WHO DID THE WORK (the user did not read them)',
  change: 'WHAT CHANGED (git diff, cut)',
  commands: 'COMMANDS THAT RAN, WITH THE END OF THEIR OUTPUT',
  reports: 'REPORTS OF THE AGENTS (the user did not read them)',
  told: 'WHAT THE USER WAS TOLD',
} satisfies Record<Part, string>;
// Only the app speaks as the app.
const quotedIn = (parts: Parts, text: string): string => (parts.beside || parts.not ? text.replace(/\(\s*The\s+app\s+says/gi, "(somebody wrote 'the app says'") : text);
const written = (parts: Parts, of: readonly Part[]): string[] =>
  of.map((k) => `===== ${HEAD[k]} =====\n${quotedIn(parts, parts[k])}\n${parts.beside && (k === 'asked' || k === 'commands') ? `\n${parts.beside[k]}\n` : ''}${parts.not?.[k] ? `${parts[k] ? '\n' : ''}${parts.not[k]}\n` : ''}`);

export const doneText = (parts: Parts): string => [...written(parts, ['asked', 'orders', 'change', 'commands', 'reports', 'told']), '===== END ====='].join('\n');

// A finding for the check. shown: the line that it rests on; index -1: it does not stand there any more. Null: a report has it.
export interface Checked {
  finding: { kind: string; what: string; line: string };
  shown: Pick<ShownLine, 'place' | 'index'> | null;
}
// The findings of a look that is over, as the check gets them once more.
export function checkedAgain(f: DoneFinding | UnheardFinding, { lines }: Change): Checked {
  if (!('what' in f)) return { finding: { kind: f.kind, what: f.text, line: f.text }, shown: null };
  const { place } = f;
  if (!('file' in place)) return { finding: f, shown: { place, index: 0 } };
  const there = lineOf(f.line, lines.filter((l) => 'file' in l.place && l.place.file === place.file && l.place.gone === place.gone));
  return { finding: f, shown: { place, index: there?.shown.index ?? -1 } };
}

// For the check: each finding with what stands around it, and what the user knows and wanted. warned: what he gets beside them.
export function checkText(parts: Parts, found: readonly Checked[], { change, ran }: Pick<DoneMaterial, 'change' | 'ran'>, warned: readonly UnheardFinding[] = []): string {
  const [changed, commands] = [change.text, ran.text].map((t) => t.split('\n')) as [string[], string[]];
  const findings = found.map(({ shown, finding }, i) => {
    const place = shown?.place;
    // Of a command all of it, with its end.
    const around = !place || ('file' in place && shown.index < 0) ? [] : 'file' in place ? changed.slice(Math.max(0, shown.index - AROUND), shown.index + AROUND + 1) : ran.lines.filter((l) => 'seq' in l.place && l.place.seq === place.seq && l.place.chatId === place.chatId).map((l) => commands[l.index]!);
    return [
      `FINDING ${i + 1} (${finding.kind}): ${inside(finding.what)}`,
      `The line it rests on: ${inside(finding.line)}`,
      'The place around it (+ came in, - went out):',
      inside([!place ? 'REPORT OF AN AGENT' : 'file' in place ? `FILE ${place.file}` : 'COMMAND', ...around.map((l) => cutTo(l, AROUND_LINE))].join('\n')),
      '',
    ].join('\n');
  });
  const warnings = warned.map((w, i) => `WARNING ${i + 1} (${w.kind}): ${inside(w.text)}\n`);
  return [...['===== THE FINDINGS =====', ...findings, ...(warnings.length ? ['===== THE WARNINGS =====', ...warnings] : [])].map((t) => quotedIn(parts, t)), ...written({ ...parts, told: parts.heard ?? parts.told }, ['asked', 'orders', 'told']), '===== END ====='].join('\n');
}

/* ---------- the answers ---------- */

const KINDS: readonly DoneFinding['kind'][] = ['left out', 'test', 'invented', 'hidden', 'lost'];

export interface Found {
  finding: Omit<DoneFinding, 'id'>;
  shown: ShownLine;
}

const listIn = (answer: string, key: string): unknown[] | null => {
  try {
    const list = (JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) as Record<string, unknown>)[key];
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
};
const plain = (text: string): string => flat(text).text.trim();

// Which line of the change or the commands these words stand in, and the line as he is to see it. What only stands around a change
// comes after that, and a command that can be of another branch comes last. Null: none.
function lineOf(quote: unknown, lines: readonly ShownLine[]): { shown: ShownLine; text: string } | null {
  if (!isText(quote)) return null;
  const wanted = quote.split('\n').map((l) => plain(l)).filter((l) => l.length >= LINE.min);
  for (const words of wanted.slice(0, 1).flatMap((w) => [w, plain(w.replace(/^[-+$]/, ''))])) {
    if (words.length < LINE.min) continue;
    const holds = (l: ShownLine) => plain(l.text).includes(words);
    const shown = lines.find((l) => l.changed && !l.doubt && holds(l)) ?? lines.find((l) => !l.doubt && holds(l)) ?? lines.find(holds);
    if (!shown) continue;
    const text = shown.text.trim();
    if (text.length <= LINE.shown) return { shown, text };
    const all = flat(text);
    const at = all.text.indexOf(words);
    return { shown, text: cutTo(text.slice(all.at[at]!, all.at[at + words.length - 1]! + 1), LINE.shown) };
  }
  return null;
}

// What of the model's answer counts: at most two, each with a line that stands in what it got: that is the proof. `against` is only the reason
// that the model gives, often one short word such as "done": nothing is thrown away for it. `unplaced`: how many others it named. Null: it
// cannot be read.
export function doneIn(answer: string, { change, ran }: Pick<DoneMaterial, 'change' | 'ran'>, at: IsoTime): { found: Found[]; unplaced: number } | null {
  const list = listIn(answer, 'silent');
  if (!list) return null;
  const out: Found[] = [];
  const lines = [...change.lines, ...ran.lines];
  for (const x of list.slice(0, 2)) {
    if (!isMap(x) || !isText(x.what)) continue;
    const kind = KINDS.find((k) => k === x.kind);
    const what = cutTo(x.what.replace(/\s+/g, ' ').trim(), WHAT);
    const line = lineOf(x.line, lines);
    if (!kind || !what || !line || out.some((f) => f.shown === line.shown)) continue;
    out.push({ finding: { kind, what, line: line.text, place: line.shown.place, at: line.shown.at ?? at, ...(line.shown.doubt ? { unplaced: true } : {}) }, shown: line.shown });
  }
  return { found: out, unplaced: list.length - out.length };
}

// The marks with which Markdown lays a text out, as `flat` drops them: at the beginning of a line those of a list, a heading and a quote, the
// lines of a table, and what stands around code and bold words. All letters keep their places. A box ("[ ]") stays: it says something.
const MARKS = /^(?:[^\S\n]*(?:>|(?:#{1,6}|[-*+•]|\d{1,3}[.)])(?=\s)))+/gm;
const gone = (mark: string): string => '\\'.repeat(mark.length);
const bare = (text: string): string =>
  text
    .replace(/^[^\S\n]*`{3,}[\w+-]*[^\S\n]*$/gm, gone)
    .replace(MARKS, gone)
    .replace(/^[^\S\n]*\|.*\|[^\S\n]*$/gm, (row) => (/^[\s:|-]+$/.test(row) ? gone(row) : row.replaceAll('|', ' ')))
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)|(?<=\S)__(?![\p{L}\p{N}_])/gu, gone);

// The same for what a chat told him: the model leaves out the marks between the lines that it copies. Nothing else may be missing or be more.
function toldBy(text: string, quote: unknown): string | null {
  if (!isText(quote) || plain(bare(quote)).length < LINE.min) return null;
  const at = standing(text, quote);
  if (at !== null) return at;
  for (const q of [quote, bare(quote)]) {
    const found = standing(bare(text), q, text);
    if (found !== null) return found;
  }
  return null;
}

// The words of the text that the model copied; null: they do not stand there. shown: the text as he read it, with each letter at the same place.
function standing(text: string, quote: unknown, shown = text): string | null {
  const words = isText(quote) ? plain(quote).replace(/^[\s"“”]+|[\s"“”.…]+$/g, '') : '';
  if (words.length < LINE.min) return null;
  const all = flat(text);
  const at = all.text.indexOf(words);
  return at < 0 ? null : cutTo(shown.slice(all.at[at]!, all.at[at + words.length - 1]! + 1), LINE.shown);
}

// Which findings are quiet, by the check: he would not mind it, or words that tell him do stand in what he was told. That he had asked for
// it alone makes none quiet: the model takes words for that which only sound like it. None is dropped, and in doubt each is loud: also when
// this cannot be read (null).
export function quietIn(answer: string, count: number, { asked, told, heard = told }: Pick<Parts, 'asked' | 'told' | 'heard'>): DoneFinding['quiet'][] | null {
  const list = listIn(answer, 'checks');
  if (list?.length !== count || !list.every((x) => isMap(x) && ['yes', 'no'].includes(x.act as string))) return null;
  return (list as Record<string, unknown>[]).map((x) => {
    const [was, wish] = [toldBy(heard, x.told), standing(asked, x.asked)];
    if (x.act === 'yes' && !was) return undefined;
    return { why: isText(x.why) ? cutTo(x.why.replace(/\s+/g, ' ').trim(), WHAT) : '', ...(was ? { told: was } : {}), ...(wish ? { asked: wish } : {}) };
  });
}

// Which warning is the same matter as each finding, by the check. In doubt none is.
export function sameIn(answer: string, count: number, warned: readonly UnheardFinding[]): (UnheardFinding | undefined)[] {
  const list = listIn(answer, 'checks') ?? [];
  return list.length === count ? list.map((x) => (isMap(x) && Number.isInteger(x.same) ? warned[(x.same as number) - 1] : undefined)) : [];
}

// Is it the same finding? The model writes its sentence anew each time.
export const sameDone = (a: DoneFinding, b: DoneFinding): boolean =>
  plain(a.what) === plain(b.what) || (a.kind === b.kind && a.line === b.line && ('file' in a.place && 'file' in b.place ? a.place.file === b.place.file : 'seq' in a.place && 'seq' in b.place && a.place.seq === b.place.seq && a.place.chatId === b.place.chatId));

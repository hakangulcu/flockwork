// What the card of a chat says, and the heights it can have: with the names of its agents, with their number only, or
// without them. The layout takes the fullest that has room; a card draws what fits in the height it got. Pure.
// The numbers here and the lines of .chat in map.css go together.
import type { Chat, Id } from '../../shared/protocol';
import { agentsAtWork } from '../../shared/describe';
import { literal, textIsAll } from '../literal';
import { Model, asksThere, foundPlace, inputText, isWorking, shortPath, span, stepText, wantsTo, writePreview, type Pending } from '../model';
import { countsOf } from '../taskFold';
import { CARD_W } from './layout';
import { restsSince, saysOf, wantOf, type Want } from './scene';
import { MANY_AGENTS } from './tray';
import { linesIn, widthOf } from './words';

const INNER = CARD_W - 2 * 12;
const BAND = 26;
const LINE = 18; // of a text under the name
const SIGN = 20; // before the name
const TAG = 'writes code';
const NAMED = 3; // so many agents have their names on the card
const CODE = 3; // lines of a request; a longer one opens over the map

export interface Words {
  name: 1 | 2; // lines
  tag: 'beside' | 'below' | null; // where it says that it writes the code
  text: string;
  lines: 1 | 2;
  time: string;
  want: Want | null;
}

const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);

// drawn: its agents show, on the card or in a tree of their own; open: in that tree, and the card says how many work.
export function wordsOf(model: Model, c: Chat, drawn: boolean, open = false): Words {
  const want = wantOf(model, c);
  const p = model.infoOf(c).open[0];
  const rests = restsSince(model, c);
  const since = c.step ? model.now - Date.parse(c.step.since) : 0;
  let text = saysOf(model, c, drawn);
  let time = rests !== null && model.now - rests >= 60_000 ? `${span(model.now - rests)} ago` : '';
  if (p && want === 'permission') text = `Wants to ${pathOf(p) ? `change ${pathOf(p)!.split('/').at(-1)}` : wantsTo(p.tool)}`;
  else if (asksThere(c)) [text, time] = [`Waits for your answer in ${foundPlace(c, 'its')}`, since >= 60_000 ? span(since) : ''];
  else if (isWorking(c) && since >= 60_000 && model.infoOf(c).doing === model.longStep(c)) {
    // The step whole, and its time apart.
    if (drawn || !countsOf(c.agents ?? []).working) text = upper(stepText(c)!);
    time = span(since);
  }
  const { working } = countsOf(c.agents ?? []);
  const at = agentsAtWork(working);
  if (open && working && !want && !text.toLowerCase().startsWith(at)) text = isWorking(c) && c.state === 'working' ? `${at} · ${text}` : at;
  const wide = widthOf(c.name, 'name');
  const beside = c.isCoder && wide + widthOf(TAG, 'text') + 8 <= INNER - SIGN;
  const busy = isWorking(c) || c.state === 'waiting_for_chat'; // what it says changes all the time: always two lines
  return {
    name: linesIn(c.name, 'name', INNER - SIGN) > 1 ? 2 : 1,
    tag: beside ? 'beside' : c.isCoder ? 'below' : null,
    text,
    lines: busy || widthOf(text, 'text') + (time ? widthOf(time, 'text') + 12 : 0) > INNER ? 2 : 1,
    time,
    want,
  };
}

const pathOf = (p: Pending): string | null => (textIsAll(p.tool) ? null : (writePreview(p.tool, p.input)?.path ?? (/^\S*\/\S*$/.test(inputText(p.input)) ? inputText(p.input) : null)));

// What a request is about, as its card shows it: nothing in it hides or stands elsewhere than where it runs.
export function requestOf(p: Pending): { path: boolean; text: string } {
  const path = pathOf(p);
  return { path: !!path, text: literal(path ? shortPath(path) : inputText(p.input)) };
}
const codeLines = (p: Pending) => (requestOf(p).path ? 1 : Math.min(CODE, linesIn(requestOf(p).text, 'code', INNER - 16)));

export interface Form {
  h: number;
  lines: 1 | 2; // of what it says
  agents: 'names' | 'count' | null;
}

// open: its agents stand in a tree of their own.
export function formsOf(model: Model, c: Chat, open: boolean): Form[] {
  const w = wordsOf(model, c, open, open);
  const beside = !open && c.agents?.length ? wordsOf(model, c, true) : w; // with its agents on it, it says something else
  const p = w.want === 'permission' ? model.infoOf(c).open[0] : undefined;
  const base = BAND + 8 + 20 * w.name + (w.tag === 'below' ? LINE : 0) + 2 + (w.want ? 8 + 24 : 0) + (p ? 8 + 8 + LINE * codeLines(p) : 0) + 10;
  const n = open ? 0 : (c.agents?.length ?? 0);
  const forms: Form[] = [];
  const add = (lines: 1 | 2, agents: Form['agents']) => {
    const h = base + LINE * lines + (agents === 'names' ? 15 + 22 * n : agents ? 15 + 29 + (n < MANY_AGENTS ? 0 : LINE) : 0);
    if (!forms.length || h < forms.at(-1)!.h) forms.push({ h, lines, agents });
  };
  if (n && n <= NAMED) add(beside.lines, 'names');
  if (n > 1) add(beside.lines, 'count');
  add(w.lines, null);
  add(1, null);
  return forms;
}
export const formIn = (forms: readonly Form[], h: number): Form => forms.find((f) => f.h <= h) ?? forms.at(-1)!;

export const isOpen = (c: Chat, unfolded: Readonly<Record<Id, readonly Id[]>>): boolean => !!c.agents?.length && !!unfolded[c.id]?.includes('');

// How many buttons, of these widths and in this order, stand side by side in `room`: all, or as many as leave place for "…".
// The first one always does, cut if it must.
const DOTS_W = 28;
export function fitsIn(widths: readonly number[], room: number): number {
  let n = widths.length;
  const takes = () => widths.slice(0, n).reduce((sum, w) => sum + w + 8, n < widths.length ? DOTS_W : -8);
  while (n > 1 && takes() > room) n--;
  return n;
}

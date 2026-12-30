// What Cmd+K finds by its name: chats, their agents, tasks, projects, and what the app can do. What was said in the chats comes
// from the engine and stands under it (Find.tsx). Nothing here answers a request: a chat that waits is only opened. Pure.
import type { Chat, ChatAgent, Id, IsoTime } from '../../../shared/protocol';
import { chatSays, nameOf } from '../../../shared/says';
import { needsUser } from '../../counts';
import { listWords } from '../../listWords';
import { clock, isWorking, resetTime, type Model } from '../../model';
import { buildPaletteItems, type PaletteAction, type PaletteContext } from '../../palette';
import { isSilent, lastSign, standsOf } from '../../side/around';
import type { Thing } from '../../side/thing';
import type { Vendor } from '../parts';

export type Kind = 'chat' | 'agent' | 'task' | 'project' | 'do';
export type GroupIs = 'waits' | 'work' | 'lately' | Kind;
export const TITLES: Record<GroupIs, string> = { waits: 'Waits for you', work: 'At work', lately: 'Recent', chat: 'Chats', agent: 'Agents', task: 'Branches', project: 'Projects', do: 'Actions' };

export interface Found {
  id: string;
  kind: Kind;
  name: string;
  where: string; // its task and its project; of what the app does, what that is for
  vendor: Vendor;
  is: 'waits' | 'failed' | 'silent' | 'works' | 'over' | null; // silent, of a chat: also used up. Both are white
  needs?: boolean; // of a chat: it waits for him, or does not go on without him
  at: IsoTime | null; // its last sign
  weight: number; // of two that fit as well, the lighter one comes first
  says(): string; // the line under its name, made only when it shows
  thing?: Thing; // opens at the right, or lit on its map
  action?: PaletteAction;
  left?: Id; // a closed chat that is off the map: only what happened in it can be shown
  keys?: string;
  typed?: true; // PaletteItem
  own: string; // folded: its name
  rest: string; // folded: all else it goes by
}

/* ---------- letters ---------- */

// As he types it without looking: no accents, no capitals, no dots of the Turkish i. "Şema", "ŞEMA" and "sema" are one word.
export const fold = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ı/g, 'i');
export const wordsIn = (typed: string): string[] => fold(typed).split(/\s+/).filter(Boolean);
const LETTER = /[\p{L}\p{N}]/u;
// The place of a word that begins there, else -1.
function startOf(text: string, word: string): number {
  for (let k = text.indexOf(word); k >= 0; k = text.indexOf(word, k + 1)) if (!k || !LETTER.test(text[k - 1]!)) return k;
  return -1;
}
const starts = (text: string, word: string): boolean => startOf(text, word) >= 0;

// Where the words stand in a text, for the eye: at the start of a word if there is one.
export function marksOf(text: string, words: readonly string[]): [from: number, to: number][] {
  let folded = '';
  const at: number[] = []; // of each folded letter: where it stands in the text
  let i = 0;
  for (const ch of text) {
    const f = fold(ch);
    for (let k = 0; k < f.length; k++) at.push(i);
    folded += f;
    i += ch.length;
  }
  at.push(text.length);
  const marks = words.flatMap((w): [number, number][] => {
    const begins = startOf(folded, w);
    const from = begins < 0 ? folded.indexOf(w) : begins;
    return from < 0 ? [] : [[at[from]!, at[from + w.length]!]];
  });
  marks.sort((a, b) => a[0] - b[0]);
  return marks.filter(([from], n) => n === 0 || from >= marks[n - 1]![1]);
}

/* ---------- all there is ---------- */

const DAY = 86_400_000;
const signAt = (c: Chat): IsoTime => [c.lastTurnAt, c.step?.since, c.words?.said?.at].reduce<string>((a, b) => (b && b > a ? b : a), c.createdAt);
const age = (at: string, now: number): number => Math.min(0.9, Math.max(0, now - Date.parse(at)) / (30 * DAY));

export function allOf(ctx: PaletteContext): Found[] {
  const { model } = ctx;
  const all: Found[] = [];
  const around = { now: model.now, clock, account: (id: Id) => model.account(id).name, until: (at: IsoTime) => resetTime(at, model.now).replace(/^at /, '') };
  const chat = (c: Chat, left = false) => {
    const a = model.accountOf(c);
    const name = nameOf(c);
    const [project, task] = [model.project(c.projectId)?.name ?? '', model.task(c.taskId)?.name ?? ''];
    const needs = !left && model.live(c) && needsUser(model, c); // also of one that the Claude app has closed
    const live = needs || (!left && !c.closedAt && model.live(c));
    const { sign, still } = listWords(model, c);
    const is: Found['is'] = !live ? 'over' : sign === 'waiting' || sign === 'ended' ? 'waits' : sign === 'crashed' ? 'failed' : still ? 'silent' : !model.offline && isWorking(c) ? 'works' : null;
    const at = signAt(c);
    const vendor: Vendor = 'provider' in a ? a.provider : null;
    all.push({
      id: `chat ${c.id}`, kind: 'chat', name, where: [task, project].filter(Boolean).join(' · '), vendor, is, needs, at,
      weight: (needs ? 0 : is === 'works' ? 1 : live ? 2 : 4) + (c.projectId === ctx.view ? 0 : 0.5) + age(at, model.now) / 2,
      says: () => {
        const s = model.offline ? null : chatSays(c, around);
        const text = s?.text ?? (c.createdAt === at ? 'Nothing was said in it yet.' : '');
        return left || c.closedAt ? ['Closed', text].filter(Boolean).join('. ') : text;
      },
      ...(left ? { left: c.id } : { thing: { kind: 'chat', id: c.id } }),
      own: fold(name),
      rest: fold(`${c.name} ${project} ${task} ${a.name} ${vendor ?? ''} chat ${live && model.standsIn(c) === 'terminals' ? 'in your terminals' : ''} ${needs ? 'waits needs you asks' : ''} ${is === 'failed' ? 'failed crashed' : is === 'silent' ? 'silent used up limit' : is === 'works' ? 'at work working' : left || c.closedAt ? 'closed history' : ''}`),
    });
    if (left) return;
    for (const g of c.agents ?? []) agent(c, g, name, project, vendor);
  };
  const agent = (c: Chat, g: ChatAgent, chatName: string, project: string, vendor: Vendor) => {
    const silent = isSilent(g, model.now, c.agents);
    const is = g.state === 'failed' ? 'failed' : silent ? 'silent' : g.state === 'working' ? 'works' : 'over';
    all.push({
      id: `agent ${c.id} ${g.id}`, kind: 'agent', name: g.name, where: project, vendor, is, at: g.endedAt ?? lastSign(g, c.agents),
      weight: (is === 'failed' ? 1 : is === 'over' ? 3 : 2) + (c.projectId === ctx.view ? 0 : 0.5) + age(g.endedAt ?? lastSign(g, c.agents), model.now) / 2,
      says: () => `Agent of ${chatName}. ${(g.state === 'done' && g.result) || (g.state === 'working' && !silent && g.step) || standsOf(g, model.now, c.agents)}`,
      thing: { kind: 'agent', chatId: c.id, agentId: g.id },
      own: fold(g.name),
      rest: fold(`${g.run?.name ?? ''} ${g.kind ?? ''} ${chatName} ${project} agent ${is === 'failed' ? 'failed' : is === 'over' ? 'finished' : silent ? 'silent at work' : 'at work working'}`),
    });
  };
  for (const c of model.chats) chat(c);
  for (const c of model.app.removedChats) if (c.found && !c.removedAt) chat(c, true); // Model.leftChat: closed, in the history
  // Tasks, projects and what the app can do are those of the earlier list, with its words and keys.
  for (const x of buildPaletteItems(ctx)) {
    if (x.kind === 'chat') continue;
    const kind: Kind = x.kind === 'action' ? 'do' : x.kind;
    all.push({
      id: x.id, kind, name: x.label, where: x.sub, vendor: null, at: null, action: x.action, keys: x.shortcut, typed: x.typed,
      is: x.dot === 'crashed' ? 'failed' : x.needs ? 'waits' : x.dot === 'working' ? 'works' : null,
      weight: (x.needs ? 0 : x.inView ? 1 : 2) + (x.typed ? 2 : 0), // Settings itself before a line of it
      says: () => x.sub,
      own: fold(x.label), rest: fold(`${x.sub} ${x.keywords}`),
    });
  }
  return all;
}

/* ---------- what fits ---------- */

// 0 is the best, null does not fit. Each word has to be somewhere; best is the start of its own name.
export function fit(x: Pick<Found, 'own' | 'rest'>, words: readonly string[]): number | null {
  const typed = words.join(' ');
  if (x.own === typed) return 0;
  if (x.own.startsWith(typed)) return 1;
  if (words.every((w) => starts(x.own, w))) return 2;
  if (words.every((w) => x.own.includes(w))) return 3;
  // The first letters of its words: "fl" is Frontend lead.
  if (words.length === 1 && typed.length > 1 && x.own.split(/[^\p{L}\p{N}]+/u).map((w) => w[0] ?? '').join('').startsWith(typed)) return 3;
  const near = (w: string) => starts(x.rest, w) || (w.length > 2 && x.rest.includes(w));
  if (!words.every((w) => x.own.includes(w) || near(w))) return null;
  return words.some((w) => x.own.includes(w)) ? 4 : 5;
}

export interface Group {
  is: GroupIs;
  rows: Found[];
  more: number; // so many others fit
}
const FEW: Record<Kind, number> = { chat: 6, agent: 5, task: 4, project: 4, do: 4 };
const KINDS = Object.keys(FEW) as Kind[];

// whole: the kinds of which he wants to see all.
export function find(all: readonly Found[], typed: string, whole: ReadonlySet<GroupIs> = new Set()): Group[] {
  const words = wordsIn(typed);
  const group = (is: GroupIs, of: Found[], few: number): Group => {
    const n = whole.has(is) || of.length === few + 1 ? of.length : few;
    return { is, rows: of.slice(0, n), more: Math.max(0, of.length - n) };
  };
  if (!words.length) {
    const chats = all.filter((x) => x.kind === 'chat');
    const light = (of: Found[]) => of.sort((a, b) => a.weight - b.weight);
    const lately = chats.filter((x) => !x.needs && (x.is === null || x.is === 'failed' || x.is === 'silent')).sort((a, b) => b.at!.localeCompare(a.at!));
    return [group('waits', light(chats.filter((x) => x.needs)), 6), group('work', light(chats.filter((x) => !x.needs && x.is === 'works')), 6), group('lately', lately, 5), group('project', all.filter((x) => x.kind === 'project'), 9), group('do', all.filter((x) => x.kind === 'do' && !x.typed), Infinity)].filter((g) => g.rows.length);
  }
  const fits = all.flatMap((x) => {
    const n = fit(x, words);
    return n === null ? [] : [{ x, n }];
  });
  return KINDS.flatMap((kind) => {
    const of = fits.filter((f) => f.x.kind === kind).sort((a, b) => a.n - b.n || a.x.weight - b.x.weight || a.x.name.localeCompare(b.x.name));
    return of.length ? [{ g: group(kind, of.map((f) => f.x), FEW[kind]), best: of[0]!.n }] : [];
  })
    .sort((a, b) => a.best - b.best) // the kind with the best one first, so that Enter goes to it
    .map((x) => x.g);
}

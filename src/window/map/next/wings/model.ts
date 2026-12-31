// What the map holds while it runs: who is there (world.ts), where they stand (layout.ts), how one looks at it (camera.ts). One
// object that lives as long as the map; each frame moves it a step nearer to where it wants to be.
import type { Track } from './tracks';
import type { Question } from './questions';
import type { Laid } from '../hands/column';
import type { Bunch, Held } from '../hands/places';
import type { OnMap } from '../../../heard';
import type { Known, Shown } from './lettering';
import type { OnTask, Related } from './focus';
import type { Isles, Recalled } from './free';
import type { MapAgent, MapChat, Team } from '../../../../shared/map-data';
import type { Id, Message, Provider, Task } from '../../../../shared/protocol';

export const MIN = 60_000;
export type Half = 'up' | 'dn';
export type Wing = 'L' | 'R';
export const WINGS: readonly Wing[] = ['L', 'R'];
export const HALVES: readonly Half[] = ['up', 'dn'];

export interface Say {
  at: number;
  text: string;
}
export interface Group {
  name: string;
  list: Agent[];
  up: boolean; // the first group stands on both sides of the lane, the others below it
}

export interface Agent {
  is: 'agent';
  id: Id;
  chat: Chat;
  now: MapAgent;
  name: string; // in its team
  full: string;
  group: string | null;
  up: Agent | null; // the agent that called it
  sub: Agent[];
  born: number;
  end: number | null;
  last: number | null; // its last sign; null: not known
  st: 'work' | 'done' | 'stopped' | 'failed';
  /* where it stands */
  side: Wing | null;
  half: Half;
  indent: boolean;
  listed: boolean; // it left the wing: what it brought stands under the card of its chat, or the card counts it
  head: string | null; // the name of the team that starts with it
  x: number;
  y: number;
  fx: number; // where it stands from the middle of its chat while that one is folded
  fy: number;
  gx: number; // where its mark is: on its way out of the chat
  gy: number;
  rx: number;
  ry: number;
  sg: 1 | -1;
  app: number; // 0 to 1: it has come
  hp?: number; // the height it takes
  w?: number; // 1: with its name, 0: only a mark
  u?: number; // 1: its words stand under its name
  nm?: number; // 1: there is room for its name
  nl?: number; // lines of its name
  nw: number;
  fold: boolean;
  /* where it stands among the dots of its team */
  spot: Part | null;
  slot: number;
  pos?: number; // how far from the beginning of its part
  note: Note | null; // what is new about it
  ny?: number; // where that stands
  na?: number; // 1: it shows
  named?: boolean; // among many: its name has room beside its dot
}

// A chat with many agents is a few teams. Each has its own ground, on one or more parts of the wings.
export interface Squad {
  key: string;
  flow: boolean; // a step of one piece of work
  past: MapAgent[]; // that are only counted
  list: Agent[];
}
export interface Part {
  squad: Squad;
  half: Half;
  side: Wing;
  list: Agent[];
  goesOn: boolean; // it began on another part
  len?: number;
  head: number; // where its name stands
  n: number;
  there?: number; // 1: somebody stands in it
}
export interface Note {
  rank: number;
  at: number;
  text: string;
  weight: number;
  colour: Colour;
  under: string[];
  underColour: Colour;
  still: boolean; // nothing is new: only its name, where there is room
  lines: string[];
  h: number;
}

export type Count = Record<Agent['st'], number>;
export interface ChatState {
  k: 'asks' | 'failed' | 'limit' | 'silent' | 'works' | 'rests';
  text: string;
  short?: string; // where the text has no room
}
// What nobody told him about a branch that this chat pushed (told.ts). It stands in the place of its last sentence.
export interface Told {
  look: Id;
  text: string; // the finding, in one row
}
export interface Card {
  h: number;
  st: ChatState;
  n: Count;
  name: string[];
  about: string[];
  say: string[];
  told?: boolean; // these lines say what nobody told him: a press on them opens that
  end: string; // a line on who else it wrote with
  foot: { text: string; is: 'work' | 'over' | 'failed'; opens?: boolean }[]; // opens: a press on it opens all that ended
}

// A card that reaches the lower edge ends below the last line that has room (edge.ts).
export interface Shut {
  y1: number; // on the map: its lower edge
  enter: number; // where a line comes in
  about: string[];
  say: string[];
  weight: number;
}

// The size of the map from which each detail of a card stands there (steps.ts).
export type Detail = 'state' | 'account' | 'name' | 'row' | 'foot' | 'all';
export interface Ladder extends Record<Detail, number> {
  of: unknown[]; // made from these
  says: number[]; // what it does now, or what came of it: the first line of that, the second one, of a question the third one
  state: number; // how it stands in a word, beside its sign
  account: number;
  name: number; // all of its name, as near
  row: number; // its first row as near: its state in all words
  foot: number; // whom it leads, and who failed
  all: number; // the rest: all that it says, or its command with the buttons
  gaps: Partial<Record<Detail, number>>; // how much farther out it goes, where that is not as usual
}
// One of them, or a word beside a line: whether it is there, and how far that has come.
export interface Step {
  on: boolean;
  a: number;
}
export interface Chat {
  is: 'chat';
  id: Id;
  now: MapChat;
  name: string; // of one in a task: "Search filters · Coder"
  role: string; // without its task
  builds: string; // Builds “Dialog”: of one of two that build two answers to one question
  twin: boolean; // another one here begins with the same name: "Fault hunt: find", "Fault hunt: write the tests"
  vendor: Provider | null;
  account: string;
  parent: Chat | null;
  by: string | null; // who started it, when that one is not on the map
  his: boolean; // he started it
  kids: Chat[];
  jobs: Track[]; // those of its agents that stand in the column behind it, below the chats that it leads
  born: number;
  ends: { at: number; text: string }[]; // who it wrote with and the engine did not find
  says: Say[]; // the last ones, the newest last
  doing: { text: string; step: boolean } | null; // it works on a new order: what stands on its card in place of its answer to the one before. step: what it does now; else nobody knows that, and it is that answer with its time
  order: Say | null; // what he told it last
  asks: string | null; // what it asks him, or that it was cut off: it waits for him
  cut: boolean; // it asks nothing: the quit of the app cut off its turn
  since: number; // when it began to wait, as far as the window knows
  timed: boolean; // that is known. Else it is when the window first saw it: only for its place among the others
  told: Told | null; // only while nothing else waits on its card
  inShort: string; // the same, or why it failed, in few words: for its card at the edge, where the buttons have no room
  folded: boolean; // its question stands there in few words and without buttons: another one waits longer, and there is no room for both
  works: boolean;
  restarted: number | null; // when he started it again after it failed, until something goes on in it
  last: number;
  agents: Agent[];
  done: Agent[]; // the newest first
  past: MapAgent[]; // those that ended before all that are drawn: they are counted
  teams: Team[];
  groups: Group[];
  up: Record<Wing, Agent[]>;
  dn: Record<Wing, Agent[]>;
  teamed: boolean;
  big: boolean;
  squads: Squad[];
  parts: Part[];
  dots?: number; // px between two of them
  dotStep: number;
  few?: boolean; // few are at work: they stand in a straight column, without those that finished. Missing: nobody asked yet
  slim?: boolean; // and each has its name beside its dot. Missing: nobody asked yet
  flat?: number; // 1: that column, 0: the bow
  titles?: number; // 1: what each team is for stands over it. One team alone needs no title: the card says how many work
  low: Record<Wing, number>; // how far down words stood in that column
  brief: Record<Wing, boolean>; // its names are short, so there is room for what they do
  /* where it stands */
  away: boolean; // he moved it, or it is in a group elsewhere: it does not stand in the column of those that its lead leads
  bunch: Id | null; // the group it is in
  led: Chat[]; // who stands in the column behind it
  open: number; // 1: its agents stand on wings with their names; 0: folded, as a few dots and a count
  foldW: number; // the room of those dots
  foldH: number;
  t: Card;
  x: number;
  y: number;
  X: number; // where it wants to be
  Y: number;
  vis: number;
  inside: number; // 0: more than half of it lies outside a window that cuts the map, so that it is only counted
  shut: Shut | null; // how its card is closed at the lower edge of the window
  begins: string[] | null; // by hand it goes on below that edge without its buttons: how its question begins
  opens: number | null; // where it begins when it is closed at the upper edge
  ladder?: Ladder;
  steps: Record<string, Step>; // what stands on its card at this size
  wordy: boolean; // and whether any words do; no step of these: that made every frame a tenth slower
  h?: number;
  kept: number; // the room its card had while it asked
  askH: number; // px of the map that the buttons of its question take
  askF: number; // and its question while it is folded
  askMore: number; // so much higher is the highest of what may stand there next
  askOf: string | null; // what these buttons are for; null: there are none
  askY: number; // where they stand, from the middle of the card
  mute: boolean; // on the free map: they cannot stand there now, so the card says in words what it asks, and is as high as that needs
  tall: number; // how high it is with them
  U: number;
  D: number;
  card: Record<Half, number>; // of that the card, with what hangs on it
  wing: Record<Half, number>; // and its agents
  ext: Record<Wing, number>;
  eL?: number;
  eR?: number;
  lane?: number;
  pL?: number;
  pR?: number;
  bow: Record<Wing, number>;
  lev: Record<Wing, number>;
  lone: boolean;
  listOn: boolean;
  listN: number;
  listH?: number;
  asked: Question[] | null; // it stands for these short questions (questions.ts), and is no chat of its own
  askedH?: number; // and how high the list of them is
  roomKey: string;
  room: number;
  headW: number;
  words: string;
  fresh: number;
  list: Came[];
  rows: Map<string, Eased>;
}
// One line of what came out: a result with who found it, or how much of one piece of work is done.
export interface Came {
  id: string;
  agent: Agent;
  lines: string[];
  under: string;
  result: boolean;
  y: number;
  h: number;
}
export interface Eased {
  y: number;
  a: number;
}

export interface Msg {
  at: number;
  from: Chat;
  to: Chat;
  text: string;
  of: Message;
  sent?: number; // on the clock of the map, when it left while one looked
}
// Words of a talk, in lines.
export interface Saying {
  key: string;
  msg: Msg | null;
  lines: string[];
  size: number;
  weight: number;
  large: boolean;
  lh: number;
}
export interface Talk {
  key: string;
  a: Chat;
  b: Chat;
  list: Msg[]; // those the window has, the newest last
  count: number;
  last: number;
  owed: Msg | null; // a question that one of them waits for the other to answer
  now: boolean; // one of them spoke a moment ago, or waits for an answer
}
// A talk with a chat of another project, and that chat.
export interface Far {
  here: Chat;
  id: Id;
  name: string;
  project: string;
  vendor: Provider | null;
  mine: boolean | null; // the last word came from here; null: nobody knows
  text: string; // that word
  count: number;
  last: number;
  now: boolean;
  /* where it stands */
  below: boolean; // its chat, else above it
  lines: string[];
  long: number; // the line between them
  h: number;
}
export interface Trip {
  path: { order: Chat } | { back: Chat } | { result: Agent } | { from: Chat; to: Chat };
  t0: number;
  ms: number;
}

export const COLOURS = ['ground', 'card', 'edge', 'ink', 'ink1', 'ink2', 'ink3', 'claude', 'gemini', 'codex', 'failed', 'waits', 'waits-edge', 'waits-tint', 'lift', 'held-lift'] as const;
export type Colour = (typeof COLOURS)[number];

// The numbers of values.css by their names there.
export const NUMBERS = [
  'window', 'type-name', 'type-words', 'type-small', 'type-least', 'card-w', 'card-h', 'card-pad', 'card-r', 'him-r', 'line-lead', 'line-talk', 'line-agent', 'many', 'ink-lead', 'ink-agent', 'ink-lead-light', 'ink-agent-light', 'dim', 'dim-heard',
  'say', 'foot', 'gap', 'talk-open', 'talk-shut', 'type-newest', 'row', 'order', 'lane', 'list', 'mark', 'steps', 'wing', 'wing-many', 'bend', 'name-w', 'name-w-many',
  'dots', 'column', 'apart', 'head', 'note-w', 'notes', 'new', 'type-team', 'him-wing', 'him-bare', 'him-many', 'kids-wing', 'kids-bare', 'fork', 'silent', 'fresh', 'large', 'stay',
] as const;
export type Values = Record<(typeof NUMBERS)[number], number[]>;
export function valuesOf(get: (name: string) => string): Values {
  return Object.fromEntries(
    NUMBERS.map((n) => {
      const list = get(`--m-${n}`).trim().split(/\s+/).map(parseFloat);
      if (!list.every(Number.isFinite)) throw new Error(`values.css: --m-${n} is no number`);
      return [n, list];
    }),
  ) as Values;
}

// what: the question or the word that it is about.
export interface Focus {
  what: string;
  ids: Id[];
  talk: [Id, Id] | null; // the newest talk, if it has room too
  along?: [x0: number, y0: number, x1: number, y1: number] | null; // where those at work stand that came along, from the middle of the first one; null: nobody had room
}
export type Look = [k: number, tx: number, ty: number]; // px of the window: k * x + tx, k * y + ty
export type Gaps = [left: number, right: number, top: number, foot: number]; // px of the window
// All that says how the map is shown.
export type Before = Pick<Model, 'fits' | 'fitFor' | 'fitFoot' | 'auto' | 'chosen' | 'all' | 'back' | 'k' | 'tx' | 'ty' | 'cut' | 'tight' | 'level' | 'KF' | 'head' | 'rows' | 'seen' | 'step' | 'focus' | 'fills' | 'laid' | 'rooms' | 'stood'> & { kept: ReadonlyMap<Id, number>; unseen: boolean; lettering: Known | null }; // unseen: nothing of it was drawn yet
export type Fits = 'all' | 'width' | 'open';
export interface Model {
  v: Values;
  measure(text: string, font: string): number;
  now: number;
  /* who is there */
  isles: Isles | null; // his tasks, each a small map of its own (free.ts); null: the project has none, and he himself stands at the left
  on: OnTask | null; // the one of them that stands there alone (focus.ts)
  related: Related[]; // who of others stands there with it
  seats: Map<string, ReadonlyMap<Id, { x: number; y: number; air: number }>>; // who made room for whom, by how all were placed: what he takes back brings that back too
  recalled: Recalled | null; // what the window remembered of them
  sorts: boolean; // a button stands under the name of the chats in none (index.tsx)
  him: { x: number; y: number; X: number; Y: number };
  hisX: number | null; // the same when his place lies beyond the left edge, but the fork of his lines does not
  restX: number | null; // hisX as it was at rest: by hand the words on his lines stand as they stood then
  slid: boolean; // he stood at the edge at rest, though the fork of his lines was outside
  hisY: number | null; // where he is drawn, and his lines start, when his place lies above or below the window
  chats: Chat[];
  roots: Chat[];
  agents: Agent[];
  jobs: Track[]; // of all chats here (tracks.ts): no chats, and in no count of them
  talks: Map<string, Talk>;
  beyond: Far[]; // with other projects
  far: Far[]; // those that stand here
  farMore: number; // the others
  older: { id: Id; name: string; of?: Id }[]; // of: the first chat of its piece of work
  order: Id[]; // of his chats, from above
  led: Map<Id, readonly Id[]>; // the same of those that a chat leads
  left: ReadonlySet<Id>; // who stood here when he went to another project a short time ago: none of them becomes an older chat
  opened: number | null; // when its chats were first known
  mid: { id: Id; y: number; instead?: { id: Id; y: number } } | null; // the one in the middle of them, and how high it stands; instead of whom
  laid: (Laid & { key: string; arranged: string }) | null; // where all stand now, and what that came from
  rooms: ReadonlyMap<string, number>; // px between two that talk, by the key of the talk
  stood: ReadonlyMap<string, Pick<Laid, 'his' | 'sides' | 'past' | 'holds' | 'took' | 'blocks' | 'him'>>; // who stood above whom, where he himself stood and which rooms were given up, for each way in which he arranged them while it is open
  places: ReadonlyMap<Id, { x: number; y: number }>; // where he put chats (hands/places.ts)
  bunches: Bunch[]; // his groups
  joins: ReadonlySet<Id>; // chats that can be in one
  naming: { id: Id; el: HTMLElement } | null; // the group whose name he writes, and the field for it
  held: Held | null; // what he drags
  hand: ReadonlySet<string>; // that, chats and a group, also after he let go, until it stands still
  stays: { id: Id; x: number; y: number; more: { x: number; y: number } | null; wide: number; look: Look } | null; // a chat that stays there in the window while the others go (hands/view.ts)
  dropped: { id: string; places: string; until: number } | null; // what he let go, and what was placed before, until the map knows where it stands
  picked: ReadonlySet<Id>; // cards he chose, to put them together
  unfolded: Id | null;
  offline: boolean; // the engine is gone: what stands here is what was
  first: Id | null; // where one looks when it opens: who asks him, then who failed, then where most goes on
  byId: Map<Id, Chat | Agent>;
  within: Map<Id, Id>; // of a chat that answers one short question: the card that it stands in
  lists: Set<string>; // of such cards whose list he opened
  tasks: ReadonlyMap<Id, Task>;
  signs: ReadonlyMap<Id, 'open' | 'failed'>; // by task: the sign of one that is not over although its chats finished
  uncounted: ReadonlySet<Id>; // chats that are in no number (counts.ts, leftOut)
  saw: ReadonlySet<Id>; // chats and agents that failed, and he has seen it (counts.ts, seenFailures)
  /* the window */
  VW: number;
  side: number; // px of it at the right that the open side covers
  VH: number;
  F: number; // 0 in a small window, 1 in a large one
  /* how one looks at it */
  k: number; // px of the window for one of the map, in both directions
  tx: number;
  ty: number;
  fits: boolean; // he fitted all of it into the window: it stays so while the window or what is open beside the map changes, until he zooms or drags
  fitFor: string; // the room that this was last done for
  fitFoot: number; // px: how high the tools were at most since then
  auto: boolean;
  chosen: boolean; // the app chose this view (a press on "12 chats above", a chat open at the side, an answer, the way from the names to one of them), and he did not drag or zoom since
  answered: Gaps | null; // he answered on a map that is cut, so it stands, until all of it can be read: what was empty beside it then (camera.ts)
  tried: { news: string; wait: number }; // who was there when it was last looked up whether all of a map that is cut can be read, and s until the next time; 0: nothing changed
  all: { over: boolean; lettering: Known | null } | null; // he pressed Fit on a map that is cut: he sees all of it, small. over: also so it is larger than the window. lettering: of its own, so that this leaves no trace near
  cut: boolean; // it cannot be read as a whole, so it keeps its letters and is cut at the edge
  short: boolean; // not cut, but in this view that the app chose not every card stands whole in what the side leaves free (edge.ts)
  tight: boolean; // height is what is missing
  focus: Focus | null; // who has to be in the window then
  near: number; // 0: from so far that only names can be read
  steps: Record<string, Step>; // what stands beside the lines at this size
  turns: boolean; // one of these comes or goes now
  brings: Map<Id, Look | null>; // who asks while the map slides after a drop, until its card stands in the window: so long it has no buttons. With where it was drawn last
  aim: Look | null;
  back: { auto: boolean; look: Look } | null;
  shows: { id: string; covered: number } | null; // what was opened, until it stands clear of the side
  stands: Id | null; // what is open at the side has no place on the map: the chat that stands for it, as the one that suggested a task
  fills: boolean; // the map may move by itself when no card is in sight beside the side: until he moves it to free ground himself
  seen: [number, number, number, number] | null; // what was ever in sight since it was fitted: the map does not breathe
  step: { right: number; below: boolean }; // how it makes room for the words at the top left
  top: { right: number; bottom: number };
  foot: number; // px of the map that the tools take where they stand in more than two rows
  footAt: string; // and how he looked at the map then
  /* the list of the chat that is unfolded (rows.ts) */
  rows: number; // so many it may have; under 0: the counts on the cards have no room either
  told: ReadonlySet<Id> | null; // on which cards a count was looked at for its room; null: on all
  rowsOf: Id | null; // that chat, when they were counted
  recount: boolean; // something may have changed since
  fresh: boolean; // since this frame
  counted: { news: string; key: string; now: number; clock: number }; // what stood on the map at the last count, and when that was
  lost: number; // when a row had no room any more
  free: number | null; // since when one more has room
  loose: number; // s in which what was in sight before does not count
  still: number;
  low: number;
  swift: number;
  level: number;
  KF: number; // how small the map is drawn: words grow against it
  Z: number;
  head: number; // how much room the name of a group has above its cards: more when the map is drawn small
  /* what happens */
  alive: boolean; // false: all comes at once, without movement
  moving: boolean;
  clock: number;
  dt: number;
  trips: Trip[];
  hov: string | null;
  keyed: boolean; // the keyboard brought him there, not the mouse
  sel: string | null;
  names: boolean; // all names, also of those without news
  newest: Map<string, Msg>; // the newest word around each lead
  loud: Set<Id>; // chats whose line from their lead is a talk now
  sayings: Map<string, Shown>; // the words on the lines as they come and go
  lettering: Known | null; // where they have their places (lettering.ts); null: all are looked for anew
  joined: Set<string> | null; // what stays lit
  heard: OnMap | null; // who heard the sentence that he asked about: the others step back
  points: Id | null; // at whom he points in the list at the side
  before: Before | null; // how he looked at the map before that, while it is lit (camera.ts)
  returns: { in: number; to: Pick<Before, 'auto' | 'seen' | 'step' | 'laid' | 'rooms' | 'stood'> } | null; // the light went: seconds until this holds again
  room: number; // px at the right that the answer covers: what he opens beside it does not move the map
  guests: ReadonlySet<Id>; // older chats that stand here only because they have it
  hits: [id: string, x: number, y: number, w: number, h: number][];
  gone: Model['hits']; // the same of what belongs to a card outside the window
}

// Whose words show, and have their places (lettering.ts). While he sees all of a map that is too large, or who heard something, the places
// from before wait for him.
export const viewOf = (m: Model): { lettering: Known | null } => m.all ?? m.before ?? m;

export function newModel(v: Values, measure: Model['measure'], now: number): Model {
  return {
    shows: null, stands: null, fills: true,
    fits: false, fitFor: '', fitFoot: 0, v, measure, now, isles: null, on: null, related: [], recalled: null, sorts: false, seats: new Map(), him: { x: 0, y: 0, X: 0, Y: 0 }, hisX: null, restX: null, slid: false, hisY: null, chats: [], roots: [], agents: [], jobs: [], within: new Map(), lists: new Set(), talks: new Map(), beyond: [], far: [], farMore: 0, older: [], order: [], led: new Map(), left: new Set(), opened: null, mid: null, laid: null, stood: new Map(), rooms: new Map(), dropped: null, places: new Map(), bunches: [], joins: new Set(), naming: null, held: null, stays: null, hand: new Set(), picked: new Set(), unfolded: null, first: null, offline: false, byId: new Map(), tasks: new Map(), signs: new Map(), saw: new Set(), uncounted: new Set(), VW: 1400, side: 0, VH: 900, F: 0, k: 1, tx: 0, ty: 0, auto: true, chosen: false, answered: null, tried: { news: '', wait: 0 }, all: null, cut: false, short: false, tight: false, focus: null, near: 1, steps: {}, turns: false, brings: new Map(), aim: null, back: null,
    seen: null, step: { right: 0, below: false }, top: { right: 0, bottom: 0 }, foot: 0, footAt: '', rows: 0, told: null, rowsOf: null, recount: false, fresh: false, counted: { news: '', key: '', now: -Infinity, clock: -Infinity }, lost: -Infinity, free: null, loose: 0, still: 0, low: 0, swift: 0, level: 0, KF: 1, Z: 1, head: 34, alive: false, moving: false, clock: 0, dt: 0, trips: [], hov: null, keyed: false, sel: null, names: false, newest: new Map(), loud: new Set(), sayings: new Map(), lettering: null, joined: null, heard: null, points: null, before: null, returns: null, room: 0, guests: new Set(), hits: [], gone: [],
  };
}

export const clamp = (x: number, a = 0, b = 1): number => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smooth = (a: number, b: number, x: number): number => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
// Between a small and a large window; one that has a value for each level; one of several.
export const mix = (m: Model, a: number, b: number): number => lerp(a, b, m.F);
export const wide = (m: Model, n: keyof Values): number => (m.level && m.v[n][2] !== undefined ? m.v[n][2] : mix(m, m.v[n][0]!, m.v[n][1]!));
export const level = (m: Model, n: keyof Values): number => m.v[n][m.level]!;
export const one = (m: Model, n: keyof Values, i = 0): number => m.v[n][i]!;

// Nearer to where it wants to be. rate: how much of the way in a second. It is there when nobody sees the rest of the way: a share is mostly
// how strong something is drawn, more than that is a place or a size in px. seen: false where nothing on the map shows the way: then it is
// there at once, as a glide that nobody sees kept the map drawing.
export function ease<K extends string>(m: Model, o: { [P in K]?: number }, k: K, to: number, rate: number, seen = true): void {
  const was = o[k];
  const at = was === undefined || !m.alive || !seen || Math.abs(to - was) < (Math.abs(to) > 4 ? 0.1 : 0.01) ? to : lerp(was, to, 1 - Math.exp(-m.dt * rate));
  if (at !== to) m.moving = true;
  (o as Record<string, number>)[k] = at;
}

// How many stand in the column behind it.
export const ahead = (c: Pick<Chat, 'kids' | 'jobs'>): number => c.kids.length + c.jobs.length;
// Its agents stand on their wings, or go there.
export const isOpen = (m: Model, c: Chat): boolean => c.open > 0 || m.unfolded === c.id;
export const isLive = (a: Agent): boolean => a.st === 'work' || a.st === 'failed';
export const isSilent = (m: Model, a: Agent): boolean => !m.offline && a.st === 'work' && a.last !== null && m.now - a.last > one(m, 'silent') * MIN;
// Its agents are dots, and only those with news have words.
export const calm = (m: Model, c: Chat): boolean => c.big && !m.names;
export const talkOf = (m: Model, a: Chat, b: Chat): Talk | undefined => m.talks.get(a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);
// more: those that ended and are too many to be drawn. While the engine is gone nobody knows who is at work.
export function countOf(m: Model, list: readonly Agent[], more: readonly MapAgent[] = []): Count {
  const n: Count = { work: 0, done: 0, stopped: 0, failed: 0 };
  for (const a of list) n[a.st]++;
  for (const a of more) n[a.state === 'done' ? 'done' : 'stopped']++;
  if (m.offline) n.work = 0;
  return n;
}

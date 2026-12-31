// The new map: him at the left, the chats he leads, their agents on two wings, those they lead at the right, and who talks with
// whom. It is painted on one canvas, because places, lines and words move together; only what is on its way on a line has a small
// one of its own over it. Over both lie as HTML: the sentence at the top, what waits for him with its buttons, and an empty button
// for each thing for the keyboard and a screen reader (Reach).
//   model.ts   what the map holds      world.ts   the state of the app as chats, agents and talks
//   layout.ts  where each stands       paths.ts   the curves             text.ts   words and lines of words
//   camera.ts  how one looks at it     paint.ts   draws all of it        values.css   every size, distance and time by name
//   changes.ts draws what changed     comets.ts  what is on its way
// It draws while something on it moves, and rests otherwise.
import { whoBuilds } from '../../../both/words';
import { NOBODY_WAITS } from '../../../counts';
import { isValidElement, memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { events, type MapState } from '../../../../shared/map-data';
import { isStray, type PressAt } from '../../../allowGuard';
import type { FreeAct, Id, TranscriptEvent } from '../../../../shared/protocol';
import { IconButton } from '../../../components/parts';
import { literal } from '../../../literal';
import type { Thing } from '../../../side/thing';
import { Behind } from '../../../small/now';
import { read, write } from '../../../state/sizes';
import { isLate, isLong, useInFront, useLooks, type Looked } from '../../../state/looks';
import { BUNCH, PAIR, carry, type Arranged, type Held } from '../hands/places';
import { along, grab, moreNames, release, stay, stays, whole } from '../hands/view';
import { LastOut } from '../over/LastOut';
import { Reach, type Reached } from '../Reach';
import { farKey, farY } from './beyond';
import { allAnew, allElsewhere, bring, byHand, byWheel, endOf, fit, fitTo, forHim, fromTask, goBack, goTo, hasButtons, light, look, pan, resized, seenNow, settle, show, slideAgain, slideTo, tick, toNew, toTask, unlight, unreveal, zoomAt, zoomTo, type Seen } from './camera';
import { canName } from './calm';
import { Sheet } from './changes';
import { Sky, type Comet } from './comets';
import { canAnswer, closes, sameWay, isClear, isCut, isLoose, isUnderHand, low, outside, roof, toolsAre, wordsOf, type Edge, type Outside, type Pressed } from './edge';
import { TaskTabs } from './TaskTabs';
import { TABS, isThereToPress, onIsle, isSmall, tabsOf } from './focus';
import { areApart, isShown, isleBy, isleOfOlder, remembered, toTell, underName, wouldTidy, type Recalled } from './free';
import { layout, sized } from './layout';
import { arrives } from './lettering';
import type { OnMap } from '../../../heard';
import { COLOURS, clamp, newModel, one, valuesOf, type Chat, type Fits, type Model, type Told } from './model';
import { paint, type Palette } from './paint';
import { litBy } from './heard';
import { half } from './paths';
import { Sizes } from './Sizes';
import { toggle } from './questions';
import { recountRows } from './rows';
import { JOB, REST, brokenJobs, silentIn, trackAt, trackWith } from './tracks';
import { font, forget } from './text';
import { asLeft, brokenOnes, buttonsOn, calls, failedOnes, isBusy, isPast, opens, overIds, overWords, plural, readerOf, sameHere, send, silentOnes, sync, TOLD, topOf } from './world';
import { ToSwitches } from '../../../switches/ways';
import '../../../calm/values.css';
import '../../../calm/parts.css';
import './values.css';

export interface WingsProps {
  ref?: Ref<WingsHandle>;
  app: MapState;
  transcripts: Readonly<Record<Id, readonly TranscriptEvent[]>>;
  project: Id;
  counts?: { asks: readonly { id: string }[]; ended?: readonly { id: string }[]; tasks?: readonly unknown[]; left?: readonly Id[]; chats: number; agents: number; reads: boolean }; // who asks him and who is at work, as all pages count it; else the map counts
  offline?: boolean; // the state is old
  opened: Thing | null; // it has a frame, and nothing steps back for it
  sideWidth?: number; // px at the right that the side covers
  heard?: OnMap | null; // the answer to "Who heard this?": they are lit, the rest steps back
  litWithout?: { by: string; onBack(): void; onShow(): void } | null; // so while the answer itself is out of sight: which words, the way out, and the way to it
  onOpen(what: Thing): void;
  onBlank(): void; // the empty ground was pressed
  onBeyond?(chat: Id): void; // a chat of another project was pressed
  onMessages?(): void; // all talks
  onMenu?(what: Thing, at: { x: number; y: number }, from: HTMLElement | null): void; // a right click, or the menu key: from is what had the focus
  keeps?: ReadonlySet<Id>; // chats that stand on the map however old they are
  signs?: ReadonlyMap<Id, 'open' | 'failed'>; // the tasks that are not over although their chats finished
  saw?: ReadonlySet<Id>; // what failed and he has seen
  arranged?: Arranged; // where he put chats, and his groups
  onDrop?(m: Model, held: Held): void; // he let go of a chat with all it brings, or of a group. Without it nothing can be moved
  onGroup?(group: Id, at: { x: number; y: number }, from: HTMLElement | null): void; // its name was pressed
  onPlaced?(act: FreeAct): void; // the free map found a place for what had none (free.ts): it is told once
  onTidies?(would: boolean): void; // whether "Tidy up" would change something on the free map: said again and again while it stands
  sorts?: ReactNode; // under his name, and on the free map under that of the chats in no task: one button
  empty?(task: Id): ReactNode; // the buttons at a task without a chat, before the words that a card can go there
  onGround?(at: { x: number; y: number }, on: { x: number; y: number }): void; // a right click on the empty ground; on: there on the map
  tools?: ReactNode; // more words among the tools at the foot
  more?: ReactNode; // more words under the head
  under?: ReactNode; // a line of its own below these
  wantsInShort?(chat: Id): string; // the same in few words, for a card at the edge of the window that has no room for the buttons
  wants?(chat: Id, folded: boolean): ReactNode; // the buttons for what a chat waits for; nothing: it waits for nothing. folded: only what it asks, without a button
  told?(chat: Id): Told | null; // what nobody told him about a branch that this chat pushed, while nothing else waits on its card
  children?: ReactNode;
}
export interface WingsHandle {
  fit(way?: Fits): void; // without: all of it, and pressed again back to what he saw
  zoom(by: number): void;
  show(id: Id): void; // brings a chat or an agent into view
  toNew(task: Id): void; // a new task without a chat comes whole into sight
  stay(): void; // he goes on looking where he looks, while the chats go elsewhere
  anew(): void; // on the free map: as soon as nobody has a place any more all are fitted
  looks(): Seen; // how he looks at it now
  goBack(to: Seen): void;
  focus(what: string | Thing): void; // the keyboard goes on from there, as soon as it is on the map
  point(id: Id | null): void; // while an answer is lit: the way to this chat stands out
  model(): Model;
  draw(): void; // something in the model is another one now
  back(): boolean; // from one task alone to all of them, as he saw them before; false: there was none
}

const BEAT = 15_000; // ages go on by themselves
const tasksOf = (m: Model): string | null => m.isles && JSON.stringify(m.isles.all.filter((t) => !t.other && t.roots.length).map((t) => t.id));
const placesOf = (m: Model): string => JSON.stringify([[...m.places], m.isles?.key]);
const ROOM = 'map:free:'; // so the window remembers who made room for whom, by project

// Another project is another map, and so is the same one when it opens anew: nothing of the old one is left in it. Within half an
// hour a project comes back in the order in which he left it.
type Maps = Map<Id, { m: Model; looked: Looked }>;
export const Wings = memo(function Wings(props: WingsProps) {
  const maps = useRef<Maps>(new Map());
  const [turn, setTurn] = useState(0);
  const onAnew = useCallback((project: Id) => {
    maps.current.delete(project);
    setTurn((n) => n + 1);
  }, []);
  return <OneMap key={`${turn} ${props.project}`} {...props} maps={maps.current} onAnew={onAnew} />;
});

// A task has no place of its own: its lead stands for it.
// One of two that build two answers to one question has one: the chat that builds it.
function leadOf(app: WingsProps['app'], taskId: string): Thing | null {
  const one = app.tasks.find((t) => t.id === taskId);
  const builds = one?.pair && whoBuilds(one);
  if (builds) return { kind: 'chat', id: builds };
  const its = app.chats.filter((c) => c.taskId === taskId);
  const lead = its.find((c) => !its.some((x) => x.id === c.parentId));
  return lead ? { kind: 'chat', id: lead.id } : null;
}
// What is open, by the name it has on the map; and back.
function idOf(t: Thing | null): string | null {
  if (!t) return null;
  if (t.kind === 'chat') return t.id;
  if (t.kind === 'told') return t.chatId; // it stands on the card of that chat
  if (t.kind === 'heard') return null;
  if (t.kind === 'agent') return t.agentId;
  if (t.kind === 'job') return JOB + t.key;
  if (t.kind === 'jobs') return REST + t.chatId;
  if (t.kind === 'talk') return t.a < t.b ? `${t.a}|${t.b}` : `${t.b}|${t.a}`;
  if (t.kind === 'pair') return BUNCH + PAIR + t.id;
  return t.kind === 'team' ? `done:${t.chatId}` : t.kind;
}
function thingOf(m: Model, id: string): Thing | null {
  const o = m.byId.get(id);
  const t = m.talks.get(id);
  if (m.within.has(id)) return { kind: 'chat', id }; // one short question in the list
  if (o?.is === 'chat' && o.asked) return null; // these are no chat
  if (o) return o.is === 'chat' ? { kind: 'chat', id } : { kind: 'agent', chatId: o.chat.id, agentId: id };
  if (t) return { kind: 'talk', a: t.a.id, b: t.b.id };
  const far = m.far.find((f) => farKey(f) === id);
  if (far) return { kind: 'talk', a: far.here.id, b: far.id };
  if (id.startsWith(JOB)) return { kind: 'job', key: id.slice(JOB.length) };
  if (id.startsWith(REST)) return { kind: 'jobs', chatId: id.slice(REST.length) };
  if (id === 'you' || id === 'silent' || id === 'failed') return { kind: id };
  if (id.startsWith('you|')) return { kind: 'chat', id: id.slice(4) }; // the line of his order
  if (id === 'older') return { kind: 'older', chatIds: m.older.map((c) => c.id) };
  const isle = isleOfOlder(m, id);
  if (isle) return { kind: 'older', chatIds: isle.older };
  const tells = id.startsWith(TOLD) ? m.byId.get(id.slice(TOLD.length)) : undefined;
  if (tells) return tells.is === 'chat' && tells.told ? { kind: 'told', chatId: tells.id, look: tells.told.look } : null;
  const c = m.byId.get(id.replace(/^done:/, ''));
  return c?.is === 'chat' ? { kind: 'team', chatId: c.id, name: overWords(m, c).join(', '), agentIds: overIds(c) } : null;
}

function coloursOf(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const all = Object.fromEntries(COLOURS.map((n) => [n, css.getPropertyValue(`--c-${n}`).trim()])) as Omit<Palette, 'dark'>;
  const [r = 0, g = 0, b = 0] = (all.ground.match(/[\d.]+/g) ?? []).map(Number);
  return { ...all, dark: r + g + b < 384 };
}

// How high the buttons of a card are on the map at the width that it has now, and how much more may stand there next.
function highOf(m: Model, box: HTMLElement): [high: number, more: number] {
  box.style.width = `${(2 * half(m) - 2 * one(m, 'card-pad')) / m.Z}px`;
  const room = box.querySelector<HTMLElement>('.ov-room');
  return [box.offsetHeight * m.Z, room ? Math.max(0, room.offsetHeight - (room.previousElementSibling as HTMLElement).offsetHeight) * m.Z : 0];
}
const pressOf = (e: { clientX: number; clientY: number; timeStamp: number }) => ({ x: e.clientX, y: e.clientY, at: e.timeStamp });
const isOther = (c: Chat, box: HTMLElement): boolean => (box.dataset.folded === 'true') !== c.folded; // it folds, or opens: what stands there now goes with the next render

function OneMap({ ref, app, transcripts, project, counts, offline, opened, sideWidth = 0, heard = null, litWithout, onOpen, onBlank, onBeyond, onMessages, onMenu, keeps, signs, saw, arranged, onDrop, onGroup, onPlaced, onTidies, sorts, empty, onGround, tools: moreTools, more, under, wants, wantsInShort, told, children, maps, onAnew }: WingsProps & { maps: Maps; onAnew(project: Id): void }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lines = useRef<HTMLCanvasElement>(null); // what is on its way there
  const top = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const slid = useRef<Pressed | null>(null);
  const reach = useRef<HTMLDivElement>(null);
  const model = useRef<Model>(null);
  const colours = useRef<Palette>(null);
  const run = useRef({ frame: 0, last: 0, dragged: false, shown: false, drawn: false, tries: 0, faults: 0, along: (): boolean => false, sheet: new Sheet(), eye: '', sky: new Sky(), comets: [] as Comet[], sharp: 1, flies: false }); // flies: only what is on its way is drawn in the next frame
  const [, drawAgain] = useReducer((n: number) => n + 1, 0);
  const [bodies, setBodies] = useState<readonly Reached[]>([]);
  const [asked, ask] = useState<{ id: string } | null>(null); // where the keyboard is wanted
  const awaited = useRef<string | null>(null);
  const [free, setFree] = useState(false);
  const [end, setEnd] = useState<-1 | 0 | 1>(0); // of the zoom
  const [away, setAway] = useState(false); // from so far that no names of agents stand there
  const size = useRef<HTMLButtonElement>(null); // written in each frame of a zoom: nothing else of the page changes for it
  const [names, setNames] = useState(false); // whether more of them can be had, or fewer again
  const [tab, setTab] = useState<{ on: Id | null; over: Id | null }>({ on: null, over: null }); // which task stands there alone, and over which he holds a card
  const [edges, setEdges] = useState<Outside[]>([]);
  const [, setFolds] = useState(''); // whose question is folded: then its buttons go
  const askers = useRef(new Map<Id, HTMLElement>());
  const sorter = useRef<HTMLDivElement>(null);
  const empties = useRef(new Map<Id, HTMLDivElement>());
  const placed = useRef({ onPlaced, onTidies, kept: '', next: 0, anew: false }); // anew: he pressed "Tidy up". next: when it is looked at again, as with chats at work the map seldom rests
  placed.current.onPlaced = onPlaced;
  placed.current.onTidies = onTidies;
  const covered = useRef(0);
  covered.current = sideWidth;
  const isBehind = useContext(Behind); // the small window: nothing is drawn that nobody sees
  const behind = useRef(isBehind);
  behind.current = isBehind;
  const wasBehind = useRef(isBehind);
  const shows = useInFront(project);
  const [looked] = useState<Looked>(() => ({ at: Date.now() }));

  /* ---------- the picture ---------- */

  // The free map stands: what the app itself placed is told once, and who makes room for whom stays in this window.
  const keepPlaces = (m: Model) => {
    if (!m.isles || opens(m)) return;
    const { current: p } = placed;
    p.next = m.clock + 500;
    if (!areApart(m)) return wake();
    const act = p.onPlaced && !m.offline ? toTell(m) : null;
    if (act) p.onPlaced!(act); // it is told as often as it is so: useHands.tsx sends it once
    const would = !act && p.onTidies ? wouldTidy(m) : null;
    if (would !== null) p.onTidies!(would);
    const kept = JSON.stringify(remembered(m));
    if (kept !== p.kept) write(ROOM + project, JSON.parse(kept));
    p.kept = kept;
  };
  const draws = useCallback((now: number) => {
    const [m, r, el] = [model.current!, run.current, canvas.current];
    r.frame = 0;
    root.current?.removeAttribute('data-opens');
    if (!el || !m.VW || behind.current) return;
    m.side = m.VW - covered.current < 100 ? 0 : covered.current; // else the side has the whole window
    tick(m, r.last ? now - r.last : null);
    r.last = now;
    m.clock += m.dt * 1000;
    if (matchMedia('(prefers-reduced-motion:reduce)').matches) m.alive = false;
    const sharp = devicePixelRatio || 1;
    const [w, h] = [Math.round(m.VW * sharp), Math.round(m.VH * sharp)];
    if (el.width !== w || el.height !== h) {
      [el.width, el.height] = [w, h];
      r.sheet.forget();
    }
    const carried = r.along();
    // What he let go is told to the map a frame or two later: until then nothing goes back to where it was.
    const waits = !!m.dropped && m.clock < m.dropped.until && m.dropped.places === placesOf(m);
    if (!waits) {
      layout(m);
      stays(m);
      if (m.dropped && m.dropped.places !== placesOf(m)) whole(m, m.dropped.id, m.VW - covered.current);
      m.dropped = null;
    }
    const goes = look(m) || carried || waits;
    const g = el.getContext('2d', { alpha: false })!;
    const eye = `${m.k} ${m.tx} ${m.ty}`;
    // While he looks at the same place only what changed is drawn, and what is on its way lies on a canvas of its own. When the map itself
    // moves nothing is where it was.
    [r.comets, r.sharp] = [[], sharp];
    if (eye === r.eye) {
      paint(m, r.sheet, colours.current!, sharp, r.dragged, (all) => {
        r.comets = all;
        r.sheet.comets();
      });
      r.sheet.show(g, w, h);
    } else {
      r.sheet.forget();
      paint(m, g, colours.current!, sharp, r.dragged);
    }
    r.eye = eye;
    r.sky.draw(lines.current!, r.comets, m.clock, sharp, r.sheet, m.VW, m.VH);
    if (reach.current) reach.current.style.transform = `translate(${m.tx}px,${m.ty}px) scale(${m.k})`;
    const close = (box: HTMLElement, id: Id, shut: boolean) => {
      const had = shut && document.activeElement;
      if (had instanceof HTMLElement && box.contains(had)) {
        had.blur(); // the keyboard goes on from its card, else it went to the nearest button
        awaited.current = id;
        ask({ id });
      }
      box.toggleAttribute('data-shut', shut);
    };
    for (const [id, box] of askers.current) {
      const c = m.byId.get(id);
      if (c?.is !== 'chat') continue;
      const s = m.Z * m.k;
      const [high, more] = highOf(m, box);
      box.style.transform = `translate(${(c.x - half(m) + one(m, 'card-pad')) * m.k + m.tx}px,${(c.y + c.askY) * m.k + m.ty}px) scale(${s})`;
      const inHand = m.hand.has(id);
      const seen = isUnderHand(m, c) ? 0 : (!inHand && m.joined && !m.joined.has(id) && !calls(c) ? one(m, 'dim-heard') : c.vis) * (c.steps.all?.a ?? 0) * c.inside; // what he holds lies over it
      const other = isOther(c, box);
      // Its buttons are there only while all of it is in sight: none can be pressed at the edge, under a band, or with a key from outside.
      const [bx, by, wide] = [(c.x - half(m) + one(m, 'card-pad')) * m.k + m.tx, (c.y + c.askY) * m.k + m.ty, 2 * (half(m) - one(m, 'card-pad')) * m.k];
      const shut = !canAnswer(m, c, bx, by, bx + wide, by + high * m.k, covered.current);
      close(box, id, shut);
      box.style.opacity = String(m.isles ? Math.min(seen, c.vis) : seen); // it fades with its card when another task is on
      // Its words go where a band begins, as those of the canvas; at the sides they stay while he moves the map.
      const [x0, x1] = [bx, bx + wide].map((x) => (closes(m) ? x : clamp(x, 0, m.VW))) as [number, number];
      const cut = !!c.shut || !!c.begins || (isLoose(m) && !isClear(m, x0, by, x1, by + high * m.k, 0));
      // It comes into sight once its card has grown round it: before, it would lie over the next one.
      if (c.mute) delete box.dataset.stood;
      const waits = !box.dataset.stood && (!c[c.folded ? 'askF' : 'askH'] || (c.h! < c.t!.h && by + high * m.k > (c.y + c.h! / 2) * m.k + m.ty));
      if (!waits) box.dataset.stood = 'true';
      box.style.visibility = seen < 0.02 || other || cut || waits || c.mute || (m.isles && c.vis < 0.02) ? 'hidden' : '';
      if (!other) hasButtons(m, c, high, more);
    }
    const named = m.naming && m.bunches.find((b) => b.id === m.naming!.id);
    if (named) m.naming!.el.style.transform = `translate(${Math.min(...named.chats.map((c) => c.x - half(m))) * m.k + m.tx - 9}px,${(named.frame.y + m.head) * m.k + m.ty - 33}px)`;
    const isle = m.naming && m.isles?.all.find((t) => t.id === m.naming!.id);
    if (isle) m.naming!.el.style.transform = `translate(${(isle.him.x + one(m, 'him-r')) * m.k + m.tx - m.naming!.el.offsetWidth}px,${isle.him.y * m.k + m.ty - 17}px)`;
    const other = m.isles ? m.isles.all.find((t) => t.other)! : m;
    if (sorter.current) {
      sorter.current.style.transform = `translate(${(other.him.x + one(m, 'him-r')) * m.k + m.tx}px,${other.him.y * m.k + m.ty + underName(m.k)}px)`; // below the words under it, also from afar
      const its = m.isles?.all.at(-1);
      sorter.current.style.visibility = its && (!isShown(its) || (onIsle(m) ?? its) !== its) ? 'hidden' : '';
    }
    for (const [id, el] of empties.current) {
      const t = m.isles?.all.find((x) => x.id === id);
      if (t) el.style.transform = `translate(${(t.him.x + one(m, 'him-r') + 80) * m.k + m.tx + 10}px,${t.him.y * m.k + m.ty}px) translateY(-50%)`;
      el.style.visibility = !t || (onIsle(m) ?? t) !== t || m.held?.into === id ? 'hidden' : '';
    }
    m.alive = true;
    setFree(isLoose(m));
    const [on, over] = [onIsle(m)?.id ?? null, m.held?.over ?? null];
    setTab((was) => (was.on === on && was.over === over ? was : { on, over }));
    setNames(canName(m));
    setEnd(endOf(m));
    setAway(m.near < 0.5);
    const per = `${Math.round(m.k * 100)} %`;
    if (size.current && size.current.textContent !== per) {
      size.current.textContent = per;
      size.current.setAttribute('aria-label', `Size ${per}`);
    }
    root.current?.toggleAttribute('data-cut', isCut(m));
    setFolds(m.chats.flatMap((c) => (c.folded ? [c.id] : [])).join());
    // Also while something on the map still moves: with chats at work it seldom comes to rest.
    const out = outside(m);
    setEdges((was) => (JSON.stringify(was) === JSON.stringify(out) ? was : out));
    const stands = !goes && !m.moving && m.still >= 11;
    const rests = stands && !m.trips.length;
    const comes = awaited.current && m.hits.some(([id]) => id === awaited.current);
    if (!stands || (m.isles && m.opened !== null && opens(m))) wake();
    else if (!rests) flyOn();
    else r.last = 0;
    if (m.isles && (rests || m.clock > placed.current.next)) keepPlaces(m);
    if (!rests && !comes) return;
    if (comes) awaited.current = null;
    // At rest, or when it is waited for: what the keyboard can go to stands where it is drawn.
    const at = new Map<string, [number, number, number, number]>();
    for (const [id, x, y, w, h] of [...m.hits, ...m.gone]) if (!at.has(id)) at.set(id, [x, y, w, h]);
    const next = readerOf(m).flatMap(({ id, name }): Reached[] => {
      const b = at.get(id);
      return b ? [{ id, name, x: b[0], y: b[1], w: b[2], h: b[3] }] : [];
    });
    setBodies((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The map stands and only something on its lines moves: the map is not laid out and painted again for that, until words arrive or
  // nothing is on its way any more.
  const flies = (now: number) => {
    const [m, r] = [model.current!, run.current];
    const clock = m.clock + (r.last ? Math.min(50, now - r.last) : 1000 / 60);
    const goOn = (q: { t0: number; ms: number }) => clock - q.t0 < q.ms;
    if (behind.current || arrives(m, clock) || !m.trips.some(goOn) || r.sharp !== (devicePixelRatio || 1)) return draws(now);
    [r.frame, r.last, m.clock] = [0, now, clock];
    [m.trips, r.comets] = [m.trips.filter(goOn), r.comets.filter(goOn)];
    r.sky.draw(lines.current!, r.comets, clock, r.sharp, r.sheet, m.VW, m.VH);
    flyOn();
  };
  // A fault in one frame leaves half a picture, or none. Then he holds nothing any more, the canvas is begun anew, and it is drawn again:
  // some times at once, and after that each time the map is woken.
  const step = useCallback((now: number) => {
    const [m, r, el] = [model.current!, run.current, canvas.current];
    const only = r.flies;
    r.flies = false;
    try {
      (only ? flies : draws)(now);
      r.faults = 0;
    } catch (e) {
      console.error('The map could not be drawn', e);
      release(m);
      m.hov = null;
      if (el) el.width = 0;
      r.sheet.forget();
      [r.dragged, r.last] = [false, 0];
      if (r.faults++ < 3) wake();
    }
  }, [draws]); // eslint-disable-line react-hooks/exhaustive-deps
  const wake = useCallback(() => {
    run.current.flies = false;
    if (!run.current.frame) run.current.frame = requestAnimationFrame(step);
  }, [step]);
  const flyOn = () => {
    if (run.current.frame) return;
    run.current.frame = requestAnimationFrame(step);
    run.current.flies = true;
  };
  // While it opens it is drawn before the window shows it: with the size of its window, and with all questions measured in their
  // cards. So the first picture is the one it rests in.
  const drawAtOnce = () => {
    const [m, r] = [model.current!, run.current];
    if (!m.VW || behind.current || (r.drawn && !(m.auto && opens(m)))) return;
    const boxes = [...askers.current].flatMap(([id, box]) => m.chats.filter((c) => c.id === id).map((c) => [c, box] as const));
    const measured = () => boxes.map(([c, box]) => !isOther(c, box) && hasButtons(m, c, ...highOf(m, box), !r.drawn));
    for (let i = 0; i < 4 && measured().includes(true); i++);
    if (boxes.some(([c, box]) => isOther(c, box)) && r.tries++ < 4) return drawAgain();
    [r.drawn, r.tries] = [true, 0];
    cancelAnimationFrame(r.frame);
    r.flies = false;
    step(performance.now());
    r.last = 0; // the clock of the frames is another one
    root.current!.setAttribute('data-opens', ''); // until the next frame: what comes with this picture does not fade in
  };

  useLayoutEffect(() => {
    const css = getComputedStyle(root.current!);
    const g = canvas.current!.getContext('2d', { alpha: false })!;
    const measure = (s: string, f: string) => {
      g.font = f;
      return g.measureText(s).width;
    };
    if (!model.current) {
      const m = (model.current = newModel(valuesOf((n) => css.getPropertyValue(n)), measure, Date.now()));
      m.recalled = read(ROOM + project) as Recalled | null;
      const was = maps.get(project);
      if (was && !isLong(was.looked)) asLeft(m, was.m);
      maps.set(project, { m, looked });
      sized(m, root.current!.clientWidth, root.current!.clientHeight);
      run.current.shown = m.VW > 0;
    }
    const paintAll = () => {
      colours.current = coloursOf(root.current!);
      wake();
    };
    paintAll();
    const theme = new MutationObserver(paintAll);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    const dark = matchMedia('(prefers-color-scheme: dark)');
    dark.addEventListener('change', paintAll);
    const eye = new ResizeObserver(() => {
      const [m, el] = [model.current!, root.current!];
      if (!el.clientWidth || (m.VW === el.clientWidth && m.VH === el.clientHeight && run.current.shown)) return;
      sized(m, el.clientWidth, el.clientHeight);
      run.current.shown = true;
      resized(m);
      if (m.sel && covered.current) show(m, m.sel, covered.current);
      const { drawn } = run.current;
      flushSync(drawAgain);
      if (!drawn) return wake(); // it got a size only now, and was drawn with that
      // The browser has stretched the last picture to the new size already. This one takes its place before anybody sees that, with
      // the buttons and the words that lie over it.
      cancelAnimationFrame(run.current.frame);
      run.current.flies = false;
      flushSync(() => step(performance.now()));
      run.current.last = 0; // the clock of the frames is another one
    });
    eye.observe(root.current!);
    // The canvas is empty, or its letters are other ones: nothing on it counts any more.
    const anew = () => {
      run.current.sheet.forget();
      wake();
    };
    const el = canvas.current!;
    el.addEventListener('contextrestored', anew);
    void document.fonts?.ready.then(() => {
      forget();
      anew();
    });
    return () => {
      theme.disconnect();
      eye.disconnect();
      dark.removeEventListener('change', paintAll);
      el.removeEventListener('contextrestored', anew);
      cancelAnimationFrame(run.current.frame);
      run.current.frame = 0;
    };
  }, [wake, step]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- who is there, and what just happened ---------- */

  const seen = useRef({ app, transcripts, project });
  if (!sameHere(seen.current, { app, transcripts, project })) seen.current = { app, transcripts, project };
  const here = seen.current;
  const before = useRef<MapState | null>(null);
  const [left, reads] = [JSON.stringify(counts?.left ?? []), !!counts?.reads];
  const hasSorts = !!sorts;
  const take = useCallback(() => {
    const m = model.current!;
    const now = Date.now();
    const were = m.chats.length;
    const tasks = tasksOf(m);
    sync(m, { ...here, offline, keeps, guests: heard?.keeps, arranged, signs, saw, counts: { left: JSON.parse(left) as Id[], reads } }, now);
    if (were > m.chats.length) m.seen = null;
    if (m.isles && m.sorts !== hasSorts) m.isles.news = true; // its button comes or goes under a name
    m.sorts = hasSorts;
    m.joined = m.heard ? litBy(m, m.heard) : null;
    if (!were && m.chats.length && !m.auto) m.auto = true; // he moved an empty map
    // In its first moments it opens again with what came later, without a movement.
    if (m.VW && (!were !== !m.chats.length || (m.auto && opens(m)))) settle(m);
    else if (m.VW && were && tasks !== tasksOf(m)) {
      if (!tasks || !m.isles) allElsewhere(m);
      else if (m.fits) fitTo(m, 'all'); // all of it stays in sight
    } else if (m.VW && placed.current.anew && m.isles?.fresh) allAnew(m);
    if (!m.isles || m.isles.fresh) placed.current.anew = false;
    drawAgain();
    wake();
  }, [here, offline, keeps, heard?.keeps, arranged, signs, saw, left, reads, hasSorts, wake]);
  useLayoutEffect(take, [take]);
  // It opens anew only when something would stand elsewhere then: else zoom and place stay too.
  const anew = () => {
    if (!offline && !model.current!.heard && isPast(model.current!, { ...here, offline, keeps, arranged }, Date.now())) onAnew(project);
  };
  // Out of sight nothing moves under him, so there it does not matter whether somebody asks.
  useLooks(looked, shows, () => {
    const m = model.current!;
    if (!m.held && !m.naming) anew();
  });
  const beat = useRef(() => {});
  beat.current = () => {
    if (document.hidden || behind.current) return;
    run.current.sheet.forget(); // where a line goes over the edge of a place that was drawn again its smoothing can be a shade off
    take();
    if (shows && isLate(looked, isBusy(model.current!))) anew();
  };
  useEffect(() => {
    const timer = setInterval(() => beat.current(), BEAT);
    return () => clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    if (wasBehind.current && !isBehind) take();
    wasBehind.current = isBehind;
  }, [isBehind]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const was = before.current;
    before.current = here.app;
    if (!was || was === here.app || offline || document.hidden || !model.current!.alive) return;
    send(model.current!, events(was, here.app, Date.now(), here.transcripts));
    wake();
  }, [here, offline, wake]);

  // The sentence at the top left: the map steps aside for it.
  useLayoutEffect(() => {
    const [m, el, b] = [model.current!, top.current!, root.current!.getBoundingClientRect()];
    // A box whose words wrap is as wide as it may be; the ground behind it and the map go by the words.
    const words = document.createRange();
    words.selectNodeContents(el.firstElementChild!);
    const ends = [words, ...el.querySelectorAll('p > *')].map((w) => w.getBoundingClientRect().right);
    const a = el.getBoundingClientRect();
    const [right, bottom] = [Math.round(Math.max(...ends) - b.left), Math.round(a.bottom - b.top)];
    root.current!.style.setProperty('--head-right', `${right}px`);
    root.current!.style.setProperty('--head-low', `${bottom}px`);
    if (m.top.right === right && m.top.bottom === bottom) return;
    m.top = { right, bottom };
    m.step = { right: 0, below: false };
    m.recount = true;
    if (m.VW && (!m.alive || (m.auto && opens(m)))) settle(m);
    wake();
  });

  // What the tools below take of the map. Their words change with it, so it is looked at after each render.
  useLayoutEffect(() => {
    const m = model.current!;
    const was = m.foot;
    if (!toolsAre(m, foot.current!.offsetHeight)) return;
    if (m.foot > was && m.sel && covered.current && (m.auto || m.back)) show(m, m.sel, covered.current); // what he pressed stays clear of them, unless he moved the map since
    root.current!.style.setProperty('--foot-more', `${m.foot}px`);
    wake();
  });

  /* ---------- pointing, choosing, moving ---------- */

  const point = useCallback(
    (id: string | null, keyed = false) => {
      const m = model.current!;
      if (m.hov === id && m.keyed === keyed) return;
      [m.hov, m.keyed] = [id, keyed];
      wake();
    },
    [wake],
  );
  const call = useRef({ onOpen, onBlank, onBeyond, onMenu, onDrop, onGroup, onGround });
  call.current = { onOpen, onBlank, onBeyond, onMenu, onDrop, onGroup, onGround };
  const open = useCallback((id: string) => {
    const far = model.current!.far.find((f) => id === `beyond:${farKey(f)}`);
    if (far) return call.current.onBeyond?.(far.id);
    const m = model.current!;
    const some = m.byId.get(id.replace(/:all$/, ''));
    if (some?.is === 'chat' && some.asked) return (toggle(m, id), wake());
    const isle = isleBy(m, id);
    if (isle) return (toTask(m, isle), wake());
    const g = m.bunches.find((b) => BUNCH + b.id === id);
    if (g) {
      const at = root.current!.getBoundingClientRect();
      const from = document.activeElement as HTMLElement | null;
      const [x, y] = [Math.min(...g.chats.map((c) => c.x - half(m))), g.frame.y + 30];
      return call.current.onGroup?.(g.id, { x: at.left + x * m.k + m.tx, y: at.top + y * m.k + m.ty }, from?.dataset.reach === id ? from : null);
    }
    const t = thingOf(m, id);
    if (t) (bring(m, id), call.current.onOpen(t));
  }, [wake]);
  const menuAt = useCallback((id: string, x: number, y: number, from: HTMLElement | null) => {
    if (id.startsWith(BUNCH)) return call.current.onGroup?.(id.slice(BUNCH.length), { x, y }, from);
    const t = thingOf(model.current!, id.replace(TOLD, '')); // these lines have the menu of their card
    if (t) call.current.onMenu?.(t, { x, y }, from);
  }, []);
  const blank = useCallback(() => call.current.onBlank(), []);
  // The keyboard went to something that is out of sight.
  const pointKey = useCallback(
    (id: string | null) => {
      const m = model.current!;
      const h = id && isLoose(m) ? [...m.hits, ...m.gone].find((x) => x[0] === id) : undefined;
      if (h) {
        const [x, y] = [(h[1] + h[3] / 2) * m.k + m.tx, (h[2] + h[4] / 2) * m.k + m.ty];
        if (x < 40 || y < roof(m, h[1] * m.k + m.tx) + 40 || x > m.VW - 40 || y > low(m) - 100) {
          forHim(m);
          m.aim = [m.k, m.tx + m.VW / 2 - x, m.ty + m.VH / 2 - y];
        }
      }
      point(id, true);
    },
    [point],
  );

  const named = useRef<(t: Thing | null) => string | null>(idOf);
  named.current = (t) => idOf(t?.kind === 'task' ? leadOf(app, t.id) : t);
  const sel = named.current(opened);
  const stands = (opened?.kind === 'task' && !sel && app.tasks.find((t) => t.id === opened.id)?.suggestedBy) || null;
  useLayoutEffect(() => {
    const m = model.current!;
    const at = sel && (m.within.get(sel) ?? (m.byId.has(sel) ? sel : (trackWith(m, sel)?.id ?? sel))); // of one short question: the card of all of them; of an agent that does a job: that job
    if (at && at !== m.sel) bring(m, at);
    [m.sel, m.stands] = [at, stands];
    // Who was pressed unfolds; the one before folds up.
    const o1 = at ? m.byId.get(at) : undefined;
    const chat = o1?.is === 'agent' ? o1.chat : o1;
    if (chat?.is === 'chat' && chat.agents.length && m.unfolded !== chat.id) {
      m.unfolded = chat.id;
      m.seen = null;
      if (m.alive) recountRows(m); // before it unfolds: who stands in its list never shows beside it
    }
    m.joined = m.heard ? litBy(m, m.heard) : null;
    const asks = opened?.kind === 'heard';
    if (asks || !sideWidth) m.room = sideWidth; // out of sight it leaves all of the window to them
    if (at && sideWidth) show(m, at, sideWidth);
    else if (!at && !(asks && !m.heard)) unreveal(m); // until there is an answer the map stays as it is
    if (sideWidth && !asks) m.fills = true;
    wake();
  }, [sel, stands, sideWidth, opened?.kind === 'heard', wake]); // eslint-disable-line react-hooks/exhaustive-deps

  // Who heard the sentence that he asked about: all of them in sight, in what the answer leaves free; and back to where he looked.
  useLayoutEffect(() => {
    const m = model.current!;
    if (heard && !m.heard) light(m, heard);
    else if (heard) m.heard = heard;
    else unlight(m);
    m.joined = m.heard ? litBy(m, m.heard) : null;
    wake();
  }, [heard, wake]);

  useEffect(() => {
    const el = canvas.current!;
    const m = model.current!;
    // x, y: where the pointer is, on the page. gx, gy: what it took hold of, on the map. holds: he took something, and not the map.
    // over: it began on the buttons of a card. band: on the ground where the map ends. map: with the space bar or the middle button, so it is
    // the map that he takes, whatever is there.
    let space = false;
    let drag: { x: number; y: number; far: boolean; id: string | null; gx: number; gy: number; holds: boolean; over: boolean; band?: true; map?: true } | null = null;
    // Nothing he does to the page while he holds something may lose it: Escape puts it back, and so does whatever ends the drag.
    const letGo = () => {
      drag = null;
      release(m);
      run.current.dragged = false;
      el.style.cursor = '';
      wake();
    };
    const spot = (e: { clientX: number; clientY: number }): [number, number] => {
      const r = el.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const ground = (e: { clientX: number; clientY: number }): [number, number] => {
      const [sx, sy] = spot(e);
      return [(sx - m.tx) / m.k, (sy - m.ty) / m.k];
    };
    // What he holds stays under the pointer, also when the map goes on under it.
    const hand = () => {
      if (!drag || !m.held) return;
      const [x, y] = ground({ clientX: drag.x, clientY: drag.y });
      carry(m, m.held, { x: x - drag.gx, y: y - drag.gy }, { x, y });
    };
    // whole: the card, also where its count of those that finished, or what nobody told him, is pressed for itself.
    const pick = (e: MouseEvent, whole = false): string | null => {
      const [x, y] = ground(e);
      return m.hits.findLast(([id, hx, hy, w, h]) => !(whole && (id.startsWith('done:') || id.startsWith(TOLD))) && x >= hx && x <= hx + w && y >= hy && y <= hy + h)?.[0] ?? null;
    };
    // Near the edge of the window the map goes along, for as long as he holds it there.
    run.current.along = () => {
      if (!drag || !m.held || !el.clientWidth) return false; // or another page is in front
      const [x, y] = spot({ clientX: drag.x, clientY: drag.y });
      if (m.isles && y < TABS) return false; // there are the tabs: he brings it to one of them
      if (!along(m, { x, y: m.isles && y < m.VH / 2 ? y - TABS : y }, m.VW - covered.current)) return false;
      hand();
      return true;
    };
    const on = <K extends keyof HTMLElementEventMap>(type: K, f: (e: HTMLElementEventMap[K]) => void) => el.addEventListener(type, f, { passive: false, signal: off.signal });
    const off = new AbortController();
    const isBand = (e: Event) => !!(e.target as HTMLElement).closest('.wings-band');
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) zoomAt(m, ...spot(e), byWheel(e.deltaY));
      else pan(m, -e.deltaX, -e.deltaY);
      if (m.held) {
        byHand(m);
        hand();
      }
      wake();
    };
    on('wheel', wheel);
    const press = (e: PointerEvent, over: boolean) => {
      const [gx, gy] = ground(e);
      drag = { x: e.clientX, y: e.clientY, far: false, id: pick(e, true), gx, gy, holds: false, over, ...((space || e.button === 1) && { map: true }) };
      if (drag.map) el.style.cursor = 'grabbing';
    };
    // The second press of a double click on a button of a card can come on the map, as the card gets smaller at once: it was not meant for it.
    let onButton: PressAt | null = null;
    // Nor was one that comes soon after a press on the words below the map, when they went from under the pointer.
    const isSecond = (e: MouseEvent) => isStray(onButton, { x: e.clientX, y: e.clientY, at: e.timeStamp, on: el }) || sameWay(slid.current, pressOf(e)) !== null;
    root.current!.addEventListener('pointerdown', (e) => {
      const button = (e.target as HTMLElement).closest('.wings-ask button');
      if (button) onButton = { x: e.clientX, y: e.clientY, at: e.timeStamp, on: button, stray: false };
    }, { capture: true, signal: off.signal });
    on('pointerdown', (e) => {
      if (e.button > 1 || e.ctrlKey || isSecond(e)) return; // ctrlKey: that is a right click
      press(e, false);
      el.setPointerCapture(e.pointerId);
    });
    const move = (e: PointerEvent) => {
      if (drag && !(e.buttons & (drag.map ? 5 : 1))) letGo(); // the button went up where nobody told us
      if (!drag) {
        const id = pick(e);
        el.style.cursor = space ? 'grab' : id ? 'pointer' : '';
        return point(id);
      }
      const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
      if (!drag.far && Math.abs(dx) + Math.abs(dy) <= 4) return;
      if (!drag.far) {
        el.setPointerCapture(e.pointerId);
        if (drag.id && call.current.onDrop && !m.offline && !drag.map) grab(m, drag.id);
        if (m.held) {
          m.opened = -Infinity; // what he moves something in has found its order
          m.dropped = null;
          drag.holds = true;
        }
      }
      drag = { ...drag, x: e.clientX, y: e.clientY, far: true };
      if (drag.holds && !m.held) return; // it was removed while he held it: the map stays where it is
      run.current.dragged = true;
      el.style.cursor = 'grabbing';
      const c = m.held && m.byId.get(m.held.id);
      const over = (m.isles && c?.is === 'chat' && !c.parent && m.joins.has(c.id) && document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest<HTMLElement>('[data-tab]')?.dataset.tab).find(Boolean)) || undefined;
      if (m.held) m.held.over = over;
      if (m.held) hand();
      else pan(m, dx, dy);
      wake();
    };
    on('pointermove', move);
    // A card that asks is full of buttons: it is taken by them too, once the pointer goes off with one. A press alone is theirs.
    const own = { signal: off.signal };
    const onCard = (e: PointerEvent) => e.target !== el && !!(e.target as HTMLElement).closest('.wings-ask') && !(e.target as HTMLElement).closest('input,textarea,.ov-whole,.ask-pop');
    root.current!.addEventListener('pointerdown', (e) => e.button < 2 && !e.ctrlKey && onCard(e) && press(e, true), own);
    root.current!.addEventListener('pointermove', (e) => e.target !== el && drag?.over && move(e), own);
    root.current!.addEventListener('pointerup', (e) => e.target !== el && drag?.over && (drag = null), own);
    // Under a band nothing can be pressed: it is as the ground there. What he drags or turns goes to the map.
    root.current!.addEventListener('wheel', (e) => isBand(e) && wheel(e), { ...own, passive: false });
    root.current!.addEventListener('pointerdown', (e) => {
      if (e.button || e.ctrlKey || !isBand(e) || isSecond(e)) return;
      press(e, false);
      drag = { ...drag!, id: null, band: true };
      el.setPointerCapture(e.pointerId);
    }, own);
    addEventListener('blur', () => drag && letGo(), own);
    on('pointerup', (e) => {
      const was = drag;
      drag = null;
      run.current.dragged = false;
      el.style.cursor = '';
      if (m.held) {
        const { held } = m;
        if (was && (held.over || !m.isles || spot(e)[1] >= TABS)) { // the row of tabs is no ground: beside a tab it goes back
          m.dropped = { id: held.id, places: placesOf(m), until: m.clock + 250 };
          call.current.onDrop?.(m, held);
        }
        return letGo();
      }
      if (!was || was.far || was.over || was.map) return;
      const id = was.band ? null : pick(e);
      if (call.current.onDrop && (e.shiftKey || e.metaKey) && id && m.joins.has(id)) {
        m.picked = new Set(m.picked.has(id) ? [...m.picked].filter((x) => x !== id) : [...m.picked, id]);
        return wake();
      }
      if (!id && m.picked.size) {
        m.picked = new Set();
        return wake();
      }
      if (id) open(id);
      else blank();
    });
    on('pointercancel', letGo);
    on('lostpointercapture', () => drag && letGo());
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (!m.held && !m.picked.size) || !el.clientWidth || (e.target as HTMLElement).closest?.('input,textarea,.ui-menu')) return;
      e.preventDefault();
      e.stopPropagation();
      if (m.held) return letGo();
      m.picked = new Set();
      wake();
    };
    addEventListener('keydown', key, { capture: true, signal: off.signal });
    // The space bar is his hand on the map, but not while something that takes it has the keyboard.
    addEventListener('keydown', (e) => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || !el.clientWidth) return;
      const at = e.target;
      if (!(at instanceof HTMLElement) || (at !== document.body && !root.current!.contains(at)) || at.closest('input,textarea,select,button,a,[contenteditable],[role=button],[role=menu],.ui-menu')) return;
      e.preventDefault();
      if (!space && !drag) el.style.cursor = 'grab';
      space = true;
    }, own);
    const noSpace = () => {
      if (space && !drag) el.style.cursor = '';
      space = false;
    };
    addEventListener('keyup', (e) => e.code === 'Space' && noSpace(), own);
    addEventListener('blur', noSpace, own);
    on('pointerleave', () => point(null));
    on('dblclick', (e) => {
      if (isSecond(e) || document.elementFromPoint(e.clientX, e.clientY)?.closest('.wings-band')) return;
      const o = m.byId.get(pick(e) ?? '') ?? trackAt(m, pick(e));
      if (o) goTo(m, o.x, o.y);
      wake();
    });
    // Also over the buttons of a card, but a field keeps the menu of the Mac.
    const right = (e: MouseEvent) => {
      const id = (e.target as HTMLElement).closest('input,textarea,.wings-top,.wings-tools,.wings-band') ? null : pick(e);
      if (id) menuAt(id, e.clientX, e.clientY, null);
      else if (e.target === el && call.current.onGround) {
        const [x, y] = spot(e);
        call.current.onGround({ x: e.clientX, y: e.clientY }, { x: (x - m.tx) / m.k, y: (y - m.ty) / m.k });
      } else return;
      e.preventDefault();
    };
    root.current!.addEventListener('contextmenu', right, { signal: off.signal });
    return () => {
      off.abort();
      run.current.along = () => false;
    };
  }, [point, open, blank, menuAt, wake]);

  const tools = useMemo(() => {
    const act = (f: (m: Model) => void) => {
      f(model.current!);
      wake();
    };
    return {
      fit: (way?: Fits) => act((m) => (way ? fitTo(m, way) : fit(m))),
      zoom: (by: number) => act((m) => zoomTo(m, by)),
      full: () => act((m) => zoomTo(m, 1 / (m.aim?.[0] ?? m.k))),
      slide: (edge: Edge) => act((m) => slideTo(m, edge)),
      stay: () => act((m) => stay(m, m.VW - covered.current)),
      anew: () => void (placed.current.anew = true),
      looks: () => seenNow(model.current!),
      goBack: (to: Seen) => act((m) => goBack(m, to)),
      focus: (what: string | Thing) => {
        const id = typeof what === 'string' ? what : named.current(what);
        if (!id) return;
        awaited.current = id;
        ask({ id });
        wake();
      },
      point: (id: Id | null) => act((m) => (m.points = id)),
      model: () => model.current!,
      draw: wake,
      back: () => {
        const did = fromTask(model.current!);
        if (did) wake();
        return did;
      },
      names: () => {
        act((m) => moreNames(m, m.VW - covered.current));
        drawAgain();
      },
      toNew: (id: Id) => act((m) => {
        const t = isleBy(m, BUNCH + id);
        if (t) toNew(m, t);
      }),
      show: (id: Id) => act((m) => {
        const o = m.byId.get(id) ?? trackAt(m, id);
        if (o) (bring(m, id), show(m, id, covered.current));
      }),
    };
  }, [wake]);
  useImperativeHandle(ref, () => tools, [tools]);

  /* ---------- what is HTML ---------- */

  const m = model.current;
  // With a chat open at the side the sentence keeps 24 px to it (values.css: it begins at 32, 600 20px).
  const tabs = m ? tabsOf(m) : [];
  const isThere = m && tab.on ? ({ id }: Reached) => isThereToPress(m, id) || isSmall(m, id) || !!isleBy(m, id) : () => true; // the keyboard finds nobody who is hidden
  const say = m ? topOf(m, counts, (s) => !sideWidth || 32 + m.measure(s, font(20, 600)) + 24 <= m.VW - sideWidth) : null;
  const isNarrow = !!m && sideWidth > 0 && m.VW - sideWidth >= 100 && m.VW - sideWidth < 400;
  const offers = !!counts?.tasks?.length; // suggested tasks wait for him: `more` names them, in the place of "No chat asks you"
  const many = (list: readonly { id: string }[], all: string) => () => open(list.length === 1 ? list[0]!.id : all);
  const asking: [Chat, ReactNode][] = m && wants ? m.chats.map((c): [Chat, ReactNode] => [c, wants(c.id, c.folded)]).filter(([, x]) => x) : [];
  for (const [c] of asking) c.inShort = wantsInShort?.(c.id) ?? '';
  if (m) buttonsOn(m, new Map(asking.map(([c, x]) => [c.id, (isValidElement(x) && x.key) || ''])));
  if (m) for (const c of m.chats) c.told = told?.(c.id) ?? null;
  const tells = m?.chats.flatMap((c) => (c.told ? [`${c.id} ${c.told.look} ${c.told.text}`] : [])).join('\n');
  useLayoutEffect(wake, [tells, wake]);
  useLayoutEffect(() => (m ? drawAtOnce() : undefined)); // the first render knows no chats yet
  return (
    <div ref={root} className="wings" data-free={free || undefined} style={{ '--covered': `${!m || m.VW - sideWidth < 100 ? 0 : sideWidth}px` } as CSSProperties}>
      <canvas ref={canvas} style={{ width: '100%', height: '100%' }} aria-hidden="true" />
      <div className="wings-comets" aria-hidden="true">
        <canvas ref={lines} />
      </div>
      <Reach ref={reach} bodies={bodies.filter(isThere)} asked={asked} opened={sel} onPoint={pointKey} onOpen={open} onMenu={menuAt} onBack={blank} />
      {asking.map(([c, x]) => (
        <Ask key={c.id} id={c.id} folded={c.folded} all={askers.current} wake={wake} show={tools.show}>
          {x}
        </Ask>
      ))}
      {tabs.length > 0 && (
        <TaskTabs
          tabs={tabs}
          on={tab.on}
          over={tab.over}
          room={m!.VW - (m!.VW - sideWidth < 100 ? 0 : sideWidth)}
          onPick={(id) => {
            const t = m!.isles?.all.find((q) => q.id === id);
            if (t) toTask(m!, t);
            else fromTask(m!);
            wake();
          }}
        />
      )}
      {(m?.isles?.all ?? []).filter((t) => !t.other && !t.roots.length && !t.older.length).map((t) => (
        <div key={t.id} className="wings-empty" ref={(el) => void (el ? empties.current.set(t.id, el) : empties.current.delete(t.id))}>
          {empty?.(t.id)}
          <span>Drop a card here</span>
        </div>
      ))}
      {sorts && <div ref={sorter} className="wings-sorts">{sorts}</div>}
      <div className="wings-band" data-at="top" />
      <div className="wings-band" data-at="foot" />
      <div ref={top} className="wings-top" role="status" data-covers>
        <h1>{say?.title}</h1>
        {m && say && (m.chats.length > 0 || offers) && (
          <p>
            {say.asks ? (
              <button className="c-link" data-is="asks" onClick={() => open(say.asks!.id)}>
                {say.asks.text}
              </button>
            ) : (
              !offline && !offers && !counts?.reads && say.rest && !say.limits && <span>{NOBODY_WAITS}</span>
            )}
            {say.ended && (
              <button className="c-link" data-is="asks" onClick={() => onOpen({ kind: 'chat', id: say.ended!.id })}>
                {say.ended.text}
              </button>
            )}
            {offers && more}
            {say.failed > 0 && (
              <button className="c-link" data-is="failed" onClick={many([...failedOnes(m), ...brokenOnes(m), ...brokenJobs(m)], 'failed')}>
                {say.failed} failed
              </button>
            )}
            {say.limits && <span>{say.limits}</span>}
            {say.hush && (
              <button className="c-link" onClick={() => open(say.hush!.id)}>
                {say.hush.text}
              </button>
            )}
            {say.silent && (
              <button className="c-link" onClick={many([...silentOnes(m), ...m.jobs.flatMap((t) => silentIn(m, t).map(() => t))], 'silent')}>
                {say.silent}
              </button>
            )}
            <ToSwitches project={project} />
            <LastOut m={m} onOpen={open} />
            {!offers && more}
            {m.farMore > 0 && onMessages && (
              <button className="c-link" onClick={onMessages}>
                {m.farMore === 1 ? '1 more talk' : `${m.farMore} more talks`} with other projects
              </button>
            )}
          </p>
        )}
        {under}
        {litWithout && (
          <div className="wings-lit">
            <IconButton icon="back" label="Back" title="Back (Esc)" onClick={litWithout.onBack} />
            <button className="c-link" title="Show the side (⇧⌘B)" onClick={litWithout.onShow}>
              Who heard “{literal(litWithout.by)}”?
            </button>
          </div>
        )}
      </div>
      <div
        ref={foot}
        className="wings-tools"
        onClickCapture={(e) => {
          slid.current = e.detail ? slideAgain(model.current!, slid.current, pressOf(e)) : null; // 0: by keyboard
          if (!slid.current) return;
          e.stopPropagation();
          wake();
        }}
      >
        {wordsOf(edges, !!heard, isNarrow).map(({ edge, words, calls, is, whole }) => (
          <button
            key={edge}
            className="wings-edge"
            data-edge={edge}
            aria-label={whole}
            onClick={(e) => {
              slid.current = e.detail ? { edge, ...pressOf(e) } : null;
              tools.slide(edge);
            }}
          >
            {words}
            {calls && <span data-is={is}>{calls}</span>}
          </button>
        ))}
        {moreTools}
        <span className="wings-zoom">
          <Sizes size={size} on={() => (model.current!.fits ? 'all' : null)} hasOpen={!!sel} onPick={(way) => (way === 'full' ? tools.full() : tools.fit(way))} />
          <button disabled={end < 0} onClick={() => tools.zoom(0.8)} aria-label="Zoom out">
            −
          </button>
          <button onClick={() => tools.fit()}>Fit</button>
          <button disabled={end > 0} onClick={() => tools.zoom(1.25)} aria-label="Zoom in">
            +
          </button>
        </span>
        {m && names && (
          <button className="wings-names" style={{ visibility: away ? 'hidden' : undefined }} onClick={tools.names}>
            {m.names ? 'Show fewer names' : 'Show more names'}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

// The buttons of one card. They lie over the canvas; the card on it keeps the room for them.
function Ask({ id, folded, all, wake, show, children }: { id: Id; folded: boolean; all: Map<Id, HTMLElement>; wake(): void; show(id: Id): void; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    all.set(id, el.current!);
    const eye = new ResizeObserver(wake);
    eye.observe(el.current!);
    wake();
    return () => {
      eye.disconnect();
      all.delete(id);
    };
  }, [id, all, wake]);
  return (
    <div ref={el} className="wings-ask" data-folded={folded} onFocus={(e) => e.target.matches(':focus-visible') && show(id)}>
      {children}
    </div>
  );
}

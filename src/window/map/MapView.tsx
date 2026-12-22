// The map: the areas of one project, or a card for every task of all of them. It places what scene.ts says is there where
// layout.ts puts it, draws the lines, and pans, zooms and walks. The cards themselves are in AreaView.tsx and ChatCard.tsx;
// hand.ts has the pointer, and useArranged.ts what the user moved and grouped.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { accColor } from '../components/icons';
import { Button, Chip, Menu, type MenuItem } from '../components/parts';
import { useOpenTrail } from '../components/TrailButton';
import { Model, alternateModel, freeMoveAccount, taskRun, wantsTo } from '../model';
import { AreaView } from './AreaView';
import { FarAreas, FarCard, farChat, farOf, type FarZoom } from './FarView';
import { Group } from './GroupView';
import { MapTools } from './MapTools';
import { Chips, Legend, Lines, type Drawn } from './TalkLines';
import { keepInSight, putDown, stillOn, wayInto, wayOut, type Spot } from './arrange';
import type { Act, Before, Run } from './desk';
import { glide, listen, pickUp, type InHand } from './hand';
import { betweenOf, middles, placeMap, sceneOf, type Board, type GroupBox, type Rect } from './layout';
import { round, route, type Scene } from './lines';
import { isFresh, keepLook, keepOrder, keepPlace, lookOf, orderOf, placeOf, readUnfolded, toggled } from './places';
import { farScene, placeFar, type FarBoard } from './projects';
import { areasOf, farBand, linksOf, mapAreas, pairOf, ranked, signOf, stateOf, talksOf, wantOf, type AreaData, type Link, type Talk } from './scene';
import { useArranged } from './useArranged';
import { EDGE, MARGIN, START, fit, near, reveal, step, within, type Dir, type Room, type View } from './view';
import './map.css';
import './arrange.css';

export interface MapProps {
  model: Model;
  view: string;
  room: number; // the width the map is laid out for: the window without the tree, whatever else is open
  sel: string | null;
  only: Id | null;
  folded: ReadonlySet<string>; // the areas that are slim
  opened: ReadonlySet<string>; // the ones the user opened, which stay so
  quiet: ReadonlySet<string>; // the ones in which nothing goes on
  ready: ReadonlyMap<Id, string>; // tasks that are ready to merge or to push, in words
  foldEvent: { key: string; seq: number; all: number }; // the last area folded or opened by hand
  zoomCmd: { dir: 'in' | 'out' | 'fit' | 'undo'; seq: number } | null; // a key of the window
  overlay: number; // width the side panel covers, when it floats over the map
  fitKey: number; // changes when another view shows
  showKey: number; // changes when the user opens a chat: its card comes into view
  liveMessageId: Id | null;
  toast: React.ReactNode;
  run: Run;
  onUndoable(text: string, undo: () => Promise<boolean>): void; // says what was done, with a button that takes it back; false: it could not
  list: boolean; // the list of all chats is open beside it
  onList(): void;
  onTree(shut: (() => void) | null): void; // all the agents of a chat were unfolded: how to fold them again
  onOver(over: boolean): void; // the pointer is over the map: nothing folds now
  onOpenChat(id: Id): void;
  onOpenAgent(chatId: Id, agentId: Id | null): void; // one of its agents, or all of them
  onFullChat(id: Id): void; // double-click: the chat full size
  onPickMsg(id: Id): void;
  onPickTask(id: Id): void;
  onToggleFold(key: string, all?: boolean): void;
  onNewChatIn(taskId: Id): void; // from a task
  onGo(projectId: Id): void;
  onGoTask(projectId: Id, taskId: Id): void;
  onStopTask(id: Id): void;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartSuggested(id: Id): void;
  onDismissSuggested(id: Id): void;
  onAnswer(chatId: Id, requestId: string, allow: boolean): void;
  onStop(chatId: Id): void; // a chat that is stuck
  onRestart(chatId: Id): void; // a crashed chat's CLI starts again
  onMove(chatId: Id, accountId: Id): void; // moves a chat at its limit to another free account
  onSwitchModel(chatId: Id, model: string): void; // switches a model-limited chat to another model on the same account and continues
  onRules(chatId: Id): void; // opens Settings, where the user chooses what chats do at a limit
  onRemove(chatId: Id): void;
  onContinue(chatId: Id): void; // a found chat goes on in the app
  onBlank(): void;
}

// What the cards can do, the same object in every draw: a card draws again only when it shows something new.
export interface MapActs {
  open(c: Chat): void;
  full(c: Chat): void;
  menu(e: React.MouseEvent, c: Chat): void;
  areaMenu(e: React.MouseEvent, a: AreaData): void;
  groupMenu(e: React.MouseEvent, g: GroupBox): void;
  rename(groupId: Id, name: string | null): void; // null: it begins
  agent(c: Chat, agentId: Id): void;
  foldAgents(c: Chat, group: Id): void;
  answer(c: Chat, requestId: string, allow: boolean): void;
  stop(c: Chat): void;
  restart(c: Chat): void;
  move(c: Chat, accountId: Id): void;
  switchModel(c: Chat, model: string): void;
  rules(c: Chat): void;
  message(id: Id): void;
  fold(key: string, all?: boolean): void;
  showAll(key: string): void;
  task(id: Id): void;
  newChat(taskId: Id): void;
  startTask(id: Id): void;
  dismissTask(id: Id): void;
}

const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion:reduce)').matches;
const NONE: readonly Id[] = [];
const LEAST_TEXT = 12; // px on the screen
const FAR = LEAST_TEXT / 14; // smaller than this the text of a card is too small to read: the map is seen from far
const SMALL = LEAST_TEXT / 13; // smaller than this its small text is as large as the other
const BIGGEST = 1.6;
const GLIDE = 200; // ms

// An area that did not change is the same object: it is not drawn again.
function keepSame(was: Board | undefined, board: Board): Board {
  if (!was) return board;
  const before = new Map(was.areas.map((a) => [a.key, a]));
  return { ...board, areas: board.areas.map((a) => (JSON.stringify(a) === JSON.stringify(before.get(a.key)) ? before.get(a.key)! : a)) };
}

export function MapView(props: MapProps) {
  const { model, view, sel, only, overlay, room, folded } = props;
  const mapRef = useRef<HTMLElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const farRef = useRef<HTMLDivElement>(null);
  const farZoom = useRef<FarZoom>(null);
  const flyRef = useRef<SVGGElement>(null);
  const openTrail = useOpenTrail();
  // hold: what is chosen stays in view when something beside the map opens or grows, until the user moves the map.
  // back: where the map was before a chat was chosen; null: the user moved it since. fitted: all of it shows, as the user asked.
  const t = useRef<View & { hold: boolean; back: View | null; far: boolean; fitted: boolean }>({ ...START, hold: false, back: null, far: false, fitted: false });
  const drawn = useRef<View & { raf: number }>({ ...START, raf: 0 }); // what the screen shows, on its way there
  const percent = useRef<HTMLButtonElement>(null);
  const inHand = useRef<InHand | null>(null); // what the user drags: the map stands still under it
  const [drops, setDrops] = useState(0);
  const [naming, setNaming] = useState<Id | null>(null); // the group whose name is typed
  const [made, setMade] = useState<{ id: Id; task?: string } | null>(null); // a group that is new, and the task it is for
  const [box, setBox] = useState<Room>({ width: 0, height: 0 });
  const [unfolded, setUnfolded] = useState(readUnfolded);
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set());
  const [turn, setTurn] = useState(0); // counts how often the map is to be put in order
  const show = useRef<{ all?: boolean; agents?: Id; group?: Id }>({}); // what comes into view with the next layout
  const shows = useRef(true);
  const looked = useRef<(back: boolean) => void>(() => {});
  const [menu, setMenu] = useState<{ x: number; y: number; label: string; items: MenuItem[]; from: Element | null } | null>(null);

  useLayoutEffect(() => {
    const el = mapRef.current!;
    const look = () => {
      const b = { width: el.clientWidth, height: el.clientHeight };
      const on = !!b.width && !!b.height; // else it is hidden under a full-size chat or behind Home
      if (on !== shows.current) looked.current(on);
      shows.current = on;
      if (on) setBox((o) => (o.width === b.width && o.height === b.height ? o : b));
    };
    look(); // before the first picture
    const ro = new ResizeObserver(look);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The part of the map that no panel covers.
  const area = useMemo<Room>(() => ({ width: box.width - overlay > 280 ? box.width - overlay : box.width, height: box.height }), [box, overlay]);

  /* ---------- what is where ---------- */

  const project = model.project(view);
  const areas = useMemo(() => (project ? areasOf(model, project) : []), [model, project]);
  const chosen = sel && model.chat(sel) ? sel : null;
  const input = useMemo(() => mapAreas(model, areas, folded, showAll, unfolded, chosen), [model, areas, folded, showAll, unfolded, chosen]);
  const inputKey = JSON.stringify(input);
  const last = useRef<{ view: string; seq: string; board?: Board }>({ view: '', seq: '' });
  // The map is put in order for this window; a list that opens under it changes nothing.
  const seq = `${turn} ${props.foldEvent.all} ${Math.round(room / 100)} ${Math.round(innerHeight / 100)}`;
  const holds = last.current.view === view ? last.current.seq === seq : isFresh(view);
  const mine = useArranged(model, project, props.run, (to) => hands.current.standAs(to));
  const { arranged } = mine;
  const arrangedKey = JSON.stringify(arranged);
  const measured = box.height > 0;
  const board = useMemo(() => {
    if (inHand.current && last.current.board && last.current.view === view) return stillOn(last.current.board, input);
    const b = keepSame(last.current.view === view ? last.current.board : undefined, placeMap(input, { width: room, height: box.height || innerHeight }, arranged, placeOf(view).kept ?? { ...EMPTY, order: orderOf(view) }, holds));
    if (!measured) return b; // nobody sees this one: how high the map is comes right after it
    last.current = { view, seq, board: b };
    keepPlace(view, { kept: b.kept });
    return b;
  }, [inputKey, room, view, seq, arrangedKey, measured, drops]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (project) keepOrder(view, board.kept.order);
  }, [board.kept.order.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // A map nobody saw for a while is put in order when it comes back.
  looked.current = (back) => {
    if (back && !isFresh(view)) setTurn((n) => n + 1);
    keepPlace(view, {});
  };
  useEffect(() => {
    const seen = () => shows.current && looked.current(!document.hidden);
    document.addEventListener('visibilitychange', seen);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      keepPlace(view, {});
    };
  }, [view]);

  // All projects: a band each, with a card for every task or chat.
  const bands = useMemo(() => (project ? [] : model.projects.map((p) => ({ p, areas: ranked(model, areasOf(model, p)) }))), [model, project]);
  const bandKey = JSON.stringify(bands.map(({ p, areas: l }) => farBand(model, p.id, l, props.quiet, showAll.has(p.id))));
  const farBoard = useMemo(() => {
    const b = placeFar(JSON.parse(bandKey), room, placeOf('all').far, holds);
    if (!project) keepPlace('all', { far: b.shown });
    return b;
  }, [bandKey, room, seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const size = project ? board : farBoard;

  const act = useRef<MapActs>(null as unknown as MapActs);
  const unfoldedNow = useRef(unfolded);
  unfoldedNow.current = unfolded;
  const now = useRef(props);
  now.current = props;
  const toggleAll = (key: string) => {
    if (showAll.has(key)) setTurn((n) => n + 1);
    setShowAll(new Set(showAll.has(key) ? [...showAll].filter((k) => k !== key) : [...showAll, key]));
  };

  const toggle = useRef(toggleAll);
  toggle.current = toggleAll;

  const trees = board.areas.some((x) => Object.keys(x.trees).length);
  useEffect(() => {
    if (!trees) now.current.onTree(null); // also when its agents left with the next message
  }, [trees]);

  /* ---------- the lines ---------- */

  const picked = sel?.startsWith('m#') ? model.exchange(sel.slice(2)) : undefined;
  const isPicked = (x: Talk) => !!picked && [picked.ask?.id, picked.answer?.id].includes(x.message.id);
  const talks = talksOf(model, project?.id ?? null, chosen);
  const areaOf = useMemo(() => new Map([...areas, ...bands.flatMap((b) => b.areas)].flatMap((a) => a.chats.map((c) => [c.id, a.key]))), [areas, bands]);
  const cards = useMemo<Record<string, Rect>>(() => Object.assign({}, ...board.areas.map((a) => a.cards)), [board]);
  // Between a chat and its manager the line that is there carries it.
  const bosses = useMemo(() => new Map([...board.areas.flatMap((a) => a.boss), ...board.links].map((l) => [pairOf(l.from, l.to), l])), [board]);
  const links = project ? linksOf(talks, (id) => areaOf.get(id), chosen) : [];
  const linkKey = JSON.stringify(links.map((l) => [l.key, l.talks[0]!.from, l.talks[0]!.to]));
  const ways = useMemo(() => waysOf(board, links, bosses), [board, bosses, linkKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const lines: Drawn[] = links.flatMap((l, i) => (ways[i] ? [{ link: l, pts: ways[i], color: accColor(model.account(model.chat(l.talks[0]!.from)!.accountId)), icon: model.account(model.chat(l.talks[0]!.from)!.accountId).look.icon, by: model.chat(l.talks[0]!.from)!.name, hot: l.talks.some(isPicked) }] : []));
  const farLines = useLines(useMemo(() => farScene(farBoard), [farBoard]), project ? [] : talks, (id) => (farBoard.cards[id] ? id : areaOf.get(id)));

  /* ---------- moving it ---------- */

  // Near and far are never seen together, and each has its text at the size it needs in every picture on the way.
  const draw = (v: View) => {
    const w = worldRef.current;
    if (!w) return;
    Object.assign(drawn.current, { scale: v.scale, tx: v.tx, ty: v.ty });
    // Between near and far there is a step: one look does not come and go while the fingers rest on it.
    const far = v.scale < (t.current.far ? FAR + 0.03 : FAR - 0.001);
    t.current.far = far;
    w.toggleAttribute('data-far', far);
    w.toggleAttribute('data-small', v.scale < SMALL);
    if (far || !project) farRef.current?.style.setProperty('--k', String(1 / Math.min(1, v.scale)));
    if (far) farZoom.current?.to(v.scale);
    if (!project) w.style.setProperty('--least', `${(LEAST_TEXT / Math.min(1, v.scale)).toFixed(1)}px`);
    w.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.scale})`;
    if (percent.current) percent.current.textContent = `${Math.round(v.scale * 100)} %`;
  };
  const move = (ease: boolean) => {
    cancelAnimationFrame(drawn.current.raf);
    const to = { scale: t.current.scale, tx: t.current.tx, ty: t.current.ty };
    keepLook(view, { ...to, fitted: t.current.fitted }, area);
    if (!ease || still || document.hidden) return draw(to);
    const from = { ...drawn.current };
    const at = performance.now();
    const go = (now: number) => {
      const q = Math.min(1, Math.max(0, now - at) / GLIDE);
      draw(step(from, to, 1 - (1 - q) ** 2));
      if (q < 1) drawn.current.raf = requestAnimationFrame(go);
    };
    drawn.current.raf = requestAnimationFrame(go);
  };
  useEffect(() => () => cancelAnimationFrame(drawn.current.raf), []);

  const rectOf = (key: string): Rect | undefined => {
    const id = key.startsWith('t:') ? key.slice(2) : key;
    if (!project) return farBoard.cards[id] ?? farBoard.cards[areaOf.get(id) ?? ''];
    const a = board.areas.find((x) => x.key === (areaOf.get(id) ?? id));
    if (!a || a.key === id) return a;
    return a.h * t.current.scale <= area.height - 32 && a.w * t.current.scale <= area.width - 32 ? a : a.cards[id];
  };
  // No further than a corner of the work stays in sight.
  const hold = (to: View, b: Board = board): View => (project ? keepInSight(to, [...b.areas, ...b.groups], area) : within(to, size, area));
  const before = useRef<{ view: string; fitKey: number; sel: string | null; showKey: number; foldSeq: number; area: Room; seq: string }>(undefined);
  useLayoutEffect(() => {
    const was = before.current;
    if (!area.width || (inHand.current && was?.view === view)) return;
    const v = t.current;
    before.current = { view, fitKey: props.fitKey, sel, showKey: props.showKey, foldSeq: props.foldEvent.seq, area, seq };
    const anew = !was || was.view !== view;
    let to: View = { scale: v.scale, tx: v.tx, ty: v.ty };
    if (anew) {
      const look = lookOf(view, area);
      v.fitted = look ? look.fitted : !!project;
      to = look && !look.fitted ? look : project ? fit(size, area) : START;
      v.back = null;
    }
    const shown = (s: string | null | undefined) => (s && !s.startsWith('m#') ? s : null);
    if (anew || was.sel !== sel || was.showKey !== props.showKey) {
      if (shown(sel)) {
        if (!anew && !shown(was?.sel)) v.back = { ...to };
        v.hold = true;
      } else if (was && shown(was.sel) && v.back) {
        to = v.back;
        v.back = null;
      }
    }
    if (!anew && was.foldSeq !== props.foldEvent.seq) {
      const opened = board.areas.find((a) => a.key === props.foldEvent.key && !a.slim);
      if (opened) to = reveal(to, opened, area);
      v.back = null;
    }
    const { all, agents, group } = show.current;
    show.current = {};
    // What showed whole still does in a window of another size, and once the map is in another order.
    if (all || (v.fitted && !anew && !shown(sel) && (was.area !== area || was.seq !== seq))) to = fit(size, area);
    const tree = agents && board.areas.find((a) => a.trees[agents])?.trees[agents];
    if (tree) to = reveal(to, tree, area);
    const frame = group && board.groups.find((g) => g.id === group);
    if (frame) to = reveal(to, frame, area);
    const at = shown(sel) && v.hold ? rectOf(sel!) : undefined;
    if (at) to = reveal(to, at, area);
    to = hold(to);
    if (!anew && to.scale === v.scale && to.tx === v.tx && to.ty === v.ty) return;
    Object.assign(v, to);
    move(!anew);
  }, [board, farBoard, area, view, sel, props.fitKey, props.showKey, props.foldEvent.seq, drops]); // eslint-disable-line react-hooks/exhaustive-deps

  // The user moves it: it stays where they put it.
  const put = (to: View, ease: boolean) => {
    Object.assign(t.current, hold(to), { hold: false, back: null, fitted: false });
    move(ease);
  };
  const zoom = (f: number, x = area.width / 2, y = area.height / 2, ease = true) => {
    const v = t.current;
    const least = Math.min(0.5, fit(size, area).scale);
    const scale = Math.max(least, Math.min(BIGGEST, v.scale * f));
    put({ scale, tx: x - ((x - v.tx) * scale) / v.scale, ty: y - ((y - v.ty) * scale) / v.scale }, ease);
  };
  const fitAll = () => {
    Object.assign(t.current, { hold: false, back: null, fitted: true });
    show.current = { all: true };
    setTurn((n) => n + 1);
  };
  useEffect(() => {
    if (!props.zoomCmd) return;
    if (props.zoomCmd.dir === 'fit') fitAll();
    else if (props.zoomCmd.dir === 'undo') void undo();
    else zoom(props.zoomCmd.dir === 'in' ? 1.25 : 1 / 1.25);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.zoomCmd?.seq]);

  /* ---------- arranging it ---------- */

  // Puts an area or a group down, by hand or from a menu; what is in the way steps aside. False: it left meanwhile.
  const place = (id: string, to: Spot, into: string | null): boolean => {
    const group = board.groups.some((g) => g.id === into) ? into : null;
    const act = putDown(board, arranged.placed, id, to, group);
    if (!act || !worldRef.current || !(areas.some((a) => a.key === id) || arranged.groups.some((g) => g.id === id))) return false;
    const name = areas.find((a) => a.key === id)?.name;
    const said = id in act.tasks! && (group ? `${name} is now in ${board.groups.find((g) => g.id === group)?.name}` : `${name} is in no group now`);
    glide(worldRef.current);
    mine.put(act, board.kept, said || undefined);
    return true;
  };
  // As it stood before something: also what the app itself had put somewhere.
  const standAs = (to: Before) => {
    keepPlace(to.projectId, { kept: to.kept });
    if (to.view) keepLook(to.projectId, { ...to.view, fitted: false }, area);
    if (to.projectId !== view || !worldRef.current) return;
    glide(worldRef.current);
    if (to.view) put(to.view, true);
  };
  const undo = (which?: Act): Promise<boolean> => {
    if (inHand.current) return Promise.resolve(false);
    const { scale, tx, ty } = t.current;
    const elsewhere = which && which.projectId !== view;
    const was = mine.undo((elsewhere ? placeOf(which.projectId).kept : board.kept) ?? EMPTY, elsewhere ? undefined : { scale, tx, ty }, which);
    if (!was) return Promise.resolve(true);
    standAs(was.to);
    return was.done;
  };
  const tidyUp = () => {
    const { scale, tx, ty } = t.current;
    const done = mine.tidy(board.kept, { scale, tx, ty });
    fitAll();
    void done.then((act) => act && props.onUndoable('Put in the order of the app', () => hands.current.undo(act)));
  };
  // An empty one, or one around a task where it stands.
  const newGroup = (task?: string) => void mine.make().then((g) => setMade({ id: g.id, task }), () => {});
  useEffect(() => {
    const g = board.groups.find((x) => x.id === made?.id);
    if (!g) return;
    setMade(null);
    const of = board.areas.find((a) => a.key === made!.task);
    if (of) {
      show.current = { group: g.id }; // its name is above the task
      place(of.key, of, g.id);
      setNaming(g.id);
      return;
    }
    // With the tasks one can drag into it.
    const v = t.current;
    const whole = board.w * v.scale <= area.width - 2 * EDGE && board.h * v.scale <= area.height - MARGIN.top - MARGIN.foot;
    if (whole) put(reveal(v, g, area), true);
    else fitAll();
    setTimeout(() => setNaming(g.id), GLIDE + 50); // a field that goes out of sight on the way would lose the keys
  }, [made, board]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = { put, zoom, place, undo, standAs, newGroup, rename: (id: Id, name: string) => mine.rename(id, name, board.kept), removeGroup: (id: Id) => mine.remove(id, board.kept), board, area };
  const hands = useRef(latest);
  hands.current = latest;

  useEffect(
    () =>
      listen(mapRef.current!, {
        view: () => t.current,
        pan: (tx, ty) => hands.current.put({ ...t.current, tx, ty }, false),
        zoom: (by, x, y) => hands.current.zoom(by, x, y, false),
        lift: (id) => {
          move(false);
          inHand.current = pickUp(worldRef.current!, hands.current.board, id);
          return !!inHand.current;
        },
        carry: (by, pointer) => inHand.current?.carry(by, pointer),
        drop: (back) => {
          const { id, end } = inHand.current!;
          const { to, group } = end();
          inHand.current = null;
          setDrops((n) => n + 1); // what came meanwhile shows now
          if (back || !hands.current.place(id, to, group)) for (const el of worldRef.current?.querySelectorAll('.held') ?? []) el.classList.remove('held');
        },
      }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // A dot flies along the line of a message that just arrived.
  useEffect(() => {
    const m = still ? undefined : model.messages.find((x) => x.id === props.liveMessageId && Date.now() - Date.parse(x.at) < 5000); // else the map was hidden when it came
    const ends = m && [`${m.from} ${m.to}`, `${m.to} ${m.from}`, ...[[m.from, m.to], [m.to, m.from]].map((x) => x.map((id) => areaOf.get(id)).join(' '))];
    const p = ends?.map((k) => worldRef.current?.querySelector<SVGPathElement>(`.near [data-p="${CSS.escape(k)}"]`)).find((x) => x);
    if (!m || !p || !flyRef.current) return;
    const back = ![ends![0], ends![2]].includes(p.dataset.p);
    const len = p.getTotalLength();
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('r', '5');
    dot.setAttribute('fill', accColor(model.account(model.chat(m.from)?.accountId ?? '')));
    flyRef.current.append(dot);
    const t0 = performance.now();
    let raf = 0;
    const step = (at: number) => {
      const q = Math.max(0, Math.min(1, (at - t0) / 1300));
      const z = q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2;
      const pt = p.getPointAtLength(len * (back ? 1 - z : z));
      dot.setAttribute('cx', String(pt.x));
      dot.setAttribute('cy', String(pt.y));
      if (q < 1) raf = requestAnimationFrame(step);
      else dot.remove();
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      dot.remove();
    };
    // only when a new message arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.liveMessageId]);

  /* ---------- the keyboard ---------- */

  // One card at a time takes Tab; the arrows go on from it.
  const layer = () => worldRef.current!.querySelector(`.${project && !t.current.far ? 'near' : 'far'}`)!;
  const stops = () => [...layer().querySelectorAll<HTMLElement>('[data-at]')];
  useEffect(() => {
    const all = stops();
    if (all.length && !all.some((e) => e.tabIndex === 0)) all[0]!.tabIndex = 0;
  });
  const onFocus = (e: React.FocusEvent) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-at]');
    if (!el) return;
    for (const x of worldRef.current!.querySelectorAll<HTMLElement>('[data-at][tabindex="0"]')) x.tabIndex = -1;
    el.tabIndex = 0;
    const at = el.matches(':focus-visible') && rectOfStop(el.dataset.at!);
    if (!at) return;
    Object.assign(t.current, reveal(t.current, at, area));
    move(true);
  };
  const rectOfStop = (at: string): Rect | undefined => (project ? (t.current.far ? undefined : cards[at]) ?? board.areas.find((a) => a.key === at) : farBoard.cards[at]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || (e.target as Element).closest('input,textarea,.ui-dots,.ask-pop')) return;
    if (e.key === '+' || e.key === '=') zoom(1.25);
    else if (e.key === '-') zoom(1 / 1.25);
    else if (e.key === '0') fitAll();
    else {
      const dir = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, Dir>)[e.key];
      const all = dir ? stops() : [];
      if (!all.length) return;
      const from = (e.target as Element).closest<HTMLElement>('[data-at]')?.dataset.at;
      const c = project && model.chat(from);
      const kin = dir === 'up' ? c?.parentId : dir === 'down' ? model.kids(from ?? '').find((k) => cards[k.id])?.id : null;
      const rects = Object.fromEntries(all.flatMap((x) => (rectOfStop(x.dataset.at!) ? [[x.dataset.at!, rectOfStop(x.dataset.at!)!]] : [])));
      const to = !from ? all[0]!.dataset.at : kin && rects[kin] ? kin : near(rects, from, dir!);
      all.find((x) => x.dataset.at === to)?.focus({ preventScroll: true });
    }
    e.preventDefault();
    e.stopPropagation();
  };
  // The panel of a chat that was opened with the keyboard is closed: go on where one was.
  const lastSel = useRef(sel);
  useEffect(() => {
    const was = lastSel.current;
    lastSel.current = sel;
    if (sel || !was || (document.activeElement && document.activeElement !== document.body)) return;
    stops().find((e) => e.dataset.at === was)?.focus({ preventScroll: true });
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- what one can do ---------- */

  act.current ??= (() => {
    const go = (f: (p: MapProps) => void) => f(now.current);
    const whereOf = (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const from = (e.currentTarget as Element).matches('button') ? e.currentTarget : (e.target as Element).closest('button');
      // From the keyboard: under the button.
      const b = e.detail || !from ? null : from.getBoundingClientRect();
      return { x: b ? b.left : e.clientX, y: b ? b.bottom : e.clientY, from };
    };
    const popUp = (at: ReturnType<typeof whereOf>, label: string, items: (MenuItem | false | null | undefined)[]) => setMenu({ ...at, label, items: items.filter((x): x is MenuItem => !!x) });
    return {
      open: (c) => go((p) => p.onOpenChat(c.id)),
      full: (c) => go((p) => p.onFullChat(c.id)),
      menu: (e, c) => {
        const p = now.current;
        const next = c.state === 'account_limit' ? freeMoveAccount(p.model, c) : null;
        const alt = c.state === 'account_limit' && c.limitModel ? alternateModel(p.model, c) : null;
        const asks = (!c.found && p.model.infoOf(c).open[0]) || null;
        popUp(whereOf(e), `More of ${c.name}`, [
          { label: 'Open', onPick: () => p.onOpenChat(c.id) },
          asks && { label: 'Deny', title: `Wants to ${wantsTo(asks.tool)}`, onPick: () => p.onAnswer(c.id, asks.requestId, false) },
          { label: 'Full size', title: 'Or a double click on its card', onPick: () => p.onFullChat(c.id) },
          { label: 'What happened', title: 'What happened between its last order and the result', onPick: () => openTrail({ chatId: c.id }) },
          !!c.agents?.length && { label: 'Its agents', onPick: () => p.onOpenAgent(c.id, null) },
          c.found ? { label: c.closedAt ? 'Continue here' : 'Continue here…', title: c.closedAt ? 'Goes on with it in the app, on its real screen' : 'Shows the ways to go on here', onPick: () => (c.closedAt ? p.onContinue(c.id) : p.onOpenChat(c.id)) } : null,
          wantOf(p.model, c) === 'stuck' && !c.found && !c.openElsewhere && { label: 'Stop', title: 'Ends its turn. It keeps what it knew: write to it to go on.', onPick: () => p.onStop(c.id) },
          c.state === 'crashed' && { label: 'Restart', title: 'Starts its CLI again; the chat keeps what it knew', onPick: () => p.onRestart(c.id) },
          alt && { label: `Use ${alt.label}`, onPick: () => p.onSwitchModel(c.id, alt.id) },
          next && { label: `Move to ${next.name}`, onPick: () => p.onMove(c.id, next.id) },
          c.state === 'account_limit' && { label: 'Settings for limits', title: 'Choose what chats do when an account is full', onPick: () => p.onRules(c.id) },
          'line',
          { label: 'Remove', title: `Takes it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.`, onPick: () => p.onRemove(c.id) },
        ]);
      },
      areaMenu: (e, a) => {
        const p = now.current;
        const slim = p.folded.has(a.key);
        const task = a.kind === 'offer' ? null : a.task;
        const { groups } = hands.current.board;
        const own = groups.find((g) => g.tasks.includes(a.key));
        const at = whereOf(e);
        const into = () =>
          popUp(at, `A group for ${a.name}`, [
            ...groups.filter((g) => g !== own).map((g) => ({ label: g.name, onPick: () => void hands.current.place(a.key, wayInto(hands.current.board, g.id, a.key), g.id) })),
            groups.some((g) => g !== own) && 'line',
            { label: 'New group', onPick: () => hands.current.newGroup(a.key) },
          ]);
        popUp(at, `More of ${a.name}`, [
          task && { label: 'Task details', onPick: () => p.onPickTask(task.id) },
          task && { label: 'New chat', title: 'In this task', onPick: () => p.onNewChatIn(task.id) },
          task && taskRun(a.chats) === 'Stop' && { label: 'Stop everyone', title: 'Stops every chat in this task', onPick: () => p.onStopTask(task.id) },
          task && 'line',
          a.task && { label: 'Move into group…', title: 'Or drag it there by its title', onPick: into },
          own && { label: 'Take out of the group', title: `It is in ${own.name}`, onPick: () => void hands.current.place(a.key, wayOut(hands.current.board, a.key), null) },
          task && 'line',
          a.kind !== 'offer' && { label: slim ? 'Unfold' : 'Fold', onPick: () => p.onToggleFold(a.key) },
          a.kind !== 'offer' && { label: slim ? 'Unfold all tasks' : 'Fold all tasks', keys: slim ? '⌥⌘]' : '⌥⌘[', onPick: () => p.onToggleFold(a.key, true) },
        ]);
      },
      groupMenu: (e, g) =>
        popUp(whereOf(e), `More of ${g.name}`, [
          { label: 'Rename', title: 'Or a double click on its name', onPick: () => setNaming(g.id) },
          { label: 'Remove the group', title: 'Its tasks stay where they are', onPick: () => hands.current.removeGroup(g.id) },
        ]),
      rename: (id, name) => {
        setNaming(name === null ? id : null);
        if (name) hands.current.rename(id, name);
      },
      agent: (c, id) => go((p) => p.onOpenAgent(c.id, id)),
      foldAgents: (c, group) =>
        go((p) => {
          const next = toggled(unfoldedNow.current, p.model.app.chats, c.id, group);
          setUnfolded(next);
          if (next[c.id]?.includes(group)) show.current = { agents: c.id };
          else setTurn((n) => n + 1);
          if (!group) p.onTree(next[c.id] ? () => act.current.foldAgents(c, '') : null);
        }),
      answer: (c, requestId, allow) => go((p) => p.onAnswer(c.id, requestId, allow)),
      stop: (c) => go((p) => p.onStop(c.id)),
      restart: (c) => go((p) => p.onRestart(c.id)),
      move: (c, accountId) => go((p) => p.onMove(c.id, accountId)),
      switchModel: (c, modelId) => go((p) => p.onSwitchModel(c.id, modelId)),
      rules: (c) => go((p) => p.onRules(c.id)),
      message: (id) => go((p) => p.onPickMsg(id)),
      fold: (key, all) => go((p) => p.onToggleFold(key, all)),
      showAll: (key) => go(() => toggle.current(key)),
      task: (id) => go((p) => p.onPickTask(id)),
      newChat: (id) => go((p) => p.onNewChatIn(id)),
      startTask: (id) => go((p) => p.onStartSuggested(id)),
      dismissTask: (id) => go((p) => p.onDismissSuggested(id)),
    };
  })();

  const boxes = useMemo(() => new Map(board.areas.map((a) => [a.key, a])), [board]);
  // A task or chat on the map of all projects opens in its own; one seen from far comes near.
  const openFar = useCallback((key: string) => {
    const p = now.current;
    const task = p.model.task(key);
    if (p.view === 'all' && p.model.chat(key)) return p.onOpenChat(key);
    if (p.view === 'all') return task ? p.onGoTask(task.projectId, task.id) : p.onGo(key.slice(key.indexOf(':') + 1));
    const at = last.current.board?.areas.find((a) => a.key === key);
    if (!at) return;
    const { scale } = fit(at, hands.current.area);
    const { width, height } = hands.current.area;
    const near = Math.max(scale, SMALL); // near enough to be read
    hands.current.put({ scale: near, tx: width / 2 - (at.x + at.w / 2) * near, ty: Math.max(MARGIN.top, (height - at.h * near) / 2) - at.y * near }, true);
  }, []);
  const wide = area.width > 440; // room for all the tools
  const frames = project && board.groups.map((g) => <Group key={g.id} g={g} naming={naming === g.id} act={act.current} />);

  return (
    <main
      className="map"
      ref={mapRef}
      aria-label="Live map"
      onClick={props.onBlank}
      onPointerEnter={() => props.onOver(true)}
      onPointerLeave={() => props.onOver(false)}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
      <div className={'world' + (project ? '' : ' all')} ref={worldRef}>
        {project && (
          <div className="near" onClick={(e) => (e.target as Element).closest('button,footer') && e.stopPropagation()}>
            {frames}
            {areas.map((a) => {
              const b = boxes.get(a.key);
              return (
                b && (
                  <AreaView
                    key={a.key}
                    model={model}
                    a={a}
                    box={b}
                    sel={sel && (areaOf.get(sel) === a.key || sel === `t:${a.key}`) ? sel : null}
                    only={only}
                    showAll={showAll.has(a.key)}
                    ready={props.ready.get(a.key)}
                    unfolded={unfolded}
                    starting={props.starting.has(a.key)}
                    act={act.current}
                  />
                )
              );
            })}
            <svg className="lines">
              {[...board.areas.flatMap((a) => a.boss), ...board.links].map((l) => (
                <path key={`${l.from} ${l.to}`} className={'boss' + (chosen && (l.from === chosen || l.to === chosen) ? ' kin' : '')} data-p={`${l.from} ${l.to}`} d={round(l.pts)} />
              ))}
              <Lines all={lines} onPick={act.current.message} />
              <g ref={flyRef} />
            </svg>
            <Chips all={lines} board={board} now={model.now} onPick={act.current.message} />
          </div>
        )}
        <div
          className="far"
          ref={farRef}
          onClick={(e) => (e.target as Element).closest('button') && e.stopPropagation()}
          onContextMenu={(e) => {
            const a = areas.find((x) => x.key === (e.target as Element).closest<HTMLElement>('.far-area')?.dataset.at);
            if (a) act.current.areaMenu(e, a);
          }}
        >
          {frames}
          {project ? (
            <FarAreas model={model} areas={areas} boxes={boxes} ready={props.ready} isPicked={(at) => sel === `t:${at}` || (!!sel && areaOf.get(sel) === at)} zoom={farZoom} from={FAR} onOpen={openFar} />
          ) : (
            bands.map(({ p, areas: list }, i) => (
              <Band key={p.id} model={model} name={p.name} box={farBoard.bands[i]!} areas={list} showAll={showAll.has(p.id)} onGo={() => props.onGo(p.id)} onAll={() => toggleAll(p.id)} />
            ))
          )}
          {!project &&
            bands
              .flatMap((b) => b.areas)
              .flatMap((a) => [
                farBoard.cards[a.key] && <FarCard key={a.key} at={a.key} far={farOf(model, a)} rect={farBoard.cards[a.key]!} onOpen={openFar} />,
                ...a.chats.map((c) => farBoard.cards[c.id] && <FarCard key={c.id} at={c.id} far={farChat(model, c, a)} rect={farBoard.cards[c.id]!} onOpen={openFar} />),
              ])}
          <svg className="lines">
            {project ? (
              <>
                {board.links.map((l) => (
                  <path key={`${l.from} ${l.to}`} className="boss" d={round(l.pts)} />
                ))}
                <Lines all={lines.filter((l) => l.link.from !== l.link.to)} onPick={act.current.message} />
              </>
            ) : (
              talks.map((x, i) => farLines[i] && <Lines key={x.key} all={[{ link: { key: x.key, from: x.from, to: x.to, talks: [x], told: false }, pts: farLines[i], color: 'var(--second)', icon: 'circle', by: '', hot: isPicked(x) }]} onPick={act.current.message} />)
            )}
          </svg>
        </div>
      </div>
      {project && areas.length > 0 && area.width > 780 && <Legend signs={new Set(areas.flatMap((a) => [stateOf(model, a).is, ...a.chats.map((c) => signOf(model, c))]))} />}
      <MapTools percent={percent} covered={box.width - area.width} list={props.list} onList={wide ? props.onList : undefined} onNewGroup={wide && project && !project.found ? () => newGroup() : undefined} onTidy={wide && project ? tidyUp : undefined} onZoom={(by) => (by ? zoom(by) : fitAll())} onFull={() => zoom(1 / t.current.scale)} />
      {props.toast}
      {menu && (
        <Menu
          label={menu.label}
          items={menu.items}
          at={menu}
          onClose={(back) => {
            setMenu(null);
            if (back) (menu.from as HTMLElement | null)?.focus({ preventScroll: true });
          }}
        />
      )}
    </main>
  );
}

const EMPTY = { order: [], row: 0, places: {}, groupOf: {}, rooms: {}, shown: {}, saw: {} };

// Where each line runs: between two areas from edge to edge, within one from card to card. The first ones have the best ways.
function waysOf(board: Board, links: readonly Link[], bosses: ReadonlyMap<string, { from: string; pts: [number, number][] }>) {
  const middle = middles(board);
  const out: ReturnType<typeof route> = links.map(() => null);
  const put = (scene: Scene, of: readonly number[], pair: (l: Link) => Parameters<typeof route>[1][number]) => route(scene, of.map((i) => pair(links[i]!))).forEach((pts, n) => (out[of[n]!] = pts));
  const all = links.map((_, i) => i);
  const free = all.filter((i) => {
    const l = links[i]!;
    const boss = bosses.get(l.talks[0]!.key);
    if (boss) out[i] = boss.from === l.talks[0]!.from ? boss.pts : boss.pts.toReversed();
    return !boss;
  });
  const between = free.filter((i) => links[i]!.from !== links[i]!.to);
  if (between.length) put(betweenOf(board), between, (l) => [l.from, l.to, [middle(l.talks[0]!.from, l.from), middle(l.talks[0]!.to, l.to)]]);
  for (const a of board.areas) {
    const inside = free.filter((i) => links[i]!.from === a.key && links[i]!.to === a.key);
    if (inside.length && !a.slim) put(sceneOf(a), inside, (l) => [l.talks[0]!.from, l.talks[0]!.to]);
  }
  return out;
}

// The lines between who talks, on the map of all projects. `at`: the card a chat has there, if any.
function useLines(scene: Scene, talks: readonly Talk[], at: (id: Id) => string | undefined) {
  const pairs = talks.map((x): [string, string] => [at(x.from) ?? '', at(x.to) ?? '']);
  const key = JSON.stringify(pairs);
  return useMemo(() => route(scene, pairs), [scene, key]); // eslint-disable-line react-hooks/exhaustive-deps
}

// A project among all of them.
function Band({ model, name, box, areas, showAll, onGo, onAll }: { model: Model; name: string; box: FarBoard['bands'][number]; areas: readonly AreaData[]; showAll: boolean; onGo(): void; onAll(): void }) {
  const wants = areas.flatMap((a) => stateOf(model, a).wants.map((c) => wantOf(model, c)));
  const stuck = wants.filter((w) => w === 'stuck' || w === 'crashed' || w === 'limit').length;
  const ask = wants.length - stuck;
  const hidden = new Set(box.hidden);
  const names = areas.flatMap((a) => [a, ...a.chats.map((c) => ({ key: c.id, name: c.name }))]).flatMap((x) => (hidden.has(x.key) ? [x.name] : []));
  return (
    <section className="band" style={{ transform: `translate(${box.x}px,${box.y}px)`, width: box.w, height: box.h }} aria-label={name}>
      <header>
        <button className="name" title="Open this project" onClick={onGo}>
          {name}
        </button>
        {stuck > 0 && <Chip is="crashed">{stuck} stuck</Chip>}
        {ask > 0 && (
          <Chip is="waiting">
            {ask} {ask === 1 ? 'asks' : 'ask'} you
          </Chip>
        )}
        {(box.hidden.length > 0 || showAll) && (
          <Button title={showAll ? 'Only those in which something happens' : names.slice(0, 20).join('\n')} onClick={onAll}>
            {showAll ? 'Fewer' : `${names.length} ${box.more ? 'more' : 'quiet'}`}
          </Button>
        )}
        {!areas.length && <span className="none">Nothing open here</span>}
      </header>
    </section>
  );
}

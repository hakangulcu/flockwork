// The map: the areas of one project, or a card for every task of all of them. It places what scene.ts says is there where
// layout.ts puts it, draws the lines, and pans, zooms and walks. The cards themselves are in AreaView.tsx and ChatCard.tsx.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { accColor } from '../components/icons';
import { Button, Chip, Menu, type MenuItem } from '../components/parts';
import { useOpenTrail } from '../components/TrailButton';
import { Model, alternateModel, freeMoveAccount, taskRun, wantsTo } from '../model';
import { AreaView, FarCard, farChat, farOf } from './AreaView';
import { EDGE, columnsOf, placeMap, sceneOf, type Board, type Card, type Rect } from './layout';
import { round, route, type Scene } from './lines';
import { farScene, placeFar, type FarBoard } from './projects';
import { START, fit, near, reveal, within, type Dir, type Room, type View } from './view';
import { isFresh, keepOrder, keepPlace, orderOf, placeOf, readUnfolded, toggled } from './places';
import { areasOf, farBand, mapAreas, pairOf, ranked, stateOf, talksOf, wantOf, type AreaData, type Talk } from './scene';
import './map.css';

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
  zoomCmd: { dir: 'in' | 'out' | 'fit'; seq: number } | null;
  overlay: number; // width the side panel covers, when it floats over the map
  fitKey: number; // changes when another view shows
  showKey: number; // changes when the user opens a chat: its card comes into view
  liveMessageId: Id | null;
  toast: React.ReactNode;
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
const FAR = 0.68; // smaller than this a task is one card, without its chats
const BIGGEST = 1.6;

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
  const flyRef = useRef<SVGGElement>(null);
  const openTrail = useOpenTrail();
  // hold: what is chosen stays in view when something beside the map opens or grows, until the user moves the map.
  // back: where the map was before a chat was chosen; null: the user moved it since.
  const t = useRef<View & { hold: boolean; back: View | null; far: boolean }>({ ...START, hold: false, back: null, far: false });
  const skip = useRef(false); // the click that ends a pan is none
  const [box, setBox] = useState<Room>({ width: 0, height: 0 });
  const [unfolded, setUnfolded] = useState(readUnfolded);
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(new Set());
  const [turn, setTurn] = useState(0); // counts how often the map is to be put in order
  const show = useRef<{ all?: boolean; agents?: Id }>({}); // what comes into view with the next layout
  const shows = useRef(true);
  const looked = useRef<(back: boolean) => void>(() => {});
  const [menu, setMenu] = useState<{ x: number; y: number; label: string; items: MenuItem[]; from: Element | null } | null>(null);

  useLayoutEffect(() => {
    const el = mapRef.current!;
    const ro = new ResizeObserver(() => {
      const b = { width: el.clientWidth, height: el.clientHeight };
      const on = !!b.width && !!b.height; // else it is hidden under a full-size chat or behind Home
      if (on !== shows.current) looked.current(on);
      shows.current = on;
      if (on) setBox((o) => (o.width === b.width && o.height === b.height ? o : b));
    });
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
  const seq = `${turn} ${props.foldEvent.all} ${columnsOf(room)}`;
  const holds = last.current.view === view ? last.current.seq === seq : isFresh(view);
  const board = useMemo(() => {
    const b = keepSame(last.current.view === view ? last.current.board : undefined, placeMap(input, room, placeOf(view).kept ?? { ...EMPTY, order: orderOf(view) }, holds));
    last.current = { view, seq, board: b };
    keepPlace(view, { kept: b.kept });
    return b;
  }, [inputKey, room, view, seq]); // eslint-disable-line react-hooks/exhaustive-deps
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
      keepPlace(view, { view: { scale: t.current.scale, tx: t.current.tx, ty: t.current.ty } });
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
  const talks = talksOf(model, project?.id ?? null, chosen);
  const areaOf = useMemo(() => new Map([...areas, ...bands.flatMap((b) => b.areas)].flatMap((a) => a.chats.map((c) => [c.id, a.key]))), [areas, bands]);
  const near_ = useMemo(() => sceneOf(board), [board]);
  const far_ = useMemo(() => (project ? wholeAreas(board) : farScene(farBoard)), [board, farBoard, project]);
  // Between a chat and its manager the line that is there carries it.
  const bosses = useMemo(() => new Map([...board.areas.flatMap((a) => a.boss), ...board.links].map((l) => [pairOf(l.from, l.to), l])), [board]);
  const lines = useLines(near_, talks.map((x) => (bosses.has(x.key) ? null : x)), (id) => (near_.cards[id] ? id : areaOf.get(id))).map((pts, i) => {
    const l = bosses.get(talks[i]!.key);
    return l ? (l.from === talks[i]!.from ? l.pts : l.pts.toReversed()) : pts;
  });
  const farLines = useLines(far_, talks, (id) => (far_.cards[id] ? id : areaOf.get(id)));
  // One sentence for each area: at who asked, else, when that chat's area has other words there, at the one it asked.
  const told = useMemo(() => {
    const busy = new Set(areas.filter((a) => a.chats.some((c) => wantOf(model, c))).map((a) => a.key));
    const out = new Map<string, Talk[]>();
    for (const x of talks) {
      const at = [x.from, x.to].map((id) => areaOf.get(id)).filter((k) => k && !busy.has(k));
      const key = at.find((k) => !out.has(k!)) ?? at[0];
      if (key) out.set(key, [...(out.get(key) ?? []), x]);
    }
    return out;
  }, [talks.map((x) => x.key + x.message.id).join(), areaOf, areas]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = useMemo(() => {
    const c = model.chat(chosen);
    return c ? [c.id, c.parentId ?? '', ...model.kids(c.id).map((k) => k.id), ...talks.flatMap((x) => [x.from, x.to])] : NONE;
  }, [chosen, talks.map((x) => x.key).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- moving it ---------- */

  // Text is never under 12 px on the screen. A larger or smaller one lays out every card again, so a zoom with the fingers
  // does it when it rests, and a long one twice a second; between, the map only grows and shrinks.
  const texts = useRef<{ scale: number; rest?: ReturnType<typeof setTimeout>; most?: ReturnType<typeof setTimeout> }>({ scale: 0 });
  const fitText = () => {
    clearTimeout(texts.current.rest);
    clearTimeout(texts.current.most);
    const { scale } = t.current;
    if (texts.current.scale !== scale) worldRef.current?.style.setProperty('--least', `${(12 / Math.min(1, scale)).toFixed(1)}px`);
    texts.current = { scale };
  };
  useEffect(() => () => [texts.current.rest, texts.current.most].forEach(clearTimeout), []);
  // going: more of the same movement is about to come.
  const move = (ease: boolean, going = false) => {
    const w = worldRef.current;
    const v = t.current;
    if (!w) return;
    w.classList.toggle('ease', ease);
    if (!going) fitText();
    else if (texts.current.scale !== v.scale) {
      clearTimeout(texts.current.rest);
      texts.current.rest = setTimeout(fitText, 120);
      texts.current.most ??= setTimeout(fitText, 500);
    }
    // Between near and far there is a step: one look does not come and go while the fingers rest on it.
    if (v.far ? v.scale > FAR + 0.04 : v.scale < FAR) w.toggleAttribute('data-far', (v.far = !v.far));
    w.toggleAttribute('data-tiny', v.scale < 0.5); // from far only names fit
    w.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.scale})`;
  };

  const rectOf = (key: string): Rect | undefined => {
    const id = key.startsWith('t:') ? key.slice(2) : key;
    if (!project) return farBoard.cards[id] ?? farBoard.cards[areaOf.get(id) ?? ''];
    const a = board.areas.find((x) => x.key === (areaOf.get(id) ?? id));
    if (!a || a.key === id) return a;
    return a.h * t.current.scale <= area.height - 32 && a.w * t.current.scale <= area.width - 32 ? a : near_.cards[id] && a.cards[id];
  };
  const before = useRef<{ view: string; fitKey: number; sel: string | null; showKey: number; foldSeq: number }>(undefined);
  useLayoutEffect(() => {
    if (!area.width) return;
    const was = before.current;
    const v = t.current;
    before.current = { view, fitKey: props.fitKey, sel, showKey: props.showKey, foldSeq: props.foldEvent.seq };
    const anew = !was || was.view !== view;
    let to: View = { scale: v.scale, tx: v.tx, ty: v.ty };
    if (anew) {
      to = placeOf(view).view ?? START;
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
    const { all, agents } = show.current;
    show.current = {};
    if (all) to = fit(size, area);
    const tree = agents && board.areas.find((a) => a.trees[agents])?.trees[agents];
    if (tree) to = reveal(to, tree, area);
    const at = shown(sel) && v.hold ? rectOf(sel!) : undefined;
    if (at) to = reveal(to, at, area);
    to = within(to, size, area);
    if (!anew && to.scale === v.scale && to.tx === v.tx && to.ty === v.ty) return;
    Object.assign(v, to);
    move(!anew);
  }, [board, farBoard, area, view, sel, props.fitKey, props.showKey, props.foldEvent.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // The user moves it: it stays where they put it.
  const put = (to: View, ease: boolean, going = false) => {
    Object.assign(t.current, within(to, latest.current.size, latest.current.area), { hold: false, back: null });
    move(ease, going);
  };
  const latest = useRef({ size, area });
  latest.current = { size, area };
  const zoom = (f: number, x = latest.current.area.width / 2, y = latest.current.area.height / 2, going = false) => {
    const v = t.current;
    const least = Math.min(0.5, fit(latest.current.size, latest.current.area).scale);
    const scale = Math.max(least, Math.min(BIGGEST, v.scale * f));
    put({ scale, tx: x - ((x - v.tx) * scale) / v.scale, ty: y - ((y - v.ty) * scale) / v.scale }, !going, going);
  };
  const fitAll = () => {
    Object.assign(t.current, { hold: false, back: null });
    show.current = { all: true };
    setTurn((n) => n + 1);
  };
  useEffect(() => {
    if (!props.zoomCmd) return;
    if (props.zoomCmd.dir === 'fit') fitAll();
    else zoom(props.zoomCmd.dir === 'in' ? 1.25 : 1 / 1.25);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.zoomCmd?.seq]);

  // Panning: drag the background, or scroll; pinch or Cmd+scroll zooms.
  useEffect(() => {
    const map = mapRef.current!;
    let drag: { x: number; y: number; tx: number; ty: number; on: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button || (e.target as Element).closest('button,.toast,.ui-bar,.asks,.over')) return;
      drag = { x: e.clientX, y: e.clientY, tx: t.current.tx, ty: t.current.ty, on: false };
    };
    const moveP = (e: PointerEvent) => {
      if (!drag) return;
      const [dx, dy] = [e.clientX - drag.x, e.clientY - drag.y];
      if (!drag.on && Math.hypot(dx, dy) < 6) return;
      drag.on = true;
      map.classList.add('pan');
      put({ ...t.current, tx: drag.tx + dx, ty: drag.ty + dy }, false);
    };
    const up = () => {
      const d = drag;
      drag = null;
      map.classList.remove('pan');
      if (!d?.on) return;
      skip.current = true;
      setTimeout(() => (skip.current = false));
    };
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.undos,.ask-pop')) return; // a long stack or command preview scrolls
      e.preventDefault();
      const b = map.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX - b.left, e.clientY - b.top, true);
      else put({ ...t.current, tx: t.current.tx - e.deltaX, ty: t.current.ty - e.deltaY }, false);
    };
    map.addEventListener('pointerdown', down);
    addEventListener('pointermove', moveP);
    addEventListener('pointerup', up);
    map.addEventListener('wheel', wheel, { passive: false });
    return () => {
      map.removeEventListener('pointerdown', down);
      removeEventListener('pointermove', moveP);
      removeEventListener('pointerup', up);
      map.removeEventListener('wheel', wheel);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A dot flies along the line of a message that just arrived.
  useEffect(() => {
    const m = still ? undefined : model.messages.find((x) => x.id === props.liveMessageId && Date.now() - Date.parse(x.at) < 5000); // else the map was hidden when it came
    const p = m && worldRef.current?.querySelector<SVGPathElement>(`.near [data-p="${CSS.escape(m.from)} ${CSS.escape(m.to)}"],.near [data-p="${CSS.escape(m.to)} ${CSS.escape(m.from)}"]`);
    if (!p || !flyRef.current) return;
    const back = p.dataset.p !== `${m.from} ${m.to}`;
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
  const rectOfStop = (at: string): Rect | undefined => (project ? (t.current.far ? undefined : near_.cards[at]) ?? board.areas.find((a) => a.key === at) : farBoard.cards[at]);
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
      const kin = dir === 'up' ? c?.parentId : dir === 'down' ? model.kids(from ?? '').find((k) => near_.cards[k.id])?.id : null;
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
    const go = (f: (p: MapProps) => void) => void (skip.current || f(now.current));
    const popUp = (e: React.MouseEvent, label: string, items: (MenuItem | false | null)[]) => {
      e.preventDefault();
      e.stopPropagation();
      const from = (e.currentTarget as Element).matches('button') ? e.currentTarget : (e.target as Element).closest('button');
      // From the keyboard: under the button.
      const b = e.detail || !from ? null : from.getBoundingClientRect();
      setMenu({ x: b ? b.left : e.clientX, y: b ? b.bottom : e.clientY, label, from, items: items.filter((x): x is MenuItem => !!x) });
    };
    return {
      open: (c) => go((p) => p.onOpenChat(c.id)),
      full: (c) => go((p) => p.onFullChat(c.id)),
      menu: (e, c) => {
        const p = now.current;
        const next = c.state === 'account_limit' ? freeMoveAccount(p.model, c) : null;
        const alt = c.state === 'account_limit' && c.limitModel ? alternateModel(p.model, c) : null;
        const asks = (!c.found && p.model.infoOf(c).open[0]) || null;
        popUp(e, `More of ${c.name}`, [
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
        const task = a.task;
        const slim = p.folded.has(a.key);
        popUp(e, `More of ${a.name}`, [
          task && { label: 'Task details', onPick: () => p.onPickTask(task.id) },
          task && { label: 'New chat', title: 'In this task', onPick: () => p.onNewChatIn(task.id) },
          task && taskRun(a.chats) === 'Stop' && { label: 'Stop everyone', title: 'Stops every chat in this task', onPick: () => p.onStopTask(task.id) },
          task && 'line',
          { label: slim ? 'Unfold' : 'Fold', onPick: () => p.onToggleFold(a.key) },
          { label: slim ? 'Unfold all tasks' : 'Fold all tasks', keys: slim ? '⌥⌘]' : '⌥⌘[', onPick: () => p.onToggleFold(a.key, true) },
        ]);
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
    if (skip.current) return;
    const p = now.current;
    const task = p.model.task(key);
    if (p.view === 'all' && p.model.chat(key)) return p.onOpenChat(key);
    if (p.view === 'all') return task ? p.onGoTask(task.projectId, task.id) : p.onGo(key.slice(key.indexOf(':') + 1));
    const at = last.current.board?.areas.find((a) => a.key === key);
    if (at) put({ scale: 1, tx: EDGE, ty: latest.current.area.height / 2 - at.y - Math.min(at.h, latest.current.area.height - 32) / 2 }, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const line = (x: Talk, pts: ReturnType<typeof route>[number]) =>
    pts && (
      <g key={x.key} className={'talks' + (picked && [picked.ask?.id, picked.answer?.id].includes(x.message.id) ? ' hot' : '')} onClick={(e) => (e.stopPropagation(), act.current.message(x.message.id))}>
        <title>{x.text}</title>
        <path className="hit" d={round(pts)} />
        <path data-p={`${x.from} ${x.to}`} d={round(pts)} />
      </g>
    );

  return (
    <main
      className="map"
      ref={mapRef}
      aria-label="Live map"
      onClick={() => !skip.current && props.onBlank()}
      onPointerEnter={() => props.onOver(true)}
      onPointerLeave={() => props.onOver(false)}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
      <div className={'world' + (project ? '' : ' all') + (chosen ? ' chosen' : '')} ref={worldRef} style={{ width: size.w, height: size.h }}>
        {project && (
          <div className="near" onClick={(e) => (e.target as Element).closest('button,footer') && e.stopPropagation()}>
            {areas.map((a) => {
              const b = boxes.get(a.key);
              const here = told.get(a.key);
              return (
                b && (
                  <AreaView
                    key={a.key}
                    model={model}
                    a={a}
                    box={b}
                    talk={here?.[0]}
                    talks={(here?.length ?? 1) - 1}
                    sel={sel && (areaOf.get(sel) === a.key || sel === `t:${a.key}`) ? sel : null}
                    own={own.length && a.chats.some((c) => own.includes(c.id)) ? own : NONE}
                    only={only}
                    showAll={showAll.has(a.key)}
                    byHand={props.opened.has(a.key)}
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
              {talks.map((x, i) => line(x, lines[i]!))}
              <g ref={flyRef} />
            </svg>
          </div>
        )}
        <div className="far" onClick={(e) => (e.target as Element).closest('button') && e.stopPropagation()}>
          {project
            ? areas.map((a) => boxes.get(a.key) && <FarCard key={a.key} at={a.key} area={boxes.get(a.key)!.slim ? 'slim' : 'full'} far={farOf(model, a)} rect={boxes.get(a.key)!} picked={sel === `t:${a.key}` || areaOf.get(sel ?? '') === a.key} onOpen={openFar} />)
            : bands.map(({ p, areas: list }, i) => (
                <Band key={p.id} model={model} name={p.name} box={farBoard.bands[i]!} areas={list} showAll={showAll.has(p.id)} onGo={() => props.onGo(p.id)} onAll={() => toggleAll(p.id)} />
              ))}
          {!project &&
            bands
              .flatMap((b) => b.areas)
              .flatMap((a) => [
                farBoard.cards[a.key] && <FarCard key={a.key} at={a.key} far={farOf(model, a)} rect={farBoard.cards[a.key]!} onOpen={openFar} />,
                ...a.chats.map((c) => farBoard.cards[c.id] && <FarCard key={c.id} at={c.id} far={farChat(model, c, a)} rect={farBoard.cards[c.id]!} onOpen={openFar} />),
              ])}
          <svg className="lines">{talks.map((x, i) => line(x, farLines[i]!))}</svg>
        </div>
      </div>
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

const EMPTY = { cols: 0, order: [], slots: {}, slims: {}, gone: {}, rooms: {}, shown: {}, saw: {} };

// From far an area is one card.
const wholeAreas = (b: Board): Scene => ({ cards: Object.fromEntries(b.areas.map((a): [string, Card] => [a.key, { x: a.x, y: a.y, w: a.w, h: a.h, foot: 0, fx: a.x, fw: a.w }])), solids: b.areas, lines: [], borders: [], world: { x: 0, y: 0, w: b.w, h: b.h } });

// The lines between who talks. `at`: the card a chat has there, if any.
function useLines(scene: Scene, talks: readonly (Talk | null)[], at: (id: Id) => string | undefined) {
  const pairs = talks.map((x): [string, string] => (x ? [at(x.from) ?? '', at(x.to) ?? ''] : ['', '']));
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

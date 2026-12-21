import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT } from '../../shared/local';
import { workingAgents } from '../agents';
import type { Chat, Id, Message } from '../../shared/protocol';
import { AllowButton } from '../components/AllowButton';
import { TrailButton } from '../components/TrailButton';
import { Icon, Own, accColor } from '../components/icons';
import { ToolInput } from '../components/writePreview';
import { gist } from '../exchanges';
import { Model, alternateModel, asksThere, foundPlace, inputText, modelLimitLabel, jobsText, shortPath, taskRun, tok, wantsTo, writePreview, type Pending, clock, freeMoveAccount } from '../model';
import { mapRoom } from '../state/sizes';
import { alertReason, chatsText, chatsTitle, taskSummary } from '../taskFold';
import { AgentTray } from './AgentTray';
import { LABEL_W, ends, fitTransform, key, pairs, placeMap, reveal, round, routeMap, stillGood, type Area, type Kept, type MapInput, type MapMsg, type View } from './layout';
import { trayOf, type Tray } from './tray';
import { AccountIcon, Button, Chip, IconButton, Sign, Word } from '../components/parts';

type MM = MapMsg & { msg: Message };

export interface MapProps {
  model: Model;
  view: string;
  sel: string | null;
  only: Id | null;
  folded: ReadonlySet<Id>;
  foldEvent: { taskId: Id | null; seq: number };
  zoomCmd: { dir: 'in' | 'out' | 'fit'; seq: number } | null;
  overlay: number; // width the side panel covers, when it floats over the map
  fitKey: number; // changes when the map should fit itself again
  showKey: number; // changes when the user opens a chat: its card comes into view
  liveMessageId: Id | null;
  toast: React.ReactNode;
  onOpenChat(id: Id): void;
  onOpenAgent(chatId: Id, agentId: Id | null): void; // one of its agents, or all of them
  onFullChat(id: Id): void; // double-click: the chat full size
  onPickMsg(id: Id): void;
  onPickTask(id: Id): void;
  onToggleFold(taskId: Id, all?: boolean): void;
  onNewChatIn(taskId: Id): void; // from a task
  onGo(projectId: Id): void;
  onGoTask(projectId: Id, taskId: Id): void;
  onStopTask(id: Id): void;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartSuggested(id: Id): void;
  onDismissSuggested(id: Id): void;
  onAnswer(chatId: Id, requestId: string, allow: boolean): void;
  onRestart(chatId: Id): void; // a crashed chat's CLI starts again
  onMove(chatId: Id, accountId: Id): void; // moves a chat at its limit to another free account
  onSwitchModel(chatId: Id, model: string): void; // switches a model-limited chat to another model on the same account and continues
  onRules(chatId: Id): void; // opens Rules to configure automatic handover
  onRemove(chatId: Id): void;
  onContinue(chatId: Id): void; // a found chat goes on in the app
  onBlank(): void;
}

const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion:reduce)').matches;

// Where each view's cards were, also after a restart: a map is learned by heart.
const places = new Map<string, Kept>();
function placesOf(view: string): Kept | undefined {
  if (!places.has(view)) {
    try {
      const k = JSON.parse(localStorage.getItem(`map:${view}`) ?? 'null') as Kept | null;
      if (k && Array.isArray(k.rows) && k.rows.every(Array.isArray) && k.at && typeof k.at === 'object') places.set(view, k);
    } catch {
      // storage blocked or broken: the map lays itself out
    }
  }
  return places.get(view);
}
function keepPlaces(view: string, kept: Kept, keep: ReadonlySet<string>): void {
  try {
    localStorage.setItem(`map:${view}`, JSON.stringify({ ...kept, at: Object.fromEntries(Object.entries(kept.at).filter(([k]) => keep.has(k))) }));
  } catch {
    // storage blocked or full: the places hold until the window closes
  }
}

// The groups of agents the user unfolded, per chat: '' for those the chat started, else the agent that started them.
type Unfolded = Record<Id, readonly Id[]>;
const UNFOLDED = 'agents:unfolded';
function readUnfolded(): Unfolded {
  try {
    const all = JSON.parse(localStorage.getItem(UNFOLDED) ?? '{}') as Unfolded;
    return Object.fromEntries(Object.entries(all).filter(([, l]) => Array.isArray(l)));
  } catch {
    return {}; // storage blocked or broken
  }
}
function toggled(all: Unfolded, model: Model, chatId: Id, group: Id): Unfolded {
  const mine = all[chatId] ?? [];
  const next: Unfolded = { ...all, [chatId]: mine.includes(group) ? mine.filter((g) => g !== group) : [...mine, group] };
  // Agents go with the chat's next message: what the user chose for the chat itself stays.
  const kept = Object.entries(next).flatMap(([id, l]): [Id, readonly Id[]][] => {
    const agents = model.app.chats.find((c) => c.id === id)?.agents ?? [];
    const has = l.filter((g) => !g || agents.some((a) => a.id === g));
    return has.length ? [[id, has.length === l.length ? l : has]] : [];
  });
  try {
    localStorage.setItem(UNFOLDED, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // storage blocked or full: it holds until the window closes
  }
  return Object.fromEntries(kept);
}

export function traysOf(model: Model, unfolded: Unfolded = {}, was?: ReadonlyMap<Id, Tray>): Map<Id, Tray> {
  return new Map(
    model.chats.flatMap((c): [Id, Tray][] => {
      const t = trayOf(c, unfolded[c.id], was?.get(c.id));
      return t ? [[c.id, t]] : [];
    }),
  );
}

export function mapInput(model: Model, view: string, folded?: ReadonlySet<Id>, trays: ReadonlyMap<Id, Tray> = traysOf(model)): MapInput {
  const openTasks = model.tasks.filter((t) => t.status === 'open');
  const open = new Set(openTasks.map((t) => t.id));
  const live = model.chats.filter((c) => model.live(c));
  const ids = new Set(live.map((c) => c.id));
  const foldedIds = folded?.size ? openTasks.filter((t) => t.projectId === view && folded.has(t.id)).map((t) => t.id) : undefined;
  return {
    view,
    projects: model.projects.map((p) => ({ id: p.id })),
    tasks: openTasks.map((t) => ({ id: t.id, project: t.projectId })),
    chats: live.map((c) => ({
      id: c.id,
      project: c.projectId,
      task: c.taskId && open.has(c.taskId) ? c.taskId : null,
      parent: c.parentId && ids.has(c.parentId) ? c.parentId : null,
      foot: trays.get(c.id)?.room ?? 0,
    })),
    suggested: model.tasks.filter((t) => t.status === 'suggested').map((t) => ({ id: t.id, project: t.projectId })),
    ...(foldedIds?.length ? { folded: foldedIds } : {}),
  };
}

// About how wide a message's label is on the map (12px text, CSS max-width 224px), so the layout can
// keep it off cards: the arrow or both account icons, the preview, and the round trips.
export function labelWidth(model: Model, msg: Message, withText = true): number {
  const a = model.chat(msg.from);
  const b = model.chat(msg.to);
  const icons = a && b && a.accountId !== b.accountId ? 50 : 14;
  const trips = a && b ? model.roundTrips(a.id, b.id) : 0;
  return Math.min(LABEL_W, Math.ceil(22 + icons + (withText ? gist(msg).length * 6.6 : 0) + (trips ? 26 : 0)));
}

export function mapMessages(model: Model): MM[] {
  return model.messages
    .map((msg, order) => ({ id: msg.id, a: msg.from, b: msg.to, order, msg }))
    .filter((m) => m.a !== 'user' && m.b !== 'user' && m.a !== 'app')
    .map((m) => ({ ...m, lw: labelWidth(model, m.msg) }));
}

export function Meter({ model, c, jobs }: { model: Model; c: Chat; jobs: number }) {
  const pct = model.ctxPct(c);
  const heat = model.heat(c);
  const isLocal = model.account(c.accountId).provider === 'local';
  const warn = pct != null && (isLocal ? pct >= LOCAL_CONTEXT_WARN_PCT : pct > 80);
  const ctxTitle =
    isLocal && pct != null && pct >= LOCAL_CONTEXT_BLOCK_PCT
      ? `Context is at ${pct}%: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
      : isLocal && pct != null && pct >= LOCAL_CONTEXT_WARN_PCT
        ? `Context is at ${pct}%: consider starting fresh with a summary soon.`
        : undefined;
  return (
    <div className={'ctx' + (warn ? ' full' : '')} title={ctxTitle}>
      <span>Context</span>
      {pct == null && c.contextTokens ? (
        <span className="tok">{tok(c.contextTokens)}</span>
      ) : (
        <>
          <u>
            <i style={{ width: `${pct ?? 0}%` }} />
          </u>
          <span>{pct == null ? '?' : `${pct}%`}</span>
        </>
      )}
      <span>{jobsText(jobs)}</span>
      {heat && (
        <span
          className={'heat ' + heat}
          title={
            heat === 'warm'
              ? 'Warm: the prompt cache is still fresh, so the next message is cheaper'
              : 'Cold: the prompt cache has expired, so the next message reads the whole chat again at full price'
          }
        >
          {heat}
        </span>
      )}
    </div>
  );
}

// Takes the chat out of the app; the window offers Undo for a moment before it tells the engine.
export function RemoveButton({ c, onRemove }: { c: Chat; onRemove(id: Id): void }) {
  return (
    <Button
      small
      title={`Take it off the map and out of the lists.${c.found ? ' It does not come back by itself.' : ''} Its session stays on this Mac: Import can bring it back.`}
      aria-label={`Remove ${c.name}`}
      onClick={(e) => {
        e.stopPropagation(); // on a map card: do not open the chat as well
        onRemove(c.id);
      }}
    >
      Remove
    </Button>
  );
}

export function MapView(props: MapProps) {
  const { model, view, sel, only, overlay } = props;
  const mapRef = useRef<HTMLElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const flyRef = useRef<SVGGElement>(null);
  // manual: the user moved it, so it never fits itself again in this view; whole: the Fit button was pressed;
  // hold: the selected card stays in view when something beside the map opens or grows, until the user moves the map.
  const t = useRef({ scale: 1, tx: 0, ty: 0, manual: false, whole: false, hold: false });
  const [allPairs, setAllPairs] = useState(false);
  const skip = useRef(false);
  // box: the map as it is now; room: what the window has for it, whatever else is open. The cards are laid out for the room.
  const [{ box, room }, setSize] = useState<{ box: Area; room: Area }>(() => ({ box: { width: 0, height: 0 }, room: mapRoom(innerWidth, innerHeight) }));

  useLayoutEffect(() => {
    const el = mapRef.current!;
    const ro = new ResizeObserver(() => {
      const b = { width: el.clientWidth, height: el.clientHeight };
      if (!b.width || !b.height) return; // hidden under a full-size chat: it comes back as it was
      const same = (x: Area, y: Area) => x.width === y.width && x.height === y.height;
      const now = mapRoom(innerWidth, innerHeight);
      setSize((o) => (same(o.box, b) && same(o.room, now) ? o : { box: b, room: same(o.room, now) ? o.room : now }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The part of the map that no panel covers.
  const area = useMemo<Area>(
    () => ({ width: box.width - overlay > 280 ? box.width - overlay : box.width, height: box.height }),
    [box, overlay],
  );
  const [unfolded, setUnfolded] = useState(readUnfolded);
  const lastTrays = useRef<Map<Id, Tray>>(undefined);
  const trays = useMemo(() => (lastTrays.current = traysOf(model, unfolded, lastTrays.current)), [model, unfolded]);
  const input = useMemo(() => mapInput(model, view, props.folded, trays), [model, view, props.folded, trays]);
  const msgs = useMemo(() => mapMessages(model), [model]);
  const every = useMemo(() => pairs(input, msgs, true), [input, msgs]);
  // Only the six newest pairs of chats get lines, unless the user asks for all.
  const ps = useMemo(() => (allPairs ? every : every.slice(0, 6)), [every, allPairs]);
  const pairsHidden = every.length - ps.length;
  // Cards move only when chats or tasks come, go or move, or the window is resized, and then as few as possible;
  // a new message only draws the lines again (cheap).
  const boardKey = JSON.stringify([input, room]);
  const board = useMemo(() => {
    const b = placeMap(input, room, placesOf(view));
    places.set(view, b.kept);
    return b;
  }, [boardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Retain kept.at for chats inside folded tasks so unfolding restores their exact positions across restarts.
  useEffect(() => {
    const keep = new Set([...Object.keys(board.pos), ...input.chats.filter((c) => c.project === view).map((c) => c.id)]);
    keepPlaces(view, board.kept, keep);
  }, [board]); // eslint-disable-line react-hooks/exhaustive-deps
  const routeKey = JSON.stringify(ps.map((p) => [p.k, p.from, p.to, p.n, p.m.id, p.m.lw]));
  const L = useMemo(() => routeMap(input, board, ps), [board, routeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const boss = useMemo(() => L.boss.map((p) => round(p)), [L]);

  // Cards say as much as fits at this size, in text that is never under 11 px on the screen. That lays out every card again,
  // so a zoom with the fingers does it when it rests, and a long one twice a second; between, the map only grows and shrinks.
  const zoomed = useRef(0);
  const settle = useRef<{ rest?: ReturnType<typeof setTimeout>; most?: ReturnType<typeof setTimeout> }>({});
  const fitText = () => {
    clearTimeout(settle.current.rest);
    clearTimeout(settle.current.most);
    settle.current = {};
    const w = worldRef.current;
    const { scale } = t.current;
    if (!w || zoomed.current === scale) return;
    zoomed.current = scale;
    w.dataset.lod = scale >= 0.85 ? 'near' : scale >= 0.65 ? 'mid' : 'far';
    w.toggleAttribute('data-dots', scale < 0.3); // not even a name fits
    w.style.setProperty('--up', (1.125 ** Math.max(0, Math.ceil(Math.log(1 / scale) / Math.log(1.125) - 1e-9))).toFixed(3)); // in steps: a small zoom changes nothing
  };
  useEffect(() => () => [settle.current.rest, settle.current.most].forEach(clearTimeout), []);
  // going: more of the same movement is about to come.
  const move = (ease: boolean, going = false) => {
    const w = worldRef.current;
    const m = mapRef.current;
    if (!w || !m) return;
    w.classList.toggle('ease', ease);
    if (!going) fitText();
    else if (zoomed.current !== t.current.scale) {
      clearTimeout(settle.current.rest);
      settle.current.rest = setTimeout(fitText, 120);
      settle.current.most ??= setTimeout(fitText, 500);
    }
    w.style.transform = `translate(${t.current.tx}px,${t.current.ty}px) scale(${t.current.scale})`;
    m.style.backgroundPosition = `${t.current.tx}px ${t.current.ty}px`;
  };
  // Where the cards and the tasks' frames stand but for the room agents take: these are no reason to fit the map again.
  const cards = useMemo(() => JSON.stringify([Object.keys(board.pos).map((id) => [id, board.kept.at[id]]), board.kept.rows, board.kept.grid, board.regs.map((r) => [r.t, !!r.folded])]), [board]);
  const prevRegs = useRef(new Map<Id, { x: number; y: number; w: number; h: number }>());
  const last = useRef<{ cards: string; room: Area; view: string; fitKey: number; sel: string | null; showKey: number; foldSeq: number }>(undefined);
  useLayoutEffect(() => {
    if (!area.width) return;
    const was = last.current;
    const v = t.current;
    const snapRegs = () => {
      prevRegs.current = new Map(L.regs.map((r) => [r.t, { x: r.x, y: r.y, w: r.w, h: r.h }]));
    };
    last.current = { cards, room, view, fitKey: props.fitKey, sel, showKey: props.showKey, foldSeq: props.foldEvent.seq };
    const anew = !was || was.view !== view || was.fitKey !== props.fitKey;
    const foldToggle = !!was && !anew && was.foldSeq !== props.foldEvent.seq;
    if (anew) v.manual = v.whole = false;
    if (anew || was.sel !== sel || was.showKey !== props.showKey) v.hold = true;
    let to: View = { scale: v.scale, tx: v.tx, ty: v.ty };
    let ease = !!was;
    if (foldToggle) {
      // Keep the toggled task's top-left corner (and disclosure arrow) glued to the exact same screen pixel.
      const tid = props.foldEvent.taskId;
      const oldR = tid ? prevRegs.current.get(tid) : undefined;
      const newR = tid ? L.regs.find((r) => r.t === tid) : undefined;
      if (oldR && newR) {
        to = { scale: v.scale, tx: v.tx - (newR.x - oldR.x) * v.scale, ty: v.ty - (newR.y - oldR.y) * v.scale };
        ease = false;
        if (!newR.folded) {
          const rev = reveal(to, newR, area);
          if (rev.tx !== to.tx || rev.ty !== to.ty) {
            to = rev;
            ease = true;
          }
        }
      }
    } else {
      // Opening or closing something beside the map is no reason to move it; only a resized window or other cards are.
      if (anew || (!v.manual && (was.room !== room || (was.cards !== cards && !stillGood(L, area, to, v.whole))))) to = fitTransform(L, area, v.whole);
      const card = sel ? (L.pos[sel] ?? L.regs.find((r) => 't:' + r.t === sel)) : undefined;
      if (card && v.hold) to = reveal(to, card, area);
    }
    snapRegs();
    if (was && to.scale === v.scale && to.tx === v.tx && to.ty === v.ty) return;
    Object.assign(v, to);
    move(ease);
  }, [board, room, area, view, sel, props.fitKey, props.showKey, props.foldEvent.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoom = (f: number, x?: number, y?: number) => {
    const b = mapRef.current!.getBoundingClientRect();
    const fingers = x !== undefined;
    x ??= b.width / 2;
    y ??= b.height / 2;
    const s = Math.max(0.35, Math.min(2, t.current.scale * f));
    t.current.tx = x - ((x - t.current.tx) * s) / t.current.scale;
    t.current.ty = y - ((y - t.current.ty) * s) / t.current.scale;
    t.current.scale = s;
    t.current.manual = true;
    t.current.hold = false;
    move(false, fingers);
  };

  useEffect(() => {
    if (!props.zoomCmd) return;
    if (props.zoomCmd.dir === 'in') zoom(1.2);
    else if (props.zoomCmd.dir === 'out') zoom(1 / 1.2);
    else {
      Object.assign(t.current, fitTransform(L, area, true), { manual: false, whole: true, hold: false });
      move(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.zoomCmd?.seq]);

  // Panning: drag the background, or scroll; pinch or Cmd+scroll zooms.
  useEffect(() => {
    const map = mapRef.current!;
    let drag: { x: number; y: number; tx: number; ty: number; on: boolean } | null = null;
    const down = (e: PointerEvent) => {
      if (e.button || (e.target as Element).closest('.tools,.toast,.ui-bar,.ui-button,.ui-icon-button,.name,.lnk,.pill,.port,.proj,.node,.sugg,.first')) return;
      drag = { x: e.clientX, y: e.clientY, tx: t.current.tx, ty: t.current.ty, on: false };
    };
    const moveP = (e: PointerEvent) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.on && Math.hypot(dx, dy) < 6) return;
      drag.on = true;
      map.classList.add('pan');
      t.current.tx = drag.tx + dx;
      t.current.ty = drag.ty + dy;
      t.current.manual = true;
      t.current.hold = false;
      move(false);
    };
    const up = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      map.classList.remove('pan');
      if (!d.on) return;
      skip.current = true;
      setTimeout(() => (skip.current = false));
    };
    const wheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.undos,.ask-pop')) return; // a long stack or command preview scrolls
      e.preventDefault();
      const b = map.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX - b.left, e.clientY - b.top);
      else {
        t.current.tx -= e.deltaX;
        t.current.ty -= e.deltaY;
        t.current.manual = true;
        t.current.hold = false;
        move(false);
      }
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
  }, []);

  // A dot flies along the line of a message that just arrived.
  useEffect(() => {
    const id = props.liveMessageId;
    if (!id || still) return;
    const m = msgs.find((x) => x.id === id);
    const byId = new Map(input.chats.map((c) => [c.id, c]));
    const e = m && ends(input, m, (x) => byId.get(x));
    const g = flyRef.current;
    if (!e || !g) return;
    const p = g.ownerSVGElement?.querySelector<SVGPathElement>(`[data-p="${CSS.escape(key(e[0], e[1]))}"]`);
    if (!p) return;
    const len = p.getTotalLength();
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('r', '5');
    c.setAttribute('fill', accColor(model.account(model.chat(m.a)?.accountId ?? '')));
    g.append(c);
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const q = Math.max(0, Math.min(1, (now - t0) / 1300));
      const z = q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2;
      const pt = p.getPointAtLength(len * z);
      c.setAttribute('cx', String(pt.x));
      c.setAttribute('cy', String(pt.y));
      if (q < 1) raf = requestAnimationFrame(step);
      else c.remove();
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      c.remove();
    };
    // only when a new message arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.liveMessageId]);

  const selMsg = sel?.startsWith('m#') ? msgs.find((m) => 'm#' + m.id === sel) : undefined;
  const byId = new Map(input.chats.map((c) => [c.id, c]));
  const selEnds = selMsg ? ends(input, selMsg, (x) => byId.get(x)) : null;
  const selPair = selEnds ? key(selEnds[0], selEnds[1]) : '';
  const hot = (p: { k: string; from: string; to: string }) =>
    !!sel &&
    (sel.startsWith('m#')
      ? p.k === selPair
      : p.from === sel || p.to === sel || (sel.startsWith('t:') && (p.from === 'task:' + sel.slice(2) || p.to === 'task:' + sel.slice(2))));

  const guard = (f: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!skip.current) f();
  };

  // What a card can do, the same object in every draw: a card draws again only when it shows something new.
  const now = useRef(props);
  now.current = props;
  const act = useMemo<CardActs>(() => {
    const go = (f: (p: MapProps) => void) => void (skip.current || f(now.current));
    return {
      open: (c) => go((p) => p.onOpenChat(c.id)),
      full: (c) => go((p) => p.onFullChat(c.id)),
      agent: (c, id) => go((p) => p.onOpenAgent(c.id, id)),
      foldAgents: (c, group) => go((p) => setUnfolded((all) => toggled(all, p.model, c.id, group))),
      answer: (c, requestId, allow) => go((p) => p.onAnswer(c.id, requestId, allow)),
      restart: (c) => go((p) => p.onRestart(c.id)),
      move: (c, accountId) => go((p) => p.onMove(c.id, accountId)),
      switchModel: (c, modelId) => go((p) => p.onSwitchModel(c.id, modelId)),
      rules: (c) => go((p) => p.onRules(c.id)),
      remove: (id) => go((p) => p.onRemove(id)),
      goOn: (c) => go((p) => (c.closedAt ? p.onContinue(c.id) : p.onOpenChat(c.id))),
    };
  }, []);

  const els: React.ReactNode[] = [];
  for (const r of L.regs) {
    const task = model.task(r.t)!;
    const cs = model.chats.filter((c) => c.taskId === r.t);
    const run = taskRun(cs);
    const bare = !cs.length;
    const isFolded = !!r.folded;
    const sum = taskSummary(model, cs);
    const bodyId = `map-task-${r.t}`;
    const firstAlert = sum.alerts[0];
    const alertTip = sum.alerts.map((c) => `${c.name}: ${model.infoOf(c).doing}`).join('\n');
    const regCls =
      'region' +
      (isFolded ? ' folded' : '') +
      (isFolded && sum.border ? ' ' + sum.border : '') +
      (sel === 't:' + r.t ? ' sel' : '');
    els.push(
      <section
        key={'r:' + r.t}
        className={regCls}
        style={{ transform: `translate(${r.x}px,${r.y}px)`, width: r.w, height: r.h, zIndex: isFolded ? 2 : 0 }}
        onClick={isFolded ? guard(() => props.onToggleFold(r.t)) : (e) => e.stopPropagation()}
      >
        <div className="rhead" onClick={!isFolded ? guard(() => props.onToggleFold(r.t)) : undefined}>
          <IconButton
            small
            icon="chevron"
            aria-expanded={!isFolded}
            aria-controls={bodyId}
            label={`${isFolded ? 'Unfold' : 'Fold'} ${task.name}`}
            title={isFolded ? 'Unfold task (Option+click or ⌥⌘] for all)' : 'Fold task (Option+click or ⌥⌘[ for all)'}
            onClick={(e) => {
              e.stopPropagation();
              if (!skip.current) props.onToggleFold(r.t, e.altKey);
            }}
          />
          <button className="name" title="Open task details" onClick={guard(() => props.onPickTask(r.t))}>
            {task.name}
          </button>
          <span className="br" title={task.worktreePath ? `Worktree ${shortPath(task.worktreePath)}` : 'No worktree'}>
            <Icon name="branch" />
            <span>{task.branch ?? 'no branch yet'}</span>
            {!isFolded && task.codeBranch && task.codeBranch !== task.branch && (
              <Chip small tone="needs" title="The branch the code is really on: another worktree the coder works in">
                code on {task.codeBranch}
              </Chip>
            )}
          </span>
          {task.merged && (
            <Button small className="merged" title={`Its work is in ${task.baseBranch}. Open the task to finish it.`} onClick={guard(() => props.onPickTask(r.t))}>
              Merged
            </Button>
          )}
          {!isFolded && !bare && (
            <Button small title="New chat in this task" onClick={guard(() => props.onNewChatIn(r.t))}>
              + New chat
            </Button>
          )}
          {run === 'Stop' && (
            <Button small title="Stop every chat in this task" onClick={guard(() => props.onStopTask(r.t))}>
              Stop
            </Button>
          )}
        </div>
        {isFolded ? (
          <div id={bodyId} className="fbody">
            <div className="fsum">
              <Sign is={sum.dot} />
              <span>
                {bare
                  ? 'No chats yet'
                  : task.merged && !sum.working && !sum.alerts.length
                    ? 'Merged · ready to finish'
                    : [
                        `${cs.length} ${cs.length === 1 ? 'chat' : 'chats'}`,
                        sum.working > 0 && `${sum.working} working`,
                        sum.agents > 0 && `+${sum.agents} ${sum.agents === 1 ? 'agent' : 'agents'}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
              </span>
            </div>
            {firstAlert ? (
              <div className={'ask' + (sum.border === 'bad' ? ' bad' : '')} title={alertTip} onClick={(e) => e.stopPropagation()}>
                <button className="lnk" title={`Open ${firstAlert.name}`} onClick={guard(() => props.onOpenChat(firstAlert.id))}>
                  {firstAlert.name}:
                </button>
                <span className="why">{alertReason(model, firstAlert)}</span>
                {sum.alerts.length > 1 && (
                  <button className="lnk more" title={alertTip} onClick={guard(() => props.onPickTask(r.t))}>
                    +{sum.alerts.length - 1} more
                  </button>
                )}
              </div>
            ) : (
              <div className="fbot">
                {bare ? (
                  <Button small kind="filled" onClick={guard(() => props.onNewChatIn(r.t))}>
                    New chat
                  </Button>
                ) : (() => {
                  const accs = model.accounts.map((a) => ({ a, list: cs.filter((c) => c.accountId === a.id) })).filter((x) => x.list.length > 0);
                  const room = accs.length <= 2;
                  return accs.map(({ a, list }) => (
                    <span key={a.id} title={`${a.name}: ${chatsTitle(list, 'in this task')}`}>
                      <Own account={a} /> {room ? chatsText(list.length) : list.length}
                    </span>
                  ));
                })()}
              </div>
            )}
          </div>
        ) : (
          <div id={bodyId} style={{ display: 'contents' }}>
            {bare && (
              <div className="first">
                <p>No chats yet</p>
                <Button kind="filled" onClick={guard(() => props.onNewChatIn(r.t))}>
                  New chat
                </Button>
              </div>
            )}
          </div>
        )}
      </section>,
    );
  }
  for (const [k, n] of Object.entries(L.pos)) {
    if (n.folded) continue; // drawn in the regions loop above
    const style: React.CSSProperties = { transform: `translate(${n.x}px,${n.y}px)`, zIndex: 2 };
    if (n.proj) {
      const p = model.project(k.slice(5))!;
      els.push(
        <section key={k} className="proj" style={{ ...style, height: n.h }} onClick={guard(() => props.onGo(p.id))}>
          <ProjCard model={model} projectId={p.id} onGo={props.onGo} onGoTask={props.onGoTask} guard={guard} />
        </section>,
      );
    } else if (n.port) {
      const p = model.project(k.slice(5));
      els.push(
        <button key={k} className="port" style={style} onClick={guard(() => props.onGo(k.slice(5)))}>
          <span>{p?.name ?? 'Another project'}</span>
          <small>Open project</small>
        </button>,
      );
    } else if (n.suggest) {
      const task = model.task(k.slice(4))!;
      const by = model.named(task.suggestedBy);
      els.push(
        <div key={k} className="sugg" style={{ ...style, width: n.w, height: n.h }} onClick={guard(() => props.onPickTask(task.id))}>
          <small>Suggested task</small>
          <strong>{task.name}</strong>
          <p title={task.reason ?? ''}>{task.reason}</p>
          <div className="f">
            <span>{by ? <>from <Own account={model.account(by.accountId)} /> {by.name}</> : 'Suggested by a chat'}</span>
            <Button small title="Not this task" disabled={props.starting.has(task.id)} onClick={guard(() => props.onDismissSuggested(task.id))}>
              Dismiss
            </Button>
            <Button small kind="filled" title="Make its worktree and start it" disabled={props.starting.has(task.id)} onClick={guard(() => props.onStartSuggested(task.id))}>
              {props.starting.has(task.id) ? 'Starting…' : 'Start'}
            </Button>
          </div>
        </div>,
      );
    } else {
      const c = model.chat(k)!;
      els.push(
        <ChatNode
          key={k}
          model={model}
          c={c}
          tray={trays.get(k)}
          x={n.x}
          y={n.y}
          manages={model.managed(k).length}
          sel={sel === k}
          fade={!!only && c.accountId !== only}
          act={act}
        />,
      );
    }
  }
  for (const r of L.rs) {
    const ca = model.chat(r.p.m.a);
    const cb = model.chat(r.p.m.b);
    if (!ca || !cb) continue;
    const a = model.account(ca.accountId);
    const b = model.account(cb.accountId);
    const trips = model.roundTrips(ca.id, cb.id);
    els.push(
      <button
        key={'p:' + r.p.k}
        className={'pill' + (hot(r.p) ? ' hot' : '')}
        style={{ left: r.px, top: r.py, maxWidth: r.lw, zIndex: 3 }}
        title={`${gist(r.p.m.msg)}\nClick to read it`}
        onClick={guard(() => props.onPickMsg(r.p.m.id))}
      >
        {a.id !== b.id ? (
          <b title={`${a.name} to ${b.name}`}>
            <AccountIcon account={a} />
            →
            <AccountIcon account={b} />
          </b>
        ) : (
          <i>{r.ar}</i>
        )}{' '}
        {r.lw - labelWidth(model, r.p.m.msg, false) >= 28 && <span>{gist(r.p.m.msg)}</span>}
        {trips > 0 && (
          <span className="rt" title={`${trips} round ${trips === 1 ? 'trip' : 'trips'} between these chats`}>
            ×{trips}
          </span>
        )}
      </button>,
    );
  }

  return (
    <main className="map" ref={mapRef} aria-label="Live map" onClick={() => !skip.current && props.onBlank()}>
      <div className="world" ref={worldRef}>
        {els}
        <svg className="lines" style={{ zIndex: 1 }}>
          <g>
            {boss.map((d, i) => (
              <path key={i} className="boss" d={d} />
            ))}
          </g>
          <g>
            {L.rs.map((r) => (
              <path key={r.p.k} className={'msg' + (hot(r.p) ? ' hot' : '')} data-p={r.p.k} d={round(r.pts)} />
            ))}
          </g>
          <g ref={flyRef} />
        </svg>
      </div>
      <div className="tools" onClick={(e) => e.stopPropagation()}>
        <div className="zoom" role="group" aria-label="Zoom">
          <IconButton small icon="minus" label="Zoom out" title="Zoom out (⌘−)" onClick={() => zoom(1 / 1.2)} />
          <Button
            small
            title="Fit map (⌘0)"
            onClick={() => {
              Object.assign(t.current, fitTransform(L, area, true), { manual: false, whole: true, hold: false });
              move(true);
            }}
          >
            Fit
          </Button>
          <IconButton small icon="plus" label="Zoom in" title="Zoom in (⌘+)" onClick={() => zoom(1.2)} />
        </div>
        {(pairsHidden > 0 || allPairs) && (
          <span className="note">
            {allPairs ? 'Lines for every pair of chats' : `${pairsHidden} older ${pairsHidden === 1 ? 'pair of chats' : 'pairs of chats'} hidden`}
            <button className="lnk" onClick={() => setAllPairs(!allPairs)}>
              {allPairs ? 'Newest only' : 'Show'}
            </button>
          </span>
        )}
        {model.app.messagesHidden > 0 && (
          <span className="note" title="The map and the log show the newest messages only">
            {model.app.messagesHidden} older {model.app.messagesHidden === 1 ? 'message' : 'messages'} hidden
          </span>
        )}
      </div>
      {props.toast}
    </main>
  );
}

interface CardActs {
  goOn(c: Chat): void;
  open(c: Chat): void;
  full(c: Chat): void;
  agent(c: Chat, agentId: Id): void;
  foldAgents(c: Chat, group: Id): void;
  answer(c: Chat, requestId: string, allow: boolean): void;
  restart(c: Chat): void;
  move(c: Chat, accountId: Id): void;
  switchModel(c: Chat, model: string): void;
  rules(c: Chat): void;
  remove(id: Id): void;
}
interface CardProps {
  model: Model;
  c: Chat;
  tray: Tray | undefined;
  x: number;
  y: number;
  manages: number;
  sel: boolean;
  fade: boolean;
  act: CardActs;
}

const sameCard = ({ model: was, ...a }: CardProps, { model, ...b }: CardProps) => (Object.keys(b) as (keyof typeof b)[]).every((k) => a[k] === b[k]) && model.showsSame(was, b.c);

const ChatNode = memo(function ChatNode(props: CardProps) {
  const { model, c, act, tray } = props;
  const a = model.account(c.accountId);
  const info = model.infoOf(c);
  const edge = model.edge(c);
  // A click on something in the card is not one on the card.
  const own = (f: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    f();
  };
  const [askPin, setAskPin] = useState(false);
  const [askHover, setAskHover] = useState(false);
  const pending = info.open[0];
  const reqId = pending?.requestId ?? '';
  const showAsk = !!pending && (askPin || askHover);
  useEffect(() => setAskPin(false), [reqId]);
  useEffect(() => {
    if (!askPin) return;
    const off = () => setAskPin(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setAskPin(false);
      }
    };
    document.addEventListener('mousedown', off);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('mousedown', off);
      document.removeEventListener('keydown', key, true);
    };
  }, [askPin]);
  const moved = c.moved && model.now - Date.parse(c.moved.at) < 24 * 60 * 60_000 ? c.moved : null;
  const movedFrom = moved ? model.account(moved.fromAccountId).name : null;
  const movedTitle = moved
    ? `Moved from ${movedFrom} at ${clock(moved.at)} (${moved.why === 'limit' ? 'limit reached' : 'moved by you'}, ${moved.mode === 'fork' ? 'session copied' : 'summary'})`
    : undefined;
  const cls = 'node' + (edge && ' ' + edge) + (tray ? ' has-tray' : '') + (props.sel ? ' sel' : '') + (props.fade ? ' fade' : '');
  return (
    <div
      className={cls}
      style={{ transform: `translate(${props.x}px,${props.y}px)`, zIndex: showAsk ? 12 : 2 }}
      tabIndex={0}
      role="button"
      aria-label={`${c.name}, ${a.name}, ${model.label(c)}`}
      onClick={own(() => act.open(c))}
      onDoubleClick={own(() => act.full(c))}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          act.open(c);
        }
      }}
    >
      <div className="acc" style={{ '--c': accColor(a) } as React.CSSProperties}>
        <Icon name={a.look.icon} />
        {a.name}
        {movedFrom && (
          <span className="moved" title={movedTitle}>
            from {movedFrom}
          </span>
        )}
        <span className="m">
          {model.modelLabel(c).replace('Gemini 4 ', '')}
          {c.effort ? ` · ${c.effort}` : ''}
        </span>
      </div>
      <div className="nb">
        <div className="t">
          <Sign is={model.dot(c)} title={model.label(c)} />
          <strong className={c.unread ? 'unread' : ''}>{c.name}</strong>
          {c.isCoder ? (
            <span className="note" title={`The one chat that answers for the code in this task${props.manages ? `. It manages ${props.manages}` : ''}`}>
              writes the code
            </span>
          ) : (
            props.manages > 0 && <span className="note">manages {props.manages}</span>
          )}
          <TrailButton icon of={{ chatId: c.id }} />
        </div>
        <div className="d">
          <Word is={model.dot(c)}>{model.word(c)}</Word>
          <span title={info.doing}>{c.found && !asksThere(c) ? [c.found === 'command' ? model.whereFound(c) : c.closedAt ? `Closed at ${clock(c.closedAt)}` : `In ${foundPlace(c)}`, model.does(c)].filter(Boolean).join(' · ') : model.does(c)}</span>
          {c.found && (
            <Button small title={c.closedAt ? 'Goes on with it in the app, on its real screen' : `${c.found === 'command' ? model.whereFound(c) : `Still open in ${foundPlace(c)}`}: shows the ways to go on here`} onClick={own(() => act.goOn(c))}>
              Continue here{c.closedAt ? '' : '…'}
            </Button>
          )}
          {(c.state === 'stopped' || c.state === 'crashed') && <RemoveButton c={c} onRemove={act.remove} />}
        </div>
        {!pending && c.state !== 'crashed' && c.state !== 'account_limit' && <Meter model={model} c={c} jobs={info.jobs} />}
      </div>
      {/* In the meter's place, so a card that asks is no larger and moves no other. */}
      {pending ? (
        <div
          className="ask"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseEnter={() => setAskHover(true)}
          onMouseLeave={() => setAskHover(false)}
          onFocus={() => setAskHover(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setAskHover(false);
          }}
        >
          {showAsk && (
            <div className="ask-pop" role="region" aria-label="Full request">
              <p>
                Wants to {wantsTo(pending.tool)}
                {info.open.length > 1 ? ` (1 of ${info.open.length})` : ''}
              </p>
              <ToolInput tool={pending.tool} input={pending.input} />
            </div>
          )}
          <Wanted p={pending} of={info.open.length} pinned={askPin} onToggle={() => setAskPin((v) => !v)} />
          <AllowButton requestKey={`${c.id}:${pending.requestId}`} small onAllow={() => act.answer(c, pending.requestId, true)} />
          <Button small onClick={() => act.answer(c, pending.requestId, false)}>
            Deny
          </Button>
        </div>
      ) : c.state === 'crashed' ? (
        <div className="ask" onClick={(e) => e.stopPropagation()}>
          <span className="why" title={`${info.doing}\nRestart starts its CLI again; the chat keeps what it knew.`}>
            It keeps what it knew.
          </span>
          <Button small onClick={() => act.restart(c)}>
            Restart
          </Button>
        </div>
      ) : (
        c.state === 'account_limit' && (() => {
          const next = freeMoveAccount(model, c);
          const alt = alternateModel(model, c);
          if (c.limitModel) {
            const label = modelLimitLabel(c.limitModel);
            return (
              <div className="ask" onClick={(e) => e.stopPropagation()}>
                {!alt && (
                  <span className="why" title={next ? `Move to ${next.name} (where ${label} still has room).` : `${label} is full on ${a.name}.`}>
                    {next ? `Move to ${next.name}` : `${label} limit`}
                  </span>
                )}
                {alt && (
                  <Button
                    small className="trim"
                    title={`Continue with ${alt.label} on ${a.name}`}
                    onClick={() => act.switchModel(c, alt.id)}
                  >
                    Use {alt.label}
                  </Button>
                )}
                {next && (
                  <Button
                    small
                    title={`Move this chat to ${next.name} (where ${label} still has room)`}
                    onClick={() => act.move(c, next.id)}
                  >
                    Move
                  </Button>
                )}
                <Button small title="Turn on automatic handover in Rules" onClick={() => act.rules(c)}>
                  Rules
                </Button>
              </div>
            );
          }
          return (
            <div className="ask" onClick={(e) => e.stopPropagation()}>
              <span className="why" title={next ? `Move to ${next.name}, or set automatic handover in Rules.` : 'No other allowed account is free right now.'}>
                {next ? `Move to ${next.name}` : 'No other account free'}
              </span>
              {next && (
                <Button small title={`Move this chat to ${next.name}`} onClick={() => act.move(c, next.id)}>
                  Move
                </Button>
              )}
              <Button small title="Turn on automatic handover in Rules" onClick={() => act.rules(c)}>
                Rules
              </Button>
            </div>
          );
        })()
      )}
      {tray && <AgentTray t={tray} onAgent={(id) => act.agent(c, id)} onFold={(group) => act.foldAgents(c, group)} />}
    </div>
  );
}, sameCard);

// What a chat asks to do, in the room a card has: of a path its end, where the file's name is.
// Hovering or clicking opens the full command/diff preview without leaving the map.
function Wanted({ p, of, pinned, onToggle }: { p: Pending; of: number; pinned: boolean; onToggle(): void }) {
  const text = inputText(p.input);
  const path = writePreview(p.tool, p.input)?.path ?? (/^\S*\/\S*$/.test(text) ? text : null);
  return (
    <>
      {of > 1 && <span>1 of {of}</span>}
      <button type="button" className="want-btn" aria-expanded={pinned} title="Click to pin full request" onClick={onToggle}>
        <code className={path ? 'path' : ''}>
          <bdi>{path ? shortPath(path) : text}</bdi>
        </code>
      </button>
    </>
  );
}

function ProjCard({
  model,
  projectId,
  onGo,
  onGoTask,
  guard,
}: {
  model: Model;
  projectId: Id;
  onGo(projectId: Id): void;
  onGoTask(projectId: Id, taskId: Id): void;
  guard(f: () => void): (e: React.MouseEvent) => void;
}) {
  const p = model.project(projectId)!;
  const cs = model.chats.filter((c) => c.projectId === projectId && model.live(c));
  const q = cs.filter((c) => model.needsYou(c)).length;
  const agents = cs.reduce((n, c) => n + workingAgents(c).length, 0);
  const row = (key: string, n: string, l: Chat[], onClick: () => void) => {
    const sum = taskSummary(model, l);
    return (
      <li key={key}>
        <button className="proj-row" title={chatsTitle(l, key === 'lone' ? `shared in ${p.name}` : `in ${n}`)} onClick={guard(onClick)}>
          <Sign is={sum.dot} />
          <span>{n}</span>
          <small>
            {chatsText(l.length)}
            {sum.working ? `, ${sum.working} working` : ''}
          </small>
        </button>
      </li>
    );
  };
  const lone = cs.filter((c) => !c.taskId);
  const accs = model.accounts.map((a) => ({ a, list: cs.filter((c) => c.accountId === a.id) })).filter((x) => x.list.length > 0);
  const room = accs.length <= 3;
  return (
    <>
      <h3>
        <button className="proj-title" onClick={guard(() => onGo(p.id))}>
          {p.name}
        </button>
        {q > 0 && (
          <Chip small tone="needs">
            {q} {q === 1 ? 'needs you' : 'need you'}
          </Chip>
        )}
      </h3>
      <code title={shortPath(p.repoPath)}>{shortPath(p.repoPath)}</code>
      {agents > 0 && <small className="ags">{agents === 1 ? '1 agent works' : `${agents} agents work`}</small>}
      <ul>
        {model.openTasks(projectId).map((t) => row(t.id, t.name, cs.filter((c) => c.taskId === t.id), () => onGoTask(projectId, t.id)))}
        {lone.length > 0 && row('lone', 'Shared chats', lone, () => onGo(projectId))}
      </ul>
      <div className="f">
        {accs.map(({ a, list }) => (
          <span key={a.id} title={`${a.name}: ${chatsTitle(list, `in ${p.name}`)}`}>
            <Own account={a} /> {room ? chatsText(list.length) : list.length}
          </span>
        ))}
      </div>
    </>
  );
}

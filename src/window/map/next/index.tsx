// The new map, running, without a look. Nobody sees it: App.tsx shows it only in a build with VITE_MAP_NEXT=1.
//
// To give it its look, in this order:
//  1. looks.tsx and looks.css are yours: one component per kind of thing, line, word and movement. Props in, markup out. The
//     top of looks.tsx says how sizes, text from far, pointing and carrying work. Change no other file for a look.
//  2. The CSS width of a thing at `near` and what it holds give its box. Boxes are measured and laid out by themselves.
//  3. Left to right or top to bottom, how much air, how near lines come: FORM in ground.ts. Corners: RADIUS in looks.tsx.
//  4. From which zoom on `middle` and `near` show: `steps`, below. What tools and panels cover: `pad`.
//  5. A field that a look needs and a thing does not have: add it in scene.ts, where the state of the app becomes things.
//  6. Colours of claude, gemini: ChatThing.provider. Yellow: is === 'asks'. Red: is === 'failed', or team.failed.
//  7. Look at it: npx vite, then /?map-next=swarm (alone, four, many, stress, empty), and &play to see things happen.
//  8. Measure again what moves (60 frames, 0 % at rest): shadows, blur and filters were never measured on the stage.
//
// How it runs: scene.ts says what is there, Measure (below) how large each is, ground.ts where it stands and how the lines go,
// the stage draws, pans and zooms. Each step gives back what it gave before when nothing changed for it.
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type Ref } from 'react';
import { events, type MapState } from '../../../shared/map-data';
import type { Id, TranscriptEvent } from '../../../shared/protocol';
import { resultLine } from '../../../shared/result';
import type { Drawn, Size as Box, Spot } from '../geometry/types';
import { wayOf, type Way } from '../geometry/travel';
import type { Size } from '../stage/sight';
import { Stage, type Body, type Link, type StageHandle } from '../stage/Stage';
import { reveal, type View } from '../view';
import { boxOf, lay, roomFor, type Laid, type Own } from './ground';
import { Acts, readStand, writeStand } from './kept';
import { LineLookOf, LookOf, RADIUS, ToolsLook, WordsLook } from './looks';
import { OLDER, YOU, movesOf, neighbours, sceneOf, type Scene, type Thing, type Tie } from './scene';
import { Touch, TouchContext, useTouched } from './touch';
import { Trips, type TripsHandle } from './Trips';
import './next.css';

export type Opened = { is: 'chat'; chat: Id } | { is: 'agent'; chat: Id; agent: Id | null } | { is: 'message'; id: Id }; // agent null: all of them

export interface MapNextProps {
  ref?: Ref<MapNextHandle>;
  app: MapState;
  transcripts: Readonly<Record<Id, readonly TranscriptEvent[]>>;
  project: Id;
  offline?: boolean; // the state is old
  sel: string | null; // the chat that is open, or m#<message>
  overlay?: number; // px at the right that a panel covers
  onOpen(what: Opened): void;
  onBlank(): void; // nothing is chosen any more
  children?: ReactNode; // over the map
}
export interface MapNextHandle {
  fit(): void;
  zoom(by: number): void;
  tidy(): void;
  undo(): boolean; // the last act on the places. false: there was none
}

// Another project is another map.
export const MapNext = memo(function MapNext(props: MapNextProps) {
  return <OneMap key={props.project} {...props} />;
});

interface Standing extends Body {
  thing: Thing;
}
interface Joined extends Link {
  tie: Tie;
  way: Way;
  drawn: Drawn;
}

const KEEP_MS = 500;
const steps = { middle: 0.35, near: 0.6 };
const draw = (b: Standing, size: Size) => <Frame thing={b.thing} size={size} />;
const drawLink = (l: Joined, size: Size) => <LineFrame link={l} size={size} />;

function OneMap({ ref, app, transcripts, project, offline = false, sel, overlay = 0, onOpen, onBlank, children }: MapNextProps) {
  const room = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle>(null);
  const trips = useRef<TripsHandle>(null);
  const [touch] = useState(() => new Touch());
  const [, drawAgain] = useReducer((n: number) => n + 1, 0);

  /* ---------- who is there ---------- */

  const [all, setAll] = useState(false);
  const [beat, setBeat] = useState(0);
  const last = useRef<{ said: Record<Id, string>; scene: Scene | null; laid: Laid | null }>({ said: {}, scene: null, laid: null });
  const said = useMemo(() => (last.current.said = lastSaid(transcripts, last.current.said)), [transcripts]);
  const scene = useMemo(() => (last.current.scene = sceneOf(app, { project, now: Date.now(), said, all }, last.current.scene)), [app, project, said, all, beat]);

  // Somebody can fall silent, and a talk grows old, without any news.
  const live = scene.ties.some((t) => (t.kind === 'leads' ? t.works : t.fresh));
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => document.hidden || setBeat((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [live]);

  /* ---------- how large it is ---------- */

  // Measured off the screen before the picture that needs it, so nothing is ever drawn with a wrong size.
  const sizes = useRef<ReadonlyMap<string, Box>>(new Map());
  const measured = useRef(new Map<string, Thing | Tie>());
  const probe = useRef<HTMLSpanElement>(null);
  const open = [...scene.things, ...scene.ties].filter((x) => measured.current.get(x.id) !== x);
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open.length) return;
    const next = new Map(sizes.current);
    const there = new Set([...scene.things, ...scene.ties].map((x) => x.id));
    for (const id of next.keys()) if (!there.has(id)) next.delete(id);
    const boxes = [...layer.current!.children] as HTMLElement[];
    open.forEach((x, i) => {
      const { width: w, height: h } = boxes[i]!.getBoundingClientRect();
      measured.current.set(x.id, x);
      next.set(x.id, 'from' in x ? { w: Math.ceil(w), h: Math.ceil(h) } : roomFor({ w, h }, next.get(x.id)));
    });
    for (const id of measured.current.keys()) if (!there.has(id)) measured.current.delete(id);
    sizes.current = next;
    drawAgain();
  });
  // Another size of the text, or a font that came late: all of it is measured again.
  useEffect(() => {
    let first = true;
    const eye = new ResizeObserver(() => {
      if (first) return void (first = false);
      measured.current.clear();
      drawAgain();
    });
    eye.observe(probe.current!);
    return () => eye.disconnect();
  }, []);

  /* ---------- where it stands ---------- */

  const [stand] = useState(() => readStand(project));
  const [acts] = useState(() => new Acts());
  const [own, setOwn] = useState<Own>(stand.own);
  const [held, setHeld] = useState<{ id: string; at: Spot; base: Laid } | null>(null); // what is carried, and how all stood before
  const aspect = () => {
    const el = room.current;
    return el?.clientHeight ? Math.min(3, Math.max(0.6, (el.clientWidth - overlay) / el.clientHeight)) : 1.8;
  };
  const was = last.current.laid;
  const now = sizes.current;
  const laid = useMemo(() => {
    if (!now.size) return null;
    if (held) return lay(scene, now, { ...own, [held.id]: held.at }, held.base, aspect());
    return (last.current.laid = was ? lay(scene, now, own, was, aspect()) : lay(scene, now, own, null, aspect(), stand.places, !stand.fresh));
  }, [scene, now, own, held, was]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPlace = useCallback(
    (id: string, at: Spot, done: boolean) => {
      const base = last.current.laid;
      const from = base?.places[id];
      if (!base || !from) return;
      if (!done) return setHeld((h) => (h ? { ...h, id, at } : { id, at, base }));
      setHeld(null);
      if (at.x === from.x && at.y === from.y) return;
      acts.did({ places: base.places, own });
      const mine = { ...own, [id]: at };
      last.current.laid = lay(last.current.scene!, sizes.current, mine, base, aspect());
      setOwn(mine);
    },
    [own], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const tidy = useCallback(() => {
    const laid = last.current.laid;
    if (!laid) return;
    acts.did({ places: laid.places, own });
    last.current.laid = lay(last.current.scene!, sizes.current, {}, laid, aspect(), laid.places, true);
    setOwn({});
    void stage.current?.fit();
  }, [own]); // eslint-disable-line react-hooks/exhaustive-deps
  const undo = useCallback(() => {
    const to = acts.back();
    const laid = last.current.laid;
    if (!to || !laid) return false;
    last.current.laid = lay(last.current.scene!, sizes.current, to.own, { ...laid, key: '', lineKey: '' }, aspect(), to.places);
    setOwn(to.own);
    drawAgain();
    return true;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Those who left are forgotten, also as the user's own places.
  const keep = useRef(() => {});
  keep.current = () => {
    const laid = last.current.laid;
    if (laid) writeStand(project, { places: laid.places, own: Object.fromEntries(Object.entries(own).filter(([id]) => laid.places[id])) });
  };
  useEffect(() => {
    if (held || !laid) return;
    const timer = setTimeout(() => keep.current(), KEEP_MS);
    return () => clearTimeout(timer);
  }, [laid, held]);
  useEffect(() => () => keep.current(), []);

  /* ---------- what the stage gets ---------- */

  const drawnBodies = useRef<Standing[]>([]);
  const bodies = useMemo(() => {
    if (!laid) return drawnBodies.current;
    const old = new Map(drawnBodies.current.map((b) => [b.id, b]));
    const leader = new Map(scene.ties.flatMap((t) => (t.kind === 'leads' ? [[t.to, t.from] as const] : [])));
    const next = scene.things.flatMap((thing): Standing[] => {
      const r = laid.places[thing.id];
      if (!r) return [];
      const o = old.get(thing.id);
      if (o && o.thing === thing && o.x === r.x && o.y === r.y && o.w === r.w && o.h === r.h) return [o];
      const up = laid.places[leader.get(thing.id) ?? ''];
      return [{ id: thing.id, name: thing.name, thing, ...r, ...(up && { from: { x: up.x + (up.w - r.w) / 2, y: up.y + (up.h - r.h) / 2 } }) }];
    });
    const old2 = drawnBodies.current;
    return (drawnBodies.current = next.length === old2.length && next.every((b, i) => b === old2[i]) ? old2 : next);
  }, [scene, laid]);

  const drawnLinks = useRef<Joined[]>([]);
  const links = useMemo(() => {
    if (!laid) return drawnLinks.current;
    const old = new Map(drawnLinks.current.map((l) => [l.id, l]));
    const next = scene.ties.flatMap((tie): Joined[] => {
      const drawn = laid.drawing[tie.id];
      if (!drawn) return [];
      const o = old.get(tie.id);
      if (o?.drawn === drawn) return [o.tie === tie ? o : { ...o, tie }];
      return [{ id: tie.id, tie, drawn, way: wayOf(drawn.pts, RADIUS), box: boxOf(drawn.pts) }];
    });
    const old2 = drawnLinks.current;
    return (drawnLinks.current = next.length === old2.length && next.every((l, i) => l === old2[i]) ? old2 : next);
  }, [scene, laid]);
  const ways = useMemo(() => new Map(links.map((l) => [l.id, l.way])), [links]);

  useLayoutEffect(() => touch.join(neighbours(scene.ties)), [touch, scene.ties]);

  /* ---------- what just happened ---------- */

  const before = useRef<{ app: MapState; scene: Scene } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { app, scene };
    if (!was || was.app === app || offline || document.hidden || !room.current?.clientWidth) return;
    const moves = movesOf(events(was.app, app, Date.now(), transcripts), scene, was.scene);
    if (moves.length) trips.current?.go(moves);
  }, [app, scene]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- choosing ---------- */

  const [chosen, setChosen] = useState<string | null>(null);
  const back = useRef<{ from: View; to: View } | null>(null); // where he looked from before the map made room for what he chose
  const show = (id: string | null) => {
    touch.choose(id);
    setChosen(id);
  };
  // What was opened or closed beside the map is chosen here too.
  useEffect(() => {
    const on = sel?.startsWith('m#') ? scene.ties.find((t) => t.kind === 'talks' && t.message === sel.slice(2))?.id : sel ? scene.at.get(sel) : null;
    if (sel && chosen && scene.things.some((t) => t.id === chosen && 'chat' in t && t.chat === sel)) return; // an agent of that chat
    if (on !== undefined) show(on);
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const [s, el] = [stage.current, room.current];
    if (!s || !el?.clientWidth) return;
    const v = s.view();
    if (!chosen) {
      const b = back.current;
      back.current = null;
      if (b && Math.abs(b.to.tx - v.tx) + Math.abs(b.to.ty - v.ty) < 2 && b.to.scale === v.scale) void s.glide(b.from);
      return;
    }
    const r = last.current.laid?.places[chosen];
    if (!r) return;
    const to = reveal(v, r, { width: el.clientWidth - overlay, height: el.clientHeight - pad.bottom });
    if (to.tx === v.tx && to.ty === v.ty) return;
    back.current = { from: back.current?.from ?? v, to };
    void s.glide(to);
  }, [chosen, overlay]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = useRef({ open: (_: string) => {}, blank: () => {} });
  act.current = {
    open(id) {
      const x = scene.things.find((t) => t.id === id) ?? scene.ties.find((t) => t.id === id);
      if (!x) return;
      if (x.id === OLDER) return setAll(true);
      const waits = x.id === YOU ? (x as Extract<Thing, { kind: 'you' }>).asks[0]?.id : undefined; // of him: who waits for him
      show(waits ?? id);
      if (waits) onOpen({ is: 'chat', chat: waits });
      else if (x.kind === 'lead' || x.kind === 'chat') onOpen({ is: 'chat', chat: x.id });
      else if (x.kind === 'team') onOpen({ is: 'agent', chat: x.chat, agent: null });
      else if (x.kind === 'agent') onOpen({ is: 'agent', chat: x.chat, agent: x.agent.id });
      else if (x.kind === 'talks' && x.message) onOpen({ is: 'message', id: x.message });
    },
    blank() {
      show(null);
      onBlank();
    },
  };
  const openIt = useCallback((id: string) => act.current.open(id), []);

  const idAt = (e: { target: EventTarget }) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-body],[data-line]');
    return el?.dataset.line ?? el?.dataset.body ?? null;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !chosen) return;
    e.preventDefault();
    e.stopPropagation();
    act.current.blank();
  };
  const onClick = (e: React.MouseEvent) => {
    if (chosen && !(e.target as Element).closest('[data-body],[data-line],button,a')) act.current.blank();
  };

  const tools = useMemo(() => ({ fit: () => void stage.current?.fit(), zoom: (by: number) => stage.current?.zoom(by), tidy }), [tidy]);
  useImperativeHandle(ref, () => ({ ...tools, undo }), [tools, undo]);

  const pad = useMemo(() => ({ left: 24, top: 16, right: 24 + overlay, bottom: 56 }), [overlay]);
  // The stage is not asked again when nothing that it shows has changed.
  const picture = useMemo(
    () => (
      <Stage<Standing, Joined> ref={stage} label="Live map" bodies={bodies} draw={draw} links={links} drawLink={drawLink} pad={pad} steps={steps} onOpen={openIt} onPlace={onPlace} over={<ToolsLook {...tools} />}>
        {links.map((l) => l.drawn.words && <Words key={l.id} link={l} onOpen={openIt} />)}
        <Trips ref={trips} ways={ways} />
      </Stage>
    ),
    [bodies, links, ways, pad, onPlace, openIt, tools],
  );

  return (
    <TouchContext value={touch}>
      <div
        ref={room}
        className="nx"
        data-offline={offline || undefined}
        onKeyDown={onKeyDown}
        onClick={onClick}
        onPointerOver={(e) => e.pointerType !== 'touch' && !e.buttons && touch.point(idAt(e))}
        onPointerLeave={() => touch.point(null)}
        onFocus={(e) => e.target.matches(':focus-visible') && touch.point(idAt(e), true)}
        onBlur={() => touch.point(null)}
      >
        {picture}
        {children}
        <div ref={layer} className="nx-measure" aria-hidden="true" inert>
          {open.map((x) => ('from' in x ? <Near key={x.id}>{x.words || x.kind === 'talks' ? <WordsLook tie={x} short={false} /> : null}</Near> : <Near key={x.id}>{<LookOf thing={x} size="near" />}</Near>))}
        </div>
        <span ref={probe} className="nx-measure" style={{ width: '10em', height: '1lh' }} aria-hidden="true" />
      </div>
    </TouchContext>
  );
}

const Near = ({ children }: { children: ReactNode }) => <div className="nx-frame">{children}</div>;

/* ---------- what stands around each look ---------- */

const Frame = memo(function Frame({ thing, size }: { thing: Thing; size: Size }) {
  const look = useMemo(() => <LookOf thing={thing} size={size} />, [thing, size]);
  return (
    <div className="nx-frame" data-kind={thing.kind} data-touch={useTouched(thing.id)}>
      {look}
    </div>
  );
});

const LineFrame = memo(function LineFrame({ link: { tie, way }, size }: { link: Joined; size: Size }) {
  const look = useMemo(() => <LineLookOf tie={tie} way={way} size={size} />, [tie, way, size]);
  return (
    <g className="nx-frame" data-kind={tie.kind} data-touch={useTouched(tie.id)}>
      {look}
    </g>
  );
});

const Words = memo(function Words({ link: { tie, drawn }, onOpen }: { link: Joined; onOpen(id: string): void }) {
  const w = drawn.words!;
  const touched = useTouched(tie.id);
  const all = { className: 'nx-line-words nx-frame', 'data-line': tie.id, 'data-kind': tie.kind, 'data-touch': touched, style: { transform: `translate(${w.x}px,${w.y}px)`, width: w.w, height: w.h } };
  const look = <WordsLook tie={tie} short={!w.whole} />;
  if (tie.kind === 'leads') return <div {...all}>{look}</div>;
  return (
    <button {...all} aria-label={tie.name} title={tie.words} onClick={() => onOpen(tie.id)}>
      {look}
    </button>
  );
});

/* ---------- what a chat said last ---------- */

const sentences = new WeakMap<readonly TranscriptEvent[], string>();
// The same object while nobody said anything new: then nothing at all is worked out again for a new line of a transcript.
export function lastSaid(all: Readonly<Record<Id, readonly TranscriptEvent[]>>, was: Record<Id, string>): Record<Id, string> {
  const out: Record<Id, string> = {};
  for (const [id, lines] of Object.entries(all)) {
    let text = sentences.get(lines);
    if (text === undefined) {
      const item = lines.findLast((e) => e.item.type === 'assistant_text')?.item;
      sentences.set(lines, (text = item?.type === 'assistant_text' ? resultLine(item.text) : ''));
    }
    if (text) out[id] = text;
  }
  const keys = Object.keys(out);
  return keys.length === Object.keys(was).length && keys.every((k) => out[k] === was[k]) ? was : out;
}

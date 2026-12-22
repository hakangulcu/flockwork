// The stage on which the map stands: it pans, zooms and glides, draws only what is in view and says how large that is on the
// screen. It knows nothing of chats and has no look: `draw` gives what a body shows, `drawLink` the line between two. A body
// that is out of view keeps its place and its name, so that the keyboard and a screen reader still find it.
//
// Hand over the same object for a body that did not change, and the same `draw`: what is the same is not rendered again.
import { memo, startTransition, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { isTypingTarget } from '../../shortcuts';
import type { Rect } from '../layout';
import { near, reveal, type Dir, type Room, type View } from '../view';
import { Camera } from './camera';
import { listen } from './hands';
import { STEPS, around, boundsOf, hold, inkAt, meet, sizeAt, toDraw, zoomAt, type Limits, type Pad, type Size, type Steps } from './sight';
import './stage.css';

export interface Body extends Rect {
  id: string;
  name: string; // what a screen reader says
  from?: { x: number; y: number }; // where it comes from when it is new: the corner it starts at
}
export interface Link {
  id: string;
  box: Rect; // of the whole line: it is drawn when this is in view
}

export interface StageHandle {
  readonly world: HTMLElement; // on it stands what moves, in px of the map
  view(): View;
  fit(): Promise<boolean>;
  zoom(by: number): void; // about the middle
  glide(to: View): Promise<boolean>;
  show(what: string | Rect): Promise<boolean>; // a body or a place, large enough to be read, in the middle
  focus(id: string): void;
}

export interface StageProps<B extends Body, L extends Link> {
  ref?: Ref<StageHandle>;
  label: string;
  bodies: readonly B[];
  draw: (body: B, size: Size) => ReactNode;
  links?: readonly L[];
  drawLink?: (link: L, size: Size) => ReactNode; // SVG
  children?: ReactNode; // over the bodies, in px of the map
  over?: ReactNode; // over all of it, in px of the screen
  pad?: Pad; // what panels and tools cover, and the air round the map
  steps?: Steps;
  most?: number; // the largest zoom
  onOpen?: (id: string) => void; // a click, or Enter
  onPlace?: (id: string, at: { x: number; y: number }, done: boolean) => void; // carried by its [data-grip]
  onView?: (v: View) => void; // on every frame that moves: render nothing here
}

const PAD: Pad = { left: 24, top: 16, right: 24, bottom: 56 };
const KEY = 1.25; // one press
const REST = 150; // ms without a move
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function Stage<B extends Body, L extends Link>(props: StageProps<B, L>) {
  const { bodies, links, draw, drawLink, pad = PAD, steps = STEPS, most = 1.6 } = props;
  const roomRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [sight, setSight] = useState<{ part: Rect; size: Size } | null>(null);
  const [stop, setStop] = useState<string | null>(null); // the one that Tab goes to
  const [placed, setPlaced] = useState(false); // from then on a newcomer comes in, and does not just stand there
  const fitted = useRef(true); // the user has not looked elsewhere
  const map = useMemo(() => boundsOf(bodies), [bodies]);

  const now = useRef({ props, pad, steps, most, room, map, sight });
  useLayoutEffect(() => {
    now.current = { ...now.current, props, pad, steps, most, room, map };
  });

  /* ---------- where one looks from ---------- */

  const [camera] = useState(() => {
    let timer = 0;
    let ink = 0;
    const paint = (v: View) => {
      const w = worldRef.current;
      if (!w) return;
      w.style.transform = `translate(${v.tx}px,${v.ty}px) scale(${v.scale})`;
      if (inkAt(v.scale) !== ink) w.style.setProperty('--k', String((ink = inkAt(v.scale))));
      now.current.props.onView?.(v);
    };
    const camera: Camera = new Camera({ scale: 1, tx: 0, ty: 0 }, (v) => {
      const w = worldRef.current;
      const { room, sight, steps } = now.current;
      if (!w || !room) return;
      paint(v);
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        // On whole pixels of the screen, so that the text is as sharp as that of a page.
        const px = (n: number) => Math.round(n * devicePixelRatio) / devicePixelRatio;
        camera.view = { ...camera.view, tx: px(camera.view.tx), ty: px(camera.view.ty) };
        paint(camera.view);
      }, REST);
      const part = toDraw(v, room, sight?.part ?? null);
      const size = sizeAt(v.scale, sight?.size ?? null, steps);
      if (part === sight?.part && size === sight.size) return;
      const next = { part, size };
      now.current.sight = next;
      if (sight) startTransition(() => setSight(next)); // the map goes on moving meanwhile
      else setSight(next);
    });
    return camera;
  });

  const limits = (): Limits => {
    const { map, room, pad, most } = now.current;
    return { least: room ? Math.min(0.5, around(map, room, pad, { least: 0.02, most: 1 }).scale) : 0.02, most };
  };
  const held = (v: View) => (now.current.room ? hold(v, now.current.map, now.current.room, now.current.pad) : v);
  const go = useCallback(
    (to: View, soft = true) => {
      if (soft && !calm()) return camera.glide(to);
      camera.put(to);
      return Promise.resolve(true);
    },
    [camera],
  );
  const whole = () => around(now.current.map, now.current.room!, now.current.pad, { least: 0.02, most: 1 });
  const fit = (soft = true) => {
    if (!now.current.room) return Promise.resolve(false);
    fitted.current = true;
    return go(whole(), soft);
  };
  const zoom = (by: number, at?: { x: number; y: number }) => {
    const { room, pad } = now.current;
    if (!room) return;
    fitted.current = false;
    const { x, y } = at ?? { x: (pad.left + room.width - pad.right) / 2, y: (pad.top + room.height - pad.bottom) / 2 };
    void go(held(zoomAt(camera.goal, by, x, y, limits())));
  };
  const show = (what: string | Rect) => {
    const { room, pad, most, steps, props } = now.current;
    const box = typeof what === 'string' ? props.bodies.find((b) => b.id === what) : what;
    if (!box || !room) return Promise.resolve(false);
    fitted.current = false;
    // Large enough to be read, also when not all of it has room then.
    const least = Math.min(most, Math.max(steps.near, camera.view.scale));
    return go(around(box, room, pad, { least, most: Math.max(1, least) }));
  };
  const focus = (id: string) => worldRef.current?.querySelector<HTMLElement>(`:scope>[data-body="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });

  useImperativeHandle(props.ref, () => ({ world: worldRef.current!, view: () => camera.view, fit: () => fit(), zoom, glide: (v) => ((fitted.current = false), go(held(v))), show, focus })); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the room and what stands in it ---------- */

  useLayoutEffect(() => {
    const el = roomRef.current!;
    const measure = () => setRoom((was) => (was?.width === el.clientWidth && was.height === el.clientHeight ? was : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const eye = new ResizeObserver(measure);
    eye.observe(el);
    return () => eye.disconnect();
  }, []);

  // Another window, or a panel beside the map: all of it stays in view if it was, else the same part of it.
  useLayoutEffect(() => {
    if (!room || !bodies.length) return;
    if (fitted.current) void fit(false);
    else camera.put(held(camera.view));
  }, [room, pad.left, pad.top, pad.right, pad.bottom, !bodies.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (room && bodies.length) setPlaced(true);
  }, [room, !bodies.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Something came where one does not see it. Who looks at all of the map goes on doing so; for anybody else nothing moves.
  useEffect(() => {
    if (!room || !placed || !fitted.current || roomRef.current?.dataset.hand) return;
    const v = camera.goal;
    const [x, y] = [map.x * v.scale + v.tx, map.y * v.scale + v.ty];
    if (x < 0 || y < 0 || x + map.w * v.scale > room.width - pad.right / 2 || y + map.h * v.scale > room.height - pad.bottom / 2) void fit();
  }, [map]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => camera.stop(), [camera]);

  /* ---------- the hands and the keys ---------- */

  useEffect(
    () =>
      listen(roomRef.current!, {
        view: () => camera.view,
        pan(tx, ty) {
          fitted.current = false;
          camera.put(held({ ...camera.view, tx, ty }));
        },
        zoom(by, x, y) {
          fitted.current = false;
          camera.put(held(zoomAt(camera.view, by, x, y, limits())));
        },
        grab(id) {
          const { bodies, onPlace } = now.current.props;
          const b = onPlace && bodies.find((b) => b.id === id);
          return b ? { x: b.x, y: b.y } : null;
        },
        carry: (id, at, done) => now.current.props.onPlace?.(id, at, done),
      }),
    [camera],
  );

  const bodyOf = (e: { target: EventTarget }) => (e.target as Element).closest<HTMLElement>('[data-body]')?.dataset.body;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
    const id = bodyOf(e);
    const own = (e.target as HTMLElement).dataset.body === id || !id; // not a button in a body
    const at = bodies.find((b) => b.id === id);
    const v = camera.goal;
    const zooms = e.key === '+' || e.key === '=' ? KEY : e.key === '-' ? 1 / KEY : 0;
    const dir = !e.metaKey && !e.shiftKey && ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, Dir>)[e.key];
    if (zooms) zoom(zooms, at && { x: (at.x + at.w / 2) * v.scale + v.tx, y: (at.y + at.h / 2) * v.scale + v.ty });
    else if ((e.key === '0' && !e.shiftKey) || (e.shiftKey && !e.metaKey && e.code === 'Digit1')) void fit();
    else if (e.shiftKey && !e.metaKey && e.code === 'Digit0') zoom(1 / v.scale);
    else if (dir && own) {
      // From the ground: to the one next to the middle of what one sees.
      const mid = room && { x: (room.width / 2 - v.tx) / v.scale, y: (room.height / 2 - v.ty) / v.scale };
      const off = (b: Rect) => Math.hypot(b.x + b.w / 2 - mid!.x, b.y + b.h / 2 - mid!.y);
      const to = id ? near(Object.fromEntries(bodies.map((b) => [b.id, b])), id, dir) : mid && bodies.length ? bodies.reduce((a, b) => (off(b) < off(a) ? b : a)).id : null;
      if (to) focus(to);
    } else if (e.key === 'Enter' && own && id && props.onOpen) props.onOpen(id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  // What the keyboard goes to comes into view, and no further than needed.
  const onFocus = (e: React.FocusEvent) => {
    const id = bodyOf(e);
    if (!id) return;
    setStop(id);
    const b = bodies.find((b) => b.id === id);
    if (!b || !room || !(e.target as Element).matches(':focus-visible')) return;
    const v = camera.goal;
    const free = { width: room.width - pad.left - pad.right, height: room.height - pad.top - pad.bottom };
    const to = reveal({ ...v, tx: v.tx - pad.left, ty: v.ty - pad.top }, b, free);
    const [tx, ty] = [to.tx + pad.left, to.ty + pad.top];
    if (tx === v.tx && ty === v.ty) return;
    fitted.current = false;
    void go({ ...v, tx, ty });
  };
  const onClick = (e: React.MouseEvent) => {
    const id = bodyOf(e);
    const inner = (e.target as Element).closest('a,button,input,select,textarea,summary,[data-body]');
    if (id && inner?.hasAttribute('data-body')) props.onOpen?.(id);
  };

  /* ---------- what is drawn ---------- */

  const tab = stop && bodies.some((b) => b.id === stop) ? stop : bodies[0]?.id;
  const lines = useMemo(() => sight && drawLink && links?.map((l) => (meet(l.box, sight.part) ? <LinkOf key={l.id} link={l} size={sight.size} draw={drawLink} /> : null)), [links, drawLink, sight]);
  return (
    <div ref={roomRef} className="stage" role="region" aria-label={props.label} tabIndex={-1} onKeyDown={onKeyDown} onFocus={onFocus} onClick={onClick}>
      <div ref={worldRef} className="stage-world" data-size={sight?.size}>
        {sight && (
          <>
            <svg className="stage-links" aria-hidden="true">
              {lines}
            </svg>
            {bodies.map((b) => (
              <BodyOf key={b.id} body={b} size={b.id === stop || meet(b, sight.part) ? sight.size : null} draw={draw} tab={b.id === tab} comes={placed} />
            ))}
            {props.children}
          </>
        )}
      </div>
      {props.over}
    </div>
  );
}

interface BodyProps<B> {
  body: B;
  size: Size | null; // null: out of view
  draw: (body: B, size: Size) => ReactNode;
  tab: boolean;
  comes: boolean;
}
const BodyOf = memo(function BodyOf<B extends Body>({ body: b, size, draw, tab, comes }: BodyProps<B>) {
  const [fresh] = useState(comes);
  const from = fresh && b.from ? { '--from': `translate(${b.from.x}px,${b.from.y}px)` } : null;
  return (
    <div className="stage-body" data-body={b.id} data-size={size ?? undefined} data-new={fresh || undefined} role="group" aria-label={b.name} tabIndex={tab ? 0 : -1} style={{ transform: `translate(${b.x}px,${b.y}px)`, width: b.w, height: b.h, ...from }}>
      {size && draw(b, size)}
    </div>
  );
}, sameBut('comes')) as <B extends Body>(p: BodyProps<B>) => ReactNode;

const LinkOf = memo(function LinkOf<L extends Link>({ link, size, draw }: { link: L; size: Size; draw: (link: L, size: Size) => ReactNode }) {
  return draw(link, size);
}) as <L extends Link>(p: { link: L; size: Size; draw: (link: L, size: Size) => ReactNode }) => ReactNode;

// `comes` counts only when a body is new.
function sameBut<P extends object>(but: keyof P & string) {
  return (a: P, b: P) => (Object.keys(b) as (keyof P & string)[]).every((k) => k === but || a[k] === b[k]);
}

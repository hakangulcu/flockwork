// ?stage in the demo: the stage of the map with invented bodies, to try how it moves and to measure it. No look of the app.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Stage, type Body, type Link, type StageHandle } from '../map/stage/Stage';
import type { Size } from '../map/stage/sight';
import { travel, wayOf } from '../map/stage/travel';
import './stage-page.css';

interface Thing extends Body {
  lead: boolean;
  says: string;
}
interface Line extends Link {
  d: string;
}
const WORDS = 'look at the empty session after a restart and write a failing test before the fix goes in then say what came out of it'.split(' ');
const say = (n: number, from: number) => Array.from({ length: n }, (_, i) => WORDS[(from * 3 + i * 7) % WORDS.length]).join(' ');
const chat = (i: number): Thing => ({ id: `c${i}`, name: say(4, i), says: say(22, i), lead: true, x: (i % 8) * 430, y: Math.floor(i / 8) * 430, w: 330, h: 150 });
const agent = (i: number, of: Thing, n: number, comes: boolean): Thing => ({ id: `a${i}`, name: say(3, i + 5), says: say(8, i), lead: false, x: of.x + (n % 2) * 170, y: of.y + 186 + Math.floor(n / 2) * 84, w: 160, h: 72, ...(comes && { from: { x: of.x + 85, y: of.y + 40 } }) });

function line(id: string, a: Thing, b: Thing): Line {
  const [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h / 2, b.x + b.w / 2, b.y + b.h / 2];
  const bend = Math.max(60, Math.abs(y2 - y1) / 2);
  return { id, d: `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`, box: { x: Math.min(x1, x2), y: Math.min(y1, y2 - bend), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) + 2 * bend } };
}

export function StagePage() {
  const stage = useRef<StageHandle>(null);
  const percent = useRef<HTMLSpanElement>(null);
  const [bodies, setBodies] = useState<Thing[]>(() => {
    const chats = Array.from({ length: 40 }, (_, i) => chat(i));
    return [...chats, ...Array.from({ length: 100 }, (_, i) => agent(i, chats[i % 40]!, Math.floor(i / 40), false))];
  });
  const [last, setLast] = useState('');
  const by = useMemo(() => new Map(bodies.map((b) => [b.id, b])), [bodies]);
  // A line whose two ends stand still stays the same object.
  const kept = useRef(new Map<string, { a: Thing; b: Thing; line: Line }>());
  const links = useMemo(
    () =>
      Array.from({ length: 60 }, (_, i) => {
        const [id, a, b] = [`l${i}`, by.get(`c${(i * 7) % 40}`)!, by.get(`c${(i * 11 + 3) % 40}`)!];
        const was = kept.current.get(id);
        if (was?.a === a && was.b === b) return was.line;
        const made = line(id, a, b);
        kept.current.set(id, { a, b, line: made });
        return made;
      }),
    [by],
  );
  const come = (n = 30) => {
    let left = n;
    const next = () => {
      setBodies((all) => {
        const i = all.length - 40;
        return [...all, agent(i, all[i % 40]!, Math.floor(i / 40), true)];
      });
      if (--left) setTimeout(next, 33);
    };
    next();
  };
  const talk = (n = 10) => {
    const world = stage.current!.world;
    for (const path of [...world.querySelectorAll<SVGPathElement>('.stage-links path')].slice(0, n)) {
      const dot = world.appendChild(document.createElement('div'));
      dot.className = 'sp-dot';
      void travel(dot, wayOf(path), 1400).done.then(() => dot.remove());
    }
  };
  const swap = () =>
    setBodies((all) => {
      const [a, b] = [all[0]!, all[9]!];
      return all.map((x) => (x === a ? { ...a, x: b.x, y: b.y } : x === b ? { ...b, x: a.x, y: a.y } : x));
    });
  const draw = useCallback(
    (b: Thing, size: Size) => (
      <div className={`sp-card ${size}`} data-grip={b.lead || undefined}>
        {(b.lead || size !== 'far') && <b>{b.name}</b>}
        {size === 'near' && <p>{b.says}</p>}
      </div>
    ),
    [],
  );
  const drawLink = useCallback((l: Line) => <path style={{ d: `path("${l.d}")` }} />, []);
  const onPlace = useCallback((id: string, at: { x: number; y: number }) => setBodies((all) => all.map((b) => (b.id === id ? { ...b, ...at } : b))), []);
  useEffect(() => {
    Object.assign(window, { stage: { handle: stage.current, come, talk, swap } }); // for a measurement
  });
  return (
    <main className="stage-page">
      <Stage
        ref={stage}
        label="Invented map"
        bodies={bodies}
        links={links}
        draw={draw}
        drawLink={drawLink}
        onOpen={setLast}
        onPlace={onPlace}
        onView={(v) => percent.current && (percent.current.textContent = `${Math.round(v.scale * 100)} %`)}
        over={
          <div className="sp-tools">
            <button onClick={() => stage.current?.zoom(1 / 1.25)}>−</button>
            <span ref={percent} />
            <button onClick={() => stage.current?.zoom(1.25)}>+</button>
            <button onClick={() => void stage.current?.fit()}>Fit</button>
            <button onClick={() => talk()}>10 messages</button>
            <button onClick={() => come()}>30 newcomers</button>
            <button onClick={swap}>Two change places</button>
            <button disabled={!last} onClick={() => void stage.current?.show(last)}>
              Go to {by.get(last)?.name ?? 'the one clicked'}
            </button>
          </div>
        }
      />
    </main>
  );
}

// The agents under a card, drawn from tray.ts: nodes, clusters of squares, and the lines between them.
// How much a node says follows the zoom: see data-lod in MapView and styles.css.
import { useRef, useState } from 'react';
import type { ChatAgent, Id } from '../../shared/protocol';
import { agentDot } from '../agents';
import { countsOf, type AgentGroup, type AgentNode, type Tray, type TrayBox } from './tray';

const nameOf = (a: ChatAgent) => a.name || a.kind || 'Agent';
const doing = (a: ChatAgent) => (a.state === 'working' ? (a.step ?? 'Working') : a.state === 'done' ? 'Done' : 'Failed');
// The tray's own border takes the first pixel at its left.
const place = (b: TrayBox): React.CSSProperties => ({ left: b.x - 1, top: b.y, width: b.w, height: b.h });

export function AgentTray({ t, onAgent, onFold }: { t: Tray; onAgent(id: Id): void; onFold(group: Id): void }) {
  // The card's own click opens the chat.
  const act = (f: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    f();
  };
  return (
    <div className="tray" style={{ height: t.room }} onDoubleClick={(e) => e.stopPropagation()}>
      <svg className="lines">
        <path d={t.lines.map((l) => l.map(([x, y], i) => `${i ? 'L' : 'M'}${x - 0.5} ${y + 0.5}`).join('')).join('')} />
      </svg>
      {t.nodes.map((n) => (
        <Node key={n.key} n={n} onClick={act(() => onAgent(n.key))} />
      ))}
      {t.titles.map((g) => (
        <Title key={'t:' + g.key} g={g} open style={place(g)} onClick={act(() => onFold(g.key))} />
      ))}
      {t.clusters.map((g) => (
        <Cluster key={'c:' + g.key} g={g} pitch={t.pitch} onAgent={(id) => act(() => onAgent(id))} onFold={act(() => onFold(g.key))} />
      ))}
    </div>
  );
}

function Node({ n, onClick }: { n: AgentNode; onClick(e: React.MouseEvent): void }) {
  const { a, under } = n;
  return (
    <button className={'an ' + a.state} style={place(n)} title={`${nameOf(a)}: ${doing(a)}\nClick to see what it does`} onClick={onClick}>
      <i className={'st ' + agentDot(a)} />
      <b>{nameOf(a)}</b>
      {under > 0 && (
        <em>
          +{under}
          <span> under it</span>
        </em>
      )}
      <small>{doing(a)}</small>
    </button>
  );
}

// "38 agents: 31 working, 5 done, 2 failed". With little room the failed ones are the last to go.
function Title({ g, open, style, onClick }: { g: AgentGroup; open: boolean; style?: React.CSSProperties; onClick(e: React.MouseEvent): void }) {
  const n = countsOf(g.agents);
  const parts = (['working', 'done', 'failed'] as const).filter((s) => n[s]);
  return (
    <button className="agt" style={style} aria-expanded={open} title={open ? 'Fold them into one node' : 'Show each of them as a node'} onClick={onClick}>
      <b>
        {g.agents.length} {g.agents.length === 1 ? 'agent' : 'agents'}
      </b>
      <span className={n.failed ? '' : 'agx'}>:&nbsp;</span>
      {parts.map((s, i) => (
        <span key={s} className={s === 'failed' ? s : 'agx ' + s}>
          {n[s]} {s}
          {i < parts.length - 1 ? ',\u00a0' : ''}
        </span>
      ))}
    </button>
  );
}

function Cluster({ g, pitch, onAgent, onFold }: { g: AgentGroup; pitch: number; onAgent(id: Id): (e: React.MouseEvent) => void; onFold(e: React.MouseEvent): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<Id | null>(null); // the square under the mouse or the keyboard: its job shows
  const [stop, setStop] = useState(0); // the one Tab goes to; the arrow keys go on from there
  const one = g.agents.find((a) => a.id === at);
  const go = (e: React.KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -g.cols, ArrowDown: g.cols, Home: -Infinity, End: Infinity }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const next = Math.max(0, Math.min(g.agents.length - 1, stop + by));
    setStop(next);
    (box.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="agc" style={place(g)}>
      <Title g={g} open={false} onClick={onFold} />
      <div
        ref={box}
        className="sqs"
        role="group"
        aria-label="Agents: the arrow keys go from one to the next"
        style={{ '--p': `${pitch}px`, gridTemplateColumns: `repeat(${g.cols},${pitch}px)` } as React.CSSProperties}
        onKeyDown={go}
        onMouseLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
      >
        {g.agents.map((a, i) => (
          <button
            key={a.id}
            className={'sq ' + a.state}
            tabIndex={i === Math.min(stop, g.agents.length - 1) ? 0 : -1}
            aria-label={`${nameOf(a)}: ${doing(a)}`}
            onMouseEnter={() => setAt(a.id)}
            onFocus={() => {
              setAt(a.id);
              setStop(i);
            }}
            onClick={onAgent(a.id)}
          />
        ))}
      </div>
      {one && (
        <div className="sq-tip" aria-hidden="true">
          <b>{nameOf(one)}</b> {doing(one)}
        </div>
      )}
    </div>
  );
}

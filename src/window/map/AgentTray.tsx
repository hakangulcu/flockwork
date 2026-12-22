// The agents of a chat: on its card, or unfolded as a whole tree at the bottom of its area.
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { useMemo } from 'react';
import { agentDot, doingOf, farText, foldOf, groupText, lastSigns } from '../agents';
import { Button, Sign } from '../components/parts';
import { agentsText, countsOf } from '../taskFold';
import type { Tree } from './layout';
import { MANY_AGENTS, linesOf, tallyText, type AgentLine } from './tray';

const nameOf = (a: ChatAgent) => a.name || a.kind || 'Agent';
const WORDS = { working: '', done: '', failed: 'Failed', stopped: 'Stopped' } as const;

interface Acts {
  onAgent(id: Id): void;
  onFold(group: Id): void; // '': all of the chat's
}

// On a card: what it does now is in its hover text.
function Agent({ a, onAgent }: { a: ChatAgent; onAgent(id: Id): void }) {
  return (
    <button className={'an ' + a.state} title={`${nameOf(a)}: ${a.step ?? a.result ?? (WORDS[a.state] || 'Done')}\nClick to see what it does`} onClick={() => onAgent(a.id)}>
      <Sign is={agentDot(a)} />
      <b>{nameOf(a)}</b>
      <span>{WORDS[a.state]}</span>
    </button>
  );
}

// On its card: a few by their names, else how many there are and how far they got.
export function AgentsOf({ c, names, onAgent, onOpen }: { c: Chat; names: boolean; onAgent(id: Id): void; onOpen(): void }) {
  const agents = c.agents!;
  if (names)
    return (
      <div className="ags">
        {linesOf(agents).map((l) => (
          <div className="al" key={l.key} style={{ '--d': l.depth } as React.CSSProperties}>
            <Agent a={l.a!} onAgent={onAgent} />
          </div>
        ))}
      </div>
    );
  const n = countsOf(agents);
  const many = agents.length >= MANY_AGENTS;
  const part = (of: number) => ({ width: `${(100 * of) / agents.length}%` });
  const all = `${agentsText(agents.length)}: ${[n.working && `${n.working} work`, n.failed && `${n.failed} failed`, n.stopped && `${n.stopped} stopped`, n.done && `${n.done} done`].filter(Boolean).join(', ')}`;
  return (
    <button className="ags count" title={`${all}\nClick to see each of them, and who started whom`} aria-label={all} aria-expanded={false} onClick={onOpen}>
      <span>
        <b>{agentsText(agents.length)}</b>
        {!many && <span>{tallyText(agents)}</span>}
      </span>
      {many && <span className="tally">{tallyText(agents)}</span>}
      <span className="bar">
        {n.failed > 0 && <i className="failed" style={part(n.failed)} />}
        {n.working > 0 && <i className="working" style={part(n.working)} />}
      </span>
    </button>
  );
}

// In the tree: its name, and under it what it does or brought back, and since when. `under`: how many it started that are too
// deep to show.
function Two({ l: { a, group }, now, sign, onAgent }: { l: AgentLine; now: number; sign: number | undefined; onAgent(id: Id): void }) {
  const { text, time } = doingOf(a!, now, sign);
  const about = [a!.state === 'working' ? `At work for ${time}` : `Ended ${time}`, a!.kind !== a!.name && a!.kind].filter(Boolean).join(', ');
  return (
    <button className={'an two ' + a!.state} title={`${nameOf(a!)}: ${text}\n${about}\nClick to see all it did`} onClick={() => onAgent(a!.id)}>
      <Sign is={agentDot(a!)} />
      <b>{nameOf(a!)}</b>
      <span>{group.length ? `${agentsText(group.length)} under it, ${text}` : text}</span>
      <time>{time}</time>
    </button>
  );
}

// `up`: how many lines above the one it hangs from, or the one before it, is.
function Line({ l, up, now, sign, onAgent, onFold }: { l: AgentLine; up: number; now: number; sign: number | undefined } & Acts) {
  const { name, far } = l.a ? { name: '', far: '' } : groupText(l);
  return (
    <div className={'al' + (up ? ' in' : '')} style={{ '--d': l.depth, '--up': up } as React.CSSProperties}>
      {l.a ? (
        <Two l={l} now={now} sign={sign} onAgent={onAgent} />
      ) : l.open === undefined ? (
        <div className="an group" role="heading" aria-level={3}>
          <b>{name}</b>
          <span>{far}</span>
        </div>
      ) : (
        <button className="an group" title={l.open ? 'Fold them' : 'Show each of them'} aria-expanded={l.open} onClick={() => onFold(foldOf(l.key))}>
          <b>{name}</b>
          <span>{far}</span>
        </button>
      )}
    </div>
  );
}

const upOf = (lines: readonly AgentLine[], i: number): number => {
  const { depth } = lines[i]!;
  return depth ? i - Math.max(-1, lines.findLastIndex((l, k) => k < i && l.depth <= depth)) : 0;
};

interface TreeProps extends Acts {
  c: Chat;
  x: number;
  y: number;
  box: Tree;
  lines: readonly AgentLine[];
  now: number;
  onOver(on: boolean): void; // the pointer is on it: nothing in it moves
}

export function AgentTree({ c, x, y, box, lines, now, onAgent, onFold, onOver }: TreeProps) {
  const signs = useMemo(() => lastSigns(c.agents!, now), [c.agents, now]);
  return (
    <section className="agent-tree" style={{ left: x, top: y, width: box.w, height: box.h }} aria-label={`Agents of ${c.name}`} onPointerEnter={() => onOver(true)} onPointerLeave={() => onOver(false)}>
      <header>
        <b>{c.name}</b>
        <Button small aria-expanded onClick={() => onFold('')}>
          Fold
        </Button>
        <span>{[agentsText(c.agents!.length), farText(c.agents!)].filter(Boolean).join(', ')}</span>
      </header>
      <div className="cols">
        {box.starts.map((from, i) => (
          <div key={i}>
            {lines.slice(from, box.starts[i + 1]).map((l, k, all) => (
              <Line key={l.key} l={l} up={upOf(all, k)} now={now} sign={l.a ? signs.get(l.a.id) : undefined} onAgent={onAgent} onFold={onFold} />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

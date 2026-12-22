// The agents of a chat: on its card, or unfolded as a whole tree at the bottom of its area.
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { agentDot } from '../agents';
import { Button, Sign } from '../components/parts';
import { agentsText, countsOf } from '../taskFold';
import type { Tree } from './layout';
import { MANY_AGENTS, countsText, linesOf, tallyText, type AgentLine } from './tray';

const nameOf = (a: ChatAgent) => a.name || a.kind || 'Agent';
const doing = (a: ChatAgent) => (a.state === 'working' ? (a.step ?? 'Working') : a.state === 'done' ? 'Done' : a.state === 'stopped' ? 'Stopped' : 'Failed');

interface Acts {
  onAgent(id: Id): void;
  onFold(group: Id): void; // '': all of the chat's
}

// What it does now is in its hover text. `under`: how many it started that are too deep to show.
function Agent({ a, under = 0, onAgent }: { a: ChatAgent; under?: number; onAgent(id: Id): void }) {
  return (
    <button className={'an ' + a.state} title={`${nameOf(a)}: ${doing(a)}\nClick to see what it does`} onClick={() => onAgent(a.id)}>
      <Sign is={agentDot(a)} />
      <b>{nameOf(a)}</b>
      <span>{a.state === 'failed' ? 'Failed' : under ? `${agentsText(under)} under it` : ''}</span>
    </button>
  );
}

const Count = ({ agents }: { agents: readonly ChatAgent[] }) => (
  <>
    <b>{agentsText(agents.length)}</b>
    <span>{countsText(agents)}</span>
  </>
);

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
  const all = `${agentsText(agents.length)}: ${[n.working && `${n.working} work`, n.failed && `${n.failed} failed`, n.done && `${n.done} done`, n.stopped && `${n.stopped} stopped`].filter(Boolean).join(', ')}`;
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

// `up`: how many lines above the one it hangs from, or the one before it, is.
function Line({ l, up, onAgent, onFold }: { l: AgentLine; up: number } & Acts) {
  return (
    <div className={'al' + (up ? ' in' : '')} style={{ '--d': l.depth, '--up': up } as React.CSSProperties}>
      {l.a ? (
        <Agent a={l.a} under={l.group.length} onAgent={onAgent} />
      ) : (
        <button className="an" title="Show each of them" aria-expanded={false} onClick={() => onFold(l.key.slice(0, -1))}>
          <Count agents={l.group} />
        </button>
      )}
    </div>
  );
}

const upOf = (lines: readonly AgentLine[], i: number): number => {
  const { depth } = lines[i]!;
  return depth ? i - Math.max(-1, lines.findLastIndex((l, k) => k < i && l.depth <= depth)) : 0;
};

export function AgentTree({ c, x, y, box, open, onAgent, onFold }: { c: Chat; x: number; y: number; box: Tree; open: readonly Id[] | undefined } & Acts) {
  const lines = linesOf(c.agents!, open);
  return (
    <section className="agent-tree" style={{ left: x, top: y, width: box.w, height: box.h }} aria-label={`Agents of ${c.name}`}>
      <header>
        <b>{c.name}</b>
        <Button small aria-expanded onClick={() => onFold('')}>
          Fold
        </Button>
        <span>{[agentsText(c.agents!.length), countsText(c.agents!)].filter(Boolean).join(', ')}</span>
      </header>
      <div className="cols">
        {box.starts.map((from, i) => (
          <div key={i}>
            {lines.slice(from, box.starts[i + 1]).map((l, k, all) => (
              <Line key={l.key} l={l} up={upOf(all, k)} onAgent={onAgent} onFold={onFold} />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

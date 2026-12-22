// The agents of a chat, drawn as tray.ts has them: under its card, or unfolded as a whole tree at the bottom of its area.
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { agentDot } from '../agents';
import { Button, Dots, Sign } from '../components/parts';
import { agentsText } from '../taskFold';
import type { Tree } from './layout';
import { DOT, countsText, footIn, linesOf, type AgentLine } from './tray';

const nameOf = (a: ChatAgent) => a.name || a.kind || 'Agent';
const doing = (a: ChatAgent) => (a.state === 'working' ? (a.step ?? 'Working') : a.state === 'done' ? 'Done' : 'Failed');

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

export function AgentFoot({ c, x, y, w, room, onAgent, onFold }: { c: Chat; x: number; y: number; w: number; room: number } & Acts) {
  const foot = footIn(c, room);
  if (!foot) return null;
  const agents = c.agents!;
  const all = { title: 'Show each of them, and who started whom', 'aria-expanded': false, onClick: () => onFold('') };
  return (
    <div className="foot" style={{ left: x, top: y, width: w, height: foot.h }}>
      {foot.as === 'count' && (
        <button className="an" {...all}>
          <Sign is={agentDot(agents.find((a) => a.state === 'working') ?? agents.find((a) => a.state === 'failed') ?? agents[0]!)} />
          <Count agents={agents} />
        </button>
      )}
      {foot.as === 'lines' && linesOf(agents).map((l, i, all) => <Line key={l.key} l={l} up={upOf(all, i)} onAgent={onAgent} onFold={onFold} />)}
      {foot.as === 'cluster' && (
        <div className="cluster">
          <button className="an" {...all}>
            <Count agents={agents} />
          </button>
          <Dots dots={agents.map((a) => ({ id: a.id, state: a.state, name: `${nameOf(a)}: ${doing(a)}` }))} cols={Math.floor((w - 24) / DOT)} pitch={DOT} onPick={onAgent} />
          {foot.failed.map((a) => (
            <Agent key={a.id} a={a} onAgent={onAgent} />
          ))}
        </div>
      )}
    </div>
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
        <span>{[agentsText(c.agents!.length), countsText(c.agents!)].filter(Boolean).join(', ')}</span>
        <Button small aria-expanded onClick={() => onFold('')}>
          Fold
        </Button>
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

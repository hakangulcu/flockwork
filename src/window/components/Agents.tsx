// The agents a chat started, and theirs: the whole tree, and one of them as it works. To look at only: nobody writes to an
// agent but the one that started it.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { agentDot, agentState, agentTree, workingAgents } from '../agents';
import { countsText } from '../map/tray';
import type { Model } from '../model';
import { agentRows, duration, type Row } from '../rows';
import { agentsText } from '../taskFold';
import { Long, type Run } from './chat';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { Line, Tool } from './Terminal';
import { Transcript } from './Transcript';
import { Button, Chip, Sign } from './parts';

export function Agents(props: { model: Model; c: Chat; run: Run; agentId: Id | null; onAgent(id: Id | null): void }) {
  const { c } = props;
  const agents = c.agents ?? [];
  const works = workingAgents(c).length > 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!works) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [works]);
  const took = (a: ChatAgent) => duration(a.startedAt, a.endedAt ?? new Date(Math.max(now, Date.parse(a.startedAt))).toISOString()).replace(/\.\d/, '');
  const one = agents.find((a) => a.id === props.agentId);
  if (one) return <OneAgent key={one.id} {...props} a={one} took={took(one)} />;
  return (
    <div className="scroll agents">
      <p className="ag-sum">{[agentsText(agents.length), countsText(agents)].filter(Boolean).join(', ')}</p>
      {agentTree(agents).map(({ agent: a, depth }) => (
        <button key={a.id} className={`ag ${a.state}`} style={{ '--d': Math.min(depth, 6) } as React.CSSProperties} title={[a.name, a.kind !== a.name && a.kind].filter(Boolean).join(', ')} onClick={() => props.onAgent(a.id)}>
          <Sign is={agentDot(a)} />
          <b>{a.name}</b>
          <span>{a.step ?? agentState(a).replace(/^./, (s) => s.toUpperCase())}</span>
          <time>{took(a)}</time>
        </button>
      ))}
    </div>
  );
}

function OneAgent({ model, c, run, a, took, onAgent }: { model: Model; c: Chat; run: Run; a: ChatAgent; took: string; onAgent(id: Id | null): void }) {
  const events = model.transcripts[c.id];
  const working = workingAgents(c).map((x) => x.callId).join('\n');
  const { job, rows, answer } = useMemo(() => agentRows(events ?? [], a, new Set(working.split('\n'))), [events, a.callId, a.state, working]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = useMemo<Row[]>(
    () => [...(job ? [{ kind: 'text' as const, key: `${a.id}/job`, text: job }] : []), ...rows, ...(answer ? [{ kind: 'text' as const, key: `${a.id}/answer`, text: answer }] : [])],
    [job, rows, answer, a.id],
  );
  const by = c.agents?.find((x) => x.id === a.parentId);
  const draw = (row: Row): React.ReactNode => {
    if (row.kind === 'tool') return <Tool t={row.tool} run={run} />;
    if (row.kind === 'group') return row.tools.map((t) => <Tool key={t.key} t={t} run={run} />);
    if (row.kind !== 'text') return null;
    const isJob = row.key === `${a.id}/job`;
    return (
      <Line sign={isJob ? '>' : '●'} className={isJob ? 'job' : ''}>
        <Long id={row.key} height={isJob ? 160 : 600}>
          <Markdown text={row.text} />
        </Long>
      </Line>
    );
  };
  return (
    <>
      <div className="agh">
        <Button small title="All agents of this chat" onClick={() => onAgent(null)}>
          <Icon name="back" />
          All
        </Button>
        <Sign is={agentDot(a)} />
        <b>{a.name}</b>
        {a.kind && a.kind !== a.name && <Chip small>{a.kind}</Chip>}
        <p>
          Started by{' '}
          {by ? (
            <button className="lnk" onClick={() => onAgent(by.id)}>
              {by.name}
            </button>
          ) : (
            c.name
          )}
          , {agentState(a)}, {took}
        </p>
      </div>
      <div className="term">
        <Transcript
          rows={all}
          draw={draw}
          empty={<p className="note">{events ? 'Nothing from it yet.' : 'Reading what it did…'}</p>}
          after={
            a.state === 'working' && (
              <div className="ln1 busy" role="status">
                <span className="sign">✻</span>
                <div>{a.step ?? 'Working'}…</div>
              </div>
            )
          }
        />
      </div>
    </>
  );
}

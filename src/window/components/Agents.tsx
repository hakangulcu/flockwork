// The agents a chat started, and theirs: the whole tree, and one of them as it works. To look at only: nobody writes to an
// agent but the one that started it.
import { useEffect, useMemo, useState } from 'react';
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { agentDot, agentState, agentTree, startedBy, workFirst, workingAgents } from '../agents';
import { countsText } from '../map/tray';
import { firstSentence } from '../markdown';
import type { Model } from '../model';
import { agentRows, duration, type Row } from '../rows';
import { Long, type Run } from './chat';
import { Gap, useAgentLines, useAnswers } from './Gap';
import { Icon } from './icons';
import { Markdown } from './Markdown';
import { Line, Tool } from './Terminal';
import { Transcript } from './Transcript';
import { Button, Chip, Sign } from './parts';

const MANY = 7; // so many are counted above the list too

export function Agents(props: { model: Model; c: Chat; run: Run; agentId: Id | null; onAgent(id: Id | null): void }) {
  const { model, c } = props;
  const agents = c.agents ?? [];
  const works = workingAgents(c).length > 0;
  const [only, setOnly] = useState<ChatAgent['state'] | null>(null); // one of the counts, pressed
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!works) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [works]);
  const took = (a: ChatAgent) => duration(a.startedAt, a.endedAt ?? new Date(Math.max(now, Date.parse(a.startedAt))).toISOString()).replace(/\.\d/, '');
  const found = useAnswers(model, c, agents.flatMap((a) => (a.state === 'done' && !a.result ? [a.callId] : [])));
  const one = agents.find((a) => a.id === props.agentId);
  if (one) return <OneAgent key={one.id} {...props} a={one} took={took(one)} />;
  const counts = ([['working', 'at work'], ['failed', 'failed'], ['done', 'done']] as const)
    .map(([state, word]) => ({ state, word, of: agents.filter((a) => a.state === state) }))
    .filter((x) => x.of.length);
  const picked = counts.length > 1 ? counts.find((x) => x.state === only) : undefined; // its last one may have ended
  const failed = agents.filter((a) => a.state === 'failed');
  const line = (a: ChatAgent, depth?: number) => (
    <button key={a.id} className={`two-lines ${a.state}`} style={{ '--d': Math.min(depth ?? 0, 3) } as React.CSSProperties} title={[a.name, a.kind !== a.name && a.kind].filter(Boolean).join(', ')} onClick={() => props.onAgent(a.id)}>
      <Sign is={agentDot(a)} title={agentState(a)} />
      <b>{a.name}</b>
      <small>
        {/* Outside the tree nothing else says whose it is. */}
        <span>{[depth === undefined && `Started by ${startedBy(c, a).name}`, a.step ?? ((a.state === 'done' && (a.result ?? firstSentence(found.get(a.callId) ?? ''))) || agentState(a))].filter(Boolean).join(', ').replace(/^./, (s) => s.toUpperCase())}</span>
        <time>· {took(a)}</time>
      </small>
    </button>
  );
  return (
    <div className="scroll agents">
      {agents.length >= MANY &&
        (counts.length > 1 ? (
          <div className="ag-sum" role="group" aria-label="Show only">
            {counts.map(({ state, word, of }) => (
              <Button key={state} small aria-pressed={picked?.state === state} title={picked?.state === state ? 'Show all agents' : 'Show only these'} onClick={() => setOnly(picked?.state === state ? null : state)}>
                {of.length} {word}
              </Button>
            ))}
          </div>
        ) : (
          <p className="ag-sum">{works ? `${workingAgents(c).length} at work` : countsText(agents).replace(/^a/, 'A')}</p>
        ))}
      {picked ? (
        picked.of.map((a) => line(a))
      ) : (
        <>
          {failed.length > 0 && (
            <>
              <h3 className="ag-sum">Failed</h3>
              {failed.map((a) => line(a))}
              <h3 className="ag-sum">All agents</h3>
            </>
          )}
          {agentTree(workFirst(agents)).map(({ agent, depth }) => line(agent, depth))}
        </>
      )}
    </div>
  );
}

function OneAgent({ model, c, run, a, took, onAgent }: { model: Model; c: Chat; run: Run; a: ChatAgent; took: string; onAgent(id: Id | null): void }) {
  const { events, before, fill } = useAgentLines(model, c, a.callId);
  const working = workingAgents(c).map((x) => x.callId).join('\n');
  const { job, rows, answer } = useMemo(() => agentRows(events ?? [], a, new Set(working.split('\n'))), [events, a.callId, a.state, working]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = useMemo<Row[]>(
    () => [...(job ? [{ kind: 'text' as const, key: `${a.id}/job`, text: job }] : []), ...(before ? [{ kind: 'gap' as const, key: `${a.id}/gap:${before}`, before, after: 0 }] : []), ...rows, ...(answer ? [{ kind: 'text' as const, key: `${a.id}/answer`, text: answer }] : [])],
    [job, rows, answer, a.id, before],
  );
  const by = c.agents?.find((x) => x.id === a.parentId);
  const draw = (row: Row): React.ReactNode => {
    if (row.kind === 'tool') return <Tool t={row.tool} run={run} />;
    if (row.kind === 'group') return row.tools.map((t) => <Tool key={t.key} t={t} run={run} />);
    if (row.kind === 'gap') return <Gap gap={row} fill={fill} />;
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

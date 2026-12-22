// The agents a chat started, and theirs: the whole tree, and one of them as it works. To look at only: nobody writes to an
// agent but the one that started it.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Chat, ChatAgent, Id } from '../../shared/protocol';
import { agentDot, agentLines, agentState, doingOf, foldOf, groupText, heldLines, lastSigns, startedBy, workingAgents, worksSince, type AgentLine } from '../agents';
import { firstSentence } from '../markdown';
import { modelLabelOf, type Model } from '../model';
import { agentAnswers, agentRows, duration, type Row } from '../rows';
import { Long, type Run } from './chat';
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
  const [chosen, setOpen] = useState<readonly Id[] | null>(null); // the groups that are unfolded; null: the user chose none yet
  const [still, setStill] = useState(false); // the pointer is on the list: nothing in it moves
  const held = useRef<{ open: readonly Id[]; only: ChatAgent['state'] | null; lines: AgentLine[] } | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!works) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [works]);
  const at = Math.max(now, model.now);
  const events = model.transcripts[c.id];
  const found = useMemo(() => agentAnswers(events ?? []), [events]);
  const signs = useMemo(() => lastSigns(agents, at), [c.agents, at]); // eslint-disable-line react-hooks/exhaustive-deps
  const one = agents.find((a) => a.id === props.agentId);
  if (one) return <OneAgent key={one.id} {...props} a={one} took={tookOf(one, at)} />;
  const counts = ([['working', 'at work'], ['failed', 'failed'], ['stopped', 'stopped'], ['done', 'done']] as const)
    .map(([state, word]) => ({ state, word, of: agents.filter((a) => a.state === state) }))
    .filter((x) => x.of.length);
  const picked = counts.length > 1 ? counts.find((x) => x.state === only) : undefined; // its last one may have ended
  // Once all have ended, what they brought back is what one comes for.
  const open = chosen ?? (agents.some((a) => a.state === 'working' || a.state === 'failed') ? NONE : ALL_ENDED);
  const fresh = () => (picked ? agentLines(picked.of.map((a) => ({ ...a, parentId: null, run: undefined })), { now: at, open: 'all' }).filter((l) => l.a) : agentLines(agents, { now: at, open }));
  const as = still && held.current && held.current.only === (picked?.state ?? null) && held.current.open.join() === open.join() ? heldLines(held.current.lines, agents) : null;
  const lines = as ? [...as.lines, ...(picked ? [] : as.more)] : fresh();
  held.current = { open, only: picked?.state ?? null, lines };
  const line = (l: AgentLine) => {
    const pad = { '--d': Math.min(l.depth, 3) } as React.CSSProperties;
    if (!l.a) {
      const { name, far } = groupText(l);
      const says = (
        <>
          <b>{name}</b>
          {far && <small>{far}</small>}
        </>
      );
      const key = foldOf(l.key);
      return l.open === undefined ? (
        <div key={l.key} className="two-lines group" style={pad}>
          {says}
        </div>
      ) : (
        <button key={l.key} className="two-lines group" style={pad} aria-expanded={l.open} title={l.open ? 'Fold them' : 'Show each of them'} onClick={() => setOpen(l.open ? open.filter((k) => k !== key) : [...open, key])}>
          {says}
        </button>
      );
    }
    const a = agents.find((x) => x.id === l.a!.id) ?? l.a;
    const said = a.state === 'done' && !a.result ? firstSentence(found.get(a.callId) ?? '') : '';
    const { text, time } = doingOf(said ? { ...a, result: said } : a, at, signs.get(a.id));
    return (
      <button key={a.id} className={`two-lines ${a.state}`} style={pad} title={[a.name, a.kind !== a.name && a.kind, a.model && modelLabelOf(a.model, model.account(c.accountId).models)].filter(Boolean).join(', ')} onClick={() => props.onAgent(a.id)}>
        <Sign is={agentDot(a)} title={agentState(a)} />
        <b>{a.name}</b>
        <small>
          {/* Outside the tree nothing else says whose it is. */}
          <span title={text}>{picked && a.parentId ? `Started by ${startedBy(c, a).name}, ${text}` : text}</span>
          <time>· {time}</time>
        </small>
      </button>
    );
  };
  return (
    <div className="scroll agents" onPointerEnter={() => setStill(true)} onPointerLeave={() => setStill(false)}>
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
          <p className="ag-sum">{`${agents.length} ${counts[0]!.word}`}</p>
        ))}
      {lines.map(line)}
    </div>
  );
}

const NONE: readonly Id[] = [];
const ALL_ENDED: readonly Id[] = ['ended:'];
const tookOf = (a: ChatAgent, now: number) => duration(worksSince(a), a.endedAt ?? new Date(Math.max(now, Date.parse(worksSince(a)))).toISOString()).replace(/\.\d/, '');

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
        {a.model && <Chip small>{modelLabelOf(a.model, model.account(c.accountId).models)}</Chip>}
        <p>
          Started by{' '}
          {by ? (
            <button className="lnk" onClick={() => onAgent(by.id)}>
              {by.name}
            </button>
          ) : (
            [c.name, a.run && `workflow ${a.run.name}`].filter(Boolean).join(', ')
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

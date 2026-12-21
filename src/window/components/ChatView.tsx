// The full-size chat view: one chat over the whole middle of the window, to work in it as in the CLI.
// Tool calls are one line each (expandable), edits show as diffs, images inline, and the composer has the
// chat's slash commands. The transcript is windowed: only the rows in view are drawn.
import { useCallback, useMemo, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { workingAgents } from '../agents';
import { RemoveButton } from '../map/MapView';
import { Model, askedTo, awaitsAnswer, clock, isRunning, shortPath } from '../model';
import { buildRows, duration, groupLabel, mainArg, toolName, type Row, type ToolCall, type ToolItem } from '../rows';
import { Called, ChatAbout, Composer, ComposerFooter, DiffView, FirstMessage, Folded, Img, FromChat, LimitBanner, Needs, PermissionCard, QuestionCard, ShellRow, inputOf, writeTo, type Run } from './chat';
import { Agents } from './Agents';
import { Icon, accColor } from './icons';
import { Markdown } from './Markdown';
import { NoScreen, Screen, hasScreen, useFollowed } from './Screen';
import { ContinueHere, type GoOn } from './Found';
import { Terminal, ViewSwitch, type AgentsView } from './Terminal';
import { TrailButton } from './TrailButton';
import { Transcript } from './Transcript';

export function ChatView(props: {
  model: Model;
  c: Chat;
  agents: AgentsView;
  run: Run;
  onBack(): void;
  onOpenChat(id: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  goOn: GoOn;
  term: boolean; // shows as its terminal
  place?: number; // the line to show it at, in its messages
  onTerm(term: boolean): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  draft: string; // text to put in the composer once
  onDrafted(): void;
  taskFolded?: boolean;
  onUnfoldTask?(): void;
  toast?: React.ReactNode;
}) {
  const { model, c, run, onAnswered, place } = props;
  const term = props.term && place === undefined; // a screen cannot go back to a line
  const a = model.account(c.accountId);
  const info = model.infoOf(c);
  const events = model.transcripts[c.id];
  // A chat between turns, stopped or crashed runs no tool: a call left without a result shows as stopped.
  const live = isRunning(c) || awaitsAnswer(c) || (c.openElsewhere && c.state === 'working');
  const agents = workingAgents(c).map((x) => x.callId).join('\n');
  const rows = useMemo(() => buildRows(events ?? [], live, [], new Set(agents.split('\n'))), [events, live, agents]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback(
    (key: string) =>
      setOpen((s) => {
        const n = new Set(s);
        if (n.has(key)) n.delete(key);
        else n.add(key);
        return n;
      }),
    [],
  );
  const stoppable = !c.openElsewhere && !c.found && c.state !== 'stopped' && c.state !== 'crashed';
  const answer = (requestId: string, allow: boolean) =>
    void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId));
  const answerQuestion = (requestId: string, answers: Record<string, string> | null) =>
    void run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId));

  const draw = (row: Row): React.ReactNode => {
    switch (row.kind) {
      case 'user':
        if (row.from !== 'user') return <FromChat id={row.key} model={model} c={c} from={row.from} text={row.text} onOpen={props.onOpenChat} />;
        return (
          <div className="row you">
            <div className="who">
              <b>You</b>
              <TrailButton of={{ chatId: c.id }} row={row.key} className="trail-go" />
            </div>
            {row.text && <div className="txt">{row.text}</div>}
            {row.images.length > 0 && (
              <div className="imgs">
                {row.images.map((i) => (
                  <Img key={i.id} image={i} run={run} />
                ))}
              </div>
            )}
          </div>
        );
      case 'text':
        return (
          <div className="row said">
            <Markdown text={row.text} />
          </div>
        );
      case 'thinking':
        return (
          <div className="row think">
            <button className="tl" aria-expanded={open.has(row.key)} onClick={() => toggle(row.key)}>
              <Chevron open={open.has(row.key)} />
              <span className="arg">Thinking</span>
            </button>
            {open.has(row.key) && <Folded id={row.key} className="out" text={row.text} lines={40} />}
          </div>
        );
      case 'tool':
      case 'group':
        return <ToolRow item={row} depth={0} open={open} toggle={toggle} run={run} />;
      case 'permission':
        return info.open.some((o) => o.requestId === row.requestId) ? (
          <PermissionCard requestId={`${c.id}:${row.requestId}`} tool={row.tool} input={row.input} onAnswer={(allow) => answer(row.requestId, allow)} />
        ) : (
          <div className="row tool">{askedTo(row.tool, row.input)}</div>
        );
      case 'question':
        return info.asks.some((q) => q.requestId === row.requestId) ? (
          <QuestionCard id={`${c.id}:${row.requestId}`} questions={row.questions} raw={row.raw} onAnswer={(answers) => answerQuestion(row.requestId, answers)} />
        ) : (
          <div className="row tool">Asked you: {row.questions.length ? row.questions.map((q) => q.question).join(' ') : 'a question it could not show'}</div>
        );
      case 'answered':
        return <div className="row tool">You answered: {row.text}</div>;
      case 'shell':
        return <ShellRow c={c} row={row} />;
      case 'said':
        return null; // the terminal's own lines
      case 'error':
        return <div className="row err">{row.text}</div>;
      case 'note':
        return <div className="row tool">{row.text}</div>;
      case 'turn':
        return (
          <div className="turn">
            <span>
              {clock(row.at)}
              {row.costUsd != null ? ` · $${row.costUsd.toFixed(3)}` : ''}
              {row.outputTokens != null ? ` · ${row.outputTokens.toLocaleString()} tokens out` : ''}
            </span>
            <TrailButton of={{ chatId: c.id }} row={row.key} className="trail-go" />
          </div>
        );
    }
  };

  const rests = useFollowed(model, c);
  const terminal = <Terminal model={model} c={c} run={run} draft={props.draft} onDrafted={props.onDrafted} onAnswered={onAnswered} onOpenChat={props.onOpenChat} onApp={props.onApp} />;
  return (
    <section className="cv" aria-label={`Chat ${c.name}, full size`}>
      <div className="acc" style={{ '--c': accColor(a) } as React.CSSProperties}>
        <Icon name={a.look.icon} />
        {a.name}
        <span className="m">{a.plan ?? ''}</span>
      </div>
      <header className="cvh">
        <button className="mini" title={place === undefined ? 'Back to the map (Esc)' : 'Back to what happened (Esc)'} onClick={props.onBack}>
          {place === undefined ? '← Map' : '← Back'}
        </button>
        <i className={'st ' + model.dot(c)} title={model.label(c)} />
        <div>
          <h2>{c.name}</h2>
          <p>{info.doing.startsWith(model.label(c)) ? info.doing : `${model.label(c)} · ${info.doing}`}</p>
        </div>
        <TrailButton of={{ chatId: c.id }} />
        <ViewSwitch c={c} term={term} onTerm={props.onTerm} {...props.agents} />
        {props.taskFolded && props.onUnfoldTask && (
          <button className="mini" title="Show this chat's task on the map" onClick={props.onUnfoldTask}>
            Unfold task
          </button>
        )}
        {stoppable && (
          <button className="mini" title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
            Stop
          </button>
        )}
        <RemoveButton c={c} onRemove={props.onRemove} />
      </header>
      {c.found ? (
        <ContinueHere model={model} c={c} goOn={props.goOn} />
      ) : (
        c.openElsewhere && <div className="ro live">Its real screen is in the terminal where it is open. Shown live and read only here until it is closed there.</div>
      )}
      <Called model={model} c={c} run={run} />
      <LimitBanner model={model} c={c} run={run} />
      <Needs c={c} run={run} />
      {props.agents.agentId !== undefined ? (
        <Agents model={model} c={c} run={run} agentId={props.agents.agentId} onAgent={props.agents.onAgent} />
      ) : term && hasScreen(model, c) ? (
        <Screen model={model} c={c} run={run} rests={rests} draft={props.draft} onDrafted={props.onDrafted} onAnswered={onAnswered}>
          {terminal}
        </Screen>
      ) : term ? (
        <>
          <NoScreen model={model} c={c} />
          {terminal}
        </>
      ) : (
        <>
          <ChatAbout model={model} c={c} run={run} onMerge={props.onMerge} />
          <Transcript rows={rows} draw={draw} place={place} empty={<FirstMessage model={model} c={c} loading={!events} />} />
          <Composer
            big
            model={model}
            c={c}
            run={run}
            drafted={props.draft}
            onDrafted={props.onDrafted}
            onApp={props.onApp}
            footer={<ComposerFooter model={model} c={c} />}
            placeholder={writeTo(c, info.asks.length, '. "/" for its commands; paste or drop images.')}
          />
        </>
      )}
      {props.toast}
    </section>
  );
}

function Chevron({ open }: { open: boolean }) {
  return <span className="chev">{open ? '▾' : '▸'}</span>;
}

function ToolRow(props: { item: ToolItem; depth: number; open: ReadonlySet<string>; toggle(key: string): void; run: Run }) {
  const { item, open, toggle } = props;
  const isOpen = open.has(item.key);
  if (item.kind === 'group') {
    const running = item.tools.some((t) => t.status === 'running');
    const failed = item.tools.filter((t) => t.status === 'failed').length;
    const stopped = item.tools.some((t) => t.status === 'stopped');
    return (
      <div className="tool-row">
        <button className="tl" aria-expanded={isOpen} onClick={() => toggle(item.key)}>
          <Chevron open={isOpen} />
          <Status status={running ? 'running' : failed ? 'failed' : stopped ? 'stopped' : 'ok'} />
          <span className="arg">{groupLabel(item.tools)}</span>
          <span className="n">{item.tools.length}</span>
        </button>
        {isOpen && (
          <div className="kids">
            {item.tools.map((t) => (
              <ToolRow key={t.callId} {...props} item={{ kind: 'tool', key: 't:' + t.callId, tool: t }} depth={props.depth + 1} />
            ))}
          </div>
        )}
      </div>
    );
  }
  const t = item.tool;
  const calls = countCalls(t.children);
  const arg = shortPath(mainArg(t.name, t.input));
  return (
    <div className="tool-row">
      <button className="tl" aria-expanded={isOpen} onClick={() => toggle(item.key)}>
        <Chevron open={isOpen} />
        <Status status={t.status} />
        <b>{t.subagent ? 'Subagent' : toolName(t.name)}</b>
        <span className="arg" title={arg}>
          {t.subagent?.description || arg}
        </span>
        {t.subagent && <span className="n">{calls === 1 ? '1 tool call' : `${calls} tool calls`}</span>}
        <span className="dur">{t.status === 'running' ? 'running' : t.status === 'stopped' ? 'stopped' : duration(t.at, t.endAt)}</span>
      </button>
      {t.diffs.map((d, i) => (
        <DiffView key={d.path + i} id={`${item.key}:d${i}`} diff={d} />
      ))}
      {t.images.length > 0 && (
        <div className="imgs">
          {t.images.map((i) => (
            <Img key={i.id} image={i} run={props.run} />
          ))}
        </div>
      )}
      {isOpen && (
        <div className="detail">
          <p className="lbl">Input</p>
          <Folded id={`${item.key}:in`} className="out" text={inputOf(t)} lines={16} />
          {t.result !== null && (
            <>
              <p className="lbl">{t.status === 'failed' ? 'Error' : 'Result'}</p>
              {t.result ? <Folded id={`${item.key}:out`} className={'out' + (t.status === 'failed' ? ' bad' : '')} text={t.result} lines={14} /> : <p className="note">No text.</p>}
            </>
          )}
          {t.children.length > 0 && (
            <div className="kids">
              {t.children.map((k) => (
                <ToolRow key={k.key} {...props} item={k} depth={props.depth + 1} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function countCalls(items: ToolItem[]): number {
  return items.reduce((n, k) => n + (k.kind === 'group' ? k.tools.length : 1 + countCalls(k.tool.children)), 0);
}

function Status({ status }: { status: ToolCall['status'] }) {
  if (status === 'running') return <i className="st working" title="Running" />;
  if (status === 'stopped') return <i className="st" title="Stopped before it finished" />;
  return status === 'ok' ? (
    <span className="ok" title="Done">
      ✓
    </span>
  ) : (
    <span className="bad" title="Failed">
      ✕
    </span>
  );
}

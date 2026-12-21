// The right panel: one chat, one exchange between chats, one task, the setup, or the rules.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat, Effort, FinishResult, Id, LimitHandoverMode, Project, Provider, RuleScope, RuleSet, Task, TranscriptItem, WindowCommandBody } from '../../shared/protocol';
import { LOOP_MESSAGES } from '../../shared/protocol';
import { RANKS_RULE } from '../../shared/ranks';
import { agentState } from '../agents';
import { RemoveButton } from '../map/MapView';
import { Model, accountBlocked, askedTo, clock, describeTool, effectiveRules, handoverForMode, inputText, shortPath, tok, type ChatInfo } from '../model';
import { rulesEqual, scopeLabel } from '../rulesHelper';
import { chatUrgency } from '../taskFold';
import { sameScope } from '../state/reducer';
import type { Limits } from '../state/sizes';
import { Called, ChatAbout, Composer, ComposerFooter, FirstMessage, FromChat, LimitBanner, Needs, PermissionCard, QuestionCard, ShellRow, writeTo, type Run } from './chat';
import { ExchangePanel } from './messages';
import { MergeBox } from './MergeBox';
import { Markdown } from './Markdown';
import { Agents } from './Agents';
import { SetupAccounts } from './accounts';
import { BranchPicker } from './BranchPicker';
import { OrchRow } from './OrchRow';
import { TerminalRow } from './TerminalRow';
import { Icon, Own, accColor } from './icons';
import { Splitter } from './Splitter';
import { NoScreen, Screen, hasScreen, useFollowed } from './Screen';
import { ContinueHere, History, type GoOn } from './Found';
import { TrailButton } from './TrailButton';
import { Terminal, ViewSwitch, type AgentsView } from './Terminal';

export type Panel = '' | 'history' | 'chat' | 'message' | 'task' | 'setup' | 'rules' | 'project';

export interface PanelProps {
  model: Model;
  panel: Panel;
  sel: string | null;
  view: string;
  width: number;
  limits: Limits;
  onWidth(width: number | null): void;
  run: Run;
  draft: string; // text to put in the chat's input when its panel opens
  onDrafted(): void; // the draft is in the input: do not put it there again
  onClose(): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onRemoveProject(projectId: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  agents: AgentsView;
  goOn: GoOn;
  onImport(): void;
  term: boolean; // a chat shows as its terminal
  onTerm(term: boolean): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onFull(chatId: Id): void; // open the chat full size
  onOpenChat(chatId: Id): void; // open another chat (a sender's)
  onNewChatIn(taskId: Id): void; // the New chat dialog, placed in this task
  folded: ReadonlySet<Id>;
  onToggleFold(taskId: Id, all?: boolean): void;
  rulesGuard: React.MutableRefObject<((proceed: () => void, what: string) => boolean) | null>;
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
  onOpenGuide?: () => void;
}

export function SidePanel(props: PanelProps) {
  const { model, panel, sel } = props;
  let body: React.ReactNode = null;
  if (panel === 'chat' && model.chat(sel)) body = <ChatPanel key={sel!} {...props} c={model.chat(sel)!} />;
  else if (panel === 'task' && sel?.startsWith('t:') && model.task(sel.slice(2)))
    body = <TaskPanel key={sel} {...props} t={model.task(sel.slice(2))!} />;
  else if (panel === 'message' && sel?.startsWith('m#') && model.exchange(sel.slice(2)))
    body = <ExchangePanel model={model} e={model.exchange(sel.slice(2))!} onOpenChat={props.onOpenChat} close={<Close onClose={props.onClose} />} />;
  else if (panel === 'history')
    body = <History model={model} view={props.view} busy={props.goOn.busy} onContinue={props.goOn.onContinue} onRemove={props.onRemove} onImport={props.onImport} close={<Close onClose={props.onClose} />} />;
  else if (panel === 'setup') body = <SetupPanel {...props} />;
  else if (panel === 'rules') body = <RulesPanel {...props} />;
  else if (panel === 'project' && model.project(props.view)) body = <ProjectPanel key={props.view} {...props} p={model.project(props.view)!} />;
  return (
    <aside className="side" style={{ width: props.width }} aria-label="Details" hidden={!body}>
      <Splitter edge="left" label="Width of the details panel" size={props.width} limits={props.limits} onSize={props.onWidth} />
      {body}
    </aside>
  );
}

function Close({ onClose }: { onClose(): void }) {
  return (
    <button className="x" aria-label="Close" onClick={onClose}>
      ×
    </button>
  );
}

const ITEMS = 150;

// A request of the chat that still waits for the user.
const isOpen = (info: ChatInfo, item: TranscriptItem): boolean =>
  (item.type === 'permission_request' && info.open.some((o) => o.requestId === item.requestId)) ||
  (item.type === 'question' && info.asks.some((q) => q.requestId === item.requestId));

function ChatPanel(props: PanelProps & { c: Chat }) {
  const { model, run, onClose, onMerge, onRemove, onAnswered, onDrafted, onFull, onOpenChat, draft: drafted, c, term, onApp } = props;
  const { agentId } = props.agents;
  const a = model.account(c.accountId);
  const up = model.chat(c.parentId);
  const k = model.managed(c.id);
  const info = model.infoOf(c);
  const items = model.transcripts[c.id] ?? [];
  const scroll = useRef<HTMLDivElement>(null);
  const stoppable = !c.openElsewhere && !c.found && c.state !== 'stopped' && c.state !== 'crashed';
  const taskFolded = !!c.taskId && props.folded.has(c.taskId) && model.task(c.taskId)?.status === 'open';

  // A long chat opens with its newest items; the ones before them are added as the user scrolls up.
  const [count, setCount] = useState(ITEMS);
  const waiting = info.open.length + info.asks.length > 0 ? items.findIndex(({ item }) => isOpen(info, item)) : -1;
  const first = Math.max(0, Math.min(items.length - count, waiting < 0 ? Infinity : waiting));
  const below = useRef<number | null>(null); // how far the view was from the end when older items were asked for
  const end = useRef({ view: '', stick: true }); // at the end: new items keep it there
  useLayoutEffect(() => {
    const b = scroll.current;
    const view = `${term} ${agentId}`;
    if (end.current.view !== view) end.current = { view, stick: true };
    if (!b || (below.current === null && !end.current.stick)) return;
    b.scrollTop = b.scrollHeight - (below.current ?? 0);
    // Still near the top: most of the items drew nothing. More of them, from the same place.
    if (first > 0 && b.scrollTop < b.clientHeight) setCount((items.length - first) * 2);
    else below.current = null;
  }, [items.length, first, term, agentId]);
  const older = () => {
    const b = scroll.current!;
    end.current.stick = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
    if (first === 0 || below.current !== null || b.scrollTop > b.clientHeight) return;
    below.current = b.scrollHeight - b.scrollTop;
    setCount(items.length - first + ITEMS);
  };

  const answer = (requestId: string, allow: boolean) =>
    void run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(() => onAnswered(c.id, requestId));
  const answerQuestion = (requestId: string, answers: Record<string, string> | null) =>
    void run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(() => onAnswered(c.id, requestId));

  const rests = useFollowed(model, c);
  const terminal = <Terminal model={model} c={c} run={run} draft={drafted} onDrafted={onDrafted} onAnswered={onAnswered} onOpenChat={onOpenChat} onApp={onApp} />;
  return (
    <>
      <div className="acc" style={{ '--c': accColor(a) } as React.CSSProperties}>
        <Icon name={a.look.icon} />
        {a.name}
        <span className="m">{a.plan ?? ''}</span>
      </div>
      <header className="ch">
        <h2>{c.name}</h2>
        <div>
          <ViewSwitch c={c} term={term} onTerm={props.onTerm} {...props.agents} />
          {taskFolded && (
            <button className="mini" title="Show this chat's task on the map" onClick={() => props.onToggleFold(c.taskId!)}>
              Unfold task
            </button>
          )}
          <button className="mini" title="Open this chat full size: tool calls, diffs, images and its commands" onClick={() => onFull(c.id)}>
            Full size
          </button>
          {stoppable && (
            <button className="mini" title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
              Stop
            </button>
          )}
          {c.state === 'crashed' && (
            <button className="mini" title="Start its CLI again. The chat keeps what it knew." onClick={() => void run({ type: 'restart_chat', chatId: c.id }, `Restarting ${c.name}`)}>
              Restart
            </button>
          )}
          <RemoveButton c={c} onRemove={onRemove} />
          <Close onClose={onClose} />
        </div>
        <p>
          {model.longStep(c) ?? model.label(c)}
          {k.length ? `, manages ${k.length}` : up ? `, ${c.found || up.found ? 'started' : 'managed'} by ${up.name}` : ', on its own'}
          {c.isCoder ? ', answers for the code' : c.found ? '' : ', reads only'}
          {' · '}
          <TrailButton of={{ chatId: c.id }} className="trail-go" />
        </p>
      </header>
      {c.found ? (
        <ContinueHere model={model} c={c} goOn={props.goOn} />
      ) : (
        c.openElsewhere && <div className="ro live">Its real screen is in the terminal where it is open. Shown live and read only here until it is closed there.</div>
      )}
      <Called model={model} c={c} run={run} />
      <LimitBanner model={model} c={c} run={run} />
      <Needs c={c} run={run} />
      {agentId !== undefined ? (
        <Agents model={model} c={c} run={run} agentId={agentId} onAgent={props.agents.onAgent} />
      ) : term && hasScreen(model, c) ? (
        <Screen key={c.id} model={model} c={c} run={run} rests={rests} draft={drafted} onDrafted={onDrafted} onAnswered={onAnswered}>
          {terminal}
        </Screen>
      ) : term ? (
        <>
          <NoScreen model={model} c={c} />
          {terminal}
        </>
      ) : (
        <>
          <ChatAbout model={model} c={c} run={run} onMerge={onMerge} />
          <div className="scroll" tabIndex={0} ref={scroll} onScroll={older}>
            {items.slice(first).map(({ seq, item }) => {
              switch (item.type) {
                case 'user_text':
                  return item.from === 'user' ? (
                    <div key={seq} className="row you">
                      <div className="who">
                        <b>You</b>
                        <TrailButton of={{ chatId: c.id, seq }} className="trail-go" />
                      </div>
                      {item.text && <div className="txt">{item.text}</div>}
                      {item.images?.length ? <div className="note">{item.images.length === 1 ? 'With an image' : `With ${item.images.length} images`}</div> : null}
                    </div>
                  ) : (
                    <FromChat key={seq} id={`${c.id}/s:${seq}`} model={model} c={c} from={item.from} text={item.text} onOpen={onOpenChat} />
                  );
                case 'assistant_text':
                  return (
                    <div key={seq} className="row said">
                      <Markdown text={item.text} />
                    </div>
                  );
                case 'tool_call':
                  return (
                    <div key={seq} className="row tool" title={inputText(item.input)}>
                      {describeTool(item.name, item.input)}
                    </div>
                  );
                case 'tool_result':
                  return item.ok ? null : (
                    <div key={seq} className="row tool err">
                      Failed: {item.text}
                    </div>
                  );
                case 'subagent': {
                  if (item.status !== 'started') return null;
                  const s = c.agents?.find((x) => x.callId === item.callId);
                  const text = `${s?.name ?? (item.description || 'Agent')}, ${s ? agentState(s) : 'finished'}`;
                  return (
                    <div key={seq} className="row">
                      <button className="sub" style={{ display: 'inline-flex' }} disabled={!s} onClick={() => s && props.agents.onAgent(s.id)}>
                        <i className={'st ' + (s?.state === 'working' ? 'working' : '')} />
                        {text}
                      </button>
                    </div>
                  );
                }
                case 'permission_request':
                  return info.open.some((o) => o.requestId === item.requestId) ? (
                    <PermissionCard key={seq} requestId={`${c.id}:${item.requestId}`} tool={item.tool} input={item.input} onAnswer={(allow) => answer(item.requestId, allow)} />
                  ) : (
                    <div key={seq} className="row tool">
                      {askedTo(item.tool, item.input)}
                    </div>
                  );
                case 'question':
                  return info.asks.some((q) => q.requestId === item.requestId) ? (
                    <QuestionCard key={seq} id={`${c.id}:${item.requestId}`} questions={item.questions} raw={item.raw ?? null} onAnswer={(answers) => answerQuestion(item.requestId, answers)} />
                  ) : (
                    <div key={seq} className="row tool">
                      Asked you: {item.questions.length ? item.questions.map((q) => q.question).join(' ') : 'a question it could not show'}
                    </div>
                  );
                case 'question_answered':
                  return (
                    <div key={seq} className="row tool">
                      You answered: {item.text}
                    </div>
                  );
                case 'shell': {
                  const end = items.find((e) => e.item.type === 'shell_end' && e.item.id === item.id)?.item;
                  return <ShellRow key={seq} c={c} row={{ kind: 'shell', key: `${c.id}/s:${seq}`, id: item.id, command: item.command, end: end?.type === 'shell_end' ? end : null }} />;
                }
                case 'note':
                  return (
                    <div key={seq} className="row tool">
                      {item.text}
                    </div>
                  );
                case 'error':
                  return (
                    <div key={seq} className="row err">
                      {item.text}
                    </div>
                  );
                default:
                  return null;
              }
            })}
            {!items.length && <FirstMessage model={model} c={c} />}
          </div>
          <Composer
            model={model}
            c={c}
            run={run}
            drafted={drafted}
            onDrafted={onDrafted}
            onApp={onApp}
            placeholder={writeTo(c, info.asks.length)}
            footer={<ComposerFooter model={model} c={c} />}
          />
        </>
      )}
    </>
  );
}

function TaskPanel({ model, run, onClose, onOpenChat, onNewChatIn, folded, onToggleFold, starting, onStartTask, t }: PanelProps & { t: Task }) {
  const cs = model.chats
    .filter((c) => c.taskId === t.id)
    .sort((a, b) => chatUrgency(model, a) - chatUrgency(model, b) || (b.contextTokens ?? 0) - (a.contextTokens ?? 0));
  const running = cs.some((c) => c.state !== 'stopped' && c.state !== 'idle' && c.state !== 'finished_unread' && c.state !== 'crashed');
  const isFolded = t.status === 'open' && folded.has(t.id);
  const by = model.named(t.suggestedBy);
  const coder = model.chat(t.coderChatId);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // The last entry of a done task is what Finish did with its worktree.
  const finished = t.status === 'done' ? t.log.at(-1) : undefined;
  // The code is in another worktree than the task's own (paths compared without macOS's /private prefix).
  const norm = (p: string) => p.replace(/^\/private(?=\/)/, '');
  const elsewhere = !!t.codeWorktreePath && !!t.worktreePath && norm(t.codeWorktreePath) !== norm(t.worktreePath);
  // The last Finish's answer: what keeps the worktree. Files git ignores, when nothing else does, can be deleted here.
  const [outcome, setOutcome] = useState<FinishResult | null>(null);
  const kept = outcome && outcome.blockers.length > 0 && outcome.task.status === t.status && t.worktreePath ? outcome : null;
  const finish = (how: { deleteIgnored?: { entries: string[]; listedAt: string }; anyway?: boolean } = {}) => {
    setBusy(true);
    run({ type: 'finish_task', taskId: t.id, ...how })
      .then((r) => {
        const res = r as FinishResult | null;
        if (res?.task) {
          setAsking(false);
          setOutcome(res);
        }
      })
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const reopen = () => {
    setBusy(true);
    run({ type: 'reopen_task', taskId: t.id }, `${t.name} is open again`)
      .then(() => setOutcome(null))
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const blockers = kept && (
    <>
      {kept.blockers.map((b, i) => (
        <div key={i} className="offer">
          <p>
            {b.text.replace(/^the /, 'The ')}
            {b.items.length ? ':' : '.'}
          </p>
          {b.items.length > 0 && (
            <ul style={{ maxHeight: 220, overflowY: 'auto' }}>
              {b.items.map((x) => (
                <li key={x}>
                  <code>{x}</code>
                </li>
              ))}
            </ul>
          )}
          <p className="note">{b.fix}</p>
        </div>
      ))}
      {kept.ignored.length > 0 && (
        <button className="btn danger" style={{ marginTop: 8 }} disabled={busy} onClick={() => finish({ deleteIgnored: { entries: kept.ignored, listedAt: kept.checkedAt } })}>
          {busy ? 'Deleting…' : 'Delete these and finish'}
        </button>
      )}
    </>
  );
  return (
    <>
      <header>
        <div>
          <h2>{t.name}</h2>
          <p>
            {t.status === 'suggested'
              ? 'Suggested task, not started'
              : t.status === 'dismissed'
                ? 'Dismissed suggestion'
                : t.status === 'done'
                  ? `Done${t.branch ? `, ${t.branch}` : ''}`
                  : `${t.branch ?? 'No branch'}, its own copy of the code from ${t.baseBranch}`}
          </p>
        </div>
        {t.status === 'open' && (
          <button
            className="mini"
            title={isFolded ? 'Unfold task on the map and in the list' : 'Fold task on the map and in the list'}
            onClick={() => onToggleFold(t.id)}
          >
            {isFolded ? 'Unfold' : 'Fold'}
          </button>
        )}
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {t.status === 'suggested' || t.status === 'dismissed' ? (
          <>
            <p style={{ marginBottom: 12 }}>
              {by ? (
                <>
                  Suggested by <Own account={model.account(by.accountId)} /> <b>{by.name}</b>.{' '}
                </>
              ) : null}
              {t.reason}
            </p>
            {t.status === 'suggested' && (
              <>
                <p className="note" style={{ marginBottom: 12 }}>
                  Start makes its worktree: a branch task/… from the newest {t.baseBranch}.
                </p>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn main" disabled={starting.has(t.id)} onClick={() => onStartTask(t.id)}>
                    {starting.has(t.id) ? 'Starting…' : 'Start'}
                  </button>
                  <button className="btn" disabled={starting.has(t.id)} onClick={() => void run({ type: 'dismiss_task', taskId: t.id }, `${t.name} dismissed`)}>
                    Dismiss
                  </button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <dl className="facts">
              <dt>Branch</dt>
              <dd>{t.branch ?? 'none'}</dd>
              {(elsewhere || (t.codeBranch && t.codeBranch !== t.branch)) && (
                <>
                  <dt>Code is on</dt>
                  <dd>
                    {t.codeBranch ?? t.branch ?? 'not known'}
                    {elsewhere && t.codeWorktreePath ? <small>{shortPath(t.codeWorktreePath)}</small> : null}
                  </dd>
                </>
              )}
              <dt>Worktree</dt>
              <dd>{t.worktreePath ? shortPath(t.worktreePath) : t.status === 'done' ? 'removed' : 'none'}</dd>
              <dt>Coder</dt>
              <dd>{coder ? coder.name : 'nobody yet'}</dd>
            </dl>
            {finished && (
              <div className={'result' + (t.worktreePath ? ' kept' : '')} role="status">
                <b>{t.worktreePath ? 'Worktree kept' : 'Worktree removed'}</b>
                {blockers || <p>{finished.text}</p>}
              </div>
            )}
            {t.status === 'open' && t.worktreePath && t.branch && <MergeBox t={t} coder={coder} run={run} />}
            <p className="tchats-h">
              <b>{cs.length} {cs.length === 1 ? 'chat' : 'chats'}</b>
              {cs.length > 0 && ` · ${tok(cs.reduce((s, c) => s + (c.contextTokens ?? 0), 0))} tokens in context`}
            </p>
            {cs.length > 0 ? (
              <div className="tchats">
                {cs.map((c) => {
                  const pct = model.ctxPct(c);
                  const edge = model.edge(c);
                  return (
                    <button key={c.id} className={'tchat' + (edge && ' ' + edge)} onClick={() => onOpenChat(c.id)}>
                      <div className="top">
                        <i className={'st ' + model.dot(c)} title={model.label(c)} />
                        <strong>{c.name}</strong>
                        {c.isCoder && <span className="tag">coder</span>}
                        <Own account={model.account(c.accountId)} />
                        <span className="pct" title={`${tok(c.contextTokens ?? 0)} tokens in context`}>
                          {pct != null ? `${pct}%` : tok(c.contextTokens ?? 0)}
                        </span>
                      </div>
                      <div className="doing">
                        <b className={'sw ' + model.dot(c)}>{model.word(c)}</b> {model.does(c)}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="note">No chats in this task yet.</p>
            )}
            {t.status === 'done' && t.worktreePath && (
              <div style={{ marginTop: 16 }}>
                <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                  <button className="btn" disabled={busy} onClick={reopen}>
                    Reopen task
                  </button>
                  <button className="btn" disabled={busy} title="Checks the worktree again and removes it if nothing in it would be lost" onClick={() => finish()}>
                    {busy ? 'Checking…' : 'Finish again'}
                  </button>
                </div>
                <p className="note">Finish again removes the kept worktree once nothing in it would be lost.</p>
              </div>
            )}
            {t.status === 'open' && kept && (
              <div className="result kept" role="status">
                <b>Not finished: the task stays open</b>
                {blockers}
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                  <button className="btn" disabled={busy} onClick={() => finish()}>
                    {busy ? 'Checking…' : 'Check again'}
                  </button>
                  <button className="btn" disabled={busy} onClick={() => finish({ anyway: true })}>
                    Finish anyway
                  </button>
                </div>
                <p className="note">Finish anyway stops its chats and closes the task. The worktree and its branch stay on this Mac, and you can reopen it.</p>
              </div>
            )}
            {t.status === 'open' &&
              (asking ? (
                <div className="confirm">
                  <p>Finish first checks that nothing would be lost. Then it stops the chats of this task and removes its worktree. If something is uncommitted, or not pushed or merged, the task stays open and you see what. Branches are never deleted.</p>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn main" disabled={busy} onClick={() => finish()}>
                      {busy ? 'Checking…' : 'Finish task'}
                    </button>
                    <button className="btn" disabled={busy} onClick={() => setAsking(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 6, marginTop: 16, flexWrap: 'wrap' }}>
                  <button className="btn" onClick={() => onNewChatIn(t.id)}>
                    New chat here
                  </button>
                  <button className="btn" disabled={!running} onClick={() => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`)}>
                    Stop everyone
                  </button>
                  {!kept && (
                    <button className="btn main" onClick={() => setAsking(true)}>
                      Finish task
                    </button>
                  )}
                </div>
              ))}
            {t.log.length > 0 && (
              <>
                <h3 className="sub-h">Task log</h3>
                <ul className="tlog">
                  {t.log.slice(-12).map((l, i) => (
                    <li key={i} className={l.level}>
                      <time>{clock(l.at)}</time>
                      <span>{l.text}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

// A project's settings for new tasks: the base branch, a setup command and files to copy into each new worktree.
function ProjectPanel({ run, onClose, onRemoveProject, p }: PanelProps & { p: Project }) {
  const [base, setBase] = useState(p.baseBranch);
  const [setup, setSetup] = useState(p.setupCommand ?? '');
  const [files, setFiles] = useState(p.copyFiles.join('\n'));
  if (p.found) return <FoundProject run={run} onClose={onClose} onRemoveProject={onRemoveProject} p={p} />;
  const changed = base.trim() !== p.baseBranch || (setup.trim() || null) !== p.setupCommand || files.split('\n').map((f) => f.trim()).filter(Boolean).join('\n') !== p.copyFiles.join('\n');
  return (
    <>
      <header>
        <div>
          <h2>{p.name}</h2>
          <p>{shortPath(p.repoPath)}</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <form
        className="scroll form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            { type: 'update_project', projectId: p.id, baseBranch: base.trim(), setupCommand: setup.trim() || null, copyFiles: files.split('\n').map((f) => f.trim()).filter(Boolean) },
            'Project settings saved',
          );
        }}
      >
        <BranchPicker wide run={run} from={{ projectId: p.id }} value={base} onChange={setBase} />
        <p className="note w">New tasks branch off the newest {base} (the remote's, if there is one); the New task dialog can pick another.</p>
        <label className="w">
          Setup command
          <input placeholder="None, e.g. npm ci" value={setup} onChange={(e) => setSetup(e.target.value)} />
        </label>
        <p className="note w">Runs in each new worktree with your login shell. Its output goes to the task log; the task's chats start after it.</p>
        <label className="w">
          Files to copy
          <textarea rows={3} placeholder={'None, one path per line, e.g.\n.env'} value={files} onChange={(e) => setFiles(e.target.value)} />
        </label>
        <p className="note w">Paths inside the repository, copied into each new worktree. Useful for files git ignores.</p>
        <div className="end">
          <button className="btn main" disabled={!changed || !base.trim()}>
            Save
          </button>
        </div>
        <div className="apart w">
          <button type="button" className="btn" onClick={() => onRemoveProject(p.id)}>
            Remove project
          </button>
          <p className="note">Takes it out of the app and stops its chats. Its folder, worktrees and branches stay; add the repository again to bring it all back.</p>
        </div>
      </form>
    </>
  );
}

function FoundProject({ run, onClose, onRemoveProject, p }: Pick<PanelProps, 'run' | 'onClose' | 'onRemoveProject'> & { p: Project }) {
  return (
    <>
      <header>
        <div>
          <h2>{p.name}</h2>
          <p>{shortPath(p.repoPath)}</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll form">
        <p className="note w">It is here because a chat is open in this folder, and it leaves with the last one. Add it as a project to make tasks and chats in it.</p>
        <div className="end">
          <button className="btn" title="Its chats leave the map, and new ones in this folder do not show" onClick={() => onRemoveProject(p.id)}>
            Do not show it
          </button>
          <button className="btn main" onClick={() => void run({ type: 'create_project', name: p.name, repoPath: p.repoPath, baseBranch: p.baseBranch }, `Added ${p.name}`).catch(() => {})}>
            Add project
          </button>
        </div>
      </div>
    </>
  );
}

function SetupPanel({ model, run, onClose, onOpenGuide }: PanelProps) {
  const [scanning, setScanning] = useState(false);
  const file = model.app.accountsFile;
  const setup = model.app.setup;
  const showReviewHint = !!setup && !setup.openedAt && !setup.completedAt;
  const rescan = async () => {
    setScanning(true);
    try {
      await run({ type: 'rescan_accounts' }, 'Accounts checked again');
    } finally {
      setScanning(false);
    }
  };
  return (
    <>
      <header>
        <div>
          <h2>Setup</h2>
          <p>Your own signed-in CLIs, one account per config folder</p>
        </div>
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {onOpenGuide && (
          <div className="sg-setup-bar">
            <button type="button" className="btn" onClick={onOpenGuide}>
              Guided setup
            </button>
            {showReviewHint && <span className="note">Review what your accounts share</span>}
          </div>
        )}
        {model.accounts.length === 0 ? <NoAccounts /> : model.usableAccounts.length === 0 && <p className="note">No account can run a chat yet: see below.</p>}
        <SetupAccounts model={model} run={run} />
        {model.app.apiKeySet && (
          <p className="note">
            <code>ANTHROPIC_API_KEY</code> is set where this app was started: Claude chats may bill that key and not your plan. To use the plan, quit the app
            and start it without the key.
          </p>
        )}
        <p className="note" style={{ margin: '10px 0', overflowWrap: 'anywhere' }}>
          The app finds Claude Code in <code>~/.claude</code> and in every <code>~/.claude-&lt;name&gt;</code> folder with a config, and the
          Antigravity CLI (<code>agy</code>) in <code>~/.gemini</code> and in every <code>~/.gemini-&lt;name&gt;</code> folder with a config. Accounts are listed in{' '}
          <code>{file ? shortPath(file) : 'accounts.json in the data folder'}</code>: add one there with a name, <code>"provider": "claude"</code> or{' '}
          <code>"gemini"</code> and its <code>"configDir"</code>. The log, for finding a fault, is{' '}
          <code>{file ? shortPath(file).replace(/accounts\.json$/, 'logs/orchestrator.log') : 'logs/orchestrator.log in the data folder'}</code>. Installed or signed in
          since? Rescan; your projects, chats and messages stay.
        </p>
        <button className="btn" disabled={scanning} onClick={() => void rescan()}>
          {scanning ? 'Checking…' : 'Rescan'}
        </button>
        <TerminalRow />
        <OrchRow />
        {PROVIDERS.filter((p) => p.id !== 'local' && model.accounts.some((a) => a.provider === p.id)).map((p) => {
          const on = model.app.ownScreen[p.id];
          const cli = p.id === 'claude' ? 'Claude Code' : 'Antigravity (agy)';
          return (
            <div key={p.id}>
              <h3 style={{ marginTop: 18 }}>{p.name} chats</h3>
              <div className="seg" role="group" aria-label={`${p.name} chats`}>
                <button aria-pressed={on} onClick={() => void run({ type: 'set_own_screen', provider: p.id, on: true })}>
                  Own screen
                </button>
                <button aria-pressed={!on} onClick={() => void run({ type: 'set_own_screen', provider: p.id, on: false })}>
                  No screen
                </button>
              </div>
              <p className="note" style={{ margin: '6px 0' }}>
                {on
                  ? `Each chat runs ${cli} as your terminal does: open it and type there.`
                  : `${cli} runs without a screen, and the app draws what it does. Choose this if its own screen gives trouble.`}{' '}
                It counts for chats that start from now on.
                {on && p.id === 'gemini' && ' Chats in a task run without a screen: agy would ask in each new worktree whether you trust it.'}
              </p>
            </div>
          );
        })}
        <h3 style={{ marginTop: 18 }}>Chats talking across accounts</h3>
        <div className="seg" role="group" aria-label="Chats talking across accounts">
          <button
            aria-pressed={setup?.chatsCrossAccount !== false}
            onClick={() => void run({ type: 'set_chats_cross_account', on: true })}
          >
            On
          </button>
          <button
            aria-pressed={setup?.chatsCrossAccount === false}
            onClick={() => void run({ type: 'set_chats_cross_account', on: false })}
          >
            Off
          </button>
        </div>
        <p className="note" style={{ margin: '6px 0' }}>
          {setup?.chatsCrossAccount === false
            ? 'Chats can only see and message chats on the same account.'
            : 'Chats in the app can message across accounts. Work chat text can reach a personal account.'}
        </p>
        <h3 style={{ marginTop: 18 }}>Show the chats that are open on this Mac</h3>
        <div className="seg" role="group" aria-label="Show the chats that are open on this Mac">
          <button aria-pressed={model.app.showOpenChats} onClick={() => void run({ type: 'set_show_open_chats', on: true })}>
            On
          </button>
          <button aria-pressed={!model.app.showOpenChats} onClick={() => void run({ type: 'set_show_open_chats', on: false })}>
            Off
          </button>
        </div>
        <p className="note" style={{ margin: '6px 0' }}>
          {model.app.showOpenChats
            ? 'Claude and Gemini chats that you open in a terminal or in the Claude app show on the map by themselves, read only.'
            : 'Only the chats you open here or import are on the map.'}
        </p>
        <h3 style={{ marginTop: 18 }}>Chats that write to each other</h3>
        <div className="seg" role="group" aria-label="Chats that write to each other">
          <button aria-pressed={model.app.loopBrake} onClick={() => void run({ type: 'set_loop_brake', on: true })}>
            Ask me after {LOOP_MESSAGES} messages
          </button>
          <button aria-pressed={!model.app.loopBrake} onClick={() => void run({ type: 'set_loop_brake', on: false })}>
            Never ask
          </button>
        </div>
        <p className="note" style={{ margin: '6px 0' }}>
          {model.app.loopBrake
            ? `When two chats have written to each other ${LOOP_MESSAGES} times without a word from you, they wait and you are asked whether they go on.`
            : 'Two chats that go in circles do so until you stop them or the account hits its limit.'}
        </p>
      </div>
    </>
  );
}

// What to install when the app found no account at all.
export function NoAccounts() {
  return (
    <div className="note acst">
      <p className="err">
        <b>No Claude Code or Antigravity CLI found on this Mac.</b>
      </p>
      <p>
        Install Claude Code as its official "Set up Claude Code" page says, then run <code>claude</code> in a terminal and type{' '}
        <code>/login</code>. Gemini is optional: install the Antigravity CLI from Google's official Antigravity page and sign in with{' '}
        <code>agy</code>. Then press Rescan.
      </p>
    </div>
  );
}

const PROVIDERS: { id: Provider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'local', name: 'Local' },
];

const blank = (scope: RuleScope): RuleSet => ({
  scope,
  allowedAccounts: null,
  allowedProviders: null,
  defaults: { accountId: null, model: null, effort: null },
  mayPublish: null,
  localFirst: null,
  maxChatAgeMinutes: null,
  handover: null,
  text: '',
});

function RulesPanel({ model, run, onClose, view, sel, rulesGuard }: PanelProps) {
  const project = view !== 'all' ? model.project(view) : undefined;
  const tasks = project ? model.tasks.filter((t) => t.projectId === project.id && t.status === 'open') : [];
  const selTask = sel?.startsWith('t:') ? sel.slice(2) : model.chat(sel)?.taskId;
  const [level, setLevel] = useState<'app' | 'project' | 'task'>(project ? 'project' : 'app');
  const [taskId, setTaskId] = useState<Id>(tasks.find((t) => t.id === selTask)?.id ?? tasks[0]?.id ?? '');
  const scope: RuleScope | null =
    level === 'app' ? { level: 'app' } : level === 'project' ? (project ? { level: 'project', projectId: project.id } : null) : taskId ? { level: 'task', taskId } : null;
  const saved = scope ? (model.app.rules.find((r) => sameScope(r.scope, scope)) ?? blank(scope)) : null;
  const [draft, setDraft] = useState<RuleSet | null>(saved);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ proceed: () => void; what: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const saveBarRef = useRef<HTMLButtonElement>(null);
  // Start again from what is saved when the level changes or the engine reports new rules.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setDraft(saved);
    setHandoverError(null);
    setPending(null);
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = draft;
  const dirty = !rulesEqual(d, saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!dirty && pending) setPending(null);
  }, [dirty, pending]);
  useEffect(() => {
    if (pending) saveBarRef.current?.focus();
  }, [pending]);
  useEffect(() => {
    rulesGuard.current = (proceed, what) => {
      if (!dirtyRef.current) return false;
      setPending({ proceed, what });
      return true;
    };
    return () => {
      rulesGuard.current = null;
    };
  }, [rulesGuard]);

  const guardLeave = (proceed: () => void, what: string) => {
    if (dirty) setPending({ proceed, what });
    else proceed();
  };

  const acc = d?.defaults.accountId ? model.account(d.defaults.accountId) : undefined;
  const modelOpts = acc?.models ?? [];
  const effortOpts = modelOpts.find((m) => m.id === d?.defaults.model)?.efforts ?? ['low', 'medium', 'high', 'xhigh', 'max'];
  // Only the providers the user has accounts for, and any a saved rule already names.
  const providers = PROVIDERS.filter((p) => model.accounts.some((a) => a.provider === p.id) || d?.allowedProviders?.includes(p.id));
  // Effective rules for this scope using the unsaved draft, so handover reflects account/provider edits live.
  const eff = d
    ? effectiveRules(
        [...model.app.rules.filter((r) => !sameScope(r.scope, d.scope)), d],
        level === 'app' ? null : (project?.id ?? null),
        level === 'task' ? taskId || null : null,
      )
    : null;
  const allowedIds = eff ? model.accounts.filter((a) => !accountBlocked(eff, a)).map((a) => a.id) : [];
  const defaultHandoverIds = eff ? model.accounts.filter((a) => a.provider !== 'local' && !accountBlocked(eff, a)).map((a) => a.id) : [];
  const pickedAllowed = d?.handover && d.handover.mode !== 'off' ? d.handover.accounts.filter((id) => allowedIds.includes(id)) : [];
  const set = (patch: Partial<RuleSet>) => {
    if (!d) return;
    if ('handover' in patch || 'allowedAccounts' in patch || 'allowedProviders' in patch) setHandoverError(null);
    setDraft({ ...d, ...patch });
  };
  const toggle = <T,>(list: T[] | null, x: T, all: T[]): T[] => {
    const cur = list ?? all;
    return cur.includes(x) ? cur.filter((y) => y !== x) : [...cur, x];
  };

  const saveDraft = async (): Promise<boolean> => {
    if (!d) return false;
    if (d.handover && d.handover.mode !== 'off' && pickedAllowed.length === 0) {
      setHandoverError(
        allowedIds.length === 0
          ? 'No account is allowed by these rules, so nothing would move. Allow an account above or choose Stop.'
          : 'Tick at least one account, or choose Stop — with none ticked nothing would move.',
      );
      return false;
    }
    const rules: RuleSet = d.handover && d.handover.mode !== 'off' ? { ...d, handover: { ...d.handover, accounts: pickedAllowed } } : d;
    setHandoverError(null);
    setSaving(true);
    try {
      await run({ type: 'set_rules', rules }, 'Rules saved. New chats follow them at once, open ones from their next turn.');
      return true;
    } catch {
      return false;
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <header>
        <div>
          <h2>Rules</h2>
          <p>For chats this app opens. CLAUDE.md, Gemini settings and terminal chats stay untouched.</p>
        </div>
        <Close onClose={onClose} />
      </header>
      {pending && (
        <div
          className="unsaved-bar"
          role="status"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setPending(null);
            }
          }}
        >
          <p>
            <b>Unsaved changes</b> to {scope ? scopeLabel(model, scope) : 'Rules'}. Save before you {pending.what}?
          </p>
          <div>
            <button
              ref={saveBarRef}
              type="button"
              className="mini go"
              disabled={saving}
              onClick={() =>
                void saveDraft().then((ok) => {
                  if (!ok) return;
                  const next = pending.proceed;
                  dirtyRef.current = false;
                  setPending(null);
                  next();
                })
              }
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="mini"
              disabled={saving}
              onClick={() => {
                const next = pending.proceed;
                dirtyRef.current = false;
                setDraft(saved);
                setHandoverError(null);
                setPending(null);
                next();
              }}
            >
              Discard
            </button>
            <button type="button" className="mini" disabled={saving} onClick={() => setPending(null)}>
              Keep editing
            </button>
          </div>
        </div>
      )}
      <div className="scroll">
        <div className="seg scope" role="group" aria-label="Level">
          <button aria-pressed={level === 'app'} onClick={() => level !== 'app' && guardLeave(() => setLevel('app'), 'switch to Whole app')}>
            Whole app
          </button>
          <button
            aria-pressed={level === 'project'}
            disabled={!project}
            onClick={() => project && level !== 'project' && guardLeave(() => setLevel('project'), `switch to ${project.name}`)}
          >
            {project ? project.name : 'Project'}
          </button>
          <button aria-pressed={level === 'task'} disabled={!tasks.length} onClick={() => level !== 'task' && guardLeave(() => setLevel('task'), 'switch to Task')}>
            Task
          </button>
        </div>
        {level === 'task' && tasks.length > 0 && (
          <label style={{ marginBottom: 12 }}>
            Task
            <select
              value={taskId}
              onChange={(e) => {
                const next = e.target.value;
                if (next !== taskId) guardLeave(() => setTaskId(next), `switch to ${model.task(next)?.name ?? 'that task'}`);
              }}
            >
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {!d ? (
          <p className="note">Open a project to set its rules.</p>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void saveDraft();
            }}
          >
            <p className="note w">A lower level adds to a higher one and wins a clash.</p>
            <fieldset className="w">
              <legend>Accounts</legend>
              <div className="checks">
                <label>
                  <input type="checkbox" checked={d.allowedAccounts === null} onChange={(e) => set({ allowedAccounts: e.target.checked ? null : model.accounts.map((a) => a.id) })} />
                  Any
                </label>
                {model.accounts.map((a) => (
                  <label key={a.id}>
                    <input
                      type="checkbox"
                      disabled={d.allowedAccounts === null}
                      checked={d.allowedAccounts === null || d.allowedAccounts.includes(a.id)}
                      onChange={() => set({ allowedAccounts: toggle(d.allowedAccounts, a.id, model.accounts.map((x) => x.id)) })}
                    />
                    <Own account={a} full />
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="w">
              <legend>Providers</legend>
              <div className="checks">
                <label>
                  <input type="checkbox" checked={d.allowedProviders === null} onChange={(e) => set({ allowedProviders: e.target.checked ? null : providers.map((p) => p.id) })} />
                  Any
                </label>
                {providers.map((p) => (
                  <label key={p.id}>
                    <input
                      type="checkbox"
                      disabled={d.allowedProviders === null}
                      checked={d.allowedProviders === null || d.allowedProviders.includes(p.id)}
                      onChange={() => set({ allowedProviders: toggle(d.allowedProviders, p.id, providers.map((x) => x.id)) })}
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              Default account
              <select
                value={d.defaults.accountId ?? ''}
                onChange={(e) => set({ defaults: { accountId: e.target.value || null, model: null, effort: d.defaults.effort } })}
              >
                <option value="">Not set here</option>
                {model.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Default model
              <select value={d.defaults.model ?? ''} disabled={!acc} onChange={(e) => set({ defaults: { ...d.defaults, model: e.target.value || null } })}>
                <option value="">{acc ? 'Not set here' : 'Pick an account first'}</option>
                {modelOpts.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Default effort
              <select value={d.defaults.effort ?? ''} onChange={(e) => set({ defaults: { ...d.defaults, effort: (e.target.value || null) as Effort | null } })}>
                <option value="">Not set here</option>
                {effortOpts.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Do not reuse chats idle for
              <select
                value={d.maxChatAgeMinutes ?? ''}
                onChange={(e) => set({ maxChatAgeMinutes: e.target.value ? Number(e.target.value) : null })}
              >
                <option value="">No limit</option>
                {[...new Set([30, 60, 240, 1440, 10080, ...(d.maxChatAgeMinutes ? [d.maxChatAgeMinutes] : [])])]
                  .sort((x, y) => x - y)
                  .map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? `${m} min` : m < 1440 ? `${m / 60} h` : m < 10080 ? `${m / 1440} d` : m === 10080 ? '1 week' : `${m / 10080} weeks`}
                    </option>
                  ))}
              </select>
            </label>
            <label className="w">
              When an account limit is full
              <select
                value={d.handover?.mode ?? ''}
                onChange={(e) => {
                  const v = e.target.value as '' | LimitHandoverMode;
                  const wasOn = !!d.handover && d.handover.mode !== 'off';
                  set({ handover: handoverForMode(d.handover, v, wasOn ? allowedIds : defaultHandoverIds) });
                }}
              >
                <option value="">Not set here</option>
                <option value="off">Stop</option>
                <option value="most_weekly">Move to account with most weekly limit left</option>
                <option value="order">Move in this order</option>
              </select>
            </label>
            {d.handover && d.handover.mode !== 'off' && (
              <fieldset className="w">
                <legend>Accounts that may take over</legend>
                <div className="checks">
                  {(d.handover.mode === 'order'
                    ? [
                        ...pickedAllowed.flatMap((id) => model.accounts.filter((a) => a.id === id)),
                        ...model.accounts.filter((a) => !pickedAllowed.includes(a.id)),
                      ]
                    : model.accounts
                  ).map((a) => {
                    const blocked = eff ? accountBlocked(eff, a) : null;
                    const idx = pickedAllowed.indexOf(a.id);
                    const picked = !blocked && idx >= 0;
                    const move = (delta: number) => {
                      const next = [...pickedAllowed];
                      const to = idx + delta;
                      if (to < 0 || to >= next.length) return;
                      [next[idx], next[to]] = [next[to]!, next[idx]!];
                      set({ handover: { ...d.handover!, accounts: next } });
                    };
                    return (
                      <label key={a.id} title={blocked ?? undefined}>
                        <input
                          type="checkbox"
                          disabled={!!blocked}
                          checked={picked}
                          onChange={() =>
                            set({
                              handover: {
                                ...d.handover!,
                                accounts: picked ? pickedAllowed.filter((id) => id !== a.id) : [...pickedAllowed, a.id],
                              },
                            })
                          }
                        />
                        <Own account={a} full />
                        {blocked && <span className="note">not allowed</span>}
                        {d.handover!.mode === 'order' && picked && (
                          <>
                            <button type="button" className="mini" disabled={idx === 0} aria-label={`Move ${a.name} up`} onClick={(e) => (e.preventDefault(), move(-1))}>
                              ↑
                            </button>
                            <button
                              type="button"
                              className="mini"
                              disabled={idx === pickedAllowed.length - 1}
                              aria-label={`Move ${a.name} down`}
                              onClick={(e) => (e.preventDefault(), move(1))}
                            >
                              ↓
                            </button>
                          </>
                        )}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
            {handoverError && (
              <p className="err" role="alert">
                {handoverError}
              </p>
            )}
            <p className="note w">Moving between accounts of the same provider copies the session: the other account then has the whole conversation, with the files that were read in it. Switching providers or to a local account starts with a summary. Local accounts are only used if ticked above.</p>
            <label className="w">
              Small jobs: try a local model first
              <select
                value={d.localFirst == null ? '' : d.localFirst ? 'yes' : 'no'}
                onChange={(e) => set({ localFirst: e.target.value ? e.target.value === 'yes' : null })}
              >
                <option value="">Not set here</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
            <p className="note w">
              Off by default. When on, chats try a local model first for small jobs (one to three files with a check or line quote) and go back to a frontier model after two failed checks.
            </p>
            <p className="note w">{RANKS_RULE}</p>
            <label className="w">
              Chats may push their task's branch and open its pull request
              <select
                value={d.mayPublish == null ? '' : d.mayPublish ? 'yes' : 'no'}
                onChange={(e) => set({ mayPublish: e.target.value ? e.target.value === 'yes' : null })}
              >
                <option value="">Not set here</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
            <p className="note w">
              The app tells its chats this as your word: only the task's coder pushes, and nobody but you merges. Not set anywhere means No. No is not a
              lock: the app cannot stop a push in a shell.
            </p>
            <label className="w">
              Anything else, in your words
              <textarea
                value={d.text}
                placeholder={providers.length > 1 ? 'No Gemini in this task. Keep answers short.' : 'Keep answers short. Run the tests before you finish.'}
                onChange={(e) => set({ text: e.target.value })}
              />
            </label>
            <p className="note w">Accounts, providers, defaults and idle time are enforced. The default effort is also the most a chat can give a chat it opens. What chats are
              told, such as your words here, is usually followed, not guaranteed.</p>
            <div className="end">
              {dirty && <span className="note" style={{ marginRight: 'auto', alignSelf: 'center' }}>Unsaved changes</span>}
              <button
                type="button"
                className="btn"
                disabled={!dirty || saving}
                onClick={() => {
                  setDraft(saved);
                  setHandoverError(null);
                  setPending(null);
                }}
              >
                Reset
              </button>
              <button className="btn main" disabled={!dirty || saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}

// The right panel: one chat, one exchange between chats, one task, or the history.
import { useLayoutEffect, useRef, useState } from 'react';
import type { Chat, FinishResult, Id, Task, TranscriptItem } from '../../shared/protocol';
import { agentState } from '../agents';
import { RemoveButton } from './RemoveButton';
import { Model, askedTo, clock, describeTool, inputText, shortPath, tok, type ChatInfo } from '../model';
import { chatUrgency } from '../taskFold';
import type { Limits } from '../state/sizes';
import { Called, ChatAbout, Composer, ComposerFooter, FirstMessage, FromChat, LimitBanner, Needs, PermissionCard, QuestionCard, ShellRow, writeTo, type Run } from './chat';
import { ExchangePanel } from './messages';
import { MergeBox } from './MergeBox';
import { Markdown } from './Markdown';
import { Agents } from './Agents';
import { Icon, Own, accColor } from './icons';
import { Splitter } from './Splitter';
import { NoScreen, Screen, hasScreen, useFollowed } from './Screen';
import { ContinueHere, History, type GoOn } from './Found';
import { TrailButton } from './TrailButton';
import { Terminal, ViewSwitch, type AgentsView } from './Terminal';
import { AccountIcon, Actions, Button, Card, Check, Chip, IconButton, MessageBar, Sign, Word } from './parts';

export type Panel = '' | 'history' | 'chat' | 'message' | 'task';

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
  starting: ReadonlySet<Id>; // suggested tasks being started
  onStartTask(taskId: Id): void;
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
  return (
    <aside className="side" style={{ width: props.width }} aria-label="Details" hidden={!body}>
      <Splitter edge="left" label="Width of the details panel" size={props.width} limits={props.limits} onSize={props.onWidth} />
      {body}
    </aside>
  );
}

function Close({ onClose }: { onClose(): void }) {
  return <IconButton icon="close" label="Close" onClick={onClose} />;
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
        <Button small title="Open this chat full size: tool calls, diffs, images and its commands" onClick={() => onFull(c.id)}>
          Full size
        </Button>
        <Close onClose={onClose} />
        <div>
          <ViewSwitch c={c} term={term} onTerm={props.onTerm} {...props.agents} />
          {taskFolded && (
            <Button small title="Show this chat's task on the map" onClick={() => props.onToggleFold(c.taskId!)}>
              Unfold task
            </Button>
          )}
          {stoppable && (
            <Button small title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
              Stop
            </Button>
          )}
          {c.state === 'crashed' && (
            <Button small title="Start its CLI again. The chat keeps what it knew." onClick={() => void run({ type: 'restart_chat', chatId: c.id }, `Restarting ${c.name}`)}>
              Restart
            </Button>
          )}
          <RemoveButton c={c} onRemove={onRemove} />
        </div>
        <p>
          {model.longStep(c) ?? model.label(c)}
          {k.length ? `, manages ${k.length}` : up ? `, ${c.found || up.found ? 'started' : 'managed'} by ${up.name}` : ', on its own'}
          {c.isCoder ? ', answers for the code' : c.found ? '' : ', reads only'}
          {' · '}
          <TrailButton of={{ chatId: c.id }} />
        </p>
      </header>
      {c.found ? (
        <ContinueHere model={model} c={c} goOn={props.goOn} />
      ) : (
        c.openElsewhere && <MessageBar>Its real screen is in the terminal where it is open. Shown live and read only here until it is closed there.</MessageBar>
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
                        <TrailButton of={{ chatId: c.id, seq }} />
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
                      <Button small disabled={!s} onClick={() => s && props.agents.onAgent(s.id)}>
                        <Sign is={s?.state === 'working' ? 'working' : 'done'} />
                        {text}
                      </Button>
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
            <ul>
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
        <Button kind="danger" disabled={busy} onClick={() => finish({ deleteIgnored: { entries: kept.ignored, listedAt: kept.checkedAt } })}>
          {busy ? 'Deleting…' : 'Delete these and finish'}
        </Button>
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
          <Button
            small
            title={isFolded ? 'Unfold task on the map and in the list' : 'Fold task on the map and in the list'}
            onClick={() => onToggleFold(t.id)}
          >
            {isFolded ? 'Unfold' : 'Fold'}
          </Button>
        )}
        <Close onClose={onClose} />
      </header>
      <div className="scroll">
        {t.status === 'suggested' || t.status === 'dismissed' ? (
          <>
            <p>
              {by ? (
                <>
                  Suggested by <Own account={model.account(by.accountId)} /> <b>{by.name}</b>.{' '}
                </>
              ) : null}
              {t.reason}
            </p>
            {t.status === 'suggested' && (
              <>
                <p className="note">
                  Start makes its worktree: a branch task/… from the newest {t.baseBranch}.
                </p>
                <Actions>
                  <Button kind="filled" disabled={starting.has(t.id)} onClick={() => onStartTask(t.id)}>
                    {starting.has(t.id) ? 'Starting…' : 'Start'}
                  </Button>
                  <Button disabled={starting.has(t.id)} onClick={() => void run({ type: 'dismiss_task', taskId: t.id }, `${t.name} dismissed`)}>
                    Dismiss
                  </Button>
                </Actions>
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
              <Card className="result" role="status">
                <b>
                  <Sign is={t.worktreePath ? 'waiting' : 'done'} />
                  {t.worktreePath ? 'Worktree kept' : 'Worktree removed'}
                </b>
                {blockers || <p>{finished.text}</p>}
              </Card>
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
                        <Sign is={model.dot(c)} title={model.label(c)} />
                        <strong>{c.name}</strong>
                        {c.isCoder && <Chip small>coder</Chip>}
                        <AccountIcon account={model.account(c.accountId)} />
                        <span className="pct" title={`${tok(c.contextTokens ?? 0)} tokens in context`}>
                          {pct != null ? `${pct}%` : tok(c.contextTokens ?? 0)}
                        </span>
                      </div>
                      <div className="doing">
                        <Word is={model.dot(c)}>{model.word(c)}</Word> {model.does(c)}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="note">No chats in this task yet.</p>
            )}
            {t.status === 'done' && t.worktreePath && (
              <div className="group">
                <Actions>
                  <Button disabled={busy} onClick={reopen}>
                    Reopen task
                  </Button>
                  <Button disabled={busy} title="Checks the worktree again and removes it if nothing in it would be lost" onClick={() => finish()}>
                    {busy ? 'Checking…' : 'Finish again'}
                  </Button>
                </Actions>
                <p className="note">Finish again removes the kept worktree once nothing in it would be lost.</p>
              </div>
            )}
            {t.status === 'open' && kept && (
              <Card className="result" role="status">
                <b>
                  <Sign is="waiting" />
                  Not finished: the task stays open
                </b>
                {blockers}
                <Actions>
                  <Button disabled={busy} onClick={() => finish()}>
                    {busy ? 'Checking…' : 'Check again'}
                  </Button>
                  <Button disabled={busy} onClick={() => finish({ anyway: true })}>
                    Finish anyway
                  </Button>
                </Actions>
                <p className="note">Finish anyway stops its chats and closes the task. The worktree and its branch stay on this Mac, and you can reopen it.</p>
              </Card>
            )}
            {t.status === 'open' &&
              (asking ? (
                <Card className="confirm">
                  <p>Finish first checks that nothing would be lost. Then it stops the chats of this task and removes its worktree. If something is uncommitted, or not pushed or merged, the task stays open and you see what. Branches are never deleted.</p>
                  <Actions>
                    <Button kind="filled" disabled={busy} onClick={() => finish()}>
                      {busy ? 'Checking…' : 'Finish task'}
                    </Button>
                    <Button disabled={busy} onClick={() => setAsking(false)}>
                      Cancel
                    </Button>
                  </Actions>
                </Card>
              ) : (
                <Actions>
                  <Button onClick={() => onNewChatIn(t.id)}>
                    New chat here
                  </Button>
                  <Button disabled={!running} onClick={() => void run({ type: 'stop_task', taskId: t.id }, `Stopped everyone in ${t.name}`)}>
                    Stop everyone
                  </Button>
                  {!kept && (
                    <Button kind="filled" onClick={() => setAsking(true)}>
                      Finish task
                    </Button>
                  )}
                </Actions>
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

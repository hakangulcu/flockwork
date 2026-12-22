// One chat, beside the map or full size: its name, the one thing to do now, Stop and Close; under it Chat, Terminal, Agents and the
// menu with the rest. Then what the user must know now, whatever view is open, and the view.
import type { Chat, Id, WindowCommandBody } from '../../shared/protocol';
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT } from '../../shared/local';
import { alertsOf, nowOf, stopOf } from '../chatNow';
import { Model, isWorking } from '../model';
import { Agents } from './Agents';
import { RequestButton } from './AllowButton';
import { Called, Needs, type Run } from './chat';
import { ChatMenu } from './ChatMenu';
import { ContinueHere, Waiting, type GoOn } from './Found';
import { NoScreen, Screen, hasScreen, useFollowed } from './Screen';
import { Talk } from './Talk';
import { Terminal, ViewTabs, type AgentsView } from './Terminal';
import { Button, IconButton, MessageBar } from './parts';

export interface ChatViewProps {
  model: Model;
  c: Chat;
  run: Run;
  full: boolean;
  onFull(full: boolean): void;
  onClose(): void; // beside the map: shuts it
  place?: number; // the line to show it at, in its messages; Close goes back to the trail then
  term: boolean; // shows as its terminal
  onTerm(term: boolean): void;
  agents: AgentsView;
  goOn: GoOn;
  draft: string; // text to put in the text field once
  onDrafted(): void;
  onOpenChat(id: Id): void;
  onAnswered(chatId: Id, requestId: string): void;
  onMerge(chatId: Id, toId: Id): void;
  onRemove(chatId: Id): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
  onUnfoldTask?(): void; // its task is folded on the map
  toast?: React.ReactNode;
}

export function ChatView(props: ChatViewProps) {
  const { model, c, run, full, place, onAnswered, onDrafted, draft } = props;
  const { agentId, onAgent } = props.agents;
  const term = props.term && place === undefined; // a screen cannot go back to a line
  const task = model.task(c.taskId);
  const rests = useFollowed(model, c);
  const terminal = <Terminal model={model} c={c} run={run} draft={draft} onDrafted={onDrafted} onAnswered={onAnswered} onOpenChat={props.onOpenChat} onApp={props.onApp} />;
  const back = place === undefined ? 'Back to the map' : 'Back';
  return (
    <section className={full ? 'cp cv' : 'cp'} aria-label={full ? `Chat ${c.name}, full size` : `Chat ${c.name}`}>
      <header className="cp-head">
        <div className="cp-top">
          <h2 title={c.name}>{c.name}</h2>
          <span className="cp-task" title={task ? `Task: ${task.name}` : undefined}>
            {task?.name}
          </span>
          <div className="cp-do">
            <ToDo model={model} c={c} run={run} goOn={props.goOn} />
          </div>
          <Stop c={c} run={run} />
          {full ? (
            <Button title={place === undefined ? 'The chat stays open beside it (Esc)' : 'Back to what happened (Esc)'} onClick={() => props.onFull(false)}>
              {back}
            </Button>
          ) : (
            <>
              <Button className="cp-wide" title="Esc" onClick={props.onClose}>
                Close
              </Button>
              <IconButton className="cp-thin" icon="close" label="Close" onClick={props.onClose} />
            </>
          )}
        </div>
        <div className="cp-second">
          <ViewTabs c={c} term={term} onTerm={props.onTerm} {...props.agents} />
          <ChatMenu model={model} c={c} run={run} full={full} onFull={props.onFull} onMerge={props.onMerge} onRemove={props.onRemove} onUnfoldTask={props.onUnfoldTask} />
        </div>
      </header>
      <Know model={model} c={c} run={run} goOn={props.goOn} />
      <div className="cp-body" role="tabpanel" id={`view-${c.id}`} aria-label={agentId !== undefined ? 'Agents' : term ? 'Terminal' : 'Chat'}>
        {agentId !== undefined ? (
          <Agents model={model} c={c} run={run} agentId={agentId} onAgent={onAgent} />
        ) : term && hasScreen(model, c) ? (
          <Screen key={c.id} model={model} c={c} run={run} rests={rests} draft={draft} onDrafted={onDrafted} onAnswered={onAnswered}>
            {terminal}
          </Screen>
        ) : term ? (
          <>
            {terminal}
            <NoScreen model={model} c={c} />
          </>
        ) : (
          <Talk model={model} c={c} run={run} place={place} draft={draft} onDrafted={onDrafted} onAnswered={onAnswered} onOpenChat={props.onOpenChat} onApp={props.onApp} />
        )}
      </div>
      {props.toast}
    </section>
  );
}

// Always in the same place, greyed while there is nothing to stop: no other button ever stands under a press meant for it.
function Stop({ c, run }: { c: Chat; run: Run }) {
  const { off, filled } = stopOf(c);
  return (
    <RequestButton requestKey={`${c.id}:stop`} kind={filled ? 'filled' : 'text'} disabled={!!off} title={off ?? 'End its turn and stop it. It can be continued later.'} onPress={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
      Stop
    </RequestButton>
  );
}

// The one other thing to do now. Each is a button of its own: a press that began on one never does the next.
function ToDo({ model, c, run, goOn }: { model: Model; c: Chat; run: Run; goOn: GoOn }) {
  const now = nowOf(model, c);
  const button = (label: string, body: WindowCommandBody, done: string, title?: string) => {
    const key = `${c.id}:${body.type}:${label}`;
    return (
      <RequestButton key={key} requestKey={key} kind="filled" title={title} onPress={() => void run(body, done)}>
        {label}
      </RequestButton>
    );
  };
  switch (now?.do) {
    case 'go_on':
      return <ContinueHere model={model} c={c} goOn={goOn} />;
    case 'restart':
      return button('Restart', { type: 'restart_chat', chatId: c.id }, `Restarting ${c.name}`, 'Start its CLI again. The chat keeps what it knew.');
    case 'move':
      return button(`Move to ${now.to.name}`, { type: 'move_chat_account', chatId: c.id, accountId: now.to.id }, `Moved ${c.name} to ${now.to.name}`);
    case 'model':
      return button(`Use ${now.to.label}`, { type: 'set_model', chatId: c.id, model: now.to.id, resume: true }, `Switched ${c.name} to ${now.to.label}`);
    default:
      return null;
  }
}

// What the user must know now: nothing of it hides in the menu, and nothing stands here on a usual day.
function Know({ model, c, run, goOn }: { model: Model; c: Chat; run: Run; goOn: GoOn }) {
  return (
    <div className="cp-know">
      {alertsOf(model, c).map((x) => (
        <MessageBar
          key={x.key}
          tone={x.tone}
          actions={
            x.model && (
              <RequestButton requestKey={`${c.id}:use:${x.model.id}`} small onPress={() => void run({ type: 'set_model', chatId: c.id, model: x.model!.id, resume: true }, `Switched ${c.name} to ${x.model!.label}`)}>
                Use {x.model.label}
              </RequestButton>
            )
          }
        >
          {x.text}
        </MessageBar>
      ))}
      <Needs c={c} run={run} />
      <MemoryFull model={model} c={c} run={run} />
      <Called model={model} c={c} run={run} />
      {c.found ? <Waiting model={model} c={c} goOn={goOn} /> : c.openElsewhere && <MessageBar>Open in a terminal, with its real screen there. Read only here until it is closed there.</MessageBar>}
    </div>
  );
}

// A local model gets no new work once its context is nearly full.
function MemoryFull({ model, c, run }: { model: Model; c: Chat; run: Run }) {
  const pct = model.ctxPct(c);
  if (model.account(c.accountId).provider !== 'local' || pct === null || pct < LOCAL_CONTEXT_WARN_PCT) return null;
  return (
    <MessageBar
      tone="needs"
      actions={
        <RequestButton requestKey={`${c.id}:fresh`} small disabled={isWorking(c) || c.state === 'asked_you' || c.openElsewhere} onPress={() => void run({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)}>
          Start fresh with a summary
        </RequestButton>
      }
    >
      {pct >= LOCAL_CONTEXT_BLOCK_PCT
        ? `Its memory is ${pct}% full: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
        : `Its memory is ${pct}% full: consider starting fresh with a summary soon.`}
    </MessageBar>
  );
}

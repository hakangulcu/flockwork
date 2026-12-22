// One chat, beside the map or full size: its name, the one thing to do now and Close; under it Chat, Terminal, Agents and the
// menu with the rest. Then what the user must know now, whatever view is open, and the view.
import type { Chat, Id } from '../../shared/protocol';
import { LOCAL_CONTEXT_BLOCK_PCT, LOCAL_CONTEXT_WARN_PCT } from '../../shared/local';
import { alertsOf, nowOf } from '../chatNow';
import { Model, isWorking } from '../model';
import { Agents } from './Agents';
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
          <ToDo model={model} c={c} run={run} goOn={props.goOn} />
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

// The one thing to do now.
function ToDo({ model, c, run, goOn }: { model: Model; c: Chat; run: Run; goOn: GoOn }) {
  const now = nowOf(model, c);
  switch (now?.do) {
    case 'go_on':
      return <ContinueHere model={model} c={c} goOn={goOn} />;
    case 'stop':
      return (
        <Button kind={now.filled ? 'filled' : 'text'} title="End its turn and stop it. It can be continued later." onClick={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
          Stop
        </Button>
      );
    case 'restart':
      return (
        <Button kind="filled" title="Start its CLI again. The chat keeps what it knew." onClick={() => void run({ type: 'restart_chat', chatId: c.id }, `Restarting ${c.name}`)}>
          Restart
        </Button>
      );
    case 'move':
      return (
        <Button kind="filled" onClick={() => void run({ type: 'move_chat_account', chatId: c.id, accountId: now.to.id }, `Moved ${c.name} to ${now.to.name}`)}>
          Move to {now.to.name}
        </Button>
      );
    case 'model':
      return (
        <Button kind="filled" onClick={() => void run({ type: 'set_model', chatId: c.id, model: now.to.id, resume: true }, `Switched ${c.name} to ${now.to.label}`)}>
          Use {now.to.label}
        </Button>
      );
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
              <Button small onClick={() => void run({ type: 'set_model', chatId: c.id, model: x.model!.id, resume: true }, `Switched ${c.name} to ${x.model!.label}`)}>
                Use {x.model.label}
              </Button>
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
        <Button small disabled={isWorking(c) || c.state === 'asked_you' || c.openElsewhere} onClick={() => void run({ type: 'start_fresh_chat', chatId: c.id }, `Started ${c.name} fresh with a summary`)}>
          Start fresh with a summary
        </Button>
      }
    >
      {pct >= LOCAL_CONTEXT_BLOCK_PCT
        ? `Its memory is ${pct}% full: other chats will not send new work here. You can keep writing, or start fresh with a summary.`
        : `Its memory is ${pct}% full: consider starting fresh with a summary soon.`}
    </MessageBar>
  );
}

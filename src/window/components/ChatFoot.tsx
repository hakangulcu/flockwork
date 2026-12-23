// The foot of a chat's panel, under every tab: what the chat asks, what it does now with Stop beside it, and where the user
// writes. A chat that is open outside the app says there where, with the way to go on with it here.
import { useEffect, useState } from 'react';
import type { Chat, Id } from '../../shared/protocol';
import { doingNow, stopOf } from '../chatNow';
import { Model, awaitsAnswer } from '../model';
import { duration } from '../rows';
import { readWith } from '../requestAbout';
import { signOf } from '../map/scene';
import { taken } from '../allowGuard';
import { RequestButton } from './AllowButton';
import { Composer, OnlyShown, PermissionCard, QuestionCard, writeTo, type Run } from './chat';
import { ContinueHere, type GoOn } from './Found';
import { Icon } from './icons';
import { Sign } from './parts';

export interface ChatFootProps {
  model: Model;
  c: Chat;
  run: Run;
  goOn: GoOn;
  draft: string;
  onDrafted(): void;
  onAnswered(chatId: Id, requestId: string): void;
  onApp(what: 'new' | 'resume', c: Chat): void;
}

// own: the terminal above has the questions and the prompt itself.
export function ChatFoot({ own, ...props }: ChatFootProps & { own: boolean }) {
  const { model, c, run } = props;
  const up = model.chat(c.parentId);
  return (
    <>
      {!own && !c.found && <Asks {...props} />}
      <Now model={model} c={c} run={run} own={own} />
      {c.found || c.openElsewhere ? (
        <OnlyShown model={model} c={c}>
          {c.found && <ContinueHere model={model} c={c} goOn={props.goOn} />}
        </OnlyShown>
      ) : (
        !own && <Composer model={model} c={c} run={run} drafted={props.draft} onDrafted={props.onDrafted} onApp={props.onApp} placeholder={writeTo(c, model.infoOf(c), up && !up.found ? `. ${up.name} is told what you write` : ', / for commands')} />
      )}
    </>
  );
}

// What waits for the user's word: one at a time, right above the text field. whole: a request shows all of itself at once.
export function Asks({ model, c, run, onAnswered, whole }: ChatFootProps & { whole?: boolean }) {
  const { open, asks } = model.infoOf(c);
  const [p, q] = [open[0], asks[0]];
  const answered = (requestId: string) => () => onAnswered(c.id, requestId);
  if (p) {
    const { requestId, tool, input, about } = p;
    return <PermissionCard whole={whole} requestId={`${c.id}:${requestId}`} tool={tool} input={input} model={model} read={readWith(c.cwd, p)} about={about} of={open.length + asks.length} onAnswer={(allow) => void taken(run({ type: 'answer_permission', chatId: c.id, requestId, allow }).then(answered(requestId)))} />;
  }
  if (!q) return null;
  const { requestId, questions, raw } = q;
  return <QuestionCard field={!whole} of={asks.length} id={`${c.id}:${requestId}`} questions={questions} raw={raw} onAnswer={(answers) => taken(run({ type: 'answer_question', chatId: c.id, requestId, answers }).then(answered(requestId)))} />;
}

// Always one line high: the real terminal above keeps its size when a turn begins or ends.
function Now({ model, c, run, own }: { model: Model; c: Chat; run: Run; own: boolean }) {
  const { word = '', text: rest, since } = doingNow(model, c, own);
  const text = `${word} ${rest}`.trim();
  const stop = stopOf(c);
  return (
    <div className="cp-now">
      <Sign is={signOf(model, c)} title={model.label(c)} />
      <span title={text}>{text}</span>
      {since && !awaitsAnswer(c) && <Took since={since} />}
      {stop && !model.offline && (
        <RequestButton requestKey={`${c.id}:stop`} small kind={stop.urgent ? 'danger' : 'text'} title="End its turn and stop it. It can be continued later." onPress={() => void run({ type: 'stop_chat', chatId: c.id }, `Stopped ${c.name}`)}>
          <Icon name="stop" />
          Stop
        </RequestButton>
      )}
    </div>
  );
}

export function Took({ since }: { since: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return <small>· {duration(since, new Date().toISOString()).replace(/\.\d/, '')}</small>;
}

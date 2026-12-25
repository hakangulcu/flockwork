// A task with its switch. Always two lines high: whatever it has to say takes the place of what he asked for with it.
import { useCallback, useEffect, useMemo } from 'react';
import { hisOwn } from '../../shared/app-requests';
import type { Id, Trail } from '../../shared/protocol';
import { orderOf } from '../../shared/sentence';
import { useComments } from '../calm/task/useComments';
import { testsOf } from '../calm/task/words';
import { useTrail } from '../components/Trail';
import type { Connection } from '../state/client';
import { wordsOf, type Line } from './words';

export interface Said {
  asked: string; // his last own words
  given: string; // the first order of a chat to the implementer
  failed: string; // "npm test failed"
  comments: number; // that are not sent
  tests: 'reading' | 'read' | 'unknown'; // whether `failed` is known
}
export const NOTHING: Said = { asked: '', given: '', failed: '', comments: 0, tests: 'reading' };

export function saidOf(trail: Pick<Trail, 'steps' | 'summary'>, coder: Id | null): Pick<Said, 'asked' | 'given' | 'failed'> {
  const steps = [...trail.steps].sort((a, b) => a.at.localeCompare(b.at));
  const his = steps.filter((s) => s.kind === 'order' && s.by === 'user').map((s) => hisOwn(s.text)).filter(Boolean);
  const given = steps.find((s) => (s.kind === 'ask' || s.kind === 'tell') && s.by !== 'user' && s.by !== 'app' && s.chatId === coder);
  const tests = testsOf(trail.summary);
  // A bare "yes" says nothing of the task.
  return { asked: his.findLast((text) => orderOf(text)?.kind === 'tells') ?? '', given: given?.text ?? '', failed: tests.is === 'bad' ? tests.text : '' };
}

export function Row({ id, coder, name, on, line, over, waits, still, stop, conn, onSaid, onStop, onPress, onOpen, onBack }: {
  id: Id;
  coder: Id | null;
  name: string;
  on: boolean;
  line: Line;
  over: 'merged' | 'gone' | null;
  waits: boolean; // his press is on its way
  still: boolean;
  stop: boolean; // Tab comes here
  conn: Connection;
  onSaid(id: Id, of: Partial<Said>): void;
  onStop(): void;
  onPress(): void;
  onOpen(): void;
  onBack(): void;
}) {
  const onRead = useCallback((trail: Trail) => onSaid(id, { ...saidOf(trail, coder), tests: 'read' }), [id, coder, onSaid]);
  const { trail, error } = useTrail(conn, useMemo(() => ({ taskId: id }), [id]), { brief: true, onRead });
  useEffect(() => void (error && !trail && onSaid(id, { tests: 'unknown' })), [id, error, trail, onSaid]);
  const comments = useComments(id).all.length;
  useEffect(() => onSaid(id, { comments }), [id, comments, onSaid]);
  return (
    <li className="mx-row" data-on={on || undefined} data-over={over ?? undefined} onFocus={onStop}>
      {over === 'merged' && (
        <svg className="mx-tick" viewBox="0 0 13 13" width="13" height="13" aria-hidden="true">
          <path d="M2.5 7.2L5.4 10L11 3.6" />
        </svg>
      )}
      {!over && (
        <button
          type="button"
          className="ui-switch"
          role="switch"
          data-switch={id}
          aria-checked={on}
          aria-busy={waits || undefined}
          aria-labelledby={`mx-${id}`}
          aria-describedby={`mx-${id}-says`}
          tabIndex={stop ? 0 : -1}
          disabled={still}
          onClick={onPress}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault(); // Space turns it, Return opens the task
            if (!e.repeat) onOpen();
          }}
        >
          <i />
        </button>
      )}
      <button type="button" className="mx-name" id={`mx-${id}`} title={name} tabIndex={-1} onClick={onOpen}>
        {name}
      </button>
      <p className="mx-line" id={`mx-${id}-says`} data-is={line.is} title={[wordsOf(line), line.title].filter(Boolean).join('\n')}>
        {line.lead && <b data-bad={line.bad}>{line.lead}</b>}
        {line.text}
      </p>
      {!over && (
        <button type="button" className="mx-back" aria-label={`Send back ${name}`} tabIndex={stop ? 0 : -1} onClick={onBack}>
          Send back
        </button>
      )}
    </li>
  );
}

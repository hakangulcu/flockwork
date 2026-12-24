// A task with its switch. Always two lines high: whatever it has to say takes the place of what he asked for with it.
import { useCallback, useEffect, useMemo } from 'react';
import type { Id, Trail } from '../../shared/protocol';
import { useComments } from '../calm/task/useComments';
import { testsOf } from '../calm/task/words';
import { useTrail } from '../components/Trail';
import type { Connection } from '../state/client';
import { wordsOf, type Line } from './words';

export interface Said {
  asked: string; // his first order
  failed: string; // "npm test failed"
  comments: number; // that are not sent
}
export const NOTHING: Said = { asked: '', failed: '', comments: 0 };

export function saidOf(trail: Pick<Trail, 'steps' | 'summary'>): Pick<Said, 'asked' | 'failed'> {
  const orders = trail.steps.filter((s) => s.kind === 'order' && s.by === 'user').sort((a, b) => a.at.localeCompare(b.at));
  const tests = testsOf(trail.summary);
  return { asked: orders[0]?.text ?? '', failed: tests.is === 'bad' ? tests.text : '' };
}

export function Row({ id, name, on, line, over, waits, still, stop, conn, onSaid, onStop, onPress, onOpen, onBack }: {
  id: Id;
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
  const onRead = useCallback((trail: Trail) => onSaid(id, saidOf(trail)), [id, onSaid]);
  useTrail(conn, useMemo(() => ({ taskId: id }), [id]), { brief: true, onRead });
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

// The `orch` command in Setup: what it does, where it is, Install and Remove.
import { useEffect, useState } from 'react';
import type { OrchAction, OrchCommand } from '../../main/bridge';

export function OrchRow() {
  const bridge = window.orchestrator;
  const [command, setCommand] = useState<OrchCommand | null>(null);
  const [error, setError] = useState('');
  const act = (action: OrchAction) =>
    bridge?.orchCommand?.(action).then(
      (c) => {
        setCommand(c);
        setError('');
      },
      (e: unknown) => setError((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '')),
    );
  useEffect(() => void act('look'), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!command && !error) return null; // opened outside the app
  const { file, state, problem } = command ?? { file: null, state: 'none', problem: null };
  return (
    <div>
      <h3 style={{ marginTop: 18 }}>
        The <code>orch</code> command
      </h3>
      <p className="note" style={{ margin: '6px 0' }}>
        Type <code>orch claude</code> or <code>orch agy</code> in a terminal window, in the folder of a project: the CLI runs there and here at the same time, and you can type in
        either. Plain <code>claude</code> and <code>agy</code> stay as they are.
      </p>
      {file && !problem && (
        <p className="note" style={{ margin: '6px 0', overflowWrap: 'anywhere' }}>
          {state === 'none' ? 'It goes to ' : state === 'installed' ? 'It is at ' : 'It is for an earlier version or another folder of the app. Install it again: '}
          <code>{file}</code>
        </p>
      )}
      {(problem || error) && (
        <p className="note" role="alert" style={{ margin: '6px 0', overflowWrap: 'anywhere' }}>
          {error || problem}
        </p>
      )}
      <div className="acct-acts">
        {state !== 'installed' && !problem && (
          <button type="button" className="btn" onClick={() => void act('install')}>
            Install
          </button>
        )}
        {state !== 'none' && (
          <button type="button" className="btn" onClick={() => void act('remove')}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

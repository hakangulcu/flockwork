// The `orch` command in Setup: what it does, where it is, Install and Remove.
import { useEffect, useState } from 'react';
import type { OrchAction, OrchCommand } from '../../main/bridge';
import { ShellRow, bridgeError } from './ShellRow';
import { Actions, Button } from './parts';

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
      (e: unknown) => setError(bridgeError(e)),
    );
  useEffect(() => void act('look'), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!command && !error) return null; // opened outside the app
  const { file, state, problem } = command ?? { file: null, state: 'none', problem: null };
  return (
    <div>
      <h3 className="head">
        The <code>orch</code> command
      </h3>
      <p className="note">
        Type <code>orch claude</code> or <code>orch agy</code> in a terminal window, in the folder of a project: the CLI runs there and here at the same time, and you can type in
        either.
      </p>
      {file && !problem && (
        <p className="note">
          {state === 'none' ? 'It goes to ' : state === 'installed' ? 'It is at ' : 'It is for an earlier version or another folder of the app. Install it again: '}
          <code>{file}</code>
        </p>
      )}
      {(problem || error) && (
        <p className="note" role="alert">
          {error || problem}
        </p>
      )}
      <Actions>
        {state !== 'installed' && !problem && (
          <Button type="button" onClick={() => void act('install')}>
            Install
          </Button>
        )}
        {state !== 'none' && (
          <Button type="button" onClick={() => void act('remove')}>
            Remove
          </Button>
        )}
      </Actions>
      <ShellRow installed={state === 'installed'} />
    </div>
  );
}

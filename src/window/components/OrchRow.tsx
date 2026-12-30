// The `flockwork` command in Settings: what it does, where it is, Install and Remove.
import { useEffect, useState } from 'react';
import type { OrchAction, OrchCommand } from '../../main/bridge';
import { asSettings } from '../settingsName';
import { ShellLine, bridgeError } from './ShellRow';
import { Line } from './line';
import { Button } from './parts';

export function OrchLines() {
  const bridge = window.orchestrator;
  const [command, setCommand] = useState<OrchCommand | null>(null);
  const [error, setError] = useState('');
  const [opens, setOpens] = useState(false);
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
    <>
      <Line
        setting="command"
        hint="Type flockwork claude or flockwork agy in the folder of a project, and type in either place."
        words={
          <>
            The <code>flockwork</code> command opens a chat here and in your terminal at once
          </>
        }
        about={
          <>
            Type <code>flockwork claude</code> or <code>flockwork agy</code> in a terminal window, in the folder of a project: the CLI runs there and here at the same time, and you can type in
            either.{' '}
            {file && !problem && (
              <>
                {state === 'none' ? 'It goes to ' : 'It is at '}
                <code>{file}</code>.
              </>
            )}
          </>
        }
        below={
          <>
            {file && state === 'outdated' && !problem && (
              <p className="note">
                It is for an earlier version or another folder of the app. Install it again: <code>{file}</code>
              </p>
            )}
            {(problem || error) && (
              <p className="note" role="alert">
                {error || asSettings(problem!)}
              </p>
            )}
          </>
        }
      >
        <span className="st-is">{state === 'installed' ? 'Installed' : state === 'none' ? 'Not installed' : 'Out of date'}</span>
        {state !== 'none' && (
          <Button type="button" onClick={() => void act('remove')}>
            Remove
          </Button>
        )}
        {state !== 'installed' && !problem && (
          <Button type="button" onClick={() => void act('install')}>
            Install
          </Button>
        )}
      </Line>
      <ShellLine of="opens" installed={state === 'installed'} onOn={setOpens} />
      <ShellLine of="shows" other={opens} />
    </>
  );
}

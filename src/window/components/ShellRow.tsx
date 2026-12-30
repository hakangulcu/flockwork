// "Typing claude or agy opens the chat here too" in Settings: the exact lines, the file they go into, and a click that writes them.
import { useEffect, useState } from 'react';
import type { ShellLines, ShellLinesAction } from '../../main/bridge';
import { asSettings } from '../settingsName';
import { shortPath } from '../model';
import { useCopy } from './Markdown';
import { Line } from './line';
import { Actions, Button } from './parts';

// What the app says went wrong, without Electron's words around it.
export const bridgeError = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');

export function ShellLine({ installed }: { installed: boolean }) {
  const bridge = window.orchestrator;
  const [now, setNow] = useState<ShellLines | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { said, click } = useCopy(now?.lines ?? '');
  const act = (action: ShellLinesAction) => {
    setBusy(true);
    void bridge
      ?.shellLines(action, now?.stamp)
      .then(
        (next) => {
          setNow(next);
          setOpen(action === 'preview' || !!next.changed || (action === 'add' && next.state !== 'added'));
          setError('');
        },
        (e: unknown) => setError(bridgeError(e)),
      )
      .finally(() => setBusy(false));
  };
  useEffect(() => act('look'), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!now && !error) return null;
  const file = now?.file && shortPath(now.file);
  const added = now?.state === 'added';
  const outdated = now?.state === 'outdated';
  return (
    <Line
      setting="shell"
      words={
        <>
          Typing <code>claude</code> or <code>agy</code> in a terminal opens the chat here too
        </>
      }
      about={
        <>
          {added ? (
            <>
              By a few lines in <code>{file}</code>. New terminal windows have it. To get the CLI itself at any time: <code>command claude</code>.
            </>
          ) : (
            <>It takes a few lines in your shell&#39;s file, which you see first. A chat that opens here follows your rules here: it reads only, unless it writes a branch&#39;s code.</>
          )}{' '}
          Outside your projects, with other arguments, in scripts and while the app is closed, the CLI itself starts, as always.
        </>
      }
      below={
        <>
          {now?.state === 'broken' && (
            <p className="note">
              The lines for this in <code>{file}</code> were changed.
            </p>
          )}
          {outdated && !open && (
            <p className="note">
              The lines in <code>{file}</code> are from an earlier version. Look at the new ones to renew them.
            </p>
          )}
          {!installed && (added || outdated) && (
            <p className="note" role="status">
              Until <code>flockwork</code> is installed and up to date (above), only the CLI itself starts.
            </p>
          )}
          {(error || now?.problem) && (
            <p className="note" role="alert">
              {error || asSettings(now!.problem!)}
            </p>
          )}
          {open && now && now.state !== 'broken' && (
            <div className="lines">
              {now.changed && !now.problem && (
                <p className="note" role="alert">
                  The file has changed since you looked, so nothing was written. This is how it is now.
                </p>
              )}
              {file && !now.problem && (
                <p className="note">
                  {outdated ? 'These lines take the place of the old ones in ' : now.after ? `These lines go to the end of ` : 'These lines go into '}
                  <code>{file}</code>
                  {!outdated && now.after > 0 && `, after line ${now.after}`}. Nothing else in it changes.
                </p>
              )}
              <pre className="out" tabIndex={0} aria-label="The lines">
                {now.lines}
              </pre>
              <Actions>
                {now.file && !now.problem && (
                  <Button kind="filled" type="button" disabled={busy} onClick={() => act('add')}>
                    {outdated ? 'Renew them' : 'Add them'}
                  </Button>
                )}
                <Button type="button" onClick={click}>
                  {said || 'Copy'}
                </Button>
                <Button type="button" onClick={() => setOpen(false)}>
                  Close
                </Button>
              </Actions>
            </div>
          )}
        </>
      }
    >
      <span className="st-is">{added ? 'On' : outdated ? 'Out of date' : now?.state === 'broken' ? 'Changed by hand' : 'Off'}</span>
      {(added || outdated) && (
        <Button type="button" disabled={busy} onClick={() => act('remove')}>
          Remove
        </Button>
      )}
      {!open && !added && now?.state !== 'broken' && (
        <Button type="button" disabled={busy || !installed} title={installed ? undefined : 'Install flockwork first'} onClick={() => act('preview')}>
          {busy ? 'Looking…' : 'Show the lines'}
        </Button>
      )}
    </Line>
  );
}

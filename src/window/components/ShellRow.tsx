// "Typing claude or agy opens the chat here too" in Setup: the exact lines, the file they go into, and a click that writes them.
import { useEffect, useState } from 'react';
import type { ShellLines, ShellLinesAction } from '../../main/bridge';
import { shortPath } from '../model';
import { useCopy } from './Markdown';

// What the app says went wrong, without Electron's words around it.
export const bridgeError = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');

export function ShellRow({ installed }: { installed: boolean }) {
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
  return (
    <div>
      <h3 style={{ marginTop: 18 }}>
        Typing <code>claude</code> or <code>agy</code> in a terminal opens the chat here too
      </h3>
      <p className="note" style={{ margin: '6px 0', overflowWrap: 'anywhere' }}>
        {added ? (
          <>
            On, by a few lines in <code>{file}</code>. New terminal windows have it.
          </>
        ) : now?.state === 'broken' ? (
          <>
            The lines for this in <code>{file}</code> were changed.
          </>
        ) : now?.state === 'outdated' ? (
          <>
            The lines in <code>{file}</code> are from an earlier version. Look at the new ones to renew them.
          </>
        ) : (
          <>
            Off. It takes a few lines in your shell&#39;s file, which you see first. A chat that opens here follows your rules here: it reads only, unless it writes a task&#39;s
            code.
          </>
        )}{' '}
        Outside your projects, with other arguments, in scripts and while the app is closed, the CLI itself starts, as always.
        {added && (
          <>
            {' '}
            To get it at any time: <code>command claude</code>.
          </>
        )}
      </p>
      {!installed && (added || now?.state === 'outdated') && (
        <p className="note" role="status" style={{ margin: '6px 0' }}>
          Until <code>orch</code> is installed and up to date (above), only the CLI itself starts.
        </p>
      )}
      {(error || now?.problem) && (
        <p className="note" role="alert" style={{ margin: '6px 0', overflowWrap: 'anywhere' }}>
          {error || now?.problem}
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
              {now.state === 'outdated' ? 'These lines take the place of the old ones in ' : now.after ? `These lines go to the end of ` : 'These lines go into '}
              <code>{file}</code>
              {now.state !== 'outdated' && now.after > 0 && `, after line ${now.after}`}. Nothing else in it changes.
            </p>
          )}
          <pre className="out" tabIndex={0} aria-label="The lines">
            {now.lines}
          </pre>
        </div>
      )}
      <div className="acct-acts">
        {!open && !added && now?.state !== 'broken' && (
          <button type="button" className="btn" disabled={busy || !installed} title={installed ? undefined : 'Install orch first'} onClick={() => act('preview')}>
            {busy ? 'Looking…' : 'Show the lines'}
          </button>
        )}
        {open && now?.file && !now.problem && (
          <button type="button" className="btn main" disabled={busy} onClick={() => act('add')}>
            {now.state === 'outdated' ? 'Renew them' : 'Add them'}
          </button>
        )}
        {open && now?.state !== 'broken' && (
          <>
            <button type="button" className="btn" onClick={click}>
              {said || 'Copy'}
            </button>
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Close
            </button>
          </>
        )}
        {(added || now?.state === 'outdated') && (
          <button type="button" className="btn" disabled={busy} onClick={() => act('remove')}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

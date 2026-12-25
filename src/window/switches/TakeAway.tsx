// The folder of Switches goes only after he said so. What would be lost with it he sees whole, and says so for exactly that.
import { useRef, useState } from 'react';
import type { Id, MixState, WindowCommandBody } from '../../shared/protocol';
import { RequestButton } from '../components/AllowButton';
import { Button, Dialog } from '../components/parts';
import { literal } from '../literal';
import { Parts } from './parts';
import { problemOf } from './words';

export function TakeAway({ mix, product, send, onClose }: { mix: MixState; product: string; send(body: WindowCommandBody): Promise<unknown>; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const projectId: Id = mix.projectId;
  const { loses } = mix;
  const go = () => {
    setBusy(true);
    setError('');
    send({ type: 'remove_mix', projectId, ...(loses.length ? { loses } : {}) })
      .then((next) => (next as MixState).folder === null && ref.current?.close()) // else the box shows what the engine found now
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };
  const anew = `No task and no branch is touched.${mix.off ? '' : ' The next switch makes the folder anew.'}`;
  return (
    <Dialog ref={ref} className="mx-away" title={loses.length ? 'This would be lost' : 'Take the folder away?'} onClose={onClose}>
      {mix.problem && (
        <p>
          <Parts of={problemOf(mix.problem)} />
        </p>
      )}
      {loses.length > 0 && (
        <ul className="mx-files" tabIndex={0} aria-label="What would be lost">
          {loses.map((f) => (
            <li key={f}>
              <code>{literal(f)}</code>
            </li>
          ))}
        </ul>
      )}
      <p>
        {loses.length ? `${loses.length === 1 ? 'It is' : 'They are'} only in the folder of Switches.` : `${mix.run && (mix.run.is === 'running' || mix.run.is === 'waits') ? `${product} stops, and the` : 'The'} folder with what is on goes.`} {anew}
      </p>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <div className="ui-actions end">
        <Button type="button" onClick={() => ref.current?.close()}>
          Cancel
        </Button>
        <RequestButton requestKey={`mix:away:${projectId}:${mix.problem ?? ''}:${loses.join('\n')}`} kind={loses.length ? 'danger' : 'filled'} disabled={busy} onPress={go}>
          {loses.length ? 'Take it away, and lose this' : 'Take it away'}
        </RequestButton>
      </div>
    </Dialog>
  );
}

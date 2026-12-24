// The pull request of a task before it is opened: from where into where, as whom, and its title and text, which he can change. It
// is sent once, and only with what stands here: the engine refuses when the branch moved on.
import { useRef, useState } from 'react';
import type { Id, PullPlan } from '../../../shared/protocol';
import { RequestButton } from '../../components/AllowButton';
import { Actions, Button, Dialog, Input, Textarea } from '../../components/parts';
import { forgetSent, useDraft } from '../../state/drafts';
import { Asked } from './parts';

export interface FirstWords {
  title: string;
  text: string;
}

export function OpenPull({ taskId, first, onOpen, onClose }: { taskId: Id; first: PullPlan & FirstWords; onOpen(plan: PullPlan, title: string, text: string): Promise<boolean>; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const drafts = `task:pull:${taskId}:`;
  const [title, setTitle] = useDraft(`${drafts}title`, first.title);
  const [text, setText] = useDraft(`${drafts}text`, first.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const off = busy || !title.trim();

  const submit = async () => {
    if (off) return;
    setBusy(true);
    setError('');
    try {
      if (await onOpen(first, title, text)) forgetSent({ [`${drafts}title`]: title, [`${drafts}text`]: text });
      ref.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  // Its keys are not for the side it was opened from: there Escape only leaves the field.
  return (
    <Dialog ref={ref} className="q-new" title="Open a pull request" onClose={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <form
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          // Everybody may read it a moment later: Enter in the title alone does not send it.
          if (e.metaKey) {
            e.preventDefault();
            if (!e.repeat) void submit();
          } else if (e.target instanceof HTMLInputElement) e.preventDefault();
        }}
      >
        <Asked word="Title">
          <Input aria-label="Title" maxLength={256} readOnly={busy} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Asked>
        <Asked word="Text">
          <Textarea className="q-what" aria-label="Text" rows={4} maxLength={65_536} placeholder="What it changes, and how it was checked" readOnly={busy} value={text} onChange={(e) => setText(e.target.value)} />
        </Asked>
        <Asked word="From">
          <p className="q-names">{first.branch}</p>
        </Asked>
        <Asked word="Into">
          <p className="q-names">
            {first.base} in {first.repo}
          </p>
          {first.public && (
            <p className="q-note" data-full>
              Everybody can read it.
            </p>
          )}
        </Asked>
        <Asked word="As">
          <p className="q-names">{first.account} on GitHub</p>
        </Asked>
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
        <Actions end>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <RequestButton requestKey={`${taskId}:open-pull:${first.head}`} kind="filled" title="Cmd+Return" disabled={off} onPress={() => void submit()}>
            {busy ? 'Opening…' : 'Open pull request'}
          </RequestButton>
        </Actions>
      </form>
    </Dialog>
  );
}

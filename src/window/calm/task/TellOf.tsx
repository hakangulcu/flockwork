// The user tells the implementer of one pull request of others, or of what came into the base. All of it stands here before the press,
// word for word (tellParts), and the button takes none before its end was in sight, as with a command that he allows (allowGuard.ts).
// What it showed goes with the press: when that changed meanwhile nothing is sent, and what he typed stays.
import { useEffect, useRef, useState } from 'react';
import type { Chat, Task } from '../../../shared/protocol';
import { TELL_MAX, tellParts } from '../../../shared/meanwhile-words';
import { isRead } from '../../allowGuard';
import { RequestButton } from '../../components/AllowButton';
import { useRead } from '../../components/WholeRequest';
import type { Run } from '../../components/chat';
import { Actions, Button, Dialog } from '../../components/parts';
import { titleOf } from './meanwhileLines';

export function TellOf({ t, of, to, run, onClose }: { t: Task; of: string; to: Chat; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sends = useRef(false); // from the press until the box is shut, or the engine refused: a second press sends nothing
  const m = t.meanwhile;
  const base = m?.base?.key === of ? m.base : null;
  const now = m ? tellParts(m, of) : null;
  const there = now && { ...now, base, state: (base ?? m!.pulls.find((p) => p.key === of)!).state };
  const last = useRef(there); // once it is over, what he read stays with what he typed
  if (there) last.current = there;
  const shown = last.current;
  const reading = useRead(shown && { tool: 'tell', input: shown.about });
  const read = isRead(reading.read);
  useEffect(() => void ref.current?.scrollTo(0, 0), []); // the field has the focus, but he begins to read above
  if (!shown) return null;
  const name = to.name.length > 40 ? 'the implementer' : to.name;
  const much = text.trim().length > TELL_MAX;

  const tell = async () => {
    if (sends.current || !reading.look()) return;
    sends.current = true;
    setBusy(true);
    setError('');
    try {
      await run({ type: 'tell_meanwhile', taskId: t.id, chatId: to.id, key: of, state: shown.state, words: text.trim() }, `Sent to ${to.name}`);
      ref.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      sends.current = false;
      setBusy(false);
    }
  };

  // Its keys are not for the side it was opened from: there Escape only leaves the field.
  return (
    <Dialog ref={ref} wide className="t-tell" title={`Tell ${name} of ${shown.base ? `what came into ${titleOf(shown.base.branch)}` : 'this pull request'}?`} onClose={onClose} onKeyDown={(e) => e.stopPropagation()}>
      <p className="t-quiet">It gets this, marked as text from outside:</p>
      <div className="t-said" ref={reading.box} role="region" aria-label="All that it gets" tabIndex={0}>
        <p className="literal">{shown.about}</p>
      </div>
      <div className="t-goes">
        <p className="t-quiet">And these words from you:</p>
        <p className="literal">{shown.ask}</p>
        <textarea rows={1} value={text} readOnly={busy} aria-label={`What you add for ${to.name}`} placeholder="Add a sentence?" onChange={(e) => setText(e.target.value)} />
        {(error || !there) && (
          <p className="err" role="alert">
            {there ? error : 'It does not change the same files any more, so there is nothing to tell.'}
          </p>
        )}
        {much && <p className="t-quiet">That is too much for one message: at most {TELL_MAX.toLocaleString('en-US')} letters.</p>}
        {there && !read && !busy && <p className="t-quiet">You can send it once you have read it to its end.</p>}
        <Actions end>
          <Button type="button" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <RequestButton requestKey={[t.id, 'tell', to.id, of, shown.state, reading.read?.turn ?? 0].join(':')} kind="filled" disabled={busy || much || !there || !read} onPress={() => void tell()}>
            {busy ? 'Sending…' : `Tell ${name}`}
          </RequestButton>
        </Actions>
      </div>
    </Dialog>
  );
}

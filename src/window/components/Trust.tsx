// Whether he trusts a project, with the button that says so: the same words on the map, on Home, in the chat and at a task. Each
// page has its own look for them.
import { useRef } from 'react';
import type { Chat } from '../../shared/protocol';
import type { Model } from '../model';
import { trustAsk, type TrustAsk } from '../trust';
import { RequestButton } from './AllowButton';
import type { Run } from './chat';
import { Button, Dialog } from './parts';
import { useCut } from './useCut';
import './trust.css';

// acts: the class of the row of buttons there. onLook: to the chat; not where its own screen stands beside it. onCancel: of a dialog.
export function Trust({ ask, acts, more, onTrust, onLook, onCancel }: { ask: TrustAsk; acts: string; more?: string; onTrust(): void; onLook?(): void; onCancel?(): void }) {
  // He gives it only for what he can read whole.
  const [words, cut] = useCut<HTMLDivElement>([ask.question, ask.again, ask.folder, ask.holds, more].join('\n'));
  return (
    <>
      <div className="trust" ref={words}>
        <h3>{ask.question}</h3>
        {ask.again && <p>{ask.again}</p>}
        <p data-small="">{ask.folder}</p>
        <p>{ask.does}</p>
        <p data-small="">{ask.holds}</p>
        {more && <p data-small="">{more}</p>}
      </div>
      <div className={acts}>
        {onCancel && (
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
        )}
        {!cut && (
          <RequestButton className="trust-it" requestKey={ask.key} onPress={onTrust}>
            Trust
          </RequestButton>
        )}
        {onLook && (
          <RequestButton requestKey={`${ask.key}:look`} onPress={onLook}>
            See what it asks
          </RequestButton>
        )}
      </div>
    </>
  );
}

const HOLDS = "It holds on all your accounts and in the worktrees that the app makes. You can take it back in the project's settings.";

// In an open chat, also in one that is not at work only because another one asks. beside: its own screen stands below.
export function AsksTrust({ model, c, run, beside }: { model: Model; c: Chat; run: Run; beside?: boolean }) {
  const ask = trustAsk(model, c);
  if (!ask) return null;
  const more = `${HOLDS}${beside ? ' Or answer below, for this chat alone.' : ''}`;
  return (
    <section className="k-ask trust-panel" aria-label="Whether you trust the project">
      <Trust ask={ask} acts="trust-acts" more={more} onTrust={() => void run({ type: 'trust_project', projectId: ask.projectId, on: true }, ask.done).catch(() => {})} />
    </section>
  );
}

// At a task, whose git waits for it.
export function TaskTrust({ ask, run }: { ask: TrustAsk; run: Run }) {
  return (
    <section className="t-end trust-panel" data-waits aria-label="Whether you trust the project">
      <Trust ask={ask} acts="t-do" more={HOLDS} onTrust={() => void run({ type: 'trust_project', projectId: ask.projectId, on: true }, ask.done).catch(() => {})} />
    </section>
  );
}

// In the head of a project's page, while the app does not look at its branches for want of his trust (looksAsk). It is no question to
// him. Once it stood, its room stays empty until another project shows: the map goes by how large the head is, and must not move.
export function LooksWait({ ask, onAsk }: { ask: TrustAsk | null; onAsk(ask: TrustAsk): void }) {
  const stood = useRef(false);
  stood.current ||= !!ask;
  return (
    stood.current && (
      <p className="looks-wait" data-gone={!ask || undefined}>
        <span>Its branches are not looked at until you trust this project.</span>
        <button type="button" className="c-link" title="Then the app looks there for what agents did and nobody told you" onClick={() => ask && onAsk(ask)}>
          Trust
        </button>
      </p>
    )
  );
}

// Over the window, before what he pressed: that goes on with his Trust, and with anything else it does not.
export function TrustDialog({ ask, onSaid }: { ask: TrustAsk; onSaid(yes: boolean): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const yes = useRef(false);
  const shut = (trusts: boolean) => {
    yes.current = trusts;
    ref.current?.close();
  };
  return (
    <Dialog ref={ref} className="sure trust-panel" aria-label="Whether you trust the project" onClose={() => onSaid(yes.current)}>
      <Trust ask={ask} acts="ui-actions end" more={HOLDS} onTrust={() => shut(true)} onCancel={() => shut(false)} />
    </Dialog>
  );
}

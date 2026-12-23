// Whether he trusts a project, with the button that says so: the same words on the map, on Home and in the chat. Each page has
// its own look for them.
import type { Chat } from '../../shared/protocol';
import type { Model } from '../model';
import { trustAsk, type TrustAsk } from '../trust';
import { RequestButton } from './AllowButton';
import type { Run } from './chat';
import { useCut } from './useCut';
import './trust.css';

// acts: the class of the row of buttons there. onLook: to the chat; not where its own screen stands beside it.
export function Trust({ ask, acts, more, onTrust, onLook }: { ask: TrustAsk; acts: string; more?: string; onTrust(): void; onLook?(): void }) {
  // He gives it only for what he can read whole.
  const [words, cut] = useCut<HTMLDivElement>([ask.question, ask.folder, ask.holds, more].join('\n'));
  return (
    <>
      <div className="trust" ref={words}>
        <h3>{ask.question}</h3>
        <p data-small="">{ask.folder}</p>
        <p>{ask.does}</p>
        <p data-small="">{ask.holds}</p>
        {more && <p data-small="">{more}</p>}
      </div>
      <div className={acts}>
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

// In an open chat, also in one that is not at work only because another one asks. beside: its own screen stands below.
export function AsksTrust({ model, c, run, beside }: { model: Model; c: Chat; run: Run; beside?: boolean }) {
  const ask = trustAsk(model, c);
  if (!ask) return null;
  const more = `It holds on all your accounts and in the worktrees that the app makes. You can take it back in the project's settings.${beside ? ' Or answer below, for this chat alone.' : ''}`;
  return (
    <section className="k-ask trust-panel" aria-label="Whether you trust the project">
      <Trust ask={ask} acts="trust-acts" more={more} onTrust={() => void run({ type: 'trust_project', projectId: ask.projectId, on: true }, ask.done).catch(() => {})} />
    </section>
  );
}

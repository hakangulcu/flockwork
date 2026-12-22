// The accounts in Settings: a card for each, in the colour of its vendor, with how much of it is left in words. A press on a
// card leads to all that can be done with the account.
import { useState } from 'react';
import type { Account, Id, RemovedAccount } from '../../../shared/protocol';
import { accountWords, canSignIn, usedUpNow } from '../../accountWords';
import type { Run } from '../../components/chat';
import { Button } from '../../components/parts';
import { shortPath, type Model } from '../../model';
import { Sign } from '../parts';
import { useWords } from './use';

export function AccountCards({ model, run, onGo }: { model: Model; run: Run; onGo(place: string): void }) {
  // The browser opens, and the page of the account shows how far it is.
  const signIn = (a: Account) =>
    void run({ type: 'sign_in_account', accountId: a.id }).then(
      () => onGo(`a:${a.id}`),
      () => {}, // run() says why
    );
  return (
    <>
      <div className="cs-accounts">
        {model.accounts.map((a) => {
          const state = stateOf(model, a); // what he has to do something about stands first
          return (
            <article key={a.id} className="cs-account" aria-label={a.name}>
              <button type="button" className="cs-open" aria-label={`Change ${a.name}`} data-goes={`a:${a.id}`} onClick={() => onGo(`a:${a.id}`)}>
                <span className="c-name" data-vendor={a.provider}>
                  <Sign vendor={a.provider} size={15} />
                  <span>{a.name}</span>
                </span>
              </button>
              {state?.is && said(state)}
              <Use a={a} model={model} />
              {state && !state.is && said(state)}
              {canSignIn(a, model.now) ? (
                <Button type="button" kind="filled" aria-label={`Sign in to ${a.name}`} disabled={model.offline} onClick={() => signIn(a)}>
                  Sign in
                </Button>
              ) : (
                <p className="cs-who">{(a.provider === 'local' ? [a.local?.baseUrl] : [a.email, a.plan]).filter(Boolean).join(', ')}</p>
              )}
            </article>
          );
        })}
      </div>
      {(model.app.removedAccounts ?? []).map((r) => (
        <Removed key={r.id} r={r} model={model} run={run} />
      ))}
    </>
  );
}

export function Use({ a, model }: { a: Account; model: Model }) {
  const said = useWords(model, a);
  return said.length ? (
    <ul className="cs-use" aria-label={`Limits of ${a.name}`}>
      {said.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  ) : null;
}

const said = (s: { text: string; is?: string }) => (
  <p data-is={s.is} className="cs-state">
    {s.text}
  </p>
);

// How it stands, where that is news: that it is signed in is none, and that it is used up stands with its use.
function stateOf(model: Model, a: Account): { text: string; is?: 'asks' | 'failed' } | null {
  const { text, tone } = accountWords(model, a);
  if (text.slice(1) === usedUpNow(model, a)?.slice(1)) return null;
  if (tone) return { text, is: tone === 'needs' || canSignIn(a, model.now) ? 'asks' : 'failed' };
  const rest = text.replace(/^Signed in(, )?/, '');
  return rest ? { text: rest[0]!.toUpperCase() + rest.slice(1) } : null;
}

function Removed({ r, model, run }: { r: RemovedAccount; model: Model; run: Run }) {
  const [busy, setBusy] = useState<Id | null>(null);
  const restore = async () => {
    setBusy(r.id);
    await run({ type: 'restore_account', accountId: r.id }, `Added ${r.name} back`).catch(() => {}); // run() says why
    setBusy(null);
  };
  return (
    <p className="st-more cs-gone" title={r.configDir ? shortPath(r.configDir) : undefined}>
      <span>{r.name} was removed from the app. Its folder is still there.</span>
      <Button type="button" className="at-end" aria-label={`Add ${r.name} back`} disabled={!!busy || model.offline} onClick={() => void restore()}>
        {busy ? 'Adding…' : 'Add back'}
      </Button>
    </p>
  );
}

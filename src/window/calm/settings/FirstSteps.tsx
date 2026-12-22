// The app before anything is in it: one thing to do, what comes after it, and he at the left, as on every page.
import { useState, type ReactNode } from 'react';
import type { Account } from '../../../shared/protocol';
import { canSignIn, problemOf } from '../../accountWords';
import type { Run } from '../../components/chat';
import { Button } from '../../components/parts';
import type { Model } from '../../model';
import { Who, type Vendor } from '../parts';
import { firstStep } from './first';
import './settings.css';

const NEXT_UP = { project: 'Then you choose the folder it works in', chat: 'Then you write what shall be done first' };

export function FirstSteps({ model, run, onAccount, onSettings, onFolder, children }: {
  model: Model;
  run: Run;
  onAccount(id: string): void; // to its page, where the sign-in goes on
  onSettings(): void;
  onFolder(): void;
  children?: ReactNode; // messages of the app
}) {
  const step = firstStep(model);
  const ready = model.usableAccounts;
  const later = step === 'install' || step === 'signin' ? [NEXT_UP.project, 'And you write what shall be done first'] : [NEXT_UP.chat];
  return (
    <main className="map c-page cs-first" aria-label="First steps">
      <header>
        <h1>{step === 'project' ? 'Nobody works for you yet.' : 'Welcome.'}</h1>
        <p>Here you see what your Claude and Gemini chats do, who asked whom for what, and what waits for you.</p>
      </header>
      <div className="cs-steps">
        {step === 'project' && (
          <p className="cs-done">
            <Tick />
            {listed(ready.map((a) => a.name))} {ready.length === 1 ? 'is' : 'are'} ready
          </p>
        )}
        <div className="cs-now">
          <i aria-hidden="true">You</i>
          <section className="c-card">
            {step === 'install' && <Install model={model} run={run} />}
            {step === 'signin' && <SignIn model={model} run={run} onAccount={onAccount} onSettings={onSettings} />}
            {step === 'project' && (
              <>
                <h2 className="c-name">Where shall the first chat work?</h2>
                <p>A project is a folder with a git repository, and your chats work there. Adding it changes nothing in the folder.</p>
                <div className="cs-acts">
                  <Button kind="filled" onClick={onFolder}>
                    Choose the folder
                  </Button>
                  <Button onClick={onSettings}>Look at the accounts</Button>
                </div>
              </>
            )}
          </section>
        </div>
        {later.map((x) => (
          <p key={x} className="cs-later">
            {x}
          </p>
        ))}
        {step === 'project' && model.app.showOpenChats && <p className="cs-aside">Or start a chat in your terminal as you always do: it shows here by itself.</p>}
      </div>
      {children}
    </main>
  );
}

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const Tick = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M1.5 6.5 4.5 9.5 10.5 2.5" />
  </svg>
);

function LookAgain({ run, first }: { run: Run; first?: boolean }) {
  const [busy, setBusy] = useState(false);
  const look = async () => {
    setBusy(true);
    await run({ type: 'rescan_accounts' }, 'Accounts checked again').catch(() => {}); // run() says why
    setBusy(false);
  };
  return (
    <Button kind={first ? 'filled' : 'text'} disabled={busy} onClick={() => void look()}>
      {busy ? 'Looking…' : 'Look again'}
    </Button>
  );
}

function Vendor_({ vendor, name, children }: { vendor: Vendor; name: string; children: ReactNode }) {
  return (
    <div className="cs-vendor">
      <Who vendor={vendor}>{name}</Who>
      <p>{children}</p>
    </div>
  );
}

function Install({ model, run }: { model: Model; run: Run }) {
  return (
    <>
      <h2 className="c-name">Install Claude Code, or the Antigravity CLI for Gemini</h2>
      <p>Your chats run through them, on your own plan. None was found on this Mac. One of the two is enough.</p>
      <Vendor_ vendor="claude" name="Claude">
        Install Claude Code as its official “Set up Claude Code” page says. Then run <code>claude</code> in a terminal and type <code>/login</code>.
      </Vendor_>
      <Vendor_ vendor="gemini" name="Gemini">
        Install the Antigravity CLI from Google's official Antigravity page. Then run <code>agy</code> in a terminal and sign in.
      </Vendor_>
      <div className="cs-acts">{!model.offline && <LookAgain run={run} first />}</div>
    </>
  );
}

function SignIn({ model, run, onAccount, onSettings }: { model: Model; run: Run; onAccount(id: string): void; onSettings(): void }) {
  const signIn = (a: Account) => void run({ type: 'sign_in_account', accountId: a.id }).then(() => onAccount(a.id), () => {}); // run() says why
  const [first] = model.accounts.filter((a) => canSignIn(a, model.now));
  return (
    <>
      <h2 className="c-name">Sign in to an account</h2>
      <p>The chats run on your own plan. Your browser opens for it.</p>
      {model.accounts.map((a) => {
        const problem = problemOf(a);
        return (
          <div key={a.id} className="cs-vendor">
            <Who vendor={a.provider}>{a.name}</Who>
            {canSignIn(a, model.now) ? (
              <Button kind={a === first ? 'filled' : 'text'} aria-label={`Sign in to ${a.name}`} onClick={() => signIn(a)}>
                Sign in
              </Button>
            ) : a.auth ? (
              <Button onClick={() => onAccount(a.id)}>{a.auth.kind === 'signing_in' ? 'Signing in…' : 'Signing out…'}</Button>
            ) : null}
            {problem && !canSignIn(a, model.now) && (
              <p>
                {problem.what[0]!.toUpperCase() + problem.what.slice(1)}. {problem.fix}
              </p>
            )}
          </div>
        );
      })}
      <div className="cs-acts">
        <LookAgain run={run} />
        <Button onClick={onSettings}>Open Settings</Button>
      </div>
    </>
  );
}

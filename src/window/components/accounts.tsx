// Accounts in Settings: status (mail, plan, organisation, sign-in, limits, chats), sign in with optional CLI view,
// confirmed sign out, adding an account, removing one, and its name and look.
import '@xterm/xterm/css/xterm.css';
import { NEXT } from '../state/pages';
import { Terminal as Xterm } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_LOCAL_CONTEXT_WINDOW,
  DEFAULT_OLLAMA_CONCURRENT,
  DEFAULT_OLLAMA_URL,
  DEFAULT_SERVER_CONCURRENT,
  formatDiskSize,
  validateLocalBaseUrl,
} from '../../shared/local';
import { usedAccount, type Account, type Id, type LocalAccountConfig, type LocalProbeResult, type Provider, type RemovedAccount } from '../../shared/protocol';
import { claudeAccountSlug, codexAccountSlug, geminiAccountSlug, grokAccountSlug, localAccountSlug } from '../../shared/slug';
import { EXPIRY_WARN_MS, accountWords, canSignIn, problemOf, signInExpired } from '../accountWords';
import { forReader, screenKeys } from '../focus';
import { COLORS, COLOR_WORDS, Model, clock, isRunning, limitsText, resetTime, shortPath, until } from '../model';
import { handoverRulesForNewAccount, handoverRulesMissing, scopeLabel, withAccountInHandover } from '../rulesHelper';
import { THEMES } from '../state/look';
import { currentAuthUrl, onAuthScreen, onAuthUrl } from '../state/screens';
import type { Run } from './chat';
import { Choose } from './choose';
import { Own } from './icons';
import { Line } from './line';
import { AccountIcon, Actions, Button, Check, Dialog, Field, IconButton, Input, MessageBar, Segments, Select, Sign } from './parts';

const COLOR_NAMES = Object.keys(COLORS) as Account['look']['color'][];
const ICON_NAMES: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'diamond', 'circle', 'server'];

function accountFolder(a: Pick<Account, 'provider' | 'configDir'>): string {
  if (a.provider === 'local') return shortPath(a.configDir ?? '~/.claude-local');
  return shortPath(a.configDir ?? `~/.${a.provider}`);
}

function CopyCmd({ cmd }: { cmd: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      // clipboard unavailable
    }
  };
  return (
    <span className="cmd-copy">
      <code>{cmd}</code>
      <Button small type="button" onClick={() => void copy()}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </span>
  );
}

export type Add = '' | Provider;

// One line for each account: how it stands, and the way to what can be done with it.
export function AccountLines({ model, run, onGo }: { model: Model; run: Run; onGo(place: string): void }) {
  const [restoring, setRestoring] = useState<Id | null>(null);
  const removed = model.app.removedAccounts ?? [];

  const restore = async (r: RemovedAccount) => {
    setRestoring(r.id);
    try {
      await run({ type: 'restore_account', accountId: r.id }, `Added ${r.name} back`);
    } catch {
      // toast already shown by run()
    } finally {
      setRestoring(null);
    }
  };
  // The browser opens, and the page of the account shows how far it is.
  const signIn = (a: Account) => {
    void run({ type: 'sign_in_account', accountId: a.id }).then(
      () => onGo(`a:${a.id}`),
      () => {}, // run() says why
    );
  };

  return (
    <>
      {model.accounts.map((a) => {
        const { text, tone } = accountWords(model, a);
        const limits = a.provider !== 'local' && a.signedIn ? limitsText(a, model.limits(a.id), model.now).parts.map((x) => `${x.label} ${x.left}% left`).join(', ') : '';
        return (
          <div key={a.id} className="st-line st-acc">
            <AccountIcon account={a} />
            <b className="cut">{a.name}</b>
            <span className={tone ? `cut ${tone}` : 'cut'} title={[text, a.email, a.plan, limits].filter(Boolean).join(' · ')}>
              {tone && <Sign is={tone === 'needs' ? 'waiting' : 'crashed'} />}
              {text}
            </span>
            {canSignIn(a, model.now) && (
              <Button type="button" aria-label={`Sign in to ${a.name}`} disabled={model.offline} onClick={() => signIn(a)}>
                Sign in
              </Button>
            )}
            <Button type="button" aria-label={`Change ${a.name}`} data-goes={`a:${a.id}`} onClick={() => onGo(`a:${a.id}`)}>
              Change
            </Button>
          </div>
        );
      })}
      {removed.map((r) => (
        <div key={r.id} className="st-line st-acc gone">
          <AccountIcon account={r} />
          <b className="cut">{r.name}</b>
          <span className="cut" title={accountFolder(r)}>
            Removed from the app, its folder is still there
          </span>
          <Button type="button" aria-label={`Add ${r.name} back`} disabled={restoring === r.id || model.offline} onClick={() => void restore(r)}>
            {restoring === r.id ? 'Adding…' : 'Add back'}
          </Button>
        </div>
      ))}
    </>
  );
}

const ADDS: Record<Provider, string> = { claude: 'Add a Claude account', gemini: 'Add a Gemini account', local: 'Add a local model', grok: 'Add a Grok account', codex: 'Add a Codex account' };

export function AddAccountDialog({ what, model, run, onQueue, onAdded, onClose }: { what: Provider; model: Model; run: Run; onQueue?: (draft: { provider: Provider; name: string }) => void; onAdded?(id: Id): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = () => ref.current?.close();
  return (
    <Dialog ref={ref} title={ADDS[what]} onClose={onClose}>
      {what === 'local' ? (
        <AddLocalAccountForm model={model} run={run} onClose={close} />
      ) : (
        <AddAccountForm provider={what} model={model} run={run} onQueue={onQueue && ((d) => (onQueue(d), close()))} onAdded={onAdded} onClose={close} />
      )}
    </Dialog>
  );
}

// How an account stands, with Sign in, and the sign-in while it runs: on the page of the account and in Set up accounts.
export function AccountSignInRow({
  a,
  model,
  run,
  allowSignIn = true,
  showFolder = false,
  onSignOut,
}: {
  a: Account;
  model: Model;
  run: Run;
  allowSignIn?: boolean;
  showFolder?: boolean;
  onSignOut?(): void;
}) {
  const isLocal = a.provider === 'local';
  const [showCli, setShowCli] = useState(false);
  const [authUrl, setAuthUrl] = useState<string | null>(() => currentAuthUrl(a.id));
  const [copiedLink, setCopiedLink] = useState(false);
  const [busy, setBusy] = useState(false);

  const signingIn = a.auth?.kind === 'signing_in';
  const signingOut = a.auth?.kind === 'signing_out';
  useEffect(() => {
    if (!signingIn) {
      setShowCli(false);
      setCopiedLink(false);
    }
  }, [signingIn]);
  useEffect(() => {
    setAuthUrl(currentAuthUrl(a.id));
    return onAuthUrl(a.id, (url) => {
      setAuthUrl(url);
      if (!url) setCopiedLink(false);
    });
  }, [a.id]);

  const copyAuthLink = async () => {
    if (!authUrl) return;
    try {
      await navigator.clipboard.writeText(authUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2_000);
    } catch {
      // clipboard unavailable; user can still open Show CLI
    }
  };

  const dupRank = (x: Account) => (x.configDir === null ? 0 : 1) * 1_000_000 + model.accounts.indexOf(x);
  const sameEmail =
    a.provider === 'gemini' && a.signedIn && a.email
      ? model.accounts
          .filter(
            (other) =>
              other.id !== a.id &&
              other.provider === 'gemini' &&
              other.signedIn &&
              other.email?.toLowerCase() === a.email!.toLowerCase() &&
              dupRank(other) < dupRank(a),
          )
          .map((other) => other.name)
      : [];

  const problem = problemOf(a);
  const checking = isLocal ? a.installed === null && !a.localStatus : a.installed === null && a.signedIn === null;
  const expired = signInExpired(a, model.now);
  const limits = !isLocal && a.installed !== false && a.signedIn !== false ? limitsText(a, model.limits(a.id), model.now) : null;
  const cli = a.provider === 'gemini' ? 'agy' : a.provider === 'grok' ? 'grok' : a.provider === 'codex' ? 'codex' : 'claude';
  const shortProblem = problem
    ? (() => {
        const s = problem.what.startsWith(`${a.name} is `) ? problem.what.slice(a.name.length + 4) : problem.what;
        return s[0]!.toUpperCase() + s.slice(1);
      })()
    : null;
  const statusLine = checking
    ? `Checking ${isLocal ? a.name : cli}…`
    : shortProblem
      ? shortProblem
      : expired
        ? 'Sign-in expired'
        : null;
  const localMeta = isLocal
    ? [
        a.local?.baseUrl,
        a.localStatus?.activeTurns ? `${a.localStatus.activeTurns}/${a.local?.maxConcurrent ?? 1} active` : 'ready',
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const fullLimits = limits
    ? limits.parts.length
      ? limits.parts.map((x) => `${x.label} ${x.left}% left${x.resetsAt ? ` (resets ${resetTime(x.resetsAt, model.now)})` : ''}`).join(' · ')
      : limits.none
    : null;

  const startSignIn = async () => {
    setBusy(true);
    try {
      await run({ type: 'sign_in_account', accountId: a.id });
    } catch {
      // toast already shown by run()
    } finally {
      setBusy(false);
    }
  };

  const cancelSignIn = async () => {
    setBusy(true);
    try {
      await run({ type: 'cancel_account_auth', accountId: a.id });
    } catch {
      // toast already shown by run()
    } finally {
      setBusy(false);
    }
  };

  const needsSignIn = canSignIn(a, model.now);
  const folderDisplay = model.app.setup?.accounts[a.id]?.folder ?? accountFolder(a);
  const folderTitle = a.configDir ?? folderDisplay;
  const mainContent = (
    <span className="acct-main">
      <span className="acct-top">
        <Own account={a} full />
        {a.plan && a.plan.toLowerCase() !== a.name.toLowerCase() && <span className="acct-plan">{a.plan}</span>}
        {showFolder && (
          <code className="acct-folder" title={folderTitle}>
            {folderDisplay}
          </code>
        )}
      </span>
      {statusLine ? (
        <span className={'acct-meta' + (problem || expired ? ' bad' : '')} title={problem ? `${problem.what}. ${problem.fix}` : statusLine}>
          <span className="acct-status">{statusLine}</span>
        </span>
      ) : isLocal ? (
        <span className="acct-meta" title={localMeta ?? a.name}>
          <span className="acct-mail">{localMeta}</span>
        </span>
      ) : (
        <span className="acct-meta" title={[a.email, a.plan, fullLimits].filter(Boolean).join(' · ') || 'Signed in'}>
          {a.email && <span className="acct-mail">{a.email}</span>}
          {limits ? (
            <span className="acct-lim">
              {limits.parts.length
                ? limits.parts.map((x, i) => (
                    <span key={x.label}>
                      {i > 0 && ' · '}
                      <span className={x.left === 0 ? 'out' : x.left <= 20 ? 'low' : ''}>
                        {x.label === 'week' ? 'wk' : x.label} {x.left}%
                      </span>
                    </span>
                  ))
                : limits.none}
            </span>
          ) : (
            !a.email && <span className="acct-status">Signed in</span>
          )}
        </span>
      )}
    </span>
  );

  return (
    <>
      <div className="acct-row">
        {mainContent}
        {allowSignIn &&
          (signingIn ? (
            <Button small type="button" disabled={busy} onClick={() => void cancelSignIn()}>
              Cancel
            </Button>
          ) : signingOut ? (
            <span className="note">Signing out…</span>
          ) : (
            <>
              {needsSignIn && (
                <Button small kind="filled" type="button" disabled={busy || model.offline} onClick={() => void startSignIn()}>
                  Sign in
                </Button>
              )}
              {/* also when its sign-in ran out: the CLI still holds it */}
              {onSignOut && !isLocal && a.installed !== false && a.signedIn === true && (
                <Button small={needsSignIn} type="button" disabled={model.offline} onClick={onSignOut}>
                  Sign out
                </Button>
              )}
            </>
          ))}
      </div>
      {allowSignIn && signingIn && (
        <div className="auth-box" role="status">
          <p>
            {a.provider === 'gemini'
              ? `Waiting for sign-in in your browser for ${a.name}. To use another Google account, open this link and choose it there.`
              : `Waiting for sign-in in your browser for ${a.name}. Finish there, or open the CLI view if nothing opened.`}
          </p>
          <Actions>
            {(a.provider === 'gemini' || authUrl) && (
              <Button small kind="filled" type="button" disabled={!authUrl} onClick={() => void copyAuthLink()}>
                {copiedLink ? 'Copied' : 'Copy sign-in link'}
              </Button>
            )}
            <Button small type="button" data-out="" onClick={() => setShowCli((s) => !s)}>
              {showCli ? 'Hide CLI' : 'Show CLI'}
            </Button>
            <Button small type="button" disabled={busy} onClick={() => void cancelSignIn()}>
              Cancel
            </Button>
          </Actions>
          {showCli && <AuthScreen accountId={a.id} run={run} />}
          {showCli && <p className="note">All keys go to the CLI. ⌘T leads out of it.</p>}
        </div>
      )}
      {sameEmail.length > 0 && !signingIn && !signingOut && (
        <MessageBar
          tone="needs"
          actions={
            allowSignIn && (
              <Button small type="button" disabled={busy || model.offline} onClick={() => void startSignIn()}>
                Sign in with another account
              </Button>
            )
          }
        >
          Same {a.provider === 'gemini' ? 'Google ' : ''}account as {sameEmail.join(', ')} ({a.email}). Both share one limit.
        </MessageBar>
      )}
    </>
  );
}

// The name, the look and, for a local model, how it runs: nothing counts before it is saved.
export type AccountDraft = ReturnType<typeof useAccountDraft>;
export function useAccountDraft(a: Account | undefined, run: Run) {
  const saved = {
    name: a?.name ?? '',
    look: a?.look ?? { color: 'gray' as const, icon: 'circle' as const },
    url: a?.local?.baseUrl ?? DEFAULT_OLLAMA_URL,
    model: a?.local?.defaultModel ?? '',
    context: String(a?.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW),
    turns: String(a?.local?.maxConcurrent ?? DEFAULT_OLLAMA_CONCURRENT),
  };
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState('');
  const [urlError, setUrlError] = useState('');
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    setDraft(saved);
    setError('');
    setUrlError('');
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const d = draft;
  const localChanged =
    !!a?.local &&
    (d.url.trim() !== a.local.baseUrl || d.model.trim() !== a.local.defaultModel || Number(d.context) !== a.local.contextWindow || Number(d.turns) !== a.local.maxConcurrent);
  return {
    d,
    error,
    urlError,
    set: (patch: Partial<typeof draft>) => setDraft({ ...d, ...patch }),
    dirty: !!a && (d.name.trim() !== a.name || d.look.color !== a.look.color || d.look.icon !== a.look.icon || localChanged),
    reset() {
      setDraft(saved);
      setError('');
      setUrlError('');
    },
    async save(): Promise<boolean> {
      setError('');
      setUrlError('');
      if (!a) return false;
      const name = d.name.trim();
      if (!name) {
        setError('The account needs a name.');
        return false;
      }
      let nextLocal: LocalAccountConfig | undefined;
      if (a.provider === 'local' && a.local) {
        const checked = validateLocalBaseUrl(d.url);
        if (!checked.ok) {
          setUrlError(checked.error);
          return false;
        }
        nextLocal = {
          kind: a.local.kind,
          baseUrl: checked.baseUrl,
          defaultModel: d.model.trim(),
          contextWindow: Math.max(2_048, Math.round(Number(d.context) || DEFAULT_LOCAL_CONTEXT_WINDOW)),
          maxConcurrent: Math.max(1, Math.min(64, Math.round(Number(d.turns) || 1))),
          auth: { mode: 'none' },
        };
      }
      try {
        await run({ type: 'rename_account', accountId: a.id, name, look: d.look, ...(nextLocal ? { local: nextLocal } : {}) }, `Saved ${name}`);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// On the new pages the maker's sign and colour stand for it.
const EARLIER = NEXT ? ', in the earlier look' : '';
export function AccountLook({ draft: { d, set, error } }: { draft: AccountDraft }) {
  return (
    <>
      <Line setting="name" words="Its name" error={error}>
        <Input required maxLength={40} aria-label="Name" value={d.name} onChange={(e) => set({ name: e.target.value })} />
      </Line>
      <Line setting="look" words={`Its colour${EARLIER}`}>
        <Choose
          menu="Colour"
          value={d.look.color}
          options={COLOR_NAMES.map((c) => ({ value: c, label: COLOR_WORDS[c], lead: <span className="st-dot" style={{ background: COLORS[c] }} /> }))}
          onChoose={(color) => set({ look: { ...d.look, color } })}
        />
      </Line>
      <Line words={`Its sign${EARLIER}`}>
        <div className="icons" role="group" aria-label="Sign" style={{ '--c': COLORS[d.look.color] } as React.CSSProperties}>
          {ICON_NAMES.map((i) => (
            <IconButton key={i} type="button" icon={i} label={i} aria-pressed={d.look.icon === i} onClick={() => set({ look: { ...d.look, icon: i } })} />
          ))}
        </div>
      </Line>
    </>
  );
}

export function LocalModel({ a, draft: { d, set, urlError } }: { a: Account; draft: AccountDraft }) {
  return (
    <>
      <Line setting="baseUrl" words="It runs at" about="Your chat text and files go to this address. Outside this Mac and your own network it has to be https." error={urlError}>
        <Input aria-label="Address" value={d.url} onChange={(e) => set({ url: e.target.value })} />
      </Line>
      <Line setting="defaultModel" words="A new chat uses">
        {a.models.length > 0 ? (
          <Choose menu="Model" value={d.model} options={[{ value: '', label: 'the first model of the list' }, ...a.models.map((m) => ({ value: m.id, label: m.label }))]} onChoose={(model) => set({ model })} />
        ) : (
          <Input aria-label="Model" placeholder="e.g. qwen3.5:4b" value={d.model} onChange={(e) => set({ model: e.target.value })} />
        )}
      </Line>
      <Line setting="contextWindow" words="How many tokens a chat can hold">
        <Input className="short" aria-label="Context window" type="number" min={2048} max={2000000} step={1024} value={d.context} onChange={(e) => set({ context: e.target.value })} />
      </Line>
      <Line setting="maxConcurrent" words="How many chats work at a time" about="The others wait for their turn.">
        <Input className="short" aria-label="Turns at a time" type="number" min={1} max={64} value={d.turns} onChange={(e) => set({ turns: e.target.value })} />
      </Line>
    </>
  );
}

// Below an account's sign-in: what the user should look at.
export function AccountNotes({ a, model, run }: { a: Account; model: Model; run: Run }) {
  const [busy, setBusy] = useState(false);
  const sharing = model.app.setup?.accounts[a.id];
  const missing = a.provider === 'local' || sharing?.separate ? [] : handoverRulesMissing(model, a);
  const takeOver = async () => {
    if (!missing.length) return;
    setBusy(true);
    try {
      for (let i = 0; i < missing.length; i++) {
        const last = i === missing.length - 1;
        await run(
          { type: 'set_rules', rules: withAccountInHandover(missing[i]!, a.id) },
          last ? `${a.name} can now take over when a limit is used up` : false,
        );
      }
    } catch {
      // toast already shown by run()
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {a.securityWarning && <MessageBar tone="needs">{a.securityWarning}</MessageBar>}
      {sharing?.warning && <MessageBar tone="needs">{sharing.warning}</MessageBar>}
      {missing.length > 0 && (
        <MessageBar
          actions={
            <Button small type="button" disabled={busy || model.offline} onClick={() => void takeOver()}>
              {busy ? 'Adding…' : 'Let it take over'}
            </Button>
          }
        >
          <span title={`Not chosen under “When an account is used up” (${missing.map((r) => scopeLabel(model, r.scope)).join(', ')})`}>When another account is used up, chats do not go on here.</span>
        </MessageBar>
      )}
    </>
  );
}

// What the engine found out about an account's CLI: sign-in, email, plan, organisation, expiry, duplicate email,
// limits left, chats, version, models, and folder.
export function AccountStatus({ a, model }: { a: Account; model: Model }) {
  if (a.provider === 'local') {
    const problem = problemOf(a);
    const liveChats = model.chats.filter((c) => model.live(c) && c.accountId === a.id);
    const running = liveChats.filter(isRunning).length;
    const st = a.localStatus;
    const loaded = st?.loadedModels ?? [];
    const max = a.local?.maxConcurrent ?? 1;
    const isOllama = a.local?.kind === 'ollama';
    const offline = st != null && !st.reachable;
    const emptyOllama = isOllama && st?.reachable && a.models.length === 0;
    return (
      <div className="note acst">
        {!st && a.installed === null ? (
          <p>Checking {a.name}…</p>
        ) : problem ? (
          <p className="err" role="status">
            <b>{problem.what[0]!.toUpperCase() + problem.what.slice(1)}.</b> {problem.fix}
          </p>
        ) : (
          <p>
            Ready · {a.local?.kind === 'ollama' ? 'Ollama' : 'Server'} at <code>{a.local?.baseUrl}</code>
          </p>
        )}
        {isOllama && offline && (
          <p>
            Start Ollama yourself: <CopyCmd cmd="ollama serve" />
          </p>
        )}
        {emptyOllama && (
          <p>
            Install a model yourself: <CopyCmd cmd="ollama pull qwen3.5:4b" />
          </p>
        )}
        {loaded.length > 0 && (
          <p>
            Loaded now: {loaded.map((m) => `${m.name}${m.contextLength ? ` (${Math.round(m.contextLength / 1000)}k context)` : ''}`).join(', ')}
          </p>
        )}
        <p>
          Context: {Math.round((a.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW) / 1000)}k · Max {max} turn{max === 1 ? '' : 's'} at a time
          {st?.activeTurns ? ` (${st.activeTurns}/${max} active${st.queuedTurns ? `, ${st.queuedTurns} waiting` : ''})` : ''}
        </p>
        <p>
          Chats: {liveChats.length === 0 ? 'none' : `${liveChats.length} open${running ? ` (${running} running)` : ''}`}
        </p>
        {a.installed && (
          <p>
            claude {a.cliVersion ?? 'version unknown'}
            {a.cliVersion && (a.testedVersion ? ', tested with this app' : ', not tested with this app: it may still work')}
          </p>
        )}
        <p>
          {a.models.length} {a.models.length === 1 ? 'model' : 'models'}
          {a.models.length
            ? `: ${a.models
                .map((m) => {
                  const sz = formatDiskSize(m.sizeBytes);
                  return sz ? `${m.label} (${sz})` : m.label;
                })
                .join(', ')}`
            : ''}
        </p>
        <p>
          Isolated folder (no sign-in): <code>{accountFolder(a)}</code>
        </p>
      </div>
    );
  }
  const cli = a.provider === 'gemini' ? 'agy' : a.provider;
  const problem = problemOf(a);
  const folder =
    a.provider !== 'gemini'
      ? accountFolder(a)
      : a.configDir
        ? `${shortPath(a.configDir)} (agy HOME)`
        : '~/.gemini';
  const checking = a.installed === null && a.signedIn === null;

  const expiresMs = a.signedIn && a.loginExpiresAt ? Date.parse(a.loginExpiresAt) - model.now : null;
  const expired = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs <= 0;
  const expiringSoon = expiresMs !== null && Number.isFinite(expiresMs) && expiresMs > 0 && expiresMs <= EXPIRY_WARN_MS;

  const dupRank = (x: Account) => (x.configDir === null ? 0 : 1) * 1_000_000 + model.accounts.indexOf(x);
  const sameEmail =
    a.signedIn && a.email
      ? model.accounts
          .filter(
            (other) =>
              other.id !== a.id &&
              other.provider === a.provider &&
              other.signedIn &&
              other.email?.toLowerCase() === a.email!.toLowerCase() &&
              dupRank(other) < dupRank(a),
          )
          .map((other) => other.name)
      : [];

  const limits = a.installed !== false && a.signedIn !== false ? limitsText(a, model.limits(a.id), model.now) : null;
  const liveChats = model.chats.filter((c) => model.live(c) && usedAccount(c) === a.id);
  const running = liveChats.filter(isRunning).length;

  const identity = [a.email, a.plan, a.orgName].filter(Boolean);

  return (
    <div className="note acst">
      {checking ? (
        <p>Checking {cli}…</p>
      ) : a.auth ? null : problem ? (
        <p className="err" role="status">
          <b>{problem.what[0]!.toUpperCase() + problem.what.slice(1)}.</b> {problem.fix}
        </p>
      ) : a.signedIn === null ? (
        <p role="status">
          <b>Could not check whether {cli} is signed in</b> (it failed or did not answer). Chats can still start; press
          Rescan to check again.
        </p>
      ) : (
        <p>
          Signed in{identity.length ? `: ${identity.join(' · ')}` : ''}
        </p>
      )}
      {expired && (
        <p className="err" role="status">
          Sign-in expired. Press Sign in to refresh.
        </p>
      )}
      {expiringSoon && a.loginExpiresAt && (
        <p className="warn" role="status">
          Sign-in expires in {until(a.loginExpiresAt, model.now)}.
        </p>
      )}
      {sameEmail.length > 0 && (
        <p className="warn" role="status">
          Signed in with the same email as {sameEmail.join(', ')}.
        </p>
      )}
      {limits && (
        <p>
          Limits:{' '}
          {limits.parts.length
            ? limits.parts.map((x, i) => (
                <span key={x.label}>
                  {i > 0 && ' · '}
                  <span title={x.resetsAt ? `Resets ${resetTime(x.resetsAt, model.now)} (in ${until(x.resetsAt, model.now)})` : undefined}>
                    {x.label} {x.left}% left
                  </span>
                </span>
              ))
            : limits.none}
          {limits.asOf ? ` (as of ${clock(limits.asOf)})` : ''}
        </p>
      )}
      <p>
        Chats: {liveChats.length === 0 ? 'none' : `${liveChats.length} open${running ? ` (${running} running)` : ''}`}
      </p>
      {a.installed && (
        <p>
          {cli} {a.cliVersion ?? 'version unknown'}
          {a.cliVersion && (a.testedVersion ? ', tested with this app' : ', not tested with this app: it may still work')}
        </p>
      )}
      {a.installed && (
        <p>
          {a.models.length} {a.models.length === 1 ? 'model' : 'models'}
          {a.models.length ? `: ${a.models.map((m) => m.label).join(', ')}` : ''}
        </p>
      )}
      <p>
        Folder: <code>{folder}</code>
      </p>
    </div>
  );
}

// Embedded xterm for an active sign-in CLI (Show CLI). Keystrokes go directly to the CLI's PTY.
function AuthScreen({ accountId, run }: { accountId: Id; run: Run }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current!;
    const term = new Xterm({
      fontFamily: getComputedStyle(el).getPropertyValue('--mono'),
      fontSize: 12,
      scrollback: 1_000,
      theme: THEMES.dark,
      macOptionClickForcesSelection: true,
      linkHandler: { activate: () => {} },
    });
    const send = (body: Parameters<Run>[0]) => void run(body, false).catch(() => {});
    let size = { cols: 0, rows: 0 };
    let replaying = 0;
    const fit = () => {
      const cell = el.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!cell?.width || !cell.height || el.clientWidth < 40 || el.clientHeight < 40) return;
      const cols = Math.max(20, Math.floor((el.clientWidth - 16) / (cell.width / term.cols)));
      const rows = Math.max(5, Math.floor((el.clientHeight - 12) / (cell.height / term.rows)));
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      if (cols === size.cols && rows === size.rows) return;
      size = { cols, rows };
      send({ type: 'resize_auth_screen', accountId, cols, rows });
    };
    term.open(el);
    const off = onAuthScreen(accountId, (drawn) => {
      if (!drawn) return send({ type: 'open_auth_screen', accountId });
      if (!drawn.start) return term.write(drawn.data);
      size = drawn.start;
      replaying++;
      term.reset();
      term.resize(size.cols, size.rows);
      term.write(drawn.data, () => {
        replaying--;
        fit();
      });
    });
    term.onData((data) => replaying || send({ type: 'type_auth_screen', accountId, data }));
    term.onBinary((data) => replaying || send({ type: 'type_auth_screen', accountId, data }));
    const offKeys = screenKeys(el);
    const offReader = forReader(term);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => !replaying && fit(), 60);
    });
    seen.observe(el);
    send({ type: 'open_auth_screen', accountId });
    term.focus();
    return () => {
      off();
      clearTimeout(timer);
      seen.disconnect();
      offKeys();
      offReader();
      term.dispose();
      send({ type: 'close_auth_screen', accountId });
    };
  }, [accountId, run]);
  return <div className="auth-term" style={{ background: THEMES.dark.background }} ref={box} />;
}

export function AddLocalAccountForm({ model, run, onClose }: { model: Model; run: Run; onClose(): void }) {
  const [kind, setKind] = useState<'ollama' | 'server'>('ollama');
  const [name, setName] = useState('Ollama');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_OLLAMA_URL);
  const [defaultModel, setDefaultModel] = useState('');
  const [contextWindow, setContextWindow] = useState(String(DEFAULT_LOCAL_CONTEXT_WINDOW));
  const [maxConcurrent, setMaxConcurrent] = useState(String(DEFAULT_OLLAMA_CONCURRENT));
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<LocalProbeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const checked = validateLocalBaseUrl(baseUrl);
  const trimmed = name.trim();
  const folder = trimmed ? `~/.claude-local-${localAccountSlug(trimmed)}` : '~/.claude-local-<name>';

  const runProbe = async (targetKind: 'ollama' | 'server', targetUrl: string) => {
    const valid = validateLocalBaseUrl(targetUrl);
    if (!valid.ok) {
      setProbe({ reachable: false, models: [], loadedModels: [], error: valid.error });
      return;
    }
    setProbing(true);
    setError('');
    try {
      const res = (await run({ type: 'probe_local_url', kind: targetKind, baseUrl: valid.baseUrl }, false)) as LocalProbeResult;
      setProbe(res);
      if (res.reachable && res.models.length > 0) {
        setDefaultModel((cur) => (cur && res.models.some((m) => m.id === cur) ? cur : res.models[0]!.id));
        const liveCtx = res.loadedModels.find((m) => m.contextLength)?.contextLength;
        if (liveCtx) setContextWindow(String(liveCtx));
      }
    } catch (err) {
      setProbe({ reachable: false, models: [], loadedModels: [], error: err instanceof Error ? err.message : String(err) });
    } finally {
      setProbing(false);
    }
  };

  useEffect(() => {
    void runProbe('ollama', DEFAULT_OLLAMA_URL);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchKind = (next: 'ollama' | 'server') => {
    setKind(next);
    setProbe(null);
    setError('');
    if (next === 'ollama') {
      if (!name.trim() || name === 'Local Server') setName('Ollama');
      setBaseUrl(DEFAULT_OLLAMA_URL);
      setMaxConcurrent(String(DEFAULT_OLLAMA_CONCURRENT));
      void runProbe('ollama', DEFAULT_OLLAMA_URL);
    } else {
      if (!name.trim() || name === 'Ollama') setName('Local Server');
      setBaseUrl('');
      setDefaultModel('');
      setMaxConcurrent(String(DEFAULT_SERVER_CONCURRENT));
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const local: LocalAccountConfig = {
        kind,
        baseUrl: checked.baseUrl,
        defaultModel: defaultModel.trim() || probe?.models[0]?.id || '',
        contextWindow: Math.max(2_048, Math.round(Number(contextWindow) || DEFAULT_LOCAL_CONTEXT_WINDOW)),
        maxConcurrent: Math.max(1, Math.min(64, Math.round(Number(maxConcurrent) || (kind === 'ollama' ? DEFAULT_OLLAMA_CONCURRENT : DEFAULT_SERVER_CONCURRENT)))),
        auth: { mode: 'none' },
      };
      await run(
        { type: 'add_account', provider: 'local', name: trimmed, shareSettings: false, signIn: false, local },
        `Added ${trimmed}`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const models = probe?.models ?? [];
  const ollamaOffline = kind === 'ollama' && !probing && probe != null && !probe.reachable;
  const ollamaEmpty = kind === 'ollama' && !probing && probe?.reachable && models.length === 0;

  return (
    <form className="form" onSubmit={(e) => void submit(e)}>
      <div className="w">
        <Segments
          label="Local model source"
          value={kind}
          onChoose={switchKind}
          options={[
            { value: 'ollama', label: 'Ollama on this Mac' },
            { value: 'server', label: 'Server address' },
          ]}
        />
      </div>
      <Field className="w">
        Name
        <Input required maxLength={40} placeholder={kind === 'ollama' ? 'Ollama' : 'e.g. Company GPU'} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field className="w">
        Address
        <div className="with-button">
          <Input
            required
            placeholder={kind === 'ollama' ? DEFAULT_OLLAMA_URL : 'https://llm.company.internal'}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
          <Button type="button" disabled={probing || !baseUrl.trim() || model.offline} onClick={() => void runProbe(kind, baseUrl)}>
            {probing ? 'Checking…' : kind === 'ollama' ? 'Check' : 'Test connection'}
          </Button>
        </div>
      </Field>
      {baseUrl.trim() && !checked.ok && (
        <p className="err w" role="alert">
          {checked.error}
        </p>
      )}
      {checked.ok && !checked.isThisMac && (
        <p className="warn w" role="status">
          This address is not on this Mac: your chat text and files will be sent to {checked.baseUrl}.
        </p>
      )}
      {probing && (
        <p className="note w" role="status">
          Checking {checked.ok ? checked.baseUrl : baseUrl}…
        </p>
      )}
      {ollamaOffline && (
        <div className="note w" role="status">
          <p className="err">
            Ollama is not running at {checked.ok ? checked.baseUrl : baseUrl}.
          </p>
          <p>
            Start it yourself: <CopyCmd cmd="ollama serve" />
          </p>
        </div>
      )}
      {ollamaEmpty && (
        <div className="note w" role="status">
          <p>Ollama is running, with no models installed yet.</p>
          <p>
            Download one yourself: <CopyCmd cmd="ollama pull qwen3.5:4b" />
          </p>
        </div>
      )}
      {kind === 'server' && !probing && probe && !probe.reachable && (
        <p className="err w" role="status">
          Could not reach {checked.ok ? checked.baseUrl : baseUrl} ({probe.error ?? 'offline'}).
        </p>
      )}
      <Field className="w">
        Default model
        {models.length > 0 ? (
          <Select value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)}>
            {models.map((m) => {
              const sz = formatDiskSize(m.sizeBytes);
              return (
                <option key={m.id} value={m.id}>
                  {sz ? `${m.label} (${sz})` : m.label}
                </option>
              );
            })}
          </Select>
        ) : (
          <Input placeholder={kind === 'ollama' ? 'e.g. qwen3.5:4b' : 'Model ID from server'} value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} />
        )}
      </Field>
      <Field>
        Context window
        <Input type="number" min={2048} max={2000000} step={1024} value={contextWindow} onChange={(e) => setContextWindow(e.target.value)} />
      </Field>
      <Field>
        Turns at a time
        <Input type="number" min={1} max={64} value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} />
      </Field>
      <p className="note w">
        Runs through Claude Code in its own folder without sign-in (<code>{folder}</code>). No API keys are carried or stored, and Orchestrator never starts Ollama or downloads models.
      </p>
      {error && (
        <p className="err w" role="alert">
          {error}
        </p>
      )}
      <Actions end className="w">
        <Button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button kind="filled" disabled={busy || !trimmed || !checked.ok}>
          {busy ? 'Adding…' : 'Add local model'}
        </Button>
      </Actions>
    </form>
  );
}

export function AddAccountForm({
  provider,
  model,
  run,
  onQueue,
  onAdded,
  onClose,
}: {
  provider: Provider;
  model: Model;
  run: Run;
  onQueue?: (draft: { provider: Provider; name: string }) => void;
  onAdded?(id: Id): void;
  onClose(): void;
}) {
  const [name, setName] = useState('');
  const [shareRules, setShareRules] = useState(true);
  const [shareTools, setShareTools] = useState(true);
  const [shareSessions, setShareSessions] = useState(false);
  const [signIn, setSignIn] = useState(true);
  const [takeOver, setTakeOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);

  const isGemini = provider === 'gemini';
  const own = provider === 'grok' ? 'Grok' : provider === 'codex' ? 'Codex' : null; // of these an account shares nothing
  const trimmed = name.trim();
  const folder = isGemini
    ? trimmed
      ? `~/.gemini-${geminiAccountSlug(trimmed)}`
      : '~/.gemini-<name>'
    : own
      ? trimmed.toLowerCase() === provider
        ? `~/.${provider}`
        : `~/.${provider}-${trimmed ? (own === 'Grok' ? grokAccountSlug(trimmed) : codexAccountSlug(trimmed)) : '<name>'}`
      : trimmed
        ? `~/.claude-${claudeAccountSlug(trimmed)}`
        : '~/.claude-<name>';
  const handoverRules = handoverRulesForNewAccount(model, provider);
  // The engine takes the folder of a removed Claude account back without changing anything in it.
  const usedAgain = provider === 'claude' && !onQueue && !!trimmed && (model.app.removedAccounts ?? []).some((r) => r.provider === 'claude' && r.configDir && shortPath(r.configDir) === folder);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    if (onQueue) {
      onQueue({ provider, name: trimmed });
      return;
    }
    setBusy(true);
    setError('');
    try {
      const sharing = { settings: shareRules, tools: shareTools, sessions: provider === 'claude' && shareSessions };
      const created = (await run(
        { type: 'add_account', provider, name: trimmed, shareSettings: shareRules || shareTools, sharing, signIn },
        `Added ${trimmed}`,
      )) as Account | null;
      if (takeOver && created?.id) {
        for (const r of handoverRules) {
          await run({ type: 'set_rules', rules: withAccountInHandover(r, created.id) }, false);
        }
      }
      onClose();
      if (created?.id) onAdded?.(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form" onSubmit={(e) => void submit(e)}>
      <Field className="w">
        What do you call it?
        <Input
          required
          autoFocus
          maxLength={40}
          placeholder={isGemini ? 'e.g. Gemini Personal' : own ? own : 'e.g. Claude Personal'}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <p className="note w">
        {usedAgain ? 'It gets the folder of the account you removed, ' : 'It gets a folder of its own, '}
        <code>{folder}</code>
        {own
          ? `${trimmed.toLowerCase() === provider ? `, the one that ${own} uses in your terminal` : ', and shares nothing with other accounts'}.${signIn ? ' Then your browser opens to sign in.' : ''} ${own} works only in the projects that you opened for it.`
          : usedAgain
            ? `, as it is: what it shares stays as it was, whatever is ticked here. You can change that afterwards.${signIn ? ' If it is signed out, your browser opens to sign in.' : ''}`
            : onQueue
              ? ', once you apply the changes at the end.'
              : `, which uses ${shareRules && shareTools ? 'the settings, rules, skills and tools' : shareRules ? 'the settings and rules' : shareTools ? 'the skills, plugins and tools' : 'nothing'} of ${isGemini ? '~/.gemini' : '~/.claude'}.${signIn ? ' Then your browser opens to sign in.' : ''}`}
      </p>
      {!onQueue && more && (
        <>
          <Check className="w" checked={shareRules} onChange={(e) => setShareRules(e.target.checked)}>
            Settings and rules
            <small>{isGemini ? 'Syncs allow rules and AGENTS.md, links rules folders.' : 'Links settings.json, hooks and CLAUDE.md.'}</small>
          </Check>
          <Check className="w" checked={shareTools} onChange={(e) => setShareTools(e.target.checked)}>
            Skills, plugins and tools
            <small>{isGemini ? 'Writes mcp_config.json, links plugins, skills and workflows.' : 'Links skills, agents and plugins. MCP servers stay separate.'}</small>
          </Check>
          {!isGemini && (
            <Check className="w" checked={shareSessions} onChange={(e) => setShareSessions(e.target.checked)}>
              Terminal Claude sessions seeing each other
              <small>Links sessions to ~/.claude/sessions.</small>
            </Check>
          )}
          <Check className="w" checked={signIn} onChange={(e) => setSignIn(e.target.checked)}>
            Sign in right away
          </Check>
          {handoverRules.length > 0 && (
            <Check className="w" checked={takeOver} onChange={(e) => setTakeOver(e.target.checked)}>
              Chats may go on here when another account is used up
              <small>Where that is on: {handoverRules.map((r) => scopeLabel(model, r.scope)).join(', ')}.</small>
            </Check>
          )}
          <p className="note w">
            {isGemini
              ? 'Safety blocks, sandbox switches and hooks from ~/.gemini always stay on; sign-in, trust and chats stay separate.'
              : 'Existing files are never overwritten. Existing Claude folders are used without changing anything inside.'}
          </p>
        </>
      )}
      {error && (
        <p className="err w" role="alert">
          {error}
        </p>
      )}
      <Actions end className="w">
        {!onQueue && !own && (
          <Button type="button" className="at-start" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Fewer choices' : 'More choices'}
          </Button>
        )}
        <Button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button kind="filled" disabled={busy || !trimmed}>
          {busy ? 'Adding…' : 'Add account'}
        </Button>
      </Actions>
    </form>
  );
}

export function SignOutDialog({ a, model, run, onClose }: { a: Account; model: Model; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cli = a.provider === 'claude' ? 'claude auth' : a.provider === 'grok' ? 'grok' : a.provider === 'codex' ? 'codex' : 'agy';
  const folder = accountFolder(a);
  const stopping = model.chats.filter((c) => c.accountId === a.id && (isRunning(c) || !!c.runs));
  const sharedGemini =
    a.provider === 'gemini' && a.email
      ? model.accounts
          .filter((o) => o.id !== a.id && o.provider === 'gemini' && o.signedIn && o.email?.toLowerCase() === a.email!.toLowerCase())
          .map((o) => o.name)
      : [];

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await run({ type: 'sign_out_account', accountId: a.id, stopRunning: stopping.length > 0 });
      ref.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog ref={ref} className="sure" title={`Sign out of ${a.name}?`} onClose={onClose}>
      <div>
        <p>
          This runs <code>{cli} logout</code> for <code>{folder}</code> and signs out the CLI in every terminal on this Mac, not only in Orchestrator. Its folder, its settings and its chats stay.
        </p>
        {sharedGemini.length > 0 && (
          <p className="err" role="status">
            {sharedGemini.join(', ')} {sharedGemini.length === 1 ? 'is' : 'are'} signed in with the same Google account ({a.email}): signing out here may sign{' '}
            {sharedGemini.length === 1 ? 'it' : 'them'} out too.
          </p>
        )}
        {stopping.length > 0 && <p>These running chats will be stopped first: {stopping.map((c) => c.name).join(', ')}.</p>}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      <Actions end>
        <Button type="button" disabled={busy} onClick={() => ref.current?.close()}>
          Cancel
        </Button>
        <Button kind="filled" type="button" disabled={busy} onClick={() => void confirm()}>
          {busy ? 'Signing out…' : stopping.length > 0 ? 'Stop chats and sign out' : 'Sign out'}
        </Button>
      </Actions>
    </Dialog>
  );
}

export function RemoveAccountDialog({ a, model, run, onClose }: { a: Account; model: Model; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const folder = accountFolder(a);
  const live = model.chats.filter((c) => model.live(c) && c.accountId === a.id);

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await run({ type: 'remove_account', accountId: a.id }, `Removed ${a.name} from Orchestrator`);
      ref.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog ref={ref} className="sure" title={`Remove ${a.name}?`} onClose={onClose}>
      <div>
        {live.length > 0 ? (
          <p>
            Stop and remove its {live.length} {live.length === 1 ? 'chat' : 'chats'} first, or sign out instead.
          </p>
        ) : (
          <p>
            It leaves Orchestrator, and Settings can add it back. Its folder (<code>{folder}</code>), sessions and CLI sign-in stay untouched on this Mac.
          </p>
        )}
        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>
      <Actions end>
        <Button type="button" disabled={busy} onClick={() => ref.current?.close()}>
          {live.length > 0 ? 'Close' : 'Cancel'}
        </Button>
        {live.length === 0 && (
          <Button kind="danger" type="button" disabled={busy} onClick={() => void confirm()}>
            {busy ? 'Removing…' : 'Remove'}
          </Button>
        )}
      </Actions>
    </Dialog>
  );
}

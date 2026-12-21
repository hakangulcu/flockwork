// Accounts in Setup: status (mail, plan, organisation, sign-in, limits, chats), sign in with optional CLI view,
// confirmed sign out, adding a Claude account, removing an account, and renaming/look.
import '@xterm/xterm/css/xterm.css';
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
import { accountProblem, type Account, type Id, type LocalAccountConfig, type LocalProbeResult, type Provider, type RemovedAccount } from '../../shared/protocol';
import { claudeAccountSlug, geminiAccountSlug, localAccountSlug } from '../../shared/slug';
import { COLORS, COLOR_WORDS, Model, clock, isRunning, limitsText, resetTime, shortPath, until } from '../model';
import { handoverRulesForNewAccount, handoverRulesMissing, scopeLabel, withAccountInHandover } from '../rulesHelper';
import { THEMES } from '../state/look';
import { currentAuthUrl, onAuthScreen, onAuthUrl } from '../state/screens';
import type { Run } from './chat';
import { Icon, Own } from './icons';
import { AccountSharingEditor } from './SetupGuide';
import { Actions, Button, Check, Dialog, Field, IconButton, Input, MessageBar, Segments, Select } from './parts';

const COLOR_NAMES = Object.keys(COLORS) as Account['look']['color'][];
const ICON_NAMES: Account['look']['icon'][] = ['briefcase', 'person', 'star', 'diamond', 'circle', 'server'];
const EXPIRY_WARN_MS = 24 * 60 * 60_000;

function accountFolder(a: Pick<Account, 'provider' | 'configDir'>): string {
  if (a.provider === 'local') return shortPath(a.configDir ?? '~/.claude-local');
  return a.provider === 'claude' ? shortPath(a.configDir ?? '~/.claude') : shortPath(a.configDir ?? '~/.gemini');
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

export function SetupAccounts({ model, run }: { model: Model; run: Run }) {
  const [adding, setAdding] = useState<'' | Provider>('');
  const [restoring, setRestoring] = useState<Id | null>(null);
  const [signOutId, setSignOutId] = useState<Id | null>(null);
  const [removeId, setRemoveId] = useState<Id | null>(null);

  const signOutAcc = signOutId ? model.accounts.find((a) => a.id === signOutId) ?? null : null;
  const removeAcc = removeId ? model.accounts.find((a) => a.id === removeId) ?? null : null;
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

  return (
    <>
      {model.accounts.map((a) => (
        <AccountSetup key={a.id} a={a} model={model} run={run} onAskSignOut={() => setSignOutId(a.id)} onAskRemove={() => setRemoveId(a.id)} />
      ))}
      <div className="acct-add">
        {adding === 'local' ? (
          <AddLocalAccountForm model={model} run={run} onClose={() => setAdding('')} />
        ) : adding ? (
          <AddAccountForm provider={adding} model={model} run={run} onClose={() => setAdding('')} />
        ) : (
          <Actions>
            <Button type="button" onClick={() => setAdding('claude')}>
              + Add Claude account
            </Button>
            <Button type="button" onClick={() => setAdding('gemini')}>
              + Add Gemini account
            </Button>
            <Button type="button" onClick={() => setAdding('local')}>
              + Add local model
            </Button>
          </Actions>
        )}
      </div>
      {removed.length > 0 && (
        <div className="acct-removed">
          <h3>Removed accounts</h3>
          {removed.map((r) => (
            <div key={r.id} className="acct-head acct-rem-row">
              <div>
                <Own account={model.account(r.id)} full />
                <p className="note">
                  <code>{accountFolder(r)}</code>
                </p>
              </div>
              <Button small kind="filled" type="button" disabled={restoring === r.id || model.offline} onClick={() => void restore(r)}>
                {restoring === r.id ? 'Adding…' : 'Add back'}
              </Button>
            </div>
          ))}
        </div>
      )}
      {signOutAcc && <SignOutDialog a={signOutAcc} model={model} run={run} onClose={() => setSignOutId(null)} />}
      {removeAcc && <RemoveAccountDialog a={removeAcc} model={model} run={run} onClose={() => setRemoveId(null)} />}
    </>
  );
}

// Shared account status + sign-in row (used by Setup and the Guided setup steps 1–2).
export function AccountSignInRow({
  a,
  model,
  run,
  allowSignIn = true,
  showFolder = false,
  displayName,
  displayLook,
  open,
  bodyId,
  onToggle,
}: {
  a: Account;
  model: Model;
  run: Run;
  allowSignIn?: boolean;
  showFolder?: boolean;
  displayName?: string;
  displayLook?: Account['look'];
  open?: boolean;
  bodyId?: string;
  onToggle?: () => void;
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

  const problem = accountProblem(a);
  const checking = isLocal ? a.installed === null && !a.localStatus : a.installed === null && a.signedIn === null;
  const expired = !isLocal && !!(a.signedIn && a.loginExpiresAt && Date.parse(a.loginExpiresAt) <= model.now);
  const limits = !isLocal && a.installed !== false && a.signedIn !== false ? limitsText(a, model.limits(a.id), model.now) : null;
  const cli = a.provider === 'gemini' ? 'agy' : 'claude';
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

  const needsSignIn = !isLocal && a.installed !== false && !signingIn && !signingOut && (a.signedIn !== true || expired);
  const shown = { ...a, name: displayName || a.name, look: displayLook ?? a.look };
  const folderDisplay = model.app.setup?.accounts[a.id]?.folder ?? accountFolder(a);
  const folderTitle = a.configDir ?? folderDisplay;
  const mainContent = (
    <span className="acct-main">
      <span className="acct-top">
        <Own account={shown} full />
        {a.plan && a.plan.toLowerCase() !== shown.name.toLowerCase() && <span className="acct-plan">{a.plan}</span>}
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
        {onToggle ? (
          <button type="button" className="acct-toggle" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
            <Icon name="chevron" />
            {mainContent}
          </button>
        ) : (
          <div className="acct-toggle">
            {mainContent}
          </div>
        )}
        {allowSignIn &&
          (signingIn ? (
            <Button small type="button" disabled={busy} onClick={() => void cancelSignIn()}>
              Cancel
            </Button>
          ) : signingOut ? (
            <span className="note">Signing out…</span>
          ) : needsSignIn ? (
            <Button small kind="filled" type="button" disabled={busy || model.offline} onClick={() => void startSignIn()}>
              Sign in
            </Button>
          ) : onToggle ? (
            <Button small type="button" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
              {open ? 'Done' : 'Edit'}
            </Button>
          ) : null)}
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
            <Button small type="button" onClick={() => setShowCli((s) => !s)}>
              {showCli ? 'Hide CLI' : 'Show CLI'}
            </Button>
            <Button small type="button" disabled={busy} onClick={() => void cancelSignIn()}>
              Cancel
            </Button>
          </Actions>
          {showCli && <AuthScreen accountId={a.id} run={run} />}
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

export function AccountSetup({
  a,
  model,
  run,
  onAskSignOut,
  onAskRemove,
}: {
  a: Account;
  model: Model;
  run: Run;
  onAskSignOut(): void;
  onAskRemove(): void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(a.name);
  const [look, setLook] = useState(a.look);
  const isLocal = a.provider === 'local';
  const [localUrl, setLocalUrl] = useState(a.local?.baseUrl ?? DEFAULT_OLLAMA_URL);
  const [localDefaultModel, setLocalDefaultModel] = useState(a.local?.defaultModel ?? '');
  const [localCtx, setLocalCtx] = useState(String(a.local?.contextWindow ?? DEFAULT_LOCAL_CONTEXT_WINDOW));
  const [localConc, setLocalConc] = useState(String(a.local?.maxConcurrent ?? DEFAULT_OLLAMA_CONCURRENT));
  const [localEditErr, setLocalEditErr] = useState('');
  const [handoverBusy, setHandoverBusy] = useState(false);

  useEffect(() => {
    setName(a.name);
    setLook(a.look);
    if (a.local) {
      setLocalUrl(a.local.baseUrl);
      setLocalDefaultModel(a.local.defaultModel);
      setLocalCtx(String(a.local.contextWindow));
      setLocalConc(String(a.local.maxConcurrent));
    }
  }, [a.name, a.look.color, a.look.icon, a.local?.baseUrl, a.local?.defaultModel, a.local?.contextWindow, a.local?.maxConcurrent]);

  const signingIn = a.auth?.kind === 'signing_in';
  const signingOut = a.auth?.kind === 'signing_out';
  const localChanged =
    isLocal &&
    !!a.local &&
    (localUrl.trim() !== a.local.baseUrl ||
      localDefaultModel.trim() !== a.local.defaultModel ||
      Number(localCtx) !== a.local.contextWindow ||
      Number(localConc) !== a.local.maxConcurrent);
  const changed = name.trim() !== a.name || look.color !== a.look.color || look.icon !== a.look.icon || localChanged;
  const sharing = model.app.setup?.accounts[a.id];
  const needsSharingReview = !isLocal && !!sharing && (sharing.needsReview || sharing.unansweredCapabilities.length > 0);
  const missingHandover = isLocal || sharing?.separate ? [] : handoverRulesMissing(model, a);
  const bodyId = `acct-${a.id}`;

  const includeInHandover = async () => {
    if (!missingHandover.length) return;
    setHandoverBusy(true);
    try {
      for (let i = 0; i < missingHandover.length; i++) {
        const last = i === missingHandover.length - 1;
        await run(
          { type: 'set_rules', rules: withAccountInHandover(missingHandover[i]!, a.id) },
          last ? `${a.name} can now take over when a limit is full` : false,
        );
      }
    } catch {
      // toast already shown by run()
    } finally {
      setHandoverBusy(false);
    }
  };

  return (
    <section className="acct">
      <AccountSignInRow
        a={a}
        model={model}
        run={run}
        displayName={name.trim() || a.name}
        displayLook={look}
        open={open}
        bodyId={bodyId}
        onToggle={() => setOpen((o) => !o)}
      />
      {a.securityWarning && (
        <MessageBar tone="needs">{a.securityWarning}</MessageBar>
      )}
      {sharing?.warning && (
        <MessageBar tone="needs">{sharing.warning}</MessageBar>
      )}
      {needsSharingReview && !open && (
        <MessageBar
          actions={
            <Button small type="button" onClick={() => setOpen(true)}>
              Review sharing
            </Button>
          }
        >
          <span>{sharing.needsReview ? 'You have not chosen yet what this account shares.' : 'New sharing option available.'}</span>
        </MessageBar>
      )}
      {missingHandover.length > 0 && (
        <MessageBar
          actions={
            <Button small type="button" disabled={handoverBusy || model.offline} onClick={() => void includeInHandover()}>
              {handoverBusy ? 'Adding…' : 'Let it take over'}
            </Button>
          }
        >
          <span title={`Not listed in “When an account limit is full” (${missingHandover.map((r) => scopeLabel(model, r.scope)).join(', ')})`}>
            Not used when another account hits its limit.
          </span>
        </MessageBar>
      )}
      {open && (
        <div id={bodyId} className="acct-body">
          <AccountStatus a={a} model={model} />
          <form
            className="form acct-edit"
            onSubmit={(e) => {
              e.preventDefault();
              setLocalEditErr('');
              let nextLocal: LocalAccountConfig | undefined;
              if (isLocal && a.local) {
                const checked = validateLocalBaseUrl(localUrl);
                if (!checked.ok) {
                  setLocalEditErr(checked.error);
                  return;
                }
                nextLocal = {
                  kind: a.local.kind,
                  baseUrl: checked.baseUrl,
                  defaultModel: localDefaultModel.trim(),
                  contextWindow: Math.max(2_048, Math.round(Number(localCtx) || DEFAULT_LOCAL_CONTEXT_WINDOW)),
                  maxConcurrent: Math.max(1, Math.min(64, Math.round(Number(localConc) || 1))),
                  auth: { mode: 'none' },
                };
              }
              void run(
                {
                  type: 'rename_account',
                  accountId: a.id,
                  name: name.trim(),
                  look,
                  ...(nextLocal ? { local: nextLocal } : {}),
                },
                `Saved ${name.trim()}`,
              );
            }}
          >
            <Field className="w">
              Name
              <Input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              Colour
              <Select value={look.color} onChange={(e) => setLook({ ...look, color: e.target.value as Account['look']['color'] })}>
                {COLOR_NAMES.map((c) => (
                  <option key={c} value={c}>
                    {COLOR_WORDS[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <fieldset className="icons">
              <legend>Icon</legend>
              {ICON_NAMES.map((i) => (
                <IconButton small key={i} type="button" icon={i} label={i} aria-pressed={look.icon === i} onClick={() => setLook({ ...look, icon: i })} />
              ))}
            </fieldset>
            {isLocal && a.local && (
              <>
                <Field className="w">
                  Address
                  <Input value={localUrl} onChange={(e) => setLocalUrl(e.target.value)} />
                </Field>
                <Field className="w">
                  Default model
                  {a.models.length > 0 ? (
                    <Select value={localDefaultModel} onChange={(e) => setLocalDefaultModel(e.target.value)}>
                      <option value="">First listed model</option>
                      {a.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input placeholder="e.g. qwen3.5:4b" value={localDefaultModel} onChange={(e) => setLocalDefaultModel(e.target.value)} />
                  )}
                </Field>
                <Field>
                  Context window
                  <Input type="number" min={2048} max={2000000} step={1024} value={localCtx} onChange={(e) => setLocalCtx(e.target.value)} />
                </Field>
                <Field>
                  Turns at a time
                  <Input type="number" min={1} max={64} value={localConc} onChange={(e) => setLocalConc(e.target.value)} />
                </Field>
                {localEditErr && (
                  <p className="err w" role="alert">
                    {localEditErr}
                  </p>
                )}
              </>
            )}
            <Actions className="w acct-foot">
              {!isLocal && a.installed !== false && !signingIn && !signingOut && a.signedIn === true && (
                <Button small type="button" disabled={model.offline} onClick={onAskSignOut}>
                  Sign out
                </Button>
              )}
              <Button small type="button" disabled={signingIn || signingOut || model.offline} onClick={onAskRemove}>
                Remove
              </Button>
              <Button kind="filled" disabled={!changed || !name.trim()}>
                Save
              </Button>
            </Actions>
          </form>
          <AccountSharingEditor a={a} model={model} run={run} />
        </div>
      )}
    </section>
  );
}

// What the engine found out about an account's CLI: sign-in, email, plan, organisation, expiry, duplicate email,
// limits left, chats, version, models, and folder.
export function AccountStatus({ a, model }: { a: Account; model: Model }) {
  if (a.provider === 'local') {
    const problem = accountProblem(a);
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
  const cli = a.provider === 'claude' ? 'claude' : 'agy';
  const problem = accountProblem(a);
  const folder =
    a.provider === 'claude'
      ? shortPath(a.configDir ?? '~/.claude')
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
  const liveChats = model.chats.filter((c) => model.live(c) && c.accountId === a.id);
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
    const keys = (e: KeyboardEvent) => e.stopPropagation();
    el.addEventListener('keydown', keys);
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
      el.removeEventListener('keydown', keys);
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
    <form className="form auth-box" onSubmit={(e) => void submit(e)}>
      <h3 className="w">
        Add local model
      </h3>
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
  onClose,
}: {
  provider: Provider;
  model: Model;
  run: Run;
  onQueue?: (draft: { provider: Provider; name: string }) => void;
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

  const isGemini = provider === 'gemini';
  const trimmed = name.trim();
  const folder = isGemini
    ? trimmed
      ? `~/.gemini-${geminiAccountSlug(trimmed)}`
      : '~/.gemini-<name>'
    : trimmed
      ? `~/.claude-${claudeAccountSlug(trimmed)}`
      : '~/.claude-<name>';
  const handoverRules = handoverRulesForNewAccount(model, provider);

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
      const sharing = { settings: shareRules, tools: shareTools, sessions: !isGemini && shareSessions };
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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form auth-box" onSubmit={(e) => void submit(e)}>
      <h3 className="w">
        {isGemini ? 'Add Gemini account' : 'Add Claude account'}
      </h3>
      <Field className="w">
        Name
        <Input
          required
          autoFocus
          maxLength={40}
          placeholder={isGemini ? 'e.g. Gemini Personal' : 'e.g. Claude Personal'}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <p className="note w">
        Folder: <code>{folder}</code>
      </p>
      {!onQueue && (
        <>
          <Check className="w" checked={shareRules} onChange={(e) => setShareRules(e.target.checked)}>
            Settings and rules ({isGemini ? 'syncs allow rules and AGENTS.md, links rules folders' : 'links settings.json, hooks and CLAUDE.md'})
          </Check>
          <Check className="w" checked={shareTools} onChange={(e) => setShareTools(e.target.checked)}>
            Skills, plugins and tools ({isGemini ? 'writes mcp_config.json, links plugins, skills and workflows' : 'links skills, agents and plugins; MCP servers stay separate'})
          </Check>
          {!isGemini && (
            <Check className="w" checked={shareSessions} onChange={(e) => setShareSessions(e.target.checked)}>
              Terminal Claude sessions seeing each other (links sessions to ~/.claude/sessions)
            </Check>
          )}
          <Check className="w" checked={signIn} onChange={(e) => setSignIn(e.target.checked)}>
            Sign in right away
          </Check>
          {handoverRules.length > 0 && (
            <Check className="w" checked={takeOver} onChange={(e) => setTakeOver(e.target.checked)}>
                Move chats at a limit
                <small>
                  Include in “When an account limit is full” ({handoverRules.map((r) => scopeLabel(model, r.scope)).join(', ')}).
                </small>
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
        <Button type="button" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button kind="filled" disabled={busy || !trimmed}>
          {onQueue ? 'Queue account' : busy ? 'Adding…' : 'Add account'}
        </Button>
      </Actions>
    </form>
  );
}

function SignOutDialog({ a, model, run, onClose }: { a: Account; model: Model; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cli = a.provider === 'claude' ? 'claude auth' : 'agy';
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
          This runs <code>{cli} logout</code> for <code>{folder}</code> and signs out the CLI in every terminal on this Mac, not only in Orchestrator.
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

function RemoveAccountDialog({ a, model, run, onClose }: { a: Account; model: Model; run: Run; onClose(): void }) {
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
            Remove {a.name} from Orchestrator? Its folder (<code>{folder}</code>), sessions and CLI sign-in stay untouched on this Mac.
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

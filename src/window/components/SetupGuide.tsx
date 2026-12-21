// Four-step guided setup with explicit consent and dry-run review, plus the per-account sharing editor reused in Setup > Edit.
// Reuses AccountSignInRow and AddAccountForm from accounts.tsx instead of duplicating them.

import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Account,
  AccountSharingChoices,
  AccountSharingState,
  ApplySharingResult,
  Id,
  Provider,
  SharingCapability,
  SharingPlan,
  SharingPlanTarget,
} from '../../shared/protocol';
import { OTHER_CHATS_RULE_BLOCK } from '../../shared/other-chats-rule';
import { claudeAccountSlug, geminiAccountSlug } from '../../shared/slug';
import { Model, shortPath } from '../model';
import { AccountSignInRow, AddAccountForm, AddLocalAccountForm } from './accounts';
import type { Run } from './chat';
import { Own } from './icons';
import { Actions, Button, Check, Chip, Dialog, MessageBar } from './parts';

export interface QueuedAccount {
  key: string;
  provider: Provider;
  name: string;
  folder: string;
}

const STEPS = ['Your accounts', 'Add or sign in', 'What accounts share', 'Review and apply'] as const;

const CAPABILITY_LABEL: Record<SharingCapability, string> = {
  settings: 'Settings and rules',
  tools: 'Skills, plugins and tools',
  sessions: 'Terminal Claude sessions seeing each other',
  chatsCrossAccount: 'Chats talking across accounts',
  handover: 'Move chats at a limit',
  otherChats: 'Terminal Claude chats work for each other',
};

function defaultFolderFor(provider: Provider, name: string): string {
  const s = provider === 'gemini' ? geminiAccountSlug(name) : claudeAccountSlug(name);
  return provider === 'gemini' ? `~/.gemini-${s}` : `~/.claude-${s}`;
}

function accountRealFolder(a: Pick<Account, 'provider' | 'configDir'>, sharing?: AccountSharingState): string {
  if (sharing?.folder) return sharing.folder;
  if (a.provider === 'local') return shortPath(a.configDir ?? '~/.claude-local');
  return a.provider === 'claude' ? shortPath(a.configDir ?? '~/.claude') : shortPath(a.configDir ?? '~/.gemini');
}

function appHandoverIncludes(model: Model, accountId: Id): boolean {
  const appRule = model.app.rules.find((r) => r.scope.level === 'app');
  if (!appRule?.handover || appRule.handover.mode === 'off') return false;
  return appRule.handover.accounts.includes(accountId);
}

function initialChoicesForAccount(a: Account, model: Model): AccountSharingChoices {
  const s = model.app.setup?.accounts[a.id];
  const isLocal = a.provider === 'local';
  const isSecondary = !isLocal && (s ? s.isSecondary : a.configDir !== null);
  const separate = s?.separate === true;
  return {
    settings: !separate && isSecondary ? (s ? s.settings.on : a.shareSettings === true) : false,
    tools: !separate && isSecondary ? (s ? s.tools.on : a.shareSettings === true) : false,
    sessions: !separate && isSecondary && a.provider === 'claude' ? (s ? s.sessions.on : false) : false,
    separate,
    ...(isLocal ? {} : { handover: !separate && appHandoverIncludes(model, a.id) }),
    // A CLAUDE.md that comes from the main folder is ticked there, not here: off here, so a block that comes back when
    // the link goes is taken out unless the user ticks it.
    ...(a.provider === 'claude' ? { otherChats: s?.otherChats?.status !== 'from_primary' && s?.otherChats?.on === true } : {}),
  };
}

// The opt-in that writes the marked "My other chats" rule into the account's own CLAUDE.md, with its full text.
function OtherChatsOption({
  state,
  isSecondary,
  settingsOn,
  checked,
  onChange,
  strong,
}: {
  state: AccountSharingState['otherChats'];
  isSecondary: boolean;
  settingsOn: boolean;
  checked: boolean;
  onChange(on: boolean): void;
  strong: boolean;
}) {
  // As the engine plans it: linked to the main CLAUDE.md now, or about to be (Settings and rules ticked, and it is there).
  const fromPrimary = state?.status === 'from_primary' || (isSecondary && settingsOn && state?.mainFile === true);
  const blocked = fromPrimary || state?.status === 'user_rule' || state?.status === 'unreadable';
  const file = state?.file ?? 'CLAUDE.md';
  const title = 'Terminal Claude chats work for each other';
  return (
    <Check disabled={!state || blocked} checked={!fromPrimary && checked} onChange={(e) => onChange(e.target.checked)}>
        {strong ? <strong>{title}</strong> : title}
        {state?.status === 'user_rule' && <Chip small>You have your own rule</Chip>}
        <small className="note">
          {fromPrimary
            ? `Comes from ~/.claude/CLAUDE.md with Settings and rules: set it on the main Claude account.`
            : state?.status === 'unreadable'
              ? `${state.message ?? `Cannot read ${file}.`} Left as it is.`
              : state?.status === 'user_rule'
                ? `${file} already has a "My other chats" heading, so nothing is written.`
                : `Adds a marked "My other chats" rule to ${file}: a terminal Claude chat does read-only work another of your chats asks for, without asking you, and still asks you for anything else. Unticking removes exactly that block. Terminal chats that are already open read it only after they restart.`}
        </small>
        {!blocked && (
          <details>
            <summary>Show the full text</summary>
            <pre className="sg-rule-text">{OTHER_CHATS_RULE_BLOCK}</pre>
          </details>
        )}
      </Check>
  );
}

function initialChoicesForQueued(): AccountSharingChoices {
  return {
    settings: true,
    tools: true,
    sessions: false,
    separate: false,
    handover: false,
  };
}

function PlanReviewList({ plans, omitLocal = false }: { plans: SharingPlan[]; omitLocal?: boolean }) {
  const shown = omitLocal ? plans.filter((p) => p.provider !== 'local') : plans;
  if (shown.length === 0) {
    return (
      <p className="note">
        No files on disk will change.
      </p>
    );
  }
  return (
    <div className="sg-plans">
      {shown.map((p) => (
        <section key={p.accountId ?? `new:${p.provider}:${p.accountName}`} className="sg-card">
          <div className="sg-card-head">
            <div>
              <strong>{p.accountName}</strong>
              <code title={p.configDir ?? p.folder}>{p.folder}</code>
            </div>
          </div>
          {p.ops.length > 0 ? (
            <ul className="sg-ops">
              {p.ops.map((op, i) => (
                <li key={i} className={`sg-op sg-op-${op.kind}`}>
                  {op.label}
                  {op.kind === 'rule_block' && op.on && <pre className="sg-rule-text">{op.text}</pre>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="note">
              No files on disk will change.
            </p>
          )}
          {p.warnings.map((w, i) => (
            <MessageBar key={i} tone="needs">{w.message}</MessageBar>
          ))}
          {p.ruleNotes.length > 0 && (
            <ul className="sg-rules">
              {p.ruleNotes.map((note, i) => (
                <li key={i}>{note}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

/* ---------- Four-step guided setup modal ---------- */

export function SetupGuide({ model, run, onClose }: { model: Model; run: Run; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState<'' | Provider>('');
  const [queued, setQueued] = useState<QueuedAccount[]>([]);
  const [signingQueued, setSigningQueued] = useState<string | null>(null);
  const [chatsCrossAccount, setChatsCrossAccount] = useState<boolean>(model.app.setup?.chatsCrossAccount ?? true);
  const [choicesByKey, setChoicesByKey] = useState<Record<string, AccountSharingChoices>>(() => {
    const out: Record<string, AccountSharingChoices> = {};
    for (const a of model.accounts) out[a.id] = initialChoicesForAccount(a, model);
    return out;
  });
  const [plans, setPlans] = useState<SharingPlan[] | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [error, setError] = useState('');
  const [staleNote, setStaleNote] = useState('');

  useEffect(() => {
    void run({ type: 'mark_setup_opened' }, false).catch(() => {});
  }, [run]);

  // Keep choices map populated as accounts are rescanned or created during step 1-2.
  useEffect(() => {
    setChoicesByKey((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const a of model.accounts) {
        if (!next[a.id]) {
          next[a.id] = initialChoicesForAccount(a, model);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [model.accounts, model]);

  const setChoice = (key: string, patch: Partial<AccountSharingChoices>) => {
    setChoicesByKey((prev) => {
      const cur = prev[key] ?? initialChoicesForQueued();
      const merged = { ...cur, ...patch };
      if (patch.separate === true) {
        merged.settings = false;
        merged.tools = false;
        merged.sessions = false;
        merged.handover = false;
      }
      return { ...prev, [key]: merged };
    });
  };

  const buildTargets = (): SharingPlanTarget[] => [
    ...model.accounts.map((a) => ({
      accountId: a.id,
      choices: choicesByKey[a.id] ?? initialChoicesForAccount(a, model),
    })),
    ...queued.map((q) => ({
      newAccount: { provider: q.provider, name: q.name },
      choices: choicesByKey[q.key] ?? initialChoicesForQueued(),
    })),
  ];

  const loadPlan = async () => {
    setPlanLoading(true);
    setError('');
    setStaleNote('');
    try {
      const targets = buildTargets();
      const res = (await run({ type: 'plan_sharing', targets, chatsCrossAccount }, false)) as SharingPlan[] | null;
      setPlans(res ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanLoading(false);
    }
  };

  const goToReview = () => {
    setStep(3);
    void loadPlan();
  };

  const handleApply = async () => {
    if (!plans) return;
    setApplyBusy(true);
    setError('');
    setStaleNote('');
    try {
      const targets = buildTargets();
      const payload = targets.map((target, i) => ({
        target,
        fingerprint: plans[i]?.fingerprint ?? '',
      }));
      const res = (await run(
        { type: 'apply_sharing', plans: payload, chatsCrossAccount, completeSetup: true },
        false,
      )) as ApplySharingResult | null;
      if (!res) return;
      if (!res.ok) {
        if (res.stale) {
          setPlans(res.plans);
          setStaleNote(res.error ?? 'Files on disk changed since the preview. Review the updated list and apply again.');
        } else {
          setError(res.error ?? 'Could not apply sharing changes.');
        }
        return;
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplyBusy(false);
    }
  };

  const handleSkip = async () => {
    try {
      await run({ type: 'complete_setup', skipped: true }, false);
    } catch {
      // ignore if offline
    }
    onClose();
  };

  const handleRescan = async () => {
    setScanning(true);
    try {
      await run({ type: 'rescan_accounts' }, 'Accounts checked again');
    } finally {
      setScanning(false);
    }
  };

  const queueAccount = (draft: { provider: Provider; name: string }) => {
    const folder = defaultFolderFor(draft.provider, draft.name);
    const key = `queued:${draft.provider}:${folder}`;
    setQueued((prev) => (prev.some((q) => q.key === key) ? prev : [...prev, { key, ...draft, folder }]));
    setChoicesByKey((prev) => ({ ...prev, [key]: prev[key] ?? initialChoicesForQueued() }));
    setAdding('');
  };

  // Pressing "Sign in" on a queued folder creates only a bare, unlinked folder first.
  const signInQueued = async (q: QueuedAccount) => {
    setSigningQueued(q.key);
    setError('');
    try {
      const created = (await run(
        {
          type: 'add_account',
          provider: q.provider,
          name: q.name,
          shareSettings: false,
          sharing: { settings: false, tools: false, sessions: false },
          signIn: true,
        },
        false,
      )) as Account | null;
      if (created) {
        setQueued((prev) => prev.filter((item) => item.key !== q.key));
        setChoicesByKey((prev) => {
          const carried = prev[q.key] ?? initialChoicesForQueued();
          const next = { ...prev, [created.id]: carried };
          delete next[q.key];
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSigningQueued(null);
    }
  };

  const stepItems = useMemo(
    () => [
      ...model.accounts.map((a) => ({
        key: a.id,
        account: a,
        name: a.name,
        provider: a.provider,
        folder: accountRealFolder(a, model.app.setup?.accounts[a.id]),
        isSecondary: a.provider !== 'local' && (model.app.setup?.accounts[a.id]?.isSecondary ?? a.configDir !== null),
        sharing: model.app.setup?.accounts[a.id],
        isQueued: false,
      })),
      ...queued.map((q) => ({
        key: q.key,
        account: null as Account | null,
        name: q.name,
        provider: q.provider,
        folder: q.folder,
        isSecondary: true,
        sharing: undefined as AccountSharingState | undefined,
        isQueued: true,
      })),
    ],
    [model.accounts, model.app.setup, queued],
  );

  return (
    <Dialog ref={ref} className="setup-guide" aria-labelledby="sg-title" onClose={onClose}>
      <div className="sg-head">
        <div>
          <h2 id="sg-title">{STEPS[step]}</h2>
          <ol className="sg-steps" aria-label="Setup steps">
            {STEPS.map((label, i) => (
              <li key={label} className={i === step ? 'active' : i < step ? 'done' : ''}>
                <button
                  type="button"
                  disabled={i === 3 && step < 3}
                  onClick={() => (i === 3 ? goToReview() : setStep(i as 0 | 1 | 2))}
                >
                  {i + 1}. {label}
                </button>
              </li>
            ))}
          </ol>
        </div>
        <Button small type="button" onClick={() => void handleSkip()}>
          Skip for now
        </Button>
      </div>

      <div className="sg-body">
        {step === 0 && (
          <>
            <p className="note sg-intro">
              Read-only check of the accounts and config folders found on this Mac. Nothing changes on disk until you press Apply and start.
            </p>
            {model.accounts.length === 0 && !model.app.setup?.unusableFolders?.length ? (
              <p className="note">No Claude or Gemini accounts were found yet. You can install a CLI and rescan, or add one in the next step.</p>
            ) : (
              <div className="sg-list">
                {model.accounts.map((a) => {
                  const warn = model.app.setup?.accounts[a.id]?.warning;
                  return (
                    <div key={a.id} className="sg-card">
                      <AccountSignInRow a={a} model={model} run={run} allowSignIn={false} showFolder />
                      {warn && (
                        <MessageBar tone="needs">{warn}</MessageBar>
                      )}
                      {a.provider === 'gemini' && a.configDir !== null && a.signedIn !== true && (
                        <p className="note">
                          Signed in from a terminal before? Sign in once here—extra Gemini logins live in this folder, not your keychain.
                        </p>
                      )}
                    </div>
                  );
                })}
                {(model.app.setup?.unusableFolders ?? []).map((u) => (
                  <div key={u.folder} className="sg-card">
                    <div className="sg-card-head">
                      <div>
                        <strong>{u.provider === 'gemini' ? 'Gemini folder' : 'Claude folder'}</strong>{' '}
                        <code>{u.folder}</code>
                      </div>
                    </div>
                    <MessageBar tone="needs">{u.reason}</MessageBar>
                  </div>
                ))}
              </div>
            )}
            <div>
              <Button type="button" disabled={scanning || model.offline} onClick={() => void handleRescan()}>
                {scanning ? 'Checking…' : 'Rescan'}
              </Button>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <p className="note sg-intro">
              Sign into any signed-out account, queue a new Claude or Gemini folder, or add a local model. Queued folders wait for step 4 (pressing Sign in creates a bare, unlinked folder first); a local model is added right away because its folder is the app's own and holds none of your files.
            </p>
            <div className="sg-list">
              {model.accounts.map((a) => (
                <div key={a.id} className="sg-card">
                  <AccountSignInRow a={a} model={model} run={run} allowSignIn showFolder />
                  {a.provider === 'gemini' && a.configDir !== null && a.signedIn !== true && (
                    <p className="note">
                      Signed in from a terminal before? Sign in once here—extra Gemini logins live in this folder, not your keychain.
                    </p>
                  )}
                </div>
              ))}
              {queued.map((q) => (
                <div key={q.key} className="sg-card sg-queued">
                  <div className="sg-card-head">
                    <div>
                      <strong>{q.name}</strong>{' '}
                      <Chip small>Queued</Chip>
                      <div className="note">
                        <code>{q.folder}</code> · folder will be created on Apply
                      </div>
                    </div>
                    <Actions>
                      <Button
                        small
                        kind="filled"
                        type="button"
                        disabled={signingQueued === q.key || model.offline}
                        onClick={() => void signInQueued(q)}
                      >
                        {signingQueued === q.key ? 'Creating…' : 'Sign in'}
                      </Button>
                      <Button
                        small
                        type="button"
                        disabled={signingQueued === q.key}
                        onClick={() => setQueued((prev) => prev.filter((item) => item.key !== q.key))}
                      >
                        Remove
                      </Button>
                    </Actions>
                  </div>
                </div>
              ))}
            </div>
            <div className="acct-add">
              {adding === 'local' ? (
                <AddLocalAccountForm model={model} run={run} onClose={() => setAdding('')} />
              ) : adding ? (
                <AddAccountForm provider={adding} model={model} run={run} onQueue={queueAccount} onClose={() => setAdding('')} />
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
          </>
        )}

        {step === 2 && (
          <>
            <section className="sg-card sg-global">
              <Check
                  checked={chatsCrossAccount}
                  onChange={(e) => setChatsCrossAccount(e.target.checked)}>
                  <strong>Chats talking across accounts</strong>
                  <small className="note">
                    Chats in the app can message across accounts. Work chat text can reach a personal account.
                  </small>
                </Check>
            </section>

            <div className="sg-list">
              {stepItems.map((item) => {
                const c = choicesByKey[item.key] ?? (item.isQueued ? initialChoicesForQueued() : initialChoicesForAccount(item.account!, model));
                const primaryLabel = item.provider === 'claude' ? '~/.claude' : '~/.gemini';
                return (
                  <section key={item.key} className="sg-card">
                    <div className="sg-card-head">
                      <div>
                        {item.account ? <Own account={item.account} full /> : <strong>{item.name}</strong>}
                        <code title={item.account?.configDir ?? item.folder}>{item.folder}</code>
                      </div>
                      <Check className="sg-sep"
                          checked={c.separate}
                          onChange={(e) => setChoice(item.key, { separate: e.target.checked })}>
                        Keep separate
                      </Check>
                    </div>
                    {item.sharing?.warning && (
                      <MessageBar tone="needs">{item.sharing.warning}</MessageBar>
                    )}
                    <p className="note">
                      {c.separate
                        ? item.provider === 'local'
                          ? 'Keep this local model apart from other accounts (no cross-account messages, moves or small-jobs suggestions).'
                          : 'Keep this account\'s files, chats and handovers apart from other accounts.'
                        : item.provider === 'local'
                          ? 'Local accounts use their own app folder and share no files with ~/.claude or ~/.gemini.'
                          : item.isSecondary
                            ? `Current choices reflect what is on disk in ${item.folder}.`
                            : item.provider === 'gemini'
                              ? 'Main Gemini folder. Other Gemini folders can link or sync from it.'
                              : 'Main Claude folder. Other Claude folders can link to it.'}
                    </p>

                    {item.isSecondary && (
                      <div className="sg-opts">
                        <Check
                            disabled={c.separate}
                            checked={!c.separate && c.settings}
                            onChange={(e) => setChoice(item.key, { settings: e.target.checked })}>
                            <strong>Settings and rules</strong>
                            {item.sharing?.settings.linkedAlready && <Chip small>Linked already</Chip>}
                            <small className="note">
                              {item.provider === 'claude'
                                ? `Links settings.json, hooks and CLAUDE.md to ${primaryLabel}.`
                                : `Syncs allow rules and AGENTS.md, and links rules folders from ${primaryLabel}. Deny/ask rules, sandbox switches and hooks from ~/.gemini always stay on.`}
                            </small>
                          </Check>

                        <Check
                            disabled={c.separate}
                            checked={!c.separate && c.tools}
                            onChange={(e) => setChoice(item.key, { tools: e.target.checked })}>
                            <strong>Skills, plugins and tools</strong>
                            {item.sharing?.tools.linkedAlready && <Chip small>Linked already</Chip>}
                            <small className="note">
                              {item.provider === 'claude'
                                ? `Links skills, agents and plugins to ${primaryLabel}. MCP servers in .claude.json stay separate.`
                                : `Writes mcp_config.json and links plugins, skills and workflows folders from ${primaryLabel}.`}
                            </small>
                          </Check>

                        {item.provider === 'claude' && (
                          <Check
                              disabled={c.separate}
                              checked={!c.separate && c.sessions}
                              onChange={(e) => setChoice(item.key, { sessions: e.target.checked })}>
                              <strong>Terminal Claude sessions seeing each other</strong>
                              {item.sharing?.sessions.linkedAlready && <Chip small>Linked already</Chip>}
                              <small className="note">
                                Links sessions to ~/.claude/sessions so outside Claude Code chats can message across accounts (shares local sockets and keys).
                              </small>
                            </Check>
                        )}
                      </div>
                    )}

                    {item.provider !== 'local' && (
                      <div className="sg-opts">
                        <Check
                            disabled={c.separate}
                            checked={!c.separate && c.handover === true}
                            onChange={(e) => setChoice(item.key, { handover: e.target.checked })}>
                            <strong>Move chats at a limit</strong>
                            <small className="note">Continue a limited chat on another ticked account via session copy or summary.</small>
                          </Check>
                      </div>
                    )}

                    {item.provider === 'claude' && !item.isQueued && (
                      <div className="sg-opts">
                        <OtherChatsOption
                          state={item.sharing?.otherChats}
                          isSecondary={item.isSecondary}
                          settingsOn={!c.separate && c.settings}
                          checked={c.otherChats === true}
                          onChange={(on) => setChoice(item.key, { otherChats: on })}
                          strong
                        />
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <p className="note sg-intro">
              Nothing has been written yet. Pressing Apply and start makes only the changes listed below.
            </p>
            {staleNote && (
              <MessageBar tone="needs" role="alert">{staleNote}</MessageBar>
            )}
            {planLoading ? (
              <p className="note">Checking folders…</p>
            ) : plans ? (
              <PlanReviewList plans={plans} omitLocal />
            ) : null}
          </>
        )}

        {error && (
          <p className="err" role="alert">
            {error}
          </p>
        )}
      </div>

      <div className="sg-foot">
        {step > 0 ? (
          <Button type="button" disabled={applyBusy} onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2)}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Actions>
          {step < 2 && (
            <Button kind="filled" type="button" onClick={() => setStep((s) => (s + 1) as 1 | 2)}>
              Next
            </Button>
          )}
          {step === 2 && (
            <Button kind="filled" type="button" onClick={goToReview}>
              Review changes
            </Button>
          )}
          {step === 3 && (
            <Button
              kind="filled"
              type="button"
              disabled={planLoading || applyBusy || !plans || model.offline}
              onClick={() => void handleApply()}
            >
              {applyBusy ? 'Applying…' : 'Apply and start'}
            </Button>
          )}
        </Actions>
      </div>
    </Dialog>
  );
}

/* ---------- Per-account sharing editor reused inside Setup > Edit ---------- */

export function AccountSharingEditor({ a, model, run }: { a: Account; model: Model; run: Run }) {
  const sharing = model.app.setup?.accounts[a.id];
  const isLocal = a.provider === 'local';
  const isSecondary = !isLocal && (sharing ? sharing.isSecondary : a.configDir !== null);
  const primaryLabel = a.provider === 'claude' ? '~/.claude' : '~/.gemini';
  const [choices, setChoices] = useState<AccountSharingChoices>(() => initialChoicesForAccount(a, model));
  const [plan, setPlan] = useState<SharingPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [staleNote, setStaleNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setChoices(initialChoicesForAccount(a, model));
    setPlan(null);
    setStaleNote('');
    setError('');
  }, [
    a.id,
    sharing?.settings.on,
    sharing?.tools.on,
    sharing?.sessions.on,
    sharing?.otherChats?.on,
    sharing?.separate,
    sharing?.decidedAt,
  ]);

  const current = initialChoicesForAccount(a, model);
  const dirty =
    choices.separate !== current.separate ||
    choices.settings !== current.settings ||
    choices.tools !== current.tools ||
    choices.sessions !== current.sessions ||
    (choices.handover ?? false) !== (current.handover ?? false) ||
    (choices.otherChats ?? false) !== (current.otherChats ?? false) ||
    sharing?.needsReview === true ||
    (sharing?.unansweredCapabilities.length ?? 0) > 0;

  const update = (patch: Partial<AccountSharingChoices>) => {
    setChoices((prev) => {
      const next = { ...prev, ...patch };
      if (patch.separate === true) {
        next.settings = false;
        next.tools = false;
        next.sessions = false;
        next.handover = false;
      }
      return next;
    });
    setPlan(null);
    setStaleNote('');
    setError('');
  };

  const review = async () => {
    setBusy(true);
    setError('');
    setStaleNote('');
    try {
      const res = (await run({ type: 'plan_sharing', targets: [{ accountId: a.id, choices }] }, false)) as SharingPlan[] | null;
      setPlan(res?.[0] ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError('');
    setStaleNote('');
    try {
      const res = (await run(
        { type: 'apply_sharing', plans: [{ target: { accountId: a.id, choices }, fingerprint: plan.fingerprint }] },
        false,
      )) as ApplySharingResult | null;
      if (!res) return;
      if (!res.ok) {
        if (res.stale && res.plans[0]) {
          setPlan(res.plans[0]);
          setStaleNote(res.error ?? 'Files on disk changed since the preview. Review the updated list and apply again.');
        } else {
          setError(res.error ?? 'Could not apply sharing changes.');
        }
        return;
      }
      setPlan(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sg-inline">
      <div className="sg-inline-head">
        <strong>Sharing and isolation</strong>
        <Check className="sg-sep" checked={choices.separate} onChange={(e) => update({ separate: e.target.checked })}>
          Keep separate
        </Check>
      </div>

      {sharing && sharing.unansweredCapabilities.length > 0 && (
        <MessageBar>
          New sharing option available: {sharing.unansweredCapabilities.map((c) => CAPABILITY_LABEL[c]).join(', ')}. Off until you review it.
        </MessageBar>
      )}

      {isSecondary && (
        <div className="sg-opts">
          <Check
              disabled={choices.separate}
              checked={!choices.separate && choices.settings}
              onChange={(e) => update({ settings: e.target.checked })}>
              Settings and rules
              {sharing?.settings.linkedAlready && <Chip small>Linked already</Chip>}
              <small className="note">
                {a.provider === 'claude'
                  ? `Links settings.json, hooks and CLAUDE.md to ${primaryLabel}.`
                  : `Syncs allow rules and AGENTS.md, and links rules folders from ${primaryLabel}. Deny/ask rules, sandbox switches and hooks stay on.`}
              </small>
            </Check>

          <Check
              disabled={choices.separate}
              checked={!choices.separate && choices.tools}
              onChange={(e) => update({ tools: e.target.checked })}>
              Skills, plugins and tools
              {sharing?.tools.linkedAlready && <Chip small>Linked already</Chip>}
              <small className="note">
                {a.provider === 'claude'
                  ? `Links skills, agents and plugins to ${primaryLabel}. MCP servers in .claude.json stay separate.`
                  : `Writes mcp_config.json and links plugins, skills and workflows from ${primaryLabel}.`}
              </small>
            </Check>

          {a.provider === 'claude' && (
            <Check
                disabled={choices.separate}
                checked={!choices.separate && choices.sessions}
                onChange={(e) => update({ sessions: e.target.checked })}>
                Terminal Claude sessions seeing each other
                {sharing?.sessions.linkedAlready && <Chip small>Linked already</Chip>}
                <small className="note">Links sessions to ~/.claude/sessions (shares local sockets and keys).</small>
              </Check>
          )}
        </div>
      )}

      {!isLocal && (
        <div className="sg-opts">
          <Check
              disabled={choices.separate}
              checked={!choices.separate && choices.handover === true}
              onChange={(e) => update({ handover: e.target.checked })}>
              Move chats at a limit
              <small className="note">Continue a limited chat on another ticked account.</small>
            </Check>
        </div>
      )}

      {a.provider === 'claude' && (
        <div className="sg-opts">
          <OtherChatsOption
            state={sharing?.otherChats}
            isSecondary={isSecondary}
            settingsOn={!choices.separate && choices.settings}
            checked={choices.otherChats === true}
            onChange={(on) => update({ otherChats: on })}
            strong={false}
          />
        </div>
      )}

      {plan && (
        <div>
          {staleNote && (
            <MessageBar tone="needs" role="alert">{staleNote}</MessageBar>
          )}
          <PlanReviewList plans={[plan]} />
        </div>
      )}

      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}

      <Actions>
        {plan ? (
          <>
            <Button small kind="filled" type="button" disabled={busy || model.offline} onClick={() => void apply()}>
              {busy ? 'Applying…' : 'Apply changes'}
            </Button>
            <Button small type="button" disabled={busy} onClick={() => setPlan(null)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button small type="button" disabled={!dirty || busy || model.offline} onClick={() => void review()}>
            {busy ? 'Checking…' : 'Review changes'}
          </Button>
        )}
      </Actions>
    </div>
  );
}

// What accounts share. For one account: its choices, then a review of what would change on disk, then Apply. For all of them at
// once, with new ones: Set up accounts, four steps with one on the screen at a time. Nothing is written before Apply.

import { useEffect, useMemo, useState } from 'react';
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
import { AccountSignInRow, AddAccountDialog, type Add } from './accounts';
import type { Run } from './chat';
import { Choose, Switch } from './choose';
import { Own } from './icons';
import { Line } from './line';
import { Actions, Area, Button, Chip, MessageBar } from './parts';

export interface QueuedAccount {
  key: string;
  provider: Provider;
  name: string;
  folder: string;
}

const STEPS = ['Your accounts', 'Add or sign in', 'What they share', 'Review and apply'] as const;

const CAPABILITY_LABEL: Record<SharingCapability, string> = {
  settings: 'Settings and rules',
  tools: 'Skills, plugins and tools',
  sessions: 'Its chats in terminals and those of the main account see each other',
  chatsCrossAccount: 'Chats may write to chats on another account',
  handover: 'Chats of an account that is used up may go on here',
  otherChats: 'Claude chats in your terminals work for each other',
};

function defaultFolderFor(provider: Provider, name: string): string {
  const s = provider === 'gemini' ? geminiAccountSlug(name) : claudeAccountSlug(name);
  return provider === 'gemini' ? `~/.gemini-${s}` : `~/.claude-${s}`;
}

function accountRealFolder(a: Pick<Account, 'provider' | 'configDir'>, sharing?: AccountSharingState): string {
  if (sharing?.folder) return sharing.folder;
  if (a.provider === 'local') return shortPath(a.configDir ?? '~/.claude-local');
  return shortPath(a.configDir ?? `~/.${a.provider}`);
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

interface ShareOf {
  provider: Provider;
  isSecondary: boolean;
  sharing?: AccountSharingState;
  isQueued?: boolean;
}

// What one account shares, a line each. The disk is as the engine found it; a switch changes nothing before Apply.
function SharingLines({ of: { provider, isSecondary, sharing, isQueued }, choices: c, disabled, onChange }: { of: ShareOf; choices: AccountSharingChoices; disabled?: boolean; onChange(patch: Partial<AccountSharingChoices>): void }) {
  const claude = provider === 'claude';
  const main = claude ? '~/.claude' : '~/.gemini';
  const already = (x?: { linkedAlready: boolean }) => x?.linkedAlready && <Chip small>Linked already</Chip>;
  const git = 'In a project that both use, “git branch” still shows all branches, and with them the names of tasks.';
  return (
    <>
      <Line
        setting="separate"
        words="Keep it separate from the other accounts"
        hint={`${provider === 'local' ? 'No messages to or from other accounts, and no chats or small jobs of them' : `Its ${isSecondary ? 'files, ' : ''}chats and messages stay apart`}. ${git}`}
        about={
          provider === 'local'
            ? `No messages to or from chats on other accounts, no chats moved here, and no small jobs for it. ${git}`
            : isSecondary
              ? `Its files, chats and messages stay apart, and no chat of another account goes on here. ${git}`
              : `Its chats and messages stay apart, and no chat of another account goes on here. Accounts that use the settings or tools of ${main} go on using these files until you turn that off there. ${git}`
        }
      >
        <Switch disabled={disabled} on={c.separate} onSwitch={(separate) => onChange({ separate })} />
      </Line>
      {isSecondary && !c.separate && (
        <>
          <Line
            setting="settings"
            words={`Use the settings and rules of ${main}`}
            about={
              claude
                ? `Links settings.json, hooks and CLAUDE.md to ${main}.`
                : `Syncs allow rules and AGENTS.md, and links rules folders from ${main}. Deny and ask rules, sandbox switches and hooks from ~/.gemini always stay on.`
            }
          >
            {already(sharing?.settings)}
            <Switch disabled={disabled} on={c.settings} onSwitch={(settings) => onChange({ settings })} />
          </Line>
          <Line
            setting="tools"
            words={`Use the skills, plugins and tools of ${main}`}
            about={
              claude
                ? `Links skills, agents and plugins to ${main}. MCP servers in .claude.json stay separate.`
                : `Writes mcp_config.json and links plugins, skills and workflows folders from ${main}.`
            }
          >
            {already(sharing?.tools)}
            <Switch disabled={disabled} on={c.tools} onSwitch={(tools) => onChange({ tools })} />
          </Line>
          {claude && (
            <Line
              setting="sessions"
              words="Its chats in terminals and those of the main account see each other"
              hint="They can write to each other then, and share local sockets and keys."
              about="Links sessions to ~/.claude/sessions, so that Claude Code chats outside the app can write to each other across accounts. They then share local sockets and keys."
            >
              {already(sharing?.sessions)}
              <Switch disabled={disabled} on={c.sessions} onSwitch={(sessions) => onChange({ sessions })} />
            </Line>
          )}
        </>
      )}
      {provider !== 'local' && !c.separate && (
        <Line setting="handover" words="Chats of an account that is used up may go on here" about="With a copy of the session, or a summary where that is not possible. It turns this on for the whole app if it was off.">
          <Switch disabled={disabled} on={c.handover === true} onSwitch={(handover) => onChange({ handover })} />
        </Line>
      )}
      {claude && !isQueued && (
        <OtherChatsLine state={sharing?.otherChats} isSecondary={isSecondary} settingsOn={!c.separate && c.settings} checked={c.otherChats === true} onChange={(otherChats) => onChange({ otherChats })} />
      )}
    </>
  );
}

// The opt-in that writes the marked "My other chats" rule into the account's own CLAUDE.md, with its full text.
function OtherChatsLine({ state, isSecondary, settingsOn, checked, onChange }: {
  state: AccountSharingState['otherChats'];
  isSecondary: boolean;
  settingsOn: boolean;
  checked: boolean;
  onChange(on: boolean): void;
}) {
  // As the engine plans it: linked to the main CLAUDE.md now, or about to be (Settings and rules ticked, and it is there).
  const fromPrimary = state?.status === 'from_primary' || (isSecondary && settingsOn && state?.mainFile === true);
  const blocked = fromPrimary || state?.status === 'user_rule' || state?.status === 'unreadable';
  const file = state?.file ?? 'CLAUDE.md';
  const why = fromPrimary
    ? 'This comes from ~/.claude/CLAUDE.md with the settings and rules. Set it on the main Claude account.'
    : state?.status === 'unreadable'
      ? `${state.message ?? `Cannot read ${file}.`} Left as it is.`
      : state?.status === 'user_rule'
        ? `You have your own rule: ${file} already has a "My other chats" heading, so nothing is written.`
        : null;
  return (
    <Line
      setting="otherChats"
      words="Claude chats in your terminals work for each other"
      hint={blocked ? undefined : `Adds a marked rule to ${file}: they do read-only work for each other without asking you.`}
      about={
        blocked ? undefined : (
          <>
            Adds a marked "My other chats" rule to {file}. A Claude chat in a terminal then does read-only work that another of your chats asks for, without asking you, and still asks you for
            anything else. Turning it off removes exactly that block. Chats that are already open in a terminal read it after they restart.
            <details>
              <summary>Show the full text</summary>
              <pre className="sg-rule-text">{OTHER_CHATS_RULE_BLOCK}</pre>
            </details>
          </>
        )
      }
      below={why && <p className="note">{why}</p>}
    >
      <Switch on={!fromPrimary && checked} disabled={!state || blocked} onSwitch={onChange} />
    </Line>
  );
}

// What an account shares, in a few words.
function sharesWords(of: ShareOf, c: AccountSharingChoices): string {
  if (c.separate) return 'Kept separate';
  const uses = [c.settings && 'settings', c.tools && 'tools', c.sessions && 'open sessions'].filter(Boolean);
  if (of.isSecondary) return uses.length ? `Uses the ${uses.join(', ').replace(/, ([^,]*)$/, ' and $1')} of the main account` : 'Uses its own settings and tools';
  if (of.provider === 'grok') return 'Shares no files with other accounts';
  if (of.provider === 'codex') return 'Shares no files with other accounts';
  return of.provider === 'local' ? 'Has a folder of the app, shares no files' : 'The main account, others can use its settings';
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

/* ---------- Set up accounts ---------- */

export function SetupGuide({ model, run, onClose }: { model: Model; run: Run; onClose(): void }) {
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState<Add>('');
  const [openKey, setOpenKey] = useState<string | null | undefined>(undefined); // whose choices show; undefined: the first that has some
  const [queued, setQueued] = useState<QueuedAccount[]>([]);
  const [signingQueued, setSigningQueued] = useState<string | null>(null);
  const [chatsCrossAccount, setChatsCrossAccount] = useState<boolean>(model.app.setup?.chatsCrossAccount ?? true);
  const [choicesByKey, setChoicesByKey] = useState<Record<string, AccountSharingChoices>>(() => {
    const out: Record<string, AccountSharingChoices> = {};
    for (const a of model.accounts) out[a.id] = initialChoicesForAccount(a, model);
    return out;
  });
  // What the review shows, with what it was made from: Apply sends exactly that.
  const [reviewed, setReviewed] = useState<{ targets: SharingPlanTarget[]; chatsCrossAccount: boolean; plans: SharingPlan[] } | null>(null);
  const plans = reviewed?.plans;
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
    setReviewed(null);
    setError('');
    setStaleNote('');
    try {
      const targets = buildTargets();
      const res = (await run({ type: 'plan_sharing', targets, chatsCrossAccount }, false)) as SharingPlan[] | null;
      setReviewed(res && { targets, chatsCrossAccount, plans: res });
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
    if (!reviewed) return;
    setApplyBusy(true);
    setError('');
    setStaleNote('');
    try {
      const payload = reviewed.targets.map((target, i) => ({
        target,
        fingerprint: reviewed.plans[i]?.fingerprint ?? '',
      }));
      const res = (await run(
        { type: 'apply_sharing', plans: payload, chatsCrossAccount: reviewed.chatsCrossAccount, completeSetup: true },
        false,
      )) as ApplySharingResult | null;
      if (!res) return;
      if (!res.ok) {
        if (res.stale) {
          setReviewed({ ...reviewed, plans: res.plans });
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

  const first = stepItems.find((x) => x.sharing?.needsReview) ?? stepItems.find((x) => x.isSecondary) ?? stepItems[0];
  const shownKey = openKey === undefined ? first?.key : openKey;
  const done = !!model.app.setup?.completedAt;
  const geminiHint = (a: Account) =>
    a.provider === 'gemini' && a.configDir !== null && a.signedIn !== true && (
      <p className="note">Signed in from a terminal before? Sign in once here: the logins of further Gemini accounts live in this folder, not in your keychain.</p>
    );

  return (
    <Area className="sg" title={STEPS[step]} end={<ol className="sg-steps" aria-label="Steps">
      {STEPS.map((label, i) => (
        <li key={label}>
          <button type="button" title={label} aria-label={`Step ${i + 1}: ${label}`} aria-current={i === step ? 'step' : undefined} disabled={planLoading || applyBusy || (i === 3 && step < 3)} onClick={() => (i === 3 ? goToReview() : setStep(i as 0 | 1 | 2))}>
            {i + 1}
          </button>
        </li>
      ))}
    </ol>}>
      <div className="sg-body">
        {step === 0 && (
          <>
            <p className="note">These accounts and folders are on this Mac. Looking changes nothing.</p>
            {model.accounts.length === 0 && !model.app.setup?.unusableFolders?.length ? (
              <p>No Claude or Gemini account was found yet. Install a CLI and press Rescan, or add an account in the next step.</p>
            ) : (
              <div className="sg-list">
                {model.accounts.map((a) => {
                  const warn = model.app.setup?.accounts[a.id]?.warning;
                  return (
                    <div key={a.id}>
                      <AccountSignInRow a={a} model={model} run={run} allowSignIn={false} showFolder />
                      {warn && <MessageBar tone="needs">{warn}</MessageBar>}
                      {geminiHint(a)}
                    </div>
                  );
                })}
                {(model.app.setup?.unusableFolders ?? []).map((u) => (
                  <MessageBar key={u.folder} tone="needs">
                    <b>{u.provider === 'gemini' ? 'Gemini folder' : 'Claude folder'}</b> <code>{u.folder}</code>: {u.reason}
                  </MessageBar>
                ))}
              </div>
            )}
          </>
        )}

        {step === 1 && (
          <>
            <p className="note">Sign in, or add an account. The folder of a new one is made when you apply at the end, or when you press Sign in. A local model is added at once, in a folder of the app.</p>
            <div className="sg-list">
              {model.accounts.map((a) => (
                <div key={a.id}>
                  <AccountSignInRow a={a} model={model} run={run} allowSignIn showFolder />
                  {geminiHint(a)}
                </div>
              ))}
              {queued.map((q) => (
                <div key={q.key} className="acct-row">
                  <span className="acct-main">
                    <span className="acct-top">
                      <b>{q.name}</b> <Chip small>New</Chip>
                    </span>
                    <span className="acct-meta">
                      <span className="acct-status">
                        <code>{q.folder}</code>, not made yet
                      </span>
                    </span>
                  </span>
                  <Button type="button" disabled={signingQueued === q.key || model.offline} onClick={() => void signInQueued(q)}>
                    {signingQueued === q.key ? 'Creating…' : 'Sign in'}
                  </Button>
                  <Button type="button" disabled={signingQueued === q.key} onClick={() => setQueued((prev) => prev.filter((item) => item.key !== q.key))}>
                    Remove
                  </Button>
                </div>
              ))}
            </div>
            <AddAccountButton model={model} onAdd={setAdding} />
            {adding && <AddAccountDialog what={adding} model={model} run={run} onQueue={adding === 'grok' || adding === 'codex' ? undefined : queueAccount} onClose={() => setAdding('')} />}
          </>
        )}

        {step === 2 && (
          <>
            <p className="note">The switches show what is on disk now. Nothing changes before you have seen the list in the next step.</p>
            <Line setting="chatsCrossAccount" words="Chats may write to chats on another account" about="This counts for the chats in the app. What a work chat writes can reach a personal account.">
              <Switch on={chatsCrossAccount} onSwitch={setChatsCrossAccount} />
            </Line>
            <div className="sg-list">
              {stepItems.map((item) => {
                const c = choicesByKey[item.key] ?? (item.isQueued ? initialChoicesForQueued() : initialChoicesForAccount(item.account!, model));
                const open = shownKey === item.key;
                return (
                  <section key={item.key} className={open ? 'sg-one open' : 'sg-one'} aria-label={item.name}>
                    <div className="st-line">
                      {item.account ? <Own account={item.account} full /> : <b>{item.name}</b>}
                      <span className="cut" title={item.folder}>
                        {sharesWords(item, c)}
                      </span>
                      <Button type="button" aria-expanded={open} aria-label={open ? `Close ${item.name}` : `Change ${item.name}`} onClick={() => setOpenKey(open ? null : item.key)}>
                        {open ? 'Close' : 'Change'}
                      </Button>
                    </div>
                    {item.sharing?.warning && <MessageBar tone="needs">{item.sharing.warning}</MessageBar>}
                    {open && <SharingLines of={item} choices={c} onChange={(patch) => setChoice(item.key, patch)} />}
                  </section>
                );
              })}
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <p className="note">Nothing has been written yet. Apply makes only the changes listed here. A file that is in the way is set aside, and comes back when you turn the choice off again.</p>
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

      <Actions className="sg-foot">
        {step > 0 && (
          <Button type="button" disabled={planLoading || applyBusy} onClick={() => setStep((s) => (s - 1) as 0 | 1 | 2)}>
            Back
          </Button>
        )}
        {step === 0 && (
          <Button type="button" disabled={scanning || model.offline} onClick={() => void handleRescan()}>
            {scanning ? 'Checking…' : 'Rescan'}
          </Button>
        )}
        <span className="at-start" />
        {!done && (
          <Button type="button" onClick={() => void handleSkip()}>
            Skip for now
          </Button>
        )}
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
          <Button kind="filled" type="button" disabled={planLoading || applyBusy || !plans || model.offline} onClick={() => void handleApply()}>
            {applyBusy ? 'Applying…' : done ? 'Apply' : 'Apply and start'}
          </Button>
        )}
      </Actions>
    </Area>
  );
}

export const AddAccountButton = ({ model, onAdd }: { model: Model; onAdd(what: Provider): void }) => (
  <Choose
    menu="What to add"
    value={undefined}
    shown="Add account"
    options={[
      { value: 'claude', label: 'Claude account' },
      { value: 'gemini', label: 'Gemini account' },
      { value: 'local', label: 'Local model', note: 'Ollama or a server' },
      ...(model.app.grokOn ? [{ value: 'grok' as const, label: 'Grok account' }] : []),
      ...(model.app.codexOn ? [{ value: 'codex' as const, label: 'Codex account' }] : []),
    ]}
    onChoose={(what) => onAdd(what as Provider)}
  />
);

/* ---------- one account ---------- */


export function AccountSharingEditor({ a, model, run }: { a: Account; model: Model; run: Run }) {
  const sharing = model.app.setup?.accounts[a.id];
  const isLocal = a.provider === 'local';
  const isSecondary = !isLocal && (sharing ? sharing.isSecondary : a.configDir !== null);
  const [choices, setChoices] = useState<AccountSharingChoices>(() => initialChoicesForAccount(a, model));
  const [reviewed, setReviewed] = useState<{ choices: AccountSharingChoices; plan: SharingPlan } | null>(null); // Apply sends exactly these choices
  const plan = reviewed?.plan;
  const [busy, setBusy] = useState(false);
  const [staleNote, setStaleNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setChoices(initialChoicesForAccount(a, model));
    setReviewed(null);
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
    setReviewed(null);
    setStaleNote('');
    setError('');
  };

  const review = async () => {
    setBusy(true);
    setError('');
    setStaleNote('');
    try {
      const res = (await run({ type: 'plan_sharing', targets: [{ accountId: a.id, choices }] }, false)) as SharingPlan[] | null;
      setReviewed(res?.[0] ? { choices, plan: res[0] } : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!reviewed) return;
    setBusy(true);
    setError('');
    setStaleNote('');
    try {
      const res = (await run(
        { type: 'apply_sharing', plans: [{ target: { accountId: a.id, choices: reviewed.choices }, fingerprint: reviewed.plan.fingerprint }] },
        false,
      )) as ApplySharingResult | null;
      if (!res) return;
      if (!res.ok) {
        if (res.stale && res.plans[0]) {
          setReviewed({ ...reviewed, plan: res.plans[0] });
          setStaleNote(res.error ?? 'Files on disk changed since the preview. Review the updated list and apply again.');
        } else {
          setError(res.error ?? 'Could not apply sharing changes.');
        }
        return;
      }
      setReviewed(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // One step at a time: the choices, then what they would change, with Apply.
  return (
    <>
      {sharing && sharing.unansweredCapabilities.length > 0 && !plan && (
        <MessageBar>
          New: {sharing.unansweredCapabilities.map((c) => CAPABILITY_LABEL[c]).join(', ')}. It is off until you review it.
        </MessageBar>
      )}
      {plan ? (
        <>
          <p className="note">Nothing has been written yet. Apply makes only these changes. A file that is in the way is set aside, and comes back when you turn the choice off again.</p>
          {staleNote && (
            <MessageBar tone="needs" role="alert">{staleNote}</MessageBar>
          )}
          <PlanReviewList plans={[plan]} />
        </>
      ) : (
        <SharingLines of={{ provider: a.provider, isSecondary, sharing }} choices={choices} disabled={busy} onChange={update} />
      )}

      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}

      {plan ? (
        <Actions>
          <Button kind="filled" type="button" disabled={busy || model.offline} onClick={() => void apply()}>
            {busy ? 'Applying…' : 'Apply changes'}
          </Button>
          <Button type="button" disabled={busy} onClick={() => setReviewed(null)}>
            Back
          </Button>
        </Actions>
      ) : (
        dirty && (
          <Actions>
            <Button kind="filled" type="button" disabled={busy || model.offline} onClick={() => void review()}>
              {busy ? 'Checking…' : 'Review changes'}
            </Button>
          </Actions>
        )
      )}
    </>
  );
}

// The rules of the whole app, a project or a task while the user changes them: nothing counts before it is saved.
import { useEffect, useRef, useState } from 'react';
import type { LimitHandoverMode, Provider, RuleScope, RuleSet } from '../shared/protocol';
import { Model, accountBlocked, effectiveRules, handoverForMode } from './model';
import { rulesEqual } from './rulesHelper';
import { sameScope } from './state/reducer';
import type { Run } from './components/chat';

export const PROVIDERS: { id: Provider; name: string }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'gemini', name: 'Gemini' },
  { id: 'local', name: 'Local' },
  { id: 'grok', name: 'Grok' },
  { id: 'codex', name: 'Codex' },
];

export const blank = (scope: RuleScope): RuleSet => ({
  scope,
  allowedAccounts: null,
  allowedProviders: null,
  defaults: { accountId: null, model: null, effort: null },
  mayPublish: null,
  localFirst: null,
  askOutside: null,
  switches: null,
  maxChatAgeMinutes: null,
  handover: null,
  text: '',
});

// A list with x put in or taken out. While nothing is set here it starts from the list that counts above, and only without one
// from all: a project that allows less than now must not allow more by it.
export const inheritedOr = <T>(above: { ids: T[] } | null, all: T[]): T[] => above?.ids ?? all;
export function flipped<T>(own: T[] | null, above: { ids: T[] } | null, all: T[], x: T): T[] {
  const now = own ?? inheritedOr(above, all);
  return now.includes(x) ? now.filter((y) => y !== x) : [...now, x];
}

// Something on the Settings page that is not saved yet. save: false when it was refused, and the page says why.
export interface Unsaved {
  dirty: boolean;
  save(): Promise<boolean>;
  reset(): void;
}

// The rules were saved from elsewhere while something here is not: what the user changed stays, the rest is as it is saved
// now. sent: what this page saved itself, which the engine may have kept in its own words.
export function rebased(draft: RuleSet, was: RuleSet, now: RuleSet, sent: RuleSet | null = null): RuleSet {
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const kept = <T extends object>(d: T, w: T, n: T, s: T | null): T => {
    const keys = [...new Set([...Object.keys(n), ...Object.keys(d)])] as (keyof T)[];
    return Object.fromEntries(keys.map((k) => [k, same(d[k], w[k]) || (s && same(d[k], s[k])) ? n[k] : d[k]])) as T;
  };
  return { ...kept(draft, was, now, sent), defaults: kept(draft.defaults, was.defaults, now.defaults, sent && sent.defaults) };
}

export type RuleDraft = ReturnType<typeof useRuleDraft>;

export function useRuleDraft(model: Model, run: Run, scope: RuleScope) {
  const saved = model.app.rules.find((r) => sameScope(r.scope, scope)) ?? blank(scope);
  const [draft, setDraft] = useState(saved);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const last = useRef(saved);
  const sent = useRef<RuleSet | null>(null);
  // Start again from what is saved when the scope changes; when the engine reports new rules, what is not saved stays.
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    const [was, mine] = [last.current, sent.current];
    last.current = saved;
    sent.current = null;
    setDraft((d) => (sameScope(d.scope, saved.scope) && sameScope(was.scope, saved.scope) ? rebased(d, was, saved, mine) : saved));
    setHandoverError(null);
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = sameScope(draft.scope, scope) ? draft : saved;
  const taskId = scope.level === 'task' ? scope.taskId : null;
  const projectId = scope.level === 'project' ? scope.projectId : (model.task(taskId)?.projectId ?? null);
  const others = model.app.rules.filter((r) => !sameScope(r.scope, scope));
  // As the rules are with the unsaved draft, so that who may take over follows the accounts and providers above at once.
  const eff = effectiveRules([...others, d], projectId, taskId);
  const blocked = (a: Parameters<typeof accountBlocked>[1]) => accountBlocked(eff, a);
  const allowedIds = model.accounts.filter((a) => !blocked(a)).map((a) => a.id);
  const defaultHandoverIds = model.accounts.filter((a) => a.provider !== 'local' && !blocked(a)).map((a) => a.id);
  const taking = d.handover && d.handover.mode !== 'off' ? d.handover.accounts.filter((id) => allowedIds.includes(id)) : [];
  const set = (patch: Partial<RuleSet>) => {
    if ('handover' in patch || 'allowedAccounts' in patch || 'allowedProviders' in patch) setHandoverError(null);
    setDraft({ ...d, ...patch });
  };

  const above = effectiveRules(scope.level === 'app' ? [] : others.filter((r) => r.scope.level === 'app' || r.scope.level === 'project'), projectId, null);
  const isOn = (h: RuleSet['handover']) => !!h && h.mode !== 'off';

  return {
    scope,
    saved,
    d,
    set,
    blocked,
    taking, // the accounts that may take over, in their order
    handoverError,
    // What holds where nothing is set here.
    above,
    setMode(mode: '' | LimitHandoverMode) {
      set({ handover: handoverForMode(d.handover, mode, isOn(d.handover) || isOn(above.handover) ? allowedIds : defaultHandoverIds, above.handover) });
    },
    dirty: !rulesEqual(d, saved),
    reset() {
      setDraft(saved);
      setHandoverError(null);
    },
    async save(): Promise<boolean> {
      const on = d.handover && d.handover.mode !== 'off';
      if (on && taking.length === 0) {
        setHandoverError(
          allowedIds.length === 0
            ? 'No account is allowed here, so no chat would go on. Allow an account, or choose that they stop.'
            : 'Tick at least one account, or choose that they stop: with none ticked, no chat would go on.',
        );
        return false;
      }
      setHandoverError(null);
      const rules = on ? { ...d, handover: { ...d.handover!, accounts: taking } } : d;
      sent.current = d;
      try {
        await run({ type: 'set_rules', rules }, 'Saved. New chats follow it at once, open ones from their next turn.');
        return true;
      } catch {
        sent.current = null;
        return false;
      }
    },
  };
}

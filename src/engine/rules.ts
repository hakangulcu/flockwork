// Rules for the app's chats merge app < project < task: a lower level adds to a higher one and wins a clash.

import type { Effort, Id, LimitHandoverRule, Provider, RuleScope, RuleSet } from '../shared/protocol.js';
import { policyAccount, type PlacedPolicy } from './policy.js';

export type RuleLevel = RuleScope['level'];

export interface Ruled<T> {
  value: T;
  level: RuleLevel; // which level set it, for error messages
}

export interface MergedRules {
  allowedAccounts: Ruled<Id[]> | null;
  allowedProviders: Ruled<Provider[]> | null;
  defaults: { accountId: Id | null; model: string | null; effort: Effort | null };
  mayPublish: boolean;
  localFirst: boolean;
  askOutside: boolean;
  switches: boolean;
  maxChatAgeMinutes: Ruled<number> | null;
  handover: LimitHandoverRule | null;
  text: string;
  closed?: Partial<Record<Provider, string>>; // no rule of the user's in the window: why this provider may not work here (grok-gate.ts, codex-gate.ts)
  policy?: PlacedPolicy | null; // the company's rules for this place: they lie over all of these, and only make tighter
}

export function emptyRuleSet(scope: RuleScope): RuleSet {
  return {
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
  };
}

// `chain` is ordered from the highest level (app) to the lowest (task); missing levels are skipped.
export function mergeRules(chain: (RuleSet | undefined)[]): MergedRules {
  const merged: MergedRules = {
    allowedAccounts: null,
    allowedProviders: null,
    defaults: { accountId: null, model: null, effort: null },
    mayPublish: false,
    localFirst: false,
    askOutside: false,
    switches: true,
    maxChatAgeMinutes: null,
    handover: null,
    text: '',
  };
  const texts: string[] = [];
  for (const rules of chain) {
    if (!rules) continue;
    const level = rules.scope.level;
    if (rules.allowedAccounts) merged.allowedAccounts = { value: rules.allowedAccounts, level };
    if (rules.allowedProviders) merged.allowedProviders = { value: rules.allowedProviders, level };
    if (rules.defaults.accountId) merged.defaults.accountId = rules.defaults.accountId;
    if (rules.defaults.model) merged.defaults.model = rules.defaults.model;
    if (rules.defaults.effort) merged.defaults.effort = rules.defaults.effort;
    if (rules.mayPublish != null) merged.mayPublish = rules.mayPublish;
    if (rules.localFirst != null) merged.localFirst = rules.localFirst;
    if (rules.askOutside != null) merged.askOutside = rules.askOutside;
    if (rules.switches != null && level !== 'task') merged.switches = rules.switches;
    if (rules.maxChatAgeMinutes != null) merged.maxChatAgeMinutes = { value: rules.maxChatAgeMinutes, level };
    if (rules.handover != null) merged.handover = rules.handover;
    if (rules.text.trim()) texts.push(rules.text.trim());
  }
  merged.text = texts.join('\n');
  return merged;
}

const levelName = (level: RuleLevel, it: 'branch' | 'task'): string => (level === 'task' ? it : level);

// Why a chat on this account and provider may not be used, or null when it may. it: 'task' where a chat reads this, as chats call a
// branch so; else the user does.
export function accountRefusal(
  rules: MergedRules,
  account: Parameters<typeof policyAccount>[1],
  it: 'branch' | 'task' = 'branch',
): string | null {
  const company = policyAccount(rules.policy, account);
  if (company) return company;
  const closed = rules.closed?.[account.provider];
  if (closed) return closed;
  if (rules.allowedProviders && !rules.allowedProviders.value.includes(account.provider)) {
    return `the ${levelName(rules.allowedProviders.level, it)} rules allow only ${rules.allowedProviders.value.join(', ') || 'no'} providers, not ${account.provider}`;
  }
  if (rules.allowedAccounts && !rules.allowedAccounts.value.includes(account.id)) {
    return `the ${levelName(rules.allowedAccounts.level, it)} rules do not allow the account "${account.name}"`;
  }
  return null;
}

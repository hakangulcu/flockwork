// Pure helpers for Rules dirty detection and limit-handover account inclusion.
import type { Account, Id, Provider, RuleScope, RuleSet } from '../shared/protocol';
import { Model, accountBlocked, effectiveRules } from './model';

function normalizeRule(r: RuleSet): RuleSet {
  return {
    scope: r.scope,
    allowedAccounts: r.allowedAccounts ?? null,
    allowedProviders: r.allowedProviders ?? null,
    defaults: {
      accountId: r.defaults.accountId ?? null,
      model: r.defaults.model ?? null,
      effort: r.defaults.effort ?? null,
    },
    mayPublish: r.mayPublish ?? null,
    localFirst: r.localFirst ?? null,
    askOutside: r.askOutside ?? null,
    switches: r.switches ?? null,
    maxChatAgeMinutes: r.maxChatAgeMinutes ?? null,
    handover: r.handover ?? null,
    text: r.text ?? '',
  };
}

// True when two RuleSets have the same effective values (normalising missing/null optional fields).
export function rulesEqual(a: RuleSet | null, b: RuleSet | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(normalizeRule(a)) === JSON.stringify(normalizeRule(b));
}

export function scopeLabel(model: Model, scope: RuleScope): string {
  if (scope.level === 'app') return 'Whole app';
  if (scope.level === 'project') return model.project(scope.projectId)?.name ?? 'Project';
  return model.task(scope.taskId)?.name ?? 'Branch';
}

// Rules where limit-handover is on, this account is allowed, and it is not yet listed to take over.
// Local accounts are never suggested automatically unless the owner picks them in Rules.
export function handoverRulesMissing(model: Model, account: Pick<Account, 'id' | 'name' | 'provider'>): RuleSet[] {
  if (account.provider === 'local') return [];
  return model.app.rules.filter((r) => {
    if (!r.handover || r.handover.mode === 'off') return false;
    if (r.handover.accounts.includes(account.id)) return false;
    const projectId =
      r.scope.level === 'project'
        ? r.scope.projectId
        : r.scope.level === 'task'
          ? (model.task(r.scope.taskId)?.projectId ?? null)
          : null;
    const taskId = r.scope.level === 'task' ? r.scope.taskId : null;
    const eff = effectiveRules(model.app.rules, projectId, taskId);
    return !accountBlocked(eff, account);
  });
}

// Rules where limit-handover is on and a newly added account of `provider` would be allowed.
export function handoverRulesForNewAccount(model: Model, provider: Provider): RuleSet[] {
  if (provider === 'local') return [];
  return model.app.rules.filter((r) => {
    if (!r.handover || r.handover.mode === 'off') return false;
    const projectId =
      r.scope.level === 'project'
        ? r.scope.projectId
        : r.scope.level === 'task'
          ? (model.task(r.scope.taskId)?.projectId ?? null)
          : null;
    const taskId = r.scope.level === 'task' ? r.scope.taskId : null;
    const eff = effectiveRules(model.app.rules, projectId, taskId);
    if (eff.providers && !eff.providers.ids.includes(provider)) return false;
    if (eff.accounts) return false; // explicit allowlist: new account is not in it yet
    return true;
  });
}

export function withAccountInHandover(rule: RuleSet, accountId: Id): RuleSet {
  if (!rule.handover || rule.handover.mode === 'off' || rule.handover.accounts.includes(accountId)) return rule;
  return { ...rule, handover: { ...rule.handover, accounts: [...rule.handover.accounts, accountId] } };
}

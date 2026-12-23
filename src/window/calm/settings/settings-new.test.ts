import { expect, it } from 'vitest';
import type { AccountLimits, AppState } from '../../../shared/protocol';
import { withAccounts, type AccountsDay } from '../../demo/accounts-day';
import { makeDemo } from '../../demo/data';
import { DemoEngine } from '../../demo/engine';
import { Model } from '../../model';
import { beforeNewChat, firstStep, isNew } from './first';
import { useWords } from './use';

const app = (day: AccountsDay | null, empty = false) => {
  const data = makeDemo();
  return (new DemoEngine(0, empty, day ? withAccounts(data, day) : data) as unknown as { app: AppState }).app;
};
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

it('what is left of an account is said for what counts now: the week first, what is used up before it, a window that is over not at all', () => {
  const state = app(null);
  const a = state.accounts[0]!;
  const says = (l: Partial<AccountLimits>) => {
    state.limits = [{ accountId: a.id, weekly: null, fiveHour: null, updatedAt: inHours(0), ...l }];
    return useWords(new Model(state, {}), a).map((x) => x.replace(/ (resets|until) .*/, ' $1'));
  };
  const week = { usedPct: 60, resetsAt: inHours(50) };
  expect(says({ weekly: week, fiveHour: { usedPct: 20, resetsAt: inHours(2) } })).toEqual(['40% of the week left, resets', '80% of these 5 hours left, resets']);
  expect(says({ weekly: week, fiveHour: { usedPct: 100, resetsAt: inHours(2) } })).toEqual(['These 5 hours are used up until', expect.stringContaining('do not start by themselves'), '40% of the week left, resets']);
  const rule = { scope: { level: 'app' as const }, allowedAccounts: null, allowedProviders: null, mayPublish: null, maxChatAgeMinutes: null, text: '', defaults: { accountId: null, model: null, effort: null }, handover: { mode: 'order' as const, accounts: [a.id] } };
  const [spent, was] = [{ weekly: { usedPct: 100, resetsAt: inHours(50) }, fiveHour: { usedPct: 100, resetsAt: inHours(2) } }, state.rules];
  state.rules = [rule];
  expect(says(spent)).toEqual(['These 5 hours are used up until', 'The week is used up until', expect.stringMatching(/^Its chats go on by themselves then/)]); // "then" is the last of them
  state.rules = [rule, { ...rule, scope: { level: 'project', projectId: 'p' }, handover: { mode: 'off', accounts: [] } }];
  expect(says(spent)[2]).toMatch(/^Some of its chats go on by themselves then/);
  state.rules = was;
  expect(says({ weekly: week, fiveHour: { usedPct: 90, resetsAt: inHours(-1) } })).toEqual(['40% of the week left, resets']);
  expect(says({ weekly: week, blockedUntil: inHours(3) })[0]).toBe('Used up until'); // its vendor refused it
  expect(says({ reported: false })).toEqual(['It does not say how much is left']);
});

it('the first steps go from the account to the folder, and make room as soon as there is a chat or a project', () => {
  const at = (day: AccountsDay | null, empty = true) => {
    const model = new Model(app(day, empty), {});
    return [firstStep(model), isNew(model)];
  };
  expect(at('none')).toEqual(['install', true]);
  expect(at('out')).toEqual(['signin', true]);
  expect(at(null)).toEqual(['project', true]);
  expect(at('new-project', false)).toEqual(['chat', false]);
  expect(at('out', false)).toEqual(['signin', false]); // its chats still show
});

it('New chat asks for a folder only once an account can run it; before that it names the step that is missing', () => {
  const first = (day: AccountsDay | null, empty: boolean, offline = false) => {
    return beforeNewChat(new Model(app(day, empty), {}, new Set(), Date.now(), {}, offline));
  };
  expect([first('none', true), first('none', false)]).toEqual(['install', 'install']); // also where there are projects
  expect([first('out', true), first('out', false)]).toEqual(['signin', 'signin']);
  expect([first(null, true), first(null, false)]).toEqual(['project', 'chat']);
  expect(first('out', false, true)).toBe('chat'); // the engine is gone: nobody knows who is signed in
});

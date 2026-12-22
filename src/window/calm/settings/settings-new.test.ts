import { expect, it } from 'vitest';
import type { AccountLimits, AppState } from '../../../shared/protocol';
import { withAccounts, type AccountsDay } from '../../demo/accounts-day';
import { makeDemo } from '../../demo/data';
import { DemoEngine } from '../../demo/engine';
import { Model } from '../../model';
import { firstStep, isNew } from './first';
import { useWords } from './use';

const app = (day: AccountsDay | null, empty = false) => {
  const data = makeDemo();
  return (new DemoEngine(0, empty, day ? withAccounts(data, day) : data) as unknown as { app: AppState }).app;
};
const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

it('the use of an account is said for what counts now: the week first, what is used up before it, a window that is over not at all', () => {
  const state = app(null);
  const a = state.accounts[0]!;
  const says = (l: Partial<AccountLimits>) => {
    state.limits = [{ accountId: a.id, weekly: null, fiveHour: null, updatedAt: inHours(0), ...l }];
    return useWords(new Model(state, {}), a).map((x) => x.replace(/ again .*/, ' again'));
  };
  const week = { usedPct: 60, resetsAt: inHours(50) };
  expect(says({ weekly: week, fiveHour: { usedPct: 20, resetsAt: inHours(2) } })).toEqual(['60% of the week used, free again', '20% of these 5 hours used, free again']);
  expect(says({ weekly: week, fiveHour: { usedPct: 100, resetsAt: inHours(2) } })).toEqual(['These 5 hours are used up, free again', '60% of the week used, free again']);
  expect(says({ weekly: week, fiveHour: { usedPct: 90, resetsAt: inHours(-1) } })).toEqual(['60% of the week used, free again']);
  expect(says({ weekly: week, blockedUntil: inHours(3) })[0]).toBe('Full, free again'); // its vendor refused it
  expect(says({ reported: false })).toEqual(['Its use is not reported']);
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

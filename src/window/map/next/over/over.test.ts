import { expect, it, vi } from 'vitest';
import type { Chat, TranscriptItem } from '../../../../shared/protocol';
import { stateDay, type StateDay } from '../../../demo/map-states';
import { Model } from '../../../model';
import { overOf, stillTold, type OverActs, type Told } from './state';

const NOW = Date.parse('2026-12-22T14:00:00Z');
const actsOf = (day: StateDay) => {
  const did = vi.fn();
  const names = ['onOpenChat', 'onFullChat', 'onOpenAgent', 'onAnswer', 'onReply', 'onStop', 'onRestart', 'onMove', 'onSwitchModel', 'onRules', 'onRemove', 'onContinue'];
  const acts = { model: new Model(day.app, day.transcripts, new Set(), NOW), ...Object.fromEntries(names.map((n) => [n, (...x: unknown[]) => did(n, ...x)])) } as unknown as OverActs;
  return { did, over: (id: string) => overOf(acts, acts.model.chat(id)!)! };
};
const say = (day: StateDay, id: string, item: object) => day.transcripts[id]!.push({ chatId: id, seq: 99, at: new Date(NOW).toISOString(), item: item as TranscriptItem });
const press = (over: ReturnType<ReturnType<typeof actsOf>['over']>, label: string) => over.presses.find((p) => p.label === label)!.go();

it('Allow and Deny reach the chat whose card they stand on, for the request that it shows, with all that is known of it', () => {
  const day = stateDay('long', NOW);
  day.app.chats = day.app.chats.map((c): Chat => (c.id === 's' ? { ...c, state: 'needs_permission', step: null } : c));
  say(day, 's', { type: 'permission_request', requestId: 'other', tool: 'Bash', input: { command: 'ls' } });
  const { did, over } = actsOf(day);
  const first = over('u');
  expect(first).toMatchObject({ tone: 'asks', of: 2, pending: { requestId: 'r1' }, place: 'Shop · Receipts, in packages/print, on task/receipts', facts: ['Deletes dist/receipts-old', 'The app cannot tell all that this does.'] });
  press(first, 'Allow');
  press(over('s'), 'Deny');
  expect(did.mock.calls).toEqual([['onAnswer', 'u', 'r1', true], ['onAnswer', 's', 'other', false]]);
});

it('a chat at its limit says what is used up until when, and that it goes on by itself only where the rules let it', () => {
  const day = stateDay('limit', NOW);
  expect(actsOf(day).over('q')).toMatchObject({ tone: 'limit', text: expect.stringMatching(/^Gemini is used up until .+\. Write to it then: it does not start by itself\.$/), notes: ['One message waits for it.'] });
  day.app.rules = day.app.rules.map((r) => ({ ...r, handover: { mode: 'order', accounts: ['acc-work'] } }));
  const { did, over } = actsOf(day);
  expect(over('q').text).toMatch(/^Gemini is used up until .+\. It goes on by itself then, or sooner/);
  day.app.chats = day.app.chats.map((c) => (c.id === 's' ? { ...c, limitModel: 'fable' } : c));
  expect(actsOf(day).over('s').text).toMatch(/^Fable on Claude Work is used up until /);
  press(over('q'), 'Move to Claude Work');
  expect(did).toHaveBeenCalledWith('onMove', 'q', 'acc-work');
});

it('what he answered goes once another question stands there, or the chat waits for something else', () => {
  const chat = (x: Partial<Chat>) => ({ state: 'needs_permission', ...x }) as Chat;
  const told: Told = { text: 'Allow', at: NOW, of: 'r1', state: 'needs_permission' };
  const still = (c: Partial<Chat>, open?: string) => stillTold(told, chat(c), open, NOW + 1000);
  expect([still({}), still({}, 'r1'), still({}, 'r2'), still({ state: 'asked_you' }), still({ screenWaits: 'x' } as Partial<Chat>)]).toEqual([true, true, false, false, false]);
});

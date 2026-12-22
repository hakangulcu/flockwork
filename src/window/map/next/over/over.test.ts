import { expect, it, vi } from 'vitest';
import type { Chat, TranscriptItem } from '../../../../shared/protocol';
import { stateDay, type StateDay } from '../../../demo/map-states';
import { Model } from '../../../model';
import { overOf, type OverActs } from './state';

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

it('a chat at its limit says that it goes on by itself only where the rules let it', () => {
  const day = stateDay('limit', NOW);
  expect(actsOf(day).over('q')).toMatchObject({ tone: 'limit', text: expect.stringContaining('the app starts nothing by itself'), notes: ['One message waits in it.'] });
  day.app.rules = day.app.rules.map((r) => ({ ...r, handover: { mode: 'order', accounts: ['acc-work'] } }));
  const { did, over } = actsOf(day);
  expect(over('q').text).toContain('goes on by itself');
  press(over('q'), 'Move to Claude Work');
  expect(did).toHaveBeenCalledWith('onMove', 'q', 'acc-work');
});

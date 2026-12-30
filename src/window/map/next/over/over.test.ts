import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { APP_QUIT } from '../../../../shared/cuts';
import type { Chat, Task, TranscriptItem } from '../../../../shared/protocol';
import { countOf, waitsForHim } from '../../../counts';
import { stateDay, type StateDay } from '../../../demo/map-states';
import { Model, troubleOf } from '../../../model';
import { wantsTerminal } from '../../../state/opened';
import { onCard, type OnCard } from '../hands';
import { offersBy } from '../hands/Offer';
import { overChat } from './Over';
import { overOf, stillTold, type OverActs, type Told } from './state';

const sight = vi.hoisted(() => ({ whole: false })); // whether he can read a text to its end
vi.mock('../../../components/useCut', () => ({ useCut: () => [() => {}, !sight.whole] }));

const NOW = Date.parse('2026-12-22T14:00:00Z');
const actsOf = (day: StateDay) => {
  const did = vi.fn();
  const names = ['onOpenChat', 'onFullChat', 'onOpenAgent', 'onAnswer', 'onReply', 'onTrust', 'onStop', 'onRestart', 'onMove', 'onSwitchModel', 'onRules', 'onRemove', 'onContinue'];
  const acts = { model: new Model(day.app, day.transcripts, new Set(), NOW), ...Object.fromEntries(names.map((n) => [n, (...x: unknown[]) => did(n, ...x)])) } as unknown as OverActs;
  return { did, acts, over: (id: string) => overOf(acts, acts.model.chat(id)!)! };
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

it('a card gives up to two short answers, a press on one is the answer; what is longer, cut or has a second line opens the side and never allows', () => {
  const day = stateDay('asks', NOW);
  const { did, over } = actsOf(day);
  const { question, options } = over('q').ask!.questions[0]!;
  expect(over('q').presses.map((p) => p.label)).toEqual(options.map((o) => o.label));
  press(over('q'), options[1]!.label);
  for (const more of [{ multiSelect: true }, { options: [options[0]!, { ...options[1]!, description: 'Auch in alten Kopien' }] }, { options: [...options, { label: 'Weder noch', description: '' }] }, { options: [{ label: 'Nur in der Kopie, die der Kunde bekommt', description: '' }] }]) {
    const other = stateDay('asks', NOW);
    say(other, 'q', { type: 'question', requestId: 'q2', questions: [{ question, options, header: '', multiSelect: false, ...more }] });
    other.transcripts['q'] = other.transcripts['q']!.filter((e) => (e.item as { requestId?: string }).requestId !== 'q1');
    expect(actsOf(other).over('q').presses.map((p) => p.label)).toEqual(['Answer']);
  }
  const { cut } = over('u');
  expect(cut.map((p) => p.label)).toEqual(['Read all of it', 'Do not allow']);
  for (const p of [...cut, ...over('q').cut]) void p.go();
  expect(did.mock.calls).toEqual([['onReply', 'q', 'q1', { [question]: options[1]!.label }], ['onOpenChat', 'u'], ['onAnswer', 'u', 'r1', false], ['onOpenChat', 'q']]);
});

it('folded, a question is only read there: what it asks in few words, with nothing on it that answers; one that asks nothing keeps its buttons', () => {
  const day = stateDay('asks', NOW);
  say(day, 's', { type: 'permission_request', requestId: 'c', tool: 'Bash', input: { command: 'npm run docs:check', description: 'Check the links in the text' } });
  day.app.chats = day.app.chats.map((c): Chat => (c.id === 's' ? { ...c, state: 'needs_permission', step: null } : c));
  const html = (id: string, folded: boolean, on = day) => renderToStaticMarkup(createElement(Fragment, null, overChat(actsOf(on).acts, id, folded)));
  expect(html('s', false)).toContain('<button');
  const [command, question] = [html('s', true), html('q', true)];
  expect(command).toContain('>Wants to run a command: Check the links in the text<');
  expect(question).toContain(`>${actsOf(day).over('q').text}<`);
  for (const x of [command, question]) expect(x).not.toMatch(/<(button|a|input)|tabindex/i);
  expect(html('u', true, stateDay('failed', NOW))).toContain('Restart');
});

it('a chat that the quit of the app cut off says what happened, also to a screen reader, and its button only opens it', () => {
  const day = stateDay('asks', NOW);
  say(day, 's', { type: 'note', text: APP_QUIT });
  day.app.chats = day.app.chats.map((c): Chat => (c.id === 's' ? { ...c, state: 'finished_unread', unread: true, step: null } : c));
  const { acts, over, did } = actsOf(day);
  const html = (folded: boolean) => renderToStaticMarkup(createElement(Fragment, null, overChat(acts, 's', folded)));
  const what = 'The app quit in the middle of its turn. Your last message may not have been handled.';
  expect(over('s')).toMatchObject({ tone: 'asks', word: '', text: what, pending: null });
  expect(html(false)).toMatch(/aria-label="[^"]+ was cut off"/);
  expect(html(true)).toBe(`<div class="ov" data-is="asks"><p class="ov-text ov-folded">${what}</p></div>`);
  expect(over('s').presses.map((p) => [p.is, p.label])).toEqual([['main', 'Open the chat']]);
  press(over('s'), 'Open the chat');
  expect(did.mock.calls).toEqual([['onOpenChat', 's']]);
});

it('one chat of a project asks for his trust in all of it, with the folder whole, and gives the button only for what he can read', () => {
  const day = stateDay('asks', NOW);
  const asks = (id: string, first: boolean): Chat => ({ ...day.app.chats.find((c) => c.id === id)!, state: 'working', step: null, asksTrust: { since: new Date(NOW).toISOString(), first }, screenWaits: first ? 'Trust the project Shop?' : null });
  day.app.projects = day.app.projects.map((p) => ({ ...p, name: 'Shop', repoPath: '/Users/demo/code/a folder/shop' }));
  day.app.chats = day.app.chats.map((c) => (c.id === 's' ? asks('s', true) : c.id === 'u' ? asks('u', false) : c));
  const html = (id: string, folded = false) => renderToStaticMarkup(createElement(Fragment, null, overChat(actsOf(day).acts, id, folded)));
  for (const text of ['Trust the project Shop?', '/Users/demo/code/a folder/shop', 'files in this folder can run code without asking you', 'for the 2 chats that wait and all later ones']) expect(html('s')).toContain(text);
  const buttons = () => [...html('s').matchAll(/<button[^>]*>([^<]*)/g)].map((m) => m[1]);
  expect(buttons()).toEqual(['See what it asks']);
  sight.whole = true;
  expect(buttons()).toEqual(['Trust', 'See what it asks']);
  sight.whole = false;
  expect(html('s', true)).toBe('<div class="ov" data-is="asks"><p class="ov-text ov-folded">Trust the project Shop?</p></div>');
  expect(html('u')).toBe('');
});

it('a chat whose CLI asks in its terminal says so, and its button leads into that', () => {
  const day = stateDay('asks', NOW);
  day.app.chats = day.app.chats.map((c): Chat => (c.id === 's' ? { ...c, state: 'starting', step: null, screenWaits: 'It has not started yet.' } : c));
  const { did, over } = actsOf(day);
  expect(over('s')).toMatchObject({ tone: 'asks', word: 'Waits in its terminal', text: 'It has not started yet.' });
  press(over('s'), 'Open its terminal');
  expect(did.mock.calls).toEqual([['onOpenChat', 's']]);
  expect([wantsTerminal('s'), wantsTerminal('s')]).toEqual([true, false]); // the keys go there once
});

it('a chat at its limit says what is used up until when, and that it goes on by itself only where the rules or Night mode let it', () => {
  const day = stateDay('limit', NOW);
  expect(actsOf(day).over('q')).toMatchObject({ tone: 'limit', text: expect.stringMatching(/^Gemini is used up until .+\. Write to it then: it does not start by itself\.$/), notes: ['One message waits for it.'] });
  const night = { ...day, app: { ...day.app, night: { since: new Date(NOW).toISOString(), asks: 0, let: [] } } };
  expect(actsOf(night).over('q').text).toMatch(/^Gemini is used up until .+\. It goes on by itself then\. The app must be open then\.$/); // on no other account
  day.app.rules = day.app.rules.map((r) => ({ ...r, handover: { mode: 'order', accounts: ['acc-work'] } }));
  const { did, over } = actsOf(day);
  expect(over('q').text).toMatch(/^Gemini is used up until .+\. It goes on by itself then, or sooner/);
  day.app.chats = day.app.chats.map((c) => (c.id === 's' ? { ...c, limitModel: 'fable' } : c));
  expect(actsOf(day).over('s').text).toMatch(/^Fable on Claude Work is used up until /);
  press(over('q'), 'Move to Claude Work');
  expect(did).toHaveBeenCalledWith('onMove', 'q', 'acc-work');
});

it('a silent chat keeps Stop and says only what it did last, a failed one says beside Restart what that does', () => {
  const day = stateDay('failed', NOW);
  const { did, over } = actsOf(day);
  expect(over('s')).toMatchObject({ tone: 'silent', word: '', text: 'Last: npm test' });
  press(over('s'), 'Stop');
  expect(over('u')).toMatchObject({ tone: 'failed', beside: 'keeps its work, waits for you', notes: [] });
  press(over('u'), 'Restart');
  expect(did.mock.calls).toEqual([['onStop', 's'], ['onRestart', 'u']]);
  // He has looked at it: no number counts it, so no card says that it waits.
  const seen = { ...actsOf(day).acts, model: new Model(day.app, day.transcripts, new Set(), NOW, {}, false, [troubleOf(day.app.chats.find((c) => c.id === 'u')!)!]) };
  expect([waitsForHim(seen.model, seen.model.chat('u')!), overOf(seen, seen.model.chat('u')!)!.beside]).toEqual([false, 'keeps its work']);
});

it('what he answered goes once another question stands there, or the chat waits for something else', () => {
  const chat = (x: Partial<Chat>) => ({ state: 'needs_permission', ...x }) as Chat;
  const told: Told = { text: 'Allow', at: NOW, of: 'r1', state: 'needs_permission' };
  const still = (c: Partial<Chat>, open?: string) => stillTold(told, chat(c), open, NOW + 1000);
  expect([still({}), still({}, 'r1'), still({}, 'r2'), still({ state: 'asked_you' }), still({ screenWaits: 'x' } as Partial<Chat>)]).toEqual([true, true, false, false, false]);
});

it('a suggested task stands on the card of the chat that suggested it, the oldest first, and never beside anything else that waits there', () => {
  const day = stateDay('asks', NOW);
  const task = (id: string, by: string, min: number, x: Partial<Task> = {}): Task => ({ id, projectId: day.app.chats[0]!.projectId, name: `Task ${id}`, status: 'suggested', baseBranch: 'main', suggestedBy: by, reason: null, createdAt: new Date(NOW - min * 60_000).toISOString(), ...x }) as Task;
  const card = (id: string, x: { folded?: boolean; starting?: string; ready?: string; chat?: Partial<Chat> } = {}) => {
    const on = { ...day, app: { ...day.app, chats: day.app.chats.map((c) => (c.id === id ? { ...c, ...x.chat } : c)) } };
    const { acts } = actsOf(on);
    const all = { acts, offered: offersBy(countOf(acts.model).tasks), offers: { starting: new Set([x.starting ?? '']), onStart: vi.fn(), onDismiss: vi.fn() }, ready: new Map(x.ready ? [[id, x.ready]] : []) } as unknown as OnCard;
    return renderToStaticMarkup(createElement(Fragment, null, onCard(all, id, x.folded ?? false)));
  };
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)/g)].map((m) => m[1]);
  day.app.tasks = [task('two', 's', 5), task('one', 's', 9, { reason: '**Two** lines:\n\n1. here', night: { did: 'outside', at: '' } }), task('u', 'u', 3)];
  const rests: Partial<Chat> = { state: 'idle', step: null };

  const html = card('s', { chat: rests });
  expect(buttons(html)).toEqual(['Start', 'Dismiss', 'Look at it']);
  for (const words of ['Suggests a branch, 1 of 2', 'Task one', 'Two lines:', 'because its words came from outside this Mac.']) expect(html).toContain(words);
  expect(card('s', { chat: rests, starting: 'one' })).toMatch(/disabled=""[^>]*>Starting…<.*disabled=""[^>]*>Dismiss</);

  expect(card('u')).toContain('data-is="asks"');
  for (const x of [{}, { folded: true }, { chat: { state: 'crashed' } }, { chat: { state: 'account_limit' } }, { chat: { state: 'stopped' } }] as const) expect(card('u', x)).not.toMatch(/Start<|Suggests/);
  // Another chat holds the question whether he trusts the project, or its own task is ready to merge.
  expect(card('s', { chat: { state: 'working', step: null, asksTrust: { since: '', first: false } } })).toBe('');
  expect(card('s', { chat: rests, ready: 'one' })).not.toContain('Suggests');
});

it('gives no answer while both are being made: a press would end that, and the card does not say so', () => {
  const day = stateDay('asks', NOW);
  const { over } = actsOf(day);
  const { requestId } = over('q').ask!;
  day.app.chats = day.app.chats.map((c): Chat => (c.id === 'q' ? { ...c, both: { requestId, can: true, making: { since: new Date(NOW).toISOString(), step: 'task' } } } : c));
  expect(actsOf(day).over('q')).toMatchObject({ tone: 'asks', notes: ['Making the second branch…'], presses: [], cut: [] });
});

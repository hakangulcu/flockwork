import { expect, it } from 'vitest';
import type { AppState, Chat, ChatBoth, FinishBlocker, TaskPair, TrailSummary, UserQuestion } from '../../shared/protocol';
import { QUESTION, withBothDay } from '../demo/both-day';
import { makeDemo } from '../demo/data';
import { Model } from '../model';
import { askedOf, called, closes, howBoth, keyOf, lastOf, leftWords, orOther, otherOf, pairOf, pairOfWho, refusal, rowOf, saidSince, saysBoth, sinceThen, standing, standsOf, turned, warned, type Asked, type RowSays } from './words';

const NOW = Date.parse('2026-12-24T20:00:00Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const dayOf = (which: string): AppState => {
  const first = withBothDay(makeDemo(NOW), which, NOW).events[0]!;
  return first.type === 'snapshot' ? first.state : (undefined as never);
};
const modelOf = (state: AppState, offline = false) => new Model(state, {}, new Set(), NOW, undefined, offline);
const change = (state: AppState, id: string, x: Partial<Chat>): AppState => ({ ...state, chats: state.chats.map((c) => (c.id === id ? { ...c, ...x } : c)) });

const ask = (...labels: string[]): UserQuestion[] => [{ header: '', question: 'How?', multiSelect: false, options: labels.map((label) => ({ label, description: '' })) }];
const TWO = ask('Dialog (Recommended)', 'Side panel');
const FOUR = ask('Dialog (Recommended)', 'Side panel', 'A small list under the icon', 'Nothing');
const has = (x: Omit<ChatBoth, 'requestId'> | null, setup = 'npm ci'): Asked => ({ both: x && { requestId: QUESTION, ...x }, writes: true, setup, tokens: 119_600 });
const making = (step: NonNullable<ChatBoth['making']>['step'], setup?: string) => rowOf(TWO, has({ can: true, making: { since: at(1), step } }, setup), null)!;
const COST = 'A copy of this chat reads about 120k tokens again, then two chats use your limits.';

it('says what both answers cost before every press that builds, and builds the upper one here', () => {
  expect(rowOf(TWO, has({ can: true }), null)).toMatchObject({ title: 'Build both, then choose', line: COST, press: 'go', two: ['Dialog (Recommended)', 'Side panel'] });
  // Not known, or so few that it would be 0k: no number.
  for (const tokens of [null, 0, 400]) expect(rowOf(TWO, { ...has({ can: true }), tokens }, null)!.line).toBe('A copy of this chat reads the whole talk again, then two chats use your limits.');
  // Of more than two the first press builds nothing: he says which two, and the names stand there once he did.
  expect(rowOf(FOUR, has({ can: true }), null)).toMatchObject({ title: 'Build two of them, then choose', press: 'choose', two: null });
  const picked = (...labels: string[]) => rowOf(FOUR, has({ can: true }), labels)!;
  expect([picked(), picked('Side panel')].map((r) => [r.title, r.press, r.line === COST])).toEqual([['Choose two answers', null, false], ['“Side panel” and one more', null, false]]);
  expect(picked('Side panel', 'Dialog (Recommended)')).toMatchObject({ title: 'Build “Dialog” and “Side panel”', line: COST, press: 'go', two: ['Dialog (Recommended)', 'Side panel'] });
});

it('stands only where both can be built, and says why not only when that passes by itself', () => {
  const why = (w: ChatBoth['why']) => rowOf(TWO, has({ can: false, why: w, says: '"Reviewer" is still at work.' }), null);
  for (const w of ['busy', 'agents', 'account'] as const) expect(why(w)).toMatchObject({ press: null, line: 'Not yet: "Reviewer" is still at work.' });
  for (const w of ['provider', 'coder', 'parts', 'options', 'pair', 'trust', 'session', 'rules'] as const) expect(why(w)).toBeNull();
  const can = has({ can: true });
  for (const q of [[...TWO, ...TWO], [{ ...TWO[0]!, multiSelect: true }], ask('Yes'), ask('Same', 'Same')]) expect(rowOf(q, can, null)).toBeNull();
  // The engine has not looked yet: the row has its place already where it will say more.
  expect(rowOf(TWO, has(null), null)).toMatchObject({ press: null, line: '' });
  const soon = (state: AppState, id = 'b-one') => rowOf(TWO, askedOf(modelOf(state), state.chats.find((c) => c.id === id)!, QUESTION), null);
  expect(soon(dayOf('soon'))).not.toBeNull();
  expect(soon(change(dayOf('soon'), 'b-one', { isCoder: false }))).toBeNull();
  expect(soon(change(dayOf('soon'), 'b-one', { accountId: 'acc-gemini' }))).toBeNull();
  expect(soon(dayOf('again'), 'b-two')).toBeNull(); // one of two already
  // What the engine said of another question is not about this one.
  expect(askedOf(modelOf(dayOf('ask')), dayOf('ask').chats.find((c) => c.id === 'b-one')!, 'later').both).toBeNull();
});

it('says each step while the second task is made, and lets an answer end it until both get theirs', () => {
  expect(making('task').line).toBe('npm ci runs in its folder. An answer above ends this.');
  expect(making('task', '').line).toBe('It gets its own folder. An answer above ends this.');
  expect([making('files'), making('chat'), making('answer')].map((r) => [r.press, !!r.shut])).toEqual([[null, false], [null, false], [null, true]]);
  expect(making('answer').line).toBe('Both get their answer now.');
  expect(rowOf(TWO, has({ can: true }), null, true)).toMatchObject({ is: 'making', press: null }); // he pressed, and the engine did not say anything yet
  expect(rowOf(TWO, has({ can: true, failed: { at: at(1), says: 'npm ci ended with code 1 in its folder.' } }), null)).toMatchObject({ bad: 'Not made, and nothing was answered:', line: 'npm ci ended with code 1 in its folder.', cost: COST, press: 'go' });
  // The reason stays there also when it cannot be done now, or not any more.
  const failed = { at: at(1), says: 'npm ci ended.' };
  for (const [why, cost] of [['busy', 'Not yet: Busy.'], ['session', undefined]] as const) expect(rowOf(TWO, has({ can: false, why, says: 'Busy.', failed }), null)).toMatchObject({ line: 'npm ci ended.', cost, press: null });
});

it('takes no press that was meant for another state or for other answers', () => {
  const failed = { at: at(1), says: 'npm ci ended.' };
  const rows = [rowOf(TWO, has({ can: true }), null), rowOf(TWO, has({ can: true, failed }), null), rowOf(TWO, has({ can: false, why: 'busy', says: 'Busy.' }), null), rowOf(FOUR, has({ can: true }), null), rowOf(FOUR, has({ can: true }), ['Side panel', 'Nothing']), rowOf(FOUR, has({ can: true }), ['Side panel', 'Dialog (Recommended)'])] as RowSays[];
  expect(new Set(rows.map(keyOf)).size).toBe(rows.length);
});

it('ticks two at most, and a second press takes one off', () => {
  const two = ['a', 'b'].reduce(turned, [] as readonly string[]);
  expect(turned(two, 'c')).toEqual(['a', 'b']);
  expect(turned(turned(two, 'a'), 'c')).toEqual(['b', 'c']);
});

it('calls an answer by its own words, in one line, and shows what is hidden in them', () => {
  expect([called('Dialog (Recommended)'), called('Pencere\n (Önerilen)'), called('A (Recommended) one')]).toEqual(['Dialog', 'Pencere', 'A (Recommended) one']);
  expect(called('Side\u202e panel')).not.toContain('\u202e');
  expect(orOther('A name that is much longer than it has room')).toBe('the other one');
  expect(lastOf('The cart opens from the header now. Dialog or side panel?')).toBe('Dialog or side panel?');
});

it('says of a warning in one of the two that it is from before the question, where it is', () => {
  const by = (min: number, agent?: string) => ({ by: { chatId: 'c', agent }, at: at(min) });
  expect([warned('Dialog', [by(9, 'Review')], at(5)), warned('Dialog', [by(9), by(1)], at(5))]).toEqual(['You may not have heard: a warning of an agent of Dialog, from before the question', 'You may not have heard: 2 warnings in Dialog']);
  const did = { what: 'It took out a test.', at: at(1) };
  expect([warned('Dialog', [did], at(5)), warned('Dialog', [did, by(9)], at(5))]).toEqual(['You may not have heard: something that was done in Dialog', 'You may not have heard: 2 things in Dialog']);
});

it('goes with whoever writes the code now, also when another chat took over', () => {
  const over = { ...dayOf('rest').tasks.find((t) => t.id === 'b-cart')!, coderChatId: 'b-lead' };
  expect([pairOfWho(over, 'b-one'), pairOfWho(over, 'b-lead')?.here]).toEqual([null, 'Dialog (Recommended)']);
});

it('says before the press on Keep what stops with the other one, in each of its states', () => {
  const says = (state: AppState, no: 0 | 1) => closes(otherOf(modelOf(state), pairOf(modelOf(state), state.tasks.find((t) => t.id === 'b-cart'))![no]));
  expect(says(dayOf('rest'), 1)).toBe('Closes Side panel: its chat stops and its folder goes. In git its branch stays. Nothing is merged.');
  expect(says(dayOf('rest'), 0)).toBe('Closes Dialog: its 2 chats stop and its folder goes. In git its branch stays. Nothing is merged.');
  expect(says(dayOf('half'), 1)).toBe('Side panel is still at work: it is stopped, and its folder goes. In git its branch stays. Nothing is merged.');
  expect(says(dayOf('turkish'), 1)).toMatch(/^Closes the other one: its chat stops/);
  // Of three chats one was stopped before and one is open elsewhere: Finish stops the third.
  const first = dayOf('rest');
  const more = first.chats.find((c) => c.id === 'b-lead')!;
  expect(says({ ...change(first, 'b-one', { state: 'stopped' }), chats: [...change(first, 'b-one', { state: 'stopped' }).chats, { ...more, id: 'x', found: 'terminal' }] }, 0)).toMatch(/^Closes Dialog: its chat stops and/);
  // What names files or commits is work that would be lost.
  const b = (items: string[]): FinishBlocker => ({ text: 'x', items, fix: '' });
  const other = { name: 'Side panel', works: false, chats: 1 };
  expect([[b(['a.ts'])], [b([])]].map((x) => refusal({ name: 'Dialog' }, other, x).title)).toEqual(['Nothing is closed yet: Side panel has work that is nowhere else', 'Nothing is closed yet: Side panel cannot be closed now']);
});

it('says of the two together first what needs him', () => {
  const how = (which: string) => {
    const m = modelOf(dayOf(which));
    return howBoth(pairOf(m, m.task('b-cart2'))!.map((t) => standsOf(m.chat(t.coderChatId))));
  };
  expect(['work', 'half', 'again', 'bad', 'rest'].map(how)).toEqual(['both at work', 'one at work', 'one asks you', 'one failed', 'Look at both']);
});

it('says "Both are finished" only when neither asks and git knows of no half that changed nothing, else each half by itself', () => {
  const [a, b] = dayOf('rest').tasks.filter((t) => t.pair) as { pair: TaskPair }[];
  const says = (changed: TaskPair['changed'], asks = false) => saysBoth([{ name: 'Dialog', is: standing(a!, 'rests', false) }, { name: 'Side panel', is: standing({ pair: { ...b!.pair, changed } }, 'rests', asks) }]);
  const some = b!.pair.changed;
  expect([says(some), says(undefined)]).toEqual(Array(2).fill('Both are finished: Dialog and Side panel.')); // git has not said anything yet
  expect(says(some, true)).toBe('Dialog is finished. Side panel ended with a question.');
  expect(says({ files: [] })).toBe('Dialog is finished. Side panel changed nothing.');
  expect(standing({ pair: { ...b!.pair, changed: { files: [] } } }, 'works', false)).toBe('works');
});

it('counts only checks and words from after the question, and names what did not come along', () => {
  const s = { checks: [{ at: at(9) }, { at: at(1) }] } as TrailSummary;
  expect(sinceThen(s, at(5)).checks).toEqual([{ at: at(1) }]);
  const said = (min: number) => saidSince({ words: { said: { text: 'It stands.', at: at(min) } } } as Chat, at(5));
  expect([said(9), said(1)]).toEqual(['', 'It stands.']);
  const lacks = (left: string[], x = {}) => leftWords({ left, ...x });
  expect([lacks([]), lacks(['.env']), lacks(['.env', 'a', 'data/'], { leftMore: 17 })]).toEqual(['', '.env is not in its folder: git ignores it, or the app leaves it out.', '.env and 19 more are not in its folder, or not whole: git ignores them, or the app leaves them out.']);
  expect([lacks([], { leftUnknown: true }), lacks(['.env'], { leftUnknown: true })]).toEqual([expect.stringMatching(/^The app could not see whether/), expect.stringMatching(/There can be others/)]);
});

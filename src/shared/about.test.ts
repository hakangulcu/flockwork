import { expect, it } from 'vitest';
import { ownWordsOf } from './about.js';
import { wordsOf } from './map-data.js';
import type { Message } from './protocol.js';

let n = 0;
const msg = (text: string, more: Partial<Message> = {}): Message => ({ id: `m${++n}`, from: 'lead', to: 'gem', kind: 'ask', text, replyTo: null, status: 'delivered', reason: null, at: new Date(Date.UTC(2026, 11, 1, 9, n)).toISOString(), ...more });
const RULES = 'You are a careful reader. Answer from this note only, in ten\nlines at most. Do not change files.';
const own = (texts: string[], more: Partial<Message> = {}) => {
  const all = texts.map((t) => msg(t, more));
  return all.map((m) => ownWordsOf(m, all));
};

it('begins a message with the first sentence that its sender did not put at the beginning of others', () => {
  expect(own([
    `/plan ${RULES}\n\nTask: Does the rounding lose a cent? Say where.`,
    `/plan ${RULES}\n\n## The basket\n\nWhich of the two totals is right?`,
    `/plan ${RULES} Question: Is the tax added twice?`,
    `${RULES} Be brief. **Goal:** Find what slows the search down.`, // one sentence more in between
  ])).toEqual(['Does the rounding lose a cent? Say where.', 'Which of the two totals is right?', 'Is the tax added twice?', 'Be brief. **Goal:** Find what slows the search down.']);
  // A slash command goes also from the first one that a chat writes; a path is none.
  expect(own(['/plan Check the login page.', '/src/login.ts has a bug in it.'])).toEqual(['Check the login page.', '/src/login.ts has a bug in it.']);
});

it('leaves a message as it is where nothing of its own would be left, and never takes from an answer or a short yes', () => {
  const whole = [`/plan ${RULES}`, `/plan ${RULES} Go on.`, `/plan ${RULES} Task: the search page`];
  expect(own(whole)).toEqual([whole[0], whole[1], 'the search page']);
  // The same text twice is one message sent again, not a beginning.
  expect(own([`${RULES} Is it fast?`, `${RULES} Is it fast?`])).toEqual([`${RULES} Is it fast?`, `${RULES} Is it fast?`]);
  const yes = ['Yes. Merge the search first.', 'Yes. Leave the basket alone.'];
  expect(own(yes)).toEqual(yes);
  const answers = [`${RULES} It is right.`, `${RULES} It is wrong.`];
  expect(own(answers, { kind: 'answer' })).toEqual(answers);
  const others = [msg(`${RULES} Is it fast?`), msg(`${RULES} Is it safe?`, { from: 'another' })]; // of two senders
  expect(others.map((m) => ownWordsOf(m, others))).toEqual(others.map((m) => m.text));
});

it('says on the map what a message is about, and what its sender wrote for the user where there is such a line', () => {
  const all = [msg(`/plan ${RULES} Is the tax added twice?`), msg(`/plan ${RULES} Which total is right?`), msg(`/plan ${RULES} Is it safe?`, { summary: 'Asks about safety' })];
  expect(all.map((m) => wordsOf(m, all))).toEqual(['Is the tax added twice?', 'Which total is right?', 'Asks about safety']);
  expect(wordsOf(all[0]!, [all[0]!])).toBe('You are a careful reader.'); // as long as it is the only one
});

import { expect, test } from 'vitest';
import { AgyChoice } from './gemini-choice.js';

test('what agy names before it has settled is no choice, and a wrong value corrects itself without a key', () => {
  let now = 0;
  const at = (ms: number, choice: AgyChoice, model: string, mode: string, lastKey = 0) => ((now = ms), choice.see({ model, effort: 'high', mode }, lastKey));
  const start = { model: 'Neon', effort: 'high', mode: 'auto' as const };

  let chat = new AgyChoice(start, () => now);
  expect(at(1_000, chat, 'Other', 'default', 900)).toBeNull(); // a key of the user's or not
  expect(at(7_000, chat, 'Neon', 'auto')).toBeNull();
  expect(at(8_000, chat, 'Neon', 'default', 7_900)).toEqual({ permissionMode: 'manual' });
  expect(at(20_000, chat, 'Neon', 'auto')).toEqual({}); // nobody chose that
  expect(at(21_000, chat, 'Neon', 'plan', 20_900)).toEqual({});
  expect(at(22_000, chat, 'Neon', 'auto', 21_900)).toEqual({ permissionMode: 'auto' });

  now = 0;
  chat = new AgyChoice(start, () => now);
  expect(at(11_000, chat, 'Other', 'default')).toEqual({ model: { id: 'Other', label: 'Other' }, permissionMode: 'manual' }); // so it is
  expect(at(60_000, chat, 'Neon', 'auto')).toEqual({ model: { id: 'Neon', label: 'Neon' }, permissionMode: 'auto' });

  now = 0;
  chat = new AgyChoice({ ...start, mode: 'manual' }, () => now);
  expect(at(1_000, chat, 'Neon', 'auto')).toBeNull();
  expect(at(11_000, chat, 'Neon', 'auto')).toEqual({}); // not without a key

  // The user has chosen to be asked, in the app, and that waits for the restart: agy's own way there and back undoes nothing.
  now = 0;
  chat = new AgyChoice(start, () => now);
  chat.chosen('manual');
  expect(at(11_000, chat, 'Neon', 'default')).toEqual({});
  expect(at(12_000, chat, 'Neon', 'auto')).toEqual({});
  expect(chat.runsIn).toBe('auto');
  expect(at(20_000, chat, 'Neon', 'default', 19_900)).toEqual({ permissionMode: 'manual' });
});

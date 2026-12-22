import { expect, it } from 'vitest';
import { quitQuestion } from './quit.js';

it('asks before a quit that would lose work or changes in Settings, and only then', () => {
  expect(quitQuestion({ chats: 0, unsaved: false, restart: false })).toBeNull();
  expect(quitQuestion({ chats: 0, unsaved: true, restart: false })).toMatchObject({ message: 'Quit without saving Settings?', defaultId: 1 }); // Enter loses nothing
  const both = quitQuestion({ chats: 1, unsaved: true, restart: true })!;
  expect(both.message).toBe('Stop the work in 1 chat and restart?');
  expect(both.detail).toMatch(/Settings is not saved/);
});

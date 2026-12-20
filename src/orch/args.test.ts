import { expect, it } from 'vitest';
import { readArgs } from './args.js';

it('reads the account, the model, the effort and a first message', () => {
  expect(readArgs(['claude'])).toEqual({ cli: 'claude', account: null, model: null, effort: null, message: null });
  expect(readArgs(['agy', '--account', 'My Gemini', '--model=neon', 'fix it', '--effort', 'high'])).toEqual({ cli: 'agy', account: 'My Gemini', model: 'neon', effort: 'high', message: 'fix it' });
  expect(readArgs(['claude', '--', '--not a flag'])).toMatchObject({ message: '--not a flag' });
  expect(readArgs(['claude', '--help'])).toBeNull();
});

it.each([
  [['claude', '--dangerously-skip-permissions'], /does not take --dangerously-skip-permissions/],
  [['claude', '--permission-mode=bypassPermissions'], /does not take --permission-mode\. /],
  [['agy', '-p', 'x'], /does not take -p/],
  [['claude', 'fix', 'it'], /in quotes/],
  [['claude', '--model'], /needs a value/],
  [['claude', '--model', '--effort', 'high'], /--model needs a value/],
  [['claude', 'mcp'], /claude mcp/],
  [['codex'], /claude or agy/],
])('refuses %j and says why', (argv, why) => expect(() => readArgs(argv)).toThrow(why));

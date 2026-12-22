import { mkdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appError, factsIn, isAuthError, windowError } from './clean.js';

describe('the log says of a text that is not its own', () => {
  it.each([
    ["error: unknown option '--plan-mode'\n(Did you mean --plan?)", 'it does not know the option --plan-mode'],
    ['flag provided but not defined: -no-server\nUsage of agy: …', 'it does not know the option -no-server'],
    ["error: option '--effort <level>' argument 'xhigh' is invalid. Allowed choices are low, high.", 'it refuses the value of the option --effort'],
    ['Error: unknown command "acp" for "agy"', 'it does not know the command acp'],
    ["error: unknown command 'Alba'", 'it does not know a command'],
    ['API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 'HTTP 529, the service is overloaded'],
    ["There's an issue with the selected model (claude-x-9). It may not exist or you may not have access to it.", 'the model or setting is not offered'],
    ['agy does not offer model "Gemini X" (it offers: a, b).', 'the model or setting is not offered'],
    ['Invalid API key · Please run /login', 'not signed in, the API key is not valid'],
    ['No conversation found with session ID: 0b1c', 'no conversation with that id'],
    ["You've hit your limit · resets 3pm", 'a limit is reached'],
    ['RESOURCE_EXHAUSTED (code 429): Quota exceeded', 'HTTP 429, a limit is reached'],
    ['node:internal/fs:441\nError: ENOENT: no such file, open \'/x/wages\'\nTypeError: Alba is not a function', 'TypeError, ENOENT'],
    ['"Alba" crashed before it answered.', 'a chat crashed'],
    ["Alba's account (Work) is at its limit until 2026-12-19T14:00:00Z. Ask another chat.", 'a limit is reached'],
    ['claude exited unexpectedly (SIGKILL)', 'it gave no reason'],
    ['Fire Alba on Monday', '19 characters that the app does not know'],
  ])('%s', (text, facts) => {
    expect(factsIn(text, 'in the chat')).toBe(`${facts} (the text is in the chat)`);
  });
});

it.each(['Error: not signed in; run agy login', 'Please sign in to continue', 'API Error: 401 authentication_error'])('knows that an account is signed out: %s', (text) => {
  expect(isAuthError(text)).toBe(true);
});

it('keeps the message of an error only where it comes from the system or names code', () => {
  const thrown = (run: () => unknown): string => {
    try {
      run();
    } catch (err) {
      return appError(err);
    }
    throw new Error('did not throw');
  };
  expect(thrown(() => mkdirSync('/dev/null/x'))).toBe("ENOTDIR: not a directory, mkdir '/dev/null/x'");
  expect(thrown(() => (null as any).id)).toMatch(/^TypeError: Cannot read properties of null \(reading 'id'\) \| at .*clean\.test\.ts:\d+:\d+/);
  const said = thrown(() => {
    throw new Error('No chat "Alba"\n    at Alba (/x/wages.ts:1:2)');
  });
  expect(said).toMatch(/^Error \| at .*clean\.test\.ts:\d+:\d+/);
  expect(said).not.toMatch(/Alba|wages/);
  expect(thrown(() => JSON.parse('Alba'))).not.toContain('Alba');

  expect(windowError("Uncaught TypeError: Cannot read properties of null (reading 'id')")).toBe("TypeError: Cannot read properties of null (reading 'id')");
  expect(windowError('Uncaught (in promise) Error: Our plan for spring')).toBe('Error');
  expect(windowError('Uncaught Error: Minified React error #31; visit https://react.dev/errors/31?args[]=Our%20plan')).toBe('Error: Minified React error #31');
  expect(windowError('Failed to load resource')).toBeNull();
});

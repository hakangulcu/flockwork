import { describe, expect, it } from 'vitest';
import { OTHER_SESSION } from './cuts.js';
import type { Chat, ChatAgent, ChatWords, Message, TranscriptItem } from './protocol.js';
import { agentsSay, chatSays, endedAsking, heard, isNew, lineOf, nameIn, nameOf, planNow, planSays, taskSays } from './says.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const around = { now: NOW, account: () => 'Claude Work', clock: (at: string) => at.slice(11, 16), until: (at: string) => `today at ${at.slice(11, 16)}` };

// The lines of a chat, each so many minutes ago.
const wordsOf = (...lines: [number, TranscriptItem][]): ChatWords | undefined => lines.reduce<ChatWords | undefined>((w, [min, item], i) => heard(w, item, ago(min), i + 1), undefined);
const order = (text: string, from = 'user'): TranscriptItem => ({ type: 'user_text', text, from });
const answer = (text: string): TranscriptItem => ({ type: 'assistant_text', text });
const call = (callId: string, name = 'Bash', input: unknown = { command: 'npm test' }): TranscriptItem => ({ type: 'tool_call', callId, name, input, subagentOf: null });
const result = (callId: string): TranscriptItem => ({ type: 'tool_result', callId, ok: true, text: '' });
const chat = (more: Partial<Chat>, ...lines: [number, TranscriptItem][]): Chat => ({ id: 'c', name: 'Coder', accountId: 'a', taskId: null, parentId: null, state: 'idle', step: null, quietSince: null, openElsewhere: false, unread: false, lastTurnAt: null, limitResetsAt: null, words: wordsOf(...lines), ...more }) as Chat;
const line = (c: Chat) => {
  const s = chatSays(c, around);
  return s && lineOf(s, around);
};

const ORDER = order('Sort the price list by name. Keep the filter.');
const DONE = answer('The price list is sorted by name, and the filter still works as before.');
const ASK = { questions: [{ question: 'Which tone do you want?', header: 'Tone', options: [], multiSelect: false }, { question: 'Who reads it?', header: 'Reader', options: [], multiSelect: false }] };
const there = { found: 'terminal', openElsewhere: true, state: 'working', step: { text: 'Waiting for your answer in its terminal window', since: ago(6) } } as const;

const PASTE = '<pasted_content id="1">\nThe list shows 1.234 as 1.\n</pasted_content id="1">';
const CASES: [string, Chat, string | null][] = [
  ['a command that the user typed with "!", and what it printed: the order before it stays', chat({}, [9, ORDER], [6, order('<bash-input>cd app && npm test</bash-input>')], [5, order('<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>')]), 'You asked: Sort the price list by name.'],
  ['the same with words behind it', chat({}, [6, order('<bash-input>ls</bash-input>\n<bash-stdout>a.ts</bash-stdout>\n\nNow sort the price list by its names.')]), 'You asked: Now sort the price list by its names.'],
  ['a note of the CLI before the answer', chat({}, [9, ORDER], [6, answer('<artifact-content-authored-by-others/>\nThe price list is sorted by name.')]), 'The price list is sorted by name.'],
  ['a paste', chat({}, [9, order(PASTE)]), 'You asked: The list shows 1.234 as 1.'],
  ['a paste with words of the user, wherever they stand', chat({}, [9, order(`${PASTE}\n\nFind out why this happens, and mend it with a test.`)]), 'You asked: Find out why this happens, and mend it with a test.'],
  ['a question of the app, both parts of it', chat({ state: 'asked_you' }, [9, ORDER], [6, { type: 'question', requestId: 'q', ...ASK }]), 'Which tone do you want? Who reads it?'],
  ['a question in a terminal', chat(there, [9, ORDER], [6, call('q', 'AskUserQuestion', ASK)]), 'Which tone do you want? Who reads it?'],
  ['one that was answered there', chat({ ...there, step: null, state: 'idle' }, [9, ORDER], [6, call('q', 'AskUserQuestion', ASK)], [5, result('q')], [4, DONE]), 'The price list is sorted by name, and the filter still works as before.'],
  ['a permission', chat({ state: 'needs_permission' }, [9, ORDER], [6, { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'npm test' } }]), 'It wants to run: npm test'],
  ['a permission in a task', chat({ state: 'needs_permission', taskId: 't' }, [6, { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'npm test' } }]), 'Coder wants to run: npm test'],
  ['a permission that no short text can stand for', chat({ state: 'needs_permission' }, [9, ORDER], [6, { type: 'permission_request', requestId: 'p', tool: 'run_command', input: { command: 'npm test', CommandLine: 'make' } }]), 'It wants to use run_command.'],
  ['a permission to leave the sandbox: said before the command', chat({ state: 'needs_permission' }, [6, { type: 'permission_request', requestId: 'p', tool: 'run_command', input: { CommandLine: 'npm test', BypassSandbox: true } }]), 'It wants to run outside the sandbox: npm test'],
  ['a permission for a command that goes on in the background', chat({ state: 'needs_permission' }, [6, { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'npm start', run_in_background: true } }]), 'It wants to run in the background: npm start'],
  ['the same when no short text can stand for it', chat({ state: 'needs_permission' }, [6, { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'npm test', shell_as: 'root', dangerouslyDisableSandbox: true } }]), 'It wants to run a command outside the sandbox.'],
  ['a permission in a terminal', chat(there, [9, ORDER], [6, call('x')]), 'It wants to run: npm test'],
  ['what it said that it needs', chat({ needs: [{ id: 'n', what: 'Merge the branch `prices`', mergeOf: null, at: ago(5) }] }, [9, ORDER], [6, DONE]), 'Merge the branch prices'],
  ['no answer for long', chat({ state: 'working', quietSince: ago(12) }, [20, ORDER]), 'Silent for 12 min.'],
  ['an error', chat({ state: 'crashed' }, [9, ORDER], [8, DONE], [6, { type: 'error', text: 'The connection was lost. Try again.' }]), 'Failed: The connection was lost. Try again.'],
  ['an error that it got over', chat({}, [9, ORDER], [8, { type: 'error', text: 'The connection was lost.' }], [6, DONE]), 'The price list is sorted by name, and the filter still works as before.'],
  ['a limit', chat({ state: 'account_limit', limitResetsAt: ago(-60) }, [9, ORDER]), 'Claude Work is used up until today at 13:00.'],
  ['its last command failed', chat({ failedCommand: 'npm test' }, [9, ORDER], [6, DONE]), 'The command “npm test” failed.'],
  ['no, after an older answer', chat({}, [40, ORDER], [20, DONE], [9, order('Is the branch merged?')], [8, answer('No.')]), 'Its answer to “Is the branch merged?”: No.'],
  ['not yet', chat({}, [40, ORDER], [20, DONE], [9, order('Is the branch merged?')], [8, answer('Henüz değil.')]), 'Its answer to “Is the branch merged?”: Henüz değil.'],
  ['one Turkish verb', chat({}, [40, ORDER], [20, DONE], [9, order('Merge the branch into main.')], [8, answer('Birleştirilemedi.')]), 'Its answer to “Merge the branch into main.”: Birleştirilemedi.'],
  ['done, to an order', chat({}, [40, ORDER], [20, answer('The branch is not pushed yet, as I wait for your yes.')], [9, order('Push the branch now.')], [8, answer('Done.')]), 'Its answer to “Push the branch now.”: Done.'],
  ['one word after an older answer', chat({}, [40, ORDER], [20, DONE], [9, order('Reply with the single word FIG.')], [8, answer('FIG')]), 'You asked: Reply with the single word FIG.'],
  ['only a table after an older answer', chat({}, [40, ORDER], [20, DONE], [9, order('Show me the numbers.')], [8, answer('| a | b |\n|---|---|\n| 1 | 2 |')]), 'The price list is sorted by name, and the filter still works as before. (20 min ago)'],
  ['two calls open in a terminal', chat(there, [9, ORDER], [7, call('x')], [6, call('y', 'Bash', { command: 'rm -r old' })]), 'It asks you something.'],
  ['two calls, one of them over', chat(there, [9, ORDER], [7, call('x')], [6, call('y', 'Bash', { command: 'rm -r old' })], [5, result('x')]), 'It wants to run: rm -r old'],
  ['a call beside one of an agent', chat(there, [9, ORDER], [7, { ...call('x'), subagentOf: 'z' } as TranscriptItem], [6, call('y')]), 'It asks you something.'],
  ['only an agent', chat(there, [9, ORDER], [7, call('x', 'Agent', { prompt: 'Look.' })]), 'It asks you something.'],
  ['a message of another chat outside after its answer', chat({ state: 'working' }, [40, ORDER], [20, DONE], [5, { type: 'note', text: 'Message from "Lead": Sort it by price as well.' }]), 'Its last answer, 11:40: The price list is sorted by name, and the filter still works as before.'],
  ['another session on its screen', chat({}, [40, ORDER], [20, DONE], [5, { type: 'note', text: OTHER_SESSION }]), null],
  ['a short word after a real answer', chat({}, [40, ORDER], [20, DONE], [9, order('ok')], [8, answer('Understood.')]), 'The price list is sorted by name, and the filter still works as before. (20 min ago)'],
  ['an announcement after a real answer', chat({ state: 'working' }, [40, ORDER], [20, DONE], [9, order('Sort it by price as well.')], [8, answer('Let me look at the price file.')]), 'Its last answer, 11:40: The price list is sorted by name, and the filter still works as before.'],
  ['a short word at the end of the same work', chat({}, [40, ORDER], [20, DONE], [19, call('x')], [18, result('x')], [8, answer('Got it.')]), 'The price list is sorted by name, and the filter still works as before. (20 min ago)'],
  ['an answer from before the newest order', chat({ state: 'working' }, [40, ORDER], [20, DONE], [2, order('Now sort it by price as well.')]), 'Its last answer, 11:40: The price list is sorted by name, and the filter still works as before.'],
  ['at work, a moment ago', chat({ state: 'working' }, [9, ORDER], [4, answer('The filter reads the name twice, so I take that out first.')], [3, call('x')]), 'The filter reads the name twice, so I take that out first.'],
  ['at work, long ago', chat({ state: 'working' }, [30, ORDER], [17, answer('The filter reads the name twice, so I take that out first.')], [16, call('x')]), 'The filter reads the name twice, so I take that out first. (17 min ago)'],
  ['nothing said yet', chat({ state: 'working' }, [2, ORDER], [1, call('x')]), 'You asked: Sort the price list by name.'],
  ['nothing but a word', chat({}, [2, order('Reply with the single word FIG.')], [1, answer('FIG')]), 'You asked: Reply with the single word FIG.'],
  ['nothing at all', chat({}), null],
];

describe('the line under a name', () => {
  it.each(CASES)('%s', (_what, c, text) => expect(line(c)).toBe(text));

  it('says of a sentence from the middle of work that the work goes on, also when it was cut there', () => {
    const middle = answer('The filter reads the name twice, so I take that out first.');
    const cut: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut: 'stopped' };
    expect(chatSays(chat({ state: 'working' }, [9, ORDER], [4, DONE]), around)!.goesOn).toBe(true);
    expect(chatSays(chat({}, [9, ORDER], [4, middle], [3, call('x')], [2, result('x')]), around)!.goesOn).toBe(true);
    expect(chatSays(chat({ state: 'stopped' }, [9, ORDER], [4, middle], [3, cut]), around)!.goesOn).toBe(true);
    expect(chatSays(chat({}, [9, ORDER], [5, call('x')], [4, DONE]), around)!.goesOn).toBeUndefined();
  });
});

it('does not say that the user asked what a command of another chat did', () => {
  const words = heard(undefined, ORDER, ago(9), 1, true);
  const run = chat({ found: 'command', words });
  expect(line(run)).toBe('It was asked: Sort the price list by name.');
  expect(words.userAt).toBeUndefined();
});

describe('the line of a task', () => {
  const lead = chat({ id: 'lead', name: 'Lead' }, [30, ORDER], [20, answer('The coder sorts the list, and the tester checks it after that.')]);
  const coder = chat({ id: 'coder', parentId: 'lead', state: 'working' }, [19, order('Sort it.', 'lead')], [3, answer('The filter reads the name twice, so I take that out first.')]);
  const told = (min: number) => ({ id: 'm', from: 'lead', to: 'coder', kind: 'ask', text: '', summary: 'The coder repairs the **one** thing that the tester found.', status: 'delivered', at: ago(min) }) as Message;

  it('is what waits first, else the newest that was said to the user: by the lead, or in a message', () => {
    expect(taskSays([lead, coder], [], around)).toMatchObject({ chatId: 'lead', at: ago(20), goesOn: true });
    expect(taskSays([lead, coder], [told(10)], around)).toMatchObject({ text: 'The coder repairs the one thing that the tester found.', at: ago(10), goesOn: true });
    expect(taskSays([lead, coder], [told(25)], around)).toMatchObject({ chatId: 'lead', at: ago(20) });
    const asks = { ...coder, taskId: 't', state: 'needs_permission' as const, words: heard({ ...coder.words! }, { type: 'permission_request', requestId: 'p', tool: 'Bash', input: { command: 'npm test' } }, ago(1), 9) };
    expect(taskSays([lead, asks], [told(1)], around)).toMatchObject({ kind: 'asks', chatId: 'coder', text: 'Coder wants to run: npm test' });
  });

  it('is the result of the coder when the lead only says that it is ready', () => {
    const ended = chat({ id: 'coder', name: 'Coder', isCoder: true, parentId: 'lead' }, [28, order('Do it.', 'lead')], [4, answer('A refund now goes back over all cards of an order.')]);
    const says = (text: string, coder = ended) => taskSays([chat({ id: 'lead', name: 'Lead' }, [30, ORDER], [2, answer(text)]), coder], [], around);
    for (const text of ['It is ready for you.', 'Done.', 'Everything is done and ready to merge.', 'Hazır.', 'Görev bitti.'])
      expect(says(text)).toMatchObject({ chatId: 'coder', text: 'A refund now goes back over all cards of an order.', over: { chatId: 'lead', at: ago(2) } });
    // What tells something stays, and so does the lead's word when nobody has a better one.
    for (const text of ['It is ready, but two tests fail.', 'The list is sorted.', 'No.']) expect(says(text)).toMatchObject({ chatId: 'lead' });
    expect(says('It is ready for you.', { ...ended, state: 'working' })).toMatchObject({ chatId: 'lead' });
    // A new order after that word changes nothing of what the word was about; one before it does.
    const again = (min: number) => says('It is ready for you.', { ...ended, words: heard({ ...ended.words! }, order('Now run all tests.'), ago(min), 9) });
    expect(again(1)).toMatchObject({ chatId: 'coder', text: 'A refund now goes back over all cards of an order.' });
    expect(again(1)!.old).toBeUndefined();
    expect(again(3)).toMatchObject({ chatId: 'lead' });
  });
});

describe('new for the user', () => {
  const c = (more: Partial<Chat> = {}, ...lines: [number, TranscriptItem][]) => isNew([chat(more, [30, ORDER], [20, DONE], ...lines)], { now: NOW });

  it('is an answer that came after they last looked or wrote, at rest, for three days', () => {
    expect(c()).toBe(true);
    expect(c({ lookedAt: ago(25) })).toBe(true);
    expect(c({ lookedAt: ago(10) })).toBe(false);
    expect(c({}, [5, order('thanks')])).toBe(false); // written in the terminal
    expect(c({ state: 'working' })).toBe(false);
    expect(isNew([chat({}, [4400, ORDER], [4300, DONE])], { now: NOW })).toBe(true);
    expect(isNew([chat({}, [4400, ORDER], [4330, DONE])], { now: NOW })).toBe(false);
  });

  it('is not what they stopped, what another chat asked for, or what is merged', () => {
    expect(c({ state: 'stopped' })).toBe(false);
    expect(c({ stoppedAt: ago(5) })).toBe(false);
    expect(isNew([chat({}, [30, order('Sort it.', 'lead')], [20, DONE])], { now: NOW })).toBe(false);
    expect(c({}, [10, { type: 'note', text: 'Message from "Lead": Sort it by price.' }], [5, DONE])).toBe(false); // sent past the app
    expect(isNew([chat({}, [30, ORDER], [20, DONE])], { now: NOW, merged: true })).toBe(false);
  });
});

it('counts agents, the failed ones first, and says nothing of those from before the newest order', () => {
  const of = (...states: string[]) => states.map((state) => ({ state, endedAt: state === 'working' ? null : ago(9) }));
  expect(agentsSay({ agents: of('done', 'working', 'failed', 'working', 'stopped') })).toBe('5 agents: 1 failed, 2 at work, 1 done, 1 stopped');
  expect(agentsSay({ agents: of('working') })).toBe('1 agent at work');
  expect(agentsSay({ agents: of('done', 'done') })).toBe('2 agents done');
  expect(agentsSay({ agents: of('done', 'done'), words: { orderAt: ago(5) } })).toBe('');
});

it('shows the whole first sentence in place of a cut-off name, until the chat gets another one', () => {
  const words = { seq: 1, name: { of: 'Sort the price list by…', text: 'Sort the price list by name.' } };
  expect(nameOf({ name: 'Sort the price list by…', words })).toBe('Sort the price list by name.');
  expect(nameOf({ name: 'Prices', words })).toBe('Prices');
});

describe('a question at the end of its last message', () => {
  const ASKS = answer('The price list is sorted. Shall I merge it?');
  const asked = (more: Partial<Chat> = {}, ...lines: [number, TranscriptItem][]) => endedAsking(chat(more, [30, ORDER], [20, ASKS], ...lines), NOW)?.text ?? null;

  it('is what stands under the name of a chat that rests, and of its task', () => {
    expect(asked()).toBe('Shall I merge it?');
    expect(line(chat({}, [30, ORDER], [20, ASKS]))).toBe('Ended with a question: Shall I merge it?');
    expect(taskSays([chat({}, [30, ORDER], [20, ASKS]), chat({ id: 'd' }, [15, ORDER], [10, DONE])], [], around)).toMatchObject({ chatId: 'c', asks: true });
  });

  it.each<[string, [number, TranscriptItem]]>([
    ['the user writes', [10, order('Yes.')]],
    ['it goes on', [10, call('1')]],
    ['it says more', [10, DONE]],
    ['its turn is cut', [10, { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null, cut: 'stopped' }]],
  ])('is over when %s', (_what, next) => expect(asked({}, next)).toBeNull());

  const peer = (text: string): TranscriptItem => ({ type: 'note', text: `Message from "Lead": ${text}` });
  const END: TranscriptItem = { type: 'turn_end', costUsd: null, inputTokens: null, outputTokens: null };
  it.each<[string, [number, TranscriptItem]]>([
    ['another chat', [19, order('Look at the menu too.', 'lead')]],
    ['another chat, past the app,', [19, peer('Look at the menu too.')]],
    ['the app', [19, order('Its branch was merged.', 'app')]],
    ['it goes on by itself, as an agent came back, so nobody', [19, END]],
  ])('stands until the user answers it when %s wrote', (_who, next) => {
    const at = [next, [18, call('1')], [17, result('1')]] as [number, TranscriptItem][];
    expect(asked({ state: 'working' }, ...at)).toBe('Shall I merge it?');
    expect(chatSays(chat({ state: 'working' }, [30, ORDER], [20, ASKS], ...at), around)!.asks).toBeUndefined(); // it is at work, and its line says so
    const done = [...at, [16, answer('The menu is fine.')], [16, END]] as typeof at;
    expect(asked({}, ...done)).toBe('Shall I merge it?');
    expect(asked({ closedAt: ago(1), found: 'terminal' }, ...done)).toBeNull();
    expect(asked({}, ...done, [9, order('Yes.')])).toBeNull();
    const newer = heard(wordsOf([30, ORDER], [20, ASKS], ...done), answer('Fine too. May I send it to the shop?'), ago(8), 99, false, true); // to the user
    expect(endedAsking(chat({ words: newer }), NOW)?.text).toBe('May I send it to the shop?');
  });

  it('does not hide what the chat said after it: both stand', () => {
    const later = [[19, END], [10, answer('Three tests fail on main, so the release is blocked.')], [10, END]] as [number, TranscriptItem][];
    const c = chat({}, [30, ORDER], [20, ASKS], ...later);
    expect([endedAsking(c, NOW)?.text, line(c), taskSays([c], [], around)?.asks]).toEqual(['Shall I merge it?', 'Three tests fail on main, so the release is blocked.', undefined]);
  });

  it('counts in a chat that another one started as before, until the user surely wrote to it: its opening prompt only looks like his', () => {
    const at = (...lines: [number, TranscriptItem][]) => {
      const words = [[30, ORDER], ...lines].reduce<ChatWords | undefined>((w, [min, item], i) => heard(w, item as TranscriptItem, ago(min as number), i + 1, false, undefined, true), undefined);
      return endedAsking(chat({ found: 'claude_app', startedBy: { chatId: 'lead', name: null }, words }), NOW)?.text ?? null;
    };
    const lead = [[20, ASKS], [19, peer('Yes, merge it.')], [18, DONE]] as [number, TranscriptItem][];
    expect(at([20, ASKS])).toBe('Shall I merge it?');
    expect(at(...lead)).toBeNull();
    expect(at(...lead, [10, ASKS])).toBeNull();
    expect(at([25, order('Take the prices along.')], ...lead)).toBe('Shall I merge it?');
  });

  it.each<[string, boolean, [number, TranscriptItem][]]>([
    ['answers one in its terminal', true, [[15, call('q', 'AskUserQuestion', ASK)], [14, result('q')]]],
    ['presses Esc at one there', false, [[15, call('q', 'AskUserQuestion', ASK)], [14, { type: 'tool_result', callId: 'q', ok: false, text: '' }]]],
    ['answers one in the app', true, [[15, { type: 'question', requestId: 'q', ...ASK }], [14, { type: 'question_answered', requestId: 'q', text: 'Calm' }]]],
    ['skips one there', false, [[15, { type: 'question', requestId: 'q', ...ASK }], [14, { type: 'question_answered', requestId: 'q', text: 'Skipped.' }]]],
  ])('a newer question: when the user %s, the one from before is over: %s', (_what, over, lines) => {
    expect(asked({}, [19, peer('Look at the menu too.')], ...lines, [10, DONE])).toBe(over ? null : 'Shall I merge it?');
  });

  it('does not come back with the next turn of a chat that he stopped', () => {
    expect(asked({ stoppedAt: ago(15) }, [19, END], [10, order('Look at the menu.', 'lead')], [9, DONE])).toBeNull();
  });

  it('is not lost to one in the middle of a later turn, and goes after three days in which the chat went on', () => {
    const later = [[19, END], [18, answer('Shall I look at the menu too?')], [17, call('1')]] as [number, TranscriptItem][];
    expect(asked({}, ...later)).toBe('Shall I merge it?');
    const old = chat({}, [4400, ORDER], [4330, ASKS], [4320, peer('Look at the menu too.')]);
    expect([endedAsking(old, NOW - 60 * 60_000)?.text, endedAsking(old, NOW)]).toEqual(['Shall I merge it?', null]);
  });

  it.each<[string, Partial<Chat>]>([
    ['is at work', { state: 'working' }],
    ['was stopped', { state: 'stopped' }],
    ['is run by a command', { found: 'command' }],
    ['was closed in its terminal', { found: 'terminal', closedAt: ago(1) }],
  ])('does not count of a chat that %s', (_what, more) => expect(asked(more)).toBeNull());

  it('is over also when a version that did not know of it kept the words meanwhile', () => {
    const { ends } = wordsOf([30, ORDER], [20, ASKS])!;
    const kept = (...lines: [number, TranscriptItem][]) => endedAsking(chat({ words: { ...wordsOf([30, ORDER], [20, ASKS], ...lines)!, ends: ends! } }));
    expect(kept()).toEqual(ends);
    expect(kept([10, order('Yes.')])).toBeNull();
    expect(kept([10, order('Yes.')], [5, DONE])).toBeNull();
  });

  it('does not count when another chat asked, or while the message goes on', () => {
    expect(endedAsking(chat({}, [30, order('Sort it.', 'lead')], [20, ASKS]))).toBeNull();
    expect(asked({}, [10, { type: 'assistant_text', text: 'Shall I look at the menu too?', goesOn: true }])).toBeNull();
  });
});

it.each([
  ['Coder', 'Search filters', 'Search filters · Coder'],
  ['Search filters', 'Search filters', 'Search filters'],
  ['Search filters 2', 'Search filters', 'Search filters 2'],
  ['Coder', null, 'Coder'],
])('a chat %s of the task %s is called %s', (name, task, is) => {
  expect(nameIn({ name }, task === null ? undefined : { name: task })).toBe(is);
});

describe('planNow', () => {
  const steps = [{ text: 'Fill the cart', state: 'done' as const }, { text: 'Try each way to pay', state: 'now' as const, since: ago(9) }, { text: 'Pay with a bad network', state: 'open' as const }];
  const plan = { steps, at: ago(9), callId: 'p' };
  const busy = { state: 'working', plan } as const;

  it('says how far the plan is while the chat or an agent of its works, and nothing at rest or once all is done', () => {
    expect(planNow(chat(busy))).toEqual({ of: 3, done: 1, step: { n: 2, text: 'Try each way to pay', since: ago(9) }, next: 'Pay with a bad network', at: ago(9) });
    expect(planSays(chat(busy))).toBe('Step 2 of 3: Try each way to pay');
    expect(planNow(chat({ plan, agents: [{ id: 'a', state: 'working' } as ChatAgent] }))?.done).toBe(1);
    expect(planNow(chat({ plan }))).toBeNull();
    expect(planNow(chat({ ...busy, plan: { ...plan, steps: steps.map(({ text }) => ({ text, state: 'done' as const })) } }))).toBeNull();
  });

  it('is no line for what he asked after the plan was last touched', () => {
    expect(planSays(chat(busy, [5, ORDER]))).toBeNull();
    expect(planSays(chat(busy, [12, ORDER]))).toBe('Step 2 of 3: Try each way to pay');
  });
});

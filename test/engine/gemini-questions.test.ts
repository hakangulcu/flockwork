// Gemini chats on a screen: what can come between the app's keys, and who said what.
import { expect, it as alone } from 'vitest';
import { PNG, h, records, begin, ready, keys, send, prompts, times, answers, sleep, items, said, usersWords, until, answered, waitsFor, tell, beMaster, letAgentsEnd } from './agy-screen.js';

const it = alone.concurrent; // they mostly wait for their CLIs

it('a late message of a chat is never the user\'s word, also after an Enter of the user on a command', async () => {
  await begin(['Boss', 'A'], { pearLag: 1_600 });
  beMaster();
  await send('one');
  await answered('done: one');
  const spoke = h.chat('A').userSpokeAt;
  await keys('/usage\r');
  await keys('\x1b');
  await sleep(1_600); // the user types no more
  await tell('pear');
  await h.waitFor(() => records().some((r) => r.kind === 'keys' && r.data.includes('pear')), 'typed');
  await h.engine.toolInterrupt(h.chat('Boss').id, { chat: 'A', reason: 'enough' });
  await h.waitFor(() => times('pear') === 1, 'taken after all');
  await sleep(500);
  expect(await usersWords()).toEqual(['one']);
  expect(h.chat('A').userSpokeAt).toBe(spoke);
});

it.each([{}, { queuedMessages: 'send-immediately' }])('a permission that opens while the app types is not answered by that, and the message goes out once after it (%o)', async (settings) => {
  await begin(['A'], {}, settings);
  await send('SOON 900 rm x');
  await h.waitFor(() => prompts().length === 1, 'the turn');
  await sleep(600);
  await h.cmd({ type: 'send', chatId: h.chat('A').id, text: 'look', images: [{ mimeType: 'image/png', data: PNG }] });
  await waitsFor('It asks for your permission');
  await sleep(1_500);
  expect(answers()).toEqual([]);
  expect(h.chat('A').screenWaits).toContain('It asks for your permission');
  await keys('1');
  await answered('done: look');
  expect(records().filter((r) => r.kind === 'prompt').map((r) => [r.prompt, r.images])).toEqual([['SOON 900 rm x', 0], ['look', 1]]);
});

it('a permission says how the command would run, as its call in the log has it, and only when no other call can be meant; the app\'s own log never has the command', async () => {
  const logged: string[] = [];
  await begin(['A'], {}, {}, { log: (line) => logged.push(line) });
  const asked = async (fields: object, command: string) => {
    await send(`ASK ${JSON.stringify(fields)} ${command}`);
    await waitsFor('It asks for your permission');
    const says = h.chat('A').screenWaits;
    await keys('1');
    await h.waitFor(() => h.chat('A').screenWaits === null && h.chat('A').state !== 'working', 'allowed');
    return says;
  };
  expect(await asked({ IsDaemon: false }, 'npm test')).toBe('It asks for your permission: Bash: npm test. Answer in its terminal.');
  expect(await asked({ IsDaemon: true }, 'npm start')).toBe('It asks for your permission to run in the background: Bash: npm start. Answer in its terminal.');
  expect(await asked({ IsDaemon: true, BypassSandbox: true }, `npm start ${'x'.repeat(300)}`)).toMatch(/^It asks for your permission to run outside the sandbox and in the background: Bash: npm start x+\. Answer/);
  expect(await asked({ IsDaemon: true, asks: 'npm start --open' }, 'npm start')).toBe('It asks for your permission: Bash: npm start --open. Answer in its terminal.');
  // While an agent of it works, the question can be of that one.
  await send('AGENTS');
  await until('its agents', async () => !!h.chat('A').agents?.some((g) => g.state === 'working'));
  await send('ASK {"IsDaemon":true} npm start');
  await waitsFor('It asks for your permission: Bash: npm start.');
  expect(logged.filter((l) => l.endsWith('waits for the user: It asks for your permission on its screen.'))).toHaveLength(5);
  expect(logged.join('\n')).not.toContain('npm');
});

it('a program that prints "working" over an open permission gets no message typed into it', async () => {
  await begin(['A'], {}, { queuedMessages: 'send-immediately' });
  await send('ASKFORGE rm x');
  await waitsFor('It asks for your permission');
  await sleep(700);
  await send('later');
  await sleep(700);
  expect(answers()).toEqual([]);
  expect(h.chat('A').screenWaits).toContain('It asks for your permission');
  await keys('1');
  await answered('done: later');
});

it.each(['paste', 'send', 'listed', 'esc'] as const)('a question that opens on %s during the start gets none of the keys that the app types then', async (asksOn) => {
  await begin(['A'], { asksOn });
  await waitsFor('It asks for your permission');
  if (asksOn === 'send') await h.waitFor(() => records().some((r) => r.kind === 'listed'), 'listed');
  await sleep(800);
  // The Ctrl+U after that Esc can be on its way by then: it answers nothing.
  const got = () => answers().filter((key) => asksOn !== 'esc' || key !== '\x15');
  expect(got()).toEqual([]);
  await keys('1');
  const expected = asksOn === 'paste' ? 2 : 1;
  await ready(expected);
  await h.waitFor(() => {
    const typed = records().flatMap((r) => (r.kind === 'keys' ? [r.data as string] : [])).join('');
    return h.chat('A').screenWaits === null && typed.split('\x15\x15').length - 1 >= expected;
  }, 'the line cleared');
  await send('TOOL now');
  await until('the call', async () => (await said()).some((t) => t.startsWith('called: ')));
  expect(got()).toEqual(['1']);
});

it('what the user types after the trust question is kept, and is no part of what the app types', async () => {
  await begin(['A'], { trust: true, trustTakes: 300, trustLag: 1_200 }); // agy is still silent when the app would ask in its place
  await waitsFor('Trust the project');
  await keys('\r');
  await sleep(150); // the question still stands there
  await keys('my words');
  await ready(1);
  await keys('\r');
  await answered('done: my words');
  expect(prompts()).toEqual(['my words']);
});

// The keys that agy got before the app typed into it.
const early = () => records().flatMap((r) => (r.kind === 'keys' ? [r.data as string] : [])).join('').split('\x1b[200~')[0]!;
// Presses a key that does nothing, until agy gets it.
const keyboardBack = () =>
  until('the keyboard', async () => {
    await keys('\x03');
    await sleep(100);
    return early().includes('\x03');
  });

it('what the user types after the trust question waits for agy, however long that is silent', async () => {
  await begin(['A'], { trust: true, trustLag: 'end' });
  await waitsFor('Trust the project');
  await keys('\r');
  await keys('my ');
  await sleep(3_600);
  await keys('words');
  await sleep(300);
  expect(early()).toBe('\r');
  letAgentsEnd();
  await ready(1);
  await keys('\r');
  await answered('done: my words');
  expect(prompts()).toEqual(['my words']);
});

it.each<[string, { trustDeaf?: true; trustLag?: string }]>([
  ['the question stands there still after his Enter', { trustDeaf: true }],
  ['agy neither starts nor asks', { trustLag: 'end' }],
])('the user gets the keyboard back when %s, and what he typed waits for the line', async (_, cli) => {
  await begin(['A'], { trust: true, ...cli });
  await waitsFor('Trust the project');
  await keys('\r');
  await keys('my words');
  if (!cli.trustDeaf) await waitsFor('It has not started yet');
  await keyboardBack();
  expect(early()).toMatch(/^\r\x03+$/);
  if (cli.trustDeaf) await keys('\r');
  letAgentsEnd();
  await ready(1);
  await keys('\r');
  await answered('done: my words');
  expect(prompts()).toEqual(['my words']);
});

it('what the user types after the trust question answers no other question that follows it', async () => {
  await begin(['A'], { trust: true, trustNext: true });
  await waitsFor('Trust the project');
  await keys('\r');
  await keys('blind\r');
  await waitsFor('It has not started yet');
  expect(answers()).toEqual([]);
  await keys('\r');
  await ready(1);
  expect(answers()).toEqual(['\r']);
  await send('hello');
  await answered('done: hello');
  expect(prompts()).toEqual(['hello']);
});

it.each([false, true])('what agy names while it starts is not saved as the user\'s choice, whatever key came before (the trust question: %s)', async (trust) => {
  await begin(['A'], { trust, staleMs: 5_000 });
  if (trust) {
    await waitsFor('Trust the project');
    await keys('\r');
    await ready(1);
    await send('hello');
  } else await keys('hello\r');
  await answered('done: hello');
  expect(h.chat('A')).toMatchObject({ permissionMode: 'auto', model: 'sonnet', effort: null });
});

it('a program that prints "working" when the turn is over does not keep the chat at work', async () => {
  await begin();
  await send('LATER');
  await answered('done: LATER');
  await sleep(700);
  await send('/usage');
  await answered('It ran in its terminal: what it says is there.');
});

it('does not start on a screen without the user\'s own rules', async () => {
  await expect(begin(['A'], {}, '{ "permissions": { "deny": [')).rejects.toThrow('"A" could not start');
  expect((await items()).at(-1)).toMatchObject({ type: 'error', text: expect.stringMatching(/^Could not start: The app cannot read .*settings\.json/) });
  expect(records()).toEqual([]);
});

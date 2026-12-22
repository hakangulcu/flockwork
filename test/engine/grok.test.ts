// Grok in the engine: off until the user's file switches it on, and shut out of every project that the file does not name. Then a chat of
// the real adapter with the fake CLI: over a restart of the app, from Claude and back, and at its limit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FAKE_GROK, scenario } from '../../src/engine/adapters/__fixtures__/harness.js';
import { createGrokAdapter } from '../../src/engine/adapters/grok.js';
import type { Adapters } from '../../src/engine/adapters/types.js';
import { GrokGate } from '../../src/engine/grok-gate.js';
import { accountProblem, type Account, type Project, type TranscriptEvent, type WindowCommandBody } from '../../src/shared/protocol.js';
import { ACCOUNTS, startHarness, type Harness } from './harness.js';

const GROK = { name: 'Grok', provider: 'grok' as const, configDir: null, look: { color: 'teal' as const, icon: 'diamond' as const } };
let h: Harness | undefined;
let home: string;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-grok-')));
});
afterEach(async () => {
  await h?.close();
  h = undefined;
  fs.rmSync(home, { recursive: true, force: true });
});

it('is off without a file that says "on", and opens a project only by a name that is its alone or by its folder', () => {
  const file = path.join(home, 'grok.json');
  const gate = new GrokGate(file, home);
  const project = (id: string, name: string, repoPath: string) => ({ id, name, repoPath }) as Project;
  const projects = new Map([project('1', 'My App', '/code/app'), project('2', 'my app', '/code/other'), project('3', 'Site', '/code/site')].map((p) => [p.id, p]));
  const open = () => [...projects.keys()].filter((id) => !gate.refusal(id, projects));
  const says = (text: string) => fs.writeFileSync(file, text);
  // Another provider's switch stays one.
  let other = false;
  const adapters = gate.guard({ grok: {}, get claude() { return other ? {} : undefined; } } as unknown as Partial<Adapters>);

  expect([gate.on, !!adapters.grok]).toEqual([false, false]);
  for (const text of ['', '{"on": tru', '[]', 'null', '{"on": "yes", "projects": ["Site"]}', '{"projects": ["Site"]}']) {
    says(text);
    expect([gate.on, open()], text).toEqual([false, []]);
  }
  says('{"on": true}');
  other = true;
  expect([gate.on, open(), !!adapters.grok, !!adapters.claude]).toEqual([true, [], true, true]);
  says('{"on": true, "projects": ["my app", "site", 5]}');
  expect(open()).toEqual(['3']);
  says('{"on": true, "projects": ["/code/app"]}');
  expect(open()).toEqual(['1']);
  expect(new GrokGate(null, home).on).toBe(false);
});

it('adds no account, starts no chat and takes no message where the file does not allow it, whoever asks', async () => {
  h = await startHarness({ home, dataDir: path.join(home, 'data'), accounts: [...ACCOUNTS, GROK] });
  const says = (projects: string[], on = true) => fs.writeFileSync(h!.grokFile, JSON.stringify({ on, projects }));
  const add = () => h!.cmd<Account>({ type: 'add_account', provider: 'grok', name: 'Grok Work', shareSettings: false, signIn: false });
  // Written into accounts.json by hand, it does not show.
  expect(h.engine.snapshot()).toMatchObject({ grokOn: false });
  expect(h.account('Grok')).toBeUndefined();
  await expect(add()).rejects.toThrow('switched off');
  expect(fs.existsSync(path.join(home, '.grok-work'))).toBe(false);

  says([]);
  expect(h.engine.snapshot().grokOn).toBe(true);
  const added = await add();
  expect(added.configDir).toBe(path.join(home, '.grok-work'));
  expect(fs.statSync(added.configDir!).mode & 0o777).toBe(0o700);

  const { projectId } = await h.setup({ Master: 'Claude Work' });
  const body = { type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Gr', accountId: added.id, model: 'grok', effort: null, permissionMode: 'auto', firstMessage: null } as const;
  await expect(h.cmd(body)).rejects.toThrow('the project "Demo" is not open for Grok');
  let reply = '';
  h.scripts.set('Master', async (_p, ctx) => ((reply = (await ctx.call('open_chat', { name: 'Gr', account: 'Grok Work', purpose: 'x', reason: 'y' })).text), 'done'));
  await h.cmd({ type: 'send', chatId: h.chat('Master').id, text: 'go' });
  await h.waitFor(() => reply, 'the answer of the tool');
  expect(reply).toContain('not open for Grok');
  expect(h.grok.started).toEqual([]);

  says(['demo']);
  await h.cmd(body);
  await h.cmd({ type: 'send', chatId: h.chat('Gr').id, text: 'hello' });
  await h.waitFor(() => h!.turns.find((t) => t.chat === 'Gr' && t.result), 'its turn');

  // Shut again: also for a chat that runs.
  const turns = h.turns.length;
  says([]);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Gr').id, text: 'more' })).rejects.toThrow('not open for Grok');
  says(['demo'], false);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Gr').id, text: 'more' })).rejects.toThrow('switched off');
  expect(h.turns.length).toBe(turns);
  await h.engine.probeAccounts(); // so the window neither waits for a check of it nor offers it
  expect(accountProblem(h.account('Grok Work'))?.what).toContain('switched off');
});

it('goes on after a restart of the app, takes over from Claude and gives back with a summary, and waits at its limit', async () => {
  const dataDir = path.join(home, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'grok.json'), '{"on": true, "projects": ["Demo"]}');
  const sc = scenario(home, {
    models: ['grok-4.6'],
    turns: [[{ raw: 'oops' }, { say: 'The parser drops the last line.' }]],
    loadedTurns: [[{ say: 'Fixed in parse.ts.' }], [{ fail: { message: 'Internal error', data: 'Weekly usage limit reached' } }]],
  });
  const start = async () =>
    (h = await startHarness({ home, dataDir, accounts: [...ACCOUNTS, GROK], grok: createGrokAdapter({ command: process.execPath, commandArgs: [FAKE_GROK, sc.file], home, stopGraceMs: 1_000 }) }));
  await start();
  await h!.setup({ Fixer: 'Claude Work' });
  const id = h!.chat('Fixer').id;
  const items = async () => (await h!.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: id, afterSeq: 0 })).map((e) => e.item);
  const says = async (text: string) => {
    const before = (await items()).filter((i) => i.type === 'turn_end').length;
    await h!.cmd({ type: 'send', chatId: id, text });
    for (const end = Date.now() + 20_000; (await items()).filter((i) => i.type === 'turn_end').length === before; await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`no end of "${text}"`);
  };
  const move = (account: string) => h!.cmd({ type: 'move_chat_account', chatId: id, accountId: h!.account(account).id } as WindowCommandBody);
  const prompts = () => sc.records().filter((r) => r.method === 'session/prompt').map((r) => r.params.prompt[0].text as string);

  h!.scripts.set('Fixer', (_prompt, ctx) => (ctx.emit({ type: 'item', item: { type: 'assistant_text', text: 'I read the importer: it loses a line.' } }), 'done'));
  await says('Why does the import lose a line?');
  await move('Grok');
  expect(h!.chat('Fixer')).toMatchObject({ accountId: h!.account('Grok').id, model: 'grok-4.6' });
  await says('Go on');
  expect(prompts()[0]).toContain('it loses a line');
  expect(prompts()[0]).toContain('Go on');
  expect(JSON.stringify(await items())).toContain('could not read part of what Grok wrote');

  await h!.close(true);
  await start();
  await says('Fix it');
  expect(sc.records().filter((r) => r.method === 'session/load')).toHaveLength(1);
  expect(prompts()[1]).toBe('Fix it');
  expect(JSON.stringify(await items())).not.toContain('answered before'); // told again by Grok, and in the transcript already

  await says('And the test');
  await h!.waitFor(() => h!.chat('Fixer').state === 'account_limit', 'its limit');
  expect(h!.engine.snapshot().limits.find((l) => l.accountId === h!.account('Grok').id)).toMatchObject({ fiveHour: null, weekly: null });

  let got = '';
  h!.scripts.set('Fixer', (prompt) => ((got = prompt), 'Tested.'));
  await move('Claude Work');
  await says('Then you');
  expect(got).toContain('Fixed in parse.ts.');
}, 60_000);

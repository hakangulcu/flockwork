// The few words of each chat that a page shows without its transcript (src/engine/words.ts): of the app's own chats and of
// one that is open in a terminal, after each line and after a restart.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeClaudeFolder } from '../../src/engine/adapters/claude-common.js';
import { processStart, type Process } from '../../src/engine/adapters/common.js';
import { Store } from '../../src/engine/store.js';
import { wholeName } from '../../src/engine/words.js';
import { chatSays, isNew, nameOf } from '../../src/shared/says.js';
import { startHarness, type Harness } from './harness.js';

let h: Harness;
let open: Harness | undefined; // the one to close
let home: string;
let cli: ChildProcess;
beforeEach(() => void (home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-words-')))));
afterEach(async () => {
  await open?.close();
  open = undefined;
  cli?.kill('SIGKILL');
  fs.rmSync(home, { recursive: true, force: true });
});

it('keeps them of a chat in a terminal, line by line and over a restart, and of a chat of the app', async () => {
  const dir = path.join(home, 'shop');
  const file = path.join(home, '.claude/projects', encodeClaudeFolder(dir), 's-1.jsonl');
  for (const d of [dir, path.dirname(file), path.join(home, '.claude/sessions')]) fs.mkdirSync(d, { recursive: true });
  let last = 0; // no two lines in one millisecond
  const write = (...lines: object[]) => fs.appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: new Date((last = Math.max(Date.now(), last + 1))).toISOString(), cwd: dir, ...l })}\n`).join(''));
  const said = (uuid: string, content: unknown) => ({ type: 'user', uuid, message: { role: 'user', content } });
  const wrote = (uuid: string, content: object[], stop_reason = 'end_turn') => ({ type: 'assistant', uuid, message: { model: 'claude-opus-5-5', stop_reason, content } });
  const long = 'Read the rules for invoices in the folder of the shop and say which of them the export does not follow yet. Change nothing.';
  write(said('1', long), wrote('2', [{ type: 'text', text: 'Eleven of the fourteen rules are followed, three are not. I list them below.' }]), { type: 'system', uuid: '3', subtype: 'turn_duration', durationMs: 5 });

  cli = spawn('sleep', ['60'], { stdio: 'ignore' });
  const startedAt = (await processStart(cli.pid!))!;
  const processes: Process[] = [{ pid: cli.pid!, ppid: 1, tty: 'ttys001', startedAt, command: 'claude' }];
  fs.writeFileSync(path.join(home, '.claude/sessions', `${cli.pid}.json`), JSON.stringify({ pid: cli.pid, sessionId: 's-1', cwd: dir, procStart: startedAt, kind: 'interactive', entrypoint: 'cli', status: 'idle', updatedAt: Date.now() }));
  const opts = { home, dataDir: path.join(home, 'data'), processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20 };
  const found = () => h.engine.snapshot().chats.find((c) => c.found)!;
  const says = () => chatSays(found());
  h = open = await startHarness(opts);
  await h.waitFor(() => found()?.words?.said, 'its words');
  expect(says()).toMatchObject({ kind: 'said', text: 'Eleven of the fourteen rules are followed, three are not. I list them below.' });
  expect(found().name).toMatch(/^Read the rules.*…$/);
  expect(nameOf(found())).toBe('Read the rules for invoices in the folder of the shop and say which of them the export does not follow yet.');

  // Read here, it is not new any more; what it says after that is.
  expect(isNew([found()])).toBe(true);
  await h.cmd({ type: 'mark_read', chatId: found().id });
  expect(isNew([found()])).toBe(false);

  write(said('4', 'Repair the three.'), wrote('5', [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: { questions: [{ question: 'What shall I do with orders without a country?', header: 'Country', options: [], multiSelect: false }] } }], 'tool_use'));
  await h.waitFor(() => says()?.kind === 'asks', 'its question');
  expect(says()!.text).toBe('What shall I do with orders without a country?');
  write(said('6', [{ type: 'tool_result', tool_use_id: 'q', content: 'Leave them out' }]), wrote('7', [{ type: 'text', text: 'All fourteen rules are followed now. Orders without a country are left out.' }]), { type: 'system', uuid: '8', subtype: 'turn_duration', durationMs: 5 });
  await h.waitFor(() => says()?.kind === 'said' && isNew([found()]), 'its answer');
  const { text } = says()!;
  expect(text).toBe('All fourteen rules are followed now. Orders without a country are left out.');

  const { projectId } = await h.setup({});
  await h.cmd({ type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Own', accountId: h.account('Claude Work').id, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: false });
  h.scripts.set('Own', (_p, ctx) => {
    const text = 'The menu fits on small screens now, also with long names.';
    ctx.emit({ type: 'item', item: { type: 'assistant_text', text } });
    return text;
  });
  await h.cmd({ type: 'send', chatId: h.chat('Own').id, text: 'Make the menu fit on small screens.' });
  await h.waitFor(() => h.chat('Own').state === 'finished_unread' && h.chat('Own').words?.said, 'the answer');
  expect(chatSays(h.chat('Own'))).toMatchObject({ kind: 'said', text: 'The menu fits on small screens now, also with long names.' });

  await h.close(true);
  h = open = await startHarness(opts);
  await h.waitFor(() => found(), 'the chat after a restart');
  expect(says()!.text).toBe(text);
  expect(isNew([found()])).toBe(true);
  expect(isNew([h.chat('Own')])).toBe(true);
});

it('finds them in a store from before, where the last order stands behind a thousand lines of work', () => {
  const store = new Store(path.join(home, 'old'));
  const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  let i = 0;
  const add = (item: Parameters<Store['appendTranscript']>[2]) => store.appendTranscript('c', at(++i), item);
  add({ type: 'user_text', from: 'user', text: 'Sort the price list by name.' });
  add({ type: 'assistant_text', text: 'The price list is sorted by name.' });
  for (let n = 0; n < 1000; n++) add(n % 2 ? { type: 'tool_result', callId: `t${n - 1}`, ok: true, text: 'x' } : { type: 'tool_call', callId: `t${n}`, name: 'Read', input: {}, subagentOf: null });
  const kept = store.saidSince('c', 0);
  expect(kept.length).toBeLessThan(100);
  expect(kept.map((e) => e.seq)).toEqual(kept.map((e) => e.seq).sort((a, b) => a - b));
  expect(kept.slice(0, 2).map((e) => e.item.type)).toEqual(['user_text', 'assistant_text']);
  store.close();
});

it('knows a name that is only the start of the first order', () => {
  const order = '/Users/a/shop/START.md\n\nSort the price list by name and keep the filter as it is. Test it.';
  const whole = 'Sort the price list by name and keep the filter as it is.';
  expect(wholeName('Sort the price list by name and keep…', () => order)).toBe(whole);
  expect(wholeName('Sort the price list by name and keep the', () => order)).toBe(whole); // as the window cuts it
  expect(wholeName('Sort the price list by name… (2)', () => order)).toBe(`${whole} (2)`);
  expect(wholeName('Sort the price list', () => order)).toBeNull(); // the user's own words: there was room for more
  expect(wholeName('Another name…', () => order)).toBeNull();
});

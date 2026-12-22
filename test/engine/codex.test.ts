// Codex in the engine: off until the user's file switches it on, and shut out of every project that the file does not name.
// Its chats in a terminal: session files written by hand, and a process that holds them open as Codex does.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { processStart, type Process } from '../../src/engine/adapters/common.js';
import * as cx from '../../src/engine/adapters/__fixtures__/codex-files.js';
import { CodexGate } from '../../src/engine/codex-gate.js';
import { accountProblem, type Account, type Project, type TranscriptEvent } from '../../src/shared/protocol.js';
import { ACCOUNTS, git, startHarness, type Harness } from './harness.js';

const CODEX = { name: 'Codex', provider: 'codex' as const, configDir: null, look: { color: 'green' as const, icon: 'circle' as const } };
let h: Harness | undefined;
let home: string;
const running: ChildProcess[] = [];

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-codex-')));
});
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const p of running.splice(0)) p.kill('SIGKILL');
  fs.rmSync(home, { recursive: true, force: true });
});

const project = (id: string, name: string, repoPath: string) => ({ id, name, repoPath }) as Project;

it('is off without a file that says "on", and opens a project only by a name that is its alone or by its folder', () => {
  const file = path.join(home, 'codex.json');
  const gate = new CodexGate(file, home);
  const projects = new Map([project('1', 'My App', '/code/app'), project('2', 'my app', '/code/other'), project('3', 'Site', '/code/site')].map((p) => [p.id, p]));
  const open = () => [...projects.keys()].filter((id) => !gate.refusal(id, projects));
  const says = (text: string) => fs.writeFileSync(file, text);

  expect(gate.on).toBe(false);
  for (const text of ['', '{"on": tru', '[]', 'null', '{"on": "yes", "projects": ["Site"]}', '{"projects": ["Site"]}']) {
    says(text);
    expect([gate.on, open()], text).toEqual([false, []]);
  }
  says('{"on": true}');
  expect([gate.on, open()]).toEqual([true, []]);
  says('{"on": true, "projects": ["my app", "site", 5]}');
  expect(open()).toEqual(['3']);
  says('{"on": true, "projects": ["/code/app"]}');
  expect(open()).toEqual(['1']);
  expect(new CodexGate(null, home).on).toBe(false);
});

it('adds no account, starts no chat and takes no message where the file does not allow it, whoever asks', async () => {
  h = await startHarness({ home, dataDir: path.join(home, 'data'), accounts: [...ACCOUNTS, CODEX] });
  const says = (projects: string[], on = true) => fs.writeFileSync(h!.codexFile, JSON.stringify({ on, projects }));
  const add = (name = 'Codex Work') => h!.cmd<Account>({ type: 'add_account', provider: 'codex', name, shareSettings: false, signIn: false });
  // Written into accounts.json by hand, it does not show.
  expect(h.engine.snapshot()).toMatchObject({ codexOn: false });
  expect(h.account('Codex')).toBeUndefined();
  await expect(add()).rejects.toThrow('switched off');
  expect(fs.existsSync(path.join(home, '.codex-work'))).toBe(false);

  says([]);
  expect(h.engine.snapshot().codexOn).toBe(true);
  const added = await add();
  expect(added.configDir).toBe(path.join(home, '.codex-work'));
  expect(fs.statSync(added.configDir!).mode & 0o777).toBe(0o700);
  expect(fs.readFileSync(path.join(added.configDir!, 'config.toml'), 'utf8')).toContain('cli_auth_credentials_store = "file"');

  // Removed and added again: only the same name gets its folder and sign-in, with or without "Codex" in front.
  await h.cmd({ type: 'remove_account', accountId: added.id });
  await expect(add('Проект Work')).rejects.toThrow('~/.codex-work belongs to "Codex Work", which you removed.');
  for (const name of ['Work', 'Codex Work']) {
    expect((await add(name)).id).toBe(added.id);
    if (name === 'Work') await h.cmd({ type: 'remove_account', accountId: added.id });
  }

  const { projectId } = await h.setup({ Master: 'Claude Work' });
  await h.cmd({ type: 'create_project', name: 'Secret', repoPath: fs.mkdtempSync(path.join(home, 'secret-')), baseBranch: 'main' }).catch(() => {});
  const body = { type: 'open_chat', projectId, taskId: null, parentId: null, name: 'Cx', accountId: added.id, model: 'gpt', effort: null, permissionMode: 'auto', firstMessage: null } as const;
  await expect(h.cmd(body)).rejects.toThrow('the project "Demo" is not open for Codex');
  let reply = '';
  h.scripts.set('Master', async (_p, ctx) => ((reply = (await ctx.call('open_chat', { name: 'Cx', account: 'Codex Work', purpose: 'x', reason: 'y' })).text), 'done'));
  await h.cmd({ type: 'send', chatId: h.chat('Master').id, text: 'go' });
  await h.waitFor(() => reply, 'the answer of the tool');
  expect(reply).toContain('not open for Codex');
  expect(h.codex.started).toEqual([]);

  says(['demo']);
  await h.cmd(body);
  await h.cmd({ type: 'send', chatId: h.chat('Cx').id, text: 'hello' });
  await h.waitFor(() => h!.turns.find((t) => t.chat === 'Cx' && t.result), 'its turn');
  const { closed } = h.codex.started[0]!.options;
  expect(closed).toEqual(expect.arrayContaining([h.dataDir, path.join(home, '.claude'), '/fake/.claude-personal', ...h.engine.snapshot().projects.filter((p) => p.name === 'Secret').map((p) => p.repoPath)]));
  expect(closed).not.toContain(h.repo);

  // Shut again: also for a chat that runs.
  const turns = h.turns.length;
  says([]);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Cx').id, text: 'more' })).rejects.toThrow('not open for Codex');
  says(['demo'], false);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Cx').id, text: 'more' })).rejects.toThrow('switched off');
  expect(h.turns.length).toBe(turns);
  await h.engine.probeAccounts(); // so the window neither waits for a check of it nor offers it
  expect(accountProblem(h.account('Codex Work'))?.what).toContain('switched off');
});

it('follows a chat in a terminal with its agents at any depth, and says that a command may wait for the user', async () => {
  const cwd = path.join(home, 'app');
  fs.mkdirSync(cwd);
  git(cwd, 'init', '--quiet', '-b', 'main');
  git(cwd, 'commit', '--quiet', '--allow-empty', '-m', 'first');
  const codexHome = path.join(home, '.codex');
  const [chat, a, b] = [1, 2, 3].map((n) => cx.threadId(n)) as [string, string, string];
  const file = (id: string) => cx.fileOf(codexHome, id);
  cx.write(file(chat), cx.meta(chat, cwd), cx.line('turn_context', { cwd, model: 'gpt-6-codex' }), cx.begins(), cx.asked('Fix the login'), cx.calls('s1', 'spawn_agent', { task_name: 'tests', message: 'Look at the tests' }), cx.starts('s1', a, 'tests'), cx.gave('s1', '{}'));
  cx.write(file(a), cx.meta(a, cwd, chat), cx.begins(), cx.runs('a1', 'npm test'));
  const lock = path.join(codexHome, 'thread-writer-locks', `${chat}.lock`);
  cx.write(lock);

  const holder = spawn('sleep', ['60'], { stdio: ['ignore', 'ignore', 'ignore', fs.openSync(lock, 'a')] });
  running.push(holder);
  const processes: Process[] = [
    { pid: 1, ppid: 0, tty: null, startedAt: 'x', command: '/sbin/launchd' },
    { pid: holder.pid!, ppid: 1, tty: 'ttys001', startedAt: (await processStart(holder.pid!))!, command: 'codex' },
  ];
  let clock = Date.now();
  const dataDir = path.join(home, 'data');
  fs.mkdirSync(dataDir);
  fs.writeFileSync(path.join(dataDir, 'codex.json'), '{"on": true}');
  h = await startHarness({ home, dataDir, accounts: [...ACCOUNTS, CODEX], processes: () => processes, openElsewhereCheckMs: 20, followPollMs: 20, now: () => clock });
  const name = 'Fix the login';
  const it = await h.waitFor(() => h!.chat(name), 'the chat');
  expect(it).toMatchObject({ accountId: h.account('Codex').id, found: 'terminal', openElsewhere: true, model: 'gpt-6-codex' });
  const agents = () => (h!.chat(name).agents ?? []).map((x) => `${x.parentId === a ? 'a > ' : ''}${x.name}: ${x.state}${x.step ? `, ${x.step}` : ''}`);
  const saw = (want: string[]) => h!.waitFor(() => JSON.stringify(agents()) === JSON.stringify(want), want.join(' | ')).catch(() => expect(agents()).toEqual(want));
  await saw(['tests: working, Running npm test']);
  const { n, asked } = h.listings;
  await h.waitFor(() => h!.listings.asked > asked + 4, 'more looks');
  expect(h.listings.n).toBe(n); // no codex has started: the processes of this Mac are not listed again

  cx.write(file(a), cx.gave('a1', 'ok'), cx.calls('s2', 'spawn_agent', { task_name: 'docs', message: 'Read the docs' }), cx.starts('s2', b, 'docs'), cx.gave('s2', '{}'));
  cx.write(file(b), cx.meta(b, cwd, a), cx.begins(), cx.runs('b1', 'ls docs'));
  await saw(['tests: working, Thinking', 'a > docs: working, Running ls docs']);
  cx.write(file(b), cx.gave('b1', 'x'), cx.says('Nothing there'), cx.ends('Nothing there'));
  await saw(['tests: working, Thinking', 'a > docs: done']);

  cx.write(file(chat), cx.runs('c1', 'git push'));
  await h.waitFor(() => h!.chat(name).step?.text === 'Running git push', 'its step');
  clock += 11_000; // its file does not say that it waits
  await h.waitFor(() => h!.chat(name).step?.text.includes('or waiting for your yes in its terminal'), 'that nobody knows');
  cx.write(file(chat), cx.gave('c1', 'ok'), cx.says('Pushed.'), cx.ends('Pushed.'));
  await h.waitFor(() => h!.chat(name).step?.text === '1 agent at work', 'the end of its own turn');
  cx.write(file(a), cx.ends('All good'));
  await h.waitFor(() => h!.chat(name).state === 'idle', 'its end');

  const steps = (await h.cmd<TranscriptEvent[]>({ type: 'get_transcript', chatId: it.id, afterSeq: 0 })).map(({ item: i }) =>
    i.type === 'tool_call' ? `${i.subagentOf ?? '-'} calls ${i.callId}` : i.type === 'tool_result' ? `${i.callId} gave` : i.type === 'subagent' ? `${i.callId} ${i.status}${i.text ? `: ${i.text}` : ''}` : 'text' in i ? i.text : i.type,
  );
  expect(steps).toEqual(expect.arrayContaining(['Fix the login', '- calls s1', 's1 started', 's1 calls a1', 'a1 gave', 's1 calls s2', 's2 started', 's2 calls b1', 's2 done: Nothing there', '- calls c1', 'Pushed.', 's1 done: All good']));
  expect(new Set(steps).size).toBe(steps.length); // each once
}, 30_000);

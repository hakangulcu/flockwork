// Codex in the engine: off until the user's file switches it on, and shut out of every project that the file does not name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CodexGate } from '../../src/engine/codex-gate.js';
import type { Account, Project } from '../../src/shared/protocol.js';
import { ACCOUNTS, startHarness, type Harness } from './harness.js';

const CODEX = { name: 'Codex', provider: 'codex' as const, configDir: null, look: { color: 'green' as const, icon: 'circle' as const } };
let h: Harness | undefined;
let home: string;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orch-codex-')));
});
afterEach(async () => {
  await h?.close();
  h = undefined;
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
  const add = () => h!.cmd<Account>({ type: 'add_account', provider: 'codex', name: 'Codex Work', shareSettings: false, signIn: false });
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

  // Shut again: also for a chat that runs.
  const turns = h.turns.length;
  says([]);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Cx').id, text: 'more' })).rejects.toThrow('not open for Codex');
  says(['demo'], false);
  await expect(h.cmd({ type: 'send', chatId: h.chat('Cx').id, text: 'more' })).rejects.toThrow('switched off');
  expect(h.turns.length).toBe(turns);
});

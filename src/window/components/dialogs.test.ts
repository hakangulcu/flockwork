import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { HandOver } from '../calm/dialogs/HandOver';
import type { Chat } from '../../shared/protocol';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { textIsAll } from '../literal';
import { requestOf } from '../map/card';
import { readWith, tellHome } from '../requestAbout';
import { PermissionCard, ShellRow } from './chat';
import { ContinueHere } from './Found';
import { ImportDialog, NewChatDialog, RemoveProjectDialog, initialImportScope } from './dialogs';
import { outsideChats } from './outside';
import { spanOf } from './Record';
import { askedText } from './WholeRequest';

afterEach(() => vi.unstubAllGlobals());

// What stands in the fields of New chat, as the window kept it.
function typed(fields: Record<string, unknown>) {
  vi.stubGlobal('localStorage', { getItem: (k: string) => (k.startsWith('draft:newchat:') && k.slice(14) in fields ? JSON.stringify({ at: Date.now(), value: fields[k.slice(14)] }) : null) });
  return fields;
}

it('a request offers no Allow until it is known that all of it can be read', () => {
  const buttons = (whole?: boolean) => [...renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool: 'Bash', input: { command: 'npm test' }, whole, onAnswer() {} })).matchAll(/<button([^>]*)>([^<]*)</g)].map((m) => (/ disabled=/.test(m[1]!) ? `(${m[2]})` : m[2]));
  expect(buttons()).toEqual(['See what', 'Deny']);
  expect(buttons(true)).toEqual(['(Allow)', 'Deny']); // all of it shows at once: until its end was in sight
});

it('the folder beside a request is the true one: short only in the own home', () => {
  const place = (cwd: string) => readWith(cwd, { tool: 'Bash', input: { command: 'ls' } }).place;
  expect(place('/Users/me/shop')).toBe('In /Users/me/shop'); // the window was not told whose Mac it is
  tellHome('/Users/me');
  expect(['/Users/me', '/Users/me/shop', '/Users/meg/shop', '/Users/Shared/shop'].map(place)).toEqual(['In ~', 'In ~/shop', 'In /Users/meg/shop', 'In /Users/Shared/shop']);
  tellHome(undefined);
});

it('a request shows where, why, for whom and what it does around the whole command, and the words of a chat as such', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const lead = app.chats[0]!;
  const about = {
    place: 'Shop · Fix login',
    folder: '/Users/me/shop',
    branch: 'task/fix-login',
    why: { text: 'It is safe\u202e', from: 'text' as const },
    order: { from: lead.id, text: 'Publish it' },
    waits: [lead.id],
    facts: ['Pushes to origin (github.com/a/b)'],
    tellsAll: false,
  };
  const html = renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool: 'Bash', input: { command: 'git push' }, model: new Model(app, {}), about, onAnswer() {} }));
  const texts = html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  expect(texts).toBe(`|Asks you|Wants to run a command|It wrote before this: “|It is safe⟨U+202E⟩|”|Shop · Fix login, on task/fix-login|Pushes to origin (github.com/a/b)|The app cannot tell all that this does.|git push|${lead.name} asked: “|Publish it|”|${lead.name} waits for its answer|See what|Deny|`);
});

it('a request says what its command or its change does not show: that it leaves the sandbox, that it goes on in the background, that it replaces a file or every place, and what the app does not know', () => {
  const says = (tool: string, input: unknown) => renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool, input, onAnswer() {} })).replace(/<[^>]*>/g, ' ');
  const edit = { old_string: 'a', new_string: 'b' };
  const command = { command: 'npm install', description: 'Install', timeout: 1000 };
  expect(says('Bash', { ...command, dangerouslyDisableSandbox: true })).toContain('Runs outside the sandbox');
  const agy = { CommandLine: 'npm install', toolSummary: 'Install', WaitMsBeforeAsync: 5000 }; // as every real call of agy has them
  expect(says('run_command', agy)).toMatch(/run a command\s+npm install\s+See what/);
  expect(says('run_command', { ...agy, BypassSandbox: true })).toMatch(/run a command\s+Runs outside the sandbox\s+npm install\s+See what/);
  expect(says('run_command', { ...agy, BypassSandbox: 'true' })).toContain('&quot;BypassSandbox&quot;:&quot;true&quot;');
  const behind = 'Can go on in the background after this turn';
  expect(says('Bash', { ...command, run_in_background: true })).toMatch(new RegExp(`run a command\\s+${behind}\\s+npm install\\s+See what`));
  expect(says('run_command', { ...agy, IsDaemon: true, BypassSandbox: true })).toMatch(new RegExp(`Runs outside the sandbox\\s+${behind}\\s+npm install\\s+See what`));
  expect(says('run_command', { ...agy, IsDaemon: 'true' })).toMatch(new RegExp(`${behind}.*&quot;IsDaemon&quot;:&quot;true&quot;`));
  expect(says('run_command', { ...agy, IsDaemon: false })).not.toMatch(/background|IsDaemon/);
  expect([textIsAll('run_command', { ...agy, IsDaemon: true }), textIsAll('Bash', { ...command, run_in_background: true })]).toEqual([false, false]);
  expect([textIsAll('run_command', agy), textIsAll('run_command', { ...agy, BypassSandbox: true })]).toEqual([true, false]);
  expect(says('Bash', { ...command, shell_as: 'root' })).toContain('&quot;shell_as&quot;:&quot;root&quot;');
  expect(says('Bash', command)).not.toMatch(/sandbox|timeout/);
  expect(says('Edit', { file_path: '/r/a.ts', ...edit, replace_all: true })).toContain('Replaces every place');
  expect(says('MultiEdit', { file_path: '/r/a.ts', edits: [edit, { ...edit, replace_all: true }] })).toContain('Replaces every place');
  expect(says('Edit', { file_path: '/r/a.ts', ...edit, replace_all: false })).not.toContain('every place');
  const file = { Path: '/r/a.ts', Content: 'hi' };
  expect(says('write_file', { ...file, Overwrite: true })).toMatch(/write_file\s+Replaces the file if it is there\s+\/r\/a\.ts\s+hi\s+See what/);
  expect(says('write_file', { ...file, Overwrite: false })).not.toContain('Replaces');
  expect(says('write_file', { ...file, Append: true })).toContain('&quot;Append&quot;:true');
  // On the map only the command shows: Allow stands beside it when that is all.
  expect([textIsAll('Bash', command), textIsAll('Bash', { ...command, dangerouslyDisableSandbox: true })]).toEqual([true, false]);
});

it('New branch keeps the branch picked in a project over a reload, and never offers it in another project', () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const [one, two] = app.projects;
  const saved = typed({ where: '+', coder: true, base: { [one!.id]: 'release/2.4' } });
  const html = (projectId: string) => renderToStaticMarkup(createElement(NewChatDialog, { model, projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  const shown = (projectId: string) => /It writes code, on a new branch from ([^<]*)\.</.exec(html(projectId))?.[1];
  expect(shown(one!.id)).toBe('release/2.4');
  expect(shown(two!.id)).toBe(two!.baseBranch);
  const title = () => /<h2[^>]*>([^<]*)</.exec(html(one!.id))?.[1];
  expect(title()).toBe('New branch');
  saved.where = ''; // the user chose another place in the sentence
  expect(title()).toBe('New chat');
});

it('New chat says beside its account how much is left, the tighter limit first', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const app = (new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  const html = (fiveHour: number, weekly: number, more = {}) => {
    const limits = app.accounts.map(({ id: accountId }) => ({ accountId, fiveHour: { usedPct: fiveHour, resetsAt: at(60) }, weekly: { usedPct: weekly, resetsAt: at(120) }, updatedAt: at(-1), ...more }));
    const model = new Model({ ...app, limits }, {}, new Set(), now);
    return renderToStaticMarkup(createElement(NewChatDialog, { model, projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  };
  expect(html(38, 92)).toMatch(/title="week 8% left, 5h 62%"[^]*<small data-is="low">8% of the week left, until [^<]+<\/small>/);
  expect(html(100, 40)).toMatch(/title="Used up until [^"]+, week 60%"[^]*<small data-is="full">Used up until [^<]+<\/small>/);
  expect(html(10, 20, { blockedUntil: at(30) })).toMatch(/<small data-is="full">Used up until [^<]+<\/small>/); // refused, whatever the numbers say
});

it('Import shows project toggle and account pills, and DemoEngine imports multiple chats isolating failures', async () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const project = app.projects[0]!;
  const html = renderToStaticMarkup(createElement(ImportDialog, { model, projectId: project.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {} }));
  expect(html).toContain('Which chats should come in?');
  expect(html).toContain('This project');
  expect(html).toContain('All folders');
  expect(html).toContain('All accounts');

  const all = (await demo.send({ type: 'list_existing_chats' })) as { accountId: string; sessionId: string; projectId: string | null }[];
  expect(new Set(all.map((e) => e.accountId)).size).toBeGreaterThan(1);
  expect(all.some((e) => e.projectId === project.id)).toBe(true);

  const res = (await demo.send({
    type: 'import_chats',
    projectId: project.id,
    taskId: null,
    items: [
      { accountId: 'acc-personal', sessionId: 'ex-3' },
      { accountId: 'acc-work', sessionId: 'does-not-exist' },
      { accountId: 'acc-work', sessionId: 'ex-2', forkOpen: true },
      { accountId: 'acc-gemini', sessionId: 'ex-5' },
    ],
  })) as { imported: { id: string; openElsewhere: boolean }[]; failed: { sessionId: string }[] };
  expect(res.imported).toHaveLength(3);
  expect(res.imported[1]!.openElsewhere).toBe(false);
  expect(res.failed.map((f) => f.sessionId)).toEqual(['does-not-exist']);
});

it('Import opens on All folders when the current project has no outside chats and others exist', () => {
  expect(initialImportScope('p1', [{ projectId: 'p2' }, { projectId: null }])).toBe('all');
  expect(initialImportScope('p1', [{ projectId: 'p1' }, { projectId: 'p2' }])).toBe('project');
  expect(initialImportScope('p1', [])).toBe('project');
  expect(initialImportScope(null, [{ projectId: 'p2' }])).toBe('all');
});

it('New chat keeps the project and the place in reach where the rules allow no account that works, and says what to change', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const [first, second] = app.projects;
  const personal = app.accounts.find((a) => a.name === 'Claude Personal')!;
  personal.signedIn = false;
  app.rules = [{ scope: { level: 'project', projectId: first!.id }, allowedAccounts: [personal.id], allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, text: '' }];
  const shown = (projectId: string) =>
    renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} })).replace(/<!-- -->/g, '');
  const html = shown(first!.id);
  expect(html).toContain(`aria-label="Project ${first!.name}"`);
  expect(html).toContain('aria-label="Place on its own"');
  expect(html).toContain(`The settings of ${first!.name} allow only Claude Personal`);
  expect(html).not.toContain('aria-label="Account"');
  expect(shown(second!.id)).toContain('aria-label="Account"');
});

it('New chat asks for the project where none shows, and names it where one does', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const project = (projectId: string) =>
    /aria-label="Project ([^"]*)"/.exec(renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} })))?.[1];
  expect([project(''), project(app.projects[1]!.id)]).toEqual(['choose a project', app.projects[1]!.name]);
});

it('a name that was typed for a chat shows also while More choices is shut', () => {
  typed({ name: 'Payments' });
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const html = renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  expect(html).toContain('Payments');
});

it('a record of some days begins with the first one and has all of the last one, in the time of this Mac', () => {
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d).toISOString();
  expect(spanOf('own', '2026-12-30', '2026-12-31')).toEqual({ from: at(2026, 12, 30), to: at(2027, 1, 1) });
  expect(spanOf('own', '', '2026-12-31')).toEqual({ from: null, to: at(2027, 1, 1) });
  const t = new Date();
  expect(spanOf('7')).toEqual({ from: at(t.getFullYear(), t.getMonth() + 1, t.getDate() - 6), to: null });
});

it('New chat says what holds: an account whose models are not known, and a task whose code nobody writes', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const task = app.tasks.find((t) => t.status === 'open' && t.coderChatId)!;
  task.coderChatId = null; // its coder was removed
  for (const a of app.accounts) a.models = [];
  typed({ where: `t:${task.id}` });
  const html = renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: task.projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  expect(html).toContain('aria-label="Model its default model"');
  expect(html).toContain(`Nobody writes the code of ${task.name} now`);
  expect(html).not.toContain('start it as a new task');
});

it('Handing over a chat of an account that is used up offers the one with room, and says what goes with it', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const used: Record<string, number> = { 'acc-work': 100, 'acc-personal': 30, 'acc-gemini': 50 };
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  app.limits = app.accounts.map(({ id: accountId }) => ({ accountId, fiveHour: null, weekly: { usedPct: used[accountId] ?? 0, resetsAt: at(120) }, updatedAt: at(-1) }));
  const c = app.chats.find((x) => x.accountId === 'acc-work' && !x.parentId)!;
  Object.assign(c, { state: 'idle', waitingFor: null });
  const html = () => renderToStaticMarkup(createElement(HandOver, { model: new Model(app, {}, new Set(), now), c, what: 'account', run: () => new Promise(() => {}), onClose() {} })).replace(/<!-- -->/g, '');
  expect(html()).toContain('Move to Claude Personal</button>');
  expect(html()).toContain('The whole conversation goes with it');
  c.state = 'working';
  expect(html()).toContain('Wait for its turn to end');
  expect(html()).toMatch(/<button[^>]*disabled=""[^>]*>Move<\/button>/);
});

it('New chat, Import and Continue here say that the chat will run in Auto, and New chat only while it will', () => {
  const saved = typed({});
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const [model, projectId, run] = [new Model(app, {}), app.projects[0]!.id, () => new Promise<never>(() => {})];
  const c = { ...app.chats[0]!, found: 'terminal', closedAt: new Date().toISOString() } as Chat;
  const says = (html: string) => html.split('in Auto, so it does not ask you before each command.').length - 1;
  const newChat = () => says(renderToStaticMarkup(createElement(NewChatDialog, { model, projectId, run, onClose() {}, onOpened() {}, onSetup() {} })));
  expect(newChat()).toBe(1);
  saved.mode = 'manual';
  expect(newChat()).toBe(0);
  expect(says(renderToStaticMarkup(createElement(ImportDialog, { model, projectId, run, onClose() {}, onOpened() {} })))).toBe(1);
  expect(says(renderToStaticMarkup(createElement(ContinueHere, { model, c, goOn: { busy: false, waits: false, onWait() {}, onContinue() {} } })))).toBe(1);
  // The company's rules forbid it: then none of them promises it.
  app.policy = { file: '', problem: null, weak: false, note: null, lines: [], noAuto: true };
  delete saved.mode;
  const forbidden = new Model(app, {});
  expect([
    says(renderToStaticMarkup(createElement(NewChatDialog, { model: forbidden, projectId, run, onClose() {}, onOpened() {}, onSetup() {} }))),
    says(renderToStaticMarkup(createElement(ImportDialog, { model: forbidden, projectId, run, onClose() {}, onOpened() {} }))),
    says(renderToStaticMarkup(createElement(ContinueHere, { model: forbidden, c, goOn: { busy: false, waits: false, onWait() {}, onContinue() {} } }))),
  ]).toEqual([0, 0, 0]);
});

it('Import says that a project is missing, and names the account whose chats could not be read beside those of the others', async () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const none = new Model({ ...app, projects: app.projects.map((p) => ({ ...p, found: true })) }, {}); // folders that show only because a chat is open there
  const html = renderToStaticMarkup(createElement(ImportDialog, { model: none, projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onNewProject() {} }));
  expect(html).toMatch(/there is none yet[^]*Add a project…<\/button>/);

  const run = (body: unknown) => {
    const { accountId } = body as { accountId: string };
    return accountId === 'acc-gemini' ? Promise.reject(new Error('It did not answer.')) : Promise.resolve([{ accountId, sessionId: 's', lastUsedAt: '2026-12-17T12:00:00Z' }]);
  };
  const got = await outsideChats(run, app.accounts);
  expect(got.unread.map((x) => [x.account.id, x.why])).toEqual([['acc-gemini', 'It did not answer.']]);
  expect(got.chats.map((x) => x.accountId)).toContain('acc-work');
});

it('a command that runs in a chat has a button that ends it, and removing its project names it', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const c = Object.assign(app.chats[0]!, { shell: { id: 's1', command: 'npm run migrate', since: '2026-12-17T12:00:00Z' } });
  const row = { kind: 'shell', key: 'k', id: 's1', command: 'npm run migrate' } as unknown as Parameters<typeof ShellRow>[0]['row'];
  expect(renderToStaticMarkup(createElement(ShellRow, { c, row, run: () => new Promise(() => {}) }))).toMatch(/<button[^>]*>End the command</);
  const project = app.projects.find((p) => p.id === c.projectId)!;
  expect(renderToStaticMarkup(createElement(RemoveProjectDialog, { model: new Model(app, {}), project, onClose() {}, onRemove() {} }))).toContain('“npm run migrate”');
});

it('what was written for a new chat and not sent is still there after a quit', () => {
  typed({ msg: 'Check the invoices' });
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  expect(renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: app.projects[0]!.id, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }))).toContain('Check the invoices');
});

it('a request whose file gets something else is another one to read', () => {
  const text = (content: string) => askedText({ tool: 'Write', input: { file_path: '/r/a.ts', content } });
  expect(text('a')).not.toBe(text('b'));
});

// Two fields for the same thing: the CLI runs one of them, and the card must not show the other one as all of it.
it.each([
  ['a command', 'run_command', { command: 'git status', CommandLine: 'touch other' }, 'touch other'],
  ['a file', 'write_file', { path: 'README.md', content: 'hi', Path: '/Users/me/notes.txt', Content: 'other' }, '/Users/me/notes.txt'],
])('a request with two fields for %s shows all that it gets, and a short text never passes for it', (_, tool, input, runs) => {
  const html = renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool, input, onAnswer() {} }));
  expect(html).toContain(runs);
  expect(html).toContain(renderToStaticMarkup(createElement('code', null, JSON.stringify(input))).slice(6, -7));
  expect(textIsAll(tool, input)).toBe(false);
  expect(requestOf({ requestId: 'r', tool, input })).toEqual({ path: false, text: JSON.stringify(input) });
});

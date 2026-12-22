import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { HandOver } from '../calm/dialogs/HandOver';
import type { Chat } from '../../shared/protocol';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { textIsAll } from '../literal';
import { PermissionCard } from './chat';
import { ContinueHere } from './Found';
import { ImportDialog, NewChatDialog, initialImportScope } from './dialogs';
import { spanOf } from './Record';

afterEach(() => vi.unstubAllGlobals());

it('a request offers no Allow until it is known that all of it can be read', () => {
  const buttons = (whole?: boolean) => [...renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool: 'Bash', input: { command: 'npm test' }, whole, onAnswer() {} })).matchAll(/<button([^>]*)>([^<]*)</g)].map((m) => (/ disabled=/.test(m[1]!) ? `(${m[2]})` : m[2]));
  expect(buttons()).toEqual(['See what', 'Deny']);
  expect(buttons(true)).toEqual(['(Allow)', 'Deny']); // all of it shows at once: until its end was in sight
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

it('a request says what its command or its change does not show: that it leaves the sandbox, that it replaces every place, and what the app does not know', () => {
  const says = (tool: string, input: unknown) => renderToStaticMarkup(createElement(PermissionCard, { requestId: 'c:1', tool, input, onAnswer() {} })).replace(/<[^>]*>/g, ' ');
  const edit = { old_string: 'a', new_string: 'b' };
  const command = { command: 'npm install', description: 'Install', timeout: 1000 };
  expect(says('Bash', { ...command, dangerouslyDisableSandbox: true })).toContain('Runs outside the sandbox');
  expect(says('Bash', { ...command, shell_as: 'root' })).toContain('shell_as: &quot;root&quot;');
  expect(says('Bash', command)).not.toMatch(/sandbox|timeout/);
  expect(says('Edit', { file_path: '/r/a.ts', ...edit, replace_all: true })).toContain('Replaces every place');
  expect(says('MultiEdit', { file_path: '/r/a.ts', edits: [edit, { ...edit, replace_all: true }] })).toContain('Replaces every place');
  expect(says('Edit', { file_path: '/r/a.ts', ...edit, replace_all: false })).not.toContain('every place');
  // On the map only the command shows: Allow stands beside it when that is all.
  expect([textIsAll('Bash', command), textIsAll('Bash', { ...command, dangerouslyDisableSandbox: true })]).toEqual([true, false]);
});

it('New task keeps the branch picked in a project over a reload, and never offers it in another project', () => {
  const demo = new DemoEngine(0);
  const app = (demo as unknown as { app: ConstructorParameters<typeof Model>[0] }).app;
  const model = new Model(app, {});
  const [one, two] = app.projects;
  const saved = new Map([['newchat:where', '"+"'], ['newchat:coder', 'true'], ['newchat:base', JSON.stringify({ [one!.id]: 'release/2.4' })]]);
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null });
  const html = (projectId: string) => renderToStaticMarkup(createElement(NewChatDialog, { model, projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  const shown = (projectId: string) => /It writes code, on a new branch from ([^<]*)\.</.exec(html(projectId))?.[1];
  expect(shown(one!.id)).toBe('release/2.4');
  expect(shown(two!.id)).toBe(two!.baseBranch);
  const title = () => /<h2[^>]*>([^<]*)</.exec(html(one!.id))?.[1];
  expect(title()).toBe('New task');
  saved.set('newchat:where', '""'); // the user chose another place in the sentence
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
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'newchat:name' ? '"Payments"' : null) });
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
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'newchat:where' ? JSON.stringify(`t:${task.id}`) : null) });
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
  const saved = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => saved.get(k) ?? null });
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const [model, projectId, run] = [new Model(app, {}), app.projects[0]!.id, () => new Promise<never>(() => {})];
  const c = { ...app.chats[0]!, found: 'terminal', closedAt: new Date().toISOString() } as Chat;
  const says = (html: string) => html.split('in Auto, so it does not ask you before each command.').length - 1;
  const newChat = () => says(renderToStaticMarkup(createElement(NewChatDialog, { model, projectId, run, onClose() {}, onOpened() {}, onSetup() {} })));
  expect(newChat()).toBe(1);
  saved.set('newchat:mode', '"manual"');
  expect(newChat()).toBe(0);
  expect(says(renderToStaticMarkup(createElement(ImportDialog, { model, projectId, run, onClose() {}, onOpened() {} })))).toBe(1);
  expect(says(renderToStaticMarkup(createElement(ContinueHere, { model, c, goOn: { busy: false, waits: false, onWait() {}, onContinue() {} } })))).toBe(1);
  // The company's rules forbid it: then none of them promises it.
  app.policy = { file: '', problem: null, weak: false, note: null, lines: [], noAuto: true };
  saved.clear();
  const forbidden = new Model(app, {});
  expect([
    says(renderToStaticMarkup(createElement(NewChatDialog, { model: forbidden, projectId, run, onClose() {}, onOpened() {}, onSetup() {} }))),
    says(renderToStaticMarkup(createElement(ImportDialog, { model: forbidden, projectId, run, onClose() {}, onOpened() {} }))),
    says(renderToStaticMarkup(createElement(ContinueHere, { model: forbidden, c, goOn: { busy: false, waits: false, onWait() {}, onContinue() {} } }))),
  ]).toEqual([0, 0, 0]);
});

it('New chat says what holds: an account whose models are not known, and a task whose code nobody writes', () => {
  const { app } = new DemoEngine(0) as unknown as { app: ConstructorParameters<typeof Model>[0] };
  const task = app.tasks.find((t) => t.status === 'open' && t.coderChatId)!;
  task.coderChatId = null; // its coder was removed
  for (const a of app.accounts) a.models = [];
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k === 'newchat:where' ? JSON.stringify(`t:${task.id}`) : null) });
  const html = renderToStaticMarkup(createElement(NewChatDialog, { model: new Model(app, {}), projectId: task.projectId, run: () => new Promise(() => {}), onClose() {}, onOpened() {}, onSetup() {} }));
  expect(html).toContain('aria-label="Model its default model"');
  expect(html).toContain(`Nobody writes the code of ${task.name} now`);
  expect(html).not.toContain('start it as a new task');
});

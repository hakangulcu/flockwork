import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppState, RuleSet, UnheardSetting } from '../../shared/protocol';
import { DemoEngine } from '../demo/engine';
import { Model } from '../model';
import { settingLines } from '../palette';
import { flipped, rebased } from '../ruleDraft';
import { Settings, type SettingsAt } from './Settings';

beforeEach(() => vi.stubGlobal('window', {})); // outside the app: no bridge
afterEach(() => vi.unstubAllGlobals());

const demo = () => (new DemoEngine(0) as unknown as { app: AppState }).app;
const page = (app: AppState, at: SettingsAt) =>
  renderToStaticMarkup(createElement(Settings, { model: new Model(app, {}), run: () => new Promise(() => {}), at, from: null, guard: { current: null }, onGo() {}, onBack() {}, onNewProject() {}, onRemoveProject() {}, onTrust() {} }));

// Read from the shared types themselves, so that a setting that is added there without a place on the page fails here.
function settingsOfTheTypes(): string[] {
  const src = readFileSync(new URL('../../shared/protocol.ts', import.meta.url), 'utf8');
  const fields = (name: string, not: string[]) => {
    const body = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(src)![1]!;
    return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!).filter((x) => !not.includes(x));
  };
  const command = (name: string, not: string[]) => [...new RegExp(`type: '${name}';([^}]*)`).exec(src)![1]!.matchAll(/(\w+)\??:/g)].map((m) => m[1]!).filter((x) => !not.includes(x));
  // What the user sets for the whole app at once: every "set" command that is not about one chat. Night mode is no setting: its
  // switch stands in the menu at the top right. How a project's product starts is said on the page where it runs.
  const whole = [...src.matchAll(/type: '(set_\w+)';([^}]*)/g)].filter((m) => !m[2]!.includes('chatId') && !['set_rules', 'set_night_mode', 'set_mix_command'].includes(m[1]!)).map((m) => m[1]!);
  return [
    ...fields('RuleSet', ['scope']),
    ...whole,
    ...command('update_project', ['projectId']),
    // Its colour and sign can be chosen in the earlier look only: in the new one an account has those of its vendor.
    ...command('rename_account', ['accountId', 'local', 'shareSettings', 'look']),
    ...fields('LocalAccountConfig', ['kind', 'auth']), // what it is, and a sign-in that no server needs yet
    ...fields('AccountSharingChoices', []),
  ];
}

it('every setting of the shared types has its line in Settings', () => {
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => (k.startsWith('settings:more:') ? 'true' : null) }); // More is open
  const app = demo();
  app.accounts.push({ ...app.accounts[0]!, id: 'acc-local', name: 'Ollama', provider: 'local', local: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', defaultModel: '', contextWindow: 32_768, maxConcurrent: 1 } });
  const second = app.accounts.find((a) => a.provider === 'claude' && a.configDir !== null)!;
  const html = ['', `p:${app.projects[0]!.id}`, `a:${second.id}`, 'a:acc-local'].map((place) => page(app, { place })).join('');
  const shown = new Set([...html.matchAll(/data-setting="(\w+)"/g)].map((m) => m[1]!));
  const all = settingsOfTheTypes();
  expect(all.length).toBeGreaterThan(20); // the types were found
  expect(all.filter((x) => !shown.has(x))).toEqual([]);
});

// More is shut here: a line behind it that was asked for shows all the same.
it('Cmd+K knows every line of Settings that counts for the whole app, and each of its lines stands on the page where it leads', () => {
  const app = demo();
  app.unheard = { on: true, most: 20, today: 0, ways: [], fixed: null };
  const model = new Model(app, {});
  const lines = settingLines({ model, projects: model.projects });
  const placeOf = (x: (typeof lines)[number]) => (typeof x.at === 'string' ? '' : x.at.place);
  const gone = lines.filter((x) => !new RegExp(`data-(setting|card)="${x.line}"`).test(page(app, { place: placeOf(x), line: x.line })));
  expect(gone).toEqual([]);
  const known = new Set(lines.filter((x) => !placeOf(x)).map((x) => x.line));
  expect([...page(app, { place: '' }).matchAll(/data-setting="(\w+)"/g)].map((m) => m[1]!).filter((x) => !known.has(x))).toEqual([]);
  expect(lines.length).toBeGreaterThan(20);
});

it("the company's rules show as fixed, and a file that cannot be used says so", () => {
  const app = demo();
  app.policy = { file: '/Library/policy.json', problem: null, weak: true, note: 'Ask it@acme.com.', lines: [{ words: 'Chats may push', value: 'no' }] };
  const text = page(app, { place: '' }).replace(/<[^>]*>/g, '');
  expect(text).toContain('Chats may push');
  expect(text).toContain('no (fixed)');
  expect(text).toContain('Ask it@acme.com. This file can be changed without an administrator');
  app.policy = { ...app.policy, problem: "the company's rules in /Library/policy.json cannot be used, so no new work starts: it is not valid JSON", lines: [] };
  expect(page(app, { place: '' }).replace(/<[^>]*>/g, '')).toContain("The company&#x27;s rules in /Library/policy.json cannot be used, so no new work starts: it is not valid JSON.");
});

it('says which model the app asks by itself and how often today, that it asks none while that is off, and gives no switch where a rule decides', () => {
  const app = demo();
  const line = (x: Partial<UnheardSetting>) => {
    app.unheard = { on: true, most: 20, today: 6, ways: [{ provider: 'claude', model: 'Sonnet', effort: 'low' }], fixed: null, ...x };
    const html = page(app, { place: '' }).split('data-setting="set_unheard"')[1]!.split('data-setting=')[0]!;
    return [html.replace(/<div id="[^"]*" hidden="".*/s, '').replace(/<[^>]*>/g, ' '), html.includes('role="switch"'), html.includes('at most 20 a day')] as const;
  };
  expect(line({})).toEqual([expect.stringMatching(/Sonnet compares .* 6 of 20 today\./), true, true]);
  expect(line({ on: false })).toEqual([expect.stringContaining('The app asks no model by itself.'), true, false]);
  expect(line({ fixed: "the company's rules do not let the app ask a model by itself" })).toEqual([expect.stringContaining('The company&#x27;s rules do not let the app ask a model by itself.'), false, false]);
});

it('a project or a task with a value of its own is named at the line, and leads there', () => {
  const app = demo();
  const project = app.projects[0]!;
  const task = app.tasks.find((t) => t.status === 'open' && t.projectId === project.id)!;
  const rule = (scope: RuleSet['scope'], own: Partial<RuleSet>): RuleSet => ({ scope, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, text: '', ...own });
  const lines = (rules: RuleSet[], place = '') => {
    app.rules = rules;
    const at = page(app, { place }).split('data-setting="mayPublish"')[1]!.split('data-setting=')[0]!;
    return [/data-goes="([^"]*)"/.exec(at)?.[1], / in (?:<!-- -->)?([^<]+)<\/span>/.exec(at.replace(/<!-- -->/g, ''))?.[1]];
  };
  const ofProject = rule({ level: 'project', projectId: project.id }, { mayPublish: true });
  const ofTask = rule({ level: 'task', taskId: task.id }, { mayPublish: false });
  expect(lines([ofProject])).toEqual([`p:${project.id}`, project.name]);
  expect(lines([ofTask])).toEqual([`t:${task.id}`, task.name]);
  expect(lines([ofProject, ofTask])[1]).toBe('2 places');
  expect(lines([ofProject, ofTask], `p:${project.id}`)).toEqual([`t:${task.id}`, task.name]); // its own is at the right already
  expect(lines([rule({ level: 'project', projectId: 'gone' }, { mayPublish: true })])[0]).toBeUndefined();
});

it('an account whose sign-in ran out can be signed in again, and out', () => {
  const app = demo();
  const a = app.accounts.find((x) => x.provider === 'claude' && x.signedIn)!;
  a.loginExpiresAt = '2020-01-01T00:00:00Z';
  const card = page(app, { place: `a:${a.id}` }).split('data-card="signin"')[1]!.split('data-card=')[0]!;
  expect([...card.matchAll(/>(Sign (?:in|out))</g)].map((m) => m[1])).toEqual(['Sign in', 'Sign out']);
});

it('a list starts from what counts above it, so that allowing less never allows more', () => {
  const all = ['work', 'personal', 'gemini'];
  const app = { ids: ['work', 'gemini'] }; // the whole app allows two of the three
  expect(flipped(null, app, all, 'gemini')).toEqual(['work']);
  expect(flipped(null, app, all, 'personal')).toEqual(['work', 'gemini', 'personal']);
  expect(flipped(['personal'], app, all, 'work')).toEqual(['personal', 'work']); // its own list counts alone
  expect(flipped(null, null, all, 'gemini')).toEqual(['work', 'personal']);
});

it('rules saved from elsewhere leave what is not saved here as the user has it, and bring in the rest', () => {
  const was: RuleSet = { scope: { level: 'app' }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null }, mayPublish: null, maxChatAgeMinutes: null, handover: { mode: 'order', accounts: ['work'] }, text: 'Old' };
  const draft: RuleSet = { ...was, text: 'Ten new lines ', defaults: { ...was.defaults, effort: 'high' } };
  const now: RuleSet = { ...was, mayPublish: true, handover: { mode: 'order', accounts: ['work', 'third'] }, defaults: { ...was.defaults, accountId: 'work' } };
  expect(rebased(draft, was, now)).toEqual({ ...now, text: 'Ten new lines ', defaults: { accountId: 'work', model: null, effort: 'high' } });
  // Its own save: what the engine made of it counts, and only what was typed since is still not saved.
  const saved = { ...draft, text: 'Ten new lines' };
  expect(rebased({ ...draft, mayPublish: false }, was, saved, draft)).toEqual({ ...saved, mayPublish: false });
});

it('says what goes along when an account is used up only for a choice that moves the chats, also one from above', () => {
  const app = demo();
  const says = (mode: 'off' | 'order' | null, place = '') => {
    app.rules = mode ? [{ scope: { level: 'app' }, text: '', defaults: {}, handover: { mode, accounts: ['acc-personal'] } } as unknown as RuleSet] : [];
    return page(app, { place }).split('data-setting="handover"')[1]!.split('data-setting=')[0]!.includes('st-hint">To the same provider');
  };
  const project = `p:${app.projects[0]!.id}`;
  expect([says(null), says('off'), says('order'), says('off', project), says('order', project)]).toEqual([false, false, true, false, true]);
});

it('says at the line that keeps an account separate, without a press, that git still shows all branches', () => {
  const html = page(demo(), { place: `a:${demo().accounts[0]!.id}` });
  expect(/data-setting="separate".*?st-hint">([^<]*)/s.exec(html)![1]).toContain('git branch');
});

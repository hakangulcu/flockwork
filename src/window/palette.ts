// Pure item list, filtering, and ranking for the Cmd+K command palette.
// Safety rule: palette items only navigate or invoke non-approval window actions — never approve a permission.
import type { Account, Id, Project } from '../shared/protocol';
import { fold } from '../shared/text';
import type { Verdict } from '../shared/verdict';
import { called, pairOf } from './both/words';
import type { Section } from './components/Settings';
import { countOf, isSilent, leftOut, needsHim, needsUser, waitsForHim } from './counts';
import { listWords, taskWords } from './listWords';
import { Model, isWorking, type Shape } from './model';
import { nightLine, nightOn } from './night';
import { IT, NEXT } from './state/pages';
import { switchesOn } from './switches/on';
import { chatsText, taskSummary } from './taskFold';

export type PaletteKind = 'chat' | 'task' | 'project' | 'action';

export type PaletteAction =
  | { type: 'chat'; chatId: Id }
  | { type: 'task'; projectId: Id; taskId: Id }
  | { type: 'both'; first: Id; other: Id }
  | { type: 'home' }
  | { type: 'project'; view: string }
  | { type: 'new_chat' }
  | { type: 'new_task' }
  | { type: 'new_branch' }
  | { type: 'new_project' }
  | { type: 'existing' }
  | { type: 'history' }
  | { type: 'night' }
  | { type: 'small' }
  | { type: 'search_chats'; text: string }
  | { type: 'settings'; section?: Section; place?: string; line?: string } // place, line: SettingsAt
  | { type: 'project_settings' }
  | { type: 'switches'; projectId: Id }
  | { type: 'next_needs' }
  | { type: 'toggle_log' }
  | { type: 'fold_all'; fold: boolean }
  | { type: 'fit_map' };

export interface PaletteItem {
  id: string;
  kind: PaletteKind;
  label: string;
  sub: string;
  keywords: string;
  shortcut?: string;
  dot?: Shape;
  account?: Account;
  needs?: boolean;
  inView: boolean;
  typed?: true; // it shows only once he has typed something: there are too many of its kind to look through
  action: PaletteAction;
}

export interface PaletteContext {
  model: Model;
  projects: readonly Project[]; // in the order of the tabs
  verdicts?: ReadonlyMap<Id, Verdict>; // on the tasks, for the sign that their tab has
  view: string; // the project that shows, or 'all'
  shut: boolean;
  hasFolded: boolean;
  hasUnfolded: boolean;
  needingCount: number;
  canSmall?: boolean; // in the app, not in a browser
}

// The lines of Settings, as they are called there, and the words that people use for them.
interface SettingLine {
  line: string; // data-setting of the line, or the card that is all about it
  at: Section | { place: string; name: string };
  name: string;
  words: string;
}
export function settingLines({ model, projects, canSmall }: Pick<PaletteContext, 'model' | 'projects' | 'canSmall'>): SettingLine[] {
  const { app } = model;
  const has = (provider: string) => model.accounts.some((a) => a.provider === provider);
  const several = (all?: readonly unknown[]) => (all?.length ?? 0) > 1;
  const lines: (SettingLine | false | undefined)[] = [
    { line: 'handover', at: 'limits', name: 'When an account is used up, its chats', words: 'limit handover hand over move stop wait take over' },
    { line: 'localFirst', at: 'limits', name: 'Small jobs try a model on this Mac first', words: 'local ollama' },
    { line: 'allowedAccounts', at: 'permissions', name: 'Chats may use these accounts', words: 'allowed' },
    { line: 'allowedProviders', at: 'permissions', name: 'Chats may run on these providers', words: 'allowed claude gemini' },
    { line: 'mayPublish', at: 'permissions', name: 'Chats may push their branch and open its pull request', words: 'publish github pr git' },
    { line: 'askOutside', at: 'permissions', name: 'Ask me before text from outside gives another chat work', words: 'web page mail injection safety' },
    { line: 'set_chats_cross_account', at: 'permissions', name: 'Chats may write to chats on another account', words: 'messages cross personal work' },
    { line: 'set_loop_brake', at: 'permissions', name: 'After many messages between two chats, ask me if they go on', words: 'loop brake circles' },
    { line: 'defaults', at: 'chats', name: 'A new chat starts on', words: 'default account model effort' },
    { line: 'maxChatAgeMinutes', at: 'chats', name: 'A chat can be used again after it was quiet for', words: 'age old reuse time' },
    { line: 'set_show_open_chats', at: 'chats', name: 'Chats that are open in your terminals show here', words: 'outside import found folders' },
    app.unheard && { line: 'set_unheard', at: 'chats', name: 'When a branch is ready, look for what nobody told you', words: 'branches looks how often a day most warnings decisions undecided' },
    app.watches !== undefined && { line: 'set_watches', at: 'chats', name: 'While chats work, say what goes wrong in them', words: 'watch wrong fails again long check skipped lost agent' },
    canSmall && { line: 'command', at: 'chats', name: 'The flockwork command for your terminal', words: 'shell install path orch' },
    canSmall && { line: 'terminals', at: 'chats', name: 'See the real terminal of chats that you start in a terminal', words: 'shell screen live zshrc claude agy' },
    several(app.openWith?.editors) && { line: 'set_open_with', at: 'chats', name: 'Branches, chats and changed files open in this editor', words: 'open with code ide' },
    several(app.openWith?.terminals) && { line: 'set_open_with', at: 'chats', name: 'Branches and chats open in this terminal', words: 'open with iterm' },
    { line: 'text', at: 'chats', name: 'Every chat gets these instructions', words: 'prompt rules tell' },
    (has('claude') || has('gemini')) && { line: 'set_own_screen', at: 'chats', name: 'Chats have their own screen, or none', words: 'terminal cli drawn claude gemini' },
    { line: 'switches', at: 'projects', name: 'Switches', words: 'mix try finished branches together' },
    { line: 'theme', at: 'look', name: 'Colours of the window', words: 'theme dark light mode colors appearance' },
    { line: 'pages', at: 'look', name: 'Home, All projects and the map', words: 'earlier old new look pages' },
    { line: 'terminal', at: 'look', name: 'Text in terminals', words: 'font size' },
    { line: 'terminalTheme', at: 'look', name: 'Colours of terminals', words: 'theme dark light colors' },
    ...projects.filter((p) => !p.found).flatMap((p): SettingLine[] => {
      const at = { place: `p:${p.id}`, name: p.name };
      return [
        { line: 'trust', at, name: `Trust in ${p.name}`, words: `${p.trusted ? 'trusted' : 'not trusted yet'} permissions safety` },
        { line: 'baseBranch', at, name: `New branches in ${p.name} start from`, words: 'base branch main' },
        { line: 'setupCommand', at, name: `First command in a new worktree of ${p.name}`, words: 'setup install npm' },
        { line: 'copyFiles', at, name: `Files copied into a new worktree of ${p.name}`, words: 'env copy' },
      ];
    }),
    ...model.accounts.flatMap((a): SettingLine[] => {
      const at = { place: `a:${a.id}`, name: a.name };
      return [
        a.local ? { line: 'local', at, name: `How ${a.name} runs`, words: 'address url model context tokens' } : { line: 'sharing', at, name: `What ${a.name} shares`, words: 'account share separate skills memory' },
        { line: 'name', at, name: `Name of ${a.name}`, words: 'account rename' },
      ];
    }),
  ];
  return lines.filter((x) => !!x);
}

export function buildPaletteItems(ctx: PaletteContext): PaletteItem[] {
  const { model, projects, verdicts, view, shut, hasFolded, hasUnfolded, needingCount } = ctx;
  const items: PaletteItem[] = [];
  const live = model.chats.filter((c) => model.live(c));
  const counted = live.filter((c) => !leftOut(model).has(c.id));

  // Chats across all projects (opening a chat never approves a pending permission).
  for (const c of live) {
    const p = model.project(c.projectId);
    const t = model.task(c.taskId);
    const a = model.accountOf(c);
    const needs = needsUser(model, c);
    // The groups of the map: one in a terminal of the user is no shared chat, no other chat can ask it.
    const at = model.standsIn(c);
    const where = [p?.name, model.task(at)?.name ?? (at === 'terminals' ? 'In your terminals' : 'Shared chats')].filter(Boolean).join(' / ');
    items.push({
      id: 'chat:' + c.id,
      kind: 'chat',
      label: c.name,
      sub: needs ? `${where} · ${waitsForHim(model, c) ? model.infoOf(c).doing : 'Ended with a question'}` : where,
      keywords: `${c.name} ${p?.name ?? ''} ${t?.name ?? ''} ${a.name} ${needs ? 'needs you waiting' : ''}`,
      dot: NEXT ? listWords(model, c).sign : model.dot(c),
      account: a,
      needs,
      inView: c.projectId === view,
      action: { type: 'chat', chatId: c.id },
    });
  }

  // Open, suggested, and done tasks across all projects.
  for (const t of model.tasks) {
    if (t.status === 'dismissed') continue;
    const p = model.project(t.projectId);
    const cs = live.filter((c) => c.taskId === t.id);
    const { working, ...sum } = NEXT ? { ...taskWords(model, cs, 0, verdicts), working: cs.filter((c) => model.atWork(c) && !isSilent(c)).length } : taskSummary(model, cs);
    const dot = 'sign' in sum ? sum.sign : sum.dot;
    const meta =
      t.status === 'suggested'
        ? `Suggested ${IT}`
        : t.status === 'done'
          ? `Done ${IT}`
          : [chatsText(cs.length), working ? `${working} working` : '', t.merged ? 'Merged' : ''].filter(Boolean).join(' · ');
    items.push({
      id: 'task:' + t.id,
      kind: 'task',
      label: t.name,
      sub: [p?.name, meta].filter(Boolean).join(' · '),
      keywords: `${t.name} ${t.branch ?? ''} ${p?.name ?? ''} ${IT} ${t.status}`,
      dot: t.status === 'open' ? dot : undefined,
      needs: t.status === 'open' && sum.needCount > 0,
      inView: t.projectId === view,
      action: { type: 'task', projectId: t.projectId, taskId: t.id },
    });
    const two = t.pair?.made ? null : pairOf(model, t);
    if (two)
      items.push({
        id: 'both:' + t.id,
        kind: 'task',
        label: `Side by side: ${t.name}`,
        sub: [p?.name, ...two.map((x) => called(x.pair.here))].filter(Boolean).join(' · '),
        keywords: `${t.name} both two answers ${IT}`,
        inView: t.projectId === view,
        action: { type: 'both', first: two[0].id, other: two[1].id },
      });
  }

  // Projects (including All projects).
  items.push({
    id: 'proj:all',
    kind: 'project',
    label: 'All projects',
    shortcut: '⌘2',
    sub: `${model.projects.length} ${model.projects.length === 1 ? 'project' : 'projects'} · ${chatsText(counted.length)}`,
    keywords: 'all projects overview',
    inView: view === 'all',
    action: { type: 'project', view: 'all' },
  });
  projects.forEach((p, i) => {
    const cs = counted.filter((c) => c.projectId === p.id);
    const at = countOf(model, p.id);
    const q = needsHim(at);
    const w = NEXT ? at.chats : model.offline ? 0 : cs.filter(isWorking).length;
    items.push({
      id: 'proj:' + p.id,
      kind: 'project',
      label: p.name,
      sub: [chatsText(cs.length), w ? `${w} working` : '', q ? `${q} ${q === 1 ? 'needs' : 'need'} you` : ''].filter(Boolean).join(' · '),
      keywords: `${p.name} ${p.repoPath} project`,
      shortcut: i < 7 ? `⌘${i + 3}` : undefined,
      dot: NEXT ? taskWords(model, cs, at.tasks.length, verdicts).sign : q ? 'waiting' : w ? 'working' : cs.length ? 'done' : 'new',
      needs: q > 0,
      inView: view === p.id,
      action: { type: 'project', view: p.id },
    });
  });

  // Existing window actions.
  const act = (id: string, label: string, sub: string, keywords: string, action: PaletteAction, shortcut?: string) =>
    items.push({ id: 'act:' + id, kind: 'action', label, sub, keywords: `${label} ${sub} ${keywords}`, shortcut, inView: true, action });

  act('home', 'Home', 'What needs you and what is at work', 'start overview', { type: 'home' }, '⌘1');
  if (needingCount > 0) {
    act('next-needs', 'Next one needing you', `${needingCount} waiting`, 'triage jump waiting', { type: 'next_needs' }, '⌘J');
  }
  if (model.projects.length > 0) {
    act('new-chat', 'New chat', 'Open a new chat', 'create start', { type: 'new_chat' }, '⌘N');
    if (NEXT) act('new-task', 'New task', 'Puts chats that belong together under one name on the map', 'group create', { type: 'new_task' });
    act('new-branch', NEXT ? 'New branch…' : 'New task', 'A chat that writes code, on a branch of its own', 'task worktree create', { type: 'new_branch' });
  }
  act('new-project', 'New project', 'Add a repository folder', 'repo add', { type: 'new_project' });
  act('existing', 'Import chats', 'Bring in chats opened outside the app', 'existing resume', { type: 'existing' });
  act('history', 'History', 'Closed chats that were open on this Mac', 'continue resume closed', { type: 'history' });
  act('night', nightLine(nightOn(model)), nightOn(model) ? 'The app asks again when chats go in circles' : 'Chats go on without the app\'s questions until you turn it off', 'sleep awake', { type: 'night' });
  if (ctx.canSmall) act('small', 'Small window', 'Beside your editor: who needs you, what is finished, what is at work', 'narrow pin front', { type: 'small' }, '⌘B');
  act('settings', 'Settings', 'Accounts, limits, permissions, chats, projects and look', 'setup rules preferences options', { type: 'settings' }, '⌘,');
  const section = (at: Section, name: string, sub: string, keywords: string) => act(`settings-${at}`, `Settings: ${name}`, sub, `setup rules ${keywords}`, { type: 'settings', section: at });
  section('accounts', 'Accounts', 'Sign in and out, add one, what they share', 'cli login logout rescan');
  section('limits', 'Limits', 'What chats do when an account is used up', 'handover move local model');
  section('permissions', 'Permissions', 'Which accounts chats may use, and what they may do', 'provider push pull request loop');
  section('chats', 'Chats', 'What a new chat starts on, and its instructions', 'default model effort screen flockwork command terminal');
  section('projects', 'Projects', 'What counts in each one, and Switches', 'repository folder add');
  section('look', 'Look', 'Colours, and text in terminals', 'theme dark light font size');
  settingLines(ctx).forEach(({ line, at, name, words }, i) => {
    const place = typeof at === 'string' ? '' : at.place;
    const of = typeof at === 'string' ? at[0]!.toUpperCase() + at.slice(1) : at.name;
    const sub = `Settings, ${of}`;
    items.push({ id: `set:${i}:${place}:${line}`, kind: 'action', label: name, sub, keywords: words, inView: place === `p:${view}`, typed: true, action: { type: 'settings', place, line, ...(typeof at === 'string' && { section: at }) } });
  });
  for (const p of projects.filter((x) => switchesOn(model, x.id))) act(`switches-${p.id}`, `Switches of ${p.name}`, 'Try finished branches together before anything is merged', 'mix ready merge product run', { type: 'switches', projectId: p.id });
  if (view !== 'all' && model.project(view)) {
    act('project-settings', `Project settings (${model.project(view)!.name})`, `What its new ${NEXT ? 'branches' : 'tasks'} start from, and what its chats may do`, 'config', { type: 'project_settings' });
  }
  if (view !== 'all' && hasUnfolded) {
    act('fold-all', 'Fold all tasks', 'Tuck open tasks in this project', 'collapse', { type: 'fold_all', fold: true }, '⌥⌘[');
  }
  if (view !== 'all' && hasFolded) {
    act('unfold-all', 'Unfold all tasks', 'Expand folded tasks in this project', 'expand', { type: 'fold_all', fold: false }, '⌥⌘]');
  }
  act('toggle-log', shut ? 'Show Messages' : 'Hide Messages', 'What the chats wrote to each other', 'log drawer', { type: 'toggle_log' });
  if (view !== 'all') {
    act('fit-map', 'Fit map', 'Zoom the map to fit everything', 'zoom reset', { type: 'fit_map' }, '⌘0');
  }

  return items;
}

const KIND_RANK: Record<PaletteKind, number> = { chat: 0, task: 1, project: 2, action: 3 };

function matchScore(item: PaletteItem, query: string, words: string[]): number | null {
  const lbl = fold(item.label);
  const hay = `${lbl} ${fold(item.sub)} ${fold(item.keywords)}`;
  if (!words.every((w) => hay.includes(w))) return null;
  if (lbl === query) return 0;
  if (lbl.startsWith(query)) return 1;
  if (words.every((w) => lbl.includes(w))) {
    const wordStart = words.every((w) => lbl.startsWith(w) || lbl.includes(' ' + w) || lbl.includes('-' + w));
    return wordStart ? 2 : 3;
  }
  return 4;
}

export function filterPalette(items: readonly PaletteItem[], rawQuery: string): PaletteItem[] {
  const q = fold(rawQuery).trim();
  const words = q.split(/\s+/).filter(Boolean);
  if (!words.length) {
    return items.filter((x) => !x.typed).sort((a, b) => {
      // Empty query: chats needing you first, then projects, tasks, other chats, actions (preferring current view).
      const bucket = (x: PaletteItem) =>
        x.kind === 'chat' && x.needs ? 0 : x.kind === 'project' ? 1 : x.kind === 'task' ? 2 : x.kind === 'chat' ? 3 : 4;
      const d = bucket(a) - bucket(b);
      if (d) return d;
      if (a.inView !== b.inView) return a.inView ? -1 : 1;
      return 0;
    });
  }
  const scored: { item: PaletteItem; score: number }[] = [];
  for (const item of items) {
    const score = matchScore(item, q, words);
    if (score !== null) scored.push({ item, score });
  }
  return scored
    .sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const ka = KIND_RANK[a.item.kind];
      const kb = KIND_RANK[b.item.kind];
      if (ka !== kb) return ka - kb;
      if (a.item.needs !== b.item.needs) return a.item.needs ? -1 : 1;
      if (a.item.typed !== b.item.typed) return a.item.typed ? 1 : -1; // Settings itself before a line of it
      if (a.item.inView !== b.item.inView) return a.item.inView ? -1 : 1;
      return a.item.label.localeCompare(b.item.label);
    })
    .map((x) => x.item);
}

// Resolve the highlighted palette row by stable item id; falls back to the first item when gone.
export function resolvePaletteSelection(items: readonly Pick<PaletteItem, 'id'>[], selectedId: string | null): number {
  if (!items.length) return -1;
  if (selectedId) {
    const idx = items.findIndex((x) => x.id === selectedId);
    if (idx >= 0) return idx;
  }
  return 0;
}

export function stepPaletteSelection(items: readonly Pick<PaletteItem, 'id'>[], selectedId: string | null, delta: 1 | -1): string | null {
  if (!items.length) return null;
  const cur = resolvePaletteSelection(items, selectedId);
  return items[(cur + delta + items.length) % items.length]!.id;
}

// Pure item list, filtering, and ranking for the Cmd+K command palette.
// Safety rule: palette items only navigate or invoke non-approval window actions — never approve a permission.
import type { Account, Id, Project } from '../shared/protocol';
import { fold } from '../shared/text';
import { called, pairOf } from './both/words';
import type { Section } from './components/Settings';
import { countOf, isSilent, needsHim, waitsForHim } from './counts';
import { listWords, taskWords } from './listWords';
import { Model, isWorking, type Shape } from './model';
import { nightLine, nightOn } from './night';
import { NEXT } from './state/pages';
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
  | { type: 'new_project' }
  | { type: 'existing' }
  | { type: 'history' }
  | { type: 'night' }
  | { type: 'small' }
  | { type: 'search_chats'; text: string }
  | { type: 'settings'; section?: Section }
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
  action: PaletteAction;
}

export interface PaletteContext {
  model: Model;
  projects: readonly Project[]; // in the order of the tabs
  view: string; // the project that shows, or 'all'
  shut: boolean;
  hasFolded: boolean;
  hasUnfolded: boolean;
  needingCount: number;
  canSmall?: boolean; // in the app, not in a browser
}

export function buildPaletteItems(ctx: PaletteContext): PaletteItem[] {
  const { model, projects, view, shut, hasFolded, hasUnfolded, needingCount } = ctx;
  const items: PaletteItem[] = [];
  const live = model.chats.filter((c) => model.live(c));

  // Chats across all projects (opening a chat never approves a pending permission).
  for (const c of live) {
    const p = model.project(c.projectId);
    const t = model.task(c.taskId);
    const a = model.accountOf(c);
    const needs = waitsForHim(model, c);
    // The groups of the map: one in a terminal of the user is no shared chat, no other chat can ask it.
    const at = model.standsIn(c);
    const where = [p?.name, model.task(at)?.name ?? (at === 'terminals' ? 'In your terminals' : 'Shared chats')].filter(Boolean).join(' / ');
    items.push({
      id: 'chat:' + c.id,
      kind: 'chat',
      label: c.name,
      sub: needs ? `${where} · ${model.infoOf(c).doing}` : where,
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
    const { working, ...sum } = NEXT ? { ...taskWords(model, cs), working: cs.filter((c) => model.atWork(c) && !isSilent(c)).length } : taskSummary(model, cs);
    const dot = 'sign' in sum ? sum.sign : sum.dot;
    const meta =
      t.status === 'suggested'
        ? 'Suggested task'
        : t.status === 'done'
          ? 'Done task'
          : [chatsText(cs.length), working ? `${working} working` : '', t.merged ? 'Merged' : ''].filter(Boolean).join(' · ');
    items.push({
      id: 'task:' + t.id,
      kind: 'task',
      label: t.name,
      sub: [p?.name, meta].filter(Boolean).join(' · '),
      keywords: `${t.name} ${t.branch ?? ''} ${p?.name ?? ''} task ${t.status}`,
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
        keywords: `${t.name} both two answers task`,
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
    sub: `${model.projects.length} ${model.projects.length === 1 ? 'project' : 'projects'} · ${chatsText(live.length)}`,
    keywords: 'all projects overview',
    inView: view === 'all',
    action: { type: 'project', view: 'all' },
  });
  projects.forEach((p, i) => {
    const cs = live.filter((c) => c.projectId === p.id);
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
      dot: NEXT ? taskWords(model, cs, at.tasks.length).sign : q ? 'waiting' : w ? 'working' : cs.length ? 'done' : 'new',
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
    act('new-task', 'New task', 'A chat that writes code, on a branch of its own', 'branch create', { type: 'new_task' });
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
  section('look', 'Look', 'Colours, and text in terminals', 'theme dark light font size');
  for (const p of projects.filter((x) => switchesOn(model, x.id))) act(`switches-${p.id}`, `Switches of ${p.name}`, 'Try finished tasks together before anything is merged', 'mix ready merge product run', { type: 'switches', projectId: p.id });
  if (view !== 'all' && model.project(view)) {
    act('project-settings', `Project settings (${model.project(view)!.name})`, 'What its new tasks start from, and what its chats may do', 'config', { type: 'project_settings' });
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
    return [...items].sort((a, b) => {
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

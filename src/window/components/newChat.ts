// What the New chat dialog sends. Kept apart from the dialog so it can be tested.
import { plainName } from '../../engine/letters';
import { CHAT } from '../../shared/arranged';
import type { Chat, Effort, FinishResult, Id, PermissionMode, WindowCommandBody } from '../../shared/protocol';
import { problemOf } from '../accountWords';
import { Model, accountBlocked, type Effective } from '../model';

export interface NewChatForm {
  projectId: Id;
  where: string; // '' shared, '+' in a new task, 't:<task id>' on its own in that task, or the id of the chat it goes under
  underTaskId: Id | null; // the task of that chat
  name: string;
  accountId: Id;
  model: string;
  effort: Effort | null;
  permissionMode: PermissionMode;
  firstMessage: string | null;
  coder: boolean; // answers for the code in its task
  baseBranch?: string; // of a new task; without it, the project's
  group?: Id; // the user's own task in which it stands on the map, on its own or with its new branch
}

// The task a chat placed at `where` belongs to: null for shared, '+' for a new one.
export function taskOfPlace(where: string, underTaskId: Id | null): Id | '+' | null {
  if (where === '+') return '+';
  if (where === '') return null;
  if (where.startsWith('t:')) return where.slice(2);
  return underTaskId;
}

const SAYS = /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const LOOKED_AT = 4000; // of a long text only the start can name it

// What a chat is called when the user gives it no name: the start of the first line that says something, cut between two
// words. The engine refuses some characters in a name (nameProblem): those are left out here. '' when no line says anything.
export function nameFrom(text: string, max = 40): string {
  for (const raw of text.trimStart().slice(0, LOOKED_AT).split(/[\n\r\v\f\x85\u2028\u2029]/)) {
    const line = plainName(raw.replace(/\p{Cs}/gu, '').replace(/\s+/g, ' '));
    if (!SAYS.test(line)) continue;
    let cut = '';
    // One sign may be several characters (an emoji, a letter with its accents): it goes in whole or not at all.
    for (const { segment } of new Intl.Segmenter().segment(line)) {
      if (cut.length + segment.length > max) {
        if (segment !== ' ' && cut.includes(' ')) cut = cut.slice(0, cut.lastIndexOf(' '));
        break;
      }
      cut += segment;
    }
    const name = cut.replace(/[\s.,:;!?]+$/, '');
    if (name) return name;
  }
  return '';
}

// Why no account can work at this place, and the page of Settings that decides it; null when one can.
export function noAccountHere(model: Model, rules: Effective, projectId: Id, taskId: Id | null): { text: string; place: string } | null {
  const all = model.accounts;
  const usable = model.usableAccounts;
  if (!all.length) return { text: 'No Claude Code or Antigravity CLI was found on this Mac. Settings says what to install.', place: '' };
  if (!usable.length) return { text: `No account can run a chat yet: ${all.map((a) => problemOf(a)?.what ?? `${a.name} is being checked`).join('; ')}. Settings says what to do.`, place: '' };
  if (usable.some((a) => !accountBlocked(rules, a))) return null;
  const by = rules.providers && usable.some((a) => !rules.providers!.ids.includes(a.provider)) ? rules.providers.level : (rules.accounts?.level ?? 'app');
  const [whose, place, or] =
    by === 'task' && taskId
      ? [`The settings of ${model.task(taskId)?.name ?? 'this task'}`, `t:${taskId}`, ', or choose another place here']
      : by === 'project'
        ? [`The settings of ${model.project(projectId)?.name ?? 'this project'}`, `p:${projectId}`, ', or choose another project here']
        : ['Your settings', '', ''];
  const allowed = all.filter((a) => !accountBlocked(rules, a));
  if (!allowed.length) return { text: `${whose} allow none of your accounts. Allow one there${or}.`, place };
  const why = allowed.map((a) => problemOf(a)?.what ?? `${a.name} is being checked`).join('. ');
  return { text: `${whose} allow only ${allowed.map((a) => a.name).join(' and ')}. ${why}. Allow another account there${or}.`, place };
}

export const idOf = (data: unknown): Id | null =>
  data && typeof data === 'object' && typeof (data as { id?: unknown }).id === 'string' ? (data as { id: string }).id : null;

type Send = (body: WindowCommandBody) => Promise<unknown>;

export interface Made {
  taskId: Id;
  name: string;
  base?: string; // the branch it starts from, as it was asked for
}

// Opens the chat and returns its id. `memo` lives as long as the dialog: a task made by a try that failed later is used
// again by the next try in the same project instead of making another one. Its branch is there: it cannot start elsewhere.
// cancelled: asked after each step. Then nothing more is made, and a chat that has not begun is taken back; null. The id of
// a chat that was at work already is returned all the same.
export async function openNewChat(run: Send, form: NewChatForm, memo: Record<Id, Made>, cancelled: () => boolean = () => false): Promise<Id | null> {
  const place = taskOfPlace(form.where, form.underTaskId);
  let taskId: Id | null = place === '+' ? null : place;
  if (place === '+') {
    const made = memo[form.projectId];
    if (made && made.base !== form.baseBranch) throw new Error(`The task is there already, on a branch from ${made.base ?? "the project's base branch"}.`);
    taskId = made?.taskId ?? idOf(await run({ type: 'create_task', projectId: form.projectId, name: form.name, ...(form.baseBranch ? { baseBranch: form.baseBranch } : {}) }));
    if (!taskId) throw new Error('The engine did not return the new task.');
    memo[form.projectId] = { taskId, name: made?.name ?? form.name, base: form.baseBranch };
  }
  if (cancelled()) return null;
  const chat = await run({
    type: 'open_chat',
    projectId: form.projectId,
    taskId,
    parentId: form.where !== '' && form.where !== '+' && !form.where.startsWith('t:') ? form.where : null,
    name: form.name,
    accountId: form.accountId,
    model: form.model,
    effort: form.effort,
    permissionMode: form.permissionMode,
    firstMessage: form.firstMessage,
    ...(form.coder && taskId ? { coder: true } : {}),
  });
  const id = idOf(chat);
  // By the key that the map keeps it under: the branch that it leads, or itself. Refused, it stands in Other chats, and the app says why.
  if (id && form.group && !cancelled()) await run({ type: 'arrange_map', projectId: form.projectId, tasks: { [taskId ?? CHAT + id]: form.group } }).catch(() => {});
  if (!id || !cancelled() || !['starting', 'idle'].includes((chat as Chat).state)) return id;
  await run({ type: 'remove_chat', chatId: id });
  return null;
}

// Takes back the tasks that a cancelled start made: Finish removes a worktree only when nothing in it would be lost. What
// stays is returned in words. used: a chat works in it, which Finish would stop.
export async function takeBack(run: Send, memo: Record<Id, Made>, used: (taskId: Id) => boolean): Promise<string | null> {
  const stay: string[] = [];
  for (const [projectId, { taskId, name }] of Object.entries(memo)) {
    delete memo[projectId];
    const done = used(taskId) ? null : ((await run({ type: 'finish_task', taskId }).catch(() => null)) as FinishResult | null);
    if (!done?.removed) stay.push(`“${name}”`);
  }
  if (!stay.length) return null;
  return `Cancelled, but ${stay.length > 1 ? `the tasks ${stay.join(', ')} were made already and stay. Finish them` : `the task ${stay[0]} was made already and stays. Finish it`} if you do not need ${stay.length > 1 ? 'them' : 'it'}.`;
}

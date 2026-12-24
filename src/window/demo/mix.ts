// The mix of a demo project, made of its open tasks: two are on, the third conflicts with the first, and a chat is still at work on
// the fourth. The commands answer as the engine does (src/engine/mix.ts), at once.
import type { Id, MixRun, MixState, MixTask, Task, WindowCommandBody } from '../../shared/protocol';

export type MixCommand = Extract<WindowCommandBody, { type: `${string}_mix` | 'set_mix_command' }>;

export const DEMO_OUTPUT = '> web-app@1.4.0 dev\n> vite\n\n  VITE v7.1.0  ready in 412 ms\n\n  Local:   http://localhost:5173/\n  Network: use --host to expose';
const OFF: MixRun = { command: 'npm run dev', offer: { command: 'npm run dev', runs: 'vite', unclear: false, file: 'package.json' }, confirm: null, is: 'off', at: null, address: null, behind: false, since: null, code: null, why: null, last: '' };
const FILE = 'src/cart/Cart.tsx';

export function demoMix(projectId: Id, all: readonly Task[], now: string): MixState {
  const open = all.filter((t) => t.projectId === projectId && t.status === 'open' && t.branch && !t.merged);
  const tasks = open.map((t, i): MixTask => {
    const own: MixTask = { taskId: t.id, on: false, is: 'ready', waits: null, files: [], commit: null, newer: null, unfit: null };
    if (i < 2) return { ...own, on: true, commit: `c${i}`, newer: i ? 'commits' : null };
    if (i === 2) return { ...own, unfit: { with: 'tasks', others: [{ taskId: open[0]!.id, files: [FILE] }], files: [FILE], text: `It conflicts with "${open[0]!.name}" in ${FILE}.`, by: 'on' } };
    return i === 3 ? { ...own, is: 'not_ready', waits: '"Coder" is still at work' } : own;
  });
  return { ...folderOf(tasks), projectId, at: now, way: 'merge', base: 'main', baseAt: now, tasks, baseNewer: false, gone: [], changed: ['next-env.d.ts'], notes: [], problem: null, doing: null, setup: { command: 'npm ci', is: 'done', at: now, text: 'Setup command "npm ci" finished.' }, merged: null, loses: [], ran: true, run: { ...OFF, is: 'running', at: now, address: 'http://localhost:5173/' } };
}

const folderOf = (tasks: readonly MixTask[]) => ({ folder: '/Users/demo/.orchestrator/worktrees/_mixes/web-app', commit: `mix ${tasks.filter((t) => t.on).map((t) => t.commit).join(' ')}` });

export function demoMixDoes(mix: MixState, cmd: MixCommand, now: string): MixState {
  const run = mix.run ?? OFF;
  const put = (tasks: MixTask[], more: Partial<MixState> = {}): MixState => {
    const since = run.since ?? { in: [], out: [], newer: [], base: false };
    const moved = (on: boolean) => tasks.filter((t) => t.on === on && mix.tasks.some((was) => was.taskId === t.taskId && was.on !== on)).map((t) => t.taskId);
    const isIn = [...since.in, ...moved(true)].filter((id) => !moved(false).includes(id) && !since.out.includes(id));
    const out = [...since.out, ...moved(false)].filter((id) => !moved(true).includes(id) && !since.in.includes(id));
    const newer = [...since.newer, ...tasks.filter((t) => t.on && mix.tasks.some((was) => was.taskId === t.taskId && was.newer === 'commits' && !t.newer)).map((t) => t.taskId)];
    const same = !isIn.length && !out.length && !newer.length;
    return { ...mix, ...folderOf(tasks), merged: null, loses: [], tasks, ran: same && mix.ran, run: run.is === 'running' ? { ...run, behind: !same, since: same ? null : { in: isIn, out, newer, base: false } } : run, ...more };
  };
  switch (cmd.type) {
    case 'get_mix':
      return mix;
    case 'switch_mix': {
      const stays = (t: MixTask) => cmd.on && mix.tasks.some((o) => o.on && o.taskId === t.unfit?.others[0]?.taskId);
      const moves = cmd.taskIds.filter((id) => !mix.tasks.some((t) => t.taskId === id && stays(t)));
      if (!moves.length) return mix;
      return put(mix.tasks.map((t) => (moves.includes(t.taskId) ? { ...t, on: cmd.on, commit: cmd.on ? `c ${t.taskId}` : null, newer: null, unfit: null } : t)));
    }
    case 'update_mix':
      return put(mix.tasks.map((t) => (t.newer === 'commits' ? { ...t, commit: `${t.commit}+`, newer: null } : t)), { baseNewer: false, gone: [] });
    case 'set_mix_command':
      return { ...mix, run: { ...run, command: cmd.command, behind: run.is === 'running' && (!!run.since || cmd.command !== run.command) } };
    case 'start_mix':
      return { ...mix, ...folderOf(mix.tasks), ran: true, run: { ...OFF, command: run.command, is: 'running', at: now, address: 'http://localhost:5173/' } };
    case 'stop_mix':
      return { ...mix, run: { ...OFF, command: run.command } };
    case 'put_back_mix':
      return { ...mix, changed: [] };
    case 'merge_mix': {
      const newer = mix.tasks.find((t) => t.on && t.newer === 'commits');
      if (newer) return { ...mix, merged: { at: now, way: mix.way, done: [], stopped: { taskId: newer.taskId, why: 'It has newer commits than the folder, so nothing was merged. Update first, and look at it again.' } } };
      return put(mix.tasks.filter((t) => !t.on), { merged: { at: now, way: mix.way, done: mix.tasks.filter((t) => t.on).map((t) => t.taskId), stopped: null } });
    }
    case 'remove_mix':
      if (mix.changed.some((f) => !cmd.loses?.includes(f))) return { ...mix, loses: mix.changed };
      return put(mix.tasks.map((t) => ({ ...t, on: false, commit: null, newer: null })), { folder: null, commit: null, baseAt: null, changed: [], setup: null, ran: false, run: { ...OFF, command: run.command } });
  }
}

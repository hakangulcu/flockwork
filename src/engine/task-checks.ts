// How the checks of each open task stand (Task.checks): the last tests, type check, lint and build in its code, read from what its chats
// ran, by the same rules as the page of the task (shared/trail-summary.ts). It starts no turn, asks no model and runs no git.
// - A task is read once after a start, and again when its chats came to rest after a command or an edit, when
//   the user ran a command there himself, or when its code is found in another folder: never at each line.
// - What was known goes as soon as one of them runs or edits something, so nobody takes an old "passed" for the new one.
// - Nothing of it is kept on disk. Where it cannot be read it is tried a few times more, and then stays missing: not known, never "passed".
import type { Chat, EngineEvent, Id, Task, TaskChecks, TrailSummary } from '../shared/protocol.js';
import { appError } from '../shared/clean.js';
import { checksNow } from '../shared/verdict.js';
import { atWork } from './overlap.js';
import { inside } from './trail.js';

const SETTLE_MS = 300; // what ends together is read once
const AGAIN_MS = [2_000, 30_000, 300_000]; // after an error, and then not before something new happens there

export interface TaskChecksDeps {
  task(id: Id): Task | undefined;
  tasks(): Iterable<Task>;
  chat(id: Id): Chat | undefined;
  chats(): Iterable<Chat>;
  read(id: Id): Promise<TrailSummary>;
  put(task: Task, checks: TaskChecks | null): void;
  log(line: string): void;
}

const RAN = new Set(['tool_call', 'tool_result', 'shell', 'shell_end']);
const placeOf = (t: Task): string => `${t.worktreePath}\n${t.codeWorktreePath}`;
const goesOn = (c: Chat): boolean => atWork(c) || !!c.agents?.some((a) => a.state === 'working');

export class TaskChecksWatch {
  private readonly due = new Set<Id>(); // something ran there since it was read
  private readonly read = new Map<Id, string>(); // and where its code was then
  private readonly failed = new Map<Id, number>(); // so often in a row since then
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null;
  private again = false; // something changed while it read
  private closed = false;
  telling = false; // it says now what it read: no news for who looks at the work itself

  constructor(private readonly deps: TaskChecksDeps) {}

  start(): void {
    for (const t of this.deps.tasks()) this.saw({ type: 'task', task: t });
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
  }

  // Every event of the engine comes by here: no disk.
  saw(event: EngineEvent): void {
    if (this.closed || this.telling) return;
    if (event.type === 'task') {
      const { id, status } = event.task;
      if (status !== 'open') return void (this.read.delete(id), this.due.delete(id), this.failed.delete(id));
      if (!this.due.has(id) && this.read.get(id) !== placeOf(event.task)) this.later(id);
    } else if (event.type === 'transcript') {
      const { chatId, item } = event.event;
      if (!RAN.has(item.type)) return;
      for (const t of this.of(this.deps.chat(chatId))) this.later(t.id);
    } else if (event.type === 'chat' || event.type === 'agents') this.wait();
  }

  // The tasks in whose code this chat works: its own, or the one whose folder it stands in.
  private of(chat: Chat | undefined): Task[] {
    return chat ? [...this.deps.tasks()].filter((t) => t.status === 'open' && this.isOf(t, chat)) : [];
  }
  private isOf(t: Task, c: Chat): boolean {
    return c.taskId === t.id || [t.worktreePath, t.codeWorktreePath].some((f) => !!f && inside(f, c.cwd));
  }

  private later(id: Id): void {
    this.due.add(id);
    this.read.delete(id);
    this.failed.delete(id);
    const task = this.deps.task(id);
    if (task?.checks) this.put(task, null);
    this.wait();
  }

  private put(task: Task, checks: TaskChecks | null): void {
    this.telling = true;
    try {
      this.deps.put(task, checks);
    } finally {
      this.telling = false;
    }
  }

  private wait(): void {
    if (this.busy) this.again = true;
    if (this.timer || this.busy || !this.due.size || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.again = false;
      this.busy = this.run().finally(() => {
        this.busy = null;
        if (this.again) this.wait();
      });
    }, SETTLE_MS);
    this.timer.unref();
  }

  private retry(id: Id): void {
    const n = this.failed.get(id) ?? 0;
    if (!this.read.has(id) || n >= AGAIN_MS.length) return;
    this.failed.set(id, n + 1);
    setTimeout(() => {
      if (this.closed || this.failed.get(id) !== n + 1 || !this.read.delete(id)) return; // it was read since, or is due
      this.due.add(id);
      this.wait();
    }, AGAIN_MS[n]).unref();
  }

  // One after the other. A task that is still at work stays due: the end of its last chat leads here again.
  private async run(): Promise<void> {
    const chats = [...this.deps.chats()].filter(goesOn);
    for (const id of [...this.due]) {
      const task = this.deps.task(id);
      if (this.closed) return;
      if (task?.status !== 'open') this.due.delete(id);
      if (task?.status !== 'open' || chats.some((c) => this.isOf(task, c))) continue;
      this.due.delete(id);
      const place = placeOf(task);
      this.read.set(id, place);
      try {
        const checks = checksNow(await this.deps.read(id));
        // Work began meanwhile: what was read is old already.
        if (!this.closed && this.read.get(id) === place && this.deps.task(id) === task) {
          this.failed.delete(id);
          this.put(task, checks);
        }
      } catch (err) {
        if (this.closed) return;
        this.deps.log(`reading how the checks of "${task.name}" stand failed: ${appError(err)}`);
        this.retry(id);
      }
    }
  }
}

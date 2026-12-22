// The processes that this run started: the app's engine, the terminals, and whatever came of them. Nothing else on this Mac
// ever gets a signal: a process counts by its id and its start time, and only if it was seen below one of these.
// What was too quick to be seen there is found by its folder, and only named: it could be a terminal of the user's.
import { execFileSync } from 'node:child_process';

interface Process {
  pid: number;
  parent: number;
  start: string;
  command: string;
}

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const all = (): Process[] =>
  execFileSync('ps', ['-Ao', 'pid=,ppid=,stat=,lstart=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })
    .split('\n')
    .flatMap((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/.exec(line);
      return m && !m[3]!.startsWith('Z') ? [{ pid: Number(m[1]), parent: Number(m[2]), start: m[4]!, command: m[5]! }] : [];
    });
const words = (p: Process) => `process ${p.pid}: ${p.command.length > 100 ? `${p.command.slice(0, 100)}…` : p.command}`;

export class Processes {
  private readonly known = new Map<number, Process>();

  // roots: the ids that the run itself started, now.
  constructor(private readonly roots: () => (number | undefined)[]) {}

  // To be called again and again: what loses its parent is still known then. Gives those that run.
  look(): Process[] {
    const now = all();
    const byPid = new Map(now.map((p) => [p.pid, p]));
    for (const [pid, p] of this.known) if (byPid.get(pid)?.start !== p.start) this.known.delete(pid);
    const below = new Map<number, Process[]>();
    for (const p of now) below.set(p.parent, [...(below.get(p.parent) ?? []), p]);
    const add = (p: Process | undefined) => {
      if (!p || p.pid === process.pid) return;
      this.known.set(p.pid, p);
      for (const child of below.get(p.pid) ?? []) add(child);
    };
    for (const pid of [...this.roots().flatMap((r) => r ?? []), ...this.known.keys()]) add(byPid.get(pid));
    return [...this.known.values()];
  }

  // Others that work in this folder.
  static inFolder(dir: string): string[] {
    let out: string;
    try {
      out = execFileSync('/usr/sbin/lsof', ['-w', '-a', '-d', 'cwd', '-u', String(process.getuid!()), '-Fpn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      return [`unknown: lsof did not answer (${(err as Error).message.split('\n')[0]})`];
    }
    const pids = new Set(out.split('\np').flatMap((block) => (/\nn(.*)/.exec(block)?.[1]?.startsWith(`${dir}/`) ? [parseInt(block.replace(/^p/, ''))] : [])));
    return all().flatMap((p) => (pids.has(p.pid) && p.pid !== process.pid ? [words(p)] : []));
  }

  // Waits until they have ended, then asks them to, then ends them. keep: one that goes on, with its place in the tree only.
  // Resolves with the ones that needed a signal, and the ones that none could end.
  async end(waitMs: number, keep?: number): Promise<{ forced: string[]; left: string[] }> {
    const rest = async (ms: number) => {
      for (const until = Date.now() + ms; ; await nap(100)) {
        const left = this.look().filter((p) => p.pid !== keep);
        if (!left.length || Date.now() > until) return left;
      }
    };
    const forced = new Map<number, string>();
    let left = await rest(waitMs);
    for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
      for (const p of left) {
        forced.set(p.pid, words(p));
        try {
          process.kill(p.pid, signal);
        } catch {
          // it has ended meanwhile, or `left` names it
        }
      }
      if (left.length) left = await rest(3_000);
    }
    return { forced: [...forced.values()], left: left.map(words) };
  }
}

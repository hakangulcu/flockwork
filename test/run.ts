// What a run of the tests has around it: a temp folder of its own, whose processes and files end with it, and shards that take about as long as each other.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { gitConfig, NEVER_TIDIES } from '../src/engine/git-config.js';

// The name is short: a socket's path has at most 103 bytes on macOS, and the tests make folders in this one.
const NAME = /^ot-(\d+)$/;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// The processes that work in the folder: a git hook names it nowhere.
function workingIn(dir: string): Set<number> {
  const shells = ['sh', 'bash', 'zsh', 'git', 'sleep', 'node'].flatMap((name) => ['-c', name]); // to look at all would take a second
  const { stdout } = spawnSync('lsof', ['-a', '-u', String(process.getuid!()), ...shells, '-d', 'cwd', '-F', 'pn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return new Set(stdout.split('\np').flatMap((p) => (p.includes(`${dir}/`) ? [Number(/\d+/.exec(p)![0])] : [])));
}

// Ends every process of the run, with all that those started, and removes the folder.
function endRun(dir: string): string[] {
  const rows = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), command: m[3]! }] : [];
  });
  const there = workingIn(dir);
  const left = new Map(rows.filter((r) => r.pid !== process.pid && (there.has(r.pid) || r.command.includes(`${dir}/`))).map((r) => [r.pid, r.command]));
  for (let before = -1; before !== left.size; ) {
    before = left.size;
    for (const r of rows) if (left.has(r.ppid)) left.set(r.pid, r.command);
  }
  for (const pid of left.keys()) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {} // it has just ended
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch (err) {
    console.error(`The tests' folder is still there: ${(err as Error).message}`);
  }
  return [...left.values()];
}

export default function setup(): () => void {
  const temp = os.tmpdir(); // not its real path, which only lsof says: that ends with this one
  // Runs that were killed could not tidy up.
  for (const name of readdirSync(temp)) {
    const pid = Number(NAME.exec(name)?.[1]);
    if (pid && (pid === process.pid || !alive(pid))) endRun(path.join(temp, name)); // or one that had this pid
  }
  const dir = path.join(temp, `ot-${process.pid}`);
  mkdirSync(dir);
  process.env.TMPDIR = dir; // of the workers, and of all that they start
  Object.assign(process.env, gitConfig(NEVER_TIDIES, process.env)); // git 2.54 can lose commits by that
  realGit();
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    const left = endRun(dir);
    if (left.length) console.error(`The tests left ${left.length} processes, which are ended now:\n${left.map((c) => `  ${c.slice(0, 200)}`).join('\n')}`);
  };
  process.once('exit', end); // also after Ctrl+C
  return end;
}

// The git of macOS only looks for the real one, which costs three times as much as what git does here. The tests run thousands.
function realGit(): void {
  try {
    if (execFileSync('which', ['git'], { encoding: 'utf8' }).trim() !== '/usr/bin/git') return;
    process.env.PATH = `${path.dirname(execFileSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8' }).trim())}:${process.env.PATH}`;
  } catch {} // then the one of the system does it
}

// About how many seconds the longer files take. The others take one or two.
const SECONDS: Record<string, number> = {
  screens: 55, messaging: 50, rules: 48, 'gemini-screens': 40, merge: 34, tasks: 31, limits: 30, finder: 30, worktrees: 26, gemini: 26, 'load-faults': 25,
  server: 20, 'gemini-questions': 15, door: 15, needs: 15, terminal: 14, claude: 12, 'limits-random': 9, lifecycle: 5, orch: 5, 'shell-lines': 5, local: 5, cuts: 4, arranged: 4,
};
const seconds = (spec: TestSpecification) => SECONDS[path.basename(spec.moduleId, '.test.ts')] ?? 1;

// The longest files come first, each into the shard that has the least to do.
export class EvenShards extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const shards = Array.from({ length: this.ctx.config.shard!.count }, () => ({ sum: 0, files: [] as TestSpecification[] }));
    for (const file of await this.sort(files)) {
      const least = shards.reduce((a, b) => (b.sum < a.sum ? b : a));
      least.sum += seconds(file);
      least.files.push(file);
    }
    return shards[this.ctx.config.shard!.index - 1]!.files;
  }
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return [...files].sort((a, b) => seconds(b) - seconds(a) || (a.moduleId < b.moduleId ? -1 : 1));
  }
}

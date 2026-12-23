// The invented shop of the show run: its repositories are sound, and the solutions laid over them do what their tasks ask.
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const here = fileURLToPath(new URL('.', import.meta.url));
const run = promisify(execFile);

let tmp: string;
beforeAll(() => void (tmp = mkdtempSync(path.join(os.tmpdir(), 'show-shop-'))));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// A fresh copy of a repository, with the solutions laid over it.
function copy(repo: string, ...solutions: string[]) {
  const dir = mkdtempSync(path.join(tmp, `${repo}-`));
  cpSync(path.join(here, 'repos', repo), dir, { recursive: true });
  for (const key of solutions) lay(key, dir);
  return dir;
}
const lay = (key: string, dir: string) => cpSync(path.join(here, 'solutions', key), dir, { recursive: true });

// Rejects, with the output of the tests, when one of them is red.
const testsOf = async (dir: string) => Number(/pass (\d+)/.exec((await run('node', ['--test'], { cwd: dir })).stdout)![1]);

describe.each([
  ['shop-api', ['partial-refunds', 'faster-search']],
  ['web-shop', ['order-page-returns']],
  ['help-centre', ['help-page']],
])('%s', (repo, solutions) => {
  it('has green tests, and more of them with each solution', async () => {
    const before = await testsOf(copy(repo));
    expect(before).toBeGreaterThan(0);
    for (const key of solutions) expect(await testsOf(copy(repo, key)), key).toBeGreaterThan(before);
  });
});

it('the faster search is at least ten times faster', async () => {
  const each = async (dir: string) => {
    const { stdout } = await run('node', ['bench/search.js'], { cwd: dir });
    return Number(/^20 searches in 20,000 orders: .* \(([\d.]+) ms each\)\n$/.exec(stdout)![1]);
  };
  const before = await each(copy('shop-api'));
  expect(await each(copy('shop-api', 'faster-search'))).toBeLessThan(before / 10);
});

it('both solutions of shop-api merge into main one after the other', async () => {
  const dir = copy('shop-api');
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir });
  const commit = async (what: string) => {
    await git('add', '-A');
    await git('commit', '-qm', what);
  };
  await git('init', '-q', '-b', 'main');
  await commit('The shop');
  for (const key of ['partial-refunds', 'faster-search']) {
    await git('switch', '-qc', key, 'main');
    lay(key, dir);
    await commit(key);
  }
  await git('switch', '-q', 'main');
  await git('merge', '-q', '--no-ff', '--no-edit', 'partial-refunds');
  await git('merge', '-q', '--no-ff', '--no-edit', 'faster-search'); // rejects at a conflict
  expect(await testsOf(dir)).toBeGreaterThan(await testsOf(copy('shop-api', 'partial-refunds')));
});

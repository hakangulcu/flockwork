import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRepo } from './git.js';

const dir = () => mkdtempSync(path.join(tmpdir(), 'orch-repo-'));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' });

describe('readRepo', () => {
  it("offers the clone's default branch, else the branch checked out, and says when a folder is no repo", async () => {
    expect(await readRepo(dir())).toEqual({ isGitRepo: false, baseBranch: null });

    const origin = dir();
    git(origin, 'init', '-q', '-b', 'trunk');
    git(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first');
    expect(await readRepo(origin)).toEqual({ isGitRepo: true, baseBranch: 'trunk' });

    const clone = path.join(dir(), 'clone');
    execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
    git(clone, 'checkout', '-q', '-b', 'feature');
    expect(await readRepo(clone)).toEqual({ isGitRepo: true, baseBranch: 'trunk' });
  });
});

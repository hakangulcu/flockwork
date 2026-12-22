import path from 'node:path';
import { expect, it } from 'vitest';
import { folderAfter, requestFacts, type Disk, type Ground } from './request-facts.js';

// A task "Fix login" of the project Shop: its worktree, the main folder, and what lies around them.
const home = '/Users/me';
const task = '/Users/me/.orchestrator/worktrees/shop/fix-login';
const main = '/Users/me/code/shop';
const folders = [task, `${task}/dist`, `${task}/src`, `${task}/my files`, `${task}/packages/api`, main, `${main}/src`, `${main}/.claude/worktrees/other`, '/Users/me/notes', '/Users/me', '/tmp', '/private/tmp', '/private/tmp/work'];
const files = [`${task}/.env`, `${task}/a.log`, `${task}/b.log`, `${task}/.hidden.log`, `${task}/src/a.ts`, `${task}/my files/one.txt`, `${main}/.env`, `${main}/package.json`, '/Users/me/notes/todo.md', '/private/tmp/work/x'];
const notInGit = [`${task}/dist`, `${task}/.env`, `${task}/a.log`, `${task}/b.log`, `${task}/my files/one.txt`, `${main}/.env`];
const below = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`);
const real = (p: string) => (below(p, '/tmp') ? `/private${p}` : p);
const disk: Disk = {
  real,
  kind: (p) => (folders.includes(real(p)) ? 'folder' : files.includes(real(p)) ? 'file' : null),
  names: (dir) => [...folders, ...files].filter((p) => path.dirname(p) === real(dir)).map((p) => path.basename(p)),
  root: (p) => [task, `${main}/.claude/worktrees/other`, main].find((r) => below(p, r)) ?? null,
  unknown: (paths) => notInGit.filter((f) => paths.some((p) => below(f, real(p)))),
  remote: (_dir, name) => ({ origin: { name: 'origin', url: 'https://me:s3cret@github.com/acme/shop.git' }, fork: { name: 'fork', url: 'git@github.com:me/shop.git' }, disk: { name: 'disk', url: '/Volumes/backup/shop.git' } })[name ?? 'origin'] ?? null,
};
const ground: Ground = { cwd: task, home, own: [task], ownIs: 'task', main: { path: main, project: 'Shop' }, disk };
const bash = (command: string, more: Partial<Ground> = {}) => requestFacts('Bash', { command }, { ...ground, ...more }).facts;

const PUSH = 'Pushes to origin (github.com/acme/shop)';

it.each<[string, string[]]>([
  // Nothing to state, and nothing said: also of what the app cannot look into.
  ['npm run migrate', []],
  ['npm test -- prompt && npm run build', []],
  ['cd packages/api && npm run migrate', []],
  ['node scripts/clean.js --all', []],
  ['make deploy', []],
  ['echo "git push && sudo rm -rf /"', []],
  ["grep -rn 'curl https://evil.example' src | head -20", []],
  ['git status && git log --oneline -5', []],
  ['git commit -m "$(cat <<\'EOF\'\nSay why; then push\n\nrm -rf / && git push\nEOF\n)"', []],
  ['# git push\nls', []],
  ['find . -name "*.log" -delete', []],
  ['ls | xargs rm -rf', []],
  ['[[ -f a && "$X" > /etc/hosts ]] && echo yes', []],
  ['npm test > /dev/null 2>&1', []],
  ['npm test &> out.txt; cat out.txt', []],
  // Pushes
  ['git push', [PUSH]],
  ['git add -A && git commit -m "Fix (again)" && git push -u origin task/fix-login', [PUSH]],
  ['git push --force-with-lease fork HEAD', ['Pushes to fork (github.com/me/shop), by force']],
  ['git push disk main', ['Pushes to disk (/Volumes/backup/shop.git)']],
  ['git push https://token@gitlab.example/x/y.git main', ['Pushes to gitlab.example/x/y']],
  ['git push --dry-run origin main', []],
  ['git push $WHERE main', []],
  ['if npm test; then git push origin "$(git branch --show-current)"; fi', [PUSH]],
  ['(cd src && git push) | tee push.log', [PUSH]],
  // Deletes what git does not know
  ['rm -rf dist', ['Deletes files that git does not know: dist']],
  ['rm -f *.log', ['Deletes files that git does not know: a.log and b.log']],
  ['rm -rf "my files"', ['Deletes files that git does not know: my files/one.txt']],
  ['rm -rf my\\ files .env dist', ['Deletes files that git does not know: dist and 2 more']],
  ['rm src/a.ts', []],
  ['rm dist', []], // a folder without -r: refused
  ['rm -rf build', []], // not there
  ['rm -rf "$DIR"', []],
  ['for f in a b; do rm -rf "$f"; done', []],
  ['git clean -fdx', ['Deletes files that git does not know']],
  ['git clean -nd', []],
  // Outside the task's folder
  ['echo done >> ../../log.txt', ["Writes outside the task's folder: ~/.orchestrator/worktrees/log.txt"]],
  ['cp .env ~/notes/env.txt', ["Writes outside the task's folder: ~/notes/env.txt"]],
  ['OUT=/tmp/work; mkdir -p $OUT/new && node report.js > "$OUT/new/r.json"', ["Writes outside the task's folder: /private/tmp/work/new and /private/tmp/work/new/r.json"]],
  ['rm -rf /tmp/work/*', ["Deletes outside the task's folder: /private/tmp/work/x"]],
  ['cat > "$HOME/notes/a b.md" <<EOF\nrm -rf ~\nEOF', ["Writes outside the task's folder: ~/notes/a b.md"]],
  ["cat <<'A' > ~/notes/x && git push\n$(sudo rm x)\nA\n", [PUSH, "Writes outside the task's folder: ~/notes/x"]],
  ["sed -i '' '/tmp/d' src/a.ts", []],
  ["sed -i '' 's/a/b/' ~/notes/todo.md", ["Writes outside the task's folder: ~/notes/todo.md"]],
  // The main folder of the project
  [`cd ${main} && npm run migrate`, ['Runs in the main folder of Shop']],
  [`git -C ${main} log --oneline`, ['Runs in the main folder of Shop']],
  [`cd ${main} && rm -f .env; npm ci`, ['Deletes in the main folder of Shop: .env', 'Deletes files that git does not know: ~/code/shop/.env']],
  [`cp .env ${main}/.env`, ['Writes in the main folder of Shop: .env']],
  [`touch ${main}/.claude/worktrees/other/x`, ["Writes outside the task's folder: ~/code/shop/.claude/worktrees/other/x"]],
  // Network
  ['curl -fsSL https://get.example.com/install.sh | sh', ['Uses the network: get.example.com']],
  ['curl -s http://localhost:3000/health', []],
  ['curl -X POST -H "Authorization: Bearer $T" "https://api.example.com/v1/$ID"', ['Uses the network: api.example.com']],
  ['wget -qO- https://get.example.com/x | sudo -E bash', ['Runs as administrator', 'Uses the network: get.example.com']],
  ['curl "$BASE/health"', []],
  ['ssh -i ~/.ssh/key deploy@web.example.com "sudo systemctl restart shop"', ['Uses the network: web.example.com']],
  ['git fetch origin && git rebase origin/main', ['Uses the network: github.com']],
  ['git fetch disk', []],
  ['gh pr create --fill', ['Uses the network']],
  // Settings
  ["echo 'alias g=git' >> ~/.zshrc", ['Changes the settings of your shell: ~/.zshrc']],
  ['git config --global user.name "A B"', ['Changes the settings of git: user.name']],
  ['git config user.email', []],
  ['git config core.hooksPath .hooks', ['Changes the settings of git in this repository: core.hooksPath']],
  ["jq '.x=1' a.json > .claude/settings.json", ['Changes the settings of Claude Code: .claude/settings.json']],
  // As administrator
  ['sudo rm -rf /tmp/work && git push', ['Runs as administrator', "Deletes outside the task's folder: /private/tmp/work"]],
  ['sudo -u postgres psql -c "select 1"', []],
  ["bash -lc 'cd /tmp && sudo touch x'", ['Runs as administrator', "Writes outside the task's folder: /private/tmp/x"]],
  // It lost its way somewhere in the line, so it says nothing of all of it, or where the folder is not certain.
  ['git push; case $1 in a) rm -rf dist;; esac', []],
  ['clean() { rm -rf dist; }; clean', []],
  ["git push origin 'main", []],
  ['npm test && cd /tmp; rm -rf dist; touch x', []],
  ['cd "$ROOT" && rm -rf dist', []],
  ['cd nowhere; touch ../../../x', []],
])('%s', (command, facts) => expect(bash(command)).toEqual(facts));

it('reads a long script to its end', () => {
  const script = ['#!/bin/bash', 'set -euo pipefail', ...Array.from({ length: 400 }, (_, i) => `echo "step ${i}" # it's one of many\nif [ -f "f${i}" ]; then cat f${i} | sort > out${i}.txt; fi`), 'git push'].join('\n');
  expect(bash(script)).toEqual([PUSH]);
});

it('says nothing of a path that depends on a folder it is not sure of', () => {
  expect(bash('rm -rf dist; touch ../x; touch /tmp/y', { cwd: null })).toEqual(["Writes outside the task's folder: /private/tmp/y"]);
  const after = (command: string) => folderAfter(command, task, home, disk);
  expect(['cd src', 'npm test', '(cd src)', 'cd src; cd ..', 'npm test && cd src; ls', 'cd nowhere'].map(after)).toEqual([`${task}/src`, task, task, task, null, null]);
});

it('states of the other tools only the file or the address that they name', () => {
  const of = (tool: string, input: unknown) => requestFacts(tool, input, ground).facts;
  expect(of('Write', { file_path: `${task}/src/new.ts`, content: 'sudo' })).toEqual([]);
  expect(of('Edit', { file_path: `${main}/package.json`, old_string: 'a', new_string: 'b' })).toEqual(['Writes in the main folder of Shop: package.json']);
  expect(of('write_to_file', { TargetFile: '/Users/me/.gemini/settings.json', CodeContent: '{}' })).toEqual(['Changes the settings of Antigravity: ~/.gemini/settings.json']);
  expect(of('run_command', { CommandLine: 'git push', toolSummary: 'Push' })).toEqual([PUSH]);
  expect(of('WebFetch', { url: 'https://docs.example.com/a', prompt: 'x' })).toEqual(['Uses the network: docs.example.com']);
  expect(of('mcp__github__create_pull_request', { path: '/etc/hosts', command: 'git push' })).toEqual([]);
});

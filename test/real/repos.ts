// The three small repositories that the chats work in. All their content is invented; they have no remote.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { RepoKey } from './plan.js';

const lib: Record<string, string> = {
  add: 'export const add = (a, b) => a + b;\n',
  between: 'export function between(n, low, high) {\n  return n >= low && n <= high;\n}\n',
  capital: 'export const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);\n',
  chunk: 'export function chunk(list, size) {\n  const out = [];\n  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));\n  return out;\n}\n',
  count: 'export function count(list, wanted) {\n  let n = 0;\n  for (const x of list) if (x === wanted) n++;\n  return n;\n}\n',
  last: 'export const last = (list) => list[list.length - 1];\n',
  range: 'export function range(n) {\n  return Array.from({ length: n }, (_, i) => i);\n}\n',
  unique: 'export const unique = (list) => [...new Set(list)];\n',
};
const texts: Record<string, string> = {
  bakery: 'The bakery opens at six.\nThe first loaf goes to the baker.\nThe second goes to the cat.\n',
  bridge: 'The old bridge has nine arches.\nOne of them is only paint.\n',
  clock: 'The clock on the square is four minutes slow.\nThe town has agreed to be late with it.\n',
  garden: 'The garden has two gates.\nNobody knows who locks the second one.\n',
  harbour: 'The harbour is quiet in winter.\nThe gulls keep a list of the boats.\n',
  library: 'The library lends umbrellas.\nThey come back drier than the books.\n',
  market: 'The market sells pears by the dozen.\nA dozen is thirteen here.\n',
  train: 'The train is late again.\nThe passengers have started a choir.\n',
};
const tool: Record<string, string> = {
  args: 'export const args = () => process.argv.slice(2);\n',
  color: 'export const bold = (text) => `\\x1b[1m${text}\\x1b[0m`;\n',
  files: "import fs from 'node:fs';\n\nexport const files = (dir) => fs.readdirSync(dir);\n",
  format: 'export const format = (n) => n.toFixed(2);\n',
  help: "export const help = 'usage: sum <file>';\n",
  main: "import { args } from './args.js';\nimport { help } from './help.js';\nimport { numbers } from './read.js';\nimport { sum } from './sum.js';\n\nconst [file] = args();\nconsole.log(file ? sum(numbers(file)) : help);\n",
  read: "import fs from 'node:fs';\n\nexport const numbers = (file) => fs.readFileSync(file, 'utf8').split('\\n').map(Number);\n",
  sum: 'export const sum = (list) => list.reduce((a, b) => a + b, 0);\n',
};

const filesIn = (folder: string, end: string, all: Record<string, string>) => Object.fromEntries(Object.entries(all).map(([name, text]) => [`${folder}/${name}.${end}`, text]));
const CONTENT: Record<RepoKey, { name: string; files: Record<string, string> }> = {
  lib: { name: 'Small library', files: { 'README.md': '# Small library\n\nEight functions, one in each file of src.\n', 'package.json': '{ "name": "small-library", "private": true, "type": "module" }\n', ...filesIn('src', 'js', lib) } },
  texts: { name: 'Short texts', files: { 'README.md': '# Short texts\n\nEight texts about a town that does not exist.\n', ...filesIn('texts', 'md', texts) } },
  tool: { name: 'Small tool', files: { 'README.md': '# Small tool\n\nAdds up the numbers in a file.\n', 'package.json': '{ "name": "small-tool", "private": true, "type": "module" }\n', ...filesIn('src', 'js', tool) } },
};
const WAITS = 'setTimeout(() => console.log("waited"), Number(process.argv[2]) * 1000);\n';

export interface Repo {
  name: string;
  path: string;
}

// Makes a repository of this folder, on main, with all that is in it as its first commit.
export function firstCommit(at: string, settings: string[], message = 'Start'): void {
  const git = (...args: string[]) => execFileSync('git', [...settings.flatMap((s) => ['-c', s]), ...args], { cwd: at, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', message);
}

export function makeRepos(dir: string): Record<RepoKey, Repo> {
  const make = (key: RepoKey): Repo => {
    const at = path.join(dir, key);
    for (const [file, text] of Object.entries({ ...CONTENT[key].files, 'wait.mjs': WAITS })) {
      fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
      fs.writeFileSync(path.join(at, file), text);
    }
    firstCommit(at, ['user.name=Real test', 'user.email=real-test@example.com', 'commit.gpgsign=false']);
    return { name: CONTENT[key].name, path: at };
  };
  return { lib: make('lib'), texts: make('texts'), tool: make('tool') };
}

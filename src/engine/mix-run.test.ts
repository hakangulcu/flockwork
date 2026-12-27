import { expect, it } from 'vitest';
import { runsOf, whyIn } from './mix-run.js';

const said = (scripts: Record<string, string>, start = '') => (command: string) => {
  const { runs, unclear } = runsOf(command, start + JSON.stringify({ scripts }));
  return unclear ? `${runs}?` : runs;
};

it('says what a command runs, with all that it calls, whole and as it is', () => {
  const of = said({ dev: 'npm run -s build && vite', build: 'tsc', prebuild: 'rm -rf dist', start: 'node a.js', x: 'one\ntwo: \u3164' });
  const dev = 'dev: npm run -s build && vite\nprebuild: rm -rf dist\nbuild: tsc';
  for (const c of ['npm run dev', 'npm run-script dev', 'npm rum dev', `npm --silent run "dev"`, `PORT=1 npm run 'dev'`, 'npm run dev -- --prefix web']) expect([c, of(c)]).toEqual([c, dev]);
  for (const c of ['npm start', 'pnpm start', 'yarn run start --port 3', 'bun start']) expect([c, of(c)]).toEqual([c, 'node a.js']);
  expect(of('npm run start && npm run build')).toBe('start: node a.js\nprebuild: rm -rf dist\nbuild: tsc');
  expect(of('npm start;npm run dev')).toBe(`start: node a.js\n${dev}`);
  expect(of('npm run x')).toBe('one⟨U+000A⟩two: ⟨U+3164⟩');
  expect([of('npm run gone'), of('node server.cjs'), of('npx vite')]).toEqual(['', '', '']);
  expect(said({ dev: 'vite' }, '\uFEFF')('npm run dev')).toBe('vite');
});

it('says that it cannot tell, and shows no script of another folder', () => {
  const of = said({ dev: 'vite', build: 'tsc', web: 'npm run dev -w web', ci: 'npm ci', both: 'run-p dev build' });
  const elsewhere = ['-w web', '-w=web', '--workspace=web', '--workspaces', '--prefix web', '--prefix=web', '-C web', '--dir web', '--cwd web', '--filter web'];
  for (const c of [...elsewhere.flatMap((f) => [`npm run dev ${f}`, `npm ${f} run dev`, `pnpm ${f} dev`, `pnpm dev ${f}`, `yarn ${f} dev`]), 'cd web && npm run dev', 'npm_config_prefix=web npm run dev', 'PATH=x; npm run dev'])
    expect([c, of(c)]).toEqual([c, '?']);
  for (const c of ['npm install', 'npm install && npm run dev', '$(npm run dev)', 'npm run $X', 'npm run dev > log', 'time npm run dev', 'npm start', 'bun build', 'pnpm vite', `sh -c 'npm run dev'`]) expect([c, of(c)]).toEqual([c, '?']);
  expect([of('npm run web'), of('npm run ci'), of('npm run both')]).toEqual(['npm run dev -w web?', 'npm ci?', 'run-p dev build?']);
  expect(runsOf('npm run dev', '{')).toEqual({ runs: '', unclear: true });
});

it('takes a line for clear only when it knows each command in it, also inside a script', () => {
  const of = said({ dev: 'vite', bundle: 'vite build', all: 'tsc && npm run bundle', inner: 'exec npm run bundle' });
  const moves = ['cd web', 'chdir web', 'builtin cd web', 'command cd web', 'noglob cd web', 'set -e', 'typeset -x npm_config_workspace=web', 'npm_config_workspace=web', 'FOO=1'];
  for (const c of ['exec npm run dev', 'eval "npm run dev"', `trap 'npm run dev' EXIT`, 'cd web && exec npm run dev', 'n""pm install', 'some-tool && npm run dev', ...moves.map((m) => `${m}; npm run dev`)]) expect([c, of(c)]).toEqual([c, '?']);
  expect(of('npm run inner')).toBe('exec npm run bundle?');
  expect([of('n""pm run dev'), of('make'), of('docker compose up')]).toEqual(['vite', '', '']);
  expect([of('tsc && npm run bundle'), of('NODE_ENV=production PORT=1 npm run dev; echo done')]).toEqual(['vite build', 'vite']);
  expect(of('npm run all')).toBe('all: tsc && npm run bundle\nbundle: vite build');
});

it('reads the text of a branch in a time that does not grow with its flags', () => {
  const at = Date.now();
  for (const dev of [`npm ${'--aa '.repeat(26)}!`, `npm run ${'"'.repeat(20_001)}`, `${'a='.repeat(20_000)}npm`, `${'npm; '.repeat(50_000)}`, `npm ${' '.repeat(200_000)}!`]) said({ dev })('npm run dev');
  said(Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`s${i}`, `npm run s${i + 1}`])))('npm run s0');
  expect(Date.now() - at).toBeLessThan(500);
});

it('shows of a product that fell over from its last error on, and its last lines where it went on after that', () => {
  const stack = Array.from({ length: 14 }, (_, i) => `    at f${i} (/r/a.js:1:1)`).join('\n');
  const error = `Error: Transform failed with 1 error:\n/r/a.ts:3:1: ERROR: Unexpected "}"\n${stack}`;
  const first = (text: string) => whyIn(text).split('\n')[0];
  expect(first(`Error: an older one\n${stack}\nready\n${error}\n\nNode.js v22.16.0\nerror Command failed with exit code 1.`)).toBe('Error: Transform failed with 1 error:');
  expect(first(`${error}\nno table orders, so it stops`)).toBe('    at f3 (/r/a.js:1:1)');
  expect(first(`before\nError: short\n    at f (/r/a.js:1:1)`)).toBe('before');
});

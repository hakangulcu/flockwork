import { expect, it } from 'vitest';
import { checksIn, closingLine, tryOf } from './checks.js';

// "test types?" for a command that tests, and checks types without that its end tells how.
const known = (command: string) => checksIn(command).map((c) => c.kind + (c.tells ? '' : '?')).join(' ');

it('knows tests, type checks and builds by common runners and script names, and whether the end of the command tells how they went', () => {
  const of = (kind: string, ...commands: string[]) => commands.map((c) => [c, kind]);
  for (const [command, kind] of [
    ...of('test', 'npm test', 'npm t', 'cd web && CI=1 npx vitest run -t "a | b"', 'pnpm --filter shop test:unit', 'yarn e2e', 'bun test', 'npm --prefix web run test -- refunds > out.txt 2>&1', './node_modules/.bin/jest', 'uv run pytest -k money', 'python3 -m pytest', 'python manage.py test', 'timeout 60 go test ./...', 'cargo test', './gradlew test', 'node --test', 'make check', 'npm run lint; npm test', 'set -o pipefail; npm test | tail -5', '(cd web && npm test)'),
    ...of('types', 'npx tsc --noEmit -p .', 'npm run typecheck', 'mypy src', 'cargo check'),
    ...of('build', 'npm run build', 'npx vite build', 'make', 'go build ./...', 'yarn build:docs'),
    ...of('test?', 'npm test | tail -20', 'npm test; echo done', 'npm test || true', 'npm test &', 'npm run lint || npm test', 'if npm test; then echo ok; fi'),
    ...of('types test build', 'npm run typecheck && npm test && npm run build'),
    ...of('types? test', 'npm run typecheck\nnpm test'),
    ...of('', 'git commit -m "npm test passes; npm run build too"', 'echo npm test', 'npm install jest', 'npm run lint', 'yarn add vitest', 'npx vitest --version', 'grep -r "cargo test" docs', "cat > run.sh <<'EOF'\nnpm test\nEOF", 'ls # npm test', 'make clean', 'node build.js'),
  ]) expect([command, known(command!)]).toEqual([command, kind]);
});

it('takes the result from the line a runner closes with, and from nothing else', () => {
  for (const [output, end] of [
    [' Test Files  1 passed (1)\n      Tests  9 passed (9)\n   Duration  2 s', 'passed'],
    [' Test Files  1 failed | 1 passed (2)\n      Tests  9 passed (9)', 'failed'],
    ['Test Suites: 2 passed, 2 total\nTests:       31 passed, 31 total', 'passed'],
    ['      Tests  9 passed (9)', null], // a file that did not start would stand above it
    ['===== 2 failed, 5 passed in 0.12s =====', 'failed'],
    ['5 passed in 0.12s', 'passed'],
    ['# pass 4\n# fail 0', 'passed'],
    ['test result: FAILED. 1 passed; 1 failed', 'failed'],
    ['All good, tests passed', null],
  ] as const) expect([output, closingLine('test', output)]).toEqual([output, end]);
  expect(closingLine('types', "a.ts(1,2): error TS2322: Type 'x'")).toBe('failed');
  expect(closingLine('types', '')).toBeNull();
  expect(checksIn('npm run typecheck && echo ok && npm test | tail')).toEqual([{ kind: 'types', tells: false, then: 'test' }, { kind: 'test', tells: false }]);
});

it('takes two commands for the same try when they differ only in where they run and how they print', () => {
  const same = ['npm run lint', 'cd web && npm run lint -- --fix 2>&1 | tail -20', 'npm run lint; echo $?'].map((c) => tryOf(c).join(' '));
  expect(new Set(same)).toEqual(new Set(['npm run lint']));
  expect(tryOf('npm test -- refunds')).toEqual(['npm', 'test', 'refunds']);
});

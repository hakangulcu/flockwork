import { expect, it } from 'vitest';
import { endsOf, onlyRuns, readCommand, tellingLines } from './checks.js';

// "test passed" for a command, how its CLI saw it end, and what it printed.
const says = (command: string, ok = true, output = 'ok') => {
  const reading = readCommand(command);
  const ends = endsOf(reading, ok, output);
  return reading.steps.flatMap((s, i) => (s.kind ? [`${s.kind}${s.name ? ` (${s.name})` : ''} ${ends[i]}`] : [])).join(', ');
};
const VITEST = (failed = 0) => ` Test Files  ${failed ? `${failed} failed | ` : ''}2 passed (${2 + failed})\n      Tests  9 passed (9)`;

it('knows tests, type checks and builds by a closed list of runners and script names, and what else than everything they ran', () => {
  const of = (says: string, ...commands: string[]) => commands.map((c) => [c, says]);
  for (const [command, expected] of [
    ...of('test passed', 'npm test', 'npm t', 'cd web && CI=1 npx vitest run', 'pnpm test', 'bun test', 'npm --prefix web run test > out.txt 2>&1', './node_modules/.bin/jest --ci', 'uv run pytest -q', 'python3 -m pytest', 'timeout 60 go test ./...', 'cargo test', 'npm run lint; npm test', 'set -o pipefail; npm test | tail -5', '(cd web && npm test)', "cat > a.txt <<'EOF'\nnpm run build\nEOF\nnpm test"),
    ...of('types passed', 'npx tsc --noEmit', 'npm run typecheck', 'cargo check'),
    ...of('build passed', 'npm run build', 'npx vite build', 'go build ./...'),
    ...of('test (src/a.test.ts) passed', 'npx vitest run src/a.test.ts', 'npm test -- src/a.test.ts'),
    ...of('test (-t a | b) passed', 'npx vitest run -t "a | b"'),
    ...of('test (--config e2e.ts) passed', 'npx vitest run --config e2e.ts'),
    ...of('test (test:unit) passed', 'pnpm test:unit'),
    ...of('types passed, test passed, build passed', 'npm run typecheck && npm test && npm run build'),
    // No test runs at all, whatever their name says.
    ...of('', 'npm run db:migrate:test', 'npm run start:test', 'npm run lint:test', 'npm run seed:e2e', 'npm run test:db:up', 'npm run clean-test', 'npx jest --clearCache', 'npx vitest init browser', 'npx vitest --version', 'npm test -- --watch', 'pytest --collect-only'),
    ...of('', 'git commit -m "npm test passes; npm run build too"', 'echo npm test', 'npm install jest', 'grep -r "cargo test" docs', 'ls # npm test', "cat > run.sh <<'EOF'\nset -e\nnpm test\nEOF"),
  ]) expect([command, says(command!)]).toEqual([command, expected]);
});

it('says "passed" only where the command proves it, and else that it is not known', () => {
  // [command, ended without an error, output, what is said]
  for (const [command, ok, output, expected] of [
    ['npm test', false, '2 failed', 'test failed'],
    // Its end says nothing of the test, and its output nothing certain.
    ...['npm test | tail -20', 'npm test; echo done', 'npm test || true', 'npx vitest run src/a.test.ts || true', 'npm test &', 'npm run lint || npm test', 'cd x && npm test | grep -v foo'].map((c) => [c, true, 'ok', expect.stringMatching(/unknown$/)] as const),
    // It went on in the background: at its timeout, by the user, or from the start. The words can stand behind an output.
    ['npm test', true, '> vitest run\n\nCommand did not complete within its 300s timeout and was moved to the background (ID: b1).', 'test unknown'],
    ['npm test', true, 'Command was manually backgrounded by user with ID: b2', 'test unknown'],
    ['npm test', true, 'Tool is running as a background task with task id: k/task-2', 'test unknown'],
    // What the runner says wins over an end without an error, and is enough where it speaks alone.
    ['npx vitest run | tail -5', true, VITEST(1), 'test failed'],
    ['npx vitest run | tail -5', true, VITEST(), 'test passed'],
    ['npm test | tail -5', true, VITEST(), 'test unknown'], // the script can run more than one
    ['npx vitest run | grep -v Files', true, VITEST(), 'test unknown'],
    ['npx vitest run | tail -5', true, `[12 lines truncated]\n${VITEST()}`, 'test unknown'],
    ['npm test --workspaces | tail -300', true, `${VITEST()}\n${VITEST()}`, 'test (--workspaces) unknown'],
    ['npm test --workspaces', true, `${VITEST()}\n${VITEST()}`, 'test (--workspaces) passed'],
    ['npx vitest run', true, 'No test files found, exiting with code 0', 'test unknown'],
    ['npx vitest run -t x', true, ' Test Files  1 skipped (1)\n      Tests  40 skipped (40)', 'test (-t x) unknown'],
    // The number of its end, printed right behind it.
    ['npm test > out.txt 2>&1; echo "exit $?"', true, 'exit 0', 'test passed'],
    ['npm test > out.txt 2>&1; echo "exit $?"', true, 'exit 1', 'test failed'],
    ['npm test | tail -3; echo "exit $?"', true, 'exit 0', 'test unknown'], // that of tail
    ['npm run lint || npm test; echo "exit $?"', true, 'exit 0', 'test unknown'], // it may not have run
    ['npm test; echo $?', true, '0\n[more lines truncated]', 'test unknown'], // whose number that is, is not known
    ['set -e; npm test; npm run lint', true, 'ok', 'test passed'],
    ['set -e; set +e; npm test; npm run lint', true, 'ok', 'test unknown'],
    ['set -e; (npm test; ls) && ls', true, 'ok', 'test unknown'], // -e does not hold in front of an &&
    // What came behind an && has a result, so the one before it passed.
    ['npm run typecheck && npx vitest run | tail', true, VITEST(1), 'types passed, test failed'],
    ['npm run typecheck && npm test', false, 'error', 'types unknown, test unknown'],
  ] as const) expect([command, output, says(command, ok, output)]).toEqual([command, output, expected]);
  // Of a loop or a condition nobody knows what ran, and of a command that is not here whole neither.
  for (const c of ['if npm test; then echo ok; fi', 'for d in a b; do (cd $d && npm test); done']) expect(says(c)).toBe('');
  expect(readCommand('npm test && npx vitest ru', true)).toMatchObject({ steps: [], leaves: null });
});

it('keeps the lines of a long output that say how it went', () => {
  const text = ['a', 'FAIL  src/a.test.ts', ...Array.from({ length: 500 }, () => 'x'), VITEST(1), 'b'].join('\n');
  expect(tellingLines(text).split('\n').map((l) => l.trim())).toEqual(['FAIL  src/a.test.ts', ...VITEST(1).split('\n').map((l) => l.trim())]);
});

it('knows a command that only starts a program from one that does more', () => {
  const only = (c: string) => onlyRuns(c, (words) => words[0] === 'agy');
  expect(['agy -p "a; b" | tail -20', 'cd web && agy -p x', 'cat ask.md | agy -p'].map(only)).toEqual([true, true, true]);
  expect(['git commit -am fix && agy -p x', 'agy -p x && npm test', 'for i in 1 2; do agy -p x; done', 'node ask.js'].map(only)).toEqual([false, false, false, false]);
});

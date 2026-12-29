import { expect, it } from 'vitest';
import { endsOf, onlyRuns, readCommand, shorten, tellingLines } from './checks.js';

const VITEST = (failed = 0) => ` Test Files  ${failed ? `${failed} failed | ` : ''}2 passed (${2 + failed})\n      Tests  9 passed (9)`;
// "test passed" for a command, how its CLI saw it end, and what it printed.
const says = (command: string, ok = true, output = VITEST()) => {
  const reading = readCommand(command);
  const ends = endsOf(reading, ok, output);
  return reading.steps.flatMap((s, i) => (s.kind ? [`${s.kind}${s.name ? ` (${s.name})` : ''} ${ends[i]}`] : [])).join(', ');
};
it('knows tests, type checks, linters and builds by a closed list of runners and script names, and what else than everything they ran', () => {
  const of = (says: string, ...commands: string[]) => commands.map((c) => [c, says]);
  for (const [command, expected] of [
    ...of('test passed', 'npm test', 'npm t', 'cd web && CI=1 npx vitest run', 'pnpm test', 'bun test', 'npm --prefix web run test > out.txt 2>&1', './node_modules/.bin/jest --ci', 'uv run pytest -q', 'python3 -m pytest', 'timeout 60 go test ./...', 'make test', 'make -j4 test', 'cargo test', 'npm run docs; npm test', 'set -o pipefail; npm test | tail -5', '(cd web && npm test)', "cat > a.txt <<'EOF'\nnpm run build\nEOF\nnpm test"),
    ...of('types passed', 'npx tsc --noEmit', 'npm run typecheck', 'cargo check'),
    ...of('lint passed', 'npm run lint', 'npx eslint . --max-warnings 0', 'eslint --fix', 'ruff check .', 'npx prettier --check .', 'cargo clippy'),
    ...of('lint (src/a.ts) passed', 'npx eslint src/a.ts'),
    ...of('build passed', 'npm run build', 'npx vite build', 'go build ./...'),
    ...of('test (src/a.test.ts) passed', 'npx vitest run src/a.test.ts', 'npm test -- src/a.test.ts'),
    ...of('test (-t a | b) passed', 'npx vitest run -t "a | b"'),
    ...of('test (--config e2e.ts) passed', 'npx vitest run --config e2e.ts'),
    ...of('test (test:unit) passed', 'pnpm test:unit'),
    ...of('types passed, test passed, build passed', 'npm run typecheck && npm test && npm run build'),
    // No test runs at all, whatever their name says.
    ...of('', 'npm run db:migrate:test', 'npm run start:test', 'npm run lint:test', 'npm run seed:e2e', 'npm run test:db:up', 'npm run clean-test', 'npx jest --clearCache', 'npx vitest init browser', 'npx vitest --version', 'npx vitest -v', 'npx tsc -v', 'npx eslint -v', 'npm test -v', 'npm test -- --watch', 'pytest --collect-only', 'make -n test', 'make -Bn build', 'go test -c ./pkg', 'npx tsc -w'),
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
    ['npm test > out.txt 2>&1; tail -4 out.txt; echo "exit $?"', true, `${VITEST()}\nexit 0`, 'test unknown'], // that of tail
    ['npm test 2>&1; echo "exit $?"', true, `${VITEST()}\nexit 0`, 'test passed'],
    ['npm test > out.txt 2>&1; echo "exit $?"; grep -E "Tests .*passed" out.txt', true, `exit 0\n${VITEST()}`, 'test passed'],
    ['npm test > out.txt 2>&1; echo "exit $?"; cat out.txt old.txt', true, `exit 0\n${VITEST()}`, 'test unknown'],
    ['npm run build > out.txt 2>&1; echo "exit $?"', true, 'exit 0', 'build passed'],
    ['timeout 60 npm test; echo "exit $?"', true, 'exit 124', 'test unknown'],
    ['npm test > out.txt 2>&1; echo "exit $?"', true, 'exit 1', 'test failed'],
    ['npm test | tail -3; echo "exit $?"', true, 'exit 0', 'test unknown'], // that of tail
    ['npx eslint . | tail -3', true, '✖ 3 problems (2 errors, 1 warning)', 'lint failed'],
    ['npm run docs || npm test; echo "exit $?"', true, 'exit 0', 'test unknown'], // it may not have run
    ['npm test; echo $?', true, '0\n[more lines truncated]', 'test unknown'], // whose number that is, is not known
    ['set -e; npm test; npm run docs', true, VITEST(), 'test passed'],
    ['set -e; set +e; npm test; npm run docs', true, VITEST(), 'test unknown'],
    ['set -e; (npm test; ls) && ls', true, VITEST(), 'test unknown'], // -e does not hold in front of an &&
    // What came behind an && has a result, so the one before it passed.
    ['npm run typecheck && npx vitest run | tail', true, VITEST(1), 'types passed, test failed'],
    ['npm run typecheck && npm test', false, 'error', 'types unknown, test unknown'],
    // A failed command: its runner can have summed up well and failed behind that, as in a teardown.
    ['rm -rf out && npx vitest run', false, `Exit code 1\n${VITEST()}`, 'test unknown'],
    ['rm -rf out && npx vitest run; echo "exit $?"', true, `${VITEST()}\nexit 1`, 'test unknown'],
    ['npx vitest run | tail -9', true, `${VITEST()}\n   Duration  1s\n\nerror during close Error: x`, 'test unknown'],
    // They say what else went wrong above their last lines: a limit of the coverage, which can stand in their config.
    ['npx jest --coverage | tail -6', true, 'Test Suites: 3 passed, 3 total\nTests:       9 passed, 9 total', 'test unknown'],
    ['pytest -q | tail -1', true, '5 passed in 0.10s', 'test unknown'],
    // It never began.
    ['npm test', false, 'Permission for this action has been denied. Reason: x', 'test unknown'],
    ['npm test', false, '<tool_use_error>Cancelled: parallel tool call Bash(ls) errored</tool_use_error>', 'test unknown'],
    // Whose lines they are is not known.
    ['cat old.txt && npm test', true, VITEST(), 'test unknown'],
    ['npm test && npm run test:e2e', true, VITEST(), 'test unknown, test (test:e2e) unknown'],
    ['npx vitest run a.test.ts && npx vitest run b.test.ts', true, `${VITEST()}\n${VITEST()}`, 'test (a.test.ts) passed, test (b.test.ts) passed'],
    // Nothing was built.
    ['make build', true, "make: `build' is up to date.", 'build unknown'],
    ['make build > log; echo $?', true, '0', 'build unknown'],
    ['make -i build', true, 'cc: error', 'build (-i) unknown'],
    ['make build', true, 'cc -o a a.c', 'build passed'],
    ['pnpm --filter webb build', true, 'No projects matched the filters in "/r"', 'build (--filter webb) unknown'],
  ] as const) expect([command, output, says(command, ok, output)]).toEqual([command, output, expected]);
  // Of what stands in a loop, behind a condition or in a function nobody knows whether it ran, and of a command that is not here whole neither.
  for (const c of ['for d in a b; do (cd $d && npm test); done', 'if [ -f a ]; then npm test; fi', 't() { npm test; }; t', 't () (npm test)\nt', 'function t { npm test; }; t', 'lint || { npm test; }', 'if [ ! -f a ]; then exit 1; fi; npm test', 'set -e; for d in a b; do lint $d; done; npm test', 'cat list | while read d; do npm test; done']) expect([c, says(c)]).toEqual([c, '']);
  // Beside them it ran, and how it went is not known.
  for (const c of ['if npm test; then echo ok; fi', 'cd web && while ! npm test; do sleep 1; done', '{ npm test; } 2>&1 | tail -3', 'for d in a b; do mkdir $d; done; npm test', 'say() { echo "$1"; }\nnpm test']) expect([c, says(c)]).toEqual([c, 'test unknown']);
  expect(readCommand('npm test && npx vitest ru', true)).toMatchObject({ steps: [], leaves: null });
});

it('takes only words of the shell for a function, a loop or a condition, not what a file or a script holds', () => {
  const page = "function thanksPage() {\n  if (!card) {\n    return 'Thanks';\n  }\n}\nconst show = () => { thanksPage() }";
  for (const c of [
    `cat > src/thanks.js <<'EOF'\n${page}\nEOF\nnode -e "const fs = require('fs');\nfunction put() { fs.appendFileSync('a.test.js', 'x') }\nput()" && npm test`,
    `cat > src/thanks.js <<'EOF' && npm test\n${page}\nEOF`,
    `node -e "${page}" && npm test`,
    `node -e '\nif (a) { b() {} }' && npm test`,
    `# say() { it }\nnpm test`,
    `git commit -m "$(cat <<'EOF'\nAdd thanks() { }\nEOF\n)" && npm test`,
  ]) expect([c, says(c)]).toEqual([c, 'test passed']);
});

it('says "passed" of tests only when the output shows that at least one ran and passed', () => {
  // [command, what it prints when tests passed, what when none did; all end without an error]
  for (const [command, some, ...none] of [
    ['node --test', 'ℹ tests 2\nℹ pass 1\nℹ fail 0\nℹ skipped 1', 'ℹ tests 2\nℹ suites 0\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 2', 'ok 1 - a # SKIP\n1..1\n# tests 1\n# pass 0\n# fail 0'],
    ['npx vitest run', VITEST(), ' Test Files  1 skipped (1)\n      Tests  40 skipped (40)', 'No test files found, exiting with code 0', ' ✓ says "2 passed"'],
    ['npx jest', 'Tests:       1 skipped, 9 passed, 10 total', 'Tests:       2 skipped, 2 total'],
    ['npx mocha', '  5 passing (8ms)', '  0 passing (1ms)\n  2 pending'],
    ['npx playwright test', '  2 skipped\n  5 passed (3.1s)', 'Running 3 tests using 1 worker\n\n  3 skipped'],
    ['bun test', ' 5 pass\n 0 fail', ' 0 pass\n 2 skip\n 0 fail'],
    ['pytest -q', '5 passed, 1 skipped in 0.10s', '2 skipped in 0.01s'],
    ['python3 -m unittest', '..s\n---\nRan 3 tests in 0.001s\n\nOK (skipped=1)', 'ss\n---\nRan 2 tests in 0.000s\n\nOK (skipped=2)', 'Ran 0 tests in 0.000s\n\nOK'],
    ['go test ./...', 'ok  \texample.com/a\t0.2s\n?   \texample.com/b\t[no test files]', '?   \texample.com/b\t[no test files]', 'ok  \texample.com/a\t0.2s [no tests to run]'],
    ['cargo test', 'test result: ok. 3 passed; 0 failed; 0 ignored', 'test result: ok. 0 passed; 0 failed; 2 ignored'],
    ['bundle exec rspec', '3 examples, 0 failures, 1 pending', 'No examples found.\n\n0 examples, 0 failures', '2 examples, 0 failures, 2 pending'],
    ['bin/rails test', '5 runs, 9 assertions, 0 failures, 0 errors, 1 skips', '0 runs, 0 assertions, 0 failures, 0 errors, 0 skips', '2 runs, 0 assertions, 0 failures, 0 errors, 2 skips'],
    ['vendor/bin/phpunit', 'OK (5 tests, 9 assertions)', 'No tests executed!'],
    ['dotnet test', 'Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5', 'No test matches the given testcase filter `Foo` in /r/x.dll'],
    ['mvn test', '[INFO] Tests run: 5, Failures: 0, Errors: 0, Skipped: 1', '[INFO] Tests run: 2, Failures: 0, Errors: 0, Skipped: 2', '[INFO] BUILD SUCCESS'],
    ['./gradlew test', '', '> Task :test NO-SOURCE\n\nBUILD SUCCESSFUL in 1s'],
    ['make test', VITEST(), "make: `test' is up to date.", ''],
    ['npm test', VITEST(), '> echo "no tests yet"\n\nno tests yet', ' Tasks:    0 successful, 0 total\nNo tasks were executed as part of this run.', '> tsc -p test\n'],
  ] as const) {
    if (some) expect([command, says(command, true, some)]).toEqual([command, 'test passed']);
    // Also when the app kept only the lines of a long output that tell.
    if (some) expect([command, says(command, true, shorten(`${'x y\n'.repeat(400)}${some}\n${'x y\n'.repeat(400)}`, 60, 40))]).toEqual([command, 'test passed']);
    for (const out of none) expect([command, out, says(command, true, out)]).toEqual([command, out, 'test unknown']);
  }
});

it('does not follow a command of thousands of steps', () => {
  const from = performance.now();
  expect(says(`set -e\n${'a b\n'.repeat(4_000)}npm test`)).toBe('');
  expect(performance.now() - from).toBeLessThan(500);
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

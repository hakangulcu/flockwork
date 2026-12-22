import { expect, it } from 'vitest';
import { LastCommand } from './last-command.js';

const failed = (command: string, exitCode = 1) => {
  const l = new LastCommand();
  l.follow({ type: 'tool_call', callId: 'a', name: 'Bash', input: { command }, subagentOf: null });
  l.follow({ type: 'tool_result', callId: 'a', ok: false, text: '', exitCode });
  return l.failed !== null;
};

// What only answered "no", "none" or "not the same".
it.each([
  'grep -rn foo src', 'grep -rnE "foo|bar" src', "grep 'a && b' x", 'grep -rn foo src 2>&1', 'grep foo a >out.txt 2>/dev/null', 'grep foo a &> all.txt',
  'git grep foo', 'git -C sub --no-pager grep foo', 'rg "a|b"', 'git diff --quiet', 'git diff --exit-code', 'git diff HEAD~1 --quiet -- src',
  'which node20', 'command -v node20', 'pgrep -f vite', 'lsof -i :5173', '/usr/bin/grep x y', '"/usr/bin/grep" x y', '\\grep x y', 'cd a && grep "x & y" z', 'npm test && grep x y', 'grep x y && npm test',
  'npm test 2>&1 | grep -c Error', 'npm test; grep x y', 'npm test\ngrep x y # none', 'grep foo a; echo', 'find . -name x | xargs grep foo', 'find . | xargs -0 -n 1 -I {} grep -l foo {}', 'find . -exec grep -l foo {} +',
  'if grep -q a b; then echo; fi', 'for f in *; do grep x $f; done', '(cd a; grep x y)', '! grep x y', 'x | test a', '[ -f a ]', '[[ -f a ]]', '[[ -f a && -f b ]]',
  'LC_ALL=C grep a b', 'A="1 2" B=3 grep a b', 'env A=1 grep a b', 'timeout 10 grep -r a .', 'time grep a b', 'n=$(grep -c a $(ls))', 'n="$(grep -c a b)"', 'diff <(sort a | uniq) <(sort b)', "bash -lc 'grep a b'",
  'set -e; grep a b; npm test', 'grep x <<EOF\nit is not\nEOF',
])('takes the 1 of %j for an answer', (command) => expect(failed(command)).toBe(false));

it.each(['npm test', 'npm run grep foo', 'npm run test', 'npx vitest run "grep x"', 'CI=1 npm test', 'time npm test', 'timeout 60 npm test 2>&1', 'grep x y; npm test', 'git diff', 'git commit -m "grep; test"', "bash -lc 'npm test'", 'cat test', "python3 - <<'EOF'\ngrep = 1\nEOF"])('takes the 1 of %j for a failure', (command) => expect(failed(command)).toBe(true));

it('takes any other code of those for a failure', () => expect(failed('grep foo nowhere', 2)).toBe(true));

import { expect, it } from 'vitest';
import { nameInShell, nameOfRun } from './run-name.js';

it('reads the name of a conversation from the command that starts it, and only one that the command gives', () => {
  const names: [string | string[], string | null][] = [
    ['python3 /Users/me/agy-tools/ask.py new basket-tax --mode advisor -f /tmp/n1.md', 'basket-tax'],
    ['cd /tmp/agy-work; python3 ~/agy-tools/ask.py ask basket-tax -f n2.md > n2.out 2>&1; echo "exit $?" >> n2.out', 'basket-tax'],
    ['agy --name "Basket tax" -p "Is it right?"', 'Basket tax'],
    ['~/bin/agy-ask --prompt-file notes/slow-search.md', 'slow-search'],
    ['agy -p "$(cat question.md)" > /tmp/slow-search.out 2>&1 &', 'slow-search'],
    // What a shell writes to a file or what the prompt says is no command.
    ["cat > q.md <<'E'\nagy --name wrong -p x\nE\nagy -p \"$(cat q.md)\"", null],
    ['agy -p "Use --name wrong and > wrong-file.md"', null],
    // Names that many have, that only the shell knows, or two of them.
    ['agy -p "$(cat prompt.md)" > answer-1.txt', null],
    ['python3 ~/agy/ask.py new $LABEL -f "$S/my-notes.md"', null],
    ['agy -p a > slow-search.txt & agy -p b > basket-tax.txt', null],
    // In the list of processes a prompt has no quotes. Of a script in a shell the nearest process says it.
    [['python3 ask.py new basket-tax', `/bin/zsh -c source ~/x.sh && eval 'python3 ~/agy/all.py > slow-search.txt'`], 'basket-tax'],
    [['python3 ask.py', `/bin/zsh -c source ~/x.sh && eval 'cat > q.md <<'"'"'E'"'"'\\012hi\\012E\\012python3 ~/agy/ask.py --label=basket-tax' < /dev/null`], 'basket-tax'],
    [['/usr/bin/python3 ask.py -m Look here; python3 ask.py new wrong --name wrong'], null],
  ];
  expect(names.map(([command]) => typeof command === 'string' ? nameInShell(command) : nameOfRun(command))).toEqual(names.map(([, name]) => name));
});

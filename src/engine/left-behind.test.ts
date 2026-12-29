import { expect, it } from 'vitest';
import { isLeftBy } from './left-behind.js';

const HOME = '/Users/me';
const PY = '/opt/python/MacOS/Python';
const ASK = `${PY} /Users/me/tools/ask.py`;
const shell = (command: string) => `/bin/zsh -c source ~/x.sh && eval '${command.replaceAll("'", `'"'"'`).replaceAll('\n', '\\012').replaceAll('é', 'M-CM-)')}' < /dev/null && pwd -P >| /tmp/cwd`;

it.each<[string, boolean, string, string]>([
  ['the program and every argument', true, 'S=/tmp/a; nohup python3 ~/tools/ask.py new basket-tax -f $S/q.md > $S/q.out 2>&1 & echo $!', `${ASK} new basket-tax -f /tmp/a/q.md`],
  ['a script behind the program that its first line names', true, './ask.sh "two words" é & true', '/bin/bash /code/ask.sh two words M-CM-)'],
  ['a part in brackets: the copy of the shell shows all of the command', true, "(python3 ask.py 'é'\necho done) & true", shell("(python3 ask.py 'é'\necho done) & true")],
  ['one word that only the shell knows, and the name', true, 'python3 ~/tools/ask.py new basket-tax -f $DIR/q.md &', `${ASK} new basket-tax -f /tmp/a/q.md`],
  ['one word that only the shell knows, and nothing that says which', false, 'agy -p "$(cat q.md)" &', 'agy -p Is it right?'],
  ['another argument', false, 'python3 ~/tools/ask.py new basket-tax --fast &', `${ASK} new basket-tax`],
  ['another name', false, 'python3 ~/tools/ask.py new basket-tax -f $DIR/q.md &', `${ASK} new basket-total -f /tmp/a/q.md`],
  ['another folder', false, 'cd /tmp; python3 ~/tools/ask.py new basket-tax &', `${ASK} new basket-tax`],
  ['a part of the command', false, 'echo "python3 ask.py new basket-tax" &', 'python3 ask.py new basket-tax'],
])('%s: %s', (_what, fits, command, line) => expect(isLeftBy(line, '/code', { command, cwd: '/code' }, HOME)).toBe(fits));

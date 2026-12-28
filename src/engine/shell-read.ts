// Reads a line for the shell (zsh or bash) as far as it can be known without running it: which commands stand in it, with
// which words, in which folder. It never guesses. A word that only the shell knows (a variable, what a command prints) is
// null, a folder that is not certain is null, and a line that it cannot follow is null as a whole.
import path from 'node:path';

export interface Word {
  text: string | null; // as the command gets it; null: only the shell knows
  known: string; // what of it is known up to the first part that is not
  glob: boolean; // `text` is a pattern of file names
  raw: string;
  adds?: boolean; // a file that output goes to behind what is there
}

export interface Command {
  words: Word[]; // its name first, without the shell's own words in front of it (AROUND); none: only redirects, or names that are set
  sets: string[]; // the names that are set in front of it
  writes: Word[]; // the files that its output goes to
  input: Word | null; // the file that it reads as its input; with an empty `raw`: not one file
  piped: boolean; // it reads what the command before it writes
  cwd: string | null;
  read?: true; // its text is a line of its own: the commands in it come next
}

export interface ShellPlace {
  cwd: string | null;
  home: string;
  isFolder(dir: string): boolean;
}

class Unsure extends Error {}

const joined = (src: string): string => src.replaceAll('\\\n', ''); // a line that goes on in the next one

const BLANK = /[ \t]/;
const ENDS_WORD = /[ \t\n;&|()<>]/; // no other blank does: a carriage return belongs to the word
const REDIRECT = /^(?:\d+|&)?(?:>>|>\||>&|>|<<<|<<-?|<&|<>|<)/;
const OPENS = new Set(['if', 'while', 'until', 'for', '{']);
const CLOSES = new Set(['fi', 'done', '}']);
const GOES_ON = new Set(['then', 'elif', 'else', 'do', '!', 'time']);
const NOT_READ = new Set(['case', 'esac', 'select', 'function', 'coproc', 'repeat', 'foreach', 'always']);
export const SETS_NAMES = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'read', 'unset', 'set', 'shift', 'getopts', 'mapfile', 'readarray', 'let']);
const LOOPS = new Set(['for', 'while', 'until']);
const TAKES_AWAY = new Set(['rm', 'rmdir', 'mv']);
const END_WORD = /^(?:([\w.+-]+)|'([^'\\\n]+)'|"([^"\\$`\n]+)")$/; // of a here-document, as every shell reads it
const RESERVED = new Set([...OPENS, ...CLOSES, ...GOES_ON, ...NOT_READ]);
const SETS_ONE = /^[A-Za-z_]\w*\+?=/;
const RUNS_HERE = new Set(['source', '.', 'eval']); // in this shell: whatever it does to the folder and the names holds
// Words of the shell in front of a command, which runs in this shell all the same. Of a program like env that is not so.
const ONE_SHELL = new Set(['noglob', 'nocorrect', '-', '-p', '--']); // zsh or bash knows it there (`time -p`), the other finds no command
const NOT_ALIKE = new Set(['command', 'exec']); // with cd, bash and zsh do not do the same
const AROUND = new Set(['builtin', ...ONE_SHELL, ...NOT_ALIKE]);
const RENAMES = new Set(['alias', 'hash', 'enable', 'disable', 'setopt', 'unsetopt', 'shopt', 'emulate']); // the rest of the line may mean something else
const CHANGES_READING = /^(?:IFS|CDPATH|cdpath)$/; // how a line falls into words, and where cd leads
// A text that names a part of a list by a command: where the shell reads it as a number or a name, that command runs.
export const runsAsName = (text: string | null): boolean => !!text?.includes('[') && /\$\(|`/.test(text.slice(text.indexOf('[')));
const DEEPEST = 20;
const MOST_NAMES = 200; // every shell inside the line gets a copy of them

// The commands in the order in which they stand, and the folder the shell is in after them. A command counts when the line
// holds it, also after && or in an if.
export function readShell(line: string, place: ShellPlace): { commands: Command[]; cwd: string | null } | null {
  if (line.length > 20_000) return null;
  const commands: Command[] = [];
  try {
    const cwd = new Reader(line, place, commands, 0).all();
    return { commands, cwd };
  } catch (err) {
    if (err instanceof Unsure || err instanceof RangeError) return null;
    throw err;
  }
}

// All that a reader knows at one place of the line, to go on from there.
interface State extends Record<'inside' | 'i' | 'read', number>, Record<'maybe' | 'changed' | 'moved' | 'skipped' | 'not' | 'timed' | 'program' | 'piped', boolean> {
  cwd: string | null;
  names: Map<string, string | null>;
  loops: State[];
  bodies: Body[];
}

interface Body {
  end: string;
  tabs: boolean;
  plain: boolean;
}

class Reader {
  private i = 0;
  private cwd: string | null;
  private names = new Map<string, string | null>(); // set in this line; null: to something only the shell knows
  private inside = 0; // open if, while, for and { }
  private maybe = false; // behind && or ||: runs only when what stands before it says so
  private changed = false; // the folder or a name changed there
  private moved = false; // the folder or a name changed since the last ; or &
  private skipped = false; // right behind ||: what comes after it can run without it
  private not = false; // behind "!": && goes on where the command failed
  private timed = false;
  private program = false; // behind a second "time", or one behind "!", which is the program of that name
  private piped = false;
  private subs = 0;
  private loops: State[] = []; // where each open loop begins
  private gone: string[] = []; // what the line may have taken away
  private bodies: Body[] = []; // here-documents whose text begins at the next line

  constructor(
    private readonly src: string,
    private readonly place: ShellPlace,
    private readonly out: Command[],
    private readonly depth: number,
  ) {
    this.cwd = place.cwd;
    if (depth > DEEPEST) throw new Unsure();
  }

  all(): string | null {
    this.list(false);
    if (this.inside) throw new Unsure();
    return this.cwd;
  }

  private state(): State {
    const { i, cwd, inside, maybe, changed, moved, skipped, not, timed, program, piped, loops, out } = this;
    return { i, cwd, inside, maybe, changed, moved, skipped, not, timed, program, piped, loops: [...loops], names: new Map(this.names), bodies: [...this.bodies], read: out.length };
  }

  private back({ read, ...state }: State): void {
    Object.assign(this, state);
    this.out.length = read;
  }

  private list(untilParen: boolean): void {
    let goesOn = false; // behind && || and |, also over line ends
    for (;;) {
      this.blanks();
      const c = this.src[this.i];
      if (c === undefined) {
        if (untilParen) throw new Unsure();
        return this.over();
      }
      if (c === ')') {
        if (!untilParen) throw new Unsure();
        this.i++;
        return this.over();
      }
      if (c === '#') {
        while (this.i < this.src.length && this.src[this.i] !== '\n') this.i++;
        continue;
      }
      const op = /^(?:&&|\|\||\|&|;;|[;|\n]|&(?!>))/.exec(this.src.slice(this.i, this.i + 3))?.[0];
      if (!op) {
        const at = this.i;
        this.command();
        if (this.i === at) throw new Unsure(); // never stay in place
        goesOn = false;
        continue;
      }
      if (op === ';;' || /^[&|](?:\\\n)+[&|]/.test(this.src.slice(this.i))) throw new Unsure();
      this.i += op.length;
      if (op === '\n') {
        this.skipBodies();
        if (goesOn) continue;
      }
      goesOn = /^(?:&&|\|)/.test(op);
      if (op === '&&') this.maybe = true;
      else if (op === '||') {
        if (this.changed) this.forget();
        this.maybe = true;
      } else if (op[0] !== '|') {
        this.changed ||= op === '&' && this.moved; // of a chain, bash runs all in a shell of its own, zsh only the end
        this.over();
      }
      this.piped = op === '|' || op === '|&';
      this.skipped = op === '||';
      this.not = this.timed = this.program = false;
    }
  }

  // Behind this, what stood behind && or || may have happened or not.
  private over(): void {
    if (this.changed) this.forget();
    this.maybe = this.piped = false;
    if (!this.inside) this.moved = false; // else an "&" behind the group can still take all of it to another shell
  }

  private forget(): void {
    this.cwd = null;
    for (const name of [...this.names.keys(), 'HOME']) this.names.set(name, null);
    this.changed = false;
  }

  private blanks(): void {
    for (;;) {
      if (this.src.startsWith('\\\n', this.i)) this.i += 2;
      else if (BLANK.test(this.src[this.i] ?? '')) this.i++;
      else return;
    }
  }

  // Something stands here that only the shell knows, or a command that is not read.
  private hidden(): void {
    this.out.push({ words: [{ text: null, known: '', glob: false, raw: '' }], sets: [], writes: [], input: null, piped: false, cwd: this.cwd });
  }

  private skipBodies(): void {
    for (const { end, tabs, plain } of this.bodies.splice(0)) {
      for (;;) {
        if (this.i >= this.src.length) return;
        const to = this.src.indexOf('\n', this.i);
        const line = this.src.slice(this.i, to < 0 ? undefined : to);
        this.i = to < 0 ? this.src.length : to + 1;
        if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
        if (!plain && /[$`]/.test(line)) this.hidden();
      }
    }
  }

  // ( … ), $( … ) and <( … ): a shell of its own, so nothing it does to its folder or names stays.
  private sub(): void {
    if (this.bodies.length || this.subs >= DEEPEST) throw new Unsure();
    this.subs++;
    const before = this.state();
    Object.assign(this, { inside: 0, maybe: false, changed: false, moved: false, piped: false, skipped: false, not: false, timed: false, program: false, loops: [] });
    this.list(true);
    if (this.inside) throw new Unsure();
    this.back({ ...before, i: this.i, read: this.out.length });
    this.subs--;
  }

  private nested(src: string): void {
    const reader = new Reader(src, { ...this.place, cwd: this.cwd }, this.out, this.depth + 1);
    reader.names = new Map(this.names);
    reader.gone = this.gone;
    reader.all();
  }

  private command(): void {
    if (this.src[this.i] === '(') {
      if (this.src[this.i + 1] === '(') return this.arithmetic(2);
      if (/^\((?:\s|\\\n)*\)/.test(this.src.slice(this.i))) throw new Unsure(); // zsh: a function without a name, which runs at once
      this.i++;
      this.sub();
      const { words, writes } = this.words();
      if (words.length) throw new Unsure();
      if (writes.length) this.out.push({ words: [], sets: [], writes, input: null, piped: false, cwd: this.cwd });
      return;
    }
    const first = /^(?:[a-z]+|[{}!])(?=[ \t\n;&|()<>]|$)/.exec(this.src.slice(this.i, this.i + 12))?.[0] ?? '';
    if (NOT_READ.has(first)) throw new Unsure();
    if (OPENS.has(first) || CLOSES.has(first) || GOES_ON.has(first)) {
      this.i += first.length;
      if (first === 'done') {
        const start = this.loops.pop();
        if (start?.inside !== this.inside) throw new Unsure();
        // The next round begins where this one ended: read it once more from there. Nothing is new the second time.
        const { cwd, names } = this;
        if (cwd !== start.cwd || [...names].some(([name, value]) => !start.names.has(name) || start.names.get(name) !== value)) return this.back({ ...start, cwd, names, loops: [...start.loops, { ...start, cwd, names: new Map(names) }] });
      }
      this.inside += OPENS.has(first) ? 1 : CLOSES.has(first) ? -1 : 0;
      if (this.inside < 0) throw new Unsure();
      if (first === 'time') this.program ||= this.timed || this.not;
      this.timed ||= first === 'time';
      this.not ||= first === '!';
      if (first === 'for') {
        const { words } = this.words();
        const name = words[0]?.text;
        if (words.some((w) => w.text === null || w.glob || runsAsName(w.text))) this.hidden();
        if (!name || CHANGES_READING.test(name)) throw new Unsure();
        this.names.set(name, null);
      }
      if (LOOPS.has(first)) this.loops.push(this.state());
      return;
    }
    if (this.src.startsWith('[[', this.i) && BLANK.test(this.src[this.i + 2] ?? '')) return this.condition();
    this.run(this.words());
  }

  // [[ … ]]: its words count for nothing here, but a command can stand in them.
  private condition(): void {
    const from = this.i;
    for (this.i += 2; ; ) {
      this.blanks();
      const c = this.src[this.i];
      if (c === undefined || c === ';' || (c === '\n' && this.bodies.length)) throw new Unsure();
      if (/[\n()&|<>]/.test(c) && !/^[<>]\(/.test(this.src.slice(this.i, this.i + 2))) {
        this.i++;
        continue;
      }
      const raw = joined(this.word().raw);
      if (raw === ']]') break;
      if (raw.startsWith('#')) throw new Unsure(); // the rest of the line may be a comment
    }
    if (/[$`]|[<>=]\(/.test(joined(this.src.slice(from, this.i)))) this.hidden();
  }

  // The words up to the end of the command, and where its output goes.
  private words(): { words: Word[]; writes: Word[]; input: Word | null; redirected: boolean } {
    const words: Word[] = [];
    let redirected = false; // in a way that can fail, and then the command does not run
    let dropped = false; // its output goes to /dev/null, which cannot fail
    const writes: Word[] = [];
    let input: Word | null = null;
    for (;;) {
      this.blanks();
      const redirect = REDIRECT.exec(this.src.slice(this.i, this.i + 12))?.[0];
      if (redirect && !/^[<>]\(/.test(this.src.slice(this.i))) {
        if (/^<\d*-\d*>/.test(this.src.slice(this.i, this.i + 50))) throw new Unsure(); // a pattern of zsh
        this.i += redirect.length;
        // zsh writes over the file; bash writes to one whose name begins with "!".
        const over = />&?$/.test(redirect) && this.src[this.i] === '!';
        if (over) {
          this.i++;
          this.hidden();
        }
        this.blanks();
        const to = this.word();
        if (!to.raw) throw new Unsure();
        if (/^(?:[12]?>>?|&>)$/.test(redirect) && !over && to.raw === '/dev/null') dropped = true;
        else if (!(dropped && redirect === '2>&' && to.raw === '1')) redirected = true;
        const op = redirect.replace(/^[\d&]+/, '');
        if (op === '<<' || op === '<<-') {
          const end = END_WORD.exec(to.raw);
          if (!end) throw new Unsure();
          this.bodies.push({ end: end[1] ?? end[2] ?? end[3]!, tabs: op === '<<-', plain: !end[1] });
        } else if (op.startsWith('<') && to.text === null) this.hidden();
        else if (op.startsWith('>') && !(op === '>&' && /^(?:\d+|-)$/.test(to.raw))) writes.push(op === '>>' && !over ? { ...to, adds: true } : to);
        // zsh joins several, and a number names another input.
        if (op.startsWith('<')) input = op === redirect && op === '<' && !input ? to : { text: null, known: '', glob: false, raw: '' };
        continue;
      }
      const c = this.src[this.i];
      if (c === undefined || /[;&|)\n]/.test(c) || c === '#') return { words, writes, input, redirected };
      if (c === '(') throw new Unsure(); // a function, or a list of values
      const at = this.i;
      words.push(this.word());
      if (this.i === at) throw new Unsure();
    }
  }

  // Takes the names that are set in front of a command from its words.
  private sets(words: Word[]): [string, string | null][] {
    const sets: [string, string | null][] = [];
    while (words[0] && SETS_ONE.test(words[0].raw)) {
      const word = words.shift()!;
      const name = /^\w+/.exec(word.raw)![0];
      if (CHANGES_READING.test(name)) throw new Unsure();
      if (word.text === null || runsAsName(word.text)) this.hidden();
      sets.push([name, word.text === null || word.glob || /^(?:\+|=[~=])|:[~=]/.test(word.raw.slice(name.length)) ? null : word.text.slice(name.length + 1)]);
    }
    return sets;
  }

  private run({ words, writes, input, redirected }: ReturnType<Reader['words']>): void {
    if (words[0]?.raw.includes('\\\n') && RESERVED.has(words[0]!.text ?? '')) throw new Unsure();
    const sets = this.sets(words);
    const front = new Set<string>();
    while (words.length > 1 && AROUND.has(words[0]!.text ?? '')) {
      if (!ONE_SHELL.has(words[0]!.text!) && words[1]!.known.startsWith('-') && !AROUND.has(words[1]!.text ?? '')) break; // an option that is not read here
      const word = words.shift()!.text!;
      front.add(word);
      if (word === 'nocorrect') sets.push(...this.sets(words));
    }
    if (front.has('noglob')) {
      if ([...writes, input].some((w) => w?.glob)) this.hidden();
      words = words.map((w) => ({ ...w, glob: false }));
    }
    const command: Command = { words, sets: sets.map(([n]) => n), writes, input, piped: this.piped, cwd: this.cwd };
    if (words.length || writes.length || sets.length) this.out.push(command);
    const name = words[0]?.text;
    const oneShell = name === 'chdir' || [...front].some((w) => ONE_SHELL.has(w));
    if (['-p', '--', 'nocorrect'].some((w) => front.has(w)) && RESERVED.has(name ?? '')) throw new Unsure();
    if (name === undefined) return this.change(this.timed || redirected ? sets.map(([n]) => [n, null]) : sets, undefined, oneShell); // zsh sets it in a shell of its own then
    const takes = words.find((w) => TAKES_AWAY.has(w.text ?? ''))?.text;
    for (const { text } of takes ? words.slice(1, takes === 'mv' ? -1 : undefined) : []) if (text && (this.cwd !== null || path.isAbsolute(text))) this.gone.push(path.resolve(this.cwd ?? '/', text));
    if (front.size && SETS_ONE.test(words[0]!.raw)) return this.forget(); // a name that is set, or a command: shells do not agree
    if (name !== null && AROUND.has(name) && words.length > 1) {
      if (name !== 'command' || !/^-p?[vV]$/.test(words[1]!.text ?? '')) this.forget(); // those only look for a command
      return;
    }
    if (name !== null && RENAMES.has(name)) throw new Unsure();
    if (name === 'set' && !words.slice(1).every((w) => /^(?:[-+][euxo]+|errexit|nounset|pipefail|xtrace)$/.test(w.text ?? ''))) throw new Unsure();
    if (name !== null && SETS_NAMES.has(name) && words.some((w) => w.text === null || CHANGES_READING.test(w.text.split(/[=+]/)[0]!))) throw new Unsure();
    if (name === null || RUNS_HERE.has(name)) {
      if (name === 'eval' && words.length === 2 && words[1]!.text !== null) {
        command.read = true;
        this.nested(words[1]!.text);
      }
      this.forget();
    } else if (SETS_NAMES.has(name) || name === 'printf') this.change([...this.names.keys(), 'HOME'].map((x) => [x, null]));
    else if (name === 'cd' || name === 'chdir') this.change([], redirected || sets.length || [...front].some((w) => NOT_ALIKE.has(w)) ? null : this.goes(words.slice(1)), oneShell);
    else if (name === 'pushd' || name === 'popd') this.change([], null);
  }

  // Where `cd` leads: a folder that is there, else nobody knows. With an option, too.
  private goes(to: Word[]): string | null {
    if (!to.length) return this.names.has('HOME') ? null : this.place.home;
    const text = to.length === 1 && !to[0]!.glob ? to[0]!.text : null;
    if (!text || /^[-+]/.test(text) || (this.cwd === null && !path.isAbsolute(text))) return null;
    const dir = path.resolve(this.cwd ?? '/', text);
    return this.place.isFolder(dir) && !this.gone.some((p) => dir === p || dir.startsWith(`${p}/`)) ? dir : null;
  }

  // oneShell: only bash or only zsh does it. The other fails there, so it is certain as far as && goes, and not at all behind "!".
  private change(names: [string, string | null][], cwd?: string | null, oneShell = false): void {
    this.blanks();
    const next = this.src.slice(this.i, this.i + 2);
    // In a loop or a branch it may happen never or twice, and in a pipe or behind the line in a shell of its own.
    const sure = !this.inside && !this.piped && !this.skipped && !this.program && !(oneShell && this.not) && !/^(?:\|(?!\|)|&(?!&))/.test(next);
    for (const [name, value] of names) this.names.set(name, sure ? value : null);
    if (this.names.size > MOST_NAMES) throw new Unsure();
    if (cwd !== undefined) this.cwd = sure ? cwd : null;
    if (this.maybe || oneShell) this.changed = true;
    this.moved = true;
  }

  private arithmetic(skip: number): void {
    for (const name of this.names.keys()) this.names.set(name, null); // it can set them
    let open = 2;
    for (this.i += skip; open; this.i++) {
      const c = this.src[this.i];
      const whole = c === '"' || (c === '$' && this.src[this.i + 1] === '{') ? /^(?:"[^"()`\\]*"|\$\{[^{}()'"`\\]*\})/.exec(this.src.slice(this.i, this.i + 200))?.[0] : '';
      if (c === undefined || whole === undefined || /[`'\\]/.test(c) || (c === '$' && this.src[this.i + 1] === '(')) throw new Unsure();
      this.i += Math.max(whole.length - 1, 0);
      if (whole) continue;
      if (c === '(') open++;
      else if (c === ')') open--;
      if (open === 1 && this.src[this.i + 1] !== ')') throw new Unsure(); // no arithmetic: a shell in a shell
    }
  }

  private word(): Word {
    const from = this.i;
    let text = '';
    let known: string | null = null; // set at the first part that is not known
    let glob = false;
    let sign = false; // one of a pattern's signs that is meant as it is
    const add = (part: string | null, bare = false) => {
      if (part !== null && bare && (!part || /[\s*?[]/.test(part))) part = null; // the shell splits it, or looks for files
      if (part === null) known ??= text;
      else text += part;
      sign ||= !!part && /[*?[]/.test(part);
    };
    for (;;) {
      const c = this.src[this.i];
      if (c === undefined) break;
      if ((c === '<' || c === '>') && this.src[this.i + 1] === '(') {
        this.i += 2;
        this.sub();
        add(null);
        continue;
      }
      if (ENDS_WORD.test(c)) break;
      if (c === '\\') {
        const next = this.src[this.i + 1];
        if (next === undefined) throw new Unsure();
        if (next !== '\n') add(next);
        this.i += 2;
      } else if (c === "'") add(this.quoted());
      else if (c === '"') this.doubleQuoted(add);
      else if (c === '$') add(this.dollar(false), true);
      else if (c === '`') add(this.backticks());
      else {
        if (c === '~' && this.i === from) add(/^~(?:[/ \t\n;&|)<>]|$)/.test(this.src.slice(from, from + 2)) && !this.names.has('HOME') ? this.place.home : null);
        else if (c === '{' && this.src[this.i + 1] !== '}') add(null); // may stand for several words
        else if (/\s/.test(c)) add(null); // some shells may split here
        else if (c === '=' && this.i === from && /[^=\s;&|()<>]/.test(this.src[this.i + 1] ?? '')) add(null); // zsh: where that program lies
        else if ('*?['.includes(c)) {
          text += c;
          glob = true;
        } else add(c);
        this.i++;
      }
    }
    const raw = this.src.slice(from, this.i);
    if (this.bodies.length && raw.includes('\n')) throw new Unsure();
    return { text: known === null && !(glob && sign) ? text : null, known: known ?? text, glob, raw };
  }

  private quoted(): string {
    const to = this.src.indexOf("'", this.i + 1);
    if (to < 0) throw new Unsure();
    const text = this.src.slice(this.i + 1, to);
    this.i = to + 1;
    return text;
  }

  private doubleQuoted(add: (part: string | null) => void): void {
    this.i++;
    for (;;) {
      const c = this.src[this.i];
      if (c === undefined) throw new Unsure();
      if (c === '"') break;
      if (c === '$') add(this.dollar(true));
      else if (c === '`') add(this.backticks());
      else if (c === '\\' && /["$`\\\n]/.test(this.src[this.i + 1] ?? '')) {
        if (this.src[this.i + 1] !== '\n') add(this.src[this.i + 1]!);
        this.i += 2;
      } else {
        add(c);
        this.i++;
      }
    }
    this.i++;
  }

  private backticks(): null {
    const m = /^`((?:[^`\\]|\\[^])*)`/.exec(this.src.slice(this.i));
    if (!m) throw new Unsure();
    this.i += m[0].length;
    this.nested(m[1]!.replace(/\\([`$\\])/g, '$1'));
    return null;
  }

  private dollar(inQuotes: boolean): string | null {
    const rest = this.src.slice(this.i, this.i + 200);
    if (rest.startsWith('$\\\n')) throw new Unsure(); // it belongs to what stands in the next line
    if (rest.startsWith('$((')) {
      this.arithmetic(3);
      return null;
    }
    // A text as it stands: how a long message is given most often.
    const text = /^\$\(cat <<(['"])(\w+)\1\n([^]*?)\n\2\n[ \t]*\)/.exec(rest.startsWith('$(cat <<') && !this.bodies.length ? this.src.slice(this.i) : '');
    if (text && !text[3]!.split('\n').includes(text[2]!)) {
      this.i += text[0].length;
      return text[3]!.replace(/\n+$/, '');
    }
    if (rest.startsWith('$(')) {
      this.i += 2;
      this.sub();
      return null;
    }
    const name = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/.exec(rest);
    if (name) {
      this.i += name[0].length;
      if (name[1] && /[[:]/.test(this.src[this.i] ?? '')) return null; // zsh takes a part of it
      return this.value(name[1] ?? name[2]!);
    }
    if (rest.startsWith('${')) {
      const m = /^\$\{[^{}'"`\\]*\}/.exec(rest);
      if (!m || m[0].includes('$(')) throw new Unsure();
      this.i += m[0].length;
      if (m[0].includes('=')) for (const name of this.names.keys()) this.names.set(name, null);
      return null;
    }
    if (!inQuotes && rest[1] === "'") {
      const m = /^\$'(?:[^'\\]|\\[^])*'/.exec(this.src.slice(this.i));
      if (!m) throw new Unsure();
      this.i += m[0].length;
      return m[0].includes('\\') ? null : m[0].slice(2, -1);
    }
    if (/^\$[\d@*#?$!-]/.test(rest)) {
      this.i += 2;
      return null;
    }
    this.i++;
    return inQuotes || rest[1] !== '"' ? '$' : '';
  }

  private value(name: string): string | null {
    if (this.names.has(name)) return this.names.get(name)!;
    return name === 'HOME' ? this.place.home : name === 'PWD' ? this.cwd : null;
  }
}

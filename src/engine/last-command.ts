// The last command that a chat itself ran since its last message, built from the items its adapter sends: whether it failed,
// and was not run again with success since. Only what its CLI said for sure counts: a command that was refused never ran.
import type { TranscriptItem } from '../shared/protocol.js';
import { ranIn } from '../shared/request.js';

const SHELLS = new Set(['Bash', 'run_command']); // Claude's, then agy's

// These end with 1 when they find nothing, or a difference: an answer, no failure.
const ANSWERS = /^(?:z?[ef]?grep|rg|diff|cmp|test|\[\[?|pgrep|pkill|lsof|which|type|command\s+-[vV])(?:\s|$)/;
const GIT_ANSWERS = /^git\s+(?:-[cC]\s+\S+\s+|-(?![cC]\s)\S+\s+)*(?:grep\s|config\s|check-ignore\s|merge-base\s.*--is-ancestor|diff\S*\s.*--(?:quiet|exit-code|no-index))/;
// What can stand before the command itself: a bracket, a word of the shell, a variable, or a command that runs another one.
const BEFORE = /^(?:[({!]+\s*|(?:if|then|elif|else|while|until|do)\s+|\w+=\S*(?:\s+|$)|(?:xargs|env|time|timeout|nice|nohup|sudo|exec|builtin|command(?!\s+-[vV]))\s+(?:-(?:n|I|P|L|s|k|u|g)\s+\S+\s+|-\S+\s+|\d\S*\s+)*|find\s.*\s-exec(?:dir)?\s+)/;

const OUTPUT = '$_'; // stands for what another command gives

function isAnswer(part: string): boolean {
  let text = part.trim();
  if (/^\w+=\S*$/.test(text)) return text.includes(OUTPUT); // only a variable: what gave its value has ended so
  for (let was = ''; was !== text; ) [was, text] = [text, text.replace(BEFORE, '')];
  text = text.replace(/^\S*\/(?=\w)/, ''); // its folder
  return ANSWERS.test(text) || GIT_ANSWERS.test(text);
}

// Whether the 1 with which this ended may be such an answer. Without a doubt it is told only of what cannot be one: better no
// sign than a wrong one. So of `a && b` each counts, and all of it when the last part alone does not decide.
export function mayAnswer(command: string): boolean {
  const inner = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-\w*c\s+(['"])([\s\S]*)\1$/.exec(command)?.[2];
  if (inner) return mayAnswer(inner);
  let text = command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, '$3')
    // Quoted text is one word, whatever stands in it.
    .replace(/\\([\s\S])|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|(?<=^|\s)#.*/g, (_all, sign?: string, one?: string, two?: string) => {
      if (sign !== undefined) return sign === '\n' ? ' ' : /\w/.test(sign) ? sign : '_';
      const said = one ?? two;
      return said === undefined ? '' : /^[\w./-]+$/.test(said) ? said : two?.includes('$(') ? OUTPUT : '_';
    });
  for (let was = ''; was !== text; ) [was, text] = [text, text.replace(/[<>$]\([^()]*\)|`[^`]*`/g, () => OUTPUT)];
  text = text.replace(/\d*(?:&>>?|>>?|<)[&|]?\s*[^\s;|&()]+/g, ' ');
  const parts = text.split(/;|\n|&(?!&)(?<!&&)/).map((p) => p.trim()).filter(Boolean);
  const alone = !/\bset\s+-\w*e|pipefail/.test(text) && !/^(?:fi|done|esac|[})]|echo|printf)(?:\s|$)/.test(parts.at(-1) ?? '');
  return (alone ? parts.slice(-1) : parts).some((part) => part.split(/&&|\|\|/).some((run) => (alone ? run.split('|').slice(-1) : run.split('|')).some(isAnswer)));
}

export class LastCommand {
  private readonly ran = new Map<string, string>(); // callId -> the command, also of its agents
  private last: { callId: string; command: string; failed: boolean } | null = null;

  get failed(): string | null {
    return this.last?.failed ? this.last.command.slice(0, 300) : null;
  }

  follow(item: TranscriptItem): void {
    if (item.type === 'tool_call' && SHELLS.has(item.name)) {
      const command = ranIn(item.name, item.input);
      if (!command) return;
      this.ran.set(item.callId, command);
      if (!item.subagentOf) this.last = { callId: item.callId, command, failed: false };
    } else if (item.type === 'tool_result' && this.last) {
      if (item.callId === this.last.callId) this.last.failed = !!item.exitCode && !(item.exitCode === 1 && mayAnswer(this.last.command));
      else if (item.ok && this.ran.get(item.callId) === this.last.command) this.last.failed = false;
    }
  }

  nextMessage(): void {
    this.ran.clear();
    this.last = null;
  }
}

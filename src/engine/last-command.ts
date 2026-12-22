// The last command that a chat itself ran since its last message, built from the items its adapter sends: whether it failed,
// and was not run again with success since. Only what its CLI said for sure counts: a command that was refused never ran.
import type { TranscriptItem } from '../shared/protocol.js';
import { commandOf } from './started.js';

const SHELLS = new Set(['Bash', 'run_command']); // Claude's, then agy's
// These end with 1 when they find nothing, or a difference: an answer, no failure. Claude Code counts them so by itself.
const ANSWERS = /(?:^|[|&;]\s*)(?:[ef]?grep|rg|diff|cmp|test|\[)\s[^|&;]*$/;

export class LastCommand {
  private readonly ran = new Map<string, string>(); // callId -> the command, also of its agents
  private last: { callId: string; command: string; failed: boolean } | null = null;

  get failed(): string | null {
    return this.last?.failed ? this.last.command.slice(0, 300) : null;
  }

  follow(item: TranscriptItem): void {
    if (item.type === 'tool_call' && SHELLS.has(item.name)) {
      const command = commandOf(item.input)?.trim();
      if (!command) return;
      this.ran.set(item.callId, command);
      if (!item.subagentOf) this.last = { callId: item.callId, command, failed: false };
    } else if (item.type === 'tool_result' && this.last) {
      if (item.callId === this.last.callId) this.last.failed = !!item.exitCode && !(item.exitCode === 1 && ANSWERS.test(this.last.command));
      else if (item.ok && this.ran.get(item.callId) === this.last.command) this.last.failed = false;
    }
  }

  nextMessage(): void {
    this.ran.clear();
    this.last = null;
  }
}

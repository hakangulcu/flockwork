// Who said what to whom, out of the lines of a chat's transcript: the user's orders, the chat's words to him, the orders to its agents
// and to agents below those, what each of them reported, and what the chat and its agents gave to a tool or put into a file. Whole
// texts. What a tool gave back is no saying, nor is a thought. Pure: the lines come from the store (engine/sayings.ts) or the demo.
// What one chat wrote to another stands twice: with the sender, as the call that sent it, and with the other one, as a 'message'.
import { toolArgs } from './describe.js';
import { ownWords, withoutNote } from './own-words.js';
import type { Id, IsoTime, TranscriptEvent } from './protocol.js';
import { changedIn, changesFile } from './request.js';
import { withoutFrame } from './search.js';

// agent: the call that started it, as ChatAgent.callId.
export type Speaker = 'user' | 'app' | { chatId: Id; agent?: string };

export interface Saying {
  // order: of the user to a chat, or of a chat or agent to an agent. words: of a chat to the user. report: of an agent to the one that
  // started it. message: another chat, or the app, wrote it to this one. call: a tool got it.
  kind: 'order' | 'words' | 'report' | 'message' | 'call';
  from: Speaker;
  to: Speaker | null; // null: a tool
  at: IsoTime;
  chatId: Id; // in whose transcript it stands, and in which line
  seq: number;
  text: string;
  messageId?: Id; // the message that brought it
  tool?: string;
  callId?: string; // of an edit: its result says whether it worked
  file?: string; // an edit of this file: `text` is what came in,
  was?: string; // and this went out
}

export interface AgentOf {
  callId: string;
  name: string;
  by: string | null; // the call of the agent that started it; null: the chat did
  seq: number; // the line that started it
}

const STARTS = new Set(['Agent', 'Task', 'invoke_subagent']);
export const HANDS_OVER = 'SubagentHandback';
const WRITES_TO = /^(?:SendMessage|send_message)$/; // to an agent: Claude's, then agy's
const WENT_OUT = /^(?:old_?string|old_source|target|TargetContent|OldString)$/i;
const PLACES = /^(?:file_path|notebook_path|TargetFile|Path|path)$/;

// Every text in the input of a call, whatever its fields are called.
function texts(value: unknown, pick: (key: string) => boolean, depth = 0, taken = depth === 0): string[] {
  if (typeof value === 'string') return taken ? [value] : [];
  if (!value || typeof value !== 'object' || depth > 6) return [];
  return Object.entries(value).flatMap(([key, v]) => texts(v, pick, depth + 1, Array.isArray(value) ? taken : pick(key)));
}

const word = (...from: unknown[]): string => from.find((x): x is string => typeof x === 'string' && x.trim() !== '')?.replace(/\s+/g, ' ').trim().slice(0, 80) ?? '';

// Reads the lines of one chat in their order, from any line on.
export class ChatReader {
  readonly agents = new Map<string, AgentOf>();
  private readonly same = new Map<string, string>(); // a call that woke an agent -> the one that started it
  private readonly byId = new Map<string, string>(); // the CLI's id of an agent -> the call that started it

  // before: an agent whose start stands in front of the first line that is read here, by its call or by the CLI's id of it.
  constructor(
    private readonly chatId: Id,
    private readonly before: (callOrId: string) => (AgentOf & { id: string | null }) | null = () => null,
  ) {}

  // The agent that a call started or woke.
  agent(callId: string, seq: number): AgentOf {
    const known = this.agents.get(this.same.get(callId) ?? callId);
    if (known) return known;
    const { id, ...found } = this.before(callId) ?? { id: null, callId, name: 'Subagent', by: null, seq };
    const agent = this.agents.get(found.callId) ?? found;
    this.agents.set(agent.callId, agent);
    this.same.set(callId, agent.callId);
    if (id) this.byId.set(id, agent.callId);
    return agent;
  }

  private who(agent: AgentOf | null): Speaker {
    return agent ? { chatId: this.chatId, agent: agent.callId } : { chatId: this.chatId };
  }
  private over(agent: AgentOf): Speaker {
    return this.who(agent.by ? this.agent(agent.by, agent.seq) : null);
  }

  read({ seq, at, item }: TranscriptEvent): Saying | null {
    const { chatId } = this;
    const me = { chatId };
    const says = (kind: Saying['kind'], from: Speaker, to: Speaker | null, text: string, more: Partial<Saying> = {}): Saying | null => (text.trim() ? { kind, from, to, at, chatId, seq, text, ...more } : null);
    switch (item.type) {
      case 'user_text': {
        const id = item.messageId ? { messageId: item.messageId } : {};
        if (item.from === 'user') return says('order', 'user', me, ownWords(item.text), id);
        return says('message', item.from === 'app' ? 'app' : { chatId: item.from }, me, withoutFrame(item.text), id);
      }
      case 'assistant_text':
        return says('words', me, 'user', item.text);
      case 'question':
        return says('words', me, 'user', item.questions.flatMap((q) => [q.question, ...q.options.map((o) => o.label)]).join('\n') || (item.raw ?? ''));
      case 'question_answered':
        return says('order', 'user', me, item.text);
      case 'shell':
        return says('order', 'user', me, item.command, { tool: 'shell' });
      case 'subagent': {
        if (item.status === 'progress') return null;
        const first = item.agentId ? this.byId.get(item.agentId) : undefined;
        if (first && first !== item.callId) this.same.set(item.callId, first);
        const agent = this.agent(item.callId, seq);
        if (agent.name === 'Subagent') agent.name = word(item.description, item.kind, agent.name);
        if (item.agentId) this.byId.set(item.agentId, agent.callId);
        return item.status === 'started' ? null : says('report', this.who(agent), this.over(agent), withoutNote(item.text ?? ''));
      }
      case 'tool_call': {
        const own = item.subagentOf ? this.agent(item.subagentOf, seq) : null;
        const by = this.who(own);
        const input = toolArgs(item.input);
        const all = () => texts(typeof item.input === 'string' ? item.input : input, () => true).join('\n');
        if (STARTS.has(item.name)) {
          const agent = { callId: item.callId, name: word(input.description, input.Role, input.subagent_type, input.TypeName, 'Subagent'), by: own?.callId ?? null, seq };
          this.agents.set(agent.callId, agent);
          return says('order', by, this.who(agent), all());
        }
        if (item.name === HANDS_OVER && own) return says('report', by, this.over(own), all(), { tool: item.name });
        if (WRITES_TO.test(item.name)) {
          const to = word(input.to, input.Recipient, input.recipient);
          const known = this.byId.get(to) ?? [...this.agents.values()].findLast((a) => a.name === to)?.callId;
          const other = known ? this.agent(known, seq) : to && this.before(to) ? this.agent(to, seq) : null;
          if (other) return says(own && own.by === other.callId ? 'report' : 'order', by, this.who(other), all());
          if (own) return says('report', by, this.over(own), all());
        }
        // The user sees it on the map.
        if (item.name.endsWith('__need_user') && typeof input.what === 'string') return says('words', me, 'user', input.what);
        const file = changedIn(item.name, item.input);
        if (!file && !changesFile(item.name)) return says('call', by, null, all(), { tool: item.name });
        const [now, was] = [(key: string) => !WENT_OUT.test(key) && !PLACES.test(key), (key: string) => WENT_OUT.test(key)].map((pick) => texts(input, pick).join('\n'));
        return { kind: 'call', from: by, to: null, at, chatId, seq, text: now!, tool: item.name, callId: item.callId, ...(file ? { file } : {}), ...(was ? { was } : {}) };
      }
      default:
        return null;
    }
  }
}

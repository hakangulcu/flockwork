// The "/" commands the app answers itself, in every chat whatever its CLI: the chat's settings, new and earlier chats, and
// its subagents. Pure: what to do is for the prompt (components/chat.tsx).
import type { Chat, SlashCommand, WindowCommandBody } from '../shared/protocol';
import { agentLines, agentState, groupText } from './agents';
import type { ChatInfo, Model } from './model';

export const APP_COMMANDS: SlashCommand[] = [
  { name: 'model', description: "This chat's model", hint: '[model]' },
  { name: 'effort', description: 'How hard it thinks', hint: '[level]' },
  { name: 'permissions', description: 'What it may do without asking', hint: '[auto | accept edits | ask first]' },
  { name: 'agents', description: 'The subagents of this chat', hint: '' },
  { name: 'new', description: 'Open another chat in the same place', hint: '' },
  { name: 'clear', description: 'Start over in a new chat; this one stays', hint: '' },
  { name: 'resume', description: 'Open an earlier chat of this Mac', hint: '' },
];

// The commands to offer in a chat: the app's own, then its CLI's.
export const commandsOf = (c: Chat): SlashCommand[] => [...APP_COMMANDS, ...c.commands.filter((x) => !APP_COMMANDS.some((a) => a.name === x.name))];

export interface Choice {
  value: string;
  label: string;
  note?: string;
  now: boolean; // how it is set
  body: WindowCommandBody;
  done: string;
}

export type Answer =
  | { do: 'new' | 'resume' }
  | { do: 'say'; text: string }
  | { do: 'pick'; title: string; choices: Choice[] }
  | { do: 'set'; body: WindowCommandBody; done: string };

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim();

// What a typed line asks of the app, or null: it is for the chat.
export function appCommand(line: string, c: Chat, model: Model, info: ChatInfo): Answer | null {
  const [, name, rest] = /^\/(\S+)\s*([^]*)$/.exec(line.trim()) ?? [];
  switch (name) {
    case 'new':
    case 'clear':
      return { do: 'new' };
    case 'resume':
      return { do: 'resume' };
    case 'agents': {
      const lines = agentLines(c.agents ?? [], { open: 'all' }).flatMap((l) => (l.a ? [`${'  '.repeat(l.depth)}${l.a.state === 'working' ? '●' : '○'} ${l.a.name}, ${agentState(l.a)}`] : l.is === 'run' ? [groupText(l).name] : []));
      return { do: 'say', text: lines.join('\n') || 'It has started no agents.' };
    }
    case 'model':
      return pick(name, 'Which model? A new one re-reads the whole chat.', rest!, modelChoices(c, model));
    case 'effort': {
      const efforts = model.modelInfo(c)?.efforts ?? [];
      if (!efforts.length) return { do: 'say', text: `${model.modelLabel(c)} has no effort to set.` };
      return pick(name, 'How hard should it think?', rest!, efforts.map((effort) => ({ value: effort, label: effort, now: effort === c.effort, body: { type: 'set_effort', chatId: c.id, effort }, done: `Effort is now ${effort}.` })));
    }
    case 'permissions': {
      const provider = model.account(c.accountId).provider;
      const choices: Choice[] = [
        ...(provider !== 'local'
          ? [{ value: 'auto', label: 'Auto', note: 'it works on its own', now: c.permissionMode === 'auto', body: { type: 'set_permission_mode', chatId: c.id, mode: 'auto' } as WindowCommandBody, done: 'Permissions are now Auto.' }]
          : []),
        ...(provider !== 'gemini'
          ? [
              {
                value: 'accept_edits',
                label: 'Accept edits',
                note: 'edits files and runs simple file commands in the folder without asking',
                now: c.permissionMode === 'accept_edits',
                body: { type: 'set_permission_mode', chatId: c.id, mode: 'accept_edits' } as WindowCommandBody,
                done: 'Permissions are now Accept edits.',
              },
            ]
          : []),
        { value: 'manual', label: 'Ask first', note: 'it asks before it changes something', now: c.permissionMode === 'manual', body: { type: 'set_permission_mode', chatId: c.id, mode: 'manual' }, done: 'It now asks first.' },
      ];
      return pick(name, 'What may it do without asking you?', rest!, choices);
    }
    default:
      return null;
  }
}

function modelChoices(c: Chat, model: Model): Choice[] {
  const now = model.modelInfo(c)?.id ?? c.model;
  return model.account(c.accountId).models.map((m) => ({ value: m.id, label: m.label, now: m.id === now, body: { type: 'set_model', chatId: c.id, model: m.id }, done: `Model is now ${m.label}.` }));
}

// With an argument the choice it names, else the list. Only what the account and the model offer is in it.
function pick(name: string, title: string, arg: string, choices: Choice[]): Answer {
  const wanted = plain(arg);
  if (!choices.length) return { do: 'say', text: `Nothing to choose from yet: the account is still being checked.` };
  if (!wanted) return { do: 'pick', title, choices };
  const names = (x: Choice) => [plain(x.value), plain(x.label)];
  const exact = choices.filter((x) => names(x).includes(wanted));
  const found = exact.length ? exact : choices.filter((x) => names(x).some((n) => n.includes(wanted)));
  if (found.length === 1) return { do: 'set', body: found[0]!.body, done: found[0]!.done };
  return { do: 'say', text: `${found.length ? `"${arg.trim()}" fits several` : `No "${arg.trim()}" here`}. /${name} takes: ${(found.length ? found : choices).map((x) => x.label).join(', ')}.` };
}

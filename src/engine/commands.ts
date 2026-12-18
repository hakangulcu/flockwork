// Slash commands the app refuses: they need the interactive terminal, or they would take the chat out of the
// app's hands (its session, model, settings or login). Hidden from the "/" menu and refused when sent.

import type { SlashCommand } from '../shared/protocol.js';
import { slashName } from './adapters/common.js';

const TERMINAL = 'It needs the interactive terminal; run it there.';

const REFUSED: Record<string, string> = {
  exit: 'The app runs this chat; use Stop instead.',
  quit: 'The app runs this chat; use Stop instead.',
  login: 'The app never handles logins; sign in or out in a terminal.',
  logout: 'The app never handles logins; sign in or out in a terminal.',
  resume: 'Continue an earlier chat with "Existing chats" in the app.',
  continue: 'Continue an earlier chat with "Existing chats" in the app.',
  clear: 'It would start a conversation the app does not know about; open a new chat instead.',
  reset: 'It would start a conversation the app does not know about; open a new chat instead.',
  new: 'It would start a conversation the app does not know about; open a new chat instead.',
  config: "The CLI's settings are changed in a terminal; this chat's settings are above.",
  settings: "The CLI's settings are changed in a terminal; this chat's settings are above.",
  model: "Use this chat's Model menu.",
  effort: "Use this chat's Effort menu.",
  permissions: "Use this chat's Permissions menu.",
  'auto-mode-setup': TERMINAL,
  agents: TERMINAL,
  mcp: TERMINAL,
  hooks: TERMINAL,
  ide: TERMINAL,
  'terminal-setup': TERMINAL,
  vim: TERMINAL,
  theme: TERMINAL,
  color: TERMINAL,
  statusline: TERMINAL,
  heapdump: TERMINAL,
};

// Why the app refuses this message as a command, or null (also for any text that is no command).
export function commandRefusal(text: string): string | null {
  const name = slashName(text);
  if (!name) return null;
  const why = REFUSED[name.toLowerCase()];
  return why ? `/${name} does not run in the app. ${why}` : null;
}

// The commands to offer: the CLI's list without the refused and internal ones.
export function usableCommands(commands: SlashCommand[]): SlashCommand[] {
  return commands.filter((c) => !REFUSED[c.name.toLowerCase()] && !c.name.startsWith('_'));
}

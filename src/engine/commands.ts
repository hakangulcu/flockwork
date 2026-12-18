// Slash commands the app refuses: they need the interactive terminal, or they would take the chat out of the
// app's hands (its session, model, settings or login). Hidden from the "/" menu and refused when sent.

import type { SlashCommand } from '../shared/protocol.js';
import { slashName } from './adapters/common.js';

const TERMINAL = 'It needs the interactive terminal; run it there.';
const SETTINGS = "The CLI's settings are changed in a terminal; this chat's settings are /model, /effort and /permissions.";
const NEW_SESSION = 'It would start a conversation the app does not know about; open a new chat instead.';
const ON_ITS_OWN = 'It keeps the chat working on its own; in the app a chat works one turn per message.';
const MODEL = "Use this chat's Model menu.";
const PERMISSIONS = "Use this chat's Permissions menu.";
const PLAN = 'The app has no plan mode: ask the chat for a plan first, and say that it waits for your word.';
const ACCOUNT = 'The app never handles logins or billing; do that in a terminal.';

// By every name the CLI takes for them (aliases too). Checked against Claude Code 2.1.352's command list and the one
// agy 1.6.0 reports (goal, compact, schedule, browser, plan, grill-me, teamwork, learn, boost, agy-customizations,
// antigravity-guide, run-workflow, swarm, usage).
const REFUSED: Record<string, string> = {
  exit: 'The app runs this chat; use Stop instead.',
  quit: 'The app runs this chat; use Stop instead.',
  login: ACCOUNT,
  logout: ACCOUNT,
  upgrade: ACCOUNT,
  'usage-credits': ACCOUNT,
  'extra-usage': ACCOUNT,
  'privacy-settings': ACCOUNT,
  resume: 'Continue an earlier chat with "Existing chats" in the app.',
  continue: 'Continue an earlier chat with "Existing chats" in the app.',
  teleport: 'Continue an earlier chat with "Existing chats" in the app.',
  clear: NEW_SESSION,
  reset: NEW_SESSION,
  new: NEW_SESSION,
  rewind: NEW_SESSION,
  checkpoint: NEW_SESSION,
  goal: ON_ITS_OWN,
  loop: ON_ITS_OWN,
  proactive: ON_ITS_OWN,
  schedule: ON_ITS_OWN, // runs the chat again later, outside any turn the app gives it
  config: SETTINGS,
  settings: SETTINGS,
  autocompact: SETTINGS,
  'output-style': SETTINGS,
  import: SETTINGS,
  plugin: SETTINGS,
  plugins: SETTINGS,
  'update-config': SETTINGS, // a skill that writes hooks and permissions into settings.json
  'fewer-permission-prompts': SETTINGS, // a skill that writes a permission allowlist
  'agy-customizations': SETTINGS, // edits agy's own rules, workflows and settings
  model: MODEL,
  fast: MODEL,
  advisor: MODEL,
  effort: "Use this chat's Effort menu.",
  permissions: PERMISSIONS,
  'allowed-tools': PERMISSIONS,
  plan: PLAN,
  'add-dir': PERMISSIONS,
  sandbox: PERMISSIONS,
  'workflow-launch-exec': 'It runs only in sessions a server starts.',
  'auto-mode-setup': TERMINAL,
  agents: 'The app\'s window lists a chat\'s subagents: type it there.',
  mcp: TERMINAL,
  hooks: TERMINAL,
  ide: TERMINAL,
  'terminal-setup': TERMINAL,
  'install-github-app': TERMINAL,
  memory: TERMINAL,
  export: TERMINAL,
  bashes: TERMINAL,
  focus: TERMINAL,
  vim: TERMINAL,
  theme: TERMINAL,
  color: TERMINAL,
  statusline: TERMINAL,
  heapdump: TERMINAL,
};

const reasonFor = (c: SlashCommand): string | undefined =>
  [c.name, ...(c.aliases ?? [])].map((n) => REFUSED[n.toLowerCase()]).find(Boolean);

// The names (and aliases) of the CLI's commands that the app refuses, with the reason: a command the CLI lists
// under a new name is refused by that name when one of its aliases is refused.
export function refusals(commands: SlashCommand[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of commands) {
    const why = reasonFor(c);
    if (why) for (const n of [c.name, ...(c.aliases ?? [])]) out.set(n.toLowerCase(), why);
  }
  return out;
}

// Why the app refuses this message as a command, or null (also for any text that is no command).
export function commandRefusal(text: string, alsoRefused: ReadonlyMap<string, string> = new Map()): string | null {
  const name = slashName(text) ?? /^\/(_[\w:.-]*)(?=\s|$)/.exec(text.trimStart())?.[1];
  if (!name) return null;
  if (name.startsWith('_')) return `/${name} does not run in the app. It is internal to the CLI.`;
  const why = REFUSED[name.toLowerCase()] ?? alsoRefused.get(name.toLowerCase());
  return why ? `/${name} does not run in the app. ${why}` : null;
}

// The commands to offer: the CLI's list without the refused and internal ones.
export function usableCommands(commands: SlashCommand[]): SlashCommand[] {
  return commands.filter((c) => !reasonFor(c) && !c.name.startsWith('_'));
}

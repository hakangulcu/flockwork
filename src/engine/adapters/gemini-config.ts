// What `agy` needs per screen chat process, in a folder of the chat's own. No file of the first account changes:
// agy takes settings for one screen process (--settings) and a plugin from a folder it is given (--add-dir).
// Tried on agy 1.6.0 / 1.6.1:
// - --settings replaces a list that it names, so the owner's own rules go in again. Deny wins over ask, and ask over allow.
// - `agy acp` rejects/ignores --settings; protections for secondary Gemini accounts are synced directly into the account's
//   own settings.json before every start (gemini-common.ts). Screen chats still use --settings for the plugin, title command,
//   readOnly deny rules and merged rules.
// - The plugin's MCP server starts with the first message, or when the /mcp panel opens, and its tools are then called
//   orchestrator_orchestrator/<tool>. agy asks before each call unless a rule allows it. "eager" gives the model the tool
//   itself, not only its name.
// - The plugin's rules are read before each turn, also after /clear. One file may have 24,000 bytes.
// - The "title" command gets, at each change, what agy knows of the chat: session, model, mode, context and quota.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAT_TOOLS } from '../../shared/protocol.js';
import { geminiHome, isSecondaryGemini, shellQuote } from './gemini-common.js';
import { TOOL_TIMEOUT_MS, type StartOptions } from './types.js';

type Json = Record<string, any>;

const PLUGIN = 'orchestrator';
const RULE_BYTES = 20_000;

// The server's name in agy's rules, log and tool names: <plugin>_<server>.
export const serverIn = (name: string): string => `${PLUGIN}_${name}`;

// An empty file says nothing, as none does. Null: it cannot be read or is invalid JSON.
const readJson = (file: string): Json | null => {
  try {
    const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    const value: unknown = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

// Without these the chat would run without what the user denies there. Never logs file contents.
const userSettings = (file: string, forScreen: boolean): Json => {
  const settings = readJson(file);
  if (settings) return settings;
  const suffix = forScreen ? '; or choose "No screen" for Gemini chats in Settings.' : '.';
  throw new Error(`The app cannot read ${file}, which holds your own rules for agy. Correct it, then start the chat again${suffix}`);
};

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const uniq = (values: string[]): string[] => [...new Set(values)];
const quoted = (file: string): string => shellQuote(file);

interface EffectiveSettings {
  permissions: { allow: string[]; deny: string[]; ask: string[] };
  enableTerminalSandbox?: boolean;
  allowNonWorkspaceAccess?: boolean;
  userTitleCommand: string | null;
  vimEditor: boolean;
}

function readEffectiveSettings(realHome: string, o: StartOptions, shareSettings: boolean, forScreen: boolean): EffectiveSettings {
  const secondary = isSecondaryGemini(o.account, realHome);
  const primaryFile = path.join(realHome, '.gemini/antigravity-cli/settings.json');
  const primary = userSettings(primaryFile, forScreen);
  const agyHome = geminiHome(o.account, realHome);
  const secondaryFile = path.join(agyHome, '.gemini/antigravity-cli/settings.json');
  const own = secondary ? userSettings(secondaryFile, forScreen) : primary;

  const pRules = (primary.permissions ?? {}) as Json;
  const oRules = (own.permissions ?? {}) as Json;

  // Deny and ask rules always include the first account's rules on a secondary account, whatever the owner ticked.
  const deny = secondary ? uniq([...list(pRules.deny), ...list(oRules.deny)]) : list(pRules.deny);
  const ask = secondary ? uniq([...list(pRules.ask), ...list(oRules.ask)]) : list(pRules.ask);
  const allow = !secondary
    ? list(pRules.allow)
    : shareSettings
      ? uniq([...list(pRules.allow), ...list(oRules.allow)])
      : list(oRules.allow);

  // Sandbox switches: never weaker on the second account than on the first.
  let enableTerminalSandbox: boolean | undefined;
  if (primary.enableTerminalSandbox === true || own.enableTerminalSandbox === true) enableTerminalSandbox = true;
  else if (typeof primary.enableTerminalSandbox === 'boolean') enableTerminalSandbox = primary.enableTerminalSandbox;
  else if (typeof own.enableTerminalSandbox === 'boolean') enableTerminalSandbox = own.enableTerminalSandbox;

  let allowNonWorkspaceAccess: boolean | undefined;
  if (primary.allowNonWorkspaceAccess === false || own.allowNonWorkspaceAccess === false) allowNonWorkspaceAccess = false;
  else if (typeof primary.allowNonWorkspaceAccess === 'boolean') allowNonWorkspaceAccess = primary.allowNonWorkspaceAccess;
  else if (typeof own.allowNonWorkspaceAccess === 'boolean') allowNonWorkspaceAccess = own.allowNonWorkspaceAccess;

  const titleSource = !secondary || shareSettings ? primary : own;
  const userTitleCommand =
    titleSource.title?.type === 'command' && typeof titleSource.title.command === 'string' && titleSource.title.command.trim()
      ? titleSource.title.command
      : null;

  const vimEditor = own.editorMode === 'vim' || ((!secondary || shareSettings) && primary.editorMode === 'vim');
  return { permissions: { allow, deny, ask }, enableTerminalSandbox, allowNonWorkspaceAccess, userTitleCommand, vimEditor };
}

// The MCP servers of the user that a chat has, by name. Those of other plugins are not among them.
export function serversOf(o: Pick<StartOptions, 'account' | 'cwd'>, realHome: string, shareTools: boolean): string[] {
  const files = uniq([
    path.join(geminiHome(o.account, realHome), '.gemini/config/mcp_config.json'),
    ...(isSecondaryGemini(o.account, realHome) && shareTools ? [path.join(realHome, '.gemini/config/mcp_config.json')] : []),
    path.join(o.cwd, '.agents/mcp_config.json'),
  ]);
  return uniq(files.flatMap((f) => Object.keys(readJson(f)?.mcpServers ?? {})));
}

// Returns the arguments for an interactive `agy` on a screen.
export function writeChatFolder(dir: string, realHome: string, o: StartOptions, share: boolean | { settings: boolean; tools: boolean } = true): string[] {
  const shareRules = typeof share === 'boolean' ? share : share.settings;
  const shareTools = typeof share === 'boolean' ? share : share.tools;
  const file = (name: string, text: string, mode = 0o600) => {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(dir, name), text, { mode, flag: 'wx' });
  };
  file('mcp.json', JSON.stringify({ url: o.mcp.url, headers: o.mcp.headers }));

  // This folder the model can see: nothing secret, and nothing for it to change.
  const plugin = `app/.agents/plugins/${PLUGIN}`;
  const bridge = ['gemini-bridge.js', 'gemini-bridge.ts'].map((name) => fileURLToPath(new URL(name, import.meta.url))).find((f) => existsSync(f))!; // .ts: in the tests
  const server = {
    command: process.execPath,
    args: [bridge, dir],
    env: { ELECTRON_RUN_AS_NODE: '1' }, // in the app, execPath is the app itself
    timeoutSeconds: TOOL_TIMEOUT_MS / 1000,
    tools: Object.fromEntries(CHAT_TOOLS.map((name) => [name, { eager: true }])),
  };
  file(`${plugin}/plugin.json`, JSON.stringify({ name: PLUGIN }), 0o400);
  file(`${plugin}/mcp_config.json`, JSON.stringify({ mcpServers: { [o.mcp.name]: server } }), 0o400);
  inPieces(o.instructions).forEach((text, i) => file(`${plugin}/rules/chat-${i + 1}.md`, `---\ntrigger: always_on\n---\n\n${text}\n`, 0o400));

  const secondary = isSecondaryGemini(o.account, realHome);
  const eff = readEffectiveSettings(realHome, o, shareRules, true);
  const servers = serversOf(o, realHome, shareTools);

  const state = quoted(path.join(dir, 'state.json'));
  const titleBody = eff.userTitleCommand
    ? secondary
      ? `unset AGY_CLI_FORCE_FILE_TOKEN_STORAGE; export HOME=${quoted(realHome)}; ${eff.userTitleCommand}`
      : eff.userTitleCommand
    : null;
  const title = titleBody ? `\n{ ${titleBody}\n} < ${state}` : '';
  const settings: Json = {
    permissions: {
      // A reading chat has no tool that changes files. agy does not say which tools of the user's MCP servers only read: those
      // are off too. One of a server this app does not find, such as another plugin's, asks on the screen.
      allow: [...eff.permissions.allow.filter((r) => !o.readOnly || !r.startsWith('mcp(')), `mcp(${serverIn(o.mcp.name)}/*)`],
      deny: uniq([...eff.permissions.deny, ...(o.readOnly ? ['write_file(*)', ...servers.map((name) => `mcp(${name}/*)`)] : []), ...(o.forbids?.push ? ['command(git push)', 'command(gh pr create)'] : [])]),
      ask: eff.permissions.ask,
    },
    ...(eff.enableTerminalSandbox !== undefined ? { enableTerminalSandbox: eff.enableTerminalSandbox } : {}),
    ...(eff.allowNonWorkspaceAccess !== undefined ? { allowNonWorkspaceAccess: eff.allowNonWorkspaceAccess } : {}),
    agentMode: '', // asks before edits and commands; "auto" comes with --mode, the one mode that has no name there
    queuedMessages: 'queue', // Alt+M then sends at once, and no other key has to
    title: { type: 'command', command: `cat > ${state}.$$ && mv ${state}.$$ ${state}${title}` },
    ...(eff.vimEditor ? { editorMode: 'default' } : {}), // there the app could not know what a key does
  };
  file('settings.json', JSON.stringify(settings));
  return ['--add-dir', path.join(dir, 'app'), '--settings', path.join(dir, 'settings.json'), ...(o.permissionMode === 'auto' ? ['--mode', 'auto'] : [])];
}

// Whole lines, as many as fit into one rule file.
function inPieces(text: string): string[] {
  const pieces: string[] = [];
  let piece = '';
  for (const line of text.trim().split('\n')) {
    if (piece && Buffer.byteLength(`${piece}\n${line}`) > RULE_BYTES) {
      pieces.push(piece);
      piece = line;
    } else piece = piece ? `${piece}\n${line}` : line;
  }
  return piece ? [...pieces, piece] : pieces;
}

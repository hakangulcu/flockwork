// What an interactive agy needs to be a chat of the app, in a folder of the chat's own. No file of the user's changes:
// agy takes settings for one process (--settings) and a plugin from a folder it is given (--add-dir). Tried on agy 1.6.0:
// - --settings replaces a list that it names, so the user's own rules go in again. Deny wins over ask, and ask over allow.
// - The plugin's MCP server starts with the first message, or when the /mcp panel opens, and its tools are then called
//   orchestrator_orchestrator/<tool>. agy asks before each call unless a rule allows it. "eager" gives the model the tool
//   itself, not only its name.
// - The plugin's rules are read before each turn, also after /clear. One file may have 24,000 bytes.
// - The "title" command gets, at each change, what agy knows of the chat: session, model, mode, context and quota.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAT_TOOLS } from '../../shared/protocol.js';
import { TOOL_TIMEOUT_MS, type StartOptions } from './types.js';

type Json = Record<string, any>;

const PLUGIN = 'orchestrator';
const RULE_BYTES = 20_000;

// The server's name in agy's rules, log and tool names: <plugin>_<server>.
export const serverIn = (name: string): string => `${PLUGIN}_${name}`;

// An empty file says nothing, as none does. Null: it cannot be read.
const readJson = (file: string): Json | null => {
  try {
    const text = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
    const value: unknown = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};
// Without these the chat would run without what the user denies there.
const userSettings = (file: string): Json => {
  const settings = readJson(file);
  if (settings) return settings;
  throw new Error(`The app cannot read ${file}, which holds your own rules for agy. Correct it, then start the chat again; or choose "No screen" for Gemini chats in Setup.`);
};
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
const quoted = (file: string): string => `'${file.replaceAll("'", `'\\''`)}'`;

// Returns the arguments for agy.
export function writeChatFolder(dir: string, home: string, o: StartOptions): string[] {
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

  const user = userSettings(path.join(home, '.gemini/antigravity-cli/settings.json'));
  const servers = [path.join(home, '.gemini/config/mcp_config.json'), path.join(o.cwd, '.agents/mcp_config.json')].flatMap((f) => Object.keys(readJson(f)?.mcpServers ?? {}));
  const rules = (user.permissions ?? {}) as Json;
  const state = quoted(path.join(dir, 'state.json'));
  const title = user.title?.type === 'command' && typeof user.title.command === 'string' ? `\n{ ${user.title.command}\n} < ${state}` : '';
  const settings = {
    permissions: {
      // A reading chat has no tool that changes files. agy does not say which tools of the user's MCP servers only read: those
      // are off too. One of a server this app does not find, such as another plugin's, asks on the screen.
      allow: [...list(rules.allow).filter((r) => !o.readOnly || !r.startsWith('mcp(')), `mcp(${serverIn(o.mcp.name)}/*)`],
      deny: [...list(rules.deny), ...(o.readOnly ? ['write_file(*)', ...servers.map((name) => `mcp(${name}/*)`)] : [])],
      ask: list(rules.ask),
    },
    agentMode: '', // asks before edits and commands; "auto" comes with --mode, the one mode that has no name there
    queuedMessages: 'queue', // Alt+M then sends at once, and no other key has to
    title: { type: 'command', command: `cat > ${state}.$$ && mv ${state}.$$ ${state}${title}` },
    ...(user.editorMode === 'vim' ? { editorMode: 'default' } : {}), // there the app could not know what a key does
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

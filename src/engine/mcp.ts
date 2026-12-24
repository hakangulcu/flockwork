// The chats' MCP server: Streamable HTTP on /mcp/<chatId>, one bearer token per chat, so the engine knows
// the caller and no chat can pose as another. Stateless: a fresh server and transport per HTTP request.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { CHAT_TOOLS, type ChatTool } from '../shared/protocol.js';
import { cutTo, whole } from '../shared/text.js';
import { nameProblem, quoteMarkers } from './letters.js';
import { MCP_SERVER_NAME, STOPPED_YOU, ToolError, type Engine, type ToolResult } from './engine.js';

const MAX_BODY = 4 * 1024 * 1024;
const SUMMARY_MAX = 300;
// Required like the reason, so chats fill it in; one that does not is never refused (see lenient).
const summary = z
  .string()
  .min(1)
  .describe('One short line for the user, who follows along: what you want from this chat, in plain words and in the language of the user\'s own messages, never a guessed one');
const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

// Claude's CLI (2.1.352) runs the MCP calls of one step one after another, unless a tool says it only reads: then they run
// side by side. Without the mark a chat that asks two chats at once starts the second only when the first has answered,
// and cannot answer a question that comes between. None of the marked tools changes files; the order of the others matters.
const SIDE_BY_SIDE: readonly ChatTool[] = ['list_chats', 'ask', 'ask_many', 'tell', 'need_user'];

const askArgs = z.object({
  chat: z.string().min(1).describe('The chat\'s name or id, from list_chats'),
  message: z.string().min(1).describe('The question, with everything the other chat needs'),
  reason: z
    .string()
    .min(1)
    .describe('Why this chat and not another or a new one, e.g. "it read the parser yesterday" or "a new question for the tests chat"'),
  summary,
});

const TOOLS = {
  list_chats: {
    description:
      'List the chats you may use in the Flockwork app: those of your project, then of other projects the shared ones and those you wrote with. In a long list the last ones say less; chatsLeftOut: how many are not in it, and all: true lists them too. For each: name, account, model, state, project, task, ' +
      'what it waits for the user to do (needsUser), whether its cache is warm or cold, and its card (what it knows, what to send it, what it asks the user first), and what it was lately asked to do. messagesWaiting and agentsWorking say how busy it is (left out: none), poorChoice that it is nearly full, or cold and large. Look here before you give work away: contextTokens is what a cold chat reads again for your question. Also the accounts you can open chats on, with their models, the effort levels of each, and the limit left ' +
      '("not known yet" until the account\'s CLI reports it; fullAtThisPace: a limit that will be used up before it resets, and when: give a large job to an account that can finish it), the accounts that cannot run chats now and why, ' +
      'and the tasks of your project (id, name, status, branch, whether it is merged, coder): open_chat with taskId opens a chat in one.',
    schema: z.object({ all: z.boolean().optional().describe('Also the chats that are left out: those in tasks of other projects, and what did not fit') }),
  },
  ask: {
    description:
      'Ask another chat in the app and get its answer back as the result of this call. Write a message that stands on its own. ' +
      'A busy chat reads it in the middle of its turn and answers shortly, or leaves a bigger job for its next turn (one on a local model always does). If the answer takes long you get a ticket instead, ' +
      'and the answer comes later as a new message. If the chat gives no sign for some minutes you are told, with what it was doing. It also starts a chat the user stopped, once the user has told you to use it.',
    schema: askArgs,
  },
  ask_many: {
    description:
      'Ask two or more chats at the same time: every message goes out at once, and the result holds all their answers. Use it whenever several chats can work side by side, ' +
      'instead of one ask after another. Each message stands on its own, as in ask. A chat that takes long gets a ticket in the result, and its answer comes later as a new message.',
    schema: z.object({ asks: z.array(askArgs).min(1).describe('One entry for each chat you ask') }),
  },
  tell: {
    description:
      'Send a message to another chat without waiting for an answer. A busy chat reads it at its next step. ' +
      'The reply it ends the turn that reads your message with comes back to you as a new message (it wakes you if you are idle), so you need not poll it or set a timer for it; if that turn ends without a reply, you are told why. ' +
      'To a chat whose question came in the middle of your turn, it is your answer (name its ticket); if that question interrupted an ask of your own, the call then waits for that ask again and returns its answer.',
    schema: z.object({
      chat: z.string().min(1).describe('The chat\'s name or id, from list_chats'),
      message: z.string().min(1).describe('The message'),
      reason: z.string().min(1).describe('Why this chat, e.g. "it owns the parser" or "it asked to hear when the tests pass"'),
      summary,
      ticket: z.string().optional().describe('The ticket of the question you answer, as the question gave it'),
    }),
  },
  interrupt: {
    description:
      'End the current turn of a chat you manage (directly or further down), with whatever command hangs in it. The chat keeps what it knows: give it new instructions with ask afterwards. ' +
      'For a chat that is stuck or does the wrong work, not for one that is only slow.',
    schema: z.object({
      chat: z.string().min(1).describe('The chat\'s name or id, from list_chats'),
      reason: z.string().min(1).describe('Why, in one line the user and the chat can read, e.g. "the tests have not ended for 15 minutes"'),
    }),
  },
  open_chat: {
    description:
      'Open a new chat under you, in your project: in your task, or in the task you name with taskId. A chat in a task works in its worktree; ' +
      'a chat in no task works in the project folder. Only for what a subagent of your own cannot give: the other provider or account, the coder of a task, ' +
      'or a helper that the user or other chats must reach or that must outlive your turn. A new chat pays its whole start again: first reuse one that is open. Set coder only for the one chat that writes the code in the task.',
    schema: z.object({
      name: z.string().min(1).describe('Short name, unique in the project, after its job, e.g. "Search implementer" for the one that writes the code of a faster search'),
      account: z.string().min(1).optional().describe('Account name, as list_chats shows it. Left out: the rules\' default account, else your own when the rules allow it there'),
      model: z.string().optional().describe('Model id, from list_chats. Leave it out for the user\'s default, or name a lighter one for reading, listing and mechanical work. The default belongs to one provider: on an account of another one name the model, the one the user\'s rules name, else a light one for small work'),
      effort: effort.optional().describe('Leave it out for the user\'s default, which is also the most you can give; lower for reading, listing and mechanical work'),
      purpose: z.string().min(1).describe('What it is for and what it knows: other chats read this'),
      sendMe: z.string().optional().describe('What a message to it should contain'),
      asksUserFirst: z.string().optional().describe('What it never does without the user'),
      reason: z.string().min(1).describe('What a subagent of your own or an open chat could not give, e.g. "a review by the other provider" or "the implementer of this task"'),
      summary,
      coder: z.boolean().optional().describe('This chat answers for the code in the task'),
      taskId: z.string().min(1).optional().describe('A task of your project, by id or name from list_chats; your own task when left out'),
    }),
  },
  new_task: {
    description:
      'Suggest a new task (another coding job with its own worktree) for the user to start from the map. ' +
      'Set startNow only when the user asked you, in the last message you got, for several tasks at once: then it starts now and you can staff it.',
    schema: z.object({
      name: z.string().min(1).describe('Short task name'),
      reason: z.string().min(1).describe('Why it is a task of its own'),
      startNow: z
        .boolean()
        .optional()
        .describe("Start it at once instead of suggesting it; honoured only when the last message you got is the user's own, and you have read no text from outside since"),
    }),
  },
  need_user: {
    description:
      'Show the user that you cannot go on without them: a permission only they can give, a merge, a sign-in, a decision. They see it on the map and get a notification; ' +
      'your answer to another chat does not reach them. It returns at once, so finish what you can and end your turn. ' +
      'With mergeOf the app looks for the merge by itself and starts your next turn when it is there: never wait or check for it yourself.',
    schema: z.object({
      what: z.string().min(1).describe('One short line for the user, in the language of their own messages, on what they have to do or allow, e.g. "Merge the pull request of the parser task"'),
      mergeOf: z.string().min(1).optional().describe('When you wait for the branch of a task of your project to be merged: that task, by id or name from list_chats'),
    }),
  },
} satisfies Record<ChatTool, { description: string; schema: z.ZodObject }>;

// The schema a call is checked with: a summary that is missing or odd becomes null, and the window falls back to the
// message's first line. A name the app could not write into its own lines is refused, and a text that looks like those lines
// is quoted (see letters.ts).
function lenient(schema: z.ZodObject): z.ZodObject {
  const { asks } = schema.shape;
  if (asks instanceof z.ZodArray) return schema.extend({ asks: z.array(lenient(asks.element as z.ZodObject)).min(1) });
  const { name, message, reason, summary } = schema.shape;
  const line = z.unknown().transform((v) => (typeof v === 'string' && cutTo(v.replace(/\s+/g, ' ').trim(), SUMMARY_MAX)) || null);
  const quoted = z.string().min(1).transform(quoteMarkers);
  return schema.extend({
    ...(name ? { name: z.string().min(1).superRefine((v, ctx) => void (nameProblem(v.trim()) && ctx.addIssue(nameProblem(v.trim())!))) } : {}),
    ...(message ? { message: quoted } : {}),
    ...(reason ? { reason: quoted } : {}),
    ...(summary ? { summary: line.optional() } : {}),
  });
}

function inputSchema(schema: z.ZodObject): Record<string, unknown> {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

async function runTool(engine: Engine, chatId: string, token: string, name: string, rawArgs: unknown, signal: AbortSignal): Promise<ToolResult> {
  if (engine.isOldCall(chatId, token)) return { text: STOPPED_YOU, isError: true };
  if (!(CHAT_TOOLS as readonly string[]).includes(name)) return { text: `Unknown tool ${name}.`, isError: true };
  const refused = engine.toolRefusal(chatId);
  if (refused) return { text: refused, isError: true };
  const tool = TOOLS[name as ChatTool];
  const parsed = lenient(tool.schema).safeParse(rawArgs ?? {});
  if (!parsed.success) return { text: `Invalid arguments: ${z.prettifyError(parsed.error)}`, isError: true };
  const args = parsed.data as never;
  try {
    switch (name as ChatTool) {
      case 'list_chats':
        return engine.toolListChats(chatId, args);
      case 'ask':
        return await engine.toolAsk(chatId, args, signal);
      case 'ask_many':
        return await engine.toolAskMany(chatId, args, signal);
      case 'tell':
        return await engine.toolTell(chatId, args, signal);
      case 'interrupt':
        return await engine.toolInterrupt(chatId, args);
      case 'open_chat':
        return engine.toolOpenChat(chatId, args);
      case 'new_task':
        return await engine.toolNewTask(chatId, args);
      case 'need_user':
        return await engine.toolNeedUser(chatId, args);
    }
  } catch (err) {
    if (err instanceof ToolError) return { text: err.message, isError: true };
    return { text: `The app failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
  }
  return { text: `Unknown tool ${name}.`, isError: true };
}

function buildServer(engine: Engine, chatId: string, token: string, signal: AbortSignal): Server {
  const server = new Server({ name: MCP_SERVER_NAME, version: '0.0.1' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: (engine.toolRefusal(chatId) ? [] : CHAT_TOOLS).map((name) => ({
      name,
      description: TOOLS[name].description,
      inputSchema: inputSchema(TOOLS[name].schema) as { type: 'object' },
      ...(SIDE_BY_SIDE.includes(name) ? { annotations: { readOnlyHint: true } } : {}),
      // Claude defers MCP tools unless told to load them.
      _meta: { 'anthropic/alwaysLoad': true },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    // A waiting call reports progress, so a CLI that ends silent calls keeps waiting (only on an SSE answer: see
    // handleMcpRequest).
    const progressToken = request.params._meta?.progressToken;
    let ticks = 0;
    const progress =
      progressToken !== undefined && streamsProgress(engine, chatId, request)
        ? setInterval(() => {
            ticks++;
            void extra
              .sendNotification({
                method: 'notifications/progress',
                params: { progressToken, progress: ticks, message: 'Waiting for the other chat to answer.' },
              })
              .catch(() => {});
          }, engine.askProgressMs)
        : null;
    try {
      const result = await runTool(engine, chatId, token, request.params.name, request.params.arguments, signal);
      return { content: [{ type: 'text' as const, text: whole(result.text) }], isError: result.isError ?? false };
    } finally {
      if (progress) clearInterval(progress);
    }
  });
  return server;
}

// Only an ask, and a tell that goes back to waiting on one, can wait long. Claude's CLI takes progress notifications on an SSE answer; agy is not known to, and its
// asks return a ticket before its own limit anyway.
function streamsProgress(engine: Engine, chatId: string, message: unknown): boolean {
  const m = message as { method?: unknown; params?: { name?: unknown; _meta?: { progressToken?: unknown } } };
  return (
    m.method === 'tools/call' && ['ask', 'ask_many', 'tell'].includes(String(m.params?.name)) && m.params?._meta?.progressToken !== undefined && engine.providerOf(chatId) === 'claude'
  );
}

// Tool calls still running, by chat and JSON-RPC id. The server is stateless, so a client's cancel arrives as its own
// request: it ends the call here. Claude's CLI sends one when it gives up on a call, and keeps the connection open.
const running = new Map<string, AbortController>();
const callKey = (chatId: string, id: unknown): string => `${chatId}\n${JSON.stringify(id)}`;

const jsonRpcError = (res: ServerResponse, status: number, id: unknown, code: number, message: string): void => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }));
};

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

// Handles one HTTP request to /mcp/<chatId>. The caller has checked Host and Origin.
export async function handleMcpRequest(engine: Engine, chatId: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const auth = req.headers.authorization ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token || !engine.checkChatToken(chatId, token)) {
    jsonRpcError(res, 401, null, -32001, 'Unauthorized');
    return;
  }
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no sessions to delete.
    res.writeHead(405, { allow: 'POST' }).end();
    return;
  }
  const raw = await readBody(req);
  if (raw === null) {
    jsonRpcError(res, 413, null, -32600, 'Request too large');
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    jsonRpcError(res, 400, null, -32700, 'Parse error');
    return;
  }
  // agy 1.6 first sends server/discover (protocol 2026-07-28). It falls back to initialize only after a proper
  // JSON-RPC error or a real discover answer; an empty 202 leaves it silently without tools.
  const single = body as { method?: unknown; id?: unknown };
  if (!Array.isArray(body) && single.method === 'server/discover') {
    jsonRpcError(res, 200, single.id, -32601, 'Method not found: server/discover. Use initialize.');
    return;
  }

  const messages = (Array.isArray(body) ? body : [body]) as { method?: unknown; id?: unknown; params?: { requestId?: unknown } }[];
  for (const m of messages) {
    if (m?.method === 'notifications/cancelled') running.get(callKey(chatId, m.params?.requestId))?.abort();
  }

  const aborted = new AbortController();
  const calls = messages.filter((m) => m?.method === 'tools/call' && m.id !== undefined).map((m) => callKey(chatId, m.id));
  for (const key of calls) running.set(key, aborted);
  const server = buildServer(engine, chatId, token, aborted.signal);
  // An ask or tell from Claude gets an SSE answer: its headers go out at once and progress can follow. Everything else is JSON.
  const stream = messages.length === 1 && streamsProgress(engine, chatId, messages[0]);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !stream });
  res.on('close', () => {
    // A connection closed before the answer: the call is gone, and its ask becomes a ticket.
    if (!res.writableFinished) aborted.abort();
    for (const key of calls) if (running.get(key) === aborted) running.delete(key);
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

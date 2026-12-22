// A made-up program that speaks ACP and is not agy: modes by session/set_mode, other names for MCP calls, one prompt at a time, and
// methods of its own: it takes a message into its turn by _quill/steer, and tells and asks the app things. When the app cancels, it
// has just asked for something, and what became of its tool follows the end of its turn at once.
import readline from 'node:readline';
const say = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
let mode = '', rules = '', calls = 0;
let open = null, asks = false, sent = null; // the id of the prompt that runs; it waits for an answer; a message sent into its turn
const heard = (params) => say({ method: '_quill/heard', params });
const end = (stopReason) => (say({ id: open, result: { stopReason } }), (open = null));
const does = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: {} }),
  'session/new': ({ _meta }) => ((rules = _meta.rules), { sessionId: 'q' }),
  'session/set_mode': ({ modeId }) => ((mode = modeId), {}),
};
// Every message makes it use a tool, for which it asks.
function use(text) {
  asks = true;
  const own = text === 'own tool' && { name: 'mcp', title: 'Tool', rawInput: { from: 'orch', call: 'list_chats' } };
  const toolCall = { toolCallId: `c${++calls}`, ...(own || { title: 'Shell', rawInput: { text, mode, rules } }) };
  say({ method: 'session/update', params: { sessionId: 'q', update: { sessionUpdate: 'tool_call', status: 'pending', ...toolCall } } });
  const options = [{ optionId: 'for ever', name: 'Yes, always', kind: 'allow_once' }, { optionId: 'now', name: 'Yes', kind: 'allow_once' }];
  say({ id: 'may I', method: 'session/request_permission', params: { sessionId: 'q', toolCall, options } });
}
// After a tool it reads what was sent into its turn; "too late" finds the turn over.
function next() {
  if (asks || (calls > 1 && !sent)) return;
  if (!sent) return end('end_turn');
  const { id, params } = sent;
  sent = null;
  if (params.text !== 'too late') return say({ id, result: {} }), use(params.text);
  end('end_turn');
  say({ id, error: { code: -32000, message: 'no turn runs' } });
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (does[method]) return say({ id, result: does[method](params) });
  if (method === 'session/cancel') {
    const lines = [
      { id: 'late', method: 'session/request_permission', params: { sessionId: 'q', toolCall: { toolCallId: 'late', title: 'Shell' }, options: [{ optionId: 'now', name: 'Yes', kind: 'allow_once' }] } },
      { id: open, result: { stopReason: 'cancelled' } },
      { method: 'session/update', params: { sessionId: 'q', update: { sessionUpdate: 'tool_call_update', toolCallId: `c${calls}`, status: 'failed', rawOutput: 'canceled' } } },
    ];
    return process.stdout.write(lines.map((m) => `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`).join(''));
  }
  if (method === 'session/prompt') return (open = id), use(params.prompt[0].text);
  if (method === '_quill/steer' && asks) heard({ early: params.text });
  if (method === '_quill/steer') return (sent = { id, params }), next();
  if (id === 'who') return heard(result);
  if (id === 'late') return heard({ late: result.outcome.outcome });
  asks = false;
  if (result.outcome.outcome === 'cancelled') return;
  say({ method: 'session/update', params: { sessionId: 'q', update: { sessionUpdate: 'tool_call_update', toolCallId: `c${calls}`, status: 'completed', rawOutput: result.outcome.optionId } } });
  if (calls === 1) say({ id: 'who', method: '_quill/who', params: {} });
  next();
});

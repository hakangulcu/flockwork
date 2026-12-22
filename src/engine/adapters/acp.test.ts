import path from 'node:path';
import { expect, it } from 'vitest';
import type { Provider } from '../../shared/protocol.js';
import { startAcpChat, startAcpProcess, type AcpProgram } from './acp.js';
import { account, recorder, tempDir } from './__fixtures__/harness.js';

it("runs another vendor's program: a tool call, a permission, messages by its own steering call, its own methods, a cancel", async () => {
  const heard: unknown[] = [];
  const quill: AcpProgram = {
    provider: 'quill' as Provider,
    name: 'quill',
    optionIds: { model: 'llm', effort: 'thinking', mode: null },
    mode: (mode, readOnly) => (mode === 'auto' && !readOnly ? 'yolo' : 'careful'),
    steer: (sessionId, prompt) => ({ method: '_quill/steer', params: { sessionId, text: (prompt[0] as { text: string }).text } }),
    isLimit: () => false,
    mcpTool: (name, input) => (name === 'mcp' && input.call ? { server: input.from, tool: input.call } : null),
    permissionOption: (options, allow) => options.find((o) => o.name === (allow ? 'Yes' : 'No'))?.optionId,
    meta: { rules: 'Be kind.' },
    aside: () => ({ methods: { '_quill/who': () => ({ app: 'orch' }), '_quill/heard': (p) => heard.push(p) }, opened() {}, called() {}, answered() {}, exited() {} }),
  };
  const cwd = tempDir();
  const child = await startAcpProcess(process.execPath, [path.join(import.meta.dirname, '__fixtures__/fake-acp.mjs')], cwd, process.env);
  const mcp = { name: 'orch', url: 'http://127.0.0.1:1/', headers: {} };
  const options = { account: account('gemini'), cwd, model: 'default', effort: null, permissionMode: 'manual' as const, readOnly: false, resumeSessionId: null, instructions: '', mcp, saveImage: () => null };
  const chat = await startAcpChat(child, options, quill, { timeoutMs: 10_000, stopGraceMs: 1_000, folder: null });
  try {
    const { events, waitFor } = recorder(chat);
    const items = () => events.flatMap((e) => (e.type === 'item' ? [e.item] : []));
    const asked = () => items().flatMap((i) => (i.type === 'permission_request' ? [i.requestId] : []));
    const ends = (n: number) => waitFor(() => events.filter((e) => e.type === 'turn_end').length === n);

    chat.prompt('own tool'); // the app's own: nobody is asked
    await ends(1);
    chat.prompt('first');
    for (const [n, next] of [[1, 'into the turn'], [2, 'too late']] as const) {
      await waitFor(() => asked().length === n);
      chat.sendNow(next); // waits for the answer
      chat.answerPermission(asked()[n - 1]!, true);
    }
    await waitFor(() => asked().length === 3); // the turn was over when it came, so it went as a prompt
    expect(await chat.interrupt()).toEqual([]);
    await ends(2);
    await waitFor(() => heard.length === 2);

    const said = { type: 'tool_result', ok: true, text: 'now' };
    const shell = (text: string) => [{ type: 'tool_call', name: 'Shell', input: { text, mode: 'careful', rules: 'Be kind.' } }, { type: 'permission_request' }];
    expect(items()).toMatchObject([{ type: 'tool_call', name: 'mcp__orch__list_chats' }, said, ...shell('first'), said, ...shell('into the turn'), said, ...shell('too late'), { type: 'tool_result', ok: false, text: 'canceled' }]);
    expect(events.filter((e) => e.type === 'unreadable')).toEqual([]);
    expect(heard).toEqual([{ app: 'orch' }, { late: 'cancelled' }]);
  } finally {
    await chat.stop();
  }
});

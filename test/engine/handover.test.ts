// The limit of an account cuts a coder in the middle of its work, and another vendor goes on with it: what the first prompt
// there says, from the app's records and from git. How the summary is written stands in src/engine/handover.test.ts.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { Chat, TranscriptItem } from '../../src/shared/protocol.js';
import { git, startHarness, type Harness, type TurnContext } from './harness.js';

const FAR = '2099-01-01T00:00:00Z';
let h: Harness;
afterEach(() => h.close());

it('a coder cut at its limit goes on with another vendor, and back, with what was asked, done and left open', async () => {
  h = await startHarness({
    accounts: [
      { name: 'Claude Work', provider: 'claude', configDir: null, look: { color: 'blue', icon: 'briefcase' } },
      { name: 'Claude Personal', provider: 'claude', configDir: '~/.claude-personal', look: { color: 'orange', icon: 'person' } },
      { name: 'Gemini', provider: 'gemini', configDir: null, look: { color: 'green', icon: 'star' } },
    ],
  });
  const { projectId, taskId } = await h.setup({}, { task: true });
  const [work, personal, gemini] = ['Claude Work', 'Claude Personal', 'Gemini'].map((n) => h.account(n).id) as [string, string, string];
  await h.cmd({
    type: 'set_rules',
    rules: {
      scope: { level: 'app' }, allowedAccounts: null, allowedProviders: null, defaults: { accountId: null, model: null, effort: null },
      mayPublish: null, maxChatAgeMinutes: null, handover: { mode: 'order', accounts: [gemini, personal] }, text: 'No new dependency.',
    },
  });
  const { id: chatId, cwd } = await h.cmd<Chat>({
    type: 'open_chat', projectId, taskId, parentId: null, name: 'Coder', accountId: work, model: 'sonnet', effort: null, permissionMode: 'auto', firstMessage: null, coder: true,
  });
  await h.waitFor(() => h.chat('Coder').state === 'idle', 'the coder started');

  const item = (ctx: TurnContext, i: TranscriptItem) => ctx.emit({ type: 'item', item: i });
  const run = (ctx: TurnContext, callId: string, command: string, text: string | null) => {
    item(ctx, { type: 'tool_call', callId, name: 'Bash', input: { command }, subagentOf: null });
    if (text !== null) item(ctx, { type: 'tool_result', callId, ok: true, text });
  };
  h.scripts.set('Coder', async (prompt, ctx) => {
    if (prompt.endsWith('add coupons')) {
      writeFileSync(path.join(cwd, 'coupon.ts'), 'cents\n');
      git(cwd, 'add', '.');
      git(cwd, 'commit', '--quiet', '-m', 'Add coupons in cents');
      return 'Coupons are in.';
    }
    if (h.chat('Coder').accountId === personal) return 'all done';
    ctx.emit({ type: 'works' });
    if (h.chat('Coder').accountId === work) {
      const file = path.join(cwd, 'page.ts');
      writeFileSync(file, 'line\n');
      item(ctx, { type: 'tool_call', callId: 'e1', name: 'Write', input: { file_path: file }, subagentOf: null });
      item(ctx, { type: 'tool_result', callId: 'e1', ok: true, text: 'written' });
      run(ctx, 'c1', 'git push', null);
    } else {
      run(ctx, 'c2', 'npm test', 'Tests 3 passed');
    }
    ctx.emit({ type: 'account_limit', resetsAt: FAR });
    return '';
  });
  for (const text of ['add coupons', 'satır toplamın üstünde olsun']) {
    await h.cmd({ type: 'send', chatId, text });
    await h.waitFor(() => h.turns.some((t) => t.prompt.endsWith(text) && t.result !== null), text);
  }
  await h.waitFor(() => h.turns.some((t) => t.result === 'all done'), 'it went on twice');

  const [onGemini, back] = h.turns.slice(2).map((t) => t.prompt) as [string, string];
  for (const prompt of [onGemini, back]) {
    expect(prompt).toMatch(/first order, .*: add coupons\n[^]*newest, .*: satır toplamın üstünde olsun/);
    expect(prompt).toMatch(/Not committed \(1\): page\.ts\n.*Commits that exist already and origin\/main lacks .*"\w+ Add coupons in cents"\n/);
    expect(prompt).toMatch(/was cut in the middle by the limit[^]*from the user: "satır toplamın üstünde olsun"/);
    expect(prompt).toContain('Begun, and not known whether it was done: Running git push');
    expect(prompt).toContain("The user's rules for the app's chats: No new dependency.");
    expect(prompt).toMatch(/Continue from where you left off without repeating work you already finished, and finish your reply\.$/);
  }
  expect(onGemini).not.toContain('npm test');
  expect(back).toContain('`npm test`: ended without an error. It printed last: "Tests 3 passed"');
  expect(h.turns).toHaveLength(4);
});

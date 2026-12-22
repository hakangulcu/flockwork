import { describe, expect, it } from 'vitest';
import type { WindowCommandBody } from '../../shared/protocol';
import { nameFrom, openNewChat, type NewChatForm } from './newChat';

const form: NewChatForm = {
  projectId: 'p1',
  where: '+',
  underTaskId: null,
  name: 'Dark mode',
  accountId: 'a1',
  model: 'm1',
  effort: 'high',
  permissionMode: 'auto',
  firstMessage: null,
  coder: true,
};

it('names a chat after the first line of what it should do, cut between two words', () => {
  expect(nameFrom('Refunds fail for orders that were paid with two cards. Find out why.')).toBe('Refunds fail for orders that were paid');
  expect(nameFrom('  Fix the login.\n\nIt fails on Safari')).toBe('Fix the login');
  expect(nameFrom('a'.repeat(60))).toHaveLength(40); // what the name field takes
  expect(nameFrom(' \n ')).toBe('');
});

describe('openNewChat', () => {
  it('makes one task for "In a new task", even when opening the chat fails and the user tries again', async () => {
    const sent: WindowCommandBody[] = [];
    let fail = true;
    const run = async (body: WindowCommandBody) => {
      sent.push(body);
      if (body.type === 'create_task') return { id: `t${sent.length}` };
      if (body.type === 'open_chat') {
        if (fail) throw new Error('No account a1');
        return { id: 'c1' };
      }
      return null;
    };
    const memo = { taskId: null };
    await expect(openNewChat(run, form, memo)).rejects.toThrow('No account');
    fail = false;
    expect(await openNewChat(run, form, memo)).toBe('c1');
    expect(sent.filter((b) => b.type === 'create_task')).toHaveLength(1);
    const opens = sent.filter((b) => b.type === 'open_chat');
    expect(opens.map((b) => (b.type === 'open_chat' ? [b.taskId, b.coder] : null))).toEqual([['t1', true], ['t1', true]]);
  });

  it('opens a chat on its own in an existing task, as its coder only when asked', async () => {
    const sent: WindowCommandBody[] = [];
    const run = async (body: WindowCommandBody) => (sent.push(body), { id: 'c1' });
    await openNewChat(run, { ...form, where: 't:t9', coder: false }, { taskId: null });
    await openNewChat(run, { ...form, where: '', coder: true }, { taskId: null });
    expect(sent.map((b) => (b.type === 'open_chat' ? [b.taskId, b.parentId, b.coder ?? false] : b.type))).toEqual([
      ['t9', null, false],
      [null, null, false],
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import type { WindowCommandBody } from '../../shared/protocol';
import { nameProblem, plainName } from '../../engine/letters';
import { nameFrom, openNewChat, takeBack, type Made, type NewChatForm } from './newChat';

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

it.each([['Persian', 'می\u200cخواهم'], ['a keycap', '1\ufe0f\u20e3 Plan'], ['the flag of England', '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} cup'], ['Hindi', 'क्\u200dष']])('a name may hold %s', (_what, name) => {
  expect([nameProblem(name), plainName(name)]).toEqual([null, name]);
  for (const hidden of ['a\u200cb', '1\ufe0f', 'x\u{e0067}\u{e007f}', '\u200cمی']) expect(nameProblem(hidden)).not.toBeNull();
});

it('a name that the app makes is one that the engine takes, whatever the text holds', () => {
  expect(nameFrom('Fix "login" in [slug].tsx, then \u201call\u201d')).toBe('Fix login in slug .tsx, then all');
  expect(nameFrom('--- !!!\n\n"[ ]"\n\u202eAdd tests')).toBe('Add tests'); // a line of signs only says nothing
  expect(nameFrom('?! ... []')).toBe('');
  const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'; // one sign, eight units
  expect(nameFrom(family.repeat(9))).toBe(family.repeat(5)); // never cut inside one
  expect(nameFrom('\u05ea\u05e7\u05df \u200f\u05d0\u05ea \u05d4\u05db\u05e0\u05d9\u05e1\u05d4')).toBe('\u05ea\u05e7\u05df \u05d0\u05ea \u05d4\u05db\u05e0\u05d9\u05e1\u05d4');
  const parts = ['fix', ' ', '"', '[', ']', '\n', '\r', '\u2028', '\0', '\u201d', '\uff3b', '\u200b', '\u200d', '\ufe0f', '\ud83d', '\ude00', '\u{1f600}', family, 'e\u0301', '.', '\u05d0', '\u202e', 'xxxxxxxxxxxxxxx'];
  let at = 7;
  const texts = Array.from({ length: 3000 }, () => Array.from({ length: 12 }, () => parts[(at = (at * 1103515245 + 12345) % 2147483648) % parts.length]).join(''));
  for (const text of [...texts, 'a "b" '.repeat(170_000), ' '.repeat(1_000_000), '\n"\n'.repeat(300_000)]) {
    const name = nameFrom(text);
    expect([nameProblem(name), name.length <= 40, /\p{Cs}/u.test(name), name === name.trim()]).toEqual([null, true, false, true]);
  }
});

describe('openNewChat', () => {
  it('puts the chat into the task of the user that he had before him: by the branch that it leads, else by itself', async () => {
    const into = async (where: string) => {
      const sent: WindowCommandBody[] = [];
      const run = async (body: WindowCommandBody) => (sent.push(body), { id: body.type === 'create_task' ? 'b1' : 'c1' });
      expect(await openNewChat(run, { ...form, where, group: 'costs' }, {})).toBe('c1');
      return sent.at(-1);
    };
    expect(await into('')).toEqual({ type: 'arrange_map', projectId: 'p1', tasks: { 'chat:c1': 'costs' } });
    expect(await into('+')).toEqual({ type: 'arrange_map', projectId: 'p1', tasks: { b1: 'costs' } });
  });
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
    const memo = {};
    await expect(openNewChat(run, form, memo)).rejects.toThrow('No account');
    fail = false;
    expect(await openNewChat(run, form, memo)).toBe('c1');
    expect(sent.filter((b) => b.type === 'create_task')).toHaveLength(1);
    const opens = sent.filter((b) => b.type === 'open_chat');
    expect(opens.map((b) => (b.type === 'open_chat' ? [b.taskId, b.coder] : null))).toEqual([['t1', true], ['t1', true]]);
    // Another project gets a task of its own.
    await openNewChat(run, { ...form, projectId: 'p2', baseBranch: 'release/2.4' }, memo);
    expect(sent.slice(-2)).toMatchObject([{ type: 'create_task', projectId: 'p2', baseBranch: 'release/2.4' }, { type: 'open_chat', projectId: 'p2', taskId: `t${sent.length - 1}` }]);
  });

  it('a second try uses the task of the first, and never one that starts from another branch than the user sees', async () => {
    const sent: WindowCommandBody[] = [];
    const run = async (body: WindowCommandBody) => {
      sent.push(body);
      if (body.type === 'open_chat') throw new Error('No account a1');
      return { id: 't1' };
    };
    const memo = {};
    await expect(openNewChat(run, { ...form, baseBranch: 'main' }, memo)).rejects.toThrow('No account');
    await expect(openNewChat(run, { ...form, baseBranch: 'staging' }, memo)).rejects.toThrow('from main');
    expect(sent.map((b) => b.type)).toEqual(['create_task', 'open_chat']);
  });

  it('opens a chat on its own in an existing task, as its coder only when asked', async () => {
    const sent: WindowCommandBody[] = [];
    const run = async (body: WindowCommandBody) => (sent.push(body), { id: 'c1' });
    await openNewChat(run, { ...form, where: 't:t9', coder: false }, {});
    await openNewChat(run, { ...form, where: '', coder: true }, {});
    expect(sent.map((b) => (b.type === 'open_chat' ? [b.taskId, b.parentId, b.coder ?? false] : b.type))).toEqual([
      ['t9', null, false],
      [null, null, false],
    ]);
  });

  it('after Cancel opens nothing more, and takes back the chat that has not begun and the task, or says that the task stays', async () => {
    // cancelAt: the command that runs while the user presses Cancel; state: of the chat that comes all the same.
    const cancelled = async (cancelAt: string, state = 'starting', removed = true, used = false) => {
      let gone = false;
      const sent: string[] = [];
      const run = async (body: WindowCommandBody) => {
        sent.push(body.type);
        gone ||= body.type === cancelAt;
        return body.type === 'create_task' ? { id: 't1' } : body.type === 'open_chat' ? { id: 'c1', state } : body.type === 'finish_task' ? { removed } : null;
      };
      const memo: Record<string, Made> = {};
      const id = await openNewChat(run, form, memo, () => gone);
      return [id, id ? null : await takeBack(run, memo, () => used), sent.join(' '), Object.keys(memo).length];
    };
    expect(await cancelled('create_task')).toEqual([null, null, 'create_task finish_task', 0]);
    expect(await cancelled('open_chat')).toEqual([null, null, 'create_task open_chat remove_chat finish_task', 0]);
    expect(await cancelled('open_chat', 'working')).toEqual(['c1', null, 'create_task open_chat', 1]); // its turn has begun: it stays
    const stays = 'Cancelled, but the branch “Dark mode” was made already and stays. Finish it if you do not need it.';
    expect(await cancelled('create_task', '', false)).toEqual([null, stays, 'create_task finish_task', 0]);
    expect(await cancelled('create_task', '', true, true)).toEqual([null, stays, 'create_task', 0]); // another chat works in it
  });
});

import { describe, expect, it } from 'vitest';
import type { Chat, EngineEvent, FileDiff, TranscriptItem } from '../shared/protocol.js';
import { Progress, STALL_MS } from './progress.js';

const T0 = new Date(2026, 11, 17, 14, 2).getTime();
const MIN = 60_000;

// One task with a coder and a reader. `look` is the regular look, each minute.
function world() {
  let now = T0;
  let n = 0;
  const p = new Progress((id) => ({ taskId: id === 'far' ? 't2' : 't1' }));
  const hears = (item: TranscriptItem, chatId: string) => p.hears({ type: 'transcript', event: { chatId, seq: ++n, at: new Date(now).toISOString(), item } });
  const chat = (id: string, step: Chat['step'] = null) => ({ id, name: id, isCoder: id === 'coder', step });
  const w = {
    p,
    hears,
    call: (name: string, input: object, ok = true, text = '', chatId = 'coder', diffs?: FileDiff[]) => {
      const callId = `c${++n}`;
      hears({ type: 'tool_call', callId, name, input, subagentOf: null }, chatId);
      return hears({ type: 'tool_result', callId, ok, text, ...(diffs ? { diffs } : {}) }, chatId);
    },
    bash: (command: string, ok = true, text = '', chatId = 'coder') => w.call('Bash', { command }, ok, text, chatId),
    pass: (minutes: number, working = ['coder'], step: Chat['step'] = null) => {
      let stall = null;
      for (let i = 0; i < minutes; i++) stall = p.stall('t1', working.map((id) => chat(id, step)), (now += MIN));
      return stall;
    },
    last: () => p.last('t1') && { ...p.last('t1')!, at: (p.last('t1')!.at - T0) / MIN },
    now: () => now,
  };
  return w;
}
const DIFF: FileDiff = { path: 'src/auth.ts', created: false, hunks: [], truncated: false };

describe('what counts as progress', () => {
  it.each<[string, (w: ReturnType<typeof world>) => unknown, string | null]>([
    ['a changed file', (w) => w.call('Edit', { file_path: '/r/src/auth.ts' }, true, 'ok', 'coder', [DIFF]), 'file: auth.ts'],
    ['a file that Gemini wrote over, which brings no lines', (w) => w.call('write_file', { Path: '/r/src/auth.ts', Content: 'x', Overwrite: true }), 'file: auth.ts'],
    ['an edit that failed', (w) => w.call('Edit', { file_path: '/r/src/auth.ts' }, false, 'no match'), null],
    ['a commit', (w) => w.bash('cd /r && git commit -m "Fix it"', true, '[task/a 1a2b3c4] Fix it\n 1 file changed'), 'commit: Fix it'],
    ['a commit of nothing', (w) => w.bash('git commit -m x', true, 'nothing to commit, working tree clean'), null],
    ['the first commit, after a hook that says much', (w) => w.bash('git commit -m Begin', true, '[lint] ok\n[main (root-commit) 1a2b3c4] Begin'), 'commit: Begin'],
    ...([['git merge --abort', ''], ['git rebase --abort', ''], ['git commit --dry-run', 'On branch x'], ['git push origin x', 'To github.com:a/b'], ['git commit -m a || true', '[lint] error: hook failed']] as const).map(
      ([command, text]) => [`${command}, which commits nothing`, (w: ReturnType<typeof world>) => w.bash(command, true, text), null] as [string, (w: ReturnType<typeof world>) => unknown, null],
    ),
    ['tests with the same result', (w) => (w.bash('npm test', false, '2 failed, 8 passed in 1.2s'), w.bash('npm test', false, '2 failed, 8 passed in 3.4s')), null],
    ['tests with another result', (w) => (w.bash('npm test', false, '2 failed, 8 passed'), w.bash('cd /r && npm  test', false, '1 failed, 9 passed')), 'check: npm test: failed 1 failed, 9 passed'],
    ['an answer of the user', (w) => w.hears({ type: 'question_answered', requestId: 'q', text: 'Use Postgres' }, 'coder'), 'decision: You answered: Use Postgres'],
    ['a question that was skipped', (w) => w.hears({ type: 'question_answered', requestId: 'q', text: 'Skipped.' }, 'coder'), null],
    ['a request that the CLI took back', (w) => w.hears({ type: 'permission_closed', requestId: 'q' }, 'coder'), null],
    ['a file that was read', (w) => w.call('Read', { file_path: 'a.ts' }), null],
  ])('%s', (_, act, wanted) => {
    const w = world();
    act(w);
    const last = w.last();
    expect(last && `${last.kind}: ${last.text}`).toBe(wanted);
  });

  it('an answer that another chat waited for, for the task of the one that gave it', () => {
    const w = world();
    const answer = { id: 'm', from: 'coder', to: 'far', kind: 'answer', text: 'It is done', replyTo: 'x', status: 'delivered', reason: null, at: new Date(T0).toISOString() } as const;
    const say = (x: object): string | null => w.p.hears({ type: 'message', message: { ...answer, ...x } } as EngineEvent);
    expect([say({ status: 'failed' }), say({ kind: 'tell' }), say({}), say({ status: 'answered' })]).toEqual([null, null, 't1', null]);
  });
});

describe('busy without progress', () => {
  it('is told after half an hour, with the command that was repeated', () => {
    const w = world();
    w.pass(1);
    for (let i = 0; i < 14; i++) {
      w.bash('npm test', false, `2 failed in ${i}s`);
      w.pass(2);
    }
    expect(w.pass(1)).toBeNull();
    expect(w.pass(2)?.why).toBe('coder ran the same command 14 times with the same result: npm test');
    w.call('Write', { file_path: 'a.ts' });
    expect(w.pass(29)).toBeNull();
    expect(w.pass(5)).toBeNull(); // nothing speaks against it yet
  });

  it('or that no file changed, when the coder did all kinds of things', () => {
    const w = world();
    w.call('Edit', { file_path: 'a.ts' });
    w.pass(1);
    for (let i = 0; i < 6; i++) w.bash(`node try-${i}.js`, false, 'no');
    w.pass(29);
    expect(w.pass(2)).toEqual({ since: T0 + MIN, why: 'coder works, but no file changed since 14:03' });
  });

  it.each<[string, (w: ReturnType<typeof world>) => unknown]>([
    ['a chat that reads and searches, again and again', (w) => { for (let i = 0; i < 20; i++) w.bash('grep -rn token src', true, 'same', 'reader'); return w.pass(60, ['reader']); }],
    ['a chat that is no coder and tries different things', (w) => { for (let i = 0; i < 20; i++) w.bash(`node look-${i}.js`, true, 'same', 'reader'); return w.pass(60, ['reader']); }],
    ['a coder that only reads', (w) => { for (let i = 0; i < 20; i++) w.call('Read', { file_path: `${i}.ts` }); return w.pass(60); }],
    ['a command that brings something else each time', (w) => { for (const s of ['queued', 'building', 'testing', 'packing']) w.bash('gh run view', true, s); return w.pass(60); }],
    ['one long step', (w) => { for (let i = 0; i < 9; i++) w.bash('npm run bench', true, 'same'); return w.pass(60, ['coder'], { text: 'Running npm run bench', since: new Date(T0).toISOString() }); }],
    ['chats that rest', (w) => { for (let i = 0; i < 9; i++) w.bash('npm test', false, 'same'); return w.pass(60, []); }],
    ['one that began again after a rest', (w) => { w.pass(20); for (let i = 0; i < 9; i++) w.bash('npm test', false, 'same'); w.pass(10, []); return w.pass(STALL_MS / MIN - 1); }],
    ['one with a new order of the user', (w) => { w.pass(20); for (let i = 0; i < 9; i++) w.bash('npm test', false, 'same'); w.hears({ type: 'user_text', text: 'Go on', from: 'user' }, 'coder'); return w.pass(29); }],
  ])('is not said of %s', (_, act) => {
    expect(act(world())).toBeNull();
  });
});

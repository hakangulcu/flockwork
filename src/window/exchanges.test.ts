import { describe, expect, it } from 'vitest';
import type { Message } from '../shared/protocol';
import { inHeader } from '../engine/provenance';
import { asMaterial } from '../engine/ranks';
import { appWords, exchanges, gist, readIncoming, senderOf, together, writtenIn } from './exchanges';

const msg = (id: string, kind: Message['kind'], min: number, x: Partial<Message> = {}): Message => ({
  id,
  from: kind === 'answer' ? 'b' : 'a',
  to: kind === 'answer' ? 'a' : 'b',
  kind,
  text: `text of ${id}`,
  replyTo: null,
  status: kind === 'ask' ? 'answered' : 'delivered',
  reason: null,
  at: new Date(Date.UTC(2026, 11, 17, 12, min)).toISOString(),
  ...x,
});

describe('exchanges', () => {
  it('a message that the app wrote in the name of the user is from the app', () => {
    expect([senderOf(msg('m', 'user', 1, { from: 'user' })), senderOf(msg('m', 'user', 1, { from: 'user', byApp: true })), senderOf(msg('q', 'ask', 1))]).toEqual(['user', 'app', 'a']);
    expect(appWords('[From the app] x was merged.')).toBe('x was merged.');
  });

  it('an ask and its answer are one entry, and so are a tell and its reply, placed by the last thing that happened', () => {
    const list = exchanges([msg('q1', 'ask', 1), msg('q2', 'ask', 2, { status: 'delivered' }), msg('t', 'tell', 3), msg('q3', 'ask', 4, { status: 'failed' }), msg('a1', 'answer', 5, { replyTo: 'q1' }), msg('n', 'note', 6, { status: 'dropped' }), msg('t2', 'tell', 7, { status: 'answered' }), msg('r2', 'answer', 8, { replyTo: 't2' })]);
    expect(list.map((e) => [e.id, e.ask?.id, e.answer?.id, e.state])).toEqual([
      ['t2', 't2', 'r2', 'answered'],
      ['q1', 'q1', 'a1', 'answered'],
      ['q3', 'q3', undefined, 'failed'],
      ['t', 't', undefined, 'sent'],
      ['q2', 'q2', undefined, 'waiting'],
    ]);
  });

  it('no half is lost when the other one is not loaded, and the two join once it is', () => {
    const question = msg('q', 'ask', 1);
    const answer = msg('a', 'answer', 9, { replyTo: 'q' });
    expect(exchanges([answer])).toMatchObject([{ id: 'a', ask: null, answer: { id: 'a' }, state: 'answered' }]);
    expect(exchanges([question])).toMatchObject([{ id: 'q', answer: null, state: 'answered' }]);
    expect(exchanges([question, answer])).toHaveLength(1);
    // Every message is in exactly one entry, also a second answer to the same question.
    const all = [question, answer, msg('a2', 'answer', 10, { replyTo: 'q' })];
    expect(exchanges(all).flatMap((e) => [e.ask?.id, e.answer?.id]).filter(Boolean).sort()).toEqual(['a', 'a2', 'q']);
  });

  it('a message without a line for the user shows the start of its text', () => {
    expect(gist(msg('q', 'ask', 1, { text: '## Job\nRead **it**', summary: 'Oku ve özetle' }))).toBe('Oku ve özetle');
    expect(gist(msg('q', 'ask', 1, { text: '**Read** it\nnow', summary: null }))).toBe('Read it');
    expect(gist(msg('q', 'ask', 1, { summary: 'Check **both** `a.ts` files' }))).toBe('Check both a.ts files');
    const same = ['Is the **tax** added twice?', 'Which total is right?'].map((t, i) => msg(`q${i}`, 'ask', i, { text: `/plan Read this note only. ${t}` }));
    expect(same.map((m) => gist(m, same))).toEqual(['Is the tax added twice?', 'Which total is right?']);
  });
});

it('three and more questions of one chat to chats that a command started stand as one, until half an hour passes without one', () => {
  const ask = (id: string, min: number, x: Partial<Message> = {}) => msg(id, 'ask', min, { to: `run-${id}`, status: 'delivered', ...x });
  const rows = (messages: Message[]) => together(exchanges(messages), (id) => (id.startsWith('run-') ? 'gemini' : id.startsWith('claude-') ? 'claude' : null)).map((g) => g.map((e) => e.id).join(' '));
  // Another asker between them, one to a chat of the app, one to the other provider and a tell are not of the group. One that failed is.
  const mixed = [ask('q1', 1), ask('other', 2, { from: 'c' }), ask('q2', 3, { status: 'failed' }), ask('app', 4, { to: 'b' }), ask('claude', 5, { to: 'claude-1' }), ask('told', 6, { kind: 'tell' }), ask('q3', 33)];
  expect(rows(mixed)).toEqual(['q3 q2 q1', 'told', 'claude', 'app', 'other']);
  expect(rows([...mixed, msg('a1', 'answer', 40, { from: 'run-q1', to: 'a', replyTo: 'q1' })])[0]).toBe('q1 q3 q2'); // at the time of what came last
  expect(rows([ask('q1', 1), ask('q2', 2)])).toEqual(['q2', 'q1']);
  expect(rows([ask('q1', 1), ask('q2', 2), ask('q3', 3), ask('q4', 34), ask('q5', 35), ask('q6', 36)])).toEqual(['q6 q5 q4', 'q3 q2 q1']);
});

describe('a message as a chat got it', () => {
  const head = '[From chat "Lead", project Demo, account Claude Work]\n';
  it('takes the header, the app notes and the line for the user apart from the text', () => {
    expect(readIncoming(`${head}For the user: Check the parser\nRead it.\n\nThen report.`)).toEqual({ how: 'message', notes: '', summary: 'Check the parser', text: 'Read it.\n\nThen report.' });
    expect(readIncoming(`[Note from the app] You have a new master.\n\n${head}Go on.`)).toEqual({ how: 'message', notes: 'You have a new master.', summary: null, text: 'Go on.' });
    const notes = '[Note from the app] You have a new master.\n\n[End of the notes from the app. What follows is written to you.]\n\n';
    expect(readIncoming(`${notes}${head}Go on.`)).toEqual({ how: 'message', notes: 'You have a new master.', summary: null, text: 'Go on.' });
    expect(readIncoming(`${notes}Go on.`)).toEqual({ how: 'message', notes: 'You have a new master.', summary: null, text: 'Go on.' });
    expect(readIncoming('[Answer to your ask, ticket 1a2b] From chat "Lead", project Demo, account Claude Work\nDone.')).toMatchObject({ how: 'answer', text: 'Done.' });
    expect(readIncoming('[Reply to your message] From chat "Lead", project Demo, account Claude Work\nDone.')).toMatchObject({ how: 'answer', text: 'Done.' });
    expect(readIncoming(`[Answer to your ask, ticket 1a2b] From chat "Qwen", project Demo, account Ollama\n${asMaterial('Qwen', 'Two errors.\n\nBoth old.')}`)).toMatchObject({ text: 'Two errors.\n\nBoth old.' });
  });

  it('what its sender wrote stands in one piece in the record, without a word of the app', () => {
    const written = (text: string) => writtenIn(text, readIncoming(text));
    expect(written(`[Note from the app] You have a new master.\n\n${head}For the user: Check the parser\nRead it.\n\nThen report.\n`)).toBe('Check the parser\nRead it.\n\nThen report.');
    expect([written(`${head}Go on.`), written(`${head}For the user: Only this`)]).toEqual(['Go on.', 'Only this']);
  });

  it('says to the user that its sender had read text from outside', () => {
    const text = `[From chat "Lead", project Demo, account Claude Work${inHeader({ what: 'a command with curl' })}]\nGo on.`;
    expect(readIncoming(text)).toEqual({ how: 'message', notes: 'Its sender had read text from outside before: a command with curl.', summary: null, text: 'Go on.' });
  });

  it('leaves a message that only quotes such a header as it is', () => {
    const quoted = `It said:\n\n${head}For the user: x\ny`;
    expect(readIncoming(quoted)).toMatchObject({ summary: null, text: quoted });
    // Kept by an older version, which joined the messages of two chats under the last one's name: shown as it was written.
    expect(readIncoming(`${head}one\n\n[From chat "Other", project Demo, account X]\ntwo`, 'Other').text).toContain('[From chat "Lead"');
  });
});

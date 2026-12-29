// For whom the words of a leading chat are, by what began the turn that they stand in.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Chat, Message, TranscriptItem } from '../shared/protocol.js';
import { Store } from './store.js';
import { spokeSince, turnsOf } from './unheard-lead.js';

let dir: string;
let store: Store;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'turns-'));
  store = new Store(dir);
  clock = Date.parse('2026-12-29T09:00:00Z');
});
afterEach(() => {
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
});
const at = () => new Date((clock += 1_000)).toISOString();

// inside: a chat of the app, where a turn has an end. Else one in a terminal, where only its last words are the end, and a message is a note.
describe.each([['in a terminal', false], ['in the app', true]])('a chat %s', (_, inside) => {
  const lead = { id: 'A', name: 'A', ...(inside ? { found: null } : { found: 'terminal', outside: [[1, null]] }) } as unknown as Chat;
  const line = (item: object) => store.appendTranscript('A', at(), item as TranscriptItem);
  const message = (from: string, to: string, text: string): string => {
    const id = `m${clock}`;
    store.putMessage({ id, from, to, kind: 'tell', text, replyTo: null, status: 'delivered', reason: null, at: at() } as Message);
    return id;
  };
  const his = (text = 'Build it') => line({ type: 'user_text', from: 'user', text });
  const from = (chat: string, text: string) => {
    const messageId = message(chat, 'A', text);
    line(inside ? { type: 'user_text', from: chat, text, messageId } : { type: 'note', text: `Message from "${chat}": ${text}` });
  };
  const writes = (chat: string, text: string) => {
    line({ type: 'tool_call', callId: `w${clock}`, name: inside ? 'mcp__orchestrator__tell' : 'SendMessage', input: inside ? { chat, message: text } : { to: chat, message: text }, subagentOf: null });
    clock += 60_000; // the other one was busy, and reads it later
    message('A', chat, text);
    clock -= 60_000;
  };
  const starts = (agent: string, foreground = false) => {
    line({ type: 'tool_call', callId: agent, name: 'Agent', input: { description: agent, prompt: `Do the part ${agent}` }, subagentOf: null });
    line({ type: 'subagent', callId: agent, status: 'started', description: agent, agentId: `id-${agent}` });
    if (!foreground) line({ type: 'tool_result', callId: agent, ok: true, text: 'It runs in the background.' });
  };
  const wakes = (agent: string) => line({ type: 'tool_call', callId: `again-${agent}`, name: 'SendMessage', input: { to: `id-${agent}`, message: 'Look once more' }, subagentOf: null });
  const back = (agent: string) => line({ type: 'subagent', callId: agent, status: 'done', description: '', text: 'Done, but it was never tried.' });
  const says = (text: string) => line({ type: 'assistant_text', text, ...(inside ? {} : { goesOn: true }) });
  const ends = (text: string) => {
    line({ type: 'assistant_text', text });
    if (inside) line({ type: 'turn_end' });
  };
  const words = async () => {
    const to = await turnsOf(store, lead, '');
    return store.transcriptAfter('A', 0).flatMap(({ item, seq }) => (item.type === 'assistant_text' ? [`${item.text} ${to(seq)}`] : []));
  };

  it('answers the other chat also when its agent comes back later, and when it wrote to that chat meanwhile', async () => {
    his('Another chat will write to you.');
    ends('Ready.');
    from('B', 'Make the labels');
    starts('labels');
    ends('I wait.');
    back('labels');
    writes('B', 'It is pushed, but nobody tried it.');
    ends('Pushed.');
    clock += 120_000;
    from('B', 'And now the refund');
    starts('refund');
    says('It runs.');
    back('refund'); // while the turn still runs
    ends('I read it now.');
    ends('Pushed too.');
    expect(await words()).toEqual(['Ready. him', 'I wait. other', 'Pushed. other', 'It runs. other', 'I read it now. other', 'Pushed too. other']);
  });

  it('tells him what the agent of his own turn reported, however late, and what follows a message of his', async () => {
    his();
    starts('one');
    ends('It runs.');
    from('B', 'What are you doing?');
    ends('To B: I build.');
    back('one');
    ends('One is done.');
    from('B', 'Look at the labels');
    starts('two');
    ends('To B: I look.');
    his('And?');
    ends('One is done, and I look at the labels.');
    expect(await words()).toEqual(['It runs. him', 'To B: I build. other', 'One is done. him', 'To B: I look. other', 'One is done, and I look at the labels. him']);
    const { at: since } = store.transcriptAfter('A', 0).find(({ item }) => item.type === 'subagent' && item.status === 'done')!;
    const to = await turnsOf(store, lead, '');
    expect(await spokeSince(store, lead, since, (seq) => to(seq) === 'him')).toBe(true);
  });

  it('does not know for whom it speaks when agents of two turns came back, or one of which it knows no start, or when nothing says what began it', async () => {
    his();
    starts('his');
    ends('It runs.');
    from('B', 'Make the labels');
    starts('of-b');
    ends('To B: it runs.');
    back('his');
    back('of-b');
    ends('Both are done.');
    his();
    starts('late');
    ends('Again.');
    from('B', 'And the refund');
    says('To B: I begin.');
    back('late'); // his, in the middle of a turn of B
    ends('That is done, and I go on.');
    his();
    ends('Good.');
    back('unknown');
    ends('Something came back.');
    from('B', 'One more');
    starts('there', true);
    back('there'); // read in the same turn
    ends('To B: done.');
    ends('The tests in the background are over.');
    expect(await words()).toEqual(['It runs. him', 'To B: it runs. other', 'Both are done. null', 'Again. him', 'To B: I begin. other', 'That is done, and I go on. null', 'Good. him', 'Something came back. null', 'To B: done. other', 'The tests in the background are over. null']);
  });

  it('does not know it when an agent of another chat comes back after he wrote in between: he is there', async () => {
    from('B', 'Review them all');
    starts('review');
    ends('To B: it runs.');
    his('What do you do?');
    ends('I review them.');
    back('review');
    ends('All are reviewed.');
    expect(await words()).toEqual(['To B: it runs. other', 'I review them. him', 'All are reviewed. null']);
  });

  it('goes by the last order of an agent, but by both when the first one still ran', async () => {
    his();
    starts('one');
    ends('It runs.');
    back('one');
    ends('One is done.');
    from('B', 'Ask it once more');
    wakes('one');
    ends('To B: I asked.');
    back('one');
    ends('To B: it is fine.');
    his();
    starts('two');
    ends('It runs again.');
    from('B', 'Ask that one too');
    wakes('two');
    ends('To B: I asked that one.');
    back('two');
    ends('It said both.');
    expect((await words()).slice(1)).toEqual(['One is done. him', 'To B: I asked. other', 'To B: it is fine. other', 'It runs again. him', 'To B: I asked that one. other', 'It said both. null']);
  });

  it('does not know it either when a chat comes back that it gave work in a turn of his', async () => {
    his('Let C look at it');
    writes('C', 'Look at it');
    clock += 120_000;
    ends('C looks.');
    from('C', 'I looked');
    writes('C', 'Thank you');
    ends('C found nothing.');
    clock += 120_000;
    from('C', 'One thing more');
    ends('C found something.');
    expect(await words()).toEqual(['C looks. him', 'C found nothing. null', 'C found something. null']);
  });
});

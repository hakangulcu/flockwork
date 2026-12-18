import { expect, it } from 'vitest';
import type { TranscriptItem } from '../../shared/protocol';
import { beside, takeLive } from './live';

const live = (kind: 'assistant_text' | 'thinking' | 'shell', text: string) => takeLive({ type: 'live', live: { chatId: 'c', kind, text } });
const item = (i: TranscriptItem) => takeLive({ type: 'transcript', event: { chatId: 'c', seq: 1, at: '', item: i } });

it('holds the text that is being written until its finished text comes, and leaves the other kinds alone', () => {
  live('thinking', 'Hm');
  live('assistant_text', 'Hel');
  live('assistant_text', 'Hello');
  live('shell', 'ok 1');
  expect(beside('c').live).toEqual({ thinking: 'Hm', assistant_text: 'Hello', shell: 'ok 1' });
  item({ type: 'thinking', text: 'Hm.' });
  item({ type: 'assistant_text', text: 'Hello.' });
  expect(beside('c').live).toEqual({ thinking: '', assistant_text: '', shell: 'ok 1' });
  item({ type: 'shell_end', id: 'x', exitCode: 0, ended: null, text: 'ok 1' });
  expect(beside('c').live.shell).toBe('');
});

// Invented days for the states of the new map: who asks, a limit, what failed, nobody at work, one chat, none. Nobody's real words.
import type { MapState } from '../../shared/map-data';
import type { Account, AppState, Chat, Message, TranscriptEvent, TranscriptItem } from '../../shared/protocol';
import { initialState, reduce } from '../state/reducer';
import { makeDemo } from './data';
import { dayOf } from './next-day';

export const STATES = ['asks', 'long', 'limit', 'failed', 'rest', 'alone', 'one-asks', 'none'] as const;
export type State = (typeof STATES)[number];
export interface StateDay {
  app: AppState;
  transcripts: Record<string, TranscriptEvent[]>;
}
const MIN = 60_000;
const ACCOUNTS: Record<string, string> = { c: 'acc-work', g: 'acc-gemini', x: 'acc-codex' };
const CWD = '/Users/alex/.orchestrator/worktrees/shop/receipts';

export function stateDay(which: State, now = Date.now()): StateDay {
  const ago = (min: number) => new Date(now - min * MIN).toISOString();
  const base = makeDemo(now).events.reduce(reduce, initialState).app!;
  const work = base.accounts.find((a) => a.id === 'acc-work')!;
  const accounts = [...base.accounts, { ...work, id: 'acc-codex', name: 'Codex', provider: 'codex', models: [] } as unknown as Account];
  const from = dayOf(which === 'rest' ? 'rest' : which === 'none' ? 'empty' : which === 'alone' || which === 'one-asks' ? 'alone' : 'led', now);
  let chats = from.app.chats.map((c) => ({ ...c, accountId: ACCOUNTS[c.accountId] ?? c.accountId, cwd: CWD, openRequests: undefined }) as unknown as Chat);
  let messages: Message[] = from.app.messages;
  const transcripts = { ...from.transcripts };
  let rules = base.rules.map((r) => ({ ...r, handover: null }));
  const set = (id: string, x: Partial<Chat>) => void (chats = chats.map((c) => (c.id === id ? { ...c, ...x } : c)));
  const say = (id: string, min: number, item: TranscriptItem) => void (transcripts[id] = [...(transcripts[id] ?? []), { chatId: id, seq: (transcripts[id]?.length ?? 0) + 1, at: ago(min), item }]);
  const works = (id: string) => set(id, { state: 'working', step: { text: 'Reading', since: ago(1) }, limitResetsAt: null });
  const wants = (id: string, requestId: string, min: number, tool: string, input: unknown, about?: unknown) => {
    set(id, { state: 'needs_permission', step: null, limitResetsAt: null });
    say(id, min, { type: 'permission_request', requestId, tool, input, ...(about ? { about } : {}) } as TranscriptItem);
  };

  if (which === 'asks') {
    wants('u', 'r1', 2, 'Bash', { command: 'npm run receipts -- --all --from 2024-01-01' });
    set('q', { state: 'asked_you', step: null, limitResetsAt: null });
    say('q', 6, { type: 'question', requestId: 'q1', questions: [{ header: 'Tax line', question: 'Eski fişlerde vergi numarası yok. Satırı boş mu bırakayım, yoksa “bilinmiyor” mu yazayım?', multiSelect: false, options: [{ label: 'Satırı çıkar', description: 'Fiş bir satır kısalır' }, { label: '“Bilinmiyor” yaz', description: '' }] }] });
  }
  if (which === 'long') {
    works('q');
    wants('u', 'r1', 3, 'Bash', { command: ['set -e', ...Array.from({ length: 18 }, (_, i) => `npm run receipts -- --year ${2006 + i} --language ${i % 2 ? 'tr' : 'de'} --out dist/receipts-${2006 + i}`), 'rm -rf dist/receipts-old'].join('\n') }, { place: 'Shop · Receipts, in packages/print', folder: CWD, branch: 'task/receipts', why: null, order: null, waits: [], facts: ['Deletes dist/receipts-old'], tellsAll: false });
    say('u', 1, { type: 'permission_request', requestId: 'r2', tool: 'Bash', input: { command: 'git push' } });
  }
  if (which === 'limit') {
    works('u');
    set('q', { limitResetsAt: new Date(now + 95 * MIN).toISOString() });
    set('s', { accountId: 'acc-work', state: 'account_limit', step: null, limitResetsAt: new Date(now + 3 * 24 * 60 * MIN).toISOString() });
    messages = [...messages, { id: 'w1', from: 'l', to: 'q', kind: 'tell', text: 'The rule for rounding is settled.', replyTo: null, status: 'queued', reason: null, at: ago(4) }];
    rules = [...rules, { ...rules[0]!, scope: { level: 'project', projectId: 'shop' }, handover: null } as never];
  }
  if (which === 'failed') {
    set('u', { state: 'crashed', step: null });
    say('u', 4, { type: 'error', text: 'The CLI ended with code 1: ENOSPC: no space left on device, write' });
    set('q', { state: 'stopped', step: null, limitResetsAt: null, stoppedAt: ago(12), lastTurnAt: ago(12) });
    set('s', { state: 'working', step: { text: 'Running npm test', since: ago(21) }, quietSince: ago(21) });
  }
  if (which === 'one-asks') wants('lead', 'r1', 1, 'Edit', { file_path: `${CWD}/src/invoice.ts`, old_string: 'const tax = round(net * rate);\nconst sum = round(net) + tax;', new_string: 'const tax = net * rate;\nconst sum = round(net + tax);' });

  const project = { ...base.projects[0]!, id: 'shop', name: 'web-shop' };
  return { app: { ...base, accounts, limits: [], projects: [project], rules, tasks: [], chats, removedChats: [], messages, pairs: [] }, transcripts };
}
export const asMap = (app: AppState): MapState => app as unknown as MapState;

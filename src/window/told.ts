// What nobody told him about a branch that a chat pushed without a task, or about work that ended without a push (AppState.branchLooks): which of it is new, for the card of that
// chat on the map and for Home, and its words there. The page of it is side/ToldSide.tsx. That nobody told him is the judgement of a
// model: it is never a question of a chat, so it is in no count and never yellow. Pure.
import { literal } from '../shared/literal';
import type { BranchFinding, BranchLook, Id } from '../shared/protocol';
import { leadTells, untoldIn } from '../shared/unheard';
import { isDone, onceOf } from './calm/task/unheardLines';
import { parseInline, type Inline } from './markdown';
import { clock, type Model } from './model';

export const NOT_HEARD = 'You may not have heard';

// Of each branch, or order, the newest look that has an answer, the newest first. While a later push is read, or when that had no look, what was
// found before still stands: else it would go without a word.
export function looksOf(model: Model): BranchLook[] {
  const seen = new Set<string>();
  return (model.app.branchLooks ?? []).filter((l) => {
    const branch = l.order ? `${l.chatId} ${l.order}` : `${l.projectId} ${l.remote}`;
    if (l.state !== 'looked' || !model.project(l.projectId) || seen.has(branch)) return false;
    seen.add(branch);
    return true;
  });
}

// What it is about, behind a name or in a head.
export const workOf = (l: BranchLook, now: number): string => (l.order ? `for your order of ${clock(l.order, now)}` : `branch ${l.branch}`);

// What shows by itself and what is behind a fold, both without what he did something with; and what he said that he knows.
export const loudIn = (l: BranchLook): BranchFinding[] => onceOf(l).filter((f) => f.loud && !f.did);
export const quietIn = (l: BranchLook): BranchFinding[] => onceOf(l).filter((f) => !f.loud && !f.did);
export const knownIn = (l: BranchLook): BranchFinding[] => l.findings.filter((f) => !!f.did);

// The other points with which agents closed their reports: behind one line on its page.
export const untoldOf = (l: BranchLook): ReturnType<typeof untoldIn> => untoldIn(l.points, l.findings);

// New until he opened its page, and as long as that is open: then only the open chat names it. opened: the looks whose page he
// opened (state/opened.ts). open: those whose page shows now. Not while the chat that led it may be telling him just now.
export function newLooks(model: Model, opened: ReadonlySet<Id>, open: readonly Id[] = []): BranchLook[] {
  if (model.offline) return [];
  return looksOf(model)
    .filter((l) => (open.includes(l.id) || (!opened.has(l.id) && !leadTells(l, model.now))) && loudIn(l).length > 0)
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}

const plain = (x: Inline): string => (typeof x === 'string' ? x : x.t === 'code' ? x.s : x.c.map(plain).join(''));
// In one row: an agent's own words in quote marks and without the signs of Markdown, the model's sentence without.
export function wordsIn(f: BranchFinding): string {
  const row = (text: string) => literal(text.replace(/\s+/g, ' ').trim());
  return isDone(f) ? row(f.what) : `“${row(parseInline(f.text, false).map(plain).join(''))}”`;
}

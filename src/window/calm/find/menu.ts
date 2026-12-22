// What the menu of a chat holds: at most eight entries, in groups. First how it is set, then what can be done with it, and last,
// in plain words, what takes it away. Nothing that the earlier menu had is lost: what is seldom used has a page of its own. Pure.
import type { Chat } from '../../../shared/protocol';
import { stopOf } from '../../chatNow';
import { heirsOf, memoryOf, mergeTarget, settingsOf, type Setting } from '../../chatSettings';
import { knowsParts, type Model } from '../../model';

export type Page = Setting['name'] | 'fresh' | 'folder' | 'work' | 'heir';
export interface Entry {
  key: string;
  label: string;
  value?: string;
  page?: Page; // it opens its choices in the same place
}

export function chatEntries(model: Model, c: Chat, x: { opens: number; unfold: boolean }): Entry[][] {
  const found = !!c.found;
  return [
    settingsOf(model, c).map((s) => ({ key: s.name, label: s.name, value: s.value, ...(found ? {} : { page: s.name }) })),
    [
      { key: 'memory', label: found ? 'Memory' : 'Start fresh with a summary', value: memoryOf(model, c).text, page: 'fresh' as const },
      ...(x.opens ? [{ key: 'folder', label: 'Open its folder', page: 'folder' as const }] : []),
      ...(workEntries(model, c, x.unfold).length || roleOf(model, c) ? [{ key: 'work', label: 'Its work and its chats', page: 'work' as const }] : []),
    ],
    [{ key: 'remove', label: 'Remove from the map' }],
  ];
}

export function workEntries(model: Model, c: Chat, unfold: boolean): Entry[] {
  const target = mergeTarget(model, c);
  return [
    ...(unfold ? [{ key: 'unfold', label: 'Unfold its task on the map' }] : []),
    ...(target ? [{ key: 'merge', label: `Use ${target.name} instead` }] : []),
    ...(!c.found && heirsOf(model, c) ? [{ key: 'heir', label: 'Hand over its chats', page: 'heir' as const }] : []),
    ...(c.runs && !stopOf(c) && !c.found && !c.openElsewhere ? [{ key: 'end', label: 'End its CLI' }] : []),
  ];
}

// What it is to others, in one line under its settings.
export function roleOf(model: Model, c: Chat): string {
  const up = model.chat(c.parentId);
  const kids = model.managed(c.id).length;
  return [
    up && `${c.found || up.found ? 'Started' : 'Managed'} by ${up.name}.`,
    kids > 0 && `Manages ${kids} ${kids === 1 ? 'chat' : 'chats'}.`,
    c.found ? null : c.isCoder ? 'Answers for the code.' : 'Reads only.',
    c.openReason && `New chat${up ? `, opened by ${up.name}` : ''}: ${c.openReason}`,
  ].filter(Boolean).join(' ');
}

export function knownOf(model: Model, c: Chat): string {
  const knows = knowsParts(c.card?.knows ?? '');
  const { text, pct, more } = memoryOf(model, c);
  return `${pct === null ? '' : `Its memory is ${text}. `}${more}${knows.length ? ` It knows: ${knows.join(', ')}.` : ''}${c.card?.asksUserFirst ? ` It asks you first: ${c.card.asksUserFirst}` : ''}`;
}

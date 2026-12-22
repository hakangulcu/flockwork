// The line of ⌘K that looks for what is typed in what the chats said and did (components/SearchChats.tsx).
import type { PaletteItem } from './palette';

export const searchLine = (typed: string): PaletteItem => {
  const text = typed.trim();
  return {
    id: 'act:search-chats',
    kind: 'action',
    label: text ? `Search in all chats: “${text}”` : 'Search in all chats',
    sub: 'What was said and done, also in closed ones',
    keywords: '',
    inView: true,
    action: { type: 'search_chats', text },
  };
};

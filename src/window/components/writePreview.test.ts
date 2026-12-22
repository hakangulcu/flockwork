import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ToolInput } from './writePreview';

// Allow counts once the end of all was seen: lines that a press can fold away would let it count unread.
it('shows a long file with nothing to fold where all of it must be read', () => {
  const content = Array.from({ length: 300 }, (_, i) => `line ${i + 1}.`).join('\n');
  const html = (all: boolean) => renderToStaticMarkup(createElement(ToolInput, { tool: 'Write', input: { file_path: '/shop/a.ts', content }, all }));
  expect(html(false)).toContain('<details');
  expect(html(true)).not.toContain('<details');
  expect(html(true).match(/line \d+\./g)).toHaveLength(300);
});

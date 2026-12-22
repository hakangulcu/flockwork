import { describe, expect, it } from 'vitest';
import { fileRef, firstSentence, saysNoMore, parseInline, parseMarkdown, plain, preview, type Block, type Inline } from './markdown';

// Compact forms, so the cases below read as what shows on screen.
const line = (c: Inline[]): string =>
  c.map((x) => (typeof x === 'string' ? x : x.t === 'code' ? `<code ${x.s}>` : x.t === 'link' ? `<link ${line(x.c)} -> ${x.to}>` : `<${x.t} ${line(x.c)}>`)).join('');
const md = (s: string) => line(parseInline(s));
const show = (b: Block): unknown => {
  switch (b.t) {
    case 'p':
      return line(b.c);
    case 'h':
      return `h${b.level} ${line(b.c)}`;
    case 'code':
      return { code: b.lang, s: b.s };
    case 'list':
      return b.items.map((i) => ({ [i.n ?? (i.task === null ? '-' : i.task ? '[x]' : '[ ]')]: i.c.map(show) }));
    case 'table':
      return { head: b.head.map(line), rows: b.rows.map((r) => r.map(line)), align: b.align };
    case 'quote':
      return { quote: b.c.map(show) };
    case 'hr':
      return 'hr';
  }
};
const doc = (s: string) => parseMarkdown(s).map(show);

describe('inside a line', () => {
  it('reads emphasis, code and links, also inside each other', () => {
    expect(md('**bold** *it* _it_ ~~old~~ `a*b*`')).toBe('<b bold> <i it> <i it> <s old> <code a*b*>');
    expect(md('***both*** and **a *b* c** and ``x ` y``')).toBe('<b <i both>> and <b a <i b> c> and <code x ` y>');
    expect(md('**[the `x` file](a/b.ts#L3)**, see https://x.dev/a_(b).')).toBe('<b <link the <code x> file -> a/b.ts#L3>>, see <link https://x.dev/a_(b) -> https://x.dev/a_(b)>.');
  });

  it('leaves names, globs, sums and unfinished marks as they were written', () => {
    for (const s of ['some_name_here and __init__.py', 'src/*.ts and test/*.ts', '2*3*4 = 24', 'a ** b', '2**10 = 1024 and 2**20 = 1048576', 'use \\d+\\.\\d+ or \\(x\\)', '\\\\server\\share', '**never closed', 'costs ~5 or ~6', '[not a link](see below)', '[open](nowhere', '`open', '<b onclick="x()">hi</b> &amp; <script>'])
      expect(md(s)).toBe(s);
    expect(md('\\*as typed\\*')).toBe('*as typed*');
    expect(md('**open with *inner* text')).toBe('**open with <i inner> text');
    // A power or a product inside bold or italics keeps its signs; a suffix right after bold is still after bold.
    expect(md('**note: 2**10 is 1024** and *2*3 = 6*')).toBe('<b note: 2**10 is 1024> and <i 2*3 = 6>');
    expect(md("**kalın**'un, **bold**text and **more**")).toBe("<b kalın>'un, <b bold>text and <b more>");
    expect(md('` a  b `')).toBe('<code  a  b >');
  });

  it('a file link is a short name with its lines; anything else is an address', () => {
    expect(fileRef('file:///Users/demo/my%20code/totals.py#L1-L9')).toEqual({ path: '/Users/demo/my code/totals.py', name: 'totals.py', at: ':1-9' });
    expect(fileRef('src/App.tsx:12:40')).toEqual({ path: 'src/App.tsx', name: 'App.tsx', at: ':12:40' }); // line:column, no range
    expect(fileRef('https://example.com/a.py#L1')).toBeNull();
    expect(fileRef('javascript:alert(1)')).toBeNull();
  });

  it('a label gives way to the short name only when it says nothing more', () => {
    const says = (label: string, to: string) => saysNoMore(label, fileRef(to)!);
    for (const [label, to] of [['build.ts', 'file:///r/src/build.ts#L41'], ['src/build.ts:41', 'file:///r/src/build.ts#L41'], ['src/App.tsx:12:40', 'src/App.tsx:12:40']] as const)
      expect(says(label, to), label).toBe(true);
    for (const [label, to] of [['build.ts: deleted pages are never removed', 'file:///r/build.ts#L41'], ['totals.py:12', 'src/totals.py'], ['totals.py:12', 'src/totals.py#L40'], ['uild.ts', 'src/build.ts']] as const)
      expect(says(label, to), label).toBe(false);
  });
});

describe('blocks', () => {
  it('keeps numbers and nesting in lists, however far they are indented', () => {
    expect(doc('3. three\n   - a\n     - deep\n   - b\n4. four\n\n   more on four')).toEqual([
      [{ 3: ['three', [{ '-': ['a', [{ '-': ['deep'] }]] }, { '-': ['b'] }]] }, { 4: ['four', 'more on four'] }],
    ]);
    expect(doc('1. one\n  - two spaces\n\n1. counts up')).toEqual([[{ 1: ['one', [{ '-': ['two spaces'] }]] }, { 2: ['counts up'] }]]);
    expect(doc('- [x] done\n- [ ] open')).toEqual([[{ '[x]': ['done'] }, { '[ ]': ['open'] }]]);
    expect(doc('1. one\n```sh\nls\n```\n2. two')).toEqual([[{ 1: ['one'] }], { code: 'sh', s: 'ls' }, [{ 2: ['two'] }]]);
    expect(doc('- run:\n  ```sh\n  a\n\n    b\n  ```\n- next')).toEqual([[{ '-': ['run:', { code: 'sh', s: 'a\n\n  b' }] }, { '-': ['next'] }]]);
  });

  it('shows the numbers that were written, and counts up only when one repeats', () => {
    const numbers = (s: string) => doc(s).flatMap((list) => (list as object[]).flatMap((item) => Object.keys(item)));
    expect(numbers('5. a\n3. b\n1. c')).toEqual(['5', '3', '1']);
    expect(numbers('1. a\n1. b\n1. c')).toEqual(['1', '2', '3']);
    expect(doc('007. agent')).toEqual(['007. agent']);
  });

  it('reads headings, line breaks, quotes and rules', () => {
    expect(doc('## Title ##\none\ntwo\n***\n> quoted\n> - x\n\n#5 is no heading')).toEqual(['h2 Title', 'one\ntwo', 'hr', { quote: ['quoted', [{ '-': ['x'] }]] }, '#5 is no heading']);
  });

  it('reads a table, with pipes in code and rows of the wrong length', () => {
    expect(doc('Costs:\n| A | B |\n|:--|--:|\n| `x|y` | **1** |\n| only |\n| a | b | c |\nafter')).toEqual([
      'Costs:',
      { head: ['A', 'B'], align: ['left', 'right'], rows: [['<code x|y>', '<b 1>'], ['only'], ['a', 'b | c']] },
      'after',
    ]);
    expect(doc('a | b\nno table')).toEqual(['a | b\nno table']);
  });

  it('a fence nobody closed shows what it holds, to the end', () => {
    expect(doc('Look:\n```py\nx = "**1**"\n# done')).toEqual(['Look:', { code: 'py', s: 'x = "**1**"\n# done' }]);
  });

  it('code keeps every character, tabs and blank lines too, also inside a list', () => {
    const make = 'all:\n\techo "a  b"\n\n\t\tdeep   ';
    const block = { code: 'make', s: make };
    const put = (pad: string) => ['```make', ...make.split('\n'), '```'].map((l) => pad + l).join('\n');
    expect(doc(put(''))).toEqual([block]);
    for (const pad of ['  ', '\t']) expect(doc(`- run\n${put(pad)}`)).toEqual([[{ '-': ['run', block] }]]);
    expect(doc(`- a\n\t- b\n${put('\t\t')}`)).toEqual([[{ '-': ['a', [{ '-': ['b', block] }]] }]]);
  });

  it('a fence opens with a language, or its line is text like the rest', () => {
    expect(doc('```The answer is 42 and the rest follows\nmore\n```')).toEqual([{ code: '', s: 'The answer is 42 and the rest follows\nmore' }]);
    expect(doc('```ts title="my file.ts" {1,3}\nx\n```')).toEqual([{ code: 'ts title="my file.ts" {1,3}', s: 'x' }]);
    expect(preview('```The answer is 42 and the rest follows')).toBe('The answer is 42 and the rest follows');
  });

  it('never throws or hangs, however long or odd the text is', () => {
    const size = 200_000;
    const odd = ['*', '**a ', '*a_b ', '_a *b ', '[', '](', '[a](', '`', '`a``b', '> ', '>', '- ', ' ', '#', '|', '| a ', '|-', '~~a', '1. ', 'http://(', '<http://', '\\', '__a_', '- a\n  ', '```\n', '| a |\n|--|\n', '> - ', '   - x\n', '*a* '];
    const texts = [...odd, ...odd.map((x) => x + '\n')].map((part) => part.repeat(Math.ceil(size / part.length)));
    const n = size / 2;
    texts.push('~'.repeat(size) + '`', '- ' + ' '.repeat(size) + '\u2028', '` ' + 'a'.repeat(size) + '`', `${'|a'.repeat(n / 4)}|\n${'|-'.repeat(n / 4)}|\n${'|\n'.repeat(n)}`, '```' + ' a="b"'.repeat(n / 6) + ' c d', 'x**y '.repeat(size / 5));
    for (const text of texts) {
      const part = text.slice(0, 20);
      const t0 = process.cpuUsage(); // not the clock, which also counts what other programs do
      parseMarkdown(text);
      firstSentence(text);
      expect(process.cpuUsage(t0).user / 1_000, JSON.stringify(part)).toBeLessThan(1500);
    }
    // Nested as deep as anyone can write it: the result stays shallow enough to draw.
    const depth = (x: unknown): number => (x && typeof x === 'object' ? 1 + Math.max(0, ...Object.values(x).map(depth)) : 0);
    const nested = Array.from({ length: 400 }, (_, i) => ' '.repeat(2 * i) + '- x').join('\n') + '\n\n' + '>'.repeat(400) + ' q\n\n' + '**a *b '.repeat(400) + 'c* d**'.repeat(400);
    expect(depth(parseMarkdown(nested))).toBeLessThan(120);
  });
});

describe('one line of it', () => {
  it('drops the signs and the link targets', () => {
    expect(preview('### The **parser** is in [parse.py](file:///a/very/long/path/parse.py#L1-L9)')).toBe('The parser is in parse.py');
    expect(preview('| Risk | Fix |\n|--|--|\n| a | b |')).toBe('Risk · Fix');
    expect(preview('- [ ] check `x`')).toBe('check x');
    expect(preview('See [the notes](file:///a/very/lo')).toBe('See the notes'); // cut off by the engine
    expect(plain(parseInline('~~a~~ **b**'))).toBe('a b');
  });

  it('an answer is summed up by its first sentence, not its heading', () => {
    expect(firstSentence('## Result\n\nThe **fix** works, e.g. for v1.2 too. Details follow.')).toBe('The fix works, e.g. for v1.2 too.');
    expect(firstSentence('Evet. Çözüm hazır, testler geçti. Sonrası ayrıntı.')).toBe('Evet. Çözüm hazır, testler geçti.');
    expect(firstSentence('## Only a heading')).toBe('Only a heading');
  });
});

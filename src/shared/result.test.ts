import { expect, it } from 'vitest';
import { resultLine } from './result.js';

it('says what came out, not how the answer is built: no label before it, and of fields what they hold', () => {
  const reads = 'I read these closely: finder.ts and all that it calls.';
  const lines: [string, string][] = [
    ['**Answer.** The plan is written. Merge the small one first. Then rest.', 'The plan is written. Merge the small one first.'],
    ['Summary: three places read it, and one writes it.', 'three places read it, and one writes it.'],
    ['Answer.\n\nThree places read it, and one writes it.', 'Three places read it, and one writes it.'],
    ['Yes. It works.', 'Yes. It works.'],
    ['Blocked. It needs an approval first.', 'Blocked. It needs an approval first.'],
    ['Result', 'Result'],
    [JSON.stringify({ read: reads, faults: Array(11).fill({}) }), '11 faults'],
    [JSON.stringify({ read: reads, faults: [{}], Verdict: 'Confirmed' }), 'Confirmed'],
    [JSON.stringify({ read: reads, summary: null, result: {} }), reads],
    [`{"read": "${reads}", "summary": "Nothing \\d{2} is lost.", "faults": [{"ti`, String.raw`Nothing \d{2} is lost.`],
    ['{"summary": "', '{"summary": "'],
  ];
  expect(lines.map(([answer]) => resultLine(answer))).toEqual(lines.map(([, line]) => line));
});

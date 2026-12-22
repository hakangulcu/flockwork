import { expect, it } from 'vitest';
import { describeTool } from './describe.js';

it('says of a command what it is about: not where it runs, its variables, what wraps it, or the start of a long path', () => {
  const says = (command: string, x = {}) => describeTool('Bash', { command, ...x });
  const long = '/private/tmp/claude-501/s/616573481104/scratchpad';
  expect(says(`cd ${long}/clones/one && npm test`)).toBe('Running npm test');
  expect(says(`S=${long}; D="a b"\ncd "$S"; NODE_ENV=test npx vitest run src/a.test.ts`)).toBe('Running vitest run src/a.test.ts');
  expect(says('time nice -n 5 timeout 60s env CI=1 npm run build')).toBe('Running npm run build');
  expect(says(`cat ${long}/swarm/common.md | head`)).toBe('Running cat …/swarm/common.md | head');
  expect(says(`cd ${long} && npm test`, { description: 'Run the tests of the map' })).toBe('Run the tests of the map');
  // Nothing else is in it: then it says that.
  for (const command of ['cd ..', 'A=1', 'ls /tmp', 'npx --version', 'time', 'timeout --help']) expect(says(command)).toBe(`Running ${command}`);
});

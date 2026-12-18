import { expect, it } from 'vitest';
import { ShellOutput } from './shell.js';

it('keeps one endless line without holding up the engine, and cuts no emoji in half', () => {
  const out = new ShellOutput();
  out.push(`x${'🚀'.repeat(50_000)}`);
  const since = performance.now();
  expect(out.text).toMatch(/^x🚀+\n\[… [\d,]+ characters left out …\]\n🚀+$/u);
  expect(performance.now() - since).toBeLessThan(400); // took 800 ms and more when it looked for "\r" from every character
});

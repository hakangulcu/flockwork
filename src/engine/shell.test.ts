import { expect, it } from 'vitest';
import { ShellOutput } from './shell.js';

it('keeps one endless line without holding up the engine, and cuts no emoji in half', () => {
  const out = new ShellOutput();
  out.push(`x${'🚀'.repeat(50_000)}`);
  const since = process.cpuUsage(); // not the clock, which also counts what other programs do
  expect(out.text).toMatch(/^x🚀+\n\[… [\d,]+ characters left out …\]\n🚀+$/u);
  expect(process.cpuUsage(since).user / 1_000).toBeLessThan(200); // some milliseconds; over 400 when it looked for "\r" from every character
});

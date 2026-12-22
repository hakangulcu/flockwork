import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { killTree, stopProcess } from './common.js';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL');
});
const start = (): ChildProcess => {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  started.push(child);
  return child;
};

it('a second Stop long after the first one signals nobody, whoever has the number now', async () => {
  const child = start();
  await stopProcess(child, 100);
  expect(child.signalCode ?? child.exitCode).not.toBeNull();
  const stranger = start();
  const ended = new Promise((resolve) => stranger.once('exit', () => resolve('ended')));
  Object.defineProperty(child, 'pid', { value: stranger.pid }); // the system gave the number to another program
  await stopProcess(child, 100);
  await killTree(child, 100);
  expect(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 300, 'runs on'))])).toBe('runs on');
});

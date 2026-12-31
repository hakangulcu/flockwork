// First of all: whose window it is. The parts of it read what is kept on this Mac as they load, and the demo has names of its own.
import type { FlockworkBridge } from '../main/bridge';
import { sessionOf } from './state/session';
import { keepAsDemo } from './state/sizes';

async function open() {
  const bridge = (window as { flockwork?: FlockworkBridge }).flockwork;
  // main.tsx asks again, and says what is wrong when there is no answer.
  const demo = !bridge || (await bridge.connection().then((c) => c.mode === 'demo', () => true));
  if (demo) keepAsDemo();
  sessionOf(demo ? 'demo' : 'own');
  await import('./main');
}

void open();

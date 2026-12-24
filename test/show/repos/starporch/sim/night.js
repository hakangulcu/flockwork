// node sim/night.js <star or planet>: follows one through the sky, slowly, ten minutes a second, until it is dark. Then it says where it stood highest.
import { planets } from '../data/planets.js';
import { stars } from '../data/stars.js';
import { lookAt } from '../src/look.js';
import { placeOf } from '../src/sky.js';
import { second, untilDark } from './clock.js';

const [id = 'vega'] = process.argv.slice(2);
const one = [...stars, ...planets].find((s) => s.id === id);
if (!one) throw new Error(`There is no ${id} in this sky`);
let best = placeOf(one, 50, 14);
await untilDark((n) => {
  const now = placeOf(one, 50, (14 + n / 6) % 24);
  if (now.height > best.height) best = now;
});
for (let left = 1 + (id.length % 6); left > 0; left--) await second();
console.log(`${one.name} stood best ${lookAt(best)}, ${best.height.toFixed(0)} degrees up`);

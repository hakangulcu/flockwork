// node sim/run.js <easy|quick|long>: runs one training, slowly, a hundred metres a second, until it is dark. Then it says how it was.
import { paceInWords } from '../src/pace.js';
import { second, untilDark } from './clock.js';

const PACES = { easy: 7.5, quick: 6.2, long: 8 };
const [kind = 'easy'] = process.argv.slice(2);
const pace = PACES[kind];
if (!pace) throw new Error(`There is no training ${kind}`);
let km = 0;
await untilDark(() => (km += 0.1));
for (let left = Math.round(pace) - 4; left > 0; left--) await second();
console.log(`${km.toFixed(1)} km at ${paceInWords(pace)}`);

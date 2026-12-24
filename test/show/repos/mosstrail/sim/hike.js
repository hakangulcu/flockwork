// node sim/hike.js <trail> [back]: walks a trail as a hiker does, slowly, up and down until it gets dark. At each point it checks
// that the way goes on, and that the map has a tile for it. Then it says what the walk was like.
import { forecast } from '../data/forecast.js';
import { kmBetween, routeOf } from '../src/route/route.js';
import { hoursOf } from '../src/route/time.js';
import { routeText } from '../src/share/text.js';
import { tileOf, tilesOf } from '../src/tiles/tiles.js';
import { trailOf } from '../src/trails/trails.js';
import { rainAt, rainInWords } from '../src/weather/forecast.js';
import { second, untilDark } from './clock.js';

const [id = 'ridge-loop', back] = process.argv.slice(2);
const route = routeOf(trailOf(id));
if (back) route.points.reverse();

const last = route.points.length - 1;
const at = (n) => (Math.floor(n / last) % 2 ? last - (n % last) : n % last); // up to the last point, and down again
let checked = 0;
await untilDark((n) => {
  const [here, next] = [route.points[at(n)], route.points[at(n + 1)]];
  if (!(kmBetween(here, next) < 3) || !tileOf(here, 14)) throw new Error(`The way ends at point ${at(n)}`);
  checked++;
});
for (let left = back ? 1 : route.points.length; left > 0; left--) await second(); // the way home

console.log(routeText(route));
console.log(`${tilesOf(route).length} map tiles, ${checked} points checked, the way goes on everywhere`);
console.log(`Start at 10: ${rainInWords(rainAt(forecast, 10))}. At the end: ${rainInWords(rainAt(forecast, 10 + hoursOf(route)))}`);

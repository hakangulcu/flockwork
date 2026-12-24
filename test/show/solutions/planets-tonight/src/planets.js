import { tonight } from './tonight.js';

// The planets that are up, in words; one line when there is none.
export function planetsTonight(planets, lat, hour) {
  const up = tonight(planets, lat, hour);
  return up.length ? up.map((p) => `${p.name}: ${p.where}`) : ['No planet is up now'];
}

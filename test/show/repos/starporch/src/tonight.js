import { lookAt } from './look.js';
import { placeOf } from './sky.js';

// What is up at this place and hour, the brightest first.
export const tonight = (stars, lat, hour) =>
  stars
    .map((s) => ({ name: s.name, light: s.light, place: placeOf(s, lat, hour) }))
    .filter((s) => s.place.height > 0)
    .sort((a, b) => a.light - b.light)
    .map((s) => ({ name: s.name, where: lookAt(s.place) }));

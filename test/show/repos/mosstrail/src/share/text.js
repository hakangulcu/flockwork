import { climbOf, lengthOf } from '../route/route.js';
import { hoursInWords, hoursOf } from '../route/time.js';

// A route as one line, to send to a friend.
export const routeText = (route) => `${route.name}: ${lengthOf(route).toFixed(1)} km, ${climbOf(route)} m up, ${hoursInWords(hoursOf(route))}`;

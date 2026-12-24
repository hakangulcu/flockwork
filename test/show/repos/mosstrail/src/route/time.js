import { climbOf, lengthOf } from './route.js';

const KM_AN_HOUR = 4.5;
const CLIMB_AN_HOUR = 600;

// How long a walk takes, in hours, without breaks.
export const hoursOf = (route) => lengthOf(route) / KM_AN_HOUR + climbOf(route) / CLIMB_AN_HOUR;

export const hoursInWords = (hours) => `${Math.floor(hours)} h ${String(Math.round((hours % 1) * 60)).padStart(2, '0')}`;

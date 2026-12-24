// The chance of rain in this hour of the day, in percent; null when the forecast does not know it.
export const rainAt = (forecast, hour) => forecast.rain[Math.floor(hour) % 24] ?? null;

export function rainInWords(chance) {
  if (chance === null) return 'not known';
  if (chance < 20) return 'dry';
  return chance < 50 ? 'maybe rain' : 'rain';
}

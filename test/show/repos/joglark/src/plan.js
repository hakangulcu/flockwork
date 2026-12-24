// The three trainings of a week. A little more each week: ten percent, and never more than 12 km in one run.
export function weekOf(number, first = 3) {
  const km = Math.min(12, first * 1.1 ** (number - 1));
  const round = (n) => Math.round(n * 2) / 2;
  return [
    { day: 'Tuesday', kind: 'easy', km: round(km) },
    { day: 'Thursday', kind: 'short and quick', km: round(km * 0.7) },
    { day: 'Saturday', kind: 'long', km: round(km * 1.4) },
  ];
}

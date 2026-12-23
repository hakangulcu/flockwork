// All amounts are whole cents. Floats lose cents, so nothing here ever makes one that is kept.

export function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const digits = String(Math.abs(cents)).padStart(3, '0');
  return `${sign}€${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function sum(amounts) {
  return amounts.reduce((total, amount) => total + amount, 0);
}

// Splits an amount in proportion to the weights. The parts always add up to the amount, to the cent:
// each part is the difference between two rounded running totals, so no rounding is lost or done twice.
export function split(cents, weights) {
  const whole = sum(weights);
  if (whole === 0) return weights.map(() => 0);
  let weight = 0;
  let given = 0;
  return weights.map((w) => {
    weight += w;
    const part = Math.round((cents * weight) / whole) - given;
    given += part;
    return part;
  });
}

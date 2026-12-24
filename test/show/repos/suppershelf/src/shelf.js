export const has = (shelf, what, amount) => shelf.some((x) => x.what === what && x.amount >= amount && x.days >= 0);

// How many days this keeps; null when it is not at home.
export const daysLeft = (shelf, what) => shelf.find((x) => x.what === what)?.days ?? null;

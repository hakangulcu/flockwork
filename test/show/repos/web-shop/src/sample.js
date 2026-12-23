// Sample data in the shape that the Shop API sends. All amounts are in cents.
// `price` is for one piece. `paid` is what the customer paid for the whole line, after the discount.

export const order = {
  id: '1042',
  customerId: 'C1',
  placedAt: '2026-12-10T09:12:00.000Z',
  shippedAt: '2026-12-12T07:30:00.000Z',
  status: 'shipped',
  lines: [
    { sku: 'LAMP-ALVA', name: 'Desk lamp Alva', quantity: 2, price: 4900, paid: 9136 },
    { sku: 'MUG-BLUE', name: 'Stoneware mug, blue', quantity: 3, price: 1750, paid: 4894 },
    { sku: 'BLANKET-NORA', name: 'Wool blanket Nora', quantity: 1, price: 8995, paid: 8385 },
  ],
  discount: 1630,
  shipping: 495,
  total: 22910,
  payments: [{ method: 'card', amount: 22910, at: '2026-12-10T09:13:00.000Z' }],
  refunds: [],
};

export const olderOrder = {
  id: '1017',
  customerId: 'C1',
  placedAt: '2026-10-28T18:40:00.000Z',
  shippedAt: null,
  status: 'cancelled',
  lines: [{ sku: 'SHELF-OAK', name: 'Oak wall shelf', quantity: 1, price: 12900, paid: 12900 }],
  discount: 0,
  shipping: 495,
  total: 13395,
  payments: [],
  refunds: [],
};

export const cart = {
  lines: [
    { sku: 'SHELF-OAK', name: 'Oak wall shelf', quantity: 1, price: 12900, available: 5 },
    { sku: 'MUG-BLUE', name: 'Stoneware mug, blue', quantity: 4, price: 1750, available: 3 },
  ],
};

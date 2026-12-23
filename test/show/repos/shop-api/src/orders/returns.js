const DAY = 24 * 60 * 60 * 1000;

export const RETURN_DAYS = 30;

// Customers can send things back for 30 days after the order was shipped.
export function returnsAreOpen(order, now = new Date()) {
  return order.shippedAt !== null && now - new Date(order.shippedAt) <= RETURN_DAYS * DAY;
}

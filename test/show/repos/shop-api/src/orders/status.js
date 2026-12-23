import { ShopError } from '../errors.js';

const NEXT = {
  new: ['paid', 'cancelled'],
  paid: ['shipped', 'cancelled'],
  shipped: ['returned'],
  returned: [],
  cancelled: [],
};

// A copy of the order with its next status. Steps that make no sense, such as shipping a cancelled order, are refused.
export function withStatus(order, status) {
  if (!NEXT[order.status].includes(status)) {
    throw new ShopError('wrong-status', `Order ${order.id} is ${order.status}, so it cannot become ${status}`);
  }
  return { ...order, status };
}

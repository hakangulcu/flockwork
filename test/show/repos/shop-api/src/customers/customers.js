import { ShopError } from '../errors.js';

export function addCustomer(store, { name, email, city }) {
  checkEmail(email);
  return store.saveCustomer({ id: store.nextCustomerId(), name, email, city });
}

// Changes the name, e-mail or city. Orders point to the customer by id, so old orders show the new name too.
export function changeCustomer(store, customerId, changes) {
  const { name, email, city } = { ...store.getCustomer(customerId), ...changes };
  checkEmail(email);
  return store.saveCustomer({ id: customerId, name, email, city });
}

// Removes what is personal, on request of the customer. The record itself stays, because the books need the orders.
export function forgetCustomer(store, customerId) {
  store.getCustomer(customerId);
  return store.saveCustomer({ id: customerId, name: 'Former customer', email: null, city: null });
}

// The country shops know customers only by their e-mail.
export function findOrAddCustomer(store, person) {
  const email = person.email.toLowerCase();
  return store.allCustomers().find((c) => c.email?.toLowerCase() === email) ?? addCustomer(store, person);
}

function checkEmail(email) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new ShopError('bad-email', `"${email}" is not an e-mail address`);
}

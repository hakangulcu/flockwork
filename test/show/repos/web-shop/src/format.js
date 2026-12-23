const price = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/Brussels' });

// Takes cents, as the Shop API sends them.
export const formatPrice = (cents) => price.format(cents / 100);

export const formatDate = (iso) => date.format(new Date(iso));

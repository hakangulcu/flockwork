// A request that the shop refuses. The code is for programs, the message is for people.
export class ShopError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ShopError';
    this.code = code;
  }
}

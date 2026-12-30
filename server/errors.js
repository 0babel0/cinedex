/** Error meant for the client: `code` is a stable name the app translates. */
export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

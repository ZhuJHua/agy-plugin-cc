// A user-facing input error: printed without a stack trace, exit code 64.
export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

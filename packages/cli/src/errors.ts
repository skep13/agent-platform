export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

export class StreamLostError extends RequestError {
  constructor(message: string) {
    super(message);
    this.name = "StreamLostError";
  }
}

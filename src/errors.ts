/** Base class for errors the CLI reports without a stack trace. */
export class LinovelibError extends Error {
  /** Short hint shown after the message, when there is something to do. */
  readonly hint: string | undefined;

  constructor(message: string, options: ErrorOptions & { hint?: string } = {}) {
    super(message, options);
    this.name = new.target.name;
    this.hint = options.hint;
  }
}

/** The site changed in a way the parsers do not understand. */
export class SiteFormatError extends LinovelibError {}

/** The site refused the request in a way that retrying will not fix. */
export class SiteRefusedError extends LinovelibError {}

/** The site kept limiting requests for longer than the configured budget. */
export class ThrottledError extends LinovelibError {}

/** A request failed after all retries. */
export class RequestError extends LinovelibError {
  readonly status: number | undefined;
  readonly url: string;

  constructor(
    url: string,
    message: string,
    options: ErrorOptions & { hint?: string; status?: number } = {},
  ) {
    super(message, options);
    this.url = url;
    this.status = options.status;
  }
}

/** The local cache has an unknown or incompatible format. */
export class StoreError extends LinovelibError {}

/** The user's input (book id, volume selection, options) is invalid. */
export class UsageError extends LinovelibError {}

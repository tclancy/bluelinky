import got from 'got';
const { HTTPError, ParseError } = got;

export class ManagedBluelinkyError extends Error {
  static ErrorName = 'ManagedBluelinkyError';
  public readonly source?: Error;

  constructor(message: string, source?: Error) {
    super(message);
    this.name = ManagedBluelinkyError.ErrorName;
    // Non-enumerable so that logging this error does not print `source`. A
    // `got` error carries its whole request in `gotOptions`: for a login that is
    // the account's username and password, for a vehicle call the PIN and token.
    Object.defineProperty(this, 'source', { value: source, enumerable: false });
  }
}

export interface Stringifiable {
  toString(): string;
}

/** The US vehicle-list URL has the account's email address in its path. */
const withoutEmail = (url?: string): string =>
  (url ?? 'unknown URL').replace(/[^/?&=]+(?:@|%40)[^/?&]+/gi, '[redacted]');

/** Joins with exactly one slash: Hyundai's US gateway answers `//` with a 400. */
export const joinUrl = (base: string, path: string): string =>
  `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;

/** The parsed body of a 200, or an error saying what came back instead. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const parseJsonReply = (response: got.Response<string>, context: string): any => {
  const { statusCode, body } = response;
  const received = body ? `body starting ${JSON.stringify(body.slice(0, 200))}` : 'an empty body';
  if (statusCode !== 200) {
    throw new ManagedBluelinkyError(`@${context}: [${statusCode}] with ${received}`);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new ManagedBluelinkyError(`@${context}: [${statusCode}] but not JSON, with ${received}`);
  }
};

export const manageBluelinkyError = (
  err: unknown,
  context?: string
): unknown | Error | ManagedBluelinkyError => {
  if (err instanceof HTTPError) {
    return new ManagedBluelinkyError(
      `${context ? `@${context}: ` : ''}[${err.statusCode}] ${err.statusMessage} on [${
        err.method
      }] ${withoutEmail(err.url)} - ${JSON.stringify(err.body)}`,
      err
    );
  }
  if (err instanceof ParseError) {
    return new ManagedBluelinkyError(
      `${context ? `@${context}: ` : ''} Parsing error on [${err.method}] ${withoutEmail(
        err.url
      )} - ${JSON.stringify(err.response?.body)}`,
      err
    );
  }
  // Every other `got` failure: no DNS, refused, timed out. Wrapped, never passed
  // through, because it carries the request too.
  if (err instanceof Error && 'gotOptions' in err) {
    const { method, url } = err as got.GotError;
    return new ManagedBluelinkyError(
      `${context ? `@${context}: ` : ''}${err.message} on [${method}] ${withoutEmail(url)}`,
      err
    );
  }
  if (err instanceof Error) {
    return err;
  }
  return err;
};

export const asyncMap = async <T, U>(
  array: T[],
  callback: (item: T, i: number, items: T[]) => Promise<U>
): Promise<U[]> => {
  const mapped: U[] = [];
  for (let index = 0; index < array.length; index++) {
    mapped.push(await callback(array[index], index, array));
  }
  return mapped;
};

export const uuidV4 = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (Math.random() * 16) | 0,
      v = c == 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });

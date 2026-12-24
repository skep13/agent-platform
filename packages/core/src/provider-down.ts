const DOWN_STATUSES = new Set([408, 425, 429]);
const FIRST_SERVER_ERROR = 500;
const CONNECTION_CODES = /^(?:ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_\w+)$/;
const CONNECTION_WORDS = /^(?:fetch failed|terminated)$|: no reply within \d+ ms$|: could not connect to the API$|: the connection to the API failed$|: the connection timed out$|ended before it said anything/;

export function statusOf(error: Error): number | undefined {
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") return status;
  const said = /\bHTTP (\d{3})\b/.exec(error.message)?.[1];
  return said === undefined ? undefined : Number(said);
}

export function codeOf(error: Error): string {
  const code = (error.cause as { code?: unknown } | undefined)?.code ?? (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof Error) || statusOf(error) !== undefined) return false;
  return error.name === "TimeoutError" || CONNECTION_CODES.test(codeOf(error)) || CONNECTION_WORDS.test(error.message);
}

/** The model answered with nothing at all, which is no use to anyone: another model may do better. */
export class EmptyAnswerError extends Error {
  constructor(model: string) {
    super(`${model} gave an empty answer`);
    this.name = "EmptyAnswerError";
  }
}

export function isProviderDown(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error instanceof EmptyAnswerError) return true;
  const status = statusOf(error);
  return status === undefined ? isUnreachable(error) : DOWN_STATUSES.has(status) || status >= FIRST_SERVER_ERROR;
}

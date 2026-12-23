/**
 * Every error the SDK throws is a ZuvoSignError. Answers from the API become an APIError subclass chosen by the
 * error's type, so a caller can catch exactly what they handle:
 *
 *   try { ... } catch (e) { if (e instanceof RateLimitError) wait(e.retryAfter) }
 *
 * The message starts with the HTTP status, for example "[404] No envelope has that id.".
 */
export class ZuvoSignError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The SDK was set up wrongly (no key, a key of the wrong form, an http address): nothing was sent. */
export class ConfigurationError extends ZuvoSignError {}

/** The network failed before an answer came (after the retries). */
export class ConnectionError extends ZuvoSignError {}

/** No answer within the time allowed (after the retries). */
export class TimeoutError extends ConnectionError {}

/** A webhook's signature or time did not check out. Answer 400 and do not trust the body. */
export class SignatureVerificationError extends ZuvoSignError {}

export interface ErrorBody {
  error?: { type?: string; code?: string; message?: string; param?: string | null; request_id?: string; doc_url?: string };
}

/** An answer from the API that was not a success. */
export class APIError extends ZuvoSignError {
  /** The HTTP status. */
  readonly status: number;
  /** invalid_request_error, authentication_error, permission_error, plan_limit_error, rate_limit_error, idempotency_error or api_error. */
  readonly type: string;
  /** A stable code such as resource_missing or parameter_invalid (http_<status> when the answer had none). */
  readonly code: string;
  /** The field the error is about, when there is one. */
  readonly param: string | null;
  /** The request id (req_...). Give it to ZuvoSign when you write about a problem. */
  readonly requestId: string | null;
  /** The page that explains this code. */
  readonly docUrl: string | null;
  /** Seconds to wait before trying again, when the API said so. */
  readonly retryAfter: number | null;
  /** The whole answer body (parsed JSON, or the text). */
  readonly body: unknown;
  /** The answer's headers. */
  readonly headers: Headers;

  constructor(status: number, body: unknown, headers: Headers, retryAfter: number | null) {
    const e = (body && typeof body === "object" ? (body as ErrorBody).error : undefined) ?? {};
    const words = e.message ?? (typeof body === "string" && body && body.length < 200 && !/</.test(body) ? body : `The API answered HTTP ${status}.`);
    super(`[${status}] ${words}`);
    this.status = status;
    this.type = e.type ?? (status >= 500 ? "api_error" : "invalid_request_error");
    this.code = e.code ?? `http_${status}`;
    this.param = e.param ?? null;
    this.requestId = e.request_id ?? headers.get("request-id");
    this.docUrl = e.doc_url ?? null;
    this.retryAfter = retryAfter;
    this.body = body;
    this.headers = headers;
  }
}

export class InvalidRequestError extends APIError {}
export class AuthenticationError extends APIError {}
export class PermissionError extends APIError {}
export class PlanLimitError extends APIError {}
export class RateLimitError extends APIError {}
export class IdempotencyError extends APIError {}
export class ServerError extends APIError {}

/** The right class for an answer. */
export function errorFor(status: number, body: unknown, headers: Headers, retryAfter: number | null): APIError {
  const type = (body && typeof body === "object" ? (body as ErrorBody).error?.type : undefined) ?? "";
  const C =
    type === "authentication_error" || (!type && status === 401)
      ? AuthenticationError
      : type === "permission_error" || (!type && status === 403)
        ? PermissionError
        : type === "plan_limit_error" || status === 402
          ? PlanLimitError
          : type === "rate_limit_error" || status === 429
            ? RateLimitError
            : type === "idempotency_error"
              ? IdempotencyError
              : type === "api_error" || status >= 500
                ? ServerError
                : InvalidRequestError;
  return new C(status, body, headers, retryAfter);
}

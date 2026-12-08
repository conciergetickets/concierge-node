export class ConciergeError extends Error {
  override name = "ConciergeError";
}

/** Any non-2xx HTTP response from the API. */
export class APIError extends ConciergeError {
  override name = "APIError";
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly body?: unknown,
  ) {
    super(message);
  }
}
export class AuthenticationError extends APIError { override name = "AuthenticationError"; }
export class PermissionError extends APIError { override name = "PermissionError"; }
export class NotFoundError extends APIError { override name = "NotFoundError"; }
export class RateLimitError extends APIError {
  override name = "RateLimitError";
  retryAfter?: number;
}
/** A tool call returned `isError: true`. */
export class ToolError extends ConciergeError {
  override name = "ToolError";
  constructor(message: string, readonly tool: string, readonly result: unknown) {
    super(message);
  }
}
export class WebhookVerificationError extends ConciergeError { override name = "WebhookVerificationError"; }

export function errorFromResponse(status: number, body: any, retryAfter?: number): APIError {
  const msg = (body && typeof body === "object" && body.error) || (typeof body === "string" && body) || `HTTP ${status}`;
  const code = body && typeof body === "object" ? body.code : undefined;
  const Cls = status === 401 ? AuthenticationError : status === 403 ? PermissionError : status === 404 ? NotFoundError : status === 429 ? RateLimitError : APIError;
  const err = new Cls(msg, status, code, body);
  if (err instanceof RateLimitError) err.retryAfter = retryAfter;
  return err;
}

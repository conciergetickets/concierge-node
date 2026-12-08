import { APIError, ConciergeError, errorFromResponse } from "./errors.js";

export const VERSION = "0.1.0";

export interface HttpOptions {
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  fetch: typeof fetch;
}

export interface RequestInit2 {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryAfterMs(h: string | null): number | undefined {
  if (!h) return undefined;
  const s = Number(h);
  if (!Number.isNaN(s)) return s * 1000;
  const d = Date.parse(h);
  return Number.isNaN(d) ? undefined : Math.max(0, d - Date.now());
}

/** fetch with timeout + retry on 429/5xx/network errors (exponential backoff, honours Retry-After). */
export async function request(opts: HttpOptions, path: string, init: RequestInit2 = {}): Promise<Response> {
  const url = new URL(opts.baseUrl.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { "User-Agent": `concierge-node/${VERSION}`, ...init.headers };
  let body: string | undefined;
  if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers["Content-Type"] ??= "application/json";
  }
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await opts.fetch(url, { method: init.method ?? "GET", headers, body, signal: AbortSignal.timeout(opts.timeoutMs) });
    } catch (e) {
      if (attempt >= opts.maxRetries) throw new ConciergeError(`Request failed: ${(e as Error).message}`, { cause: e });
      await sleep(backoff(attempt));
      continue;
    }
    if (res.ok) return res;
    const wait = retryAfterMs(res.headers.get("retry-after"));
    if ((res.status === 429 || res.status >= 500) && attempt < opts.maxRetries) {
      await res.body?.cancel();
      await sleep(wait ?? backoff(attempt));
      continue;
    }
    throw errorFromResponse(res.status, await parseBody(res), wait === undefined ? undefined : wait / 1000);
  }
}

const backoff = (attempt: number) => Math.min(8000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2);

export async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export { APIError };

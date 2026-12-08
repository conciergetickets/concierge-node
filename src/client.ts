import { ConciergeError } from "./errors.js";
import type * as T from "./generated/types.js";
import { type HttpOptions, type RequestInit2, parseBody, request } from "./http.js";
import { Tools } from "./tools.js";

export interface ConciergeOptions {
  /** REST API key (`conc_...`). Falls back to CONCIERGE_API_KEY. */
  apiKey?: string;
  /** Account token (`cpat_...`) for dashboard routes (`account.*`). Falls back to CONCIERGE_ACCOUNT_TOKEN. */
  accountToken?: string;
  /** MCP key for the Tools API. Falls back to CONCIERGE_MCP_KEY. */
  mcpKey?: string;
  /** Discord server ID. Falls back to CONCIERGE_GUILD_ID. */
  guildId?: string;
  /** Default https://api.conciergetickets.net. Falls back to CONCIERGE_BASE_URL. */
  baseUrl?: string;
  /** Per-request timeout in ms (default 30000). */
  timeoutMs?: number;
  /** Retries for 429/5xx/network errors (default 2). */
  maxRetries?: number;
  /** Custom fetch implementation (defaults to global fetch). */
  fetch?: typeof fetch;
}

type Q = RequestInit2["query"];
const env = (k: string) => (typeof process !== "undefined" ? process.env[k] : undefined);

export type TicketStatus = T.Ticket["status"];
export type CsatSummary = { average: number; count: number; /** Count per rating, keyed "1".."5". */ distribution: Record<string, number> };
export type TicketListParams = { status?: TicketStatus; agentId?: string; userId?: string; limit?: number; offset?: number };
export type PeakHour = { dayOfWeek: number; hour: number; count: number };

export class Concierge {
  readonly apiKey?: string;
  readonly mcpKey?: string;
  readonly accountToken?: string;
  readonly guildId: string;
  readonly http: HttpOptions;
  readonly tools: Tools;

  constructor(opts: ConciergeOptions = {}) {
    this.apiKey = opts.apiKey ?? env("CONCIERGE_API_KEY");
    this.mcpKey = opts.mcpKey ?? env("CONCIERGE_MCP_KEY");
    this.accountToken = opts.accountToken ?? env("CONCIERGE_ACCOUNT_TOKEN");
    const guildId = opts.guildId ?? env("CONCIERGE_GUILD_ID") ?? (this.accountToken ? "" : undefined);
    if (guildId === undefined) throw new ConciergeError("guildId is required (or set CONCIERGE_GUILD_ID)");
    this.guildId = guildId;
    this.http = {
      baseUrl: opts.baseUrl ?? env("CONCIERGE_BASE_URL") ?? "https://api.conciergetickets.net",
      timeoutMs: opts.timeoutMs ?? 30_000,
      maxRetries: opts.maxRetries ?? 2,
      fetch: opts.fetch ?? globalThis.fetch,
    };
    this.tools = new Tools(() => this.http, () => this.mcpKey ?? "", () => this.guildId);
  }

  private async rest<R>(path: string, init: RequestInit2 = {}): Promise<R> {
    if (!this.apiKey) throw new ConciergeError("apiKey is required for REST calls (or set CONCIERGE_API_KEY)");
    if (!this.guildId) throw new ConciergeError("guildId is required (or set CONCIERGE_GUILD_ID)");
    const res = await request(this.http, `/api/v1/ext/${encodeURIComponent(this.guildId)}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.apiKey}`, Accept: "application/json", ...init.headers },
    });
    return (await parseBody(res)) as R;
  }
  /** Dashboard route call with the account token. `path` is relative to /api/v1. */
  private async dash<R>(method: string, path: string, body?: unknown, query?: Q): Promise<R> {
    if (!this.accountToken) throw new ConciergeError("accountToken is required for account calls (or set CONCIERGE_ACCOUNT_TOKEN)");
    const res = await request(this.http, `/api/v1${path.startsWith("/") ? path : `/${path}`}`, {
      method, body, query,
      headers: { Authorization: `Bearer ${this.accountToken}`, Accept: "application/json" },
    });
    return (await parseBody(res)) as R;
  }

  /** Account-token (`cpat_`) access: acts as the dashboard user on every dashboard route. */
  readonly account = {
    me: () => this.dash<Record<string, unknown>>("GET", "/auth/me"),
    guilds: () => this.dash<Record<string, unknown>[]>("GET", "/auth/guilds"),
    tokens: {
      list: () => this.dash<Record<string, unknown>[]>("GET", "/auth/tokens"),
      /** The returned `token` is shown only once. */
      create: (name: string) => this.dash<{ id: string; name: string; token: string; prefix: string; createdAt: string }>("POST", "/auth/tokens", { name }),
      revoke: (id: string) => this.dash<void>("DELETE", `/auth/tokens/${this.id(id)}`),
    },
    /** Any dashboard route, e.g. `request("GET", "/guilds/123/panels")`. */
    request: <R = unknown>(method: string, path: string, body?: unknown, query?: Q) => this.dash<R>(method, path, body, query),
    /** Guild-scoped helper: `guild().request("GET", "/panels")` hits /guilds/{guildId}/panels. Defaults to the client's guildId. */
    guild: (guildId: string = this.guildId) => {
      if (!guildId) throw new ConciergeError("guildId is required (pass it or set CONCIERGE_GUILD_ID)");
      return {
        request: <R = unknown>(method: string, path: string, body?: unknown, query?: Q) =>
          this.dash<R>(method, `/guilds/${this.id(guildId)}${path.startsWith("/") ? path : `/${path}`}`, body, query),
      };
    },
  };

  private get = <R>(path: string, query?: Q) => this.rest<R>(path, { query });
  private id = (s: string) => encodeURIComponent(s);

  readonly tickets = {
    /** One page. Use `iterate` to walk every ticket. */
    list: (q: TicketListParams = {}) => this.get<{ tickets: T.Ticket[]; total: number }>("/tickets", q),
    /** Async iterator over all matching tickets, paging with offset. `limit` is the page size. */
    iterate: (q: Omit<TicketListParams, "offset"> = {}) => this.iterateTickets(q),
    search: (q: string, opts: { limit?: number } = {}) => this.get<T.Ticket[]>("/tickets/search", { q, ...opts }),
    get: (ticketId: string) => this.get<T.Ticket>(`/tickets/${this.id(ticketId)}`),
    update: (ticketId: string, body: T.TicketUpdate) => this.rest<T.Ticket>(`/tickets/${this.id(ticketId)}`, { method: "PATCH", body }),
  };

  private async *iterateTickets(q: Omit<TicketListParams, "offset">): AsyncGenerator<T.Ticket> {
    for (let offset = 0; ; ) {
      const page: { tickets: T.Ticket[]; total: number } = await this.tickets.list({ ...q, offset });
      yield* page.tickets;
      offset += page.tickets.length;
      if (!page.tickets.length || offset >= page.total) return;
    }
  }

  readonly agents = {
    list: () => this.get<T.Agent[]>("/agents"),
    get: (agentId: string) => this.get<T.Agent>(`/agents/${this.id(agentId)}`),
  };

  readonly customers = {
    list: (q: { q?: string; vip?: boolean; limit?: number } = {}) => this.get<{ customers: T.Customer[]; total: number }>("/customers", q),
    /** Look up by Discord user ID; includes the customer's tickets. */
    get: (userId: string) => this.get<{ customer: T.Customer; tickets: T.Ticket[] }>(`/customers/${this.id(userId)}`),
  };

  readonly tags = { list: () => this.get<T.TicketTag[]>("/tags") };

  readonly kb = {
    list: () => this.get<T.KBArticle[]>("/kb"),
    create: (body: T.KBArticleCreate) => this.rest<T.KBArticle>("/kb", { method: "POST", body }),
    update: (id: string, body: T.KBArticleUpdate) => this.rest<T.KBArticle>(`/kb/${this.id(id)}`, { method: "PATCH", body }),
    delete: (id: string) => this.rest<unknown>(`/kb/${this.id(id)}`, { method: "DELETE" }),
  };

  readonly transcripts = {
    list: (q: { limit?: number } = {}) => this.get<T.Transcript[]>("/transcripts", q),
    get: (ticketId: string) => this.get<T.Transcript>(`/transcripts/${this.id(ticketId)}`),
  };

  readonly analytics = {
    summary: (q: { days?: number } = {}) => this.get<Record<string, unknown>>("/analytics", q),
    peakHours: (q: { days?: number } = {}) => this.get<PeakHour[]>("/analytics/peak-hours", q),
    /** CSV (string) or JSON depending on format. PRO/ENTERPRISE only. */
    export: (q: { days?: number; format?: "csv" | "json" } = {}) => this.get<unknown>("/analytics/export", q),
  };

  readonly csat = {
    summary: () => this.get<CsatSummary>("/csat"),
    responses: (q: { limit?: number; minRating?: number } = {}) => this.get<T.CSATResponse[]>("/csat/responses", q),
  };
}

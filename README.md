# @conciergetickets/sdk

Official Node.js SDK for [Concierge](https://conciergetickets.net): the REST API, the Tools API (208 operations), and webhook verification. Zero runtime dependencies, ESM + CommonJS, Node 18+.

## Install

```sh
npm install @conciergetickets/sdk
```

## Auth

| Key | Where to get it | Used for |
| --- | --- | --- |
| `apiKey` (`conc_...`) | Dashboard → Settings → API Keys | `client.tickets`, `kb`, `analytics`, ... |
| `mcpKey` | Dashboard → panel → MCP / AI agents | `client.tools.*` |
| `guildId` | Your Discord server ID | everything |

Each option falls back to an env var: `CONCIERGE_API_KEY`, `CONCIERGE_MCP_KEY`, `CONCIERGE_GUILD_ID`, `CONCIERGE_BASE_URL`.

## Quickstart

```ts
import { Concierge } from "@conciergetickets/sdk";

const client = new Concierge({ apiKey: "conc_...", mcpKey: "...", guildId: "123456789" });

const { tickets, total } = await client.tickets.list({ status: "OPEN", limit: 25 });
for await (const t of client.tickets.iterate({ status: "OPEN" })) console.log(t.number);
const hits = await client.tickets.search("refund");
await client.tickets.update(tickets[0].id!, { priority: "HIGH" });
```

## REST resources

```ts
client.tickets.list({ status, agentId, userId, limit, offset }) -> { tickets, total } / iterate({ ...filters, limit })  // async iterator / search(q, { limit }) / get(id) / update(id, body)
client.agents.list() / get(agentId)
client.customers.list({ q, vip, limit }) / get(discordUserId)
client.tags.list()
client.kb.list() / create({ title, content }) / update(id, body) / delete(id)
client.transcripts.list({ limit }) / get(ticketId)
client.analytics.summary({ days }) / peakHours({ days }) / export({ days, format })
client.csat.summary() -> { average, count, distribution } / responses({ limit, minRating })
```

Model types (`Ticket`, `Agent`, `KBArticle`, ...) are generated from the OpenAPI spec and exported from the package. `tickets.list` pages with `limit`/`offset` and `tickets.iterate` walks every page for you; the other list endpoints take only `limit`. Note: `tickets.list` and `csat.summary` follow the server's actual responses, which differ from the published openapi.json.

## Account token (full account access)

An account token (`cpat_...`, created in the dashboard or via `account.tokens.create`) acts as you on every dashboard route across all servers you manage. It is only used for `account.*` calls; never for the `/ext` REST API.

```ts
const c = new Concierge({ accountToken: process.env.CONCIERGE_ACCOUNT_TOKEN, guildId: "123" });
await c.account.me();
await c.account.guilds();
const { token } = await c.account.tokens.create("ci"); // shown once
await c.account.request("GET", "/guilds/123/panels");   // any /api/v1 dashboard route
await c.account.guild().request("GET", "/panels");      // relative to /guilds/{guildId}
```

## Tools API

Every tool in the catalog is a typed camelCase method:

```ts
await client.tools.addTag({ ticketId, tag: "vip" });
await client.tools.call("add_tag", { ticketId, tag: "vip" }); // generic
const catalog = await client.tools.list();
```

Text results are JSON-parsed when possible. A tool that returns `isError` throws `ToolError`. MCP sessions are created lazily and re-created once if they expire.

## Webhooks

```ts
import { Webhooks } from "@conciergetickets/sdk";

// rawBody must be the exact bytes received, not re-serialized JSON
const event = Webhooks.constructEvent(rawBody, req.headers["x-concierge-signature"], secret, { toleranceSec: 300 });
if (event.event === "ticket_created") { /* ... */ }

Webhooks.verify(rawBody, signature, secret); // boolean
```

The signature carries no timestamp, so `body.timestamp` is checked against `toleranceSec` (default 300, `0` disables) to limit replays.

## Errors

All errors extend `ConciergeError`. HTTP errors are `APIError` (`status`, `code`, `body`) with subclasses `AuthenticationError` (401), `PermissionError` (403), `NotFoundError` (404), `RateLimitError` (429, `retryAfter` seconds). Also `ToolError` and `WebhookVerificationError`.

## Retries and config

```ts
new Concierge({ baseUrl: "https://api.conciergetickets.net", timeoutMs: 30000, maxRetries: 2, fetch: customFetch });
```

429, 5xx and network errors are retried with exponential backoff, honouring `Retry-After`.

## Examples

See [`examples/`](examples): `rest.ts`, `tools.ts`, `webhook-server.ts`.

## Development

```sh
npm install
npm run generate   # regenerate src/generated from spec/ (Node 22.6+)
npm test           # build + node:test with mocked fetch
```

## License

MIT

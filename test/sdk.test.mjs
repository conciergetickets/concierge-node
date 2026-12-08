import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Concierge, Webhooks, NotFoundError, RateLimitError, AuthenticationError, ToolError, WebhookVerificationError } from "../dist/index.js";

const json = (body, init = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...init.headers }, ...init });

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : undefined });
    return handler(calls.at(-1), calls.length);
  };
  return { fn, calls };
}
const client = (fetch, extra = {}) => new Concierge({ apiKey: "conc_test", mcpKey: "mcp_test", guildId: "123", baseUrl: "http://x.test", fetch, maxRetries: 2, ...extra });

test("tickets.list sends auth, UA and query", async () => {
  const m = mockFetch(() => json({ tickets: [{ id: "t1" }], total: 1 }));
  const r = await client(m.fn).tickets.list({ status: "OPEN", limit: 5, offset: 10 });
  assert.deepEqual(r, { tickets: [{ id: "t1" }], total: 1 });
  assert.equal(m.calls[0].url, "http://x.test/api/v1/ext/123/tickets?status=OPEN&limit=5&offset=10");
  assert.equal(m.calls[0].init.headers.Authorization, "Bearer conc_test");
  assert.match(m.calls[0].init.headers["User-Agent"], /^concierge-node\/0\.2\.0$/);
});

test("tickets.iterate pages by offset until total", async () => {
  const all = [1, 2, 3, 4, 5].map((n) => ({ id: `t${n}` }));
  const m = mockFetch(({ url }) => {
    const u = new URL(url), off = Number(u.searchParams.get("offset")), lim = Number(u.searchParams.get("limit"));
    return json({ tickets: all.slice(off, off + lim), total: all.length });
  });
  const ids = [];
  for await (const t of client(m.fn).tickets.iterate({ status: "OPEN", limit: 2 })) ids.push(t.id);
  assert.deepEqual(ids, ["t1", "t2", "t3", "t4", "t5"]);
  assert.deepEqual(m.calls.map((c) => new URL(c.url).searchParams.get("offset")), ["0", "2", "4"]);
});

test("tickets.update PATCHes JSON body; kb.delete uses DELETE", async () => {
  const m = mockFetch(() => new Response(null, { status: 204 }));
  const c = client(m.fn);
  await c.tickets.update("t1", { priority: "HIGH" });
  await c.kb.delete("a/b");
  assert.equal(m.calls[0].init.method, "PATCH");
  assert.deepEqual(m.calls[0].body, { priority: "HIGH" });
  assert.equal(m.calls[1].url, "http://x.test/api/v1/ext/123/kb/a%2Fb");
  assert.equal(m.calls[1].init.method, "DELETE");
});

test("typed errors", async () => {
  await assert.rejects(client(mockFetch(() => json({ error: "nope", code: "NF" }, { status: 404 })).fn).tickets.get("x"), (e) => e instanceof NotFoundError && e.code === "NF" && e.message === "nope");
  await assert.rejects(client(mockFetch(() => json({ error: "bad key" }, { status: 401 })).fn).agents.list(), AuthenticationError);
});

test("retries 429 honouring Retry-After, then succeeds", async () => {
  const m = mockFetch((_, n) => (n === 1 ? json({ error: "slow" }, { status: 429, headers: { "retry-after": "0" } }) : json({ ok: 1 })));
  assert.deepEqual(await client(m.fn).csat.summary(), { ok: 1 });
  assert.equal(m.calls.length, 2);
});

test("gives up after maxRetries with RateLimitError", async () => {
  const m = mockFetch(() => json({ error: "slow" }, { status: 429, headers: { "retry-after": "0" } }));
  await assert.rejects(client(m.fn, { maxRetries: 1 }).tags.list(), (e) => e instanceof RateLimitError && e.retryAfter === 0);
  assert.equal(m.calls.length, 2);
});

test("env var fallbacks", () => {
  process.env.CONCIERGE_GUILD_ID = "g-env";
  process.env.CONCIERGE_API_KEY = "k-env";
  const c = new Concierge();
  assert.equal(c.guildId, "g-env");
  assert.equal(c.apiKey, "k-env");
  delete process.env.CONCIERGE_GUILD_ID;
  delete process.env.CONCIERGE_API_KEY;
  assert.throws(() => new Concierge());
});

function mcpServer({ expireOnce = false } = {}) {
  let expired = !expireOnce;
  return mockFetch(({ body, init }) => {
    if (body.method === "initialize") return json({ jsonrpc: "2.0", id: body.id, result: {} }, { headers: { "mcp-session-id": "S1" } });
    if (!body.id) return new Response(null, { status: 202 });
    if (!expired) { expired = true; return json({ error: "Session not found" }, { status: 404 }); }
    assert.equal(init.headers["mcp-session-id"], "S1");
    if (body.method === "tools/list") return json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "add_tag", inputSchema: {} }] } });
    if (body.params.name === "fail") return json({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: "boom" }] } });
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify({ echo: body.params }) }] } })}\n\n`;
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  });
}

test("tools: initialize handshake, SSE parsing, generated camelCase method", async () => {
  const m = mcpServer();
  const c = client(m.fn);
  const r = await c.tools.addTag({ ticketId: "00000000-0000-0000-0000-000000000000", tag: "vip" });
  assert.deepEqual(r, { echo: { name: "add_tag", arguments: { ticketId: "00000000-0000-0000-0000-000000000000", tag: "vip" } } });
  assert.deepEqual(m.calls.map((c) => c.body.method), ["initialize", "notifications/initialized", "tools/call"]);
  assert.equal(m.calls[0].url, "http://x.test/api/v1/guilds/123/mcp");
  assert.equal(m.calls[0].init.headers.Authorization, "Bearer mcp_test");
  assert.deepEqual((await c.tools.list()).map((t) => t.name), ["add_tag"]);
  assert.equal(m.calls.filter((c) => c.body.method === "initialize").length, 1);
});

test("tools: isError throws ToolError; expired session re-initializes once", async () => {
  await assert.rejects(client(mcpServer().fn).tools.call("fail", {}), (e) => e instanceof ToolError && e.message === "boom");
  const m = mcpServer({ expireOnce: true });
  await client(m.fn).tools.call("x", {});
  assert.equal(m.calls.filter((c) => c.body.method === "initialize").length, 2);
});

test("all 208 tools are generated", () => {
  const c = client(async () => json({}));
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(Object.getPrototypeOf(c.tools))).filter((n) => n !== "constructor");
  assert.equal(methods.length, 208);
});

test("webhooks: verify, tolerance, tamper", () => {
  const secret = "whsec";
  const now = Date.parse("2026-01-01T00:00:00Z");
  const body = JSON.stringify({ event: "ticket_created", timestamp: "2026-01-01T00:01:00Z", data: { id: "t" } });
  const sig = Webhooks.sign(body, secret);
  assert.equal(Webhooks.verify(body, sig, secret, { now }), true);
  assert.equal(Webhooks.verify(Buffer.from(body), sig.toUpperCase(), secret, { now }), true);
  assert.equal(Webhooks.verify(body + " ", sig, secret, { now }), false);
  assert.equal(Webhooks.verify(body, sig, "other", { now }), false);
  assert.equal(Webhooks.verify(body, "zz", secret, { now }), false);
  assert.equal(Webhooks.verify(body, sig, secret, { now: now + 3600_000 }), false);
  assert.equal(Webhooks.verify(body, sig, secret, { now: now + 3600_000, toleranceSec: 0 }), true);
  const ev = Webhooks.constructEvent(body, sig, secret, { now });
  assert.equal(ev.event, "ticket_created");
  assert.throws(() => Webhooks.constructEvent(body, undefined, secret), WebhookVerificationError);
});

test("CJS build loads", () => {
  const { Concierge: C } = createRequire(import.meta.url)("../dist/index.cjs");
  assert.equal(typeof C, "function");
});

test("account: cpat_ auth on dashboard routes, tokens, raw + guild request", async () => {
  const m = mockFetch(({ url }) => (url.endsWith("/tokens/k1") ? new Response(null, { status: 204 }) : json({ ok: 1 })));
  const c = new Concierge({ accountToken: "cpat_x", baseUrl: "http://x.test", fetch: m.fn });
  await c.account.me();
  await c.account.tokens.create("ci");
  await c.account.tokens.revoke("k1");
  await c.account.request("GET", "/guilds/9/panels", undefined, { a: 1 });
  await c.account.guild("9").request("PATCH", "/panels/p1", { x: 1 });
  assert.deepEqual(m.calls.map((x) => `${x.init.method} ${x.url}`), [
    "GET http://x.test/api/v1/auth/me", "POST http://x.test/api/v1/auth/tokens", "DELETE http://x.test/api/v1/auth/tokens/k1",
    "GET http://x.test/api/v1/guilds/9/panels?a=1", "PATCH http://x.test/api/v1/guilds/9/panels/p1"]);
  assert.equal(m.calls[0].init.headers.Authorization, "Bearer cpat_x");
  assert.deepEqual(m.calls[1].body, { name: "ci" });
  assert.throws(() => c.account.guild(), /guildId/);
  await assert.rejects(client(m.fn).account.me(), /accountToken is required/);
});

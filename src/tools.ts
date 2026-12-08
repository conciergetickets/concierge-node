import { ConciergeError, ToolError } from "./errors.js";
import { GeneratedTools, type ToolArgsMap, type ToolName } from "./generated/tools.js";
import { type HttpOptions, VERSION, parseBody, request } from "./http.js";
import { APIError } from "./errors.js";

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** MCP (JSON-RPC over Streamable HTTP) client for the Concierge Tools API. */
export class Tools extends GeneratedTools {
  private sessionId?: string;
  private initializing?: Promise<void>;
  private nextId = 1;

  constructor(
    private readonly http: () => HttpOptions,
    private readonly mcpKey: () => string,
    private readonly guildId: () => string,
  ) {
    super((name, args) => this.call(name, args));
  }

  /** Call any tool by name. Text results are JSON-parsed when possible. */
  async call<N extends ToolName>(name: N, args?: ToolArgsMap[N]): Promise<unknown>;
  async call(name: string, args?: Record<string, unknown>): Promise<unknown>;
  async call(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const result = (await this.rpc("tools/call", { name, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    const texts = (result?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
    const text = texts.join("\n");
    if (result?.isError) throw new ToolError(text || `Tool ${name} failed`, name, result);
    if (texts.length === 0) return result;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /** List all tools available to this MCP key. */
  async list(): Promise<ToolInfo[]> {
    const r = (await this.rpc("tools/list", {})) as { tools: ToolInfo[] };
    return r.tools;
  }

  private async rpc(method: string, params: unknown, retried = false): Promise<unknown> {
    await this.ensureSession();
    try {
      return await this.send(method, params);
    } catch (e) {
      // Session expired server-side: re-initialize once and retry.
      if (!retried && e instanceof APIError && (e.status === 404 || e.status === 400) && /session/i.test(e.message)) {
        this.sessionId = undefined;
        return this.rpc(method, params, true);
      }
      throw e;
    }
  }

  private ensureSession(): Promise<void> {
    if (this.sessionId) return Promise.resolve();
    this.initializing ??= (async () => {
      await this.send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "concierge-node", version: VERSION },
      });
      await this.send("notifications/initialized", undefined, true);
    })().finally(() => (this.initializing = undefined));
    return this.initializing;
  }

  private async send(method: string, params: unknown, notification = false): Promise<unknown> {
    const key = this.mcpKey();
    if (!key) throw new ConciergeError("mcpKey is required for tools (or set CONCIERGE_MCP_KEY)");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${key}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    const msg = notification ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", id: this.nextId++, method, params };
    const res = await request(this.http(), `/api/v1/guilds/${encodeURIComponent(this.guildId())}/mcp`, { method: "POST", headers, body: msg });
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    if (notification) {
      await res.body?.cancel();
      return undefined;
    }
    const payload = (res.headers.get("content-type") ?? "").includes("text/event-stream")
      ? parseSse(await res.text())
      : await parseBody(res);
    const p = payload as { result?: unknown; error?: { code: number; message: string } };
    if (p?.error) throw new APIError(p.error.message, res.status, String(p.error.code), p);
    return p?.result;
  }
}

/** Returns the last JSON-RPC message in an SSE body. */
export function parseSse(text: string): unknown {
  let last: unknown;
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try {
      last = JSON.parse(line.slice(5).trim());
    } catch {
      /* ignore non-JSON data lines */
    }
  }
  return last;
}

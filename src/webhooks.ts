import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookVerificationError } from "./errors.js";

interface Base<E extends string, D = Record<string, unknown>> {
  event: E;
  timestamp: string;
  data: D;
}
export type TicketCreatedEvent = Base<"ticket_created">;
export type TicketClosedEvent = Base<"ticket_closed">;
export type TicketAssignedEvent = Base<"ticket_assigned">;
export type TicketEscalatedEvent = Base<"ticket_escalated">;
export type TicketMessageEvent = Base<"ticket_message">;
export type CsatReceivedEvent = Base<"csat_received">;
export type AgentStatusChangedEvent = Base<"agent_status_changed">;
export type TestEvent = Base<"test">;
export type WebhookEvent =
  | TicketCreatedEvent
  | TicketClosedEvent
  | TicketAssignedEvent
  | TicketEscalatedEvent
  | TicketMessageEvent
  | CsatReceivedEvent
  | AgentStatusChangedEvent
  | TestEvent;
export type WebhookEventName = WebhookEvent["event"];

export interface VerifyOptions {
  /** Max age of body.timestamp in seconds (default 300). Set 0 to disable. */
  toleranceSec?: number;
  /** Override "now" (ms), for tests. */
  now?: number;
}

const toBuf = (b: string | Uint8Array) => (typeof b === "string" ? Buffer.from(b, "utf8") : Buffer.from(b));

export const Webhooks = {
  /** Hex HMAC-SHA256 of the raw body. */
  sign(rawBody: string | Uint8Array, secret: string): string {
    return createHmac("sha256", secret).update(toBuf(rawBody)).digest("hex");
  },

  /** True if the signature matches the RAW body and body.timestamp is within tolerance. */
  verify(rawBody: string | Uint8Array, signature: string | null | undefined, secret: string, opts: VerifyOptions = {}): boolean {
    try {
      Webhooks.constructEvent(rawBody, signature, secret, opts);
      return true;
    } catch {
      return false;
    }
  },

  /** Verify and parse. Throws WebhookVerificationError on any failure. */
  constructEvent(rawBody: string | Uint8Array, signature: string | null | undefined, secret: string, opts: VerifyOptions = {}): WebhookEvent {
    if (!secret) throw new WebhookVerificationError("Webhook secret is required");
    if (!signature) throw new WebhookVerificationError("Missing X-Concierge-Signature header");
    const expected = Buffer.from(Webhooks.sign(rawBody, secret), "hex");
    const given = Buffer.from(signature.trim().toLowerCase(), "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookVerificationError("Signature mismatch");
    let event: WebhookEvent;
    try {
      event = JSON.parse(toBuf(rawBody).toString("utf8"));
    } catch {
      throw new WebhookVerificationError("Body is not valid JSON");
    }
    const tol = opts.toleranceSec ?? 300;
    if (tol > 0) {
      const ts = Date.parse(event?.timestamp);
      if (Number.isNaN(ts)) throw new WebhookVerificationError("Missing or invalid timestamp");
      if (Math.abs((opts.now ?? Date.now()) - ts) > tol * 1000) throw new WebhookVerificationError("Timestamp outside tolerance");
    }
    return event;
  },
};

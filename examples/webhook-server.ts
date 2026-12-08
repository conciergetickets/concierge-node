// Run: CONCIERGE_WEBHOOK_SECRET=... npx tsx examples/webhook-server.ts
import { createServer } from "node:http";
import { Webhooks } from "../src/index.js";

const secret = process.env.CONCIERGE_WEBHOOK_SECRET ?? "";
createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    const event = Webhooks.constructEvent(Buffer.concat(chunks), req.headers["x-concierge-signature"] as string, secret);
    if (event.event === "ticket_created") console.log("new ticket", event.data);
    res.writeHead(200).end("ok");
  } catch (e) {
    res.writeHead(400).end((e as Error).message);
  }
}).listen(3000, () => console.log("listening on :3000"));

// Run: CONCIERGE_API_KEY=conc_... CONCIERGE_GUILD_ID=... npx tsx examples/rest.ts
import { Concierge, NotFoundError } from "../src/index.js";

const client = new Concierge();
const { tickets, total } = await client.tickets.list({ status: "OPEN", limit: 10 });
console.log(`${tickets.length} of ${total} open tickets`);
for await (const t of client.tickets.iterate({ status: "OPEN", limit: 100 })) console.log(`#${t.number} ${t.username}`);

const article = await client.kb.create({ title: "Refunds", content: "We refund within 14 days." });
console.log("created KB article", article.id);

try {
  await client.tickets.get("does-not-exist");
} catch (e) {
  if (e instanceof NotFoundError) console.log("not found, as expected");
  else throw e;
}
console.log(await client.csat.summary());

// Run: CONCIERGE_MCP_KEY=... CONCIERGE_GUILD_ID=... npx tsx examples/tools.ts
import { Concierge } from "../src/index.js";

const client = new Concierge();
const tools = await client.tools.list();
console.log(`${tools.length} tools available`);
// Typed generated method:
console.log(await client.tools.listTickets({ limit: 5 }));
// Generic call:
console.log(await client.tools.call("list_tickets", { limit: 5 }));

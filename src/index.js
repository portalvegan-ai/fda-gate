import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";

// CHANGE THIS to your own wallet's public address (starts with 0x)
const PAY_TO = "0x674fDC287d2ea1a29ea248cf5e38e4550f38ee05";
const FEED = "https://raw.githubusercontent.com/portalvegan-ai/fda-changes/main/feed.json";
const NETWORK = "eip155:84532"; // Base Sepolia: TEST money only

const facilitator = new HTTPFacilitatorClient({ url: "https://x402.org/facilitator" });
const server = new x402ResourceServer(facilitator).register(NETWORK, new ExactEvmScheme());

const app = new Hono();

const BASE = FEED.replace("feed.json", "");

async function file(c, path, type = "application/json") {
  const r = await fetch(BASE + path);
  // errors (400 and up) are not charged
  if (!r.ok) return c.json({ error: "Not found" }, r.status === 404 ? 404 : 502);
  return new Response(r.body, { headers: { "content-type": type } });
}

app.get("/", (c) => file(c, "preview.html", "text/html; charset=utf-8"));

const paid = (price, description) => ({
  accepts: { scheme: "exact", price, network: NETWORK, payTo: PAY_TO },
  description,
  mimeType: "application/json",
});

// Set up payment on the first request: Cloudflare blocks network calls at startup
let gate;
app.use((c, next) => {
  gate ??= paymentMiddleware({
    "GET /changes": paid("$0.02", "Full FDA shortage and recall feed"),
    "GET /updates": paid("$0.01", "Recent changes only"),
    "GET /drug/*": paid("$0.005", "Shortages and recalls for one drug"),
  }, server);
  return gate(c, next);
});

app.get("/changes", (c) => file(c, "feed.json"));

app.get("/updates", (c) => file(c, "updates.json"));

app.get("/drug/:name", (c) => {
  const slug = c.req.param("name").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  return file(c, `drugs/${slug}.json`);
});

export default app;

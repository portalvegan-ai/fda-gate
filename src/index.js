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

app.get("/", (c) => c.text("FDA shortage and recall changes. Paid data at /changes (test mode)."));

// Set up payment on the first request: Cloudflare blocks network calls at startup
let gate;
app.use((c, next) => {
  gate ??= paymentMiddleware({
    "GET /changes": {
      accepts: { scheme: "exact", price: "$0.01", network: NETWORK, payTo: PAY_TO },
      description: "Recent FDA drug shortage and recall changes",
      mimeType: "application/json",
    },
  }, server);
  return gate(c, next);
});

app.get("/changes", async (c) => {
  const r = await fetch(FEED);
  if (!r.ok) return c.json({ error: "Feed unavailable" }, 502);
  return c.json(await r.json());
});

export default app;import { Hono } from "hono";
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

app.get("/", (c) => c.text("FDA shortage and recall changes. Paid data at /changes (test mode)."));

app.use(paymentMiddleware({
  "GET /changes": {
    accepts: { scheme: "exact", price: "$0.01", network: NETWORK, payTo: PAY_TO },
    description: "Recent FDA drug shortage and recall changes",
    mimeType: "application/json",
  },
}, server));

app.get("/changes", async (c) => {
  const r = await fetch(FEED);
  if (!r.ok) return c.json({ error: "Feed unavailable" }, 502);
  return c.json(await r.json());
});

export default app;

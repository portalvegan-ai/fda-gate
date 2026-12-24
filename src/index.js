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

// ---- Tool 1: fix Hebrew/Arabic text mixed with English ----
const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const LTR_RUN = /[A-Za-z0-9](?:[A-Za-z0-9 .,:\/@_+%#&'-]*[A-Za-z0-9%])?/g;
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };

function fixLine(line, mode) {
  if (!RTL.test(line)) return line;
  if (mode === "visual") {
    // text stored backwards (common in PDF extraction): restore reading order
    const marks = new Intl.Segmenter();
    const flip = [...marks.segment(line.normalize("NFKC"))]
      .map((g) => MIRROR[g.segment] || g.segment).reverse().join("");
    return flip.replace(LTR_RUN, (run) => [...run].reverse().join(""));
  }
  // text in the right order but displaying wrongly: add invisible direction marks
  const clean = line.replace(/[\u200E\u200F\u2066-\u2069]/g, "");
  return "\u2067" + clean.replace(LTR_RUN, "\u2066$&\u2069") + "\u2069";
}

export const fixText = (text, mode) => text.split("\n").map((l) => fixLine(l, mode)).join("\n");

// ---- Tool 3: is there an ongoing FDA recall that mentions this? ----
async function recallCheck(c) {
  const q = (c.req.query("q") || "").replace(/[^A-Za-z0-9 -]/g, " ").trim();
  const type = c.req.query("type") || "food";
  if (q.length < 3 || q.length > 80 || !["food", "drug"].includes(type))
    return c.json({ error: "Use ?q=product name (3-80 characters)&type=food or drug" }, 400);
  const params = new URLSearchParams({
    search: `product_description:"${q}" AND status:"Ongoing"`,
    sort: "recall_initiation_date:desc",
    limit: "5",
  });
  const r = await fetch(`https://api.fda.gov/${type}/enforcement.json?${params}`);
  if (!r.ok && r.status !== 404) return c.json({ error: "FDA unavailable" }, 502); // not charged
  const data = r.status === 404 ? { results: [] } : await r.json();
  const total = data.meta?.results?.total ?? 0;
  return c.json({
    query: q, type, match_found: total > 0, total_matches: total,
    matches: data.results.map((x) => ({
      product: x.product_description, firm: x.recalling_firm,
      reason: x.reason_for_recall, classification: x.classification,
      started: x.recall_initiation_date, lots: x.code_info,
      recall_number: x.recall_number,
    })),
    source: "openFDA enforcement reports",
    note: "Text match only. No match does not mean a product is safe.",
    checked: new Date().toISOString(),
  });
}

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
    "GET /fix-text": paid("$0.005", "Fix mixed Hebrew/Arabic and English text direction"),
    "GET /recall-check": paid("$0.01", "Check for ongoing FDA food or drug recalls"),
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

app.get("/fix-text", (c) => {
  const text = c.req.query("text") || "";
  const mode = c.req.query("mode") || "isolate";
  if (!text || text.length > 2000 || !["isolate", "visual"].includes(mode))
    return c.json({ error: "Use ?text=... (up to 2000 characters)&mode=isolate or visual" }, 400);
  return c.json({ mode, fixed: fixText(text, mode) });
});

app.get("/recall-check", recallCheck);

export default app;

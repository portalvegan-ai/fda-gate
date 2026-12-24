import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { createFacilitatorConfig } from "@coinbase/x402";

// Your seller wallet's PUBLIC address. Real money goes here: check every character.
const PAY_TO = "0x674fDC287d2ea1a29ea248cf5e38e4550f38ee05";
const NETWORK = "eip155:8453"; // Base mainnet: REAL USDC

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

const app = new Hono();

app.get("/", (c) => c.text(
  "Paid tools (real USDC on Base):\n" +
  "/fix-text?text=...&mode=isolate|visual  $0.005\n" +
  "/recall-check?q=...&type=food|drug  $0.01\n" +
  "Recall data: openFDA. No match does not mean safe. Not medical advice."));

// TEMPORARY diagnostic: asks Coinbase what it supports and shows any error
app.get("/debug", async (c) => {
  const keys = { names: Object.keys(c.env), hasKeyId: Boolean(c.env.CDP_API_KEY_ID), hasSecret: Boolean(c.env.CDP_API_KEY_SECRET) };
  try {
    const client = new HTTPFacilitatorClient(
      createFacilitatorConfig(c.env.CDP_API_KEY_ID, c.env.CDP_API_KEY_SECRET));
    const result = await client.getSupported();
    return c.json({ ...keys, ok: true, baseSupported: result.kinds.some((k) => k.network === NETWORK) });
  } catch (err) {
    return c.json({ ...keys, ok: false, error: String(err.message).slice(0, 300),
      cause: String(err.cause?.message || "none").slice(0, 300) });
  }
});

// Set up on the first request. The two keys are Cloudflare secrets, never written here.
let gate;
app.use((c, next) => {
  if (!gate) {
    const facilitator = new HTTPFacilitatorClient(
      createFacilitatorConfig(c.env.CDP_API_KEY_ID, c.env.CDP_API_KEY_SECRET));
    const server = new x402ResourceServer(facilitator).register(NETWORK, new ExactEvmScheme());
    const paid = (price, description) => ({
      accepts: { scheme: "exact", price, network: NETWORK, payTo: PAY_TO },
      description,
      mimeType: "application/json",
    });
    gate = paymentMiddleware({
      "GET /fix-text": paid("$0.005", "Fix mixed Hebrew/Arabic and English text direction"),
      "GET /recall-check": paid("$0.01", "Check for ongoing FDA food or drug recalls"),
    }, server);
  }
  return gate(c, next);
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

import { Hono } from "hono";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { createFacilitatorConfig } from "@coinbase/x402";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { DATA_TOOL_ROUTES, dataToolsApp } from "./data-tools.js";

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
  "POST /json-check, /json-repair, /json-validate  $0.001-$0.005\n" +
  "POST /csv-clean  $0.01\n" +
  "Recall data: openFDA. No match does not mean safe. Not medical advice."));

// Catalog descriptions: what each tool takes and returns
const describe = (input, properties, required, example) => declareDiscoveryExtension({
  input, inputSchema: { properties, required }, output: { example },
});

const paid = (price, description, extensions) => ({
  accepts: { scheme: "exact", price, network: NETWORK, payTo: PAY_TO },
  description, mimeType: "application/json", extensions,
});

const ROUTES = {
  ...DATA_TOOL_ROUTES,
  "GET /fix-text": paid("$0.005", "Fix the display direction of Hebrew or Arabic text mixed with English",
    describe({ text: "שלום iPhone 15", mode: "isolate" },
      { text: { type: "string", description: "Text to fix, up to 2000 characters" },
        mode: { type: "string", enum: ["isolate", "visual"], description: "visual repairs backwards text" } },
      ["text"], { mode: "visual", fixed: "שלום עולם" })),
  "GET /recall-check": paid("$0.01", "Search ongoing FDA food or drug recalls by product name",
    describe({ q: "peanut", type: "food" },
      { q: { type: "string", description: "Product name, 3 to 80 characters" },
        type: { type: "string", enum: ["food", "drug"] } },
      ["q"], { query: "peanut", match_found: true, total_matches: 1, matches: [] })),
};

// Connect to Coinbase on the first paid request. Keep the gate only once it works,
// and never share a half-finished connection between requests.
let gate;
async function connect(env) {
  for (let attempt = 1; ; attempt++) {
    try {
      const server = new x402ResourceServer(new HTTPFacilitatorClient(
        createFacilitatorConfig(env.CDP_API_KEY_ID, env.CDP_API_KEY_SECRET)))
        .register(NETWORK, new ExactEvmScheme())
        .registerExtension(bazaarResourceServerExtension);
      await server.initialize();
      return paymentMiddleware(ROUTES, server, undefined, undefined, false);
    } catch (err) {
      console.log("Coinbase setup failed, attempt", attempt, String(err.message));
      if (attempt === 3) throw err;
      await new Promise((done) => setTimeout(done, 500 * attempt));
    }
  }
}

app.use(async (c, next) => {
  if (!["/fix-text", "/recall-check", "/json-check", "/json-repair", "/json-validate", "/csv-clean"].includes(c.req.path)) return next();
  try {
    gate ??= await connect(c.env);
  } catch {
    return c.json({ error: "Payment service unavailable, try again" }, 503);
  }
  return gate(c, next);
});

app.route("/", dataToolsApp);

app.get("/fix-text", (c) => {
  const text = c.req.query("text") || "";
  const mode = c.req.query("mode") || "isolate";
  if (!text || text.length > 2000 || !["isolate", "visual"].includes(mode))
    return c.json({ error: "Use ?text=... (up to 2000 characters)&mode=isolate or visual" }, 400);
  return c.json({ mode, fixed: fixText(text, mode) });
});

app.get("/recall-check", recallCheck);

// Free description file that directories and agents read
const operation = (summary, amount, parameters) => ({
  get: {
    summary, description: summary, parameters,
    "x-payment-info": {
      price: { mode: "fixed", currency: "USD", amount },
      protocols: [{ x402: {} }],
    },
    responses: {
      200: { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
      402: { description: "Payment Required" },
    },
  },
});
const query = (name, required, schema, example, description) =>
  ({ name, in: "query", required, schema, example, description });

app.get("/openapi.json", (c) => c.json({
  openapi: "3.1.0",
  info: {
    title: "Agent Microtools",
    version: "1.1.0",
    description: "Pay-per-call APIs for FDA recall search, RTL text fixes, JSON utilities, and CSV cleanup.",
    "x-guidance": "Use /recall-check for ongoing FDA recalls; /fix-text for RTL text; /json-check, /json-repair, and /json-validate for JSON; /csv-clean for CSV cleanup.",
  },
  paths: {
    "/recall-check": operation("Search ongoing FDA food or drug recalls", "0.010000", [
      query("q", true, { type: "string", minLength: 3, maxLength: 80 }, "peanut", "Product name"),
      query("type", false, { type: "string", enum: ["food", "drug"] }, "food", "Default food"),
    ]),
    "/fix-text": operation("Fix mixed Hebrew/Arabic and English text direction", "0.005000", [
      query("text", true, { type: "string", maxLength: 2000 }, "שלום iPhone 15", "Text to fix"),
      query("mode", false, { type: "string", enum: ["isolate", "visual"] }, "isolate",
        "isolate adds direction marks; visual repairs backwards text"),
    ]),
    "/json-check": {
      post: {
        summary: "Check JSON syntax",
        description: "Check whether the supplied JSON string parses successfully.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["json"], properties: { json: { type: "string", maxLength: 100000 } } }, example: { json: "{\\"ok\\":true}" } } } },
        "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: "0.001000" }, protocols: [{ x402: {} }] },
        responses: { 200: { description: "Validity result", content: { "application/json": { schema: { type: "object" } } } }, 402: { description: "Payment Required" } },
      },
    },
    "/json-repair": {
      post: {
        summary: "Repair safe JSON formatting errors",
        description: "Removes Markdown code fences and trailing commas. Does not guess missing keys, values, or quotes.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["json"], properties: { json: { type: "string", maxLength: 100000 } } }, example: { json: "{\\"items\\":[1,2,]}" } } } },
        "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: "0.005000" }, protocols: [{ x402: {} }] },
        responses: { 200: { description: "Repaired JSON", content: { "application/json": { schema: { type: "object" } } }, 422: { description: "Unsupported syntax error" }, 402: { description: "Payment Required" } },
      },
    },
    "/json-validate": {
      post: {
        summary: "Validate JSON against a JSON Schema subset",
        description: "Supports type, required, properties, additionalProperties, enum, string length, numeric bounds, and array item constraints.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["json", "schema"], properties: { json: { type: "string", maxLength: 100000 }, schema: { type: "object" } } }, example: { json: "{\\"name\\":\\"Ada\\"}", schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } } } },
        "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: "0.002000" }, protocols: [{ x402: {} }] },
        responses: { 200: { description: "Validation result", content: { "application/json": { schema: { type: "object" } } }, 402: { description: "Payment Required" } },
      },
    },
    "/csv-clean": {
      post: {
        summary: "Clean CSV data",
        description: "Trims cell whitespace, optionally normalizes headers and removes duplicate rows. Requires consistent column counts.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["csv"], properties: { csv: { type: "string", maxLength: 100000 }, removeDuplicates: { type: "boolean", default: true }, normalizeHeaders: { type: "boolean", default: true } } }, example: { csv: "Name, Email\\n Ada , ada@example.com\\nAda,ada@example.com" } } } },
        "x-payment-info": { price: { mode: "fixed", currency: "USD", amount: "0.010000" }, protocols: [{ x402: {} }] },
        responses: { 200: { description: "Cleaned CSV and change counts", content: { "application/json": { schema: { type: "object" } } }, 402: { description: "Payment Required" } },
      },
    },
  },
}));

export default app;

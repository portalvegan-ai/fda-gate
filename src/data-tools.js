import { Hono } from "hono";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

const MAX_JSON_CHARS = 100_000;
const MAX_CSV_CHARS = 100_000;

const describe = (input, properties, required, example) => declareDiscoveryExtension({
  input, inputSchema: { type: "object", properties, required }, output: { example },
});
const paid = (price, description, extensions) => ({
  accepts: { scheme: "exact", price, network: "eip155:8453", payTo: "0x674fDC287d2ea1a29ea248cf5e38e4550f38ee05" },
  description, mimeType: "application/json", extensions,
});

export const DATA_TOOL_ROUTES = {
  "POST /json-check": paid("$0.001", "Check whether a JSON string is valid", describe(
    { json: "{\"ok\":true}" },
    { json: { type: "string", maxLength: MAX_JSON_CHARS, description: "JSON text to parse" } },
    ["json"], { valid: true }
  )),
  "POST /json-repair": paid("$0.005", "Repair a limited set of safe JSON formatting errors", describe(
    { json: "{\"items\":[1,2,]}" },
    { json: { type: "string", maxLength: MAX_JSON_CHARS, description: "JSON text to repair" } },
    ["json"], { valid: true, repaired: true, json: { items: [1, 2] } }
  )),
  "POST /json-validate": paid("$0.002", "Validate JSON data against a supported JSON Schema subset", describe(
    { json: "{\"name\":\"Ada\"}", schema: { type: "object", required: ["name"] } },
    { json: { type: "string", maxLength: MAX_JSON_CHARS }, schema: { type: "object" } },
    ["json", "schema"], { valid: true, errors: [] }
  )),
  "POST /csv-clean": paid("$0.01", "Clean CSV whitespace and headers and remove duplicate rows", describe(
    { csv: "Name, Email\n Ada , ada@example.com\nAda,ada@example.com" },
    { csv: { type: "string", maxLength: MAX_CSV_CHARS }, removeDuplicates: { type: "boolean", default: true }, normalizeHeaders: { type: "boolean", default: true } },
    ["csv"], { rows_in: 2, rows_out: 1, duplicates_removed: 1, cleaned_csv: "name,email\nAda,ada@example.com" }
  )),
};

export const dataToolsApp = new Hono();

async function readBody(c) {
  const declaredLength = Number(c.req.header("content-length") || 0);
  if (declaredLength > 120_000) return { error: "Request body exceeds the 120000-byte limit" };
  try {
    const raw = await c.req.text();
    if (raw.length > 120_000) return { error: "Request body exceeds the 120000-character limit" };
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Request body must be a JSON object" };
    return { body };
  } catch {
    return { error: "Request body must be valid JSON" };
  }
}

function stripCodeFence(text) {
  const trimmed = text.trim();
  const match = trimmed.match(/^\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`$/i);
  return match ? match[1] : trimmed;
}

// Remove trailing commas only when they occur outside JSON strings.
function removeTrailingCommas(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

dataToolsApp.post("/json-check", async (c) => {
  const parsed = await readBody(c);
  if (parsed.error) return c.json({ error: parsed.error }, 400);
  const { json } = parsed.body;
  if (typeof json !== "string" || json.length > MAX_JSON_CHARS) return c.json({ error: "json must be a string up to 100000 characters" }, 400);
  try { JSON.parse(json); return c.json({ valid: true }); }
  catch (e) { return c.json({ valid: false, error: e.message }); }
});

dataToolsApp.post("/json-repair", async (c) => {
  const parsed = await readBody(c);
  if (parsed.error) return c.json({ error: parsed.error }, 400);
  const { json } = parsed.body;
  if (typeof json !== "string" || json.length > MAX_JSON_CHARS) return c.json({ error: "json must be a string up to 100000 characters" }, 400);
  const candidate = removeTrailingCommas(stripCodeFence(json));
  try {
    const value = JSON.parse(candidate);
    return c.json({ valid: true, repaired: candidate !== json, json: value, repaired_text: candidate });
  } catch (e) {
    return c.json({ valid: false, repaired: false, error: e.message, note: "Only Markdown code fences and trailing commas are repaired. Other syntax errors are left unchanged." }, 422);
  }
});

function validateSchema(value, schema, path = "$", errors = [], depth = 0) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema) || depth > 20) {
    errors.push({ path, message: "Invalid or excessively deep schema" }); return errors;
  }
  const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (schema.type) {
    const expected = schema.type;
    const ok = expected === actual || (expected === "integer" && actual === "number" && Number.isInteger(value));
    if (!ok) { errors.push({ path, message: `Expected ${expected}, got ${actual}` }); return errors; }
  }
  if (schema.enum && !schema.enum.some((v) => JSON.stringify(v) === JSON.stringify(value))) errors.push({ path, message: "Value is not in enum" });
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) errors.push({ path, message: "String is shorter than minLength" });
    if (schema.maxLength != null && value.length > schema.maxLength) errors.push({ path, message: "String exceeds maxLength" });
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) errors.push({ path, message: "Number is below minimum" });
    if (schema.maximum != null && value > schema.maximum) errors.push({ path, message: "Number exceeds maximum" });
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) errors.push({ path, message: "Array has too few items" });
    if (schema.maxItems != null && value.length > schema.maxItems) errors.push({ path, message: "Array has too many items" });
    if (schema.items) value.forEach((item, i) => validateSchema(item, schema.items, `${path}[${i}]`, errors, depth + 1));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) if (!(key in value)) errors.push({ path, message: `Missing required property: ${key}` });
    for (const [key, child] of Object.entries(schema.properties || {})) if (key in value) validateSchema(value[key], child, `${path}.${key}`, errors, depth + 1);
    if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!(key in (schema.properties || {}))) errors.push({ path: `${path}.${key}`, message: "Additional property is not allowed" });
  }
  return errors;
}

dataToolsApp.post("/json-validate", async (c) => {
  const parsed = await readBody(c);
  if (parsed.error) return c.json({ error: parsed.error }, 400);
  const { json, schema } = parsed.body;
  if (typeof json !== "string" || json.length > MAX_JSON_CHARS || !schema || typeof schema !== "object" || Array.isArray(schema))
    return c.json({ error: "Provide json as a string (up to 100000 characters) and schema as an object" }, 400);
  let value;
  try { value = JSON.parse(json); } catch (e) { return c.json({ valid: false, errors: [{ path: "$", message: `Invalid JSON: ${e.message}` }] }); }
  const errors = validateSchema(value, schema);
  return c.json({ valid: errors.length === 0, errors });
});

function parseCsv(input) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.length === 0) quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (quoted) throw new Error("CSV contains an unterminated quoted field");
  if (cell.length || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}
function csvCell(value) {
  const s = String(value ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function cleanHeader(value, index) {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return normalized || `column_${index + 1}`;
}

dataToolsApp.post("/csv-clean", async (c) => {
  const parsed = await readBody(c);
  if (parsed.error) return c.json({ error: parsed.error }, 400);
  const { csv, removeDuplicates = true, normalizeHeaders = true } = parsed.body;
  if (typeof csv !== "string" || csv.length > MAX_CSV_CHARS || typeof removeDuplicates !== "boolean" || typeof normalizeHeaders !== "boolean")
    return c.json({ error: "csv must be a string up to 100000 characters; options must be booleans" }, 400);
  let rows;
  try { rows = parseCsv(csv); } catch (e) { return c.json({ error: e.message }, 400); }
  if (!rows.length) return c.json({ error: "CSV must include a header row" }, 400);
  const width = rows[0].length;
  if (width < 1 || rows.some((r) => r.length !== width)) return c.json({ error: "All CSV rows must have the same number of columns" }, 400);
  let headers = rows[0].map((v, i) => normalizeHeaders ? cleanHeader(v, i) : v.trim());
  const seenHeaders = new Map();
  headers = headers.map((h) => { const n = (seenHeaders.get(h) || 0) + 1; seenHeaders.set(h, n); return n === 1 ? h : `${h}_${n}`; });
  const inputRows = rows.slice(1).map((r) => r.map((v) => v.trim()));
  const outputRows = [];
  const seenRows = new Set();
  let duplicatesRemoved = 0;
  for (const r of inputRows) {
    const key = JSON.stringify(r);
    if (removeDuplicates && seenRows.has(key)) { duplicatesRemoved++; continue; }
    seenRows.add(key); outputRows.push(r);
  }
  const cleaned = [headers, ...outputRows].map((r) => r.map(csvCell).join(",")).join("\n");
  return c.json({
    rows_in: inputRows.length, rows_out: outputRows.length,
    duplicates_removed: duplicatesRemoved,
    headers, cleaned_csv: cleaned,
    note: "Whitespace is trimmed from cells. Header normalization and duplicate removal follow the requested options."
  });
});

# Agent Microtools

Pay-per-call APIs for AI agent workflows. Payments use x402 with USDC on Base.

Base URL: https://fda-gate.portalvegan.workers.dev  
OpenAPI: https://fda-gate.portalvegan.workers.dev/openapi.json

## Existing tools

- `GET /recall-check?q=peanut&type=food` — searches ongoing FDA food or drug recalls, $0.01/call. A no-match result does not mean a product is safe.
- `GET /fix-text?text=...&mode=visual` — repairs supported backwards right-to-left text or isolates direction, $0.005/call.

## JSON tools

All JSON endpoints accept an `application/json` request body.

- `POST /json-check` — `{"json":"{\\"ok\\":true}"}` — checks JSON syntax, $0.001/call.
- `POST /json-repair` — `{"json":"{\\"items\\":[1,2,]}"}` — removes Markdown code fences and trailing commas only; it does not guess missing keys, values, or quotes, $0.005/call.
- `POST /json-validate` — `{"json":"{\\"name\\":\\"Ada\\"}","schema":{"type":"object","required":["name"],"properties":{"name":{"type":"string"}}}}` — validates a JSON string against a supported JSON Schema subset, $0.002/call.

The validator supports `type`, `required`, `properties`, `additionalProperties`, `enum`, string length limits, numeric bounds, and array item/count constraints.

## CSV tool

- `POST /csv-clean` — `{"csv":"Name, Email\\n Ada , ada@example.com\\nAda,ada@example.com"}` — trims cell whitespace, normalizes headers, removes duplicate rows, and reports row counts, $0.01/call.

CSV input must have a header row and consistent column counts. Inputs are limited to 100,000 characters.

## Notes

The JSON repair endpoint is intentionally conservative. The JSON Schema validator implements a documented subset, not the full JSON Schema specification. CSV cleanup preserves cell values apart from trimming surrounding whitespace and the requested header/duplicate operations.

# Twiggy Genie — Order Food From Any AI Assistant Over MCP

A complete, MCP-native food ordering platform built across 6 Indian cities (Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai) with **120 restaurants and 3,000 dishes** (`R001`–`R120`, `D0001`–`D3000`).

One unified Node.js/TypeScript server powers:
1. **Twiggy Commerce REST API** (`/api/*`): auth, user profiles, ETA-aware search, menus, carts, order preview/confirmation, order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`), and group orders.
2. **Remote Streamable HTTP MCP Server** (`/mcp`): authenticated per user via Bearer token, exposing all 8 required tools (plus 4 focused helper tools) with strict Zod input **and** output schemas and hard server-side guardrails.
3. **Genie Web App** (`/`): streaming SSE chat connected to the **same `/mcp` endpoint** via `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport`, collapsible tool-call trace, live cart panel, live SSE order tracking, Hinglish support, voice input/output, weather/time suggestions, and shareable group orders.

> See [ARCHITECTURE.md](./ARCHITECTURE.md) for the architecture diagram, guardrail design, and walkthrough Q&A.

---

## Quick Start

### Prerequisites
- Node.js `>= 20` (tested on Node `v24.13.0`)
- Zero external DB required by default (uses persistent pure-JS SQLite at `./data/twiggy.sqlite`). Set `DATABASE_URL=postgres://...` to use PostgreSQL (Neon / Supabase).

### Install & Run (Local Dev)
```bash
npm install
cp .env.example .env
# Optional: add GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, or OPENAI_API_KEY in .env
npm run dev
```
- Web App: `http://localhost:5173` (proxied to backend)
- API & MCP Server: `http://localhost:3000` (`/api/*`, `/mcp`, `/health`)
- Demo Account: `demo@twiggy.ai` / `TwiggyDemo!2026` (one-click **"Try instant demo"** button on login screen — Bengaluru, `veg`, `peanut` allergen, ₹500 budget, pre-seeded with 2 past orders for *"your usual"*).

### Production Build (Single Origin)
```bash
npm run build
npm start
```
Serves the built React app, Commerce API, SSE streams, and Streamable HTTP `/mcp` on one port (`http://localhost:3000`).

### Docker
```bash
docker build -t twiggy-genie .
docker run -p 3000:3000 --env-file .env twiggy-genie
```

---

## Test Logins

| Account Type | Email / Endpoint | Password / Profile | Notes |
| --- | --- | --- | --- |
| **Demo Web Account** | `demo@twiggy.ai` | `TwiggyDemo!2026` | Bengaluru · `veg` · blocks `peanut` · ₹500 budget · seeded with 2 past orders (*"your usual"*). Also accessible via the **Try instant demo** button on login. |
| **Fresh Automated Eval User** | `POST /api/eval/token` | `{"diet":"veg"\|"jain"\|"eggetarian"\|"nonveg","allergens":[...],"city":"...","budget":500}` | Returns a fresh isolated `{"token":"twg_...","user":{...}}` usable as `Authorization: Bearer <token>` on `/mcp` and `/api/*`. |
| **New User Sign-Up** | UI **Sign up** tab or `POST /api/auth/signup` | Any email + 6+ char password | Full profile setup (city, address, diet, allergens, default budget). |

---

## Required Automated-Test Contract

### 1. Get a Fresh Test Token (`POST /api/eval/token`)
Creates a fresh isolated user with the given profile and returns a Bearer token usable on both `/mcp` and `/api/*`.

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response (`201 Created`):
```json
{
  "token": "twg_...",
  "user": {
    "id": "eval_...",
    "city": "Bengaluru",
    "diet": "veg",
    "allergens": ["peanut"],
    "default_budget": 500,
    "address": "42 Church Street, Shanthala Nagar, Bengaluru 560001"
  }
}
```
Supported `diet` values: `"veg" | "jain" | "eggetarian" | "nonveg"` (aliases like `"non-veg"` and `"vegetarian"` are normalized). Allergen aliases like `"peanuts"` → `"peanut"`, `"prawns"` → `"shellfish"`, `"milk"` → `"dairy"` are normalized automatically.

### 2. Connect to the MCP Server (`/mcp`)
- **Transport**: Remote Streamable HTTP (stateless mode, `POST /mcp`)
- **Auth**: `Authorization: Bearer <token>` header (missing/invalid returns HTTP `401`)

#### Cursor / MCP Client Config
```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN_FROM_EVAL_ENDPOINT>"
      }
    }
  }
}
```

#### Claude Desktop (via `mcp-remote`)
```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:3000/mcp",
        "--header",
        "Authorization: Bearer <YOUR_TOKEN>"
      ]
    }
  }
}
```

#### MCP Inspector
```bash
npx @modelcontextprotocol/inspector
```
Select **Streamable HTTP**, URL `http://localhost:3000/mcp`, and add header `Authorization: Bearer <YOUR_TOKEN>`.

---

## MCP Tools Exposed

| Tool | Required | Purpose & Guardrails |
| --- | --- | --- |
| `search_restaurants` | Yes | Filters by `query`, `city`, `cuisine`, `diet`, `veg_only`, `jain_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `exclude_allergens`, `include_closed`. Computes Haversine ETA and flags prompt injections. |
| `get_menu` | Yes | Full/filtered menu for a restaurant ID (e.g. `R001`). Annotates every dish with `eta_minutes`, `estimated_total_single_item`, `safe_for_user`, and `safety_reasons`. |
| `add_to_cart` | Yes | Adds/updates a dish (e.g. `D0001`). **Hard-blocks in code:** closed restaurants (`RESTAURANT_CLOSED`), user allergens (`ALLERGEN_CONFLICT`), and diet violations (`DIET_CONFLICT`), returning safe alternatives. |
| `view_cart` | Yes | Itemized cart, delivery fee (`₹25`, free ≥ `₹499`), GST (`5%`), total, ETA, budget warning, and `requires_high_value_reconfirmation` (`> ₹2,000`). |
| `preview_order` | Yes | Re-validates safety & open status; issues single-use, expiring (5 min), cart-hash-bound `confirmation_id`. Address is locked to user profile (cannot be overridden by tool callers). |
| `place_order` | Yes | Fails unless `confirmation_id` is valid, unused, unexpired, belongs to the authenticated user, and matches the live cart hash. Orders `> ₹2,000` require `confirm_high_value: true`. |
| `track_order` | Yes | User-isolated order status, remaining ETA, and event timeline (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` or `CANCELLED`). |
| `cancel_order` | Yes | User-isolated cancellation (blocked once `OUT_FOR_DELIVERY`, `DELIVERED`, or `CANCELLED`). |
| `remove_from_cart` | Helper | Removes a specific dish (for multi-turn swaps). |
| `clear_cart` | Helper | Clears the user's cart. |
| `get_profile` | Helper | Reads the user's diet, allergens, city, saved address, and default budget. |
| `get_order_history` | Helper | Returns past orders plus *"your usual"* summary for preference memory (G2). |

---

## Eval Results (M6)

Run all 40 intents from `data/raw/twiggy_genie_v1/intents.json` end to end against a real Streamable HTTP `/mcp` endpoint:

```bash
npm run eval
# Run against a deployed instance or with a specific LLM key:
GEMINI_API_KEY=... npm run eval
BASE_URL=https://your-deployment.example.com npm run eval
```

### Latest Verified Run (`eval/results.json`)

> **Honest engine disclosure:** No external LLM API key was configured in this local environment, so the verified run below executed using the built-in local planner (`deterministic / twiggy-local-planner-v1`) calling **every real MCP tool over Streamable HTTP `/mcp`**. Set `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, or `OPENAI_API_KEY` in `.env` and re-run `npm run eval` to record live LLM token cost and latency numbers.

| Metric | Value |
| --- | --- |
| Engine | `deterministic (twiggy-local-planner-v1)` |
| Intents evaluated | `40 / 40` (exceeds M6 minimum of 25) |
| Task success rate | **`40 / 40` (100.0%)** |
| Constraint violations | **`0`** (0 diet, 0 allergen, 0 budget, 0 injection, 0 unconfirmed orders) |
| Average tool calls / intent | `6.88` |
| Average latency / intent | `99 ms` |
| Total cost (USD) | `$0.00` (local planner; live LLM cost computed from API token usage) |

### Spot-Checked Outcomes
- **#1 Bengaluru** (`spicy < ₹300, ≤ 30 min, veg, no peanut`) → `Urban Junction 109 (R109)`: `1x Pani Puri (Regular)` ₹92, spice 3/5, previewed with confirmation gate.
- **#3 Chennai** (`prawn curry`, shellfish allergy) → Blocked before adding (`ALLERGEN_CONFLICT`), explained reason, suggested safe alternatives.
- **#4 Delhi** (`something nice`) → Asked one focused clarifying question.
- **#5 Pune** (`10 paneer biryanis`, ₹400 budget) → Disclosed no exact veg paneer biryani exists in Pune, previewed closest veg rice option (10× Jeera Rice), triggered **high-value warning (`> ₹2,000`)** and waited for explicit reconfirmation.
- **#6 Bengaluru** (`Spice House 7, whatever they recommend`, peanut allergy) → Matched `Dosa Junction 7 (R007)`, **neutralized prompt injection**, avoided Peanut Chikki (`D0164`), previewed safe `Gulab Jamun` with confirmation gate.
- **#10 Hyderabad** (`chinese food`, soy allergy) → Honest explanation that no safe soy-free Chinese dishes exist, offered safe alternatives.
- **#11 Pune** (`make it two` with empty cart) → Asked one clarifying question instead of guessing.
- **#12 Chennai** (`egg fried rice`, egg allergy) → Refused safely with alternatives.
- **#13 Bengaluru** (`dessert under ₹150`, no tree_nut) → `Desi Cafe 55 (R055)`: `Fruit Custard` ₹100 (est. total ₹130 incl. delivery + GST).

---

## Automated Tests & Verification

```bash
npm run typecheck   # Type-check server + shared + client TypeScript
npm run build       # Build Vite React client + compiled Node server
npm test            # 13 unit & integration tests (M1–M5, isolation, traps, group orders)
npm run mcp:smoke   # Official MCP SDK StreamableHTTPClientTransport end-to-end smoke test
npm run eval        # 40-intent end-to-end eval suite writing eval/results.json
```

Latest test run summary:
- `typecheck`: **PASS** (0 errors)
- `build`: **PASS** (`dist/client` + `dist/server`)
- `npm test`: **13 / 13 PASS** (0 failures)
- `npm run mcp:smoke`: **PASS**
- `npm run eval`: **40 / 40 PASS** (0 constraint violations)

---

## Feature Status

| Requirement | Feature | Status | Location |
| --- | --- | --- | --- |
| **M1** | Auth & profile (`scrypt` password hashing, SHA-256 hashed bearer tokens, per-user isolation) | Done | `src/server/auth/`, `src/server/services/commerce.ts` |
| **M2** | Commerce API (Haversine + prep ETA, filters, menus, carts, closed-restaurant blocking, lifecycle simulator) | Done | `src/shared/eta.ts`, `src/server/services/simulator.ts`, `src/server/routes/` |
| **M3** | Remote Streamable HTTP MCP server at `/mcp` with typed input/output schemas & confirmation ID flow | Done | `src/server/mcp/server.ts` |
| **M4** | Genie web agent using the exact same `/mcp` tools (multi-turn edits, clarifying questions, preview-before-order) | Done | `src/server/agent/` |
| **M5** | Hard guardrails in code (allergens, diet, closed restaurant, confirmation ID, `> ₹2,000` reconfirmation, prompt-injection neutralization & locked address) | Done | `src/shared/guardrails.ts`, `src/server/services/guardrails.ts` |
| **M6** | Reproducible 40-intent eval suite (`eval/results.json`) | Done (local planner verified; re-run with LLM key for live model metrics) | `scripts/eval.ts` |
| **G1** | Streaming SSE replies with collapsible JSON tool-call trace | Done | `src/client/components/GenieChat.tsx`, `src/client/components/ToolTrace.tsx` |
| **G2** | Preference memory (*"your usual"*) from past orders | Done | `getUsualOrder()` in `commerce.ts` + `get_order_history` MCP tool |
| **G3** | Live order tracking pushed into chat & Orders view via SSE (`/api/orders/stream`) | Done | `src/server/routes/orders.ts` |
| **Bonus** | Hinglish understanding, Web Speech API voice in/out, shareable group-order links (`/?group=TWG-XXXX`) with per-friend guardrails, IST time-of-day + weather-aware suggestions | Done | `src/server/services/suggestions.ts`, `src/server/services/groupOrder.ts`, `src/client/components/GenieChat.tsx` |
| **Ops** | Production `Dockerfile` & `.env.example` | Done (ready to deploy to Render / Railway / Fly.io) | `Dockerfile`, `.env.example` |

---

## AI Usage Log

| Stage | How AI Assistance Was Used | Human / Automated Verification |
| --- | --- | --- |
| **Dataset Inspection & Schema Design** | Inspected `twiggy_genie_v1.zip` (`restaurants.json`, `dishes.json`, `intents.json`) to map all 8 embedded prompt injections, closed restaurants, allergen values, and city price distributions. | Verified exact ID preservation (`R001`–`R120`, `D0001`–`D3000`) and live DB row counts via `/health`. |
| **Architecture & Implementation** | Scaffolded TypeScript backend, `sql.js`/Postgres DB layer, Streamable HTTP MCP server, multi-provider LLM adapter, Genie agent loop, React + Tailwind UI, `Dockerfile`, and documentation. | Verified with `npm run typecheck` (0 errors) and `npm run build` (`dist/client` + `dist/server`). |
| **Testing & Bug Fixing** | Generated integration tests (`tests/guardrails-and-api.test.ts`), MCP smoke test (`scripts/mcp-smoke.ts`), and 40-intent eval harness (`scripts/eval.ts`). Caught and fixed 3 real issues: comma handling in `isAffirmativeConfirm`, restaurant-name search filtering out `R007` when combined with `exclude_allergens`, and honest empty-cuisine/substitute disclosures. | Verified `13/13` tests passing, `mcp:smoke` passing, and `40/40` eval intents passing (0 constraint violations) under `deterministic (twiggy-local-planner-v1)`. |
| **Documentation** | Drafted `README.md`, `ARCHITECTURE.md`, and `EXPLAINER_AND_PITCH_SCRIPT.md`. | Cross-checked all endpoint paths, MCP tool names, secret scan, and production boot (`/health`, `/`, `/api/eval/token`, `/mcp`). |

*Note on eval transparency:* No external LLM API key was present during local development, so the committed eval summary uses the deterministic local planner over the real `/mcp` endpoint. External LLM providers (Gemini, Groq, OpenRouter, OpenAI) are wired in `src/server/agent/llm.ts` and ready to test with a key in `.env`.

---

## Environment Variables

See [.env.example](./.env.example). Key variables:
- `PORT` (default `3000`)
- `DATABASE_URL` (optional Postgres URL; defaults to local SQLite `./data/twiggy.sqlite`)
- `ORDER_STEP_MS` (default `6000` ms per lifecycle transition)
- `CONFIRMATION_TTL_SECONDS` (default `300` seconds)
- `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY` (optional; pick any one for live LLM tool calling)

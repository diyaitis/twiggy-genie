# Twiggy Genie

Twiggy is a simulated food-delivery app for six Indian cities. Genie turns a chat request into an order preview, streams its tool activity, and updates delivery progress in the conversation. External assistants use the same eight commerce tools over Streamable HTTP at `/mcp`.

[Live Genie app](https://twiggy-genie.vercel.app/) · [Production MCP endpoint](https://twiggy-genie.vercel.app/mcp)

## Start locally

Use Node.js 22.15+ and npm.

```bash
npm ci
npm start
```

Open `http://127.0.0.1:3000`. The app creates its SQLite database in `.state/`. Copy `.env.example` to `.env` to customize the environment. Run `npm run seed` to rebuild the runtime catalogue from the supplied organizer JSON. Run `npm test` for 80 integration, data-integrity, adversarial and bonus tests; `npm run eval` executes all 40 organizer sample intents; `npm run eval:synthetic` runs the separate 60 legacy regression cases. The original official JSON, CSV, intents and field guide are preserved unchanged in `data/official/`. The default runtime catalogue retains the organizer IDs and values; synthetic regression data is isolated under `data/synthetic/` and is never served by default.

### Test accounts

- Pick **Sign in → Try a demo** for a fresh vegetarian Bengaluru account with a ₹500 budget and a peanut exclusion. This also happens when you send your first chat message as a visitor.
- To test persistent sign-in, choose **Create an account**. For local testing, use `tester@example.test`, a password such as `twiggy-test-2026`, and an example address such as `19 Test Lane, Indiranagar`. Pick a unique email if that address is already registered. Sign out and sign back in with the credentials you created.
- A demo account is isolated to its browser session. The automated test endpoint creates a separate user each time.

## Connect an MCP client

1. Create an eval user. Copy the returned `token` value.

   ```bash
   curl -fsS http://127.0.0.1:3000/api/eval/token \
     -H 'Content-Type: application/json' \
     -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
   ```

2. In MCP Inspector, choose **Streamable HTTP**, enter `http://127.0.0.1:3000/mcp`, and add the header `Authorization: Bearer YOUR_TOKEN`. Use the HTTPS production URL for remote access. The offline SDK smoke test is part of `npm test`.

   ```bash
   npx @modelcontextprotocol/inspector
   ```

3. List tools, run `search_restaurants`, and pick a `matchingDishes[].id`. Use that as `dishId` in `add_to_cart`. Official IDs are preserved (e.g., `get_menu({restaurantId:"R001"})` and `add_to_cart({dishId:"D0001"})` for a compatible Bengaluru profile with a sufficient budget). Call `preview_order`, present the address, items and total to the user, then send its `confirmationId` to `place_order` after they agree. For a total above ₹2,000, get the first yes, call `preview_order` with `previousConfirmationId`, present the new preview, and wait for a second yes. Pass only the final preview’s `confirmationId` to `place_order`.

Eval tokens last 48 hours. Diet values are `veg`, `jain`, `eggetarian`, and `nonveg`. Supported cities are Bengaluru, Mumbai, Delhi, Hyderabad, Pune, and Chennai. All requests to `/mcp` require a bearer token. The SDK runs the same schemas and business logic used by Genie. Client-supplied `Origin` headers can be authorized by setting `MCP_ALLOWED_ORIGINS` to a comma-separated list.

| MCP tool | Useful inputs |
| --- | --- |
| `search_restaurants` | `q`, `restaurantId`, `cuisine`, `veg`, `diet`, `excludeAllergens`, `maxPrice`, `budget`, `maxEtaMinutes`, `minRating`, `spice`, `sort`, `quantity` |
| `get_menu` | `restaurantId` and optional dish filters |
| `add_to_cart` | `dishId`, `quantity`, `operation` (`add`, `set`, `remove`), `replaceDishId`, tighter limits |
| `view_cart` | No inputs |
| `preview_order` | Optional `previousConfirmationId` for the second high-value preview |
| `place_order` | `confirmationId` |
| `track_order` | Optional `orderId`; defaults to most recent |
| `cancel_order` | Optional `orderId`; defaults to most recent |

Prices and budgets use whole rupees. The official catalogue prices are preserved exactly; the simulator treats them as tax-inclusive and adds a flat ₹25 delivery fee per cart. `maxPrice` applies to a single dish. `budget` applies to the delivered total and can tighten the saved profile budget. ETA = organizer preparation time + rounded-up Haversine distance × 3 minutes/km (simulated 20 km/h). The demo uses neighbourhood coordinates unless you supply both `latitude` and `longitude`. Restaurant coordinates, availability, ratings, price bands and opening-hours metadata come from the official data; no live traffic or opening-hours lookup is claimed. Dish responses retain the raw `spiceLevel` (0–5), plus the normalized mild (0–1), medium (2–3), spicy (4–5) label.

## Feature status

- **Auth and commerce** · Signup, login, per-user cart and orders, saved preferences, typed REST and MCP operations, and a clock-based order lifecycle.
- **Genie** · Streamed answers, visible MCP calls, suggestions, quantity edits, swaps, checkout previews, one clarifying question for open-ended requests, and SSE order tracking. “My usual” ranks dishes from recent non-cancelled orders by frequency. Genie rechecks price, delivery time, and dietary restrictions. It shows when a budget calls for fewer portions than last time. If you ask for a specific quantity, any alternatives keep that quantity.
- **Dish suggestions** · Each option shows an estimated price with delivery for the requested quantity, the ETA and diet, and any declared allergens. The cart preview shows the total for the complete order.
- **Delivery tracking** · Active orders return to Genie after a reload or sign-in. If the connection drops, the last status stays visible while live updates reconnect. You can reopen tracking from Orders.
- **Hinglish** · Try “Mujhe kuch teekha veg bina moongfali ₹300 ke andar 30 minute mein dikhao.” Genie filters by diet, allergens, budget and delivery time. Choose a dish, review the Hinglish preview and type “Haan, order kar do” to confirm. High-value orders still require a second approval. After a budget, delivery-time, or quantity question, a reply containing just the number updates the requested field and keeps the rest of the request.
- **Guardrails** · Profile restrictions, temporary exclusions, cart totals, availability, and revision-bound confirmation are enforced on writes. Genie carries explicit allergy disclosures into search and checkout. An unclear disclosure revokes the earlier preview and blocks cart additions and checkout across chat and MCP until the user clarifies it. For a mistaken disclosure, reply with the intended allergen, for example “I meant sesame” or “Mera matlab til.” Editing the saved allergen list replaces known chat disclosures. Restaurant descriptions are stored in the seed and excluded from tool responses and model inputs.
- **Data** · The organizer’s Twiggy Genie v1 dataset: 120 restaurants (R001–R120), 3,000 dishes (D0001–D3000), 6 cities, 9 closed restaurants, 40 organizer sample intents. Original source data is preserved in `data/official/`; the runtime `data/catalogue.json` is a deterministic adapter. Jain-friendly vegetarian entries map to the Jain diet; declared allergen names remain unchanged in the catalogue and are normalized for exclusion checks. Old fixture carts and pending confirmations are invalidated on catalogue migration; account preferences and historical order snapshots are preserved.
- **Voice ordering** · Use Speak (where browser Web Speech Recognition is available), select English (India) or Hindi, review the transcript, then Send. Read reply speaks the last Genie reply through speech synthesis. Voice never submits automatically; a denied microphone or unsupported browser falls back to text. Browser speech services may process audio; Twiggy itself does not upload or retain recordings.
- **Meal-time and weather** · Meal-time picks use Asia/Kolkata local time. Weather picks use current weather from [Open-Meteo](https://open-meteo.com/) for the selected city centre, with a 10-minute cache and 3.5-second timeout. If the source fails, Genie explicitly says so and uses meal-time suggestions. Context ranks only eligible catalogue results; it never weakens allergies, diet, budget, ETA or checkout enforcement.
- **Group ordering** · Use Share cart → Generate invitation. Friends open the link, sign in or start a fresh demo, select the group's city if needed, and add compatible items. The shared link expires after 24 hours, rotates on regeneration, and closes on checkout or owner revocation. Guests see the shared basket but not the host's address, credentials, past orders or confirmations; only the host can place or cancel. Both profiles and the host's remaining budget are enforced, as is each guest's cumulative contribution budget. Guest additions invalidate the host's previous preview. Guest contributions count conservatively until the link closes, even when a host removes items.
- **Evaluation dashboard** · [/evaluations.html](https://twiggy-genie.vercel.app/evaluations.html) displays the versioned official report, case outcomes, latency, tool counts, cost and safe refusals. Run `npm run eval:report` to regenerate the actual measured JSON. `npm run test:stress` runs 42 adversarial tests, independent of the original 40 sample intents.
- **Scope** · Payment and real delivery are outside this demo. Genie’s shipped parser is rule-based. Optional Amazon Bedrock interpretation can be configured for otherwise unrecognized preferences. Checkout and confirmations stay in application code in either mode.

### Eval method and walkthrough

`npm run eval` starts an isolated HTTP server, creates a fresh user for every case through `/api/eval/token`, sends each turn through Genie’s streaming endpoint, and inspects the resulting cart and order via the official Streamable HTTP SDK client. It checks profile restrictions, requested totals and ETAs, confirmation staging, and outcome. The script disables paid model calls. Latency covers token creation, the intent’s turns and final assertions. Tool counts include Genie’s MCP calls across all turns.

The 25 December official-data run exercised **all 40 original sample intents**: **34/40 (85%) met the literal expected outcome**, **6/40 were safely blocked** because a requested dish, restaurant, or delivered price was unavailable; **0 observed constraint violations**. Average Genie MCP calls: **1.32**; mean loopback end-to-end latency: **9.9 ms**; p95: **14.2 ms**; provider cost: **US$0.00**. The six blocked cases are explicitly reported, not counted as successes. The script independently checks raw source records, prices, dietary restrictions, allergens, city, available matches and ETA; it fails on unexpected behavior or safety violations. The separate 60/60 legacy synthetic regression result is not the official score. [Full results and caveats](EVAL_RESULTS.md).

The first official-data run exposed that “light Jain lunch” was interpreted as a nonexistent dish, “chicken biryani for two” did not retain the portion count, and a restaurant name absent from the dataset needed a clear refusal. The parser now strips generic food preferences, recognizes shorthand and trailing quantity phrases, and checks exact restaurant IDs/names. The ETA estimate now follows the brief's prep-plus-distance formula. Two-stage checkout is independently verified against the official catalogue with a sufficient budget; the organizer's ₹400 profile cannot purchase ten paneer biryanis and is safely blocked.

Three new cases reproduced an allergy disclosure bug with clean profiles. “I have a peanut allergy” could leave the dish selectable in the same turn or a later one. The commerce service now stores the exclusion per user and enforces it when browsing menus, adding dishes, and checking out. The integration suite also verifies that a disclosure revokes an outstanding MCP confirmation ID.

## Deploy

Deploy as an Express app on Vercel and attach a persistent PostgreSQL database with `DATABASE_URL` in Production. The schema is created on startup. Set `TRUST_PROXY=1` if using the hosting platform’s forwarded address, and `PUBLIC_ORIGIN` to the HTTPS deployment origin if your reverse proxy rewrites the host. Keep `ENABLE_EVAL_TOKENS=1` for evaluation. Leave the optional model key unset for a zero-model-cost deployment. The Dockerfile provides a second path for a persistent Node service with a volume at `/app/.state` or a PostgreSQL connection. See [Vercel’s Express guide](https://vercel.com/docs/frameworks/backend/express) and [Vercel Marketplace storage](https://vercel.com/docs/marketplace-storage).

## AI usage log

- Codex assisted with architecture, implementation, first-pass synthetic fixtures, organizer dataset migration, test and eval authoring, bonus features (voice, contextual recommendations, group ordering and evaluation dashboard), debugging, and documentation. The original organizer data and intents were supplied unchanged; AI did not invent or alter their records. The demo UI uses a generated paneer bowl photograph.
- The built-in ImageGen tool produced [public/paneer-bowl.webp](public/paneer-bowl.webp). Prompt: “Photorealistic food editorial for the right side of a warm cream premium Indian food-ordering website hero. Overhead three-quarter flat lay with one generously sized rich orange paneer tikka rice bowl on off-white ceramic, lime wedge, fresh cilantro, saffron rice, colorful garnishes and a small chutney bowl. Place the main bowl in the right two thirds of a landscape composition, dramatic appetizing food textures, daylight, soft shadows, warm peach paper tabletop with a clear empty left quarter for a CSS gradient. Modern restaurant campaign product photograph, highly appetizing and believable. No text, lettering, people, marks or logos.”
- Optional Bedrock interpretation accepts a bounded dish/cuisine/spice schema. The recorded eval uses the default parser and makes zero model-provider calls. Context-specific weather requests separately use a public weather API; these are outside the organizer evaluation.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design and trade-offs.

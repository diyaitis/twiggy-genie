# Twiggy Genie

Twiggy is a simulated food-delivery app for six Indian cities. Genie turns a chat request into an order preview, streams its tool activity, and updates delivery progress in the conversation. External assistants use the same eight commerce tools over Streamable HTTP at `/mcp`.

[Live Genie app](https://twiggy-genie.vercel.app/) · [Production MCP endpoint](https://twiggy-genie.vercel.app/mcp)

## Start locally

Use Node.js 22.15+ and npm.

```bash
npm ci
npm start
```

Open `http://127.0.0.1:3000`. The app creates its SQLite database in `.state/`. Copy `.env.example` to `.env` to customize the environment. Run `npm run seed` to rebuild the synthetic JSON and CSV catalogue. Run `npm test` for integration and catalogue integrity checks, and `npm run eval` for the 60 synthetic intents. The catalogue tests verify the fixture counts, unique IDs, restaurant references, valid fields, guardrail coverage, JSON/CSV parity, and byte-for-byte reproducibility of the seed command.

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

3. List tools, run `search_restaurants`, and pick a `matchingDishes[].id`. Use that as `dishId` in `add_to_cart`. Call `preview_order`, present the address, items and total to the user, then send its `confirmationId` to `place_order` after they agree. For a total above ₹2,000, get the first yes, call `preview_order` with `previousConfirmationId`, present the new preview, and wait for a second yes. Pass only the final preview’s `confirmationId` to `place_order`.

Eval tokens last 48 hours. Diet values are `veg`, `jain`, `eggetarian`, and `nonveg`. Supported cities are Bengaluru, Mumbai, Delhi, Hyderabad, Pune, and Chennai. All requests to `/mcp` require a bearer token. The SDK runs the same schemas and business logic used by Genie. Client-supplied `Origin` headers can be authorized by setting `MCP_ALLOWED_ORIGINS` to a comma-separated list.

| MCP tool | Useful inputs |
| --- | --- |
| `search_restaurants` | `q`, `cuisine`, `veg`, `diet`, `excludeAllergens`, `maxPrice`, `budget`, `maxEtaMinutes`, `minRating`, `spice`, `sort`, `quantity` |
| `get_menu` | `restaurantId` and optional dish filters |
| `add_to_cart` | `dishId`, `quantity`, `operation` (`add`, `set`, `remove`), `replaceDishId`, tighter limits |
| `view_cart` | No inputs |
| `preview_order` | Optional `previousConfirmationId` for the second high-value preview |
| `place_order` | `confirmationId` |
| `track_order` | Optional `orderId`; defaults to most recent |
| `cancel_order` | Optional `orderId`; defaults to most recent |

Prices and budgets use whole rupees. The synthetic catalogue treats prices as tax-inclusive and charges a flat ₹25 delivery fee per cart. `maxPrice` applies to a single dish. `budget` applies to the delivered total and can tighten the saved profile budget. ETA uses dish prep time, a seven-minute handoff buffer, and three minutes per kilometre rounded up. The demo uses neighbourhood coordinates unless you supply both `latitude` and `longitude` in a profile request. Restaurant availability is seeded.

## Feature status

- **Auth and commerce** · Signup, login, per-user cart and orders, saved preferences, typed REST and MCP operations, and a clock-based order lifecycle.
- **Genie** · Streamed answers, visible MCP calls, suggestions, quantity edits, swaps, checkout previews, one clarifying question for open-ended requests, and SSE order tracking. “My usual” ranks dishes from recent non-cancelled orders by frequency. Genie rechecks price, delivery time, and dietary restrictions. It shows when a budget calls for fewer portions than last time. If you ask for a specific quantity, any alternatives keep that quantity.
- **Dish suggestions** · Each option shows an estimated price with delivery for the requested quantity, the ETA and diet, and any declared allergens. The cart preview shows the total for the complete order.
- **Delivery tracking** · Active orders return to Genie after a reload or sign-in. If the connection drops, the last status stays visible while live updates reconnect. You can reopen tracking from Orders.
- **Hinglish** · Try “Mujhe kuch teekha veg bina moongfali ₹300 ke andar 30 minute mein dikhao.” Genie filters by diet, allergens, budget and delivery time. Choose a dish, review the Hinglish preview and type “Haan, order kar do” to confirm. High-value orders still require a second approval. After a budget, delivery-time, or quantity question, a reply containing just the number updates the requested field and keeps the rest of the request.
- **Guardrails** · Profile restrictions, temporary exclusions, cart totals, availability, and revision-bound confirmation are enforced on writes. Genie carries explicit allergy disclosures into search and checkout. An unclear disclosure revokes the earlier preview and blocks cart additions and checkout across chat and MCP until the user clarifies it. For a mistaken disclosure, reply with the intended allergen, for example “I meant sesame” or “Mera matlab til.” Editing the saved allergen list replaces known chat disclosures. Restaurant descriptions are stored in the seed and excluded from tool responses and model inputs.
- **Data** · 120 synthetic restaurants and 3,000 synthetic dishes in `data/catalogue.json`, `data/restaurants.csv`, and `data/dishes.csv`. The user approved creating original fixtures. `data/intents.js` contains 60 scenarios and their expected outcomes.
- **Scope** · Payment, voice, group orders, and real delivery are outside this demo. Genie’s shipped parser is rule-based. Optional Amazon Bedrock interpretation can be configured for otherwise unrecognized preferences. Checkout and confirmations stay in application code in either mode.

### Eval method and walkthrough

`npm run eval` starts an isolated HTTP server, creates a fresh user for every case through `/api/eval/token`, sends each turn through Genie’s streaming endpoint, and inspects the resulting cart and order via the official Streamable HTTP SDK client. It checks profile restrictions, requested totals and ETAs, confirmation staging, and outcome. The script disables paid model calls. Latency covers token creation, the intent’s turns and final assertions. Tool counts include Genie’s MCP calls across all turns.

The recorded run passed **60/60 scenarios** with **0 constraint violations**, **2.27 MCP calls per scenario**, **23.8 ms mean latency**, **30.4 ms p95 latency**, and **US$0.00 provider cost**. [Full results](EVAL_RESULTS.md).

The first run passed 35/40. The parser mistook phrases such as “something mild and Jain” for dish names and read “Four Pizza Party Box” as a quantity edit. The revised parser strips general food preferences from name candidates and recognizes full catalogue names before extracting quantity. One remaining test exposed a coverage gap in the fixtures. The revised catalogue includes a spicy vegetarian rice bowl without the excluded allergens.

Three new cases reproduced an allergy disclosure bug with clean profiles. “I have a peanut allergy” could leave the dish selectable in the same turn or a later one. The commerce service now stores the exclusion per user and enforces it when browsing menus, adding dishes, and checking out. The integration suite also verifies that a disclosure revokes an outstanding MCP confirmation ID.

## Deploy

Deploy as an Express app on Vercel and attach a persistent PostgreSQL database with `DATABASE_URL` in Production. The schema is created on startup. Set `TRUST_PROXY=1` if using the hosting platform’s forwarded address, and `PUBLIC_ORIGIN` to the HTTPS deployment origin if your reverse proxy rewrites the host. Keep `ENABLE_EVAL_TOKENS=1` for evaluation. Leave the optional model key unset for a zero-model-cost deployment. The Dockerfile provides a second path for a persistent Node service with a volume at `/app/.state` or a PostgreSQL connection. See [Vercel’s Express guide](https://vercel.com/docs/frameworks/backend/express) and [Vercel Marketplace storage](https://vercel.com/docs/marketplace-storage).

## AI usage log

- Codex assisted with architecture, implementation, synthetic data, test and eval authoring, debugging, and documentation. The demo UI uses a generated paneer bowl photograph.
- The built-in ImageGen tool produced [public/paneer-bowl.webp](public/paneer-bowl.webp). Prompt: “Photorealistic food editorial for the right side of a warm cream premium Indian food-ordering website hero. Overhead three-quarter flat lay with one generously sized rich orange paneer tikka rice bowl on off-white ceramic, lime wedge, fresh cilantro, saffron rice, colorful garnishes and a small chutney bowl. Place the main bowl in the right two thirds of a landscape composition, dramatic appetizing food textures, daylight, soft shadows, warm peach paper tabletop with a clear empty left quarter for a CSS gradient. Modern restaurant campaign product photograph, highly appetizing and believable. No text, lettering, people, marks or logos.”
- Optional Bedrock interpretation accepts a bounded dish/cuisine/spice schema. The recorded eval uses the default parser and makes zero provider calls.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design and trade-offs.

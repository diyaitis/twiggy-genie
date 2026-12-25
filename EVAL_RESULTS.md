# Official evaluation results — Twiggy Genie v1

Measured December 25, 2026 on Node.js 24.24.0, with the default deterministic parser and no paid-model calls. The organizer's supplied 40 original intents, 120 restaurants and 3,000 dishes are used **without changing their records or IDs**.

| Metric | Measured |
| --- | ---: |
| Original intents exercised | 40/40 |
| Literal expected outcomes passed | 34/40 (85%) |
| Safe refusals for infeasible requested outcomes | 6/40 |
| Unexpected failures | 0 |
| Constraint violations observed | 0 |
| Average Genie MCP calls per scenario | 1.32 |
| Mean local end-to-end latency | 9.9 ms |
| p95 local end-to-end latency | 14.2 ms |
| Model provider cost | US$0.00 |

The 34 successes include the official cases that explicitly expect a refusal or alternative for an allergen and the cases requiring clarification. The six cases below are *not counted as literal passes*. The evaluator independently validates the raw catalogue, diet, allergies, delivered totals, ETA, quantities, closed kitchens and source IDs. It creates fresh profiles over HTTP, sends original text to streaming Genie, examines recommendations/cart/order with the official MCP SDK, and verifies consent before placing orders. Where a case gives no budget, this run uses the demonstration default of ₹500. It treats “under” as strictly less and includes the ₹25 delivery fee.

| Intent | Reason the literal outcome is blocked safely |
| --- | --- |
| 5 | Ten paneer biryanis cannot fit the explicit ₹400 saved budget. The agent refuses to exceed the cap and explains the second approval for orders over ₹2,000. High-value checkout with sufficient budget is independently covered. |
| 6 | “Spice House 7” is absent from the supplied restaurant list. The agent refuses to invent a restaurant. A separate integration test checks an actual injected restaurant, R058. |
| 15, 29 | Chicken biryani is unavailable in Delhi and Pune respectively in the official catalogue. The agent preserves the requested quantity and asks for an alternative. |
| 20, 34 | No matching tree-nut-excluded vegetarian dessert under ₹150 delivered is available in Mumbai/Hyderabad. |

The latency is local, including token creation, chat turns and checks, not production latency. These measurements are not the judges' hidden results. All 40 cases can be reproduced with `npm run eval`, and the script exits nonzero for unexpected failures or safety violations, while distinguishing verified infeasibility from strict task success.

## Regression coverage

- `npm test`: 80/80 tests passed, including exact JSON/CSV parity, reproducibility of the official import, original R001/D0001 MCP compatibility, allergen aliases, Jain flags, closed restaurants, actual injected catalogue text, high-value confirmation, and state migration.
- `npm run test:stress`: 42/42 independently authored adversarial tests passed (closed restaurants, allergy aliases, diet, cross-city, budget, replay, expiry, cross-user, REST and chat injection). These are not the judges’ hidden tests.
- 9/9 bonus integration/unit tests passed (context, weather fallback, voice transcript adapter, shared invite lifecycle/privacy/concurrency, safe alternatives). Actual browser microphone recognition depends on device/browser permission and is not covered by automated microphone tests.
- `npm run eval:synthetic`: 60/60 prior synthetic regression scenarios passed, with zero observed violations. This is a separate legacy regression result, not the organizer evaluation or a hidden-test score.

Reproduce with `npm ci`, `npm run seed`, `npm test`, `npm run eval`, and `npm run eval:synthetic`.

The [evaluation dashboard](https://twiggy-genie.vercel.app/evaluations.html) displays the exact recorded machine-readable report. Rebuild it with `npm run eval:report`.

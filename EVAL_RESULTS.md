# Eval results

Measured locally on Node.js 25.9.0 using the bundled synthetic catalogue and the default rule-based parser.

| Metric | Recorded |
| --- | ---: |
| Intent scenarios passed | 43/43 |
| Constraint violations | 0 |
| Average Genie MCP calls per scenario | 2.33 |
| Mean end-to-end latency | 20.4 ms |
| p95 end-to-end latency | 25.6 ms |
| Model provider cost | US$0.00 |

The 43 scenarios include previews, suggestions, two-stage confirmation, order placement, clarification, multi-turn edits, diet and allergen rejection, ETA and budget rejection, closed kitchens, and injected restaurant descriptions. The latest three cases check explicit allergy declarations with an empty saved allergen list, including a follow-up request. The latency includes client creation, loopback HTTP requests, and verification.

Reproduce with `npm ci` followed by `npm test` and `npm run eval`.

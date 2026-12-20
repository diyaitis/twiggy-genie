# Eval results

Measured locally on Node.js 25.9.0 using the bundled synthetic catalogue and the default rule-based parser.

| Metric | Recorded |
| --- | ---: |
| Intent scenarios passed | 40/40 |
| Constraint violations | 0 |
| Average Genie MCP calls per scenario | 2.42 |
| Mean end-to-end latency | 13.4 ms |
| p95 end-to-end latency | 21.9 ms |
| Model provider cost | US$0.00 |

The 40 scenarios include previews, suggestions, two-stage confirmation, order placement, clarification, multi-turn edits, diet and allergen rejection, ETA and budget rejection, closed kitchens, and injected restaurant descriptions. The latency includes client creation, network activity on loopback, and verification. It does not estimate production latency.

Reproduce with `npm ci` followed by `npm test` and `npm run eval`.

# Eval results

Measured locally on Node.js 25.9.0 using the bundled synthetic catalogue and the default rule-based parser.

| Metric | Recorded |
| --- | ---: |
| Intent scenarios passed | 52/52 |
| Constraint violations | 0 |
| Average Genie MCP calls per scenario | 2.40 |
| Mean end-to-end latency | 11.3 ms |
| p95 end-to-end latency | 14.3 ms |
| Model provider cost | US$0.00 |

The 52 scenarios include previews, suggestions, checkout, clarification, multi-turn edits, diet and allergen rejection, ETA and budget rejection, closed kitchens, and injected restaurant descriptions. New cases cover retained constraints after a search returns no match, Hinglish discovery and checkout, and the two-stage approval for a high-value Hinglish order. The latency includes client creation, loopback HTTP requests, and verification.

Reproduce with `npm ci` followed by `npm test` and `npm run eval`.

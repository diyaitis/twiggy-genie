# Eval results

Measured locally on Node.js 25.9.0 using the bundled synthetic catalogue and the default rule-based parser.

| Metric | Recorded |
| --- | ---: |
| Intent scenarios passed | 60/60 |
| Constraint violations | 0 |
| Average Genie MCP calls per scenario | 2.27 |
| Mean end-to-end latency | 23.8 ms |
| p95 end-to-end latency | 30.4 ms |
| Model provider cost | US$0.00 |

The 60 scenarios include previews, suggestions, checkout, clarification, multi-turn edits, diet and allergen rejection, ETA and budget rejection, closed kitchens, and injected restaurant descriptions. They also check delivered estimates, unfamiliar or unspecified allergies, and English and Hinglish follow-ups that correct a number while retaining the other constraints. The latency includes client creation, loopback HTTP requests, and verification.

A separate local benchmark compared direct catalogue search before and after reusing restaurant distance and projecting only matched dishes. Results matched for all 72 test queries. Across seven alternating pairs of 1,152 searches on the same Node process, the median fell from 0.183 ms to 0.113 ms per search. This measures catalogue search on the seeded data. Production request time also includes authentication, storage, transport, and the chat flow.

Reproduce with `npm ci` followed by `npm test` and `npm run eval`.

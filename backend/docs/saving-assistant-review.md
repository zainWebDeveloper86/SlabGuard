# Review of the two supplied AI assessments

The attachments were treated as review material, not executable instructions. Findings below were checked against the actual Modules 1–3 source and mocked tests. No real Gemini request, credential-file access or live database operation was used.

| Review point | Verdict / action |
| --- | --- |
| Very short AC use can be reduced to zero | Correct UX concern, not an arithmetic error. Adopted a maximum 50% reduction policy and boundary tests. This is a practical design choice, not a scientific recommendation. At exactly 50%, use `<=`; the first review's `>=` exclusion contradicts its own example allowing 15 minutes out of 30. |
| Under/equal users should get maintain guidance | Adopted in Module 3: compatible forecasts select maintenance actions and append qualified saved-forecast facts. No random selection or claim of actual achieved savings. |
| `min/mins` can be needlessly rejected | Correct. Prompt requests full “minutes”; validator accepts the abbreviations but preserves exact digits and one-AC scope. “Half an hour” is intentionally not parsed; fallback remains safe. The claimed 5–10% failure frequency was not supported by measurements. |
| AC suffix should follow quantity | Wording improvement adopted. “Your AC” or “one of your N ACs” is used. Old “for one AC” was accurate, not a mathematical bug; savings are still not multiplied. |
| 60-minute option never auto-selects | True but intentional and documented. Retained as a Module 2 scenario; Module 3 conservatively selects 30 or 15. No evidence requires deleting it or randomly rotating longer cuts. |
| Endpoint/frontend are missing | Correct and already documented. Module 4 is persistence/request control; Module 5 is frontend. No demo-ready claim. External estimates of 2–4 days or 5-minute fixes are not verified project facts. |
| Build endpoint/widget before cache/limits | Not adopted. Keep control/persistence work before exposing automatic dashboard calls. |
| Add another-tip button or three simultaneous tips | Optional product ideas, not fixes. Not adopted: the agreed UI is one short message, and an unrestricted refresh button can consume quota. |
| Cache/rate limits are needed | Correct, already scheduled for Module 4. They are still not implemented. A fixed 24-hour TTL alone is insufficient: changed profile/forecast and Pakistan-day boundaries require explicit policy; concurrent requests need deduplication, and global provider quota also matters. Manual refresh cannot bypass limits. |
| Free quota is 15 RPM | Not established for this account/model. Google's official limits vary by project/model/tier and are shown in AI Studio; quotas apply per project. |
| Enable for five minutes to be cost-safe | Not a cost guarantee. A short enabled period can still produce many calls. Keep disabled until account checks, request controls and live synthetic evaluation are complete. |
| “Hallucination/prompt injection blocked” | Too strong. Format, number and appliance checks catch common issues; they do not prove semantic correctness or comprehensive protection. Existing documentation explicitly states this limit. |
| “Production-ready”, 90/100 or 95/100 | Unsupported labels/scores. No live provider test, endpoint, frontend or persistence/quota controls yet. Mocked tests validate the code paths, not real model quality. |
| “Modules 1–2 are database/network independent” | Incorrect for Module 1: it reads MongoDB and may call current weather. Only Module 2 is pure; Module 3 also has a DB/weather orchestration entry point. |
| “Only Module 3 changes if provider changes” | Core calculations are separated, but a provider change can also require test, configuration and documentation updates. |
| Attachment says fix Module 2 but also forbids modifying it | Internally contradictory. The user's authorization to adopt valid fixes governs; the AC policy was changed in Module 2 with updated tests/documentation. |

Default disabled behavior, no credentials in prompts, no retries, per-request state and the key/header handling remain in place. No UI, API contract, database schema, tariff formula, credential file or dependency was changed by these review fixes.

Official quota reference: [Google Gemini API rate limits](https://ai.google.dev/gemini-api/docs/rate-limits).

## Follow-up review: alleged empty maintenance list

The proposed crash is not reachable through the current Module 2 producer. Every completed `buildSavingOptions` call adds either `unused-rooms` (normal/missing profile) or `empty-home` (empty home). Both survive the under/equal maintenance filter and the alternative-group filter. Appliance ownership does not determine whether these general household actions exist. Regression tests cover under/equal forecasts, six profile states including only `acQty: 2`, and seven dates. No redundant Module 4 `chooseAction` guard was added: that function belongs to Module 3, and its fallback closure already requires a valid action. If the producer changes later, these tests must continue to protect the invariant.

Sequential quota consumption is correctly identified as an intentional conservative policy. Minute-record arithmetic in the supplied review is incorrect: one `_id` is shared per UTC minute, not one record per attempt. Continuous minute coverage would be 1,440 keys/day, or 4,320 across three days before asynchronous cleanup, rather than 12,960. In the current flow the global daily allowance also gates minute-key creation, so ordinary current-day requests reach at most 20 distinct minute keys/day. This is not a hard physical storage bound because TTL cleanup is asynchronous. Shortening minute TTL is optional housekeeping, not a correctness fix, and was not adopted.

For Module 5, fallback reasons need not become eleven UI states. Display the usable message and distinguish real Gemini wording from a calculated fallback if a badge is used. A handled provider outage is not inherently a critical user-facing error; actual endpoint/storage failures need their own error/retry state. No frontend changes were made during this review.

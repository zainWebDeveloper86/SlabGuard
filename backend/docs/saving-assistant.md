# Smart Saving Assistant — Module 1

`getSavingAssistantSummary(userId, now)` builds a read-only summary for later saving calculations and Gemini integration. It is an internal service, with no public route or dashboard connection yet.

The function:

1. Reads only selected account, usage, prediction and appliance fields.
2. Lists the previous seven completed **Pakistan calendar days**. Missing, incomplete, invalid and duplicate days stay distinct. Totals/averages include complete days only; no complete days means `null`, while recorded zero remains `0`.
3. Includes the saved prediction only when its period, reading schedule and selected city match. Its save time is included: it is a snapshot, not a new forecast using the latest readings. The monthly-history fallback has no asserted daily period.
4. Labels the unit target as a calendar-month target. It does not compare that target against a reading-cycle forecast or calculate savings.
5. Copies validated, user-entered appliance details. AC watts/hours describe one AC. Missing details stay unknown; having no AC is supported.
6. Uses the existing cached Open-Meteo service for the selected city's current conditions. No city means no request. Failed, invalid, future-dated or over-two-hour-old conditions are unavailable. Current conditions are not historical training weather or proof of why consumption changed.

The summary excludes account IDs, names, emails, consumer references, device keys and precise coordinates. Daily records do not retain simulator/device provenance, so the summary explicitly leaves that source unknown.

Later, an authenticated controller must pass `req.user._id`; it must not accept another user's ID from the request. This module does not contact Gemini or write to MongoDB. Database failures propagate as errors rather than being presented as “no data.” Weather failures are optional and do not hide the remaining summary.

Run the mocked tests from the project root:

```text
node --test backend/tests/savingAssistantSummary.test.js
```

Tests do not connect to MongoDB, contact weather providers, load credential files or generate forecasts. No new dependency or API key is needed.

## Module 2 — Saving options and calculations

`buildSavingOptions(summary)` accepts Module 1's output. It is a pure function: the same input gives the same result, with no database or network access and no input changes.

- `targetComparison` reports under/equal/over the calendar-month unit target only when a compatible saved daily projection is available. Reading-cycle projections, monthly-history fallbacks, missing forecasts and invalid numbers get an explicit unavailable reason. A forecast is an estimate saved at a specific time.
- `actions` contains all eligible choices from the profile: AC, electric geyser, oven/microwave, pump, washing machine and fridge, plus general household advice. Gas/solar geysers are not treated as electric. An empty home receives different guidance. Unknown/absent appliances are not assumed present.
- Only AC has entered watts/hours today. Alternative 15/30/60-minute reductions calculate `watts / 1000 * reduced hours`. A practical design cap limits a reduction to **at most 50% of entered daily use**, leaving at least half the use. This is a configurable-in-code product choice, not a proven optimum. For 0.5 entered hours only 15 minutes qualifies; for 0.25 hours no numeric reduction qualifies. These estimates describe **one AC**, assume constant input power, and are not added together. Actual AC consumption can vary. Entered zero hours produces no AC reduction advice.
- Wording follows quantity: one AC uses “your AC”; multiple ACs use “one of your N ACs”. `acQuantityContext` keeps the household count alongside `scope: "one-ac"`; it never multiplies savings by that count. Zero/invalid quantity produces no AC action.
- Other appliance actions have `saving: null`. No fixed appliance wattage, rupee savings, measured appliance ranking, weather causality or guaranteed target achievement is invented. The forecast gap is not a promise that one suggested action will close it; no period-saving extrapolation is made.
- Module 3 selects one action and phrases a short message. There is no LLM call, notification, daily refresh job, public API or frontend change in Module 2 itself. Weather remains context from Module 1, without a numerical weather-saving formula.

Run both modules' tests from the project root:

```text
node --test backend/tests/savingAssistantSummary.test.js backend/tests/savingOptions.test.js
```

## Module 3 — Optional Gemini wording, with a no-key fallback

The low-level Gemini client handles wording only. Module 4's `getSavedSavingAssistantMessage(userId)` is now the account-level entry point. There is still no public route or frontend change. A future authenticated controller must supply `req.user._id`.

`createGeminiSavingAssistant({ http, apiKey, enabled }).generate(summary, now)` can also be tested with an in-memory summary and mock HTTP client. No new package is needed; it uses existing Axios and Google's REST `generateContent` endpoint with `gemini-3.5-flash-lite`.

1. Backend picks one eligible action. A compatible under/equal forecast restricts choices to maintenance (unused rooms, empty home or fridge seals). Otherwise, a deterministic Pakistan-date rotation gives each action/group a slot; AC alternatives share one slot, normally 30 minutes (15 if 30 exceeds the 50% cap). The 60-minute scenario remains available in Module 2 but is deliberately not auto-selected in Module 3. This is not a ranking of actual consumption or an optimized target-reduction plan.
2. Gemini receives that action plus minimal numeric context (complete-day average/count, comparison status and current temperature). Account IDs, names, city labels, coordinates, credentials and whole documents are not sent. Each request is independent, with no chat history or global current-user state.
3. Gemini rewrites the selected action into one short English sentence. It does not choose another action or calculate savings. Backend appends either the one-AC estimate with quantity-aware wording/assumption or a compatible over/under/equal target fact, resulting in one message of at most two sentences. On-track wording describes a saved forecast, not confirmed actual savings. The prompt requests “minutes”; validation also accepts “min/mins” with unchanged digits. Word-only durations such as “half an hour” still fall back because their numeric equivalence is not parsed.
4. JSON shape, length, candidate count, completion status, digits, appliance references and AC wording are checked. These checks catch common failures, not every possible semantic error; synthetic live evaluation and human review are still required before enabling the integration for users. Structured JSON alone does not establish truth.
5. Missing key/disabled configuration returns the selected backend message. Timeout, quota/auth/provider errors, malformed/blocked/truncated/multiple outputs also return fallback. Result fields are `message`, `source` (`fallback` or `gemini`), `reason`, `actionId` and `generatedAt`. No raw provider errors or prompts are logged. Requests have a 10-second timeout, bounded response size, no redirects and no automatic retries.

Default configuration is documented in `backend/.env.example`: `GEMINI_ASSISTANT_ENABLED=false` and an empty `GEMINI_API_KEY`. Real credential files were not read or changed. Later, the user can configure a backend key and explicitly enable calls. This setting does **not** enforce free-tier billing: verify the Google API project's account/quota/billing separately before enabling. There is no paid-provider/model fallback.

This low-level client does not save/cache messages or enforce a daily request allowance. Each enabled invocation can make one request. Module 4 below wraps it with persistence and request limits; future user-facing code must use that wrapper. There is no background schedule or notification yet; rotation alone does not trigger calls. Without a key, the fallback path makes no Gemini request; Module 1 may still use its existing weather service.

Tests use fake credentials and mocked HTTP only; no real Gemini request has been made:

```text
node --test backend/tests/geminiSavingAssistant.test.js backend/tests/savingAssistantSummary.test.js backend/tests/savingOptions.test.js
```

Official references: [model](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite), [REST request/response](https://aistudio.google.com/api-reference/generate-content/generate-content), [structured outputs](https://ai.google.dev/gemini-api/docs/structured-output).

## Module 4 — Saved message and request control

Use `getSavedSavingAssistantMessage(authenticatedUserId)` from `savedSavingAssistant.service.js`. It loads the user's summary itself, rather than trusting a caller-supplied profile. No public route or dashboard integration is added yet.

- MongoDB stores one latest message per account, using the account ID as the document primary key. Reloading the same Pakistan day/context reuses it, including across backend restarts. `cached` indicates reuse; `generatedAt` remains the original message time.
- A SHA-256 key covers summary version, Pakistan date, configured/disabled mode, meter type, readings, saved forecast, targets, appliance details and selected city. Changed relevant data stops matching the previous message. Current weather temperature and summary-generation timestamps are excluded to avoid refresh-driven calls; weather is a daily snapshot. A key rotation alone does not invalidate the message. Cache checks still load Module 1, so they do not eliminate database reads or weather lookups.
- No scheduled job is added. New daily messages are produced on the next invocation after Pakistan midnight, not automatically at midnight/00:05. Readings aggregated later change the context and may consume another attempt. Daily/city/profile changes are evaluated on request, not pushed immediately to clients.
- Atomic database leases last 30 seconds. Another request for the same account gets a local `generation-in-progress` fallback instead of making another provider call. A second cache read closes the read/acquire race. Only the current, unexpired token may save; expired workers cannot overwrite a replacement worker's message. The lease may be reacquired after a crash. Individual Gemini HTTP calls time out after 10 seconds.
- Default application limits are **2 attempts per account per Pakistan day**, **20 globally per Pakistan day**, and **3 globally per fixed UTC minute**. These are conservative application choices, not Google quota guarantees. Global limits cover this app's database namespace, not other applications using the same Google project/key.
- Counters use atomic conditional increments on unique primary keys. Reservations are sequential and conservative: if a later check fails, earlier reservations are not refunded. Provider failures also consume reservations. A crash may therefore consume an attempt without an HTTP call. Expiring quota records are retained for three days; TTL deletion is asynchronous, and date/minute keys define the reset independently of cleanup.
- Disabled/missing-key paths make no Gemini request and consume no provider allowance. They still save the calculated fallback. Re-enabling/configuring the provider changes the context key. Quota exhaustion returns and saves an `application-limit` fallback based on current data; outdated text is not reused.
- Provider-error and limit fallbacks are cached for that same context/day. A minute passing does **not** itself retry a cached fallback. This deliberately favors zero repeated requests; retry policy/manual refresh can be reviewed later. There is no unbounded “refresh” bypass.
- Storage failures propagate and do not permit uncounted calls. Exceptions release owned leases; reservations remain consumed. Requests that cross Pakistan midnight before quota reservation return a local `day-changed` fallback; the next invocation reloads the new day. Results remain snapshots of the data loaded for that invocation.

New model definitions require no bulk rewrite/migration of existing data. Their collections/indexes will be used when the feature is actually invoked against MongoDB. No live database writes or index creation were executed during development. The old uncapped account-level Module 3 wrapper was removed; the low-level client remains for isolated wording tests.

Verification uses mocked storage and checks MongoDB query shapes. It is not a real MongoDB concurrency/load test or a live Gemini test. Run from the repository root:

```text
node --test backend/tests/savedSavingAssistant.test.js
```

Module 5 below adds the authenticated endpoint and connects the existing dashboard card. No notifications, new dependencies or credential-file changes are included in Module 4.

## Module 5 — Authenticated API and dashboard card

`GET /api/saving-assistant/message` uses the existing login middleware and passes only `req.user._id` to Module 4. Query/body user IDs are ignored. Response is `{ success: true, suggestion }`; `suggestion` includes the saved message/source/reason/action/time/cache metadata from the service. `Cache-Control: no-store` prevents shared HTTP caching. This GET may populate the server's saved-message cache and consume a permitted provider attempt.

The Home dashboard's existing Smart Saving Assistant card now renders a dedicated `SmartSavingAssistant` component in the same position/style. It displays one short message. Only `source: "gemini"` adds an AI badge; handled fallback reasons are not shown as user-facing errors. A real request/storage failure or malformed response shows “Suggestion unavailable” and Retry. Retry calls the same limited/cached API; it does not bypass Module 4 or force a new generation.

The card fetches on mount and when its account/day/settings scope changes. Home's existing Pakistan-day hook supplies date rollover. Navigating back from profile/prediction pages remounts the card, allowing backend context checks. It does not continuously poll for readings or changes made in another tab. There is no notification or automatic provider retry.

Account/day/settings changes immediately hide old text. Cleanup aborts the request and prevents late responses/state writes; logged-out state makes no request. The frontend renders plain React text rather than HTML. Responsive/light/dark classes preserve the prior card layout. Existing weather layout and forecasting calculations are unchanged.

Run focused tests from the repository root:

```text
node --test backend/tests/savingAssistantApi.test.js
node --test frontend/tests/smartSavingAssistant.test.js
```

Manual inspection after restarting the normal backend/frontend:

1. Sign in and open the user dashboard. The dummy Rs. 5,200 example and assistant pending badge should be replaced by a loading state, then one real/fallback suggestion. A user with no readings still gets general guidance.
2. With Gemini disabled or no key, expect a calculated message without an AI badge. Reload: unchanged data/day should reuse the saved message (the API response reports `cached: true`).
3. Inspect the card on mobile/desktop and in light/dark mode. Only one message should appear, with no internal quota/error reasons.
4. Switch accounts or navigate away during a slow request: the old account's message must not appear in the new card. Saving changed profile/target/prediction and returning to Home should recheck context within the request limits.
5. Stop the backend or simulate a failed API request: expect the short unavailable state and Retry. Restore service and retry; the normal API cache/limits still apply.

Automated checks use mocked API/storage and in-memory JSX rendering. Build/lint check compilation and code rules; a browser visual review and live MongoDB/Gemini evaluation remain separate. No live DB, provider call, credential-file read, dependency install or GitHub push was performed during implementation. Existing development servers can invoke the newly connected endpoint when the user opens the dashboard; normal saved-message writes then occur by design.

## User-run single-request synthetic Gemini test

Keep `GEMINI_ASSISTANT_ENABLED=false`. After configuring a key locally, run **once** from the repository root:

```text
node backend/scripts/testGeminiSynthetic.js
```

If already in `backend`, use `node scripts/testGeminiSynthetic.js` instead. The script locates `backend/.env` relative to itself. Only the user-run entry point loads it, quietly into a separate object; importing the test function loads no credential files. It never changes dashboard configuration.

This deliberate test overrides enabled mode only for its own client, sends one fake household example and makes at most one request with no retry. It bypasses MongoDB/application counters because it is standalone: Google project usage still applies, so do not repeatedly run it. There is no database read/write, weather request, user data upload or file report. The example uses 3 ACs with entered power/use for one AC; expected calculated saving is 0.6 kWh/day for a 30-minute reduction. A fixed synthetic date selects this option.

Only a validated Gemini response produces `PASS` and exit code 0. Missing key, provider failure or invalid output returns exit code 1; fallback is never labelled successful Gemini. Share only the sanitized terminal result/message, never the key or environment file. One pass confirms this example, not general model accuracy. The developer ran mocked script tests only; the live test is left to the user's terminal.

If output says `invalid-response`, the script also prints `Validation check: <fixed-code>`, such as `output-token-limit`, `invalid-json`, `changed-numbers` or `ac-comfort-qualification`. This optional diagnostic callback reveals no raw provider text, headers, key or request payload and does not weaken validation. Dashboard behavior remains fallback with its normal reason; no diagnostic logging is enabled there. Use the fixed code to investigate before changing prompts/checks; do not assume a rejected response proves a bad key or model failure. Each rerun is a separate provider attempt.

After an observed live timeout, the standalone test now explicitly uses a 30-second HTTP timeout. The production/dashboard client default remains 10 seconds, consistent with Module 4's 30-second lease. This does not add retries, increase the token limit, change validation or enable dashboard Gemini calls. The user must rerun once to determine whether additional wait resolves the timeout; no live result is implied by mocked tests.

Subsequent user-run requests repeatedly reached `changed-numbers`: completion/JSON checks had passed, but numeric tokens did not match. Their precise content was not captured, so no claim is made that a specific number was changed. The prompt now explicitly supplies numeric tokens and concrete required AC phrases (rather than only an abstract “N ACs” rule), requires digit spelling/no extra context numbers, and permits copying the original action when rephrasing would violate those rules. Existing output checks remain strict. Optional diagnostics additionally print only expected/received/missing/extra token **counts**, not the provider message or arbitrary numbers. Mock tests cover omitted quantity digits and extra numbers. A new live pass is still required to judge the revised prompt; do not repeatedly rerun a failing test without inspecting its diagnostic.

The user subsequently reported a live AC-scenario pass with the correct one-AC scope and 0.6 kWh/day estimate. This verifies that example only, using the standalone 30-second timeout, not dashboard latency or all scenarios.

Two further single-request scenarios are available (commands below assume the terminal is in `backend`):

```text
node scripts/testGeminiSynthetic.js --scenario geyser
node scripts/testGeminiSynthetic.js --scenario on-track
```

Run separately, reviewing the first result before the next. `geyser` has no AC and an electric geyser: expect relevant heating guidance with no invented kWh saving. `on-track` has a compatible 280 kWh monthly forecast and 300 kWh target: expect maintenance guidance and a backend-added saved-forecast fact of 20 kWh below target, not an AC reduction. Each invocation makes at most one request, without retries or MongoDB access. Invalid scenario arguments fail before loading the local key. Dashboard configuration remains false; live outcomes for these additional cases are not implied by mocked tests.

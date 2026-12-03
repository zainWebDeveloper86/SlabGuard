import assert from "node:assert/strict";
import test from "node:test";
import { createGeminiSavingAssistant } from "../services/geminiSavingAssistant.service.js";

// Select an appliance slot deterministically without depending on today's date.
function dateForSlot(slot, count) {
  const day = Date.UTC(2026, 10, 1) / 86400000;
  return new Date((day + (slot - day % count + count) % count) * 86400000);
}
const now = dateForSlot(0, 2);
const ac = { acQty: 1, acInputWatts: 1200, acDailyHours: 8, acDetailsScope: "one-ac-user-entered" };
function summary(profile = null) {
  return {
    appliances: { status: profile ? "available" : "missing", details: profile },
    usage: { completeDays: 3, completeDaysAverageUnits: 10 },
    weather: { status: "available", current: { temperatureC: 0 } },
    prediction: { status: "missing", snapshot: null }, targets: {},
  };
}
const response = (message) => ({ data: { candidates: [{ finishReason: "STOP",
  content: { parts: [{ text: JSON.stringify({ message }) }] } }] } });
const noHttp = { post: () => assert.fail("No provider request expected") };
const service = (post) => createGeminiSavingAssistant({ enabled: true, apiKey: "fake-test-key", http: { post } });
const inputFrom = (body) => JSON.parse(body.contents[0].parts[0].text);

for (const predictedUnits of [250, 300]) {
  test(`maintenance always exists for on-track ${predictedUnits}, regardless of appliance ownership`, async () => {
    const client = createGeminiSavingAssistant({ enabled: false, http: noHttp });
    for (const profile of [null, { acQty: 2 }, { acQty: 0, fridgeQty: 0 },
      { ...ac, fridgeQty: 0 }, { occupancy: "Empty", fridgeQty: 0 }, {}]) {
      const input = summary(profile);
      input.prediction = { status: "available", snapshot: {
        predictedUnits, method: "daily-projection", period: { type: "calendar-month" },
      } };
      input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true };
      for (let offset = 0; offset < 7; offset++) {
        const result = await client.generate(input, new Date(now.getTime() + offset * 86400000));
        assert.equal(result.actionId, profile?.occupancy === "Empty" ? "empty-home" : "unused-rooms");
        assert.ok(result.message.length > 0);
        assert.ok(!result.message.includes("minutes less"));
      }
    }
  });
}

test("disabled service and absent key use fallback without a provider call", async () => {
  for (const settings of [{ enabled: false, apiKey: "fake" }, { enabled: true, apiKey: "" },
    { enabled: true, apiKey: "  " }]) {
    const result = await createGeminiSavingAssistant({ ...settings, http: noHttp }).generate(summary(), now);
    assert.equal(result.source, "fallback");
    assert.equal(result.reason, settings.enabled ? "not-configured" : "disabled");
    assert.equal(result.actionId, "unused-rooms");
    assert.ok(result.message.includes("lights and fans"));
  }
});

test("AC fallback uses one calculated option, correct scope and honest estimate", async () => {
  const result = await createGeminiSavingAssistant({ enabled: false, http: noHttp }).generate(summary(ac), now);
  assert.equal(result.actionId, "ac-reduce-30");
  assert.ok(result.message.includes("your AC 30 minutes less"));
  assert.ok(result.message.includes("0.6 kWh/day for your AC"));
  assert.ok(result.message.includes("actual consumption varies"));
  assert.ok(!result.message.includes("1.2"));
});

test("documented REST request sends one turn, one candidate, JSON schema and header-only key", async () => {
  const privateSummary = summary(ac);
  privateSummary.email = "PRIVATE";
  privateSummary.referenceNo = "PRIVATE";
  privateSummary.weather.location = { name: "PRIVATE", latitude: 30.6 };
  privateSummary.appliances.details.user = "PRIVATE";
  const original = structuredClone(privateSummary);
  let calls = 0;
  const result = await service(async (url, body, config) => {
    calls++;
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    assert.ok(!url.includes("key="));
    assert.equal(config.headers["x-goog-api-key"], "fake-test-key");
    assert.equal(config.timeout, 10000);
    assert.equal(config.maxRedirects, 0);
    assert.equal(body.contents.length, 1);
    assert.equal(body.generationConfig.candidateCount, 1);
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.generationConfig.responseJsonSchema.additionalProperties, false);
    assert.ok(!JSON.stringify(body).includes("PRIVATE"));
    assert.ok(!JSON.stringify(body).includes("fake-test-key"));
    assert.equal(inputFrom(body).context.currentTemperatureC, 0);
    assert.ok(!body.tools);
    return response("If comfortable, run your AC for 30 minutes less per day.");
  }).generate(privateSummary, now);
  assert.equal(result.source, "gemini");
  assert.equal(calls, 1);
  assert.ok(result.message.endsWith("actual consumption varies."));
  assert.deepEqual(privateSummary, original);
});

test("multiple AC wording and numeric scope stay tied to one AC", async () => {
  const result = await service(async () => response("If comfortable, use one of your 3 ACs 30 minutes less per day."))
    .generate(summary({ ...ac, acQty: 3 }), now);
  assert.equal(result.source, "gemini");
  assert.ok(result.message.includes("0.6 kWh/day for one of your 3 ACs"));
  assert.ok(!result.message.includes("1.8"));
});

test("other appliances receive slots; AC alternatives do not dominate selection", async () => {
  const input = summary({ ...ac, geyserType: "Electric" });
  const client = createGeminiSavingAssistant({ enabled: false, http: noHttp });
  const ids = [];
  for (let slot = 0; slot < 3; slot++) {
    ids.push((await client.generate(input, dateForSlot(slot, 3))).actionId);
  }
  assert.deepEqual(ids, ["ac-reduce-30", "electric-geyser", "unused-rooms"]);
});

test("30-minute AC use selects only the practical 15-minute scenario", async () => {
  const result = await createGeminiSavingAssistant({ enabled: false, http: noHttp })
    .generate(summary({ ...ac, acDailyHours: 0.5 }), now);
  assert.equal(result.actionId, "ac-reduce-15");
  assert.ok(result.message.includes("0.3 kWh/day"));
});

test("15-minute AC use gets non-numeric guidance rather than a total-use cut", async () => {
  const result = await createGeminiSavingAssistant({ enabled: false, http: noHttp })
    .generate(summary({ ...ac, acDailyHours: 0.25 }), now);
  assert.equal(result.actionId, "ac-unused-rooms");
  assert.ok(!result.message.includes("kWh/day"));
  assert.ok(!result.message.includes("minutes less"));
});

for (const unit of ["minute", "minutes", "min", "mins"]) {
  test(`same numeric AC reduction accepts ${unit}`, async () => {
    const result = await service(async () => response(`If comfortable, run your AC for 30 ${unit} less per day.`))
      .generate(summary(ac), now);
    assert.equal(result.source, "gemini");
    assert.ok(result.message.includes("0.6 kWh/day for your AC"));
  });
}

for (const message of ["If comfortable, run your AC for 60 mins less per day.",
  "If comfortable, run your AC for half an hour less per day."]) {
  test(`minute flexibility still rejects changed/unverifiable digits: ${message}`, async () => {
    const result = await service(async () => response(message)).generate(summary(ac), now);
    assert.equal(result.reason, "invalid-response");
  });
}

for (const [units, phrase] of [[280, "20 kWh below"], [300, "matches your monthly target"]]) {
  test(`on-track forecast ${units} gets maintenance action and qualified backend fact`, async () => {
    const input = summary({ ...ac, fridgeQty: 1 });
    input.prediction = { status: "available", snapshot: { predictedUnits: units, method: "daily-projection",
      period: { type: "calendar-month", startDate: "2026-11-01", endDate: "2026-11-30" } } };
    input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true };
    const client = createGeminiSavingAssistant({ enabled: false, http: noHttp });
    // Verify every maintenance slot rather than relying on a particular date.
    for (let slot = 0; slot < 2; slot++) {
      const result = await client.generate(input, dateForSlot(slot, 2));
      assert.ok(["unused-rooms", "fridge-seals"].includes(result.actionId));
      assert.ok(result.message.includes(phrase));
      assert.ok(result.message.includes("saved calendar-month forecast"));
      assert.ok(!result.message.includes("minutes less"));
      assert.ok(!result.message.includes("kWh/day"));
    }
    const liveResult = await service(async (_url, body) => response(inputFrom(body).selectedAction.message))
      .generate(input, now);
    assert.equal(liveResult.source, "gemini");
    assert.ok(liveResult.message.includes(phrase));
  });
}

test("mismatched period cannot claim on-track status or suppress choices as if verified", async () => {
  const input = summary(ac);
  input.prediction = { status: "available", snapshot: { predictedUnits: 250,
    method: "daily-projection", period: { type: "reading-cycle" } } };
  input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: false };
  const result = await createGeminiSavingAssistant({ enabled: false, http: noHttp }).generate(input, now);
  assert.equal(result.actionId, "ac-reduce-30");
  assert.ok(!result.message.includes("below your monthly target"));
});

test("only compatible over-target facts are appended by backend", async () => {
  const input = summary();
  input.prediction = { status: "available", snapshot: { predictedUnits: 350, method: "daily-projection",
    period: { type: "calendar-month", startDate: "2026-11-01", endDate: "2026-11-30" } } };
  input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true };
  const client = createGeminiSavingAssistant({ enabled: false, http: noHttp });
  assert.ok((await client.generate(input, now)).message.includes("50 kWh above your monthly target"));
  input.targets.unitTargetMatchesForecastPeriod = false;
  assert.ok(!(await client.generate(input, now)).message.includes("50 kWh"));
});

for (const message of ["", "Use your AC 60 minutes less per day.",
  "Use your AC 30 minutes less per day to save 50 units.",
  "Use your AC 30 minutes less per day because it caused your high bill.",
  "Use your AC 30 minutes less per day. Switch off your fridge.",
  "<b>Use your AC 30 minutes less per day.</b>",
  "Use your AC 30 minutes less per day.\nExtra text", "x".repeat(221),
  "Switch off your oven for 30 minutes.", "Use your AC 30 minutes less per day; guaranteed savings."]) {
  test(`invalid generated message falls back: ${message.slice(0, 55)}`, async () => {
    const result = await service(async () => response(message)).generate(summary(ac), now);
    assert.equal(result.source, "fallback");
    assert.equal(result.reason, "invalid-response");
    assert.ok(result.message.startsWith("If comfortable, use your AC 30 minutes"));
  });
}

test("multiple-AC response cannot lose the one-AC wording", async () => {
  const result = await service(async () => response("Use your 3 ACs 30 minutes less per day."))
    .generate(summary({ ...ac, acQty: 3 }), now);
  assert.equal(result.reason, "invalid-response");
});

for (const data of [null, {}, { promptFeedback: { blockReason: "SAFETY" } }, { candidates: [] },
  { candidates: [response("a").data.candidates[0], response("b").data.candidates[0]] },
  { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "partial" }] } }] },
  { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "not json" }] } }] },
  { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '[{"message":"no"}]' }] } }] },
  { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"message":"no","extra":"no"}' }] } }] }]) {
  test(`malformed/blocked/multiple response ${JSON.stringify(data).slice(0, 70)}`, async () => {
    const result = await service(async () => ({ data })).generate(summary(), now);
    assert.equal(result.reason, "invalid-response");
  });
}

for (const [error, reason] of [[{ response: { status: 429 } }, "quota-unavailable"],
  [{ code: "ECONNABORTED" }, "timeout"], [{ code: "ETIMEDOUT" }, "timeout"],
  [{ response: { status: 401 } }, "provider-unavailable"], [{ response: { status: 503 } }, "provider-unavailable"]]) {
  test(`provider failure ${reason} uses one attempt and hides raw error`, async () => {
    let calls = 0;
    const result = await service(async () => { calls++; throw { ...error, message: "PRIVATE-ERROR", config: { key: "PRIVATE-KEY" } }; })
      .generate(summary(), now);
    assert.equal(calls, 1);
    assert.equal(result.source, "fallback");
    assert.equal(result.reason, reason);
    assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  });
}

test("simultaneous users retain their own context when responses arrive in reverse order", async () => {
  const pending = [];
  const client = service((_url, body) => new Promise((resolve) => pending.push({ input: inputFrom(body), resolve })));
  const a = client.generate(summary({ geyserType: "Electric" }), now);
  const b = client.generate(summary({ ovenType: "Electric Oven (OTG)" }), now);
  assert.equal(pending.length, 2);
  assert.equal(pending[0].input.selectedAction.id, "electric-geyser");
  assert.equal(pending[1].input.selectedAction.id, "oven-batch");
  pending[1].resolve(response("Cook compatible dishes together to avoid repeated oven heating."));
  const resultB = await b;
  pending[0].resolve(response("Limit unnecessary electric water-heating time to when hot water is needed, following the appliance instructions."));
  const resultA = await a;
  assert.equal(resultA.source, "gemini");
  assert.equal(resultB.source, "gemini");
  assert.equal(resultA.actionId, "electric-geyser");
  assert.equal(resultB.actionId, "oven-batch");
  assert.ok(!resultA.message.includes("oven"));
  assert.ok(!resultB.message.includes("geyser"));
});

test("five simultaneous summaries keep their own measured context and backend target facts", async () => {
  const pending = [];
  const client = service((_url, body) => new Promise((resolve) => pending.push({ input: inputFrom(body), resolve })));
  const tasks = Array.from({ length: 5 }, (_, i) => {
    const input = summary();
    input.usage.completeDaysAverageUnits = 10 + i;
    input.prediction = { status: "available", snapshot: { predictedUnits: 301 + i, method: "daily-projection",
      period: { type: "calendar-month" } } };
    input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true };
    return client.generate(input, now);
  });
  for (let i = 4; i >= 0; i--) {
    assert.equal(pending[i].input.context.averageRecordedKwhPerCompleteDay, 10 + i);
    pending[i].resolve(response("Switch off any lights and fans in rooms that are not being used."));
  }
  const results = await Promise.all(tasks);
  results.forEach((result, i) => {
    assert.equal(result.source, "gemini");
    assert.ok(result.message.endsWith(`${i + 1} kWh above your monthly target.`));
  });
});

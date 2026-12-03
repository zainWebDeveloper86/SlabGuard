import assert from "node:assert/strict";
import test from "node:test";
import User from "../models/user.model.js";
import DailyUsage from "../models/dailyUsage.model.js";
import Prediction from "../models/prediction.model.js";
import ApplianceProfile from "../models/applianceProfile.model.js";
import { dashboardWeatherService } from "../services/weather.service.js";
import { resolveForecastPeriod } from "../utils/forecastPeriod.js";
import { getSavingAssistantSummary } from "../services/savingAssistantSummary.service.js";
import { buildSavingOptions } from "../services/savingOptions.service.js";
import { createGeminiSavingAssistant } from "../services/geminiSavingAssistant.service.js";

const now = new Date("2026-11-03T00:05:00+05:00");
const city = { id: 1, name: "Sahiwal", region: "Punjab", countryCode: "PK", latitude: 30.67, longitude: 73.1 };
const daily = (date, totalUnits = 10, hoursLogged = 24) => ({
  date: new Date(`${date}T00:00:00+05:00`), totalUnits, hoursLogged,
});

function setup(t, { user = {}, records = [], prediction = null, profile = null,
  weather = { temperatureC: 0, weatherCode: 0, observedAt: "2026-11-02T19:00:00Z" } } = {}) {
  const queries = [], selections = [], weatherCalls = [];
  const account = user === null ? null : { meterType: "single", unitTarget: 200, ...user };
  function query(result) {
    return { select(fields) { selections.push(fields); return this; }, sort() { return this; },
      async lean() { return result; } };
  }
  t.mock.method(User, "findById", (id) => { queries.push(["user", id]); return query(account); });
  t.mock.method(DailyUsage, "find", (filter) => {
    queries.push(["daily", filter]);
    return query(records.filter((row) => row.date >= filter.date.$gte && row.date < filter.date.$lt));
  });
  t.mock.method(Prediction, "findOne", (filter) => { queries.push(["prediction", filter]); return query(prediction); });
  t.mock.method(ApplianceProfile, "findOne", (filter) => { queries.push(["profile", filter]); return query(profile); });
  t.mock.method(dashboardWeatherService, "currentWeather", async (location) => {
    weatherCalls.push(location);
    if (weather instanceof Error) throw weather;
    return weather;
  });
  return { queries, selections, weatherCalls };
}

function savedPrediction(user = {}, overrides = {}) {
  const period = resolveForecastPeriod(user.readingSchedule, now);
  return { predictedUnits: 300, modelVersion: "prophet-v1", updatedAt: new Date("2026-11-02T12:00:00Z"),
    projection: period,
    forecastContext: { periodKey: period.periodKey, scheduleKey: period.scheduleKey,
      weather: { location: user.weatherLocation ?? null } }, ...overrides };
}

test("new account retains unknown values; no city means no weather request", async (t) => {
  const { weatherCalls } = setup(t);
  const summary = await getSavingAssistantSummary("account-a", now);
  assert.equal(summary.usage.days.length, 7);
  assert.equal(summary.usage.startDate, "2026-10-27");
  assert.equal(summary.usage.endDate, "2026-11-02");
  assert.equal(summary.usage.completeDaysTotalUnits, null);
  assert.ok(summary.usage.days.every((day) => day.status === "missing" && day.recordedUnits === null));
  assert.equal(summary.prediction.status, "missing");
  assert.equal(summary.appliances.status, "missing");
  assert.equal(summary.weather.status, "no-city");
  assert.equal(weatherCalls.length, 0);
});

test("zero is recorded; partial days are not counted as whole days; today is excluded", async (t) => {
  setup(t, { records: [daily("2026-10-27", 0), daily("2026-10-28", 8),
    daily("2026-10-29", 6, 12), daily("2026-11-03", 99)] });
  const { usage } = await getSavingAssistantSummary("a", now);
  assert.equal(usage.completeDays, 2);
  assert.equal(usage.completeDaysTotalUnits, 8);
  assert.equal(usage.completeDaysAverageUnits, 4);
  assert.equal(usage.days[0].recordedUnits, 0);
  assert.equal(usage.days[2].status, "incomplete");
  assert.equal(usage.days[2].recordedUnits, 6);
});

test("duplicate legacy/Pakistan dates are excluded rather than double counted", async (t) => {
  setup(t, { records: [daily("2026-10-27"), { ...daily("2026-10-27"), date: new Date("2026-10-27T00:00:00Z") }] });
  const { usage } = await getSavingAssistantSummary("a", now);
  assert.equal(usage.days[0].status, "duplicate");
  assert.equal(usage.completeDaysTotalUnits, null);
});

for (const record of [daily("2026-10-27", -1), daily("2026-10-27", NaN),
  daily("2026-10-27", 1, 25), daily("2026-10-27", 1, 0), daily("2026-10-27", 1, 2.5)]) {
  test(`invalid daily record excluded: ${record.totalUnits}/${record.hoursLogged}`, async (t) => {
    setup(t, { records: [record] });
    assert.equal((await getSavingAssistantSummary("a", now)).usage.days[0].status, "invalid");
  });
}

test("all database reads scoped to requested account and selected fields exclude credentials", async (t) => {
  const { queries, selections } = setup(t, { user: { email: "PRIVATE", deviceApiKey: "PRIVATE" },
    profile: { acQty: 0, password: "PRIVATE", user: "PRIVATE" } });
  const summary = await getSavingAssistantSummary("account-b", now);
  assert.equal(queries[0][1], "account-b");
  for (const [, filter] of queries.slice(1)) assert.equal(filter.user, "account-b");
  assert.equal(queries[1][1].date.$gte.toISOString(), "2026-10-26T19:00:00.000Z");
  assert.equal(queries[1][1].date.$lt.toISOString(), "2026-11-02T19:00:00.000Z");
  assert.ok(selections.every((fields) => !/password|email|deviceApiKey|referenceNo/.test(fields)));
  assert.ok(!JSON.stringify(summary).includes("PRIVATE"));
  assert.ok(!JSON.stringify(summary).includes("account-b"));
});

test("no AC clears stale AC details; absent appliances remain valid", async (t) => {
  setup(t, { profile: { acQty: 0, fridgeQty: 0, acType: "Inverter", acInputWatts: 1500,
    acDailyHours: 4, ovenType: "None", geyserType: "None" } });
  const { details } = (await getSavingAssistantSummary("a", now)).appliances;
  assert.equal(details.acQty, 0);
  assert.equal(details.fridgeQty, 0);
  assert.equal(details.acInputWatts, null);
  assert.equal(details.acType, null);
  assert.equal(details.ovenType, "None");
});

test("one AC input preserves zero hours; invalid legacy values remain unknown", async (t) => {
  setup(t, { profile: { acQty: 3, acInputWatts: 1250, acDailyHours: 0, fridgeQty: -1,
    ovenType: "invented", washingMachineFreq: "3 times a week" } });
  const { details } = (await getSavingAssistantSummary("a", now)).appliances;
  assert.equal(details.acInputWatts, 1250);
  assert.equal(details.acDailyHours, 0);
  assert.equal(details.fridgeQty, null);
  assert.equal(details.ovenType, null);
  assert.equal(details.washingMachineFreq, "2-3 times a week");
});

test("current saved projection has explicit dates and snapshot timestamp", async (t) => {
  setup(t, { prediction: savedPrediction() });
  const summary = await getSavingAssistantSummary("a", now);
  assert.equal(summary.prediction.status, "available");
  assert.equal(summary.prediction.snapshot.period.startDate, "2026-11-01");
  assert.equal(summary.prediction.snapshot.freshness, "saved-snapshot-not-regenerated");
  assert.equal(summary.targets.unitTargetMatchesForecastPeriod, true);
});

test("changed city or schedule makes old prediction unavailable", async (t) => {
  setup(t, { user: { weatherLocation: city }, prediction: savedPrediction() });
  assert.deepEqual((await getSavingAssistantSummary("a", now)).prediction, { status: "outdated", snapshot: null });
});

test("reading-cycle forecast never inherits calendar-month unit target", async (t) => {
  const user = { readingSchedule: { lastConfirmedReadingDate: "2026-10-22", expectedDayFrom: 20, expectedDayTo: 24 } };
  setup(t, { user, prediction: savedPrediction(user) });
  const summary = await getSavingAssistantSummary("a", now);
  assert.equal(summary.prediction.snapshot.period.type, "reading-cycle");
  assert.equal(summary.targets.calendarMonthUnits, 200);
  assert.equal(summary.targets.unitTargetMatchesForecastPeriod, false);
});

test("monthly-history fallback does not claim to cover reading-cycle dates", async (t) => {
  setup(t, { prediction: savedPrediction({}, { modelVersion: "moving-average-v1", projection: null }) });
  const summary = await getSavingAssistantSummary("a", now);
  assert.equal(summary.prediction.snapshot.method, "monthly-history-average");
  assert.equal(summary.prediction.snapshot.period, null);
  assert.equal(summary.targets.unitTargetMatchesForecastPeriod, false);
});

for (const overrides of [{ predictedUnits: Infinity }, { predictedUnits: -1 }, { updatedAt: new Date("2026-12-01") }]) {
  test(`invalid prediction excluded: ${JSON.stringify(overrides)}`, async (t) => {
    setup(t, { prediction: savedPrediction({}, overrides) });
    assert.equal((await getSavingAssistantSummary("a", now)).prediction.status, "invalid");
  });
}

test("selected city weather supports zero temperature without coordinates in output", async (t) => {
  const { weatherCalls } = setup(t, { user: { weatherLocation: city } });
  const { weather } = await getSavingAssistantSummary("a", now);
  assert.equal(weather.status, "available");
  assert.equal(weather.current.temperatureC, 0);
  assert.equal(weather.current.kind, "current-conditions");
  assert.equal(weatherCalls[0].latitude, city.latitude);
  assert.ok(!JSON.stringify(weather).includes("latitude"));
});

for (const weather of [new Error("timeout"), { temperatureC: NaN },
  { temperatureC: 20, weatherCode: 0, observedAt: "2026-10-01T00:00:00Z" }]) {
  test(`weather failure/stale data preserves usage: ${String(weather)}`, async (t) => {
    setup(t, { user: { weatherLocation: city }, weather, records: [daily("2026-10-27", 5)] });
    const summary = await getSavingAssistantSummary("a", now);
    assert.equal(summary.weather.status, "unavailable");
    assert.equal(summary.usage.completeDaysTotalUnits, 5);
  });
}

test("unknown account stops before other reads; database errors are not disguised as missing data", async (t) => {
  const { queries } = setup(t, { user: null });
  await assert.rejects(getSavingAssistantSummary("missing", now), /account not found/);
  assert.equal(queries.length, 1);
  t.mock.method(User, "findById", () => { throw new Error("database unavailable"); });
  await assert.rejects(getSavingAssistantSummary("a", now), /database unavailable/);
});

for (const [instant, startDate, endDate] of [
  ["2026-12-31T19:00:00Z", "2026-12-25", "2026-12-31"],
  ["2024-02-29T19:00:00Z", "2024-02-23", "2024-02-29"],
  ["2026-11-02T18:59:59Z", "2026-10-26", "2026-11-01"],
]) {
  test(`seven-day window at Pakistan rollover ${instant}`, async (t) => {
    setup(t);
    const { usage } = await getSavingAssistantSummary("a", new Date(instant));
    assert.equal(usage.startDate, startDate);
    assert.equal(usage.endDate, endDate);
  });
}

test("invalid city is unavailable without falling back to hardcoded coordinates", async (t) => {
  const { weatherCalls } = setup(t, { user: { weatherLocation: { ...city, latitude: NaN } } });
  assert.equal((await getSavingAssistantSummary("a", now)).weather.status, "invalid-location");
  assert.equal(weatherCalls.length, 0);
});

test("recorded all-zero day totals remain zero; invalid targets stay unknown", async (t) => {
  setup(t, { records: [daily("2026-10-27", 0)], user: { unitTarget: -3, budgetGoal: Infinity } });
  const summary = await getSavingAssistantSummary("a", now);
  assert.equal(summary.usage.completeDaysTotalUnits, 0);
  assert.equal(summary.usage.completeDaysAverageUnits, 0);
  assert.equal(summary.targets.calendarMonthUnits, null);
  assert.equal(summary.targets.billBudgetRupees, null);
});

test("combined appliance profile survives summary and supplies Module 2 options", async (t) => {
  setup(t, { profile: { acQty: 2, acType: "Inverter", acInputWatts: 1000, acDailyHours: 4,
    fridgeQty: 1, ovenType: "Both", waterPumpHours: "1-2 Hours", geyserType: "Electric",
    washingMachineFreq: "Daily", occupancy: "Occupied" } });
  const summary = await getSavingAssistantSummary("a", now);
  const details = summary.appliances.details;
  assert.equal(details.geyserType, "Electric");
  assert.equal(details.ovenType, "Both");
  assert.equal(details.waterPumpHours, "1-2 Hours");
  assert.equal(details.washingMachineFreq, "Daily");
  assert.equal(details.occupancy, "Occupied");
  const { actions } = buildSavingOptions(summary);
  for (const appliance of ["ac", "fridge", "oven", "microwave", "geyser", "water-pump", "washing-machine"]) {
    assert.ok(actions.some((action) => action.appliance === appliance), appliance);
  }
  assert.equal(actions.find((action) => action.id === "ac-reduce-30").saving.estimatedUnitsPerDay, 0.5);
  const message = await createGeminiSavingAssistant({ enabled: false,
    http: { post: () => assert.fail("No Gemini call expected") } }).generate(summary, now);
  assert.equal(message.source, "fallback");
  assert.ok(actions.some((action) => action.id === message.actionId));
});

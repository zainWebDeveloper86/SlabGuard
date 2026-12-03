import assert from "node:assert/strict";
import test from "node:test";
import axios from "axios";
import DailyUsage from "../models/dailyUsage.model.js";
import { createForecastWeatherService } from "../services/forecastWeather.service.js";
import { predictCurrentMonthProjection } from "../services/predictionEngine.service.js";
import { isCurrentPrediction, resolveForecastPeriod } from "../utils/forecastPeriod.js";

const city = { id: 1, name: "Sahiwal", countryCode: "PK", latitude: 30.67, longitude: 73.1 };
const now = new Date("2026-10-20T12:00:00+05:00");
function response(start, end, temp = 25) {
  const time = [];
  for (let ds = new Date(start); ds <= new Date(end); ds.setUTCDate(ds.getUTCDate() + 1)) {
    time.push(ds.toISOString().slice(0, 10));
  }
  return { data: { daily: { time, temperature_2m_mean: time.map(() => temp) } } };
}
const range = { historyDates: ["2026-10-01", "2026-10-19"],
  targetDates: ["2026-10-20", "2026-11-30"], now };

test("selected coordinates, Pakistan dates, archive/recent split and 16-day horizon", async () => {
  const calls = [];
  const service = createForecastWeatherService({ http: { get: async (url, options) => {
    calls.push({ url, ...options });
    return response(options.params.start_date, options.params.end_date, 0);
  } } });
  const result = await service.temperatures(city, { ...range,
    targetDates: [...range.targetDates, "2026-11-04", "2026-11-05"] });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes("archive-api"));
  assert.equal(calls[0].params.end_date, "2026-10-01");
  assert.equal(calls[1].params.start_date, "2026-10-19");
  assert.equal(calls[1].params.end_date, "2026-11-04");
  for (const call of calls) {
    assert.equal(call.params.latitude, city.latitude);
    assert.equal(call.params.longitude, city.longitude);
    assert.equal(call.params.timezone, "Asia/Karachi");
    assert.equal(call.timeout, 5000);
  }
  assert.equal(result.points.get("2026-10-20"), 0);
  assert.equal(result.points.has("2026-11-05"), false);
});

test("no city or invalid city makes no upstream call", async () => {
  const service = createForecastWeatherService({ http: { get: () => assert.fail("unexpected HTTP") } });
  for (const location of [null, undefined, {}, { ...city, latitude: NaN }]) {
    const result = await service.temperatures(location, range);
    assert.equal(result.location, null);
    assert.equal(result.points.size, 0);
  }
});

test("cache shares identical requests but isolates city coordinates and expires", async () => {
  let requests = 0, time = 0;
  const service = createForecastWeatherService({ clock: () => time, http: { get: async (_url, { params }) => {
    requests++;
    return response(params.start_date, params.end_date);
  } } });
  await Promise.all([service.temperatures(city, range), service.temperatures(city, range)]);
  assert.equal(requests, 2);
  await service.temperatures(city, range);
  assert.equal(requests, 2);
  await service.temperatures({ ...city, longitude: 74 }, range);
  assert.equal(requests, 4);
  time = 600000;
  await service.temperatures(city, range);
  assert.equal(requests, 6);
});

for (const malformed of [null, {}, { time: ["2026-10-01"], temperature_2m_mean: [] },
  { time: ["2026-10-01"], temperature_2m_mean: [Infinity] },
  { time: ["2026-10-01", "2026-10-01"], temperature_2m_mean: [1, 2] },
  { time: ["2026-02-30"], temperature_2m_mean: [2] }]) {
  test(`invalid provider response safely leaves temperatures unavailable: ${JSON.stringify(malformed)}`, async () => {
    const service = createForecastWeatherService({ http: { get: async () => ({ data: { daily: malformed } }) } });
    assert.equal((await service.temperatures(city, range)).points.size, 0);
  });
}

test("archive failure preserves recent weather; failed requests can retry", async () => {
  let fail = true;
  const service = createForecastWeatherService({ http: { get: async (url, { params }) => {
    if (url.includes("archive-api") && fail) throw new Error("timeout");
    return response(params.start_date, params.end_date);
  } } });
  const first = await service.temperatures(city, range);
  assert.equal(first.points.has("2026-10-01"), false);
  assert.equal(first.points.get("2026-10-20"), 25);
  fail = false;
  assert.equal((await service.temperatures(city, range)).points.get("2026-10-01"), 25);
});

test("null provider temperatures remain missing, not zero", async () => {
  const service = createForecastWeatherService({ http: { get: async (_url, { params }) =>
    response(params.start_date, params.end_date, null) } });
  assert.equal((await service.temperatures(city, range)).points.size, 0);
});

for (const fail of [false, true]) {
  test(`engine uses selected-city weather, never legacy avgTemp; outage=${fail}`, async (t) => {
    const records = Array.from({ length: 10 }, (_, i) => ({
      date: new Date(`2026-10-${String(i + 1).padStart(2, "0")}T00:00:00+05:00`),
      totalUnits: 3, hoursLogged: 24, avgTemp: 999,
    }));
    t.mock.method(DailyUsage, "find", () => ({ sort: async () => records }));
    t.mock.method(axios, "get", async (_url, { params }) => {
      assert.equal(params.latitude, city.latitude);
      if (fail) throw new Error("offline");
      return response(params.start_date, params.end_date, 0);
    });
    let body;
    t.mock.method(axios, "post", async (_url, request) => {
      body = request;
      return { data: { forecast: response(request.forecast_start, request.forecast_end).data.daily.time
        .map((ds) => ({ ds, yhat: 3, yhat_lower: 2, yhat_upper: 4 })),
      modelVersion: "prophet-v1", usedTemperatureRegressor: !fail } };
    });
    // Distinct coordinates prevent the production service's cache from
    // hiding the offline request in the second test.
    const result = await predictCurrentMonthProjection("user", now, {}, { ...city, longitude: fail ? 74 : 73.1 });
    assert.ok(result);
    assert.ok(body.history.every((point) => point.temp === (fail ? null : 0)));
    assert.equal(body.temperatures.length, fail ? 0 : 31);
    assert.equal(result.weatherContext.location.name, "Sahiwal");
  });
}

test("changing or clearing the city makes a saved daily forecast stale", () => {
  const period = resolveForecastPeriod({}, now);
  const prediction = { projection: period, forecastContext: { ...period, weather: { location: city } } };
  assert.equal(isCurrentPrediction(prediction, {}, now, city), true);
  assert.equal(isCurrentPrediction(prediction, {}, now, { ...city, longitude: 74 }), false);
  assert.equal(isCurrentPrediction(prediction, {}, now, null), false);
  delete prediction.forecastContext.weather;
  assert.equal(isCurrentPrediction(prediction, {}, now, city), false);
});

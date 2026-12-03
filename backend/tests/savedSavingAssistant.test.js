import assert from "node:assert/strict";
import test from "node:test";
import SavingAssistant from "../models/savingAssistant.model.js";
import AssistantQuota from "../models/assistantQuota.model.js";
import { createSavedSavingAssistant, savingAssistantStore } from "../services/savedSavingAssistant.service.js";

function fixture(settings = {}) {
  let time = new Date("2026-11-04T12:00:00+05:00"), calls = 0;
  const records = new Map(), quotas = new Map(), inputs = new Map();
  const store = {
    async read(id) { return records.get(id); },
    async acquire(id, token, now) {
      const row = records.get(id) || {};
      if (row.until > now.getTime()) return false;
      records.set(id, { ...row, token, until: now.getTime() + 30000 }); return true;
    },
    async save(id, token, now, fields) {
      const row = records.get(id);
      if (row.token !== token || row.until <= now.getTime()) return false;
      Object.assign(row, fields); return true;
    },
    async release(id, token) { const row = records.get(id); if (row?.token === token) row.until = 0; },
    async reserve(key, limit) {
      const count = quotas.get(key) || 0;
      if (count >= limit) return false;
      quotas.set(key, count + 1); return true;
    },
  };
  const options = { store, clock: () => time, enabled: true, apiKey: "fake",
    loadSummary: async (id) => inputs.get(id) || { prediction: { status: "missing" },
      appliances: { status: "missing" }, targets: {} },
    generate: async (summary) => { calls++; return { message: `summary ${summary.targets?.calendarMonthUnits ?? 0}`,
      source: "gemini", reason: null, actionId: "test", generatedAt: time.toISOString() }; }, ...settings };
  return { options, store, inputs, records, quotas, calls: () => calls,
    setTime(value) { time = new Date(value); }, client: createSavedSavingAssistant(options) };
}

test("same user/data/day reloads persisted message even in another service instance", async () => {
  const f = fixture();
  const first = await f.client.getMessage("a");
  const second = await createSavedSavingAssistant(f.options).getMessage("a");
  assert.equal(first.cached, false); assert.equal(second.cached, true);
  assert.equal(second.message, first.message); assert.equal(f.calls(), 1);
});

test("five concurrent accounts retain separate saved messages and obey global minute cap", async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) f.inputs.set(`u${i}`, { targets: { calendarMonthUnits: i } });
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) => f.client.getMessage(`u${i}`)));
  assert.equal(results.filter((r) => r.source === "gemini").length, 3);
  assert.equal(results.filter((r) => r.reason === "application-limit").length, 2);
  for (let i = 0; i < 3; i++) assert.equal(results[i].message, `summary ${i}`);
  assert.equal(f.records.size, 5); assert.equal(f.calls(), 3);
});

test("simultaneous same-user calls make one generation; busy caller gets fresh local fallback", async () => {
  let finish, calls = 0;
  const f = fixture({ generate: async () => { calls++; return new Promise((resolve) => { finish = resolve; }); } });
  const first = f.client.getMessage("a");
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  const busy = await createSavedSavingAssistant(f.options).getMessage("a");
  assert.equal(busy.reason, "generation-in-progress"); assert.equal(calls, 1);
  finish({ message: "done", source: "gemini" }); await first;
  assert.equal((await f.client.getMessage("a")).message, "done");
});

test("changed profile/target/forecast invalidates; daily allowance survives invalidations", async () => {
  const f = fixture();
  await f.client.getMessage("a");
  f.inputs.set("a", { targets: { calendarMonthUnits: 100 } });
  assert.equal((await f.client.getMessage("a")).message, "summary 100");
  f.inputs.set("a", { targets: { calendarMonthUnits: 200 }, appliances: { status: "missing" } });
  assert.equal((await f.client.getMessage("a")).reason, "application-limit");
  assert.equal(f.calls(), 2);
  assert.equal((await f.client.getMessage("a")).cached, true);
});

test("Pakistan midnight starts a new daily snapshot and allowance", async () => {
  const f = fixture();
  f.setTime("2026-11-04T18:59:59Z"); await f.client.getMessage("a");
  f.setTime("2026-11-04T19:00:00Z");
  assert.equal((await f.client.getMessage("a")).cached, false);
  assert.equal(f.calls(), 2);
});

test("current weather/time fluctuations do not churn cache; city and prediction changes do", async () => {
  const f = fixture();
  const input = { generatedAt: "old", weather: { city: { name: "A" }, current: { temperatureC: 20 } } };
  f.inputs.set("a", input); await f.client.getMessage("a");
  input.generatedAt = "new"; input.weather.current.temperatureC = 21;
  assert.equal((await f.client.getMessage("a")).cached, true);
  input.weather.city.name = "B";
  assert.equal((await f.client.getMessage("a")).cached, false);
  input.prediction = { status: "outdated" };
  assert.equal((await f.client.getMessage("a")).reason, "application-limit");
});

test("no key/disabled mode persists fallback without reserving provider quota", async () => {
  for (const settings of [{ enabled: false }, { apiKey: "" }]) {
    const f = fixture(settings);
    assert.equal((await f.client.getMessage("a")).source, "fallback");
    assert.equal((await f.client.getMessage("a")).cached, true);
    assert.equal(f.calls(), 0); assert.equal(f.quotas.size, 0);
  }
});

test("provider fallback is saved rather than retried on every refresh", async () => {
  let calls = 0;
  const f = fixture({ generate: async () => { calls++; return { source: "fallback", reason: "timeout", message: "local" }; } });
  assert.equal((await f.client.getMessage("a")).reason, "timeout");
  assert.equal((await f.client.getMessage("a")).cached, true); assert.equal(calls, 1);
});

test("lease expiry cannot save an older response and expired lock can be reacquired", async () => {
  const f = fixture({ generate: async () => {
    f.setTime("2026-11-04T12:01:00+05:00"); return { message: "old", source: "gemini" };
  } });
  assert.equal((await f.client.getMessage("a")).reason, "generation-expired");
  assert.equal(f.records.get("a").message, undefined);
  const replacement = createSavedSavingAssistant({ ...f.options, generate: async () => ({ message: "new" }) });
  assert.equal((await replacement.getMessage("a")).message, "new");
});

test("storage failure prevents uncounted provider calls", async () => {
  const f = fixture();
  f.store.reserve = async () => { throw new Error("database down"); };
  await assert.rejects(f.client.getMessage("a"), /database down/);
  assert.equal(f.calls(), 0); assert.equal(f.records.get("a").until, 0);
});

test("real store uses atomic conditional increments and owner-token writes", async (t) => {
  t.mock.method(AssistantQuota, "updateOne", async () => ({}));
  t.mock.method(AssistantQuota, "findOneAndUpdate", async (filter, update, options) => {
    assert.deepEqual(filter, { _id: "global", attempts: { $lt: 3 } });
    assert.deepEqual(update, { $inc: { attempts: 1 } }); assert.equal(options.new, true); return {};
  });
  assert.equal(await savingAssistantStore.reserve("global", 3, new Date()), true);
  t.mock.method(SavingAssistant, "updateOne", async (filter) => {
    assert.equal(filter._id, "a"); assert.equal(filter.leaseToken, "token");
    assert.ok(filter.leaseUntil.$gt instanceof Date); return { matchedCount: 0 };
  });
  assert.equal(await savingAssistantStore.save("a", "token", new Date(), {}), false);
});

test("global daily cap is shared across accounts and cannot be bypassed by waiting a minute", async () => {
  const f = fixture();
  for (let i = 0; i < 21; i++) {
    f.setTime(new Date(Date.UTC(2026, 10, 4, 7, i)).toISOString());
    const result = await f.client.getMessage(`account-${i}`);
    assert.equal(result.source, i < 20 ? "gemini" : "fallback");
    if (i === 20) assert.equal(result.reason, "application-limit");
  }
  assert.equal(f.calls(), 20);
});

test("generation exception releases lease; attempts are not refunded", async () => {
  const f = fixture({ generate: async () => { throw new Error("unexpected failure"); } });
  await assert.rejects(f.client.getMessage("a"), /unexpected failure/);
  assert.equal(f.records.get("a").until, 0);
  assert.equal(f.quotas.get("user:a:2026-11-04"), 1);
});

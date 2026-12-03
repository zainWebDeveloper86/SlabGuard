import assert from "node:assert/strict";
import test from "node:test";
import ApplianceProfile from "../models/applianceProfile.model.js";
import { saveApplianceProfile, getMyApplianceProfile } from "../controllers/applianceProfile.controller.js";

function invoke(handler, user, body) {
  return new Promise((resolve) => {
    const res = { status(status) { this.code = status; return this; },
      json(data) { resolve({ status: this.code, data }); } };
    handler({ user: { _id: user }, body }, res, (error) => resolve({ error }));
  });
}

test("save/reload preserves zeros and None options, and isolates accounts", async (t) => {
  const profiles = new Map();
  t.mock.method(ApplianceProfile, "findOneAndUpdate", async (filter, update, options) => {
    assert.equal(options.runValidators, true);
    assert.equal(options.upsert, true);
    const result = { ...profiles.get(filter.user), ...update.$set, user: filter.user };
    profiles.set(filter.user, result);
    return result;
  });
  t.mock.method(ApplianceProfile, "findOne", async (filter) => profiles.get(filter.user) ?? null);
  const none = { acQty: 0, fridgeQty: 0, ovenType: "None", geyserType: "None",
    waterPumpHours: "None", washingMachineFreq: "None", consentToAlerts: false };
  assert.equal((await invoke(saveApplianceProfile, "a", none)).status, 200);
  await invoke(saveApplianceProfile, "b", { acQty: 2, fridgeQty: 3 });
  assert.deepEqual((await invoke(getMyApplianceProfile, "a")).data.profile, { ...none, user: "a" });
  assert.equal((await invoke(getMyApplianceProfile, "b")).data.profile.fridgeQty, 3);
  assert.equal((await invoke(getMyApplianceProfile, "missing")).data.hasProfile, false);
});

test("partial saves do not overwrite other fields; legacy frequency is canonicalized", async (t) => {
  let stored = { acQty: 2, fridgeQty: 0, ovenType: "None" };
  t.mock.method(ApplianceProfile, "findOneAndUpdate", async (_filter, update) => {
    stored = { ...stored, ...update.$set };
    return stored;
  });
  const result = await invoke(saveApplianceProfile, "a", { washingMachineFreq: "3 times a week" });
  assert.equal(result.data.profile.washingMachineFreq, "2-3 times a week");
  assert.equal(stored.acQty, 2);
  assert.equal(stored.fridgeQty, 0);
});

for (const field of ["acQty", "fridgeQty"]) {
  for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2", "", null, true, {}]) {
    test(`rejects invalid ${field}: ${String(value)} before any write`, async (t) => {
      t.mock.method(ApplianceProfile, "findOneAndUpdate", () => assert.fail("Unexpected DB write"));
      const result = await invoke(saveApplianceProfile, "a", { [field]: value });
      assert.equal(result.error.statusCode, 400);
      assert.match(result.error.message, /non-negative whole number/);
    });
  }
}

for (const body of [null, [], {}, "profile", { acTonnage: 0 }, { acTonnage: -1 },
  { acTonnage: Infinity }, { acTonnage: "1.5" }, { acType: "other" }, { ovenType: "other" },
  { waterPumpHours: "other" }, { washingMachineFreq: "other" }, { geyserType: "other" },
  { occupancy: "other" }, { consentToAlerts: "false" }, { consentToAlerts: 1 }, { user: "b" }]) {
  test(`rejects invalid profile payload: ${JSON.stringify(body)}`, async (t) => {
    t.mock.method(ApplianceProfile, "findOneAndUpdate", () => assert.fail("Unexpected DB write"));
    assert.equal((await invoke(saveApplianceProfile, "a", body)).error.statusCode, 400);
  });
}

test("model validates whole counts, positive tonnage and enumerated options without a database", async () => {
  const user = "507f1f77bcf86cd799439011";
  const valid = new ApplianceProfile({ user, acQty: 0, fridgeQty: 0, acTonnage: 1,
    waterPumpHours: "None", washingMachineFreq: "None" });
  await valid.validate();
  for (const body of [{ acQty: -1 }, { fridgeQty: 0.5 }, { acTonnage: 0 }, { waterPumpHours: "invalid" }]) {
    await assert.rejects(new ApplianceProfile({ user, ...body }).validate());
  }
  const defaults = new ApplianceProfile({ user });
  assert.equal(defaults.ovenType, "None");
  assert.equal(defaults.washingMachineFreq, "2-3 times a week");
});

test("database failure is forwarded, without a success response", async (t) => {
  const failure = new Error("mock database failure");
  t.mock.method(ApplianceProfile, "findOneAndUpdate", async () => { throw failure; });
  assert.equal((await invoke(saveApplianceProfile, "a", { acQty: 1 })).error, failure);
});

test("one-AC details save, reload and clear without being multiplied by AC quantity", async (t) => {
  const profiles = new Map();
  t.mock.method(ApplianceProfile, "findOneAndUpdate", async ({ user }, { $set }) => {
    const profile = { ...profiles.get(user), ...$set };
    profiles.set(user, profile);
    return profile;
  });
  t.mock.method(ApplianceProfile, "findOne", async ({ user }) => profiles.get(user) ?? null);
  await invoke(saveApplianceProfile, "a", { acQty: 3, acInputWatts: 1500.5, acDailyHours: 6.5 });
  await invoke(saveApplianceProfile, "b", { acQty: 1, acInputWatts: 900, acDailyHours: 0 });
  const a = (await invoke(getMyApplianceProfile, "a")).data.profile;
  assert.equal(a.acInputWatts, 1500.5);
  assert.equal(a.acDailyHours, 6.5);
  assert.equal((await invoke(getMyApplianceProfile, "b")).data.profile.acDailyHours, 0);
  await invoke(saveApplianceProfile, "a", { fridgeQty: 0 });
  assert.equal(profiles.get("a").acInputWatts, 1500.5); // Older/partial clients preserve the details.
  await invoke(saveApplianceProfile, "a", { acInputWatts: null, acDailyHours: null });
  assert.equal(profiles.get("a").acInputWatts, null);
  assert.equal(profiles.get("a").acDailyHours, null);
  assert.equal(profiles.get("b").acInputWatts, 900);
});

for (const [field, values] of [
  ["acInputWatts", [0, -1, Infinity, NaN, "1500", "", true, {}]],
  ["acDailyHours", [-0.1, 24.1, Infinity, NaN, "6", "", true, {}]],
]) {
  for (const value of values) {
    test(`rejects invalid optional ${field}: ${String(value)}`, async (t) => {
      t.mock.method(ApplianceProfile, "findOneAndUpdate", () => assert.fail("Unexpected DB write"));
      assert.equal((await invoke(saveApplianceProfile, "a", { [field]: value })).error.statusCode, 400);
    });
  }
}

test("optional details default to unknown; model accepts 0/24 hours and rejects invalid values", async () => {
  const user = "507f1f77bcf86cd799439011";
  const defaults = new ApplianceProfile({ user });
  assert.equal(defaults.acInputWatts, null);
  assert.equal(defaults.acDailyHours, null);
  for (const hours of [null, 0, 0.5, 24]) {
    await new ApplianceProfile({ user, acInputWatts: 1500, acDailyHours: hours }).validate();
  }
  for (const body of [{ acInputWatts: 0 }, { acInputWatts: -1 }, { acDailyHours: -1 }, { acDailyHours: 25 }]) {
    await assert.rejects(new ApplianceProfile({ user, ...body }).validate());
  }
});

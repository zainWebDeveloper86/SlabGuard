import assert from "node:assert/strict";
import test from "node:test";
import { buildSavingOptions } from "../services/savingOptions.service.js";

function summary(profile = null) {
  return {
    appliances: { status: profile ? "available" : "missing", details: profile },
    prediction: { status: "available", snapshot: { predictedUnits: 350, method: "daily-projection",
      period: { type: "calendar-month", startDate: "2026-11-01", endDate: "2026-11-30" },
      savedAt: "2026-11-04T00:00:00Z" } },
    targets: { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true },
  };
}
const ac = { acQty: 1, acInputWatts: 1000, acDailyHours: 4, acDetailsScope: "one-ac-user-entered" };

for (const [units, status, difference] of [[350, "over", 50], [300, "equal", 0], [250, "under", -50],
  [0, "under", -300], [300.25, "over", 0.25]]) {
  test(`target comparison ${units}: ${status}`, () => {
    const input = summary();
    input.prediction.snapshot.predictedUnits = units;
    const result = buildSavingOptions(input).targetComparison;
    assert.equal(result.status, status);
    assert.equal(result.differenceUnits, difference);
    assert.equal(result.unitsAboveTarget, Math.max(0, difference));
  });
}

for (const status of ["missing", "outdated", "invalid"]) {
  test(`${status} forecast cannot produce a comparison`, () => {
    const input = summary();
    input.prediction.status = status;
    assert.equal(buildSavingOptions(input).targetComparison.reason, "no-current-prediction");
  });
}

for (const value of [null, 0, -1, NaN, Infinity, "300"]) {
  test(`invalid target ${String(value)}`, () => {
    const input = summary();
    input.targets.calendarMonthUnits = value;
    assert.equal(buildSavingOptions(input).targetComparison.reason, "no-valid-unit-target");
  });
}

test("reading cycles and monthly fallback cannot inherit a calendar target", () => {
  const input = summary();
  input.prediction.snapshot.period.type = "reading-cycle";
  assert.equal(buildSavingOptions(input).targetComparison.reason, "period-mismatch");
  input.prediction.snapshot.method = "monthly-history-average";
  input.prediction.snapshot.period = null;
  assert.equal(buildSavingOptions(input).targetComparison.reason, "period-mismatch");
});

test("explicit mismatch and invalid prediction values are rejected", () => {
  const input = summary();
  input.targets.unitTargetMatchesForecastPeriod = false;
  assert.equal(buildSavingOptions(input).targetComparison.reason, "period-mismatch");
  input.targets.unitTargetMatchesForecastPeriod = true;
  input.prediction.snapshot.predictedUnits = Infinity;
  assert.equal(buildSavingOptions(input).targetComparison.reason, "invalid-predicted-units");
});

test("AC choices calculate known examples for one AC even when quantity is three", () => {
  const { actions, limits } = buildSavingOptions(summary({ ...ac, acQty: 3 }));
  assert.deepEqual(actions.filter((action) => action.saving).map((action) => action.saving.estimatedUnitsPerDay), [0.25, 0.5, 1]);
  assert.ok(actions.filter((action) => action.saving).every((action) => action.saving.scope === "one-ac"));
  assert.equal(limits.alternativeSavingsAdditive, false);
  assert.equal(limits.targetAchievementGuaranteed, false);
});

for (const [acQty, phrase] of [[1, "your AC"], [2, "one of your 2 ACs"], [3, "one of your 3 ACs"]]) {
  test(`quantity ${acQty} changes wording, not one-AC savings`, () => {
    const { actions } = buildSavingOptions(summary({ ...ac, acQty, acInputWatts: 1200, acDailyHours: 8 }));
    const reductions = actions.filter((action) => action.saving);
    assert.deepEqual(reductions.map((action) => action.saving.estimatedUnitsPerDay), [0.3, 0.6, 1.2]);
    for (const action of reductions) {
      assert.equal(action.message, `If comfortable, use ${phrase} ${action.saving.reductionMinutesPerDay} minutes less per day.`);
      assert.equal(action.saving.acQuantityContext, acQty);
      assert.equal(action.saving.scope, "one-ac");
    }
  });
}

for (const acQty of [0, -1, null, undefined, 1.5, "2", Infinity, NaN]) {
  test(`zero/invalid quantity ${String(acQty)} cannot suggest AC use reductions`, () => {
    const { actions } = buildSavingOptions(summary({ ...ac, acQty }));
    assert.ok(actions.every((action) => action.appliance !== "ac"));
  });
}

for (const [hours, minutes] of [[0, []], [0.1, []], [0.25, []], [0.49, []],
  [0.5, [15]], [0.99, [15]], [1, [15, 30]], [1.99, [15, 30]], [2, [15, 30, 60]]]) {
  test(`AC reductions leave at least half of entered ${hours} hours`, () => {
    const { actions } = buildSavingOptions(summary({ ...ac, acDailyHours: hours }));
    assert.deepEqual(actions.filter((action) => action.saving).map((action) => action.saving.reductionMinutesPerDay), minutes);
    if (hours === 0) assert.ok(actions.every((action) => action.appliance !== "ac"));
  });
}

for (const invalid of [{ acInputWatts: null }, { acInputWatts: -1 }, { acInputWatts: Infinity },
  { acDailyHours: null }, { acDailyHours: 25 }, { acDailyHours: -1 }, { acDetailsScope: null }]) {
  test(`unknown/invalid AC input has no numeric saving ${JSON.stringify(invalid)}`, () => {
    assert.ok(buildSavingOptions(summary({ ...ac, ...invalid })).actions.every((action) => action.saving === null));
  });
}

test("no AC still supports all other eligible appliances without invented units", () => {
  const input = summary({ acQty: 0, fridgeQty: 2, ovenType: "Both", geyserType: "Electric",
    waterPumpHours: "More than 2 Hours", washingMachineFreq: "Daily" });
  const { actions } = buildSavingOptions(input);
  assert.ok(actions.every((action) => action.appliance !== "ac" && action.saving === null));
  assert.deepEqual(new Set(actions.map((action) => action.appliance)),
    new Set(["geyser", "oven", "microwave", "water-pump", "washing-machine", "household", "fridge"]));
});

for (const geyserType of ["Gas", "Solar", "None", null, "invalid"]) {
  test(`no electric-geyser tip for ${geyserType}`, () => {
    assert.ok(buildSavingOptions(summary({ geyserType })).actions.every((action) => action.appliance !== "geyser"));
  });
}

test("missing profile or all absent appliances still receives general guidance", () => {
  for (const input of [summary(), summary({ acQty: 0, fridgeQty: 0, ovenType: "None",
    geyserType: "None", waterPumpHours: "None", washingMachineFreq: "None" })]) {
    assert.deepEqual(buildSavingOptions(input).actions.map((action) => action.appliance), ["household"]);
  }
});

test("oven/microwave types do not imply ownership of the other", () => {
  for (const ovenType of ["Microwave", "Electric Oven (OTG)", "None"]) {
    const appliances = buildSavingOptions(summary({ ovenType })).actions.map((action) => action.appliance);
    assert.equal(appliances.includes("oven"), ovenType === "Electric Oven (OTG)");
    assert.equal(appliances.includes("microwave"), ovenType === "Microwave");
  }
});

test("empty home avoids normal-use reductions and retains safe fridge guidance", () => {
  const { actions } = buildSavingOptions(summary({ ...ac, occupancy: "Empty", fridgeQty: 1,
    geyserType: "Electric", washingMachineFreq: "Daily" }));
  assert.deepEqual(actions.map((action) => action.id), ["empty-home", "fridge-seals"]);
  assert.ok(actions.every((action) => action.saving === null));
});

test("input is unchanged; usage/weather do not invent appliance causes or rupee savings", () => {
  const input = summary(ac);
  input.weather = { status: "available", current: { temperatureC: 45 } };
  input.usage = { completeDaysAverageUnits: 0 };
  const original = structuredClone(input);
  const output = buildSavingOptions(input);
  assert.deepEqual(input, original);
  assert.equal(output.limits.applianceConsumptionMeasured, false);
  assert.equal(output.limits.rupeeSavingsCalculated, false);
  assert.ok(output.actions.every((action) => !/Rs\.|guaranteed|caused/.test(action.message)));
});

test("invalid summary fails clearly", () => {
  for (const input of [null, undefined, [], "invalid"]) assert.throws(() => buildSavingOptions(input), /summary/);
});

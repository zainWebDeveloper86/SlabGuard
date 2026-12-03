const nonNegative = (value) => Number.isFinite(value) && value >= 0;
const round = (value) => Number(value.toFixed(4));

function compareTarget(summary) {
  const forecast = summary.prediction;
  const target = summary.targets?.calendarMonthUnits;
  if (forecast?.status !== "available") {
    return { status: "unavailable", reason: "no-current-prediction" };
  }
  if (!nonNegative(target) || target === 0) {
    return { status: "unavailable", reason: "no-valid-unit-target" };
  }
  const snapshot = forecast.snapshot;
  if (!summary.targets.unitTargetMatchesForecastPeriod ||
      snapshot?.method !== "daily-projection" || snapshot.period?.type !== "calendar-month") {
    return { status: "unavailable", reason: "period-mismatch" };
  }
  if (!nonNegative(snapshot.predictedUnits)) {
    return { status: "unavailable", reason: "invalid-predicted-units" };
  }
  const difference = round(snapshot.predictedUnits - target);
  return {
    status: difference > 0 ? "over" : difference < 0 ? "under" : "equal",
    predictedUnits: snapshot.predictedUnits, targetUnits: target,
    differenceUnits: difference,
    unitsAboveTarget: Math.max(0, difference),
    period: { ...snapshot.period }, savedAt: snapshot.savedAt,
    basis: "saved-forecast-estimate",
  };
}

function acReductionOptions(profile) {
  const watts = profile.acInputWatts;
  const hours = profile.acDailyHours;
  const acQty = profile.acQty;
  if (!Number.isSafeInteger(acQty) || acQty <= 0 ||
      profile.acDetailsScope !== "one-ac-user-entered" ||
      !nonNegative(watts) || watts === 0 || !nonNegative(hours) || hours > 24) return [];
  const acPhrase = acQty > 1 ? `one of your ${acQty} ACs` : "your AC";
  // Practical limit: leave at least half the entered use. This is a design
  // choice, not a measured optimum. Alternatives describe ONE AC, not additive savings.
  return [15, 30, 60].filter((minutes) => minutes / 60 <= hours * 0.5).flatMap((minutes) => {
    const units = watts / 1000 * (minutes / 60);
    if (!Number.isFinite(units) || round(units) <= 0) return [];
    return [{
      id: `ac-reduce-${minutes}`, appliance: "ac",
      message: `If comfortable, use ${acPhrase} ${minutes} minutes less per day.`,
      saving: {
        estimatedUnitsPerDay: round(units), reductionMinutesPerDay: minutes,
        inputWatts: watts, enteredDailyHours: hours, scope: "one-ac",
        acQuantityContext: acQty,
        basis: "user-entered-power-times-reduced-hours",
        assumption: "constant-input-power; actual AC consumption can vary",
      },
      alternativeGroup: "one-ac-usage-reduction",
    }];
  });
}

/** Pure calculation: consumes Module 1's summary; no database, HTTP or LLM calls. */
export function buildSavingOptions(summary) {
  if (!summary || typeof summary !== "object" || Array.isArray(summary)) {
    throw new Error("Provide the saving assistant summary");
  }
  const actions = [];
  const addTip = (id, appliance, message) => actions.push({ id, appliance, message, saving: null });
  const profile = summary.appliances?.status === "available" ? summary.appliances.details : null;

  if (profile?.occupancy === "Empty") {
    // Avoid suggesting changes to a daily routine when the user says the home is empty.
    addTip("empty-home", "household", "Check that unnecessary lights and fans are off while the home is empty; keep essential equipment running.");
  } else {
    if (Number.isSafeInteger(profile?.acQty) && profile.acQty > 0) {
      const reductions = acReductionOptions(profile);
      actions.push(...reductions);
      // Missing hours are unknown; entered zero means no AC use to reduce.
      if (!reductions.length && profile.acDailyHours !== 0) {
        addTip("ac-unused-rooms", "ac", "When using AC, cool occupied rooms and keep doors and windows closed.");
      }
    }
    if (profile?.geyserType === "Electric") {
      addTip("electric-geyser", "geyser", "Limit unnecessary electric water-heating time to when hot water is needed, following the appliance instructions.");
    }
    if (["Electric Oven (OTG)", "Both"].includes(profile?.ovenType)) {
      addTip("oven-batch", "oven", "Where practical, cook compatible dishes together to avoid repeated oven heating.");
    }
    if (["Microwave", "Both"].includes(profile?.ovenType)) {
      addTip("microwave-use", "microwave", "For suitable small portions, use the microwave instead of heating a larger oven, if available.");
    }
    if (["Less than 1 Hour", "1-2 Hours", "More than 2 Hours"].includes(profile?.waterPumpHours)) {
      addTip("pump-overflow", "water-pump", "Monitor tank filling and stop unnecessary pump running to avoid overflow.");
    }
    if (["1 time a week", "2-3 times a week", "4-5 times a week", "Daily"].includes(profile?.washingMachineFreq)) {
      addTip("washing-loads", "washing-machine", "Combine small washes into suitable full loads without overloading the machine.");
    }
    addTip("unused-rooms", "household", "Switch off any lights and fans in rooms that are not being used.");
  }
  if (Number.isSafeInteger(profile?.fridgeQty) && profile.fridgeQty > 0) {
    addTip("fridge-seals", "fridge", "Keep fridge doors closed and check door seals; keep normal refrigeration running.");
  }

  return {
    targetComparison: compareTarget(summary),
    // All eligible choices are returned. A later module chooses a short message;
    // this list does not rank appliances by actual consumption.
    actions,
    limits: {
      applianceConsumptionMeasured: false,
      rupeeSavingsCalculated: false,
      alternativeSavingsAdditive: false,
      targetAchievementGuaranteed: false,
    },
  };
}

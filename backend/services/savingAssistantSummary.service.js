import User from "../models/user.model.js";
import DailyUsage from "../models/dailyUsage.model.js";
import Prediction from "../models/prediction.model.js";
import ApplianceProfile from "../models/applianceProfile.model.js";
import { pakistanDate, pakistanDayBounds, shiftPakistanDate } from "../utils/pakistanTime.js";
import { isCurrentPrediction, resolveForecastPeriod } from "../utils/forecastPeriod.js";
import { normalizeWeatherLocation } from "../utils/weatherLocation.js";
import { APPLIANCE_OPTIONS } from "../utils/applianceProfile.js";
import { dashboardWeatherService } from "./weather.service.js";

const nonNegative = (value) => Number.isFinite(value) && value >= 0;
const round = (value) => Math.round(value * 100) / 100;

function summarizeUsage(records, today) {
  const days = [];
  for (let offset = -7; offset < 0; offset++) {
    const date = shiftPakistanDate(today, offset);
    const matches = records.filter((record) => record.date instanceof Date &&
      Number.isFinite(record.date.getTime()) && pakistanDate(record.date) === date);
    const record = matches[0];
    let status = "missing";
    if (matches.length > 1) status = "duplicate";
    else if (record) {
      const valid = nonNegative(record.totalUnits) && Number.isInteger(record.hoursLogged) &&
        record.hoursLogged >= 1 && record.hoursLogged <= 24;
      status = !valid ? "invalid" : record.hoursLogged === 24 ? "complete" : "incomplete";
    }
    days.push({ date, status,
      hoursLogged: ["complete", "incomplete"].includes(status) ? record.hoursLogged : null,
      recordedUnits: ["complete", "incomplete"].includes(status) ? record.totalUnits : null });
  }
  const complete = days.filter((day) => day.status === "complete");
  const total = complete.reduce((sum, day) => sum + day.recordedUnits, 0);
  return {
    startDate: days[0].date, endDate: days.at(-1).date, days,
    completeDays: complete.length,
    completeDaysTotalUnits: complete.length ? round(total) : null,
    completeDaysAverageUnits: complete.length ? round(total / complete.length) : null,
    // Daily aggregates do not retain whether their readings came from a simulator or ESP32.
    source: "not-recorded-in-daily-aggregates",
  };
}

function summarizeAppliances(profile) {
  if (!profile) return { status: "missing", details: null };
  const details = {};
  for (const field of ["acQty", "fridgeQty"]) {
    details[field] = Number.isSafeInteger(profile[field]) && profile[field] >= 0 ? profile[field] : null;
  }
  for (const [field, options] of Object.entries(APPLIANCE_OPTIONS)) {
    const value = field === "washingMachineFreq" && profile[field] === "3 times a week"
      ? "2-3 times a week" : profile[field];
    details[field] = options.includes(value) ? value : null;
  }
  // Entered power/use describe ONE AC. Never infer watts from tonnage or multiply by quantity.
  const hasAc = details.acQty > 0;
  if (!hasAc) details.acType = null;
  details.acInputWatts = hasAc && nonNegative(profile.acInputWatts) && profile.acInputWatts > 0
    ? profile.acInputWatts : null;
  details.acDailyHours = hasAc && nonNegative(profile.acDailyHours) && profile.acDailyHours <= 24
    ? profile.acDailyHours : null;
  details.acDetailsScope = "one-ac-user-entered";
  return { status: "available", details };
}

function summarizePrediction(prediction, user, now) {
  if (!prediction) return { status: "missing", snapshot: null };
  if (!isCurrentPrediction(prediction, user.readingSchedule, now, user.weatherLocation ?? null)) {
    return { status: "outdated", snapshot: null };
  }
  if (!nonNegative(prediction.predictedUnits) || !(prediction.updatedAt instanceof Date) ||
      !Number.isFinite(prediction.updatedAt.getTime()) || prediction.updatedAt > now) {
    return { status: "invalid", snapshot: null };
  }
  const projection = prediction.projection;
  return { status: "available", snapshot: {
    predictedUnits: prediction.predictedUnits,
    savedAt: prediction.updatedAt.toISOString(),
    method: projection ? "daily-projection" : "monthly-history-average",
    period: projection ? {
      type: projection.periodType, startDate: projection.startDate, endDate: projection.endDate,
    } : null,
    // Configuration matches; this does not mean the model has seen newly arrived readings.
    freshness: "saved-snapshot-not-regenerated",
  } };
}

async function summarizeWeather(value, now) {
  let location;
  try { location = normalizeWeatherLocation(value ?? null); }
  catch { return { status: "invalid-location", current: null }; }
  if (!location) return { status: "no-city", current: null };
  const city = { name: location.name, region: location.region, countryCode: location.countryCode };
  try {
    const weather = await dashboardWeatherService.currentWeather(location);
    const observed = new Date(weather.observedAt);
    const age = now.getTime() - observed.getTime();
    if (!Number.isFinite(weather.temperatureC) || !Number.isInteger(weather.weatherCode) ||
        !Number.isFinite(age) || age < 0 || age > 2 * 60 * 60 * 1000) {
      return { status: "unavailable", city, current: null };
    }
    return { status: "available", city, current: {
      temperatureC: weather.temperatureC, weatherCode: weather.weatherCode,
      observedAt: observed.toISOString(), provider: "Open-Meteo", kind: "current-conditions",
    } };
  } catch {
    // Weather downtime must not hide the user's available usage/profile facts.
    return { status: "unavailable", city, current: null };
  }
}

/**
 * Internal, read-only input for the saving assistant. Future authenticated controllers
 * must pass req.user._id, never an account ID supplied in a request body.
 * No Gemini call, advice, bill calculation or database writes happen here.
 */
export async function getSavingAssistantSummary(userId, now = new Date()) {
  const today = pakistanDate(now);
  const user = await User.findById(userId)
    .select("meterType unitTarget budgetGoal readingSchedule weatherLocation").lean();
  if (!user) throw new Error("Saving assistant account not found");
  const start = pakistanDayBounds(shiftPakistanDate(today, -7)).start;
  const end = pakistanDayBounds(today).start;
  const [records, prediction, profile] = await Promise.all([
    DailyUsage.find({ user: userId, date: { $gte: start, $lt: end } })
      .select("date totalUnits hoursLogged").lean(),
    Prediction.findOne({ user: userId }).sort({ updatedAt: -1 })
      .select("predictedUnits modelVersion projection forecastContext updatedAt").lean(),
    ApplianceProfile.findOne({ user: userId })
      .select("acQty acType acInputWatts acDailyHours fridgeQty ovenType waterPumpHours geyserType washingMachineFreq occupancy").lean(),
  ]);
  const period = resolveForecastPeriod(user.readingSchedule, now);
  const forecast = summarizePrediction(prediction, user, now);
  return {
    generatedAt: now.toISOString(), timeZone: "Asia/Karachi",
    meterType: ["single", "three"].includes(user.meterType) ? user.meterType : null,
    usage: summarizeUsage(records, today),
    prediction: forecast,
    targets: {
      // Keep periods explicit. A monthly unit target cannot silently become a reading-cycle target.
      calendarMonthUnits: nonNegative(user.unitTarget) && user.unitTarget > 0 ? user.unitTarget : null,
      billBudgetRupees: Number.isInteger(user.budgetGoal) && user.budgetGoal >= 500 && user.budgetGoal <= 50000
        ? user.budgetGoal : null,
      unitTargetMatchesForecastPeriod: period.periodType === "calendar-month" &&
        forecast.status === "available" && forecast.snapshot.method === "daily-projection",
    },
    appliances: summarizeAppliances(profile),
    weather: await summarizeWeather(user.weatherLocation, now),
  };
}

import axios from "axios";
import { normalizeWeatherLocation } from "../utils/weatherLocation.js";
import { pakistanDate, shiftPakistanDate } from "../utils/pakistanTime.js";

// Independent from the dashboard card and legacy DailyUsage.avgTemp: those
// stored temperatures have no location provenance and must not be mixed here.
export function createForecastWeatherService({ http = axios, clock = () => Date.now() } = {}) {
  const cache = new Map();
  const pending = new Map();
  async function fetchRange(location, start, end, archive) {
    const key = JSON.stringify([location.latitude, location.longitude, start, end, archive]);
    const cached = cache.get(key);
    if (cached && clock() - cached.at < 10 * 60 * 1000) return cached.points;
    if (!pending.has(key)) {
      const request = (async () => {
        const response = await http.get(archive
          ? "https://archive-api.open-meteo.com/v1/archive"
          : "https://api.open-meteo.com/v1/forecast", {
          params: {
            latitude: location.latitude, longitude: location.longitude,
            start_date: start, end_date: end, daily: "temperature_2m_mean",
            temperature_unit: "celsius", timezone: "Asia/Karachi",
          }, timeout: 5000,
        });
        const daily = response.data?.daily;
        if (!Array.isArray(daily?.time) || !Array.isArray(daily.temperature_2m_mean) ||
            daily.time.length !== daily.temperature_2m_mean.length || !daily.time.length) {
          throw new Error("Invalid forecast-weather response");
        }
        const points = new Map();
        daily.time.forEach((ds, i) => {
          const temp = daily.temperature_2m_mean[i];
          if (typeof ds !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ds) ||
              !Number.isFinite(Date.parse(ds)) || new Date(ds).toISOString().slice(0, 10) !== ds ||
              ds < start || ds > end || points.has(ds) ||
              (temp !== null && !Number.isFinite(temp))) {
            throw new Error("Invalid forecast-weather daily point");
          }
          points.set(ds, temp);
        });
        if (cache.size >= 100) cache.delete(cache.keys().next().value);
        cache.set(key, { at: clock(), points });
        return points;
      })();
      pending.set(key, request);
    }
    try { return await pending.get(key); }
    finally { pending.delete(key); }
  }

  async function temperatures(value, { historyDates, targetDates, now = new Date() }) {
    let location;
    try { location = normalizeWeatherLocation(value ?? null); }
    catch { location = null; }
    if (!location) return { location: null, points: new Map() };
    const today = pakistanDate(now);
    // Historical reanalysis can lag. Use archived forecast data for the most
    // recent five days, then today's forecast up to today + 15 (16 days total).
    const recentStart = shiftPakistanDate(today, -5);
    const forecastEnd = shiftPakistanDate(today, 15);
    const dates = [...new Set([...historyDates, ...targetDates])].sort();
    const past = dates.filter((ds) => ds < recentStart);
    const recent = dates.filter((ds) => ds >= recentStart && ds <= forecastEnd);
    const jobs = [];
    if (past.length) {
      for (let start = past[0]; start <= past.at(-1);) {
        const end = [shiftPakistanDate(start, 365), past.at(-1)].sort()[0];
        jobs.push(fetchRange(location, start, end, true));
        start = shiftPakistanDate(end, 1);
      }
    }
    if (recent.length) jobs.push(fetchRange(location, recent[0], recent.at(-1), false));
    // One unavailable range must not discard a successfully fetched range.
    const results = await Promise.allSettled(jobs);
    const points = new Map();
    for (const result of results) {
      if (result.status === "fulfilled") {
        for (const [ds, temp] of result.value) if (Number.isFinite(temp)) points.set(ds, temp);
      }
    }
    return { location, points };
  }
  return { temperatures };
}

export const forecastWeatherService = createForecastWeatherService();

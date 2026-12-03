import dotenv from "dotenv";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createGeminiSavingAssistant } from "../services/geminiSavingAssistant.service.js";

// Fake household only. No models, app startup, MongoDB or weather requests.
const SCENARIOS = {
  ac: "3 ACs; entered power/use describe one AC (1200 W, 8 hours/day).",
  geyser: "No AC; electric geyser present, with no entered watts/hours.",
  "on-track": "Saved monthly forecast 280 kWh, monthly target 300 kWh; maintenance guidance expected.",
};

function syntheticInput(scenario) {
  const input = {
    appliances: { status: "available", details: {
      acQty: 3, acInputWatts: 1200, acDailyHours: 8, acDetailsScope: "one-ac-user-entered",
    } },
    usage: { completeDays: 7, completeDaysAverageUnits: 12 },
    weather: { status: "available", current: { temperatureC: 30 } },
    prediction: { status: "missing", snapshot: null }, targets: {},
  };
  if (scenario === "geyser") {
    input.appliances.details = { acQty: 0, fridgeQty: 0, geyserType: "Electric", occupancy: "Occupied" };
  } else if (scenario === "on-track") {
    input.prediction = { status: "available", snapshot: {
      predictedUnits: 280, method: "daily-projection", savedAt: "2026-11-01T12:00:00Z",
      period: { type: "calendar-month", startDate: "2026-11-01", endDate: "2026-11-30" },
    } };
    input.targets = { calendarMonthUnits: 300, unitTargetMatchesForecastPeriod: true };
  }
  return input;
}

export async function runSyntheticGeminiTest({ apiKey, http, scenario = "ac", write = console.log }) {
  if (!Object.hasOwn(SCENARIOS, scenario)) {
    write("Unknown scenario. Choose ac, geyser or on-track; no request made.");
    return 1;
  }
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    write("No key configured. Add GEMINI_API_KEY locally; dashboard mode can remain false.");
    return 1;
  }
  write("Synthetic Gemini test: at most ONE provider request; no automatic retry.");
  write("Standalone test timeout: 30 seconds; dashboard timeout remains 10 seconds.");
  write(`Scenario: ${scenario}. Fake example: ${SCENARIOS[scenario]}`);
  // A fixed synthetic date selects the AC slot rather than the household slot.
  const day = Math.floor(Date.UTC(2026, 10, 4) / 86400000);
  const now = new Date((day - day % 2) * 86400000);
  try {
    const client = createGeminiSavingAssistant({ apiKey, enabled: true, timeoutMs: 30000,
      onInvalidResponse: (code, counts) => {
        write(`Validation check: ${code}`);
        if (counts) write(`Numeric token counts: expected=${counts.expectedCount}, received=${counts.receivedCount}, missing=${counts.missingCount}, extra=${counts.extraCount}`);
      },
      ...(http ? { http } : {}) });
    const result = await client.generate(syntheticInput(scenario), now);
    if (result.source !== "gemini") {
      write(`Test did not pass: ${result.reason}. A fallback is not a successful Gemini test.`);
      return 1;
    }
    write("PASS: Gemini returned wording accepted by the current checks.");
    write(`Message: ${result.message}`);
    write("Review the wording yourself; this single test does not establish overall model quality.");
    return 0;
  } catch {
    // Never print raw errors, headers, environment values or provider responses.
    write("Test failed unexpectedly. No raw error/credential details were printed.");
    return 1;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--scenario" || !Object.hasOwn(SCENARIOS, args[1]))) {
    console.error("Usage: node scripts/testGeminiSynthetic.js [--scenario ac|geyser|on-track]");
    process.exitCode = 1;
    return;
  }
  const scenario = args[1] || "ac";
  // Runs only when the USER invokes this script. Importing it in tests reads no files.
  // Use a separate object: never enable/change the dashboard's process configuration.
  const localSettings = {};
  const loaded = dotenv.config({ path: new URL("../.env", import.meta.url),
    processEnv: localSettings, quiet: true });
  const apiKey = process.env.GEMINI_API_KEY || localSettings.GEMINI_API_KEY;
  if (loaded.error && !apiKey) {
    console.error("Cannot load the local backend key. Check backend/.env; do not paste its contents into chat.");
    process.exitCode = 1;
    return;
  }
  process.exitCode = await runSyntheticGeminiTest({ apiKey, scenario });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(() => {
    console.error("Unable to start the synthetic test. Credential details were not printed.");
    process.exitCode = 1;
  });
}

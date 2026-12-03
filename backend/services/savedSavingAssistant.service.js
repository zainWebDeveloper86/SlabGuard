import { createHash, randomUUID } from "node:crypto";
import SavingAssistant from "../models/savingAssistant.model.js";
import AssistantQuota from "../models/assistantQuota.model.js";
import { getSavingAssistantSummary } from "./savingAssistantSummary.service.js";
import { createGeminiSavingAssistant } from "./geminiSavingAssistant.service.js";
import { pakistanDate } from "../utils/pakistanTime.js";

// Conservative application limits, NOT a statement about Google's account quota.
export const ASSISTANT_LIMITS = { perUserDay: 2, globalDay: 20, globalMinute: 3 };

async function initialize(model, filter, fields) {
  try {
    await model.updateOne(filter, { $setOnInsert: fields }, { upsert: true });
  } catch (error) {
    // Another server may have inserted the same unique record first.
    if (error.code !== 11000) throw error;
  }
}

export const savingAssistantStore = {
  async read(user) { return SavingAssistant.findOne({ _id: user }).lean(); },
  async acquire(user, token, now) {
    await initialize(SavingAssistant, { _id: user }, { leaseUntil: new Date(0) });
    return !!await SavingAssistant.findOneAndUpdate({ _id: user, leaseUntil: { $lte: now } },
      { $set: { leaseToken: token, leaseUntil: new Date(now.getTime() + 30000) } }, { new: true });
  },
  async save(user, token, now, fields) {
    const result = await SavingAssistant.updateOne({ _id: user, leaseToken: token, leaseUntil: { $gt: now } },
      { $set: fields });
    return result.matchedCount === 1;
  },
  async release(user, token) {
    await SavingAssistant.updateOne({ _id: user, leaseToken: token },
      { $set: { leaseUntil: new Date(0) }, $unset: { leaseToken: "" } });
  },
  async reserve(key, limit, now) {
    await initialize(AssistantQuota, { _id: key },
      { attempts: 0, expiresAt: new Date(now.getTime() + 3 * 86400000) });
    return !!await AssistantQuota.findOneAndUpdate({ _id: key, attempts: { $lt: limit } },
      { $inc: { attempts: 1 } }, { new: true });
  },
};

function contextKey(summary, day, enabled) {
  // Current weather can fluctuate every few minutes. Keep it a daily snapshot;
  // city changes invalidate, but temperature changes do not trigger more calls.
  const context = { version: 1, day, enabled, meterType: summary.meterType,
    usage: summary.usage, prediction: summary.prediction, targets: summary.targets,
    appliances: summary.appliances, city: summary.weather?.city ?? null };
  return createHash("sha256").update(JSON.stringify(context)).digest("hex");
}

export function createSavedSavingAssistant({
  store = savingAssistantStore,
  loadSummary = getSavingAssistantSummary,
  clock = () => new Date(),
  apiKey = process.env.GEMINI_API_KEY || "",
  enabled = process.env.GEMINI_ASSISTANT_ENABLED === "true",
  generate = createGeminiSavingAssistant({ apiKey, enabled }).generate,
} = {}) {
  const fallbackClient = createGeminiSavingAssistant({ enabled: false, apiKey: "" });

  async function getMessage(userId) {
    // Pass only the authenticated account ID here; no caller-provided summary.
    const now = clock();
    const day = pakistanDate(now);
    const summary = await loadSummary(userId, now);
    const canCall = enabled === true && typeof apiKey === "string" && !!apiKey.trim();
    const key = contextKey(summary, day, canCall);
    const fallback = async (reason) => ({ ...await fallbackClient.generate(summary, now),
      reason, cached: false });
    const cached = (record) => record?.day === day && record.contextKey === key && record.message;

    const previous = await store.read(userId);
    if (cached(previous)) return { ...previous.message, cached: true };
    const token = randomUUID();
    if (!await store.acquire(userId, token, now)) return fallback("generation-in-progress");
    try {
      // Another request may have completed between our first read and lease acquisition.
      const latest = await store.read(userId);
      if (cached(latest)) return { ...latest.message, cached: true };
      let message;
      if (!canCall) {
        message = await fallback(enabled ? "not-configured" : "disabled");
      } else {
        const requestTime = clock();
        if (pakistanDate(requestTime) !== day) return fallback("day-changed");
        const minute = Math.floor(requestTime.getTime() / 60000);
        const reservations = [
          [`user:${userId}:${day}`, ASSISTANT_LIMITS.perUserDay],
          [`global-day:${day}`, ASSISTANT_LIMITS.globalDay],
          [`global-minute:${minute}`, ASSISTANT_LIMITS.globalMinute],
        ];
        let allowed = true;
        for (const [quotaKey, limit] of reservations) {
          if (!await store.reserve(quotaKey, limit, requestTime)) { allowed = false; break; }
        }
        message = allowed ? { ...await generate(summary, now), cached: false }
          : await fallback("application-limit");
      }
      // Failures also consume attempts and are cached; refreshing never retries for free.
      const saved = await store.save(userId, token, clock(), { contextKey: key, day, message });
      return saved ? message : fallback("generation-expired");
    } finally {
      await store.release(userId, token);
    }
  }
  return { getMessage };
}

export async function getSavedSavingAssistantMessage(userId) {
  return createSavedSavingAssistant().getMessage(userId);
}

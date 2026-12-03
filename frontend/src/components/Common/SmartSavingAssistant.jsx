import { useEffect, useState } from "react";
import { LuZap, LuSparkles } from "react-icons/lu";
import { useAuth } from "../../hooks/useAuth";
import { axiosServerInstance } from "../../axios.js";

export default function SmartSavingAssistant({ day }) {
  const { user } = useAuth();
  const userId = user?._id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const scope = JSON.stringify([userId, day, attempt, user?.updatedAt, user?.unitTarget,
    user?.budgetGoal, user?.readingSchedule, user?.weatherLocation]);
  // Hide the previous account/day's text immediately, before the next effect runs.
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!userId) return;
    let active = true;
    const controller = new AbortController();
    async function load() {
      try {
        const { data } = await axiosServerInstance.get("/saving-assistant/message", {
          signal: controller.signal, timeout: 30000,
        });
        const suggestion = data?.suggestion;
        if (!data?.success || typeof suggestion?.message !== "string" ||
            !suggestion.message.trim() || suggestion.message.length > 600 ||
            !["gemini", "fallback"].includes(suggestion.source)) {
          throw new Error("Invalid suggestion response");
        }
        if (active) setResult({ scope, suggestion });
      } catch {
        if (active) setResult({ scope, error: true });
      }
    }
    load();
    return () => { active = false; controller.abort(); };
  }, [scope, userId]);

  return (
    <div className="md:col-span-2 bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-100 dark:border-indigo-500/20 p-8 rounded-[35px] relative group overflow-hidden">
      <div className="flex items-center gap-4">
        <div className="p-4 bg-white dark:bg-gray-900 rounded-2xl text-indigo-500 shadow-sm">
          <LuZap size={24} />
        </div>
        <div className="min-w-0" aria-live="polite">
          <h4 className="text-lg font-black text-gray-900 dark:text-white flex items-center gap-2">
            Smart Saving Assistant
            {current?.suggestion?.source === "gemini" && (
              <span className="inline-flex items-center gap-1 text-xs text-indigo-600 dark:text-indigo-400">
                <LuSparkles size={12} /> AI
              </span>
            )}
          </h4>
          <p className="text-sm text-gray-600 dark:text-gray-400 break-words">
            {!userId ? "Sign in to see your suggestion." : !current ? "Loading your suggestion…"
              : current.error ? "Suggestion unavailable." : current.suggestion.message}
          </p>
          {current?.error && userId && (
            <button type="button" onClick={() => setAttempt((value) => value + 1)}
              className="mt-2 text-sm font-semibold text-indigo-600 dark:text-indigo-400 hover:underline">
              Retry
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

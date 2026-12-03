import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { LuLightbulb, LuWind, LuSnowflake, LuZap, LuCircleCheck, LuTimer,
  LuGauge, LuDroplets, LuWashingMachine, LuCookingPot } from "react-icons/lu";
import { useAuth } from "../../hooks/useAuth";
import { usePakistanDay } from "../../hooks/usePakistanDay.js";
import { axiosServerInstance } from "../../axios.js";
import { getPeakCountdown } from "../../utils/peakCountdown.js";

const categories = [
  { title: "AC", icon: LuWind, tips: [
    "Keep doors and windows closed while cooling a room.",
    "Choose a comfortable setting and clean filters as the AC guide recommends.",
  ] },
  { title: "Fridge", icon: LuSnowflake, tips: [
    "Close the door promptly and check that it seals properly.",
    "Leave space around the fridge as its guide recommends. Keep normal cooling running.",
  ] },
  { title: "Fans & lights", icon: LuLightbulb, tips: [
    "Switch off fans and lights in empty rooms. Use daylight when practical.",
    "Choose LED bulbs when replacing old bulbs. Switch off TVs when nobody is watching.",
  ] },
  { title: "Electric geyser", icon: LuZap, tips: [
    "Avoid heating water when it is not needed.",
    "Use the controls as the geyser guide recommends; leave wiring changes to an electrician.",
  ] },
  { title: "Water pump", icon: LuDroplets, tips: [
    "Watch the tank while filling and stop the pump before water overflows.",
    "Fix leaking taps and pipes so less water needs pumping.",
  ] },
  { title: "Washing machine", icon: LuWashingMachine, tips: [
    "Combine small washes into suitable full loads. Do not overload the machine.",
    "Choose a wash suited to the clothes and follow their care labels.",
  ] },
  { title: "Oven & microwave", icon: LuCookingPot, tips: [
    "Cook suitable dishes together when practical to avoid heating the oven repeatedly.",
    "Use a cooking setting suited to the food and follow the appliance guide.",
  ] },
];

function PeakTimes() {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const current = result?.attempt === attempt ? result : null;
  useEffect(() => {
    let active = true, inFlight = false;
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const { data } = await axiosServerInstance.get("/tariff", { timeout: 10000 });
        const timing = data?.success ? getPeakCountdown(data.tariff) : null;
        if (active) setResult({ attempt, timing });
      } catch {
        if (active) setResult({ attempt, timing: null });
      } finally { inFlight = false; }
    }
    load();
    const timer = setInterval(load, 600000);
    return () => { active = false; clearInterval(timer); };
  }, [attempt]);

  return <div className="bg-amber-50 dark:bg-amber-500/10 p-6 rounded-[30px] border border-amber-100 dark:border-amber-500/20">
    <LuTimer className="text-amber-500 mb-3" size={28} />
    <h4 className="font-black text-amber-900 dark:text-amber-400">
      {current?.timing?.isPeak ? "Peak hours now" : "Next peak hours"}
    </h4>
    {!current ? <p role="status" className="text-sm text-amber-800 dark:text-amber-300 mt-1">Loading times…</p>
      : current.timing ? <>
        <p className="text-sm font-bold text-amber-800 dark:text-amber-300 mt-1">
          {current.timing.windowLabel.replace("PKT", "Pakistan time")}
        </p>
        <p className="text-xs text-amber-800 dark:text-amber-300 mt-2">When possible, run the pump or washing machine outside these hours.</p>
      </> : <div className="text-sm text-amber-800 dark:text-amber-300 mt-1">
        Times unavailable. <button type="button" onClick={() => setAttempt((value) => value + 1)} className="underline font-semibold">Retry</button>
      </div>}
  </div>;
}

export default function Tips() {
  const { user } = useAuth();
  const day = usePakistanDay();
  const target = Number.isFinite(user?.unitTarget) && user.unitTarget > 0 ? user.unitTarget : null;
  return <div className="p-4 md:p-8 space-y-8 animate-in fade-in duration-700">
    <div className="max-w-3xl">
      <h1 className="text-3xl font-black text-gray-900 dark:text-white flex items-center gap-3">
        <LuLightbulb className="text-brand-blue" /> Energy Saving Hacks
      </h1>
      <p className="text-gray-500 dark:text-gray-400 font-medium mt-2">Simple habits for the appliances you use.</p>
    </div>

    <div className={`grid grid-cols-1 sm:grid-cols-2 ${user?.meterType === "three" ? "lg:grid-cols-3" : ""} gap-6`}>
      <div className="bg-emerald-50 dark:bg-emerald-500/10 p-6 rounded-[30px] border border-emerald-100 dark:border-emerald-500/20">
        <LuCircleCheck className="text-emerald-500 mb-3" size={28} />
        <h4 className="font-black text-emerald-900 dark:text-emerald-400">Your monthly goal</h4>
        <p className="text-sm text-emerald-800 dark:text-emerald-300 mt-1">
          {target ? `${target} units` : "Choose a goal in Settings."}
        </p>
        <Link to="/settings" className="inline-block mt-2 text-xs font-semibold underline text-emerald-800 dark:text-emerald-300">Manage goal</Link>
      </div>
      {user?.meterType === "three" && <PeakTimes key={`${user._id}:${day}`} />}
      <div className="bg-blue-50 dark:bg-blue-500/10 p-6 rounded-[30px] border border-blue-100 dark:border-blue-500/20">
        <LuGauge className="text-blue-500 mb-3" size={28} />
        <h4 className="font-black text-blue-900 dark:text-blue-400">Keep an eye on usage</h4>
        <p className="text-sm text-blue-800 dark:text-blue-300 mt-1">Check when your home uses the most electricity.</p>
        <Link to="/usage" className="inline-block mt-2 text-xs font-semibold underline text-blue-800 dark:text-blue-300">View usage</Link>
      </div>
    </div>

    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
      {categories.map(({ title, icon, tips }) => {
        const Icon = icon;
        return <div key={title}
        className="bg-white dark:bg-[#1E293B] p-6 rounded-[30px] border border-gray-100 dark:border-gray-800 shadow-sm">
        <div className="flex items-center gap-3 mb-4">
          <Icon size={24} className="text-brand-blue shrink-0" aria-hidden="true" />
          <h3 className="text-lg font-black text-gray-900 dark:text-white">{title}</h3>
        </div>
        <ul className="space-y-3 list-disc pl-4 text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
          {tips.map((tip) => <li key={tip}>{tip}</li>)}
        </ul>
      </div>;
      })}
    </div>

    <div className="bg-brand-blue p-6 rounded-[30px] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <p className="text-sm font-medium">Want a tip based on your home?</p>
      <Link to="/home" className="text-sm font-bold underline">See your saving assistant</Link>
    </div>
  </div>;
}

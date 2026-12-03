import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import { predictionPeriodLabel } from "../src/utils/predictionPeriod.js";
import { resolveForecastPeriod, isCurrentPrediction } from "../../backend/utils/forecastPeriod.js";

const hookSource = (await readFile(new URL("../src/hooks/usePakistanDay.js", import.meta.url), "utf8"))
  .replace(/^import[^\n]*;\s*/gm, "").replace(/^export /gm, "");
const cycle = { lastConfirmedReadingDate: "2026-09-22", expectedDayFrom: 20, expectedDayTo: 24 };
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : !node || typeof node !== "object" ? "" : node.children.flat(Infinity).map(text).join(" ");

async function mount(name, before, schedule = cycle, predictionOverrides = {}) {
  const source = await readFile(new URL(`../src/pages/User/${name}.jsx`, import.meta.url), "utf8");
  const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""), `${name}.jsx`, { jsx: { runtime: "classic" } });
  let clock = new Date(before).getTime(), cursor = 0, effectCursor = 0, tree, dirty = false, alive = true, lateWrites = 0, id = 0;
  const state = [], effects = [], queued = [], calls = [], timers = new Map(), listeners = new Map(), pending = [];
  const period = resolveForecastPeriod(schedule, new Date(clock));
  const saved = {
    predictedUnits: 168, predictedBill: 12345, confidence: 80, daysUsed: 19, modelVersion: "prophet-v1",
    projection: { ...period, observedDays: 19, estimatedDays: 13, actualUnits: 38, estimatedUnits: 130 },
    forecastContext: { periodKey: period.periodKey, scheduleKey: period.scheduleKey },
    ...predictionOverrides,
  };
  let fail = false, hold = false, allowGenerate = false, finishGeneration;
  let weatherLocation = null;
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } }
  const events = (target) => ({
    addEventListener(event, callback) { listeners.set(`${target}:${event}`, callback); },
    removeEventListener(event) { listeners.delete(`${target}:${event}`); },
  });
  const deps = {
    Date: Clock, predictionPeriodLabel,
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    useNavigate: () => () => {}, useAuth: () => ({ user: { _id: "a", fullName: "Test", meterType: "single", weatherLocation }, loading: false }),
    toast: { error() {}, success() {} },
    BudgetGoalCard: "BudgetGoalCard", ForecastPeriodDetails: "ForecastPeriodDetails", MeterStatusCard: "MeterStatusCard",
    DashboardWeather: "DashboardWeather", PeakHoursCountdown: "PeakHoursCountdown", Link: "Link",
    SmartSavingAssistant: "SmartSavingAssistant",
    window: events("window"), document: events("document"),
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], (value) => {
        if (!alive) lateWrites++;
        const next = typeof value === "function" ? value(state[i]) : value;
        if (!Object.is(next, state[i])) { state[i] = next; dirty = true; }
      }];
    },
    useEffect(callback, dependencies) {
      const i = effectCursor++;
      if (!effects[i] || dependencies.some((value, j) => !Object.is(value, effects[i].dependencies[j]))) {
        queued.push(() => { effects[i]?.cleanup?.(); effects[i] = { dependencies, cleanup: callback() }; });
      }
    },
    setTimeout(callback, delay) { const key = ++id; timers.set(key, { callback, delay }); return key; },
    clearTimeout(key) { timers.delete(key); },
    axiosServerInstance: {
      get(url) {
        calls.push(url);
        const current = isCurrentPrediction(saved, schedule, new Date(clock), weatherLocation);
        const prediction = current ? saved : null;
        const data = url === "/tariff" ? { success: true, tariff: { protectedSlabs: [{ rangeTo: 200 }] } }
          : url === "/usage/daily/me" ? { success: true, days: [] }
          : url === "/billing/summary" ? { success: true, hasData: true, protectedThreshold: 200, liveMonth: { actualUnitsSoFar: 5, daysLogged: 1, prediction } }
          : { success: true, hasPrediction: current, prediction, message: current ? null : "Generate a fresh prediction." };
        if (hold) return new Promise((resolve) => pending.push(() => resolve({ data })));
        return fail ? Promise.reject(new Error("Mock offline")) : Promise.resolve({ data });
      },
      post(url) {
        assert.ok(allowGenerate, "Midnight checks must never generate a forecast");
        assert.equal(url, "/prediction/generate");
        return new Promise((resolve) => { finishGeneration = () => resolve({ data: { success: true, prediction: saved } }); });
      },
    },
  };
  for (const icon of new Set(source.match(/Lu\w+|\b(?:BarChart|Bar|XAxis|YAxis|CartesianGrid|Tooltip|ResponsiveContainer|Cell|AreaChart|Area)\b/g))) deps[icon] = icon;
  const executable = code.replace(/^export\s*\{[^}]*\};?/gm, "").replace(/^export default /gm, "");
  const Component = new Function(...Object.keys(deps), `${hookSource}\n${executable}\nreturn ${name};`)(...Object.values(deps));
  function render() {
    let attempts = 0;
    do {
      dirty = false; cursor = effectCursor = 0; tree = Component();
      while (queued.length) queued.shift()();
      assert.ok(++attempts < 20, "Render loop must settle");
    } while (dirty && alive);
  }
  render();
  return {
    render, calls, timers, listeners, pending, get text() { return text(tree); }, get lateWrites() { return lateWrites; },
    setClock(value) { clock = new Date(value).getTime(); }, setFail(value) { fail = value; }, setHold(value) { hold = value; },
    setLocation(value) { weatherLocation = value; render(); },
    midnight() { assert.equal(timers.size, 1); const [key, timer] = [...timers][0]; timers.delete(key); timer.callback(); render(); },
    focus() { const listener = listeners.get("window:focus"); assert.ok(listener); listener(); render(); },
    visible() { const listener = listeners.get("document:visibilitychange"); assert.ok(listener); listener(); render(); },
    generate() {
      allowGenerate = true;
      const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
      return nodes(tree).find((node) => node.type === "button" && text(node).includes("Refresh Prediction")).props.onClick();
    },
    finishGeneration() { finishGeneration(); },
    unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); },
  };
}
const settle = async (h) => { for (let i = 0; i < 12; i++) await Promise.resolve(); h.render(); };

for (const savingSuggestion of [null, {}, { message: "" }]) {
  test(`missing scenario text never implies protected/on-track status: ${JSON.stringify(savingSuggestion)}`, async () => {
    const h = await mount("PredictionBill", "2026-10-23T12:00:00+05:00", cycle,
      { predictedUnits: 487, savingSuggestion });
    await settle(h);
    assert.match(h.text, /No usage-reduction scenario is available/);
    assert.doesNotMatch(h.text, /ON TRACK|Keep it up|Appliance-specific advice/);
    h.unmount();
  });
}

test("available tariff scenario stays visible without the obsolete appliance pending badge", async () => {
  const message = "Reducing usage to the tariff threshold could lower the estimated bill; this is a scenario.";
  const h = await mount("PredictionBill", "2026-10-23T12:00:00+05:00", cycle,
    { savingSuggestion: { message } });
  await settle(h);
  assert.match(h.text, /USAGE REDUCTION SCENARIO/);
  assert.ok(h.text.includes(message));
  assert.doesNotMatch(h.text, /Appliance-specific advice|SMART SAVING SUGGESTION/);
  assert.match(h.text, /Est\. FPA/);
  h.unmount();
});

test("Home hides previous-city prediction and ignores a pending response after another city change", async () => {
  const h = await mount("Home", "2026-10-23T12:00:00+05:00"); await settle(h);
  assert.match(h.text, /Estimated Reading-Cycle Bill/);
  const count = h.calls.length;
  h.setHold(true);
  h.setLocation({ id: 1, latitude: 30.67, longitude: 73.1 });
  assert.doesNotMatch(h.text, /Estimated Reading-Cycle Bill/);
  assert.equal(h.calls.length, count + 2);
  const old = h.pending.splice(0);
  h.setLocation(null);
  h.pending.splice(0).forEach((resolve) => resolve()); await settle(h);
  assert.match(h.text, /Estimated Reading-Cycle Bill/);
  old.forEach((resolve) => resolve()); await settle(h);
  assert.match(h.text, /Estimated Reading-Cycle Bill/);
  h.unmount();
});

for (const name of ["PredictionBill", "Home"]) {
  for (const [before, after, schedule, label] of [
    ["2026-10-24T23:59:59+05:00", "2026-10-25T00:00:00+05:00", cycle, /Estimated Reading-Cycle Bill/],
    ["2026-10-31T23:59:59+05:00", "2026-11-01T00:00:00+05:00", {}, /Estimated Calendar-Month Bill/],
    ["2026-12-31T23:59:59+05:00", "2027-01-01T00:00:00+05:00", {}, /Estimated Calendar-Month Bill/],
    ["2024-02-29T23:59:59+05:00", "2024-03-01T00:00:00+05:00", {}, /Estimated Calendar-Month Bill/],
  ]) {
    test(`${name} rechecks and hides expired forecast at Pakistan ${after}`, async () => {
      const h = await mount(name, before, schedule); await settle(h);
      assert.match(h.text, label);
      const count = h.calls.length;
      assert.equal([...h.timers.values()][0]?.delay, 1000);
      h.setHold(true); h.setClock(after); h.midnight();
      assert.doesNotMatch(h.text, label); // Hide immediately, even while GET is pending.
      assert.equal(h.calls.length, count + 2);
      h.pending.splice(0).forEach((resolve) => resolve()); await settle(h);
      assert.doesNotMatch(h.text, label);
      h.unmount(); assert.equal(h.timers.size, 0); assert.equal(h.listeners.size, 0);
    });
  }

  test(`${name} hides the old forecast even if the midnight request fails`, async () => {
    const h = await mount(name, "2026-10-24T23:59:59+05:00"); await settle(h);
    h.setFail(true); h.setClock("2026-10-25T00:00:00+05:00"); h.midnight(); await settle(h);
    assert.doesNotMatch(h.text, /Estimated Reading-Cycle Bill/); h.unmount();
  });

  test(`${name} checks date on focus after sleep and avoids same-day refetches`, async () => {
    const h = await mount(name, "2026-10-24T23:59:59+05:00"); await settle(h);
    const count = h.calls.length; h.focus(); assert.equal(h.calls.length, count);
    h.setClock("2026-10-27T12:00:00+05:00"); h.focus(); await settle(h);
    assert.equal(h.calls.length, count + 2);
    assert.doesNotMatch(h.text, /Estimated Reading-Cycle Bill/); h.unmount();
  });

  test(`${name} ignores pending midnight responses after unmount`, async () => {
    const h = await mount(name, "2026-10-24T23:59:59+05:00"); await settle(h);
    h.setHold(true); h.setClock("2026-10-25T00:00:00+05:00"); h.midnight(); h.unmount();
    h.pending.splice(0).forEach((resolve) => resolve());
    for (let i = 0; i < 12; i++) await Promise.resolve();
    assert.equal(h.lateWrites, 0); assert.equal(h.timers.size, 0); assert.equal(h.listeners.size, 0);
  });

  test(`${name} keeps a still-valid cycle after rechecking the next Pakistan day`, async () => {
    const h = await mount(name, "2026-10-23T23:59:59+05:00"); await settle(h);
    h.setClock("2026-10-24T00:00:00+05:00"); h.midnight(); await settle(h);
    assert.match(h.text, /Estimated Reading-Cycle Bill/); h.unmount();
  });

  test(`${name} rechecks when a background tab becomes visible after midnight`, async () => {
    const h = await mount(name, "2026-10-24T23:59:59+05:00"); await settle(h);
    h.setClock("2026-10-25T09:00:00+05:00"); h.visible(); await settle(h);
    assert.doesNotMatch(h.text, /Estimated Reading-Cycle Bill/); h.unmount();
  });
}

test("a pre-midnight Generate response cannot restore an expired forecast after midnight", async () => {
  const h = await mount("PredictionBill", "2026-10-24T23:59:59+05:00"); await settle(h);
  const generating = h.generate(); h.render();
  h.setClock("2026-10-25T00:00:00+05:00"); h.midnight(); await settle(h);
  h.finishGeneration(); await generating; h.render();
  assert.doesNotMatch(h.text, /Estimated Reading-Cycle Bill/); h.unmount();
});

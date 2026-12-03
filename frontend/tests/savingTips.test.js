import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import { getPeakCountdown } from "../src/utils/peakCountdown.js";

const source = await readFile(new URL("../src/pages/User/Tips.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
  "Tips.jsx", { jsx: { runtime: "classic" } });
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...node.children.flat(Infinity).flatMap(nodes)];
const text = (node) => typeof node === "string" ? node : !node || typeof node !== "object" ? ""
  : node.children.flat(Infinity).map(text).join(" ");

function mount(which = "Tips", user = { _id: "a", meterType: "single", unitTarget: 325 }) {
  let tree, cursor, effectCursor, dirty, alive = true, lateWrites = 0;
  let now = new Date("2026-11-05T12:00:00+05:00");
  const states = [], effects = [], queued = [], requests = [], timers = new Map();
  const deps = {
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useAuth: () => ({ user }), usePakistanDay: () => "2026-11-05", Link: "Link",
    getPeakCountdown: (value) => getPeakCountdown(value, now),
    useState(initial) {
      const index = cursor++; if (!(index in states)) states[index] = initial;
      return [states[index], (value) => {
        if (!alive) lateWrites++;
        states[index] = typeof value === "function" ? value(states[index]) : value; dirty = true;
      }];
    },
    useEffect(callback, dependencies) {
      const index = effectCursor++;
      if (!effects[index] || dependencies.some((value, i) => value !== effects[index].deps[i])) {
        queued.push(() => { effects[index]?.cleanup?.(); effects[index] = { deps: dependencies, cleanup: callback() }; });
      }
    },
    setInterval(fn, delay) { timers.set(fn, delay); return fn; }, clearInterval(fn) { timers.delete(fn); },
    axiosServerInstance: { get(url) {
      assert.equal(url, "/tariff");
      return new Promise((resolve, reject) => requests.push({ resolve, reject }));
    } },
  };
  for (const icon of new Set(source.match(/Lu\w+/g))) deps[icon] = icon;
  const Component = new Function(...Object.keys(deps), code.replace(/^export default /gm, "")
    .replace(/^export\s*\{[^}]*\};?/gm, "") + `; return ${which};`)(...Object.values(deps));
  function render() {
    do { dirty = false; cursor = effectCursor = 0; tree = Component();
      while (queued.length) queued.shift()();
    } while (dirty && alive);
  }
  render();
  return { requests, timers, get text() { return text(tree); }, get nodes() { return nodes(tree); },
    get lateWrites() { return lateWrites; },
    async settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); if (alive) render(); },
    retry() { nodes(tree).find((node) => node.type === "button").props.onClick(); render(); },
    refresh(time) { now = new Date(time); [...timers.keys()][0](); },
    unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); },
  };
}
const reply = (peakHours) => ({ data: { success: true, tariff: { peakHours } } });

test("personal goal replaces fixed slab claim; single-phase hides peak card", () => {
  const h = mount(); assert.match(h.text, /325 units/);
  assert.doesNotMatch(h.text, /200 Units|High Saving|Medium Saving|Low Saving|15%|75%|Rs\. 500/);
  assert.ok(!h.nodes.some((node) => typeof node.type === "function" && node.type.name === "PeakTimes"));
  assert.equal(h.requests.length, 0);
  for (const name of ["AC", "Fridge", "Fans & lights", "Electric geyser", "Water pump", "Washing machine", "Oven & microwave"]) {
    assert.ok(h.text.includes(name));
  }
  assert.ok(h.nodes.some((node) => node.props.to === "/home"));
  h.unmount();
});

test("three-phase has an account/day-scoped peak card; unknown target is not guessed", () => {
  const h = mount("Tips", { _id: "b", meterType: "three", unitTarget: null });
  assert.match(h.text, /Choose a goal in Settings/);
  const peak = h.nodes.find((node) => typeof node.type === "function" && node.type.name === "PeakTimes");
  assert.equal(peak.props.key, "b:2026-11-05"); h.unmount();
});

test("peak card uses configured times and refreshes without hardcoded 6–10 timing", async () => {
  const h = mount("PeakTimes"); assert.match(h.text, /Loading times/);
  h.requests[0].resolve(reply({ startHour: 19, endHour: 21 })); await h.settle();
  assert.match(h.text, /7:00 PM – 9:00 PM Pakistan time/);
  assert.match(h.text, /Next peak hours/);
  h.refresh("2026-11-05T19:30:00+05:00");
  h.requests[1].resolve(reply({ startHour: 19, endHour: 21 })); await h.settle();
  assert.match(h.text, /Peak hours now/); h.unmount(); assert.equal(h.timers.size, 0);
});

test("invalid times or failed fetch show unavailable and Retry without invented times", async () => {
  const h = mount("PeakTimes"); h.requests[0].resolve(reply({ startHour: 18, endHour: 18 }));
  await h.settle(); assert.match(h.text, /Times unavailable/);
  h.retry(); assert.match(h.text, /Loading times/);
  h.requests[1].reject(new Error("offline")); await h.settle(); assert.match(h.text, /Times unavailable/);
  h.retry(); h.requests[2].resolve(reply({ startHour: 20, endHour: 23 })); await h.settle();
  assert.match(h.text, /8:00 PM – 11:00 PM/); h.unmount();
});

test("late response after unmount cannot update peak card", async () => {
  const h = mount("PeakTimes"); h.unmount();
  h.requests[0].resolve(reply({ startHour: 19, endHour: 21 })); await h.settle();
  assert.equal(h.lateWrites, 0); assert.equal(h.timers.size, 0);
});

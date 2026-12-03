import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import * as acOptions from "../src/utils/acProfileOptions.js";

const source = await readFile(new URL("../src/pages/common/Settings.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""), "Settings.jsx", { jsx: { runtime: "classic" } });
const executable = code.replace(/export\s*\{[^}]*\};?/g, "").replace(/export default /g, "");
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...(node.children || []).flat(Infinity).flatMap(nodes)];
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : !node || typeof node !== "object" ? "" : (node.children || []).flat(Infinity).map(text).join(" ");
const button = (h, label) => nodes(h.tree).find((node) => node.type === "button" && text(node).includes(label));
const profile = (fridgeQty = 0) => ({ data: { success: true, hasProfile: true, profile: { fridgeQty } } });

function mount() {
  const states = [], refs = [], effects = [], queued = [], requests = [], writes = [], errors = [];
  let cursor = 0, refCursor = 0, effectCursor = 0, tree, dirty = false, alive = true, lateWrites = 0, failSave = false;
  const auth = { user: { _id: "test-account", fullName: "Test", email: "test@example.test", role: "user" }, login() {} };
  const deps = {
    ...acOptions,
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useAuth: () => auth, backend_url: "http://mock.invalid", WeatherLocationCard: "WeatherLocationCard", PeakReminderSetting: "PeakReminderSetting",
    toast: { success() {}, error: (message) => errors.push(message) },
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
      return [states[i], (value) => {
        if (!alive) lateWrites++;
        const next = typeof value === "function" ? value(states[i]) : value;
        if (!Object.is(next, states[i])) { states[i] = next; dirty = true; }
      }];
    },
    useRef(initial) { return refs[refCursor++] ??= { current: initial }; },
    useEffect(callback, dependencies) {
      const i = effectCursor++;
      if (!effects[i] || dependencies.some((value, index) => !Object.is(value, effects[i].dependencies[index]))) queued.push(() => { effects[i]?.cleanup?.(); effects[i] = { dependencies, cleanup: callback() }; });
    },
    axiosServerInstance: {
      get(path, options) {
        assert.equal(path, "/appliance-profile/me");
        let resolve, reject;
        const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
        requests.push({ resolve, reject, options }); return promise;
      },
      put: async (path, body) => {
        assert.equal(path, "/appliance-profile"); writes.push(body);
        if (failSave) throw { response: { data: { message: "Mock save failed" } } };
        return { data: { success: true } };
      },
      post: () => assert.fail("No device-key requests allowed"), patch: () => assert.fail("Unexpected request"),
    },
  };
  for (const icon of new Set(source.match(/Lu\w+|FaHome/g))) deps[icon] = icon;
  const Component = new Function(...Object.keys(deps), `${executable}\nreturn Settings;`)(...Object.values(deps));
  function render() {
    do { dirty = false; cursor = refCursor = effectCursor = 0; tree = Component(); while (queued.length) queued.shift()(); } while (dirty && alive);
  }
  render();
  return { render, requests, writes, errors, setFailSave(value) { failSave = value; }, get tree() { return tree; }, get lateWrites() { return lateWrites; }, unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); } };
}
const tab = (h, label) => { button(h, label).props.onClick(); h.render(); };
async function settle(h) { for (let i = 0; i < 15; i++) await Promise.resolve(); h.render(); }

function control(h, label) {
  const wrapper = nodes(h.tree).find((node) => (node.children || []).some((child) =>
    child?.type === "label" && text(child).trim() === label));
  const result = nodes(wrapper).find((node) => node.type === "input" || node.type === "select");
  assert.ok(result, `Missing control: ${label}`);
  return result;
}
function change(h, label, value) {
  const current = control(h, label);
  if (["Input Power (W)", "Daily Use (Hours)"].includes(label) &&
      current.type === "select" && !nodes(current).some((node) => node.type === "option" && node.props.value === value)) {
    current.props.onChange({ target: { value: "custom" } }); h.render();
    control(h, `Custom ${label}`).props.onChange({ target: { value } }); h.render();
    return;
  }
  control(h, label).props.onChange({ target: { value } }); h.render();
}

test("new defaults and loaded one-ton AC match actual dropdown options", async () => {
  const h = mount();
  try {
    tab(h, "Appliances");
    h.requests[0].resolve({ data: { success: true, hasProfile: false, profile: null } }); await settle(h);
    for (const select of nodes(h.tree).filter((node) => node.type === "select")) {
      const values = nodes(select).filter((node) => node.type === "option").map((node) => String(node.props.value ?? text(node)));
      assert.ok(values.includes(String(select.props.value)), `Unmatched default: ${select.props.value}`);
    }
    assert.equal(control(h, "Oven Type").props.value, "None");
    assert.equal(control(h, "Washing Machine Frequency").props.value, "2-3 times a week");
    tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve({ data: { success: true, hasProfile: true,
      profile: { acQty: 1, acTonnage: 1, fridgeQty: 0, washingMachineFreq: "3 times a week" } } }); await settle(h);
    assert.equal(control(h, "AC Tonnage").props.value, "1.0");
    assert.equal(control(h, "Washing Machine Frequency").props.value, "2-3 times a week");
    assert.equal(h.writes.length, 0); // Loading never silently rewrites a legacy record.
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[0].acTonnage, 1);
    assert.equal(h.writes[0].washingMachineFreq, "2-3 times a week");
  } finally { h.unmount(); }
});

test("None selections and zero quantities survive explicit save/reload", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    for (const label of ["Oven Type", "Water Pump (Daily Use)", "Geyser Type", "Washing Machine Frequency"]) change(h, label, "None");
    change(h, "Number of ACs", "0"); change(h, "Refrigerator Qty", "0");
    await button(h, "Save Changes").props.onClick();
    const saved = h.writes[0];
    assert.equal(saved.acQty, 0); assert.equal(saved.fridgeQty, 0);
    for (const field of ["ovenType", "waterPumpHours", "geyserType", "washingMachineFreq"]) assert.equal(saved[field], "None");
    tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve({ data: { success: true, hasProfile: true, profile: saved } }); await settle(h);
    assert.equal(control(h, "Refrigerator Qty").props.value, 0);
    assert.equal(control(h, "Water Pump (Daily Use)").props.value, "None");
    assert.equal(control(h, "Washing Machine Frequency").props.value, "None");
  } finally { h.unmount(); }
});

for (const label of ["Number of ACs", "Refrigerator Qty"]) {
  for (const value of ["-1", "1.5", "", "Infinity"]) {
    test(`${label} rejects ${JSON.stringify(value)} without sending a save`, async () => {
      const h = mount();
      try {
        tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
        change(h, label, value);
        await button(h, "Save Changes").props.onClick();
        assert.equal(h.writes.length, 0);
        assert.match(h.errors.at(-1), /non-negative whole number/);
        assert.equal(control(h, label).props.value, value);
      } finally { h.unmount(); }
    });
  }
}

test("failed save preserves appliance edits and permits a successful retry", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    change(h, "Refrigerator Qty", "4"); h.setFailSave(true);
    await button(h, "Save Changes").props.onClick(); await settle(h);
    assert.equal(control(h, "Refrigerator Qty").props.value, "4");
    assert.equal(button(h, "Save Changes").props.disabled, false);
    assert.equal(h.errors.at(-1), "Mock save failed");
    h.setFailSave(false); await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[1].fridgeQty, 4);
  } finally { h.unmount(); }
});

test("optional one-AC details start unknown, save decimal values, reload zero hours and clear", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    change(h, "Number of ACs", "2");
    assert.equal(control(h, "Input Power (W)").props.value, "");
    assert.equal(control(h, "Daily Use (Hours)").props.value, "");
    change(h, "Input Power (W)", "1500.5"); change(h, "Daily Use (Hours)", "6.5");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[0].acInputWatts, 1500.5);
    assert.equal(h.writes[0].acDailyHours, 6.5);
    assert.match(text(h.tree), /For one AC only/);
    tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve({ data: { success: true, hasProfile: true,
      profile: { ...h.writes[0], acDailyHours: 0 } } }); await settle(h);
    assert.equal(control(h, "Input Power (W)").props.value, "custom");
    assert.equal(control(h, "Custom Input Power (W)").props.value, 1500.5);
    assert.equal(control(h, "Daily Use (Hours)").props.value, "0");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[1].acDailyHours, 0);
    change(h, "Input Power (W)", ""); change(h, "Daily Use (Hours)", "");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[2].acInputWatts, null);
    assert.equal(h.writes[2].acDailyHours, null);
  } finally { h.unmount(); }
});

test("no AC hides optional inputs and sends no stale AC details", async () => {
  const h = mount();
  try {
    tab(h, "Appliances");
    h.requests[0].resolve({ data: { success: true, hasProfile: true,
      profile: { acQty: 1, acInputWatts: 1500, acDailyHours: 6 } } }); await settle(h);
    change(h, "Number of ACs", "0");
    assert.equal(nodes(h.tree).some((node) => node.type === "label" && text(node).trim() === "Input Power (W)"), false);
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[0].acInputWatts, null);
    assert.equal(h.writes[0].acDailyHours, null);
  } finally { h.unmount(); }
});

for (const [label, values] of [["Input Power (W)", ["0", "-1", "Infinity"]],
  ["Daily Use (Hours)", ["-1", "24.1", "Infinity"]]]) {
  for (const value of values) {
    test(`${label} blocks invalid ${value} without discarding the draft`, async () => {
      const h = mount();
      try {
        tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
        change(h, "Number of ACs", "1"); change(h, label, value);
        await button(h, "Save Changes").props.onClick();
        assert.equal(h.writes.length, 0);
        assert.equal(control(h, `Custom ${label}`).props.value, value);
        assert.ok(h.errors.length);
      } finally { h.unmount(); }
    });
  }
}

test("24 hours is accepted and failed optional-detail save preserves values for retry", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    change(h, "Number of ACs", "1");
    change(h, "Input Power (W)", "1200"); change(h, "Daily Use (Hours)", "24");
    h.setFailSave(true); await button(h, "Save Changes").props.onClick(); await settle(h);
    assert.equal(control(h, "Daily Use (Hours)").props.value, "24");
    h.setFailSave(false); await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[1].acDailyHours, 24);
  } finally { h.unmount(); }
});

test("AC dropdown presets save/reload and Custom switches back to presets or unknown", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    change(h, "Number of ACs", "1");
    assert.equal(control(h, "Input Power (W)").type, "select");
    assert.equal(control(h, "Daily Use (Hours)").type, "select");
    change(h, "Input Power (W)", "1500"); change(h, "Daily Use (Hours)", "8");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[0].acInputWatts, 1500);
    assert.equal(h.writes[0].acDailyHours, 8);
    assert.equal("ac_input_watts_custom" in h.writes[0], false);
    tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve({ data: { success: true, hasProfile: true, profile: h.writes[0] } }); await settle(h);
    assert.equal(control(h, "Input Power (W)").props.value, "1500");
    assert.equal(control(h, "Daily Use (Hours)").props.value, "8");
    change(h, "Input Power (W)", "custom");
    assert.equal(control(h, "Custom Input Power (W)").props.value, 1500);
    change(h, "Custom Input Power (W)", "1625");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[1].acInputWatts, 1625);
    change(h, "Input Power (W)", "1000");
    assert.equal(nodes(h.tree).some((node) => node.props.id === "ac_input_watts_custom"), false);
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[2].acInputWatts, 1000);
    change(h, "Input Power (W)", ""); change(h, "Daily Use (Hours)", "");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[3].acInputWatts, null);
    assert.equal(h.writes[3].acDailyHours, null);
  } finally { h.unmount(); }
});

test("half-hour preset and custom fractional hours keep their exact numeric values", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve(profile()); await settle(h);
    change(h, "Number of ACs", "1"); change(h, "Daily Use (Hours)", "0.5");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[0].acDailyHours, 0.5);
    change(h, "Daily Use (Hours)", "custom"); change(h, "Custom Daily Use (Hours)", "3.25");
    await button(h, "Save Changes").props.onClick();
    assert.equal(h.writes[1].acDailyHours, 3.25);
    tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve({ data: { success: true, hasProfile: true, profile: h.writes[1] } }); await settle(h);
    assert.equal(control(h, "Daily Use (Hours)").props.value, "custom");
    assert.equal(control(h, "Custom Daily Use (Hours)").props.value, 3.25);
  } finally { h.unmount(); }
});

test("loading blocks the Save button and handler; a loaded zero saves unchanged", async () => {
  const h = mount();
  try {
    tab(h, "Appliances");
    assert.equal(button(h, "Save Changes").props.disabled, true);
    assert.match(text(h.tree), /Loading appliance profile/);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes.length, 0);
    h.requests[0].resolve(profile(0)); await settle(h);
    assert.equal(button(h, "Save Changes").props.disabled, false);
    await button(h, "Save Changes").props.onClick(); await settle(h);
    assert.equal(h.writes[0].fridgeQty, 0);
    tab(h, "Profile"); tab(h, "Appliances");
    assert.equal(button(h, "Save Changes").props.disabled, true);
    h.requests[1].resolve(profile(0)); await settle(h);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes[1].fridgeQty, 0);
  } finally { h.unmount(); }
});

test("failed profile loading blocks writes; Retry remains available and recovers", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].reject(new Error("Mock network failure")); await settle(h);
    assert.match(text(h.tree), /Could not load appliance profile/);
    assert.equal(button(h, "Save Changes").props.disabled, true);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes.length, 0);
    assert.equal(!!button(h, "Retry").props.disabled, false);
    button(h, "Retry").props.onClick(); h.render();
    assert.equal(button(h, "Save Changes").props.disabled, true);
    assert.equal(h.requests.length, 2);
    h.requests[1].resolve(profile(0)); await settle(h);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes[0].fridgeQty, 0);
  } finally { h.unmount(); }
});

test("confirmed no-profile response permits saving defaults for a new account", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); h.requests[0].resolve({ data: { success: true, hasProfile: false, profile: null } }); await settle(h);
    assert.equal(button(h, "Save Changes").props.disabled, false);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes[0].fridgeQty, 1);
  } finally { h.unmount(); }
});

for (const data of [{ success: false }, { success: true }, { success: true, hasProfile: true, profile: null }]) {
  test(`malformed/unsuccessful response cannot unlock saving: ${JSON.stringify(data)}`, async () => {
    const h = mount();
    try {
      tab(h, "Appliances"); h.requests[0].resolve({ data }); await settle(h);
      assert.equal(button(h, "Save Changes").props.disabled, true);
      assert.ok(button(h, "Retry"));
      await button(h, "Save Changes").props.onClick(); assert.equal(h.writes.length, 0);
    } finally { h.unmount(); }
  });
}

test("late response from a previous tab visit cannot replace the latest loaded profile", async () => {
  const h = mount();
  try {
    tab(h, "Appliances"); tab(h, "Profile"); tab(h, "Appliances");
    h.requests[1].resolve(profile(3)); await settle(h);
    h.requests[0].resolve(profile(0)); await settle(h);
    await button(h, "Save Changes").props.onClick(); assert.equal(h.writes[0].fridgeQty, 3);
  } finally { h.unmount(); }
});

test("pending profile request cannot update state after Settings unmounts", async () => {
  const h = mount(); tab(h, "Appliances"); h.unmount();
  h.requests[0].resolve(profile(0)); for (let i = 0; i < 15; i++) await Promise.resolve();
  assert.equal(h.lateWrites, 0);
});

import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import * as acOptions from "../src/utils/acProfileOptions.js";
import { normalizeApplianceUpdate } from "../../backend/utils/applianceProfile.js";

const source = await readFile(new URL("../src/pages/Application/ApplicationForm.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""), "ApplicationForm.jsx", { jsx: { runtime: "classic" } });
const executable = code.replace(/^export\s*\{[^}]*\};?/gm, "").replace(/^export default /gm, "");
const nodes = (node) => !node || typeof node !== "object" ? [] : [node, ...(node.children || []).flat(Infinity).flatMap(nodes)];
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : !node || typeof node !== "object" ? "" : (node.children || []).flat(Infinity).map(text).join(" ");

function mount() {
  const states = [], calls = [], errors = [], successes = [], navigation = [], logins = [];
  let cursor = 0, tree, dirty = false, coreFailure = false, profileFailure = false, holdProfile = false, release;
  const deps = {
    ...acOptions,
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useNavigate: () => (...args) => navigation.push(args),
    useAuth: () => ({ user: { _id: "account-a", fullName: "Test" }, login: (user) => logins.push(user) }),
    toast: { error: (message) => errors.push(message), success: (message) => successes.push(message) },
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
      return [states[i], (value) => {
        const next = typeof value === "function" ? value(states[i]) : value;
        if (!Object.is(next, states[i])) { states[i] = next; dirty = true; }
      }];
    },
    axiosServerInstance: {
      patch: async (url, body) => {
        assert.equal(url, "/user/application"); calls.push({ url, body });
        if (coreFailure) throw new Error("Core save failed");
        return { data: { success: true, user: { _id: "account-a", applicationCompleted: true } } };
      },
      put: async (url, body, options) => {
        assert.equal(url, "/appliance-profile");
        assert.deepEqual(normalizeApplianceUpdate(body), body); // Real backend validation, no DB.
        assert.equal(options.timeout, 10000);
        calls.push({ url, body });
        if (holdProfile) await new Promise((resolve) => { release = resolve; });
        if (profileFailure) throw new Error("Profile save failed");
        return { data: { success: true, profile: body } };
      },
    },
  };
  for (const icon of new Set(source.match(/Lu\w+|FaHome/g))) deps[icon] = icon;
  const Component = new Function(...Object.keys(deps), `${executable}\nreturn ApplicationForm;`)(...Object.values(deps));
  function render() { do { dirty = false; cursor = 0; tree = Component(); } while (dirty); }
  render();
  const control = (label) => {
    const wrapper = nodes(tree).find((node) => (node.children || []).some((child) => child?.type === "label" && text(child).trim() === label));
    const field = nodes(wrapper).find((node) => node.type === "select" || node.type === "input");
    assert.ok(field, `Missing control: ${label}`); return field;
  };
  const button = (label) => {
    const result = nodes(tree).find((node) => node.type === "button" && text(node).includes(label));
    assert.ok(result, `Missing button: ${label}`); return result;
  };
  return {
    calls, errors, successes, navigation, logins, render, control, button,
    get text() { return text(tree); },
    changeName(name, value) {
      const field = nodes(tree).find((node) => node.props.name === name);
      assert.ok(field, `Missing named field: ${name}`);
      field.props.onChange({ target: { name, value, type: field.props.type } }); render();
    },
    change(label, value) {
      const field = control(label);
      field.props.onChange({ target: { name: field.props.name, value, type: field.props.type } }); render();
    },
    async click(label) { const pending = button(label).props.onClick(); render(); await pending; render(); },
    setCoreFailure(value) { coreFailure = value; }, setProfileFailure(value) { profileFailure = value; },
    holdProfile() { holdProfile = true; }, releaseProfile() { release(); },
  };
}
async function cooling(h) {
  h.changeName("referenceNo", "12345678901234"); h.changeName("sanctionedLoad", "5");
  await h.click("CONTINUE");
}
async function finishSteps(h) { await h.click("CONTINUE"); await h.click("CONTINUE"); }

test("setup saves the same presets, None choices and exact fridge count as Settings", async () => {
  const h = mount(); await cooling(h);
  h.changeName("ac_qty", "2"); h.changeName("fridge_qty", "4");
  h.change("Input Power (W)", "1500"); h.change("Daily Use (Hours)", "8");
  await h.click("CONTINUE");
  assert.equal(h.control("Oven Type").props.value, "None");
  assert.equal(h.control("Washing Machine Frequency").props.value, "2-3 times a week");
  for (const name of ["oven_type", "water_pump_hrs", "geyser_type", "washing_machine_freq"]) h.changeName(name, "None");
  await h.click("CONTINUE");
  assert.match(h.text, /1500 W/); assert.match(h.text, /8 hours/);
  await h.click("COMPLETE SETUP");
  const body = h.calls[1].body;
  assert.equal(body.acInputWatts, 1500); assert.equal(body.acDailyHours, 8);
  assert.equal(body.fridgeQty, 4);
  assert.equal(body.waterPumpHours, "None"); assert.equal(body.washingMachineFreq, "None");
  assert.equal(h.logins.length, 1); assert.equal(h.navigation.length, 1);
  assert.deepEqual(h.successes, ["Setup complete!"]);
});

test("Custom values survive Back/Continue and save without rounding or quantity multiplication", async () => {
  const h = mount(); await cooling(h); h.changeName("ac_qty", "3");
  h.change("Input Power (W)", "custom"); h.change("Custom Input Power (W)", "1625.5");
  h.change("Daily Use (Hours)", "custom"); h.change("Custom Daily Use (Hours)", "3.25");
  await h.click("CONTINUE"); await h.click("BACK");
  assert.equal(h.control("Custom Input Power (W)").props.value, "1625.5");
  assert.equal(h.control("Custom Daily Use (Hours)").props.value, "3.25");
  await finishSteps(h); await h.click("COMPLETE SETUP");
  assert.equal(h.calls[1].body.acInputWatts, 1625.5);
  assert.equal(h.calls[1].body.acDailyHours, 3.25);
});

for (const hours of ["", "0", "24"]) {
  test(`setup preserves unknown/zero/boundary hours: ${JSON.stringify(hours)}`, async () => {
    const h = mount(); await cooling(h); h.changeName("ac_qty", "1");
    h.change("Daily Use (Hours)", hours);
    await finishSteps(h); await h.click("COMPLETE SETUP");
    assert.equal(h.calls[1].body.acDailyHours, hours === "" ? null : Number(hours));
    assert.equal(h.calls[1].body.acInputWatts, null);
  });
}

test("zero AC clears hidden details and zero fridges stays zero", async () => {
  const h = mount(); await cooling(h); h.changeName("ac_qty", "1");
  h.change("Input Power (W)", "1500"); h.change("Daily Use (Hours)", "8");
  h.changeName("ac_qty", "0"); h.changeName("fridge_qty", "0");
  assert.doesNotMatch(h.text, /One AC — optional details/);
  await finishSteps(h); await h.click("COMPLETE SETUP");
  assert.equal(h.calls[1].body.acInputWatts, null);
  assert.equal(h.calls[1].body.acDailyHours, null);
  assert.equal(h.calls[1].body.fridgeQty, 0);
});

for (const [field, value] of [["ac_qty", "-1"], ["ac_qty", "1.5"], ["ac_qty", ""], ["fridge_qty", "-1"], ["fridge_qty", "1.5"]]) {
  test(`setup blocks invalid ${field}=${value} before account writes`, async () => {
    const h = mount(); await cooling(h); h.changeName(field, value); await h.click("CONTINUE");
    assert.match(h.errors.at(-1), /non-negative whole number/);
    assert.equal(h.calls.length, 0); assert.match(h.text, /Cooling Appliances/);
  });
}

for (const [label, value] of [["Input Power (W)", "0"], ["Input Power (W)", "-1"],
  ["Daily Use (Hours)", "-1"], ["Daily Use (Hours)", "25"]]) {
  test(`setup blocks invalid custom ${label}=${value}`, async () => {
    const h = mount(); await cooling(h); h.changeName("ac_qty", "1");
    h.change(label, "custom"); h.change(`Custom ${label}`, value); await h.click("CONTINUE");
    assert.equal(h.calls.length, 0); assert.ok(h.errors.length);
    assert.equal(h.control(`Custom ${label}`).props.value, value);
  });
}

test("setup waits for appliance save before navigating; profile failure gives an explicit warning", async () => {
  const h = mount(); await cooling(h); await finishSteps(h);
  h.holdProfile(); const saving = h.click("COMPLETE SETUP");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(h.calls.length, 2); assert.equal(h.navigation.length, 0); assert.equal(h.logins.length, 0);
  h.setProfileFailure(true); h.releaseProfile(); await saving;
  assert.equal(h.navigation.length, 1);
  assert.match(h.errors.at(-1), /Account saved, but appliance details failed/);
  assert.equal(h.successes.length, 0);
});

test("core save failure makes no appliance request and permits retry with the same draft", async () => {
  const h = mount(); await cooling(h); h.changeName("ac_qty", "1");
  h.change("Input Power (W)", "1500"); await finishSteps(h);
  h.setCoreFailure(true); await h.click("COMPLETE SETUP");
  assert.equal(h.calls.length, 1); assert.equal(h.navigation.length, 0);
  h.setCoreFailure(false); await h.click("COMPLETE SETUP");
  assert.equal(h.calls[2].body.acInputWatts, 1500);
});

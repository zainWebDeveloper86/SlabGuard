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

function mount() {
  const states = [], refs = [], effects = [], queued = [], requests = [], writes = [], errors = [], successes = [], logins = [];
  let cursor = 0, refCursor = 0, effectCursor = 0, tree, dirty = false, alive = true, lateWrites = 0;
  const auth = { user: { _id: "test-account", fullName: "Test", email: "test@example.test", role: "user", referenceNo: "test-reference", meterType: "single", sanctionedLoad: 0, unitTarget: 300, readingSchedule: { lastConfirmedReadingDate: "2026-10-10", expectedDayFrom: 20, expectedDayTo: 24 } }, login(value) { logins.push(value); auth.user = value; } };
  const deps = {
    ...acOptions,
    React: { Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    useAuth: () => auth, backend_url: "http://mock.invalid", WeatherLocationCard: "WeatherLocationCard", PeakReminderSetting: "PeakReminderSetting",
    toast: { success: (message) => successes.push(message), error: (message) => errors.push(message) },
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
      put: async (path, body) => { assert.equal(path, "/appliance-profile"); writes.push(body); return { data: { success: true } }; },
      post: () => assert.fail("No device-key requests allowed"), patch: (path, body) => { assert.equal(path, "/user/application"); let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); writes.push({ body, resolve, reject }); return promise; },
    },
  };
  for (const icon of new Set(source.match(/Lu\w+|FaHome/g))) deps[icon] = icon;
  const Component = new Function(...Object.keys(deps), `${executable}\nreturn Settings;`)(...Object.values(deps));
  function render() {
    do { dirty = false; cursor = refCursor = effectCursor = 0; tree = Component(); while (queued.length) queued.shift()(); } while (dirty && alive);
  }
  render();
  return { auth, logins, successes, render, requests, writes, errors, get tree() { return tree; }, get lateWrites() { return lateWrites; }, unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); } };
}
const tab = (h, label) => { button(h, label).props.onClick(); h.render(); };
async function settle(h) { for (let i = 0; i < 15; i++) await Promise.resolve(); h.render(); }


const input = (h, id) => nodes(h.tree).find((node) => node.props.id === id);
const enterElectricity = (h) => { tab(h, "Electricity"); input(h, "last-confirmed-reading").props.onChange({ target: { value: "2026-10-11" } }); h.render(); };
const success = (h, request) => request.resolve({ data: { success: true, user: { ...h.auth.user, ...request.body } } });

for (const outcome of ["success", "failure"]) {
  test('leaving Settings while electricity save is pending ignores late ' + outcome, async () => {
    const h = mount(); enterElectricity(h);
    const saving = button(h, "Save Changes").props.onClick(); h.render();
    assert.equal(h.writes.length, 1);
    const before = h.auth.user;
    h.unmount();
    if (outcome === "success") success(h, h.writes[0]);
    else h.writes[0].reject({ response: { data: { message: "Mock save failed" } } });
    await saving;
    assert.equal(h.lateWrites, 0);
    assert.equal(h.auth.user, before);
    assert.equal(h.logins.length, 0);
    assert.deepEqual(h.successes, []);
    assert.deepEqual(h.errors, []);
  });
}

test("mounted electricity save still updates the account and shows success", async () => {
  const h = mount(); enterElectricity(h);
  const saving = button(h, "Save Changes").props.onClick(); h.render();
  assert.equal(h.writes[0].body.readingSchedule.lastConfirmedReadingDate, "2026-10-11");
  assert.equal(h.writes[0].body.readingSchedule.expectedDayFrom, 20);
  assert.equal(h.writes[0].body.sanctionedLoad, 0);
  success(h, h.writes[0]); await saving; await settle(h);
  assert.equal(h.auth.user.readingSchedule.lastConfirmedReadingDate, "2026-10-11");
  assert.equal(h.logins.length, 1);
  assert.deepEqual(h.successes, ["Electricity details updated!"]);
  assert.equal(button(h, "Save Changes").props.disabled, false);
  h.unmount();
});

test("mounted save failure preserves the draft and a retry saves it", async () => {
  const h = mount(); enterElectricity(h);
  let saving = button(h, "Save Changes").props.onClick();
  h.writes[0].reject({ response: { data: { message: "Mock save failed" } } });
  await saving; await settle(h);
  assert.equal(input(h, "last-confirmed-reading").props.value, "2026-10-11");
  assert.equal(h.auth.user.readingSchedule.lastConfirmedReadingDate, "2026-10-10");
  assert.deepEqual(h.errors, ["Mock save failed"]);
  assert.deepEqual(h.successes, []);
  assert.equal(button(h, "Save Changes").props.disabled, false);
  saving = button(h, "Save Changes").props.onClick();
  success(h, h.writes[1]); await saving; await settle(h);
  assert.equal(h.auth.user.readingSchedule.lastConfirmedReadingDate, "2026-10-11");
  assert.equal(h.successes.length, 1);
  h.unmount();
});

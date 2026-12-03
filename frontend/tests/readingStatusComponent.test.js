import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";
import { getLatestReadingStatus } from "../src/utils/readingStatus.js";

const source = await readFile(new URL("../src/components/Common/ReadingStatus.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""), "ReadingStatus.jsx", { jsx: { runtime: "classic" } });
const executable = code.replace(/^export\s*\{[^}]*\};?/gm, "").replace(/^export default /gm, "");
const text = (node) => typeof node === "string" ? node : !node || typeof node !== "object" ? "" : node.children.flat(Infinity).map(text).join("");

function mount(get) {
  let states = [], effects = [], cursor = 0, effectCursor = 0, identity, tree, alive = true, lateWrites = 0, timerId = 0;
  const queued = [], timers = new Map();
  const auth = { user: { _id: "a" } };
  const deps = {
    getLatestReadingStatus,
    React: { createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }) },
    useAuth: () => auth,
    axiosServerInstance: { get: (url) => { assert.equal(url, "/usage/status/me"); return get(); } },
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value) => { if (!alive) lateWrites++; states[index] = typeof value === "function" ? value(states[index]) : value; }];
    },
    useEffect(callback, dependencies) {
      const index = effectCursor++;
      if (!effects[index] || dependencies.some((value, i) => !Object.is(value, effects[index].dependencies[i]))) {
        queued.push(() => { effects[index]?.cleanup?.(); effects[index] = { dependencies, cleanup: callback() }; });
      }
    },
    setInterval(callback, delay) { assert.equal(delay, 60000); const id = ++timerId; timers.set(id, callback); return id; },
    clearInterval(id) { timers.delete(id); },
  };
  const Component = new Function(...Object.keys(deps), `${executable}\nreturn ReadingStatus;`)(...Object.values(deps));
  function render() {
    const root = Component();
    if (root.props.key !== identity) {
      effects.forEach((effect) => effect.cleanup?.()); states = []; effects = []; identity = root.props.key;
    }
    cursor = effectCursor = 0;
    tree = root.type(root.props);
    while (queued.length) queued.shift()();
  }
  render();
  return {
    auth, render, timers, get text() { return text(tree); }, get lateWrites() { return lateWrites; },
    poll() { return [...timers.values()][0](); },
    unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); },
  };
}
const tick = async (h) => { await Promise.resolve(); await Promise.resolve(); h.render(); };
const empty = { esp32: null, simulator: null };
const record = { receivedAt: "2026-10-23T20:00:00Z", readingHour: "2026-09-01T00:00:00Z" };

for (const data of [
  null, {}, { success: false, status: empty }, { success: true, status: null },
  { success: true, status: {} }, { success: true, status: [] },
  { success: true, status: { esp32: null } },
  { success: true, status: { ...empty, esp32: false } },
  { success: true, status: { ...empty, simulator: "bad" } },
  { success: true, status: { ...empty, esp32: [] } },
]) {
  test(`malformed reading-status response shows unavailable: ${JSON.stringify(data)}`, async () => {
    const h = mount(async () => ({ data }));
    await tick(h);
    assert.equal(h.text, "Status unavailable");
    h.unmount();
  });
}

for (const [status, expected] of [
  [empty, "No data received yet"],
  [{ ...empty, esp32: { receivedAt: null, readingHour: null } }, "Sync time unavailable"],
  [{ ...empty, simulator: record }, "Last synced: 24 Oct, 01:00 PKT"],
  [{ ...empty, esp32: record }, "Last synced: 24 Oct, 01:00 PKT"],
]) {
  test(`valid reading-status response keeps compact label: ${expected}`, async () => {
    const h = mount(async () => ({ data: { success: true, status } }));
    await tick(h);
    assert.equal(h.text, expected);
    assert.doesNotMatch(h.text, /connected|online/i);
    h.unmount();
  });
}

test("malformed refresh replaces the old label with unavailable; next poll recovers", async () => {
  let data = { success: true, status: { ...empty, simulator: record } };
  const h = mount(async () => ({ data })); await tick(h);
  assert.match(h.text, /Last synced/);
  data = {}; await h.poll(); h.render();
  assert.equal(h.text, "Status unavailable");
  data = { success: true, status: empty }; await h.poll(); h.render();
  assert.equal(h.text, "No data received yet"); h.unmount();
});

test("network failure remains unavailable and a successful poll recovers", async () => {
  let fail = true;
  const h = mount(async () => { if (fail) throw new Error("Mock offline"); return { data: { success: true, status: empty } }; });
  await tick(h); assert.equal(h.text, "Status unavailable");
  fail = false; await h.poll(); h.render();
  assert.equal(h.text, "No data received yet"); h.unmount();
});

test("account changes and unmount ignore late responses and clear polling", async () => {
  const requests = [];
  const h = mount(() => new Promise((resolve) => requests.push(resolve)));
  h.auth.user = { _id: "b" }; h.render();
  requests[1]({ data: { success: true, status: empty } }); await tick(h);
  requests[0]({ data: { success: true, status: { ...empty, esp32: record } } }); await tick(h);
  assert.equal(h.text, "No data received yet");
  const polling = h.poll(); h.unmount();
  requests[2]({ data: {} }); await polling;
  assert.equal(h.lateWrites, 0); assert.equal(h.timers.size, 0);
});

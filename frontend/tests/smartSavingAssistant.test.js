import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { transformWithOxc } from "vite";

const source = await readFile(new URL("../src/components/Common/SmartSavingAssistant.jsx", import.meta.url), "utf8");
const { code } = await transformWithOxc(source.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, ""),
  "SmartSavingAssistant.jsx", { jsx: { runtime: "classic" } });
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node)
  : !node || typeof node !== "object" ? "" : node.children.flat(Infinity).map(text).join(" ");
const nodes = (node) => !node || typeof node !== "object" ? []
  : [node, ...node.children.flat(Infinity).flatMap(nodes)];

function mount() {
  let user = { _id: "a" }, day = "2026-11-04", tree, cursor, effectCursor, dirty, alive = true, lateWrites = 0;
  const states = [], effects = [], queued = [], requests = [];
  const deps = {
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children }) },
    LuZap: "LuZap", LuSparkles: "LuSparkles", AbortController,
    useAuth: () => ({ user }),
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value) => {
        if (!alive) lateWrites++;
        states[index] = typeof value === "function" ? value(states[index]) : value; dirty = true;
      }];
    },
    useEffect(callback, dependencies) {
      const index = effectCursor++;
      if (!effects[index] || dependencies.some((value, i) => value !== effects[index].dependencies[i])) {
        queued.push(() => { effects[index]?.cleanup?.(); effects[index] = { dependencies, cleanup: callback() }; });
      }
    },
    axiosServerInstance: { get(url, config) {
      assert.equal(url, "/saving-assistant/message"); assert.equal(config.timeout, 30000);
      return new Promise((resolve, reject) => requests.push({ resolve, reject, config }));
    } },
  };
  const executable = code.replace(/^export default /gm, "").replace(/^export\s*\{[^}]*\};?/gm, "");
  const Component = new Function(...Object.keys(deps), `${executable}; return SmartSavingAssistant;`)(...Object.values(deps));
  function render() {
    do { dirty = false; cursor = effectCursor = 0; tree = Component({ day });
      while (queued.length) queued.shift()();
    } while (dirty && alive);
  }
  render();
  return {
    requests, get text() { return text(tree); }, get lateWrites() { return lateWrites; },
    get tree() { return tree; },
    async settle() { for (let i = 0; i < 8; i++) await Promise.resolve(); if (alive) render(); },
    user(value) { user = value; render(); }, day(value) { day = value; render(); },
    retry() { nodes(tree).find((node) => node.type === "button").props.onClick(); render(); },
    unmount() { alive = false; effects.forEach((effect) => effect.cleanup?.()); },
  };
}
const reply = (message, source = "fallback", extra = {}) => ({ data: { success: true,
  suggestion: { message, source, ...extra } } });

test("loading then one fallback message with no AI badge or internal reason", async () => {
  const h = mount(); assert.match(h.text, /Loading your suggestion/);
  h.requests[0].resolve(reply("Keep rooms efficient.", "fallback", { reason: "application-limit" }));
  await h.settle(); assert.match(h.text, /Keep rooms efficient/);
  assert.doesNotMatch(h.text, /application-limit|\bAI\b|Retry/);
});

test("real Gemini source adds AI badge and message is escaped React text", async () => {
  const h = mount(); h.requests[0].resolve(reply("Simple advice.", "gemini")); await h.settle();
  assert.match(h.text, /\bAI\b/);
  assert.ok(nodes(h.tree).every((node) => !node.props.dangerouslySetInnerHTML));
});

test("failed request and malformed data show Retry; retry hides old error", async () => {
  const h = mount(); h.requests[0].reject(new Error("offline")); await h.settle();
  assert.match(h.text, /Suggestion unavailable/); assert.match(h.text, /Retry/);
  h.retry(); assert.match(h.text, /Loading your suggestion/);
  h.requests[1].resolve({ data: { success: true, suggestion: { message: "", source: "gemini" } } });
  await h.settle(); assert.match(h.text, /Suggestion unavailable/);
  h.retry(); h.requests[2].resolve(reply("Recovered.")); await h.settle();
  assert.match(h.text, /Recovered/); assert.doesNotMatch(h.text, /Retry/);
});

test("account switch hides previous tip immediately; late response cannot overwrite next user", async () => {
  const h = mount(); const first = h.requests[0];
  h.user({ _id: "b" }); assert.equal(first.config.signal.aborted, true);
  h.requests[1].resolve(reply("User B tip.")); await h.settle();
  first.resolve(reply("User A tip.")); await h.settle();
  assert.match(h.text, /User B tip/); assert.doesNotMatch(h.text, /User A tip/);
  h.user({ _id: "c" }); assert.doesNotMatch(h.text, /User B tip/);
});

test("Pakistan day/settings change reloads; logout hides tips and makes no request", async () => {
  const h = mount(); h.requests[0].resolve(reply("Old tip.")); await h.settle();
  h.day("2026-11-05"); assert.equal(h.requests.length, 2); assert.doesNotMatch(h.text, /Old tip/);
  h.user({ _id: "a", unitTarget: 400 }); assert.equal(h.requests.length, 3);
  h.user(null); assert.equal(h.requests.length, 3); assert.match(h.text, /Sign in/);
  h.requests[2].resolve(reply("Must stay hidden.")); await h.settle();
  assert.doesNotMatch(h.text, /Must stay hidden/);
});

test("unmount aborts request and blocks late state updates", async () => {
  const h = mount(); h.unmount(); assert.equal(h.requests[0].config.signal.aborted, true);
  h.requests[0].resolve(reply("Too late.")); await h.settle(); assert.equal(h.lateWrites, 0);
});

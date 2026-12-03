import assert from "node:assert/strict";
import test from "node:test";
import router from "../routes/savingAssistant.routes.js";
import { isAuthenticated } from "../middleware/auth.middleware.js";
import { createSavingAssistantController, getMySavingSuggestion } from "../controllers/savingAssistant.controller.js";

function invoke(handler, id) {
  return new Promise((resolve) => {
    const headers = {};
    const res = { set(key, value) { headers[key] = value; return this; },
      status(code) { this.code = code; return this; },
      json(data) { resolve({ data, code: this.code, headers }); } };
    handler({ user: id ? { _id: id } : null, query: { userId: "another-account" },
      body: { userId: "another-account" } }, res, (error) => resolve({ error }));
  });
}

test("message route runs authentication before its controller", () => {
  const route = router.stack.find((entry) => entry.route?.path === "/message").route;
  assert.equal(route.methods.get, true);
  assert.deepEqual(route.stack.map((layer) => layer.handle), [isAuthenticated, getMySavingSuggestion]);
});

test("controller uses authenticated ID only and prevents shared caching", async () => {
  const calls = [];
  const handler = createSavingAssistantController(async (id) => {
    calls.push(id); return { message: `Tip for ${id}`, source: "fallback", reason: "disabled", cached: true };
  });
  const [a, b] = await Promise.all([invoke(handler, "a"), invoke(handler, "b")]);
  assert.deepEqual(calls, ["a", "b"]);
  assert.equal(a.data.suggestion.message, "Tip for a");
  assert.equal(b.data.suggestion.message, "Tip for b");
  assert.equal(a.code, 200); assert.equal(a.headers["Cache-Control"], "no-store");
});

test("missing login never calls message storage", async () => {
  const result = await invoke(createSavingAssistantController(() => assert.fail("Unexpected service call")));
  assert.equal(result.error.statusCode, 401);
});

test("database errors propagate instead of returning a successful tip", async () => {
  const failure = new Error("Storage unavailable");
  const result = await invoke(createSavingAssistantController(async () => { throw failure; }), "a");
  assert.equal(result.error, failure);
});

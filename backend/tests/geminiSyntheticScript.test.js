import assert from "node:assert/strict";
import test from "node:test";
import { runSyntheticGeminiTest } from "../scripts/testGeminiSynthetic.js";

for (const [scenario, actionId] of [["geyser", "electric-geyser"], ["on-track", "unused-rooms"]]) {
  test(`${scenario} makes one call for its own eligible action`, async () => {
    const lines = []; let calls = 0;
    const code = await runSyntheticGeminiTest({ apiKey: "fake", scenario, write: (line) => lines.push(line),
      http: { post: async (_url, body) => {
        calls++;
        const input = JSON.parse(body.contents[0].parts[0].text);
        assert.equal(input.selectedAction.id, actionId);
        assert.deepEqual(input.selectedAction.numericTokens, []);
        assert.ok(!/\bACs?\b/.test(input.selectedAction.message));
        return { data: { candidates: [{ finishReason: "STOP", content: { parts: [{
          text: JSON.stringify({ message: input.selectedAction.message }),
        }] } }] } };
      } } });
    assert.equal(code, 0); assert.equal(calls, 1);
    const message = lines.find((line) => line.startsWith("Message:"));
    assert.ok(!message.includes("kWh/day"));
    if (scenario === "on-track") assert.ok(message.includes("20 kWh below your monthly target"));
    else assert.ok(!message.includes("kWh"));
  });
}

test("unknown scenario fails before HTTP", async () => {
  assert.equal(await runSyntheticGeminiTest({ apiKey: "fake", scenario: "unknown", write() {},
    http: { post: () => assert.fail("No call expected") } }), 1);
});

test("no key means no request", async () => {
  const lines = [];
  const code = await runSyntheticGeminiTest({ apiKey: "", write: (line) => lines.push(line),
    http: { post: () => assert.fail("No call expected") } });
  assert.equal(code, 1); assert.match(lines.join(" "), /No key configured/);
});

test("one mocked call uses only synthetic data and does not claim fallback success", async () => {
  const lines = []; let calls = 0;
  const code = await runSyntheticGeminiTest({ apiKey: "fake-secret", write: (line) => lines.push(line),
    http: { post: async (_url, body, config) => {
      calls++;
      assert.equal(config.timeout, 30000);
      const input = JSON.parse(body.contents[0].parts[0].text);
      assert.equal(input.selectedAction.id, "ac-reduce-30");
      assert.deepEqual(input.selectedAction.numericTokens, ["3", "30"]);
      assert.deepEqual(input.selectedAction.requiredPhrases,
        ["If comfortable", "one of your 3 ACs", "30 minutes less per day"]);
      assert.match(input.selectedAction.message, /one of your 3 ACs/);
      return { data: { candidates: [{ finishReason: "STOP", content: { parts: [{
        text: JSON.stringify({ message: "If comfortable, use one of your 3 ACs 30 minutes less per day." }),
      }] } }] } };
    } } });
  assert.equal(code, 0); assert.equal(calls, 1);
  assert.match(lines.join(" "), /0.6 kWh\/day/);
  assert.ok(!lines.join(" ").includes("fake-secret"));
});

test("standalone timeout returns failure after one attempt without retry", async () => {
  let calls = 0; const lines = [];
  const code = await runSyntheticGeminiTest({ apiKey: "fake", write: (line) => lines.push(line),
    http: { post: async (_url, _body, config) => {
      calls++; assert.equal(config.timeout, 30000); throw { code: "ECONNABORTED" };
    } } });
  assert.equal(code, 1); assert.equal(calls, 1);
  assert.match(lines.join(" "), /Test did not pass: timeout/);
});

for (const status of [401, 429, 503]) {
  test(`HTTP ${status} fails once without leaking credentials or substituting success`, async () => {
    let calls = 0; const lines = [];
    const code = await runSyntheticGeminiTest({ apiKey: "fake-secret", write: (line) => lines.push(line),
      http: { post: async () => { calls++; throw { response: { status }, message: "fake-secret" }; } } });
    assert.equal(code, 1); assert.equal(calls, 1);
    assert.ok(!lines.join(" ").includes("fake-secret"));
    assert.ok(!lines.join(" ").includes("PASS:"));
  });
}

test("number diagnostics distinguish missing or extra tokens without echoing raw digits/text", async () => {
  for (const [message, counts] of [
    ["If comfortable, use one of your three ACs 30 minutes less per day.", "expected=2, received=1, missing=1, extra=0"],
    ["If comfortable, use one of your 3 ACs 30 minutes less per day for 987654321 days.", "expected=2, received=3, missing=0, extra=1"],
  ]) {
    const lines = [];
    const code = await runSyntheticGeminiTest({ apiKey: "fake", write: (line) => lines.push(line),
      http: { post: async () => ({ data: { candidates: [{ finishReason: "STOP", content: {
        parts: [{ text: JSON.stringify({ message }) }],
      } }] } }) } });
    assert.equal(code, 1);
    assert.ok(lines.includes(`Numeric token counts: ${counts}`));
    assert.ok(!lines.join(" ").includes("987654321"));
    assert.ok(!lines.join(" ").includes(message));
  }
});

test("malformed provider response fails instead of reporting fallback as Gemini", async () => {
  const lines = [];
  const code = await runSyntheticGeminiTest({ apiKey: "fake", write: (line) => lines.push(line),
    http: { post: async () => ({ data: {} }) } });
  assert.equal(code, 1); assert.match(lines.join(" "), /invalid-response/);
  assert.match(lines.join(" "), /Validation check: candidate-count/);
});

for (const [data, expected] of [
  [{ candidates: [{ finishReason: "MAX_TOKENS" }] }, "output-token-limit"],
  [{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "PRIVATE RAW TEXT" }] } }] }, "invalid-json"],
  [{ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
    message: "Use one of your 3 ACs 30 minutes less per day.",
  }) }] } }] }, "ac-comfort-qualification"],
]) {
  test(`safe diagnostics identify ${expected} without raw response`, async () => {
    const lines = [];
    const code = await runSyntheticGeminiTest({ apiKey: "PRIVATE KEY", write: (line) => lines.push(line),
      http: { post: async () => ({ data }) } });
    assert.equal(code, 1);
    assert.ok(lines.includes(`Validation check: ${expected}`));
    assert.ok(!lines.join(" ").includes("PRIVATE"));
  });
}

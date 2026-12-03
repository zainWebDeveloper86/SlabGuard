import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { pakistanDate, pakistanDayBounds, pakistanHour, shiftPakistanDate } from "../utils/pakistanTime.js";

// Execute the actual simulator functions with fake HTTP, dotenv and key-file
// access. The real script, credential files, network and database never run.
const original = await readFile(new URL("../scripts/simulateIotData.js", import.meta.url), "utf8");
const source = original.replace(/^import[\s\S]*?from "[^"]+";\s*/gm, "");
const functions = source.slice(0, source.indexOf("const arg =")) + "\nglobalThis.simulator = { backfill, liveTick };";

function mount(instant, failEvery = 0, cliArg) {
  const calls = [], messages = [], errors = [];
  const fixed = new Date(instant).getTime();
  class FrozenDate extends Date {
    constructor(...args) { super(...(args.length ? args : [fixed])); }
    static now() { return fixed; }
  }
  const context = {
    Date: FrozenDate, Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    pakistanDayBounds, pakistanHour, shiftPakistanDate,
    dotenv: { config() {} },
    fs: {
      existsSync(path) { assert.equal(path, "./.device-key.json"); return true; },
      readFileSync(path) { assert.equal(path, "./.device-key.json"); return JSON.stringify({ deviceApiKey: "synthetic-test-key" }); },
    },
    axios: { post: async (url, body, options) => {
      assert.equal(url, "http://mock.invalid/api/usage/hourlyUsage");
      assert.equal(options.headers["x-device-key"], "synthetic-test-key");
      assert.equal(body.source, "simulator");
      assert.ok(Number.isFinite(body.units) && body.units >= 0);
      calls.push(body);
      if (failEvery && calls.length % failEvery === 0) throw new Error("Mock upload failure");
    } },
    console: { log: (...args) => messages.push(args.join(" ")), error: (...args) => errors.push(args.join(" ")) },
    process: {
      env: { SIMULATOR_API_BASE: "http://mock.invalid/api" },
      argv: ["node", "scripts/simulateIotData.js", ...(cliArg ? [cliArg] : [])],
      exitCode: 0,
      exit: () => assert.fail("Unexpected exit"),
    },
  };
  const executable = cliArg === undefined ? functions
    : source.replace("backfill(Number(arg.split(\"=\")[1]));", "globalThis.pending = backfill(Number(arg.split(\"=\")[1]));");
  vm.runInNewContext(executable, context, { filename: "simulateIotData.js", timeout: 1000 });
  return { ...context.simulator, calls, messages, errors, pending: context.pending, get exitCode() { return context.process.exitCode; } };
}

for (const days of [0, -1, 1.5, NaN, Infinity, -Infinity]) {
  test(`invalid backfill days ${String(days)} fail before any upload`, async () => {
    const h = mount("2026-10-29T12:00:00+05:00");
    await h.backfill(days);
    assert.equal(h.calls.length, 0);
    assert.equal(h.exitCode, 1);
    assert.match(h.errors.join(" "), /positive whole number/);
    assert.equal(h.messages.length, 0);
  });
}

for (const arg of ["--backfill=0", "--backfill=-1", "--backfill=1.5", "--backfill=abc", "--backfill=", "--backfill=Infinity"]) {
  test(`CLI ${arg} reports failure without uploads`, async () => {
    const h = mount("2026-10-29T12:00:00+05:00", 0, arg);
    await h.pending;
    assert.equal(h.calls.length, 0);
    assert.equal(h.exitCode, 1);
    assert.match(h.errors.join(" "), /positive whole number/);
    assert.equal(h.messages.length, 0);
  });
}

test("CLI --backfill=1 still uploads exactly one completed Pakistan day", async () => {
  const h = mount("2026-10-29T12:00:00+05:00", 0, "--backfill=1");
  await h.pending;
  assert.equal(h.calls.length, 24);
  assert.equal(h.exitCode, 0);
  assert.equal(h.errors.length, 0);
});

for (const [days, now, first, last] of [
  [1, "2026-10-29T12:00:00+05:00", "2026-10-28", "2026-10-28"],
  [14, "2026-10-29T12:00:00+05:00", "2026-10-15", "2026-10-28"],
  [30, "2026-10-29T12:00:00+05:00", "2026-09-29", "2026-10-28"],
  [30, "2026-10-29T00:30:00+05:00", "2026-09-29", "2026-10-28"],
  [2, "2027-01-01T00:01:00+05:00", "2026-12-30", "2026-12-31"],
  [2, "2024-03-01T12:00:00+05:00", "2024-02-28", "2024-02-29"],
  [30, "2026-11-03T12:00:00+05:00", "2026-10-04", "2026-11-02"],
]) {
  test(`${days} completed Pakistan days at ${now} contain exactly 24 distinct hours each`, async () => {
    const h = mount(now);
    await h.backfill(days);
    assert.equal(h.calls.length, days * 24);
    assert.equal(new Set(h.calls.map((row) => row.timestamp)).size, days * 24);
    assert.equal(h.calls[0].timestamp, new Date(`${first}T00:00:00+05:00`).toISOString());
    assert.equal(h.calls.at(-1).timestamp, new Date(`${last}T23:00:00+05:00`).toISOString());
    const counts = new Map();
    for (const [i, row] of h.calls.entries()) {
      const instant = new Date(row.timestamp), day = pakistanDate(instant);
      assert.notEqual(day, pakistanDate(new Date(now)));
      assert.ok(instant < new Date(now));
      assert.equal(instant.getTime() % 3600000, 0);
      if (i) assert.equal(instant.getTime() - new Date(h.calls[i - 1].timestamp).getTime(), 3600000);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    assert.equal(counts.size, days);
    assert.ok([...counts.values()].every((count) => count === 24));
    assert.match(h.messages.at(-1), new RegExp(`Backfilled ${days * 24} hourly readings`));
  });
}

test("failed uploads keep all 720 attempts but only successful uploads are counted", async () => {
  const h = mount("2026-10-29T12:00:00+05:00", 10);
  await h.backfill(30);
  assert.equal(h.calls.length, 720);
  assert.equal(h.errors.length, 72);
  assert.match(h.messages.at(-1), /Backfilled 648 hourly readings/);
});

for (const [instant, hour, peak] of [
  ["2026-10-29T18:30:00+05:00", 18, true],
  ["2026-10-29T02:30:00+05:00", 2, false],
]) {
  test(`live mode uses Pakistan hour ${hour} for the usage curve and log`, async () => {
    const h = mount(instant);
    await h.liveTick();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].timestamp, new Date(instant).toISOString());
    assert.equal(h.calls[0].units > 1, peak);
    assert.match(h.messages.at(-1), new RegExp(`hour ${hour}:00 PKT`));
  });
}

"use strict";
/* Minimal zero-dependency test runner for core.js logic. */
const assert = require("assert");
const core = require("../core.js");

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log("  ok  " + name); }
  catch (e) { fail++; console.error("FAIL  " + name + "\n      " + e.message); }
}

const day = (s) => new Date(s).getTime();

/* ---------- parseTs ---------- */
test("parseTs: ISO string", () => {
  assert.strictEqual(core.parseTs("2021-03-04T00:00:00Z"), Date.parse("2021-03-04T00:00:00Z"));
});
test("parseTs: epoch ms passes through", () => {
  assert.strictEqual(core.parseTs(1614816000000), 1614816000000);
});
test("parseTs: epoch seconds upscaled to ms", () => {
  assert.strictEqual(core.parseTs(1614816000), 1614816000000);
});
test("parseTs: numeric string", () => {
  assert.strictEqual(core.parseTs("1614816000000"), 1614816000000);
});
test("parseTs: garbage → NaN", () => {
  assert.ok(Number.isNaN(core.parseTs("not a date")));
  assert.ok(Number.isNaN(core.parseTs(null)));
});

/* ---------- normalize ---------- */
test("normalize: {messages:[...]} with aliases, sorted ascending", () => {
  const { msgs, title } = core.normalize({
    conversation: { name: "Chat" },
    messages: [
      { timestamp: "2021-03-04T10:00:00Z", from: "Sam", content: "later" },
      { ts: "2021-03-01T10:00:00Z", author: "Me", body: "earlier" },
    ],
  });
  assert.strictEqual(title, "Chat");
  assert.strictEqual(msgs.length, 2);
  assert.ok(msgs[0].ts < msgs[1].ts, "sorted ascending");
  assert.strictEqual(msgs[0].text, "earlier");
  assert.strictEqual(msgs[0].sender, "Me");
});
test("normalize: bare array works", () => {
  const { msgs } = core.normalize([{ time: 1614816000, sender_name: "X", message: "hi" }]);
  assert.strictEqual(msgs.length, 1);
  assert.strictEqual(msgs[0].sender, "X");
  assert.strictEqual(msgs[0].text, "hi");
});
test("normalize: skips entries with invalid timestamps", () => {
  const { msgs } = core.normalize([
    { timestamp: "nope", text: "drop me" },
    { timestamp: "2021-01-01T00:00:00Z", text: "keep me" },
  ]);
  assert.strictEqual(msgs.length, 1);
  assert.strictEqual(msgs[0].text, "keep me");
});
test("normalize: missing sender defaults to unknown", () => {
  const { msgs } = core.normalize([{ timestamp: 1614816000, text: "x" }]);
  assert.strictEqual(msgs[0].sender, "unknown");
});
test("normalize: throws when no valid messages", () => {
  assert.throws(() => core.normalize([{ text: "no ts" }]));
});

/* ---------- floorTo ---------- */
test("floorTo: day strips time", () => {
  assert.strictEqual(core.floorTo(day("2021-03-04T15:22:10"), "day"), day("2021-03-04T00:00:00"));
});
test("floorTo: month → first of month", () => {
  assert.strictEqual(core.floorTo(day("2021-03-04T15:22:10"), "month"), day("2021-03-01T00:00:00"));
});
test("floorTo: year → Jan 1", () => {
  assert.strictEqual(core.floorTo(day("2021-03-04T15:22:10"), "year"), day("2021-01-01T00:00:00"));
});
test("floorTo: week → Monday", () => {
  // 2021-03-04 is a Thursday → Monday is 2021-03-01
  assert.strictEqual(core.floorTo(day("2021-03-04T15:22:10"), "week"), day("2021-03-01T00:00:00"));
});
test("floorTo: hour", () => {
  assert.strictEqual(core.floorTo(day("2021-03-04T15:22:10"), "hour"), day("2021-03-04T15:00:00"));
});

/* ---------- addUnit ---------- */
test("addUnit: month handles year rollover", () => {
  assert.strictEqual(core.addUnit(day("2021-12-15T00:00:00"), "month", 1), day("2022-01-15T00:00:00"));
});
test("addUnit: day", () => {
  assert.strictEqual(core.addUnit(day("2021-03-04T00:00:00"), "day", 1), day("2021-03-05T00:00:00"));
});
test("floorTo+addUnit: month buckets tile a year into 12", () => {
  let t = core.floorTo(day("2021-06-15"), "year");
  let count = 0;
  const end = core.addUnit(t, "year", 1);
  while (t < end) { t = core.addUnit(t, "month", 1); count++; }
  assert.strictEqual(count, 12);
});

/* ---------- chooseUnit ---------- */
test("chooseUnit: 2 days with 30 buckets picks day", () => {
  // minute=2880, hour=48 both exceed 30; day=2 fits.
  assert.strictEqual(core.chooseUnit(2 * 86400000, 30), "day");
});
test("chooseUnit: a year with few buckets picks coarse unit", () => {
  const span = 365 * 86400000;
  // With only 15 buckets allowed, day (365) and week (52) overflow → month (12).
  assert.strictEqual(core.chooseUnit(span, 15), "month");
});
test("chooseUnit: tiny span picks minute", () => {
  assert.strictEqual(core.chooseUnit(3600000, 100), "minute");
});
test("chooseUnit: enormous span falls back to year", () => {
  assert.strictEqual(core.chooseUnit(100 * 365 * 86400000, 5), "year");
});

/* ---------- lowerBound ---------- */
test("lowerBound: finds first index >= x", () => {
  const a = [10, 20, 20, 30, 40];
  assert.strictEqual(core.lowerBound(a, 20), 1);
  assert.strictEqual(core.lowerBound(a, 25), 3);
  assert.strictEqual(core.lowerBound(a, 5), 0);
  assert.strictEqual(core.lowerBound(a, 100), 5);
});
test("lowerBound: range counting", () => {
  const a = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const count = core.lowerBound(a, 8) - core.lowerBound(a, 3); // [3,8) → 3,4,5,6,7
  assert.strictEqual(count, 5);
});

/* ---------- generateSample ---------- */
test("generateSample: deterministic, plausible, normalizes cleanly", () => {
  const a = core.generateSample();
  const b = core.generateSample();
  assert.strictEqual(a.messages.length, b.messages.length, "deterministic count");
  assert.ok(a.messages.length > 5000, "produces a sizable dataset, got " + a.messages.length);
  const { msgs } = core.normalize(a);
  assert.ok(msgs[0].ts >= new Date("2021-01-01").getTime());
  assert.ok(msgs[msgs.length - 1].ts <= new Date("2023-01-01").getTime());
  const senders = new Set(msgs.map((m) => m.sender));
  assert.deepStrictEqual([...senders].sort(), ["Me", "Sam"]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

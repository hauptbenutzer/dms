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

/* ---------- parseChatText ---------- */
const SAMPLE_TXT = [
  "+++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++",
  "2011/10/12 17:23 Yasmin Gül",
  "Hey,",
  "du kriegst noch Geld von mir :)",
  "+++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++",
  "2011/10/12 18:05 Me",
  "kein stress :)",
].join("\n");

test("parseChatText: parses delimited blocks with multi-line bodies", () => {
  const { messages } = core.parseChatText(SAMPLE_TXT);
  assert.strictEqual(messages.length, 2);
  assert.strictEqual(messages[0].sender, "Yasmin Gül");
  assert.strictEqual(messages[0].text, "Hey,\ndu kriegst noch Geld von mir :)");
  assert.strictEqual(messages[1].sender, "Me");
  assert.strictEqual(messages[0].timestamp, new Date(2011, 9, 12, 17, 23, 0).getTime());
});

test("parseChatText: handles a leading delimiter and trailing blank lines", () => {
  const txt = "+++\n2020/01/02 09:00 A\nhi\n\n";
  const { messages } = core.parseChatText(txt);
  assert.strictEqual(messages.length, 1);
  assert.strictEqual(messages[0].text, "hi");
});

test("parseChatText: accepts optional seconds in the header", () => {
  const { messages } = core.parseChatText("+++\n2020/01/02 09:00:30 A\nyo");
  assert.strictEqual(messages[0].timestamp, new Date(2020, 0, 2, 9, 0, 30).getTime());
});

test("parseChatText: empty body is allowed", () => {
  const { messages } = core.parseChatText("+++\n2020/01/02 09:00 A\n+++\n2020/01/02 09:01 B\nyo");
  assert.strictEqual(messages.length, 2);
  assert.strictEqual(messages[0].text, "");
});

test("parseChatText: throws on text with no valid headers", () => {
  assert.throws(() => core.parseChatText("just some notes\nno headers here"));
});

test("parseChatText → normalize: flows through end to end", () => {
  const { msgs } = core.normalize(core.parseChatText(SAMPLE_TXT));
  assert.strictEqual(msgs.length, 2);
  assert.ok(msgs[0].ts < msgs[1].ts);
  assert.strictEqual(msgs[0].sender, "Yasmin Gül");
});

/* ---------- parseInput (format auto-detection) ---------- */
test("parseInput: detects JSON by content", () => {
  const raw = core.parseInput('{"messages":[{"timestamp":1614816000,"sender":"X","text":"hi"}]}');
  assert.strictEqual(raw.messages.length, 1);
});

test("parseInput: detects JSON array", () => {
  const raw = core.parseInput('[{"ts":1614816000,"from":"X","body":"hi"}]');
  assert.ok(Array.isArray(raw));
});

test("parseInput: detects plain-text chat", () => {
  const raw = core.parseInput(SAMPLE_TXT, "yasmin.txt");
  assert.strictEqual(raw.messages.length, 2);
  assert.strictEqual(raw.messages[0].sender, "Yasmin Gül");
});

test("parseInput: .json filename with text content still parses as text fallback", () => {
  // Defensive: a misnamed file shouldn't hard-fail if it's clearly the text format.
  const raw = core.parseInput(SAMPLE_TXT, "weird.json");
  assert.strictEqual(raw.messages.length, 2);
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

/* ---------- projection geometry ---------- */
const PLOT = { x: 50, y: 20, w: 400, h: 300 };
const SPAN = 1000;

test("makeGeom: horizontal maps time→x, value up from bottom", () => {
  const g = core.makeGeom(false, PLOT, SPAN);
  assert.strictEqual(g.tStart, PLOT.x);
  assert.strictEqual(g.tLen, PLOT.w);
  assert.strictEqual(g.baseline, PLOT.y + PLOT.h); // bottom
  assert.strictEqual(g.vLen, PLOT.h);
  assert.strictEqual(g.vSign, -1); // value grows up (decreasing y)
});

test("makeGeom: vertical maps time→y, value right from left", () => {
  const g = core.makeGeom(true, PLOT, SPAN);
  assert.strictEqual(g.tStart, PLOT.y);
  assert.strictEqual(g.tLen, PLOT.h);
  assert.strictEqual(g.baseline, PLOT.x); // left
  assert.strictEqual(g.vLen, PLOT.w);
  assert.strictEqual(g.vSign, 1);
});

test("projTime: horizontal start→left edge, end→right edge", () => {
  const g = core.makeGeom(false, PLOT, SPAN);
  assert.strictEqual(core.projTime(g, 0, 0), PLOT.x);
  assert.strictEqual(core.projTime(g, 0, SPAN), PLOT.x + PLOT.w);
  assert.strictEqual(core.projTime(g, 0, SPAN / 2), PLOT.x + PLOT.w / 2);
});

test("projTime: vertical start→top edge, end→bottom edge", () => {
  const g = core.makeGeom(true, PLOT, SPAN);
  assert.strictEqual(core.projTime(g, 0, 0), PLOT.y);          // earliest at top
  assert.strictEqual(core.projTime(g, 0, SPAN), PLOT.y + PLOT.h); // latest at bottom
});

test("projTime/projInvTime: round-trip both orientations", () => {
  for (const vertical of [false, true]) {
    const g = core.makeGeom(vertical, PLOT, SPAN);
    for (const t of [0, 137, 500, 999, SPAN]) {
      const p = core.projTime(g, 0, t);
      assert.ok(Math.abs(core.projInvTime(g, 0, p) - t) < 1e-9, `round-trip t=${t} vertical=${vertical}`);
    }
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

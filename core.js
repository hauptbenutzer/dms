"use strict";
/* ============================================================
 * core.js — pure, environment-agnostic logic for DM Explorer.
 * Loaded as a classic script in the browser (attaches to window)
 * and via require() in Node for tests. No DOM access here.
 * ============================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== "undefined" ? self : this, function () {
  /* Calendar units, smallest → largest, with approx ms for picking. */
  const UNITS = [
    { name: "minute", ms: 60_000 },
    { name: "hour", ms: 3_600_000 },
    { name: "day", ms: 86_400_000 },
    { name: "week", ms: 7 * 86_400_000 },
    { name: "month", ms: 30 * 86_400_000 },
    { name: "year", ms: 365 * 86_400_000 },
  ];

  function parseTs(v) {
    if (v == null) return NaN;
    if (typeof v === "number") {
      return v < 1e12 ? v * 1000 : v; // < 1e12 ⇒ epoch seconds
    }
    if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) {
      const n = Number(v);
      return n < 1e12 ? n * 1000 : n;
    }
    const t = Date.parse(v);
    return Number.isNaN(t) ? NaN : t;
  }

  function pick(obj, keys) {
    for (const k of keys) {
      if (obj[k] != null && obj[k] !== "") return obj[k];
    }
    return undefined;
  }

  function normalize(raw) {
    let arr;
    let title = "Messages";
    if (Array.isArray(raw)) {
      arr = raw;
    } else if (raw && typeof raw === "object") {
      arr = raw.messages || raw.dms || raw.data || raw.items || [];
      title =
        (raw.conversation && (raw.conversation.name || raw.conversation.title)) ||
        raw.name || raw.title || title;
    } else {
      throw new Error("Unrecognized JSON shape.");
    }
    if (!Array.isArray(arr)) throw new Error("Could not find a messages array.");

    const msgs = [];
    for (const m of arr) {
      if (!m || typeof m !== "object") continue;
      const ts = parseTs(
        pick(m, ["timestamp", "time", "date", "ts", "created_at", "createdAt", "sent_at"])
      );
      if (Number.isNaN(ts)) continue;
      const sender =
        pick(m, ["sender", "from", "author", "user", "sender_name", "senderName", "name"]) ??
        "unknown";
      const text = pick(m, ["text", "content", "message", "body", "value"]) ?? "";
      msgs.push({ ts, sender: String(sender), text: String(text), raw: m });
    }
    if (msgs.length === 0) throw new Error("No messages with valid timestamps were found.");

    msgs.sort((a, b) => a.ts - b.ts);
    return { msgs, title };
  }

  /* ----------------------------------------------------------
   * Plain-text chat parser.
   * Messages are separated by a line of '+' characters; the first
   * line of each block is a header "YYYY/MM/DD HH:MM[:SS] Sender Name"
   * and everything after it (until the next delimiter) is the body:
   *
   *   +++++++++++++++++++++++++++++++++++++++
   *   2011/10/12 17:23 Yasmin Gül
   *   Hey,
   *   du kriegst noch Geld von mir :)
   * ---------------------------------------------------------- */
  const TEXT_DELIM = /^\++\s*$/;            // a line of only '+'
  const TEXT_HEADER =
    /^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(.+?)\s*$/;

  function parseChatText(text) {
    const lines = text.replace(/^﻿/, "").split(/\r?\n/);

    // Split into blocks separated by delimiter lines.
    const blocks = [];
    let cur = [];
    for (const l of lines) {
      if (TEXT_DELIM.test(l)) {
        if (cur.length) blocks.push(cur);
        cur = [];
      } else {
        cur.push(l);
      }
    }
    if (cur.length) blocks.push(cur);

    const messages = [];
    for (const block of blocks) {
      let k = 0;
      while (k < block.length && block[k].trim() === "") k++; // skip leading blanks
      if (k >= block.length) continue;
      const m = TEXT_HEADER.exec(block[k]);
      if (!m) continue; // not a message block (e.g. preamble)
      const ts = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0).getTime();
      const body = block.slice(k + 1).join("\n").replace(/\s+$/, "");
      messages.push({ timestamp: ts, sender: m[7], text: body });
    }
    if (messages.length === 0) {
      throw new Error("No messages found. Expected '+++' separators with a 'YYYY/MM/DD HH:MM Sender' header.");
    }
    return { messages };
  }

  // Auto-detect format from filename/content, returning a raw object
  // that normalize() understands. JSON or the plain-text chat format.
  function parseInput(text, filename = "") {
    const trimmed = text.replace(/^﻿/, "").trimStart();
    const looksJson =
      /\.json$/i.test(filename) || trimmed[0] === "{" || trimmed[0] === "[";
    if (looksJson) {
      try {
        return JSON.parse(text);
      } catch (e) {
        // Fall through to the text parser only if it isn't clearly JSON.
        if (trimmed[0] === "{" || trimmed[0] === "[") throw e;
      }
    }
    return parseChatText(text);
  }

  function floorTo(ms, unit) {
    const d = new Date(ms);
    switch (unit) {
      case "minute": d.setSeconds(0, 0); break;
      case "hour": d.setMinutes(0, 0, 0); break;
      case "day": d.setHours(0, 0, 0, 0); break;
      case "week": {
        d.setHours(0, 0, 0, 0);
        const dow = (d.getDay() + 6) % 7; // Monday = 0
        d.setDate(d.getDate() - dow);
        break;
      }
      case "month": d.setHours(0, 0, 0, 0); d.setDate(1); break;
      case "year": d.setHours(0, 0, 0, 0); d.setMonth(0, 1); break;
    }
    return d.getTime();
  }

  function addUnit(ms, unit, n) {
    const d = new Date(ms);
    switch (unit) {
      case "minute": d.setMinutes(d.getMinutes() + n); break;
      case "hour": d.setHours(d.getHours() + n); break;
      case "day": d.setDate(d.getDate() + n); break;
      case "week": d.setDate(d.getDate() + 7 * n); break;
      case "month": d.setMonth(d.getMonth() + n); break;
      case "year": d.setFullYear(d.getFullYear() + n); break;
    }
    return d.getTime();
  }

  /* ---- Orientation-aware projection geometry ----
   * Maps the timeline's "time" and "value" (count) axes onto screen axes.
   *   horizontal: time → x, value grows up from the bottom baseline.
   *   vertical:   time → y, value grows right from the left baseline.
   * plot = { x, y, w, h } is the drawable region; span is the visible ms range.
   */
  function makeGeom(vertical, plot, span) {
    return vertical
      ? { vertical: true,  tStart: plot.y, tLen: plot.h, baseline: plot.x, vLen: plot.w, vSign: 1, span }
      : { vertical: false, tStart: plot.x, tLen: plot.w, baseline: plot.y + plot.h, vLen: plot.h, vSign: -1, span };
  }
  // time → screen position along the time axis, and its inverse.
  function projTime(geom, viewStart, t) {
    return geom.tStart + ((t - viewStart) / geom.span) * geom.tLen;
  }
  function projInvTime(geom, viewStart, p) {
    return viewStart + ((p - geom.tStart) / geom.tLen) * geom.span;
  }

  // Choose a unit so the visible span yields <= maxBuckets buckets.
  function chooseUnit(span, maxBuckets) {
    for (const u of UNITS) {
      if (span / u.ms <= maxBuckets) return u.name;
    }
    return "year";
  }

  // First index with arr[i] >= x  (arr sorted ascending).
  function lowerBound(arr, x) {
    let lo = 0, hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /* Deterministic ~2 years of DMs between two people, with a
   * diurnal rhythm, weekend bursts, and occasional quiet stretches. */
  function generateSample() {
    const people = ["Sam", "Me"];
    const start = new Date("2021-01-01T00:00:00").getTime();
    const end = new Date("2022-12-31T23:59:59").getTime();
    const messages = [];
    const snippets = [
      "hey", "you up?", "lol", "did you see that?", "omg", "no way",
      "i'm heading out now", "running late sorry", "where are you",
      "let's get coffee", "that movie was wild", "call me when you can",
      "happy birthday!!", "miss you", "send pics from the trip",
      "i can't believe it", "ok talk later", "goodnight ❤️",
      "what time works tomorrow?", "yes finally", "ugh long day",
      "thinking about you", "remember that summer?", "haha stop",
      "i'll be there in 10", "did you eat yet", "this song reminds me of you",
    ];

    let rng = 12345;
    const rand = () => {
      rng = (rng * 1103515245 + 12345) & 0x7fffffff;
      return rng / 0x7fffffff;
    };

    for (let day = start; day < end; day += 86_400_000) {
      const d = new Date(day);
      const weekend = d.getDay() === 0 || d.getDay() === 6;
      const quiet = rand() < 0.12;
      let base = quiet ? 0 : weekend ? 18 : 9;
      base += Math.round(rand() * (weekend ? 22 : 12));
      const month = d.getMonth();
      if (month >= 5 && month <= 7) base = Math.round(base * 1.5);

      for (let k = 0; k < base; k++) {
        let hour;
        const roll = rand();
        if (roll < 0.55) hour = 18 + Math.floor(rand() * 6);
        else if (roll < 0.85) hour = 9 + Math.floor(rand() * 8);
        else hour = Math.floor(rand() * 24);
        hour = hour % 24;
        const min = Math.floor(rand() * 60);
        const sec = Math.floor(rand() * 60);
        const ts = day + hour * 3600_000 + min * 60_000 + sec * 1000;
        const sender = people[rand() < 0.5 ? 0 : 1];
        const text = snippets[Math.floor(rand() * snippets.length)];
        messages.push({ timestamp: ts, sender, text });
      }
    }

    return { conversation: { name: "Sam ✦ archived DMs" }, messages };
  }

  return {
    UNITS, parseTs, pick, normalize, parseChatText, parseInput,
    floorTo, addUnit, chooseUnit, lowerBound, generateSample,
    makeGeom, projTime, projInvTime,
  };
});

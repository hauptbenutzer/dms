"use strict";

/* ============================================================
 * DM Explorer — client-side timeline + reader for private DMs.
 * No build step, no dependencies. Just open index.html.
 * ============================================================ */

/* ---------- State ---------- */
const state = {
  messages: [],      // normalized, sorted ascending by ts: {ts, sender, text, raw}
  timestamps: [],    // parallel sorted array of ts (numbers) for binary search
  senders: [],       // unique sender names, in first-seen order
  senderTs: new Map(),// sender -> sorted ts array, for per-author bucket counts
  meName: null,      // sender treated as "me" (right-aligned)
  title: "Messages",
  full: { start: 0, end: 0 },   // full data extent (ms)
  view: { start: 0, end: 0 },   // visible window (ms)
  granularity: "auto",
  colorByAuthor: true,          // segment bars into per-author color slices
  colorMode: "dominant",        // "stacked" | "dominant" (per-author barcode)
  vertical: false,              // mobile/portrait: time runs down the Y axis
};

/* Distinct, reasonably colorblind-friendly palette for authors. */
const PALETTE = [
  "#4c8dff", "#e0843b", "#43b581", "#c061cb",
  "#e0b53b", "#3bc7e0", "#e0607a", "#8a8fff",
];
function colorForSender(sender) {
  const i = state.senders.indexOf(sender);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}

/* DOM refs */
const $ = (id) => document.getElementById(id);
const canvas = $("timeline");
const ctx = canvas.getContext("2d");
const tooltip = $("tooltip");
const rangeLabel = $("rangeLabel");

/* Layout padding (CSS px). In vertical mode the time labels move to the left
 * margin and the count labels to the top, so the padding differs. */
function padFor() {
  return state.vertical
    ? { left: 56, right: 12, top: 22, bottom: 14 }
    : { left: 44, right: 18, top: 28, bottom: 30 };
}

/* Pure logic (parseTs, normalize, floorTo, addUnit, chooseUnit,
 * lowerBound, generateSample, UNITS) comes from core.js. */

/* Current frame's drawn buckets, kept for hit-testing. */
let drawnBuckets = [];
let plot = { x: 0, y: 0, w: 0, h: 0 };
let viewMax = 1; // max bucket count in the current frame (bar-height scale)

/* Offscreen cache of the static scene (grid + axis + bars). Rebuilt only when
 * the view/mode/size changes, so hover redraws (crosshair) stay cheap even with
 * the per-pixel dominant-author barcode. */
const sceneCanvas = document.createElement("canvas");
const sceneCtx = sceneCanvas.getContext("2d");
let sceneKey = "";
let dataVersion = 0; // bumped on load to invalidate the cache

/* ============================================================
 * Data loading
 * ============================================================ */

function loadData(raw) {
  const { msgs, title } = normalize(raw);
  state.messages = msgs;
  state.timestamps = msgs.map((m) => m.ts);
  state.title = title;

  // Unique senders (first-seen order) + pick a default "me".
  const seen = new Map();
  const senderTs = new Map();
  for (const m of msgs) {
    if (!seen.has(m.sender)) { seen.set(m.sender, seen.size); senderTs.set(m.sender, []); }
    senderTs.get(m.sender).push(m.ts); // msgs is sorted, so each list stays sorted
  }
  state.senders = [...seen.keys()];
  state.senderTs = senderTs;
  state.meName = guessMe(state.senders);

  state.full.start = msgs[0].ts;
  state.full.end = msgs[msgs.length - 1].ts + 1;
  dataVersion++;
  fitAll();

  $("dropzone").classList.add("hidden");
  closeReader();
  updateLegend();
  render();
}

function guessMe(senders) {
  const lc = senders.map((s) => s.toLowerCase());
  const i = lc.findIndex((s) => s === "me" || s === "you" || s === "self");
  if (i >= 0) return senders[i];
  // Otherwise treat the *last* distinct sender as "me" (arbitrary but stable).
  return senders.length ? senders[senders.length - 1] : null;
}

/* ============================================================
 * Bucketing helpers (floorTo / addUnit / chooseUnit / lowerBound
 * live in core.js)
 * ============================================================ */

function countInRange(startMs, endMs) {
  const a = state.timestamps;
  return lowerBound(a, endMs) - lowerBound(a, startMs);
}

function senderCountInRange(sender, startMs, endMs) {
  const a = state.senderTs.get(sender);
  if (!a) return 0;
  return lowerBound(a, endMs) - lowerBound(a, startMs);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Author who sent the most messages among messages[i0, i1); first-seen ties.
function dominantSenderByIndex(i0, i1) {
  let best = null, bestC = 0;
  const tally = new Map();
  for (let i = i0; i < i1; i++) {
    const s = state.messages[i].sender;
    const c = (tally.get(s) || 0) + 1;
    tally.set(s, c);
    if (c > bestC) { bestC = c; best = s; }
  }
  return best;
}

function currentUnit() {
  const span = state.view.end - state.view.start;
  if (state.granularity !== "auto") return state.granularity;
  const timeLen = state.vertical ? plot.h : plot.w; // bars run along the time axis
  const maxBuckets = Math.max(8, Math.floor(timeLen / 6));
  return chooseUnit(span, maxBuckets);
}

function buildBuckets(unit) {
  const { start, end } = state.view;
  const buckets = [];
  let b = floorTo(start, unit);
  let guard = 0;
  const CAP = 5000;
  while (b < end && guard++ < CAP) {
    const next = addUnit(b, unit, 1);
    buckets.push({ start: b, end: next, count: countInRange(b, next) });
    b = next;
  }
  return buckets;
}

/* ============================================================
 * Rendering
 * ============================================================ */

/* ---- Orientation-aware projection ----
 * "time" runs along one screen axis, "value" (count) along the other.
 *   horizontal (desktop): time → x, value grows up from the bottom baseline.
 *   vertical   (mobile):  time → y, value grows right from the left baseline.
 */
let geom = null;
function recomputeGeom() {
  geom = makeGeom(state.vertical, plot, (state.view.end - state.view.start) || 1);
}
function tpos(t) { return projTime(geom, state.view.start, t); }
function ptime(p) { return projInvTime(geom, state.view.start, p); }

// Pointer (sx, sy) → position along the time axis / distance along value axis.
function pointerTime(sx, sy) { return geom.vertical ? sy : sx; }
function pointerValue(sx, sy) { return geom.vertical ? (sx - geom.baseline) * geom.vSign : (geom.baseline - sy); }
function inPlot(sx, sy) {
  return sx >= plot.x && sx <= plot.x + plot.w && sy >= plot.y && sy <= plot.y + plot.h;
}

// Fill a rect spanning [tPos, tPos+tThick] on the time axis and [vLo, vHi]
// (distance from the baseline) on the value axis. `grow` extends the value
// side to hide sub-pixel seams.
function fillSeg(g, tPos, tThick, vLo, vHi, grow = 0) {
  const len = (vHi - vLo) + grow;
  if (geom.vertical) g.fillRect(geom.baseline + vLo, tPos, len, tThick);
  else g.fillRect(tPos, geom.baseline - vHi, tThick, len);
}
function strokeBar(g, tPos, tThick, barLen) {
  if (geom.vertical) g.strokeRect(geom.baseline - 0.5, tPos - 0.5, barLen + 1, tThick + 1);
  else g.strokeRect(tPos - 0.5, geom.baseline - barLen - 0.5, tThick + 1, barLen + 1);
}

function render() {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  const cw = Math.max(1, Math.round(W * dpr));
  const ch = Math.max(1, Math.round(H * dpr));
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }

  const PAD = padFor();
  plot = {
    x: PAD.left, y: PAD.top,
    w: W - PAD.left - PAD.right, h: H - PAD.top - PAD.bottom,
  };
  recomputeGeom();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (state.messages.length === 0) {
    ctx.clearRect(0, 0, W, H);
    sceneKey = "";
    return;
  }

  ensureScene(W, H, dpr);

  // Blit the cached scene (device pixels, 1:1), then overlay the crosshair.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(sceneCanvas, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCrosshair();
  updateRangeLabel(currentUnit());
}

// Rebuild the cached scene only when something visible actually changed.
function ensureScene(W, H, dpr) {
  const key = [
    W, H, dpr, state.view.start, state.view.end, state.granularity,
    state.colorByAuthor, state.colorMode, state.vertical, hoverStart, dataVersion,
  ].join("|");
  if (key === sceneKey) return;
  sceneKey = key;

  if (sceneCanvas.width !== canvas.width || sceneCanvas.height !== canvas.height) {
    sceneCanvas.width = canvas.width;
    sceneCanvas.height = canvas.height;
  }
  const g = sceneCtx;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);

  const unit = currentUnit();
  const buckets = buildBuckets(unit);
  drawnBuckets = buckets;

  let maxCount = 0;
  for (const b of buckets) if (b.count > maxCount) maxCount = b.count;
  viewMax = Math.max(1, maxCount);

  drawGrid(g, viewMax);
  drawAxis(g, unit);
  drawBars(g, buckets, viewMax);
}

function drawBars(g, buckets, maxCount) {
  for (const b of buckets) {
    if (b.count === 0) continue;
    const tp0 = tpos(b.start);
    const tp1 = tpos(b.end);
    const tThick = Math.max(1, tp1 - tp0 - 0.6);
    const tOff = tp0 + 0.3;
    const barLen = (b.count / maxCount) * geom.vLen;
    const hovered = b.start === hoverStart;

    if (state.colorByAuthor && state.colorMode === "dominant") {
      drawDominantBarcode(g, b, tOff, tThick, barLen);
    } else if (state.colorByAuthor) {
      // Stack one slice per author outward from the baseline.
      let cum = 0;
      for (const s of state.senders) {
        const c = senderCountInRange(s, b.start, b.end);
        if (!c) continue;
        const segLen = (c / maxCount) * geom.vLen;
        g.fillStyle = colorForSender(s);
        fillSeg(g, tOff, tThick, cum, cum + segLen, 0.4);
        cum += segLen;
      }
    } else {
      g.fillStyle = hovered ? "#6ea8ff" : "#3b6fd4";
      fillSeg(g, tOff, tThick, 0, barLen);
    }

    if (state.colorByAuthor && hovered) {
      g.strokeStyle = "#e6edf3";
      g.lineWidth = 1;
      strokeBar(g, tOff, tThick, barLen);
    }
  }
}

// Fill the bar with ~1px rows. Each row covers an equal share of this unit's
// messages in chronological order, colored by that group's dominant author.
// The far end (tip, away from baseline) = earliest messages, matching the
// scrub direction. Splitting by message share (not wall-clock time) keeps the
// bar fully filled regardless of how clustered the messages are.
function drawDominantBarcode(g, b, tOff, tThick, barLen) {
  const lo = lowerBound(state.timestamps, b.start);
  const hi = lowerBound(state.timestamps, b.end);
  const count = hi - lo;
  if (count <= 0) return;
  const rows = Math.max(1, Math.min(Math.round(barLen), count));
  const rowLen = barLen / rows;
  for (let p = 0; p < rows; p++) {
    const i0 = lo + Math.floor((p / rows) * count);
    const i1 = lo + Math.floor(((p + 1) / rows) * count);
    const s = dominantSenderByIndex(i0, Math.max(i1, i0 + 1));
    g.fillStyle = colorForSender(s);
    // p = 0 (earliest) sits at the tip (far from baseline).
    const vHi = barLen - p * rowLen;
    fillSeg(g, tOff, tThick, vHi - rowLen, vHi, 0.6);
  }
}

// Guide line along the value axis at the hovered time, plus a dot marking the
// scrub position on the hovered bar. The dot's distance from the baseline
// reflects which message a click opens (clamped to the bar, so pointer beyond
// the tip sits at the tip = earliest).
function drawCrosshair() {
  if (hoverX == null) return;
  const tp = Math.round(pointerTime(hoverX, hoverY)) + 0.5;
  ctx.save();
  ctx.strokeStyle = "rgba(110, 168, 255, 0.55)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  if (geom.vertical) { ctx.moveTo(plot.x, tp); ctx.lineTo(plot.x + plot.w, tp); }
  else { ctx.moveTo(tp, plot.y); ctx.lineTo(tp, plot.y + plot.h); }
  ctx.stroke();
  ctx.setLineDash([]);

  const b = hoverStart != null ? drawnBuckets.find((d) => d.start === hoverStart) : null;
  if (b && b.count > 0) {
    const barLen = (b.count / viewMax) * geom.vLen;
    const v = clamp(pointerValue(hoverX, hoverY), 0, barLen);
    const dx = geom.vertical ? geom.baseline + v : pointerTime(hoverX, hoverY);
    const dy = geom.vertical ? pointerTime(hoverX, hoverY) : geom.baseline - v;
    ctx.beginPath();
    ctx.arc(dx, dy, 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = "#dce9ff";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#0e1116";
    ctx.stroke();
  }
  ctx.restore();
}

// Count gridlines, perpendicular to the value axis, with numeric labels.
function drawGrid(g, maxCount) {
  g.fillStyle = "#6b7785";
  g.lineWidth = 1;
  g.font = "11px -apple-system, system-ui, sans-serif";

  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const val = Math.round((maxCount * i) / steps);
    const v = (i / steps) * geom.vLen;
    g.strokeStyle = "#222a34";
    g.beginPath();
    if (geom.vertical) {
      const x = Math.round(geom.baseline + v) + 0.5;
      g.moveTo(x, plot.y);
      g.lineTo(x, plot.y + plot.h);
      g.stroke();
      g.textAlign = "center";
      g.textBaseline = "bottom";
      g.fillText(String(val), x, plot.y - 4);
    } else {
      const y = Math.round(geom.baseline - v) + 0.5;
      g.moveTo(plot.x, y);
      g.lineTo(plot.x + plot.w, y);
      g.stroke();
      g.textAlign = "right";
      g.textBaseline = "middle";
      g.fillText(String(val), plot.x - 8, geom.baseline - v);
    }
  }
}

// Time tick lines + labels along the time axis.
function drawAxis(g, unit) {
  // Choose a label unit that's coarser than the bar unit so labels don't crowd.
  const labelUnit = chooseUnit(geom.span, Math.max(2, Math.floor(geom.tLen / 90)));
  g.fillStyle = "#8b97a4";
  g.font = "11px -apple-system, system-ui, sans-serif";

  let t = floorTo(state.view.start, labelUnit);
  if (t < state.view.start) t = addUnit(t, labelUnit, 1);
  let guard = 0;
  while (t <= state.view.end && guard++ < 1000) {
    const p = tpos(t);
    g.strokeStyle = "#1d242d";
    g.beginPath();
    if (geom.vertical) {
      const y = Math.round(p) + 0.5;
      g.moveTo(plot.x - 4, y);
      g.lineTo(plot.x + plot.w, y);
      g.stroke();
      g.textAlign = "right";
      g.textBaseline = "middle";
      g.fillText(fmtTick(t, labelUnit), plot.x - 8, y);
    } else {
      const x = Math.round(p) + 0.5;
      g.moveTo(x, plot.y);
      g.lineTo(x, plot.y + plot.h + 4);
      g.stroke();
      g.textAlign = "center";
      g.textBaseline = "top";
      g.fillText(fmtTick(t, labelUnit), x, plot.y + plot.h + 7);
    }
    t = addUnit(t, labelUnit, 1);
  }
}

function updateRangeLabel(unit) {
  const total = countInRange(state.view.start, state.view.end);
  rangeLabel.textContent =
    `${fmtDate(state.view.start)} – ${fmtDate(state.view.end)}  ·  ` +
    `${total.toLocaleString()} msgs  ·  per ${unit}`;
}

/* ============================================================
 * Formatting
 * ============================================================ */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(ms) {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}
function fmtDateTime(ms) {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtTime(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtTick(ms, unit) {
  const d = new Date(ms);
  switch (unit) {
    case "minute":
    case "hour": return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    case "day": return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    case "week": return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
    case "month": return `${MONTHS[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`;
    case "year": return String(d.getFullYear());
  }
  return fmtDate(ms);
}
function pad2(n) { return String(n).padStart(2, "0"); }

/* ============================================================
 * Interaction: hover, click, zoom, pan
 * ============================================================ */

// Buckets are rebuilt every frame, so the hovered one is tracked by its
// start time (stable across renders) rather than object identity.
let hoverStart = null;
let hoverX = null; // raw cursor x within the plot; drives the crosshair
let hoverY = null; // raw cursor y; selects the message within the bucket

function bucketAtPos(timePos) {
  const t = ptime(timePos);
  for (const b of drawnBuckets) {
    if (t >= b.start && t < b.end) return b;
  }
  return null;
}

// The message a click at screen (sx, sy) would open the reader on.
//
// The time-axis position selects the bucket. Within it, the pointer's distance
// from the baseline along the value axis is scaled by the *bar length* (not the
// whole axis): at the baseline you land on the latest message of the unit, at
// the bar's tip the earliest. Beyond the tip it clamps to the earliest.
function landingIndex(sx, sy) {
  const tp = pointerTime(sx, sy);
  const b = bucketAtPos(tp);
  const len = state.messages.length;
  if (!b) {
    // In a gap between bars: fall back to the nearest message by time.
    return clamp(lowerBound(state.timestamps, ptime(tp)), 0, len - 1);
  }
  const lo = lowerBound(state.timestamps, b.start);
  const hi = lowerBound(state.timestamps, b.end);
  const count = hi - lo;
  if (count <= 0) return clamp(lo, 0, len - 1);

  const barLen = (b.count / viewMax) * geom.vLen;
  const f = clamp(1 - pointerValue(sx, sy) / barLen, 0, 1); // tip → 0 (earliest), baseline → 1
  return lo + Math.round(f * (count - 1));
}

canvas.addEventListener("mousemove", (e) => {
  if (dragging) return;
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;
  const within = inPlot(x, y);
  const b = within ? bucketAtPos(pointerTime(x, y)) : null;

  hoverStart = b ? b.start : null;
  hoverX = within ? x : null;
  hoverY = within ? y : null;
  render(); // redraw every move so the crosshair tracks the cursor

  if (within && state.messages.length) {
    const m = state.messages[landingIndex(x, y)];
    let html = "";
    if (b && b.count > 0) {
      html =
        `<div class="tt-count">${b.count.toLocaleString()} messages</div>` +
        `<div class="tt-date">${bucketLabel(b)}</div>`;
    } else {
      html = `<div class="tt-date">no messages here</div>`;
    }
    html += `<div class="tt-jump">↘ ${fmtDateTime(m.ts)}</div>`;
    tooltip.hidden = false;
    tooltip.innerHTML = html;
    tooltip.style.left = `${x}px`;
    tooltip.style.top = `${y - 12}px`;
  } else {
    tooltip.hidden = true;
  }
});

canvas.addEventListener("mouseleave", () => {
  tooltip.hidden = true;
  if (hoverStart !== null || hoverX !== null) {
    hoverStart = null;
    hoverX = null;
    hoverY = null;
    render();
  }
});

function bucketLabel(b) {
  const unit = currentUnit();
  if (unit === "minute" || unit === "hour") return fmtDateTime(b.start);
  if (unit === "year") return new Date(b.start).getFullYear().toString();
  if (unit === "month") {
    const d = new Date(b.start);
    return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }
  if (unit === "week") return fmtRange(b.start, b.end); // span several days
  return fmtDate(b.start);
}

// Inclusive date range "Mar 1–7, 2021" for buckets that cover several days.
// end is exclusive (next bucket's start), so the last day is end - 1ms.
function fmtRange(startMs, endMsExclusive) {
  const a = new Date(startMs);
  const b = new Date(endMsExclusive - 1);
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) {
    return `${MONTHS[a.getMonth()]} ${a.getDate()}–${b.getDate()}, ${a.getFullYear()}`;
  }
  if (a.getFullYear() === b.getFullYear()) {
    return `${MONTHS[a.getMonth()]} ${a.getDate()} – ${MONTHS[b.getMonth()]} ${b.getDate()}, ${a.getFullYear()}`;
  }
  return `${fmtDate(startMs)} – ${fmtDate(endMsExclusive - 1)}`;
}

// Shift the view by a pixel delta along the time axis.
function panByPixels(dPx) {
  const dt = (dPx / geom.tLen) * geom.span;
  let ns = state.view.start - dt;
  let ne = state.view.end - dt;
  ({ ns, ne } = clampView(ns, ne));
  state.view.start = ns;
  state.view.end = ne;
  render();
}

/* --- Mouse drag to pan, click to open reader --- */
let downPos = 0, dragging = false, moved = 0;

canvas.addEventListener("mousedown", (e) => {
  const rect = canvas.getBoundingClientRect();
  downPos = pointerTime(e.clientX - rect.left, e.clientY - rect.top);
  dragging = true;
  moved = 0;
  tooltip.hidden = true;
  hoverX = null; // hide the crosshair while panning
  hoverY = null;
});

window.addEventListener("mousemove", (e) => {
  if (!dragging) return;
  const rect = canvas.getBoundingClientRect();
  const pos = pointerTime(e.clientX - rect.left, e.clientY - rect.top);
  const d = pos - downPos;
  moved = Math.max(moved, Math.abs(d));
  downPos = pos;
  tooltip.hidden = true;
  panByPixels(d);
});

window.addEventListener("mouseup", (e) => {
  if (!dragging) return;
  dragging = false;
  if (moved < 4) {
    // Treat as a click.
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (inPlot(x, y)) openReaderAtIndex(landingIndex(x, y));
  }
});

/* --- Wheel zoom centered on cursor (along the time axis) --- */
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const p = pointerTime(e.clientX - rect.left, e.clientY - rect.top);
  const pivot = ptime(clamp(p, geom.tStart, geom.tStart + geom.tLen));
  const factor = e.deltaY > 0 ? 1.18 : 1 / 1.18;
  zoomAround(pivot, factor);
}, { passive: false });

/* --- Touch: one-finger drag to pan, two-finger pinch to zoom, tap to open.
 * All gestures run along whichever axis time currently occupies, so on mobile
 * (vertical mode) panning and zooming are natural vertical motions. --- */
let touchMode = null; // null | "pan" | "pinch"
let touchLastPos = 0, touchMoved = 0, pinchDist = 0, pinchPivot = 0;

function touchPoint(t) {
  const rect = canvas.getBoundingClientRect();
  return { x: t.clientX - rect.left, y: t.clientY - rect.top };
}

canvas.addEventListener("touchstart", (e) => {
  if (e.touches.length === 1) {
    const p = touchPoint(e.touches[0]);
    touchMode = "pan";
    touchLastPos = pointerTime(p.x, p.y);
    touchMoved = 0;
    tooltip.hidden = true;
    hoverX = null; hoverY = null;
  } else if (e.touches.length === 2) {
    const a = touchPoint(e.touches[0]), b = touchPoint(e.touches[1]);
    touchMode = "pinch";
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const mid = pointerTime((a.x + b.x) / 2, (a.y + b.y) / 2);
    pinchPivot = ptime(clamp(mid, geom.tStart, geom.tStart + geom.tLen));
  }
  e.preventDefault();
}, { passive: false });

canvas.addEventListener("touchmove", (e) => {
  if (touchMode === "pan" && e.touches.length === 1) {
    const p = touchPoint(e.touches[0]);
    const pos = pointerTime(p.x, p.y);
    touchMoved += Math.abs(pos - touchLastPos);
    panByPixels(pos - touchLastPos);
    touchLastPos = pos;
  } else if (touchMode === "pinch" && e.touches.length === 2) {
    const a = touchPoint(e.touches[0]), b = touchPoint(e.touches[1]);
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    zoomAround(pinchPivot, pinchDist / dist); // fingers apart → zoom in
    pinchDist = dist;
  }
  e.preventDefault();
}, { passive: false });

canvas.addEventListener("touchend", (e) => {
  if (touchMode === "pan" && touchMoved < 8 && e.changedTouches.length) {
    const p = touchPoint(e.changedTouches[0]);
    if (inPlot(p.x, p.y)) openReaderAtIndex(landingIndex(p.x, p.y));
  }
  if (e.touches.length === 0) {
    touchMode = null;
  } else if (e.touches.length === 1) {
    // Pinch released to one finger: resume panning (no tap).
    const p = touchPoint(e.touches[0]);
    touchMode = "pan";
    touchLastPos = pointerTime(p.x, p.y);
    touchMoved = 99;
  }
  e.preventDefault();
}, { passive: false });

function zoomAround(pivot, factor) {
  let ns = pivot - (pivot - state.view.start) * factor;
  let ne = pivot + (state.view.end - pivot) * factor;
  // Min span: 5 minutes. Max span: full extent + padding.
  const MIN_SPAN = 5 * 60_000;
  if (ne - ns < MIN_SPAN) {
    const mid = (ns + ne) / 2;
    ns = mid - MIN_SPAN / 2;
    ne = mid + MIN_SPAN / 2;
  }
  ({ ns, ne } = clampView(ns, ne));
  state.view.start = ns;
  state.view.end = ne;
  render();
}

function clampView(ns, ne) {
  // Allow a little padding beyond the data on each side.
  const pad = (state.full.end - state.full.start) * 0.02 || 86_400_000;
  const lo = state.full.start - pad;
  const hi = state.full.end + pad;
  const span = ne - ns;
  if (span >= hi - lo) { return { ns: lo, ne: hi }; }
  if (ns < lo) { ns = lo; ne = lo + span; }
  if (ne > hi) { ne = hi; ns = hi - span; }
  return { ns, ne };
}

function fitAll() {
  const pad = (state.full.end - state.full.start) * 0.02 || 86_400_000;
  state.view.start = state.full.start - pad;
  state.view.end = state.full.end + pad;
}

/* ============================================================
 * Reader drawer with bidirectional infinite scroll
 * ============================================================ */

const reader = $("reader");
const readerBody = $("readerBody");
const CHUNK = 40;
const r = { lo: 0, hi: 0, target: 0 };

function openReaderAtIndex(idx) {
  if (state.messages.length === 0) return;
  idx = clamp(idx, 0, state.messages.length - 1);
  r.target = idx;
  r.lo = Math.max(0, idx - CHUNK);
  r.hi = Math.min(state.messages.length, idx + CHUNK);

  reader.hidden = false;
  reader.setAttribute("aria-hidden", "false");
  $("readerTitle").textContent = state.title;
  $("readerSub").textContent = `Around ${fmtDateTime(state.messages[idx].ts)}`;

  renderReader();
  const el = readerBody.querySelector(".msg.target");
  if (el) el.scrollIntoView({ block: "center" });
}

function closeReader() {
  reader.hidden = true;
  reader.setAttribute("aria-hidden", "true");
}

$("readerClose").addEventListener("click", closeReader);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeReader();
});

/* Swipe the reader to the right to dismiss it (touch). */
let swStartX = 0, swStartY = 0, swiping = false, swDX = 0;
reader.addEventListener("touchstart", (e) => {
  if (e.touches.length !== 1) return;
  swStartX = e.touches[0].clientX;
  swStartY = e.touches[0].clientY;
  swiping = true;
  swDX = 0;
}, { passive: true });
reader.addEventListener("touchmove", (e) => {
  if (!swiping) return;
  const dx = e.touches[0].clientX - swStartX;
  const dy = e.touches[0].clientY - swStartY;
  if (swDX === 0 && Math.abs(dy) > Math.abs(dx)) { swiping = false; return; } // vertical scroll
  if (dx > 0) {
    if (swDX === 0) reader.style.transition = "none"; // first horizontal move
    swDX = dx;
    reader.style.transform = `translateX(${dx}px)`;
    e.preventDefault(); // claim the horizontal gesture
  }
}, { passive: false });
reader.addEventListener("touchend", () => {
  swiping = false;
  if (swDX > 0) {
    reader.style.transition = "";
    reader.style.transform = "";
    if (swDX > 80) closeReader();
    swDX = 0;
  }
});

function senderColorClass(sender) {
  return sender === state.meName ? "me" : "them";
}

function renderReader() {
  const frag = document.createDocumentFragment();
  if (r.lo > 0) {
    const top = document.createElement("div");
    top.className = "loader";
    top.textContent = "Scroll up for earlier messages…";
    frag.appendChild(top);
  } else {
    const top = document.createElement("div");
    top.className = "loader";
    top.textContent = "— beginning of conversation —";
    frag.appendChild(top);
  }

  let lastDay = null;
  for (let i = r.lo; i < r.hi; i++) {
    const m = state.messages[i];
    const dayKey = floorTo(m.ts, "day");
    if (dayKey !== lastDay) {
      lastDay = dayKey;
      const sep = document.createElement("div");
      sep.className = "day-sep";
      const span = document.createElement("span");
      span.textContent = fmtDate(m.ts);
      sep.appendChild(span);
      frag.appendChild(sep);
    }

    const row = document.createElement("div");
    row.className = `msg ${senderColorClass(m.sender)}${i === r.target ? " target" : ""}`;

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = `${m.sender} · ${fmtTime(m.ts)}`;
    row.appendChild(meta);

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = m.text;
    row.appendChild(bubble);

    frag.appendChild(row);
  }

  if (r.hi < state.messages.length) {
    const bot = document.createElement("div");
    bot.className = "loader";
    bot.textContent = "Scroll down for later messages…";
    frag.appendChild(bot);
  } else {
    const bot = document.createElement("div");
    bot.className = "loader";
    bot.textContent = "— end of conversation —";
    frag.appendChild(bot);
  }

  readerBody.replaceChildren(frag);
}

readerBody.addEventListener("scroll", () => {
  const el = readerBody;
  if (el.scrollTop < 80 && r.lo > 0) {
    const prevH = el.scrollHeight;
    r.lo = Math.max(0, r.lo - CHUNK);
    renderReader();
    el.scrollTop += el.scrollHeight - prevH; // preserve viewport
  } else if (el.scrollTop + el.clientHeight > el.scrollHeight - 80 && r.hi < state.messages.length) {
    r.hi = Math.min(state.messages.length, r.hi + CHUNK);
    renderReader();
  }
});

/* ============================================================
 * Toolbar / file / dropzone wiring
 * ============================================================ */

$("granularity").addEventListener("change", (e) => {
  state.granularity = e.target.value;
  render();
});
$("zoomIn").addEventListener("click", () => {
  zoomAround((state.view.start + state.view.end) / 2, 1 / 1.4);
});
$("zoomOut").addEventListener("click", () => {
  zoomAround((state.view.start + state.view.end) / 2, 1.4);
});
$("resetZoom").addEventListener("click", () => { fitAll(); render(); });

const colorToggle = $("colorToggle");
const colorMode = $("colorMode");
function syncColorUI() {
  colorToggle.classList.toggle("active", state.colorByAuthor);
  colorToggle.setAttribute("aria-pressed", String(state.colorByAuthor));
  colorMode.classList.toggle("hidden", !state.colorByAuthor);
  colorMode.value = state.colorMode;
}
colorToggle.addEventListener("click", () => {
  state.colorByAuthor = !state.colorByAuthor;
  syncColorUI();
  updateLegend();
  render();
});
colorMode.addEventListener("change", (e) => {
  state.colorMode = e.target.value;
  render();
});
syncColorUI();

/* Mobile: collapse the toolbar controls behind a menu button. */
const topbar = document.querySelector(".topbar");
const menuToggle = $("menuToggle");
menuToggle.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = topbar.classList.toggle("menu-open");
  menuToggle.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (e) => {
  if (topbar.classList.contains("menu-open") && !topbar.contains(e.target)) {
    topbar.classList.remove("menu-open");
    menuToggle.setAttribute("aria-expanded", "false");
  }
});

function updateLegend() {
  const legend = $("legend");
  if (!state.colorByAuthor || state.senders.length === 0) {
    legend.hidden = true;
    legend.replaceChildren();
    return;
  }
  const frag = document.createDocumentFragment();
  for (const s of state.senders) {
    const item = document.createElement("span");
    item.className = "legend-item";
    const dot = document.createElement("span");
    dot.className = "legend-dot";
    dot.style.background = colorForSender(s);
    item.appendChild(dot);
    item.appendChild(document.createTextNode(s));
    frag.appendChild(item);
  }
  legend.replaceChildren(frag);
  legend.hidden = false;
}

function readFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      loadData(parseInput(reader.result, file.name));
    } catch (err) {
      alert("Could not load file: " + err.message);
    }
  };
  reader.onerror = () => alert("Failed to read file.");
  reader.readAsText(file);
}

$("fileInput").addEventListener("change", (e) => {
  if (e.target.files[0]) readFile(e.target.files[0]);
});
$("dzPick").addEventListener("click", () => $("fileInput").click());
$("loadSample").addEventListener("click", () => loadData(generateSample()));
$("dzSample").addEventListener("click", () => loadData(generateSample()));

/* Drag & drop anywhere */
const dz = $("dropzone");
const dataLoaded = () => state.messages.length > 0;

["dragenter", "dragover"].forEach((ev) =>
  window.addEventListener(ev, (e) => {
    e.preventDefault();
    dz.classList.remove("hidden");
    dz.classList.add("dragover");
  })
);
window.addEventListener("dragleave", (e) => {
  e.preventDefault();
  // Only react when the cursor actually leaves the window.
  if (e.relatedTarget === null) {
    dz.classList.remove("dragover");
    if (dataLoaded()) dz.classList.add("hidden");
  }
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dz.classList.remove("dragover");
  const file = e.dataTransfer?.files?.[0];
  if (file) readFile(file);
  else if (dataLoaded()) dz.classList.add("hidden");
});

/* Auto-orientation: narrow / portrait viewports flip the timeline so time runs
 * down the Y axis and pan/zoom become vertical gestures. */
const orientationMQ = window.matchMedia("(max-width: 760px)");
function applyOrientation() {
  const v = orientationMQ.matches;
  if (v !== state.vertical) {
    state.vertical = v;
    document.body.classList.toggle("vertical", v);
    sceneKey = "";
    if (state.messages.length) render();
  }
}
if (orientationMQ.addEventListener) orientationMQ.addEventListener("change", applyOrientation);
else if (orientationMQ.addListener) orientationMQ.addListener(applyOrientation);
applyOrientation();

window.addEventListener("resize", () => {
  applyOrientation();
  if (state.messages.length) render();
});

/* Register the service worker so the app installs to the home screen and runs
 * offline. Served over file:// (no SW support) this just no-ops. */
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* Offline support is a progressive enhancement; ignore failures. */
    });
  });
}

#!/usr/bin/env node
/*
 * Generates the PWA icons from scratch — no image libraries, just Node's
 * built-in zlib for PNG compression. The mark is a small histogram (echoing
 * the timeline) in the app's blue/orange author palette on the dark surface.
 *
 *   node scripts/generate-icons.js
 *
 * Outputs icons/icon-192.png, icons/icon-512.png and icons/apple-touch-icon.png.
 * Re-run whenever the design changes; the PNGs are committed so end users never
 * need Node.
 */
"use strict";
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");

const BG = [14, 17, 22];        // #0e1116
const BLUE = [76, 141, 255];    // #4c8dff
const ORANGE = [224, 132, 59];  // #e0843b

// Relative bar heights (0..1), left→right, alternating author colors.
const BARS = [
  { h: 0.42, c: BLUE },
  { h: 0.68, c: ORANGE },
  { h: 0.30, c: BLUE },
  { h: 0.86, c: ORANGE },
  { h: 0.55, c: BLUE },
  { h: 0.72, c: ORANGE },
];

function render(size, { maskable = false } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const put = (x, y, [r, g, b], a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
  };
  // Background.
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) put(x, y, BG);

  // Keep content inside a safe area (maskable icons get cropped to a circle).
  const inset = Math.round(size * (maskable ? 0.2 : 0.16));
  const plotW = size - inset * 2;
  const plotH = size - inset * 2;
  const baseY = size - inset;
  const gap = Math.max(2, Math.round(plotW * 0.04));
  const barW = Math.floor((plotW - gap * (BARS.length - 1)) / BARS.length);

  BARS.forEach((bar, idx) => {
    const x0 = inset + idx * (barW + gap);
    const bh = Math.round(plotH * bar.h);
    for (let y = baseY - bh; y < baseY; y++)
      for (let x = x0; x < x0 + barW; x++) put(x, y, bar.c);
  });
  return buf;
}

function png(size, rgba) {
  // Prepend a zero filter byte to every scanline (filter type 0 = None).
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  // bytes 10..12 (compression, filter, interlace) stay 0.

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function chunk(type, data) {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
  return Buffer.concat([len, t, data, crc]);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const outDir = path.join(__dirname, "..", "icons");
fs.mkdirSync(outDir, { recursive: true });
const targets = [
  ["icon-192.png", 192, {}],
  ["icon-512.png", 512, {}],
  ["icon-maskable-512.png", 512, { maskable: true }],
  ["apple-touch-icon.png", 180, {}],
];
for (const [name, size, opts] of targets) {
  fs.writeFileSync(path.join(outDir, name), png(size, render(size, opts)));
  console.log("wrote icons/" + name + " (" + size + "×" + size + ")");
}

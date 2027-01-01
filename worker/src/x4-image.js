/**
 * The Progress grid as a picture for the Xteink X4 Pro (x4/): the reader's Ink App draws one
 * image rather than hundreds of shapes, so it can have the site's shading and typefaces.
 *
 *   GET /api/progress.png?tz=auto   open without the key, like /api/progress: counts only
 *
 * Laid out as the iPhone widget's largest size, adjusted for a 480 px wide e-ink screen: the
 * year's words in Newsreader, the year as January to June over July to December, the legend,
 * then the streak, this week and today. The page's four blues become light, mid and dark dots
 * and solid black; an empty day is a dashed square, as on the reader's own widgets. Today has a
 * ring.
 *
 * Every pixel is black or white, with greys drawn as fine dot patterns the way the reader's own
 * Desk widgets draw theirs, so nothing depends on how the reader shows a grey pixel. Text is set from bitmaps of the site's fonts
 * (x4-glyphs.js, made by x4/glyphs.py), since a Worker has no font rasteriser.
 */
import { FACES } from "./x4-glyphs.js";

export const INK = { black: 0, dark: 85, light: 170, white: 255 };
const W = 480;

/* ---------- a greyscale canvas ---------- */

export class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.px = new Uint8Array(w * h).fill(INK.white); }
  rect(x, y, w, h, v) {
    for (let j = Math.max(0, y); j < Math.min(this.h, y + h); j++)
      this.px.fill(v, j * this.w + Math.max(0, x), j * this.w + Math.min(this.w, x + w));
  }
  frame(x, y, w, h, v) {
    this.rect(x, y, w, 1, v); this.rect(x, y + h - 1, w, 1, v);
    this.rect(x, y, 1, h, v); this.rect(x + w - 1, y, 1, h, v);
  }
  // a grey as the reader's own widgets draw one: a fine pattern of black dots, one screen pixel
  // each. n of every 4 pixels black (2x2 ordered dither): 1 light, 2 mid, 3 dark.
  dots(x, y, w, h, n) {
    const ORDER = [[0, 2], [3, 1]];
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const X = x + i, Y = y + j;
      if (X >= 0 && Y >= 0 && X < this.w && Y < this.h && ORDER[Y & 1][X & 1] < n) this.px[Y * this.w + X] = INK.black;
    }
  }
  // a dashed outline, as the reader draws an empty day
  dashed(x, y, w, h) {
    for (let i = 0; i < w; i++) if ((i >> 1) % 2 === 0) { this.rect(x + i, y, 1, 1, INK.black); this.rect(x + i, y + h - 1, 1, 1, INK.black); }
    for (let j = 0; j < h; j++) if ((j >> 1) % 2 === 0) { this.rect(x, y + j, 1, 1, INK.black); this.rect(x + w - 1, y + j, 1, 1, INK.black); }
  }
}

const decoded = new Map();
function glyph(face, ch) {
  const f = FACES[face], g = f.glyphs[ch] || f.glyphs["?"] || f.glyphs[" "];
  if (!g) return null;
  const key = face + ch;
  if (!decoded.has(key)) {
    const [adv, x0, y0, w, h, b64] = g;
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const ink = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) ink[i] = (bytes[i >> 2] >> (6 - 2 * (i & 3))) & 3;
    decoded.set(key, { adv, x0, y0, w, h, ink });
  }
  return decoded.get(key);
}

export function measure(face, s) {
  let w = 0;
  for (const ch of String(s)) w += glyph(face, ch)?.adv || 0;
  return Math.round(w);
}

/** The first and last columns a string inks, counted from its pen position. */
export function inkSpan(face, s) {
  let pen = 0, lo = Infinity, hi = -Infinity;
  for (const ch of String(s)) {
    const g = glyph(face, ch);
    if (!g) continue;
    const gx = Math.round(pen) + g.x0;
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
      if (g.ink[j * g.w + i] >= 2) { lo = Math.min(lo, gx + i); hi = Math.max(hi, gx + i); }
    }
    pen += g.adv;
  }
  return lo <= hi ? [lo, hi] : [0, 0];
}
/** Text whose ink starts exactly at x, or (right) ends exactly at column x. */
const textAt = (c, face, x, y, s, right = false) =>
  text(c, face, right ? x - inkSpan(face, s)[1] : x - inkSpan(face, s)[0], y, s);

/** Text with its baseline at y, in ink `v` (black by default); returns the right edge. */
export function text(c, face, x, y, s, v = INK.black) {
  let pen = x;
  for (const ch of String(s)) {
    const g = glyph(face, ch);
    if (!g) continue;
    const gx = Math.round(pen) + g.x0, gy = y + g.y0;
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
      const a = g.ink[j * g.w + i];
      if (!a) continue;
      const X = gx + i, Y = gy + j;
      if (X < 0 || Y < 0 || X >= c.w || Y >= c.h) continue;
      // ink over paper: a glyph's edge pixels take the shade between the paper and the ink
      // black or white only: an edge pixel half covered or more is ink
      if (a >= 2) c.px[Y * c.w + X] = INK.black;
    }
    pen += g.adv;
  }
  return Math.round(pen);
}

/* ---------- the numbers, as the page counts them ---------- */

const DAY = 864e5;
const dayNum = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY;
const isoOf = z => new Date(z * DAY).toISOString().slice(0, 10);
export const monday = z => z - ((z + 3) % 7 + 7) % 7;
const STEPS = [250, 500, 1000, 2000];
export const level = n => STEPS.reduce((l, s, i) => (n >= s ? i + 1 : l), 0);
export const num = n => Math.round(n).toLocaleString("en-US");

export function model(p) {
  const today = dayNum(p.today);
  const on = z => (z <= today ? p.days[isoOf(z)] || 0 : 0);
  let week = 0;
  for (let z = monday(today); z <= today; z++) week += on(z);
  let streak = 0, z = on(today) ? today : today - 1;
  while (on(z) > 0) { streak++; z--; }
  return { ...p, todayNum: today, on, week, streak, todayWords: on(today) };
}

/* ---------- the grid ---------- */

export const PITCH = 16, CELL = 14;

// Every pixel black or white, as the reader's own widgets are: its panel may show greys, but the
// Desk draws its grey squares as fine dots, so these are drawn the same way and cannot be lost.
// Empty: a dashed outline. Then an outline filled with light, mid and dark dots, then solid.
export function cell(c, x, y, l, isToday, size = CELL) {
  if (l === 0) c.dashed(x + 1, y + 1, size - 2, size - 2);   // inset, so empty days keep apart
  else if (l < 4) { c.frame(x, y, size, size, INK.black); c.dots(x + 2, y + 2, size - 4, size - 4, l); }
  else c.rect(x, y, size, size, INK.black);
  // rounded corners, as the page's squares have: the corner pixels back to paper
  if (size >= 10) for (const [cx, cy] of [[x, y], [x + size - 1, y], [x, y + size - 1], [x + size - 1, y + size - 1]]) c.rect(cx, cy, 1, 1, INK.white);
  if (isToday) c.frame(x - 2, y - 2, size + 4, size + 4, INK.black);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** n weeks from the Monday `first`, month names above; returns the bottom edge. */
function block(c, M, first, n, x, y) {
  let lastX = -99;
  for (let col = 0; col < n; col++) {
    const sunday = new Date((first + col * 7 + 6) * DAY);
    const cx = x + col * PITCH;
    if (sunday.getUTCDate() <= 7 && sunday.getUTCFullYear() === M.year && cx - lastX >= 40 && cx + 26 <= x + n * PITCH) {
      text(c, "small", cx, y, MONTHS[sunday.getUTCMonth()], INK.dark);
      lastX = cx;
    }
  }
  const top = y + 8;
  for (let col = 0; col < n; col++) for (let r = 0; r < 7; r++) {
    const z = first + col * 7 + r;
    cell(c, x + col * PITCH, top + r * PITCH, level(M.on(z)), z === M.todayNum);
  }
  return top + 7 * PITCH;
}

const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;

/** The app's and the lock screen's picture: 480 x 600. */
export function screen(M) {
  const c = new Canvas(W, 600), X0 = 24;
  text(c, "text", X0, 30, `Words written in ${M.year}`, INK.dark);
  text(c, "big", X0 - 2, 92, num(M.words));
  let x = X0;
  for (const [n, w] of [[M.readings, "reading"], [M.essays, "essay"], [M.videos, "video"]]) {
    x = text(c, "bold", x, 130, plural(n, w)) + 22;
  }

  const jan = monday(Date.UTC(M.year, 0, 1) / DAY), jul = monday(Date.UTC(M.year, 6, 1) / DAY);
  const n = Math.max((jul - jan) / 7, (monday(Date.UTC(M.year, 11, 31) / DAY) - jul) / 7 + 1);
  const gx = Math.floor((W - (n * PITCH - (PITCH - CELL))) / 2);
  let y = block(c, M, jan, n, gx, 176);
  y = block(c, M, jul, n, gx, y + 28);

  // the legend: Less, the five shades, More; today's words at the right
  y += 30;
  x = text(c, "small", gx, y, "Less", INK.dark) + 8;
  for (let l = 0; l <= 4; l++) cell(c, x + l * 18, y - 12, l, false);
  text(c, "small", x + 5 * 18 + 4, y, "More", INK.dark);
  const t = `Today ${plural(M.todayWords, "word")}`;
  text(c, "small", W - gx - measure("small", t), y, t, INK.dark);

  // the figures, as the page sets them: a number in Newsreader, a small capital label
  y += 24;
  c.dots(X0, y, W - 2 * X0, 1, 2);
  const figs = [[M.streak, "DAY STREAK"], [M.week, "THIS WEEK"], [M.todayWords, "TODAY"]];
  const colW = (W - 2 * X0) / figs.length;
  figs.forEach(([v, label], i) => {
    const fx = Math.round(X0 + i * colW);
    text(c, "fig", fx, y + 52, num(v));
    text(c, "small", fx, y + 76, label, INK.dark);
  });
  return c;
}

/* ---------- the Desk widgets ---------- */

// The picture each widget size shows, inside the frame the reader draws around it
// (x4/progress/writing_*.json place them). Sizes from the reader's widget cells:
// 1x1 212 x 212, 2x1 440 x 204, 2x2 440 x 440.
export const WIDGETS = { "1x1": [188, 188], "2x1": [416, 188], "2x2": [416, 416] };

/** This year's weeks from the one holding January 1, left to right; once the year outgrows the
 *  `weeks` columns, the last `weeks` weeks, this one at the right. Monday on top; days before
 *  January 1 stay blank. The columns are spread to fill width w exactly, so the grid's edges line
 *  up with the text above it. */
function recent(c, M, weeks, x, y, w, pitch, size) {
  const colX = col => x + Math.round(col * (w - size) / Math.max(1, weeks - 1));
  const jan1 = dayNum(`${M.year}-01-01`);
  const first = Math.max(monday(jan1), monday(M.todayNum) - (weeks - 1) * 7);
  for (let col = 0; col < weeks; col++) for (let r = 0; r < 7; r++) {
    const z = first + col * 7 + r;
    if (z < jan1) continue;
    cell(c, colX(col), y + r * pitch, level(M.on(z)), z === M.todayNum, size);
  }
  return y + 7 * pitch - (pitch - size);
}

const weeksIn = (w, pitch, size) => Math.floor((w + pitch - size) / pitch);

export function widget(M, size) {
  const [w, h] = WIDGETS[size];
  const c = new Canvas(w, h);
  const streak = `${num(M.streak)}-day streak`;
  const R = 2, L = R, RIGHT = w - 1 - R;   // room for today's ring, drawn 2px outside its square
  if (size === "1x1") {
    textAt(c, "fig", L, 30, num(M.week));
    textAt(c, "small", L, 50, "words this week");
    textAt(c, "small", L, 70, streak);
    const pitch = 16, cs = 13;
    recent(c, M, weeksIn(w - 2 * R, pitch, cs), L, h - R - 7 * pitch + (pitch - cs), w - 2 * R, pitch, cs);
  } else if (size === "2x1") {
    // the line sits midway between the widget's top edge (8px above this picture) and the grid,
    // judged by the lowercase letters, which are most of it; both parts share one baseline
    textAt(c, "head", L, 29, `${num(M.week)} words this week`);
    textAt(c, "text", RIGHT, 29, streak, true);
    const pitch = 20, cs = 17;
    recent(c, M, weeksIn(w - 2 * R, pitch, cs), L, 44, w - 2 * R, pitch, cs);
  } else {
    textAt(c, "small", L, 16, `Words written in ${M.year}`);
    textAt(c, "big", L, 80, num(M.words));
    let x = L - inkSpan("small", plural(M.readings, "reading"))[0];
    for (const [n, word] of [[M.readings, "reading"], [M.essays, "essay"], [M.videos, "video"]]) {
      x = text(c, "small", x, 112, plural(n, word)) + 16;
    }
    c.dots(L, 134, w - 2 * R, 1, 2);
    textAt(c, "head", L, 178, `${num(M.week)} words this week`);
    textAt(c, "text", RIGHT, 178, streak, true);
    const pitch = 24, cs = 20;
    const bottom = recent(c, M, weeksIn(w - 2 * R, pitch, cs), L, 204, w - 2 * R, pitch, cs);
    let lx = textAt(c, "small", L, bottom + 40, "Less") + 8;
    for (let l = 0; l <= 4; l++) cell(c, lx + l * 18, bottom + 28, l, false, 13);
    text(c, "small", lx + 5 * 18 + 4, bottom + 40, "More", INK.dark);
    const t = `Today ${plural(M.todayWords, "word")}`;
    textAt(c, "small", RIGHT, bottom + 40, t, true);
  }
  return c;
}

/* ---------- PNG ---------- */

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = bytes => {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function zlib(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An 8-bit greyscale PNG of the canvas. */
export async function png(c) {
  const raw = new Uint8Array((c.w + 1) * c.h);
  for (let y = 0; y < c.h; y++) raw.set(c.px.subarray(y * c.w, (y + 1) * c.w), y * (c.w + 1) + 1);
  const head = new Uint8Array(13), v = new DataView(head.buffer);
  v.setUint32(0, c.w); v.setUint32(4, c.h);
  head.set([8, 0, 0, 0, 0], 8);                   // 8 bits, greyscale
  const parts = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk("IHDR", head),
    chunk("IDAT", await zlib(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** view: "screen" (the app and lock screen) or a widget size, "1x1", "2x1", "2x2". */
export async function progressPng(p, view = "screen") {
  const M = model(p);
  return png(WIDGETS[view] ? widget(M, view) : screen(M));
}

/**
 * The Progress page's numbers, worked out on the server, for readers that cannot carry
 * the key: the iPhone Home Screen widget and the X4 Pro's Ink App.
 *
 * It hands back counts only, the same ones the Progress page draws: words written per
 * day (from the edit history, backfilled from the credit log, with the hand-set
 * overrides) and how many readings, essays and videos this year has counted. No titles,
 * no text, nothing that names what was written. That is why it is open without the key.
 */
import { wordsByDay, backfillFromLog, applyOverrides, WORD_STEPS } from "../../src/sync.js";

/* The page's own lines (mockup/asterisk.html): a reading counts at 500 words, an essay at 1,500. */
const PER_KIND = { reading: 500, essay: 1500 };
const DAYS_BACK = 400;

const validTz = tz => {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-CA", { timeZone: tz }); return true; } catch { return false; }
};

/** "2026-12-14" for a moment, on the given zone's calendar. */
export function dayIn(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = t => parts.find(p => p.type === t).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/*
 * tz=auto: the zone of the most recent edit, as that browser reported it. For a reader
 * that knows its clock but not its zone's name: the X4 Pro's Ink App (x4/).
 */
const latestTz = events => {
  for (let i = events.length - 1; i >= 0; i--) if (validTz(events[i].tz)) return events[i].tz;
  return "UTC";
};

export async function progress(env, url, now = Date.now()) {
  const asked = url.searchParams.get("tz");

  const row = await env.DB.prepare("SELECT version, payload, updated FROM state WHERE id = ?")
    .bind("notebook").first();
  let log = [];
  try { log = row ? (JSON.parse(row.payload)?.log || []) : []; } catch { log = []; }
  if (!Array.isArray(log)) log = [];

  let events = [];
  try {
    const res = await env.DB.prepare(
      "SELECT id, at, local, tz, key, kind, action, words, delta, device FROM events " +
      "WHERE at > ? ORDER BY at, id LIMIT ?").bind(0, 1000000).all();
    events = res.results || [];
  } catch { events = []; }   // no history table yet: an empty year, as on the page

  const tz = asked === "auto" ? latestTz(events) : validTz(asked) ? asked : "UTC";
  const today = dayIn(now, tz);
  const year = today.slice(0, 4);

  const byDay = wordsByDay(events, ms => dayIn(ms, tz));
  const first = Object.keys(byDay).sort()[0];
  const wrote = applyOverrides(backfillFromLog(byDay, log, first, PER_KIND));

  const from = dayIn(now - DAYS_BACK * 864e5, tz);
  const days = {};
  for (const d of Object.keys(wrote).sort()) {
    if (d >= from && d <= today && wrote[d] > 0) days[d] = wrote[d];
  }
  const mine = log.filter(e => e && typeof e.d === "string" && e.d.startsWith(year));
  const count = k => mine.filter(e => e.kind === k).length;
  const words = Object.entries(wrote)
    .reduce((n, [d, w]) => d.startsWith(year) ? n + w : n, 0);   // as the page sums it

  return {
    today, year: Number(year), tz,
    words, readings: count("reading"), essays: count("essay"), videos: count("video"),
    steps: WORD_STEPS, days,
  };
}

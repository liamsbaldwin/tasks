import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/src/index.js";

/**
 * Enough of D1 to exercise the compare-and-set. It recognises the three statements the
 * Worker issues and nothing else, so a typo in one of them fails here rather than in
 * production.
 */
function fakeDB() {
  const rows = new Map();
  const events = [];
  const run = (sql, args) => {
    if (/^INSERT INTO events/.test(sql)) {
      const [at, local, tz, key, kind, action, words, delta, device, version, received] = args;
      events.push({ id: events.length + 1, at, local, tz, key, kind, action, words, delta, device, version, received });
      return { meta: { changes: 1 } };
    }
    if (/^INSERT INTO state/.test(sql)) {
      const [id, payload, updated] = args;
      if (rows.has(id)) return { meta: { changes: 0 } };
      rows.set(id, { version: 1, payload, updated });
      return { meta: { changes: 1 } };
    }
    if (/^UPDATE state SET/.test(sql)) {
      const [payload, updated, id, base] = args;
      const row = rows.get(id);
      if (!row || row.version !== base) return { meta: { changes: 0 } };
      rows.set(id, { version: row.version + 1, payload, updated });
      return { meta: { changes: 1 } };
    }
    throw new Error("unexpected statement: " + sql);
  };
  return {
    rows,
    events,
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
    prepare(sql) {
      return {
        bind: (...args) => ({
          first: async () => {
            if (!/^SELECT version, payload, updated FROM state/.test(sql)) {
              throw new Error("unexpected statement: " + sql);
            }
            return rows.get(args[0]) || null;
          },
          run: async () => run(sql, args),
          all: async () => {
            if (!/^SELECT id, at, local, tz, key, kind, action, words, delta, device FROM events/.test(sql)) {
              throw new Error("unexpected statement: " + sql);
            }
            const [since, limit] = args;
            return { results: events.filter(e => e.at > since).slice(0, limit)
              .map(({ version, received, ...e }) => e) };
          },
        }),
      };
    },
  };
}

const TOKEN = "s3cret-token";
const envWith = (db = fakeDB()) => ({
  DB: db,
  SYNC_TOKEN: TOKEN,
  ASSETS: { fetch: async () => new Response("<html>the page</html>", { headers: { "content-type": "text/html" } }) },
});

const call = (env, path, init = {}, token = TOKEN) =>
  worker.fetch(new Request("https://example.workers.dev" + path, {
    ...init,
    headers: { ...(init.headers || {}), ...(token ? { authorization: "Bearer " + token } : {}) },
  }), env);

const put = (env, baseVersion, payload, token = TOKEN) =>
  call(env, "/api/state", { method: "PUT", body: JSON.stringify({ baseVersion, payload }) }, token);

test("the page itself is served without a key", async () => {
  const res = await worker.fetch(new Request("https://example.workers.dev/"), envWith());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /the page/);
});

test("the data is not", async () => {
  const env = envWith();
  assert.equal((await call(env, "/api/state", {}, null)).status, 401);
  assert.equal((await call(env, "/api/state", {}, "wrong")).status, 401);
  assert.equal((await call(env, "/api/state")).status, 200);
});

test("a wrong key of the right length is still refused", async () => {
  const env = envWith();
  const nearly = TOKEN.slice(0, -1) + "X";
  assert.equal(nearly.length, TOKEN.length);
  assert.equal((await call(env, "/api/state", {}, nearly)).status, 401);
});

test("an unconfigured worker is shut, not open", async () => {
  const env = { ...envWith(), SYNC_TOKEN: undefined };
  assert.equal((await call(env, "/api/state", {}, null)).status, 401);
  assert.equal((await call(env, "/api/state", {}, "anything")).status, 401);
});

test("an empty store reads as version 0", async () => {
  const res = await call(envWith(), "/api/state");
  assert.deepEqual(await res.json(), { version: 0, payload: null, updated: null });
});

test("the first write creates version 1 and reads back", async () => {
  const env = envWith();
  const wrote = await put(env, 0, { ideas: ["one"] });
  assert.equal(wrote.status, 200);
  assert.deepEqual(await wrote.json(), { version: 1 });

  const read = await (await call(env, "/api/state")).json();
  assert.equal(read.version, 1);
  assert.deepEqual(read.payload, { ideas: ["one"] });
  assert.ok(read.updated);
});

test("a second device writing from version 0 is refused, and told what won", async () => {
  const env = envWith();
  await put(env, 0, { from: "laptop" });
  const res = await put(env, 0, { from: "phone" });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error, "stale");
  assert.equal(body.version, 1);
  assert.deepEqual(body.payload, { from: "laptop" });
});

test("writing from the version you actually hold succeeds", async () => {
  const env = envWith();
  await put(env, 0, { v: 1 });
  assert.equal((await put(env, 1, { v: 2 })).status, 200);
  assert.equal((await put(env, 1, { v: "stale again" })).status, 409);
  assert.equal((await put(env, 2, { v: 3 })).status, 200);
  assert.equal((await (await call(env, "/api/state")).json()).version, 3);
});

test("the loser of a race can merge and win the next round", async () => {
  const env = envWith();
  await put(env, 0, { who: "laptop" });
  const rejected = await (await put(env, 0, { who: "phone" })).json();
  const merged = { who: "both" };
  assert.equal((await put(env, rejected.version, merged)).status, 200);
  assert.deepEqual((await (await call(env, "/api/state")).json()).payload, merged);
});

test("a malformed body is rejected rather than stored", async () => {
  const env = envWith();
  const res = await call(env, "/api/state", { method: "PUT", body: "not json" });
  assert.equal(res.status, 400);
  assert.equal((await (await call(env, "/api/state")).json()).version, 0);
});

test("a missing baseVersion is treated as a first write, not as a free pass", async () => {
  const env = envWith();
  await put(env, 0, { first: true });
  const res = await call(env, "/api/state", { method: "PUT", body: JSON.stringify({ payload: { second: true } }) });
  assert.equal(res.status, 409);
});

test("the proxy refuses anything that is not http(s)", async () => {
  const env = envWith();
  for (const bad of ["file:///etc/passwd", "ftp://example.com/x", "not a url"]) {
    const res = await call(env, "/api/fetch?url=" + encodeURIComponent(bad));
    assert.equal(res.status, 400, bad);
  }
  assert.equal((await call(env, "/api/fetch")).status, 400);
});

test("the proxy names a site's bot check instead of passing the challenge page on", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response("<title>Just a moment...</title>",
    { status: 403, headers: { "cf-mitigated": "challenge", "content-type": "text/html" } });
  try {
    const res = await call(envWith(), "/api/fetch?url=" + encodeURIComponent("https://example.org/a.pdf"));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("x-marginalia-blocked"), "challenge");
  } finally { globalThis.fetch = real; }
});

test("the proxy needs the key like everything else", async () => {
  const res = await call(envWith(), "/api/fetch?url=https://example.com/", {}, null);
  assert.equal(res.status, 401);
});

test("an unknown endpoint is a 404, not the page", async () => {
  const res = await call(envWith(), "/api/nonsense");
  assert.equal(res.status, 404);
});

test("a database that throws becomes a 502, not a blank page", async () => {
  const env = envWith({ prepare: () => { throw new Error("d1 is down"); } });
  const res = await call(env, "/api/state");
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /d1 is down/);
});

/* ==================== the edit history ==================== */

const book = (text, mtime, extra = {}) => ({
  ideas: [{ id: "a", title: "An idea" }], readings: [], drafts: { a: text },
  mtimes: { "idea:a": 1000, "draft:a": mtime }, ctimes: {}, tombs: {}, ...extra,
});

const putFrom = (env, baseVersion, payload, headers = {}) =>
  call(env, "/api/state", { method: "PUT", headers, body: JSON.stringify({ baseVersion, payload }) });

test("an accepted save records what moved, on the writer's own clock", async () => {
  const env = envWith();
  await put(env, 0, book("<p>one two</p>", 2000));
  const edited = Date.UTC(2026, 9, 28, 14, 49);              // 15:49 in London (BST is over)
  const res = await putFrom(env, 1, book("<p>one two three four</p>", edited), {
    "x-timezone": "Europe/London",
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  });
  assert.equal(res.status, 200);
  assert.deepEqual(env.DB.events.filter(e => e.version === 2)
    .map(e => [e.key, e.action, e.words, e.delta, e.local, e.device]),
    [["draft:a", "edit", 4, 2, "2026-10-28T14:49", "Safari on Mac"]]);

  const list = await (await call(env, "/api/events")).json();
  assert.deepEqual(list.events.map(e => e.at), [1000, 2000, edited]);   // the first save births both
  assert.equal((await call(env, "/api/events", {}, null)).status, 401);
});

test("a refused save records nothing", async () => {
  const env = envWith();
  await put(env, 0, book("x", 2000));
  await put(env, 1, book("x y", 3000));
  assert.equal((await put(env, 1, book("x y z", 4000))).status, 409);
  assert.deepEqual(env.DB.events.map(e => e.at), [1000, 2000, 3000]);
});

test("a history that cannot be written does not fail the sync", async () => {
  const db = fakeDB();
  db.batch = async () => { throw new Error("no such table: events"); };
  const env = envWith(db);
  await put(env, 0, book("x", 2000));
  const quiet = console.error; console.error = () => {};
  try { assert.equal((await put(env, 1, book("x y", 3000))).status, 200); }
  finally { console.error = quiet; }
});

/* ==================== the key cookie ==================== */

const cookieFrom = res => (res.headers.get("set-cookie") || "").split(";")[0];

test("reading the notebook with the key hands back a long-lived, script-proof cookie", async () => {
  const res = await call(envWith(), "/api/state");
  const c = res.headers.get("set-cookie");
  assert.match(c, /^marginalia_key=/);
  assert.match(c, /HttpOnly/);
  assert.match(c, /Secure/);
  assert.match(c, /SameSite=Strict/);
  assert.match(c, /Path=\/api/);
  assert.ok(Number(/Max-Age=(\d+)/.exec(c)[1]) >= 365 * 24 * 3600);
});

test("the cookie alone is enough, so a browser that forgot the key stays signed in", async () => {
  const env = envWith();
  const cookie = cookieFrom(await call(env, "/api/state"));
  const res = await call(env, "/api/state", { headers: { cookie: "other=1; " + cookie } }, null);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie"), /^marginalia_key=/);   // and is renewed
});

test("a cookie from before the key was changed is refused", async () => {
  const res = await call(envWith(), "/api/state", { headers: { cookie: "marginalia_key=old-key" } }, null);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);
});

/* ==================== the Home Screen widget's counts ==================== */

test("the progress counts are open without the key, and hold no text", async () => {
  const env = envWith();
  const thisYear = new Date().getFullYear();
  const log = [{ d: `${thisYear}-01-05`, kind: "reading" }, { d: `${thisYear}-01-06`, kind: "essay" }];
  await put(env, 0, book("<p>one two</p>", 2000, { log }));
  const now = Date.now();
  await putFrom(env, 1, book("<p>one two three four five</p>", now, { log }), { "x-timezone": "UTC" });

  const res = await call(env, "/api/progress?tz=UTC", {}, null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("set-cookie"), null);           // no key handed out
  const body = await res.json();
  assert.equal(body.readings, 1);
  assert.equal(body.essays, 1);
  assert.equal(body.videos, 0);
  assert.equal(body.days[body.today], 3);                       // three words typed today
  assert.ok(!JSON.stringify(body).includes("three"));           // counts, never the words
  assert.ok(!JSON.stringify(body).includes("An idea"));
});

test("a bad time zone falls back to UTC instead of failing", async () => {
  const body = await (await call(envWith(), "/api/progress?tz=Not/AZone", {}, null)).json();
  assert.equal(body.tz, "UTC");
  assert.ok(Object.values(body.days).every(n => n > 0));   // only the hand-set days, no history
});

test("tz=auto counts days in the zone of the latest edit, for a reader that knows no zone", async () => {
  const env = envWith();
  await put(env, 0, book("<p>one two</p>", 2000));
  await putFrom(env, 1, book("<p>one two three</p>", Date.now()), { "x-timezone": "Asia/Tokyo" });
  const body = await (await call(env, "/api/progress?tz=auto", {}, null)).json();
  assert.equal(body.tz, "Asia/Tokyo");
  // with no history at all, auto is UTC
  assert.equal((await (await call(envWith(), "/api/progress?tz=auto", {}, null)).json()).tz, "UTC");
});

test("the X4 Pro's picture of the counts is a PNG, open without the key", async () => {
  const res = await call(envWith(), "/api/progress.png?tz=auto", {}, null);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual([...bytes.subarray(1, 4)].map(b => String.fromCharCode(b)).join(""), "PNG");
  const v = new DataView(bytes.buffer, bytes.byteOffset);
  assert.equal(v.getUint32(16), 480);                          // the reader's width
  assert.equal(v.getUint32(20), 600);

  // and one for each Desk widget size
  for (const [view, w, h] of [["1x1", 188, 188], ["2x1", 416, 188], ["2x2", 416, 416]]) {
    const r = await call(envWith(), `/api/progress.png?tz=auto&view=${view}`, {}, null);
    const b = new Uint8Array(await r.arrayBuffer()), d = new DataView(b.buffer, b.byteOffset);
    assert.deepEqual([d.getUint32(16), d.getUint32(20)], [w, h], view);
  }
});

test("only GET opens the counts; the rest still needs the key", async () => {
  assert.equal((await call(envWith(), "/api/progress", { method: "POST" }, null)).status, 401);
  assert.equal((await call(envWith(), "/api/state", {}, null)).status, 401);
});

/* ==================== quick add (Share menu, shortcuts) ==================== */

import { merge } from "../src/sync.js";

const ARTICLE = `<html><head><title>ignored</title>
<meta name="citation_title" content="The Use of Knowledge in Society">
<meta name="citation_author" content="Hayek, F. A.">
<meta name="citation_publication_date" content="1945">
</head><body></body></html>`;

/** Stand in for the network: every lookup gets the article page. */
async function withPage(html, fn) {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async url => { asked.push(String(url)); return new Response(html, { headers: { "content-type": "text/html" } }); };
  try { return await fn(asked); } finally { globalThis.fetch = real; }
}

const addVia = (env, body, token = TOKEN) =>
  call(env, "/api/add", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, token);

test("a shared link becomes a looked-up, unfiled source, dated like a save in the page", async () => {
  const env = envWith();
  await put(env, 0, book("x", 2000));
  await withPage(ARTICLE, async () => {
    const res = await addVia(env, { kind: "source", url: "https://example.org/hayek" });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.ok, true);
    assert.equal(out.title, "The Use of Knowledge in Society");
    const { version, payload } = await (await call(env, "/api/state")).json();
    assert.equal(version, 2);
    const r = payload.readings[0];
    assert.equal(r.id, out.id);
    assert.deepEqual(r.authors, ["F. A. Hayek"]);
    assert.deepEqual(r.ideas, []);
    assert.equal(r.pasted, "https://example.org/hayek");
    assert.ok(payload.mtimes[`reading:${r.id}`] > 0 && payload.ctimes[`reading:${r.id}`] > 0);
    assert.equal(payload.drafts.a, "x");                    // the rest of the notebook untouched
  });
  assert.ok(env.DB.events.some(e => e.version === 2 && e.kind === "reading" && e.action === "create"));
});

test("the link is picked out of shared text, and sharing it twice adds it once", async () => {
  const env = envWith();
  await withPage(ARTICLE, async () => {
    const first = await (await addVia(env, { text: "Look at this: https://example.org/hayek." })).json();
    const again = await (await addVia(env, { url: "https://example.org/hayek" })).json();
    assert.equal(again.already, true);
    assert.equal(again.id, first.id);
    const { version, payload } = await (await call(env, "/api/state")).json();
    assert.equal(version, 1);
    assert.equal(payload.readings.length, 1);
    assert.equal(payload.readings[0].pasted, "https://example.org/hayek");
  });
});

test("a link that cannot be looked up is still kept, marked to check", async () => {
  const env = envWith();
  const real = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("network down"); };
  try {
    const out = await (await addVia(env, { url: "https://example.org/x" })).json();
    assert.equal(out.ok, true);
    const { payload } = await (await call(env, "/api/state")).json();
    assert.equal(payload.readings[0].needsReview, true);
    assert.equal(payload.readings[0].url, "https://example.org/x");
  } finally { globalThis.fetch = real; }
});

test("an idea and a note go in with their words", async () => {
  const env = envWith();
  await put(env, 0, book("x", 2000));
  const idea = await (await addVia(env, { kind: "idea", text: "Maps that  forget" })).json();
  const note = await (await addVia(env, { kind: "note", text: "first line\nsecond\n\nnew para" })).json();
  assert.equal(idea.title, "Maps that forget");
  const { payload } = await (await call(env, "/api/state")).json();
  assert.deepEqual(payload.ideas.at(-1), { id: idea.id, title: "Maps that forget", stage: "reading", dek: "", deck: "" });
  assert.equal(payload.tangents[note.id].html, "<p>first line<br>second</p><p>new para</p>");
  assert.equal(payload.tangents[note.id].title, "");
});

test("a device that had not pulled yet keeps the added record when it merges", async () => {
  const env = envWith();
  await put(env, 0, book("x", 2000));
  const stale = (await (await call(env, "/api/state")).json()).payload;
  const idea = await (await addVia(env, { kind: "idea", text: "Shared from the phone" })).json();
  const local = { ...stale, drafts: { a: "x y" }, mtimes: { ...stale.mtimes, "draft:a": Date.now() + 1000 } };
  const server = (await (await call(env, "/api/state")).json()).payload;
  const merged = merge(local, server);
  assert.ok(merged.ideas.some(i => i.id === idea.id));
  assert.equal(merged.drafts.a, "x y");
});

test("quick add needs the key, a body, and a kind it knows", async () => {
  const env = envWith();
  assert.equal((await addVia(env, { kind: "idea", text: "x" }, null)).status, 401);
  assert.equal((await addVia(env, { kind: "idea", text: "x" }, "wrong-token!")).status, 401);
  assert.equal((await addVia(env, { kind: "idea", text: "  " })).status, 400);
  assert.equal((await addVia(env, { kind: "poem", text: "x" })).status, 400);
  assert.equal((await addVia(env, { kind: "source" })).status, 400);
  const bad = await call(env, "/api/add", { method: "POST", body: "not json" });
  assert.equal(bad.status, 400);
});

test("every quick-add answer carries a line to show in a notification", async () => {
  const env = envWith();
  assert.equal((await (await addVia(env, { kind: "idea", text: "Tides" })).json()).message, "Added “Tides”");
  assert.equal((await (await addVia(env, { kind: "idea", text: "" })).json()).message, "Not added: an idea needs some text");
  assert.equal((await (await addVia(env, { kind: "idea", text: "x" }, null)).json()).message, "Marginalia did not accept the key");
});

test("a shared page that arrives as its text, even in the wrong field, is found by its link", async () => {
  const env = envWith();
  const page = "Skip to content\nSUBSCRIBE\nShame Storm\nHELEN ANDREWS\nhttps://example.org/hayek\nAfter a lifetime of impeccably correct opinions…";
  await withPage(ARTICLE, async () => {
    const out = await (await addVia(env, { kind: page, url: page })).json();
    assert.equal(out.ok, true);
    assert.equal(out.kind, "source");
    const { payload } = await (await call(env, "/api/state")).json();
    assert.equal(payload.readings[0].pasted, "https://example.org/hayek");
  });
});

test("a whole page of text with no link in it is refused, saying why", async () => {
  const env = envWith();
  const page = "Skip to content ".repeat(60);
  const res = await addVia(env, { kind: page, url: page });
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /sent the page's text, not its URL/);
});

/* ==================== choices from the shortcut: idea, type, for later ==================== */

const withIdeas = () => ({
  ideas: [{ id: "a", title: "Legibility" }, { id: "b", title: "Old maps", later: true }, { id: "c", title: "" }],
  readings: [], mtimes: { "idea:a": 1, "idea:b": 1, "idea:c": 1 }, ctimes: {}, tombs: {},
});

test("the idea menu lists the ideas in play, then those for later, then Unfiled", async () => {
  const env = envWith();
  await put(env, 0, withIdeas());
  assert.deepEqual(await (await call(env, "/api/ideas")).json(), ["Legibility", "Old maps", "Unfiled"]);
  assert.equal((await call(env, "/api/ideas", {}, null)).status, 401);
});

test("a shared source is filed under the chosen idea, as the chosen type, for later", async () => {
  const env = envWith();
  await put(env, 0, withIdeas());
  await withPage(ARTICLE, async () => {
    const out = await (await addVia(env, { kind: "source", url: "https://example.org/hayek",
      idea: "Legibility", type: "Essay", later: "For later" })).json();
    assert.equal(out.message, "Added “The Use of Knowledge in Society” to Legibility, for later");
    const r = (await (await call(env, "/api/state")).json()).payload.readings[0];
    assert.deepEqual(r.ideas, ["a"]);
    assert.equal(r.kind, "essay");
    assert.equal(r.later, true);
  });
});

test("Unfiled and Now leave a source unfiled and in play; an unknown idea is refused", async () => {
  const env = envWith();
  await put(env, 0, withIdeas());
  await withPage(ARTICLE, async () => {
    await addVia(env, { url: "https://example.org/hayek", idea: "Unfiled", later: "Now", type: "" });
    const r = (await (await call(env, "/api/state")).json()).payload.readings[0];
    assert.deepEqual(r.ideas, []);
    assert.equal(r.later, undefined);
    assert.equal(r.kind, "essay");                           // the lookup's own type stands
    const bad = await addVia(env, { url: "https://example.org/other", idea: "Nope" });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).message, /no idea called "Nope"/);
  });
});

test("sharing a source again with choices files it as chosen", async () => {
  const env = envWith();
  await put(env, 0, withIdeas());
  await withPage(ARTICLE, async () => {
    await addVia(env, { url: "https://example.org/hayek" });
    const again = await (await addVia(env, { url: "https://example.org/hayek", idea: "Old maps", type: "book" })).json();
    assert.match(again.message, /^Updated .* to Old maps$/);
    const { payload } = await (await call(env, "/api/state")).json();
    assert.equal(payload.readings.length, 1);
    assert.deepEqual(payload.readings[0].ideas, ["b"]);
    assert.equal(payload.readings[0].kind, "book");
  });
});

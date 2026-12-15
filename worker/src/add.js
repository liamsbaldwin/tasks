/**
 * Quick add: one source, idea or note, put straight into the stored notebook.
 *
 * It is what the Share menu and the Home Screen shortcuts call (see SHORTCUTS.md):
 * they cannot run the page, so the Worker does what the page would have done. A
 * source is looked up with the page's own resolver (src/resolve.js); the new record is
 * dated with the page's own stamp() (src/sync.js), exactly as a save in the browser
 * dates it; and it is written with the same compare-and-set, so a device that has not
 * pulled yet merges it in rather than overwriting it. Every open page picks it up on
 * its next pull.
 *
 *   POST /api/add   {kind: "source", url | text}     → a source, looked up
 *                   {kind: "idea",   text}            → an idea of that name
 *                   {kind: "note",   text, title?}    → a note on the Notes page
 *
 * The answer is short enough for a phone notification: {ok, kind, id, title, already?,
 * message}, where message is the line the shortcut shows ("Added “…”").
 */
import { emptyPayload, normalise, stamp, plainToHtml } from "../../src/sync.js";
import { resolveSource, parseIdentifiers } from "../../src/resolve.js";

const MAX_TEXT = 20_000;
const MAX_SOURCE_TEXT = 500;              // a DOI, an ISBN, a title: not a whole article
const LOOKUP_TIMEOUT_MS = 12_000;
const TRIES = 4;

export class AddError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/* Shared text is often more than the link: "Have a look at this https://…". The link is
   the source; the rest is the person's own words. */
const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;

function sourceInput(body) {
  // A shortcut can hand over a Safari page as its text rather than its address, and can
  // put it in any field. Look for a link in every field before giving up on one.
  const fields = [body.url, body.text, body.kind].filter(v => typeof v === "string" && v.trim());
  for (const f of fields) {
    const m = URL_IN_TEXT.exec(f);
    if (m) return m[0].replace(/[).,;:!?]+$/, "");
  }
  const short = [body.url, body.text].find(v => typeof v === "string" && v.trim() && v.trim().length <= MAX_SOURCE_TEXT);
  if (short) return short.trim();
  if (fields.length) throw new AddError("no link in what was shared (the shortcut sent the page's text, not its URL)");
  throw new AddError("nothing to add: send a url or text");
}

/** The registries and publisher pages, asked from here as the lookup proxy asks them. */
const lookupFetch = (url, init = {}) => fetch(url, {
  ...init,
  headers: { "user-agent": "Marginalia/1.0 (personal reading notebook)", ...(init.headers || {}) },
  redirect: "follow",
  signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
});

/** A source as the page's addSource() builds one, filed nowhere ("Unfiled"). */
export async function lookUp(input, fetchImpl = lookupFetch, now = Date.now()) {
  let meta;
  try { meta = await resolveSource(input, { fetch: fetchImpl }); }
  catch { meta = { title: null, authors: [], needsReview: true }; }
  const ids = parseIdentifiers(input);
  const isUrl = /^https?:/i.test(input);
  return {
    id: "n" + now,
    kind: meta.kind || "paper",
    title: meta.title || null,
    authors: meta.authors || [],
    year: meta.year || null,
    venue: meta.venue || "",
    doi: meta.doi || ids.doi || null,
    arxiv: ids.arxiv || null,
    jstor: ids.jstor || null,
    pasted: input,
    offline: false,
    ideas: [],
    status: "queued",
    note: "",
    needsReview: !!meta.needsReview || !meta.title,
    confidence: meta.confidence || null,
    blocked: meta.blocked || null,
    url: meta.url || (isUrl ? input : null),
  };
}

const sameSource = (a, b) =>
  (a.pasted && a.pasted === b.pasted) || (a.doi && b.doi && a.doi.toLowerCase() === b.doi.toLowerCase()) ||
  (a.arxiv && a.arxiv === b.arxiv);

/* What a source is, as the page names it (KIND in mockup/asterisk.html). */
export const SOURCE_TYPES = { book: "book", paper: "paper", essay: "essay", talk: "talk",
                              article: "essay", video: "talk", lecture: "talk", podcast: "talk" };
const sourceType = v => typeof v === "string" ? SOURCE_TYPES[v.trim().toLowerCase()] || null : null;

/* A menu in a shortcut sends words, not booleans: "For later", "Yes", "Now". */
const truthy = v => v === true || v === 1 ||
  (typeof v === "string" && /^(true|yes|y|1|later|for later|save for later)$/i.test(v.trim()));

const UNFILED = "Unfiled";
const ideaTitle = i => (i.title || "").trim();

/** The idea a choice names: by id, or by its title as the menu showed it. */
function findIdea(ideas, choice) {
  if (!choice || choice.toLowerCase() === UNFILED.toLowerCase()) return null;
  return ideas.find(i => i.id === choice) ||
         ideas.find(i => ideaTitle(i) === choice) ||
         ideas.find(i => ideaTitle(i).toLowerCase() === choice.toLowerCase()) || null;
}

/**
 * The ideas to choose from, as the shortcut's menu lists them: the ones in play, then the
 * ones set aside for later, then "Unfiled". Named ideas only, as in the page's own menu.
 */
export function ideaChoices(payload) {
  const ideas = normalise(payload || emptyPayload()).ideas.filter(ideaTitle);
  return [...ideas.filter(i => !i.later), ...ideas.filter(i => i.later)].map(ideaTitle).concat(UNFILED);
}

/**
 * Work out the record to add. Done once, before the write, because a lookup can take
 * seconds and must not be repeated if the write has to be retried.
 */
export async function build(body, { fetchImpl = lookupFetch, now = Date.now() } = {}) {
  const given = body && typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";
  // A word that is not a kind is a mistake to report; anything else in that field (empty,
  // or a whole shared page put there by a shortcut) means a source.
  const kind = /^[a-z]{1,20}$/.test(given) ? given : "source";
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, MAX_TEXT) : "";

  if (kind === "source" || kind === "reading") {
    const input = sourceInput(body || {});
    const record = await lookUp(input, fetchImpl, now);
    const type = sourceType(body.type);
    if (type) record.kind = type;
    if (truthy(body.later)) record.later = true;
    return { kind: "source", record, idea: typeof body.idea === "string" ? body.idea.trim() : "",
             chose: { type, later: truthy(body.later) } };
  }
  if (kind === "idea") {
    if (!text) throw new AddError("an idea needs some text");
    return { kind: "idea",
             record: { id: "i" + now.toString(36), title: text.replace(/\s+/g, " "), stage: "reading", dek: "", deck: "" } };
  }
  if (kind === "note") {
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 500) : "";
    if (!text && !title) throw new AddError("a note needs some text");
    return { kind: "note", id: "t" + now.toString(36),
             record: { title, html: plainToHtml(text), fns: {}, created: now } };
  }
  throw new AddError(`unknown kind "${body.kind}": use source, idea or note`);
}

/** The notebook with the record in it, dated as a save in the page would date it. */
export function insert(payload, item, now = Date.now()) {
  const before = normalise(payload || emptyPayload());
  const after = normalise(before);
  if (item.kind === "source") {
    const idea = findIdea(after.ideas, item.idea);
    if (item.idea && !idea && item.idea.toLowerCase() !== UNFILED.toLowerCase()) {
      throw new AddError(`no idea called "${item.idea}"`);
    }
    const dup = after.readings.find(r => sameSource(r, item.record));
    if (dup) {
      // Shared again with choices made: file it as chosen this time, rather than ignore them.
      const was = JSON.stringify(dup);
      if (idea && !dup.ideas.includes(idea.id)) dup.ideas = [idea.id];
      if (item.chose?.type) dup.kind = item.chose.type;
      if (item.chose?.later) dup.later = true;
      const changed = JSON.stringify(dup) !== was;
      return { payload: changed ? stamp(before, after, now) : null, id: dup.id,
               title: dup.title || dup.pasted, already: !changed, updated: changed, idea };
    }
    if (idea) item.record.ideas = [idea.id];
    after.readings.unshift(item.record);
    return { payload: stamp(before, after, now), id: item.record.id, title: item.record.title || item.record.pasted, idea };
  }
  if (item.kind === "idea") {
    after.ideas.push(item.record);
    return { payload: stamp(before, after, now), id: item.record.id, title: item.record.title };
  }
  after.tangents[item.id] = item.record;
  const words = item.record.title || item.record.html.replace(/<[^>]*>/g, " ").trim();
  return { payload: stamp(before, after, now), id: item.id, title: words.slice(0, 80) };
}

/**
 * Read, add, write; and if another device wrote in between, read again and add to
 * theirs. `store` is the Worker's own readState/writeState and history.record.
 */
export async function add(item, store, now = Date.now()) {
  for (let i = 0; i < TRIES; i++) {
    const current = await store.read();
    const out = insert(current.payload, item, now);
    const answer = { ok: true, kind: item.kind, id: out.id, title: out.title || null };
    const what = out.title ? `“${out.title}”` : `a ${item.kind}`;
    if (out.already) return { ...answer, already: true, message: `Already in Marginalia: ${what}` };
    const where = item.kind === "source"
      ? (out.idea ? ` to ${ideaTitle(out.idea)}` : "") + (item.chose?.later ? ", for later" : "") : "";
    answer.message = (out.updated ? `Updated ${what}` : `Added ${what}`) + where +
      (item.kind === "source" && item.record.needsReview && !out.updated ? " (check it)" : "");
    const result = await store.write(current.version, out.payload);
    if (result.ok) {
      await store.recorded(current.payload, out.payload, result.version);
      return answer;
    }
  }
  throw new AddError("the notebook kept changing under the write; try again", 409);
}

// The record of mail history, kept as a pharos (github.com/scores-patch-points/pharos, JSON-lines form):
// one append-only log, written in segments. Every entry is content-addressed and names what came before it.
const canonical = (v) => (v === null || typeof v !== "object" ? JSON.stringify(v) : Array.isArray(v) ? "[" + v.map(canonical).join(",") + "]"
  : "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}");
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function entry(seen, cell, kind, addr, body) {
  const e = { v: 1, cell, kind, addr, body, of: [], basis: {}, seen, by: "hmail", at: new Date().toISOString() };
  e.id = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(e))));
  return e;
}

/** the next segment after `head` (null for the very first, which also opens the log) */
export async function segment(head, body) {
  const out = [];
  const add = async (cell, kind, addr, b) => out.push(await entry(head ? [head] : [], cell, kind, addr, b)) && (head = out.at(-1).id);
  if (!head) {
    await add("NUL·Ground", "frame", "frame:hmail-history", { name: "hmail-history", epoch: new Date().toISOString(), assumed: [] });
    for (const [name, cell] of [["frame", "NUL·Ground"], ["kind", "DEF·Figure"], ["holon", "DEF·Pattern"], ["retract", "NUL·Figure"], ["trace", "INS·Figure"]])
      await add("DEF·Figure", "kind", "kind:" + name, { name, cell });
  }
  await add("INS·Figure", "trace", "mailbox", body);
  return { text: out.map((e) => canonical(e) + "\n").join(""), head };
}

/** the trace entries of segments, oldest first */
export const traceEntries = (texts) => texts.flatMap((t) => t.split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((e) => e.kind === "trace");

/** Checks every id and every link. Says how far the record can be trusted, and where it stops matching. */
export async function verify(texts, head) {
  const broken = [], good = [];
  let last = null;
  for (const [i, t] of texts.entries()) {
    for (const line of t.split("\n").filter(Boolean)) {
      let e;
      try { e = JSON.parse(line); } catch { broken.push(`segment ${i + 1}: unreadable line`); return { broken, good, last }; }
      const { id, ...rest } = e;
      if (hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(rest)))) !== id) { broken.push(`segment ${i + 1}: an entry was altered`); return { broken, good, last }; }
      if ((e.seen[0] || null) !== last) { broken.push(`segment ${i + 1}: something before it is missing or out of order`); return { broken, good, last }; }
      good.push(e);
      last = id;
    }
  }
  if (head && last !== head) broken.push("the newest part is missing");
  return { broken, good, last };
}

import { sentLastDay, readHistory, saveSegment, readSegments, mailWith, oneMessage, appendLimit } from "./imap.mjs";
import { contactsPage } from "./highlevel.mjs";
import { segment, verify } from "./history.mjs";
import { judge } from "./health.mjs";
import { smtpSession, buildMessage, Rejected } from "./smtp.mjs";
import { PAGE } from "./page.mjs";

export const BATCH = 50, DAILY_CAP = 1500; // Gmail allows a Workspace account 2,000 messages a day
const capFor = (env) => (/@(gmail|googlemail)\.com$/i.test(env.SENDER) ? 400 : DAILY_CAP); // a free account is allowed 500
const LIMIT_HIT = /5\.4\.5|sending (limit|quota)|limit exceeded/i;
const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=="), (c) => c.charCodeAt(0));
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const now = () => new Date().toISOString();
const token = () => crypto.randomUUID().replace(/-/g, "");
const json = (body, status = 200, headers) => Response.json(body, { status, headers });
const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64 = (a) => btoa(String.fromCharCode(...new Uint8Array(a)));
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const URLS = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/g;

const q = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const get = async (env, k) => (await q(env, "SELECT v FROM kv WHERE k = ?", k).first())?.v ?? null;
const set = (env, k, v) => q(env, "INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v).run();
const unset = (env, k) => q(env, "DELETE FROM kv WHERE k = ?", k).run();
const hash = async (s) => b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const aes = (env, use) => crypto.subtle.importKey("raw", bytes(env.APP_KEY), "AES-GCM", false, [use]);

async function seal(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(env, "encrypt"), new TextEncoder().encode(text));
  return b64(iv) + "." + b64(out);
}
async function open(env, sealed) {
  const [iv, data] = sealed.split(".").map(bytes);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aes(env, "decrypt"), data));
}

// A message from the visual editor starts with this mark; anything else is plain text as typed.
const DESIGNED = "<!--html-->";
const HREF = /(<a\b[^>]*?\shref=)(["'])(https?:\/\/[^"']+)\2/gi;
const unamp = (u) => u.replace(/&amp;/g, "&");
export const linksIn = (body) => [...new Set(body.startsWith(DESIGNED) ? [...body.matchAll(HREF)].map((m) => unamp(m[3])) : body.match(URLS) || [])];

const asText = (html) => html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "").replace(/<a\b[^>]*?\shref=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
  .replace(/<\/(p|div|tr|h\d|li)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();

/** This person's copy, with tracked links and pixel. Without a sendId (the review draft) nothing is tracked. */
export function render(body, address, base, sendId, fromName) {
  const links = linksIn(body);
  const who = `${fromName}, ${address}`;
  const stop = sendId ? `${base}/u/${sendId}` : null; // each person's own unsubscribe page
  const footer = `${who}\n${stop ? "Unsubscribe: " + stop : "Each person gets their own unsubscribe link here."}`;
  const tracked = (u) => (sendId ? `${base}/c/${sendId}/${links.indexOf(u)}` : esc(u));
  const end = `<p style="font-size:12px;color:#777">${esc(who)}<br>${stop ? `<a href="${stop}" style="color:#777">Unsubscribe</a>` : "Each person gets their own unsubscribe link here."}</p>` + (sendId ? `<img src="${base}/o/${sendId}.gif" width="1" height="1" alt="">` : "");
  if (body.startsWith(DESIGNED)) {
    const html = body.slice(DESIGNED.length).replace(HREF, (m, before, quote, u) => before + quote + tracked(unamp(u)) + quote);
    return { unsubscribe: stop, text: asText(body) + "\n\n" + footer, html: html.includes("</body>") ? html.replace("</body>", () => end + "</body>") : html + end };
  }
  let html = "", last = 0;
  for (const m of body.matchAll(URLS)) {
    html += esc(body.slice(last, m.index)) + `<a href="${tracked(m[0])}">${esc(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  html += esc(body.slice(last));
  return { unsubscribe: stop, text: body + "\n\n" + footer, html: `<div>${html.replace(/\n/g, "<br>")}</div>` + end };
}

const linkBase = (env, url) => env.LINK_BASE || url.origin;
const nameFor = async (env, id) => (await get(env, "from:" + id)) || env.FROM_NAME || env.SENDER;
const sentToday = async (env) =>
  (await q(env, "SELECT COUNT(*) AS n FROM sends WHERE sent_at > ?", new Date(Date.now() - 864e5).toISOString()).first()).n;

// What Gmail saw, plus anything sent from here since we last looked. Never less than our own count.
async function usedToday(env) {
  const own = await sentToday(env), seen = JSON.parse((await get(env, "gmail_sent")) || "null");
  if (!seen || Date.now() - Date.parse(seen.at) > 36e5) return own;
  const since = (await q(env, "SELECT COUNT(*) AS n FROM sends WHERE sent_at > ?", seen.at).first()).n;
  return Math.max(own, seen.n + since);
}
async function checkGmail(env) {
  const sealed = await get(env, "password"), seen = JSON.parse((await get(env, "gmail_sent")) || "null");
  if (!env.openImap || !sealed || (seen && Date.now() - Date.parse(seen.at) < 3e5)) return;
  try {
    const at = now(), n = await sentLastDay(await env.openImap(), env.SENDER, await open(env, sealed));
    await set(env, "gmail_sent", JSON.stringify({ n, at }));
    await unset(env, "gmail_error");
  } catch (e) { await set(env, "gmail_error", e.message); }
}
const allowance = async (env) => {
  const cap = capFor(env), today = await usedToday(env), hit = await get(env, "limit_hit");
  const paused = !!hit && Date.now() - Date.parse(hit) < 36e5;
  return { cap, today, left: paused ? 0 : Math.max(0, cap - today), paused, checked: JSON.parse((await get(env, "gmail_sent")) || "null")?.at || null, problem: await get(env, "gmail_error") };
};

// When they last wrote, how many conversations went both ways, and whether the last word was theirs.
async function measures(env, only) {
  const rows = (await q(env, `SELECT email, talks, theirs, mine FROM measures ${only ? "WHERE email = ?" : ""}`, ...(only ? [only] : [])).all()).results;
  const recent = new Date(Date.now() - 30 * 864e5).toISOString();
  return new Map(rows.map((r) => [r.email, { talks: r.talks, heard: r.theirs || "", waiting: r.theirs > r.mine && r.theirs >= recent }]));
}
// Totted up once, only for the people in what was just read, so opening Contacts stays cheap.
const tally = (env, emails) => q(env, `INSERT OR REPLACE INTO measures (email, talks, theirs, mine)
  SELECT email, sum(mine <> '' AND theirs <> ''), max(theirs), max(mine) FROM threads WHERE email IN (SELECT value FROM json_each(?)) GROUP BY email`, JSON.stringify(emails)).run();

async function health(env) {
  const rows = (await q(env, `SELECT email, kind, at, n FROM traces UNION ALL
    SELECT lower(s.email), e.type, e.at, 1 FROM events e JOIN sends s ON s.id = e.id WHERE e.type IN ('open', 'click')`).all()).results;
  const people = (await q(env, "SELECT key, email, type FROM contacts").all()).results;
  const found = judge(rows, people.map((p) => p.email));
  return { found, people };
}
// Nobody has to sort anything: dead addresses go to Bouncy, and an unconfirmed one that answers joins the clients.
async function sortOut(env) {
  const { found, people } = await health(env);
  const bouncy = JSON.stringify(people.filter((p) => found.get(p.email).state === "Bouncy").map((p) => p.key));
  const alive = JSON.stringify(people.filter((p) => found.get(p.email).state === "Confirmed").map((p) => p.key));
  const these = "key IN (SELECT value FROM json_each(?))", since = new Date(Date.now() - 1095 * 864e5).toISOString().slice(0, 10);
  const active = `SELECT m.key FROM members m JOIN contacts c ON c.key = m.key WHERE m.list = 'Clients' AND lower(c.email) IN (SELECT email FROM traces WHERE kind = 'reply' AND at >= ?)`;
  await env.DB.batch([
    q(env, `DELETE FROM members WHERE list IN ('Clients', 'Unconfirmed') AND ${these}`, bouncy),
    q(env, "INSERT OR IGNORE INTO members (list, key) SELECT 'Bouncy', value FROM json_each(?)", bouncy),
    q(env, "INSERT OR IGNORE INTO members (list, key) SELECT 'Clients', key FROM contacts WHERE type = 'Client' AND key IN (SELECT key FROM members WHERE list = 'Bouncy') AND key NOT IN (SELECT value FROM json_each(?))", bouncy),
    q(env, "DELETE FROM members WHERE list = 'Bouncy' AND key NOT IN (SELECT value FROM json_each(?))", bouncy),
    q(env, `UPDATE contacts SET type = 'Client' WHERE type = '' AND ${these} AND key IN (SELECT key FROM members WHERE list = 'Unconfirmed')`, alive),
    q(env, `INSERT OR IGNORE INTO members (list, key) SELECT 'Clients', key FROM members WHERE list = 'Unconfirmed' AND ${these}`, alive),
    q(env, `DELETE FROM members WHERE list = 'Unconfirmed' AND ${these}`, alive),
    // Two lists that keep themselves: clients who have written in the last three years, and every other client. Only changes are written.
    q(env, `DELETE FROM members WHERE list = 'Active clients' AND key NOT IN (${active})`, since),
    q(env, `INSERT OR IGNORE INTO members (list, key) SELECT 'Active clients', key FROM (${active})`, since),
    q(env, `DELETE FROM members WHERE list = 'Marketing' AND key NOT IN (SELECT key FROM members WHERE list = 'Clients' AND key NOT IN (SELECT key FROM members WHERE list = 'Active clients'))`),
    q(env, "INSERT OR IGNORE INTO members (list, key) SELECT 'Marketing', key FROM members WHERE list = 'Clients' AND key NOT IN (SELECT key FROM members WHERE list = 'Active clients')"),
  ]);
}
const addTraces = (env, rows) => q(env, `INSERT INTO traces (email, kind, at, n) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]')
  FROM json_each(?) WHERE true ON CONFLICT (email, kind) DO UPDATE SET at = max(at, excluded.at), n = n + excluded.n`, JSON.stringify(rows)).run();

// Read once, then only what is new: the cursor says where we got to, here and in the record itself.
async function scanHistory(env, asked) {
  const sealed = await get(env, "password"), last = JSON.parse((await get(env, "history")) || "null");
  const fresh = !asked && last && !last.more && Date.now() - Date.parse(last.at) < 6e5 && (await get(env, "history_cursor"))?.includes("threads");
  if (env.openImap && sealed && !fresh) {
    try {
      const password = await open(env, sealed);
      let cursor = JSON.parse((await get(env, "history_cursor")) || "null"), head = await get(env, "history_head");
      if (!cursor) { // a fresh database: take the record back out of the mailbox rather than reading everything again
        const texts = [];
        for (const data of await readSegments(await env.openImap(), env.SENDER, password)) texts.push(await open(env, data));
        for (const e of (await verify(texts)).good.filter((x) => x.kind === "trace")) { // only what checks out
          await addTraces(env, e.body.traces);
          [cursor, head] = [e.body.cursor, e.id];
        }
        if (head) { await set(env, "history_cursor", JSON.stringify(cursor)); await set(env, "history_head", head); }
      }
      const r = await readHistory(await env.openImap(), env.SENDER, password, cursor || {});
      const sums = new Map();
      for (const [email, kind, at] of r.traces) {
        const t = sums.get(email + " " + kind) || [email, kind, at, 0];
        if (at > t[2]) t[2] = at;
        t[3]++;
        sums.set(email + " " + kind, t);
      }
      if (sums.size) {
        // The first segment carries everything already known; later ones only what is new.
        const earlier = head ? [] : (await q(env, "SELECT email, kind, at, n FROM traces").all()).results.map((t) => [t.email, t.kind, t.at, t.n]);
        const made = await segment(head, { cursor: r.cursor, traces: [...earlier, ...sums.values()] });
        await saveSegment(await env.openImap(), env.SENDER, password, await seal(env, made.text));
        await set(env, "history_head", made.head);
        await addTraces(env, [...sums.values()]);
      }
      // Keeping the latest date on each side means reading a message twice changes nothing.
      if (r.threads.length) await q(env, `INSERT INTO threads (email, thread, mine, theirs) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), max(json_extract(value, '$[2]')), max(json_extract(value, '$[3]'))
        FROM json_each(?) WHERE true GROUP BY 1, 2 ON CONFLICT (email, thread) DO UPDATE SET mine = max(mine, excluded.mine), theirs = max(theirs, excluded.theirs)`, JSON.stringify(r.threads)).run();
      if (r.threads.length) await tally(env, [...new Set(r.threads.map((t) => t[0]))]);
      await set(env, "history_cursor", JSON.stringify(r.cursor));
      await set(env, "history", JSON.stringify({ at: now(), more: r.more }));
      await unset(env, "history_error");
      await sortOut(env);
    } catch (e) { await set(env, "history_error", e.message); }
  }
}

/** Sends the next batch. Runs every 10 minutes and once when a campaign starts. */
export async function tick(env) {
  const campaign = await q(env, "SELECT * FROM campaigns WHERE status = 'sending' LIMIT 1").first();
  if (campaign) await sendBatch(env, campaign);
  await syncSheet(env).catch(() => {}); // the Refresh button reports what went wrong
  await copyToSheet(env);
}

async function sendBatch(env, campaign) {
  const sealed = await get(env, "password");
  if (!sealed) return set(env, "error", "Sign in again to resume sending.");
  await q(env, "UPDATE sends SET status = 'skipped' WHERE campaign = ? AND status = 'queued' AND email IN (SELECT email FROM blocked)", campaign.id).run();
  await checkGmail(env);
  const room = Math.min(BATCH, (await allowance(env)).left);
  if (room <= 0) return;
  // Claimed in one statement, so two runs can never take the same person.
  const { results } = await q(env,
    "UPDATE sends SET status = 'sending' WHERE id IN (SELECT id FROM sends WHERE campaign = ? AND status = 'queued' LIMIT ?) RETURNING id, email",
    campaign.id, room).all();
  const done = [];
  let i = 0, session;
  try {
    if (results.length) session = await smtpSession(await env.openSocket(), env.SENDER, await open(env, sealed));
    const address = await get(env, "address"), base = await get(env, "base"), shown = await nameFor(env, campaign.id);
    const bcc = (await q(env, "SELECT COUNT(*) AS n FROM sends WHERE campaign = ?", campaign.id).first()).n > 1; // bulk never names anyone
    for (; i < results.length; i++) {
      const { id, email } = results[i];
      try {
        await session.send(email, buildMessage({ from: env.SENDER, fromName: shown, to: email, bcc, subject: campaign.subject, ...render(campaign.body, address, base, id, env.FROM_NAME || env.SENDER) }));
        done.push(q(env, "UPDATE sends SET status = 'sent', sent_at = ? WHERE id = ?", now(), id));
      } catch (e) {
        // Over Google's limit is not this person's fault: stop, and keep everyone queued.
        if (!(e instanceof Rejected) || LIMIT_HIT.test(e.message)) {
          if (LIMIT_HIT.test(e.message)) { await set(env, "limit_hit", now()); done.push(q(env, "UPDATE sends SET status = 'queued' WHERE id = ?", id)); }
          throw e;
        }
        done.push(q(env, "UPDATE sends SET status = ? WHERE id = ?", "failed: " + e.message, id));
      }
    }
    await unset(env, "error");
  } catch (e) {
    await set(env, "error", "Sending paused: " + e.message);
    // Anyone not yet attempted goes back. The one in flight stays "sending": never a second copy.
    for (const r of results.slice(session ? i + 1 : 0)) done.push(q(env, "UPDATE sends SET status = 'queued' WHERE id = ?", r.id));
  } finally {
    await session?.quit();
    if (done.length) await env.DB.batch(done);
  }
  const left = await q(env, "SELECT COUNT(*) AS n FROM sends WHERE campaign = ? AND status = 'queued'", campaign.id).first();
  if (!left.n) await q(env, "UPDATE campaigns SET status = 'done' WHERE id = ? AND status = 'sending'", campaign.id).run();
}

const CAMPAIGNS = `SELECT c.id, c.subject, c.created, c.status, COUNT(s.id) AS total,
  SUM(s.status = 'sent') AS sent, SUM(s.status LIKE 'failed%') AS failed,
  SUM(EXISTS (SELECT 1 FROM events e WHERE e.id = s.id AND e.type = 'open')) AS opened,
  SUM(EXISTS (SELECT 1 FROM events e WHERE e.id = s.id AND e.type = 'click')) AS clicked
  FROM campaigns c JOIN sends s ON s.campaign = c.id GROUP BY c.id ORDER BY c.created DESC`;
const PEOPLE = `SELECT c.subject, s.email, s.status, s.sent_at,
  (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'open') AS opens,
  (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'click') AS clicks,
  c.id AS campaign FROM sends s JOIN campaigns c ON c.id = s.campaign`;

/** The Google Sheet is the lasting record; see sheet.gs. */
export async function copyToSheet(env) {
  if (!env.SHEET_URL) return;
  const after = Number((await get(env, "copied")) || 0);
  const events = (await q(env, `SELECT e.rowid AS seq, e.at, c.subject, s.email, e.type, e.url FROM events e
    JOIN sends s ON s.id = e.id JOIN campaigns c ON c.id = s.campaign WHERE e.rowid > ? ORDER BY e.rowid LIMIT 2000`, after).all()).results;
  const campaigns = (await q(env, CAMPAIGNS).all()).results;
  const people = (await q(env, PEOPLE).all()).results;
  const res = await fetch(env.SHEET_URL, { method: "POST", body: JSON.stringify({ key: env.SHEET_KEY, campaigns, people, events }) });
  if (!(await res.text()).includes('"ok":true')) return set(env, "error", "Could not copy to the Google Sheet.");
  if (events.length) await set(env, "copied", String(events.at(-1).seq));
}

/** One person, however the address was typed. Gmail ignores dots and anything after "+". */
export function emailKey(email) {
  const [name, domain] = email.trim().toLowerCase().split("@");
  return domain === "gmail.com" || domain === "googlemail.com" ? name.split("+")[0].replace(/\./g, "") + "@gmail.com" : name + "@" + domain;
}

/** Rows of a CSV file, or of cells pasted from a spreadsheet. */
function table(text) {
  const sep = text.split("\n")[0].includes("\t") ? "\t" : ",";
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], row = rows.at(-1);
    if (quoted) {
      if (ch !== '"') row[row.length - 1] += ch;
      else if (text[i + 1] === '"') row[row.length - 1] += text[++i];
      else quoted = false;
    } else if (ch === '"' && !row.at(-1)) quoted = true;
    else if (ch === sep) row.push("");
    else if (ch === "\n") rows.push([""]);
    else if (ch !== "\r") row[row.length - 1] += ch;
  }
  return rows;
}

/** People from our sheet, a Google Contacts export, or a plain pasted list; one entry each. */
export function parseContacts(text, exclude) {
  const rows = table(String(text).replace(/^\ufeff/, ""));
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const emails = head.flatMap((h, i) => (/^(e-?mail( address)?|e-mail \d - value)$/.test(h) ? [i] : []));
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const full = col("name"), first = col("first name", "given name"), last = col("last name", "family name"), type = col("type");
  const skip = exclude && new RegExp(exclude, "i");
  const people = new Map();
  for (const r of emails.length ? rows.slice(1) : rows) {
    const cell = (i) => (i < 0 ? "" : (r[i] || "").trim());
    const line = r.join(" ");
    const found = (emails.length ? emails.map(cell).join(" ") : line).match(/[^\s@,;<>:"]+@[^\s@,;<>:"]+\.[^\s@,;<>:"]+/g) || [];
    const name = emails.length ? cell(full) || [cell(first), cell(last)].join(" ").trim()
      : found.length === 1 ? line.replace(found[0], "").replace(/[<>",;]/g, " ").replace(/\s+/g, " ").trim() : "";
    for (const email of found.map((e) => e.toLowerCase())) {
      if (skip && skip.test(email + " " + name)) continue;
      const key = emailKey(email), had = people.get(key);
      people.set(key, { key, email: had?.email || email, name: had?.name || name, type: had?.type || (emails.length ? cell(type) : "") });
    }
  }
  return [...people.values()];
}

async function addContacts(env, text) {
  const people = parseContacts(text, env.EXCLUDE);
  const count = async () => (await q(env, "SELECT COUNT(*) AS n FROM contacts").first()).n;
  const before = await count();
  // One statement for everyone, as with sends.
  if (people.length) await q(env, `INSERT INTO contacts (key, email, name, type)
    SELECT json_extract(value, '$.key'), json_extract(value, '$.email'), json_extract(value, '$.name'), json_extract(value, '$.type') FROM json_each(?) WHERE true
    ON CONFLICT(key) DO UPDATE SET name = CASE WHEN excluded.name != '' THEN excluded.name ELSE contacts.name END,
      type = CASE WHEN excluded.type != '' THEN excluded.type ELSE contacts.type END`, JSON.stringify(people)).run();
  return { found: people.length, added: (await count()) - before };
}

// The link made by the script in the sheet; nothing else is fetched.
const SHEET_LINK = /^https:\/\/script\.google\.com\/(a\/)?macros\/[^\s]+\/exec\?key=\w+$/;

async function syncSheet(env) {
  const link = await get(env, "contacts_link");
  if (!link) return null;
  const text = await (await fetch(link)).text();
  if (!/^\ufeff?"?email"?,/i.test(text)) throw new Error("The sheet did not answer with contacts. Check the link and its access setting.");
  const out = await addContacts(env, text);
  await set(env, "contacts_synced", now());
  return out;
}

// Nothing goes to a list until someone has read the draft in their inbox and said so.
const discard = (env) => env.DB.batch([
  q(env, "DELETE FROM sends WHERE campaign IN (SELECT id FROM campaigns WHERE status = 'review')"),
  q(env, "DELETE FROM reviews"),
  q(env, "DELETE FROM campaigns WHERE status = 'review'"),
]);

async function release(env, id, later) {
  if (await q(env, "SELECT 1 FROM campaigns WHERE status = 'sending'").first()) return "A campaign is still sending. Try again when it finishes.";
  const out = await q(env, "UPDATE campaigns SET status = 'sending' WHERE id = ? AND status = 'review' RETURNING id", id).first();
  if (!out) return "That draft is no longer waiting.";
  await q(env, "DELETE FROM reviews WHERE campaign = ?", id).run();
  later(tick(env));
  return "";
}

const small = (inner) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>hmail</title><body style="font:16px system-ui;max-width:420px;margin:15vh auto;padding:0 20px">${inner}`,
  { headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });

/** The unsubscribe link. Mail apps post to it for one-click; a person opening it is asked first. */
async function unsubscribePage(req, env, id) {
  const row = await q(env, "SELECT email FROM sends WHERE id = ?", id || "").first();
  if (!row) return small("<p>That link is not valid. Reply to the email with the word unsubscribe.</p>");
  if (req.method !== "POST") return small(`<h2>Unsubscribe</h2><p>Stop emails to ${esc(row.email)}?</p><form method="post"><button style="font:inherit;padding:10px 18px">Unsubscribe</button></form>`);
  await q(env, "INSERT OR IGNORE INTO blocked (email) VALUES (?)", row.email).run();
  return small("<p>You are unsubscribed.</p>");
}

/** The link in the draft. Opening it only asks: mail scanners open links, so sending takes a press of the button. */
async function approvePage(req, env, id, link, later) {
  const row = await q(env, "SELECT c.subject, (SELECT COUNT(*) FROM sends s WHERE s.campaign = c.id) AS n FROM reviews r JOIN campaigns c ON c.id = r.campaign WHERE r.campaign = ? AND r.link = ?", id || "", link || "").first();
  if (!row) return small("<p>That draft is no longer waiting. Nothing was sent by opening this page.</p>");
  if (req.method !== "POST") return small(`<h2>${esc(row.subject)}</h2><p>Send to ${row.n} people?</p><form method="post"><button style="font:inherit;padding:10px 18px">I reviewed it. Send.</button></form>`);
  const problem = await release(env, id, later);
  return small(`<p>${problem || "Sending has started."}</p>`);
}

// Google Contacts, read over CardDAV with the same app password. Only what changed since last time is fetched.
const xml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&#(x?)([0-9a-f]+);/gi, (m, x, n) => String.fromCharCode(parseInt(n, x ? 16 : 10))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const tags = (text, name) => [...text.matchAll(new RegExp("<(?:[\\w-]+:)?" + name + "\\b[^>]*?(?<!/)>([\\s\\S]*?)</(?:[\\w-]+:)?" + name + ">", "gi"))].map((m) => m[1]);

export function peopleInCards(cards) {
  const cell = (v) => '"' + v.replace(/"/g, '""') + '"';
  const rows = [];
  for (const card of cards) {
    const lines = card.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
    const value = (line) => line.slice(line.indexOf(":") + 1).replace(/\\([,;\\])/g, "$1").trim();
    const name = lines.find((l) => /^FN[;:]/i.test(l));
    for (const l of lines) if (/^([\w-]+\.)?EMAIL[;:]/i.test(l)) rows.push(cell(value(l)) + "," + cell(name ? value(name) : ""));
  }
  return rows;
}

async function readGoogle(env) {
  const sealed = await get(env, "password");
  if (!sealed) throw new Error("Sign in again to check Google Contacts.");
  const book = `https://www.googleapis.com/carddav/v1/principals/${encodeURIComponent(env.SENDER)}/lists/default/`;
  const authorization = "Basic " + b64(new TextEncoder().encode(env.SENDER + ":" + (await open(env, sealed))));
  const report = async (body, depth = "1") => {
    const r = await (env.fetch || fetch)(book, { method: "REPORT", headers: { authorization, "content-type": "application/xml; charset=utf-8", depth, "user-agent": "hmail" }, body });
    return { status: r.status, text: await r.text() };
  };
  const changes = (since) => report(`<?xml version="1.0"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>${esc(since)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`, "0");
  const since = (await get(env, "contacts_token")) || "";
  let res = await changes(since);
  if (since && res.status >= 400 && res.status !== 401) res = await changes(""); // an old marker: read everything again
  if (res.status === 400) {
    const all = await (env.fetch || fetch)(book, { method: "PROPFIND", headers: { authorization, "content-type": "application/xml; charset=utf-8", depth: "1", "user-agent": "hmail" }, body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>` });
    res = { status: all.status, text: await all.text() };
  }
  const said = () => res.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  if (res.status !== 207) throw new Error(res.status === 401 ? "Google did not accept the app password for contacts." : "Google Contacts answered " + res.status + ". " + said());
  const changed = tags(res.text, "response").filter((r) => /getetag/i.test(r) && !/ 404 /.test(r)).map((r) => tags(r, "href")[0]).filter((h) => h && !h.endsWith("/"));
  const cards = [];
  for (let i = 0; i < changed.length; i += 200) {
    const got = await report(`<?xml version="1.0"?><c:addressbook-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><c:address-data/></d:prop>${changed.slice(i, i + 200).map((h) => `<d:href>${h}</d:href>`).join("")}</c:addressbook-multiget>`);
    if (got.status !== 207) throw new Error("Google Contacts answered " + got.status + ".");
    cards.push(...tags(got.text, "address-data").map(xml));
  }
  return { cards, token: xml(tags(res.text, "sync-token").at(-1) || "") };
}

async function syncGoogle(env) {
  const { cards, token: next } = await readGoogle(env);
  const known = new Set((await q(env, "SELECT key FROM contacts").all()).results.map((r) => r.key));
  const csv = ["Email,Name", ...peopleInCards(cards)].join("\n");
  const fresh = parseContacts(csv, env.EXCLUDE).filter((p) => !known.has(p.key));
  const out = await addContacts(env, csv);
  // New people join the lists by the same rules as the first load. People already here are left as they are.
  if (fresh.length) {
    const keys = JSON.stringify(fresh.map((p) => p.key));
    const mine = "key IN (SELECT value FROM json_each(?))";
    await env.DB.batch([
      q(env, `UPDATE contacts SET type = 'Client' WHERE type = '' AND (email LIKE '%.gov' OR email LIKE '%.us') AND ${mine}`, keys), // government addresses are clients
      q(env, `INSERT OR IGNORE INTO members (list, key) SELECT 'All', key FROM contacts WHERE ${mine}`, keys),
      q(env, `INSERT OR IGNORE INTO members (list, key) SELECT 'Clients', key FROM contacts WHERE type = 'Client' AND ${mine}`, keys),
    ]);
  }
  if (next) await set(env, "contacts_token", next);
  await set(env, "google_checked", now());
  await unset(env, "google_error");
  return out;
}

async function signedIn(env, req) {
  const t = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]+)$/)?.[1];
  return !!t && (await get(env, "session")) === (await hash(t));
}

async function login(env, req) {
  const { email, password } = await req.json();
  const since = Date.now() - 9e5;
  const tries = JSON.parse((await get(env, "tries")) || "[]").filter((t) => t > since);
  if (tries.length >= 5) return json({ error: "Too many tries. Wait 15 minutes." }, 429);
  const fail = async (error) => { await set(env, "tries", JSON.stringify([...tries, Date.now()])); return json({ error }, 401); };
  const clean = String(password).replace(/\s/g, ""); // Google shows app passwords with spaces
  if (String(email).trim().toLowerCase() !== env.SENDER) return fail("That address is not allowed to use this mailer.");
  try {
    await (await smtpSession(await env.openSocket(), env.SENDER, clean)).quit();
  } catch (e) {
    return fail("Google did not accept that app password.");
  }
  const t = token();
  await set(env, "password", await seal(env, clean));
  await set(env, "session", await hash(t));
  await unset(env, "tries");
  await unset(env, "error");
  return json({ ok: true, token: t });
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST" };

export async function handle(req, env, later) {
  if (!new URL(req.url).pathname.startsWith("/api/")) return route(req, env, later);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const res = await route(req, env, later);
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

async function route(req, env, later) {
  const url = new URL(req.url);
  const [, a, b, c] = url.pathname.split("/");

  if (a === "o" || a === "c") { // public tracking
    const id = (b || "").replace(/\.gif$/, "");
    const row = await q(env, "SELECT c.body FROM sends s JOIN campaigns c ON c.id = s.campaign WHERE s.id = ?", id).first();
    const log = (type, link) => q(env, "INSERT INTO events (id, type, url, at) VALUES (?, ?, ?, ?)", id, type, link, now()).run();
    if (a === "o") {
      if (row) await log("open", "");
      return new Response(GIF, { headers: { "content-type": "image/gif", "cache-control": "no-store" } });
    }
    const link = row && linksIn(row.body)[Number(c)]; // only links written in that email
    if (!link) return new Response("Not found", { status: 404 });
    await log("click", link);
    return Response.redirect(link, 302);
  }

  if (a === "approve") return approvePage(req, env, b, c, later);
  if (a === "u") return unsubscribePage(req, env, b);

  if (url.pathname === "/") {
    return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
  }
  if (a !== "api") return new Response("Not found", { status: 404 });
  if (req.method === "POST" && !req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Bad request" }, 400);
  if (b === "login") return login(env, req);
  if (!(await signedIn(env, req))) return json({ error: "signed out", sender: env.SENDER }, 401);

  if (b === "state") {
    return json({
      sender: env.SENDER, fromName: env.FROM_NAME || env.SENDER, ...(await allowance(env)),
      address: await get(env, "address"), error: await get(env, "error"),
      sheet: env.SHEET_PAGE || null, highlevel: (await get(env, "highlevel")) ? (await get(env, "highlevel_at")) || "connected" : null,
      brand: JSON.parse((await get(env, "brand")) || "null"), template: JSON.parse((await get(env, "template")) || "null"),
      campaigns: (await q(env, CAMPAIGNS).all()).results.filter((c) => c.status !== "review"),
      review: await q(env, "SELECT c.id, c.subject, (SELECT COUNT(*) FROM sends s WHERE s.campaign = c.id) AS total FROM campaigns c WHERE c.status = 'review'").first(),
      blocked: (await q(env, "SELECT email FROM blocked ORDER BY email").all()).results.map((r) => r.email),
    });
  }
  if (b === "contacts") {
    const { found } = await health(env), measured = await measures(env);
    return json({
      history: JSON.parse((await get(env, "history")) || "null"), historyError: await get(env, "history_error"),
      contacts: (await q(env, `SELECT c.email, c.name, c.type, c.email IN (SELECT email FROM blocked) AS blocked,
        (SELECT group_concat(list, char(10)) FROM members m WHERE m.key = c.key) AS lists FROM contacts c ORDER BY c.email`).all()).results.map((c) => ({ ...c, ...(measured.get(c.email.toLowerCase()) || { talks: 0, heard: "", waiting: false }), health: found.get(c.email)?.state, why: found.get(c.email)?.why })),
      linked: !!(await get(env, "contacts_link")), synced: await get(env, "contacts_synced"),
      google: await get(env, "google_checked"), googleError: await get(env, "google_error"),
    });
  }
  if (b === "campaign") {
    const id = url.searchParams.get("id") || "";
    const found = await q(env, "SELECT id, subject, body, created, status FROM campaigns WHERE id = ?", id).first();
    if (!found) return json({ error: "That message is gone." }, 404);
    const people = (await q(env, `SELECT s.email, s.status, s.sent_at, (SELECT name FROM contacts t WHERE t.email = s.email LIMIT 1) AS name,
      (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'open') AS opens,
      (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'click') AS clicks,
      s.email IN (SELECT email FROM blocked) AS blocked FROM sends s WHERE s.campaign = ? ORDER BY s.email`, id).all()).results;
    const { body, ...head } = found;
    return json({ ...head, from: env.SENDER, fromName: await nameFor(env, id), bcc: people.length > 1, people, html: render(body, (await get(env, "address")) || "", url.origin, null, env.FROM_NAME || env.SENDER).html });
  }
  if (b === "person" || b === "mail") {
    const sealed = await get(env, "password");
    if (!env.openImap || !sealed) return json({ error: "Sign in with your app password to read mail." }, 400);
    try {
      const password = await open(env, sealed);
      if (b === "mail") return json(await oneMessage(await env.openImap(), env.SENDER, password, Number(url.searchParams.get("uid"))));
      const email = (url.searchParams.get("email") || "").toLowerCase(), before = Number(url.searchParams.get("before")) || 0;
      const { found } = await health(env);
      const contact = await q(env, `SELECT c.email, c.name, c.type, (SELECT group_concat(list, char(10)) FROM members m WHERE m.key = c.key) AS lists FROM contacts c WHERE lower(c.email) = ?`, email).first();
      const sends = (await q(env, `SELECT p.id AS campaign, p.subject, s.status, coalesce(s.sent_at, p.created) AS at,
        (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'open') AS opens, (SELECT COUNT(*) FROM events e WHERE e.id = s.id AND e.type = 'click') AS clicks
        FROM sends s JOIN campaigns p ON p.id = s.campaign WHERE lower(s.email) = ? ORDER BY at DESC`, email).all()).results;
      return json({ email, contact, ...(await measures(env, email)).get(email), ...found.get(contact?.email), sends, ...(await mailWith(await env.openImap(), env.SENDER, password, email, before)) });
    } catch (e) { return json({ error: e.message }, 502); }
  }
  if (b === "record") {
    const sealed = await get(env, "password");
    if (!env.openImap || !sealed) return json({ error: "Sign in with your app password to read mail." }, 400);
    try {
      const password = await open(env, sealed), texts = [];
      for (const data of await readSegments(await env.openImap(), env.SENDER, password)) texts.push(await open(env, data).catch(() => "unreadable"));
      const { broken, good } = await verify(texts, await get(env, "history_head"));
      return json({ ok: !broken.length, broken, segments: texts.length, entries: good.length, bytes: texts.join("").length, largest: await appendLimit(await env.openImap(), env.SENDER, password) });
    } catch (e) { return json({ error: e.message }, 502); }
  }
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  const body = await req.json();

  if (b === "highlevel") {
    if (body.disconnect) { for (const k of ["highlevel", "highlevel_after", "highlevel_at"]) await unset(env, k); return json({ ok: true }); }
    let saved = JSON.parse((await get(env, "highlevel")) || "null");
    const fresh = body.token ? { token: String(body.token).trim(), location: String(body.location || "").trim() } : null;
    try {
      if (fresh) {
        if (!fresh.location) return json({ error: "Add the location ID too." }, 400);
        await contactsPage(fresh.token, fresh.location); // kept only if HighLevel accepts it
        saved = { token: await seal(env, fresh.token), location: fresh.location };
        await set(env, "highlevel", JSON.stringify(saved));
        await unset(env, "highlevel_after");
      }
      if (!saved) return json({ error: "HighLevel is not connected." }, 400);
      // A hundred at a time, so no request is heavy. The next one carries on.
      const { people, next } = await contactsPage(await open(env, saved.token), saved.location, JSON.parse((await get(env, "highlevel_after")) || "null"));
      const cell = (v) => '"' + String(v).replace(/"/g, '""').replace(/[\r\n]+/g, " ") + '"';
      const out = people.length ? await addContacts(env, ["Email,Name", ...people.map((p) => cell(p.email) + "," + cell(p.name))].join("\n")) : { found: 0, added: 0 };
      const mails = JSON.stringify(people.map((p) => p.email.toLowerCase())), stop = JSON.stringify(people.filter((p) => p.stop).map((p) => p.email.toLowerCase()));
      await env.DB.batch([
        q(env, "INSERT OR IGNORE INTO members (list, key) SELECT 'HighLevel', key FROM contacts WHERE lower(email) IN (SELECT value FROM json_each(?))", mails),
        q(env, "INSERT OR IGNORE INTO blocked (email) SELECT value FROM json_each(?)", stop), // they asked HighLevel not to be emailed
      ]);
      if (next) await set(env, "highlevel_after", JSON.stringify(next)); else await unset(env, "highlevel_after");
      await set(env, "highlevel_at", now());
      return json({ ok: true, more: !!next, ...out });
    } catch (e) { return json({ error: e.message }, 502); }
  }

  if (b === "allowance") { await checkGmail(env); return json(await allowance(env)); }
  if (b === "history") { await scanHistory(env, body.now); return json({ ok: !(await get(env, "history_error")), error: await get(env, "history_error"), ...JSON.parse((await get(env, "history")) || "{}") }); }
  if (b === "google") {
    try { return json({ ok: true, ...(await syncGoogle(env)) }); }
    catch (e) { await set(env, "google_error", e.message); return json({ error: e.message }, 502); }
  }
  if (b === "import") return json({ ok: true, ...(await addContacts(env, body.text || "")) });
  if (b === "link" || b === "sync") {
    if (b === "link") {
      const link = String(body.url || "").trim();
      if (!link) { await unset(env, "contacts_link"); return json({ ok: true }); }
      if (!SHEET_LINK.test(link)) return json({ error: "Paste the web app link, ending in /exec?key=..." }, 400);
      await set(env, "contacts_link", link);
    }
    try { return json({ ok: true, ...(await syncSheet(env)) }); }
    catch (e) { return json({ error: e.message }, 502); }
  }
  if (b === "list") {
    const name = String(body.name || "").trim();
    if (!name || /[\r\n]/.test(name)) return json({ error: "Name the list." }, 400);
    const keys = JSON.stringify((body.emails || []).map((e) => emailKey(String(e))));
    await (body.remove
      ? q(env, "DELETE FROM members WHERE list = ? AND key IN (SELECT value FROM json_each(?))", name, keys)
      : q(env, "INSERT OR IGNORE INTO members (list, key) SELECT ?, value FROM json_each(?) WHERE value IN (SELECT key FROM contacts)", name, keys)).run();
    return json({ ok: true });
  }

  if (b === "logout") {
    await unset(env, "session");
    if (!(await q(env, "SELECT 1 FROM campaigns WHERE status = 'sending'").first())) await unset(env, "password");
    return json({ ok: true });
  }
  if (b === "block") {
    const emails = String(body.emails).toLowerCase().split(/[\s,;]+/).filter((e) => EMAIL.test(e));
    if (emails.length) await env.DB.batch(emails.map((e) => q(env, "INSERT OR IGNORE INTO blocked (email) VALUES (?)", e)));
    return json({ ok: true, added: emails.length });
  }
  if (b === "brand" || b === "template") {
    const value = JSON.stringify(body[b] || null);
    if (value.length > 200000) return json({ error: "That is too large. Use web addresses for pictures." }, 413);
    await set(env, b, value);
    return json({ ok: true });
  }
  if (b === "discard") {
    await discard(env);
    return json({ ok: true });
  }
  if (b === "approve") {
    const row = await q(env, "SELECT code, tries FROM reviews WHERE campaign = ?", String(body.id || "")).first();
    if (!row) return json({ error: "That draft is no longer waiting." }, 404);
    if (String(body.code || "").trim() !== row.code) {
      if (row.tries >= 4) { await discard(env); return json({ error: "Too many wrong codes. The draft was discarded." }, 429); }
      await q(env, "UPDATE reviews SET tries = tries + 1 WHERE campaign = ?", String(body.id)).run();
      return json({ error: "That is not the code in the draft." }, 400);
    }
    const problem = await release(env, String(body.id), later);
    return problem ? json({ error: problem }, 409) : json({ ok: true });
  }
  if (b === "stop") {
    await q(env, "UPDATE campaigns SET status = 'stopped' WHERE status = 'sending'").run();
    return json({ ok: true });
  }
  if (b === "test" || b === "send") {
    const subject = String(body.subject || "").trim(), text = String(body.body || "").trim(), address = String(body.address || "").trim();
    if (!subject || !text || /[\r\n]/.test(subject)) return json({ error: "Write a subject and a message." }, 400);
    if (!address) return json({ error: "Add your mailing address. Bulk email must show one." }, 400);
    await set(env, "address", address);
    const shown = String(body.fromName || "").trim().slice(0, 80) || env.FROM_NAME || env.SENDER;
    if (/[\r\n<>]/.test(shown)) return json({ error: "The From name cannot contain < or > or line breaks." }, 400);
    await set(env, "base", linkBase(env, url));
    if (b === "test") {
      try {
        const session = await smtpSession(await env.openSocket(), env.SENDER, await open(env, await get(env, "password")));
        await session.send(env.SENDER, buildMessage({ from: env.SENDER, fromName: env.FROM_NAME || env.SENDER, to: env.SENDER, subject: "[Test] " + subject, ...render(text, address, linkBase(env, url), "test", env.FROM_NAME || env.SENDER) }));
        await session.quit();
      } catch (e) {
        return json({ error: "Test failed: " + e.message }, 502);
      }
      return json({ ok: true });
    }
    if (await q(env, "SELECT 1 FROM campaigns WHERE status = 'sending'").first()) return json({ error: "A campaign is still sending." }, 409);
    const blocked = new Set((await q(env, "SELECT email FROM blocked").all()).results.map((r) => r.email));
    const chosen = [...new Set(String(body.to || "").toLowerCase().split(/[\s,;<>]+/).filter((e) => EMAIL.test(e) && !blocked.has(e)))];
    const dead = new Set([...(await health(env)).found].filter(([, h]) => h.state === "Bouncy").map(([e]) => e.toLowerCase()));
    const to = chosen.filter((e) => !dead.has(e));
    if (!to.length) return json({ error: chosen.length ? "Everyone chosen bounced before." : "No usable addresses in the list." }, 400);
    await discard(env); // one draft waits at a time
    const id = token(), link = token(), code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
    await set(env, "from:" + id, shown);
    await env.DB.batch([
      q(env, "INSERT INTO campaigns (id, subject, body, created, status) VALUES (?, ?, ?, ?, 'review')", id, subject, text, now()),
      // One statement for everyone: Cloudflare limits how many a request may run.
      q(env, "INSERT INTO sends (id, campaign, email, status) SELECT lower(hex(randomblob(16))), ?, value, 'queued' FROM json_each(?)", id, JSON.stringify(to)),
      q(env, "INSERT INTO reviews (campaign, code, link, tries) VALUES (?, ?, ?, 0)", id, code, link),
    ]);
    const fromName = env.FROM_NAME || env.SENDER, approve = `${linkBase(env, url)}/approve/${id}/${link}`;
    const draft = render(text, address, linkBase(env, url), null, fromName);
    const note = `NOT SENT YET. This goes to ${to.length} people after you confirm it.\nYour code: ${code}\nType it in hmail, or open: ${approve}`;
    const banner = `<div style="background:#fff4e5;border:1px solid #f3c27a;padding:12px;font:15px system-ui">NOT SENT YET. This goes to ${to.length} people after you confirm it.<br>Your code: <b>${code}</b><br>Type it in hmail, or <a href="${approve}">open the confirm page</a>.</div>`;
    try {
      const session = await smtpSession(await env.openSocket(), env.SENDER, await open(env, await get(env, "password")));
      await session.send(env.SENDER, buildMessage({ from: env.SENDER, fromName: shown, to: env.SENDER, subject: "[Review] " + subject, text: note + "\n\n" + draft.text, html: banner + draft.html }));
      await session.quit();
    } catch (e) {
      await discard(env);
      return json({ error: "Could not send you the draft: " + e.message }, 502);
    }
    return json({ ok: true, count: to.length });
  }
  return json({ error: "Not found" }, 404);
}

import { smtpSession, buildMessage, Rejected } from "./smtp.mjs";
import { PAGE } from "./page.mjs";

export const BATCH = 50, DAILY_CAP = 1500; // Gmail allows a Workspace account 2,000 messages a day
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

export const linksIn = (body) => [...new Set(body.match(URLS) || [])];

/** Plain text as typed, turned into this person's copy with tracked links and pixel. */
export function render(body, address, base, sendId, fromName) {
  const links = linksIn(body);
  const footer = `${fromName}, ${address}\nTo stop these emails, reply "unsubscribe".`;
  let html = "", last = 0;
  for (const m of body.matchAll(URLS)) {
    html += esc(body.slice(last, m.index)) + `<a href="${base}/c/${sendId}/${links.indexOf(m[0])}">${esc(m[0])}</a>`;
    last = m.index + m[0].length;
  }
  html += esc(body.slice(last));
  return {
    text: body + "\n\n" + footer,
    html: `<div>${html.replace(/\n/g, "<br>")}</div><p style="font-size:12px;color:#777">${esc(footer).replace(/\n/g, "<br>")}</p><img src="${base}/o/${sendId}.gif" width="1" height="1" alt="">`,
  };
}

const sentToday = async (env) =>
  (await q(env, "SELECT COUNT(*) AS n FROM sends WHERE sent_at > ?", new Date(Date.now() - 864e5).toISOString()).first()).n;

/** Sends the next batch. Runs every 10 minutes and once when a campaign starts. */
export async function tick(env) {
  const campaign = await q(env, "SELECT * FROM campaigns WHERE status = 'sending' LIMIT 1").first();
  if (campaign) await sendBatch(env, campaign);
  await copyToSheet(env);
}

async function sendBatch(env, campaign) {
  const sealed = await get(env, "password");
  if (!sealed) return set(env, "error", "Sign in again to resume sending.");
  await q(env, "UPDATE sends SET status = 'skipped' WHERE campaign = ? AND status = 'queued' AND email IN (SELECT email FROM blocked)", campaign.id).run();
  const room = Math.min(BATCH, DAILY_CAP - (await sentToday(env)));
  if (room <= 0) return;
  // Claimed in one statement, so two runs can never take the same person.
  const { results } = await q(env,
    "UPDATE sends SET status = 'sending' WHERE id IN (SELECT id FROM sends WHERE campaign = ? AND status = 'queued' LIMIT ?) RETURNING id, email",
    campaign.id, room).all();
  const done = [];
  let i = 0, session;
  try {
    if (results.length) session = await smtpSession(await env.openSocket(), env.SENDER, await open(env, sealed));
    const address = await get(env, "address"), base = await get(env, "base");
    for (; i < results.length; i++) {
      const { id, email } = results[i];
      try {
        await session.send(email, buildMessage({ from: env.SENDER, fromName: env.FROM_NAME || env.SENDER, to: email, subject: campaign.subject, ...render(campaign.body, address, base, id, env.FROM_NAME || env.SENDER) }));
        done.push(q(env, "UPDATE sends SET status = 'sent', sent_at = ? WHERE id = ?", now(), id));
      } catch (e) {
        if (!(e instanceof Rejected)) throw e;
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

  if (url.pathname === "/") {
    return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
  }
  if (a !== "api") return new Response("Not found", { status: 404 });
  if (req.method === "POST" && !req.headers.get("content-type")?.startsWith("application/json")) return json({ error: "Bad request" }, 400);
  if (b === "login") return login(env, req);
  if (!(await signedIn(env, req))) return json({ error: "signed out", sender: env.SENDER }, 401);

  if (b === "state") {
    return json({
      sender: env.SENDER, cap: DAILY_CAP, today: await sentToday(env),
      address: await get(env, "address"), error: await get(env, "error"),
      sheet: env.SHEET_PAGE || null,
      campaigns: (await q(env, CAMPAIGNS).all()).results,
      blocked: (await q(env, "SELECT email FROM blocked ORDER BY email").all()).results.map((r) => r.email),
    });
  }
  if (req.method !== "POST") return json({ error: "Not found" }, 404);
  const body = await req.json();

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
  if (b === "stop") {
    await q(env, "UPDATE campaigns SET status = 'stopped' WHERE status = 'sending'").run();
    return json({ ok: true });
  }
  if (b === "test" || b === "send") {
    const subject = String(body.subject || "").trim(), text = String(body.body || "").trim(), address = String(body.address || "").trim();
    if (!subject || !text || /[\r\n]/.test(subject)) return json({ error: "Write a subject and a message." }, 400);
    if (!address) return json({ error: "Add your mailing address. Bulk email must show one." }, 400);
    await set(env, "address", address);
    await set(env, "base", url.origin);
    if (b === "test") {
      try {
        const session = await smtpSession(await env.openSocket(), env.SENDER, await open(env, await get(env, "password")));
        await session.send(env.SENDER, buildMessage({ from: env.SENDER, fromName: env.FROM_NAME || env.SENDER, to: env.SENDER, subject: "[Test] " + subject, ...render(text, address, url.origin, "test", env.FROM_NAME || env.SENDER) }));
        await session.quit();
      } catch (e) {
        return json({ error: "Test failed: " + e.message }, 502);
      }
      return json({ ok: true });
    }
    if (await q(env, "SELECT 1 FROM campaigns WHERE status = 'sending'").first()) return json({ error: "A campaign is still sending." }, 409);
    const blocked = new Set((await q(env, "SELECT email FROM blocked").all()).results.map((r) => r.email));
    const to = [...new Set(String(body.to || "").toLowerCase().split(/[\s,;<>]+/).filter((e) => EMAIL.test(e) && !blocked.has(e)))];
    if (!to.length) return json({ error: "No usable addresses in the list." }, 400);
    const id = token();
    await env.DB.batch([
      q(env, "INSERT INTO campaigns (id, subject, body, created, status) VALUES (?, ?, ?, ?, 'sending')", id, subject, text, now()),
      // One statement for everyone: Cloudflare limits how many a request may run.
      q(env, "INSERT INTO sends (id, campaign, email, status) SELECT lower(hex(randomblob(16))), ?, value, 'queued' FROM json_each(?)", id, JSON.stringify(to)),
    ]);
    later(tick(env));
    return json({ ok: true, count: to.length });
  }
  return json({ error: "Not found" }, 404);
}

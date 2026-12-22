// The website's directory of email (hashed) -> mailer address, so people can sign in with just their email.
// Only someone who proves they hold that email's Google app password can set an entry, so nobody can point
// another person's sign-in at their own server. The password is checked with Google and then forgotten.
import { smtpSession } from "../app/smtp.mjs";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST" };
const reply = (body, status = 200) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });

const key = async (email) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(email || "").trim().toLowerCase())))].map((b) => b.toString(16).padStart(2, "0")).join("");
const table = (db) => db.prepare("CREATE TABLE IF NOT EXISTS mailers (email TEXT PRIMARY KEY, url TEXT NOT NULL)").run();

export async function find(input, db) {
  await table(db);
  const row = await db.prepare("SELECT url FROM mailers WHERE email = ?").bind(await key(input.email)).first();
  return reply({ url: row?.url || null });
}

export async function register(input, db, check) {
  const email = String(input.email || "").trim().toLowerCase(), url = String(input.url || "");
  if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(url)) return reply({ error: "Not a mailer address." }, 400);
  try { await check(email, String(input.password || "").replace(/\s/g, "")); } catch { return reply({ error: "Google did not accept that app password." }, 401); }
  await table(db);
  await db.prepare("INSERT INTO mailers (email, url) VALUES (?, ?) ON CONFLICT(email) DO UPDATE SET url = excluded.url").bind(await key(email), url).run();
  return reply({ ok: true });
}

async function checkWithGoogle(email, password) {
  const { connect } = await import("cloudflare:sockets");
  await (await smtpSession(connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on" }), email, password)).quit();
}

export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (req.method !== "POST") return reply({ error: "Not found" }, 404);
    try {
      if (pathname === "/find") return await find(await req.json(), env.DIR);
      if (pathname === "/register") return await register(await req.json(), env.DIR, checkWithGoogle);
      return reply({ error: "Not found" }, 404);
    } catch (e) {
      return reply({ error: e.message }, 502);
    }
  },
};

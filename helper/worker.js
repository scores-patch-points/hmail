// Makes a temporary Cloudflare account and installs the mailer in it for whoever asks, after they
// accept Cloudflare's terms. The account key lives only inside one request.
// It also keeps a directory of email (hashed) -> mailer address, so people can sign in with just their email.
// Only someone who proves they hold that email's Google app password can set an entry, so nobody can point
// another person's sign-in at their own server. The password is checked with Google and then forgotten.
//   https://developers.cloudflare.com/workers/platform/claim-deployments/
import FILES from "./bundle.mjs";
import { smtpSession } from "../app/smtp.mjs";

const API = "https://api.cloudflare.com/client/v4";
const TERMS = "https://www.cloudflare.com/terms/", PRIVACY = "https://www.cloudflare.com/privacypolicy/";
const NAME = "hmail";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST" };
const reply = (body, status = 200) => Response.json(body, { status, headers: { ...CORS, "cache-control": "no-store" } });

export async function cloudflare(path, { token, method = "POST", body } = {}, fetcher = fetch, pause = 2000) {
  for (let attempt = 0; ; attempt++) {
    const form = body instanceof FormData;
    const r = await fetcher(API + path, { method, headers: { ...(token && { authorization: "Bearer " + token }), ...(body && !form && { "content-type": "application/json" }) }, body: form ? body : body && JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.success !== false) return d.result;
    // A brand new account's key can be refused for a few seconds before it works.
    if (token && (r.status === 401 || r.status === 403) && attempt < 3) { await new Promise((ok) => setTimeout(ok, pause * (attempt + 1))); continue; }
    if (r.status === 429) throw new Error("Cloudflare is not making new accounts right now. Try again in a while.");
    throw new Error("Cloudflare refused: " + ((d.errors || []).map((e) => e.message).join("; ") || r.status));
  }
}

export function program(files, { database, sender, fromName, appKey }) {
  const form = new FormData();
  const metadata = {
    main_module: "worker.js",
    compatibility_date: "2026-12-01",
    bindings: [
      { type: "d1", name: "DB", database_id: database },
      { type: "durable_object_namespace", name: "CLOCK", class_name: "Clock" },
      { type: "plain_text", name: "SENDER", text: sender },
      { type: "plain_text", name: "FROM_NAME", text: fromName },
      { type: "secret_text", name: "APP_KEY", text: appKey },
    ],
    migrations: { new_tag: "v1", new_sqlite_classes: ["Clock"] },
    observability: { enabled: false },
  };
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
  for (const [name, text] of Object.entries(files)) {
    form.append(name, new Blob([text], { type: name.endsWith(".sql") ? "text/plain" : "application/javascript+module" }), name);
  }
  return form;
}

export async function make(input, files = FILES, fetcher = fetch, pause = 2000) {
  const sender = String(input.email || "").trim().toLowerCase();
  const fromName = String(input.name || "").trim().slice(0, 80) || sender;
  if (input.accept !== true) return reply({ error: "Accept Cloudflare's terms first." }, 400);
  if (!/^[^\s@"<>]+@[^\s@"<>]+\.[a-z]+$/.test(sender) || /[\r\n"<>]/.test(fromName)) return reply({ error: "Check the email address and name." }, 400);
  const call = (path, options) => cloudflare(path, options, fetcher, pause);
  const made = await call("/provisioning/previews", { body: { termsOfService: TERMS, privacyPolicy: PRIVACY, acceptTermsOfService: "yes", challengeToken: input.challengeToken, solution: { checkpoints: input.checkpoints } } });
  const { account, claim } = made || {};
  if (!account?.apiToken || !claim?.url) throw new Error("Cloudflare did not return an account.");
  // From here the claim link is always handed back, so nobody is left with an account they cannot reach.
  try {
    const token = account.apiToken, base = `/accounts/${account.id}`;
    const database = (await call(`${base}/d1/database`, { token, body: { name: NAME } })).uuid;
    const appKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    await call(`${base}/workers/scripts/${NAME}`, { token, method: "PUT", body: program(files, { database, sender, fromName, appKey }) });
    await call(`${base}/workers/scripts/${NAME}/subdomain`, { token, body: { enabled: true } }).catch(() => {});
    const { subdomain } = await call(`${base}/workers/subdomain`, { token, method: "GET" });
    return reply({ url: `https://${NAME}.${subdomain}.workers.dev`, claim: claim.url, claimBy: claim.expiresAt });
  } catch (e) {
    return reply({ error: "The account was made but setup did not finish: " + e.message, claim: claim.url }, 502);
  }
}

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
      if (pathname === "/challenge") return reply(await cloudflare("/provisioning/previews/challenge", { body: {} }));
      if (pathname === "/make") return await make(await req.json());
      if (pathname === "/find") return await find(await req.json(), env.DIR);
      if (pathname === "/register") return await register(await req.json(), env.DIR, checkWithGoogle);
      return reply({ error: "Not found" }, 404);
    } catch (e) {
      return reply({ error: e.message }, 502);
    }
  },
};

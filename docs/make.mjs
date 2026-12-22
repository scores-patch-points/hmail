// Makes a temporary Cloudflare account and installs a mailer in it, from the visitor's own browser.
// The browser seals its own TLS connection to Cloudflare (libcurl.js); the pipe only moves the sealed bytes.
//   https://developers.cloudflare.com/workers/platform/claim-deployments/
const API = "https://api.cloudflare.com/client/v4";
const TERMS = "https://www.cloudflare.com/terms/", PRIVACY = "https://www.cloudflare.com/privacypolicy/";
const NAME = "hmail";

export async function carrier(pipe) {
  const { libcurl } = await import("./vendor/libcurl.mjs");
  await new Promise((ok, fail) => {
    document.addEventListener("libcurl_load", () => ok(), { once: true });
    document.addEventListener("libcurl_abort", () => fail(new Error("The secure connection could not start.")), { once: true });
    libcurl.load_wasm(new URL("./vendor/libcurl.wasm", import.meta.url).href);
  });
  libcurl.set_websocket(pipe);
  libcurl.transport = "wsproxy";
  return (url, init) => {
    if (!url.startsWith("https://api.cloudflare.com/")) throw new Error("Only Cloudflare goes through the pipe.");
    return libcurl.fetch(url, init);
  };
}

export async function cloudflare(path, { token, method = "POST", body, type = "application/json" }, fetcher, pause) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetcher(API + path, { method, headers: { ...(token && { authorization: "Bearer " + token }), ...(body && { "content-type": type }) }, body: body && (type === "application/json" ? JSON.stringify(body) : body) });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.success !== false) return d.result;
    // A brand new account's key can be refused for a few seconds before it works.
    if (token && (r.status === 401 || r.status === 403) && attempt < 3) { await new Promise((ok) => setTimeout(ok, pause * (attempt + 1))); continue; }
    if (r.status === 429) throw new Error("Cloudflare is not making new accounts right now. Try again in a while.");
    throw new Error("Cloudflare refused: " + ((d.errors || []).map((e) => e.message).join("; ") || r.status));
  }
}

// multipart/form-data by hand, so it does not depend on how the carrier handles FormData.
export function program(files, { database, sender, appKey }) {
  const boundary = "hmail" + crypto.randomUUID().replaceAll("-", "");
  const metadata = {
    main_module: "worker.js",
    compatibility_date: "2026-12-01",
    bindings: [
      { type: "d1", name: "DB", database_id: database },
      { type: "durable_object_namespace", name: "CLOCK", class_name: "Clock" },
      { type: "plain_text", name: "SENDER", text: sender },
      { type: "secret_text", name: "APP_KEY", text: appKey },
    ],
    migrations: { new_tag: "v1", new_sqlite_classes: ["Clock"] },
    observability: { enabled: false },
  };
  const part = (name, type, text) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n${text}\r\n`;
  const body = part("metadata", "application/json", JSON.stringify(metadata)) +
    Object.entries(files).map(([name, text]) => part(name, name.endsWith(".sql") ? "text/plain" : "application/javascript+module", text)).join("") + `--${boundary}--\r\n`;
  return { body: new TextEncoder().encode(body), type: "multipart/form-data; boundary=" + boundary };
}

export async function makeMailer({ email, accept, files, fetcher, solve, progress = () => {}, pause = 2000 }) {
  if (accept !== true) throw new Error("Accept Cloudflare's terms first.");
  const call = (path, options = {}) => cloudflare(path, options, fetcher, pause);
  progress("Getting started...");
  const challenge = await call("/provisioning/previews/challenge", { body: {} });
  const checkpoints = await solve(challenge, (d) => progress("Getting ready... " + Math.round(d * 100) + "%"));
  progress("Building your mailer...");
  const made = await call("/provisioning/previews", { body: { termsOfService: TERMS, privacyPolicy: PRIVACY, acceptTermsOfService: "yes", challengeToken: challenge.challengeToken, solution: { checkpoints } } });
  const { account, claim } = made || {};
  if (!account?.apiToken || !claim?.url) throw new Error("Cloudflare did not return an account.");
  // From here the claim link is always handed back, so nobody is left with an account they cannot reach.
  try {
    const token = account.apiToken, base = `/accounts/${account.id}`;
    const database = (await call(`${base}/d1/database`, { token, body: { name: NAME } })).uuid;
    const appKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    await call(`${base}/workers/scripts/${NAME}`, { token, method: "PUT", ...program(files, { database, sender: email, appKey }) });
    await call(`${base}/workers/scripts/${NAME}/subdomain`, { token, body: { enabled: true } }).catch(() => {});
    const { subdomain } = await call(`${base}/workers/subdomain`, { token, method: "GET" });
    return { url: `https://${NAME}.${subdomain}.workers.dev`, claim: claim.url };
  } catch (e) {
    throw Object.assign(new Error("The account was made but setup did not finish: " + e.message), { claim: claim.url });
  }
}

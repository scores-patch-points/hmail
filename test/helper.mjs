const root = new URL("..", import.meta.url).href.replace(/\/$/, "");
import assert from "node:assert"; import { createHash, randomBytes } from "node:crypto";
const { makeMailer } = await import(root + "/docs/make.mjs");
const { PAGE } = await import(root + "/app/page.mjs");
// The page's own puzzle solver against Node's SHA-256.
const src = PAGE.slice(PAGE.indexOf("function solver()"), PAGE.indexOf("const solve = "));
const sent = []; const ctx = { postMessage: (m) => sent.push(m) };
new Function("postMessage", "atob", "btoa", "let onmessage;" + src.replace("onmessage = ", "this.on = ") + "; solver.call(this)").call(ctx, ctx.postMessage, atob, btoa);
const seed = randomBytes(32); ctx.on({ data: { seed: seed.toString("base64url"), k: 3, g: 50 } });
let h = createHash("sha256").update(seed).digest(); const want = [h];
for (let s = 0; s < 3; s++) { for (let i = 0; i < 50; i++) h = createHash("sha256").update(h).digest(); want.push(h); }
assert.equal(sent.at(-1).checkpoints, Buffer.concat(want).toString("base64"));
const calls = [];
const fake = async (url, o) => { const p = url.split("/client/v4")[1]; calls.push(o.method + " " + p);
  if (p.endsWith("/scripts/hmail")) { const text = new TextDecoder().decode(o.body); assert(o.headers["content-type"].startsWith("multipart/form-data; boundary=") && text.includes('"main_module":"worker.js"') && text.includes('name="core.mjs"')); }
  const result = p.endsWith("/challenge") ? { challengeToken: "c" } : p === "/provisioning/previews" ? { account: { id: "acc", apiToken: "SECRET-TOKEN" }, claim: { url: "https://dash.cloudflare.com/claim-preview?claimToken=z" } }
    : p.endsWith("/d1/database") ? { uuid: "db" } : p.endsWith("/workers/subdomain") ? { subdomain: "s" } : {};
  return Response.json({ success: true, result }); };
const { default: files } = await import(root + "/docs/bundle.mjs");
const args = { email: "a@b.co", files, fetcher: fake, solve: async () => "x", pause: 1 };
await assert.rejects(makeMailer(args)); assert.equal(calls.length, 0);
const res = await makeMailer({ ...args, accept: true });
assert.deepEqual([res.url, res.claim.includes("claimToken")], ["https://hmail.s.workers.dev", true]);
assert(!JSON.stringify(res).includes("SECRET-TOKEN"));
const { find, register } = await import(root + "/helper/worker.js");
const rows = new Map();
const dir = { prepare: (q) => ({ run: async () => {}, bind: (...a) => ({ first: async () => (rows.has(a[0]) ? { url: rows.get(a[0]) } : null), run: async () => rows.set(a[0], a[1]) }) }) };
const good = async (e, p) => { if (p !== "right") throw new Error(); };
const url = "https://hmail.someone.workers.dev";
assert.equal((await register({ email: "a@b.co", password: "wrong", url }, dir, good)).status, 401);
assert.equal((await register({ email: "a@b.co", password: "right", url: "https://evil.example.com" }, dir, good)).status, 400);
assert.equal(rows.size, 0);
assert.equal((await register({ email: "A@b.co", password: "ri ght", url }, dir, good)).status, 200);
assert.equal((await (await find({ email: "a@b.co" }, dir)).json()).url, url);
assert.equal((await (await find({ email: "z@b.co" }, dir)).json()).url, null);
assert(![...rows.keys()][0].includes("@"));
console.log("helper, directory and puzzle tests passed:", calls.length, "calls");

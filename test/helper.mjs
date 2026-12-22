const root = new URL("..", import.meta.url).href.replace(/\/$/, "");
import assert from "node:assert"; import { createHash, randomBytes } from "node:crypto";
const { make } = await import(root + "/helper/worker.js");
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
  const result = p === "/provisioning/previews" ? { account: { id: "acc", apiToken: "SECRET-TOKEN" }, claim: { url: "https://dash.cloudflare.com/claim-preview?claimToken=z", expiresAt: "t" } }
    : p.endsWith("/d1/database") ? { uuid: "db" } : p.endsWith("/workers/subdomain") ? { subdomain: "s" } : {};
  return Response.json({ success: true, result }); };
assert.equal((await make({ email: "a@b.co" }, {}, fake)).status, 400);
assert.equal(calls.length, 0);
const res = await (await make({ email: "a@b.co", accept: true, challengeToken: "c", checkpoints: "x" }, { "worker.js": "x" }, fake, 1)).json();
assert.deepEqual([res.url, res.claim.includes("claimToken")], ["https://hmail.s.workers.dev", true]);
assert(!JSON.stringify(res).includes("SECRET-TOKEN"));
console.log("helper and puzzle tests passed:", calls.length, "calls");

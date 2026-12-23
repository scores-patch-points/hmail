// The whole extension, loaded into a real Chromium-family browser with a blank profile. Every address resolves to
// this program, which answers with imitations of Google's pages, so nothing leaves the machine. The "person" below
// makes only the moves the lesson leaves to a person. Run by hand: node test/browser.mjs  (BROWSER=path to choose one)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
const root = path.resolve(new URL("..", import.meta.url).pathname.replace(/%20/g, " "));
const BROWSER = process.env.BROWSER || "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hmail-e2e-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=test", "-keyout", tmp + "/k", "-out", tmp + "/c"], { stdio: "ignore" });

// The editor behaves as the real one was seen to: Save greys out, Run asks access, the gear's entries ignore click().
const editor = `<!doctype html><meta charset=utf-8><title>editor</title><body>
<button aria-label="Save project to Drive" id=save disabled>s</button><button aria-label="Run the selected function" id=run>Run</button><button id=fn>myFunction</button><button id=dep>Deploy</button><div id=out></div><div id=log></div>
<script>
let code = "function myFunction() {}";
window.monaco = { editor: { getModels: () => [{ getValue: () => code, setValue: (v) => { code = v; save.disabled = false; } }] } };
const show = (html) => { out.innerHTML = html; };
save.onclick = () => { setTimeout(() => { save.disabled = true; fn.textContent = /function setup\\(/.test(code) ? "setup" : "myFunction"; }, 400); };
run.onclick = () => show('<div role=dialog>Authorization required <button id=allow>Review permissions</button></div>'), 0;
out.addEventListener("click", (e) => {
  if (e.target.id === "allow") { show(""); log.innerHTML = "<div>Execution completed</div>"; }
  if (e.target.id === "gear") types.hidden = false;
  if (e.target.id === "publish") show('<div role=dialog>Deployment successfully updated. Deployment ID x <a href="https://script.google.com/macros/s/AKtest/exec">web app</a></div>');
  if (e.target.id === "new") show('<div role=dialog>New deployment <button aria-label="Enable deployment types" id=gear>gear</button><div id=types hidden><span role=menuitemcheckbox id=web>Web app</span></div><div id=form></div></div>');
});
out.addEventListener("mousedown", (e) => { if (e.target.id === "web") form.innerHTML = 'Execute as Me. Who has access <button id=publish>Deploy</button>'; });
dep.onclick = () => show('<div role=menuitem id=new>New deployment</div>');
</script>`;
const pages = {
  "accounts.google.com": () => '<!doctype html><meta charset=utf-8><a id=pick href="https://script.google.com/create">second@example.org</a>',
  "script.google.com": (u) => (u.pathname.endsWith("/exec") ? '<!doctype html><meta charset=utf-8><a id=go href="https://scores-patch-points.github.io/hmail/#connected">Continue to hmail</a>' : editor),
  "scores-patch-points.github.io": () => '<!doctype html><meta charset=utf-8><div id=said></div><script>addEventListener("message", (e) => { if (e.data?.hmail === "helper-said") said.textContent += e.data.text + "\\n"; })</script>',
};
const asked = [];
const server = https.createServer({ key: fs.readFileSync(tmp + "/k"), cert: fs.readFileSync(tmp + "/c") }, (req, res) => {
  const host = String(req.headers.host).split(":")[0], u = new URL(req.url, "https://" + host);
  asked.push(host + u.pathname);
  res.writeHead(pages[host] ? 200 : 404, { "content-type": "text/html" });
  res.end(pages[host]?.(u) || "");
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const browser = spawn(BROWSER, ["--headless=new", "--user-data-dir=" + tmp + "/p", "--load-extension=" + root + "/extension", "--disable-extensions-except=" + root + "/extension",
  "--remote-debugging-port=0", "--disable-features=DisableLoadExtensionCommandLineSwitch", "--enable-unsafe-extension-debugging", "--host-resolver-rules=MAP * 127.0.0.1:" + server.address().port, "--ignore-certificate-errors", "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, secs = 90) => { for (let i = 0; i < secs * 4; i++) { const v = await f().catch(() => null); if (v) return v; await sleep(250); } throw new Error("never happened: " + what); };
try {
  const [port, ws_] = (await until("browser start", async () => fs.readFileSync(tmp + "/p/DevToolsActivePort", "utf8"))).split("\n");
  const ws = new WebSocket("ws://127.0.0.1:" + port + ws_);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0; const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const send = (method, params = {}, sessionId) => new Promise((ok) => { waiting.set(++n, (m) => ok(m.result ?? {})); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
  const sessions = new Map();
  // Run something in the page whose address matches.
  const on = async (match, expression) => {
    const t = (await send("Target.getTargets")).targetInfos.find((x) => x.type === "page" && match(x.url));
    if (!t) return null;
    if (!sessions.has(t.targetId)) sessions.set(t.targetId, (await send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId);
    return (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, sessions.get(t.targetId))).result?.value;
  };
  const hmail = (u) => u.includes("github.io/hmail"), google = (u) => u.startsWith("https://accounts.google.com") || u.startsWith("https://script.google.com");
  // The browser needs a moment with a new extension, and a first tab opened too soon can stay blank: then another is opened.
  await sleep(4000);
  let announced = false;
  for (let tries = 0; !announced && tries < 20; tries++) {
    const { targetId } = await send("Target.createTarget", { url: "https://scores-patch-points.github.io/hmail/" });
    for (let i = 0; i < 8 && !announced; i++) { await sleep(500); announced = await on(hmail, "document.documentElement.dataset.hmailHelper === '1'"); }
    if (!announced) { await send("Target.closeTarget", { targetId }); sessions.delete(targetId); }
  }
  assert(announced, "no announcement; page is " + (await on(hmail, "location.href")) + ", requests " + asked.filter((a) => a.includes("github")).length);
  await on(hmail, "window.postMessage({ hmail: 'helper-start' }, location.origin)");
  const moves = [];
  const person = async (name, selector) => { await until(name, () => on(google, `(() => { const b = document.querySelector('${selector}'); if (!b) return false; b.click(); return true; })()`)); moves.push(name); };
  await person("choose the account", "#pick");
  await until("the script is pasted", () => on(google, "window.monaco?.editor.getModels()[0].getValue().includes('function runDue')"));
  await until("the helper asks for Allow", () => on(google, "(document.getElementById('hmail-helper')?.textContent || '').includes('allow it')"));
  await person("allow", "#allow");
  await until("the web app form appears", () => on(google, "!!document.querySelector('#publish')"));
  assert.equal(await on(google, "document.querySelectorAll('#publish').length"), 1, "the helper left the final Deploy unpressed");
  await sleep(4000);
  assert.equal(await on(google, "!!document.querySelector('#publish')"), true, "still unpressed after waiting");
  assert.match(await on(google, "document.getElementById('hmail-helper')?.textContent || ''"), /Anyone/, "a note on Google's page says whose move it is");
  assert.match(await on(google, "document.getElementById('hmail-helper')?.textContent || ''"), /Anyone/, "a note on Google's page says whose move it is");
  await person("publish", "#publish");
  await person("continue to hmail", "#go");
  const said = await until("the page hears it is done", () => on((u) => hmail(u) && !u.includes("#connected"), "said.textContent.includes('Published') && said.textContent"));
  assert.deepEqual(moves, ["choose the account", "allow", "publish", "continue to hmail"]);
  assert(asked.includes("script.google.com/macros/s/AKtest/exec"));
  console.log("browser test passed: the person made 4 moves, the helper did the rest\n" + said.trim().split("\n").map((l) => "  said: " + l).join("\n"));
  ws.close();
} finally {
  browser.kill(); server.close();
  await sleep(800); fs.rmSync(tmp, { recursive: true, force: true });
}

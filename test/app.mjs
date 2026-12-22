const root = new URL("..", import.meta.url).href.replace(/\/$/, "");
import assert from "node:assert"; import fs from "node:fs";
import { db, mailServer, delivered, DEMO_PASSWORD } from "./fake.mjs";
const { buildMessage } = await import(root + "/app/smtp.mjs");
const { handle, tick } = await import(root + "/app/core.mjs");
const SENDER = "sender@example.org";
const env = { SENDER, DB: db(new URL(root + "/app/schema.sql")), APP_KEY: Buffer.alloc(32, 1).toString("base64"), openSocket: await mailServer(SENDER) };
let pending, auth = "";
const call = async (path, body, headers = {}) => handle(new Request("http://localhost" + path, body ? { method: "POST", headers: { "content-type": "application/json", authorization: auth, ...headers }, body: JSON.stringify(body) } : { headers: { authorization: auth } }), env, (p) => (pending = p));
assert.equal((await call("/api/state")).status, 401);
assert.equal((await call("/api/login", { email: SENDER, password: "wrong" })).status, 401);
assert.equal((await call("/api/login", { email: "x@y.com", password: DEMO_PASSWORD })).status, 401);
const ok = await call("/api/login", { email: SENDER, password: "demo demo demo demo" });
assert.equal(ok.status, 200); auth = "Bearer " + (await ok.json()).token;
assert.equal((await call("/api/state")).headers.get("access-control-allow-origin"), "*");
assert.equal((await handle(new Request("http://localhost/api/state", { method: "OPTIONS" }), env)).status, 204);
assert(!env.DB.sql.prepare("SELECT v FROM kv WHERE k='password'").get().v.includes(DEMO_PASSWORD));
assert.equal((await call("/api/send", { subject: "s", body: "b" }, { "content-type": "text/plain" })).status, 400);
await call("/api/block", { emails: "p0@example.org" });
const to = [...Array(120).keys()].map((i) => `p${i}@example.org`).concat("P1@example.org", "bounce@example.org", "junk").join("\n");
const sent = await (await call("/api/send", { subject: "Hi é", body: "See https://example.org/a?x=1&y=2 now <b>", to, address: "1 Test St" })).json();
assert.equal(sent.count, 120);
// nothing goes to the list before review
await tick(env); assert.equal(delivered.length, 1); assert.equal(delivered[0].to, SENDER);
const textOf = (m) => Buffer.from(m.split("text/plain")[1].split("\r\n\r\n")[1].split("--part")[0], "base64").toString();
const note = textOf(delivered[0].message), code = note.match(/code: (\d{6})/)[1], approveUrl = note.match(/open: (\S+)/)[1];
let st = await (await call("/api/state")).json(); assert.equal(st.review.total, 120); assert.equal(st.campaigns.length, 0);
assert((await (await handle(new Request(approveUrl), env, () => {})).text()).includes("I reviewed it"));
await tick(env); assert.equal(delivered.length, 1); // opening the link alone sends nothing
assert.equal((await call("/api/approve", { id: st.review.id, code: code === "000000" ? "000001" : "000000" })).status, 400);
delivered.splice(0);
assert.equal((await call("/api/approve", { id: st.review.id, code })).status, 200); await pending; assert(delivered.length >= 49);
await tick(env); await tick(env); await tick(env);
assert.equal(delivered.length, 119); assert.equal(new Set(delivered.map((d) => d.to)).size, 119);
let s = await (await call("/api/state")).json();
assert.deepEqual([s.campaigns[0].sent, s.campaigns[0].failed, s.campaigns[0].status], [119, 1, "done"]);
const html = Buffer.from(delivered[0].message.split("text/html")[1].split("\r\n\r\n")[1].split("--part")[0], "base64").toString();
assert(html.includes("&lt;b&gt;"));
const id = html.match(/\/c\/(\w+)\/0/)[1];
await call(`/o/${id}.gif`);
const click = await call(`/c/${id}/0`); assert.equal(click.headers.get("location"), "https://example.org/a?x=1&y=2");
assert.equal((await call(`/c/${id}/7`)).status, 404);
s = await (await call("/api/state")).json();
assert.deepEqual([s.campaigns[0].opened, s.campaigns[0].clicked], [1, 1]);
// sheet copy
let posted; globalThis.fetch = async (u, o) => { posted = JSON.parse(o.body); return new Response('{"ok":true}'); };
env.SHEET_URL = "https://sheet.test"; await tick(env); assert.equal(posted.events.length, 2); await tick(env); assert.equal(posted.events.length, 0);
for (let i = 0; i < 5; i++) await call("/api/login", { email: SENDER, password: "no" });
assert.equal((await call("/api/login", { email: SENDER, password: DEMO_PASSWORD })).status, 429);
const page = (await import(root + "/app/page.mjs")).PAGE;
new Function(page.split("<script>")[1].split("</script>")[0]);
assert(!page.includes("\\\\s"), "over-escaped pattern");
// contacts: dedupe, lists, sheet link
env.EXCLUDE = "nobody-wanted";
const post = async (p, b) => (await call(p, b)).json();
let r = await post("/api/import", { text: "Email,Name,Type\nA.B+x@gmail.com,\"Ann, Bee\",Client\nab@gmail.com,,\nnobody-wanted@x.org,N,\nz@x.org,,Service" });
assert.deepEqual([r.found, r.added], [2, 2]);
r = await post("/api/import", { text: "First Name,Last Name,E-mail 1 - Value\nZed,Z,Z@x.org ::: z2@x.org" }); assert.deepEqual([r.found, r.added], [2, 1]);
r = await post("/api/import", { text: "Cy <c@x.org>\nd@x.org, e@x.org" }); assert.deepEqual([r.found, r.added], [3, 3]);
await post("/api/list", { name: "Fall", emails: ["ab@gmail.com", "z@x.org", "stranger@x.org"] });
await post("/api/list", { name: "Fall", emails: ["z@x.org"], remove: true });
let book = await post("/api/contacts");
const ann = book.contacts.find((c) => c.name === "Ann, Bee");
assert.deepEqual([ann.type, ann.lists, book.contacts.length], ["Client", "Fall", 6]);
assert.equal(book.contacts.find((c) => c.email === "z@x.org").name, "Zed Z");
assert.equal(book.contacts.find((c) => c.email === "c@x.org").name, "Cy");
assert.equal((await call("/api/link", { url: "https://evil.example/exec?key=1" })).status, 400);
globalThis.fetch = async () => new Response('"Email","Name","Type"\n"new@x.org","New","Client"');
r = await post("/api/link", { url: "https://script.google.com/macros/s/abc/exec?key=k1" }); assert.equal(r.added, 1);
globalThis.fetch = async () => new Response("<html>sign in</html>");
assert.equal((await call("/api/sync", {})).status, 502);
assert.equal((await post("/api/contacts")).linked, true);
// a designed message, confirmed by the link
env.SHEET_URL = ""; await call("/api/login", { email: SENDER, password: DEMO_PASSWORD });
env.DB.sql.prepare("DELETE FROM kv WHERE k = 'tries'").run();
auth = "Bearer " + (await (await call("/api/login", { email: SENDER, password: DEMO_PASSWORD })).json()).token;
globalThis.fetch = async () => new Response("");
delivered.splice(0);
const designed = '<!--html--><body><style>p{color:red}</style><h1>Hello</h1><p>Read <a style="x" href="https://example.org/p?a=1&amp;b=2">this page</a></p></body>';
assert.equal((await call("/api/send", { subject: "Designed", body: designed, to: "q@example.org", address: "1 Test St" })).status, 200);
const part = (m, type) => Buffer.from(m.split(type)[1].split("\r\n\r\n")[1].split("--part")[0], "base64").toString();
assert(part(delivered[0].message, "text/html").includes('href="https://example.org/p?a=1&amp;b=2"') && !part(delivered[0].message, "text/html").includes("/o/"));
const go = textOf(delivered[0].message).match(/open: (\S+)/)[1];
delivered.splice(0);
await handle(new Request(go, { method: "POST" }), env, (p) => (pending = p)); await pending;
assert.equal(delivered.length, 1); assert.equal(delivered[0].to, "q@example.org");
const mine = part(delivered[0].message, "text/html"), sid = mine.match(/\/c\/(\w+)\/0/)[1];
assert(mine.includes("<h1>Hello</h1>") && mine.includes(".gif") && part(delivered[0].message, "text/plain").includes("this page (https://example.org/p?a=1&amp;b=2)".replace("&amp;", "&")));
assert.equal((await call(`/c/${sid}/0`)).headers.get("location"), "https://example.org/p?a=1&b=2");
// unsubscribe: opening asks, pressing (or one-click) blocks
const unsub = delivered[0].message.match(/List-Unsubscribe: <([^>]+)>/)[1];
assert(delivered[0].message.includes("List-Unsubscribe-Post: List-Unsubscribe=One-Click") && mine.includes(unsub));
const blocked = () => env.DB.sql.prepare("SELECT COUNT(*) AS n FROM blocked WHERE email = 'q@example.org'").get().n;
await handle(new Request(unsub), env); assert.equal(blocked(), 0);
await handle(new Request(unsub, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" }), env); assert.equal(blocked(), 1);
// Google Contacts with the app password: everything once, then only changes
const card = (n, e) => `<d:response><d:href>/c/${n}</d:href><d:propstat><d:prop><card:address-data>BEGIN:VCARD&#13;\nFN:${n}&#13;\nitem1.EMAIL;TYPE=INTERNET:${e}&#13;\nEND:VCARD&#13;\n</card:address-data></d:prop></d:propstat></d:response>`;
const asked = [];
env.fetch = async (u, o) => {
  asked.push(o.body);
  assert(u.startsWith("https://www.googleapis.com/carddav/v1/principals/sender%40example.org/") && o.headers.authorization === "Basic " + Buffer.from(SENDER + ":" + DEMO_PASSWORD).toString("base64"));
  if (o.body.includes("sync-collection")) {
    const first = o.body.includes("<d:sync-token></d:sync-token>");
    return new Response(`<d:multistatus xmlns:d="DAV:">${first ? ["Gov", "Pat", "nobody-wanted"].map((n) => `<d:response><d:href>/c/${n}</d:href><d:propstat><d:prop><d:getetag>"1"</d:getetag></d:prop></d:propstat></d:response>`).join("") : ""}<d:sync-token>t1</d:sync-token></d:multistatus>`, { status: 207 });
  }
  return new Response(`<d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">${card("Gov", "g@agency.gov") + card("Pat", "pat@home.net") + card("nobody-wanted", "n@x.org")}</d:multistatus>`, { status: 207 });
};
r = await post("/api/google", {}); assert.deepEqual([r.found, r.added], [2, 2]);
book = await post("/api/contacts");
const g = book.contacts.find((c) => c.email === "g@agency.gov");
assert.deepEqual([g.type, g.lists.split("\n").sort()], ["Client", ["All", "Clients"]]);
assert.equal(book.contacts.find((c) => c.email === "pat@home.net").lists, "All");
r = await post("/api/google", {}); assert.equal(r.found, 0); assert.equal(asked.length, 3);
env.fetch = async () => new Response("no", { status: 401 });
assert.equal((await call("/api/google", {})).status, 502);
assert((await post("/api/contacts")).googleError.includes("app password"));
await post("/api/brand", { brand: { font: "Arial", signature: "<b>Sig</b>" } });
await post("/api/template", { template: { subject: "Saved", blocks: [] } });
const kept = await (await call("/api/state")).json(); assert.deepEqual([kept.brand.signature, kept.template.subject], ["<b>Sig</b>", "Saved"]);
assert.equal((await call("/api/brand", { brand: { signature: "x".repeat(200001) } })).status, 413);
// Gmail's own count, read from Sent Mail, including a message with two recipients.
const gmail = () => {
  let push;
  const enc = new TextEncoder(), readable = new ReadableStream({ start(c) { push = (s) => c.enqueue(enc.encode(s)); push("* OK ready\r\n"); } });
  const writable = new WritableStream({ write(chunk) {
    const [tag, verb] = new TextDecoder().decode(chunk).split(" ");
    if (verb === "LIST") push('* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"\r\n');
    if (verb === "SEARCH") push("* SEARCH 4 9\r\n");
    if (verb === "FETCH") push("* 4 FETCH (BODY[HEADER.FIELDS (TO CC BCC)] {20}\r\nTo: a@x.org\r\n\r\n)\r\n* 9 FETCH (BODY[HEADER.FIELDS (TO CC BCC)] {40}\r\nTo: \"b@x.org\" <b@x.org>, c@x.org\r\n\r\n)\r\n");
    push(tag + " OK done\r\n");
  } });
  return { readable, writable };
};
env.openImap = async () => gmail();
const counted = await post("/api/allowance", {});
assert.deepEqual([counted.today >= 3, counted.left, counted.problem], [true, counted.cap - counted.today, null]);
const list = (await (await call("/api/state")).json()).campaigns;
const seen = await (await call("/api/campaign?id=" + list[0].id)).json();
assert.deepEqual([seen.subject, seen.people.length, typeof seen.html], [list[0].subject, list[0].total, "string"]);
assert.match(buildMessage({ from: "me@x.org", to: "you@y.org", bcc: true, subject: "s", text: "t", html: "h" }), /\r\nTo: <me@x\.org>\r\n/);
assert.doesNotMatch(buildMessage({ from: "me@x.org", to: "you@y.org", bcc: true, subject: "s", text: "t", html: "h" }), /you@y/);
assert.match(buildMessage({ from: "me@x.org", fromName: 'Ann, at "Co"', to: "you@y.org", subject: "s", text: "t", html: "h" }), /^From: "Ann, at \\"Co\\"" <me@x\.org>\r\n/);
env.LINK_BASE = "https://nice.example/hmail";
await post("/api/discard", {});
await post("/api/send", { subject: "Linked", body: "see https://x.org", address: "1 St", to: "a@b.org" });
assert(delivered.at(-1).message.split("\r\n").filter((l) => /^[A-Za-z0-9+\/=]+$/.test(l)).map((l) => Buffer.from(l, "base64").toString()).join("").includes("https://nice.example/hmail/approve/"));
// History: a returned message makes an address Bouncy and moves it out of Clients; an answer confirms an unconfirmed one.
const { bounces } = await import(root + "/app/imap.mjs");
assert.deepEqual(bounces("Final-Recipient: rfc822; Gone@Agency.gov\r\nAction: failed\r\nStatus: 5.1.1\r\n"), [["gone@agency.gov", "bounce"]]);
assert.deepEqual(bounces("Final-Recipient: rfc822; a@b.gov\r\nStatus: 5.7.1\r\n")[0][1], "blocked");
await post("/api/import", { text: "gone@agency.gov, back@agency.gov" });
await post("/api/list", { name: "Clients", emails: ["gone@agency.gov"] });
await post("/api/list", { name: "Unconfirmed", emails: ["back@agency.gov"] });
const record = [], searches = [];
const mail = () => {
  let push, taking = null;
  const enc = new TextEncoder(), readable = new ReadableStream({ start(c) { push = (s) => c.enqueue(enc.encode(s)); push("* OK ready\r\n"); } });
  let folder = "";
  const writable = new WritableStream({ write(chunk) {
    const line = new TextDecoder().decode(chunk), tag = line.split(" ")[0];
    if (taking) { if (line === "\r\n") { push(taking + " OK appended\r\n"); taking = null; } else record.push(line); return; }
    if (line.includes(" APPEND ")) { taking = tag; return push("+ go\r\n"); }
    if (line.includes(" LIST ")) push('* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"\r\n');
    if (line.includes(" EXAMINE ")) { folder = line.includes("hmail-history") ? "history" : "all"; push("* OK [UIDNEXT 20] next\r\n"); }
    if (line.includes('"from:back@agency.gov OR')) { push("* SEARCH 9\r\n" + tag + " OK done\r\n"); return; }
    if (line.includes("X-GM-THRID")) {
      const one = (uid, day, from, to) => `* ${uid} FETCH (UID ${uid} X-GM-THRID 555 INTERNALDATE "${day}-Dec-2026 09:00:00 +0000" BODY[HEADER.FIELDS (FROM TO CC AUTO-SUBMITTED)] {40}\r\nFrom: <${from}>\r\nTo: <${to}>\r\n\r\n)\r\n`;
      push(one(7, "01", env.SENDER, "back@agency.gov") + one(8, "02", "back@agency.gov", env.SENDER) + tag + " OK done\r\n"); return;
    }
    if (line.includes("UID SEARCH")) {
      searches.push(line.trim());
      if (folder === "history") push("* SEARCH " + record.map((_, i) => i + 1).join(" ") + "\r\n");
      else push(line.includes("UID 1:*") ? (line.includes('"from:mailer') ? "* SEARCH 3\r\n" : "* SEARCH 7\r\n") : "* SEARCH 7\r\n");
    }
    if (line.includes("UID FETCH 9 (INTERNALDATE")) push('* 1 FETCH (UID 9 INTERNALDATE " 3-Dec-2026 09:00:00 +0000" BODY[HEADER.FIELDS (FROM TO SUBJECT)] {60}\r\nFrom: Back <back@agency.gov>\r\nSubject: =?UTF-8?B?UmU6IHJpZGU=?=\r\n\r\n)\r\n');
    else if (line.includes("UID FETCH 9 (BODY")) push('* 1 FETCH (UID 9 BODY[]<0> {90}\r\nContent-Type: multipart/alternative; boundary="z"\r\n\r\n--z\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>See you=20at <b>nine</b></p><script>bad()</scr=\r\nipt>\r\n--z--\r\n)\r\n');
    else if (folder === "history" && line.includes("UID FETCH")) record.forEach((m, i) => { const data = m.split('.jsonl.enc"\r\n\r\n')[1].split("\r\n--h--")[0]; push(`* ${i + 1} FETCH (UID ${i + 1} BODY[2] {${data.length}}\r\n${data})\r\n`); });
    else if (line.includes("UID FETCH 3 ")) push('* 1 FETCH (UID 3 INTERNALDATE "01-Dec-2026 09:00:00 +0000" BODY[]<0> {90}\r\nFinal-Recipient: rfc822; gone@agency.gov\r\nStatus: 5.1.1\r\n)\r\n');
    else if (line.includes("UID FETCH 7 ")) push('* 2 FETCH (UID 7 INTERNALDATE " 2-Dec-2026 09:00:00 +0000" BODY[HEADER.FIELDS (FROM AUTO-SUBMITTED)] {40}\r\nFrom: "Back" <back@agency.gov>\r\n\r\n)\r\n');
    push(tag + " OK done\r\n");
  } });
  return { readable, writable };
};
env.openImap = async () => mail();
const read = await post("/api/history", {}); if (!read.ok) console.log("Error history:", read.error); assert.deepEqual([read.ok, read.more], [true, false]);
const after = Object.fromEntries((await post("/api/contacts")).contacts.map((c) => [c.email, c]));
assert.deepEqual([after["gone@agency.gov"].health, after["gone@agency.gov"].lists.split("\n").sort()], ["Bouncy", ["All", "Bouncy"].filter((l) => after["gone@agency.gov"].lists.includes(l))]);
assert.deepEqual([after["back@agency.gov"].health, after["back@agency.gov"].lists.includes("Clients"), after["back@agency.gov"].lists.includes("Unconfirmed")], ["Confirmed", true, false]);
await post("/api/discard", {});
assert.match((await post("/api/send", { subject: "s", body: "b", address: "a", to: "gone@agency.gov" })).error, /bounced before/);
// The record is an encrypted attachment; a second look reads only new mail; an emptied database is rebuilt from it.
assert.equal(record.length, 1); assert(!record[0].includes("agency.gov"), "the record must be encrypted");
searches.length = 0;
await post("/api/history", {}); assert.equal(searches.length, 0, "a second look within ten minutes costs nothing");
await post("/api/history", { now: true });
assert(searches.every((l) => l.includes("UID 20:*")), searches.join(" / ")); assert.equal(record.length, 1);
await env.DB.batch([env.DB.prepare("DELETE FROM traces"), env.DB.prepare("DELETE FROM kv WHERE k IN ('history_cursor', 'history_head')")]);
await post("/api/history", { now: true });
assert.equal(Object.fromEntries((await post("/api/contacts")).contacts.map((c) => [c.email, c]))["gone@agency.gov"].health, "Bouncy");
assert.equal(record.length, 1);
const them = await (await call("/api/person?email=Back%40agency.gov")).json();
assert.equal(them.total, 1, them.error); assert.equal(them.mail[0].subject, "Re: ride"); assert.equal(them.mail[0].out, false);
assert.equal((await (await call("/api/mail?uid=9")).json()).text, "See you at nine");
assert((await (await call("/api/person?email=a%22b%40c")).json()).error);
const listed = (await post("/api/contacts")).contacts.filter((c) => (c.lists || "").split("\n").includes("Clients"));
assert(listed.every((c) => (c.lists.includes("Active clients")) !== (c.lists.includes("Marketing"))), JSON.stringify(listed));
const back = (await post("/api/contacts")).contacts.find((c) => c.email === "back@agency.gov");
assert.equal(back.talks, 1); assert(back.heard.startsWith("2026-12-02"), back.heard); assert.equal(back.waiting, true);
await post("/api/history", { now: true });
assert.equal((await post("/api/contacts")).contacts.find((c) => c.email === "back@agency.gov").talks, 1, "reading twice must not count twice");
// The record checks out, and tampering with it is caught.
const sound = await (await call("/api/record")).json();
assert.deepEqual([sound.ok, sound.segments], [true, 1], JSON.stringify(sound));
{
  const { segment, verify } = await import(root + "/app/history.mjs");
  const a = await segment(null, { cursor: {}, traces: [] }), b = await segment(a.head, { cursor: {}, traces: [] }), c = await segment(b.head, { cursor: {}, traces: [] });
  assert.deepEqual((await verify([a.text, b.text, c.text], c.head)).broken, []);
  assert.match((await verify([a.text, c.text], c.head)).broken[0], /missing/);
  assert.match((await verify([a.text, b.text], c.head)).broken[0], /newest/);
  assert.match((await verify([a.text.replace('"by":"hmail"', '"by":"other"'), b.text], b.head)).broken[0], /altered/);
}
// HighLevel: pages of contacts come in, unsubscribes are honoured, a bad token is not kept.
const before = globalThis.fetch;
globalThis.fetch = async (u, o) => {
  if (o.headers.Authorization !== "Bearer made-up-token") return new Response("{}", { status: 401 });
  const second = new URL(u).searchParams.get("startAfterId");
  const contacts = second ? [{ id: "z", email: "last@crm.org", contactName: "Last One" }] : Array.from({ length: 100 }, (_, i) => ({ id: "c" + i, email: "p" + i + "@crm.org", firstName: "P", lastName: String(i), dateAdded: "2026-01-01T00:00:00Z", ...(i === 0 ? { dndSettings: { Email: { status: "active" } } } : {}) }));
  return new Response(JSON.stringify({ contacts }));
};
assert((await post("/api/highlevel", { token: "wrong", location: "L" })).error);
assert.equal((await post("/api/state")).highlevel, null);
const first = await post("/api/highlevel", { token: "made-up-token", location: "L" });
assert.deepEqual([first.ok, first.more, first.added], [true, true, 100], JSON.stringify(first));
const rest = await post("/api/highlevel", {});
assert.deepEqual([rest.more, rest.added], [false, 1]);
const crm = (await post("/api/contacts")).contacts.filter((c) => (c.lists || "").includes("HighLevel"));
assert.equal(crm.length, 101); assert.equal(!!crm.find((c) => c.email === "p0@crm.org").blocked, true);
globalThis.fetch = before;
// Opening Contacts must look each person's lists up, never re-read the whole table: that once used up a day's allowance.
for (const [sql, table] of [["SELECT c.email, (SELECT group_concat(list, char(10)) FROM members m WHERE m.key = c.key) FROM contacts c ORDER BY c.email", "m"], ["SELECT (SELECT name FROM contacts t WHERE t.email = s.email LIMIT 1) FROM sends s", "t"]]) {
  const plan = (await env.DB.prepare("EXPLAIN QUERY PLAN " + sql).all()).results.map((r) => r.detail).join("; ");
  assert(plan.includes("SEARCH " + table), plan);
}
if (process.env.KEEP_SEGMENTS) {
  const { segment } = await import(root + "/app/history.mjs");
  const one = await segment(null, { cursor: {}, traces: [["a@b.gov", "bounce", "2026-12-01T00:00:00Z", 1]] }), two = await segment(one.head, { cursor: {}, traces: [] });
  (await import("node:fs")).writeFileSync(process.env.KEEP_SEGMENTS, one.text + two.text);
}
console.log("app tests passed");

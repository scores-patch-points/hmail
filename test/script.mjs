// The Google Script against stand-ins for Google's services.
import vm from "node:vm";
import fs from "node:fs";
import assert from "node:assert/strict";
const here = (p) => new URL("../" + p, import.meta.url);

const books = {}, props = {};
const sheet = () => { let rows = []; return {
  getLastRow: () => rows.length, appendRow: (r) => rows.push(r.map(String)),
  getDataRange: () => ({ getValues: () => (rows.length ? rows.map((r) => [...r]) : [[""]]) }),
  getRange: (r, c, h, w) => ({ setNumberFormat() { return this; },
    setValues(v) { v.forEach((row, i) => (rows[r - 1 + i] = row.map((x) => String(x).replace(/^'/, "")))); },
    clearContent() { rows.splice(r - 1, h); } }) }; };
const book = () => { const sheets = { Sheet1: sheet() }; return { getId: () => "b1", getUrl: () => "https://sheet.test", insertSheet: (n) => (sheets[n] = sheet()), getSheetByName: (n) => sheets[n], deleteSheet: () => delete sheets.Sheet1 }; };
const msg = (id, from, to, date, extra = {}) => ({ getId: () => id, getFrom: () => from, getTo: () => to, getCc: () => "", getDate: () => new Date(date), isDraft: () => false,
  getHeader: (h) => extra[h] || "", getRawContent: () => extra.raw || "", getSubject: () => "Ride " + id, getPlainBody: () => "words of " + id, getBody: () => "<p>words of " + id + "</p>", getAttachments: () => [] });
const ME = "me@example.org";
const threads = [
  { id: "t1", messages: [msg("m1", ME, "ann@agency.gov", "2026-11-01"), msg("m2", "Ann <ann@agency.gov>", ME, "2026-12-20")] },
  { id: "t2", messages: [msg("m3", "mailer-daemon@googlemail.com", ME, "2026-12-01", { raw: "Final-Recipient: rfc822; gone@agency.gov\r\nStatus: 5.1.1\r\n" })] },
  { id: "t3", messages: [msg("m4", "bob@agency.gov", ME, "2026-12-02", { "Auto-Submitted": "auto-replied" })] },
].map((t) => ({ ...t, getId: () => t.id, getMessages: () => t.messages, isUnread: () => false, moveToArchive: () => archived.push(t.id) }));
let searches = [], visitor = "", archived = [];
const kept = [], trashed = [], triggers = [];
const cleared = [];
function settingsDraft(subject, file) {
  const id = "d" + (kept.length + 1), d = { file, writes: 1, getId: () => id, getMessage: () => ({ getSubject: () => subject, getAttachments: () => [{ getDataAsString: () => d.file.data }] }), update: (to, s, body, opts) => { d.file = opts.attachments[0]; d.writes++; return d; } };
  kept.push(d); return d;
}
const replies = [], drafts = [], outgoing = [];
const g = {
  console: { log() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => (props[k] = String(v)), deleteProperty: (k) => delete props[k] }) },
  SpreadsheetApp: { create: () => (books.b1 = book()), openById: () => books.b1 },
  Utilities: { newBlob: (data, type, name) => ({ data, type, name }), getUuid: () => crypto.randomUUID(), parseCsv: (t) => t.trim().split(/\r?\n/).map((l) => l.split(",")) },
  ScriptApp: { getProjectTriggers: () => [...triggers], deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1), newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn, every: "minutes" }) }), everyDays: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn, every: "days" }) }) }) }), getService: () => ({ getUrl: () => "https://script.google.com/macros/s/x/exec" }) },
  Session: { getEffectiveUser: () => ({ getEmail: () => ME }), getActiveUser: () => ({ getEmail: () => visitor }) },
  HtmlService: { createHtmlOutput: (html) => ({ html, setTitle() { return this; } }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: { MimeType: {}, createTextOutput: (s) => ({ s, setMimeType() { return this; } }) },
  GmailApp: {
    search(q, start, max) { searches.push(q); const email = q.match(/^from:(\S+)/)?.[1]; const hits = q.includes("after:") && !/^in:(anywhere|inbox)/.test(q) ? [] : email ? threads.filter((t) => t.messages.some((m) => (m.getFrom() + m.getTo()).includes(email))) : threads; return hits.slice(start, start + max); },
    getMessagesForThreads: (list) => list.map((t) => t.messages),
    getUserLabelByName: () => null, createLabel: () => ({ addToThreads() {} }), moveThreadsToArchive: (list) => cleared.push(...list.map((t) => t.getId())),
    getDrafts: () => [...kept], getDraft: (id) => kept.find((d) => d.getId() === id),
    createDraft: (to, subject, body, opts) => subject.endsWith("hmail settings") ? settingsDraft(subject, opts.attachments[0])
            : /^\[Review\]/.test(subject) ? (drafts.push({ to, subject, body, ...opts }), { send: () => ({ getId: () => "r" + drafts.length, getThread: () => ({ moveToInbox() {} }), markUnread() {} }) })
      : /history$/.test(subject) ? settingsDraft(subject, opts.attachments[0])
      : opts ? { send: () => { outgoing.push({ to, subject, body, ...opts }); return { moveToTrash: () => trashed.push(to) }; }, deleteDraft() {} }
      : drafts.push({ to, subject, body }),
    sendEmail: (to, subject, body, opts) => outgoing.push({ to, subject, body, ...opts }),
    getThreadById: (id) => threads.find((t) => t.id === id),
    getMessageById: (id) => threads.flatMap((t) => t.messages).find((m) => m.getId() === id),
  },
  People: { People: { Connections: { list: () => ({ connections: [{ names: [{ displayName: "=Ann" }], emailAddresses: [{ value: "Ann@agency.gov" }] }] }) } } },
};
vm.createContext(g);
for (const f of ["script/health.gs", "script/Code.gs"]) vm.runInContext(fs.readFileSync(here(f), "utf8"), g, { filename: f });
g.setup();
const ask = (path, body, key = props.KEY) => JSON.parse(g.doPost({ postData: { contents: JSON.stringify({ key, path, body }) } }).s);

assert.equal(ask("contacts", undefined, "wrong").status, 401);
assert.equal(ask("contacts", undefined, props.TIMER_KEY).status, 401, "the timer key reads nothing");
assert.deepEqual(ask("import", { text: "Email,Name,Type,Lists,Blocked\nann@agency.gov,,Client,Unconfirmed,\ngone@agency.gov,Gone,Client,Clients,\nbob@agency.gov,Bob,Client,Clients,\nstop@x.org,,,,yes" }).added, 4);
assert.deepEqual(ask("tick", undefined, props.TIMER_KEY), { ok: true });
let people = Object.fromEntries(ask("contacts").contacts.map((c) => [c.email, c]));
assert.equal(people["ann@agency.gov"].health, "Confirmed");
assert.deepEqual(people["ann@agency.gov"].lists.split("\n").sort(), ["Active clients", "All", "Clients"]);
assert.deepEqual([people["ann@agency.gov"].talks, people["ann@agency.gov"].waiting], [1, true]);
assert.deepEqual(people["gone@agency.gov"].lists.split("\n").sort(), ["All", "Bouncy"]);
assert.deepEqual(people["bob@agency.gov"].lists.split("\n").sort(), ["All", "Clients", "Marketing"]);
assert.equal(people["stop@x.org"].blocked, true);
// a second look asks only for what is new and changes nothing
searches = []; assert.equal(ask("history", {}).ok, true); assert(searches[0].includes("after:"));
assert.equal(ask("contacts").contacts.find((c) => c.email === "ann@agency.gov").talks, 1);
assert.equal(ask("google", {}).added, 0);
assert.equal(ask("contacts").contacts.find((c) => c.email === "ann@agency.gov").name, "=Ann");
const ann = ask("person?email=Ann%40agency.gov");
assert.deepEqual([ann.total, ann.mail[0].uid, ann.mail[0].out], [2, "m2", false]);
assert.equal(ask("mail?uid=m2").text, "words of m2");
assert.equal(ask("state").script, true);
assert.equal(ask("name", { email: "bob@agency.gov", name: "Robert Lee" }).ok, true);
assert.equal(ask("contacts").contacts.find((c) => c.email === "bob@agency.gov").name, "Robert Lee");
{ const page = fs.readFileSync(here("docs/index.html"), "utf8"), from = page.indexOf("const SHARED = "), guess = new Function(page.slice(from, page.indexOf("const known = ", from)) + "return guessName;")();
  assert.deepEqual(["deborah.archer@x.gov", "j.smith2@x.gov", "mary_jo.van-dyke@x.org", "records.unit@x.gov", "jsmith@x.gov", "info@x.org"].map(guess), ["Deborah Archer", "J. Smith", "Mary Jo Van Dyke", "", "", ""]); }
// A signed-out answer clears the screen and goes home; the caller never gets to draw it.
{
  const page = fs.readFileSync(here("docs/index.html"), "utf8"), from = page.indexOf("async function api("), seen = [];
  const run = new Function("request", "app", "history", "location", "load", "localStorage", "let view = 'person', checked = true, opened = 'x', note = '';" + page.slice(from, page.indexOf("async function request(", from)) + "return { api, view: () => view };");
  const ui = run(async (path) => (path === "state" ? { status: 401 } : path === "person" ? { status: 401, error: "signed out" } : { status: 200 }),
    { replaceChildren: () => seen.push("cleared") }, { replaceState: () => seen.push("address") }, { pathname: "/hmail/" }, () => seen.push("load"), { removeItem: (k) => seen.push("dropped " + k) });
  assert.equal((await ui.api("state")).status, 401); assert.deepEqual(seen, []);
  let drew = false; ui.api("person").then(() => (drew = true));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([seen, ui.view(), drew], [["cleared", "dropped copy", "address", "load"], "home", false]);
}
// The Connect button, and with it the key, is for the owner alone; new keys shut the old ones out.
for (visitor of ["", "stranger@example.org"]) assert(!g.doGet().html && !g.doGet().s.includes(props.KEY), "no key for " + visitor);
visitor = ME;
assert(g.doGet().html.includes("&home=" + encodeURIComponent("https://script.google.com/a/macros/" + ME.split("@")[1] + "/s/x/exec")));
assert(g.doGet().html.includes("&key=" + props.KEY) && g.doGet().html.includes(encodeURIComponent("/macros/s/x/exec")));
{ const old = props.KEY, said = []; g.console.log = (t) => said.push(t); g.setup(); g.newKeys();
  assert.notEqual(props.KEY, old); assert.equal(ask("state", undefined, old).status, 401);
  assert(!said.join().includes(old) && !said.join().includes(props.KEY) && !said.join().includes(props.TIMER_KEY), "keys are never printed"); }
// Only what differs is sent: nothing the second time, and whoever is gone is named.
{
  const page = fs.readFileSync(here("docs/index.html"), "utf8"), from = page.indexOf("const Pharos = (() => {");
  const { Pharos, mark, activation } = new Function(page.slice(from, page.indexOf("// ---- end of the pharos ----", from)) + "return { Pharos, mark, activation };")();
  const all = ask("contacts").contacts, have = Object.fromEntries(all.map((c) => [c.email, mark(c)]));
  assert.deepEqual(ask("contacts", { have }).contacts, []);
  const less = ask("contacts", { have: { ...have, [all[0].email]: "stale", "left@x.org": "1" } });
  assert.deepEqual([less.contacts.map((c) => c.email), less.gone], [[all[0].email], ["left@x.org"]]);
  // The kept log: added to, read newest first, unreadable without the key, and any change to it shows.
  const key = await Pharos.keyFrom("secret");
  let log = await Pharos.append(new Uint8Array(), key, { meta: { n: 1 }, rows: { a: { v: 1 }, b: { v: 1 } } });
  log = await Pharos.append(log, key, { meta: { n: 2 }, rows: { a: { v: 2 }, b: null } });
  const out = await Pharos.fold(log, key);
  assert.deepEqual([out.meta, [...out.rows], out.records], [{ n: 2 }, [["a", { v: 2 }]], 2]);
  await assert.rejects(Pharos.fold(log, await Pharos.keyFrom("other")));
  const bent = log.slice(); bent[20] ^= 1;
  await assert.rejects(Pharos.fold(bent, key), /broken chain/);
  await assert.rejects(Pharos.fold(log.slice(0, -3), key));
  const now = Date.parse("2026-12-22T00:00:00Z");
  assert(activation({ talks: 3, heard: "2026-12-01T00:00:00Z" }, now) > activation({ talks: 30, heard: "2023-01-01T00:00:00Z" }, now));
}
// Everyone is a client unless they are selling to you; a source can be switched off.
{
  const page = fs.readFileSync(here("docs/index.html"), "utf8"), from = page.indexOf("// ---- who is who ----");
  const { classify, switchedOn } = new Function(page.slice(from, page.indexOf("// ---- end of who is who ----", from)) + "return { classify, switchedOn };")();
  const now = Date.parse("2026-12-22T00:00:00Z"), row = (email, more) => ({ email, lists: "All", talks: 0, heard: "", type: "", ...more });
  const rows = [row("a@x.gov", { talks: 2, heard: "2026-10-01" }), row("b@gmail.com"), row("deals@shop.example"), row("c@news.example", { bulk: true }), row("d@news.example", { bulk: true, talks: 1 }), row("e@amazon.com"), row("f@y.org", { type: "Service" })];
  const of = (settings) => classify(rows, settings, now).map((c) => c.type + ":" + c.lists.split("\n").join(","));
  assert.deepEqual(of({}), ["Client:Clients,Active clients", "Client:Clients", "Marketing:Marketing", "Marketing:Marketing", "Client:Clients", "Marketing:Marketing", "Service:"]);
  for (const a of ["rewards@e.delta.com", "x@jetblue.com", "jo@nimbusairlines.com"]) assert.equal(classify([row(a, { talks: 3 })], {}, now)[0].type, "Marketing", a);
  assert.deepEqual(of({ never: ["x.gov"] }).slice(0, 1), ["Marketing:Marketing"]);
  assert.deepEqual(switchedOn([{ sources: "A\nB" }, { sources: "A" }, { sources: "" }], ["A"]).map((c) => c.sources), ["A\nB", ""]);
  assert.equal(ask("import", { text: "new@from.org", source: "Pasted" }).ok, true);
  assert.match(ask("contacts").contacts.find((c) => c.email === "new@from.org").sources, /Pasted/);
  assert.equal(ask("sheet", { url: "https://example.com/x" }).error.length > 0, true);
  assert.equal(ask("settings", { off: ["Google Contacts", "<x>"], never: ["a.com"] }).ok, true);
  assert.deepEqual(ask("contacts").settings, { off: ["Google Contacts"], never: ["a.com"], sheets: [] });
}
// The inbox: who is waiting, and an answer goes to them.
{
  threads[0].messages[1].reply = (text) => replies.push(text);
  const inbox = ask("inbox").threads;
  assert.deepEqual(inbox.map((t) => [t.id, t.waiting]), [["t1", true], ["t2", true], ["t3", true]]);
  assert.equal(inbox[0].email, "ann@agency.gov");
  assert.deepEqual(inbox.map((t) => t.auto), [false, false, true]);
  assert.equal(ask("thread?id=t1").messages[0].out, true);
  assert.equal(ask("thread?id=t1").messages[0].html, "<p>words of m1</p>");
  assert.equal(ask("reply", { id: "t1", text: " " }).error, "Write something first.");
  assert.equal(ask("reply", { id: "t1", text: "On our way." }).ok, true);
  assert.deepEqual(replies, ["On our way."]);
  assert.equal(ask("archive", { id: "t2" }).ok, true);
  assert.deepEqual(archived, ["t2"]);
}
// Sending: nothing goes without the code from the draft, fifty to a message, never twice.
{
  const emails = Array.from({ length: 70 }, (_, i) => "p" + i + "@agency.gov");
  const made = ask("draft", { subject: "Rides", text: "Hello", fromName: "Us", emails: [...emails, "gone@agency.gov", "not an address"] });
  assert.equal(made.count, 70);
  assert.equal(outgoing.length, 0);
  assert.match(ask("send", { id: made.id, code: "1" }).error, /not the PIN/);
  assert.equal(outgoing.length, 0);
  const code = drafts.at(-1).body.match(/PIN (\d{6})/)[1];
  assert.deepEqual([ask("send", { id: made.id, code }).sent, outgoing.length, outgoing[0].bcc.split(",").length, outgoing[0].to], [70, 2, 50, ME]);
  assert.match(outgoing[0].body, /subject=unsubscribe/);
  assert.equal(ask("send", { id: made.id }).sent, 0);
  assert.equal(outgoing.length, 2);
  assert.equal(ask("outbox").campaigns[0].sent, 70);
  const page2 = ask("recipients?id=" + made.id + "&from=50&show=all&q=");
  assert.deepEqual([page2.total, page2.rows.length], [70, 20]);
}
// A list is shared out by what each account may still send.
{
  const page = fs.readFileSync(here("docs/index.html"), "utf8"), from = page.indexOf("function split(");
  const split = new Function(page.slice(from, page.indexOf("// ---- end of sharing out ----", from)) + "return split;")();
  assert.deepEqual(split(Array.from({ length: 16 }, (_, i) => i), [1500, 100]).map((x) => x.length), [15, 1]);
  assert.deepEqual(split([1, 2, 3, 4], [100, 100]).map((x) => x.length), [2, 2]);
}
// The backup comes back exactly as it was sent.
{
  const sealed = "QUJD".repeat(30000);
  assert.equal(ask("keep", { sealed }).ok, true);
  assert.equal(ask("kept").sealed, sealed);
  assert.match(ask("keep", { sealed: "=HYPERLINK(1)" }).error, /cannot/);
}
// Each finished send leaves its data on a message to yourself.
{
  const history = kept.filter((d) => d.getMessage().getSubject() === "DO NOT DELETE - hmail send history");
  assert.equal(history.length, 1, "one draft, rewritten");
  assert.equal(history[0].file.name, "hmail-history.json");
  assert(JSON.parse(history[0].file.data).some((c) => c.people.some((p) => p.status === "sent")));
  assert.equal(trashed.length, outgoing.length, "every sent copy is tidied away");
}
// Settings live in one draft, rewritten in place; it signs what you send, and a script with none reads it back.
{
  assert.equal(ask("profile", { account: "Rides Co", fromName: "Rides", signature: "The Rides team" }).profile.account, "Rides Co");
  ask("settings", { off: ["Older export"], never: [] });
  const mine = () => kept.filter((d) => d.getMessage().getSubject() === "DO NOT DELETE - hmail settings");
  assert.equal(mine().length, 1);
  const writes = mine()[0].writes;
  ask("settings", { off: ["Older export"], never: [] });
  assert.equal(mine()[0].writes, writes);
  delete props.PROFILE; delete props.SETTINGS; delete props.SETTINGS_DRAFT;
  assert.equal(ask("state").profile.fromName, "Rides");
  assert.deepEqual(ask("contacts").settings.off, ["Older export"]);
}
// A scheduled campaign needs its code, waits for its time, goes once, and can be cancelled.
{
  const make = () => ask("draft", { subject: "Later", text: "Hello", emails: ["z1@agency.gov", "z2@agency.gov"], approved: true }).id;
  const soon = new Date(Date.now() + 3600000).toISOString(), before = outgoing.length;
  const coded = ask("draft", { subject: "Coded", text: "Hello", emails: ["z3@agency.gov"] }).id;
  assert.match(ask("schedule", { id: coded, code: "0", when: soon }).error, /PIN/);
  const one = make(), two = make();
  assert.equal(ask("schedule", { id: one, when: soon }).ok, true);
  assert.equal(ask("schedule", { id: two, when: soon }).ok, true);
  assert.equal(triggers.filter((t) => t.getHandlerFunction() === "runDue").length, 1);
  g.runDue(); assert.equal(outgoing.length, before);
  assert.equal(ask("cancel", { id: two }).ok, true);
  assert.match(ask("send", { id: two }).error, /cancelled/);
  const real = Date.now; g.Date = class extends Date { static now() { return real() + 7200000; } };
  g.runDue(); g.runDue();
  g.Date = Date;
  assert.equal(outgoing.length, before + 1);
  assert.equal(ask("outbox").campaigns.find((c) => c.id === one).status, "done");
  assert.equal(triggers.filter((t) => t.getHandlerFunction() === "runDue").length, 0);
}
console.log("script tests passed");

// Tracked mail goes one to a person with a picture of its own; an open is counted once; a daily batch waits for the timer.
{
  const before = outgoing.length, home = "https://script.google.com/a/macros/example.org/s/AKtrack/exec";
  const people = ["a@t.org", "b@t.org", "c@t.org"];
  const made = ask("draft", { subject: "Hello", text: "See [the form](https://example.org/f) <now>\n* one", emails: people, approved: true, track: true, per: 2, home });
  const r = ask("send", { id: made.id });
  assert.deepEqual([r.sent, r.left, r.capped, r.carries], [2, 1, true, true]);
  const mail = outgoing.slice(before);
  assert.deepEqual(mail.map((m) => [m.to, m.bcc]), [["a@t.org", undefined], ["b@t.org", undefined]]);
  assert.match(mail[0].htmlBody, /<a href="https:\/\/example\.org\/f">the form<\/a> &lt;now&gt;<br><ul[^>]*><li[^>]*>one/);
  assert.match(mail[0].body, /the form \(https:\/\/example\.org\/f\)/);
  const marks = mail.map((m) => m.htmlBody.match(/AKtrack\/exec\?o=(m[0-9a-f]{32})/)[1]);
  assert(mail[0].htmlBody.includes("https://script.google.com/macros/s/AKtrack/exec"), "the public address, not the business one");
  assert.notEqual(marks[0], marks[1]);
  const mine = () => ask("outbox").campaigns.find((c) => c.id === made.id);
  assert.equal(mine().opened, 0);
  const list = (show) => ask("recipients?id=" + made.id + "&from=0&show=" + show + "&q=").rows.map((x) => x.email);
  g.doGet({ parameter: { o: marks[0] } }); g.doGet({ parameter: { o: marks[0] } }); g.doGet({ parameter: { o: "=junk" } });
  assert.deepEqual([mine().opened, mine().sent, mine().queued, mine().total], [1, 2, 1, 3]);
  assert.deepEqual([list("opened"), list("unopened"), list("waiting")], [["a@t.org"], ["b@t.org"], ["c@t.org"]]);
  assert.deepEqual([mine().batches[0].sent, mine().batches[0].opened], [2, 1]);
  assert.deepEqual([mine().status, mine().per], ["scheduled", 2]);
  g.runDue(); // still within the day: nothing more goes
  assert.equal(outgoing.length, before + 2);
  assert.equal(ask("cancel", { id: made.id }).ok, true);
}
console.log("tracking tests passed");
// The page's own script has to compile: one missing bracket leaves a blank screen.
for (const [, code] of fs.readFileSync(here("docs/index.html"), "utf8").matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) new Function("return async () => {" + code.replace(/^\s*(import|export)\b.*$/gm, "") + "}");
console.log("page compiles");
// One signature: added once, formatted, after the words; Comic Sans and anything that could run are gone.
{
  const sig = '<div><font face="comic sans ms, sans-serif">Sam Driver</font><img src="https://x.test/logo.png" onerror="x()"><script>x()</script><a href="https://x.test/form">Book</a></div>';
  const saved = ask("profile", { account: "Rides Co", fromName: "Rides", signature: sig }).profile.signature;
  assert(!/comic|onerror|<script/i.test(saved) && saved.includes('face="georgia, sans-serif"'), saved);
  const before = outgoing.length;
  const made = ask("draft", { subject: "Signed", text: "**Hello** and ***joy***", emails: ["s@t.org"], approved: true });
  assert.equal(ask("send", { id: made.id }).sent, 1);
  const m = outgoing[before];
  assert.equal(m.htmlBody.split("Sam Driver").length, 2); assert.equal(m.body.split("Sam Driver").length, 2);
  assert.match(m.htmlBody, /<b>Hello<\/b> and <b><i>joy<\/i><\/b><br><br><div><font/);
  assert.match(m.body, /^Hello and joy\n\nSam Driver/); assert.match(m.body, /Book \(https:\/\/x\.test\/form\)/);
}
console.log("signature test passed");
// The preview is mailed to you, not to the list, and carries the PIN.
{
  const before = outgoing.length, made = ask("draft", { subject: "Held", text: "Hi", emails: ["h@t.org"] }), seen = drafts.at(-1);
  assert.deepEqual([seen.to, seen.subject, outgoing.length], [ME, "[Review] Held", before]);
  assert.match(seen.htmlBody, /NOT SENT YET\. This goes to 1 person after you type the PIN \d{6}/);
  assert.equal(ask("send", { id: made.id, code: seen.body.match(/PIN (\d{6})/)[1] }).sent, 1);
}
console.log("preview test passed");
// The unsubscribe link asks first; the button takes that person off; a stranger cannot reset the keys.
{
  const before = outgoing.length;
  const made = ask("draft", { subject: "Leave", text: "Hi", emails: ["bye@t.org"], approved: true, track: true, home: "https://script.google.com/macros/s/AKtrack/exec" });
  ask("send", { id: made.id });
  const mark = outgoing[before].htmlBody.match(/hyphae\.social\/hmail\/\?u=(m[0-9a-f]{32})&amp;s=AKtrack"[^>]*>Unsubscribe/)[1];
  assert.match(outgoing[before].body, /Unsubscribe: https:\/\/hyphae\.social\/hmail\/\?u=m[0-9a-f]{32}&s=AKtrack/);
  assert.match(g.doGet({ parameter: { u: mark } }).html, /Yes, unsubscribe me/);
  assert(!ask("state").blocked.includes("bye@t.org"), "looking does not unsubscribe");
  assert.match(g.doGet({ parameter: { u: mark, yes: "1" } }).html, /You are unsubscribed/);
  assert(ask("state").blocked.includes("bye@t.org"));
  assert.equal(JSON.parse(g.doGet({ parameter: { u: mark, yes: "1", json: "1" } }).s).ok, true);
  assert.equal(JSON.parse(g.doGet({ parameter: { u: "m" + "0".repeat(32), yes: "1", json: "1" } }).s).ok, false);
  assert.equal(JSON.parse(g.doGet({ parameter: { u: mark, json: "1" } }).s).off, true);
  const write = (subject, date) => threads.push({ id: "rs" + date, messages: [{ ...msg("rs", "Bye <bye@t.org>", ME, date), getSubject: () => subject }] });
  write("resubscribe", "2020-01-01"); ask("recheck", {});
  assert(ask("state").blocked.includes("bye@t.org"), "an email from before they left does not count");
  write("resubscribe", "2100-01-01"); ask("recheck", {});
  assert(!ask("state").blocked.includes("bye@t.org"), "their own email puts them back");
  threads.splice(-2);
  const key = props.KEY; visitor = ""; g.newKeys(); assert.equal(props.KEY, key);
}
console.log("unsubscribe test passed");
// A formatted message is sent as written, with a plain copy made from it, and nothing that could run.
{
  const before = outgoing.length;
  const made = ask("draft", { subject: "Rich", html: '<div><b>Hi</b> <a href="https://x.test/f">form</a></div><ul><li>one</li></ul><script>x()</script><img src="https://x.test/a.png" onerror="y()">', emails: ["r@t.org"], approved: true });
  assert.equal(ask("send", { id: made.id }).sent, 1);
  const m = outgoing[before];
  assert.match(m.htmlBody, /<b>Hi<\/b> <a href="https:\/\/x\.test\/f">form<\/a><\/div><ul><li>one<\/li><\/ul><img src="https:\/\/x\.test\/a\.png" style="max-width:100%;height:auto;">/);
  assert.match(m.body, /^Hi form \(https:\/\/x\.test\/f\)\n+\u2022 one/);
  assert(!/script|onerror/.test(m.htmlBody));
}
console.log("rich message test passed");
// Nobody on the do-not-email list is added or written to, whether given as a name, an address or a domain.
{
  ask("block", { emails: "Jo Q. Public\n@nope.example\nexact@t.org\nab" });
  assert.deepEqual(ask("state").never.slice(-3), ["jo q. public", "@nope.example", "exact@t.org"]);
  ask("import", { text: "Email,Name\njoqpublic@a.org,\nx@b.org,Jo Q Public\ny@mail.nope.example,\nexact@t.org,\nfine@t.org,Fine Person" });
  const emails = ask("contacts").contacts.map((c) => c.email);
  assert(emails.includes("fine@t.org"));
  for (const e of ["joqpublic@a.org", "x@b.org", "y@mail.nope.example", "exact@t.org"]) assert(!emails.includes(e), e + " was added");
  assert.match(ask("draft", { subject: "N", text: "Hi", emails: ["jo.q.public@c.org", "z@nope.example"], approved: true }).error, /Nobody/);
  ask("block", { emails: "@nope.example", remove: true });
  assert(!ask("state").never.includes("@nope.example"));
}
console.log("do-not-email test passed");
// What comes back is told apart: a bounce takes the address off the list, an auto-reply is not an open.
{
  const made = ask("draft", { subject: "Winter news", text: "Hi", emails: ["dead@t.org", "away@t.org", "keen@t.org", "quiet@t.org"], approved: true, track: true });
  ask("import", { text: "Email,Name,Type,Lists\ndead@t.org,,Client,Clients" });
  ask("send", { id: made.id });
  const later = new Date(Date.now() + 60000).toISOString(), before = threads.length;
  const back = (from, subject, extra = {}) => threads.push({ id: "b" + threads.length, getId() { return this.id; }, messages: [{ ...msg("b" + threads.length, from, ME, later, extra), getSubject: () => subject }] });
  back("mailer-daemon@googlemail.com", "Delivery Status Notification", { raw: "Final-Recipient: rfc822; dead@t.org\r\nStatus: 5.1.1\r\n" });
  back("away@t.org", "Automatic reply: Winter news", { "Auto-Submitted": "auto-replied" });
  back("Keen <keen@t.org>", "Re: Winter news");
  assert.equal(ask("watch", {}).ok, true);
  assert.equal(triggers.filter((t) => t.getHandlerFunction() === "watch").length, 1, "on while sending, and only one");
  const c = ask("outbox").campaigns.find((x) => x.id === made.id);
  assert.deepEqual([c.sent, c.bounced, c.ooo, c.replied, c.opened], [4, 1, 1, 1, 0]);
  assert.deepEqual(ask("recipients?id=" + made.id + "&from=0&show=ooo&q=").rows.map((x) => x.email), ["away@t.org"]);
  const dead = ask("contacts").contacts.find((x) => x.email === "dead@t.org");
  assert(dead.lists.includes("Bouncy") && !dead.lists.split("\n").includes("Clients"), "off the list");
  assert.match(ask("draft", { subject: "Again", text: "Hi", emails: ["dead@t.org"], approved: true }).error, /Nobody/);
  assert.deepEqual([...new Set(cleared.filter((id) => id.startsWith("b")))].sort(), ["b" + before, "b" + (before + 1)].sort(), "the bounce and the auto-reply, not the person");
  threads.splice(before);
}
console.log("came-back test passed");
// When Gmail refuses one-at-a-time sends for the day, the rest go fifty to a message, hidden from each other.
{
  const many = Array.from({ length: 60 }, (_, i) => "p" + i + "@q.org");
  const made = ask("draft", { subject: "Limit", text: "Hi", emails: many, approved: true, track: true });
  const real = g.GmailApp.createDraft;
  g.GmailApp.createDraft = (to, ...rest) => { if (to !== ME) throw new Error("Service invoked too many times for one day: premium gmail."); return real(to, ...rest); };
  const before = outgoing.length, out = ask("send", { id: made.id });
  g.GmailApp.createDraft = real;
  assert.deepEqual([out.ok, out.sent, out.left], [true, 60, 0]);
  const gone = outgoing.slice(before);
  assert.deepEqual(gone.map((m) => m.bcc.split(",").length), [50, 10]);
  assert(!gone[0].htmlBody.includes("?o="), "no tracking picture");
}
{
  const made = ask("draft", { subject: "Hidden", text: "Hi", emails: Array.from({ length: 500 }, (_, i) => "h" + i + "@q.org"), approved: true, track: true });
  const before = outgoing.length, out = ask("send", { id: made.id, hidden: true });
  assert.equal(out.ok, true);
  assert.deepEqual(outgoing.slice(before).map((m) => m.bcc.split(",").length), Array(10).fill(50));
}
console.log("limit fallback test passed");
{
  const made = ask("draft", { subject: "By hand", text: "Hi", emails: ["one@q.org", "two@q.org"], approved: true, track: true });
  const got = ask("hand", { id: made.id });
  assert.deepEqual(got.emails, ["one@q.org", "two@q.org"]);
  assert.match(got.html, /Unsubscribe/);
  assert.equal(ask("marksent", { id: made.id, emails: got.emails }).count, 2);
  assert.equal(ask("outbox").campaigns.find((c) => c.id === made.id).queued, 0);
  // Gmail refused the group after all: it goes back to waiting, and nothing is set to send itself.
  assert.equal(ask("notsent", { id: made.id, like: "nobody@q.org" }).ok, undefined);
  assert.equal(ask("notsent", { id: made.id, like: "two@q.org" }).count, 2);
  const after = ask("outbox").campaigns.find((c) => c.id === made.id);
  assert.deepEqual([after.queued, after.status], [2, "approved"]);
}
console.log("by hand test passed");

// hmail as a Google Script. Your mail and contacts stay in your own Google account: this runs inside it,
// keeps its tables in a spreadsheet in your Drive, and answers only to someone holding your key.
var SITE = 'https://scores-patch-points.github.io/hmail/';
var SHEETS = {
  Contacts: ['email', 'name', 'type', 'lists', 'blocked', 'health', 'last heard', 'conversations', 'sources'],
  Traces: ['email', 'kind', 'at'],
  Threads: ['thread', 'email', 'mine', 'theirs'],
  Campaigns: ['id', 'at', 'subject', 'text', 'fromName', 'code', 'status', 'when', 'track', 'per', 'sig', 'review', 'html'],
  Sends: ['campaign', 'email', 'status', 'at', 'mark'],
  Opens: ['mark', 'at'],
  Replies: ['email', 'kind', 'at'],
  Kept: ['part']
};
var BUDGET = 25000; // a request from the website stays short; the next one carries on

/** Run this once from the editor, then deploy as a web app. It never prints a key. */
function setup() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('KEY')) p.setProperty('KEY', secret_());
  if (!p.getProperty('TIMER_KEY')) p.setProperty('TIMER_KEY', secret_());
  console.log('Your data: ' + book_().getUrl());
  console.log('Next: deploy as a web app, then open its address while signed in to this account and press Connect.');
}
/** Throws the old keys away. Anything connected has to connect again. */
function newKeys() {
  if (Session.getActiveUser().getEmail().toLowerCase() !== me_()) return;
  var p = PropertiesService.getScriptProperties();
  p.setProperty('KEY', secret_());
  p.setProperty('TIMER_KEY', secret_());
  console.log('New keys made.');
}
function secret_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }

// Only you, signed in to Google, get the Connect button. It carries the key to the website after the #, so it is
// never shown, typed or copied, and no server receives it. Everyone else is told nothing.
// The unseen picture in a tracked message asks for this address when the message is opened. Anyone may ask; all it can do is add a line.
function opened_(mark) {
  if (/^m[0-9a-f]{32}$/.test(mark)) tab_('Opens').appendRow([mark, 't' + new Date().toISOString()]);
  return ContentService.createTextOutput('');
}
function doGet(e) {
  if (e && e.parameter && e.parameter.o) return opened_(String(e.parameter.o));
  if (e && e.parameter && e.parameter.u) return leave_(String(e.parameter.u), e.parameter.yes === '1', e.parameter.json === '1');
  var who = Session.getActiveUser().getEmail().toLowerCase(), key = PropertiesService.getScriptProperties().getProperty('KEY');
  var id = (String(ScriptApp.getService().getUrl()).match(/\/s\/([\w-]+)\/exec$/) || [])[1];
  // The owner's first visit does the setting up, so nothing has to be run from the editor.
  if (who && who === me_() && !key) { setup(); key = PropertiesService.getScriptProperties().getProperty('KEY'); }
  if (!who || who !== me_() || !key || !id) return out_({ ok: true, hmail: true });
  var link = SITE + '#connect=' + encodeURIComponent('https://script.google.com/macros/s/' + id + '/exec') + '&key=' + key;
  // A business account needs its domain in the address, or a browser with several accounts cannot open it.
  var domain = who.split('@')[1], home = 'https://script.google.com' + (/^(gmail|googlemail)\.com$/.test(domain) ? '/macros' : '/a/macros/' + domain) + '/s/' + id + '/exec';
  link += '&home=' + encodeURIComponent(home);
  return HtmlService.createHtmlOutput('<body style="font:16px system-ui;text-align:center;padding:4em"><h2>Signed in as ' + who.replace(/[<>&"]/g, '') + '</h2>' +
    '<a href="' + link + '" target="_top" style="display:inline-block;padding:.8em 1.6em;background:#7c2cf0;color:#fff;border-radius:8px;text-decoration:none">Continue to hmail</a></body>').setTitle('hmail');
}
function doPost(e) {
  var p = PropertiesService.getScriptProperties(), ask;
  try { ask = JSON.parse(e.postData.contents); } catch (err) { return out_({ status: 400, error: 'Bad request' }); }
  var path = String(ask.path || ''), name = path.split('?')[0];
  // The timer's key starts a run and is told nothing but that it did.
  if (name === 'tick' && ask.key && ask.key === p.getProperty('TIMER_KEY')) { locked_(function () { sync_(BUDGET); }); return out_({ ok: true }); }
  if (!ask.key || ask.key !== p.getProperty('KEY')) return out_({ status: 401, error: 'That key was not accepted.' });
  try {
    var query = {};
    (path.split('?')[1] || '').split('&').filter(String).forEach(function (kv) { var i = kv.indexOf('='); query[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    var writes = ['history', 'google', 'import', 'list', 'block', 'recheck', 'name', 'settings', 'sheet', 'draft', 'send', 'keep', 'profile', 'schedule', 'cancel', 'watch', 'requeue', 'hand', 'marksent', 'notsent'].indexOf(name) >= 0;
    var run = function () { return route_(name, query, ask.body || {}); };
    return out_(writes ? locked_(run) : run());
  } catch (err) { return out_({ status: 500, error: String(err.message || err) }); }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function locked_(f) { var lock = LockService.getScriptLock(); lock.waitLock(180000); try { return f(); } finally { lock.releaseLock(); } }

function route_(name, query, body) {
  if (name === 'state') return state_();
  if (name === 'contacts') return changes_(contacts_(), body.have);
  if (name === 'person') return person_(String(query.email || '').toLowerCase(), Number(query.before) || 0);
  if (name === 'draft') return draft_(body);
  if (name === 'keep') return keep_(body);
  if (name === 'kept') return kept_();
  if (name === 'profile') return setProfile_(body);
  if (name === 'schedule') return schedule_(body);
  if (name === 'cancel') return cancel_(String(body.id || ''));
  if (name === 'send') return send_(String(body.id || ''), String(body.code || ''), !!body.hidden);
  if (name === 'outbox') {
    // Opens that have arrived since the history was last written are added to it.
    if (String(tab_('Opens').getLastRow()) !== (PropertiesService.getScriptProperties().getProperty('OPENS_KEPT') || String(tab_('Opens').getLastRow()))) locked_(history_);
    return outbox_();
  }
  if (name === 'recipients') return recipients_(query);
  if (name === 'inbox') return inbox_(Number(query.from) || 0);
  if (name === 'thread') return thread_(String(query.id || ''), query.seen === '1');
  if (name === 'reply') return reply_(String(body.id || ''), String(body.text || ''), !!body.all);
  if (name === 'archive') return archive_(String(body.id || ''));
  if (name === 'mail') return message_(String(query.uid || ''));
  if (name === 'history') { var synced = sync_(BUDGET); reread_(); return synced; }
  if (name === 'sheet') return sheet_(body);
  if (name === 'google') return google_();
  if (name === 'import') return import_(String(body.text || ''), String(body.source || '').slice(0, 160));
  if (name === 'list') return list_(String(body.name || '').trim(), body.emails || [], !!body.remove);
  if (name === 'block') return block_(String(body.emails || ''), !!body.remove);
  if (name === 'watch') {
    var now = sending_();
    if (!now.pace) { stopWatching_(); return { ok: true, idle: true }; }
    keepWatching_(now.pace, true); watch_(); return { ok: true, cleared: clear_() };
  }
  if (name === 'hand') return hand_(String(body.id || ''), Number(body.drafts) || 0);
  if (name === 'marksent') return marksent_(String(body.id || ''), body.emails || []);
  if (name === 'notsent') return notsent_(String(body.id || ''), String(body.like || ''));
  if (name === 'requeue') return requeue_(String(body.id || ''));
  if (name === 'recheck') { unsubscribed_(); return { ok: true }; }
  if (name === 'settings') return settings_(body);
  if (name === 'name') return name_(String(body.email || ''), String(body.name || '').trim());
  if (name === 'logout' || name === 'allowance') return { ok: true };
  return { status: 404, error: 'Not available in the Google Script version yet.' };
}

// ---- the spreadsheet ----
function book_() {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('BOOK');
  if (id) return SpreadsheetApp.openById(id);
  var book = SpreadsheetApp.create('hmail data');
  p.setProperty('BOOK', book.getId());
  Object.keys(SHEETS).forEach(function (n) { book.insertSheet(n).getRange(1, 1, 1, SHEETS[n].length).setValues([SHEETS[n]]); });
  var first = book.getSheetByName('Sheet1');
  if (first) book.deleteSheet(first);
  return book;
}
function read_(name) {
  var rows = tab_(name).getDataRange().getValues(), head = SHEETS[name];
  return rows.slice(1).map(function (r) { var o = {}; head.forEach(function (h, i) { o[h] = String(r[i] === undefined || r[i] === null ? '' : r[i]); }); return o; });
}
// Rewrites only the stretch of rows that changed, so a long list is not written out again after every few messages.
function patch_(name, list, changed) {
  if (!changed.length) return;
  var head = SHEETS[name], a = list.indexOf(changed[0]), b = list.indexOf(changed[changed.length - 1]);
  tab_(name).getRange(a + 2, 1, b - a + 1, head.length).setNumberFormat('@').setValues(list.slice(a, b + 1).map(function (o) { return head.map(function (h) { return safe_(o[h]); }); }));
}
// A cell that begins like a formula is kept as plain words.
function safe_(v) { var s = String(v === undefined || v === null ? '' : v); return /^[=+\-@]/.test(s) ? "'" + s : s; }
function write_(name, list) {
  var sheet = tab_(name), head = SHEETS[name], old = sheet.getLastRow();
  var rows = list.map(function (o) { return head.map(function (h) { return safe_(o[h]); }); });
  if (rows.length) sheet.getRange(2, 1, rows.length, head.length).setNumberFormat('@').setValues(rows);
  if (old > rows.length + 1) sheet.getRange(rows.length + 2, 1, old - rows.length - 1, head.length).clearContent();
}

// ---- reading mail ----
function addresses_(s) { return (String(s || '').match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g) || []).map(function (a) { return a.toLowerCase().replace(/\.+$/, ''); }); }
function bounces_(message) {
  var out = {}, m, re = /Final-Recipient:\s*rfc822;\s*(\S+)[\s\S]{0,400}?Status:\s*([45]\.\d+\.\d+)/gi;
  while ((m = re.exec(message))) out[m[1].toLowerCase().replace(/[<>]/g, '')] = m[2];
  addresses_((message.match(/^X-Failed-Recipients:(.*)$/im) || [])[1]).forEach(function (a) { if (!out[a]) out[a] = (message.match(/\b[45]\.\d\.\d+\b/) || ['5.0.0'])[0]; });
  return Object.keys(out).map(function (a) { return [a, out[a].indexOf('5.7') === 0 ? 'blocked' : out[a].charAt(0) === '5' ? 'bounce' : 'soft']; });
}
function me_() { return Session.getEffectiveUser().getEmail().toLowerCase(); }

function note_(traces, threads, thread, message, me) {
  var at = message.getDate().toISOString(), from = addresses_(message.getFrom()).pop();
  if (!from) return;
  if (from === me) {
    addresses_(message.getTo() + ',' + message.getCc()).forEach(function (to) { if (to !== me) latest_(threads, thread, to, 'mine', at); });
    return;
  }
  if (/^(mailer-daemon|postmaster)@/.test(from)) {
    bounces_(message.getRawContent().slice(0, 30000)).forEach(function (b) { newer_(traces, b[0], b[1], at); });
    return;
  }
  var auto = message.getHeader('Auto-Submitted');
  if (auto && !/^no/i.test(auto)) return newer_(traces, from, 'auto', at);
  if (message.getHeader('List-Unsubscribe')) newer_(traces, from, 'bulk', at);
  newer_(traces, from, 'reply', at);
  latest_(threads, thread, from, 'theirs', at);
}
function newer_(traces, email, kind, at) { var k = email + ' ' + kind; if (!traces[k] || traces[k].at < at) traces[k] = { email: email, kind: kind, at: at }; }
function latest_(threads, thread, email, side, at) {
  var k = thread + ' ' + email, row = threads[k] || (threads[k] = { thread: thread, email: email, mine: '', theirs: '' });
  if (row[side] < at) row[side] = at;
}

/** Works back through everything once; after that only what is new. Reading a message twice changes nothing. */
function sync_(budget) {
  var p = PropertiesService.getScriptProperties(), started = Date.now(), me = me_();
  var mark = JSON.parse(p.getProperty('SYNC') || '{"offset":0,"done":false,"since":0,"began":0}');
  if (mark.v !== 2) mark = { offset: 0, done: false, since: 0, began: 0, v: 2 };
  var traces = {}, threads = {}, more = false, read = 0;
  read_('Traces').forEach(function (r) { traces[r.email + ' ' + r.kind] = r; });
  read_('Threads').forEach(function (r) { threads[r.thread + ' ' + r.email] = r; });
  try {
    if (!mark.began) mark.began = Math.floor(Date.now() / 1000);
    var query = mark.done ? '-in:chats after:' + (mark.since - 3600) : '-in:chats';
    var offset = mark.offset;
    for (;;) {
      var found = GmailApp.search(query, offset, 50);
      var all = found.length ? GmailApp.getMessagesForThreads(found) : [];
      all.forEach(function (messages, i) {
        var id = found[i].getId();
        messages.forEach(function (m) { if (!m.isDraft()) { note_(traces, threads, id, m, me); read++; } });
      });
      offset += found.length;
      if (found.length < 50) { mark = { offset: 0, done: true, since: mark.began, began: 0, v: 2 }; break; }
      if (Date.now() - started > budget) { mark.offset = offset; more = true; break; }
    }
  } catch (err) {
    p.setProperty('SYNC_ERROR', String(err.message || err));
    return { ok: false, error: String(err.message || err) };
  }
  if (read) {
    write_('Traces', values_(traces));
    write_('Threads', values_(threads));
    sort_(traces, threads);
  }
  p.setProperty('SYNC', JSON.stringify(mark));
  p.setProperty('SYNC_AT', new Date().toISOString());
  p.setProperty('SYNC_MORE', more ? '1' : '');
  p.deleteProperty('SYNC_ERROR');
  return { ok: true, more: more };
}
function values_(o) { return Object.keys(o).map(function (k) { return o[k]; }); }

// ---- sorting people ----
function lists_(c) { return String(c.lists || '').split(';').map(function (s) { return s.trim(); }).filter(String); }
function measures_(threads) {
  var out = {}, recent = new Date(Date.now() - 30 * 864e5).toISOString();
  values_(threads).forEach(function (t) {
    var m = out[t.email] || (out[t.email] = { talks: 0, heard: '', mine: '' });
    if (t.mine && t.theirs) m.talks++;
    if (t.theirs > m.heard) m.heard = t.theirs;
    if (t.mine > m.mine) m.mine = t.mine;
  });
  Object.keys(out).forEach(function (e) { out[e].waiting = out[e].heard > out[e].mine && out[e].heard >= recent; });
  return out;
}
function sort_(traces, threads) {
  var people = read_('Contacts'), rows = values_(traces), measured = measures_(threads);
  var found = judge(rows, people.map(function (c) { return c.email; }), Date.now());
  var active = new Date(Date.now() - 1095 * 864e5).toISOString();
  people.forEach(function (c) {
    var e = c.email.toLowerCase(), h = found.get(c.email), m = measured[e] || { talks: 0, heard: '' };
    var lists = {};
    lists_(c).forEach(function (l) { lists[l] = true; });
    if (h.state === 'Bouncy') { delete lists.Clients; delete lists.Unconfirmed; lists.Bouncy = true; }
    else {
      if (lists.Bouncy && c.type === 'Client') lists.Clients = true;
      delete lists.Bouncy;
      if (lists.Unconfirmed && h.state === 'Confirmed') { delete lists.Unconfirmed; lists.Clients = true; if (!c.type) c.type = 'Client'; }
    }
    delete lists['Active clients']; delete lists.Marketing;
    if (lists.Clients) lists[traces[e + ' reply'] && traces[e + ' reply'].at >= active ? 'Active clients' : 'Marketing'] = true;
    c.lists = Object.keys(lists).join(';');
    c.health = h.state; c['last heard'] = m.heard.slice(0, 10); c.conversations = String(m.talks);
  });
  write_('Contacts', people);
}

// ---- what the website asks for ----
function state_() {
  var p = PropertiesService.getScriptProperties();
  return { status: 200, script: true, sender: me_(), schedules: true, fromName: me_(), profile: profile_(), cap: cap_(), today: today_(), checked: true, campaigns: [], review: null, brand: null, template: null, highlevel: null,
    sheet: book_().getUrl(), never: never_(), blocked: read_('Contacts').filter(function (c) { return c.blocked; }).map(function (c) { return c.email; }).concat(never_().filter(function (x) { return x.indexOf('@') > 0; })).filter(function (e, at, all) { return all.indexOf(e) === at; }).sort() };
}
function contacts_() {
  var barred = barred_(never_());
  var p = PropertiesService.getScriptProperties(), traces = {}, threads = {};
  read_('Traces').forEach(function (r) { traces[r.email + ' ' + r.kind] = r; });
  read_('Threads').forEach(function (r) { threads[r.thread + ' ' + r.email] = r; });
  var people = read_('Contacts'), measured = measures_(threads);
  var found = judge(values_(traces), people.map(function (c) { return c.email; }), Date.now());
  return {
    history: p.getProperty('SYNC_AT') ? { at: p.getProperty('SYNC_AT'), more: !!p.getProperty('SYNC_MORE') } : null,
    historyError: p.getProperty('SYNC_ERROR'), settings: saved_(), linked: false, synced: null, google: p.getProperty('GOOGLE_AT'), googleError: null,
    contacts: people.map(function (c) {
      var h = found.get(c.email), m = measured[c.email.toLowerCase()] || { talks: 0, heard: '', waiting: false };
      return { email: c.email, name: c.name, type: c.type, blocked: !!c.blocked || barred(c.email, c.name), lists: lists_(c).join('\n'), health: h.state, why: h.why, talks: m.talks, heard: m.heard, waiting: m.waiting, bulk: !!traces[c.email.toLowerCase() + ' bulk'],
        sources: sources_(c).concat(measured[c.email.toLowerCase()] ? 'Mail: ' + me_() : []).join('\n') };
    })
  };
}
// Only the rows whose mark differs from the one the website holds, and the addresses that are gone.
function mark_(row) { var h = 2166136261, s = JSON.stringify(row); for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); }
function changes_(out, have) {
  if (!have) return out;
  var here = {};
  out.contacts = out.contacts.filter(function (c) { here[c.email] = true; return have[c.email] !== mark_(c); });
  out.gone = Object.keys(have).filter(function (e) { return !here[e]; });
  return out;
}
function person_(email, before) {
  if (!/^[^\s"\\(){}<>]+@[^\s"\\(){}<>]+$/.test(email)) return { error: 'That is not an address.' };
  var me = me_(), all = [];
  var threads = GmailApp.search('from:' + email + ' OR to:' + email + ' OR cc:' + email, before, 20);
  (threads.length ? GmailApp.getMessagesForThreads(threads) : []).forEach(function (messages) {
    messages.forEach(function (m) {
      if (m.isDraft() || (addresses_(m.getFrom() + ',' + m.getTo() + ',' + m.getCc()).indexOf(email) < 0)) return;
      all.push({ uid: m.getId(), at: m.getDate().toISOString(), from: m.getFrom(), to: m.getTo(), subject: m.getSubject() || '(no subject)', out: addresses_(m.getFrom()).indexOf(me) >= 0 });
    });
  });
  all.sort(function (a, b) { return b.at.localeCompare(a.at); });
  var c = read_('Contacts').filter(function (x) { return x.email.toLowerCase() === email; })[0];
  if (c) {
    var traces = read_('Traces').filter(function (r) { return r.email === email; }), mine = {};
    read_('Threads').forEach(function (r) { if (r.email === email) mine[r.thread] = r; });
    var h = judge(traces, [c.email], Date.now()).get(c.email), m = measures_(mine)[email] || { talks: 0, heard: '', waiting: false };
    c = { email: c.email, name: c.name, type: c.type, lists: lists_(c).join('\n'), health: h.state, why: h.why, talks: m.talks, heard: m.heard, waiting: m.waiting };
  }
  return { email: email, contact: c ? { email: c.email, name: c.name, type: c.type, lists: c.lists } : null, state: c && c.health, why: c && c.why,
    talks: c ? c.talks : 0, heard: c ? c.heard : '', waiting: c ? c.waiting : false, sends: [], mail: all, total: all.length,
    // "before" is how many conversations have been shown; the website passes back the last one's number.
    more: threads.length === 20, next: before + threads.length };
}
function message_(id) {
  var m = GmailApp.getMessageById(id);
  if (!m) return { error: 'That message is gone.' };
  return { text: m.getPlainBody().slice(0, 40000), files: m.getAttachments({ includeInlineImages: false }).map(function (a) { return a.getName(); }) };
}

// ---- the inbox ----
function inbox_(from) {
  var me = me_(), threads = GmailApp.search('in:inbox', from, 30), all = threads.length ? GmailApp.getMessagesForThreads(threads) : [];
  return { more: threads.length === 30, next: from + threads.length, threads: threads.map(function (t, i) {
    var messages = all[i].filter(function (m) { return !m.isDraft(); });
    if (!messages.length) return null;
    var last = messages[messages.length - 1], mine = addresses_(last.getFrom()).indexOf(me) >= 0;
    var who = mine ? last.getTo() : last.getFrom();
    return { id: t.getId(), who: who, email: addresses_(who).filter(function (a) { return a !== me; })[0] || me, subject: last.getSubject() || '(no subject)', at: last.getDate().toISOString(),
      snippet: last.getPlainBody().slice(0, 300).replace(/\s+/g, ' ').slice(0, 140), unread: t.isUnread(), waiting: !mine, count: messages.length,
      // Sent by a machine or to a mailing list, in a conversation you never wrote in: nobody is waiting for an answer.
      auto: !messages.some(function (m) { return addresses_(m.getFrom()).indexOf(me) >= 0; }) && !!(last.getHeader('List-Unsubscribe') || last.getHeader('List-Id') || /bulk|list|junk/i.test(last.getHeader('Precedence')) || /auto-/i.test(last.getHeader('Auto-Submitted'))) };
  }).filter(Boolean) };
}
// Opening a conversation marks it read, as Gmail does; reading ahead does not.
function thread_(id, seen) {
  var t = GmailApp.getThreadById(id), me = me_();
  if (!t) return { error: 'That conversation is gone.' };
  if (seen && t.isUnread()) t.markRead();
  return { id: id, messages: t.getMessages().filter(function (m) { return !m.isDraft(); }).slice(-30).map(function (m) {
    return { from: m.getFrom(), to: m.getTo(), cc: m.getCc(), at: m.getDate().toISOString(), out: addresses_(m.getFrom()).indexOf(me) >= 0, subject: m.getSubject() || '(no subject)',
      html: m.getBody().slice(0, 150000), files: m.getAttachments({ includeInlineImages: false }).map(function (a) { return a.getName(); }) };
  }) };
}
// The answer goes to whoever wrote last, never back to yourself.
function reply_(id, text, all) {
  if (!text.trim()) return { error: 'Write something first.' };
  var t = GmailApp.getThreadById(id), me = me_();
  if (!t) return { error: 'That conversation is gone.' };
  var theirs = t.getMessages().filter(function (m) { return !m.isDraft() && addresses_(m.getFrom()).indexOf(me) < 0; });
  if (!theirs.length) return { error: 'Nobody has written to you in this conversation yet.' };
  theirs[theirs.length - 1][all ? 'replyAll' : 'reply'](text.slice(0, 20000));
  return { ok: true };
}
function archive_(id) {
  var t = GmailApp.getThreadById(id);
  if (!t) return { error: 'That conversation is gone.' };
  t.moveToArchive();
  return { ok: true };
}

// ---- contacts in ----
function key_(email) {
  var at = email.trim().toLowerCase().split('@');
  return at[1] === 'gmail.com' || at[1] === 'googlemail.com' ? at[0].split('+')[0].replace(/\./g, '') + '@gmail.com' : at[0] + '@' + at[1];
}
function merge_(incoming) {
  var people = read_('Contacts'), byKey = {}, added = 0;
  people.forEach(function (c) { byKey[key_(c.email)] = c; });
  var barred = barred_(never_());
  incoming.forEach(function (n) {
    var k = key_(n.email), c = byKey[k];
    if (!c && barred(n.email, n.name)) return;
    if (!c) { c = byKey[k] = { email: n.email.toLowerCase(), name: '', type: '', lists: 'All', blocked: '' }; people.push(c); added++; }
    if (n.name) c.name = n.name;
    if (n.type) c.type = n.type;
    if (n.blocked) c.blocked = 'yes';
    if (n.source) { var from = {}; sources_(c).concat(n.source).forEach(function (x) { from[x] = true; }); c.sources = Object.keys(from).join(';'); }
    if (n.lists) { var all = {}; lists_(c).concat(lists_(n)).forEach(function (l) { all[l] = true; }); c.lists = Object.keys(all).join(';'); }
  });
  write_('Contacts', people);
  return { ok: true, found: incoming.length, added: added };
}
/** A file with an Email column (and Name, Type, Lists, Blocked), or just addresses. */
function import_(text, source) {
  return rows_(Utilities.parseCsv(text.replace(/^\ufeff/, '')), source, text);
}
function rows_(rows, source, text) {
  var head = (rows[0] || []).map(function (h) { return h.trim().toLowerCase(); });
  if (head.indexOf('email') < 0) return merge_(addresses_(text).map(function (e) { return { email: e, source: source }; }));
  var col = function (r, n) { var i = head.indexOf(n); return i < 0 ? '' : String(r[i] || '').trim(); };
  var body = rows.slice(1).filter(function (r) { return /@/.test(col(r, 'email')); });
  // History from elsewhere (another mailbox, an earlier tool): when they last wrote, when mail to them bounced.
  var traces = {}, any = false;
  read_('Traces').forEach(function (t) { traces[t.email + ' ' + t.kind] = t; });
  body.forEach(function (r) {
    [['wrote', 'reply'], ['bounced', 'bounce']].forEach(function (k) {
      if (col(r, k[0])) { newer_(traces, col(r, 'email').toLowerCase(), k[1], col(r, k[0])); any = true; }
    });
  });
  if (any) write_('Traces', values_(traces));
  var out = merge_(body.map(function (r) { return { email: col(r, 'email'), name: col(r, 'name'), type: col(r, 'type'), lists: col(r, 'lists'), blocked: col(r, 'blocked'), source: col(r, 'source') || source }; }));
  if (any) { var threads = {}; read_('Threads').forEach(function (t) { threads[t.thread + ' ' + t.email] = t; }); sort_(traces, threads); }
  return out;
}
/** Everyone in this account's Google Contacts. */
function google_() {
  var people = [], token = '';
  do {
    var page = People.People.Connections.list('people/me', { personFields: 'names,emailAddresses', pageSize: 1000, pageToken: token });
    (page.connections || []).forEach(function (c) {
      var name = c.names && c.names[0] ? c.names[0].displayName : '';
      (c.emailAddresses || []).forEach(function (e) { if (/@/.test(e.value || '')) people.push({ email: e.value, name: name, source: 'Google Contacts' }); });
    });
    token = page.nextPageToken;
  } while (token);
  var out = merge_(people);
  PropertiesService.getScriptProperties().setProperty('GOOGLE_AT', new Date().toISOString());
  return out;
}
function list_(name, emails, remove) {
  if (!name || /[;\n]/.test(name)) return { error: 'Give the list a plain name.' };
  var want = {}, people = read_('Contacts');
  emails.forEach(function (e) { want[String(e).toLowerCase()] = true; });
  var barred = barred_(never_());
  people.forEach(function (c) {
    if (!want[c.email.toLowerCase()] || (!remove && barred(c.email, c.name))) return;
    var lists = lists_(c).filter(function (l) { return l !== name; });
    if (!remove) lists.push(name);
    c.lists = lists.join(';');
  });
  write_('Contacts', people);
  return { ok: true };
}
// The do-not-email list holds addresses, @domains and names. Nobody on it is added, put on a list or written to.
function block_(text, remove) {
  var had = never_(), next = had.slice();
  String(text).split(/[\n,;]+/).forEach(function (line) {
    var found = /\S@/.test(line) ? addresses_(line) : [line.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120)];
    found.forEach(function (entry) {
      // A name needs three letters or more, so a stray initial cannot silence half the list.
      if (remove) next = next.filter(function (x) { return x !== entry; });
      else if (entry.replace(/[^a-z0-9\u00c0-\u024f]/g, '').length >= 3 && next.indexOf(entry) < 0) next.push(entry);
    });
  });
  if (next.join('\n') !== had.join('\n')) {
    PropertiesService.getScriptProperties().setProperty('NEVER', JSON.stringify(next));
    keepSettings_(profile_(), saved_());
  }
  return { ok: true, never: next };
}
function never_() { restore_(); return JSON.parse(PropertiesService.getScriptProperties().getProperty('NEVER') || '[]'); }
function words_apart_(s) { return ' ' + String(s || '').toLowerCase().replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ').trim() + ' '; }
function barred_(list) {
  var rules = list.map(function (entry) {
    if (entry.charAt(0) === '@' || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(entry)) {
      var domain = entry.replace(/^@/, '');
      return function (email) { var at = email.split('@')[1] || ''; return at === domain || at.slice(-domain.length - 1) === '.' + domain; };
    }
    if (entry.indexOf('@') > 0) return function (email) { return key_(email) === key_(entry); };
    var want = words_apart_(entry), tight = want.replace(/ /g, '');
    // A name matches the contact's name, or the front of the address however it is run together.
    return function (email, name) {
      var front = words_apart_(email.split('@')[0]);
      return words_apart_(name).indexOf(want) >= 0 || front.indexOf(want) >= 0 || (tight.length >= 6 && front.replace(/ /g, '').indexOf(tight) >= 0);
    };
  });
  return function (email, name) { var e = String(email || '').toLowerCase(); return rules.some(function (rule) { return rule(e, name); }); };
}
/** A name someone typed wins over anything guessed or imported before it. */
function name_(email, name) {
  if (!name || !/@/.test(email)) return { error: 'Give a name.' };
  merge_([{ email: email, name: name.slice(0, 120) }]);
  return { ok: true };
}
/** Which sources are switched off, and which domains are marketing to you. */
function settings_(body) {
  var now = saved_();
  var words = function (list, ok) { return (Array.isArray(list) ? list : []).map(String).filter(function (x) { return ok.test(x); }).slice(0, 500); };
  save_({ off: words(body.off, /^[^\n;<>]{1,160}$/), never: words(body.never, /^[a-z0-9.-]{1,80}$/), sheets: now.sheets || [] });
  return { ok: true };
}
function saved_() { restore_(); return JSON.parse(PropertiesService.getScriptProperties().getProperty('SETTINGS') || '{}'); }
function save_(settings) {
  var p = PropertiesService.getScriptProperties(), next = JSON.stringify(settings).slice(0, 9000);
  if (p.getProperty('SETTINGS') === next) return;
  p.setProperty('SETTINGS', next);
  // The change stands even if the copy in your mail cannot be written.
  try { keepSettings_(profile_(), settings); } catch (e) { console.log('Settings not copied to mail: ' + e); }
}
function sources_(c) { return String(c.sources || '').split(';').map(function (s) { return s.trim(); }).filter(String); }
// A Google Sheet as a source: its first tab, with an Email column or just addresses anywhere in it.
function readSheet_(url) {
  var book = SpreadsheetApp.openByUrl(url), rows = book.getSheets()[0].getDataRange().getDisplayValues(), source = 'Sheet: ' + book.getName().replace(/[;\n<>]/g, ' ').slice(0, 120);
  var out = rows_(rows, source, rows.map(function (r) { return r.join(' '); }).join(' '));
  return { source: source, out: out };
}
function sheet_(body) {
  var now = saved_(), sheets = now.sheets || [], url = String(body.url || '').trim();
  if (body.remove) { now.sheets = sheets.filter(function (x) { return x.url !== url; }); save_(now); return { ok: true }; }
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+/.test(url)) return { error: 'Paste the address of a Google Sheet.' };
  var read;
  try { read = readSheet_(url); } catch (e) { return { error: 'This account could not open that sheet.' }; }
  now.sheets = sheets.filter(function (x) { return x.url !== url; }).concat({ url: url, source: read.source }).slice(0, 20);
  save_(now);
  return read.out;
}
function reread_() {
  (saved_().sheets || []).forEach(function (x) { try { readSheet_(x.url); } catch (e) { console.log('A linked sheet could not be read.'); } });
}

// A tab added in a later version is made the first time it is needed.
function tab_(name) {
  var book = book_(), sheet = book.getSheetByName(name);
  if (!sheet) { try { sheet = book.insertSheet(name); sheet.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]); } catch (e) { sheet = book.getSheetByName(name); } }
  return sheet;
}

// ---- sending ----
// Google's daily limit on recipients: far lower for a free address than for a business one.
function cap_() { return /@(gmail|googlemail)\.com$/.test(me_()) ? 100 : 1500; }
function today_() {
  var since = new Date(Date.now() - 864e5).toISOString();
  return read_('Sends').filter(function (r) { return r.at > since && (r.status === 'sent' || r.status === 'sending'); }).length;
}
// A message of one person's own carries a link to a page that takes them off. A shared one can only offer a mail to you.
function leaveLink_(mark) {
  var home = PropertiesService.getScriptProperties().getProperty('HOME');
  return mark && home ? home + '?u=' + mark : 'mailto:' + me_() + '?subject=unsubscribe';
}
// The link in the mail goes to a short address that passes it on. It carries a random code and which script to tell,
// never a name or an address.
var UNSUBSCRIBE_AT = 'https://hyphae.social/hmail/';
function unsubscribeLink_(mark) {
  var id = (leaveLink_(mark).match(/\/s\/([\w-]+)\/exec/) || [])[1];
  return id ? UNSUBSCRIBE_AT + '?u=' + mark + '&s=' + id : leaveLink_(mark);
}
function footer_(mark) { return '\n\n--\nUnsubscribe: ' + unsubscribeLink_(mark); }
function footerHtml_(mark) { return '<div style="margin-top:24px;font-size:12px;color:#8a8a8a">Don\'t want these emails? <a href="' + unsubscribeLink_(mark).replace(/&/g, '&amp;') + '" style="color:#8a8a8a">Unsubscribe</a></div>'; }
// The link opens a page on the website, which asks first because mail scanners follow links by themselves.
// Only its button takes anyone off. Older links come straight here and are asked the same way.
function leave_(mark, yes, json) {
  if (json) return out_(answer_(mark, yes));
  var page = function (words) { return HtmlService.createHtmlOutput('<body style="font:16px system-ui;text-align:center;padding:4em 1em">' + words + '</body>').setTitle('Unsubscribe'); };
  if (!/^m[0-9a-f]{32}$/.test(mark)) return page('<p>That link is not complete. Reply to the email with the subject "unsubscribe" instead.</p>');
  if (!yes) return page('<h2>Stop these emails?</h2><a href="' + leaveLink_(mark) + '&yes=1" target="_top" style="display:inline-block;padding:.8em 1.6em;background:#7c2cf0;color:#fff;border-radius:8px;text-decoration:none">Yes, unsubscribe me</a>');
  var done = remove_(mark);
  return page(done ? '<h2>You are unsubscribed.</h2><p>You will not be sent these emails again.</p>' : '<p>We could not find that. Reply to the email with the subject "unsubscribe" instead.</p>');
}
// What the website's page needs: whether this person is off the list, and the address to write to in order to come back.
function answer_(mark, yes) {
  if (!/^m[0-9a-f]{32}$/.test(mark)) return { ok: false };
  if (yes) return remove_(mark) ? { ok: true, off: true, to: me_() } : { ok: false };
  var row = read_('Sends').filter(function (r) { return r.mark === mark; })[0];
  if (!row) return { ok: false };
  var off = read_('Contacts').some(function (c) { return c.blocked && c.email.toLowerCase() === row.email.toLowerCase(); });
  return { ok: true, off: off, to: me_() };
}
function remove_(mark) {
  return locked_(function () {
    var row = read_('Sends').filter(function (r) { return r.mark === mark; })[0];
    if (row) { merge_([{ email: row.email, blocked: 'yes' }]); var when = {}; when[row.email.toLowerCase()] = Date.now(); left_(when); }
    return !!row;
  });
}
// Someone who left comes back only by writing to you themselves, with "resubscribe" as the subject, after they left.
function left_(times) {
  var p = PropertiesService.getScriptProperties(), off = JSON.parse(p.getProperty('OFF') || '{}');
  Object.keys(times).forEach(function (e) { off[e] = Math.max(off[e] || 0, times[e]); });
  p.setProperty('OFF', JSON.stringify(off));
}
function resubscribed_() {
  var threads = GmailApp.search('in:anywhere subject:resubscribe to:me', 0, 100), me = me_();
  var off = JSON.parse(PropertiesService.getScriptProperties().getProperty('OFF') || '{}'), asked = {};
  (threads.length ? GmailApp.getMessagesForThreads(threads) : []).forEach(function (messages) {
    messages.forEach(function (m) {
      var from = addresses_(m.getFrom())[0];
      if (from && from !== me && /^\s*resubscribe\b/i.test(m.getSubject()) && m.getDate().getTime() > (off[from] || 0)) asked[from] = Math.max(asked[from] || 0, m.getDate().getTime());
    });
  });
  if (!Object.keys(asked).length) return;
  var people = read_('Contacts'), p = PropertiesService.getScriptProperties(), since = JSON.parse(p.getProperty('ALLOWED') || '{}'), n = 0;
  people.forEach(function (c) { var e = c.email.toLowerCase(); if (asked[e] && c.blocked) { c.blocked = ''; since[e] = asked[e]; n++; } });
  if (n) { write_('Contacts', people); p.setProperty('ALLOWED', JSON.stringify(since)); }
}
// Anyone who has written "unsubscribe" as a subject is not written to again.
function unsubscribed_() {
  var threads = GmailApp.search('subject:unsubscribe to:me', 0, 100), me = me_(), found = [], when = {};
  var since = JSON.parse(PropertiesService.getScriptProperties().getProperty('ALLOWED') || '{}');
  (threads.length ? GmailApp.getMessagesForThreads(threads) : []).forEach(function (messages) {
    messages.forEach(function (m) {
      var from = addresses_(m.getFrom())[0];
      if (from && from !== me && /^\s*unsubscribe\b/i.test(m.getSubject()) && !(since[from] && m.getDate().getTime() < since[from])) { found.push({ email: from, blocked: 'yes' }); when[from] = Math.max(when[from] || 0, m.getDate().getTime()); }
    });
  });
  if (found.length) { merge_(found); left_(when); }
  resubscribed_();
}
function stopped_() {
  var out = {}, barred = barred_(never_());
  read_('Contacts').forEach(function (c) { if (c.blocked || barred(c.email, c.name) || lists_(c).indexOf('Bouncy') >= 0 || c.health === 'Bouncy') out[c.email.toLowerCase()] = true; });
  return out;
}
/** Holds a campaign. Unless another of your accounts has already had it approved, a draft in this Gmail carries the code that releases it. */
function draft_(body) {
  var subject = String(body.subject || '').trim().slice(0, 200), text = String(body.text || '').slice(0, 30000), fromName = String(body.fromName || '').replace(/[\r\n<>]/g, '').slice(0, 80);
  // A message written in the editor or pasted as HTML arrives formatted; its plain words are taken from it.
  if (String(body.html || '').length > 45000) return { error: 'That message is too long to keep. Shorten it, or link to pictures instead of pasting them in.' };
  var html = body.html ? strip_(String(body.html)) : '';
  if (html) text = htmlText_(html);
  if (!subject || !(text.trim() || /<img/i.test(html))) return { error: 'Give a subject and a message.' };
  // There is one signature, kept apart from the words and added once as each message goes.
  var signature = profile_().signature || '';
  // The address opens are reported to: the public form of this web app's own address.
  var here = (String(body.home || '').match(/^https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/([\w-]+)\/exec$/) || [])[1];
  if (here) PropertiesService.getScriptProperties().setProperty('HOME', 'https://script.google.com/macros/s/' + here + '/exec');
  var per = Math.max(0, Math.floor(Number(body.per) || 0));
  var track = body.track && PropertiesService.getScriptProperties().getProperty('HOME') ? 'yes' : '';
  unsubscribed_();
  var no = stopped_(), barred = barred_(never_()), seen = {}, to = [];
  (body.emails || []).forEach(function (e) { e = String(e).toLowerCase(); if (/^[^\s<>,;@]+@[^\s<>,;@]+\.[^\s<>,;@]+$/.test(e) && !no[e] && !barred(e) && !seen[e]) { seen[e] = true; to.push(e); } });
  if (!to.length) return { error: 'Nobody on that list can be written to.' };
  var id = Utilities.getUuid(), code = body.approved ? '' : String(100000 + Math.floor(Math.random() * 900000)), at = new Date().toISOString();
  // The preview arrives in your own inbox, looking as the message will, with a PIN. Nothing goes until the PIN is given back.
  var review = '';
  if (code) {
    var note = 'NOT SENT YET. This goes to ' + to.length + (to.length === 1 ? ' person' : ' people') + ' after you type the PIN ' + code + ' into hmail.';
    var message = GmailApp.createDraft(me_(), '[Review] ' + subject, note + '\n\n----------\n\n' + words_({ text: text, sig: signature }),
      { htmlBody: '<p style="font-family:Arial;background:#f3ecff;padding:10px"><b>' + note + '</b></p>' + message_html_(text, signature, '', html) }).send();
    review = message.getId();
    try { message.getThread().moveToInbox(); message.markUnread(); } catch (e) { console.log('The preview may be outside the inbox: ' + e); }
  }
  var campaigns = read_('Campaigns'); campaigns.push({ id: id, at: at, subject: subject, text: text, fromName: fromName, code: code, status: code ? 'draft' : 'approved', track: track, per: per || '', sig: signature, review: review, html: html });
  write_('Campaigns', campaigns);
  write_('Sends', read_('Sends').concat(to.map(function (e) { return { campaign: id, email: e, status: 'queued', at: '' }; })));
  return { ok: true, id: id, count: to.length, skipped: (body.emails || []).length - to.length };
}
// Words may carry links as [name](https://address). Lines starting with * or - are shown as bullets.
var LINK = /\[\s*([^\]\n]+?)\s*\]\((https?:\/\/[^\s)"<>]+)\)/g;
var BOLD = /\*\*(\*?)([^*\n]+?)\1\*\*/g;
function plain_(text) { return String(text).replace(LINK, '$1 ($2)').replace(BOLD, '$2').replace(/^[ \t]*[*-][ \t]+/gm, '\u2022 '); }
function markup_(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(LINK, '<a href="$2">$1</a>').replace(BOLD, function (all, slant, words) { return slant ? '<b><i>' + words + '</i></b>' : '<b>' + words + '</b>'; })
    .replace(/(?:^[ \t]*[*\u2022-][ \t]+.*(?:\r?\n|$))+/gm, function (run) {
      return '<ul style="margin:0;padding-left:22px">' + run.trim().split(/\r?\n/).map(function (line) { return '<li style="margin:0 0 8px">' + line.replace(/^[ \t]*[*\u2022-][ \t]+/, '') + '</li>'; }).join('') + '</ul>';
    }).replace(/\r?\n/g, '<br>');
}
// A signature is either plain words or a formatted block pasted from Gmail.
function formatted_(sig) { return /^\s*</.test(sig); }
function htmlText_(html) {
  return String(html).replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 ($1)').replace(/<li[^>]*>/gi, '\u2022 ')
    .replace(/<br\s*\/?>|<\/(div|p|tr|li|h[1-6]|ul|ol)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}
function sigText_(sig) { return formatted_(sig) ? htmlText_(sig) : sig; }
// Anything that could run is taken out.
function strip_(html) {
  return String(html).replace(/<(script|style|iframe|object|embed|form|svg)\b[\s\S]*?<\/\1>/gi, '').replace(/<\/?(script|style|iframe|object|embed|link|meta|base|form|input|button|svg)\b[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '').replace(/(href|src)\s*=\s*("|')\s*(javascript|data|vbscript):[^"']*\2/gi, '');
}
// A signature also has Comic Sans turned into Georgia.
function sigClean_(sig) {
  var s = String(sig || '').trim();
  if (!formatted_(s)) return s.slice(0, 1000);
  return strip_(s).replace(/(&quot;|'|")?comic sans( ms)?\1/gi, 'georgia').slice(0, 8500);
}
// A centred column that fills a phone and stops at 760px on a wide screen. Outlook ignores max-width, so it alone is
// given a fixed table. Pictures shrink to fit.
function message_html_(text, sig, mark, html) {
  var signed = !sig ? '' : '<br><br>' + (formatted_(sig) ? sig : markup_(sig));
  var body = ((html || markup_(text)) + signed).replace(/<img\b([^>]*?)(\/?)>/gi, function (all, attrs, end) {
    // A small picture already fits a phone, and keeps the shape it was given. Only a wide one is shrunk.
    if (Number((attrs.match(/\swidth\s*=\s*"?(\d+)/i) || [])[1]) <= 300) return all;
    var fit = 'max-width:100%;height:auto;';
    return '<img' + (/\sstyle\s*=\s*"/i.test(attrs) ? attrs.replace(/(\sstyle\s*=\s*")/i, '$1' + fit) : attrs + ' style="' + fit + '"') + end + '>';
  });
  return '<div dir="ltr" style="background:#f4f3f7;padding:16px 6px">' +
    '<!--[if mso]><table role="presentation" align="center" width="760" cellpadding="0" cellspacing="0"><tr><td><![endif]-->' +
    '<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="width:100%;max-width:760px;margin:0 auto;background:#ffffff;border:1px solid #e6e4ea;border-radius:10px;border-collapse:separate"><tr>' +
    '<td style="padding:24px 20px;text-align:left;color:#222222;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;word-break:break-word">' + body + '</td></tr></table>' +
    '<!--[if mso]></td></tr></table><![endif]-->' +
    '<div style="max-width:760px;margin:0 auto;text-align:center;font-family:Arial,Helvetica,sans-serif">' + footerHtml_(mark) + '</div></div>' + (mark ? '<img src="' + PropertiesService.getScriptProperties().getProperty('HOME') + '?o=' + mark + '" width="1" height="1" alt="">' : '');
}
function words_(c, mark) { return plain_(c.text + (c.sig ? '\n\n' + sigText_(c.sig) : '')) + footer_(mark); }
// Tracked mail goes one to a person, so an open can be told apart; otherwise fifty to a message, hidden from each other.
// A row is marked before its mail goes, so a failed run cannot send it twice.
// "hidden" goes straight to hidden-copy messages. Apps Script allows fifty addresses a message, no more.
function send_(id, code, hidden) {
  var campaigns = read_('Campaigns'), c = campaigns.filter(function (x) { return x.id === id; })[0];
  if (!c) return { error: 'That campaign is gone.' };
  if (c.status === 'stopped') return { error: 'That campaign was cancelled.' };
  if (c.status === 'draft') {
    if (code.trim() !== c.code) return { error: 'That is not the PIN in the preview.' };
    c.status = 'approved'; write_('Campaigns', campaigns);
    tidy_(c.review);
  }
  try { unsubscribed_(); } catch (e) { console.log('Unsubscribe mail not looked at this time: ' + e); }
  var no = stopped_(), rows = read_('Sends'), started = Date.now(), sent = 0, bulk = !!hidden, room = cap_() - today_();
  if (Number(c.per)) {
    var since = new Date(Date.now() - 864e5).toISOString();
    room = Math.min(room, Number(c.per) - rows.filter(function (r) { return r.campaign === id && r.at > since && (r.status === 'sent' || r.status === 'sending'); }).length);
  }
  var waiting = rows.filter(function (r) { return r.campaign === id && r.status === 'queued'; });
  var barred = barred_(never_()), held = waiting.filter(function (r) { return no[r.email] || barred(r.email); });
  held.forEach(function (r) { r.status = 'skipped'; });
  if (held.length) write_('Sends', rows);
  waiting = waiting.filter(function (r) { return r.status === 'queued'; });
  while (waiting.length && room > 0 && Date.now() - started < BUDGET) {
    var tracked = c.track && !bulk, batch = waiting.splice(0, Math.min(tracked ? 10 : 50, room)), now = new Date().toISOString(), at = 0;
    batch.forEach(function (r) { r.status = 'sending'; r.at = now; r.mark = ''; if (tracked) r.mark = 'm' + Utilities.getUuid().replace(/-/g, ''); }); patch_('Sends', rows, batch);
    try {
      if (tracked) for (; at < batch.length; at++) {
        post_(batch[at].email, c.subject, words_(c, batch[at].mark), { htmlBody: message_html_(c.text, c.sig, batch[at].mark, c.html), name: c.fromName || undefined });
        batch[at].status = 'sent'; sent++; room--;
      } else {
        post_(me_(), c.subject, words_(c), { htmlBody: message_html_(c.text, c.sig, '', c.html), bcc: batch.map(function (r) { return r.email; }).join(','), name: c.fromName || undefined });
        batch.forEach(function (r) { r.status = 'sent'; }); sent += batch.length; room -= batch.length;
      }
    } catch (e) {
      // Google's daily allowance is used up: nothing in hand went. It all waits, and the timer tries again.
      if (/too many times|quota|operation not allowed|recipients per message/i.test(String(e.message || e))) {
        var unsent = batch.filter(function (r) { return r.status === 'sending'; });
        unsent.forEach(function (r) { r.status = 'queued'; r.at = ''; r.mark = ''; });
        patch_('Sends', rows, batch);
        // One message to fifty people takes a small fraction of the actions, so that is tried before waiting.
        if (!bulk) { bulk = true; waiting = unsent.concat(waiting); continue; }
        campaigns.forEach(function (x) { if (x.id === id) { x.status = 'scheduled'; x.when = new Date(Date.now() + 3 * 36e5).toISOString(); } });
        write_('Campaigns', campaigns);
        try { timer_(true); } catch (x) { console.log('No timer: ' + x); }
        return { error: 'Google\'s daily limit is used up. The rest waits and is tried again by itself.', wait: true };
      }
      // The one in hand may or may not have gone. Those after it certainly did not, and wait.
      batch.forEach(function (r, i) { if (r.status === 'sending') { r.status = tracked && i > at ? 'queued' : 'unsure'; if (r.status === 'queued') r.at = ''; } });
      patch_('Sends', rows, batch);
      finish_(id, 'approved');
      history_();
      return { error: 'Gmail stopped the send: ' + String(e.message || e) + '. Check Sent before trying again.' };
    }
    patch_('Sends', rows, batch);
  }
  if (sent) keepWatching_('often');
  // Whatever is left is handed to the timer, which carries on batch after batch with no browser open.
  var by = 'you';
  if (waiting.length) {
    try {
      timer_(true); by = 'timer';
      campaigns.forEach(function (x) { if (x.id === id) { x.status = 'scheduled'; x.when = x.when || new Date().toISOString(); } });
      write_('Campaigns', campaigns);
    } catch (e) { console.log('No timer: ' + e); }
  } else finish_(id, 'done');
  if (sent) history_();
  return { ok: true, sent: sent, left: waiting.length, capped: room <= 0 && waiting.length > 0, carries: by === 'timer' };
}
// A hidden-copy message that was refused is refused whole, so none of those people got it and they can wait again.
// Only such a group is touched: one person marked "unsure" may well have been sent to.
function requeue_(id) {
  var rows = read_('Sends'), group = {};
  var mine = rows.filter(function (r) { return r.campaign === id && r.status === 'unsure'; });
  mine.forEach(function (r) { group[r.at] = (group[r.at] || 0) + 1; });
  var back = mine.filter(function (r) { return group[r.at] >= 50; });
  back.forEach(function (r) { r.status = 'queued'; r.at = ''; r.mark = ''; });
  if (back.length) write_('Sends', rows);
  return { ok: true, count: back.length };
}
// Sending by hand from Gmail: the people still waiting and the message as it would go. Then what went is written down.
function hand_(id, drafts) {
  var campaigns = read_('Campaigns'), c = campaigns.filter(function (x) { return x.id === id; })[0];
  if (!c || c.status === 'draft') return { error: 'That campaign is not ready.' };
  try { unsubscribed_(); } catch (e) { console.log('Unsubscribe mail not looked at this time: ' + e); }
  var no = stopped_(), barred = barred_(never_()), rows = read_('Sends');
  var waiting = rows.filter(function (r) { return r.campaign === id && r.status === 'queued'; });
  waiting.forEach(function (r) { if (no[r.email] || barred(r.email)) r.status = 'skipped'; });
  write_('Sends', rows);
  // Nothing is left for the timer to send while this is done by hand.
  c.status = 'approved'; write_('Campaigns', campaigns); idle_(campaigns);
  // Drafts carry the message exactly as hmail would send it; only the hidden copies are added in Gmail.
  for (var i = 0; i < Math.min(drafts, 6); i++) GmailApp.createDraft(me_(), c.subject, words_(c), { htmlBody: message_html_(c.text, c.sig, '', c.html), name: c.fromName || undefined });
  return { ok: true, subject: c.subject, html: message_html_(c.text, c.sig, '', c.html), emails: waiting.filter(function (r) { return r.status === 'queued'; }).map(function (r) { return r.email; }) };
}
function marksent_(id, emails) {
  var went = {}, rows = read_('Sends'), now = new Date().toISOString(), n = 0;
  emails.forEach(function (e) { went[String(e).toLowerCase()] = true; });
  rows.forEach(function (r) { if (r.campaign === id && r.status === 'queued' && went[r.email]) { r.status = 'sent'; r.at = now; n++; } });
  if (n) write_('Sends', rows);
  if (!rows.some(function (r) { return r.campaign === id && r.status === 'queued'; })) finish_(id, 'done');
  keepWatching_('often');
  return { ok: true, count: n };
}
// A hand-sent group that Gmail refused goes back to waiting. `like` is any one address in it: marksent_ stamps a group with one time.
// Nothing is scheduled by this; the campaign waits until it is sent on purpose.
function notsent_(id, like) {
  var rows = read_('Sends'), n = 0, at = '';
  like = like.toLowerCase();
  rows.forEach(function (r) { if (r.campaign === id && r.email === like && r.status === 'sent' && !r.mark) at = r.at; });
  if (!at) return { error: 'No hand-sent record for that address.' };
  rows.forEach(function (r) { if (r.campaign === id && r.status === 'sent' && !r.mark && String(r.at) === String(at)) { r.status = 'queued'; r.at = ''; n++; } });
  write_('Sends', rows);
  var campaigns = read_('Campaigns');
  campaigns.forEach(function (c) { if (c.id === id) { c.status = 'approved'; c.when = ''; } });
  write_('Campaigns', campaigns);
  return { ok: true, count: n };
}
// ---- scheduled sends ----
// A timer in your own Google account wakes every five minutes while anything is waiting, so no browser has to be open.
function schedule_(body) {
  var campaigns = read_('Campaigns'), c = campaigns.filter(function (x) { return x.id === String(body.id || ''); })[0];
  if (!c) return { error: 'That campaign is gone.' };
  if (c.status === 'stopped') return { error: 'That campaign was cancelled.' };
  if (c.status === 'draft' && String(body.code || '').trim() !== c.code) return { error: 'That is not the PIN in the preview.' };
  var at = new Date(String(body.when || '')).getTime();
  if (!(at > Date.now() - 60000 && at < Date.now() + 90 * 86400000)) return { error: 'Pick a time from now to ninety days ahead.' };
  // The timer comes first: without your permission for it, nothing is marked as scheduled.
  try { timer_(true); } catch (e) { return { error: 'This script is not yet allowed to send on a timer. Open it, run allowSchedules once and press Allow.' }; }
  c.status = 'scheduled'; c.when = new Date(at).toISOString(); write_('Campaigns', campaigns);
  tidy_(c.review);
  return { ok: true, when: c.when };
}
// Once a preview has been acted on it leaves the inbox.
function tidy_(review) {
  if (review) try { GmailApp.getMessageById(review).moveToTrash(); } catch (e) { console.log('Preview left in place: ' + e); }
}
function cancel_(id) {
  var campaigns = read_('Campaigns'), c = campaigns.filter(function (x) { return x.id === id; })[0];
  if (!c || c.status !== 'scheduled') return { error: 'That campaign is not waiting for a time.' };
  c.status = 'stopped'; write_('Campaigns', campaigns);
  idle_(campaigns);
  return { ok: true };
}
function timer_(on) {
  var mine = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'runDue'; });
  if (on && !mine.length) ScriptApp.newTrigger('runDue').timeBased().everyMinutes(5).create();
  if (!on) mine.forEach(function (t) { ScriptApp.deleteTrigger(t); });
}
function idle_(campaigns) { if (!campaigns.some(function (x) { return x.status === 'scheduled'; })) timer_(false); }
function finish_(id, status) {
  var campaigns = read_('Campaigns');
  campaigns.forEach(function (x) { if (x.id === id) x.status = status; });
  write_('Campaigns', campaigns);
}
/** Run once from the editor to allow sending on a timer. It sends nothing. */
function allowSchedules() { ScriptApp.getProjectTriggers(); console.log('Scheduled sends are allowed.'); }
/** The timer calls this. A campaign over the day's limit stays waiting and goes on when there is room. */
function runDue() {
  locked_(function () {
    var started = Date.now();
    read_('Campaigns').filter(function (c) { return c.status === 'scheduled' && new Date(c.when).getTime() <= Date.now(); }).forEach(function (c) {
      var r;
      do { r = send_(c.id, ''); } while (r.ok && r.left && !r.capped && r.sent && Date.now() - started < 150000);
      // After a refusal from Gmail it is left for you to look at, never tried again by itself.
      if (r.error) { if (!r.wait) finish_(c.id, 'approved'); } else if (!r.left) finish_(c.id, 'done');
    });
    idle_(read_('Campaigns'));
  });
}

// Sent copies would bury your own mail, so each goes to the Trash once it has left. Who got what, and who opened it,
// is kept in one draft in your Gmail, marked DO NOT DELETE and rewritten after every batch.
function post_(to, subject, body, options) {
  var draft = GmailApp.createDraft(to, subject, body, options), message;
  try { message = draft.send(); } catch (e) { try { draft.deleteDraft(); } catch (x) { console.log('A draft is left over: ' + x); } throw e; }
  // It has gone. Failing to tidy it away must not look like failing to send it.
  try { message.moveToTrash(); } catch (e) { console.log('Sent copy not moved to Trash: ' + e); }
}
var HISTORY_SUBJECT = 'DO NOT DELETE - hmail send history';
// A failure here never makes a send look failed.
function history_() {
  try {
    var opens = opens_(), rows = read_('Sends'), size = 0, data = [];
    // Newest first, leaving out the oldest once the file would grow past what a draft comfortably holds.
    read_('Campaigns').reverse().forEach(function (c) {
      var people = rows.filter(function (r) { return r.campaign === c.id; });
      if (size > 12e6 || !people.some(function (x) { return x.status !== 'queued'; })) return;
      var one = { id: c.id, at: c.at, subject: c.subject, text: c.text, people: people.map(function (r) { return { email: r.email, status: r.status, at: r.at, opened: (r.mark && opens[r.mark]) || '' }; }) };
      size += JSON.stringify(one).length; data.push(one);
    });
    var file = Utilities.newBlob(JSON.stringify(data), 'application/json', 'hmail-history.json');
    var body = 'DO NOT DELETE and do not send. hmail keeps the history of your sends in the file on this draft.';
    var p = PropertiesService.getScriptProperties(), id = p.getProperty('HISTORY_DRAFT'), draft = null;
    if (id) { try { draft = GmailApp.getDraft(id); } catch (e) { console.log('The history draft is gone; making another.'); } }
    if (!draft) draft = GmailApp.getDrafts().filter(function (d) { return d.getMessage().getSubject() === HISTORY_SUBJECT; })[0];
    draft = draft ? draft.update(me_(), HISTORY_SUBJECT, body, { attachments: [file] }) : GmailApp.createDraft(me_(), HISTORY_SUBJECT, body, { attachments: [file] });
    p.setProperty('HISTORY_DRAFT', draft.getId());
    p.setProperty('OPENS_KEPT', String(tab_('Opens').getLastRow()));
  } catch (e) { console.log('History not saved: ' + e); }
}
// All your settings live in one draft in your own Gmail, rewritten in place each time something changes.
var SETTINGS_SUBJECT = 'DO NOT DELETE - hmail settings';
function settingsDraft_() {
  var id = PropertiesService.getScriptProperties().getProperty('SETTINGS_DRAFT');
  if (id) { try { return GmailApp.getDraft(id); } catch (e) { console.log('The settings draft is gone; looking for another.'); } }
  return GmailApp.getDrafts().filter(function (d) { return d.getMessage().getSubject() === SETTINGS_SUBJECT; })[0] || null;
}
function keepSettings_(profile, settings) {
  var file = Utilities.newBlob(JSON.stringify({ profile: profile, settings: settings, never: JSON.parse(PropertiesService.getScriptProperties().getProperty('NEVER') || '[]') }), 'application/json', 'hmail-settings.json');
  var body = 'DO NOT DELETE and do not send. hmail keeps your settings in the file on this draft.';
  var draft = settingsDraft_();
  draft = draft ? draft.update(me_(), SETTINGS_SUBJECT, body, { attachments: [file] }) : GmailApp.createDraft(me_(), SETTINGS_SUBJECT, body, { attachments: [file] });
  PropertiesService.getScriptProperties().setProperty('SETTINGS_DRAFT', draft.getId());
}
// A new copy of the script with no settings of its own reads them back from that draft.
function restore_() {
  var p = PropertiesService.getScriptProperties();
  if (p.getProperty('PROFILE')) return;
  var found = {};
  try {
    var draft = settingsDraft_();
    if (draft) found = JSON.parse(draft.getMessage().getAttachments()[0].getDataAsString());
  } catch (e) { console.log('Settings not read back: ' + e); }
  p.setProperty('PROFILE', JSON.stringify(found.profile || {}));
  if (found.never && !p.getProperty('NEVER')) p.setProperty('NEVER', JSON.stringify(found.never));
  if (found.settings && !p.getProperty('SETTINGS')) p.setProperty('SETTINGS', JSON.stringify(found.settings));
}
function profile_() {
  restore_();
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('PROFILE') || '{}');
}
function setProfile_(body) {
  var line = function (x) { return String(x || '').replace(/[\r\n<>]/g, '').trim().slice(0, 80); };
  var next = { account: line(body.account), fromName: line(body.fromName), signature: sigClean_(body.signature) };
  if (JSON.stringify(next).length > 9000) return { error: 'That signature is too long to keep. Paste a shorter one.' };
  if (JSON.stringify(next) !== JSON.stringify(profile_())) {
    keepSettings_(next, saved_());
    PropertiesService.getScriptProperties().setProperty('PROFILE', JSON.stringify(next));
  }
  return { ok: true, profile: next };
}
function opens_() {
  var opens = {};
  read_('Opens').forEach(function (o) { var at = o.at.replace(/^t/, ''); if (!opens[o.mark] || at < opens[o.mark]) opens[o.mark] = at; });
  return opens;
}
// Counts only: a list may hold tens of thousands, and is looked through a page at a time.
function outbox_() {
  var opens = opens_(), back = back_(), by = {};
  read_('Sends').forEach(function (r) {
    var t = by[r.campaign] || (by[r.campaign] = { total: 0, sent: 0, queued: 0, opened: 0, ooo: 0, replied: 0, bounce: 0, blocked: 0, hours: {} });
    t.total++;
    if (r.status === 'queued') t.queued++;
    if (r.status !== 'sent') return;
    if (r.mark) t.tracked = (t.tracked || 0) + 1;
    var hour = r.at.slice(0, 13), h = t.hours[hour] || (t.hours[hour] = { at: r.at, sent: 0, opened: 0 });
    t.sent++; h.sent++;
    var kind = result_(r, back, opens).kind;
    if (kind && kind !== 'opened') t[kind]++;
    // Someone who answered has read it; a bounce or an auto-reply has not, whatever loaded the picture.
    if (kind === 'opened' || (kind === 'replied' && opens[r.mark])) { t.opened++; h.opened++; }
  });
  return { campaigns: read_('Campaigns').reverse().slice(0, 100).map(function (c) {
    var t = by[c.id] || { total: 0, sent: 0, queued: 0, opened: 0, ooo: 0, replied: 0, bounce: 0, blocked: 0, hours: {} };
    return { id: c.id, at: c.at, when: c.when, subject: c.subject, text: c.text, html: c.html, status: c.status, track: !!c.track, per: Number(c.per) || 0,
      total: t.total, sent: t.sent, queued: t.queued, opened: t.opened, tracked: t.tracked || 0, ooo: t.ooo, replied: t.replied, bounced: t.bounce, refused: t.blocked, batches: Object.keys(t.hours).sort().map(function (k) { return t.hours[k]; }) };
  }) };
}
function recipients_(query) {
  var opens = opens_(), back = back_(), id = String(query.id || ''), show = String(query.show || 'all'), q = String(query.q || '').toLowerCase(), from = Math.max(0, Number(query.from) || 0);
  var found = read_('Sends').filter(function (r) {
    if (r.campaign !== id || (q && r.email.indexOf(q) < 0)) return false;
    var kind = r.status === 'sent' ? result_(r, back, opens).kind : '';
    return show === 'all' ? true : show === 'waiting' ? r.status === 'queued' : show === 'problem' ? r.status === 'skipped' || r.status === 'unsure' : show === 'unopened' ? r.status === 'sent' && !kind : kind === show;
  });
  return { total: found.length, from: from, rows: found.slice(from, from + 100).map(function (r) {
    var x = r.status === 'sent' ? result_(r, back, opens) : { kind: '', at: '' };
    return { email: r.email, status: r.status, at: r.at, result: x.kind, resultAt: x.at, opened: x.kind === 'opened' ? x.at : '' };
  }) };
}

// ---- what came back ----
// Bounces take an address off the list. Automatic replies are told apart from people answering, and neither from an open.
// Every half hour while mail is going out (Google rations how often a script may read mail) and for a day after; then once a day for late failures, for two weeks; then off.
/** pace is 'often', 'daily' or '' for off. from is when the send being followed began. */
function sending_() {
  var now = Date.now(), lately = new Date(now - 14 * 864e5).toISOString(), ids = {}, from = 0, last = '', queued = false;
  var campaigns = read_('Campaigns');
  campaigns.forEach(function (c) { if (c.status === 'scheduled') { ids[c.id] = true; queued = true; } });
  read_('Sends').forEach(function (r) { if (r.status === 'sent' && r.at > lately) { ids[r.campaign] = true; if (r.at > last) last = r.at; } });
  campaigns.forEach(function (c) { if (ids[c.id] && (!from || Date.parse(c.at) < from)) from = Date.parse(c.at); });
  return { from: from, pace: queued || (last && now - Date.parse(last) < 864e5) ? 'often' : last ? 'daily' : '' };
}
/** A timer of its own, so this goes on with no browser open. It slows, then takes itself away. */
function watch() {
  var now = sending_();
  if (!now.pace) return stopWatching_();
  keepWatching_(now.pace);
  locked_(watch_); clear_();
}
function watchers_() { return ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'watch'; }); }
function stopWatching_() {
  watchers_().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  PropertiesService.getScriptProperties().deleteProperty('PACE');
}
// A timer keeps running the version that made it, so "afresh" replaces one. Otherwise its clock is left alone.
function keepWatching_(pace, afresh) {
  try {
    var p = PropertiesService.getScriptProperties();
    if (!afresh && p.getProperty('PACE') === pace && watchers_().length) return;
    stopWatching_();
    var timer = ScriptApp.newTrigger('watch').timeBased();
    (pace === 'daily' ? timer.everyDays(1) : timer.everyMinutes(30)).create();
    p.setProperty('PACE', pace);
  } catch (e) { console.log('No timer for replies: ' + e); }
}
function automatic_(m) {
  var sent = String(m.getHeader('Auto-Submitted') || '');
  return (sent !== '' && !/^no/i.test(sent)) || !!m.getHeader('X-Autoreply') || !!m.getHeader('X-Autorespond') || /auto.?reply/i.test(String(m.getHeader('Precedence') || '')) ||
    /^\s*(re:\s*)?(automatic reply|auto(matic)?[- ]?(reply|response)|automated (reply|response)|ooo\b)|out of (the )?office|autoreply/i.test(m.getSubject());
}
function each_(query, f) {
  for (var from = 0; from < 500; from += 100) {
    var threads = GmailApp.search(query, from, 100);
    (threads.length ? GmailApp.getMessagesForThreads(threads) : []).forEach(function (messages) { messages.forEach(f); });
    if (threads.length < 100) return;
  }
}
// Only what arrived since the last look, with an hour's overlap, so it stays well inside Gmail's daily limits.
function watch_() {
  var p = PropertiesService.getScriptProperties(), me = me_(), started = Date.now();
  var campaigns = read_('Campaigns').filter(function (c) { return c.status !== 'draft' && Date.parse(c.at) > started - 14 * 864e5; });
  if (!campaigns.length) return;
  var since = Number(p.getProperty('WATCHED')) || Math.min.apply(null, campaigns.map(function (c) { return Date.parse(c.at); }));
  var floor = since - 3600000, after = 'in:anywhere after:' + Math.floor(floor / 1000);
  var traces = {}, found = {}, bounced = false;
  read_('Traces').forEach(function (r) { traces[r.email + ' ' + r.kind] = r; });
  read_('Replies').forEach(function (r) { found[r.email + ' ' + r.kind] = r; });
  each_(after + ' {from:mailer-daemon from:postmaster}', function (m) {
    if (m.getDate().getTime() < floor || !/^(mailer-daemon|postmaster)@/.test(addresses_(m.getFrom()).pop() || '')) return;
    bounces_(m.getRawContent().slice(0, 30000)).forEach(function (b) {
      var k = b[0] + ' ' + b[1], at = m.getDate().toISOString();
      if (!traces[k] || traces[k].at < at) { newer_(traces, b[0], b[1], at); bounced = true; }
    });
  });
  var subjects = campaigns.map(function (c) { return String(c.subject).replace(/["{}()]/g, ' ').trim(); }).filter(function (x, i, all) { return x && all.indexOf(x) === i; });
  var about = subjects.map(function (x) { return 'subject:"' + x + '"'; }).concat(['subject:"automatic reply"', 'subject:"out of office"', 'subject:"auto reply"', 'subject:autoreply', 'subject:"automated response"']);
  each_(after + ' -from:me {' + about.join(' ') + '}', function (m) {
    var from = addresses_(m.getFrom()).pop();
    if (!from || from === me || m.getDate().getTime() < floor || /^(mailer-daemon|postmaster)@/.test(from)) return;
    var auto = automatic_(m), subject = String(m.getSubject()).toLowerCase();
    // A person's answer counts only if it is about what was sent. "unsubscribe" is dealt with elsewhere.
    if (!auto && !subjects.some(function (x) { return subject.indexOf(x.toLowerCase()) >= 0; })) return;
    newer_(found, from, auto ? 'ooo' : 'replied', m.getDate().toISOString());
  });
  write_('Replies', values_(found));
  if (bounced) {
    write_('Traces', values_(traces));
    var talk = {}; read_('Threads').forEach(function (r) { talk[r.thread + ' ' + r.email] = r; });
    sort_(traces, talk);
  }
  p.setProperty('WATCHED', String(started));
}
// Failures and automatic replies are noted above, so they need not sit in the inbox. Each is archived under a label:
// nothing is deleted, and a conversation a person has written in stays where it is.
var CLEARED = 'hmail/bounces and auto-replies';
function clear_() {
  var me = me_(), started = Date.now(), moved = 0, label = null;
  // Only what arrived since the send began: reading the whole inbox would use up the day's allowance.
  var since = ' after:' + Math.floor((sending_().from || started) / 1000);
  var noise = function (m) {
    var from = addresses_(m.getFrom()).pop() || '';
    return from === me || /^(mailer-daemon|postmaster)@/.test(from) || automatic_(m);
  };
  var subjects = read_('Campaigns').filter(function (c) { return c.status !== 'draft' && Date.parse(c.at) > started - 14 * 864e5; })
    .map(function (c) { return 'subject:"' + String(c.subject).replace(/["{}()]/g, ' ').trim() + '"'; }).filter(function (x, i, all) { return all.indexOf(x) === i; });
  var queries = ['{from:mailer-daemon from:postmaster}',
    '{subject:"automatic reply" subject:"out of office" subject:"out of the office" subject:"auto reply" subject:autoreply subject:"automated response"}'];
  if (subjects.length) queries.push('-from:me newer_than:14d {' + subjects.join(' ') + '}');
  queries.forEach(function (q) {
    // What stays is stepped over; what goes leaves the search, so the next page starts where the kept ones end.
    for (var kept = 0; Date.now() - started < 240000;) {
      var threads = GmailApp.search('in:inbox ' + q + since, kept, 100);
      if (!threads.length) return;
      var messages = GmailApp.getMessagesForThreads(threads);
      var away = threads.filter(function (t, i) { return messages[i].every(noise); });
      if (away.length) {
        label = label || GmailApp.getUserLabelByName(CLEARED) || GmailApp.createLabel(CLEARED);
        label.addToThreads(away);
        GmailApp.moveThreadsToArchive(away);
        moved += away.length;
      }
      kept += threads.length - away.length;
      if (threads.length < 100) return;
    }
  });
  return moved;
}
// For each address, when something last came back and of what sort.
function back_() {
  var back = {};
  read_('Traces').forEach(function (r) { if (r.kind === 'bounce' || r.kind === 'blocked') (back[r.email] || (back[r.email] = {}))[r.kind] = r.at; });
  read_('Replies').forEach(function (r) { (back[r.email] || (back[r.email] = {}))[r.kind] = r.at; });
  return back;
}
// The one thing to say about a message that went: it bounced, was refused, was answered, met an auto-reply, or was opened.
function result_(r, back, opens) {
  var b = back[r.email] || {}, after = new Date(Date.parse(r.at) - 120000).toISOString();
  var kind = ['bounce', 'blocked', 'replied', 'ooo'].filter(function (k) { return b[k] && b[k] >= after; })[0];
  if (kind) return { kind: kind, at: b[kind] };
  return r.mark && opens[r.mark] ? { kind: 'opened', at: opens[r.mark] } : { kind: '', at: '' };
}

// ---- the backup ----
// The browser's own copy, sealed there before it is sent. It is stored and handed back as it came.
function keep_(body) {
  var sealed = String(body.sealed || '');
  if (!/^[A-Za-z0-9+\/=]*$/.test(sealed) || sealed.length > 4000000) return { error: 'That backup cannot be kept.' };
  var parts = [];
  for (var i = 0; i < sealed.length; i += 45000) parts.push({ part: '|' + sealed.slice(i, i + 45000) });
  write_('Kept', parts);
  PropertiesService.getScriptProperties().setProperty('KEPT_AT', new Date().toISOString());
  return { ok: true };
}
function kept_() {
  return { at: PropertiesService.getScriptProperties().getProperty('KEPT_AT'), sealed: read_('Kept').map(function (r) { return r.part.slice(1); }).join('') };
}

// Generated from app/health.mjs by build.py.
// Every address collects traces: mail that came back, answers, opens. Fresh ones count, old ones fade,
// and an organisation where many addresses are dead casts doubt on its untried ones.
var DAY = 864e5;
const on = (at) => new Date(at).toISOString().slice(0, 10);

function judge(rows, emails, now = Date.now()) {
  const trace = new Map();
  for (const r of rows) {
    const t = trace.get(r.email) || {};
    if (!t[r.kind] || t[r.kind].at < r.at) t[r.kind] = { at: r.at, n: r.n || 1 };
    trace.set(r.email, t);
  }
  const out = new Map(), domains = new Map();
  for (const email of emails) {
    const t = trace.get(email.toLowerCase()) || {};
    const good = ["reply", "auto", "open", "click"].filter((k) => t[k]).map((k) => [t[k].at, k]).sort().at(-1);
    const bad = t.bounce;
    const said = good && { reply: "Wrote to us", auto: "Auto-reply", open: "Opened", click: "Clicked" }[good[1]] + " " + on(good[0]);
    let state = "Unconfirmed", why = "No sign either way";
    if (bad && (!good || good[0] < bad.at)) {
      // After 18 months a bounce has faded enough to deserve another try.
      if (now - Date.parse(bad.at) < 548 * DAY) [state, why] = ["Bouncy", "Bounced " + on(bad.at)];
      else why = "Bounced long ago, " + on(bad.at);
    } else if (good) [state, why] = [now - Date.parse(good[0]) < 730 * DAY ? "Confirmed" : "Quiet", said];
    else if (t.soft?.n >= 3) [state, why] = ["Shaky", "Kept being delayed"];
    out.set(email, { state, why });
    const domain = email.split("@")[1], d = domains.get(domain) || { dead: 0, alive: 0 };
    if (state === "Bouncy") d.dead++;
    if (state === "Confirmed") d.alive++;
    domains.set(domain, d);
  }
  for (const [email, h] of out) {
    const d = domains.get(email.split("@")[1]);
    if (h.state === "Unconfirmed" && d.dead >= 3 && d.dead > d.alive) Object.assign(h, { state: "Shaky", why: d.dead + " others there bounced" });
  }
  return out;
}

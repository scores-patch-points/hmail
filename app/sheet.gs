/**
 * In your Google Sheet: Extensions > Apps Script, paste this, set the script
 * property KEY, then Deploy > Web app (execute as you, access: anyone).
 * The mailer posts here with that key; anyone without it is refused.
 */
function doPost(e) {
  var data = JSON.parse(e.postData.contents);
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key || data.key !== key) return reply({ ok: false });
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    replace('Campaigns', ['subject', 'created', 'status', 'total', 'sent', 'failed', 'opened', 'clicked', 'id'], data.campaigns);
    replace('Send Log', ['subject', 'email', 'status', 'sent_at', 'opens', 'clicks', 'campaign'], data.people);
    var header = ['seq', 'at', 'subject', 'email', 'type', 'url'];
    var events = tab('Events', header);
    var last = events.getLastRow() > 1 ? Number(events.getRange(events.getLastRow(), 1).getValue()) : 0;
    var rows = data.events.filter(function (x) { return x.seq > last; }).map(function (x) { return cells(header, x); });
    if (rows.length) events.getRange(events.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
    return reply({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

function reply(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function tab(name, header) {
  var ss = SpreadsheetApp.getActive();
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.getRange(1, 1, 1, header.length).setValues([header]);
  sheet.setFrozenRows(1);
  return sheet;
}

function cells(header, item) {
  return header.map(function (h) {
    var v = item[h] === null || item[h] === undefined ? '' : item[h];
    return /^[=+\-@]/.test(v) ? "'" + v : v; // never read as a formula
  });
}

function replace(name, header, items) {
  var sheet = tab(name, header);
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, header.length).clearContent();
  if (items.length) sheet.getRange(2, 1, items.length, header.length).setValues(items.map(function (i) { return cells(header, i); }));
}

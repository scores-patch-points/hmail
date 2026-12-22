// Gmail over IMAP, read only: how much we have sent lately, and what became of the mail before that.
async function open(socket, user, password) {
  const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  let buffer = "", n = 0;
  const until = async (pattern) => {
    let m, looked = 0;
    for (;;) {
      const from = Math.max(0, looked - 200); // only look at what is new
      if ((m = buffer.slice(from).match(pattern))) { const end = from + m.index + m[0].length, all = buffer.slice(0, end); buffer = buffer.slice(end); return { all, m }; }
      looked = buffer.length;
      const { value, done } = await reader.read();
      if (done) throw new Error("Gmail closed the connection");
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 6e6) throw new Error("Gmail sent too much");
    }
  };
  const command = async (line) => {
    const tag = "a" + ++n;
    await writer.write(encoder.encode(tag + " " + line + "\r\n"));
    const { all, m } = await until(new RegExp("(?:^|\\r\\n)" + tag + " (OK|NO|BAD)[^\\r\\n]*\\r\\n"));
    if (m[1] !== "OK") throw new Error("Gmail would not " + line.split(" ")[0].toLowerCase());
    return all;
  };
  // Hands Gmail a whole message: it asks for the bytes before it will take them.
  const append = async (folder, message) => {
    const tag = "a" + ++n, bytes = encoder.encode(message);
    await writer.write(encoder.encode(`${tag} APPEND "${folder}" (\\Seen) {${bytes.length}}\r\n`));
    const go = await until(new RegExp("(?:^|\\r\\n)(\\+|" + tag + " (?:NO|BAD))[^\\r\\n]*\\r\\n"));
    if (go.m[1] !== "+") throw new Error("Gmail would not take the record");
    await writer.write(bytes);
    await writer.write(encoder.encode("\r\n"));
    const done = await until(new RegExp("(?:^|\\r\\n)" + tag + " (OK|NO|BAD)[^\\r\\n]*\\r\\n"));
    if (done.m[1] !== "OK") throw new Error("Gmail would not take the record");
  };
  const quoted = (s) => '"' + s.replace(/[\\"]/g, "\\$&") + '"';
  const close = () => writer.close().catch(() => {});
  try {
    await until(/^\* OK[^\r\n]*\r\n/);
    await command("LOGIN " + quoted(user) + " " + quoted(password));
    const boxes = await command('LIST "" "*"');
    // Folder names are translated, so find them by what they are for.
    const examine = (use, fallback) => command("EXAMINE " + (boxes.match(new RegExp('^\\* LIST \\([^)]*\\\\' + use + '[^)]*\\) "[^"]*" (.+)$', "m"))?.[1].trim() || fallback));
    return { command, examine, append, close };
  } catch (e) {
    await close();
    throw e;
  }
}
const found = (reply) => (reply.match(/^\* SEARCH([\d ]*)/m)?.[1] || "").trim().split(/\s+/).filter(Boolean).map(Number);
const messages = (reply) => reply.split(/^\* \d+ FETCH /m).slice(1);
const addresses = (s) => (s.match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g) || []).map((a) => a.toLowerCase().replace(/\.+$/, ""));

export async function sentLastDay(socket, user, password) {
  const gmail = await open(socket, user, password);
  try {
    await gmail.examine("Sent", '"[Gmail]/Sent Mail"');
    const ids = found(await gmail.command('SEARCH X-GM-RAW "newer_than:1d"'));
    let people = 0;
    for (let i = 0; i < ids.length; i += 200) {
      for (const m of messages(await gmail.command("FETCH " + ids.slice(i, i + 200).join(",") + " (BODY.PEEK[HEADER.FIELDS (TO CC BCC)])")))
        people += Math.max(1, new Set(addresses(m).filter((a) => a !== user.toLowerCase())).size);
    }
    return people;
  } finally {
    await gmail.close();
  }
}

/** Who a returned message was for, and why it came back. 5.7.x means they refused us, not that the address is bad. */
export function bounces(message) {
  const out = new Map();
  for (const m of message.matchAll(/Final-Recipient:\s*rfc822;\s*(\S+)[\s\S]{0,400}?Status:\s*([45]\.\d+\.\d+)/gi)) out.set(m[1], m[2]);
  for (const a of addresses(message.match(/^X-Failed-Recipients:(.*)$/im)?.[1] || "")) if (!out.has(a)) out.set(a, message.match(/\b[45]\.\d\.\d+\b/)?.[0] || "5.0.0");
  return [...out].map(([email, code]) => [email.toLowerCase().replace(/[<>]/g, ""), code.startsWith("5.7") ? "blocked" : code[0] === "5" ? "bounce" : "soft"]);
}

/** A portion of the mailbox each time, oldest first, remembering where it got to. */
export async function readHistory(socket, user, password, cursor) {
  const gmail = await open(socket, user, password);
  try {
    const box = await gmail.examine("All", '"[Gmail]/All Mail"');
    const top = Number(box.match(/\[UIDNEXT (\d+)\]/)?.[1] || 1) - 1;
    const traces = [], threads = [], next = { ...cursor }, me = user.toLowerCase();
    let more = false;
    const walk = async (key, query, limit, size, part, read) => {
      const since = next[key] || 0;
      const ids = found(await gmail.command(`UID SEARCH UID ${since + 1}:* X-GM-RAW "${query}"`)).filter((id) => id > since).sort((a, b) => a - b);
      const now = ids.slice(0, limit);
      for (let i = 0; i < now.length; i += size)
        for (const m of messages(await gmail.command(`UID FETCH ${now.slice(i, i + size).join(",")} (INTERNALDATE ${part})`))) {
          const date = Date.parse((m.match(/INTERNALDATE "([^"]+)"/)?.[1] || "").replace(/^\s*(\d+)-(\w+)-/, "$1 $2 "));
          if (date) read(m, new Date(date).toISOString());
        }
      if (ids.length > limit) { next[key] = now.at(-1); more = true; }
      else next[key] = Math.max(top, since);
    };
    await walk("bounce", "from:mailer-daemon OR from:postmaster", 60, 15, "BODY.PEEK[]<0.30000>", (m, at) => {
      for (const [email, kind] of bounces(m)) traces.push([email, kind, at]);
    });
    await walk("mail", "-from:me -from:mailer-daemon -from:postmaster", 1500, 250, "BODY.PEEK[HEADER.FIELDS (FROM AUTO-SUBMITTED)]", (m, at) => {
      const from = addresses(m.match(/^From:(.*(?:\r\n[ \t].*)*)/im)?.[1] || "").at(-1);
      if (from) traces.push([from, /^Auto-Submitted:\s*(?!no)\S/im.test(m) ? "auto" : "reply", at]);
    });
    // Who wrote to whom in which conversation, ours included.
    await walk("threads", "-in:drafts -in:chats", 1500, 250, "X-GM-THRID BODY.PEEK[HEADER.FIELDS (FROM TO CC AUTO-SUBMITTED)]", (m, at) => {
      const thread = m.match(/X-GM-THRID (\d+)/)?.[1];
      const line = (name) => addresses(m.match(new RegExp("^" + name + ":(.*(?:\\r\\n[ \\t].*)*)", "im"))?.[1] || "");
      const from = line("From").at(-1);
      if (!thread || !from) return;
      if (from === me) for (const to of new Set([...line("To"), ...line("Cc")])) { if (to !== me) threads.push([to, thread, at, ""]); }
      else if (!/^Auto-Submitted:\s*(?!no)\S/im.test(m)) threads.push([from, thread, "", at]);
    });
    return { traces, threads, cursor: next, more };
  } finally {
    await gmail.close();
  }
}

// The record lives in the mailbox's own folder, one encrypted attachment per segment. Nothing there is rewritten.
const FOLDER = "hmail-history";
export async function saveSegment(socket, user, password, data) {
  const gmail = await open(socket, user, password);
  try {
    await gmail.command(`CREATE "${FOLDER}"`).catch(() => {}); // already there
    const name = new Date().toISOString().replace(/[:.]/g, "-") + ".jsonl.enc";
    await gmail.append(FOLDER, [`From: <${user}>`, `To: <${user}>`, "Subject: hmail history (encrypted)", `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
      "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="h"', "",
      "--h", "Content-Type: text/plain; charset=utf-8", "", "hmail's encrypted record of your mail history. Please leave it here.",
      "--h", "Content-Type: application/octet-stream", "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${name}"`, "",
      btoa(data).replace(/.{76}/g, "$&\r\n"), "--h--", ""].join("\r\n"));
  } finally {
    await gmail.close();
  }
}
export async function readSegments(socket, user, password) {
  const gmail = await open(socket, user, password);
  try {
    try { await gmail.command(`EXAMINE "${FOLDER}"`); } catch { return []; }
    const ids = found(await gmail.command("UID SEARCH ALL"));
    if (!ids.length) return [];
    const parts = [];
    for (const id of ids.sort((a, b) => a - b)) {
      const reply = await gmail.command(`UID FETCH ${id} (BODY.PEEK[2])`);
      parts.push(atob((reply.match(/\{\d+\}\r\n([A-Za-z0-9+/=\r\n]+)/)?.[1] || "").replace(/\s/g, "")));
    }
    return parts;
  } finally {
    await gmail.close();
  }
}

// ---- one person's mail, read when asked for ----
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (bytes, charset) => { try { return new TextDecoder(charset || "utf-8").decode(bytes); } catch { return new TextDecoder().decode(bytes); } };
const unquote = (s) => s.replace(/=\r?\n/g, "").replace(/(=[0-9A-Fa-f]{2})+/g, (run) => "\u0000" + run.replace(/=/g, "") + "\u0000");
const quotedPrintable = (s, charset) => unquote(s).replace(/\u0000([0-9A-Fa-f]+)\u0000/g, (_, hex) => text(Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16)), charset));
/** =?utf-8?B?...?= and friends in a header */
export const words = (s) => s.replace(/(\?=)\s+(=\?)/g, "$1$2").replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (all, charset, how, data) => {
  try { return how.toLowerCase() === "b" ? text(bytesOf(atob(data)), charset) : quotedPrintable(data.replace(/_/g, " "), charset); } catch { return all; }
});
const header = (head, name) => words((head.match(new RegExp("^" + name + ":(.*(?:\\r?\\n[ \\t].*)*)", "im"))?.[1] || "").replace(/\r?\n[ \t]+/g, " ").trim());

/** the readable words of a message, and the names of anything attached. Never markup. */
export function readable(message) {
  const plain = [], html = [], files = [];
  const walk = (part, depth) => {
    const cut = part.search(/\r?\n\r?\n/), head = cut < 0 ? part : part.slice(0, cut), body = cut < 0 ? "" : part.slice(cut).replace(/^\r?\n\r?\n/, "");
    const type = header(head, "Content-Type"), how = header(head, "Content-Transfer-Encoding").toLowerCase(), disposition = header(head, "Content-Disposition");
    const boundary = type.match(/boundary="?([^";]+)"?/i)?.[1];
    if (boundary && depth < 6) { body.split("--" + boundary).slice(1).forEach((p) => p.startsWith("--") || walk(p.replace(/^\r?\n/, ""), depth + 1)); return; }
    const name = (disposition + ";" + type).match(/(?:file)?name="?([^";]+)"?/i)?.[1];
    if (/^attachment/i.test(disposition) || (type && !/^text\//i.test(type))) { if (name) files.push(name); return; }
    const charset = type.match(/charset="?([^";]+)"?/i)?.[1];
    let out = body;
    if (how === "base64") { try { out = text(bytesOf(atob(body.replace(/[^A-Za-z0-9+/]/g, ""))), charset); } catch { out = ""; } }
    else if (how === "quoted-printable") out = quotedPrintable(body, charset);
    (/^text\/html/i.test(type) ? html : plain).push(out);
  };
  walk(message, 0);
  const strip = (s) => s.replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "").replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, "&");
  const said = (plain.join("\n").trim() || strip(html.join("\n"))).replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: said.slice(0, 40000), files };
}

const dated = (m) => new Date(Date.parse((m.match(/INTERNALDATE "([^"]+)"/)?.[1] || "").replace(/^\s*(\d+)-(\w+)-/, "$1 $2 ")) || 0).toISOString();
/** Everything between us and one address, newest first, fifty at a time. */
export async function mailWith(socket, user, password, email, before) {
  if (!/^[^\s"\\(){}<>]+@[^\s"\\(){}<>]+$/.test(email)) throw new Error("That is not an address.");
  const gmail = await open(socket, user, password);
  try {
    await gmail.examine("All", '"[Gmail]/All Mail"');
    const all = found(await gmail.command(`UID SEARCH X-GM-RAW "from:${email} OR to:${email} OR cc:${email}"`)).sort((a, b) => b - a);
    const older = before ? all.filter((id) => id < before) : all, now = older.slice(0, 50);
    const mail = now.length ? messages(await gmail.command(`UID FETCH ${now.join(",")} (INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT)])`)).map((m) => ({
      uid: Number(m.match(/UID (\d+)/)?.[1]), at: dated(m), from: header(m, "From"), to: header(m, "To"), subject: header(m, "Subject") || "(no subject)",
      out: addresses(header(m, "From")).includes(user.toLowerCase()) })).sort((a, b) => b.uid - a.uid) : [];
    return { mail, total: all.length, more: older.length > now.length };
  } finally {
    await gmail.close();
  }
}
export async function oneMessage(socket, user, password, uid) {
  const gmail = await open(socket, user, password);
  try {
    await gmail.examine("All", '"[Gmail]/All Mail"');
    const reply = await gmail.command(`UID FETCH ${Math.floor(uid)} (BODY.PEEK[]<0.200000>)`);
    const at = reply.match(/\{\d+\}\r\n/);
    if (!at) throw new Error("That message is gone.");
    return readable(reply.slice(at.index + at[0].length).replace(/\)\r\na\d+ OK[^\r\n]*\r\n$/, ""));
  } finally {
    await gmail.close();
  }
}

export async function appendLimit(socket, user, password) {
  const gmail = await open(socket, user, password);
  try { return Number((await gmail.command("CAPABILITY")).match(/APPENDLIMIT=(\d+)/)?.[1]) || null; } finally { await gmail.close(); }
}

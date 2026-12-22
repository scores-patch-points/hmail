// Minimal SMTP client over a TLS socket ({readable, writable}), for smtp.gmail.com:465.
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const wrap = (s) => b64(s).replace(/.{76}/g, "$&\r\n");
const header = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

export class Rejected extends Error {} // the server refused this message; the connection is still good

export async function smtpSession(socket, user, password) {
  const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  let buffer = "";
  async function reply() {
    for (;;) {
      const m = buffer.match(/^(?:\d{3}-.*\r\n)*(\d{3}) .*\r\n/);
      if (m) { buffer = buffer.slice(m[0].length); return { code: Number(m[1]), text: m[0].trim() }; }
      const { value, done } = await reader.read();
      if (done) throw new Error("Mail server closed the connection");
      buffer += decoder.decode(value, { stream: true });
    }
  }
  async function command(line, ok, Failure = Error) {
    if (line !== null) await writer.write(encoder.encode(line + "\r\n"));
    const r = await reply();
    if (r.code !== ok) throw new Failure(r.text);
  }
  try {
    await command(null, 220);
    await command("EHLO mailer", 250);
    await command("AUTH PLAIN " + b64(`\0${user}\0${password}`), 235);
  } catch (e) {
    await writer.close().catch(() => {});
    throw e;
  }
  return {
    async send(to, message) {
      try {
        await command(`MAIL FROM:<${user}>`, 250, Rejected);
        await command(`RCPT TO:<${to}>`, 250, Rejected);
        await command("DATA", 354, Rejected);
      } catch (e) {
        if (e instanceof Rejected) await command("RSET", 250);
        throw e;
      }
      await command(message + "\r\n.", 250, Rejected);
    },
    async quit() {
      try { await command("QUIT", 221); await writer.close(); } catch {}
    },
  };
}

export function buildMessage({ from, fromName, to, subject, text, html, unsubscribe, bcc }) {
  if (/[\r\n]/.test(from + to + subject + fromName + (unsubscribe || ""))) throw new Rejected("Line break in a header");
  const part = (type, body) => `--part\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(body)}\r\n`;
  return [
    `From: ${fromName && fromName !== from ? (/^[\x20-\x7e]*$/.test(fromName) ? `"${fromName.replace(/[\\"]/g, "\\$&")}"` : header(fromName)) + " " : ""}<${from}>`, `To: <${bcc ? from : to}>`, `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split("@")[1]}>`,
    `List-Unsubscribe: ${unsubscribe ? `<${unsubscribe}>, ` : ""}<mailto:${from}?subject=unsubscribe>`,
    ...(unsubscribe ? ["List-Unsubscribe-Post: List-Unsubscribe=One-Click"] : []),
    "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="part"', "",
    part("text/plain", text) + part("text/html", html) + "--part--",
  ].join("\r\n");
}

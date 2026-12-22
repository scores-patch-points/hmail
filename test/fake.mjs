// Stand-ins for local testing only: a database shim and a mail server that sends nothing.
import fs from "node:fs"; import net from "node:net"; import { Duplex } from "node:stream"; import { DatabaseSync } from "node:sqlite";
export const DEMO_PASSWORD = "demodemodemodemo"; // made up; works only against the fake server below
export const delivered = [];
export function db(schema) {
  const sql = new DatabaseSync(":memory:"); sql.exec(fs.readFileSync(schema, "utf8"));
  const stmt = (q, a = []) => ({ bind: (...b) => stmt(q, b), run: async () => sql.prepare(q).run(...a),
    first: async () => sql.prepare(q).get(...a) ?? null, all: async () => ({ results: sql.prepare(q).all(...a).map((r) => ({ ...r })) }) });
  return { sql, prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) await s.run(); } };
}
export async function mailServer(user) {
  const server = net.createServer((c) => {
    let buf = "", data = false, to = "";
    c.on("error", () => {}); c.write("220 fake\r\n");
    c.on("data", (d) => {
      buf += d;
      for (;;) {
        const end = buf.indexOf(data ? "\r\n.\r\n" : "\r\n"); if (end < 0) return;
        const line = buf.slice(0, end); buf = buf.slice(end + (data ? 5 : 2));
        if (data) { data = false; delivered.push({ to, message: line }); c.write("250 ok\r\n"); continue; }
        if (line.startsWith("EHLO")) c.write("250-fake\r\n250 AUTH PLAIN\r\n");
        else if (line.startsWith("AUTH")) c.write(Buffer.from(line.split(" ")[2], "base64").toString() === `\0${user}\0${DEMO_PASSWORD}` ? "235 ok\r\n" : "535 bad\r\n");
        else if (line.startsWith("RCPT")) { to = line.slice(9, -1); c.write(to.startsWith("bounce") ? "550 no such user\r\n" : "250 ok\r\n"); }
        else if (line === "DATA") { data = true; c.write("354 go\r\n"); }
        else if (line === "QUIT") c.end("221 bye\r\n");
        else c.write("250 ok\r\n");
      }
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  server.unref();
  return async () => { const s = net.connect(server.address().port, "127.0.0.1"); return Duplex.toWeb(s); };
}

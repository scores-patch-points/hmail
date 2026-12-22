// Counts who Gmail says we wrote to in the last 24 hours, by reading only the To/Cc/Bcc lines of Sent Mail.
export async function sentLastDay(socket, user, password) {
  const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
  const decoder = new TextDecoder(), encoder = new TextEncoder();
  let buffer = "", n = 0;
  const until = async (pattern) => {
    let m;
    while (!(m = buffer.match(pattern))) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Gmail closed the connection");
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 4e6) throw new Error("Gmail sent too much");
    }
    const all = buffer.slice(0, m.index + m[0].length);
    buffer = buffer.slice(all.length);
    return { all, m };
  };
  const command = async (line) => {
    const tag = "a" + ++n;
    await writer.write(encoder.encode(tag + " " + line + "\r\n"));
    const { all, m } = await until(new RegExp("(?:^|\\r\\n)" + tag + " (OK|NO|BAD)[^\\r\\n]*\\r\\n"));
    if (m[1] !== "OK") throw new Error("Gmail would not " + line.split(" ")[0].toLowerCase());
    return all;
  };
  const quoted = (s) => '"' + s.replace(/[\\"]/g, "\\$&") + '"';
  try {
    await until(/^\* OK[^\r\n]*\r\n/);
    await command("LOGIN " + quoted(user) + " " + quoted(password));
    const box = (await command('LIST "" "*"')).match(/^\* LIST \([^)]*\\Sent[^)]*\) "[^"]*" (.+)$/m);
    await command("EXAMINE " + (box ? box[1].trim() : '"[Gmail]/Sent Mail"'));
    const ids = ((await command('SEARCH X-GM-RAW "newer_than:1d"')).match(/^\* SEARCH([\d ]*)/m)?.[1] || "").trim().split(/\s+/).filter(Boolean);
    let people = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const got = await command("FETCH " + ids.slice(i, i + 200).join(",") + " (BODY.PEEK[HEADER.FIELDS (TO CC BCC)])");
      for (const message of got.split(/^\* \d+ FETCH /m).slice(1)) people += Math.max(1, new Set((message.match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g) || []).map((a) => a.toLowerCase()).filter((a) => a !== user.toLowerCase())).size);
    }
    return people;
  } finally {
    await writer.close().catch(() => {});
  }
}

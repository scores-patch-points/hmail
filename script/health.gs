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

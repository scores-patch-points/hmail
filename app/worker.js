import { connect } from "cloudflare:sockets";
import { handle, tick } from "./core.mjs";
import SCHEMA from "./schema.sql"; // loaded as text

const tls = (hostname, port) => async () => connect({ hostname, port }, { secureTransport: "on" });
const withSocket = (env) => ({ ...env, openSocket: tls("smtp.gmail.com", 465), openImap: tls("imap.gmail.com", 993) });

// The tables are made on first use, so publishing is a single step.
let ready;
const prepared = (env) => (ready ||= env.DB.batch(SCHEMA.split(";").map((s) => s.trim()).filter(Boolean).map((s) => env.DB.prepare(s))));

// Reading mail takes more time than an ordinary request is given, so the clock does it.
const readsMail = (req) => {
  const path = new URL(req.url).pathname;
  return req.method === "POST" ? path === "/api/history" : req.method === "GET" && (path === "/api/person" || path === "/api/mail" || path === "/api/record");
};

// The 10-minute timer. A Durable Object alarm, because temporary accounts allow no cron timers.
export class Clock {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  async fetch(req) {
    if (readsMail(req)) { // a second instance does this, so it never holds up the sending and starts no timer
      await prepared(this.env);
      // Two history reads at once would fork the record, so they take turns.
      const run = () => handle(req, withSocket(this.env), () => {});
      if (req.method !== "POST") return run();
      return (this.turn = (this.turn || Promise.resolve()).then(run, run));
    }
    if ((await this.state.storage.getAlarm()) === null) await this.state.storage.setAlarm(Date.now() + 600000);
    return new Response("ok");
  }
  async alarm() {
    await this.state.storage.setAlarm(Date.now() + 600000); // set first, so a failure never stops the clock
    await prepared(this.env);
    await tick(withSocket(this.env));
  }
}

export default {
  async fetch(req, env, ctx) {
    await prepared(env);
    if (readsMail(req)) return env.CLOCK.get(env.CLOCK.idFromName("mail")).fetch(req);
    if (/^\/(api|approve)\//.test(new URL(req.url).pathname)) ctx.waitUntil(env.CLOCK.get(env.CLOCK.idFromName("clock")).fetch("https://clock/"));
    return handle(req, withSocket(env), (p) => ctx.waitUntil(p));
  },
};

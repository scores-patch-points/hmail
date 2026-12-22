import { connect } from "cloudflare:sockets";
import { handle, tick } from "./core.mjs";
import SCHEMA from "./schema.sql"; // loaded as text

const withSocket = (env) => ({ ...env, openSocket: async () => connect({ hostname: "smtp.gmail.com", port: 465 }, { secureTransport: "on" }) });

// The tables are made on first use, so publishing is a single step.
let ready;
const prepared = (env) => (ready ||= env.DB.batch(SCHEMA.split(";").map((s) => s.trim()).filter(Boolean).map((s) => env.DB.prepare(s))));

// The 10-minute timer. A Durable Object alarm, because temporary accounts allow no cron timers.
export class Clock {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }
  async fetch() {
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
    if (/^\/(api|approve)\//.test(new URL(req.url).pathname)) ctx.waitUntil(env.CLOCK.get(env.CLOCK.idFromName("clock")).fetch("https://clock/"));
    return handle(req, withSocket(env), (p) => ctx.waitUntil(p));
  },
};

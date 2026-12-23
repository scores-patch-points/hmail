import { teach, mayPress } from "./lesson.js";
import { look, setCode, press, note } from "./hands.js";

let running = false, stopped = false, tab = 0, from = 0;
const say = (text) => chrome.tabs.sendMessage(from, { type: "helper-said", text }).catch(() => {});
const inPage = async (func, args = [], world = "MAIN") => (await chrome.scripting.executeScript({ target: { tabId: tab }, world, func, args }))[0]?.result;

const hands = {
  async look() {
    const t = await chrome.tabs.get(tab).catch(() => null);
    if (!t) { stopped = true; return null; }
    if (t.status !== "complete" || !t.url) return null;
    const host = new URL(t.url).host;
    if (host === "accounts.google.com") return { host, signedIn: false };
    if (host !== "script.google.com") return { host };
    return inPage(look).catch(() => null);
  },
  setCode: (code) => inPage(setCode, [code]),
  press: async (name, where) => { if (mayPress(name, where)) await inPage(press, [name, where]); },
};
const person = {
  stopped: () => stopped,
  async turn(step, ask) { say(ask); await inPage(note, [ask], "ISOLATED").catch(() => {}); await chrome.tabs.update(tab, { active: true }); },
};

async function begin() {
  // The script goes in exactly as it was shipped with this helper; nothing is fetched to be run.
  const code = await (await fetch(chrome.runtime.getURL("script.gs"))).text();
  tab = (await chrome.tabs.create({ url: "https://accounts.google.com/AccountChooser?continue=" + encodeURIComponent("https://script.google.com/create") })).id;
  say("Choose the Google account you want to add, in the tab that just opened.");
  const out = await teach({ code, hands, person });
  if (!out.done) return say("Stopped at " + out.at + " (" + out.why + "). You can finish by hand with the steps below.");
  await chrome.tabs.update(tab, { url: out.address, active: true });
  say("Published. Press Continue to hmail in the other tab and the account is added.");
}

chrome.runtime.onMessage.addListener((m, sender) => {
  if (m.type === "helper-stop") stopped = true;
  if (m.type !== "helper-start" || running) return;
  running = true; stopped = false; from = sender.tab.id;
  begin().catch((e) => say("The helper stopped: " + e.message)).finally(() => { running = false; });
});

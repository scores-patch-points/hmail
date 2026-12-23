// Generated from prentice/apps-script.mjs by build.py.
// Prentice's lesson: putting hmail's script into a person's own Google account.
// Each step says whose move it is and how to see that it is done. The agent can put the code into the editor and
// press the few buttons listed here. Signing in, allowing access to mail, and publishing the address are the
// person's: the agent has no way to press them.
// The button names were read off Google's editor on 2026-12-22. The lesson has been run against a stand-in only.

export const EDITOR = 'script.google.com';

// name -> the only place on the page where it may be pressed
export const MAY_PRESS = {
  'New project': 'page',
  'Save project to Drive': 'toolbar',
  Run: 'toolbar',
  Deploy: 'toolbar',          // the menu button. The dialog's own "Deploy", which publishes, is not in this list.
  'New deployment': 'menu',
  'Web app': 'dialog',
};

export function mayPress(name, where) { return Object.hasOwn(MAY_PRESS, name) && MAY_PRESS[name] === where; }

const inEditor = (p) => p.host === EDITOR && p.editor;
export const STEPS = [
  { id: 'sign-in', who: 'person', ask: 'Sign in to the Google account whose mail this is.', done: (p) => p.host === EDITOR && p.signedIn },
  { id: 'new-project', who: 'agent', done: inEditor, act: (h) => h.press('New project', 'page') },
  { id: 'code', who: 'agent', done: (p, c) => inEditor(p) && p.code === c.code, act: (h, c) => h.setCode(c.code) },
  { id: 'save', who: 'agent', done: (p) => inEditor(p) && p.saved, act: (h) => h.press('Save project to Drive', 'toolbar') },
  { id: 'run', who: 'agent', done: (p) => p.asksAccess || p.ran, act: (h) => h.press('Run', 'toolbar') },
  { id: 'allow', who: 'person', ask: 'Google is asking whether this script may read your mail. Read what it lists, then allow it if you agree.', done: (p) => p.ran },
  { id: 'deploy-menu', who: 'agent', done: (p) => p.menu || p.dialog || p.address, act: (h) => h.press('Deploy', 'toolbar') },
  { id: 'deploy-new', who: 'agent', done: (p) => p.dialog || p.address, act: (h) => h.press('New deployment', 'menu') },
  { id: 'web-app', who: 'agent', done: (p) => p.webApp || p.address, act: (h) => h.press('Web app', 'dialog') },
  { id: 'publish', who: 'person', ask: 'Set "Execute as" to yourself and "Who has access" to Anyone, then press Deploy. This gives your script a web address; only your key opens it.', done: (p) => !!p.address },
];

/**
 * hands  { look() -> { host, signedIn, editor, code, saved, asksAccess, ran, menu, dialog, webApp, address }, press(name, where), setCode(code) }
 * person { turn(step, ask), stopped() }
 * Returns { done: true, address } or { done: false, at, why }.
 */
export async function teach({ code, hands, person, tries = 600, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const context = { code };
  for (const step of STEPS) {
    let asked = false, acted = null;
    for (let n = 0; ; n++) {
      if (person.stopped?.()) return { done: false, at: step.id, why: 'stopped' };
      const page = await hands.look();   // null while a page is loading
      if (page && step.done(page, context)) break;
      if (n >= tries) return { done: false, at: step.id, why: 'nothing changed for too long' };
      if (page && step.who === 'person') { if (!asked) { asked = true; await person.turn(step.id, step.ask); } }
      // The agent acts only on the editor's own pages, once, and again only after a long wait.
      else if (page && page.host === EDITOR && (acted === null || n - acted >= 20)) { acted = n; await step.act(hands, context); }
      await sleep(1500);
    }
  }
  return { done: true, address: (await hands.look()).address };
}

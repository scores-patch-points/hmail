import assert from 'node:assert/strict';
import { teach, mayPress, STEPS } from '../prentice/apps-script.mjs';

// A stand-in for Google's pages: each press moves it on, and the person's three moves are made when asked.
function standIn() {
  const page = { host: 'accounts.google.com' }, pressed = [], asked = [];
  const hands = {
    look: async () => ({ ...page }),
    setCode: async (code) => { page.code = code; page.saved = false; },
    press: async (name, where) => {
      assert(mayPress(name, where), `pressed ${name} in ${where}`);
      pressed.push(name);
      if (name === 'New project') page.editor = true;
      if (name === 'Save project to Drive') page.saved = true;
      if (name === 'Run') page.asksAccess = true;
      if (name === 'Deploy') page.menu = true;
      if (name === 'New deployment') page.dialog = true;
      if (name === 'Web app') page.webApp = true;
    },
  };
  const person = { turn: async (step, ask) => {
    asked.push(step); assert(ask.length > 20);
    if (step === 'sign-in') Object.assign(page, { host: 'script.google.com', signedIn: true });
    if (step === 'allow') Object.assign(page, { asksAccess: false, ran: true });
    if (step === 'publish') page.address = 'https://script.google.com/macros/s/x/exec';
  } };
  return { page, hands, person, pressed, asked };
}
const quick = { sleep: async () => {} };

const s = standIn(), out = await teach({ code: 'function doGet() {}', hands: s.hands, person: s.person, ...quick });
assert.deepEqual(out, { done: true, address: 'https://script.google.com/macros/s/x/exec' });
assert.deepEqual(s.asked, ['sign-in', 'allow', 'publish']);
assert.deepEqual(s.pressed, ['New project', 'Save project to Drive', 'Run', 'Deploy', 'New deployment', 'Web app']);

// What publishes or grants access cannot be pressed.
for (const [name, where] of [['Deploy', 'dialog'], ['Allow', 'dialog'], ['Authorize access', 'dialog'], ['Continue', 'page'], ['Delete', 'menu']]) assert(!mayPress(name, where), name);
assert.deepEqual(STEPS.filter((x) => x.who === 'person').map((x) => x.id), ['sign-in', 'allow', 'publish']);

// On a page that is not Google's editor the agent touches nothing.
const away = standIn();
Object.assign(away.page, { host: 'script.google.com.example.net', signedIn: true });
const lost = await teach({ code: 'x', hands: away.hands, person: { turn: async () => {} }, tries: 30, ...quick });
assert.equal(lost.done, false);
assert.deepEqual(away.pressed, []);
console.log('prentice lesson tests passed');

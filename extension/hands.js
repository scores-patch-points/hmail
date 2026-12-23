// What runs inside Google's pages. Each function stands alone, because it is carried into the page as it is.
export function look() {
  const seen = (e) => e && e.offsetParent !== null;
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(seen), said = dialogs.map((d) => d.innerText).join("\n");
  const model = window.monaco?.editor.getModels()[0];
  const save = document.querySelector('[aria-label="Save project to Drive"]');
  const link = dialogs.flatMap((d) => [...d.querySelectorAll("a[href]")]).map((a) => a.href).find((h) => /^https:\/\/script\.google\.com\/.*\/s\/[\w-]+\/exec$/.test(h));
  const log = [...document.querySelectorAll("*")].some((e) => e.children.length === 0 && e.textContent.trim() === "Execution completed");
  return {
    host: location.host, signedIn: location.host === "script.google.com", editor: !!model, code: model ? model.getValue() : "",
    saved: !!save && (save.disabled || save.getAttribute("aria-disabled") === "true"),
    asksAccess: said.includes("Authorization required"), ran: log,
    menu: [...document.querySelectorAll('[role="menuitem"]')].some((e) => seen(e) && e.innerText.includes("New deployment")),
    dialog: said.includes("New deployment"), webApp: said.includes("Execute as"),
    address: said.includes("Deployment ID") && link ? link : undefined,
  };
}

export function setCode(code) { window.monaco.editor.getModels()[0].setValue(code); }

// name and where have already been checked against the lesson's list; this only finds the one button.
export function press(name, where) {
  const seen = (e) => e && e.offsetParent !== null;
  const all = (q, root = document) => [...root.querySelectorAll(q)].filter(seen);
  const words = (e) => e.innerText.replace(/\s+/g, " ").trim();
  const inDialog = (e) => !!e.closest('[role="dialog"]');
  const click = (e) => (e ? (e.click(), true) : false);
  if (where === "toolbar" && name === "Save project to Drive") return click(all('[aria-label="Save project to Drive"]')[0]);
  if (where === "toolbar" && name === "Run") {
    // Only ever the setup function: another could be picked in the list beside it.
    if (!all("button").some((b) => words(b) === "setup")) return false;
    return click(all('[aria-label="Run the selected function"]')[0]);
  }
  if (where === "toolbar" && name === "Deploy") return click(all("button").find((b) => !inDialog(b) && words(b).startsWith("Deploy")));
  if (where === "menu" && name === "New deployment") return click(all('[role="menuitem"]').find((e) => e.innerText.includes("New deployment")));
  if (where === "dialog" && name === "Web app") {
    const dialog = all('[role="dialog"]')[0];
    if (!dialog) return false;
    click(all('[aria-label="Enable deployment types"]', dialog)[0]);
    // This menu's entries are checkbox items, and they answer only to a whole press, not to click() alone.
    setTimeout(() => {
      const item = all('[role^="menuitem"]').find((e) => words(e).endsWith("Web app"));
      if (!item) return;
      const r = item.getBoundingClientRect(), at = { bubbles: true, cancelable: true, view: window, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
      for (const type of ["mouseover", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]) item.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, at));
    }, 800);
    return true;
  }
  return false;
}

// A note on Google's page saying whose move it is.
export function note(text) {
  let box = document.getElementById("hmail-helper");
  if (!text) return box?.remove();
  if (!box) {
    box = document.createElement("div");
    box.id = "hmail-helper";
    box.style.cssText = "position:fixed;left:16px;bottom:16px;z-index:2147483647;max-width:340px;background:#7c2cf0;color:#fff;font:14px/1.45 system-ui;padding:14px 16px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.25)";
    document.body.appendChild(box);
  }
  box.textContent = "hmail: " + text;
}

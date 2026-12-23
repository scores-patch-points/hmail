import assert from "node:assert/strict";
import fs from "node:fs";
import { press } from "../extension/hands.js";
const at = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const manifest = JSON.parse(at("extension/manifest.json"));
assert.equal(manifest.manifest_version, 3);
// What ships in the helper is what is in the repository.
assert(at("extension/lesson.js").endsWith(at("prentice/apps-script.mjs")));
assert.equal(at("extension/script.gs"), at("script/Code.gs") + "\n" + at("script/health.gs"));
// The hands find nothing to press for anything outside the lesson: not Allow, not the Deploy that publishes.
const clicked = [];
const button = (text, dialog) => ({ offsetParent: {}, innerText: text, closest: () => (dialog ? {} : null), click: () => clicked.push(text + (dialog ? " (dialog)" : "")) });
globalThis.document = { querySelectorAll: (q) => (q === "button" ? [button("Deploy", true), button("Allow", true), button("Deploy", false), button("newKeys", false)] : []) };
for (const [name, where] of [["Deploy", "dialog"], ["Allow", "dialog"], ["Review permissions", "dialog"], ["Run", "toolbar"]]) press(name, where);
assert.deepEqual(clicked, []);
press("Deploy", "toolbar");
assert.deepEqual(clicked, ["Deploy"]);
console.log("helper tests passed");

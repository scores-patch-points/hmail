// The only link between the hmail page and the helper: start, stop, and word of how far it has got.
document.documentElement.dataset.hmailHelper = "1";
addEventListener("message", (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  if (e.data?.hmail === "helper-start" || e.data?.hmail === "helper-stop") chrome.runtime.sendMessage({ type: e.data.hmail });
});
chrome.runtime.onMessage.addListener((m) => { if (m?.type === "helper-said") window.postMessage({ hmail: "helper-said", text: m.text }, location.origin); });

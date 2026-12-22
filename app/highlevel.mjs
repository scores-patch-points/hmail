// HighLevel (GoHighLevel) contacts, read only, with a Private Integration token for one sub-account.
const API = "https://services.leadconnectorhq.com";
export async function contactsPage(token, locationId, after) {
  const url = new URL(API + "/contacts/");
  url.searchParams.set("locationId", locationId);
  url.searchParams.set("limit", "100");
  if (after?.id) { url.searchParams.set("startAfterId", after.id); url.searchParams.set("startAfter", String(after.at)); }
  const res = await fetch(url, { headers: { Authorization: "Bearer " + token, Version: "2021-07-28", Accept: "application/json" } });
  if (res.status === 401 || res.status === 403) throw new Error("HighLevel refused the token. Check it, the location ID, and that it may read contacts.");
  if (!res.ok) throw new Error("HighLevel answered " + res.status + ".");
  const body = await res.json(), list = body.contacts || [], last = list.at(-1);
  const people = list.filter((c) => c.email).map((c) => ({ email: c.email, name: c.contactName || c.name || [c.firstName, c.lastName].filter(Boolean).join(" "),
    stop: ["active", "permanent"].includes(c.dndSettings?.Email?.status) || c.dnd === true }));
  // The next page starts after the last one seen; a page that does not move on ends the walk.
  const next = list.length === 100 && last.id !== after?.id ? { id: last.id, at: body.meta?.startAfter || last.startAfter?.[0] || Date.parse(last.dateAdded) || 0 } : null;
  return { people, next };
}

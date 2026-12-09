// Serwer MCP: narzędzia zapisu (walidacja, wąska lista pól, logika etapów, wyłączniki).
// Supabase jest mockowany przez globalny fetch — test nie dotyka sieci.
import assert from "node:assert/strict";

process.env.SUPABASE_ANON_KEY = "anon";
process.env.SUPABASE_URL = "https://sb.test";
process.env.MCP_EXPOSE_PURCHASE_PRICES = "1";

const calls = [];
let uid = "u0";
let existingRooms = [{ id: 1, name: "Salon", windows: [] }];
let deal = { id: "11111111-1111-1111-1111-111111111111", client_id: 7, stage: "zaliczka", order_hardware: false, order_fabric: true, order_sewing: true };
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url), method = opt.method || "GET";
  if (u.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: uid }), { status: 200 });
  calls.push({ method, u, body: opt.body ? JSON.parse(opt.body) : null });
  const path = u.split("/rest/v1/")[1];
  if (method === "GET") {
    if (path.startsWith("deals?select=*")) return new Response(JSON.stringify([deal]));
    if (path.startsWith("deals?select=id&client_id=")) return new Response(path.includes("client_id=eq.9&") ? JSON.stringify([{ id: "x" }]) : "[]");
    if (path.startsWith("clients?select=id&id=eq.404")) return new Response("[]");
    if (path.startsWith("clients?select=id,rooms")) return new Response(path.includes("id=eq.404") ? "[]" : JSON.stringify([{ id: 5, rooms: existingRooms, updated_at: "t0" }]));
    if (path.startsWith("catalog_items?")) return new Response(path.includes("name=eq.Yita") ? JSON.stringify([{ name: "Yita", price: 90, height_cm: 300 }]) : "[]");
    return new Response(JSON.stringify([{ id: 1 }]));
  }
  return new Response(JSON.stringify([{ id: "new", ...JSON.parse(opt.body), rooms: [] }]), { status: 200 });
};

const { default: handler } = await import("../api/mcp.js");
let n = 0;
async function rpc(method, params) {
  const r = await handler(new Request("https://x.test/api/mcp", {
    method: "POST", headers: { authorization: "Bearer t" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
  }));
  return (await r.json()).result;
}
let callNo = 0;
async function call(name, args) {
  calls.length = 0;
  if (++callNo % 10 === 0 && uid !== "limit-user") uid = "u" + callNo; // limiter zapisów jest per użytkownik
  const res = await rpc("tools/call", { name, arguments: args });
  const text = res.content[0].text;
  return { err: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
}
const writes = () => calls.filter((c) => c.method !== "GET");

// lista narzędzi: odczyt z readOnlyHint, zapis bez usuwania
const { tools } = await rpc("tools/list", {});
const names = tools.map((t) => t.name);
for (const t of ["create_contact", "update_contact", "create_client", "update_client", "create_deal", "update_deal", "create_warehouse_item", "update_warehouse_item", "add_deal_cost", "update_deal_cost", "set_client_quote"]) assert.ok(names.includes(t), t);
assert.ok(!names.some((x) => /delete|remove/.test(x)), "brak narzędzi usuwających");
assert.equal(tools.find((t) => t.name === "search_clients").annotations.readOnlyHint, true);
assert.equal(tools.find((t) => t.name === "update_deal").annotations.readOnlyHint, false);

// kontrahent: walidacja i ignorowanie nieznanych pól (tenant_id nie przejdzie)
let r = await call("create_contact", { name: "ACME", role: "producent", tenant_id: "evil", id: "evil" });
assert.ok(!r.err); assert.deepEqual(writes()[0].body, { name: "ACME", role: "producent" });
r = await call("create_contact", { name: "  " }); assert.ok(r.err);
r = await call("create_contact", { name: "A", role: "szef" }); assert.ok(r.err);
r = await call("update_contact", { id: "nie-uuid", name: "A" }); assert.ok(r.err);
r = await call("update_contact", { id: "22222222-2222-2222-2222-222222222222" }); assert.ok(r.err, "pusty patch");

// zmiana kontrahenta synchronizuje wyceny (street→addr), nie faktury
r = await call("update_contact", { id: "22222222-2222-2222-2222-222222222222", street: "Długa 1", notes: "x" });
let w = writes();
assert.equal(w.length, 2);
assert.ok(w[1].u.includes("clients?contact_id=eq.2222"));
assert.deepEqual(w[1].body, { addr: "Długa 1" });
assert.ok(!calls.some((c) => c.u.includes("invoices")));

// klient: nie da się zapisać rooms/quote_no, status z whitelisty znaków, konflikt
r = await call("create_client", { name: "Jan", rooms: [{ evil: 1 }], quote_no: "OF/99" });
assert.equal(writes()[0].body.rooms.length, 1); assert.equal(writes()[0].body.rooms[0].name, "Salon"); assert.ok(!("quote_no" in writes()[0].body));
r = await call("update_client", { id: 5, status: "x; drop" }); assert.ok(r.err);
r = await call("update_client", { id: 5, status: "odrzucone", rooms: [] });
assert.ok(!("rooms" in writes()[0].body)); assert.ok(!("rooms" in r.data));
assert.ok(writes()[0].u.includes("deleted_at=is.null"));
r = await call("update_client", { id: "5 or 1=1", name: "A" }); assert.ok(r.err);

// treść wyceny: tylko zwalidowana struktura, ceny tkanin z katalogu, ochrona przed nadpisaniem
const quote = (extra = {}) => ({ client_id: 5, rooms: [
  { name: "Salon", windows: [{ name: "Okno 1", products: [
    { type: "szyna", par: { len: 506 }, c: { ks: "flex" } },
    { type: "zaslona", par: { wCm: 506, hCm: 270 }, c: { mars: "1.5", sz: "wave", split: "equal" }, fabMan: 160, fabName: "Tkanina klientki" },
    { type: "firana", par: { wCm: 355, hCm: 270 }, fabName: "Yita", tenant_id: "evil" },
  ] }] },
], ...extra });
r = await call("set_client_quote", quote());
assert.ok(!r.err, r.text);
w = writes();
assert.equal(w.length, 1); assert.ok(w[0].u.includes("clients?id=eq.5&deleted_at=is.null"));
assert.deepEqual(Object.keys(w[0].body).sort(), ["rooms", "updated_at"]);
let prods = w[0].body.rooms[0].windows[0].products;
assert.equal(prods[2].fabP, 90); assert.equal(prods[2].fabW, 300); assert.ok(!("tenant_id" in prods[2]));
assert.equal(prods[1].fabMan, 160); assert.ok(!("fabP" in prods[1]));
assert.equal(new Set(prods.map((x) => x.id)).size, 3, "unikalne id");
assert.deepEqual(r.data.warnings, []);
assert.ok(!("rooms" in r.data.client));
// model i rodzaj fałdy (kafelki w ProdCard): zapis z liczbową taśmą, bez sz
r = await call("set_client_quote", { client_id: 5, rooms: [{ name: "Salon", windows: [{ products: [{ type: "zaslona", par: { wCm: 300, hCm: 270 }, c: { model: "falda", foldType: "pojedyncza", szerokosc_tasmy: 10, mars: "1.5", split: "equal" }, fabName: "Yita" }] }] }] });
assert.ok(!r.err, r.text);
assert.deepEqual(writes()[0].body.rooms[0].windows[0].products[0].c, { model: "falda", foldType: "pojedyncza", szerokosc_tasmy: 10, mars: "1.5", split: "equal" });
for (const badC of [{ model: "kosmos" }, { foldType: "x" }, { szerokosc_tasmy: "szeroka" }, { szerokosc_tasmy: 500 }]) {
  r = await call("set_client_quote", { client_id: 5, rooms: [{ name: "Salon", windows: [{ products: [{ type: "firana", par: { wCm: 300, hCm: 270 }, c: badC }] }] }] });
  assert.ok(r.err, JSON.stringify(badC)); assert.equal(writes().length, 0);
}
// szyna: liczba sztuk (qty) jest zachowywana
r = await call("set_client_quote", { client_id: 5, rooms: [{ name: "Salon", windows: [{ products: [{ type: "szyna", par: { len: 300, qty: 2 }, c: { ks: "flex" } }] }] }] });
assert.ok(!r.err, r.text); assert.deepEqual(writes()[0].body.rooms[0].windows[0].products[0].par, { len: 300, qty: 2 });
// tkaniny spoza katalogu bez fabMan: produkt bez tkaniny + ostrzeżenie
r = await call("set_client_quote", { client_id: 5, rooms: [{ name: "Sypialnia", windows: [{ products: [{ type: "firana", par: { wCm: 219, hCm: 270 }, fabName: "Nieznana" }] }] }] });
assert.ok(!r.err); assert.equal(r.data.warnings.length, 1); assert.ok(!("fabName" in writes()[0].body.rooms[0].windows[0].products[0]));
assert.equal(writes()[0].body.rooms[0].windows[0].name, "Okno 1");
// walidacja
for (const bad of [
  { rooms: [] }, { rooms: "x" },
  { rooms: [{ name: "A", windows: [{ products: [{ type: "kosmos" }] }] }] },
  { rooms: [{ name: "A", windows: [{ products: [{ type: "szyna", par: { len: "dużo" } }] }] }] },
  { rooms: [{ name: "A", windows: [{ products: [{ type: "szyna", par: { wCm: 5 } }] }] }] },
  { rooms: [{ name: "A", windows: [{ products: [{ type: "szyna", c: { ks: "x; drop" } }] }] }] },
  { rooms: [{ name: "A", windows: [{ products: [{ type: "szyna", c: { evil: "1" } }] }] }] },
  { rooms: [{ name: " ", windows: [{ products: [] }] }] },
  { rooms: [{ name: "A", windows: [] }] },
  { client_id: "5 or 1=1" }, { client_id: 404 },
]) { r = await call("set_client_quote", { ...quote(), ...bad }); assert.ok(r.err, JSON.stringify(bad)); assert.equal(writes().length, 0, "nic nie zapisano po błędzie"); }
// nadpisanie niepustej wyceny wymaga zgody; expected_updated_at trafia do filtra
existingRooms = [{ id: 1, name: "Salon", windows: [{ id: 2, products: [{ id: 3, type: "szyna" }] }] }];
r = await call("set_client_quote", quote()); assert.ok(r.err && /replace_existing/.test(r.text)); assert.equal(writes().length, 0);
r = await call("set_client_quote", quote({ replace_existing: true, expected_updated_at: "t0" }));
assert.ok(!r.err); assert.equal(r.data.replaced, true); assert.ok(writes()[0].u.includes("updated_at=eq.t0"));
existingRooms = [{ id: 1, name: "Salon", windows: [] }];

// zlecenie: duplikat, brak klienta
r = await call("create_deal", { client_id: 9 }); assert.ok(r.err && /już zlecenie/.test(r.text));
r = await call("create_deal", { client_id: 404 }); assert.ok(r.err);
r = await call("create_deal", { client_id: 3 }); assert.ok(!r.err); assert.equal(writes()[0].body.stage, "pomiar");

// etapy: zaliczka → zamówienie ustawia deadline +4 tyg. i status klienta
r = await call("update_deal", { id: deal.id, stage: "zamowienie" });
w = writes();
assert.equal(w[0].body.stage, "zamowienie"); assert.match(w[0].body.deadline, /^\d{4}-\d{2}-\d{2}$/);
assert.deepEqual(w[1].body, { status: "nowe" }); assert.ok(w[1].u.includes("clients?id=eq.7"));
r = await call("update_deal", { id: deal.id, stage: "wycena" }); assert.ok(!r.err);
assert.ok(!("deadline" in writes()[0].body), "deadline tylko przy zaliczka→zamowienie");
r = await call("update_deal", { id: deal.id, stage: "zakonczone" });
assert.ok(writes()[0].body.closed_at); assert.deepEqual(writes()[1].body, { status: "zrealizowane" });
r = await call("update_deal", { id: deal.id, stage: "odrzucone" });
assert.deepEqual(writes()[1].body, { status: "odrzucone" });
r = await call("update_deal", { id: deal.id, stage: "kosmos" }); assert.ok(r.err);
r = await call("update_deal", { id: deal.id, visit_date: "jutro" }); assert.ok(r.err);
r = await call("update_deal", { id: deal.id, visit_date: "2026-12-10T10:30", deadline: null });
assert.equal(writes()[0].body.visit_date, "2026-12-10T10:30"); assert.equal(writes()[0].body.deadline, null);
assert.equal(writes().length, 1, "bez zmiany etapu klient nietknięty");

// ostatni krok zamówienia przenosi do realizacji
deal = { ...deal, stage: "zamowienie" };
r = await call("update_deal", { id: deal.id, order_hardware: true });
assert.equal(writes()[0].body.stage, "realizacja"); assert.ok(writes()[0].body.realizacja_since);
// zejście z realizacji czyści znacznik
deal = { ...deal, stage: "realizacja" };
r = await call("update_deal", { id: deal.id, stage: "montaz" });
assert.equal(writes()[0].body.realizacja_since, null);

// magazyn
r = await call("create_warehouse_item", { name: "Szyna", category: "szyna", quantity: -1 }); assert.ok(r.err);
r = await call("create_warehouse_item", { name: "Szyna", category: "szyna", quantity: 4, length_cm: 300 }); assert.ok(!r.err);
r = await call("create_warehouse_item", { name: "Szyna" }); assert.ok(r.err, "category wymagana");
r = await call("update_warehouse_item", { id: "33333333-3333-3333-3333-333333333333", quantity: 2, location: "A2" });
assert.equal(writes()[0].body.quantity, 2); assert.ok(writes()[0].body.updated_at);

// koszty zleceń
r = await call("add_deal_cost", { deal_id: deal.id, kind: "tkanina", amount: 1200.5, supplier: "Vadain" }); assert.ok(!r.err);
assert.equal(writes()[0].body.deal_id, deal.id);
r = await call("add_deal_cost", { deal_id: deal.id, kind: "inne" }); assert.ok(r.err, "amount wymagane");
r = await call("add_deal_cost", { deal_id: deal.id, kind: "bzdura", amount: 1 }); assert.ok(r.err);
r = await call("add_deal_cost", { deal_id: deal.id, kind: "inne", amount: "12" }); assert.ok(!r.err);

// błąd Supabase (np. RLS) trafia do klienta bez wycieku szczegółów ponad komunikat
const okFetch = globalThis.fetch;
globalThis.fetch = async (url, opt = {}) => (String(url).includes("/rest/v1/") && opt.method === "POST")
  ? new Response(JSON.stringify({ message: "new row violates row-level security policy" }), { status: 403 })
  : okFetch(url, opt);
r = await call("create_contact", { name: "A" }); assert.ok(r.err && /403/.test(r.text));
globalThis.fetch = okFetch;

// limiter zapisów: 21. zapis w minucie tego samego użytkownika jest odrzucony
uid = "limit-user";
let limited = 0;
for (let i = 0; i < 22; i++) { const x = await call("create_contact", { name: "L" + i }); if (x.err && /Za dużo zapisów/.test(x.text)) limited++; }
assert.equal(limited, 2);
// odczyty nie zużywają limitu zapisów
assert.ok(!(await call("search_clients", { query: "a" })).err);

console.log("test_mcp_write: OK");

// Serwer MCP: narzędzia poczty Outlook (Microsoft Graph). Supabase, /api/oauth/token i Graph
// są mockowane globalnym fetch — test nie dotyka sieci.
import assert from "node:assert/strict";

process.env.SUPABASE_ANON_KEY = "anon";
process.env.SUPABASE_URL = "https://sb.test";
process.env.APP_ORIGIN = "https://app.test";

const MSG = "AAMkAGI2THVSAAA=";
const graphCalls = [];
let tokenCalls = 0;
let tokenStatus = 200;
globalThis.fetch = async (url, opt = {}) => {
  const u = String(url), method = opt.method || "GET";
  if (u.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "u1" }), { status: 200 });
  if (u === "https://app.test/api/oauth/token?provider=microsoft") {
    tokenCalls++;
    assert.equal(opt.headers.Authorization, "Bearer t");
    return tokenStatus === 200
      ? new Response(JSON.stringify({ access_token: "ms-token", expires_in: 3600 }))
      : new Response(JSON.stringify({ error: "OAUTH_RECONNECT_REQUIRED" }), { status: tokenStatus });
  }
  if (u.startsWith("https://graph.microsoft.com/v1.0")) {
    assert.equal(opt.headers.Authorization, "Bearer ms-token");
    const path = u.slice("https://graph.microsoft.com/v1.0".length);
    const body = opt.body ? JSON.parse(opt.body) : null;
    graphCalls.push({ method, path, body, headers: opt.headers });
    if (path.includes("/createReply")) return new Response(JSON.stringify({ id: "REPLYDRAFT123", body: { contentType: "html", content: "<p>cytat</p>" } }), { status: 201 });
    if (path.endsWith("/send") || path === "/me/sendMail") return new Response(null, { status: 202 });
    if (method === "POST" || method === "PATCH") return new Response(JSON.stringify({ id: "DRAFT1234567890", subject: body.subject || "Re: x", toRecipients: body.toRecipients || [], webLink: "https://outlook/x" }), { status: 201 });
    if (path.startsWith("/me/messages/")) return new Response(JSON.stringify({
      id: MSG, subject: "Wycena", from: { emailAddress: { name: "Jan", address: "jan@firma.pl" } }, toRecipients: [],
      body: { contentType: "text", content: "x".repeat(25000) }, attachments: [{ name: "a.pdf", contentType: "application/pdf", size: 10, isInline: false }],
    }));
    return new Response(JSON.stringify({ value: [
      { id: "m1", subject: "Stary", from: { emailAddress: { name: "Ola", address: "ola@x.pl" } }, receivedDateTime: "2026-12-01T10:00:00Z", isRead: true },
      { id: "m2", subject: "Nowy", from: { emailAddress: { name: "Jan", address: "jan@firma.pl" } }, receivedDateTime: "2026-12-10T10:00:00Z", isRead: false, bodyPreview: "cześć" },
    ] }));
  }
  throw new Error("nieoczekiwany fetch: " + u);
};

async function load(env) {
  for (const k of ["MCP_DISABLE_MAIL", "MCP_ALLOW_MAIL_SEND", "MCP_READ_ONLY"]) delete process.env[k];
  Object.assign(process.env, env);
  const { default: handler } = await import("../api/mcp.js?" + JSON.stringify(env));
  let n = 0;
  const rpc = async (method, params) => (await (await handler(new Request("https://x.test/api/mcp", {
    method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
  }))).json()).result;
  const call = async (name, args) => {
    graphCalls.length = 0;
    const res = await rpc("tools/call", { name, arguments: args });
    const text = res.content[0].text;
    return { err: !!res.isError, text, data: res.isError ? null : JSON.parse(text) };
  };
  return { rpc, call, names: async () => (await rpc("tools/list", {})).tools.map((t) => t.name), tools: async () => (await rpc("tools/list", {})).tools };
}

// domyślnie: odczyt + szkice, bez wysyłki
let m = await load({});
let names = await m.names();
for (const t of ["search_mail", "get_mail", "create_mail_draft"]) assert.ok(names.includes(t), t);
assert.ok(!names.includes("send_mail"), "send_mail wyłączone domyślnie");
const tl = await m.tools();
assert.equal(tl.find((t) => t.name === "search_mail").annotations.readOnlyHint, true);
assert.equal(tl.find((t) => t.name === "create_mail_draft").annotations.readOnlyHint, false);
let r = await m.call("send_mail", { to: ["a@b.pl"], subject: "x", body: "y" });
assert.ok(r.err && /wyłączone/.test(r.text) && !graphCalls.length, "wysyłka zablokowana");

// search_mail bez frazy: $filter z polem sortowania na początku, $orderby, $top
r = await m.call("search_mail", { unread_only: true, from: "jan@firma.pl", date_from: "2026-12-01", limit: 5 });
assert.ok(!r.err); assert.equal(r.data.length, 2);
let g = graphCalls[0];
assert.equal(g.method, "GET");
assert.ok(g.path.startsWith("/me/mailFolders/inbox/messages?"));
const filter = decodeURIComponent(g.path.match(/\$filter=([^&]+)/)[1]);
assert.equal(filter, "receivedDateTime ge 2026-12-01T00:00:00Z and isRead eq false and from/emailAddress/address eq 'jan@firma.pl'");
assert.ok(g.path.includes("$orderby=receivedDateTime desc") && g.path.includes("$top=5"));
assert.equal(r.data[1].unread, true); assert.equal(r.data[1].from, "Jan <jan@firma.pl>");

// search_mail z frazą: $search, wyniki sortowane po dacie, filtr unread po stronie serwera MCP
r = await m.call("search_mail", { query: "wycena", folder: "sent", unread_only: true });
g = graphCalls[0];
assert.ok(g.path.startsWith("/me/mailFolders/sentitems/messages?$search="));
assert.equal(decodeURIComponent(g.path.match(/\$search=([^&]+)/)[1]), '"wycena"');
assert.ok(!g.path.includes("$orderby") && !g.path.includes("$filter"));
assert.deepEqual(r.data.map((x) => x.id), ["m2"]);

// walidacja wejścia (nic nie leci do Graph)
for (const bad of [{ folder: "../me" }, { from: "x' or 1 eq 1" }, { date_from: "wczoraj" }]) {
  r = await m.call("search_mail", bad); assert.ok(r.err, JSON.stringify(bad)); assert.equal(graphCalls.length, 0);
}
r = await m.call("get_mail", { id: "../../me" }); assert.ok(r.err && !graphCalls.length);

// get_mail: treść jako tekst, obcięta, załączniki; bez zmiany stanu
r = await m.call("get_mail", { id: MSG });
g = graphCalls[0];
assert.equal(g.method, "GET"); assert.equal(g.headers.Prefer, 'outlook.body-content-type="text"');
assert.ok(g.path.startsWith("/me/messages/" + encodeURIComponent(MSG) + "?"));
assert.equal(r.data.body.length, 20001); assert.equal(r.data.body_truncated, true);
assert.deepEqual(r.data.attachments, [{ name: "a.pdf", content_type: "application/pdf", size: 10, inline: false }]);

// szkic: nowa wiadomość (HTML ucieczka znaków), tylko POST /me/messages — żadnej wysyłki
r = await m.call("create_mail_draft", { to: ["klient@x.pl"], subject: "Oferta", body: "Dzień <b>dobry</b>\nPozdrawiam" });
assert.ok(!r.err); assert.equal(graphCalls.length, 1);
assert.equal(graphCalls[0].method, "POST"); assert.ok(graphCalls[0].path.startsWith("/me/messages?"));
assert.ok(graphCalls[0].body.body.content.includes("Dzień &lt;b&gt;dobry&lt;/b&gt;<br>Pozdrawiam"));
assert.equal(graphCalls[0].body.toRecipients[0].emailAddress.address, "klient@x.pl");
assert.equal(r.data.saved_as_draft, true);
for (const bad of [{ subject: "x", body: "y" }, { to: ["nie-email"], subject: "x", body: "y" }, { to: ["a@b.pl"], body: "y" }, { to: ["a@b.pl"], subject: "x" }]) {
  r = await m.call("create_mail_draft", bad); assert.ok(r.err, JSON.stringify(bad)); assert.equal(graphCalls.length, 0);
}

// odpowiedź: createReply + PATCH z cytatem; nic nie jest wysyłane
r = await m.call("create_mail_draft", { reply_to_id: MSG, body: "Dziękuję" });
assert.ok(!r.err); assert.equal(graphCalls.length, 2);
assert.ok(graphCalls[0].path.endsWith("/createReply"));
assert.equal(graphCalls[1].method, "PATCH");
assert.ok(graphCalls[1].body.body.content.includes("Dziękuję") && graphCalls[1].body.body.content.endsWith("<p>cytat</p>"));
assert.ok(!graphCalls.some((c) => c.path.endsWith("/send") || c.path === "/me/sendMail"));

// token Microsoft jest cache'owany między wywołaniami
assert.equal(tokenCalls, 1);

// brak połączenia Microsoft → czytelny komunikat
m = await load({ MCP_ALLOW_MAIL_SEND: "0", MCP_DISABLE_MAIL: "0" });
tokenStatus = 404;
// nowa instancja modułu = pusty cache tokenów
r = await m.call("search_mail", {});
assert.ok(r.err && /Poczta → Outlook/.test(r.text));
tokenStatus = 200;

// wysyłka włączona: szkic → send, bezpośrednio, limit 10/min
m = await load({ MCP_ALLOW_MAIL_SEND: "1" });
names = await m.names(); assert.ok(names.includes("send_mail"));
r = await m.call("send_mail", { draft_id: "DRAFT1234567890" });
assert.ok(!r.err); assert.equal(graphCalls[0].path, "/me/messages/DRAFT1234567890/send");
r = await m.call("send_mail", { to: ["a@b.pl", "c@d.pl"], subject: "Temat", body: "Treść" });
assert.ok(!r.err); assert.equal(graphCalls[0].path, "/me/sendMail");
assert.equal(graphCalls[0].body.saveToSentItems, true); assert.equal(graphCalls[0].body.message.toRecipients.length, 2);
r = await m.call("send_mail", { to: ["zły"], subject: "x", body: "y" }); assert.ok(r.err);
r = await m.call("send_mail", {}); assert.ok(r.err);
let limited = 0;
for (let i = 0; i < 12; i++) { const x = await m.call("send_mail", { draft_id: "DRAFT1234567890" }); if (x.err && /Za dużo wysłanych/.test(x.text)) limited++; }
assert.ok(limited >= 1, "limit wysyłek");

// tryb tylko do odczytu: bez szkiców i wysyłki, odczyt poczty działa
m = await load({ MCP_READ_ONLY: "1", MCP_ALLOW_MAIL_SEND: "1" });
names = await m.names();
assert.ok(names.includes("search_mail") && !names.includes("create_mail_draft") && !names.includes("send_mail"));

// wyłącznik poczty
m = await load({ MCP_DISABLE_MAIL: "1" });
names = await m.names();
assert.ok(!names.some((x) => /mail/.test(x)));
r = await m.call("search_mail", {}); assert.ok(r.err && /wyłączona/.test(r.text));

console.log("test_mcp_mail: OK");

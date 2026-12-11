// supabase/functions/ksef-autosync/index.ts
// Automatyczne pobieranie faktur z KSeF dla JEDNEGO podmiotu (bez udziału użytkownika).
// Wołane przez pg_cron → private.pd_ksef_autosync_dispatch() (migracja 0062), osobne
// wywołanie na każdy podmiot, więc podmioty synchronizują się równolegle i nie
// współdzielą limitu czasu funkcji.
//
// Robi to samo co przycisk „Pobierz z KSeF”: ksef-session (token → accessToken),
// potem ksef-receive (metadane + XML + pozycje) z oknem ostatnich 14 dni.
// Faktury już kompletne są pomijane przez ksef-receive, więc nakładające się okna
// są tanie. Jeśli zostało „remaining” (limit czasu), kolejny przebieg dokończy.
//
// Deploy: supabase functions deploy ksef-autosync --no-verify-jwt
// Sekrety (te same w ksef-autosync, ksef-session i ksef-receive):
//   supabase secrets set KSEF_CRON_SECRET=<min. 24 losowe znaki>
// Ten sam sekret w bazie: select vault.create_secret('<ten sam>', 'ksef_cron_secret');

const SB_URL = Deno.env.get("SB_URL") || "https://rkcidwusjzvfwxszotnb.supabase.co";
const WINDOW_DAYS = 14;

function jsonRes(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function eq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function saveResult(service: string, entityId: string, ok: boolean, msg: string) {
  try {
    await fetch(`${SB_URL}/rest/v1/entities?id=eq.${entityId}`, {
      method: "PATCH",
      headers: { apikey: service, Authorization: `Bearer ${service}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ksef_last_auto_sync_at: new Date().toISOString(),
        ksef_last_auto_sync_ok: ok,
        ksef_last_auto_sync_msg: msg.slice(0, 500),
      }),
    });
  } catch { /* zapis statusu nie może wywrócić synchronizacji */ }
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return jsonRes({ error: "POST only" }, 405);

  const SVC = Deno.env.get("SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const secret = Deno.env.get("KSEF_CRON_SECRET");
  if (!SVC || !secret || secret.length < 24) return jsonRes({ error: "not configured" }, 500);
  if (!eq(req.headers.get("x-cron-secret") || "", secret)) return jsonRes({ error: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return jsonRes({ error: "invalid json" }, 400); }
  const tenantId = String(body.tenantId || "");
  const entityId = String(body.entityId || "");
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(entityId)) return jsonRes({ error: "tenantId/entityId required" }, 400);

  const hdr = { "Content-Type": "application/json", "x-cron-secret": secret, "x-tenant-id": tenantId };

  try {
    // 1. Sesja KSeF (token podmiotu odszyfrowywany po stronie ksef-session)
    const sr = await fetch(`${SB_URL}/functions/v1/ksef-session`, {
      method: "POST", headers: hdr, body: JSON.stringify({ entityId }),
    });
    const sess = await sr.json().catch(() => ({}));
    if (!sr.ok || !sess.accessToken) {
      const msg = "Sesja KSeF: " + (sess.error || ("HTTP " + sr.status));
      await saveResult(SVC, entityId, false, msg);
      return jsonRes({ ok: false, error: msg }, 502);
    }

    // 2. Pobranie faktur (zakupowe + sprzedażowe) z ostatnich WINDOW_DAYS dni
    const now = new Date();
    const dateTo = now.toISOString().slice(0, 10);
    const dateFrom = new Date(now.getTime() - WINDOW_DAYS * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const rr = await fetch(`${SB_URL}/functions/v1/ksef-receive`, {
      method: "POST", headers: hdr,
      body: JSON.stringify({ accessToken: sess.accessToken, baseUrl: sess.baseUrl, direction: "all", dateFrom, dateTo, entityId }),
    });
    const r = await rr.json().catch(() => ({}));
    if (!rr.ok) {
      const msg = "Pobieranie: " + (r.error || ("HTTP " + rr.status));
      await saveResult(SVC, entityId, false, msg);
      return jsonRes({ ok: false, error: msg }, 502);
    }

    const saved = ((r.incoming && r.incoming.saved) || 0) + ((r.outgoing && r.outgoing.saved) || 0);
    const errs = ((r.incoming && r.incoming.errors) || []).concat((r.outgoing && r.outgoing.errors) || []);
    const fetched = ((r.incoming && r.incoming.fetched) || 0) + ((r.outgoing && r.outgoing.fetched) || 0);
    let msg = `Nowe/zaktualizowane: ${saved} (z ${fetched} w KSeF)`;
    if (r.remaining > 0) msg += `, zostało ${r.remaining} do dokończenia w kolejnym przebiegu`;
    if (errs.length) msg += `; błędy: ${errs.length} (np. ${errs[0].ksefNum || "?"}: ${errs[0].err || "?"})`;
    await saveResult(SVC, entityId, errs.length === 0, msg);
    return jsonRes({ ok: true, saved, fetched, remaining: r.remaining || 0, errors: errs.length });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await saveResult(SVC, entityId, false, msg);
    return jsonRes({ ok: false, error: msg }, 500);
  }
});

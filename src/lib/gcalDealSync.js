// gcalDealSync.js — terminy z karty deala (pomiar / realizacja / termin 2 / follow-up)
// jako wydarzenia w Google Calendar.
//
// Każde wydarzenie dostaje znacznik extendedProperties.private.pdKey = "<dealId>:<pole>",
// dzięki czemu zmiana daty w dealu aktualizuje istniejące wydarzenie zamiast tworzyć
// kopię, a kalendarz w aplikacji wie, że wpis z CRM ma już swój odpowiednik w Google.

var API = "https://www.googleapis.com/calendar/v3/calendars/";

export var DEAL_DATE_FIELDS = ["visit_date", "delivery_date", "delivery_date2", "followup_date"];

export function dealKey(dealId, field) { return dealId + ":" + field; }

export function parseDealKey(key) {
  var i = String(key || "").lastIndexOf(":");
  if (i < 0) return null;
  return { dealId: key.slice(0, i), field: key.slice(i + 1) };
}

export function eventDealKey(ev) {
  var pr = ev && ev.extendedProperties && ev.extendedProperties.private;
  return (pr && pr.pdKey) || null;
}

export function dealFieldTitle(field, deal) {
  if (field === "visit_date") return "Pomiar";
  if (field === "delivery_date") return "Montaż";
  if (field === "delivery_date2") return (deal && deal.install_label2) || "Wieszanie";
  return "Follow-up";
}

var DURATION_FIELD = { visit_date: "visit_duration_min", delivery_date: "delivery_duration_min", delivery_date2: "delivery2_duration_min", followup_date: "followup_duration_min" };

// Czas trwania zapisany w dealu (z godziny „DO” w oknie Google), a bez niego domyślny
function defaultDurMin(field, deal) {
  var saved = deal && Number(deal[DURATION_FIELD[field]]);
  if (saved > 0) return saved;
  if (field === "visit_date") return 60;
  if (field === "followup_date") return 30;
  return 180;
}

// Termin bez godziny (północ) → domyślnie 9:00, tak jak w oknie „Dodaj do kalendarza"
export function dealStartDate(val) {
  if (!val) return null;
  var d = new Date(val);
  if (isNaN(d.getTime())) return null;
  if (d.getHours() === 0 && d.getMinutes() === 0) d.setHours(9, 0, 0, 0);
  return d;
}

// ctx = { token, getFresh } — po 401 pobieramy świeży token i zapamiętujemy go w ctx
// Google chwilowo odrzuca zbyt szybkie serie zapytań (403 rateLimitExceeded / 429 / 5xx) —
// wtedy ponawiamy z rosnącym opóźnieniem zamiast od razu zgłaszać błąd.
var RETRY_DELAYS_MS = [1200, 2500, 5000, 9000];

function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

function isRateLimited(r) {
  if (r.status === 429 || r.status === 500 || r.status === 502 || r.status === 503) return Promise.resolve(true);
  if (r.status !== 403) return Promise.resolve(false);
  return r.clone().text().then(function (t) { return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded/i.test(t); })
    .catch(function () { return false; });
}

function req(ctx, url, opts) {
  opts = opts || {};
  function go(t) {
    var h = Object.assign({ Authorization: "Bearer " + t }, opts.headers || {});
    return fetch(url, Object.assign({}, opts, { headers: h }));
  }
  function attempt(n) {
    return go(ctx.token).then(function (r) {
      if (r.status === 401 && ctx.getFresh) {
        return ctx.getFresh().then(function (fresh) { ctx.token = fresh; return go(fresh); });
      }
      return isRateLimited(r).then(function (limited) {
        if (!limited || n >= RETRY_DELAYS_MS.length) return r;
        return sleep(RETRY_DELAYS_MS[n] + Math.random() * 400).then(function () { return attempt(n + 1); });
      });
    });
  }
  return attempt(0);
}

function json(r) {
  if (!r.ok) return r.text().then(function (t) { throw new Error("GCal " + r.status + ": " + t); });
  return r.json();
}

function tzTime(d) { return { dateTime: d.toISOString(), timeZone: "Europe/Warsaw" }; }

// Zapisy tego samego terminu (kalendarz + klucz) idą jeden po drugim. Bez tego dwie równoległe
// synchronizacje (okno „Nowe zdarzenie” i automat reagujący na zmianę deala) obie nie znajdowały
// wpisu po pdKey i obie go tworzyły — stąd kilka kopii obok siebie w Google Calendar.
var _upsertQueue = {};

export function upsertDealEvent(ctx, o) {
  var qk = o.calId + "|" + o.key;
  var prev = _upsertQueue[qk] || Promise.resolve();
  var run = prev.catch(function () {}).then(function () { return upsertDealEventNow(ctx, o); });
  var tail = run.catch(function () {});
  _upsertQueue[qk] = tail;
  tail.then(function () { if (_upsertQueue[qk] === tail) delete _upsertQueue[qk]; });
  return run;
}

// Tworzy wydarzenie albo aktualizuje już istniejące (po znaczniku pdKey).
// o: { calId, key, summary, description, location, start:Date, durMin, clientName }
function upsertDealEventNow(ctx, o) {
  var base = API + encodeURIComponent(o.calId) + "/events";

  function patch(id, body) {
    return req(ctx, base + "/" + encodeURIComponent(id), {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    }).then(json);
  }

  function findByKey() {
    return req(ctx, base + "?privateExtendedProperty=" + encodeURIComponent("pdKey=" + o.key) + "&maxResults=5")
      .then(json).then(function (d) { return (d.items || [])[0] || null; });
  }

  // Wydarzenia dodane wcześniej oknem „Dodaj do kalendarza" nie mają znacznika —
  // dopasowujemy po godzinie startu i nazwie klienta i "adoptujemy" je zamiast dublować.
  function findLegacy() {
    var url = base + "?singleEvents=true&timeMin=" + encodeURIComponent(o.start.toISOString())
      + "&timeMax=" + encodeURIComponent(new Date(o.start.getTime() + 60000).toISOString())
      + (o.clientName ? "&q=" + encodeURIComponent(o.clientName) : "");
    return req(ctx, url).then(json).then(function (d) {
      return (d.items || []).find(function (e) {
        var s = e.start && e.start.dateTime;
        return s && Math.abs(new Date(s) - o.start) < 60000 && !eventDealKey(e);
      }) || null;
    });
  }

  return findByKey().then(function (ev) {
    if (ev) {
      var cur = ev.start && ev.start.dateTime;
      var curEnd = ev.end && ev.end.dateTime;
      // forceDur: termin ustawiony świadomie w oknie nowego wydarzenia — czas trwania też ma się zgodzić
      var sameEnd = !o.forceDur || (curEnd && Math.abs(new Date(curEnd) - (o.start.getTime() + o.durMin * 60000)) < 60000);
      // forceDesc: opis wpisany świadomie w oknie „Dodaj do kalendarza” (uwaga) — nadpisuje opis istniejącego wpisu
      var descBody = (o.forceDesc && o.description && (ev.description || "") !== o.description) ? { description: o.description } : null;
      if (cur && Math.abs(new Date(cur) - o.start) < 60000 && sameEnd) return descBody ? patch(ev.id, descBody) : ev;
      var len = (!o.forceDur && cur && curEnd) ? (new Date(curEnd) - new Date(cur)) : o.durMin * 60000;
      return patch(ev.id, Object.assign({ start: tzTime(o.start), end: tzTime(new Date(o.start.getTime() + len)) }, descBody || {}));
    }
    return findLegacy().then(function (legacy) {
      if (legacy) return patch(legacy.id, { extendedProperties: { "private": { pdKey: o.key } } });
      return req(ctx, base, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: o.summary,
          description: o.description || "",
          location: o.location || undefined,
          start: tzTime(o.start),
          end: tzTime(new Date(o.start.getTime() + o.durMin * 60000)),
          extendedProperties: { "private": { pdKey: o.key } }
        })
      }).then(json);
    });
  });
}

// Usuwa z kalendarza kopie terminu deala (po znaczniku pdKey) — np. z kalendarza poprzedniego
// montażysty po zmianie montażysty. Rusza tylko wpisy z tym znacznikiem, czyli utworzone przez aplikację.
// except: lista id wydarzeń, które mają zostać.
export function deleteDealEventCopies(ctx, calId, key, except) {
  var base = API + encodeURIComponent(calId) + "/events";
  return req(ctx, base + "?privateExtendedProperty=" + encodeURIComponent("pdKey=" + key) + "&maxResults=10")
    .then(json).then(function (d) {
      var items = (d.items || []).filter(function (e) { return e.status !== "cancelled" && (!except || except.indexOf(e.id) < 0); });
      return items.reduce(function (chain, e) {
        return chain.then(function () {
          return req(ctx, base + "/" + encodeURIComponent(e.id), { method: "DELETE" }).then(function (r) {
            if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error("GCal " + r.status);
          });
        });
      }, Promise.resolve());
    })
    .catch(function (e) { console.warn("[gcal] usuwanie kopii u poprzedniego montażysty nie powiodło się", calId, e); });
}

// Przenosi „bliźniacze” kopie wydarzenia (kalendarz główny + kalendarz montażysty) na nowy termin,
// zamiast zostawiać je na starej godzinie (stąd bywały duplikaty). Szuka w każdym kalendarzu:
//  • wydarzeń ze znacznikiem pdKey = o.key,
//  • starszych wydarzeń bez znacznika, które startują o oldStart i mają w nazwie klienta.
// Wszystkie dostają nowy start/koniec oraz znacznik pdKey.
// o: { key, clientName, oldStart:Date|null, newStart:Date, newEnd:Date, skipCalId, skipId }
export function moveDealTwins(ctx, calList, o) {
  var cals = (calList && calList.length) ? calList : [{ id: "primary" }];
  return Promise.all(cals.map(function (c) {
    var base = API + encodeURIComponent(c.id) + "/events";
    var byKey = req(ctx, base + "?privateExtendedProperty=" + encodeURIComponent("pdKey=" + o.key) + "&maxResults=10")
      .then(json).then(function (d) { return d.items || []; });
    var legacy = (o.oldStart && o.clientName)
      ? req(ctx, base + "?singleEvents=true&timeMin=" + encodeURIComponent(o.oldStart.toISOString())
          + "&timeMax=" + encodeURIComponent(new Date(o.oldStart.getTime() + 60000).toISOString())
          + "&q=" + encodeURIComponent(o.clientName))
          .then(json).then(function (d) {
            return (d.items || []).filter(function (e) {
              var s = e.start && e.start.dateTime;
              return s && Math.abs(new Date(s) - o.oldStart) < 60000 && !eventDealKey(e)
                && (e.summary || "").indexOf(o.clientName) >= 0;
            });
          })
      : Promise.resolve([]);
    return Promise.all([byKey, legacy]).then(function (r) {
      var seen = {}, list = [];
      r[0].concat(r[1]).forEach(function (e) {
        if (seen[e.id] || e.status === "cancelled") return;
        if (c.id === o.skipCalId && e.id === o.skipId) return;
        seen[e.id] = true; list.push(e);
      });
      return Promise.all(list.map(function (e) {
        return req(ctx, base + "/" + encodeURIComponent(e.id), {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ start: tzTime(o.newStart), end: tzTime(o.newEnd), extendedProperties: { "private": { pdKey: o.key } } })
        }).then(json);
      }));
    }).catch(function (e) { console.warn("[gcal] przenoszenie kopii wydarzenia nie powiodło się", c.id, e); });
  }));
}

// ── Scalanie kopii tego samego terminu z różnych kalendarzy ──
// Gdy Paulina dodaje termin Darkowi (zaproszenie / wpis w jego kalendarzu / kopia z Outlooka),
// ten sam termin leży w kilku kalendarzach Google z różnymi ID. Kopie bywają niemal identyczne:
// inny zapis czasu (+01:00 vs Z), inny tytuł ("Montaż — Kowalski" vs "Montaż Kowalski"),
// brak lokalizacji. Dlatego porównujemy momenty w czasie, a nie napisy.
function evMs(t) { var v = t && (t.dateTime || t.date); var n = v ? new Date(v).getTime() : NaN; return isNaN(n) ? null : n; }

function normTitle(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9ąćęłńóśźż]+/g, " ").trim();
}

function sameTitle(a, b) {
  if (a === b) return true;
  var short = a.length <= b.length ? a : b, long = a.length <= b.length ? b : a;
  return short.length >= 4 && long.indexOf(short) >= 0; // jeden tytuł zawiera drugi
}

// Czy a i b to ten sam termin? Wydarzenia z tego samego kalendarza zlewamy tylko przy
// dokładnym dopasowaniu — dwa różne wpisy obok siebie w jednym kalendarzu mają zostać.
export function isSameCalendarEvent(a, b) {
  var as = evMs(a.start), bs = evMs(b.start);
  if (as === null || as !== bs) return false;
  var ae = evMs(a.end), be = evMs(b.end);
  var ta = normTitle(a.summary), tb = normTitle(b.summary);
  var exact = ta === tb && ae === be && String(a.location || "").trim() === String(b.location || "").trim();
  if (exact) return true;
  if (a._calId && a._calId === b._calId) return false;
  var ka = eventDealKey(a), kb = eventDealKey(b);
  if (ka && kb) return ka === kb;
  if (a.iCalUID && a.iCalUID === b.iCalUID) return true;
  if (ta === tb) return true;                    // ten sam początek i tytuł, inny koniec / lokalizacja
  return ae === be && sameTitle(ta, tb);         // ten sam początek i koniec, tytuł w skróconej/rozszerzonej formie
}

// Zwraca listę bez duplikatów. Z kopii zostaje wpis z kalendarza głównego; nazwy i kolory
// pozostałych kalendarzy trafiają do _calNames / _calOtherColors (jak dotąd).
export function mergeDuplicateEvents(events) {
  var groups = [];
  events.forEach(function (ev) {
    var g = groups.find(function (x) { return x.members.some(function (m) { return isSameCalendarEvent(m, ev); }); });
    if (!g) { g = { rep: ev, members: [] }; groups.push(g); }
    else if (ev._calPrimary && !g.rep._calPrimary) g.rep = ev;
    g.members.push(ev);
  });
  return groups.map(function (g) {
    var names = [], colors = [];
    g.members.forEach(function (m) {
      if (m._calName && names.indexOf(m._calName) < 0) names.push(m._calName);
      if (!m._calPrimary && m._calColor) colors.push(m._calColor);
    });
    return Object.assign({}, g.rep, { _calNames: names, _calOtherColors: colors });
  });
}

// Kalendarz montażysty: z jawnie zapisanego id, a gdy go brak (UI go nie ustawia) —
// po nazwie montażysty zawartej w nazwie kalendarza, tak jak w oknie „Dodaj do kalendarza".
export function installerCalendarId(deal, field, calList) {
  var second = field === "delivery_date2";
  if (field !== "delivery_date" && !second) return null;
  var id = second ? deal.installer_calendar_id2 : deal.installer_calendar_id;
  if (id && calList.some(function (c) { return c.id === id; })) return id;
  var name = String((second ? deal.installer_name2 : deal.installer_name) || "").trim().toLowerCase();
  if (!name) return null;
  var named = calList.filter(function (c) { return c.summary && c.summary.toLowerCase().indexOf(name) >= 0; });
  var exact = named.find(function (c) { return c.summary.trim().toLowerCase() === name; });
  var m = exact || named[0];
  return m ? m.id : null;
}

// Nazwa wybranego montażysty dla danego terminu (null gdy to nie termin montażowy lub nie wybrano)
export function installerNameFor(deal, field) {
  if (field !== "delivery_date" && field !== "delivery_date2") return null;
  var n = String((field === "delivery_date2" ? deal.installer_name2 : deal.installer_name) || "").trim();
  return n || null;
}

// Wysyła jeden termin deala do kalendarza głównego oraz (gdy ustawiony) kalendarza montażysty.
// opts (opcjonalne, z okna „Nowe zdarzenie”): { targets: [calId…] — własna lista kalendarzy zamiast
// głównego + montażysty, summary — własny tytuł, note — dopisek do opisu, noMontazLink — bez linku
// „Do montażu”, forceDur — dopasuj też godzinę końca istniejącego wydarzenia, durMin — czas trwania
// w minutach (z okna „Dodaj do kalendarza”), forceDesc — nadpisz opis istniejącego wpisu (uwaga) }
export function syncDealDateToGcal(ctx, deal, client, field, calList, opts) {
  opts = opts || {};
  var start = dealStartDate(deal[field]);
  if (!start) return Promise.resolve({ missingInstaller: null });
  var primary = (calList.find(function (c) { return c.primary; }) || calList[0] || {}).id || "primary";
  var instId = installerCalendarId(deal, field, calList);
  // Montażysta ma własny kalendarz → termin trafia tylko tam, bez kopii w kalendarzu głównym
  // (dwa wpisy tego samego montażu byłyby dublem). Bez kalendarza montażysty — kalendarz główny.
  var targets = (instId && instId !== primary) ? [instId] : [primary];
  if (opts.targets && opts.targets.length) targets = opts.targets.slice();
  // Wybrano montażystę, ale nie ma jego kalendarza na liście — wołający musi o tym ostrzec
  var instName = installerNameFor(deal, field);
  var missingInstaller = instName && !instId ? instName : null;

  var addr = client ? [client.addr, [client.postal, client.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") : "";
  var parts = [];
  if (client && client.name) parts.push("Klient: " + client.name);
  if (addr) parts.push("Adres: " + addr);
  if (client && client.phone) parts.push("Tel: " + client.phone);
  if (deal.title) parts.push("Deal: " + deal.title);
  if (opts.note) parts.push(opts.note);
  var title = dealFieldTitle(field, deal);

  // Termin montażowy: link do listy „Do montażu” (ctx.montazLink(deal, client) → Promise<url|null>)
  var isInstall = field === "delivery_date" || field === "delivery_date2";
  var linkP = (isInstall && !opts.noMontazLink && ctx.montazLink && client) ? ctx.montazLink(deal, client).catch(function () { return null; }) : Promise.resolve(null);

  return linkP.then(function (montazUrl) {
    if (montazUrl) parts.push("Do montażu (lista dla montażysty): " + montazUrl);
    var base = {
      key: dealKey(deal.id, field),
      summary: opts.summary || (title + (client && client.name ? " — " + client.name : "")),
      description: parts.join("\n"),
      location: addr,
      start: start,
      durMin: opts.durMin > 0 ? opts.durMin : defaultDurMin(field, deal),
      forceDur: !!opts.forceDur,
      forceDesc: !!opts.forceDesc,
      clientName: client && client.name
    };
    // Po kolei (nie naraz) — mniejsze ryzyko limitu zapytań Google
    return targets.reduce(function (chain, calId) {
      return chain.then(function () { return upsertDealEvent(ctx, Object.assign({}, base, { calId: calId })); });
    }, Promise.resolve());
  }).then(function () { return { missingInstaller: missingInstaller }; });
}

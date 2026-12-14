import { refreshSession } from './auth.js';
import { installDemoMock } from "./demoMock.js";

export const SB_URL="https://rkcidwusjzvfwxszotnb.supabase.co";
export const SB_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJrY2lkd3Vzanp2Znd4c3pvdG5iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQ2MDU4NzIsImV4cCI6MjA5MDE4MTg3Mn0.N-frD06x0MzSg8dHmz-xneA16QvVrBmAYUg3ileNpXw";

// Czyta access_token zalogowanego użytkownika z localStorage (zapisywany przez lib/auth.js).
// Zwraca null jeśli brak sesji → sbFetch używa wtedy anon key (zachowanie pre-tenant).
function getUserToken(){
  try{
    var raw=localStorage.getItem("sb_session");
    if(!raw)return null;
    var s=JSON.parse(raw);
    return s&&s.access_token?s.access_token:null;
  }catch(e){return null;}
}

function sbFetchRaw(method, path, body, tokenOverride){
  var userTok=tokenOverride!==undefined?tokenOverride:getUserToken();
  return fetch(SB_URL+"/rest/v1/"+path, {
    method: method,
    headers: {
      "apikey": SB_KEY,
      "Authorization": "Bearer "+(userTok||SB_KEY),
      "Content-Type": "application/json",
      "Prefer": method==="POST"?"return=representation":"return=representation"
    },
    body: body ? JSON.stringify(body) : undefined
  }).then(function(r){
    if(!r.ok) return r.text().then(function(t){var err=new Error(t);err.status=r.status;throw err;});
    var ct=r.headers.get("content-type")||"";
    if(ct.includes("json")) return r.json();
    return null;
  });
}

// Wrapper z auto-odswiezeniem JWT: jesli Supabase zwroci PGRST303 (JWT expired),
// odswiez sesje przez refresh_token i powtorz zapytanie raz z nowym tokenem.
// Jesli refresh_token tez wygasl (odswiezenie sie nie uda), czyscimy martwa
// sesje i przeladowujemy strone - main.jsx pokaze wtedy ekran logowania
// zamiast zostawiac surowy blad "JWT expired" w UI.
function sbFetch(method, path, body){
  return sbFetchRaw(method, path, body).catch(function(e){
    if(e.message&&e.message.indexOf("PGRST303")!==-1){
      return refreshSession().then(function(s){
        if(!s||!s.access_token){
          localStorage.removeItem("sb_session");
          window.location.reload();
          throw e;
        }
        return sbFetchRaw(method, path, body, s.access_token);
      });
    }
    throw e;
  });
}

// ── Storage: dokumenty źródłowe faktur kosztowych (prywatny bucket invoice-docs) ──
// Dostęp tylko z tokenem zalogowanego użytkownika; RLS w migracji 0082 wpuszcza wyłącznie
// ścieżki zaczynające się od jego tenant_id.
export const INVOICE_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const INVOICE_DOC_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

function tenantIdFromToken(){
  try{
    var t=getUserToken();
    if(!t)return null;
    var b=t.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    var claims=JSON.parse(decodeURIComponent(escape(atob(b))));
    return (claims.app_metadata&&claims.app_metadata.tenant_id)||null;
  }catch(e){return null;}
}

// Fetch do Storage z jednorazowym odświeżeniem wygasłego JWT (jak sbFetch).
function sbStorageFetch(method, path, opts){
  function run(tok){
    var o=opts||{};
    var headers=Object.assign({"apikey":SB_KEY,"Authorization":"Bearer "+(tok||SB_KEY)},o.headers||{});
    return fetch(SB_URL+"/storage/v1/"+path,{method:method,headers:headers,body:o.body});
  }
  return run(getUserToken()).then(function(r){
    if(r.status!==400&&r.status!==401&&r.status!==403)return r;
    return r.clone().text().then(function(t){
      if(!/exp|jwt/i.test(t))return r;
      return refreshSession().then(function(s){
        return (s&&s.access_token)?run(s.access_token):r;
      });
    });
  });
}

function storageError(r,fallback){
  return r.text().then(function(t){
    var msg=fallback;
    try{var j=JSON.parse(t);msg=j.message||j.error||fallback;}catch(e){}
    var err=new Error(msg);err.status=r.status;throw err;
  });
}

function safeFileName(name){
  var n=String(name||"dokument").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/ł/g,"l").replace(/Ł/g,"L");
  n=n.replace(/[^A-Za-z0-9._-]+/g,"_").replace(/^_+|_+$/g,"");
  return (n||"dokument").slice(-80);
}

export const sbApi = {
  // Pobierz wszystkich klient\u00f3w
  getClients: function(){
    // deleted_at is null \u2014 klienci w Koszu nie trafiaja na liste.
    return sbFetch("GET","clients?select=*&deleted_at=is.null&order=id.desc");
  },
  // Lekka lista (id + updated_at) — do odswiezania w tle bez ciagniecia ciezkiego
  // JSON-a `rooms` wszystkich klientow (zrodlo wysokiego Disk IO w Supabase).
  getClientsMeta: function(){
    return sbFetch("GET","clients?select=id,updated_at&deleted_at=is.null");
  },
  // Pelne wiersze tylko dla podanych id (zmienieni / nowi klienci).
  getClientsByIds: function(ids){
    if(!ids||!ids.length)return Promise.resolve([]);
    return sbFetch("GET","clients?select=*&deleted_at=is.null&id=in.("+ids.join(",")+")&order=id.desc");
  },
  // Kosz: klienci usunieci, ale wciaz odzyskiwalni.
  getDeletedClients: function(){
    return sbFetch("GET","clients?select=*&deleted_at=not.is.null&order=deleted_at.desc");
  },
  // Dodaj nowego klienta
  addClient: function(name, addr, phone, email, postal, city, contactId, quoteLabel){
    // Pokoj dostawal na sztywno id=1, wiec jego domyslne okno mialo id "default_1"
    // U KAZDEGO klienta. Kolizja id sprawiala, ze bledny zapis okna nie doklejal go,
    // tylko NADPISYWAL cudze wymiary (incydent 2026-09). Teraz id jest unikalne.
    var row={name:name,addr:addr,phone:phone||"",email:email||"",postal:postal||"",city:city||"",rooms:[{id:Date.now(),name:"Salon",img:IMG_ROOM_SALON,windows:[]}]};
    if(contactId)row.contact_id=contactId;
    if(quoteLabel)row.quote_label=quoteLabel;
    return sbFetch("POST","clients",row);
  },
  addClientFull: function(data){
    return sbFetch("POST","clients",data);
  },
  // Zaktualizuj rooms klienta (zapisuje ca\u0142y JSON)
  // expectedUpdatedAt (opcjonalny): jesli podany, PATCH dotyczy tylko wiersza,
  // ktorego updated_at wciaz odpowiada temu, co karta ostatnio zaladowala.
  // Chroni przed cichym nadpisaniem nowszych danych przez karte/urzadzenie
  // trzymajace w pamieci stary stan klienta (zob. incydent Bartosz Zarzecki 2026-08-25).
  updateClient: function(id, data, expectedUpdatedAt){
    var path="clients?id=eq."+id;
    if(expectedUpdatedAt) path+="&updated_at=eq."+encodeURIComponent(expectedUpdatedAt);
    return sbFetch("PATCH",path, data).then(function(rows){
      if(expectedUpdatedAt && Array.isArray(rows) && rows.length===0){
        var err=new Error("Konflikt zapisu: klient zosta\u0142 zmieniony gdzie indziej w mi\u0119dzyczasie");
        err.conflict=true;
        throw err;
      }
      return rows;
    });
  },
  // Lekki odczyt metadanych klienta \u2014 do wykrywania nieaktualnej karty
  // (zob. staleClient w App.jsx). Nie ciagnie ciezkiego JSON-a `rooms`.
  // Pelny wiersz jednego klienta — do dociagniecia swiezych danych, gdy karta
  // okaze sie nieaktualna (wiele kart / tablet wznawiajacy uspiona sesje).
  getClient: function(id){
    return sbFetch("GET","clients?id=eq."+id+"&select=*").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  getClientMeta: function(id){
    return sbFetch("GET","clients?id=eq."+id+"&select=id,updated_at").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  // Historia wersji klienta (trigger trg_clients_snapshot, migracja 0040).
  // Kazda zmiana `rooms` odklada POPRZEDNI stan do client_snapshots.
  getClientSnapshots: function(id){
    return sbFetch("GET","client_snapshots?client_id=eq."+id+"&select=id,created_at,product_count,changed_by&order=created_at.desc&limit=60");
  },
  getClientSnapshot: function(snapId){
    return sbFetch("GET","client_snapshots?id=eq."+snapId+"&select=*").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  // Usu\u0144 klienta \u2014 MIEKKO, do Kosza. Wiersz zostaje, wiec przezywaja tez
  // powiazania (deals, oferty, faktury), ktore przy twardym DELETE szly kaskada
  // i byly nie do odzyskania (incydent 2026-09-09: skasowany deal Tomaszewskiej).
  deleteClient: function(id){
    return sbFetch("PATCH","clients?id=eq."+id,{deleted_at:new Date().toISOString()});
  },
  restoreClient: function(id){
    return sbFetch("PATCH","clients?id=eq."+id,{deleted_at:null});
  },
  // Nieodwracalne. Uzywane wylacznie z Kosza, po osobnym potwierdzeniu.
  hardDeleteClient: function(id){
    return sbFetch("DELETE","clients?id=eq."+id);
  },
  updateClientStatus: function(id,status){
    return sbFetch("PATCH","clients?id=eq."+id,{status:status});
  },
  // \u2500\u2500 KONTRAHENCI (baza klient\u00f3w i dostawc\u00f3w) \u2500\u2500
  getContacts: function(){
    return sbFetch("GET","contacts?select=*&order=name.asc");
  },
  addContact: function(data){
    return sbFetch("POST","contacts",data);
  },
  updateContact: function(id,data){
    return sbFetch("PATCH","contacts?id=eq."+id,data);
  },
  // Po zapisie kontrahenta nadpisuje dane teleadresowe (name/addr/postal/city/
  // phone/email) we wszystkich powiazanych z nim wycenach (clients.contact_id).
  // Celowo NIE dotyka faktur — tam seller_snapshot/buyer_* musza zostac
  // zamrozone (wymog KSeF), zapis kontrahenta ich nie zmienia.
  syncContactToQuotes: function(contactId,data){
    if(!contactId)return Promise.resolve();
    return sbFetch("PATCH","clients?contact_id=eq."+contactId,data);
  },
  // Pierwszy deal w CRM robi z "jednorazowej transakcji" pełnoprawnego klienta.
  // Warunkowy PATCH (role=eq.jednorazowa) — inne typy zostają nietknięte.
  promoteContactToClient: function(contactId){
    if(!contactId)return Promise.resolve();
    return sbFetch("PATCH","contacts?id=eq."+contactId+"&role=eq.jednorazowa",{role:"klient"});
  },
  deleteContact: function(id){
    return sbFetch("DELETE","contacts?id=eq."+id);
  },
  // Scala duplikaty kontaktu w jeden: zapisuje polaczone dane w kontakcie glownym,
  // przepina wyceny i faktury z duplikatow na niego, a dopiero potem usuwa duplikaty
  // (kolejnosc ma znaczenie: przy bledzie w polowie nic nie ginie, krok mozna powtorzyc).
  mergeContacts: function(keepId,dupIds,merged){
    var inList="in.("+dupIds.join(",")+")";
    return sbFetch("PATCH","contacts?id=eq."+keepId,merged)
      .then(function(){ return sbFetch("PATCH","clients?contact_id="+inList,{contact_id:keepId}); })
      .then(function(){ return sbFetch("PATCH","invoices?contact_id="+inList,{contact_id:keepId}); })
      .then(function(){ return sbFetch("DELETE","contacts?id="+inList); });
  },
  // Faktury danego kontrahenta (Faza 3 \u2014 karta z histori\u0105)
  getContactInvoices: function(contactId){
    return sbFetch("GET","invoices?contact_id=eq."+contactId+"&select=*&order=created_at.desc");
  },
  // Wyceny powiazane z jakimkolwiek kontaktem (do wykrywania brakow w kontaktach)
  getLinkedClientsLite: function(){
    return sbFetch("GET","clients?select=id,name,addr,postal,city,phone,email,contact_id,updated_at&deleted_at=is.null&contact_id=not.is.null&order=updated_at.desc");
  },
  // Wyceny (clients) danego kontrahenta
  getContactQuotes: function(contactId){
    return sbFetch("GET","clients?contact_id=eq."+contactId+"&select=id,name,status,created_at&order=id.desc");
  },
  // \u2500\u2500 OFERTY (historia numer\u00f3w ofert generowanych dla klienta) \u2500\u2500
  // U\u017cywane przy \u0142\u0105czeniu faktury z ofert\u0105, na podstawie kt\u00f3rej jest wystawiana.
  getClientOffers: function(clientId){
    return sbFetch("GET","offers?client_id=eq."+clientId+"&select=*&order=created_at.desc");
  },
  addOffer: function(data){
    return sbFetch("POST","offers",data).then(function(rows){
      return Array.isArray(rows)?rows[0]:rows;
    });
  },
  // Nadaje/poprawia numer juz istniejacej oferty (np. gdy auto-numer
  // OF-YYYYMMDD-Slug trzeba zastapic recznym/docelowym numerem).
  updateOffer: function(id,data){
    return sbFetch("PATCH","offers?id=eq."+id,data).then(function(rows){
      return Array.isArray(rows)?rows[0]:rows;
    });
  },
  // \u2500\u2500 DEALS (CRM) \u2500\u2500
  getDeals: function(){
    return sbFetch("GET","deals?select=*&order=created_at.asc");
  },
  addDeal: function(clientId){
    return sbFetch("POST","deals",{client_id:clientId,stage:"pomiar",notes:"",visit_date:null,delivery_date:null,followup_date:null,acquisition:null});
  },
  updateDeal: function(id,data){
    return sbFetch("PATCH","deals?id=eq."+id,data);
  },
  deleteDeal: function(id){
    return sbFetch("DELETE","deals?id=eq."+id);
  },
  // Pracownicy wlasnego tenanta (userzy z kontem) — do przypisywania dealow w CRM.
  // Endpoint sam bierze tenant_id z JWT wywolujacego, nie trzeba go podawac.
  getTenantUsers: function(){
    return adminFetch("GET","/api/tenant/users");
  },
  // \u2500\u2500 KOSZTY ZLECENIA (strona kosztowa deala) \u2500\u2500
  // Jeden wiersz = jedno realne wydanie: zam\u00f3wienie u dostawcy albo wyp\u0142ata
  // dla monta\u017cysty. Nie myli\u0107 z clients.install_fee, kt\u00f3re jest kwot\u0105 p\u0142acon\u0105
  // PRZEZ klienta za monta\u017c.
  getDealCosts: function(dealId){
    return sbFetch("GET","deal_costs?deal_id=eq."+dealId+"&select=*&order=created_at.asc");
  },
  addDealCost: function(data){
    return sbFetch("POST","deal_costs",data).then(function(rows){
      return Array.isArray(rows)?rows[0]:rows;
    });
  },
  updateDealCost: function(id,data){
    var patch=Object.assign({},data,{updated_at:new Date().toISOString()});
    return sbFetch("PATCH","deal_costs?id=eq."+id,patch);
  },
  deleteDealCost: function(id){
    return sbFetch("DELETE","deal_costs?id=eq."+id);
  },
  // Koszty fakturowane — czytane NA \u017bYWO z faktur zakupowych powi\u0105zanych ze
  // zleceniem. Celowo NIE kopiujemy ich do deal_costs: korekta faktury ma od razu
  // poprawia\u0107 mar\u017c\u0119, a jedna kwota nie mo\u017ce mie\u0107 dw\u00f3ch \u017ar\u00f3de\u0142 prawdy.
  // Stawki kosztowe (jeden wiersz na tenant). Brak wiersza => same NULL-e,
  // czyli "stawki nieustawione" — costOf() oznaczy wtedy marze jako niepelna.
  getCostRates: function(){
    return sbFetch("GET","cost_rates?select=*&limit=1").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  upsertCostRates: function(data){
    var patch=Object.assign({},data,{updated_at:new Date().toISOString()});
    return sbFetch("GET","cost_rates?select=tenant_id&limit=1").then(function(rows){
      if(rows&&rows.length>0){
        return sbFetch("PATCH","cost_rates?tenant_id=eq."+rows[0].tenant_id,patch);
      }
      return sbFetch("POST","cost_rates",patch);
    });
  },
  getDealInvoiceCosts: function(dealId){
    return sbFetch("GET","invoices?deal_id=eq."+dealId+"&direction=eq.zakup"+
      "&select=id,number,issue_date,total_net,total_gross,seller_snapshot,status,payment_status"+
      "&order=issue_date.asc");
  },
  getAttachments: function(dealId){
    return sbFetch("GET","deal_attachments?deal_id=eq."+dealId+"&select=*&order=created_at.asc");
  },
  addAttachment: function(dealId,url,name){
    return sbFetch("POST","deal_attachments",{deal_id:dealId,url:url,name:name||""});
  },
  deleteAttachment: function(id){
    return sbFetch("DELETE","deal_attachments?id=eq."+id);
  },
  // \u2500\u2500 USER SETTINGS (mail) \u2500\u2500
  // Per-user ustawienia modu\u0142u Mail (podpis HTML, URL obrazka stopki)
  getUserSettings: function(email){
    if(!email)return Promise.resolve(null);
    return sbFetch("GET","user_settings?user_email=eq."+encodeURIComponent(email)+"&select=*").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  upsertUserSettings: function(email, data){
    if(!email)return Promise.reject(new Error("Brak email"));
    // Sprawd\u017a czy rekord ju\u017c istnieje, potem PATCH lub POST
    return sbFetch("GET","user_settings?user_email=eq."+encodeURIComponent(email)+"&select=id")
      .then(function(rows){
        var exists=rows&&rows.length>0;
        if(exists){
          // Rekord istnieje \u2014 aktualizuj przez PATCH
          return sbFetch("PATCH","user_settings?user_email=eq."+encodeURIComponent(email),data);
        } else {
          // Brak rekordu \u2014 wstaw nowy przez POST
          return sbFetch("POST","user_settings",Object.assign({user_email:email},data));
        }
      });
  },
  // ── FLAGI MAILA (kolorowe oznaczenia = kategorie Outlooka) — per tenant ──
  // Jeden wiersz na tenant, lista definicji w kolumnie jsonb `flags`.
  // Zwraca tablice albo null (brak wiersza / blad) — wtedy UI bierze domyslne.
  getMailFlags: function(){
    return sbFetch("GET","mail_flags?select=flags&limit=1").then(function(rows){
      var f=rows&&rows[0]&&rows[0].flags;
      return Array.isArray(f)?f:null;
    }).catch(function(){return null;});
  },
  // Upsert listy flag. tenant_id ustawia DEFAULT z JWT przy INSERT.
  saveMailFlags: function(list){
    var payload={flags:list||[],updated_at:new Date().toISOString()};
    return sbFetch("GET","mail_flags?select=tenant_id&limit=1").then(function(rows){
      if(rows&&rows.length){
        return sbFetch("PATCH","mail_flags?tenant_id=eq."+rows[0].tenant_id,payload);
      }
      return sbFetch("POST","mail_flags",payload);
    });
  },
  // ── WŁASNE FOLDERY POCZTY — per tenant (tabela mail_folders) ──
  // Zwraca {folders,assignments} albo null (brak wiersza / błąd) — wtedy UI bierze cache/domyślne.
  getMailFolders: function(){
    return sbFetch("GET","mail_folders?select=folders,assignments&limit=1").then(function(rows){
      var r=rows&&rows[0];
      if(!r)return null;
      return {
        folders:Array.isArray(r.folders)?r.folders:[],
        assignments:(r.assignments&&typeof r.assignments==="object"&&!Array.isArray(r.assignments))?r.assignments:{}
      };
    }).catch(function(){return null;});
  },
  saveMailFolders: function(folders,assignments){
    var payload={folders:folders||[],assignments:assignments||{},updated_at:new Date().toISOString()};
    return sbFetch("GET","mail_folders?select=tenant_id&limit=1").then(function(rows){
      if(rows&&rows.length){
        return sbFetch("PATCH","mail_folders?tenant_id=eq."+rows[0].tenant_id,payload);
      }
      return sbFetch("POST","mail_folders",payload);
    });
  },
  // Upload obrazka podpisu do bucket mail-signatures
  // Zwraca publiczny URL gotowy do wstawienia w <img src="...">
  uploadSignatureImage: function(email, file){
    if(!file)return Promise.reject(new Error("Brak pliku"));
    var safeEmail=(email||"unknown").replace(/[^a-zA-Z0-9._-]/g,"_");
    var ext=(file.name.split(".").pop()||"png").toLowerCase();
    var path=safeEmail+"/signature_"+Date.now()+"."+ext;
    return fetch(SB_URL+"/storage/v1/object/mail-signatures/"+path, {
      method: "POST",
      headers: {
        "apikey": SB_KEY,
        "Authorization": "Bearer "+SB_KEY,
        "Content-Type": file.type||"application/octet-stream",
        "x-upsert": "true"
      },
      body: file
    }).then(function(r){
      if(!r.ok) return r.text().then(function(t){throw new Error("Upload failed: "+t);});
      return SB_URL+"/storage/v1/object/public/mail-signatures/"+path;
    });
  },
  // Usuwa obrazek podpisu z bucketu (best-effort, b\u0142\u0105d nie blokuje)
  deleteSignatureImage: function(url){
    if(!url)return Promise.resolve();
    var marker="/mail-signatures/";
    var idx=url.indexOf(marker);
    if(idx<0)return Promise.resolve();
    var path=url.substring(idx+marker.length);
    return fetch(SB_URL+"/storage/v1/object/mail-signatures/"+path, {
      method: "DELETE",
      headers: {
        "apikey": SB_KEY,
        "Authorization": "Bearer "+SB_KEY
      }
    }).then(function(){return true;}).catch(function(){return false;});
  },
  // \u2500\u2500 MAIL TEMPLATES (szablony maili) \u2500\u2500
  // Pobierz wszystkie szablony posortowane po sort_order
  getMailTemplates: function(){
    return sbFetch("GET","mail_templates?select=*&order=sort_order.asc");
  },
  // Jeden szablon po template_id (null, gdy go nie ma w bazie)
  getMailTemplate: function(templateId){
    return sbFetch("GET","mail_templates?select=*&limit=1&template_id=eq."+encodeURIComponent(templateId))
      .then(function(rows){return (rows&&rows[0])||null;});
  },
  // Dodaj nowy szablon. Je\u015bli data.template_id nie podany, generuje slug z label+timestamp
  addMailTemplate: function(data){
    var payload=Object.assign({},data||{});
    if(!payload.template_id){
      var base=(payload.label||"szablon").toLowerCase()
        .replace(/\u0105/g,"a").replace(/\u0107/g,"c").replace(/\u0119/g,"e")
        .replace(/\u0142/g,"l").replace(/\u0144/g,"n").replace(/\u00f3/g,"o")
        .replace(/\u015b/g,"s").replace(/\u017a/g,"z").replace(/\u017c/g,"z")
        .replace(/[^a-z0-9]+/g,"_").replace(/^_+|_+$/g,"").substring(0,40)||"szablon";
      payload.template_id=base+"_"+Date.now();
    }
    return sbFetch("POST","mail_templates",payload);
  },
  // Aktualizuj szablon po template_id (nie po liczbowym id)
  updateMailTemplate: function(templateId, data){
    if(!templateId)return Promise.reject(new Error("Brak template_id"));
    return sbFetch("PATCH","mail_templates?template_id=eq."+encodeURIComponent(templateId),data);
  },
  // Usu\u0144 szablon po template_id
  deleteMailTemplate: function(templateId){
    if(!templateId)return Promise.reject(new Error("Brak template_id"));
    return sbFetch("DELETE","mail_templates?template_id=eq."+encodeURIComponent(templateId));
  },
  // Upload pliku za\u0142\u0105cznika sta\u0142ego szablonu maila do bucket mail-template-files
  // Zwraca obiekt {url, name, size, type} gotowy do zapisania w template_files
  uploadTemplateFile: function(templateId, file){
    if(!file)return Promise.reject(new Error("Brak pliku"));
    var safeId=String(templateId||"unknown").replace(/[^a-zA-Z0-9._-]/g,"_");
    var safeName=file.name.replace(/[^a-zA-Z0-9._-]/g,"_");
    var path=safeId+"/"+Date.now()+"_"+safeName;
    return fetch(SB_URL+"/storage/v1/object/mail-template-files/"+path, {
      method: "POST",
      headers: {
        "apikey": SB_KEY,
        "Authorization": "Bearer "+SB_KEY,
        "Content-Type": file.type||"application/octet-stream",
        "x-upsert": "true"
      },
      body: file
    }).then(function(r){
      if(!r.ok) return r.text().then(function(t){throw new Error("Upload failed: "+t);});
      return {
        url: SB_URL+"/storage/v1/object/public/mail-template-files/"+path,
        name: file.name,
        size: file.size,
        type: file.type||""
      };
    });
  },
  // Usuwa plik za\u0142\u0105cznika z bucketu mail-template-files (best-effort)
  deleteTemplateFile: function(url){
    if(!url)return Promise.resolve();
    var marker="/mail-template-files/";
    var idx=url.indexOf(marker);
    if(idx<0)return Promise.resolve();
    var path=url.substring(idx+marker.length);
    return fetch(SB_URL+"/storage/v1/object/mail-template-files/"+path, {
      method: "DELETE",
      headers: {
        "apikey": SB_KEY,
        "Authorization": "Bearer "+SB_KEY
      }
    }).then(function(){return true;}).catch(function(){return false;});
  },
  // Pobierz config (branding) wlasnego tenanta - RLS policy own_tenant pozwala
  // userowi czytac tylko swoj rekord z tabeli tenants.
  getMyTenant: function(){
    return sbFetch("GET","tenants?select=id,name,config,trial_ends_at,subscription_status,plan,is_demo&limit=1").then(function(rows){
      var t=rows&&rows[0]?rows[0]:null;
      // Flaga trybu demo - czytana przez guardy (KSeF, mail) w tym module
      try{if(typeof window!=="undefined"){window.PD_IS_DEMO=!!(t&&t.is_demo);if(window.PD_IS_DEMO)installDemoMock();}}catch(e){}
      return t;
    });
  },

  // \u2500\u2500 FAKTURY (modul Faktury \u2014 multi-tenant, JDG/VAT) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  // Ustawienia fakturowania tenanta (1 wiersz). Zwraca obiekt lub null.
  getInvoiceSettings: function(){
    return sbFetch("GET","invoice_settings?select=*&limit=1").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  // Upsert ustawien. tenant_id ustawia DEFAULT z JWT przy INSERT.
  saveInvoiceSettings: function(data){
    return sbFetch("GET","invoice_settings?select=tenant_id&limit=1").then(function(rows){
      var patch=Object.assign({},data,{updated_at:new Date().toISOString()});
      if(rows&&rows.length>0){
        return sbFetch("PATCH","invoice_settings?tenant_id=eq."+rows[0].tenant_id,patch);
      }
      return sbFetch("POST","invoice_settings",patch);
    });
  },
  // ── PODMIOTY (multi-podmiot: wiele dzialalnosci w jednym tenancie) ──────────
  // Lista podmiotow tenanta (domyslny pierwszy).
  getEntities: function(){
    return sbFetch("GET","entities?select=*&order=is_default.desc,sort_order.asc,created_at.asc");
  },
  // Utworz nowy podmiot. tenant_id z DEFAULT (JWT). Zwraca utworzony rekord.
  createEntity: function(data){
    return sbFetch("POST","entities",Object.assign({},data)).then(function(rows){
      return Array.isArray(rows)?rows[0]:rows;
    });
  },
  // Zapisz zmiany podmiotu.
  saveEntity: function(id,data){
    var patch=Object.assign({},data,{updated_at:new Date().toISOString()});
    delete patch.id; delete patch.tenant_id; delete patch.created_at;
    return sbFetch("PATCH","entities?id=eq."+id,patch);
  },
  deleteEntity: function(id){
    return sbFetch("DELETE","entities?id=eq."+id);
  },

  // Lista faktur (naglowki), najnowsze pierwsze wg daty wystawienia.
  // (created_at sortowalo wg momentu zapisu do bazy - przy synchronizacji z KSeF
  // kolejnosc zapisu nie pokrywa sie z chronologia faktur, co myliło uzytkownika)
  getInvoices: function(){
    return sbFetch("GET","invoices?select=*&order=issue_date.desc.nullslast,created_at.desc");
  },
  // Faktury potrzebne karcie deala: przypisane do zlecenia lub jeszcze bez deal_id
  // (kandydaci do powiązania) — bez faktur przypisanych do innych zleceń.
  getInvoicesForDeal: function(dealId){
    return sbFetch("GET","invoices?select=*&or=(deal_id.eq."+encodeURIComponent(dealId)+",deal_id.is.null)&order=issue_date.desc.nullslast,created_at.desc");
  },
  // Czy klientowi (wycena = clients.id) wystawiono sprzedażowy dokument EKO (niezanulowany).
  hasEkoInvoice: function(clientId){
    if(clientId==null||clientId==="")return Promise.resolve(false);
    return sbFetch("GET","invoices?client_id=eq."+encodeURIComponent(clientId)+"&doc_type=eq.eko&direction=eq.sprzedaz&status=neq.cancelled&select=id&limit=1")
      .then(function(rows){return !!(rows&&rows.length);});
  },
  // Pojedyncza faktura wraz z pozycjami (PostgREST embed).
  getInvoice: function(id){
    return sbFetch("GET","invoices?id=eq."+id+"&select=*,invoice_items(*)").then(function(rows){
      return (rows&&rows[0])||null;
    });
  },
  // Tworzy naglowek faktury (domyslnie status draft). Zwraca utworzony rekord.
  addInvoice: function(data){
    return sbFetch("POST","invoices",data).then(function(rows){
      return Array.isArray(rows)?rows[0]:rows;
    });
  },
  updateInvoice: function(id,data){
    var patch=Object.assign({},data,{updated_at:new Date().toISOString()});
    return sbFetch("PATCH","invoices?id=eq."+id,patch);
  },
  // Korekty danej faktury (z pozycjami), najnowsze pierwsze. Bez zanulowanych — liczy sie
  // ostatnia obowiazujaca korekta, bo jej stan "po" jest stanem "przed" kolejnej.
  getCorrectionsOf: function(invoiceId){
    return sbFetch("GET","invoices?corrects_invoice_id=eq."+encodeURIComponent(invoiceId)+"&status=neq.cancelled&select=*,invoice_items(*)&order=created_at.desc");
  },
  deleteInvoice: function(id){
    return sbFetch("DELETE","invoices?id=eq."+id);
  },
  // Wgrywa dokument źródłowy faktury do Storage. Zwraca {path,name,type,size} do zapisania
  // w invoices.doc_file_* (zapis nagłówka robi wywołujący).
  uploadInvoiceDoc: function(invoiceId, file){
    var tenant=tenantIdFromToken();
    if(!tenant)return Promise.reject(new Error("Brak sesji — zaloguj się ponownie"));
    if(!file)return Promise.reject(new Error("Brak pliku"));
    if(file.size>INVOICE_DOC_MAX_BYTES)return Promise.reject(new Error("Plik jest za duży (limit 10 MB)"));
    var type=file.type||"";
    if(INVOICE_DOC_TYPES.indexOf(type)<0)return Promise.reject(new Error("Dozwolone formaty: PDF, JPG, PNG, WEBP, HEIC"));
    var path=tenant+"/"+invoiceId+"/"+Date.now()+"_"+safeFileName(file.name);
    return sbStorageFetch("POST","object/invoice-docs/"+path,{headers:{"Content-Type":type},body:file}).then(function(r){
      if(!r.ok)return storageError(r,"Nie udało się wgrać pliku ("+r.status+")");
      return {path:path,name:file.name,type:type,size:file.size};
    });
  },
  // Pobiera dokument jako blob: URL (do podglądu w nowej karcie). Wywołujący zwalnia URL.
  getInvoiceDocBlob: function(path){
    return sbStorageFetch("GET","object/authenticated/invoice-docs/"+path).then(function(r){
      if(!r.ok)return storageError(r,"Nie udało się pobrać pliku ("+r.status+")");
      return r.blob();
    });
  },
  getInvoiceDocUrl: function(path){
    return sbApi.getInvoiceDocBlob(path).then(function(b){return URL.createObjectURL(b);});
  },
  // Usuwa plik ze Storage; brak pliku nie jest błędem.
  deleteInvoiceDoc: function(path){
    if(!path)return Promise.resolve();
    return sbStorageFetch("DELETE","object/invoice-docs/"+path).then(function(r){
      if(!r.ok&&r.status!==404)return storageError(r,"Nie udało się usunąć pliku ("+r.status+")");
    });
  },
  // \u2500\u2500 Pozycje faktury \u2500\u2500
  getInvoiceItems: function(invoiceId){
    return sbFetch("GET","invoice_items?invoice_id=eq."+invoiceId+"&select=*&order=position.asc");
  },
  // Zastepuje wszystkie pozycje faktury nowym zestawem (wstrzykuje invoice_id).
  replaceInvoiceItems: function(invoiceId, items){
    return sbFetch("DELETE","invoice_items?invoice_id=eq."+invoiceId).then(function(){
      if(!items||!items.length)return [];
      return sbFetch("POST","invoice_items",items.map(function(it){
        return Object.assign({},it,{invoice_id:invoiceId});
      }));
    });
  },
  // Atomowe nadanie kolejnego numeru (RPC, bez wyscigow). Zwraca int.
  // entityId (opcjonalny): osobna numeracja per podmiot. Gdy null -> podmiot domyslny.
  nextInvoiceNumber: function(docType, period, entityId){
    if(entityId){
      return sbFetch("POST","rpc/next_invoice_number",{p_entity_id:entityId,p_doc_type:docType,p_period:period});
    }
    return sbFetch("POST","rpc/next_invoice_number",{p_doc_type:docType,p_period:period});
  },
  // Numery wszystkich dokumentow podmiotu — do wyliczenia REALNIE najwyzszego numeru
  // w biezacym okresie. Licznik invoice_counters potrafi byc w tyle za stanem
  // faktycznym (sync KSeF, import bazy, dekrementacja przy usuwaniu), wiec przy
  // nadawaniu numeru opieramy sie na tabeli invoices, a licznik tylko dociagamy.
  listInvoiceNumbers: function(entityId){
    var q="invoices?select=id,number,issue_date,doc_type,direction&order=issue_date.desc&limit=2000";
    if(entityId) q+="&entity_id=eq."+encodeURIComponent(entityId);
    return sbFetch("GET",q);
  },
  // Czy numer jest juz uzyty przez inny dokument tego podmiotu? Licznik
  // invoice_counters potrafi zostac w tyle za realnie uzytymi numerami (sync z KSeF,
  // przywrocenie bazy, decrementInvoiceCounter przy usuwaniu), wiec kazdy kandydat na
  // numer weryfikujemy jeszcze w tabeli invoices. exceptId pozwala pominac edytowana
  // fakture (jej wlasny numer nie jest kolizja).
  invoiceNumberExists: function(number, entityId, exceptId){
    var enc=encodeURIComponent;
    var q="invoices?select=id&limit=1&number=eq."+enc(number);
    if(entityId) q+="&entity_id=eq."+enc(entityId);
    if(exceptId) q+="&id=neq."+enc(exceptId);
    return sbFetch("GET",q).then(function(rows){return !!(rows&&rows.length);});
  },
  // Dekrementuje licznik przy wycofaniu faktury (usuwa wiersz gdy last_number <= 1)
  // entityId (opcjonalny): licznik jest per podmiot.
  decrementInvoiceCounter: function(docType, period, entityId){
    var enc=encodeURIComponent;
    var filt="doc_type=eq."+enc(docType)+"&period=eq."+enc(period)+(entityId?("&entity_id=eq."+enc(entityId)):"");
    return sbFetch("GET","invoice_counters?"+filt+"&select=last_number")
      .then(function(rows){
        var cur=rows&&rows[0]&&rows[0].last_number;
        if(!cur||cur<=0) return;
        if(cur<=1){
          return sbFetch("DELETE","invoice_counters?"+filt);
        }
        return sbFetch("PATCH","invoice_counters?"+filt,{last_number:cur-1});
      });
  },

  // Magazyn
  getWarehouseItems: function(){
    return sbFetch("GET","warehouse_items?select=*&order=category.asc,name.asc");
  },
  addWarehouseItem: function(data){
    return sbFetch("POST","warehouse_items",Object.assign({},data,{created_at:new Date().toISOString(),updated_at:new Date().toISOString()}));
  },
  updateWarehouseItem: function(id,data){
    return sbFetch("PATCH","warehouse_items?id=eq."+id,Object.assign({},data,{updated_at:new Date().toISOString()}));
  },
  deleteWarehouseItem: function(id){
    return sbFetch("DELETE","warehouse_items?id=eq."+id);
  },

  // Katalog produktow (nadpisania + produkty wlasne)
  getCatalogItems: function(){
    return sbFetch("GET","catalog_items?select=*");
  },
  addCatalogItem: function(data){
    return sbFetch("POST","catalog_items",Object.assign({},data,{created_at:new Date().toISOString(),updated_at:new Date().toISOString()}));
  },
  updateCatalogItem: function(id,data){
    return sbFetch("PATCH","catalog_items?id=eq."+id,Object.assign({},data,{updated_at:new Date().toISOString()}));
  },
  deleteCatalogItem: function(id){
    return sbFetch("DELETE","catalog_items?id=eq."+id);
  },
  // Import zbiorczy: nowe pozycje jednym POST-em (tablica), aktualizacje osobnymi PATCH-ami.
  bulkAddCatalogItems: function(list){
    var now=new Date().toISOString();
    return sbFetch("POST","catalog_items",list.map(function(d){return Object.assign({},d,{created_at:now,updated_at:now});}));
  },
  // Cenniki uslug per tenant (tabela tenant_price_lists, migracja 0055)
  getPriceLists: function(){
    return sbFetch("GET","tenant_price_lists?select=*&order=created_at.asc");
  },
  addPriceList: function(title,rows){
    return sbFetch("POST","tenant_price_lists",{title:title,rows:rows});
  },
  deletePriceList: function(id){
    return sbFetch("DELETE","tenant_price_lists?id=eq."+id);
  },

  // Szyny KS - scinki
  getRailScraps: function(){
    return sbFetch("GET","rail_scraps?select=*&order=length_cm.desc").then(function(rows){
      return (rows||[]).map(function(r){
        return Object.assign({},r,{rail_type: r.rail_type==="Szyna KS"?"KS":r.rail_type});
      });
    });
  },
  addRailScrap: function(data){
    return sbFetch("POST","rail_scraps",Object.assign({},data,{created_at:new Date().toISOString()}));
  },
  // Dodaje wiele sztuk naraz (np. kilka odcinków tej samej długości) — jeden POST z tablicą wierszy.
  addRailScraps: function(dataArr){
    var now=new Date().toISOString();
    return sbFetch("POST","rail_scraps",(dataArr||[]).map(function(d){return Object.assign({},d,{created_at:now});}));
  },
  deleteRailScrap: function(id){
    return sbFetch("DELETE","rail_scraps?id=eq."+id);
  },
  // Edycja / usuwanie grupy identycznych odcinków (panel Magazyn → Szyny): jedno żądanie na listę id.
  updateRailScraps: function(ids,data){
    if(!ids||!ids.length) return Promise.resolve([]);
    return sbFetch("PATCH","rail_scraps?id=in.("+ids.join(",")+")",data);
  },
  deleteRailScraps: function(ids){
    if(!ids||!ids.length) return Promise.resolve([]);
    return sbFetch("DELETE","rail_scraps?id=in.("+ids.join(",")+")");
  },
  // Publiczny link „Do montażu” (tabela montaz_shares, migracja 0075): jeden wiersz na deal.
  // Zapisuje snapshot listy i zwraca token — przy istniejącym wierszu token zostaje ten sam,
  // więc link wklejony wcześniej do kalendarza dalej działa i pokazuje świeże dane.
  upsertMontazShare: function(dealId,payload){
    var now=new Date().toISOString();
    return sbFetch("GET","montaz_shares?select=token&deal_id=eq."+encodeURIComponent(dealId)+"&limit=1").then(function(rows){
      if(rows&&rows.length){
        return sbFetch("PATCH","montaz_shares?deal_id=eq."+encodeURIComponent(dealId),{payload:payload,updated_at:now}).then(function(r){
          return (r&&r[0]&&r[0].token)||rows[0].token;
        });
      }
      return sbFetch("POST","montaz_shares",{deal_id:dealId,payload:payload}).then(function(r){
        return r&&r[0]&&r[0].token;
      });
    });
  },
  // ── MAIL RECIPIENTS HISTORY (historia adresów odbiorców) ──
  // Pobiera zapisane adresy pasujące do query (dla podpowiedzi w polu Do:)
  searchMailRecipients: function(query){
    if(!query)return Promise.resolve([]);
    var q=query.toLowerCase().replace(/[%_]/g,"");
    // Dwa osobne zapytania: po email i po nazwie, łączymy po stronie klienta
    var byEmail=sbFetch("GET","mail_recipients?email_lower=ilike.*"+encodeURIComponent(q)+"*&order=last_used_at.desc&limit=8");
    var byName=sbFetch("GET","mail_recipients?name=ilike.*"+encodeURIComponent(q)+"*&order=last_used_at.desc&limit=8");
    return Promise.all([byEmail,byName]).then(function(results){
      var seen={}, merged=[];
      (results[0]||[]).concat(results[1]||[]).forEach(function(r){
        if(r&&r.email_lower&&!seen[r.email_lower]){seen[r.email_lower]=1;merged.push(r);}
      });
      return merged.slice(0,8);
    }).catch(function(){return [];});
  },
  // Zapisuje/aktualizuje adres odbiorcy po wysłaniu maila (upsert po email_lower)
  upsertMailRecipient: function(email, name){
    if(!email)return Promise.resolve();
    var emailLower=email.toLowerCase().trim();
    var userTok=getUserToken();
    return fetch(SB_URL+"/rest/v1/mail_recipients",{
      method:"POST",
      headers:{
        "apikey":SB_KEY,
        "Authorization":"Bearer "+(userTok||SB_KEY),
        "Content-Type":"application/json",
        "Prefer":"resolution=merge-duplicates,return=minimal"
      },
      // Pusta nazwa nie nadpisuje wcześniej zapisanej (merge-duplicates)
      body:JSON.stringify(Object.assign({email:email.trim(),email_lower:emailLower,last_used_at:new Date().toISOString()},name?{name:name}:{}))
    }).catch(function(){return null;});
  }
};

// \u2500\u2500 SUPABASE STORAGE IMAGES \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
var SB_STORAGE = SB_URL + "/storage/v1/object/public/assets/porter-design-assets/";

function imgUrl(path) {
  return SB_STORAGE + path + "?v=2";
}

// Logo
var LOGO_SRC          = imgUrl("logo.png");

// Pokoje
var IMG_ROOM_SALON    = imgUrl("rooms/salon.jpg");
var IMG_ROOM_KUCHNIA  = imgUrl("rooms/kuchnia.jpg");
var IMG_ROOM_SYPIALNIA= imgUrl("rooms/sypialnia.jpg");
var IMG_ROOM_POK\u00d3J    = imgUrl("rooms/pokoj.jpg");
var IMG_ROOM_GABINET  = imgUrl("rooms/gabinet.jpg");
var IMG_OKNO          = imgUrl("rooms/okno.jpg");

// \u017baluzje
var IMG_JZ_ALUMINIUM  = imgUrl("zaluzje/aluminium.jpg");
var IMG_JZ_BAMBOO     = imgUrl("zaluzje/bamboo.jpg");
var IMG_JZ_BASSWOOD   = imgUrl("zaluzje/basswood.jpg");

// Rolety
var IMG_ROLETA_RELAX              = imgUrl("rolety/relax.jpg");
var IMG_ROLETA_PRINT              = imgUrl("rolety/print.jpg");
var IMG_ROLETA_BACK               = imgUrl("rolety/back.jpg");
var IMG_ROLETA_PODSZEWKA          = imgUrl("rolety/podszewka.jpg");
var IMG_ROLETA_DUO                = imgUrl("rolety/duo.jpg");
var IMG_ROLETA_FRONT              = imgUrl("rolety/front.jpg");
var IMG_ROLETA_CASCADE            = imgUrl("rolety/cascade.jpg");
var IMG_ROLETA_LANCUSZEK_BIALY    = imgUrl("rolety/lancuszek-bialy.jpg");
var IMG_ROLETA_LANCUSZEK_METALOWY = imgUrl("rolety/lancuszek-metalowy.jpg");

// Zas\u0142ony / fa\u0142dy
var IMG_FALDA_POJEDYNCZA = imgUrl("zasony/falda-pojedyncza.jpg");
var IMG_FALDA_PODWOJNA   = imgUrl("zasony/falda-podwojna.jpg");
var IMG_FALDA_POTROJNA   = imgUrl("zasony/falda-potrojna.jpg");
var IMG_FALDA_PLASKA     = imgUrl("zasony/falda-plaska.jpg");
var IMG_FALDA_STUDIO     = imgUrl("zasony/falda-studio.jpg?v=3");
var IMG_MODEL_TASMA      = imgUrl("zasony/model-tasma.jpg");
var IMG_MODEL_WAVE       = imgUrl("zasony/model-wave.jpg");
var IMG_MODEL_FALDA      = imgUrl("zasony/model-falda.jpg");

// ── ADMIN API (super-admin only, calls /api/admin/* on backend) ──────────
// Backend weryfikuje JWT + is_super_admin, dopiero potem uzywa service_role key
// do operacji privileged (tworzenie tenantow, userow, ban/unban).
function adminFetch(method, path, body){
  var userTok=getUserToken();
  return fetch(path, {
    method: method,
    headers: {
      "Authorization": "Bearer "+(userTok||""),
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  }).then(function(r){
    return r.text().then(function(t){
      if(!r.ok){
        var msg=t;
        try{var j=JSON.parse(t);msg=j.error||j.message||t;}catch(e){}
        throw new Error(msg||("HTTP "+r.status));
      }
      return t ? JSON.parse(t) : null;
    });
  });
}

// ── KSeF API (wywołuje Edge Functions api/ksef/*) ─────────────────────────
// Front przekazuje swój JWT — backend weryfikuje, odszyfruje token KSeF i woła MF API.
function ksefFetchRaw(method, path, body, tokenOverride) {
  var userTok = tokenOverride !== undefined ? tokenOverride : getUserToken();
  // Mapuj /api/ksef/X → Supabase Edge Function ksef-X
  // (Deno runtime: pełne biblioteki krypto + dostęp do sieci, bez ograniczeń Vercel Hobby)
  var url = path;
  var m = path.match(/^\/api\/ksef\/(.+)$/);
  if (m) url = SB_URL + "/functions/v1/ksef-" + m[1];
  return fetch(url, {
    method: method,
    headers: {
      "apikey": SB_KEY,
      "Authorization": "Bearer " + (userTok || SB_KEY),
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  }).then(function(r) {
    return r.text().then(function(t) {
      var data;
      try { data = JSON.parse(t); } catch(e) { data = { error: t }; }
      if (!r.ok) throw Object.assign(new Error(data.error || ("HTTP " + r.status)), { detail: data.detail, status: r.status });
      return data;
    });
  });
}

// Wrapper z auto-refresh JWT: jeśli Edge Function zwróci 401/invalid jwt,
// odśwież sesję Supabase i ponów request z nowym tokenem.
function ksefFetch(method, path, body) {
  return ksefFetchRaw(method, path, body).catch(function(e) {
    var is401 = e.status === 401 || (e.message && (e.message.indexOf("invalid jwt") !== -1 || e.message.indexOf("missing jwt") !== -1));
    if (is401) {
      return refreshSession().then(function(s) {
        if (!s || !s.access_token) throw e;
        return ksefFetchRaw(method, path, body, s.access_token);
      });
    }
    throw e;
  });
}

export const ksefApi = {
  // entityId (opcjonalny, wszedzie): credentiale/sesja KSeF sa per podmiot.
  // Gdy pominiety -> backend uzywa podmiotu domyslnego (wsteczna zgodnosc).
  // Sprawdź czy token KSeF jest zapisany (nie zwraca samego tokenu)
  getTokenStatus: function(entityId) {
    return ksefFetch("GET", "/api/ksef/token" + (entityId ? ("?entityId=" + encodeURIComponent(entityId)) : ""));
  },
  // Zapisz certyfikat KSeF — certPem i keyPem to zawartość plików .crt / .key
  saveCert: function(certPem, keyPem, keyPass, env, entityId) {
    return ksefFetch("POST", "/api/ksef/token", { certPem: certPem, keyPem: keyPem, keyPass: keyPass || "", env: env || "test", entityId: entityId || null });
  },
  // Zapisz token KSeF (autoryzacyjny) dla podmiotu.
  saveToken: function(token, env, entityId) {
    return ksefFetch("POST", "/api/ksef/token", { token: token, env: env || "test", entityId: entityId || null });
  },
  // Usuń token KSeF
  deleteToken: function(entityId) {
    return ksefFetch("DELETE", "/api/ksef/token" + (entityId ? ("?entityId=" + encodeURIComponent(entityId)) : ""));
  },
  // Uwierzytelnij w KSeF 2.0 → zwraca { accessToken, refreshToken, expiresAt, baseUrl }
  openSession: function(entityId) {
    return ksefFetch("POST", "/api/ksef/session", entityId ? { entityId: entityId } : {});
  },
  // Wyślij fakturę sprzedażową do KSeF 2.0
  sendInvoice: function(invoiceId, accessToken, baseUrl) {
    if(typeof window!=="undefined"&&window.PD_IS_DEMO)return Promise.reject(new Error("Tryb demo \u2014 wysy\u0142ka do KSeF jest symulowana"));
    return ksefFetch("POST", "/api/ksef/send", { invoiceId: invoiceId, accessToken: accessToken, baseUrl: baseUrl });
  },
  checkStatus: function(invoiceId, accessToken, baseUrl) {
    return ksefFetch("POST", "/api/ksef/status", { invoiceId: invoiceId, accessToken: accessToken, baseUrl: baseUrl });
  },
  // Pobierz pełny XML i dane pojedynczej faktury z KSeF
  getInvoice: function(accessToken, baseUrl, ksefNumber) {
    return ksefFetch("POST", "/api/ksef/invoice", { accessToken: accessToken, baseUrl: baseUrl, ksefNumber: ksefNumber });
  },
  // Pobierz faktury z KSeF 2.0 (kosztowe i/lub sprzedażowe)
  receiveInvoices: function(accessToken, baseUrl, direction, dateFrom, dateTo, entityId) {
    return ksefFetch("POST", "/api/ksef/receive", { accessToken: accessToken, baseUrl: baseUrl, direction: direction, dateFrom: dateFrom, dateTo: dateTo, entityId: entityId });
  },
};

export const adminApi = {
  // Lista wszystkich tenantow z agregowanymi countsami userow i klientow
  getTenants: function(){
    return adminFetch("GET","/api/admin/tenants");
  },
  // Tworzy nowego tenanta. Zwraca pelny rekord z wygenerowanym uuid
  createTenant: function(name){
    return adminFetch("POST","/api/admin/tenants",{name:name});
  },
  // Trwale usuwa tenanta wraz z danymi i kontami (wymaga wpisania jego nazwy jako potwierdzenia)
  deleteTenant: function(tenantId, confirmName){
    return adminFetch("DELETE","/api/admin/tenants",{id:tenantId,confirm_name:confirmName});
  },
  // Lista userow w danym tenancie (filtruje po app_metadata.tenant_id)
  getUsers: function(tenantId){
    return adminFetch("GET","/api/admin/users?tenant_id="+encodeURIComponent(tenantId));
  },
  // Tworzy nowego usera. data = {email, password, tenant_id, is_tenant_admin}
  createUser: function(data){
    return adminFetch("POST","/api/admin/users",data);
  },
  // Ban/unban: action = "suspend" | "reactivate"
  setUserBan: function(userId, action){
    return adminFetch("PATCH","/api/admin/users",{user_id:userId,action:action});
  },
  // Edytuje display_name/color istniejacego usera (widoczne jako awatar w CRM)
  updateUserProfile: function(userId, data){
    return adminFetch("PATCH","/api/admin/users",{user_id:userId,action:"update_profile",display_name:data.display_name,color:data.color});
  },
  // Aktualizuje config (branding) tenanta. config = {brand_name, logo_url}
  updateTenant: function(tenantId, config){
    return adminFetch("PATCH","/api/admin/tenants",{id:tenantId,config:config});
  }
};

// ── MAIL API (transakcyjny, przez Resend) ────────────────────────────────────
// Wywołuje /api/mail/send z JWT zalogowanego usera.
// Używany przez frontend do: resetu hasła, przypomnień o trialu itp.
// Maile przy rejestracji (welcome) są wysyłane server-side z api/admin/*.

function mailFetch(template, to, data) {
  if(typeof window!=="undefined"&&window.PD_IS_DEMO)return Promise.reject(new Error("Tryb demo \u2014 wysy\u0142ka maili jest symulowana"));
  var userTok = getUserToken();
  return fetch('/api/mail/send', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + (userTok || ''),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ template: template, to: to, data: data || {} }),
  }).then(function(r) {
    return r.json().then(function(d) {
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      return d;
    });
  });
}

export const mailApi = {
  // Reset hasła — wysyła link generowany przez Supabase
  sendPasswordReset: function(email, resetUrl) {
    return mailFetch('password_reset', email, { reset_url: resetUrl });
  },
  // Przypomnienie o kończącym się trialu (tylko tenant-admin lub super-admin)
  sendTrialExpiring: function(email, brandName, trialEndDate, upgradeUrl) {
    return mailFetch('trial_expiring', email, {
      brand_name: brandName,
      trial_end_date: trialEndDate,
      upgrade_url: upgradeUrl,
    });
  },
};

// ── STRIPE API (checkout/billing) ────────────────────────────────────────────
// Wywołuje /api/stripe/checkout z JWT zalogowanego usera (musi być tenant-admin).

export const stripeApi = {
  // plan = "start" | "studio" | "pro" — zwraca Promise<string> (URL do Stripe Checkout)
  createCheckoutSession: function(plan) {
    var userTok = getUserToken();
    return fetch('/api/stripe/checkout', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + (userTok || ''),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ plan: plan }),
    }).then(function(r) {
      return r.json().then(function(d) {
        if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
        return d.url;
      });
    });
  },
};


// src/lib/mailTemplates.js
// Szablony maili używane przez aplikację (faktury, wyceny, zamówienia) mają stały
// template_id w tabeli mail_templates, więc Paulina edytuje je w Poczta → Szablony.
// Tu leżą ich domyślne treści: używane, gdy wiersza nie ma w bazie (przed migracją 0057
// albo po jego skasowaniu), oraz przez przycisk „Przywróć treść domyślną".
import { sbApi } from './supabase.js';

function P(t){return "<div>"+t+"</div>";}
var SP="<div><br></div>";
function J(arr){return arr.filter(Boolean).join(SP);}

// Kolejność = kolejność na liście Poczta → Szablony (migracja 0085 ustawia ją w bazie tak samo):
// najpierw oferty dla klienta, potem płatności, potem po realizacji, na końcu dostawcy i szwalnie.
export var TEMPLATE_ORDER = [
  "wstepna","wycena_po_spotkaniu","wycena_eko_owu",
  "faktura_zaliczkowa","wplata_start","eko_start","faktura","ponaglenie",
  "instrukcja_prania","opinia",
  "zamowienie_tkaniny","zamowienie_osprzetu","zlecenie_szycia"
];

// Zasłony i rolety mają osobne PDF-y z rodzajami szycia. W praktyce (ostatnie wysyłki) idzie tylko ten PDF,
// który dotyczy oferty, więc plik rolet dołączamy tylko wtedy, gdy w wycenie jest roleta rzymska.
var ROMAN_TYPES={roleta:1,shadow:1};
export function clientHasRomanBlinds(client){
  var rooms=(client&&client.rooms)||[];
  return rooms.some(function(r){
    return (r.windows||[]).some(function(w){
      return (w.products||[]).some(function(p){return !!ROMAN_TYPES[p.type];});
    });
  });
}
export function filterOfferFiles(files, client){
  var withRoman=clientHasRomanBlinds(client);
  return (files||[]).filter(function(f){return withRoman||!/rolet/i.test(f.name||"");});
}

export var SYSTEM_TEMPLATES = {
  // ── Oferty dla klienta ─────────────────────────────────────────────────────
  wstepna: {
    label:"Wstępna wycena", icon:"📨",
    subject:"Wycena aranżacji okiennych",
    body:J([
      P("Dzień dobry,"),
      P("Dziękuję za przesłane zapytanie, w odpowiedzi przesyłam wstępną, orientacyjną wycenę oraz informacje odnośnie rodzajów szycia w ofercie. Wycena może ulec zmianie po uwzględnieniu wyboru tkanin, dodatkowych ustaleń i warunków montażowych."),
      P("Podane ceny są cenami brutto, wyszczególniony jest również koszt montażu, obejmujący montaż osprzętu, powieszenie, wyprasowanie i ułożenie dekoracji."),
      P("Informacje organizacyjne:"),
      P("<b>Spotkanie:</b> W przypadku zainteresowania, umawiamy się na spotkanie u Państwa na dobór tkanin i wykonanie dokładnego pomiaru. Koszt spotkania wynosi 250 zł i jest odejmowany od całości zamówienia. Po spotkaniu przesyłam dokładną wycenę.")
        +P("<b>Warunki płatności:</b> Rozpoczęcie zamówienia następuje po wpłacie zaliczki w wysokości 50% wartości zlecenia.")
        +P("<b>Czas realizacji:</b> Wynosi ok. 5 tygodni od momentu zaksięgowania wpłaty."),
      P("W razie jakichkolwiek pytań, pozostaję do dyspozycji.")
    ]),
    // Pliki leżą w public/mail-att/; PDF rolet jest dołączany tylko, gdy w wycenie są rolety rzymskie
    // (patrz filterOfferFiles). W bazie można je zastąpić załącznikami szablonu.
    files:[
      {name:"Zasłony-Firany_PD.pdf",url:"/mail-att/Zaslony-Firany_PD.pdf"},
      {name:"Rolety_rzymskie_PD.pdf",url:"/mail-att/Rolety_rzymskie_PD.pdf"}
    ]
  },
  wycena_po_spotkaniu: {
    label:"Wycena po spotkaniu", icon:"📋",
    subject:"Oferta aranżacji okiennych",
    body:J([
      P("Dzień dobry,"),
      P("Bardzo dziękuję za niezwykle miłe spotkanie. Zgodnie z naszymi ustaleniami, w załączniku przesyłam ofertę oraz dokładne informacje dotyczące aranżacji okiennych."),
      P("Poniżej przesyłam kluczowe informacje organizacyjne:"),
      P("<b>Warunki płatności:</b> Rozpoczęcie zamówienia następuje po wpłacie zaliczki w wysokości 50% wartości zlecenia.")
        +P("<b>Czas realizacji:</b> Wynosi ok. 5 tygodni od momentu zaksięgowania wpłaty."),
      P("Jeśli akceptują Państwo przedstawioną ofertę i przechodzimy do działania, bardzo proszę o potwierdzenie oraz przesłanie danych do wystawienia faktury na wspomnianą zaliczkę."),
      P("W razie jakichkolwiek pytań do załączonego projektu, pozostaję do dyspozycji.")
    ]),
    files:[]
  },
  // Dokument z podglądu zamówienia wysyłany klientowi, któremu wystawiono fakturę EKO, to zamówienie
  // (bez kwot): do maila dołącza się OWU (bez faktury EKO), a treść mówi, co klient dostaje w załączeniu.
  wycena_eko_owu: {
    label:"Zamówienie i OWU", icon:"📎",
    subject:"Aranżacje okienne - zamówienie i OWU",
    body:J([
      P("Dzień dobry,"),
      P("w załączeniu przesyłam zamówienie aranżacji okiennych oraz Ogólne Warunki Umowy (OWU)."),
      P("Bardzo proszę o zapoznanie się z OWU. Zgodnie z nimi dokonanie wpłaty jest równoznaczne z zapoznaniem się z ich treścią i pełną akceptacją."),
      P("W razie jakichkolwiek pytań pozostaję do dyspozycji.")
    ]),
    files:[]
  },
  // ── Płatności ──────────────────────────────────────────────────────────────
  faktura_zaliczkowa: {
    label:"Faktura zaliczkowa i OWU", icon:"💶",
    subject:"Faktura nr {numer} i Ogólne Warunki Umowy",
    body:J([
      P("Dzień dobry,"),
      P("w załączeniu przesyłamy fakturę nr <b>{numer}</b> oraz Ogólne Warunki Umowy (OWU).")
    ]),
    files:[]
  },
  wplata_start: {
    label:"Potwierdzenie wpłaty i start realizacji", icon:"✅",
    subject:"Potwierdzenie wpłaty i rozpoczęcie realizacji zamówienia",
    body:J([
      P("Dzień dobry,"),
      P("potwierdzam zarejestrowanie wpłaty{wplata} i informuję, że rozpoczynamy realizację zamówienia."),
      P("{terminZdanie}")
    ]),
    files:[]
  },
  // Start realizacji dla klienta z fakturą EKO: zamiast potwierdzenia wpłaty (wplata_start) idzie mail
  // ze szczegółami zamówienia i OWU — bez wzmianki o płatności. Załączniki: zamówienie (PDF) + OWU.
  eko_start: {
    label:"Zamówienie, OWU i start realizacji (EKO)", icon:"📦",
    subject:"Aranżacje okienne - szczegóły zamówienia i rozpoczęcie realizacji",
    body:J([
      P("Dzień dobry,"),
      P("przesyłamy szczegóły zamówienia oraz Ogólne Warunki Umowy (OWU) i przystępujemy do realizacji."),
      P("Jeśli mieliby Państwo jeszcze jakieś uwagi do zamówienia, mamy 2 dni na wprowadzenie modyfikacji.")
    ]),
    files:[]
  },
  faktura: {
    label:"Faktura", icon:"🧾",
    subject:"Faktura nr {numer} — {sprzedawca}",
    body:J([
      P("Dzień dobry,"),
      P("w załączeniu przesyłam fakturę nr <b>{numer}</b> na kwotę <b>{kwota}</b>{czesc}."),
      P("{terminZdanie}"),
      P("Dziękujemy za współpracę. W razie jakichkolwiek pytań pozostaję do dyspozycji.")
    ]),
    files:[]
  },
  ponaglenie: {
    label:"Ponaglenie do zapłaty", icon:"⏰",
    subject:"Przypomnienie o płatności — faktura nr {numer}",
    body:J([
      P("Dzień dobry,"),
      P("uprzejmie przypominam, że termin płatności faktury nr <b>{numer}</b> na kwotę <b>{kwota}</b> upłynął{terminZdanie}."),
      P("Jeśli wpłata została już zrealizowana, proszę potraktować tę wiadomość jako bezprzedmiotową. W przeciwnym razie bardzo proszę o uregulowanie należności w najbliższym możliwym terminie."),
      P("Fakturę przesyłam ponownie w załączeniu. W razie jakichkolwiek pytań pozostaję do dyspozycji.")
    ]),
    files:[]
  },
  // ── Po realizacji ──────────────────────────────────────────────────────────
  // Instrukcje (PDF zasłon i rolet) są plikami szablonu w bazie (Storage), nie w kodzie.
  // Bez własnego zakończenia („Życzę wspaniałego dnia”, „Ściskam”): pod spodem idzie podpis z „Pozdrawiam serdecznie”.
  instrukcja_prania: {
    label:"Instrukcja prania i czyszczenia", icon:"🧼",
    subject:"Instrukcja prania i czyszczenia aranżacji okiennych",
    body:J([
      P("Dzień dobry,"),
      P("Pięknie dziękuję za zaufanie. Cieszę się, że dekoracje okienne są już na swoim miejscu i dopełniają przestrzeń."),
      P("Przesyłam w załączniku praktyczną instrukcję pielęgnacji. Zachęcam do zachowania pliku na przyszłość – wskazówki w nim zawarte będą pomocne zwłaszcza przy pierwszym praniu lub czyszczeniu po sezonie."),
      P("W przypadku jakichkolwiek pytań służę pomocą.")
    ]),
    files:[]
  },
  opinia: {
    label:"Prośba o opinię", icon:"⭐",
    subject:"Drobna sprawa i wielka prośba 😉",
    body:J([
      P("Dzień dobry,"),
      P("Chciałabym bardzo podziękować za naszą współpracę, która była dla mnie czystą przyjemnością 🙂"),
      P("Piszę z małą, serdeczną prośbą. Wkładam mnóstwo energii w to, co robię i zależy mi, aby moje usługi dawały jak najlepsze efekty. Każda opinia to dla mnie najlepszy kompas na przyszłość i ogromna pomoc w rozwoju marki."),
      P("Będzie mi bardzo miło, jeśli podzielą się Państwo swoimi wrażeniami. To zajmie tylko chwilę, a mi da świetną motywację do dalszego działania!"),
      P("Wystarczy kliknąć w link:")+P("👉 Google: https://g.page/r/CR7udABsD3C-EAE/review"),
      P("Z góry ogromnie dziękuję za Państwa czas.")
    ]),
    files:[]
  },
  // ── Dostawcy i szwalnie ────────────────────────────────────────────────────
  // Dokument (PDF) z pozycjami, metrażem i adresem wysyłki dołącza aplikacja; w treści zostaje to, co
  // Paulina za każdym razem dopisywała ręcznie: cena belkowa i dopisek na przesyłce.
  zamowienie_tkaniny: {
    label:"Zamówienie tkaniny", icon:"🧵",
    subject:"Zamówienie p. {clientName}",
    body:J([
      P("Dzień dobry,"),
      P("Bardzo proszę o realizację zamówienia na tkaninę — pozycje, metraż i adres wysyłki w załączeniu. Cena belkowa zgodnie z wcześniejszymi ustaleniami."),
      P("Proszę o wysyłkę z dopiskiem: <b>Porter Design, zlecenie p. {clientName}</b>."),
      P("Proszę o potwierdzenie przyjęcia zamówienia i terminu wysyłki.")
    ]),
    files:[]
  },
  zamowienie_osprzetu: {
    label:"Zamówienie osprzętu", icon:"🔩",
    subject:"Zamówienie osprzętu — {clientName}",
    body:J([
      P("Dzień dobry,"),
      P("W załączeniu przesyłam zamówienie osprzętu."),
      P("Proszę o potwierdzenie terminu dostawy.")
    ]),
    files:[]
  },
  zlecenie_szycia: {
    label:"Zlecenie szycia (szwalnia)", icon:"✂️",
    subject:"Zlecenie szycia — {clientName}",
    body:J([
      P("Dzień dobry,"),
      P("W załączeniu przesyłam zlecenie szycia."),
      P("Proszę o potwierdzenie przyjęcia i terminu realizacji.")
    ]),
    files:[]
  }
};

// Gdzie aplikacja używa szablonu (pokazywane w Poczta → Szablony) i jakie zmienne działają.
export var TEMPLATE_USAGE = {
  wstepna:{
    where:"Wycena uproszczona → Wyślij mailem. Dołącza się PDF zasłon i firan, a PDF rolet rzymskich tylko wtedy, gdy w wycenie są rolety rzymskie.",
    vars:"{clientName}, {honorific}, {total}, {zaliczka}"},
  wycena_po_spotkaniu:{
    where:"Podsumowanie → Wyślij klientowi oraz Podgląd oferty → Wyślij mailem. W Poczcie oznaczony jako domyślny.",
    vars:"{clientName}, {honorific}, {total}, {zaliczka}"},
  wycena_eko_owu:{
    where:"Podgląd zamówienia → Wyślij mailem, gdy klientowi wystawiono fakturę EKO (OWU dołącza się automatycznie, faktura EKO nie jest wysyłana).",
    vars:"{clientName}, {honorific}, {total}, {zaliczka}"},
  faktura_zaliczkowa:{
    where:"CRM, karta deala → wysyłka faktury zaliczkowej z OWU (OWU dołącza się automatycznie).",
    vars:"{numer}, {kwota}"},
  wplata_start:{
    where:"CRM, karta deala → Start realizacji → ✉ Wyślij (potwierdzenie wpłaty i informacja o rozpoczęciu realizacji).",
    vars:"{wplata}, {terminZdanie}"},
  eko_start:{
    where:"CRM, karta deala → Start realizacji → ✉ Wyślij, gdy klientowi wystawiono fakturę EKO (zamiast potwierdzenia wpłaty; zamówienie PDF i OWU dołączają się automatycznie).",
    vars:"brak (treść bez zmiennych)"},
  faktura:{
    where:"Moduł Faktury → Wyślij fakturę oraz CRM, karta deala → wysyłka faktury dla klienta.",
    vars:"{numer}, {kwota}, {czesc}, {terminZdanie}, {sprzedawca}"},
  ponaglenie:{
    where:"CRM, karta deala → Rozliczenie z klientem → ⏰ Ponagl (przy fakturze po terminie).",
    vars:"{numer}, {kwota}, {terminZdanie}, {sprzedawca}"},
  instrukcja_prania:{
    where:"CRM, karta deala → Obsługa posprzedażowa → Instrukcja prania (✉ Wyślij). PDF-y instrukcji są plikami tego szablonu.",
    vars:"{clientName}, {honorific}"},
  opinia:{
    where:"CRM, karta deala → Obsługa posprzedażowa → Prośba o opinię (✉ Wyślij).",
    vars:"{clientName}, {honorific}"},
  zamowienie_tkaniny:{
    where:"Podgląd zamówienia tkaniny → Wyślij mailem do dostawcy (PDF z zamówieniem dołącza się automatycznie).",
    vars:"{clientName}"},
  zamowienie_osprzetu:{
    where:"Podgląd zamówienia osprzętu → Wyślij mailem.",
    vars:"{clientName}"},
  zlecenie_szycia:{
    where:"Zlecenie szycia → Wyślij do szwalni (PDF zlecenia dołącza się automatycznie).",
    vars:"{clientName}"}
};

// Szablony wywoływane tylko przez aplikację: zawierają zmienne, które znają wyłącznie
// te przepływy, więc nie pokazujemy ich w liście zwykłej wiadomości w Poczcie.
export var HIDDEN_IN_COMPOSE = {
  faktura:1, ponaglenie:1, faktura_zaliczkowa:1, wycena_eko_owu:1, wplata_start:1, eko_start:1,
  zamowienie_osprzetu:1, zamowienie_tkaniny:1, zlecenie_szycia:1
};

// Lista „awaryjna” dla okna maila i Poczty, gdy szablony z bazy się nie wczytały: ta sama lista i treści
// co domyślne w kodzie (zamiast osobnych, starych kopii).
export function fallbackComposeTemplates(){
  return TEMPLATE_ORDER.filter(function(id){return SYSTEM_TEMPLATES[id]&&!HIDDEN_IN_COMPOSE[id];}).map(function(id,i){
    var d=SYSTEM_TEMPLATES[id];
    return {id:id,label:d.label,icon:d.icon,subject:d.subject,body:d.body,suggestAttachments:[],
      templateFiles:d.files||[],isSystem:true,sortOrder:i};
  });
}

// Podstawia {zmienne}. Nieznane zostają bez zmian, puste akapity (zmienna bez wartości) znikają.
export function fillVars(str, vars){
  var out=String(str==null?"":str);
  Object.keys(vars||{}).forEach(function(k){
    out=out.split("{"+k+"}").join(vars[k]==null?"":String(vars[k]));
  });
  return out;
}
export function dropEmptyParas(html){
  return String(html||"")
    .replace(/<(div|p)>\s*<\/\1>/gi,"\u0000")
    .replace(/<(div|p)><br\s*\/?><\/\1>\u0000/gi,"")
    .replace(/\u0000<(div|p)><br\s*\/?><\/\1>/gi,"")
    .replace(/\u0000/g,"");
}

function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
// Treść z bazy bywa zwykłym tekstem (stare szablony) albo HTML-em z edytora.
export function bodyToHtml(body){
  var b=String(body||"");
  if(/<[a-z][\s\S]*>/i.test(b))return b;
  return b.split(/\n\n+/).map(function(para){
    return "<div>"+esc(para).split("\n").join("<br>")+"</div>";
  }).join(SP);
}
// HTML → zwykły tekst (dla pól tekstowych, np. wysyłka faktury z modułu Faktury).
export function bodyToText(body){
  var s=bodyToHtml(body)
    .replace(/<(div|p)>\s*<br\s*\/?>\s*<\/\1>/gi,"\n")
    .replace(/<br\s*\/?>/gi,"\n")
    .replace(/<\/(div|p)>/gi,"\n")
    .replace(/<[^>]+>/g,"")
    .replace(/&nbsp;/g," ").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&");
  return s.replace(/\n{3,}/g,"\n\n").trim();
}

// Szablon z bazy po template_id, a gdy go nie ma, domyślna treść z kodu.
// Zwraca {id,label,subject,body(html),files,fromDb} albo null, gdy nie ma żadnego z nich.
export function loadSystemTemplate(id){
  var def=SYSTEM_TEMPLATES[id]||null;
  function fallback(){
    return def?{id:id,label:def.label,subject:def.subject,body:def.body,files:def.files||[],fromDb:false}:null;
  }
  return sbApi.getMailTemplate(id).then(function(row){
    if(!row)return fallback();
    var files=(row.template_files&&row.template_files.length)?row.template_files:(def&&def.files)||[];
    return {id:id,label:row.label||(def&&def.label)||id,subject:row.subject||(def&&def.subject)||"",
      body:bodyToHtml(row.body||(def&&def.body)||""),files:files,fromDb:true};
  }).catch(function(){return fallback();});
}

// ── Podpis z Poczta → Ustawienia ─────────────────────────────────────────────
// Doklejany do każdego maila wysyłanego z karty deala i z modułu Faktury (treści szablonów nie mają
// własnego „Pozdrawiam,"). Najpierw podpis konta, z którego idzie wysyłka (user_settings.signature_html
// + obrazek). Brak podpisu albo błąd odczytu nie blokuje wysyłki.
export function loadMailSignature(acc){
  var email=acc&&(acc.username||acc.email)||"";
  if(!email)return Promise.resolve(null);
  return sbApi.getUserSettings(email).then(function(row){
    if(!row||(!row.signature_html&&!row.signature_image_url))return null;
    return {html:row.signature_html||"",imageUrl:row.signature_image_url||""};
  }).catch(function(){return null;});
}
// Końcowe „Pozdrawiam,” (także „Pozdrawiam serdecznie,”, „Z poważaniem” + ewentualna linia z imieniem)
// z treści maila. Podpis z Ustawień ma własne pozdrowienie, więc przy doklejaniu podpisu wycinamy je z treści
// — niezależnie od tego, co siedzi w szablonie w bazie albo co dopisano ręcznie. Reszta treści bez zmian.
var GREET="(?:Pozdrawiam(?:y)?(?:\\s+serdecznie)?|Serdecznie\\s+pozdrawiam(?:y)?|Z\\s+poważaniem|Z\\s+wyrazami\\s+szacunku)";
var GREET_BLOCK_RE=new RegExp("(?:<div[^>]*>\\s*<br\\s*/?>\\s*</div>|<br\\s*/?>|&nbsp;|\\s)*<(div|p)[^>]*>\\s*"+GREET+"\\s*[,.!]?\\s*(?:<br\\s*/?>\\s*[^<]{0,60}){0,2}</\\1>(?:<div[^>]*>\\s*<br\\s*/?>\\s*</div>|<br\\s*/?>|&nbsp;|\\s)*$","i");
var GREET_TEXT_RE=new RegExp("(?:<br\\s*/?>|&nbsp;|\\s)*"+GREET+"\\s*[,.!]?\\s*(?:<br\\s*/?>\\s*[^<]{0,60}){0,2}(?:<br\\s*/?>|&nbsp;|\\s)*$","i");
export function stripClosingGreeting(html){
  var h=String(html||"");
  var out=h.replace(GREET_BLOCK_RE,"");
  if(out===h)out=h.replace(GREET_TEXT_RE,"");
  return out;
}
// Treść (HTML lub zwykły tekst) + podpis; obrazek jako <img src="cid:signature-image"> (patrz signatureAttachment).
export function appendSignature(body, sig){
  var html=bodyToHtml(body);
  if(!sig)return html;
  if(sig.html||sig.imageUrl)html=stripClosingGreeting(html);
  var blk="<br><div style=\"font-size:13px;color:#444;\">"+(sig.html||"");
  if(sig.imageUrl){
    blk+=(sig.html?"<br>":"")+"<img src=\"cid:signature-image\" alt=\"\" style=\"max-width:250px;height:auto;display:block;margin-top:8px;\">";
  }
  return html+blk+"</div>";
}
// Inline-załącznik Graph z obrazkiem podpisu (albo null, gdy brak obrazka / nie da się go pobrać).
export function signatureAttachment(sig){
  if(!sig||!sig.imageUrl)return Promise.resolve(null);
  return fetch(sig.imageUrl).then(function(r){
    if(!r.ok)throw new Error("Nie udało się pobrać obrazka podpisu");
    var ct=r.headers.get("content-type")||"image/png";
    return r.blob().then(function(blob){
      return new Promise(function(resolve,reject){
        var reader=new FileReader();
        reader.onloadend=function(){
          resolve({"@odata.type":"#microsoft.graph.fileAttachment",name:"signature.png",contentType:ct,
            contentBytes:String(reader.result).split(",")[1]||"",isInline:true,contentId:"signature-image"});
        };
        reader.onerror=function(){reject(new Error("Błąd odczytu obrazka podpisu"));};
        reader.readAsDataURL(blob);
      });
    });
  }).catch(function(e){console.error("[podpis]",e);return null;});
}

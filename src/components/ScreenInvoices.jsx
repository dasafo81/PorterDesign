import React, { useState, useEffect, useCallback, useRef } from 'react';
import { sbApi, ksefApi } from '../lib/supabase.js';
import { S } from './ui.jsx';
import InvoiceDocPanel, { openInvoiceDoc } from './InvoiceDocPanel.jsx';
import { extractInvoiceData, loadSavedDocBlob } from '../lib/invoiceAI.js';
import { mailGetToken, mailGetActiveAccount, mailFetch, mailProviderLabel } from '../lib/mailClient.js';
import { InlineEdit, SELLER, hasBuiltinCatalog } from '../constants/data.js';
import { syncReferralStatements, buildCommissionStatementHtml, DOC_PROWIZJA } from '../lib/referrals.js';
import { htmlToPdfBase64 } from '../lib/pdf.js';
import { loadSystemTemplate, fillVars, dropEmptyParas, bodyToText, loadMailSignature, appendSignature, signatureAttachment } from '../lib/mailTemplates.js';
import { isClientType } from '../lib/contactTypes.js';
const ce = React.createElement;

// ── Stałe ──────────────────────────────────────────────────────────────────
var VAT_RATES = [23, 8, 5, 0, -1]; // -1 = zw
// Faktury zagraniczne niosą stawki VAT kraju dostawcy (np. DE 19%, CZ 21%) albo 0% (odwrotne obciążenie).
var VAT_RATES_FOREIGN = [0, 23, 21, 20, 19, 8, 7, 5, -1];
// Waluty dla faktur kosztowych (dokument w walucie obcej księgujemy w PLN po podanym kursie).
var CURRENCIES = ["PLN","EUR","USD","GBP","CHF","CZK","SEK","NOK","DKK","HUF","RON","BGN","CNY","TRY"];
var DOC_TYPES = [
  {id:"vat",      label:"Faktura VAT"},
  {id:"proforma", label:"Faktura Proforma"},
  {id:"zaliczka", label:"Faktura Zaliczkowa"},
  {id:"korekta",  label:"Faktura Korygująca"},
  {id:"eko",      label:"Dokument EKO (gotówkowy, 0% VAT)"},
];
// Typy dostępne w FILTRZE listy — to NIE to samo co DOC_TYPES (lista wyboru w edytorze).
// doc_type='zakup' to stary model, w którym kierunek faktury był zakodowany w typie
// dokumentu. Migracja 0021 przepisała te rekordy na właściwy typ (vat/korekta/zaliczka)
// + direction='zakup', a ksef-receive już takich nie tworzy. Zostawiamy tu ten wpis jako
// siatkę bezpieczeństwa: gdyby gdziekolwiek został niezmigrowany rekord, filtr ma go
// pokazać, a nie ukryć (wcześniej brak 'zakup' w tej liście ukrywał WSZYSTKIE faktury
// zakupowe z KSeF — były w bazie, ale nigdy nie pojawiały się na liście Wydatków).
var FILTER_DOC_TYPES = DOC_TYPES.concat([{id:"zakup", label:"Zakupowa (stary model)"},{id:DOC_PROWIZJA, label:"Zestawienie prowizji (nieksięgowe)"}]);
var PAYMENT_METHODS = ["przelew","gotówka","karta","BLIK"];
var UNITS = ["szt","m","m²","mb","kpl","usługa","godz"];
// Opcje menu statusu płatności (kolumna "Zapłacono" na liście faktur) — id "issued" mapuje
// się na payment_status="unpaid" (istniejąca wartość), pozostałe id odpowiadają wprost
// wartościom payment_status w bazie. Kolejność = kolejność w rozwijanym menu.
var PAY_STATUS_OPTIONS = [
  {id:"issued",   label:"Wystawiona"},
  {id:"paid",     label:"Opłacona"},
  {id:"partial",  label:"Częściowo opł."},
  {id:"rejected", label:"Odrzucona"},
  {id:"sent",     label:"Wysłana"}
];

// Filtr listy wg statusu płatności — id (poza "all"/"unpaid") to etykiety zwracane przez payStatus().
var STATUS_FILTER_OPTIONS = [
  {id:"all",             label:"wszystkie"},
  {id:"unpaid",          label:"nieopłacone"},
  {id:"Przeterminowana", label:"przeterminowane"},
  {id:"Częściowa",       label:"częściowo opłacone"},
  {id:"Zapłacona",       label:"zapłacone"},
  {id:"Wystawiona",      label:"wystawione"},
  {id:"Wysłana",         label:"wysłane"},
  {id:"Odrzucona",       label:"odrzucone"}
];

// ── Style helpers ───────────────────────────────────────────────────────────
var inp = S.input;
var inpSm = Object.assign({}, S.input, S.inputSm);
var label = S.label;
var card = S.card;
var btnPrimary = S.btnPrimary;
var btnSecondary = S.btnSecondary;
var btnDanger = S.btnDanger;

// Kierunek faktury (sprzedaż/zakup) jest niezależny od typu dokumentu (vat/proforma/eko itd.) —
// pozwala to na faktury kosztowe będące jednocześnie np. EKO lub proformą.
// Fallback do starego modelu (doc_type==="zakup") dla rekordów sprzed dodania kolumny `direction`.
function invDirection(inv){
  return (inv&&inv.direction) || (inv&&inv.doc_type==="zakup" ? "zakup" : "sprzedaz");
}
// ── KOREKTY FAKTUR (FA(3) RodzajFaktury=KOR) ───────────────────────────────
// Model (migracja 0070): invoice_items korekty = stan PO, correction_original = zamrożony stan
// PRZED, a total_net/vat/gross korekty = RÓŻNICA (po − przed) — dokładnie to, co idzie do
// P_13_x/P_14_x/P_15 w XML i do sum na liście (korekta in minus = kwota ujemna).
var CORR_TYPES = [
  {id:2, label:"2 \u2014 w dacie wystawienia korekty (np. rabat, zwrot, zmiana umowy po sprzeda\u017cy)"},
  {id:1, label:"1 \u2014 w dacie faktury pierwotnej (np. b\u0142\u0105d na fakturze: cena, ilo\u015b\u0107, stawka)"},
  {id:3, label:"3 \u2014 w innej dacie"}
];
function round2(n){ return Math.round((+n||0)*100)/100; }
function sumItems(items,field){ return round2((items||[]).reduce(function(a,it){return a+(+it[field]||0);},0)); }
// Czy dokument mo\u017cna skorygowa\u0107 korekt\u0105 sprzeda\u017cow\u0105 (nie: proforma, EKO, zestawienie prowizji,
// faktura zakupowa ani sama korekta — kolejn\u0105 korekt\u0119 robimy do faktury pierwotnej).
export function canCorrectInvoice(inv){
  if(!inv||inv.status!=="issued") return false;
  if(invDirection(inv)==="zakup") return false;
  return ["proforma","eko","korekta","zakup",DOC_PROWIZJA].indexOf(inv.doc_type)<0;
}
// Szkic korekty (prefill edytora). orig = faktura pierwotna z pozycjami; prev = ostatnia
// niezanulowana korekta tej faktury (jej invoice_items to aktualny stan, wi\u0119c to ona jest
// punktem wyj\u015bcia "przed" kolejnej korekty) lub null.
export function buildCorrectionDraft(orig,prev){
  var basis=prev||orig;
  var beforeItems=(basis.invoice_items||[]).slice().sort(function(a,b){return (+a.position||0)-(+b.position||0);}).map(function(it,i){
    return {position:+it.position||i+1,name:it.name||"",quantity:+it.quantity||1,unit:it.unit||"szt",
      unit_net:+it.unit_net||0,vat_rate:+it.vat_rate,line_net:+it.line_net||0,line_vat:+it.line_vat||0,
      line_gross:+it.line_gross||0,pkwiu:it.pkwiu||""};
  });
  return {
    doc_type:"korekta", direction:"sprzedaz",
    corrects_invoice_id:orig.id, correction_reason:"", correction_type:2,
    correction_original:{
      // Odniesienie do faktury PIERWOTNEJ (DaneFaKorygowanej). Numer KSeF tylko gdy potwierdzony —
      // przy statusie "sent" w ksef_number siedzi numer sesji, nie numer faktury.
      original:{id:orig.id,number:orig.number||"",issue_date:orig.issue_date||"",sale_date:orig.sale_date||"",
        ksef_status:orig.ksef_status||"none",
        ksef_number:(orig.ksef_status==="confirmed"&&orig.ksef_number)?orig.ksef_number:null},
      buyer:{name:basis.buyer_name||"",nip:basis.buyer_nip||"",address:basis.buyer_address||"",
        postal:basis.buyer_postal||"",city:basis.buyer_city||""},
      items:beforeItems
    },
    payment_method:basis.payment_method, kasowa:basis.kasowa,
    sale_date:basis.sale_date||orig.sale_date,
    client_id:orig.client_id, deal_id:orig.deal_id, contact_id:orig.contact_id,
    buyer_name:basis.buyer_name, buyer_nip:basis.buyer_nip, buyer_address:basis.buyer_address,
    buyer_postal:basis.buyer_postal, buyer_city:basis.buyer_city, buyer_email:basis.buyer_email,
    seller_snapshot:orig.seller_snapshot, entity_id:orig.entity_id,
    invoice_items:beforeItems.map(function(it){
      return Object.assign({},it,{corrected_position:it.position,unit_gross:it.quantity?+(it.line_gross/it.quantity).toFixed(4):0});
    })
  };
}
function fmtVat(r){ return r===-1?"zw":(r+"% VAT"); }
function fmtMoney(v,cur){ return (+(v||0)).toFixed(2).replace(".",",")+" "+(cur&&cur!=="PLN"?cur:"zł"); }
function fmtDate(d){ if(!d)return "—"; var p=d.split("-"); return p[2]+"."+p[1]+"."+p[0]; }
function todayISO(){ return new Date().toISOString().slice(0,10); }
function addDays(iso,n){
  var d=new Date(iso); d.setDate(d.getDate()+n);
  return d.toISOString().slice(0,10);
}

// Oblicza linię faktury. Zawsze netto → vat → brutto.
function calcLine(unit_net, qty, vat_rate){
  var q=+(qty)||1, n=+(unit_net)||0;
  var line_net=+(n*q).toFixed(2);
  var line_vat = vat_rate===-1 ? 0 : +(line_net*(+(vat_rate)/100)).toFixed(2);
  var line_gross=+(line_net+line_vat).toFixed(2);
  return {line_net, line_vat, line_gross};
}
// Oblicza linię faktury od strony brutto → netto.
// Klient z CRM ma czesto caly adres w jednym polu clients.addr
// ("ul. Majdanska 13/77 Warszawa" albo "ul. X 5, 00-950 Warszawa"), a postal/city puste.
// Rozbijamy go na ulice / kod / miasto, zeby miasto nie zostawalo w polu Adres.
export function splitClientAddr(addr){
  var a=String(addr||"").trim();
  if(!a)return {addr:"",postal:"",city:""};
  var pm=a.match(/(\d{2}-\d{3})\s*,?\s*(.*)$/);
  if(pm)return {addr:a.slice(0,pm.index).replace(/[,\s]+$/,"").trim(),postal:pm[1],city:pm[2].trim()};
  // Bez kodu: miasto = slowa z wielkiej litery po ostatnim numerze budynku/lokalu
  var cm=a.match(/^(.*\d[\w\/.-]*)\s*,?\s+(\p{Lu}[\p{L}\s-]*)$/u);
  if(cm)return {addr:cm[1].trim(),postal:"",city:cm[2].trim()};
  return {addr:a,postal:"",city:""};
}

export function calcLineFromGross(unit_gross, qty, vat_rate){
  var q=+(qty)||1, g=+(unit_gross)||0;
  var line_gross=+(g*q).toFixed(2);
  var divisor = vat_rate===-1 ? 1 : (1 + (+(vat_rate)/100));
  var line_net=+(line_gross/divisor).toFixed(2);
  var line_vat=+(line_gross-line_net).toFixed(2);
  var unit_net=q?+(line_net/q).toFixed(4):0;
  return {unit_net, line_net, line_vat, line_gross};
}

// Sumuje pozycje per stawka VAT. Zwraca tablicę {vat_rate, net, vat, gross}
function calcTotals(items){
  var map={};
  (items||[]).forEach(function(it){
    var k=it.vat_rate;
    if(!map[k]) map[k]={vat_rate:k,net:0,vat:0,gross:0};
    map[k].net   += +(it.line_net||0);
    map[k].vat   += +(it.line_vat||0);
    map[k].gross += +(it.line_gross||0);
  });
  return Object.values(map).sort(function(a,b){return b.vat_rate-a.vat_rate;});
}

// Format numeru faktury wg szablonu {nr} {MM} {YYYY}
function formatNumber(tmpl, nr, date){
  var d=date?new Date(date):new Date();
  var mm=String(d.getMonth()+1).padStart(2,"0");
  var yyyy=String(d.getFullYear());
  return (tmpl||"{nr}/{MM}/{YYYY}")
    .replace("{nr}",String(nr))
    .replace("{MM}",mm)
    .replace("{YYYY}",yyyy);
}

// Buduje wyrazenie regularne numeru z szablonu numeracji, zeby wyluskac z ISTNIEJACYCH
// numerow czesc {nr}. Dzieki temu potrafimy odczytac realnie najwyzszy numer wydany w
// danym miesiacu/roku, niezaleznie od stanu licznika invoice_counters.
function numberRegex(tmpl, date){
  var d=date?new Date(date):new Date();
  var mm=String(d.getMonth()+1).padStart(2,"0");
  var yyyy=String(d.getFullYear());
  var esc=(tmpl||"{nr}/{MM}/{YYYY}").replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  var pat=esc.split("\\{nr\\}").join("(\\d+)")
             .split("\\{MM\\}").join(mm)
             .split("\\{YYYY\\}").join(yyyy);
  return new RegExp("^"+pat+"$");
}

// Klucz okresu dla licznika
function periodKey(reset, date){
  var d=date||todayISO();
  if(reset==="monthly")  return d.slice(0,7);   // "2026-06"
  if(reset==="yearly")   return d.slice(0,4);   // "2026"
  return "all";
}

// ── Komponent: pojedyncza pozycja faktury ────────────────────────────────
function ItemRow(p){
  var it=p.item, idx=p.idx, onChange=p.onChange, onRemove=p.onRemove;
  function upd(field,val){
    var next=Object.assign({},it,{[field]:val});
    if(field==="unit_gross"){
      // Przelicz brutto → netto
      var nums=calcLineFromGross(val,it.quantity,it.vat_rate);
      next=Object.assign(next,nums,{unit_gross:val});
    } else if(field==="unit_net"||field==="quantity"||field==="vat_rate"){
      var nums=calcLine(
        field==="unit_net"?val:it.unit_net,
        field==="quantity"?val:it.quantity,
        field==="vat_rate"?val:it.vat_rate
      );
      // Wylicz unit_gross z nowego line_gross/qty
      var q2=+(field==="quantity"?val:it.quantity)||1;
      next=Object.assign(next,nums,{unit_gross:+(nums.line_gross/q2).toFixed(4)});
    }
    onChange(idx,next);
  }

  return ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 60px 70px 80px 80px 70px 90px 90px 28px",gap:6,alignItems:"center",padding:"8px 0",borderBottom:"1px solid var(--bd3)"}},
    // Nazwa
    ce("input",{style:inpSm, value:it.name||"", placeholder:"Nazwa towaru / usługi",
      onChange:function(e){upd("name",e.target.value);}}),
    // Ilość
    ce("input",{style:Object.assign({},inpSm,{textAlign:"right"}), value:it.quantity, type:"number", min:0, step:0.01,
      onChange:function(e){upd("quantity",e.target.value);}}),
    // Jm
    ce("select",{style:inpSm, value:it.unit||"szt",
      onChange:function(e){upd("unit",e.target.value);}},
      UNITS.map(function(u){return ce("option",{key:u,value:u},u);})),
    // Cena netto — bez type:number (jak Cena brutto): natywne pole number odrzuca
    // przecinek jako separator dziesiętny (szczególnie z klawiatury numerycznej na
    // telefonie/tablecie, gdzie przecinek jest domyślny w PL), więc wpisanie kwoty
    // w formacie "1350,00" efektywnie zerowało wartość — stąd 0 zł po zapisie.
    ce("input",{style:Object.assign({},inpSm,{textAlign:"right"}),
      value:(it.unit_net==null||it.unit_net===""||+(it.unit_net)===0)?"":(typeof it.unit_net==="string"?it.unit_net:+(+(it.unit_net)).toFixed(2)),
      inputMode:"decimal", placeholder:"0,00",
      onChange:function(e){upd("unit_net",e.target.value.replace(",","."));}}),
    // Cena brutto — bez type:number (brak strzalek), puste zamiast 0. Bez szarego tła:
    // to pole w pełni edytowalne (wpisanie tu przelicza netto), szare tło sugerowało
    // pole tylko do odczytu i myliło przy wpisywaniu kwoty brutto.
    ce("input",{style:Object.assign({},inpSm,{textAlign:"right"}),
      value:(it.unit_gross==null||it.unit_gross===""||+(it.unit_gross)===0)?"":(typeof it.unit_gross==="string"?it.unit_gross:+(+(it.unit_gross)).toFixed(2)),
      inputMode:"decimal", placeholder:"0,00",
      onChange:function(e){upd("unit_gross",e.target.value.replace(",","."));}}),
    // VAT — zablokowany na 0% dla EKO (dokument gotówkowy bez rozbicia netto/brutto,
    // patrz p.vatLocked z rodzica), żeby nie dało się przypadkiem wybrać innej stawki
    // i wygenerować sztuczny rozjazd netto/brutto.
    p.vatLocked
      ? ce("div",{style:Object.assign({},inpSm,{textAlign:"center",color:"var(--t3)",background:"var(--bd3)"})},"0% (EKO)")
      : ce("select",{style:inpSm, value:it.vat_rate,
          onChange:function(e){upd("vat_rate",+(e.target.value));}},
          (function(){
            var rates=p.vatRates||VAT_RATES;
            // Stawka zapisana wcześniej, której nie ma na liście, nie może zniknąć z selecta.
            return (rates.indexOf(+it.vat_rate)<0?rates.concat([+it.vat_rate]):rates);
          })().map(function(r){return ce("option",{key:r,value:r},fmtVat(r));})),
    // Netto razem
    ce("div",{style:{fontSize:12,textAlign:"right",color:"var(--t2)"}},fmtMoney(it.line_net,p.cur)),
    // Brutto razem
    ce("div",{style:{fontSize:12,fontWeight:600,textAlign:"right",color:"var(--t1)"}},fmtMoney(it.line_gross,p.cur)),
    // Usuń
    ce("button",{onClick:function(){onRemove(idx);},
      style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:16,padding:0,lineHeight:1}},"\u00D7")
  );
}

// ── EDYTOR FAKTURY ──────────────────────────────────────────────────────────
export function InvoiceEditor(p){
  // p: invoice (lub null = nowa), settings, clients, onSave, onClose
  var isNew=!p.invoice||!p.invoice.id;
  var isDraft=!isNew&&p.invoice.status==="draft";
  var settings=p.settings||{};
  // Podmiot (multi-podmiot): sprzedawca i numeracja pochodza z aktywnego podmiotu.
  // Fallback do invoice_settings dla wstecznej zgodnosci.
  var ent=p.entity||{};
  var sellerName=ent.name||settings.seller_name||"";
  var sellerNip=ent.nip||settings.seller_nip||"";
  var sellerAddress=ent.address||settings.seller_address||"";
  var sellerPostal=ent.postal||settings.seller_postal||"";
  var sellerCity=ent.city||settings.seller_city||"";
  var sellerEmail=ent.email||settings.seller_email||"";
  var sellerPhone=ent.phone||settings.seller_phone||"";
  var sellerBank=ent.bank||settings.seller_bank||"";
  var entVatExempt=ent.vat_status==="zwolniony";
  var numberingFormat=ent.numbering_format||settings.numbering_format||"{nr}/{MM}/{YYYY}";
  var numberingReset=ent.numbering_reset||settings.numbering_reset||"monthly";
  // Podmiot zwolniony z VAT -> domyslna stawka "zw" (-1).
  var defaultVat=entVatExempt?-1:(+(settings.default_vat)||23);
  var defaultDays=+(settings.default_payment_days)||14;

  function freshItem(){
    // Dla EKO nie ma rozróżnienia netto/brutto — to jeden dokument gotówkowy na jedną
    // kwotę. Zerowanie VAT już przy tworzeniu pozycji (a nie dopiero przy zapisie)
    // eliminuje możliwość rozjazdu netto/brutto, bo calcLine z vat_rate=0 zawsze daje
    // line_gross===line_net, niezależnie od tego, w które pole (netto czy brutto)
    // ktoś wpisze kwotę.
    var vr=(docType==="eko"||isForeign)?0:defaultVat;
    var n=calcLine(0,1,vr);
    return Object.assign({name:"",quantity:1,unit:settings.default_unit||"szt",unit_net:0,vat_rate:vr},n,{position:1,pkwiu:""});
  }

  // Inicjalizacja stanu nagłówka
  var today=todayISO();
  var initInv=p.invoice||{};
  var [docType,setDocType]=useState(initInv.doc_type||"vat");
  // Korekta: stan "przed" jest zamrożony w correction_original (patrz buildCorrectionDraft).
  // Edytor działa wtedy na stanie "po" i liczy różnicę względem tego snapshotu.
  var corrOrig=initInv.correction_original||null;
  var isCorrection=initInv.doc_type==="korekta"&&!!corrOrig&&Array.isArray(corrOrig.items);
  var [corrReason,setCorrReason]=useState(initInv.correction_reason||"");
  var [corrType,setCorrType]=useState(+initInv.correction_type||2);
  // Kierunek: sprzedażowa (domyślnie) lub zakupowa (faktura kosztowa od dostawcy).
  // Niezależny od docType — faktura zakupowa też może być np. EKO albo proformą.
  var [direction,setDirection]=useState(initInv.direction||(initInv.doc_type==="zakup"?"zakup":"sprzedaz"));
  // Dla zwykłych faktur zakupowych numer nadaje dostawca. Proforma i EKO są
  // dokumentami wewnętrznymi w naszym obiegu — ich numer nadajemy automatycznie.
  var [purchaseNumber,setPurchaseNumber]=useState(direction==="zakup"?(initInv.number||""):"");
  // Numer w NASZEJ numeracji (sprzedaz oraz proforma/EKO w obu kierunkach).
  // autoNumber=true -> numer nadaje licznik przy zapisie; false -> uzytkownik wpisuje
  // numer recznie (potrzebne np. przy poprawianiu numeracji po imporcie/synchronizacji).
  // Nowy dokument startuje na "auto", istniejacy trzyma swoj numer.
  var [autoNumber,setAutoNumber]=useState(!initInv.id);
  var [ownNumber,setOwnNumber]=useState(initInv.number||"");
  // Dokument z numerem KSeF ma numeracje utrwalona po stronie MF — nie renumerujemy.
  var numberLocked=!!(initInv.id&&initInv.ksef_number);
  var [issueDate,setIssueDate]=useState(initInv.issue_date||today);
  var [saleDate,setSaleDate]=useState(initInv.sale_date||today);
  var [dueDate,setDueDate]=useState(initInv.due_date||addDays(today,defaultDays));
  var [payMethod,setPayMethod]=useState(initInv.payment_method||settings.default_payment_method||"przelew");
  // Metoda kasowa: dla NOWEJ faktury domyslna wartosc bierzemy z ustawien tenanta
  // (invoice_settings.kasowa_default). PD Porter Design rozlicza sie metoda kasowa,
  // wiec kazda faktura sprzedazowa musi miec te adnotacje — inaczej robi sie
  // rozjazd miedzy PDF-em a FA(3) (Adnotacje/P_16), zglaszany przez ksiegowa.
  // Dokumenty EKO i faktury zakupowe (dokument dostawcy) sa z tego wylaczone.
  // Podmiot zwolniony z VAT (np. PD Porter Design Damian Porter — zwolnienie
  // podmiotowe z art. 113 ust. 1) nigdy nie rozlicza sie metoda kasowa — to
  // adnotacja P_16 zarezerwowana dla malych podatnikow czynnych VAT, wiec
  // nadpisuje kasowa_default niezaleznie od jego wartosci.
  // Dla istniejacej faktury zostaje to, co zapisano przy jej wystawieniu.
  var [kasowa,setKasowa]=useState(isNew
    ? (!entVatExempt && !!settings.kasowa_default && direction!=="zakup" && docType!=="eko")
    : !!(initInv.kasowa));
  // Uwagi: nowa faktura sprzedazowa podmiotu zwolnionego z VAT dostaje domyslnie
  // adnotacje o podstawie zwolnienia (art. 113 ust. 1) — wymagana na fakturze,
  // a bez tego bywala pomijana recznie. Nie dotyczy faktur zakupowych (tam w
  // Uwagach nie opisujemy statusu VAT wlasnego podmiotu) ani edycji istniejacej
  // faktury — tam notatka zostaje taka, jaka zapisano przy wystawieniu.
  var [notes,setNotes]=useState(isNew&&entVatExempt&&direction!=="zakup"&&!initInv.notes
    ? "Zwolnienie z VAT na podstawie art. 113 ust. 1 ustawy o VAT"
    : (initInv.notes||""));
  var initSnap=initInv.seller_snapshot||{};
  var initContractor=(direction==="zakup"&&(initSnap.name||initSnap.nip))?initSnap:null;
  var [buyerName,setBuyerName]=useState(initContractor?(initContractor.name||""):(initInv.buyer_name||""));
  var [buyerNip,setBuyerNip]=useState(initContractor?(initContractor.nip||""):(initInv.buyer_nip||""));
  var [buyerAddr,setBuyerAddr]=useState(initContractor?(initContractor.address||""):(initInv.buyer_address||""));
  var [buyerPostal,setBuyerPostal]=useState(initContractor?(initContractor.postal||""):(initInv.buyer_postal||""));
  var [postalLoading,setPostalLoading]=useState(false);
  var [buyerCity,setBuyerCity]=useState(initContractor?(initContractor.city||""):(initInv.buyer_city||""));
  var [buyerEmail,setBuyerEmail]=useState(initContractor?(initContractor.email||""):(initInv.buyer_email||""));
  // Dostawca zagraniczny / spoza KSeF: waluta + kurs do PLN, kraj, numer VAT zamiast NIP.
  // Kwoty pozycji wpisujemy w walucie dokumentu; sumy w nagłówku (total_*) zapisujemy w PLN.
  var [isForeign,setIsForeign]=useState(!!(initContractor&&initContractor.foreign)||(direction==="zakup"&&!!initInv.currency&&initInv.currency!=="PLN"));
  var [country,setCountry]=useState(initContractor?(initContractor.country||""):"");
  var [currency,setCurrency]=useState(direction==="zakup"&&initInv.currency?initInv.currency:"PLN");
  var [rate,setRate]=useState(initInv.exchange_rate?String(initInv.exchange_rate).replace(".",","):"");
  // Dokument źródłowy (PDF/skan): zapisany przy fakturze + ewentualna zmiana w tej sesji edycji.
  var savedDoc=initInv.doc_file_path?{path:initInv.doc_file_path,name:initInv.doc_file_name||"dokument",type:initInv.doc_file_type||"",size:initInv.doc_file_size||0}:null;
  var [docFile,setDocFile]=useState(null);
  var [docRemoved,setDocRemoved]=useState(false);
  var [clientId,setClientId]=useState(initInv.client_id||null);
  var [dealId,setDealId]=useState(initInv.deal_id||null);
  // Faktura zakupowa -> zlecenie: deal_id istnieje w schemacie od migracji 0001,
  // ale dotad byl zerowany dla kierunku "zakup", wiec kosztow z KSeF nie dalo sie
  // przypisac do konkretnej realizacji. Ten selektor to odblokowuje.

  // Powiązanie z ofertą — łączy fakturę z wcześniej wygenerowaną wyceną klienta
  var [clientOffers,setClientOffers]=useState([]);
  var [offerId,setOfferId]=useState(initInv.offer_id||null);
  var [offerNumber,setOfferNumber]=useState(initInv.offer_number||"");
  var [offerDiscount,setOfferDiscount]=useState(initInv.offer_discount||0);
  // Zwykle fakturujemy 50% wartości oferty (zaliczka) — stąd domyślny wybór,
  // ale "100" i "custom" (dowolny %) pozostają dostępne jednym klikiem.
  var [offerPctChoice,setOfferPctChoice]=useState("50");
  var [offerPctCustom,setOfferPctCustom]=useState("");
  // Gdy faktura przychodzi z gotowym client_id (np. z karty deala albo z "Duplikuj") pole
  // wyszukiwania musi od razu pokazywać nazwę klienta — inaczej wygląda na puste mimo
  // zielonego "✓ Powiązano z klientem CRM" poniżej.
  var [clientSearch,setClientSearch]=useState(function(){
    if(!initInv.client_id)return "";
    var c0=(p.clients||[]).find(function(x){return String(x.id)===String(initInv.client_id);});
    return c0?(c0.name||""):"";
  });
  var [clientDropOpen,setClientDropOpen]=useState(false);
  // Powiązanie z bazą kontrahentów (Faza 2)
  var [contacts,setContacts]=useState([]);
  var [contactId,setContactId]=useState(initInv.contact_id||null);
  var [contactSearch,setContactSearch]=useState("");
  var [contactDropOpen,setContactDropOpen]=useState(false);
  var [saveAsContact,setSaveAsContact]=useState(false);
  useEffect(function(){
    sbApi.getContacts().then(function(rows){setContacts(rows||[]);}).catch(function(){});
  },[]);
  // Lista ofert wybranego klienta (do powiązania faktury z konkretną ofertą)
  useEffect(function(){
    if(!clientId||direction==="zakup"){setClientOffers([]);return;}
    sbApi.getClientOffers(clientId).then(function(rows){
      // Oferty zapisane przed numeracja OF/NN/MM/YYYY (migracja 0042) maja w offers.number
      // snapshot starego, doraznego numeru OF-YYYYMMDD-Nazwisko. Podmieniamy go na staly
      // numer wyceny klienta (clients.quote_no) — lokalnie i w bazie (jednorazowa samonaprawa).
      var cl=(p.clients||[]).find(function(c){return String(c.id)===String(clientId);});
      var qn=cl&&cl.quote_no?cl.quote_no:"";
      var isLegacy=function(n){return /^OF-\d{8}-/.test(n||"");};
      var fixed=(rows||[]).map(function(o){
        if(!qn||!isLegacy(o.number))return o;
        sbApi.updateOffer(o.id,{number:qn}).catch(function(e){console.error("Błąd aktualizacji numeru oferty:",e);});
        return Object.assign({},o,{number:qn});
      });
      setClientOffers(fixed);
      // Nowa lub robocza faktura powiazana ze starym numerem — aktualizujemy numer, Uwagi
      // i nazwy pozycji. Faktur wystawionych / wyslanych do KSeF nie ruszamy.
      var editable=!initInv.id||initInv.status==="draft";
      if(editable&&qn&&offerId&&isLegacy(offerNumber)){
        var oldNo=offerNumber;
        setOfferNumber(qn);
        setNotes(function(prev){return String(prev||"").split(oldNo).join(qn);});
        setItems(function(prev){return prev.map(function(it){return it.name&&it.name.indexOf(oldNo)>=0?Object.assign({},it,{name:it.name.split(oldNo).join(qn)}):it;});});
      }
    }).catch(function(){setClientOffers([]);});
  },[clientId,direction]);
  var [items,setItems]=useState(
    (initInv.invoice_items&&initInv.invoice_items.length>0)
      ? initInv.invoice_items
      : [freshItem()]
  );
  var [busy,setBusy]=useState(false);
  var [err,setErr]=useState(null);

  // Gdy ktoś przełącza "Typ dokumentu" na EKO już po dodaniu pozycji (z inną stawką
  // VAT), zerujemy VAT na wszystkich pozycjach zachowując kwotę BRUTTO jako prawdziwą
  // (to realna gotówka, którą ktoś wpłacił/wypłacił) — a nie netto, które przy 23%
  // VAT byłoby tylko sztucznym, pomniejszonym wyliczeniem.
  useEffect(function(){
    if(docType!=="eko") return;
    setItems(function(prev){
      var changed=false;
      var next=prev.map(function(it){
        if(+(it.vat_rate)===0) return it;
        changed=true;
        var g=+(it.line_gross)||0;
        var q=+(it.quantity)||1;
        var perUnit=+(g/q).toFixed(4);
        return Object.assign({},it,{vat_rate:0,unit_net:perUnit,unit_gross:perUnit,line_net:g,line_vat:0,line_gross:g});
      });
      return changed?next:prev;
    });
  },[docType]);

  // GUS/NIP lookup — najpierw prawdziwe API GUS (REGON BIR przez /api/gus, pełna nazwa
  // i adres także dla JDG), a dopiero w razie błędu fallback na Białą Listę VAT.
  var [nipLoading,setNipLoading]=useState(false);
  function lookupNip(){
    var nip=(buyerNip||"").replace(/[\s\-]/g,"");
    if(nip.length<10){setErr("NIP musi mieć 10 cyfr");return;}
    setNipLoading(true); setErr(null);
    fetch("/api/gus?nip="+nip)
      .then(function(r){return r.json().then(function(d){return {ok:r.ok,d:d};});})
      .then(function(res){
        var d=res.d||{};
        if(res.ok&&d.name){
          setBuyerName(d.name);
          if(d.street)setBuyerAddr(d.street);
          if(d.postal)setBuyerPostal(d.postal);
          if(d.city)setBuyerCity(d.city);
          setNipLoading(false);
          return;
        }
        // GUS nie znalazł / brak klucza — spróbuj Białej Listy
        lookupNipWL(nip);
      })
      .catch(function(){lookupNipWL(nip);});
  }
  // Fallback: Biała Lista VAT (dla JDG zwraca tylko imię i nazwisko, adres często pusty)
  function lookupNipWL(nip){
    fetch("https://wl-api.mf.gov.pl/api/search/nip/"+nip+"?date="+todayISO())
      .then(function(r){return r.json();})
      .then(function(d){
        var s=d&&d.result&&d.result.subject;
        if(!s){setErr("Nie znaleziono podmiotu dla NIP: "+nip);return;}
        setBuyerName(s.name||buyerName);
        // Biała Lista dla JDG często zwraca tylko imię i nazwisko bez nazwy handlowej — to ograniczenie rejestru, nie błąd aplikacji
        if(s.name&&!/[a-zA-Z]{3,}.*\s.*[a-zA-Z]{3,}.*\s/.test(s.name)){
          setErr("Biała Lista zwróciła tylko imię i nazwisko („"+s.name+"”) — to wszystko co jest dostępne w rejestrze VAT dla tego NIP. Możesz dopisać nazwę handlową ręcznie jeśli potrzebna.");
        }
        // Adres może być złożony i nie zawsze ma przecinek między ulicą a kodem —
        // miejscowości bez nazwy ulicy Biała Lista zwraca jako samo "00-000 Miasto".
        // Szukamy kodu pocztowego w dowolnym miejscu ciągu zamiast zakładać przecinek.
        var adr=s.workingAddress||s.residenceAddress||"";
        var pm=adr.match(/(\d{2}-\d{3})\s*,?\s*(.*)$/);
        if(pm){
          setBuyerAddr(adr.slice(0,pm.index).replace(/,\s*$/,"").trim());
          setBuyerPostal(pm[1]);
          setBuyerCity(pm[2].trim());
        } else {
          setBuyerAddr(adr);
        }
      })
      .catch(function(){setErr("Błąd połączenia z GUS i Białą Listą");})
      .finally(function(){setNipLoading(false);});
  }

  // Lista klientów z CRM (przekazana z ScreenInvoices), filtrowana po wyszukiwaniu
  var clientsList=p.clients||[];
  var dealsList=p.deals||[];
  // Lista zlecen do selektora na fakturze zakupowej — najswiezsze na gorze.
  var zakupDealOptions=dealsList.map(function(dl){
    var cli=(p.clients||[]).find(function(x){return String(x.id)===String(dl.client_id);});
    return {
      id:dl.id,
      label:(cli&&cli.name?cli.name:"(bez klienta)")+(dl.stage?" \u00B7 "+dl.stage:""),
      created:dl.created_at||""
    };
  }).sort(function(a,b){return String(b.created).localeCompare(String(a.created));});
  var filteredClients=clientSearch.trim()
    ? clientsList.filter(function(c){
        var q=clientSearch.toLowerCase();
        return (c.name||"").toLowerCase().includes(q);
      })
    : clientsList;

  // ── ADNOTACJA "Dotyczy oferty" W UWAGACH ───────────────────────
  // Powiązanie faktury z ofertą żyło dotąd wyłącznie w bazie (offer_id/offer_number)
  // i w tym formularzu — na wydruku PDF ani w FA(3) nie zostawał po nim żaden ślad,
  // więc klient dostawał fakturę bez informacji, której wyceny dotyczy. Dopisujemy
  // jedną linię do Uwag — tym samym wzorcem co rabat z oferty.
  // Linia jest ZARZĄDZANA: zmiana oferty ją podmienia, odłączenie oferty usuwa,
  // żeby w Uwagach nie zostawały numery nieaktualnych ofert. Wszystko inne, co
  // Paulina wpisała ręcznie, zostaje nietknięte.
  var OFFER_NOTE_PREFIX="Dotyczy oferty nr ";
  function syncOfferNote(newNumber){
    setNotes(function(prev){
      var lines=String(prev||"").split("\n").filter(function(ln){
        return ln.trim().indexOf(OFFER_NOTE_PREFIX)!==0;
      });
      if(newNumber) lines.push(OFFER_NOTE_PREFIX+newNumber+".");
      return lines.join("\n").replace(/^\n+/,"").replace(/\n{3,}/g,"\n\n");
    });
  }

  // Kod pocztowy z panstwowego rejestru adresow (GUGiK UUG przez /api/postal).
  // silent=true: wywolanie automatyczne po wyborze klienta — bez komunikatu o bledzie
  // i bez nadpisywania kodu, ktory ktos zdazyl wpisac recznie.
  function lookupPostal(addr,city,silent){
    var a=String(addr||"").trim(), ci=String(city||"").trim();
    if(!a||!ci){if(!silent)setErr("Uzupełnij adres i miasto, żeby wyszukać kod pocztowy");return;}
    setPostalLoading(true);
    fetch("/api/postal?addr="+encodeURIComponent(a)+"&city="+encodeURIComponent(ci))
      .then(function(r){return r.json();})
      .then(function(d){
        if(d&&d.code){
          setBuyerPostal(function(prev){return silent&&String(prev||"").trim()?prev:d.code;});
          if(!silent)setErr(null);
        } else if(!silent){
          setErr((d&&d.error)||"Nie znaleziono kodu pocztowego dla tego adresu");
        }
      })
      .catch(function(){if(!silent)setErr("Błąd połączenia z usługą wyszukiwania kodów");})
      .finally(function(){setPostalLoading(false);});
  }

  function pickClient(c){
    setClientId(c.id);
    setBuyerName(c.name||buyerName);
    var sa=(c.postal||c.city)?{addr:c.addr||"",postal:c.postal||"",city:c.city||""}:splitClientAddr(c.addr);
    setBuyerAddr(sa.addr||buyerAddr);
    setBuyerPostal(sa.postal||buyerPostal);
    setBuyerCity(sa.city||buyerCity);
    if(!sa.postal&&sa.addr&&sa.city){setBuyerPostal("");lookupPostal(sa.addr,sa.city,true);}
    setBuyerEmail(c.email||buyerEmail);
    // Znajdź aktywny deal tego klienta jeśli istnieje
    var d=dealsList.find(function(x){return x.client_id===c.id;});
    setDealId(d?d.id:null);
    setClientSearch(c.name||"");
    setClientDropOpen(false);
    // Zmiana klienta unieważnia wcześniej wybraną ofertę (należała do innego klienta)
    setOfferId(null); setOfferNumber(""); setOfferDiscount(0); syncOfferNote("");
  }
  function clearClient(){
    setClientId(null); setDealId(null); setClientSearch("");
    setOfferId(null); setOfferNumber(""); setOfferDiscount(0); syncOfferNote("");
  }
  function pickOffer(id){
    var o=clientOffers.find(function(x){return String(x.id)===String(id);});
    setOfferId(o?o.id:null);
    setOfferNumber(o?o.number:"");
    setOfferPctChoice("50");
    setOfferPctCustom("");
    // Pozycja z kwota oferty wstawia sie od razu (domyslnie 50% — zaliczka);
    // odlaczenie oferty usuwa ja z pozycji.
    if(o)upsertOfferItem(o,50); else removeOfferItem();
    // Adnotacja o numerze oferty — niezależnie od tego, czy był rabat.
    syncOfferNote(o?(o.number||""):"");
    var disc=o?(+o.discount_amount||0):0;
    setOfferDiscount(disc);
    // Rabat z oferty nie może trafić na fakturę jako osobna (ujemna) pozycja —
    // patrz uzasadnienie przy "Rabat kwotowy" niżej — więc dopisujemy go do Uwag,
    // żeby był widoczny na wydruku faktury.
    if(disc>0){
      var noteLine="Przyznany rabat z oferty "+o.number+": "+fmtMoney(disc)+".";
      setNotes(function(prev){
        if(prev&&prev.indexOf(noteLine)>=0)return prev;
        return (prev?prev.replace(/\s*$/,"")+"\n":"")+noteLine;
      });
    }
  }

  // Nadaje/poprawia numer wybranej (juz istniejacej) oferty klienta — zarowno
  // w bazie (offers.number), jak i lokalnie w selektorze/etykiecie ponizej,
  // zeby faktura powiazana z ta oferta od razu pokazywala nowy numer.
  function renameOffer(newNumber){
    var num=(newNumber||"").trim();
    if(!num||!offerId)return;
    var prevNumber=offerNumber;
    setOfferNumber(num);
    syncOfferNote(num);
    setClientOffers(function(prev){return prev.map(function(o){return String(o.id)===String(offerId)?Object.assign({},o,{number:num}):o;});});
    sbApi.updateOffer(offerId,{number:num}).catch(function(e){
      setOfferNumber(prevNumber);
      syncOfferNote(prevNumber);
      setClientOffers(function(prev){return prev.map(function(o){return String(o.id)===String(offerId)?Object.assign({},o,{number:prevNumber}):o;});});
      alert("Błąd zapisu numeru oferty: "+(e.message||e));
    });
  }
  // Pozycja faktury na X% wartosci brutto powiazanej oferty. Pozycja jest ZARZADZANA:
  // rozpoznajemy ja po nazwie ("Zaliczka N% ... wg oferty" / "Realizacja zamowienia wg
  // oferty"), wiec zmiana procentu lub oferty ja podmienia zamiast dopisywac kolejna.
  // Pusta, swieza pozycja jest zastepowana; inne pozycje zostaja nietkniete.
  var OFFER_ITEM_RE=/^Aranżacje okienne wg oferty /;
  function upsertOfferItem(o,pct){
    if(!o||!(pct>0))return;
    var vr=docType==="eko"?0:defaultVat;
    var gross=+((+(o.total_gross||0)*pct/100).toFixed(2));
    var nums=calcLineFromGross(gross,1,vr);
    var itemName="Aranżacje okienne wg oferty "+o.number;
    var newItem=Object.assign({name:itemName,quantity:1,unit:settings.default_unit||"szt",vat_rate:vr},nums,{unit_gross:gross,position:1,pkwiu:""});
    setItems(function(prev){
      var idx=prev.findIndex(function(it){return OFFER_ITEM_RE.test(it.name||"");});
      if(idx>=0)return prev.map(function(it,i){return i===idx?Object.assign({},newItem,{position:it.position||i+1}):it;});
      if(prev.length===1&&!String(prev[0].name||"").trim()&&(+prev[0].line_gross||0)===0)return [newItem];
      return prev.concat([Object.assign({},newItem,{position:prev.length+1})]);
    });
  }
  function removeOfferItem(){
    setItems(function(prev){
      var rest=prev.filter(function(it){return !OFFER_ITEM_RE.test(it.name||"");});
      if(rest.length===prev.length)return prev;
      return rest.length?rest.map(function(it,i){return Object.assign({},it,{position:i+1});}):[freshItem()];
    });
  }
  function pickOfferPct(choice,custom){
    var o=clientOffers.find(function(x){return String(x.id)===String(offerId);});
    var pct=choice==="100"?100:choice==="50"?50:Math.max(0,+(String(custom||"").replace(",","."))||0);
    if(o&&pct>0)upsertOfferItem(o,pct);
  }

  // ── Kontakty (baza) — picker autouzupełniający dane nabywcy/sprzedawcy ──
  var filteredContacts=(function(){
    // Sprzedaż: klienci. Zakup: wszyscy pozostali (producent, podwykonawca, projektant, współpraca...).
    var base=contacts.filter(function(c){return direction==="zakup"?!isClientType(c.role):isClientType(c.role);});
    var pool=base.length?base:contacts; // gdy brak trafień po roli, pokaż wszystkich
    var q=contactSearch.trim().toLowerCase();
    if(!q)return pool;
    return pool.filter(function(c){
      return (c.name||"").toLowerCase().includes(q)
        || (c.nip||"").includes(q)
        || (c.phone||"").includes(q)
        || (c.city||"").toLowerCase().includes(q);
    });
  })();
  function pickContact(c){
    setContactId(c.id);
    setBuyerName(c.name||"");
    setBuyerNip(c.nip||"");
    setBuyerAddr(c.street||"");
    setBuyerPostal(c.postal||"");
    setBuyerCity(c.city||"");
    setBuyerEmail(c.email||"");
    setContactSearch(c.name||"");
    setContactDropOpen(false);
    setSaveAsContact(false);
  }
  function clearContact(){ setContactId(null); setContactSearch(""); }

  function addItem(){
    setItems(function(prev){
      var n=freshItem(); n.position=prev.length+1;
      return prev.concat([n]);
    });
  }
  function updateItem(idx,next){
    setItems(function(prev){return prev.map(function(it,i){return i===idx?next:it;});});
  }
  function removeItem(idx){
    setItems(function(prev){return prev.filter(function(_,i){return i!==idx;}).map(function(it,i){return Object.assign({},it,{position:i+1});});});
  }

  // Dla EKO VAT jest zawsze 0% — liczymy sumy z pozycji już "wyzerowanych", tak samo
  // jak są potem zapisywane do invoice_items. Wcześniej totalsPerRate liczyło się z
  // surowych items (z oryginalną stawką VAT wybraną w wierszu), a dopiero zapis do bazy
  // zerował VAT na poziomie invoice_items — to rozjeżdżało wyświetlaną sumę (i zapisywane
  // invoices.total_vat/total_gross) z rzeczywistymi kwotami na pozycjach, zawyżając
  // total_gross o VAT, którego faktycznie nie ma.
  var effItems=docType==="eko"
    ? items.map(function(it){
        var net=+(it.line_net)||0;
        return Object.assign({},it,{vat_rate:0,line_vat:0,line_gross:net});
      })
    : items;
  var totalsPerRate=calcTotals(effItems);
  var totalNet=totalsPerRate.reduce(function(a,r){return a+r.net;},0);
  var totalVat=totalsPerRate.reduce(function(a,r){return a+r.vat;},0);
  var totalGross=totalsPerRate.reduce(function(a,r){return a+r.gross;},0);
  // Korekta: nagłówek faktury niesie RÓŻNICĘ (po − przed); stan "przed" pochodzi ze snapshotu.
  var beforeItems=isCorrection?corrOrig.items:[];
  var beforeNet=sumItems(beforeItems,"line_net"), beforeVat=sumItems(beforeItems,"line_vat"), beforeGross=sumItems(beforeItems,"line_gross");
  var hdrNet=isCorrection?round2(totalNet-beforeNet):totalNet;
  var hdrVat=isCorrection?round2(totalVat-beforeVat):totalVat;
  var hdrGross=isCorrection?round2(totalGross-beforeGross):totalGross;
  // Waluta dokumentu (tylko faktury kosztowe). Poza PLN pozycje są w tej walucie, a nagłówek w PLN.
  var curCode=direction==="zakup"?currency:"PLN";
  var isFx=curCode!=="PLN";
  var rateNum=isFx?(parseFloat(String(rate).replace(",","."))||0):1;
  var fm=function(v){return fmtMoney(v,curCode);};
  var toPln=function(v){return round2((+v||0)*rateNum);};
  // Czy cokolwiek się zmieniło względem stanu "przed" (pozycje albo dane nabywcy).
  function correctionChanged(){
    if(!isCorrection) return true;
    var norm=function(x){return String(x==null?"":x).replace(/\s+/g," ").trim().toLowerCase();};
    var ob=corrOrig.buyer||{};
    var buyerSame=norm(ob.name)===norm(buyerName)&&norm(String(ob.nip||"").replace(/[\s-]/g,""))===norm(String(buyerNip||"").replace(/[\s-]/g,""))
      &&norm(ob.address)===norm(buyerAddr)&&norm(ob.postal)===norm(buyerPostal)&&norm(ob.city)===norm(buyerCity);
    if(!buyerSame) return true;
    if(effItems.length!==beforeItems.length) return true;
    return effItems.some(function(it,i){
      var b=beforeItems.filter(function(x){return x.position===it.corrected_position;})[0];
      if(!b||it.corrected_position==null) return true;
      return norm(it.name)!==norm(b.name)||norm(it.unit)!==norm(b.unit)||(+it.quantity||0)!==(+b.quantity||0)
        ||Math.abs((+it.unit_net||0)-(+b.unit_net||0))>0.00005||(+it.vat_rate)!==(+b.vat_rate)
        ||Math.abs((+it.line_gross||0)-(+b.line_gross||0))>0.005;
    });
  }

  // \u2500\u2500 Rabat kwotowy \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  // Rabat podawany jest jako kwota BRUTTO i rozk\u0142adany proporcjonalnie na wszystkie
  // pozycje (obni\u017ca ceny jednostkowe). \u015awiadomie NIE dodajemy osobnej pozycji ujemnej:
  // FA(3) dopuszcza warto\u015bci ujemne wy\u0142\u0105cznie dla faktur koryguj\u0105cych, wi\u0119c rabat jako
  // osobny wiersz wywraca\u0142by walidacj\u0119 KSeF. Przy rozbiciu proporcjonalnym sumy
  // netto/VAT/brutto, invoice_items, PDF i XML FA(3) zostaj\u0105 sp\u00f3jne bez zmian schematu.
  var [discountInput,setDiscountInput]=useState("");
  var discountVal=Math.max(0,+(String(discountInput).replace(",","."))||0);

  function applyDiscount(){
    if(items.length===0){setErr("Najpierw dodaj pozycje faktury");return;}
    if(discountVal<=0){setErr("Podaj kwot\u0119 rabatu");return;}
    var baseGross=+(items.reduce(function(a,it){return a+(+it.line_gross||0);},0).toFixed(2));
    if(baseGross<=0){setErr("Pozycje faktury maj\u0105 zerow\u0105 warto\u015b\u0107");return;}
    if(discountVal>=baseGross){setErr("Rabat nie mo\u017ce by\u0107 r\u00f3wny ani wi\u0119kszy ni\u017c warto\u015b\u0107 faktury");return;}
    setErr(null);

    var targetGross=+((baseGross-discountVal).toFixed(2));
    var factor=targetGross/baseGross;

    function reprice(it,newLineGross){
      var q=+(it.quantity)||1;
      var ug=+((newLineGross/q).toFixed(4));
      var nums=calcLineFromGross(ug,q,it.vat_rate);
      return Object.assign({},it,nums,{unit_gross:ug});
    }

    var next=items.map(function(it){
      return reprice(it,+(((+it.line_gross||0)*factor).toFixed(2)));
    });

    // Korekta zaokr\u0105gle\u0144 \u2014 r\u00f3\u017cnic\u0119 groszow\u0105 dorzucamy do pozycji o najwi\u0119kszej warto\u015bci
    var sumGross=+(next.reduce(function(a,it){return a+(+it.line_gross||0);},0).toFixed(2));
    var diff=+((targetGross-sumGross).toFixed(2));
    if(diff!==0&&next.length){
      var bi=0;
      next.forEach(function(it,i){if((+it.line_gross||0)>(+next[bi].line_gross||0))bi=i;});
      next[bi]=reprice(next[bi],+(((+next[bi].line_gross||0)+diff).toFixed(2)));
    }

    setItems(next);
    var noteLine="Uwzgl\u0119dniono rabat "+fmtMoney(discountVal)+" (ceny pozycji obni\u017cone proporcjonalnie).";
    setNotes(function(prev){
      if(prev&&prev.indexOf(noteLine)>=0)return prev;
      return (prev?prev.replace(/\s*$/,"")+"\n":"")+noteLine;
    });
    setDiscountInput("");
  }

  // Suma kontrolna polskiego NIP (wagi 6-5-7-2-3-4-5-6-7, mod 11). KSeF odrzuca fakturę
  // z błędnym NIP-em nabywcy dopiero po wysyłce — łapiemy to wcześniej, przy zapisie.
  // Sprawdzamy tylko numery złożone z dokładnie 10 cyfr (NIP z prefiksem kraju UE pomijamy).
  function nipChecksumBad(raw){
    var s=String(raw||"").replace(/[\s\-]/g,"");
    if(!/^\d{10}$/.test(s)) return false;
    var w=[6,5,7,2,3,4,5,6,7],sum=0;
    for(var i=0;i<9;i++) sum+=w[i]*(+s.charAt(i));
    return sum%11!==(+s.charAt(9));
  }

  // Odczyt dokumentu przez AI: wstawia wynik do formularza (użytkownik sprawdza i zapisuje sam).
  // Zwraca podsumowanie do pokazania w panelu dokumentu.
  function extractFromDoc(){
    var srcPromise=docFile?Promise.resolve(docFile):(savedDoc&&!docRemoved?loadSavedDocBlob(savedDoc.path):Promise.reject(new Error("Brak pliku do odczytu")));
    return srcPromise.then(extractInvoiceData).then(function(d){
      var notes=[], sup=d.supplier||{};
      if(d.number){ setPurchaseNumber(d.number); }
      if(d.issue_date){ setIssueDate(d.issue_date); }
      setSaleDate(d.sale_date||d.issue_date||saleDate);
      if(d.due_date){ setDueDate(d.due_date); }
      if(d.payment_method&&PAYMENT_METHODS.indexOf(d.payment_method)>=0) setPayMethod(d.payment_method);

      // Dostawca: nie nadpisujemy kontrahenta wybranego z bazy.
      var foreign=isForeign;
      if(contactId){
        notes.push("Dostawca wybrany z bazy kontaktów został bez zmian.");
      } else if(sup.name||sup.tax_id){
        var taxId=sup.tax_id.replace(/[\s.\-]/g,"");
        var prefix=(/^[A-Za-z]{2}/.exec(taxId)||[""])[0].toUpperCase();
        foreign=(!!prefix&&prefix!=="PL")||(!!sup.country&&!/^(pl|polska|poland|polen)$/i.test(sup.country));
        if(sup.name) setBuyerName(sup.name);
        if(taxId) setBuyerNip(foreign?taxId.toUpperCase():taxId.replace(/^PL/i,""));
        if(sup.address) setBuyerAddr(sup.address);
        if(sup.postal) setBuyerPostal(sup.postal);
        if(sup.city) setBuyerCity(sup.city);
        if(sup.email) setBuyerEmail(sup.email);
        setIsForeign(foreign);
        if(foreign) setCountry(sup.country||"");
      }

      var cur=d.currency||currency;
      setCurrency(cur);
      if(cur!=="PLN"&&!(parseFloat(String(rate).replace(",","."))>0)) notes.push("Dokument jest w "+cur+" — wpisz kurs do PLN (np. średni NBP z dnia poprzedzającego).");
      if(cur==="PLN"&&rate) setRate("");

      // Pozycje: jeśli użytkownik już coś wpisał, pytamy przed zastąpieniem.
      var hasOwn=items.some(function(it){return String(it.name||"").trim()||(+it.line_gross||0)!==0;});
      var newItems=d.items.map(function(it,i){
        var unitNet=it.net/it.quantity;
        var unit=UNITS.indexOf(it.unit)>=0?it.unit:(settings.default_unit||"szt");
        var nums=calcLine(unitNet,it.quantity,it.vat_rate);
        return Object.assign({name:it.name||"Pozycja "+(i+1),quantity:it.quantity,unit:unit,unit_net:unitNet,vat_rate:it.vat_rate},nums,
          {unit_gross:+(nums.line_gross/it.quantity).toFixed(4),position:i+1,pkwiu:""});
      });
      if(!newItems.length){
        notes.push("Nie rozpoznano pozycji — uzupełnij je ręcznie.");
      } else if(!hasOwn||window.confirm("Zastąpić dotychczasowe pozycje faktury ("+items.length+") pozycjami odczytanymi z dokumentu ("+newItems.length+")?")){
        setItems(newItems);
        var gross=round2(newItems.reduce(function(a,it){return a+it.line_gross;},0));
        if(d.total_gross!=null&&Math.abs(gross-d.total_gross)>0.02)
          notes.push("Suma odczytanych pozycji ("+fmtMoney(gross,cur)+" brutto) różni się od kwoty na dokumencie ("+fmtMoney(d.total_gross,cur)+") — sprawdź pozycje i stawki VAT.");
      } else {
        notes.push("Pozycje zostały bez zmian.");
      }
      var got=[d.number&&"numer",d.issue_date&&"daty",sup.name&&"dostawca",d.currency&&"waluta",newItems.length&&("pozycje: "+newItems.length)].filter(Boolean);
      return "Odczytano: "+(got.join(", ")||"nic")+". Sprawdź dane przed zapisem."+(notes.length?"\n"+notes.join("\n"):"");
    });
  }

  function validate(){
    if(!buyerName.trim()) return direction==="zakup"?"Brak nazwy sprzedawcy (kontrahenta)":"Brak nazwy nabywcy";
    if(isFx&&!(rateNum>0)) return "Podaj kurs waluty "+curCode+" do PLN (np. kurs średni NBP z dnia poprzedzającego wystawienie faktury)";
    if(direction!=="zakup"&&nipChecksumBad(buyerNip)) return "NIP nabywcy ("+String(buyerNip).trim()+") ma błędną sumę kontrolną — sprawdź, czy nie ma literówki. KSeF odrzuci taką fakturę.";
    // Proforma i EKO (niezależnie od kierunku) mają własną automatyczną numerację.
    // Ręczny numer pozostaje wymagany wyłącznie dla rzeczywistej faktury zakupowej
    // otrzymanej od dostawcy.
    var isSupplierNumberedPurchase=direction==="zakup"&&docType!=="proforma"&&docType!=="eko";
    if(isSupplierNumberedPurchase&&!purchaseNumber.trim()) return "Podaj numer faktury nadany przez dostawcę";
    // Numeracja wlasna z odznaczonym "Auto" — numer musi byc podany.
    if(!isSupplierNumberedPurchase&&!autoNumber&&!numberLocked&&!ownNumber.trim())
      return "Podaj numer dokumentu albo zaznacz \"Auto\"";
    if(isCorrection){
      if(!corrReason.trim()) return "Podaj przyczynę korekty";
      if(!correctionChanged()) return "Korekta nie zmienia niczego w stosunku do faktury korygowanej — popraw pozycje albo dane nabywcy";
      // Korekta "do zera" (wszystkie pozycje usunięte) jest dozwolona; nazwy sprawdzamy tylko u pozostałych.
      if(items.some(function(it){return !String(it.name||"").trim();})) return "Każda pozycja musi mieć nazwę";
      return null;
    }
    if(items.length===0) return "Brak pozycji";
    if(items.some(function(it){return !it.name.trim();})) return "Każda pozycja musi mieć nazwę";
    return null;
  }

  function save(){
    var vErr=validate();
    if(vErr){setErr(vErr);return;}
    setBusy(true); setErr(null);

    var isZakupDir=direction==="zakup";

    var header={
      doc_type:docType, direction:direction,
      issue_date:issueDate, sale_date:saleDate, due_date:dueDate,
      payment_method:payMethod, kasowa:kasowa,
      // client_id zostaje pusty na zakupie (to link do NABYWCY), ale deal_id juz nie —
      // faktura zakupowa moze i powinna wskazywac zlecenie, ktorego dotyczy koszt.
      client_id:isZakupDir?null:clientId, deal_id:dealId||null,
      offer_id:isZakupDir?null:(offerId||null), offer_number:isZakupDir?"":(offerNumber||""),
      offer_discount:isZakupDir?0:(+offerDiscount||0),
      contact_id: contactId||null,
      // Dla faktur zakupowych my (Porter Design) jesteśmy nabywcą — buyer_* wypełniamy
      // danymi sprzedawcy z Ustawień, a prawdziwy kontrahent (wpisany w formularzu w polach
      // "Nabywca") ląduje w seller_snapshot. Zgodne z konwencją synchronizacji KSeF/PDF.
      buyer_name: isZakupDir?sellerName:buyerName,
      buyer_nip:  isZakupDir?sellerNip:buyerNip,
      buyer_address: isZakupDir?sellerAddress:buyerAddr,
      buyer_postal:  isZakupDir?sellerPostal:buyerPostal,
      buyer_city:    isZakupDir?sellerCity:buyerCity,
      buyer_email:   isZakupDir?sellerEmail:buyerEmail,
      notes:notes,
      total_net:hdrNet, total_vat:hdrVat, total_gross:hdrGross,
      // Przypisz fakture do podmiotu: dla istniejacej zachowaj jej podmiot,
      // dla nowej uzyj aktywnego (gdy brak — trigger DB ustawi domyslny).
      entity_id: (initInv.entity_id)||(ent.id)||undefined,
      seller_snapshot: isZakupDir
        ? {name:buyerName, nip:buyerNip, address:buyerAddr, postal:buyerPostal, city:buyerCity, email:buyerEmail, phone:"", bank:""}
        : {
          name:sellerName, nip:sellerNip,
          address:sellerAddress, postal:sellerPostal,
          city:sellerCity, email:sellerEmail,
          phone:sellerPhone, bank:sellerBank
        }
    };
    if(isZakupDir&&docType!=="proforma"&&docType!=="eko") header.number=purchaseNumber.trim();
    if(isZakupDir){
      header.currency=curCode;
      if(isFx){
        // Nagłówek w PLN (spójne sumy kosztów), oryginał w walucie dokumentu osobno.
        header.total_net=toPln(hdrNet); header.total_vat=toPln(hdrVat); header.total_gross=toPln(hdrGross);
        header.exchange_rate=rateNum; header.foreign_total_gross=hdrGross;
      } else if(initInv.exchange_rate||initInv.foreign_total_gross){
        header.exchange_rate=null; header.foreign_total_gross=null;
      }
      if(isForeign) header.seller_snapshot=Object.assign({},header.seller_snapshot,{foreign:true,country:country.trim()});
    }
    // Pola korekty wysyłamy WYŁĄCZNIE dla korekty — zwykłe faktury działają także przed uruchomieniem migracji 0070.
    if(isCorrection){
      header.doc_type="korekta"; header.direction="sprzedaz";
      header.corrects_invoice_id=initInv.corrects_invoice_id||null;
      header.correction_reason=corrReason.trim();
      header.correction_type=corrType;
      header.correction_original=corrOrig;
    }

    var isRealPurchaseDoc=isZakupDir&&docType!=="proforma"&&docType!=="eko";
    var numPeriod=periodKey(numberingReset,issueDate||todayISO());
    // EKO i proforma maja wlasne, oddzielne numeracje (z prefiksem) — nie wchodza w numeracje faktur VAT.
    var numFmt=docType==="eko"?"EKO/{nr}/{MM}"
      :docType==="proforma"?"PRO/{nr}/{MM}/{YYYY}"
      :isCorrection?"KOR/{nr}/{MM}/{YYYY}"
      :numberingFormat;
    var selfId=(p.invoice&&p.invoice.id)||null;

    // Nadanie numeru odporne na kolizje i na rozjazd licznika.
    // RPC next_invoice_number podbija licznik invoice_counters (tenant+entity+doc_type+
    // period), ale licznik potrafi zostac DALEKO w tyle za numerami faktycznie uzytymi
    // w tabeli invoices: liczniki sa per doc_type (proforma ma swoj, faktura VAT swoj),
    // a format numeru jest wspolny, dochodzi jeszcze sync z KSeF, import bazy i
    // decrementInvoiceCounter przy usuwaniu. Efekt: przy zamianie proformy na fakture
    // VAT licznik 'vat' zwracal np. 2, gdy w miesiacu wystawiono juz 9/08/2026.
    // Dlatego zrodlem prawdy jest tabela invoices: czytamy wszystkie numery podmiotu,
    // dopasowujemy je do szablonu numeracji dla BIEZACEGO okresu i bierzemy max+1.
    // Licznik dociagamy powtarzajac RPC, zeby przestal odstawac.
    function maxUsedNumber(){
      return sbApi.listInvoiceNumbers(ent.id).then(function(rows){
        var re=numberRegex(numFmt,issueDate||todayISO());
        var hasPeriodTokens=/\{MM\}|\{YYYY\}/.test(numFmt||"");
        var mx=0;
        (rows||[]).forEach(function(r){
          if(!r||!r.number) return;
          if(selfId&&r.id===selfId) return;
          // Faktury zakupowe od dostawcy maja numer obcy — nie naleza do naszej numeracji.
          var dir=r.direction||(r.doc_type==="zakup"?"zakup":"sprzedaz");
          if(dir==="zakup"&&r.doc_type!=="proforma"&&r.doc_type!=="eko") return;
          // Gdy szablon nie zawiera {MM}/{YYYY}, okres trzeba odfiltrowac po dacie.
          if(!hasPeriodTokens&&periodKey(numberingReset,r.issue_date||"")!==numPeriod) return;
          var m=re.exec(String(r.number).trim());
          if(m) mx=Math.max(mx,+m[1]||0);
        });
        return mx;
      }).catch(function(){ return null; });   // brak odczytu -> null = polegamy na liczniku
    }
    function bumpCounter(tries,mx){
      return sbApi.nextInvoiceNumber(docType,numPeriod,ent.id).then(function(nr){
        var nrNum=Array.isArray(nr)?+(nr[0]):+(nr)||0;
        if(nrNum<=mx&&tries<200) return bumpCounter(tries+1,mx);
        return Math.max(nrNum,mx+1);
      });
    }
    // Ostatnia siatka bezpieczenstwa: dokladny numer nie moze istniec w bazie.
    function ensureFree(n,tries){
      var cand=formatNumber(numFmt,n,issueDate||todayISO());
      return sbApi.invoiceNumberExists(cand,ent.id,selfId).then(function(taken){
        if(!taken) return cand;
        if(tries>=50) throw new Error("Nie uda\u0142o si\u0119 nada\u0107 wolnego numeru \u2014 sprawd\u017a numeracj\u0119 w Ustawieniach podmiotu.");
        return ensureFree(n+1,tries+1);
      });
    }
    function reserveNumber(){
      return maxUsedNumber()
        .then(function(mx){
          // Tabela invoices przeczytana: numer = najwyzszy uzyty + 1. Licznik NIE moze
          // tu wygrac — kazde przerwane zapisanie (np. przeladowanie strony po
          // rezerwacji numeru, a przed zapisem faktury) podbija go bez powstania faktury,
          // wiec ucieka do przodu i dawal dziury (np. 7 zamiast 5). Licznik tylko
          // dociagamy (RPC), zeby nie zostawal w tyle.
          if(mx!==null) return bumpCounter(0,mx).then(function(){ return mx+1; });
          return bumpCounter(0,0);   // brak odczytu tabeli -> licznik jako ostatnia deska ratunku
        })
        .then(function(n){ return ensureFree(n,0); });
    }

    // Pobierz numer przed utworzeniem nagłówka. Dzięki temu błąd RPC nie zostawi
    // w bazie nowej faktury bez numeru.
    var numberPromise;
    if(isRealPurchaseDoc||numberLocked){
      numberPromise=Promise.resolve(null);   // numer od dostawcy albo utrwalony w KSeF
    } else if(autoNumber){
      numberPromise=reserveNumber();
    } else {
      // Numer wpisany recznie — pilnujemy tylko unikalnosci w obrebie podmiotu.
      var manualNr=ownNumber.trim();
      numberPromise=sbApi.invoiceNumberExists(manualNr,ent.id,selfId).then(function(taken){
        if(taken) throw new Error("Numer \""+manualNr+"\" jest ju\u017c u\u017cyty przez inny dokument tego podmiotu.");
        return manualNr;
      });
    }

    // Faza 2: gdy nie wybrano kontrahenta z bazy, a zaznaczono "zapisz jako nowego" —
    // najpierw utwórz kontrahenta i podepnij jego id do faktury (contact_id).
    var contactPromise=(!contactId&&saveAsContact&&buyerName.trim())
      ? sbApi.addContact({
          kind: buyerNip.trim()?"firma":"osoba",
          role: isZakupDir?"producent":"jednorazowa",
          name:buyerName.trim(), nip:buyerNip.trim(),
          street:buyerAddr.trim(), postal:buyerPostal.trim(), city:buyerCity.trim(),
          email:buyerEmail.trim(), phone:"", default_vat:23, default_payment_days:14, tags:[]
        }).then(function(data){return data&&data[0]?data[0].id:null;}).catch(function(){return null;})
      : Promise.resolve(contactId||null);

    // Dokument źródłowy: wgrywamy PRZED zapisem nagłówka, na id faktury (dla nowej — wygenerowane
    // po stronie klienta), dzięki czemu nagłówek zapisuje się jednym żądaniem razem ze ścieżką pliku.
    var newInvoiceId=null, uploadedDoc=null, headerSaved=false;
    if(isNew){
      newInvoiceId=(window.crypto&&window.crypto.randomUUID)?window.crypto.randomUUID()
        :"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,function(c){var r=Math.random()*16|0;return (c==="x"?r:(r&3|8)).toString(16);});
      header.id=newInvoiceId;
    }
    function uploadDocStep(){
      if(!isZakupDir) return Promise.resolve();
      if(docFile){
        return sbApi.uploadInvoiceDoc(selfId||newInvoiceId,docFile).then(function(m){
          uploadedDoc=m;
          header.doc_file_path=m.path; header.doc_file_name=m.name; header.doc_file_type=m.type; header.doc_file_size=m.size;
        });
      }
      if(docRemoved&&savedDoc){
        header.doc_file_path=null; header.doc_file_name=null; header.doc_file_type=null; header.doc_file_size=null;
      }
      return Promise.resolve();
    }

    contactPromise.then(function(_cid){
      if(_cid)header.contact_id=_cid;
      return numberPromise;
    }).then(function(nr){
      // nr === null oznacza "nie ruszamy numeru" (faktura zakupowa od dostawcy albo
      // dokument z numerem KSeF). W pozostalych przypadkach reserveNumber/kontrola
      // recznego numeru zwracaja gotowy, sprawdzony ciag znakow.
      if(nr!==null) header.number=nr;
      return uploadDocStep().then(function(){
      var prom;
      if(isNew){
        // Zwykła faktura zakupowa: numer nadaje dostawca i zapisujemy ją jako otrzymaną.
        // Proforma/EKO w obu kierunkach dostają nasz numer automatyczny.
        prom=sbApi.addInvoice(Object.assign({status:isRealPurchaseDoc?"received":(isZakupDir?"received":"draft")},header));
      } else {
        prom=sbApi.updateInvoice(p.invoice.id,header).then(function(){return {id:p.invoice.id};});
      }
      return prom;
      });
    }).then(function(inv){
      headerSaved=true;
      // Zastąpiony albo usunięty plik czyścimy dopiero po udanym zapisie nagłówka.
      if(savedDoc&&(uploadedDoc||docRemoved)) sbApi.deleteInvoiceDoc(savedDoc.path).catch(function(e){console.error("[invoice] usuwanie starego dokumentu",e);});
      var invId=inv.id||inv[0]&&inv[0].id;
      // effItems (policzone wyżej) ma VAT już wyzerowany dla EKO — jedno źródło prawdy
      // zarówno dla sumy pokazywanej na ekranie, jak i dla zapisu (bez rozjazdu jak wcześniej).
      var itemsToSave=effItems.map(function(it,i){
        var effNet=+(it.line_net)||0;
        var effVatAmt=+(it.line_vat)||0;
        var row={
          position:i+1, name:it.name, quantity:+(it.quantity)||1,
          unit:it.unit||"szt", unit_net:+(it.unit_net)||0,
          vat_rate:+(it.vat_rate), line_net:effNet,
          line_vat:effVatAmt, line_gross:effNet+effVatAmt,
          pkwiu:it.pkwiu||""
        };
        // Korekta: która pozycja stanu "przed" jest tu poprawiana (null = pozycja dodana korektą).
        if(isCorrection) row.corrected_position=(it.corrected_position==null?null:+it.corrected_position);
        return row;
      });
      return sbApi.replaceInvoiceItems(invId,itemsToSave).then(function(){
        // Sprzedażowe dokumenty są wystawione od razu; zakupowe proformy/EKO
        // pozostają oznaczone jako otrzymane.
        if(isNew&&!isZakupDir&&!isRealPurchaseDoc){
          return sbApi.updateInvoice(invId,{status:"issued"}).then(function(){
            return Object.assign({},inv,{id:invId,status:"issued"});
          });
        }
        return Object.assign({},inv,{id:invId});
      });
    })
    .then(function(result){
      setBusy(false);
      p.onSave(result);
    })
    .catch(function(e){
      setBusy(false);
      var m=String(e&&e.message||"");
      // Nagłówek się nie zapisał, a plik już leży w Storage — sprzątamy, żeby nie zostawiać sierot.
      if(uploadedDoc&&!headerSaved) sbApi.deleteInvoiceDoc(uploadedDoc.path).catch(function(){});
      if(/doc_file_|exchange_rate|foreign_total_gross|invoice-docs|bucket/i.test(m))
        setErr("Baza nie ma jeszcze obsługi dokumentów faktur — uruchom migrację 0082_invoice_source_docs.sql w Supabase (SQL Editor) i spróbuj ponownie. ("+m+")");
      else if(isCorrection&&/correction_|corrected_position|corrects_invoice/.test(m))
        setErr("Baza nie ma jeszcze pól korekt — uruchom migrację 0070_invoice_corrections.sql w Supabase (SQL Editor) i spróbuj ponownie. ("+m+")");
      else setErr(m||"Błąd zapisu");
    });
  }

  var headerCols="140px 1fr";
  var fldRow=function(lbl,el){return ce("div",{style:{display:"grid",gridTemplateColumns:headerCols,gap:10,alignItems:"center",marginBottom:10}},
    ce("span",{style:Object.assign({},label,{marginBottom:0})},lbl), el);};

  return ce("div",{style:{maxWidth:900,margin:"0 auto",paddingBottom:40}},

    // Nagłówek edytora
    ce("div",{style:{display:"flex",alignItems:"center",gap:12,marginBottom:20}},
      ce("button",{onClick:p.onClose,style:Object.assign({},btnSecondary,{padding:"7px 12px"})},"\u2190 Wróć"),
      ce("h2",{style:{margin:0,fontSize:18,fontWeight:700,color:"var(--t1)",flex:1}},
        isCorrection?(isNew?"Nowa faktura korygująca":"Edycja faktury korygującej"+(p.invoice&&p.invoice.number?" — "+p.invoice.number:""))
          :(isNew?"Nowa faktura":"Edycja faktury"+(p.invoice&&p.invoice.number?" — "+p.invoice.number:""))),
      p.invoice&&p.invoice.status==="issued"&&
        ce("span",{style:{fontSize:11,fontWeight:700,background:"var(--pink-l)",color:"var(--pink)",borderRadius:20,padding:"3px 10px"}},"WYSTAWIONA")
    ),

    err&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:10,padding:"10px 14px",fontSize:13,color:"var(--red)",marginBottom:14}},"\u26A0\uFE0F "+err),

    // ── SEKCJA: Korekta (tylko dla faktury korygującej) ──
    isCorrection&&ce("div",{style:Object.assign({},card,{border:"1px solid var(--pink)"})},
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},"\u21A9\uFE0F Faktura korygująca"),
      ce("div",{style:{fontSize:13,color:"var(--t2)",marginBottom:10,lineHeight:1.6}},
        "Dotyczy faktury nr ",ce("strong",null,(corrOrig.original&&corrOrig.original.number)||"\u2014"),
        " z dnia "+fmtDate(corrOrig.original&&corrOrig.original.issue_date),
        corrOrig.original&&corrOrig.original.ksef_number
          ?ce("div",{style:{fontSize:11,color:"var(--t3)"}},"Numer KSeF: "+corrOrig.original.ksef_number)
          :null),
      corrOrig.original&&!corrOrig.original.ksef_number&&ce("div",{style:{background:"var(--amber-l,var(--bg2))",border:"1px solid var(--amber)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--amber)",marginBottom:10}},
        "\u26A0\uFE0F Faktura korygowana nie ma numeru KSeF (nie wysłano jej albo czeka na potwierdzenie). Korekta zostanie wysłana z oznaczeniem „faktura wystawiona poza KSeF”. Jeśli faktura pierwotna powinna była trafić do KSeF, wyślij ją najpierw."),
      fldRow("Przyczyna korekty *",
        ce("input",{style:inp,value:corrReason,maxLength:500,placeholder:"Np. udzielony rabat, błędna ilość, zwrot towaru, błąd w danych nabywcy",
          onChange:function(e){setCorrReason(e.target.value);}})),
      fldRow("Skutek w VAT",
        ce("select",{style:inp,value:corrType,onChange:function(e){setCorrType(+e.target.value);}},
          CORR_TYPES.map(function(t){return ce("option",{key:t.id,value:t.id},t.label);}))),
      ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.5}},
        "Pozycje poniżej są stanem PO korekcie — popraw ilość/cenę/stawkę, usuń albo dodaj pozycje. W KSeF pójdzie stan przed i po oraz różnica. Dane nabywcy też możesz poprawić (np. błędny NIP) — w KSeF zostaną wskazane dane przed i po korekcie. Wybór „Skutek w VAT” ustal z księgową.")
    ),

    // ── SEKCJA: Rodzaj / daty ──
    ce("div",{style:card},
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},"\uD83D\uDCC4 Dokument"),
      fldRow("Kierunek",
        ce("select",{style:inp,value:direction,disabled:isCorrection,onChange:function(e){setDirection(e.target.value);}},
          ce("option",{value:"sprzedaz"},"\uD83D\uDCE4 Sprzeda\u017cowa (wystawiamy)"),
          ce("option",{value:"zakup"},"\uD83D\uDCE5 Zakupowa / kosztowa (od dostawcy)"))),
      fldRow("Typ dokumentu",
        ce("select",{style:inp,value:docType,disabled:isCorrection,onChange:function(e){
          var v=e.target.value;
          setDocType(v);
          // Licznik numeracji jest per doc_type — po zmianie typu istniejacego dokumentu
          // (typowo proforma -> faktura VAT) numer musi zostac nadany od nowa z licznika
          // typu docelowego, inaczej faktura VAT zostaje z numerem proformy.
          if(initInv.id&&!numberLocked) setAutoNumber(v!==initInv.doc_type);
        }},
          // "Korekta" nie jest zwykłym typem do wyboru — bez odniesienia do faktury pierwotnej nie da się
          // jej wysłać do KSeF. Wystawia się ją przyciskiem w widoku faktury; opcja zostaje tylko tam,
          // gdzie dokument już jest korektą (np. zaimportowaną z KSeF).
          DOC_TYPES.filter(function(d){return d.id!=="korekta"||initInv.doc_type==="korekta";}).map(function(d){return ce("option",{key:d.id,value:d.id},d.label);}))),
      direction==="zakup"&&docType!=="proforma"&&docType!=="eko"&&ce("div",{style:{background:"var(--violet-l)",border:"1px solid var(--violet)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--violet)",marginTop:4,marginBottom:10}},
        "\uD83D\uDCE5 Faktura kosztowa — rejestrujemy dokument otrzymany od dostawcy. Numer nadaje dostawca (wpisz poni\u017cej), nie generujemy w\u0142asnej numeracji."),
      direction==="zakup"&&docType!=="proforma"&&docType!=="eko"&&fldRow("Numer faktury",
        ce("input",{style:inp,value:purchaseNumber,placeholder:"Np. FV/123/2026 (numer od dostawcy)",onChange:function(e){setPurchaseNumber(e.target.value);}})),
      // Numer dokumentu w naszej numeracji — edytowalny po odznaczeniu "Auto".
      !(direction==="zakup"&&docType!=="proforma"&&docType!=="eko")&&fldRow("Numer dokumentu",
        ce("div",{style:{display:"flex",alignItems:"center",gap:10}},
          ce("input",{
            style:Object.assign({},inp,(autoNumber||numberLocked)?{opacity:0.55,cursor:"not-allowed"}:{}),
            value:autoNumber?(initInv.id?"(nowy numer zostanie nadany przy zapisie)":"(nadany automatycznie przy zapisie)"):ownNumber,
            disabled:autoNumber||numberLocked,
            placeholder:"Np. 12/08/2026",
            onChange:function(e){setOwnNumber(e.target.value);}}),
          !numberLocked&&ce("label",{style:{display:"flex",alignItems:"center",gap:6,fontSize:13,color:"var(--t2)",cursor:"pointer",userSelect:"none",whiteSpace:"nowrap"}},
            ce("input",{type:"checkbox",checked:autoNumber,style:{width:15,height:15,cursor:"pointer"},
              onChange:function(e){
                var v=e.target.checked;
                setAutoNumber(v);
                if(!v&&!ownNumber.trim()) setOwnNumber(initInv.number||"");
              }}),
            "Auto"))),
      autoNumber&&initInv.id&&!numberLocked&&ce("div",{style:{background:"var(--amber-l,var(--bg2))",border:"1px solid var(--amber)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--amber)",marginTop:-4,marginBottom:10}},
        "\u2139\uFE0F Przy zapisie dokument otrzyma nowy, kolejny numer z numeracji typu \u201E"
        +(((DOC_TYPES.filter(function(d){return d.id===docType;})[0])||{}).label||docType)
        +"\u201D. Dotychczasowy numer "+(initInv.number||"\u2014")+" przestanie obowi\u0105zywa\u0107. Odznacz \u201EAuto\u201D, aby wpisa\u0107 numer r\u0119cznie."),
      numberLocked&&ce("div",{style:{background:"var(--violet-l)",border:"1px solid var(--violet)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--violet)",marginTop:-4,marginBottom:10}},
        "\uD83D\uDD12 Numer zablokowany \u2014 dokument ma nadany numer KSeF ("+initInv.ksef_number+"), numeracja jest utrwalona po stronie MF."),
      docType==="eko"&&ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--gr)",marginTop:4}},
        direction==="zakup"
          ? "🟢 Dokument EKO (kosztowy) — 0% VAT, wewnętrzny wydatek gotówkowy. Numer nadajemy sami (EKO/nr/miesiąc), nigdy nie wychodzi poza aplikację (bez KSeF)."
          : "🟢 Dokument EKO — 0% VAT, wydatki gotówkowe, wystawiany od razu (bez KSeF). Numer własny (EKO/nr/miesiąc)."),
      docType==="proforma"&&ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--teal)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--teal)",marginTop:4}},
        "🧾 Proforma ma osobną numerację (PRO/nr/miesiąc/rok) — nie wchodzi w numerację faktur VAT."),
      ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:12}},
        ce("div",null,ce("span",{style:label},"Data wystawienia"),ce("input",{style:inp,type:"date",value:issueDate,onChange:function(e){setIssueDate(e.target.value);}})),
        ce("div",null,ce("span",{style:label},"Data sprzedaży"),ce("input",{style:inp,type:"date",value:saleDate,onChange:function(e){setSaleDate(e.target.value);}})),
        ce("div",null,ce("span",{style:label},"Termin płatności"),ce("input",{style:inp,type:"date",value:dueDate,onChange:function(e){setDueDate(e.target.value);}}))
      ),
      ce("div",{style:{marginTop:12}},
        ce("span",{style:label},"Forma płatności"),
        ce("div",{style:{display:"flex",alignItems:"center",gap:16}},
          ce("select",{style:Object.assign({},inp,{maxWidth:220}),value:payMethod,onChange:function(e){setPayMethod(e.target.value);}},
            PAYMENT_METHODS.map(function(m){return ce("option",{key:m,value:m},m);})),
          ce("label",{style:{display:"flex",alignItems:"center",gap:6,fontSize:13,color:"var(--t2)",cursor:"pointer",userSelect:"none",whiteSpace:"nowrap"}},
            ce("input",{type:"checkbox",checked:kasowa,onChange:function(e){setKasowa(e.target.checked);},style:{width:15,height:15,cursor:"pointer"}}),
            "Metoda kasowa"))),
      // Waluta dokumentu — tylko faktury kosztowe (sprzedaż zawsze w PLN).
      direction==="zakup"&&ce("div",{style:{marginTop:12}},
        ce("span",{style:label},"Waluta dokumentu"),
        ce("div",{style:{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}},
          ce("select",{style:Object.assign({},inp,{maxWidth:120}),value:currency,
            onChange:function(e){setCurrency(e.target.value);}},
            (CURRENCIES.indexOf(currency)<0?CURRENCIES.concat([currency]):CURRENCIES).map(function(c){return ce("option",{key:c,value:c},c);})),
          isFx&&ce("div",{style:{display:"flex",alignItems:"center",gap:8}},
            ce("span",{style:{fontSize:13,color:"var(--t2)",whiteSpace:"nowrap"}},"1 "+curCode+" ="),
            ce("input",{style:Object.assign({},inp,{width:110,textAlign:"right"}),value:rate,inputMode:"decimal",placeholder:"4,2500",
              onChange:function(e){setRate(e.target.value.replace(/[^0-9.,]/g,""));}}),
            ce("span",{style:{fontSize:13,color:"var(--t2)"}},"PLN"))),
        isFx&&ce("div",{style:{fontSize:11,color:"var(--t2)",marginTop:6,lineHeight:1.5}},
          "Pozycje poniżej wpisz w "+curCode+" (tak jak na dokumencie). Do kosztów w aplikacji trafi kwota przeliczona na PLN po tym kursie"
          +(rateNum>0?" \u2014 teraz "+fmtMoney(toPln(hdrGross))+" brutto.":". Wpisz kurs (np. średni NBP z dnia poprzedzającego wystawienie)."))
      )
    ),

    // ── SEKCJA: Dokument od dostawcy (PDF / skan) — faktury spoza KSeF i zagraniczne ──
    direction==="zakup"&&ce(InvoiceDocPanel,{
      saved:savedDoc, pending:docFile, removed:docRemoved, onExtract:extractFromDoc,
      onPick:function(f){setDocFile(f);setDocRemoved(false);},
      onRemove:function(){
        if(docFile){setDocFile(null);}      // wycofanie świeżo wybranego pliku
        else {setDocRemoved(true);}         // zapisany plik zniknie przy zapisie faktury
      },
      hint:"Plik zapisze się razem z fakturą i będzie dostępny z listy wydatków (ikona spinacza). Faktury z KSeF pobierają się same \u2014 ten panel jest dla dokumentów spoza KSeF."
    }),

    // ── SEKCJA: Nabywca / Sprzedawca (zależnie od kierunku) ──
    ce("div",{style:card},
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},
        direction==="zakup"?"\uD83D\uDE9A Sprzedawca (dostawca)":"\uD83C\uDFE2 Nabywca"),

      // ── Kontrahent z bazy (Faza 2) — autouzupełnia dane poniżej ──
      ce("div",{style:{marginBottom:14,position:"relative"}},
        ce("span",{style:label},(direction==="zakup"?"Dostawca":"Klient")+" z bazy kontakt\u00f3w (opcjonalnie)"),
        ce("div",{style:{display:"flex",gap:8}},
          ce("input",{style:Object.assign({},inp,{flex:1}),
            value:contactSearch,
            placeholder:"Szukaj: nazwa, NIP, telefon, miasto...",
            onChange:function(e){setContactSearch(e.target.value);setContactDropOpen(true);if(!e.target.value)clearContact();},
            onFocus:function(){setContactDropOpen(true);},
            onBlur:function(){setTimeout(function(){setContactDropOpen(false);},150);},
            onKeyDown:function(e){if(e.key==="Escape")setContactDropOpen(false);}}),
          contactId&&ce("button",{onClick:clearContact,type:"button",
            style:Object.assign({},btnSecondary,{padding:"8px 12px"})},"\u00D7")
        ),
        contactDropOpen&&filteredContacts.length>0&&ce("div",{
          style:{position:"absolute",top:"100%",left:0,right:0,zIndex:50,
            background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:8,
            maxHeight:220,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.15)",marginTop:4}},
          filteredContacts.slice(0,30).map(function(c){
            return ce("div",{key:c.id,
              onMouseDown:function(){pickContact(c);},
              style:{padding:"8px 12px",cursor:"pointer",fontSize:13,
                borderBottom:"1px solid var(--bd3)",color:"var(--t1)"}},
              ce("div",{style:{fontWeight:600}},c.name),
              ce("div",{style:{fontSize:11,color:"var(--t3)"}}, [c.nip?"NIP "+c.nip:null,c.city||null,c.phone||null].filter(Boolean).join(" \u00B7 ")||"\u2014")
            );
          })
        ),
        contactId
          ? ce("div",{style:{fontSize:11,color:"var(--violet)",marginTop:4}},"\u2713 Powi\u0105zano z kontaktem z bazy")
          : (buyerName.trim()?ce("label",{style:{display:"flex",alignItems:"center",gap:7,fontSize:12,color:"var(--t2)",marginTop:7,cursor:"pointer"}},
              ce("input",{type:"checkbox",checked:saveAsContact,onChange:function(e){setSaveAsContact(e.target.checked);},style:{width:14,height:14,cursor:"pointer"}}),
              "Zapisz jako nowy kontakt w bazie"):null)
      ),

      direction!=="zakup"&&ce("div",{style:{marginBottom:14,position:"relative"}},
        ce("span",{style:label},"Klient z CRM (opcjonalnie)"),
        ce("div",{style:{display:"flex",gap:8}},
          ce("input",{style:Object.assign({},inp,{flex:1}),
            value:clientSearch,
            placeholder:"Szukaj klienta po imieniu i nazwisku...",
            onChange:function(e){setClientSearch(e.target.value);setClientDropOpen(true);if(!e.target.value)clearClient();},
            onFocus:function(){setClientDropOpen(true);},
            onBlur:function(){setTimeout(function(){setClientDropOpen(false);},150);},
            onKeyDown:function(e){if(e.key==="Escape")setClientDropOpen(false);}}),
          clientId&&ce("button",{onClick:clearClient,type:"button",
            style:Object.assign({},btnSecondary,{padding:"8px 12px"})},"\u00D7")
        ),
        clientDropOpen&&filteredClients.length>0&&ce("div",{
          style:{position:"absolute",top:"100%",left:0,right:0,zIndex:50,
            background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:8,
            maxHeight:220,overflowY:"auto",boxShadow:"0 8px 24px rgba(0,0,0,0.15)",marginTop:4}},
          filteredClients.slice(0,30).map(function(c){
            return ce("div",{key:c.id,
              onClick:function(){pickClient(c);},
              style:{padding:"8px 12px",cursor:"pointer",fontSize:13,
                borderBottom:"1px solid var(--bd3)",color:"var(--t1)"},
              onMouseEnter:function(e){e.currentTarget.style.background="var(--bg3)";},
              onMouseLeave:function(e){e.currentTarget.style.background="transparent";}},
              c.name,
              c.addr&&ce("div",{style:{fontSize:11,color:"var(--t3)"}},c.addr)
            );
          })
        ),
        clientId&&ce("div",{style:{fontSize:11,color:"var(--violet)",marginTop:4}},
          "\u2713 Powi\u0105zano z klientem CRM"+(dealId?" \u2014 deal #"+dealId:""))
      ),

      direction==="zakup"&&ce("div",{style:{marginBottom:14}},
        ce("span",{style:label},"Zlecenie, kt\u00f3rego dotyczy koszt (opcjonalnie)"),
        ce("select",{style:inp,value:dealId||"",
          onChange:function(e){
            var v=e.target.value||null;
            setDealId(v);
            if(!v)setCreateDealCost(false);
          }},
          ce("option",{value:""},"\u2014 nie przypisuj do zlecenia \u2014"),
          zakupDealOptions.map(function(o){
            return ce("option",{key:o.id,value:o.id},o.label);
          })
        ),
        dealId&&ce("div",{style:{fontSize:11,color:"var(--violet)",marginTop:5,lineHeight:1.5}},
          "\u2713 Kwota netto "+fmtMoney(totalNet)+" wliczy si\u0119 do koszt\u00f3w tego zlecenia."
        )
      ),

      direction!=="zakup"&&clientId&&ce("div",{style:{marginBottom:14}},
        ce("span",{style:label},"Powi\u0105zana oferta (opcjonalnie)"),
        ce("select",{style:inp,value:offerId||"",onChange:function(e){pickOffer(e.target.value);}},
          ce("option",{value:""},clientOffers.length?"\u2014 brak (nie dotyczy) \u2014":"\u2014 klient nie ma jeszcze \u017cadnej wygenerowanej oferty \u2014"),
          clientOffers.map(function(o){
            return ce("option",{key:o.id,value:o.id},
              o.number+" \u2014 "+fmtDate((o.created_at||"").slice(0,10))+" \u2014 "+fmtMoney(o.total_gross||0));
          })
        ),
        offerId&&ce("div",{style:{display:"flex",alignItems:"center",gap:6,marginTop:4,flexWrap:"wrap"}},
          ce("span",{style:{fontSize:11,color:"var(--violet)"}},"\u2713 Faktura wystawiana na podstawie oferty"),
          ce(InlineEdit,{value:offerNumber,onSave:renameOffer,style:{fontSize:11,color:"var(--violet)",fontWeight:700},inputStyle:{fontSize:11,minWidth:140}}),
          ce("span",{style:{fontSize:10,color:"var(--t3)"}},"\u2014 numer trafia do Uwag i na wydruk faktury")
        ),
        offerId&&offerDiscount>0&&ce("div",{style:{fontSize:11,color:"var(--amber)",marginTop:4}},"\uD83C\uDFF7\uFE0F Przyznany rabat z tej oferty: \u2212"+fmtMoney(offerDiscount)+" (dopisany do Uwag faktury)"),
        offerId&&ce("div",{style:{display:"flex",alignItems:"center",gap:8,marginTop:10,flexWrap:"wrap"}},
          ce("span",{style:{fontSize:11,color:"var(--t3)"}},"Kwota faktury:"),
          ["50","100"].map(function(v){
            var active=offerPctChoice===v;
            return ce("button",{key:v,type:"button",onClick:function(){setOfferPctChoice(v);pickOfferPct(v);},
              style:Object.assign({},btnSecondary,{padding:"5px 12px",fontSize:12},active?{background:"var(--t1)",color:"var(--bg)",borderColor:"var(--t1)"}:{})
            },v+"%");
          }),
          ce("button",{type:"button",onClick:function(){setOfferPctChoice("custom");},
            style:Object.assign({},btnSecondary,{padding:"5px 12px",fontSize:12},offerPctChoice==="custom"?{background:"var(--t1)",color:"var(--bg)",borderColor:"var(--t1)"}:{})
          },"Inna"),
          offerPctChoice==="custom"&&ce("input",{style:Object.assign({},inpSm,{width:60,textAlign:"right"}),value:offerPctCustom,inputMode:"decimal",placeholder:"np. 30",
            onChange:function(e){setOfferPctCustom(e.target.value);pickOfferPct("custom",e.target.value);}}),
          offerPctChoice==="custom"&&ce("span",{style:{fontSize:12,color:"var(--t3)"}},"%")
        )
      ),

      direction==="zakup"&&ce("label",{style:{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--t1)",cursor:"pointer",userSelect:"none",marginBottom:10}},
        ce("input",{type:"checkbox",checked:isForeign,style:{width:15,height:15,cursor:"pointer"},
          onChange:function(e){
            var v=e.target.checked;
            setIsForeign(v);
            if(v){
              if(currency==="PLN") setCurrency("EUR");
              // Puste, jeszcze nieruszone pozycje: zagraniczny dostawca zwykle bez polskiego VAT (0%).
              setItems(function(prev){return prev.map(function(it){return (!it.name&&!(+it.unit_net)&&!(+it.line_gross))?Object.assign({},it,{vat_rate:0}):it;});});
            } else if(currency!=="PLN"){ setCurrency("PLN"); setRate(""); }
          }}),
        "Dostawca zagraniczny (bez NIP / bez KSeF)"),
      ce("div",{style:{display:"flex",gap:8,marginBottom:10}},
        ce("div",{style:{flex:1}},
          ce("span",{style:label},direction==="zakup"?(isForeign?"Numer VAT / podatkowy":"NIP sprzedawcy"):"NIP nabywcy"),
          ce("input",{style:inp,value:buyerNip,placeholder:isForeign?"np. DE123456789":"0000000000",
            onChange:function(e){setBuyerNip(e.target.value);},
            onKeyDown:function(e){if(e.key==="Enter"&&!isForeign)lookupNip();}})),
        !isForeign&&ce("button",{
          onClick:lookupNip, disabled:nipLoading,
          style:Object.assign({},btnSecondary,{alignSelf:"flex-end",whiteSpace:"nowrap"})
        },nipLoading?"\u23F3 Szukam...":"\uD83D\uDD0D Pobierz z GUS")
      ),
      fldRow("Nazwa",ce("input",{style:inp,value:buyerName,placeholder:direction==="zakup"?"Pełna nazwa dostawcy":"Pełna nazwa firmy / imię nazwisko",onChange:function(e){setBuyerName(e.target.value);}})),
      fldRow("Adres",ce("input",{style:inp,value:buyerAddr,placeholder:"ul. Kwiatowa 1",onChange:function(e){setBuyerAddr(e.target.value);}})),
      ce("div",{style:{display:"grid",gridTemplateColumns:isForeign?"120px 1fr":"120px 44px 1fr",gap:10,marginBottom:10,marginLeft:"150px"}},
        ce("input",{style:inp,value:buyerPostal,placeholder:isForeign?"Kod":"00-000",onChange:function(e){setBuyerPostal(e.target.value);}}),
        !isForeign&&ce("button",{type:"button",title:"Znajdź kod pocztowy dla adresu (rejestr GUGiK)",disabled:postalLoading,
          onClick:function(){lookupPostal(buyerAddr,buyerCity,false);},
          style:Object.assign({},btnSecondary,{padding:0,fontSize:15,opacity:postalLoading?0.5:1})},postalLoading?"\u2026":"\uD83D\uDD0D"),
        ce("input",{style:inp,value:buyerCity,placeholder:"Miasto",onChange:function(e){setBuyerCity(e.target.value);}})),
      isForeign&&fldRow("Kraj",ce("input",{style:inp,value:country,placeholder:"np. Niemcy, Włochy, Chiny",onChange:function(e){setCountry(e.target.value);}})),
      fldRow("E-mail",ce("input",{style:inp,value:buyerEmail,type:"email",placeholder:"klient@email.pl",onChange:function(e){setBuyerEmail(e.target.value);}}))
    ),

    // ── SEKCJA: Pozycje ──
    ce("div",{style:card},
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},isCorrection?"\uD83D\uDCCB Pozycje po korekcie":"\uD83D\uDCCB Pozycje"),

      // Stan PRZED korektą (tylko do odczytu) — dla porównania z edytowanymi pozycjami poniżej
      isCorrection&&ce("div",{style:{marginBottom:14,padding:"10px 12px",background:"var(--bg)",border:"1px dashed var(--bd2)",borderRadius:8}},
        ce("div",{style:{fontSize:10,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:6}},"Stan przed korektą"),
        beforeItems.map(function(b,i){
          return ce("div",{key:i,style:{display:"grid",gridTemplateColumns:"1fr 60px 70px 90px 90px",gap:6,fontSize:12,color:"var(--t2)",padding:"3px 0"}},
            ce("div",null,b.name),
            ce("div",{style:{textAlign:"right"}},String(b.quantity).replace(".",",")),
            ce("div",{style:{textAlign:"right"}},fmtVat(b.vat_rate)),
            ce("div",{style:{textAlign:"right"}},fm(b.line_net)),
            ce("div",{style:{textAlign:"right",fontWeight:600}},fm(b.line_gross)));
        }),
        ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 60px 70px 90px 90px",gap:6,fontSize:12,fontWeight:700,color:"var(--t1)",borderTop:"1px solid var(--bd3)",marginTop:4,paddingTop:4}},
          ce("div",null,"Razem przed korektą"),ce("div"),ce("div"),
          ce("div",{style:{textAlign:"right"}},fm(beforeNet)),
          ce("div",{style:{textAlign:"right"}},fm(beforeGross)))
      ),

      // Nagłówki kolumn
      ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 60px 70px 80px 80px 70px 90px 90px 28px",gap:6,marginBottom:4}},
        ["Nazwa towaru / usługi","Ilość","Jm","Cena netto","Cena brutto","VAT","Netto","Brutto",""].map(function(h,i){
          return ce("div",{key:i,style:{fontSize:10,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.06em",textAlign:i>=5?"right":"left"}},h);
        })
      ),

      items.map(function(it,i){
        return ce(ItemRow,{key:i,item:it,idx:i,onChange:updateItem,onRemove:removeItem,vatLocked:docType==="eko",cur:curCode,vatRates:isForeign?VAT_RATES_FOREIGN:VAT_RATES});
      }),

      ce("button",{onClick:addItem,
        style:Object.assign({},btnSecondary,{marginTop:10,fontSize:12})
      },"+ Dodaj pozycję"),

      // Rabat kwotowy \u2014 obni\u017ca ceny pozycji proporcjonalnie (patrz applyDiscount)
      ce("div",{style:{marginTop:14,paddingTop:12,borderTop:"1px dashed var(--bd2)",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}},
        ce("span",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.06em"}},"\uD83C\uDFF7\uFE0F Rabat kwotowy"),
        ce("input",{style:Object.assign({},inpSm,{width:110,textAlign:"right"}),value:discountInput,inputMode:"decimal",placeholder:"0,00",
          onChange:function(e){setDiscountInput(e.target.value);}}),
        ce("span",{style:{fontSize:12,color:"var(--t3)"}},(isFx?curCode:"zł")+" brutto"),
        ce("button",{onClick:applyDiscount,disabled:discountVal<=0||items.length===0,
          style:Object.assign({},btnSecondary,{fontSize:12,padding:"6px 14px"},(discountVal<=0||items.length===0)?{opacity:0.5,cursor:"not-allowed"}:{})},"Zastosuj"),
        discountVal>0&&discountVal<totalGross
          ?ce("span",{style:{fontSize:11,color:"var(--t3)"}},"po rabacie: "+fm(totalGross-discountVal))
          :null
      ),

      // Podsumowanie VAT per stawka
      ce("div",{style:{marginTop:16,borderTop:"1px solid var(--bd2)",paddingTop:12}},
        ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:4}},
          totalsPerRate.map(function(r){
            return ce("div",{key:r.vat_rate,style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,fontSize:12,color:"var(--t2)"}},
              ce("div",{style:{textAlign:"right"}},fmtVat(r.vat_rate)),
              ce("div",{style:{textAlign:"right"}},fm(r.net)),
              ce("div",{style:{textAlign:"right"}},fm(r.vat)),
              ce("div",{style:{textAlign:"right"}},fm(r.gross))
            );
          }),
          ce("div",{style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,fontSize:11,color:"var(--t3)",marginBottom:4,marginTop:2}},
            ce("div",{style:{textAlign:"right"}},"Stawka"),
            ce("div",{style:{textAlign:"right"}},"Netto"),
            ce("div",{style:{textAlign:"right"}},"VAT"),
            ce("div",{style:{textAlign:"right"}},"Brutto")
          ),
          ce("div",{style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,borderTop:"2px solid var(--t1)",paddingTop:6,fontWeight:700,fontSize:14,color:"var(--t1)"}},
            ce("div",{style:{textAlign:"right"}},isCorrection?"PO":"SUMA"),
            ce("div",{style:{textAlign:"right"}},fm(totalNet)),
            ce("div",{style:{textAlign:"right"}},fm(totalVat)),
            ce("div",{style:{textAlign:"right"}},fm(totalGross))
          ),
          isFx&&ce("div",{style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,fontSize:12,color:"var(--t2)",paddingTop:4}},
            ce("div",{style:{textAlign:"right"}},"w PLN"),
            ce("div",{style:{textAlign:"right"}},rateNum>0?fmtMoney(toPln(totalNet)):"\u2014"),
            ce("div",{style:{textAlign:"right"}},rateNum>0?fmtMoney(toPln(totalVat)):"\u2014"),
            ce("div",{style:{textAlign:"right",fontWeight:700}},rateNum>0?fmtMoney(toPln(totalGross)):"\u2014")
          ),
          isCorrection&&ce("div",{style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,fontSize:12,color:"var(--t3)",paddingTop:4}},
            ce("div",{style:{textAlign:"right"}},"PRZED"),
            ce("div",{style:{textAlign:"right"}},fm(beforeNet)),
            ce("div",{style:{textAlign:"right"}},fm(beforeVat)),
            ce("div",{style:{textAlign:"right"}},fm(beforeGross))
          ),
          isCorrection&&ce("div",{style:{display:"grid",gridTemplateColumns:"80px 110px 110px 120px",gap:10,borderTop:"2px solid var(--pink)",paddingTop:6,fontWeight:700,fontSize:14,color:hdrGross<0?"var(--red)":"var(--t1)"}},
            ce("div",{style:{textAlign:"right"}},"RÓŻNICA"),
            ce("div",{style:{textAlign:"right"}},fm(hdrNet)),
            ce("div",{style:{textAlign:"right"}},fm(hdrVat)),
            ce("div",{style:{textAlign:"right"}},fm(hdrGross))
          ),
          isCorrection&&hdrGross!==0&&ce("div",{style:{fontSize:11,color:"var(--t3)"}},
            hdrGross<0?"Korekta in minus \u2014 zwrot / obniżenie należności o "+fm(-hdrGross):"Korekta in plus \u2014 dopłata "+fm(hdrGross))
        )
      )
    ),

    // ── SEKCJA: Uwagi ──
    ce("div",{style:card},
      ce("span",{style:label},"Uwagi / dodatkowe informacje"),
      ce("textarea",{style:Object.assign({},inp,{minHeight:72,resize:"vertical"}),
        // Pole rosnie z liczba linii — dopiski na koncu Uwag nie chowaja sie pod krawedzia
        rows:Math.max(3,String(notes||"").split("\n").length+1),
        value:notes, onChange:function(e){setNotes(e.target.value);},
        placeholder:"Np. słowna kwota do zapłaty, numer umowy..."})
    ),

    // Przyciski zapisu
    ce("div",{style:{display:"flex",gap:10,justifyContent:"flex-end",marginTop:4}},
      ce("button",{onClick:p.onClose,style:btnSecondary,disabled:busy},"Anuluj"),
      ce("button",{onClick:function(){save();},style:btnPrimary,disabled:busy},
        busy?"\u23F3 Zapisuję...":(isNew?(isCorrection?"\u2705 Wystaw fakturę korygującą":direction==="zakup"?"\u2705 Zapisz fakturę kosztową":"\u2705 Wystaw fakturę"):"\uD83D\uDCBE Zapisz zmiany"))
    )
  );
}

// ── KARTA PODMIOTU (multi-podmiot) ──────────────────────────────────────────
function EntityCard(p){
  // p: entity, onSaved, onDeleted, startOpen
  var [form,setForm]=useState(p.entity||{});
  var [open,setOpen]=useState(!!p.startOpen);
  var [busy,setBusy]=useState(false);
  var [ok,setOk]=useState(false);
  var [err,setErr]=useState(null);
  function upd(k,v){setForm(function(f){return Object.assign({},f,{[k]:v});});}
  var isDefault=!!form.is_default;

  function save(){
    setBusy(true);setErr(null);setOk(false);
    var data={
      name:form.name||"",nip:form.nip||"",address:form.address||"",postal:form.postal||"",
      city:form.city||"",email:form.email||"",phone:form.phone||"",bank:form.bank||"",
      vat_status:form.vat_status||"czynny",
      numbering_format:form.numbering_format||"FV/{nr}/{MM}/{YYYY}",
      numbering_reset:form.numbering_reset||"monthly"
    };
    sbApi.saveEntity(form.id,data)
      .then(function(){
        // Podmiot domyslny: zsynchronizuj invoice_settings (legacy fallbacky PDF/KSeF).
        if(isDefault){
          return sbApi.saveInvoiceSettings({
            seller_name:data.name,seller_nip:data.nip,seller_address:data.address,
            seller_postal:data.postal,seller_city:data.city,seller_email:data.email,
            seller_phone:data.phone,seller_bank:data.bank,
            numbering_format:data.numbering_format,numbering_reset:data.numbering_reset
          });
        }
      })
      .then(function(){setOk(true);setTimeout(function(){setOk(false);},2000);p.onSaved&&p.onSaved();})
      .catch(function(e){setErr(e.message||"B\u0142\u0105d zapisu");})
      .finally(function(){setBusy(false);});
  }
  function del(){
    if(!confirm("Usun\u0105\u0107 podmiot \u201e"+(form.name||"")+"\u201d? Nie zadzia\u0142a, je\u015bli s\u0105 do niego przypisane faktury."))return;
    setBusy(true);setErr(null);
    sbApi.deleteEntity(form.id)
      .then(function(){p.onDeleted&&p.onDeleted();})
      .catch(function(e){setErr("Nie mo\u017cna usun\u0105\u0107 (prawdopodobnie s\u0105 przypisane faktury/liczniki).");setBusy(false);});
  }
  var row=function(lbl,el,note){return ce("div",{style:{marginBottom:14}},
    ce("span",{style:label},lbl),el,
    note&&ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:3}},note));};

  return ce("div",{style:Object.assign({},card,{border:isDefault?"1px solid var(--violet)":card.border})},
    ce("div",{style:{display:"flex",alignItems:"center",gap:10,cursor:"pointer"},onClick:function(){setOpen(!open);}},
      ce("span",{style:{fontSize:18}},"\uD83C\uDFE2"),
      ce("div",{style:{flex:1}},
        ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--t1)"}},form.name||"(bez nazwy)"),
        ce("div",{style:{fontSize:11,color:"var(--t3)"}},"NIP: "+(form.nip||"\u2014")+"  \u2022  "+(form.vat_status==="zwolniony"?"zwolniony z VAT":"VAT czynny"))),
      isDefault&&ce("span",{style:{fontSize:10,fontWeight:700,color:"var(--violet)",background:"var(--bg)",border:"1px solid var(--violet)",borderRadius:20,padding:"2px 8px"}},"DOMY\u015aLNY"),
      ce("span",{style:{fontSize:14,color:"var(--t3)"}},open?"\u25be":"\u25b8")
    ),

    open&&ce("div",{style:{marginTop:14,borderTop:"1px solid var(--bd3)",paddingTop:14}},
      err&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--red)",marginBottom:10}},"\u26A0\uFE0F "+err),
      ok&&ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--gr)",marginBottom:10}},"\u2713 Zapisano"),

      row("Nazwa firmy / imi\u0119 nazwisko",ce("input",{style:inp,value:form.name||"",onChange:function(e){upd("name",e.target.value);}})),
      row("NIP",ce("input",{style:inp,value:form.nip||"",placeholder:"0000000000",onChange:function(e){upd("nip",e.target.value);}})),
      row("Adres",ce("input",{style:inp,value:form.address||"",onChange:function(e){upd("address",e.target.value);}})),
      ce("div",{style:{display:"grid",gridTemplateColumns:"120px 1fr",gap:10,marginBottom:14}},
        ce("div",null,ce("span",{style:label},"Kod pocztowy"),ce("input",{style:inp,value:form.postal||"",placeholder:"00-000",onChange:function(e){upd("postal",e.target.value);}})),
        ce("div",null,ce("span",{style:label},"Miasto"),ce("input",{style:inp,value:form.city||"",onChange:function(e){upd("city",e.target.value);}}))),
      ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}},
        ce("div",null,ce("span",{style:label},"E-mail"),ce("input",{style:inp,type:"email",value:form.email||"",onChange:function(e){upd("email",e.target.value);}})),
        ce("div",null,ce("span",{style:label},"Telefon"),ce("input",{style:inp,value:form.phone||"",onChange:function(e){upd("phone",e.target.value);}}))),
      row("Numer konta (IBAN)",ce("input",{style:inp,value:form.bank||"",placeholder:"PL00 0000 0000 0000 0000 0000 0000",onChange:function(e){upd("bank",e.target.value);}})),
      row("Status VAT",
        ce("select",{style:inp,value:form.vat_status||"czynny",onChange:function(e){upd("vat_status",e.target.value);}},
          ce("option",{value:"czynny"},"Czynny podatnik VAT"),
          ce("option",{value:"zwolniony"},"Zwolniony z VAT")),
        "Zwolniony \u2192 nowe faktury tego podmiotu domy\u015blnie ze stawk\u0105 \u201ezw\u201d."),
      row("Szablon numeru",
        ce("input",{style:inp,value:form.numbering_format||"FV/{nr}/{MM}/{YYYY}",onChange:function(e){upd("numbering_format",e.target.value);}}),
        "Zmienne: {nr}, {MM}, {YYYY}. Osobny licznik dla ka\u017cdego podmiotu \u2014 u\u017cyj r\u00f3\u017cnych szablon\u00f3w, np. FV/PD/{nr}/{MM}/{YYYY}."),
      row("Reset licznika",
        ce("select",{style:inp,value:form.numbering_reset||"monthly",onChange:function(e){upd("numbering_reset",e.target.value);}},
          ce("option",{value:"monthly"},"Co miesi\u0105c"),
          ce("option",{value:"yearly"},"Co rok"),
          ce("option",{value:"never"},"Nigdy (ci\u0105g\u0142y)"))),

      ce("div",{style:{display:"flex",justifyContent:"space-between",gap:10,marginBottom:16}},
        (!isDefault)&&ce("button",{onClick:del,disabled:busy,style:btnDanger},"\uD83D\uDDD1 Usu\u0144 podmiot"),
        ce("div",{style:{flex:1}}),
        ce("button",{onClick:save,disabled:busy,style:btnPrimary},busy?"\u23F3 Zapisuj\u0119...":"\u2713 Zapisz podmiot")),

      // Integracja KSeF osobno dla tego podmiotu (osobny token/certyfikat).
      ce(KsefTokenPanel,{entityId:form.id})
    )
  );
}

// ── USTAWIENIA FAKTURY ──────────────────────────────────────────────────────
function InvoiceSettings(p){
  var [form,setForm]=useState(p.settings||{});
  var [busy,setBusy]=useState(false);
  var [ok,setOk]=useState(false);
  var [err,setErr]=useState(null);
  var [adding,setAdding]=useState(false);
  var entities=p.entities||[];
  function upd(k,v){setForm(function(f){return Object.assign({},f,{[k]:v});});}

  function saveDefaults(){
    setBusy(true); setErr(null); setOk(false);
    sbApi.saveInvoiceSettings({
      default_vat:form.default_vat,default_payment_days:form.default_payment_days,
      default_payment_method:form.default_payment_method,default_unit:form.default_unit,
      kasowa_default:form.kasowa_default
    })
      .then(function(){setOk(true);setTimeout(function(){setOk(false);},2000);p.onSaved&&p.onSaved(form);})
      .catch(function(e){setErr(e.message||"B\u0142\u0105d zapisu");})
      .finally(function(){setBusy(false);});
  }

  function addEntity(){
    setAdding(true); setErr(null);
    sbApi.createEntity({name:"Nowy podmiot",vat_status:"czynny",numbering_format:"FV/{nr}/{MM}/{YYYY}",numbering_reset:"monthly",ksef_env:"prod"})
      .then(function(){return p.onEntitiesChange&&p.onEntitiesChange();})
      .catch(function(e){setErr(e.message||"Nie uda\u0142o si\u0119 doda\u0107 podmiotu");})
      .finally(function(){setAdding(false);});
  }

  var row=function(lbl,el,note){return ce("div",{style:{marginBottom:14}},
    ce("span",{style:label},lbl),el,
    note&&ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:3}},note)
  );};

  return ce("div",{style:{maxWidth:640,margin:"0 auto",paddingBottom:40}},
    ce("div",{style:{display:"flex",alignItems:"center",gap:12,marginBottom:20}},
      ce("button",{onClick:p.onClose,style:Object.assign({},btnSecondary,{padding:"7px 12px"})},"\u2190 Wr\u00f3\u0107"),
      ce("h2",{style:{margin:0,fontSize:18,fontWeight:700,color:"var(--t1)"}},"Ustawienia fakturowania")),

    err&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:10,padding:"10px 14px",fontSize:13,color:"var(--red)",marginBottom:14}},"\u26A0\uFE0F "+err),
    ok&&ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:10,padding:"10px 14px",fontSize:13,color:"var(--gr)",marginBottom:14}},"\u2713 Zapisano"),

    // ── PODMIOTY ──────────────────────────────────────────────────────────────
    ce("div",{style:{display:"flex",alignItems:"center",gap:10,marginBottom:6}},
      ce("h3",{style:{margin:0,fontSize:15,fontWeight:700,color:"var(--t1)"}},"\uD83C\uDFE2 Podmioty (dzia\u0142alno\u015bci)"),
      ce("div",{style:{flex:1}}),
      ce("button",{onClick:addEntity,disabled:adding,style:Object.assign({},btnSecondary,{fontSize:12,padding:"6px 12px"})},adding?"\u23F3 Dodaj\u0119...":"+ Dodaj podmiot")),
    ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:12}},
      "Ka\u017cdy podmiot ma w\u0142asne dane sprzedawcy, osobn\u0105 numeracj\u0119 i osobny token KSeF. W panelu faktur prze\u0142\u0105czasz si\u0119 mi\u0119dzy nimi u g\u00f3ry."),
    entities.map(function(e){
      return ce(EntityCard,{key:e.id,entity:e,startOpen:entities.length===1,
        onSaved:function(){p.onEntitiesChange&&p.onEntitiesChange();},
        onDeleted:function(){p.onEntitiesChange&&p.onEntitiesChange();}});
    }),

    // ── DOMY\u015aLNE WARTO\u015aCI (wsp\u00f3lne dla tenanta) ──────────────────────────────
    ce("div",{style:Object.assign({},card,{marginTop:8})},
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:14,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},"\u2699\uFE0F Domy\u015blne warto\u015bci (wsp\u00f3lne)"),
      row("Domy\u015blna stawka VAT",
        ce("select",{style:inp,value:form.default_vat||23,onChange:function(e){upd("default_vat",+(e.target.value));}},
          VAT_RATES.map(function(r){return ce("option",{key:r,value:r},fmtVat(r));}))),
      row("Termin p\u0142atno\u015bci (dni)",
        ce("input",{style:inp,type:"number",min:0,value:form.default_payment_days||14,onChange:function(e){upd("default_payment_days",+(e.target.value));}})),
      row("Forma p\u0142atno\u015bci",
        ce("select",{style:inp,value:form.default_payment_method||"przelew",onChange:function(e){upd("default_payment_method",e.target.value);}},
          PAYMENT_METHODS.map(function(m){return ce("option",{key:m,value:m},m);}))),
      row("Domy\u015blna jednostka miary",
        ce("select",{style:inp,value:form.default_unit||"szt",onChange:function(e){upd("default_unit",e.target.value);}},
          UNITS.map(function(u){return ce("option",{key:u,value:u},u);}))),
      row("Metoda kasowa",
        ce("label",{style:{display:"flex",alignItems:"center",gap:8,fontSize:13,color:"var(--t2)",cursor:"pointer",userSelect:"none"}},
          ce("input",{type:"checkbox",checked:!!form.kasowa_default,
            onChange:function(e){upd("kasowa_default",e.target.checked);},
            style:{width:15,height:15,cursor:"pointer"}}),
          "Zaznaczaj domy\u015blnie na nowych fakturach"),
        "Dla ma\u0142ych podatnik\u00f3w rozliczaj\u0105cych VAT metod\u0105 kasow\u0105. Trafia do FA(3) jako Adnotacje/P_16 = 1 i na PDF jako napis \u201eMetoda Kasowa\u201d.")
    ),

    ce("div",{style:{display:"flex",justifyContent:"flex-end",gap:10}},
      ce("button",{onClick:p.onClose,style:btnSecondary},"Zamknij"),
      ce("button",{onClick:saveDefaults,disabled:busy,style:btnPrimary},busy?"\u23F3 Zapisuj\u0119...":"\u2713 Zapisz domy\u015blne")
    )
  );
}


// ── PANEL CERTYFIKATU KSEF (per podmiot) ──────────────────
function KsefTokenPanel(p){
  var entityId=(p&&p.entityId)||null;
  var [authMode,setAuthMode]=useState("cert"); // cert | token
  // -- cert state
  var [certText,setCertText]=useState("");
  var [keyText,setKeyText]=useState("");
  var [keyPass,setKeyPass]=useState("");
  var [env,setEnv]=useState("prod");
  // -- token state
  var [tokenText,setTokenText]=useState("");
  var [tokenEnv,setTokenEnv]=useState("prod");
  // -- shared
  var [status,setStatus]=useState(null);
  var [busy,setBusy]=useState(false);
  var [err,setErr]=useState(null);
  var [msg,setMsg]=useState(null);
  var [testBusy,setTestBusy]=useState(false);
  var [testMsg,setTestMsg]=useState(null);
  var [testErr,setTestErr]=useState(null);
  var certRef=React.useRef(null);
  var keyRef=React.useRef(null);

  useEffect(function(){
    ksefApi.getTokenStatus(entityId)
      .then(function(s){setStatus(s);setEnv(s.env||"prod");setTokenEnv(s.env||"prod");})
      .catch(function(){setStatus({hasCert:false,env:"prod"});});
  },[entityId]);

  function readFile(file,cb){
    var r=new FileReader();
    r.onload=function(e){cb(e.target.result);};
    r.readAsText(file);
  }

  function saveCert(){
    if(!certText.trim()){setErr("Wgraj plik .crt");return;}
    if(!keyText.trim()){setErr("Wgraj plik .key");return;}
    setBusy(true);setErr(null);setMsg(null);
    ksefApi.saveCert(certText.trim(),keyText.trim(),keyPass,env,entityId)
      .then(function(r){
        setMsg("\u2713 Certyfikat zapisany (\u015brodowisko: "+(r.env==="prod"?"PRODUKCJA":"TEST")+")");
        setCertText("");setKeyText("");setKeyPass("");
        setStatus({hasCert:true,env:r.env,updated_at:new Date().toISOString()});
      })
      .catch(function(e){setErr(e.message||"B\u0142\u0105d zapisu");})
      .finally(function(){setBusy(false);});
  }

  function saveToken(){
    var t=(tokenText||"").trim();
    if(!t){setErr("Wklej token KSeF");return;}
    if(t.length<20){setErr("Token wygl\u0105da za kr\u00f3tki");return;}
    setBusy(true);setErr(null);setMsg(null);
    ksefApi.saveToken(t,tokenEnv,entityId)
      .then(function(r){
        setMsg("\u2713 Token zapisany (\u015brodowisko: "+(r.env==="prod"?"PRODUKCJA":"TEST")+")");
        setTokenText("");
        setStatus({hasCert:true,env:r.env,updated_at:new Date().toISOString()});
      })
      .catch(function(e){setErr(e.message||"B\u0142\u0105d zapisu");})
      .finally(function(){setBusy(false);});
  }

  function del(){
    if(!confirm("Usun\u0105\u0107 certyfikat/token KSeF?"))return;
    setBusy(true);setErr(null);setMsg(null);
    ksefApi.deleteToken(entityId)
      .then(function(){setStatus({hasCert:false,env:"prod"});setMsg("\u2713 Usuni\u0119to");})
      .catch(function(e){setErr(e.message);})
      .finally(function(){setBusy(false);});
  }

  // Testuje po\u0142\u0105czenie z KSeF bez wysy\u0142ania faktury \u2014 u\u017cywa tego samego
  // /api/ksef/session co realna wysy\u0142ka, wi\u0119c wynik jest wiarygodny.
  function testConnection(){
    setTestBusy(true);setTestErr(null);setTestMsg(null);
    ksefApi.openSession(entityId)
      .then(function(){setTestMsg("\u2705 Po\u0142\u0105czenie dzia\u0142a \u2014 KSeF zaakceptowa\u0142 dane uwierzytelniaj\u0105ce.");})
      .catch(function(e){setTestErr(e.message||"B\u0142\u0105d testu po\u0142\u0105czenia");})
      .finally(function(){setTestBusy(false);});
  }

  function fmtTs(ts){
    if(!ts)return "";
    var d=new Date(ts);
    return d.toLocaleDateString("pl-PL")+" "+d.toLocaleTimeString("pl-PL",{hour:"2-digit",minute:"2-digit"});
  }

  return ce("div",{style:card},
    ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},
      "\uD83D\uDD10 Integracja KSeF"),
    err&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--red)",marginBottom:10}},"\u26A0\uFE0F "+err),
    msg&&ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--gr)",marginBottom:10}},msg),

    status===null
      ?ce("div",{style:{fontSize:12,color:"var(--t3)",padding:"8px 0"}},"\u23F3 \u0141adowanie...")
      :status.hasCert
        ?ce("div",null,
            ce("div",{style:{display:"flex",alignItems:"center",gap:10,marginBottom:10}},
              ce("span",{style:{fontSize:20}},"\u2705"),
              ce("div",{style:{flex:1}},
                ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)"}},
                  "KSeF aktywny \u2014 "+(status.env==="prod"?"\uD83D\uDE80 PRODUKCJA":"\uD83E\uDDEA TEST")),
                status.updated_at&&ce("div",{style:{fontSize:11,color:"var(--t3)"}},"Zapisany: "+fmtTs(status.updated_at))
              ),
              ce("button",{onClick:testConnection,disabled:testBusy,
                style:Object.assign({},btnSecondary,{fontSize:11,padding:"5px 10px",marginRight:6})},
                testBusy?"\u23F3 Testuj\u0119...":"\uD83D\uDD0C Testuj po\u0142\u0105czenie"),
              ce("button",{onClick:del,disabled:busy,
                style:Object.assign({},btnDanger,{fontSize:11,padding:"5px 10px"})},
                "Usu\u0144")
            ),
            testMsg&&ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--gr)",marginBottom:10}},testMsg),
            testErr&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:8,padding:"8px 12px",fontSize:12,color:"var(--red)",marginBottom:10}},"\u26A0\uFE0F "+testErr),
            ce("div",{style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:8,padding:"10px 14px",fontSize:12,color:"var(--t2)"}},
              "\uD83D\uDCA1 Dane KSeF s\u0105 zaszyfrowane AES-256-GCM po stronie serwera.")
          )
        :ce("div",null,
            // Taby: Certyfikat / Token
            ce("div",{style:{display:"flex",gap:0,marginBottom:14,borderBottom:"1px solid var(--bd2)"}},
              [{id:"cert",lbl:"\uD83D\uDCDC Certyfikat KSeF"},{id:"token",lbl:"\uD83D\uDD11 Token KSeF"}].map(function(t){
                var a=authMode===t.id;
                return ce("button",{key:t.id,onClick:function(){setAuthMode(t.id);setErr(null);},
                  style:{border:"none",background:"none",padding:"7px 14px",fontSize:12,
                    fontWeight:a?700:400,color:a?"var(--violet)":"var(--t3)",cursor:"pointer",
                    borderBottom:a?"2px solid var(--violet)":"2px solid transparent",marginBottom:-1}},t.lbl);
              })
            ),

            // Panel certyfikatu
            authMode==="cert"&&ce("div",null,
              ce("div",{style:{fontSize:12,color:"var(--t2)",marginBottom:12,lineHeight:1.6,background:"var(--bg)",borderRadius:8,padding:"10px 14px",border:"1px solid var(--bd2)"}},
                "Wgraj pliki z ",
                ce("a",{href:"https://ksef.podatki.gov.pl",target:"_blank",style:{color:"var(--violet)",fontWeight:600}},"ksef.podatki.gov.pl"),
                " \u2192 Certyfikaty i uprawnienia \u2192 Certyfikaty KSeF."
              ),
              ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}},
                ce("div",null,
                  ce("span",{style:label},"Plik certyfikatu (.crt)"),
                  ce("input",{ref:certRef,type:"file",style:{display:"none"},accept:".crt,.pem",
                    onChange:function(e){var f=e.target.files&&e.target.files[0];if(f)readFile(f,setCertText);e.target.value="";}}),
                  ce("button",{onClick:function(){certRef.current&&certRef.current.click();},
                    style:Object.assign({},btnSecondary,{fontSize:12,padding:"7px 12px",width:"100%"})},
                    certText?"\u2705 .crt wgrany":"\uD83D\uDCC2 Wybierz .crt")
                ),
                ce("div",null,
                  ce("span",{style:label},"Klucz prywatny (.key)"),
                  ce("input",{ref:keyRef,type:"file",style:{display:"none"},accept:".key,.pem",
                    onChange:function(e){var f=e.target.files&&e.target.files[0];if(f)readFile(f,setKeyText);e.target.value="";}}),
                  ce("button",{onClick:function(){keyRef.current&&keyRef.current.click();},
                    style:Object.assign({},btnSecondary,{fontSize:12,padding:"7px 12px",width:"100%"})},
                    keyText?"\u2705 .key wgrany":"\uD83D\uDCC2 Wybierz .key")
                )
              ),
              ce("div",{style:{marginBottom:12}},
                ce("span",{style:label},"Has\u0142o do klucza"),
                ce("input",{type:"password",style:inp,value:keyPass,
                  onChange:function(e){setKeyPass(e.target.value);},
                  placeholder:"Pozostaw puste je\u015bli klucz nie ma has\u0142a"})
              ),
              ce("div",{style:{display:"flex",gap:10,alignItems:"flex-end"}},
                ce("div",{style:{flex:1}},
                  ce("span",{style:label},"\u015arodowidko"),
                  ce("select",{style:inp,value:env,onChange:function(e){setEnv(e.target.value);}},
                    ce("option",{value:"prod"},"\uD83D\uDE80 PRODUKCJA"),
                    ce("option",{value:"test"},"\uD83E\uDDEA TEST")
                  )
                ),
                ce("button",{onClick:saveCert,disabled:busy||!certText||!keyText,
                  style:Object.assign({},btnPrimary,{opacity:(!certText||!keyText)?0.5:1})},
                  busy?"\u23F3 Zapisuj\u0119...":"\uD83D\uDD12 Zapisz certyfikat")
              )
            ),

            // Panel tokenu
            authMode==="token"&&ce("div",null,
              ce("div",{style:{fontSize:12,color:"var(--t2)",marginBottom:12,lineHeight:1.6,background:"var(--bg)",borderRadius:8,padding:"10px 14px",border:"1px solid var(--bd2)"}},
                "Wygeneruj token na ",
                ce("a",{href:"https://ksef.podatki.gov.pl",target:"_blank",style:{color:"var(--violet)",fontWeight:600}},"ksef.podatki.gov.pl"),
                " \u2192 Certyfikaty i uprawnienia \u2192 Tokeny \u2192 Generuj token.",
                ce("br",null),
                "Zaznacz uprawnienia: Wystawianie \u2022 Odbi\u00f3r \u2022 Odczyt."
              ),
              ce("div",{style:{marginBottom:12}},
                ce("span",{style:label},"Token KSeF"),
                ce("textarea",{
                  style:Object.assign({},inp,{minHeight:80,fontFamily:"monospace",fontSize:11,resize:"vertical"}),
                  value:tokenText,
                  onChange:function(e){setTokenText(e.target.value);},
                  placeholder:"Wklej token KSeF..."
                })
              ),
              ce("div",{style:{display:"flex",gap:10,alignItems:"flex-end"}},
                ce("div",{style:{flex:1}},
                  ce("span",{style:label},"\u015arodowidko"),
                  ce("select",{style:inp,value:tokenEnv,onChange:function(e){setTokenEnv(e.target.value);}},
                    ce("option",{value:"prod"},"\uD83D\uDE80 PRODUKCJA"),
                    ce("option",{value:"test"},"\uD83E\uDDEA TEST")
                  )
                ),
                ce("button",{onClick:saveToken,disabled:busy||!tokenText.trim(),
                  style:Object.assign({},btnPrimary,{opacity:!tokenText.trim()?0.5:1})},
                  busy?"\u23F3 Zapisuj\u0119...":"\uD83D\uDD12 Zapisz token")
              )
            )
          )
  );
}

// ── STATUS BADGE ────────────────────────────────────────────────────────────
function StatusBadge(p){
  var cfg={
    draft:    {label:"Szkic",     bg:"var(--bg2)",    color:"var(--t3)", desc:"Faktura utworzona, jeszcze nie wystawiona — brak numeru, nie poszła do klienta ani do KSeF."},
    issued:   {label:"Wystawiona",bg:"var(--pink-l)", color:"var(--pink)",   desc:"Faktura sprzedażowa z nadanym numerem — gotowa do wysłania klientowi i/lub do KSeF."},
    received: {label:"Otrzymana", bg:"var(--teal-l)", color:"var(--teal)",   desc:"Faktura zakupowa (kosztowa) — odebrana od kontrahenta / zsynchronizowana z KSeF."},
    sent:     {label:"Wysłana",   bg:"var(--violet-l)",color:"var(--violet)",desc:"Faktura wysłana do KSeF, oczekuje na potwierdzenie."},
    cancelled:{label:"Anulowana", bg:"var(--red-l)",  color:"var(--red)",    desc:"Faktura anulowana / cofnięta."},
  };
  var c=cfg[p.status]||cfg.draft;
  // Faktura opłacona (checkbox "Zapłacono"/payStatus) — pokazujemy to w samym statusie
  // niezależnie od stanu dokumentu (issued=sprzedażowa, received=zakupowa itd.).
  // Nasycony ciemny zielony na bialym tekscie, zeby wyraznie odroznic od jasnego
  // mintu "Otrzymana" (Paulina zglaszala ze bledly sie ze soba w liscie).
  // inv.status w bazie zostaje bez zmian — to wylacznie nadpisanie etykiety w tym miejscu.
  if(p.paid&&p.status!=="draft"&&p.status!=="cancelled"){
    c={label:"Zapłacona",bg:"var(--grd)",color:"#fff",desc:"Faktura opłacona."};
  }
  return ce("span",{title:c.desc,style:{
    fontSize:10,fontWeight:700,borderRadius:20,padding:"2px 8px",
    background:c.bg,color:c.color,whiteSpace:"nowrap",cursor:"help"
  }},c.label);
}

function KsefBadge(p){
  var cfg={
    none:      null,
    pending:   {label:"KSeF ⏳",bg:"var(--amber-l)", color:"var(--amber)"},
    sent:      {label:"KSeF →",  bg:"var(--violet-l)",color:"var(--violet)"},
    confirmed: {label:"KSeF ✓",  bg:"var(--teal-l)",  color:"var(--teal)"},
    offline:   {label:"KSeF ✗",  bg:"var(--red-l)",   color:"var(--red)"},
    error:     {label:"KSeF ERR",bg:"var(--red-l)",   color:"var(--red)"},
  };
  var c=cfg[p.status];
  if(!c)return null;
  return ce("span",{style:{
    fontSize:10,fontWeight:700,borderRadius:20,padding:"2px 8px",
    background:c.bg,color:c.color,marginLeft:4
  }},c.label);
}

// ── PODSUMOWANIE OKRESU (Przychody / Wydatki) ──────────────────────────────
// Zastępuje dawny "InvoiceMonthSummary". Kluczowa różnica: kafelki stałych
// okresów (dziś / 7 dni / miesiąc / rok) poniżej to czysta informacja —
// zawsze liczą to samo, niezależnie od filtra listy — dokładnie jak w
// Fakturowni. Wcześniej ten panel miał WŁASNY, niezależny wybór miesiąca
// (strzałki ‹ ›), który w ogóle nie wpływał na listę faktur pod spodem —
// stąd wrażenie, że "wybieram miesiąc, a lista pokazuje co innego" i że
// liczniki się nie zgadzają (kafelki liczyły całą historię, panel — tylko
// bieżący miesiąc). Teraz filtrowanie samej listy ma osobny, realnie
// działający wybór okresu (patrz periodPreset w InvoiceList), a liczniki
// zakładek Sprzedaż/Zakup liczą się z TEGO SAMEGO okresu co lista.
var TYPE_COLORS={vat:"var(--violet)",proforma:"var(--teal)",zaliczka:"var(--amber)",
  korekta:"var(--pink)",eko:"var(--grd)",zakup:"var(--red)",prowizja:"var(--amber)"};
var TYPE_ICONS={vat:"📄",proforma:"🧾",zaliczka:"💳",korekta:"↩️",eko:"🟢",prowizja:"🤝"};
function docTypeLabel(id){
  var found=DOC_TYPES.find(function(d){return d.id===id;});
  if(found) return found.label;
  if(id==="zakup") return "Zakupowa (stary model)";
  if(id===DOC_PROWIZJA) return "Zestawienie prowizji";
  return id||"Nieznany typ";
}
function typeColorOf(id){ return TYPE_COLORS[id]||"var(--t3)"; }

// Sumy dla stałych okresów (dziś / ost. 7 dni / bieżący miesiąc / bieżący rok).
// invoices tu wchodzące są już odfiltrowane wg kierunku (zakładka Sprzedaż/Zakup)
// przez wywołującego. Pomija draft/cancelled — tak samo jak wcześniej.
function periodStats(invoices){
  var today=todayISO();
  var weekAgo=addDays(today,-6);
  var monthKey=today.slice(0,7);
  var yearKey=today.slice(0,4);
  // Zestawienie prowizji to dokument nieksięgowy — nie wchodzi do kafelków sum
  var counted=invoices.filter(function(inv){return inv.status!=="draft"&&inv.status!=="cancelled"&&inv.doc_type!==DOC_PROWIZJA;});
  function bucket(pred){
    var f=counted.filter(pred);
    return {count:f.length,sum:f.reduce(function(a,inv){return a+(+inv.total_gross||0);},0)};
  }
  return {
    today: bucket(function(inv){return inv.issue_date===today;}),
    week:  bucket(function(inv){return (inv.issue_date||"")>=weekAgo;}),
    month: bucket(function(inv){return (inv.issue_date||"").slice(0,7)===monthKey;}),
    year:  bucket(function(inv){return (inv.issue_date||"").slice(0,4)===yearKey;})
  };
}
function StatTile(tileLabel,stat,accent){
  return ce("div",{style:Object.assign({},card,{flex:1,minWidth:120,marginBottom:0,textAlign:"center"})},
    ce("div",{style:{fontSize:20,fontWeight:800,color:accent?"var(--violet)":"var(--t1)"}},fmtMoney(stat.sum)),
    ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2}},tileLabel),
    ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:1}},stat.count+" dok.")
  );
}

// ── LISTA FAKTUR ────────────────────────────────────────────────────────────
// Przebudowa na wzór Fakturowni: prawdziwe zakładki Przychody (sprzedaż) /
// Wydatki (zakup) zamiast klikalnych kafelków-filtrów, oraz jeden, realnie
// działający filtr okresu, który steruje jednocześnie licznikami zakładek
// i wierszami tabeli poniżej (zamiast dwóch niezależnych, rozjeżdżających
// się źródeł jak wcześniej).
function InvoiceList(p){
  var [tab,setTab]=useState("sprzedaz"); // sprzedaz | zakup
  var [search,setSearch]=useState("");
  // Wielokrotny wybór typu dokumentu (jak w Fakturowni: checkboxy zamiast jednego selecta) —
  // domyślnie wszystkie zaznaczone (czyli brak filtrowania). Świadome odznaczenie wszystkiego
  // pokazuje pustą listę — to zgodne z semantyką checkboxów, nie "zapomniany" filtr.
  var [filterDocTypes,setFilterDocTypes]=useState(function(){return FILTER_DOC_TYPES.map(function(d){return d.id;});});
  var [typeFilterOpen,setTypeFilterOpen]=useState(false);
  // Filtr statusu płatności: all | unpaid (wszystko poza zapłaconymi) | etykieta z payStatus()
  var [statusFilter,setStatusFilter]=useState("all");
  var [periodPreset,setPeriodPreset]=useState("month"); // month | prevMonth | year | all | custom
  var [customFrom,setCustomFrom]=useState("");
  var [customTo,setCustomTo]=useState("");
  var [assignOpen,setAssignOpen]=useState(false);
  var [assignBusyId,setAssignBusyId]=useState(null);
  var [syncOpen,setSyncOpen]=useState(false);
  var [syncing,setSyncing]=useState(false);
  var [syncMsg,setSyncMsg]=useState(null);
  var [syncErr,setSyncErr]=useState(null);
  var [dateFrom,setDateFrom]=useState(function(){
    var d=new Date(); d.setDate(d.getDate()-30); return d.toISOString().slice(0,10);
  });
  var [dateTo,setDateTo]=useState(function(){ return new Date().toISOString().slice(0,10); });
  var [sess,setSess]=useState(null);
  // Automatyczne godzinowe pobieranie z KSeF (migracja 0084): lokalny override przełącznika per podmiot.
  var [autoSyncOv,setAutoSyncOv]=useState({});
  // Menu statusu płatności ("Zapłacono" na liście) — pozycjonowane na sztywno (position:fixed)
  // wg współrzędnych przycisku, żeby nie było przycinane przez overflow:hidden kontenera tabeli.
  var [payMenu,setPayMenu]=useState(null); // {invId, top, left} | null
  // Modal wpisania kwoty przy wyborze "Częściowo opł." z menu statusu płatności.
  var [partialModalInv,setPartialModalInv]=useState(null); // faktura | null
  var [partialAmountInput,setPartialAmountInput]=useState("");

  // Multi-podmiot: aktywny podmiot steruje filtrem listy oraz sesja KSeF przy synchronizacji.
  var entitiesList=p.entities||[];
  var activeEntityId=p.activeEntityId||"all";
  var defaultEntity=entitiesList.filter(function(e){return e.is_default;})[0]||entitiesList[0]||null;
  // Sesja synchronizacji: przy "wszystkie" uzyj podmiotu domyslnego.
  var sessionEntityId=(activeEntityId!=="all")?activeEntityId:(defaultEntity&&defaultEntity.id);
  var entityById=function(id){ return entitiesList.filter(function(e){return e.id===id;})[0]||null; };

  function getSession(){
    // Sesja jest zwiazana z konkretnym podmiotem — przy zmianie podmiotu otwieramy nowa.
    if(sess&&sess._entityId===sessionEntityId&&new Date(sess.expiresAt)>new Date()) return Promise.resolve(sess);
    return ksefApi.openSession(sessionEntityId).then(function(s){ s._entityId=sessionEntityId; setSess(s); return s; });
  }

  function toggleAutoSync(ent,on){
    setAutoSyncOv(function(o){var n=Object.assign({},o);n[ent.id]=on;return n;});
    sbApi.saveEntity(ent.id,{ksef_auto_sync:on}).catch(function(e){
      setAutoSyncOv(function(o){var n=Object.assign({},o);n[ent.id]=!on;return n;});
      setSyncErr("Nie udało się zmienić automatycznego pobierania: "+(e.message||e));
    });
  }

  function syncKsef(){
    setSyncing(true); setSyncErr(null); setSyncMsg(null);
    getSession()
      .then(function(s){
        return ksefApi.receiveInvoices(s.accessToken,s.baseUrl,"all",dateFrom,dateTo,sessionEntityId);
      })
      .then(function(r){
        var inCount=(r.incoming&&r.incoming.saved)||0;
        var outCount=(r.outgoing&&r.outgoing.saved)||0;
        var inErrs=(r.incoming&&r.incoming.errors)||[];
        var outErrs=(r.outgoing&&r.outgoing.errors)||[];
        var allErrs=inErrs.concat(outErrs);
        var skipCount=((r.incoming&&r.incoming.skipped)||0)+((r.outgoing&&r.outgoing.skipped)||0);
        var remaining=r.remaining||0;
        var repaired=r.repaired||0;
        setSyncMsg("✓ Pobrano z KSeF: "+((r.incoming&&r.incoming.fetched)||0)+" zakupowych, "+((r.outgoing&&r.outgoing.fetched)||0)+" sprzedażowych. Nowych/zaktualizowanych: "+(inCount+outCount)+"."
          +(repaired>0?" Uzupełniono pozycje: "+repaired+".":"")
          +(skipCount>0?" Pominięto (już kompletne): "+skipCount+".":"")
          +(remaining>0?" ⏳ Pozostało "+remaining+" — kliknij \"Pobierz z KSeF\" jeszcze raz, aby dokończyć.":""));
        if(allErrs.length>0){
          setSyncErr("⚠️ "+allErrs.length+" faktur pominięto z błędem. Przykład: "
            +(allErrs[0].ksefNum||"?")+" — "+(allErrs[0].err||"nieznany błąd")
            +(allErrs.length>1?" (i "+(allErrs.length-1)+" więcej, zobacz logi Edge Function w Supabase)":""));
        } else {
          // Kontrola spojnosci: ile faktur z KSeF nie trafilo do zadnego koszyka.
          var fetchedTotal=((r.incoming&&r.incoming.fetched)||0)+((r.outgoing&&r.outgoing.fetched)||0);
          var accounted=inCount+outCount+repaired+skipCount+remaining;
          if(fetchedTotal-accounted>5){
            setSyncErr("⚠️ "+(fetchedTotal-accounted)+" faktur z KSeF nie zostało rozliczonych (brak numeru KSeF w metadanych?). Sprawdź logi Edge Function.");
          }
        }
        p.onSynced&&p.onSynced();
      })
      .catch(function(e){setSyncErr(e.message||"Błąd synchronizacji");})
      .finally(function(){setSyncing(false);});
  }

  // ── Zakres dat wynikający z wybranego okresu ──────────────────────────────
  // Jedyne miejsce decydujące, co pokazuje lista. periodPreset="all" wyłącza
  // filtr (periodRange=null) — potrzebne np. do wyszukania starej faktury.
  var today=todayISO();
  var periodRange=(function(){
    if(periodPreset==="all") return null;
    if(periodPreset==="custom") return (customFrom||customTo)?{from:customFrom||"0000-01-01",to:customTo||"9999-12-31"}:null;
    if(periodPreset==="year") return {from:today.slice(0,4)+"-01-01",to:today.slice(0,4)+"-12-31"};
    if(periodPreset==="quarter"||periodPreset==="prevQuarter"){
      var qNow=new Date();
      var qIndex=Math.floor(qNow.getMonth()/3);
      var qYear=qNow.getFullYear();
      if(periodPreset==="prevQuarter"){ qIndex--; if(qIndex<0){qIndex=3;qYear--;} }
      var qStartMonth=qIndex*3;
      var qStartDate=new Date(qYear,qStartMonth,1);
      var qEndDate=new Date(qYear,qStartMonth+3,0);
      return {from:qStartDate.toISOString().slice(0,10), to:qEndDate.toISOString().slice(0,10)};
    }
    var base=new Date();
    if(periodPreset==="prevMonth") base.setMonth(base.getMonth()-1);
    var y=base.getFullYear(), m=base.getMonth();
    var last=new Date(y,m+1,0).getDate();
    var mm=String(m+1).padStart(2,"0");
    return {from:y+"-"+mm+"-01", to:y+"-"+mm+"-"+String(last).padStart(2,"0")};
  })();
  var periodLabel={month:"bieżący miesiąc",prevMonth:"poprzedni miesiąc",quarter:"bieżący kwartał",
    prevQuarter:"poprzedni kwartał",year:"bieżący rok",all:"cały okres",custom:"zakres niestandardowy"}[periodPreset];

  // Faktury filtrowane wg aktywnego podmiotu ("all" = wszystkie podmioty razem).
  var entityInvoices=(activeEntityId==="all")
    ? (p.invoices||[])
    : (p.invoices||[]).filter(function(inv){ return inv.entity_id===activeEntityId; });

  // Faktury bieżącej zakładki (kierunek) — do kafelków stałych okresów, niezależnie od periodRange
  var tabInvoices=entityInvoices.filter(function(inv){
    var dir=invDirection(inv);
    return tab==="zakup"?dir==="zakup":dir!=="zakup";
  });
  var stats=periodStats(tabInvoices);

  // Liczniki zakładek Sprzedaż/Zakup liczone z TEGO SAMEGO okresu co filtr listy —
  // wcześniej liczyły zawsze całą historię, niezależnie od tego, co pokazywał
  // panel podsumowania nad nimi, stąd rozjazd (np. "21" zamiast "17 w tym miesiącu").
  var periodFilteredAll=entityInvoices.filter(function(inv){
    return !periodRange || ((inv.issue_date||"")>=periodRange.from && (inv.issue_date||"")<=periodRange.to);
  });
  var tabCounts=periodFilteredAll.reduce(function(acc,inv){
    if(invDirection(inv)==="zakup") acc.zakup++; else acc.sprzedaz++;
    return acc;
  },{zakup:0,sprzedaz:0});

  var payStatus=function(inv){
    if(inv.payment_method==="gotówka"&&inv.status==="issued") return {label:"Zapłacona",color:"var(--grd)"};
    if(inv.payment_status==="paid")   return {label:"Zapłacona",color:"var(--grd)"};
    if(inv.payment_status==="partial")return {label:"Częściowa",color:"var(--amber)"};
    // Odrzucona (klient odmówił zapłaty) — ma pierwszeństwo przed sprawdzeniem terminu,
    // bo termin płatności przestaje mieć znaczenie, gdy faktura została odrzucona.
    if(inv.payment_status==="rejected")return {label:"Odrzucona",color:"var(--red)"};
    // Faktury zakupowe (wydatki) dostają status "received" zamiast "issued" —
    // bez tego warunku termin płatności wydatków nigdy nie podświetlał się na
    // czerwono, mimo że wizualnie jest do tego przygotowany (kolumna, wiersz, badge).
    if((inv.status==="issued"||inv.status==="received")&&inv.due_date&&inv.due_date<todayISO()) return {label:"Przeterminowana",color:"var(--red)"};
    if(inv.payment_status==="sent")   return {label:"Wysłana",color:"var(--violet)"};
    return {label:"Wystawiona",color:"var(--t3)"};
  };
  var list=tabInvoices.filter(function(inv){
    if(periodRange && !((inv.issue_date||"")>=periodRange.from && (inv.issue_date||"")<=periodRange.to)) return false;
    if(filterDocTypes.indexOf(inv.doc_type||"vat")<0) return false;
    if(statusFilter!=="all"){
      var psl=payStatus(inv).label;
      if(statusFilter==="unpaid"){
        // "Nieopłacone" = wszystko, co nie jest zapłacone (łącznie z częściowo opłaconymi,
        // przeterminowanymi i odrzuconymi); szkice i anulowane nie są należnością.
        if(inv.status==="draft"||inv.status==="cancelled"||psl==="Zapłacona") return false;
      } else if(psl!==statusFilter) return false;
    }
    if(search){
      var q=search.toLowerCase();
      var snap=inv.seller_snapshot||{};
      var qDigits=q.replace(/\D/g,"");
      var nipHit=function(v){ return qDigits&&String(v||"").replace(/\D/g,"").includes(qDigits); };
      return (inv.number&&inv.number.toLowerCase().includes(q))
          || (inv.buyer_name&&inv.buyer_name.toLowerCase().includes(q))
          || (snap.name&&String(snap.name).toLowerCase().includes(q))
          || (inv.seller_name&&String(inv.seller_name).toLowerCase().includes(q))
          || nipHit(inv.buyer_nip) || nipHit(snap.nip) || nipHit(inv.seller_nip);
    }
    return true;
  });

  // Suma aktualnie wyświetlanej listy (po zastosowaniu okresu, typów i wyszukiwarki) —
  // pokazywana jako podsumowanie pod tabelą, żeby od razu było widać łączną kwotę
  // wybranej selekcji, bez ręcznego liczenia.
  var listTotals=list.reduce(function(a,inv){
    if(inv.doc_type===DOC_PROWIZJA)return a;
    a.net+=(+inv.total_net||0); a.gross+=(+inv.total_gross||0); return a;
  },{net:0,gross:0});
  var allTypesSelected=filterDocTypes.length===FILTER_DOC_TYPES.length;
  function toggleDocType(id){
    setFilterDocTypes(function(prev){
      return prev.indexOf(id)>=0 ? prev.filter(function(x){return x!==id;}) : prev.concat([id]);
    });
  }
  function toggleAllDocTypes(){
    setFilterDocTypes(allTypesSelected?[]:FILTER_DOC_TYPES.map(function(d){return d.id;}));
  }

  // Rozbicie aktualnie wyświetlanej listy wg typu dokumentu — widać od razu,
  // ile w danym zestawie jest np. EKO, bez zgadywania czy jest wliczone.
  var typeBreakdown=(function(){
    var m={};
    list.forEach(function(inv){
      var k=inv.doc_type||"vat";
      m[k]=(m[k]||0)+1;
    });
    return Object.keys(m).map(function(k){return {key:k,count:m[k]};})
      .sort(function(a,b){return b.count-a.count;});
  })();

  // Podsumowanie ŁĄCZNE per podmiot (tylko w widoku "Wszystkie") — przychody vs koszty
  // dla wybranego okresu listy, z podziałem na podmioty i sumą zbiorczą.
  var combinedSummary=(function(){
    if(activeEntityId!=="all"||entitiesList.length<2) return null;
    var by={};
    periodFilteredAll.forEach(function(inv){
      var eid=inv.entity_id||"—";
      if(!by[eid]) by[eid]={rev:0,cost:0};
      if(invDirection(inv)==="zakup") by[eid].cost+=(+inv.total_gross||0);
      else by[eid].rev+=(+inv.total_gross||0);
    });
    var rows=entitiesList.map(function(e){
      var s=by[e.id]||{rev:0,cost:0};
      return {name:e.name||"(bez nazwy)",rev:s.rev,cost:s.cost};
    });
    var tot=rows.reduce(function(a,r){a.rev+=r.rev;a.cost+=r.cost;return a;},{rev:0,cost:0});
    return {rows:rows,tot:tot};
  })();



  // Stosuje status wybrany z menu "Zapłacono". Dla "Częściowo opł." trzeba najpierw
  // zapytać o wpłaconą kwotę — otwiera modal zamiast zapisywać od razu. Reszta opcji
  // aplikuje się od razu po kliknięciu.
  function applyPayStatus(inv,optionId){
    setPayMenu(null);
    if(optionId==="partial"){
      setPartialModalInv(inv);
      setPartialAmountInput(inv.paid_amount?String(inv.paid_amount).replace(".",","):"");
      return;
    }
    // "issued" (Wystawiona) mapuje się na payment_status "unpaid" — to ta sama, już
    // istniejąca wartość domyślna, więc nie wprowadzamy dla niej osobnej kolumny w bazie.
    var statusMap={issued:"unpaid",paid:"paid",rejected:"rejected",sent:"sent"};
    var newStatus=statusMap[optionId]||"unpaid";
    var newAmount=newStatus==="paid"?(+(inv.total_gross)||0):0;
    p.onChangePayStatus&&p.onChangePayStatus(inv,newStatus,newAmount);
  }
  // Zatwierdzenie kwoty w modalu częściowej wpłaty.
  function confirmPartialPayment(){
    if(!partialModalInv)return;
    var amt=Math.max(0,+(String(partialAmountInput).replace(",",".")||0));
    p.onChangePayStatus&&p.onChangePayStatus(partialModalInv,"partial",amt);
    setPartialModalInv(null);
    setPartialAmountInput("");
  }

  // Wszystkie faktury zakupowe bez deal_id — niezaleznie od filtra okresu,
  // bo przypisanie robi sie zwykle po fakcie, nie w miesiacu wystawienia.
  var allPurchases=(p.invoices||[]).filter(function(x){
    return invDirection(x)==="zakup"&&x.status!=="cancelled"&&x.doc_type!==DOC_PROWIZJA;
  });
  var unassignedPurchases=allPurchases.filter(function(x){return !x.deal_id;});
  var plFaktur=function(n){
    if(n===1)return "faktura";
    var t=n%10, s=n%100;
    return (t>=2&&t<=4&&!(s>=12&&s<=14))?"faktury":"faktur";
  };
  // Zlecenia do wyboru — najswiezsze na gorze, z nazwa klienta i etapem.
  var assignDealOptions=(p.deals||[]).map(function(dl){
    var cli=(p.clients||[]).find(function(x){return String(x.id)===String(dl.client_id);});
    return {
      id:dl.id,
      label:(cli&&cli.name?cli.name:"(bez klienta)")+(dl.stage?" \u00B7 "+dl.stage:""),
      created:dl.created_at||""
    };
  }).sort(function(a,b){return String(b.created).localeCompare(String(a.created));});

  function assignDeal(inv,newDealId){
    setAssignBusyId(inv.id);
    Promise.resolve(p.onAssignDeal&&p.onAssignDeal(inv,newDealId||null))
      .then(function(){setAssignBusyId(null);})
      .catch(function(e){setAssignBusyId(null);alert("B\u0142\u0105d przypisania: "+(e&&e.message||e));});
  }

  var tabBtn=function(active){return {
    flex:1,cursor:"pointer",padding:"14px 18px",borderRadius:14,border:"none",textAlign:"left",
    background:active?"var(--bd3)":"var(--bg2)",
    outline:active?"2px solid var(--violet)":"1px solid var(--bd2)",
    outlineOffset:-1, transition:"all .15s", fontFamily:"inherit"
  };};
  var presetBtn=function(active){return {
    border:"1px solid var(--bd2)",borderRadius:8,padding:"6px 12px",fontSize:12,fontWeight:600,
    cursor:"pointer",background:active?"var(--violet)":"var(--bg)",color:active?"#fff":"var(--t2)"
  };};
  var entChip=function(active){return {
    border:active?"1px solid var(--violet)":"1px solid var(--bd2)",borderRadius:20,padding:"6px 14px",
    fontSize:13,fontWeight:700,cursor:"pointer",
    background:active?"var(--violet)":"var(--bg)",color:active?"#fff":"var(--t2)",fontFamily:"inherit"
  };};

  return ce("div",null,

    // ── Przełącznik podmiotu (multi-podmiot) ─────────────────────────────────
    entitiesList.length>1&&ce("div",{style:{display:"flex",gap:8,marginBottom:14,flexWrap:"wrap",alignItems:"center"}},
      ce("span",{style:{fontSize:11,color:"var(--t3)",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em",marginRight:2}},"Podmiot:"),
      entitiesList.map(function(e){
        return ce("button",{key:e.id,onClick:function(){p.onEntityChange&&p.onEntityChange(e.id);},
          style:entChip(activeEntityId===e.id)}, e.name||"(bez nazwy)");
      }),
      ce("button",{onClick:function(){p.onEntityChange&&p.onEntityChange("all");},
        style:entChip(activeEntityId==="all")},"Wszystkie \u2211")
    ),

    // ── Przypisywanie faktur kosztowych do zleceń ────────────────────────────
    // Faktury z KSeF wpadaja bez zadnego zwiazku z realizacja. Bez tego kroku
    // marza na zleceniu jest nie do policzenia, a otwieranie kazdej faktury
    // w edytorze osobno jest robota, ktorej nikt nie wykona przy kilkudziesieciu
    // dokumentach miesiecznie. Stad zbiorczy ekran: jedna lista, jeden select.
    tab==="zakup"&&unassignedPurchases.length>0&&ce("div",{
      style:{display:"flex",alignItems:"center",gap:12,background:"var(--violet-l)",
        border:"1px solid var(--violet)",borderRadius:12,padding:"11px 14px",marginBottom:12}},
      ce("div",{style:{flex:1,fontSize:12,color:"var(--violet)",lineHeight:1.5}},
        ce("b",null,unassignedPurchases.length+" "+plFaktur(unassignedPurchases.length)+" kosztowych bez zlecenia"),
        " \u2014 dop\u00f3ki nie s\u0105 przypisane, nie licz\u0105 si\u0119 do mar\u017cy \u017cadnej realizacji."),
      ce("button",{onClick:function(){setAssignOpen(true);},
        style:{padding:"9px 16px",borderRadius:9,border:"none",background:"var(--violet)",
          color:"#fff",fontSize:12,fontWeight:700,cursor:"pointer",flexShrink:0,fontFamily:"inherit"}},
        "\uD83D\uDD17 Przypisz do zlece\u0144")
    ),

    // ── Zakładki Przychody (Sprzedaż) / Wydatki (Zakup) ──────────────────────
    ce("div",{style:{display:"flex",gap:10,marginBottom:6}},
      ce("button",{onClick:function(){setTab("sprzedaz");},style:tabBtn(tab==="sprzedaz")},
        ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em"}},"💰 Przychody (sprzedaż)"),
        ce("div",{style:{fontSize:24,fontWeight:800,color:"var(--t2)",marginTop:4}},tabCounts.sprzedaz)
      ),
      ce("button",{onClick:function(){setTab("zakup");},style:tabBtn(tab==="zakup")},
        ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em"}},"📥 Wydatki (zakup)"),
        ce("div",{style:{fontSize:24,fontWeight:800,color:"var(--t2)",marginTop:4}},tabCounts.zakup)
      )
    ),
    ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:14}},
      "Liczby w zakładkach dotyczą okresu: "+periodLabel+"."),

    // ── Kafelki stałych okresów (jak w Fakturowni: dziś / 7 dni / miesiąc / rok) ──
    // Wyłącznie informacyjne — nie filtrują listy poniżej, więc zawsze pokazują
    // to samo niezależnie od wybranego filtra okresu listy.
    ce("div",{style:{display:"flex",gap:10,marginBottom:14,flexWrap:"wrap"}},
      StatTile("Dziś",stats.today),
      StatTile("Ostatnie 7 dni",stats.week),
      StatTile("Bieżący miesiąc",stats.month,true),
      StatTile("Bieżący rok",stats.year)
    ),

    // ── Podsumowanie ŁĄCZNE z wielu podmiotów (widok "Wszystkie") ─────────────
    combinedSummary&&ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"12px 14px",marginBottom:14}},
      ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:8}},
        "Podsumowanie łączne (brutto) — "+periodLabel),
      ce("div",{style:{display:"grid",gridTemplateColumns:"minmax(160px,1fr) 130px 130px 130px",gap:6,fontSize:11,fontWeight:700,color:"var(--t3)",paddingBottom:6,borderBottom:"1px solid var(--bd2)"}},
        ce("div",null,"Podmiot"),
        ce("div",{style:{textAlign:"right"}},"Przychody"),
        ce("div",{style:{textAlign:"right"}},"Koszty"),
        ce("div",{style:{textAlign:"right"}},"Saldo")),
      combinedSummary.rows.map(function(r,i){
        return ce("div",{key:i,style:{display:"grid",gridTemplateColumns:"minmax(160px,1fr) 130px 130px 130px",gap:6,fontSize:13,padding:"6px 0",borderBottom:"1px solid var(--bd3)"}},
          ce("div",{style:{color:"var(--t1)",fontWeight:600}},r.name),
          ce("div",{style:{textAlign:"right",color:"var(--gr)"}},fmtMoney(r.rev)),
          ce("div",{style:{textAlign:"right",color:"var(--t2)"}},fmtMoney(r.cost)),
          ce("div",{style:{textAlign:"right",fontWeight:700,color:(r.rev-r.cost)>=0?"var(--gr)":"var(--red)"}},fmtMoney(r.rev-r.cost)));
      }),
      ce("div",{style:{display:"grid",gridTemplateColumns:"minmax(160px,1fr) 130px 130px 130px",gap:6,fontSize:13,paddingTop:8,fontWeight:800,color:"var(--t1)"}},
        ce("div",null,"Razem"),
        ce("div",{style:{textAlign:"right",color:"var(--gr)"}},fmtMoney(combinedSummary.tot.rev)),
        ce("div",{style:{textAlign:"right"}},fmtMoney(combinedSummary.tot.cost)),
        ce("div",{style:{textAlign:"right",color:(combinedSummary.tot.rev-combinedSummary.tot.cost)>=0?"var(--gr)":"var(--red)"}},fmtMoney(combinedSummary.tot.rev-combinedSummary.tot.cost)))
    ),

    // ── Filtr okresu dla listy poniżej (realnie filtruje wiersze tabeli) ──────
    ce("div",{style:{display:"flex",gap:8,marginBottom:12,flexWrap:"wrap",alignItems:"center"}},
      ce("span",{style:{fontSize:11,color:"var(--t3)",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em"}},"Okres listy:"),
      ce("button",{onClick:function(){setPeriodPreset("month");},style:presetBtn(periodPreset==="month")},"Ten miesiąc"),
      ce("button",{onClick:function(){setPeriodPreset("prevMonth");},style:presetBtn(periodPreset==="prevMonth")},"Poprzedni miesiąc"),
      ce("button",{onClick:function(){setPeriodPreset("quarter");},style:presetBtn(periodPreset==="quarter")},"Ten kwartał"),
      ce("button",{onClick:function(){setPeriodPreset("prevQuarter");},style:presetBtn(periodPreset==="prevQuarter")},"Poprzedni kwartał"),
      ce("button",{onClick:function(){setPeriodPreset("year");},style:presetBtn(periodPreset==="year")},"Ten rok"),
      ce("button",{onClick:function(){setPeriodPreset("all");},style:presetBtn(periodPreset==="all")},"Wszystko"),
      ce("input",{type:"date",style:Object.assign({},inpSm,{maxWidth:130}),value:customFrom,
        onChange:function(e){setCustomFrom(e.target.value);setPeriodPreset("custom");}}),
      ce("span",{style:{fontSize:12,color:"var(--t3)"}},"–"),
      ce("input",{type:"date",style:Object.assign({},inpSm,{maxWidth:130}),value:customTo,
        onChange:function(e){setCustomTo(e.target.value);setPeriodPreset("custom");}})
    ),

    // Toolbar
    ce("div",{style:{display:"flex",gap:10,marginBottom:syncOpen?10:16,flexWrap:"wrap",alignItems:"center"}},
      ce("input",{style:Object.assign({},inp,{maxWidth:260,flex:1}),
        value:search,onChange:function(e){setSearch(e.target.value);},
        placeholder:"🔍 Szukaj po numerze, nabywcy, NIP..."}),
      ce("select",{value:statusFilter,onChange:function(e){setStatusFilter(e.target.value);},
        title:"Filtruj wg statusu płatności",
        style:Object.assign({},btnSecondary,{fontFamily:"inherit"},statusFilter!=="all"?{borderColor:"var(--violet)",color:"var(--violet)"}:{})},
        STATUS_FILTER_OPTIONS.map(function(o){return ce("option",{key:o.id,value:o.id},"💳 Status: "+o.label);})),
      ce("button",{onClick:function(){setTypeFilterOpen(!typeFilterOpen);},
        style:Object.assign({},btnSecondary,typeFilterOpen?{borderColor:"var(--violet)",color:"var(--violet)"}:{})},
        "🏷️ Typ dokumentu ("+filterDocTypes.length+"/"+FILTER_DOC_TYPES.length+")"),
      ce("button",{onClick:function(){p.onNew&&p.onNew(tab);},style:btnPrimary},
        tab==="zakup"?"+ Nowy wydatek":"+ Nowa faktura"),
      ce("button",{onClick:p.onSettings,style:btnSecondary},"⚙️ Ustawienia"),
      ce("button",{onClick:function(){setSyncOpen(!syncOpen);},
        style:Object.assign({},btnSecondary,syncOpen?{borderColor:"var(--violet)",color:"var(--violet)"}:{})},
        "🔄 Synchronizuj z KSeF")
    ),

    // Panel wyboru typów dokumentu (rozwijany) — checkboxy zamiast jednego selecta,
    // żeby np. podsumować tylko wybrane 3 typy naraz (jak w Fakturowni).
    typeFilterOpen&&ce("div",{style:{marginBottom:16,background:"var(--bg2)",border:"1px solid var(--bd2)",
      borderRadius:10,padding:"10px 12px",maxWidth:320}},
      ce("label",{style:{display:"flex",alignItems:"center",gap:8,padding:"6px 4px",cursor:"pointer",
        borderBottom:"1px solid var(--bd3)",marginBottom:4,fontWeight:700,fontSize:13,color:"var(--t1)"}},
        ce("input",{type:"checkbox",checked:allTypesSelected,onChange:toggleAllDocTypes,
          style:{width:16,height:16,cursor:"pointer",accentColor:"var(--violet)"}}),
        "wszystkie"),
      FILTER_DOC_TYPES.map(function(d){
        return ce("label",{key:d.id,style:{display:"flex",alignItems:"center",gap:8,padding:"6px 4px",cursor:"pointer",fontSize:13,color:"var(--t2)"}},
          ce("input",{type:"checkbox",checked:filterDocTypes.indexOf(d.id)>=0,onChange:function(){toggleDocType(d.id);},
            style:{width:16,height:16,cursor:"pointer",accentColor:"var(--violet)"}}),
          d.label);
      })
    ),

    // Panel synchronizacji KSeF (rozwijany) — osobny zakres dat, tylko dla pobierania z KSeF
    // ── Modal: zbiorcze przypisanie faktur kosztowych do zleceń ──────────────
    // Zapis idzie od razu po wyborze z selecta (bez przycisku "zapisz"), bo to
    // jedna kolumna i jedno pole — potwierdzanie kazdego wiersza byloby tarciem.
    assignOpen&&ce("div",{
      onClick:function(){setAssignOpen(false);},
      style:{position:"fixed",top:0,left:0,right:0,bottom:0,zIndex:3000,
        background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}},
      ce("div",{
        onClick:function(e){e.stopPropagation();},
        style:{background:"var(--bg)",borderRadius:16,width:"100%",maxWidth:860,
          maxHeight:"88vh",display:"flex",flexDirection:"column",boxShadow:"0 24px 64px rgba(0,0,0,0.3)"}},
        ce("div",{style:{padding:"16px 20px",borderBottom:"1px solid var(--bd2)",display:"flex",alignItems:"center",gap:12}},
          ce("div",{style:{flex:1}},
            ce("div",{style:{fontSize:15,fontWeight:800,color:"var(--t1)"}},"\uD83D\uDD17 Przypisz faktury kosztowe do zlece\u0144"),
            ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2}},
              "Kwota netto ka\u017cdej przypisanej faktury wchodzi do koszt\u00f3w zlecenia automatycznie.")),
          ce("button",{onClick:function(){setAssignOpen(false);},
            style:{border:"none",background:"none",fontSize:22,color:"var(--t3)",cursor:"pointer",padding:"0 4px"}},"\u00D7")
        ),
        ce("div",{style:{padding:"6px 20px 16px",overflowY:"auto"}},
          unassignedPurchases.length===0
            ? ce("div",{style:{padding:"28px 0",textAlign:"center",fontSize:13,color:"var(--t3)"}},
                "\u2713 Wszystkie faktury kosztowe s\u0105 przypisane.")
            : ce("div",null,
                ce("div",{style:{display:"grid",gridTemplateColumns:"110px 90px minmax(150px,1fr) 100px minmax(200px,1.2fr)",
                  gap:8,padding:"8px 0",borderBottom:"1px solid var(--bd2)",position:"sticky",top:0,background:"var(--bg)",zIndex:1}},
                  ["Numer","Data","Dostawca","Netto","Zlecenie"].map(function(h,i){
                    return ce("div",{key:i,style:{fontSize:10,fontWeight:700,color:"var(--t3)",
                      textTransform:"uppercase",letterSpacing:"0.05em",textAlign:i===3?"right":"left"}},h);
                  })
                ),
                unassignedPurchases.map(function(inv){
                  var snap=inv.seller_snapshot||{};
                  var supplier=snap.name||inv.buyer_name||"\u2014";
                  var isBusyRow=assignBusyId===inv.id;
                  return ce("div",{key:inv.id,
                    style:{display:"grid",gridTemplateColumns:"110px 90px minmax(150px,1fr) 100px minmax(200px,1.2fr)",
                      gap:8,padding:"9px 0",borderBottom:"1px solid var(--bd3)",alignItems:"center",
                      opacity:isBusyRow?0.5:1}},
                    ce("div",{style:{fontSize:12,color:"var(--t1)",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},inv.number||"\u2014"),
                    ce("div",{style:{fontSize:11,color:"var(--t3)"}},inv.issue_date||"\u2014"),
                    ce("div",{style:{fontSize:12,color:"var(--t2)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"},title:supplier},supplier),
                    ce("div",{style:{fontSize:12,fontWeight:700,color:"var(--t1)",textAlign:"right"}},fmtMoney(inv.total_net)),
                    ce("select",{
                      disabled:isBusyRow,
                      value:inv.deal_id||"",
                      onChange:function(e){assignDeal(inv,e.target.value);},
                      style:{padding:"7px 9px",fontSize:12,border:"1px solid var(--bd2)",borderRadius:8,
                        background:"var(--bg2)",color:"var(--t1)",width:"100%",boxSizing:"border-box",
                        outline:"none",fontFamily:"inherit",cursor:isBusyRow?"wait":"pointer"}},
                      ce("option",{value:""},"\u2014 wybierz zlecenie \u2014"),
                      assignDealOptions.map(function(o){
                        return ce("option",{key:o.id,value:o.id},o.label);
                      })
                    )
                  );
                })
              )
        )
      )
    ),

    syncOpen&&ce("div",{style:{display:"flex",gap:8,marginBottom:16,flexWrap:"wrap",alignItems:"flex-end",
      background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:10,padding:"10px 12px"}},
      ce("div",null,ce("span",{style:label},"Od"),
        ce("input",{type:"date",style:Object.assign({},inp,{maxWidth:140}),value:dateFrom,
          onChange:function(e){setDateFrom(e.target.value);}})),
      ce("div",null,ce("span",{style:label},"Do"),
        ce("input",{type:"date",style:Object.assign({},inp,{maxWidth:140}),value:dateTo,
          onChange:function(e){setDateTo(e.target.value);}})),
      ce("button",{onClick:syncKsef,disabled:syncing,style:Object.assign({},btnPrimary,{alignSelf:"flex-end"})},
        syncing?"⏳ Synchronizuję...":"🔄 Pobierz z KSeF"),
      syncErr&&ce("div",{style:{fontSize:12,color:"var(--red)"}},"⚠️ "+syncErr),
      syncMsg&&ce("div",{style:{fontSize:12,color:"var(--gr)"}},syncMsg),
      (function(){
        var ent=entityById(sessionEntityId);
        if(!ent) return null;
        var on=autoSyncOv[ent.id]!==undefined?autoSyncOv[ent.id]:(ent.ksef_auto_sync!==false);
        var last=ent.ksef_last_auto_sync_at?new Date(ent.ksef_last_auto_sync_at).toLocaleString("pl-PL",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):null;
        return ce("div",{style:{flexBasis:"100%",display:"flex",gap:10,alignItems:"center",flexWrap:"wrap",fontSize:12,color:"var(--t3)",
          borderTop:"1px solid var(--bd2)",paddingTop:8}},
          ce("label",{style:{display:"flex",alignItems:"center",gap:6,cursor:"pointer",color:"var(--t2)"}},
            ce("input",{type:"checkbox",checked:on,onChange:function(e){toggleAutoSync(ent,e.target.checked);}}),
            "Pobieraj automatycznie co godzinę"+(entitiesList.length>1?" ("+(ent.name||"podmiot")+")":"")),
          on&&last&&ce("span",{style:{color:ent.ksef_last_auto_sync_ok===false?"var(--red)":"var(--gr)"}},
            (ent.ksef_last_auto_sync_ok===false?"⚠️ ":"✓ ")+"Ostatnio "+last+(ent.ksef_last_auto_sync_msg?" — "+ent.ksef_last_auto_sync_msg:"")),
          on&&!last&&ce("span",null,"Jeszcze nie uruchomione.")
        );
      })()
    ),

    // Rozbicie bieżącej listy wg typu dokumentu (widoczne od razu, ile jest np. EKO)
    list.length>0&&ce("div",{style:{display:"flex",gap:8,marginBottom:14,flexWrap:"wrap"}},
      typeBreakdown.map(function(t){
        return ce("span",{key:t.key,style:{fontSize:11,fontWeight:600,color:typeColorOf(t.key),
          background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:20,padding:"3px 10px"}},
          (TYPE_ICONS[t.key]||"▪")+" "+docTypeLabel(t.key)+": "+t.count);
      })
    ),

    // Brak dokumentów
    list.length===0&&ce("div",{style:{textAlign:"center",padding:"40px 0",color:"var(--t3)",fontSize:14}},
      search||!allTypesSelected||statusFilter!=="all"?"Brak pasujących dokumentów w wybranym okresie.":"Brak dokumentów w wybranym okresie."),

    // Tabela
    // Kontener z poziomym przewijaniem (overflowX:"auto") — suma szerokości kolumn
    // (~1.2k px) nie mieści się w viewportcie tabletu/wąskiego okna. Wcześniej
    // overflow:"hidden" na zewnętrznym div bezpowrotnie ucinał prawe kolumny (Status,
    // przyciski akcji) bez żadnej możliwości doscrollowania do nich. minWidth na
    // wewnętrznym div utrzymuje układ kolumn, żeby przewijanie miało sens (bez niego
    // grid ściskałby kolumny zamiast pozwolić na scroll).
    list.length>0&&ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:14,overflow:"hidden"}},
      ce("div",{style:{overflowX:"auto",WebkitOverflowScrolling:"touch"}},
        ce("div",{style:{minWidth:1050}},
      // Nagłówek tabeli
      ce("div",{style:{display:"grid",gridTemplateColumns:"110px 130px minmax(180px,1fr) 95px 100px 90px 130px 140px 100px 90px 120px",gap:6,padding:"10px 14px",borderBottom:"1px solid var(--bd2)",background:"var(--bg)",width:"100%"}},
        ["Numer","Typ","Kontrahent","Data","Termin pł.","Płatność","Brutto / Netto","Zapłacono","Zatwierdzono","Status",""].map(function(h,i){
          return ce("div",{key:i,style:{fontSize:10,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em",textAlign:i===2?"left":(i>=7?"center":"right")}},h);
        })
      ),
      // Wiersze
      list.map(function(inv){
        var ps=payStatus(inv);
        var isOverdue=ps.label==="Przeterminowana";
        // Zapłacone faktury muszą być widoczne "na zielono" w całym wierszu, a nie
        // tylko na badge statusu — wcześniej wyglądały jak zwykły (szary) wiersz,
        // przez co lista zapłaconych i niezapłaconych była nie do odróżnienia rzutem oka.
        var isPaidRow=ps.label==="Zapłacona";
        var isPurchase=tab==="zakup";
        var typeLabelStr=(TYPE_ICONS[inv.doc_type]||"📄")+" "+docTypeLabel(inv.doc_type||"vat");
        var cb=function(checked,onToggle){
          return ce("div",{style:{textAlign:"center"}},
            ce("input",{type:"checkbox",checked:!!checked,
              onClick:function(e){e.stopPropagation();},
              onChange:function(e){onToggle(e.target.checked);},
              style:{width:16,height:16,cursor:"pointer",accentColor:"var(--violet)"}})
          );
        };
        // Kontrolka statusu płatności ("Zapłacono"): klikalna plakietka, otwiera menu z opcjami
        // Wystawiona / Opłacona / Częściowo opł. / Odrzucona / Wysłana (patrz applyPayStatus).
        // Wybranie "Częściowo opł." otwiera osobny modal do wpisania wpłaconej kwoty
        // (confirmPartialPayment) — na liście widać wtedy plakietkę pół zieloną/pół czerwoną
        // oraz kwotę pozostałą do dopłaty. Płatność gotówką zostaje zablokowana — nalicza się
        // automatycznie po wystawieniu, tak jak wcześniej (nie da się jej cofnąć z tego miejsca).
        var payControl=function(){
          var forcedPaid=inv.payment_method==="gotówka"&&inv.status==="issued";
          var isPartial=ps.label==="Częściowa";
          var remaining=isPartial?Math.max(0,(+inv.total_gross||0)-(+inv.paid_amount||0)):0;
          var tone=(forcedPaid||ps.label==="Zapłacona")?{bg:"var(--grl)",fg:"var(--grd)"}
            :(ps.label==="Odrzucona"||ps.label==="Przeterminowana")?{bg:"var(--red-l)",fg:"var(--red)"}
            :ps.label==="Wysłana"?{bg:"var(--violet-l)",fg:"var(--violet)"}
            :{bg:"var(--bg)",fg:"var(--t3)"}; // Wystawiona (domyślny)
          var pillStyle={
            fontSize:10,fontWeight:700,borderRadius:20,padding:"3px 10px",whiteSpace:"nowrap",
            border:"none",fontFamily:"inherit",outline:"none",
            cursor:forcedPaid?"not-allowed":"pointer",
            background:isPartial?"linear-gradient(90deg, var(--gr) 50%, var(--red) 50%)":tone.bg,
            color:isPartial?"#fff":tone.fg
          };
          return ce("div",{onClick:function(e){e.stopPropagation();},style:{textAlign:"center"}},
            ce("button",{
              type:"button",
              disabled:forcedPaid,
              title:forcedPaid?"Płatność gotówką — uznawana za zapłaconą automatycznie po wystawieniu"
                    :"Kliknij, aby zmienić status płatności",
              onClick:function(e){
                e.stopPropagation();
                if(forcedPaid)return;
                var rect=e.currentTarget.getBoundingClientRect();
                var menuWidth=170;
                setPayMenu({invId:inv.id,top:rect.bottom+4,left:Math.min(rect.left,window.innerWidth-menuWidth-8)});
              },
              style:pillStyle
            }, ps.label+(forcedPaid?"":" ▾")),
            isPartial&&ce("div",{style:{fontSize:9,fontWeight:700,marginTop:3,color:"var(--red)"}},"do dopłaty: "+fmtMoney(remaining))
          );
        };
        var snap=inv.seller_snapshot||{};
        // Fallback do buyer_* dla starych rekordów sprzed wprowadzenia seller_snapshot przy synchronizacji
        var contragentName=isPurchase?(snap.name||inv.buyer_name||"—"):(inv.buyer_name||"—");
        var contragentNip=isPurchase?(snap.nip||inv.buyer_nip||""):(inv.buyer_nip||"");
        var isBusy=p.viewBusyId===inv.id;
        var rowBg=isOverdue?"var(--red-l)":(isPaidRow?"var(--grl)":"var(--bg2)");
        var rowHoverBg=isOverdue?"var(--red-border)":(isPaidRow?"var(--grm)":"var(--bg3)");
        return ce("div",{key:inv.id,
          onClick:function(e){
            if(isBusy)return;
            // Zakończenie zaznaczania tekstu również emituje click. Nie otwieraj
            // wtedy faktury — otwarcie wiersza jest tylko dla zwykłego kliknięcia.
            var selection=window.getSelection&&window.getSelection();
            if(selection&&selection.toString()) return;
            if(e&&e.detail===0) return;
            (inv.ksef_number||inv.status==="issued")?(p.onView&&p.onView(inv)):p.onEdit(inv);
          },
          style:{display:"grid",gridTemplateColumns:"110px 130px minmax(180px,1fr) 95px 100px 90px 130px 140px 100px 90px 120px",gap:6,padding:"11px 14px",
            borderBottom:"1px solid var(--bd3)",cursor:isBusy?"wait":"pointer",transition:"background .12s",
            background:rowBg,width:"100%",opacity:isBusy?0.6:1,
            boxShadow:isPaidRow?"inset 3px 0 0 var(--gr)":"none"},
          onMouseEnter:function(e){e.currentTarget.style.background=rowHoverBg;},
          onMouseLeave:function(e){e.currentTarget.style.background=rowBg;}
        },
          ce("div",{
            // Numer faktury jest interaktywnie niezależny od wiersza: można rozpocząć
            // zaznaczanie od dowolnego miejsca numeru bez uruchamiania nawigacji wiersza.
            onPointerDown:function(e){e.stopPropagation();},
            onMouseDown:function(e){e.stopPropagation();},
            onClick:function(e){e.stopPropagation();},
            style:{fontSize:12,fontWeight:700,color:"var(--violet)",userSelect:"text",WebkitUserSelect:"text",MozUserSelect:"text",cursor:"text"}
          },
            ce("span",{style:{userSelect:"text",WebkitUserSelect:"text",MozUserSelect:"text"}},
              inv.number||ce("span",{style:{color:"var(--t3)",fontStyle:"italic"}},"(szkic)"))),
          ce("div",{style:{fontSize:11,textAlign:"right",color:typeColorOf(inv.doc_type),fontWeight:600}},typeLabelStr),
          ce("div",null,
            ce("div",{style:{fontSize:13,fontWeight:500,color:"var(--t1)"}},contragentName.slice(0,40)),
            contragentNip&&ce("div",{style:{fontSize:11,color:"var(--t3)"}},"NIP: "+contragentNip)
          ),
          ce("div",{style:{fontSize:12,textAlign:"right",color:"var(--t2)"}},fmtDate(inv.issue_date)),
          ce("div",{style:{fontSize:12,fontWeight:isOverdue?700:400,textAlign:"right",color:isOverdue?"var(--red)":"var(--t2)"}},fmtDate(inv.due_date)),
          ce("div",{style:{fontSize:11,textAlign:"right",color:"var(--t2)",textTransform:"capitalize"}},inv.payment_method||"—"),
          ce("div",{style:{textAlign:"right"}},
            // Kwota 0 zł jest podejrzana (prawdziwa faktura z pozycjami prawie nigdy nie jest
            // zerowa) — oznaczamy wizualnie, żeby łatwo znaleźć taki rekord do sprawdzenia,
            // zamiast przewijać całą listę w poszukiwaniu "0,00 zł".
            (+inv.total_gross||0)===0
              ? ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--amber)"},title:"Zerowa kwota — sprawdź pozycje faktury"},"⚠ "+fmtMoney(inv.total_gross))
              : ce("div",{style:{fontSize:13,fontWeight:700,color:isPaidRow?"var(--grd)":"var(--t1)"}},fmtMoney(inv.total_gross)),
            ce("div",{style:{fontSize:10,color:"var(--t3)"}},"netto "+fmtMoney(inv.total_net)),
            (inv.currency&&inv.currency!=="PLN"&&inv.foreign_total_gross!=null)&&ce("div",{style:{fontSize:10,color:"var(--violet)",fontWeight:600},
              title:"Kwota na dokumencie, przeliczona po kursie "+(inv.exchange_rate||"?")},fmtMoney(inv.foreign_total_gross,inv.currency))
          ),
          payControl(),
          inv.ksef_number
            ? ce("div",{style:{textAlign:"center"},title:"Zatwierdzone automatycznie przez nadanie numeru KSeF"},
                ce("input",{type:"checkbox",checked:true,disabled:true,
                  onClick:function(e){e.stopPropagation();},
                  style:{width:16,height:16,accentColor:"var(--violet)",opacity:0.6,cursor:"not-allowed"}}))
            : cb(inv.approved,function(v){p.onToggleApproved&&p.onToggleApproved(inv,v);}),
          ce("div",{style:{textAlign:"center"}},
            ce(StatusBadge,{status:inv.status,paid:ps.label==="Zapłacona"}),
            isOverdue&&ce("div",{style:{fontSize:9,fontWeight:700,color:"var(--red)",marginTop:3}},"⚠ termin minął")
          ),
          ce("div",{style:{textAlign:"right",display:"flex",gap:2,justifyContent:"flex-end"}},
            // Dokument źródłowy (PDF/skan) faktury spoza KSeF — otwiera plik z prywatnego Storage.
            inv.doc_file_path&&ce("button",{
              onClick:function(e){e.stopPropagation();openInvoiceDoc(inv.doc_file_path).catch(function(err){alert("Nie udało się otworzyć dokumentu: "+(err&&err.message||err));});},
              title:"Otwórz dokument: "+(inv.doc_file_name||"plik faktury"),
              style:{border:"none",background:"none",color:"var(--violet)",cursor:"pointer",fontSize:14,padding:"2px 4px"}
            },"📎"),
            // Dodaj sprzedawcę z faktury zakupowej do bazy kontrahentów (bez przepisywania NIP).
            // Widoczne tylko gdy faktura nie jest jeszcze powiązana z kontrahentem.
            (isPurchase&&!inv.contact_id&&(snap.name||snap.nip||inv.buyer_name)&&p.onAddContact)&&ce("button",{
              onClick:function(e){e.stopPropagation();p.onAddContact(inv);},
              title:"Dodaj sprzedawcę do kontaktów",
              style:{border:"none",background:"none",color:"var(--violet)",cursor:"pointer",fontSize:14,padding:"2px 4px"}
            },"👤+"),
            // Duplikuj — wystawia od razu nową fakturę (nowy numer, dzisiejsza data)
            // z przepisanym nabywcą i pozycjami tej faktury. Otwiera edytor, więc
            // przed zapisem można jeszcze coś poprawić.
            ce("button",{
              onClick:function(e){e.stopPropagation();p.onDuplicate&&p.onDuplicate(inv);},
              title:"Wystaw taką samą fakturę (nowy numer)",
              style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:14,padding:"2px 4px"}
            },"📋"),
            ce("button",{
              onClick:function(e){e.stopPropagation();if(confirm("Usunąć fakturę?"))p.onDelete(inv);},
              style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:14,padding:"2px 4px"}
            },"🗑"))
        );
      })
        )
      )
    ),

    // Podsumowanie łącznej kwoty aktualnie wyświetlanej listy (po zastosowaniu
    // okresu, wybranych typów dokumentu i wyszukiwarki) — widać od razu sumę
    // wybranej selekcji, bez ręcznego liczenia.
    list.length>0&&ce("div",{style:{display:"flex",justifyContent:"flex-end",gap:24,
      marginTop:10,padding:"12px 18px",background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:14}},
      ce("div",{style:{textAlign:"right"}},
        ce("div",{style:{fontSize:10,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em"}},"Suma netto ("+list.length+" dok.)"),
        ce("div",{style:{fontSize:16,fontWeight:700,color:"var(--t2)"}},fmtMoney(listTotals.net))
      ),
      ce("div",{style:{textAlign:"right"}},
        ce("div",{style:{fontSize:10,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em"}},"Suma brutto"),
        ce("div",{style:{fontSize:18,fontWeight:800,color:"var(--violet)"}},fmtMoney(listTotals.gross))
      )
    ),

    // ── Menu statusu płatności (rozwijane po kliknięciu plakietki "Zapłacono") ──
    // position:fixed wg współrzędnych przycisku (patrz payControl) — tabela ma
    // overflow:hidden, więc zwykłe position:absolute byłoby przycinane przez
    // zaokrąglone rogi kontenera.
    payMenu&&(function(){
      var menuInv=list.find(function(i){return i.id===payMenu.invId;});
      return ce("div",null,
      // Niewidzialna nakładka na cały ekran — kliknięcie poza menu je zamyka.
      ce("div",{onClick:function(){setPayMenu(null);},style:{position:"fixed",inset:0,zIndex:300}}),
      ce("div",{style:{position:"fixed",top:payMenu.top,left:payMenu.left,zIndex:301,minWidth:170,
          background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:10,
          boxShadow:"0 8px 24px rgba(0,0,0,0.18)",overflow:"hidden"}},
        PAY_STATUS_OPTIONS.map(function(opt,oi){
          return ce("div",{key:opt.id,
            onClick:function(e){e.stopPropagation();if(menuInv)applyPayStatus(menuInv,opt.id);},
            style:{padding:"9px 14px",fontSize:13,color:"var(--t1)",cursor:"pointer",
              borderBottom:oi<PAY_STATUS_OPTIONS.length-1?"1px solid var(--bd3)":"none"},
            onMouseEnter:function(e){e.currentTarget.style.background="var(--bg3)";},
            onMouseLeave:function(e){e.currentTarget.style.background="transparent";}
          },opt.label);
        })
      )
      );
    })(),

    // ── Modal: kwota częściowej wpłaty (otwiera się po wyborze "Częściowo opł.") ──
    partialModalInv&&ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",
      display:"flex",alignItems:"center",justifyContent:"center",zIndex:999}},
      ce("div",{style:{background:"var(--bg)",borderRadius:16,padding:"1.8rem",width:320,
        border:"1px solid var(--bd2)",boxShadow:"0 12px 40px rgba(0,0,0,0.15)"}},
        ce("div",{style:{fontSize:13,fontWeight:600,marginBottom:4,color:"var(--t1)",letterSpacing:"0.02em"}},
          "Częściowa wpłata"),
        ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:12}},
          "Faktura "+(partialModalInv.number||"(szkic)")+" \u2014 "+fmtMoney(partialModalInv.total_gross)+" brutto"),
        ce("span",{style:label},"Wpłacona kwota"),
        ce("input",{autoFocus:true,value:partialAmountInput,inputMode:"decimal",placeholder:"0,00",
          onChange:function(e){setPartialAmountInput(e.target.value);},
          onKeyDown:function(e){if(e.key==="Enter")confirmPartialPayment();},
          style:Object.assign({},inp,{marginBottom:14,textAlign:"right"})}),
        ce("div",{style:{display:"flex",gap:8}},
          ce("button",{onClick:confirmPartialPayment,style:Object.assign({},btnPrimary,{flex:1})},"Zapisz"),
          ce("button",{onClick:function(){setPartialModalInv(null);setPartialAmountInput("");},style:btnSecondary},"Anuluj")
        )
      )
    )
  );
}

// ── GŁÓWNY EKRAN ─────────────────────────────────────────────────────────────

// \u2500\u2500 PDF FAKTURY VAT (do druku) \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
function numberToWordsPL(n){
  var jed=["zero","jeden","dwa","trzy","cztery","pi\u0119\u0107","sze\u015b\u0107","siedem","osiem","dziewi\u0119\u0107"];
  var nast=["dziesi\u0119\u0107","jedena\u015bcie","dwana\u015bcie","trzyna\u015bcie","czterna\u015bcie","pi\u0119tna\u015bcie","szesna\u015bcie","siedemna\u015bcie","osiemna\u015bcie","dziewi\u0119tna\u015bcie"];
  var dzies=["","","dwadzie\u015bcia","trzydzie\u015bci","czterdzie\u015bci","pi\u0119\u0107dziesi\u0105t","sze\u015b\u0107dziesi\u0105t","siedemdziesi\u0105t","osiemdziesi\u0105t","dziewi\u0119\u0107dziesi\u0105t"];
  var set=["","sto","dwie\u015bcie","trzysta","czterysta","pi\u0119\u0107set","sze\u015b\u0107set","siedemset","osiemset","dziewi\u0119\u0107set"];
  function trzy(num){
    var s="";
    var h=Math.floor(num/100), r=num%100;
    if(h>0) s+=set[h]+" ";
    if(r>=10&&r<20) s+=nast[r-10];
    else{
      var d=Math.floor(r/10), j=r%10;
      if(d>0) s+=dzies[d]+(j>0?" ":"");
      if(j>0||r===0&&h===0) s+=jed[j];
    }
    return s.trim();
  }
  function forma(num,f1,f2,f5){
    var m10=num%10, m100=num%100;
    if(num===1) return f1;
    if(m10>=2&&m10<=4&&!(m100>=12&&m100<=14)) return f2;
    return f5;
  }
  n=Math.round(n);
  if(n===0) return "zero z\u0142otych";
  var tys=Math.floor(n/1000), reszta=n%1000;
  var parts=[];
  if(tys>0){
    parts.push(trzy(tys)+" "+forma(tys,"tysi\u0105c","tysi\u0105ce","tysi\u0119cy"));
  }
  if(reszta>0||tys===0){
    parts.push(trzy(reszta));
  }
  var slowna=parts.filter(Boolean).join(" ").trim();
  return slowna.charAt(0).toUpperCase()+slowna.slice(1)+" z\u0142otych 00/100";
}

// Formatuje adres: ulica w linii 1, kod+miasto w linii 2
function fmtAddr(street, postal, city){
  var lines=[];
  var s=(street||'').trim();
  var p=(postal||'').trim();
  var ct=(city||'').trim();
  if(s) lines.push(s);
  // city moze zawierac juz kod pocztowy (XX-XXX)
  if(ct && /\d{2}-\d{3}/.test(ct)){
    lines.push(ct);
  } else if(p||ct){
    lines.push((p+' '+ct).trim());
  }
  return lines.join('<br>');
}

// ── OFICJALNY KOD QR KSeF (Kod I / OFFLINE) ────────────────────────────────
// Zgodnie ze specyfikacja KSeF 2.0 (github.com/CIRFMF/ksef-api/blob/main/kody-qr.md):
//   https://qr[-test].ksef.mf.gov.pl/invoice/{NIP}/{DD-MM-YYYY}/{SHA256_XML_Base64Url}
// Hash bierzemy z kolumny inv.ksef_invoice_hash zapisanej przez ksef-send w chwili
// wysylki (Base64URL bez padding, gotowy do URL). NIE liczymy hasha z xml_payload,
// bo sync z KSeF (ksef-receive) potrafi go nadpisac canonical XML-em o innym hashu.
// Warunek pojawienia sie QR na fakturze:
//   - status w KSeF: confirmed (mamy numer KSeF)
//   - mamy zapisany hash z chwili wysylki (ksef_invoice_hash)
//   - dokument sprzedazowy wystawiony przez nas (nie zakupowa/EKO/proforma)
// Dla faktur wystawionych PRZED dodaniem kolumny ksef_invoice_hash (migracja 0012):
// hash bedzie null i QR sie nie pokaze — lepiej brak QR niz falszywy odrzucany
// przez skanery KSeF. Nowe faktury dostana QR automatycznie.
async function buildKsefQrUrl(inv, settings){
  if(!inv||inv.ksef_status!=="confirmed") return null;
  if(!inv.ksef_number) return null;
  if(!inv.ksef_invoice_hash) return null;
  if(invDirection(inv)==="zakup"||inv.doc_type==="eko"||inv.doc_type==="proforma") return null;

  // NIP sprzedawcy: seller_snapshot (zapisywany przy wysylce/sync) lub settings sprzedawcy
  var snap=inv.seller_snapshot||{};
  var nip=(snap.nip||(settings&&settings.seller_nip)||"").replace(/[\s\-]/g,"");
  if(!/^\d{10}$/.test(nip)) return null;

  // Data wystawienia YYYY-MM-DD -> DD-MM-YYYY (format wymagany przez MF)
  var iso=(inv.issue_date||"").slice(0,10);
  var mDate=iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!mDate) return null;
  var ddmmyyyy=mDate[3]+"-"+mDate[2]+"-"+mDate[1];

  // Srodowisko: z invoice_settings.ksef_env (per-tenant). Domyslnie prod.
  var env=(settings&&settings.ksef_env==="test")?"test":"prod";
  var host=env==="test"?"qr-test.ksef.mf.gov.pl":"qr.ksef.mf.gov.pl";
  return "https://"+host+"/invoice/"+nip+"/"+ddmmyyyy+"/"+inv.ksef_invoice_hash;
}

// inline (opcjonalnie): {qr, logo} — gotowe obrazki wbudowane w HTML (data URI), używane przy
// generowaniu prawdziwego PDF-a. Bez nich HTML wskazuje zdalne adresy (OK dla podglądu w iframe).
export function buildInvoicePDFHtml(inv,settings,ksefQrUrl,previewMode,inline){
  if(inv.doc_type===DOC_PROWIZJA)return buildCommissionStatementHtml(inv);
  var s=settings||{};
  var items=inv.invoice_items||[];
  var isZakup=invDirection(inv)==="zakup";
  var snap=inv.seller_snapshot||{};
  var fmtM=function(v){return (+(v||0)).toLocaleString("pl-PL",{minimumFractionDigits:2,maximumFractionDigits:2});};
  var fmtD=function(d){if(!d)return "\u2014";var p=d.split("-");return p[2]+"."+p[1]+"."+p[0];};
  var docLabel={vat:"Faktura",zakup:"Faktura zakupowa",proforma:"Faktura Proforma",zaliczka:"Faktura Zaliczkowa",korekta:"Faktura Koryguj\u0105ca",eko:"Dokument EKO"}[inv.doc_type]||"Faktura";
  // Kierunek zakupowy z innym niż "zakup" typem dokumentu (np. EKO/proforma wpisane ręcznie
  // jako koszt) — dopisujemy adnotację, bo sama etykieta typu tego nie pokazuje.
  if(isZakup&&inv.doc_type!=="zakup") docLabel+=" (zakupowa)";

  // Sprzedawca/Nabywca: dla faktur zakupowych to my (Porter Design) jeste\u015bmy nabywc\u0105,
  // a kontrahent zewn\u0119trzny (zapisany w seller_snapshot przy synchronizacji z KSeF) jest sprzedawc\u0105.
  // Dla sprzeda\u017cowych/proforma jak dot\u0105d: Porter Design = sprzedawca, buyer_* = klient.
  // Fallback: starsze faktury zakupowe (zsynchronizowane przed wprowadzeniem seller_snapshot) maj\u0105
  // prawdziwego sprzedawc\u0119 zapisanego w buyer_* (stara logika) \u2014 u\u017cyj ich, je\u015bli snap jest puste.
  // UWAGA: dane z KSeF (snap.*, buyer_*) nie maj\u0105 osobnego kodu pocztowego/miasta \u2014 ca\u0142y adres
  // to AdresL1 (street) + opcjonalna druga linia AdresL2 (city pole tutaj = ta druga linia wprost).
  // Dane lokalne (s.seller_*) z Ustawie\u0144 maj\u0105 osobny kod+miasto, wi\u0119c te sklejamy jak dot\u0105d.
  var snapEmpty=!snap.name&&!snap.nip;
  var partyTop, partyBottom;
  if(isZakup){
    if(snapEmpty){
      partyTop={
        label:"Sprzedawca:",
        name:inv.buyer_name||"",
        nip:(inv.buyer_nip||"").replace(/[\s\-]/g,""),
        street:inv.buyer_address||"",
        postal:"", city:inv.buyer_city||""
      };
      partyBottom={
        label:"Nabywca:",
        name:s.seller_name||"",
        nip:s.seller_nip||"",
        street:s.seller_address||"",
        postal:s.seller_postal||"", city:s.seller_city||""
      };
    } else {
      partyTop={
        label:"Sprzedawca:",
        name:snap.name||"",
        nip:(snap.nip||"").replace(/[\s\-]/g,""),
        street:snap.address||"",
        postal:"", city:snap.city||""
      };
      partyBottom={
        label:"Nabywca:",
        // Ustawienia są źródłem prawdy dla nabywcy przy ręcznie rejestrowanym zakupie.
        // buyer_* zostaje wyłącznie fallbackiem dla historycznych rekordów.
        name:s.seller_name||inv.buyer_name||"",
        nip:s.seller_nip||inv.buyer_nip||"",
        street:s.seller_address||inv.buyer_address||"",
        postal:s.seller_postal||inv.buyer_postal||"", city:s.seller_city||inv.buyer_city||""
      };
    }
  } else {
    partyTop={
      label:"Sprzedawca:",
      name:snap.name||s.seller_name||"",
      nip:(snap.nip||s.seller_nip||"").replace(/[\s\-]/g,""),
      street:snap.address||s.seller_address||"",
      postal:snap.postal||s.seller_postal||"", city:snap.city||s.seller_city||""
    };
    partyBottom={
      label:"Nabywca:",
      name:inv.buyer_name||"",
      nip:inv.buyer_nip||"",
      street:inv.buyer_address||"",
      postal:inv.buyer_postal||"", city:inv.buyer_city||""
    };
  }
  // Zakup: konto ma byc kontrahenta (gdzie placimy), nigdy nasze z Ustawien.
  var selBank=isZakup?(snap.bank||""):(snap.bank||s.seller_bank||"");

  var paid=+(inv.paid_amount||0);
  var gross=+(inv.total_gross||0);
  var remaining=gross-paid;

  // Oficjalny Kod QR I (KSeF) — obrazek generowany tylko gdy z zewnatrz przyjdzie
  // gotowy URL weryfikacji (buildKsefQrUrl w InvoiceDetailView, useEffect).
  // Poprzednia wersja generowala pseudo-QR z sklejonym tekstem (numer|NIP|brutto|KSeF) —
  // to nie jest oficjalny format MF, wiec skanery KSeF go nie weryfikowaly.
  // Gdy brak URLa (draft, zakupowa, EKO, proforma, nie wyslana) — QR znika calkowicie.
  var qrUrl=null;
  if(ksefQrUrl){
    qrUrl=(inline&&inline.qr)||("https://api.qrserver.com/v1/create-qr-code/?size=110x110&margin=0&data="+encodeURIComponent(ksefQrUrl));
  }

  // Korekta: stan przed/po + różnica. inv.invoice_items = stan PO, correction_original.items = stan PRZED,
  // total_* = różnica (po − przed).
  var corrOrig=(inv.doc_type==="korekta"&&inv.correction_original&&Array.isArray(inv.correction_original.items))?inv.correction_original:null;
  var corrBefore=corrOrig?corrOrig.items:[];
  var corrOrigRef=(corrOrig&&corrOrig.original)||{};
  var esc=function(t){return String(t==null?"":t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");};
  var itemRowHtml=function(it,no,bg){
    var rate=it.vat_rate;
    var vl=rate===-1?"zw":(rate+"%");
    var qty=+(it.quantity||1);
    var unitGross=qty?(+(it.line_gross||0)/qty):0;
    return "<tr"+(bg?" style='background:"+bg+"'":"")+">"
      +"<td>"+no+"</td><td style='text-align:left'>"+String(it.name||"")+"</td>"
      +"<td>"+String(qty).replace(".",",")+"</td><td>"+String(it.unit||"szt")+"</td>"
      +"<td>"+fmtM(unitGross)+"</td><td>"+fmtM(it.line_net)+"</td><td>"+vl+"</td>"
      +"<td>"+fmtM(it.line_vat)+"</td><td style='font-weight:700'>"+fmtM(it.line_gross)+"</td></tr>";
  };
  var sumRowHtml=function(lbl,net,vat,gr,strong){
    return "<tr style='"+(strong?"font-weight:700;background:#f0f0f0":"background:#f7f7f7")+"'><td colspan='5' style='text-align:right'>"+lbl+"</td>"
      +"<td style='text-align:right'>"+fmtM(net)+"</td><td></td><td style='text-align:right'>"+fmtM(vat)+"</td><td style='text-align:right'>"+fmtM(gr)+"</td></tr>";
  };
  var sumOf=function(arr,f){return arr.reduce(function(a,it){return a+(+it[f]||0);},0);};
  var rowsHtml;
  if(corrOrig){
    var afterNet=sumOf(items,"line_net"), afterVat=sumOf(items,"line_vat"), afterGross=sumOf(items,"line_gross");
    var secRow=function(t){return "<tr><td colspan='9' style='text-align:left;font-weight:700;background:#fafafa;padding:6px'>"+t+"</td></tr>";};
    rowsHtml=secRow("Stan przed korektą")
      +corrBefore.map(function(it,i){return itemRowHtml(it,i+1,"#fafafa");}).join("")
      +sumRowHtml("Razem przed korektą:",sumOf(corrBefore,"line_net"),sumOf(corrBefore,"line_vat"),sumOf(corrBefore,"line_gross"),false)
      +secRow("Stan po korekcie")
      +(items.length?items.map(function(it,i){return itemRowHtml(it,i+1,"");}).join(""):"<tr><td colspan='9' style='text-align:left;color:#666'>— brak pozycji (korekta do zera) —</td></tr>")
      +sumRowHtml("Razem po korekcie:",afterNet,afterVat,afterGross,false);
  } else rowsHtml=items.map(function(it,i){
    var rate=it.vat_rate;
    var vl=rate===-1?"zw":(rate+"%");
    var qty=+(it.quantity||1);
    var unitGross=qty?(+(it.line_gross||0)/qty):0;
    return "<tr>"
      +"<td>"+(i+1)+"</td>"
      +"<td style='text-align:left'>"+String(it.name||"")+"</td>"
      +"<td>"+String(qty).replace(".",",")+"</td>"
      +"<td>"+String(it.unit||"szt")+"</td>"
      +"<td>"+fmtM(unitGross)+"</td>"
      +"<td>"+fmtM(it.line_net)+"</td>"
      +"<td>"+vl+"</td>"
      +"<td>"+fmtM(it.line_vat)+"</td>"
      +"<td style='font-weight:700'>"+fmtM(it.line_gross)+"</td>"
      +"</tr>";
  }).join("");

  return "<!DOCTYPE html><html lang='pl'><head><meta charset='UTF-8'><title>"+(inv.number||docLabel)+"</title>"
    +"<style>*{margin:0;padding:0;box-sizing:border-box;}"
    +"body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#1a1a1a;padding:16mm 14mm;}"
    +"h1{font-size:26px;font-weight:700;letter-spacing:0.02em;}"
    +".top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8mm;}"
    +".logo{line-height:1;}"
    +".meta-table{font-size:11px;}"
    +".meta-table tr td:first-child{font-weight:700;padding-right:10px;text-align:right;}"
    +".meta-table tr td{padding:2px 0;}"
    +".pay-row{display:flex;justify-content:space-between;margin:6mm 0;font-size:11px;}"
    +".sect-head{background:#f0f0f0;padding:6px 10px;font-weight:700;font-size:13px;margin-top:6mm;}"
    +".parties{display:flex;gap:24px;margin-top:2mm;margin-bottom:6mm;}"
    +".party{flex:1;}"
    +".party p{font-size:12px;line-height:1.7;padding:4px 10px;}"
    +"table.items{width:100%;border-collapse:collapse;margin-bottom:4mm;}"
    +"table.items th{background:#f0f0f0;font-size:10px;font-weight:700;padding:7px 6px;text-align:right;border-bottom:1px solid #ccc;}"
    +"table.items th:nth-child(1),table.items th:nth-child(2){text-align:left;}"
    +"table.items td{padding:7px 6px;text-align:right;font-size:11px;border-bottom:1px solid #eee;}"
    +"table.items td:nth-child(1),table.items td:nth-child(2){text-align:left;}"
    +"table.items tfoot td{font-weight:700;background:#f7f7f7;border-top:1px solid #ccc;}"
    +".totals{display:flex;justify-content:space-between;align-items:flex-end;margin-top:4mm;}"
    +".totals table td{padding:3px 0 3px 24px;font-size:13px;text-align:right;}"
    +".totals table td:first-child{font-weight:700;padding-left:0;}"
    +".totals .grand td{font-size:15px;}"
    +".qr-box{text-align:center;}"
    +".qr-box img{display:block;width:86px;height:86px;}"
    +".qr-box .qr-label{font-size:8px;color:#888;margin-top:3px;}"
    +".slownie{margin-top:4mm;text-align:right;font-size:11px;}"
    +".notes-box{margin-top:6mm;padding:10px 12px;background:#f7f7f7;border:1px solid #ddd;border-radius:4px;font-size:11px;color:#222;}"
    +".notes-box .notes-head{font-weight:700;font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#666;margin-bottom:4px;}"
    +".kasowa{margin-top:10mm;font-size:11px;}"
    +".watermark{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-35deg);font-size:88px;font-weight:900;color:rgba(0,0,0,0.06);pointer-events:none;z-index:0;letter-spacing:6px;white-space:nowrap;}"
    +".sign-name{text-align:right;margin-top:6mm;font-size:13px;}"
    +".sign-block{display:flex;justify-content:space-between;margin-top:16mm;}"
    +".sign{width:200px;border-top:1px solid #1a1a1a;padding-top:4px;font-size:10px;color:#444;text-align:center;}"
    +"@media print{body{padding:12mm 10mm;} @page{size:A4;margin:0;}}"
    +"</style></head><body>"
    +(inv.status==="draft"?"<div class='watermark'>SZKIC</div>":"")
    +"<div class='top'>"
    +"<div class=\'logo\'><img src=\'" + ((inline&&inline.logo) || SELLER.logoUrl || (hasBuiltinCatalog() ? "https://rkcidwusjzvfwxszotnb.supabase.co/storage/v1/object/public/assets/porter-design-assets/logo.png?v=2" : "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")) + "\'  alt=\'" + (SELLER.shortName || "") + "\' style=\'height:54px;width:auto;display:block;\'></div>"
    +"<div style='text-align:center;flex:1;'><h1>"+docLabel+"</h1></div>"
    +"<table class='meta-table'><tr><td>Numer faktury:</td><td>"+(inv.number||"")+"</td></tr>"
    +"<tr><td>Data wystawienia:</td><td>"+fmtD(inv.issue_date)+"</td></tr>"
    +"<tr><td>Data sprzeda\u017cy:</td><td>"+fmtD(inv.sale_date)+"</td></tr></table>"
    +"</div>"
    +"<div class='pay-row'>"
    +"<div>"+((corrOrig&&gross<=0)?"":"Termin p\u0142atno\u015bci: "+fmtD(inv.due_date)+"<br>")+"Spos\u00f3b p\u0142atno\u015bci: "+(inv.payment_method||"przelew").replace(/^./,function(c){return c.toUpperCase();})+"</div>"
    +(selBank?"<div style='text-align:right'>Numer konta: "+selBank+"</div>"
      :(previewMode?"<div style='text-align:right;color:#c0392b'>\u26A0\uFE0F "+(isZakup?"Brak numeru konta kontrahenta na fakturze":"Brak numeru konta w Ustawieniach")+"</div>":"<div></div>"))
    +"</div>"
    +"<div class='parties'>"
    +"<div class='party'><div class='sect-head'>"+partyTop.label+"</div><p><strong>"+partyTop.name+"</strong>"
    +(partyTop.street||partyTop.city?"<br>"+fmtAddr(partyTop.street,partyTop.postal,partyTop.city):"")
    +"<br>NIP: "+partyTop.nip+"</p></div>"
    +"<div class='party'><div class='sect-head'>"+partyBottom.label+"</div><p><strong>"+partyBottom.name+"</strong>"
    +(partyBottom.street||partyBottom.city?"<br>"+fmtAddr(partyBottom.street,partyBottom.postal,partyBottom.city):"")
    +(partyBottom.nip?"<br>NIP: "+partyBottom.nip:"")+"</p></div>"
    +"</div>"
    +(corrOrig
      ? "<div class='notes-box' style='margin-top:0;margin-bottom:4mm'><div class='notes-head'>Korekta faktury</div>"
        +"Dotyczy faktury nr <strong>"+esc(corrOrigRef.number||"")+"</strong> z dnia "+fmtD(corrOrigRef.issue_date)
        +(corrOrigRef.ksef_number?" (nr KSeF: "+esc(corrOrigRef.ksef_number)+")":"")
        +(inv.correction_reason?"<br>Przyczyna korekty: "+esc(inv.correction_reason):"")+"</div>"
      : "")
    +"<table class='items'><thead><tr>"
    +"<th>Lp.</th><th>Nazwa produktu / us\u0142ugi</th><th>Ilo\u015b\u0107</th><th>Jedn.</th>"
    +"<th>Cena jedn.<br>brutto</th><th>Warto\u015b\u0107<br>netto</th><th>Stawka<br>VAT</th>"
    +"<th>Warto\u015b\u0107<br>VAT</th><th>Warto\u015b\u0107<br>brutto</th>"
    +"</tr></thead><tbody>"+rowsHtml+"</tbody>"
    +"<tfoot>"+(corrOrig
      ? sumRowHtml("Różnica (korekta):",inv.total_net,inv.total_vat,inv.total_gross,true)
      : "<tr><td colspan='5' style='text-align:right'>Suma:</td>"
        +"<td>"+fmtM(inv.total_net)+"</td><td>"+(items[0]&&items[0].vat_rate===-1?"zw":"23%")+"</td>"
        +"<td>"+fmtM(inv.total_vat)+"</td><td>"+fmtM(inv.total_gross)+"</td></tr>")+"</tfoot>"
    +"</table>"
    +"<div class='totals'>"
    +(qrUrl
      ? "<div class='qr-box'><img src='"+qrUrl+"' alt='Kod QR faktury KSeF'><div class='qr-label'>Weryfikacja KSeF</div>"
        +(inv.ksef_number?"<div class='qr-label' style='margin-top:1px'>"+String(inv.ksef_number)+"</div>":"")
        +"</div>"
      : "<div></div>")
    +"<table>"
    +(corrOrig
      ? "<tr><td>Różnica brutto:</td><td>"+fmtM(gross)+" PLN</td></tr>"
        +(gross>0?"<tr class='grand'><td>Do dopłaty:</td><td>"+fmtM(gross)+" PLN</td></tr>"
          :gross<0?"<tr class='grand'><td>Do zwrotu:</td><td>"+fmtM(-gross)+" PLN</td></tr>":"")
      : "<tr><td>\u0141\u0105cznie:</td><td>"+fmtM(gross)+" PLN</td></tr>"
        +"<tr class='grand'><td>Do zap\u0142aty:</td><td>"+fmtM(remaining)+" PLN</td></tr>")
    +"</table></div>"
    +"<div class='slownie'><strong>S\u0142ownie:</strong> "+(gross<0?"minus ":"")+numberToWordsPL(Math.abs(gross))+"</div>"
    +(inv.notes?"<div class='notes-box'><div class='notes-head'>Uwagi</div>"+String(inv.notes)+"</div>"
      :(previewMode?"<div class='notes-box'><div class='notes-head'>Uwagi</div><span style='color:#999'>\u2014 brak uwag \u2014</span></div>":""))
    +(inv.kasowa===true||inv.kasowa==="true"?"<div class='kasowa'>Metoda Kasowa</div>":"")
    +"</body></html>";
}

// ── PDF FAKTURY (prawdziwy plik, nie HTML) ──────────────────────────────────
// Kod QR liczymy lokalnie (biblioteka qrcode, osobny chunk) i wbudowujemy jako PNG w data URI —
// bez zapytań do zewnętrznych serwisów, więc html2canvas nie trafia na blokadę CORS.
function invoiceQrDataUri(url){
  if(!url)return Promise.resolve(null);
  return import('qrcode').then(function(m){
    var QR=m.default||m;
    return QR.toDataURL(url,{margin:0,width:260,errorCorrectionLevel:"M"});
  }).catch(function(e){console.error("[invoice] QR",e);return null;});
}
// Logo spoza wbudowanego katalogu (config.logo_url) — próbujemy wbudować jako data URI;
// gdy hosting nie zezwala na odczyt (CORS), zostaje zwykły adres.
function remoteImageDataUri(url){
  return fetch(url).then(function(r){
    if(!r.ok)throw new Error("HTTP "+r.status);
    return r.blob();
  }).then(function(b){
    return new Promise(function(res,rej){
      var fr=new FileReader();
      fr.onloadend=function(){res(String(fr.result));};
      fr.onerror=rej;
      fr.readAsDataURL(b);
    });
  }).catch(function(){return null;});
}
function invoiceLogoSource(){
  // Porter Design: placeholder zamieniany na base64 w htmlToPdfBase64 (resolvePDFAssets).
  if(hasBuiltinCatalog())return Promise.resolve("__PD_LOGO_PDF__");
  if(!SELLER.logoUrl)return Promise.resolve(null);
  return remoteImageDataUri(SELLER.logoUrl).then(function(d){return d||SELLER.logoUrl;});
}
export function invoicePdfFileName(inv){
  return "Faktura-"+(inv.number||"dokument").replace(/[^\w-]+/g,"_")+".pdf";
}
// Zwraca Promise<string> — PDF faktury w base64 (bez prefiksu data:).
// ksefQrUrl: gdy pominięty (undefined), adres QR liczymy sami z danych faktury (buildKsefQrUrl) —
// dzięki temu każdy punkt wysyłki daje ten sam wynik; null wymusza brak QR.
export function buildInvoicePdfBase64(inv,settings,ksefQrUrl){
  var qrUrlP=ksefQrUrl===undefined?buildKsefQrUrl(inv,settings||{}):Promise.resolve(ksefQrUrl);
  return qrUrlP.then(function(qrUrl){
    return Promise.all([invoiceQrDataUri(qrUrl),invoiceLogoSource()]).then(function(res){
      var html=buildInvoicePDFHtml(inv,settings||{},qrUrl,false,{qr:res[0],logo:res[1]});
      return htmlToPdfBase64(html);
    });
  }).then(function(b64){
    if(!b64)throw new Error("Nie udało się wygenerować PDF faktury.");
    return b64;
  });
}
// To samo jako File — do załączników w oknie maila (ScreenCRM).
export function buildInvoicePdfFile(inv,settings,ksefQrUrl){
  return buildInvoicePdfBase64(inv,settings,ksefQrUrl).then(function(b64){
    var bin=atob(b64),bytes=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
    return new File([bytes],invoicePdfFileName(inv),{type:"application/pdf"});
  });
}

// \u2500\u2500 EKRAN PO\u015aNIEDNI: AKCJE PO WYSTAWIENIU FAKTURY \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
function InvoiceDetailView(p){
  var [ksefBusy,setKsefBusy]=useState(false);
  var [ksefMsg,setKsefMsg]=useState(null);
  var [ksefErr,setKsefErr]=useState(null);
  var [mailBusy,setMailBusy]=useState(false);
  var [pdfBusy,setPdfBusy]=useState(false);
  var [mailMsg,setMailMsg]=useState(null);
  var [mailErr,setMailErr]=useState(null);
  var [mailModalOpen,setMailModalOpen]=useState(false);
  var [mailSubject,setMailSubject]=useState("");
  var [mailBodyText,setMailBodyText]=useState("");
  // Adresat maila — edytowalny, domyślnie aktualny e-mail klienta z CRM
  var [mailTo,setMailTo]=useState("");
  var [currentInv,setCurrentInv]=useState(p.invoice||{});
  // Korekty tej faktury (lista w widoku) + stan przycisku "Wystaw fakturę korygującą"
  var [corrections,setCorrections]=useState([]);
  var [corrBusy,setCorrBusy]=useState(false);
  var [corrErr,setCorrErr]=useState(null);
  useEffect(function(){
    if(!currentInv.id||!canCorrectInvoice(currentInv)){ setCorrections([]); return; }
    var alive=true;
    sbApi.getCorrectionsOf(currentInv.id).then(function(rows){ if(alive) setCorrections(rows||[]); })
      .catch(function(){ /* migracja 0070 jeszcze nie uruchomiona — brak listy korekt */ });
    return function(){ alive=false; };
  },[currentInv.id,currentInv.status]);
  // Oficjalny URL weryfikacji KSeF (Kod QR I). Liczony async z SHA-256 XML-a przy zmianie
  // faktury/statusu. Gdy faktura sie nie kwalifikuje (nie confirmed, brak xml, zakupowa/EKO/proforma)
  // helper zwraca null i QR znika z widoku i PDF-a.
  var [ksefQrUrl,setKsefQrUrl]=useState(null);
  useEffect(function(){
    var cancelled=false;
    buildKsefQrUrl(currentInv,p.settings||{}).then(function(url){
      if(!cancelled) setKsefQrUrl(url);
    });
    return function(){ cancelled=true; };
  },[currentInv.id,currentInv.ksef_status,currentInv.ksef_number,currentInv.ksef_invoice_hash,currentInv.doc_type,currentInv.issue_date]);

  var isIssued=currentInv.status==="issued";
  var isEko=currentInv.doc_type==="eko"||currentInv.doc_type===DOC_PROWIZJA; // bez KSeF
  var ksefOk=currentInv.ksef_status==="confirmed";
  var ksefSent=currentInv.ksef_status==="sent"||currentInv.ksef_status==="pending";
  var ksefError=currentInv.ksef_status==="error";

  // Auto-polling statusu KSeF co 10s gdy faktura jest w kolejce
  useEffect(function(){
    if(!ksefSent||!currentInv.id) return;
    var interval=setInterval(function(){
      sbApi.getInvoice(currentInv.id).then(function(fresh){
        if(!fresh) return;
        setCurrentInv(fresh);
        if(fresh.ksef_status==="confirmed"){
          setKsefMsg("✅ Potwierdzona w KSeF. Nr KSeF: "+(fresh.ksef_number||""));
          clearInterval(interval);
        }
      }).catch(function(){});
    },10000);
    return function(){ clearInterval(interval); };
  },[ksefSent,currentInv.id]);

  function refreshKsefStatus(){
    setKsefBusy(true); setKsefErr(null);
    ksefApi.openSession(currentInv.entity_id).then(function(sess){
      return ksefApi.checkStatus(currentInv.id, sess.accessToken, sess.baseUrl);
    }).then(function(res){
      if(res.ksefStatus==="confirmed") setKsefMsg("✅ Potwierdzona w KSeF. Nr KSeF: "+(res.ksefNumber||""));
      else setKsefMsg("⏳ Faktura nadal w kolejce KSeF. Spróbuj za chwilę.");
      return sbApi.getInvoice(currentInv.id);
    }).then(function(fresh){
      if(fresh) setCurrentInv(fresh);
    }).catch(function(e){
      setKsefErr(e.message||"Błąd sprawdzania statusu");
    }).finally(function(){ setKsefBusy(false); });
  }

  // Pobiera gotowy plik PDF (ten sam, który idzie w załączniku maila).
  function downloadPDF(){
    setPdfBusy(true);setMailErr(null);
    buildInvoicePdfBase64(currentInv,p.settings||{},ksefQrUrl).then(function(b64){
      var bin=atob(b64),bytes=new Uint8Array(bin.length);
      for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
      var url=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"}));
      var a=document.createElement("a");
      a.href=url;a.download=invoicePdfFileName(currentInv);
      document.body.appendChild(a);a.click();document.body.removeChild(a);
      setTimeout(function(){URL.revokeObjectURL(url);},60000);
    }).catch(function(e){
      setMailErr((e&&e.message)||"Nie uda\u0142o si\u0119 wygenerowa\u0107 PDF.");
    }).finally(function(){setPdfBusy(false);});
  }

  // Otwiera okno z podglądem/edycją treści maila przed wysyłką.
  // Adresat: buyer_email z faktury to snapshot z dnia wystawienia — jeśli klient ma
  // w CRM nowszy/poprawiony adres, podstawiamy go (pole "Do" i tak jest edytowalne).
  function openMailModal(){
    setMailErr(null); setMailMsg(null);
    // Tre\u015b\u0107 z szablonu "faktura" (Poczta \u2192 Szablony); bez wiersza w bazie dzia\u0142a domy\u015blna z kodu.
    // Pole tre\u015bci jest zwyk\u0142ym tekstem, wi\u0119c HTML szablonu zamieniamy na tekst.
    var due=currentInv.due_date?String(currentInv.due_date).split("-").reverse().join("."):"";
    var vars={
      numer:currentInv.number||"",kwota:fmtMoney(currentInv.total_gross),czesc:"",
      terminZdanie:due?"Termin p\u0142atno\u015bci: <b>"+due+"</b>.":"",
      sprzedawca:SELLER.shortName||"",podpis:""
    };
    setMailSubject((currentInv.doc_type==="korekta"?"Faktura korygująca ":"Faktura ")+(currentInv.number||""));
    setMailBodyText("");
    loadSystemTemplate("faktura").then(function(tpl){
      if(!tpl)return;
      setMailSubject(fillVars(tpl.subject,vars));
      setMailBodyText(bodyToText(dropEmptyParas(fillVars(tpl.body,vars))));
    });
    var snap=currentInv.buyer_email||"";
    setMailTo(snap);
    setMailModalOpen(true);
    if(currentInv.client_id){
      sbApi.getClients().then(function(list){
        var c=(list||[]).find(function(x){return String(x.id)===String(currentInv.client_id);});
        // Nadpisz tylko jeśli użytkownik nie zdążył już ręcznie zmienić pola
        if(c&&c.email) setMailTo(function(prev){return prev===snap?c.email:prev;});
      }).catch(function(){});
    }
  }

  // Wysyła fakturę mailem bezpośrednio z aplikacji, przez podłączoną skrzynkę Outlook (Microsoft Graph).
  // Wymaga wcześniejszego zalogowania w zakładce Poczta — tu tylko odświeżamy token w tle (silent).
  function sendInvoiceEmail(){
    var to=String(mailTo||"").trim();
    if(!to) return;
    setMailBusy(true); setMailErr(null); setMailMsg(null);
    var sigRef=null;
    mailGetActiveAccount().then(function(acc){
      if(!acc){
        var e=new Error("Zaloguj si\u0119 do poczty (zak\u0142adka Poczta), a potem spr\u00f3buj ponownie.");
        e.code="MS_NO_ACCOUNT"; throw e;
      }
      return loadMailSignature(acc);
    }).then(function(sig){
      sigRef=sig;
      return Promise.all([mailGetToken(),signatureAttachment(sig)]);
    }).then(function(res){
      var token=res[0];
      return buildInvoicePdfBase64(currentInv,p.settings||{},ksefQrUrl).then(function(b64){
      var atts=[{
        "@odata.type":"#microsoft.graph.fileAttachment",
        name:invoicePdfFileName(currentInv),
        contentType:"application/pdf",
        contentBytes:b64
      }];
      if(res[1])atts.push(res[1]);
      // Podpis z Poczta \u2192 Ustawienia doklejany do ka\u017cdego maila
      var message={
        subject:mailSubject||((currentInv.doc_type==="korekta"?"Faktura korygująca ":"Faktura ")+(currentInv.number||"")),
        body:{contentType:"HTML",content:appendSignature(mailBodyText||"",sigRef)},
        toRecipients:[{emailAddress:{address:to}}],
        attachments:atts
      };
      return mailFetch("https://graph.microsoft.com/v1.0/me/sendMail",{
        method:"POST",
        headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({message:message,saveToSentItems:true})
      });
      });
    }).then(function(r){
      if(!r.ok){
        return r.json().catch(function(){return{};}).then(function(e){
          throw new Error(e.error&&e.error.message?e.error.message:"B\u0142\u0105d wysy\u0142ki ("+r.status+")");
        });
      }
      setMailModalOpen(false);
      // Znacznik wysylki do klienta (invoices.sent_at, migracja 0054) — widoczny tez w karcie deala
      var sentAt=new Date().toISOString();
      setCurrentInv(function(ci){return Object.assign({},ci,{sent_at:sentAt});});
      sbApi.updateInvoice(currentInv.id,{sent_at:sentAt}).catch(function(e){console.error("[invoice] sent_at (migracja 0054?)",e);});
      setMailMsg("\u2705 Faktura wys\u0142ana na "+to);
    }).catch(function(e){
      if(e&&e.code==="MS_NO_ACCOUNT") setMailErr(e.message);
      else if(e&&e.code==="MS_INTERACTION_REQUIRED") setMailErr("Sesja poczty wygas\u0142a \u2014 zaloguj si\u0119 ponownie w zak\u0142adce Poczta.");
      else setMailErr(e.message||"Nieznany b\u0142\u0105d wysy\u0142ki");
    }).finally(function(){ setMailBusy(false); });
  }

  // Wystaw fakturę korygującą: pobieramy ŚWIEŻY stan faktury (z pozycjami) i jej dotychczasowych korekt —
  // punktem wyjścia "przed" jest ostatnia obowiązująca korekta albo sama faktura pierwotna.
  function startCorrection(){
    setCorrBusy(true); setCorrErr(null);
    Promise.all([sbApi.getInvoice(currentInv.id),sbApi.getCorrectionsOf(currentInv.id)]).then(function(res){
      var orig=res[0]||currentInv;
      if(!canCorrectInvoice(orig)) throw new Error("Tej faktury nie można skorygować.");
      if(orig.ksef_status==="sent"||orig.ksef_status==="pending")
        throw new Error("Faktura czeka na potwierdzenie w KSeF — wystaw korektę po jej potwierdzeniu.");
      var prev=(res[1]||[])[0]||null;
      p.onCorrect(buildCorrectionDraft(orig,prev));
    }).catch(function(e){
      var m=String(e&&e.message||"");
      setCorrErr(/corrects_invoice_id|correction_/.test(m)
        ?"Baza nie ma jeszcze pól korekt — uruchom migrację 0070_invoice_corrections.sql w Supabase (SQL Editor)."
        :(m||"Nie udało się przygotować korekty"));
    }).finally(function(){ setCorrBusy(false); });
  }

  function sendToKsef(){
    setKsefBusy(true); setKsefErr(null); setKsefMsg(null);
    ksefApi.openSession(currentInv.entity_id)
      .then(function(sess){
        return ksefApi.sendInvoice(currentInv.id,sess.accessToken,sess.baseUrl);
      })
      .then(function(res){
        setKsefMsg(res.ksefStatus==="confirmed"
          ?"\u2705 Potwierdzona w KSeF. Nr KSeF: "+(res.ksefNumber||"")
          :"\u23F3 Faktura w kolejce KSeF (status od\u015bwie\u017cy si\u0119 automatycznie)");
        sbApi.getInvoice(currentInv.id).then(function(fresh){
          if(fresh) setCurrentInv(fresh);
        });
      })
      .catch(function(e){ setKsefErr(e.message||"B\u0142\u0105d wys\u0142ki do KSeF"); })
      .finally(function(){ setKsefBusy(false); });
  }

  var ksefStatusLabel=ksefOk?"\u2705 Potwierdzona w KSeF"
    :ksefSent?"\u23F3 W kolejce KSeF"
    :ksefError?"\u26A0\uFE0F B\u0142\u0105d KSeF"
    :"\u26AA Nie wys\u0142ano do KSeF";
  var ksefStatusColor=ksefOk?"var(--gr)":ksefSent?"var(--amber)":ksefError?"var(--red)":"var(--t3)";

  return ce("div",{style:{maxWidth:720,margin:"0 auto",paddingBottom:40}},
    // Nag\u0142\u00f3wek
    ce("div",{style:{display:"flex",alignItems:"center",gap:12,marginBottom:24}},
      ce("button",{onClick:p.onClose,style:Object.assign({},btnSecondary,{padding:"7px 12px"})},
        "\u2190 Lista faktur"),
      ce("div",{style:{flex:1}},
        ce("h2",{style:{margin:0,fontSize:20,fontWeight:800,color:"var(--t1)"}},currentInv.number||"Faktura"),
        ce("div",{style:{fontSize:13,color:"var(--t3)",marginTop:2}},
          (currentInv.buyer_name||"\u2014")+" \u2022 "+fmtDate(currentInv.issue_date)+" \u2022 "+fmtMoney(currentInv.total_gross))
      ),
      ce("button",{onClick:p.onEdit,style:btnSecondary},"\u270F\uFE0F Edytuj")
    ),
    // Baner: faktura wystawiona (opcja szkicu została usunięta z workflow)
    ce("div",{style:{background:"var(--grl)",border:"1px solid var(--gr)",borderRadius:12,
        padding:"14px 18px",marginBottom:20,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:24}},"\u2705"),
        ce("div",null,
          ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--gr)"}},currentInv.doc_type==="korekta"?"Faktura korygująca wystawiona":"Faktura wystawiona"),
          ce("div",{style:{fontSize:12,color:"var(--grd)",marginTop:2}},
            currentInv.doc_type==="korekta"&&currentInv.correction_original&&currentInv.correction_original.original
              ?("Do faktury nr "+(currentInv.correction_original.original.number||"")+" z dnia "+fmtDate(currentInv.correction_original.original.issue_date)
                +(currentInv.correction_reason?" \u2022 przyczyna: "+currentInv.correction_reason:"")+". Pobierz PDF, wyślij klientowi i wyślij do KSeF.")
              :"Pobierz PDF i wy\u015blij klientowi, nast\u0119pnie wy\u015blij do KSeF.")
        )
      ),
    // Podgl\u0105d faktury \u2014 renderowany od razu, bez potrzeby pobierania PDF.
    // Link do oficjalnego widoku w KSeF zosta\u0142 wycofany \u2014 dop\u00f3ki nie naprawimy
    // niezgodno\u015bci hasha w kodzie QR, portal MF i tak zg\u0142asza "nie znaleziono",
    // wi\u0119c tylko wprowadza\u0142 w b\u0142\u0105d. Trzeci parametr (true) w\u0142\u0105cza tryb podgl\u0105du:
    // puste pola (numer konta, uwagi) pokazuj\u0105 wyra\u017any placeholder zamiast znika\u0107 bez
    // \u015bladu \u2014 tylko tutaj, w PDF-ie wysy\u0142anym do klienta puste pola nadal si\u0119 chowaj\u0105.
    ce("div",{style:Object.assign({},card,{marginBottom:16,padding:0,overflow:"hidden"})},
      ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",letterSpacing:"0.08em",
        textTransform:"uppercase",padding:"14px 18px 0"}},"Podgl\u0105d"),
      ce("iframe",{
        title:"Podgl\u0105d faktury",
        srcDoc:buildInvoicePDFHtml(currentInv,p.settings||{},ksefQrUrl,true),
        style:{width:"100%",height:640,border:"none",marginTop:10}
      })
    ),
    // Akcje
    ce("div",{style:Object.assign({},card,{marginBottom:16})},
      ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",letterSpacing:"0.08em",
        textTransform:"uppercase",marginBottom:14}},"Akcje"),
      ce("div",{style:{display:"flex",gap:10,marginBottom:10,flexWrap:"wrap"}},
        ce("button",{onClick:downloadPDF,disabled:pdfBusy,
          style:{opacity:pdfBusy?0.6:1,flex:1,display:"flex",alignItems:"center",justifyContent:"center",gap:8,
            padding:"14px 18px",borderRadius:10,border:"2px solid var(--violet)",
            background:"var(--violet)",color:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600}},
          (pdfBusy?"Generuj\u0119 PDF\u2026":"\uD83D\uDCC4 Pobierz PDF")),
        currentInv.buyer_email&&ce("button",{
          onClick:function(){
            var mailto="mailto:"+encodeURIComponent(currentInv.buyer_email)
              +"?subject="+encodeURIComponent("Faktura "+(currentInv.number||""))
              +"&body="+encodeURIComponent("Dzie\u0144 dobry,\n\nW za\u0142\u0105czeniu przesy\u0142am faktur\u0119 nr "
                +(currentInv.number||"")+" na kwot\u0119 "+fmtMoney(currentInv.total_gross)
                +".\n\nPozdrawiam serdecznie,\n"+(SELLER.signature||""));
            window.open(mailto);
          },
          style:{display:"flex",alignItems:"center",justifyContent:"center",gap:8,
            padding:"14px 18px",borderRadius:10,border:"1px solid var(--bd2)",
            background:"var(--bg)",color:"var(--t2)",cursor:"pointer",fontSize:13,fontWeight:500}},
          "\uD83D\uDCE7 Otw\u00f3rz w poczcie"),
        (currentInv.buyer_email||currentInv.client_id)&&ce("button",{
          onClick:openMailModal,
          disabled:mailBusy,
          style:{display:"flex",alignItems:"center",justifyContent:"center",gap:8,
            padding:"14px 18px",borderRadius:10,border:"1px solid var(--violet)",
            background:mailBusy?"var(--bg2)":"var(--bg)",color:"var(--violet)",
            cursor:mailBusy?"not-allowed":"pointer",fontSize:13,fontWeight:600}},
          mailBusy?"\u23F3 Wysy\u0142am...":"\uD83D\uDCE4 Wy\u015blij mailem")
      ),
      mailMsg&&ce("div",{style:{marginBottom:10,padding:"8px 12px",background:"var(--grl)",
        borderRadius:8,fontSize:12,color:"var(--gr)"}},mailMsg),
      mailErr&&ce("div",{style:{marginBottom:10,padding:"8px 12px",background:"var(--red-l)",
        borderRadius:8,fontSize:12,color:"var(--red)"}},"\u26A0\uFE0F "+mailErr),
      ce("div",{style:{height:1,background:"var(--bd2)",margin:"14px 0"}}),
      // KSeF (ukryty dla dok. EKO)
      !isEko&&ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:10}},
        ce("div",null,
          ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)",marginBottom:3}},"Status KSeF"),
          ce("div",{style:{fontSize:12,color:ksefStatusColor,fontWeight:500}},ksefStatusLabel),
          currentInv.ksef_number&&ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:2}},
            (ksefOk?"Nr KSeF: ":"Nr sesji KSeF: ")+currentInv.ksef_number),
          // Powód odrzucenia zapisany przez funkcję ksef-send / ksef-status
          ksefError&&currentInv.ksef_error&&ce("div",{style:{fontSize:12,color:"var(--red)",marginTop:6,maxWidth:520,lineHeight:1.4,wordBreak:"break-word"}},
            "Powód: "+currentInv.ksef_error)
        ),
        !ksefOk&&isIssued&&ce("button",{
          onClick:sendToKsef,
          disabled:ksefBusy||ksefSent,
          style:Object.assign({},ksefBusy||ksefSent
            ?{border:"1px solid var(--bd2)",background:"var(--bg2)",color:"var(--t3)",cursor:"not-allowed"}
            :{border:"none",background:"var(--violet)",color:"var(--bg)",cursor:"pointer"},
            {borderRadius:9,padding:"10px 20px",fontSize:13,fontWeight:600})},
          ksefBusy?"\u23F3 Wysy\u0142am...":ksefSent?"\u23F3 W kolejce...":"\uD83D\uDCE4 Wy\u015blij do KSeF"),
        ksefSent&&ce("button",{onClick:refreshKsefStatus,disabled:ksefBusy,
          style:{marginTop:6,padding:"7px 14px",borderRadius:8,border:"1px solid var(--bd2)",
            background:"var(--bg)",color:"var(--t2)",cursor:"pointer",fontSize:12,fontWeight:500}},
          "\uD83D\uDD04 Sprawdź status KSeF")
      ),
      ksefMsg&&ce("div",{style:{marginTop:10,padding:"8px 12px",background:"var(--grl)",
        borderRadius:8,fontSize:12,color:"var(--gr)"}},ksefMsg),
      ksefErr&&ce("div",{style:{marginTop:10,padding:"8px 12px",background:"var(--red-l)",
        borderRadius:8,fontSize:12,color:"var(--red)"}},"\u26A0\uFE0F "+ksefErr),
      // Korekta faktury (także wysłanej do KSeF) — osobny dokument z odniesieniem do faktury pierwotnej
      canCorrectInvoice(currentInv)&&ce("div",{style:{height:1,background:"var(--bd2)",margin:"14px 0"}}),
      canCorrectInvoice(currentInv)&&ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:10}},
        ce("div",{style:{flex:1,minWidth:200}},
          ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)",marginBottom:3}},"Korekta faktury"),
          ce("div",{style:{fontSize:12,color:"var(--t3)"}},
            ksefOk?"Faktura jest w KSeF \u2014 błędy poprawia się fakturą korygującą (ta faktura pozostaje bez zmian)."
              :"Faktura korygująca z odniesieniem do tej faktury.")),
        ce("button",{onClick:startCorrection,disabled:corrBusy||ksefSent,
          title:ksefSent?"Poczekaj na potwierdzenie faktury w KSeF":"",
          style:Object.assign({},corrBusy||ksefSent
            ?{border:"1px solid var(--bd2)",background:"var(--bg2)",color:"var(--t3)",cursor:"not-allowed"}
            :{border:"1px solid var(--pink)",background:"var(--bg)",color:"var(--pink)",cursor:"pointer"},
            {borderRadius:9,padding:"10px 20px",fontSize:13,fontWeight:600})},
          corrBusy?"\u23F3 Przygotowuję...":"\u21A9\uFE0F Wystaw fakturę korygującą")
      ),
      corrErr&&ce("div",{style:{marginTop:10,padding:"8px 12px",background:"var(--red-l)",
        borderRadius:8,fontSize:12,color:"var(--red)"}},"\u26A0\uFE0F "+corrErr),
      corrections.length>0&&ce("div",{style:{marginTop:12}},
        ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",letterSpacing:"0.06em",textTransform:"uppercase",marginBottom:6}},"Korekty tej faktury"),
        corrections.map(function(c){
          return ce("div",{key:c.id,style:{display:"flex",justifyContent:"space-between",gap:10,fontSize:12,color:"var(--t2)",padding:"4px 0",borderTop:"1px solid var(--bd3)"}},
            ce("span",null,(c.number||"\u2014")+" \u2022 "+fmtDate(c.issue_date)+(c.ksef_status==="confirmed"?" \u2022 \u2705 KSeF":c.ksef_status==="sent"?" \u2022 \u23F3 KSeF":"")),
            ce("span",{style:{fontWeight:600,color:(+c.total_gross||0)<0?"var(--red)":"var(--t1)"}},fmtMoney(c.total_gross)));
        })
      )
    ),
    // Modal: podgląd / edycja treści maila przed wysyłką faktury
    mailModalOpen&&ce("div",{
      onClick:function(){ if(!mailBusy) setMailModalOpen(false); },
      style:{position:"fixed",top:0,left:0,right:0,bottom:0,zIndex:200,
        background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}
    },
      ce("div",{
        onClick:function(e){ e.stopPropagation(); },
        style:{background:"var(--bg)",borderRadius:16,padding:22,width:"100%",maxWidth:520,
          maxHeight:"90vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.3)"}
      },
        ce("div",{style:{fontSize:16,fontWeight:800,color:"var(--t1)",marginBottom:4}},
          "\uD83D\uDCE4 Wy\u015blij faktur\u0119 mailem"),
        ce("label",{style:label},"Do"),
        ce("input",{type:"email",value:mailTo,onChange:function(e){setMailTo(e.target.value);},
          style:Object.assign({},inp,{marginBottom:mailTo.trim()!==(currentInv.buyer_email||"")?4:14})}),
        mailTo.trim()!==(currentInv.buyer_email||"")&&ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:14}},
          "Adres zapisany przy wystawieniu faktury: "+(currentInv.buyer_email||"\u2014")),
        ce("label",{style:label},"Temat"),
        ce("input",{value:mailSubject,onChange:function(e){setMailSubject(e.target.value);},
          style:Object.assign({},inp,{marginBottom:14})}),
        ce("label",{style:label},"Tre\u015b\u0107"),
        ce("textarea",{value:mailBodyText,onChange:function(e){setMailBodyText(e.target.value);},
          style:Object.assign({},inp,{minHeight:160,resize:"vertical",marginBottom:6})}),
        ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:16}},
          "Za\u0142\u0105cznik: faktura w formacie PDF."),
        mailErr&&ce("div",{style:{marginBottom:14,padding:"8px 12px",background:"var(--red-l)",
          borderRadius:8,fontSize:12,color:"var(--red)"}},"\u26A0\uFE0F "+mailErr),
        ce("div",{style:{display:"flex",gap:10,justifyContent:"flex-end"}},
          ce("button",{onClick:function(){setMailModalOpen(false);},disabled:mailBusy,
            style:btnSecondary},"Anuluj"),
          ce("button",{onClick:sendInvoiceEmail,disabled:mailBusy||!mailSubject.trim()||!mailTo.trim(),
            style:Object.assign({},btnPrimary,mailBusy?{opacity:0.6,cursor:"not-allowed"}:{})},
            mailBusy?"\u23F3 Wysy\u0142am...":"\uD83D\uDCE4 Wy\u015blij")
        )
      )
    )
  );
}

export function ScreenInvoices(p){
  var [view,setView]=useState("list");       // list | editor | settings
  var [invoices,setInvoices]=useState([]);
  var [settings,setSettings]=useState(null);
  var [entities,setEntities]=useState([]);   // multi-podmiot
  var [activeEntityId,setActiveEntityId]=useState(function(){
    try{ return localStorage.getItem("pd_active_entity")||"all"; }catch(e){ return "all"; }
  });
  function changeEntity(id){
    setActiveEntityId(id);
    try{ localStorage.setItem("pd_active_entity",id); }catch(e){}
  }
  var [editInv,setEditInv]=useState(null);   // null = now
  var [detailInv,setDetailInv]=useState(null); // faktura po zapisaniu
  var [clientsAll,setClientsAll]=useState([]);
  var [dealsAll,setDealsAll]=useState([]);
  var [loading,setLoading]=useState(true);
  var [err,setErr]=useState(null);
  var [viewBusyId,setViewBusyId]=useState(null);

  function invoiceNavigate(nextView){
    setView(nextView);
    try { window.history.pushState({pdInvoices:true,view:nextView}, "", window.location.href); } catch(e) {}
  }
  useEffect(function(){
    function onPop(ev){
      if(!ev.state||!ev.state.pdInvoices){ setView("list"); return; }
      setView(ev.state.view||"list");
    }
    window.addEventListener("popstate",onPop);
    return function(){window.removeEventListener("popstate",onPop);};
  },[]);

  // Ładuj faktury i ustawienia
  useEffect(function(){
    Promise.all([sbApi.getInvoices(), sbApi.getInvoiceSettings(), sbApi.getClients(), sbApi.getDeals(), sbApi.getEntities()])
      .then(function(results){
        setInvoices(results[0]||[]);
        setSettings(results[1]||{});
        setClientsAll(results[2]||[]);
        setDealsAll(results[3]||[]);
        setEntities(results[4]||[]);
        setLoading(false);
        // Zestawienia prowizji dla polecających: dopisz/uaktualnij wg aktualnych zleceń i opłaconych FV 50%
        syncReferralStatements({invoices:results[0]||[],deals:results[3]||[],clients:results[2]||[],entities:results[4]||[]})
          .then(function(changed){if(changed)return sbApi.getInvoices().then(function(d){setInvoices(d||[]);});})
          .catch(function(e){console.error("[prowizje] synchronizacja zestawień",e);});
        // Faktura przygotowana w karcie deala ("Wystaw drugie 50%") — edytor jak przy Duplikuj
        if(p.prefill){ setEditInv(p.prefill); invoiceNavigate("editor"); if(p.onPrefillUsed)p.onPrefillUsed(); }
      })
      .catch(function(e){
        setErr(e.message||"Błąd ładowania");
        setLoading(false);
      });
  },[]);

  // Podmiot aktywny: przy "all" nowa faktura uzywa podmiotu domyslnego.
  var defaultEntity=entities.filter(function(e){return e.is_default;})[0]||entities[0]||null;
  var activeEntity=(activeEntityId==="all")
    ? defaultEntity
    : (entities.filter(function(e){return e.id===activeEntityId;})[0]||defaultEntity);
  function reloadEntities(){
    return sbApi.getEntities().then(function(rows){ setEntities(rows||[]); return rows||[]; });
  }

  function openNew(dir){
    // Jeśli brak danych sprzedawcy w aktywnym podmiocie — wymuś najpierw konfigurację
    var sellerReady=(activeEntity&&activeEntity.name)||(settings&&settings.seller_name);
    if(!sellerReady){
      invoiceNavigate("settings");
      return;
    }
    // dir przychodzi z aktywnej zakładki listy (Przychody/Wydatki) — dzięki temu
    // "+ Nowy wydatek" od razu otwiera edytor z direction="zakup", zamiast zawsze
    // domyślnego "sprzedaz" wewnątrz InvoiceEditor.
    setEditInv(dir==="zakup"?{direction:"zakup"}:null);
    invoiceNavigate("editor");
  }
  // Pobiera pełny rekord (z invoice_items) przed otwarciem edytora — wiersz z listy
  // (sbApi.getInvoices()) NIE zawiera pozycji, więc bez tego edytor startowałby z pustą
  // listą pozycji i zapis zastąpiłby prawdziwe pozycje jedną pustą (zerując sumy faktury).
  function openEdit(inv){
    setViewBusyId(inv.id);
    sbApi.getInvoice(inv.id)
      .then(function(full){
        setEditInv(full||inv);
        invoiceNavigate("editor");
      })
      .catch(function(e){ alert("B\u0142\u0105d wczytywania faktury do edycji: "+(e.message||e)); })
      .finally(function(){ setViewBusyId(null); });
  }
  function openSettings(){ invoiceNavigate("settings"); }

  function onSaved(result){
    sbApi.getInvoices().then(function(data){ setInvoices(data||[]); });
    sbApi.getInvoice(result.id).then(function(full){
      setDetailInv(full||result); invoiceNavigate("detail");
    }).catch(function(){ setDetailInv(result); invoiceNavigate("detail"); });
  }
  function onSettingsSaved(newSettings){
    setSettings(newSettings);
    invoiceNavigate("list");
  }
  function onDelete(inv){
    var id=(inv&&typeof inv==="object")?inv.id:inv; // zgodność wsteczna, gdyby ktoś wywołał z samym id
    // Cofnięcie numeru do licznika jest bezpieczne WYŁĄCZNIE gdy:
    //  1) faktura nigdy nie trafiła do KSeF (numer nie "wyszedł" na zewnątrz),
    //  2) numer faktycznie pochodzi z naszego licznika — nie dotyczy zwykłych faktur
    //     zakupowych, tam numer nadaje dostawca (patrz isRealPurchaseDoc w save()),
    //  3) to najświeżej wystawiona faktura w swojej grupie licznika
    //     (entity_id, doc_type, period) — inaczej cofnięcie mogłoby przydzielić
    //     ten sam numer dwóm różnym fakturom, gdyby usunięto starszą z grupy.
    var reclaim=null;
    if(inv&&typeof inv==="object"&&!inv.ksef_number&&inv.doc_type&&inv.entity_id
       &&!(inv.direction==="zakup"&&inv.doc_type!=="proforma"&&inv.doc_type!=="eko")){
      var ent2=entities.filter(function(e){return e.id===inv.entity_id;})[0];
      var reset2=ent2?ent2.numbering_reset:"monthly";
      var period2=periodKey(reset2,inv.issue_date||inv.created_at);
      var isNewest=!invoices.some(function(x){
        return x.id!==inv.id&&x.entity_id===inv.entity_id&&x.doc_type===inv.doc_type
          &&periodKey(reset2,x.issue_date||x.created_at)===period2
          &&(x.created_at||"")>(inv.created_at||"");
      });
      if(isNewest) reclaim={docType:inv.doc_type,period:period2,entityId:inv.entity_id};
    }
    sbApi.deleteInvoice(id)
      .then(function(){
        if(inv&&typeof inv==="object"&&inv.doc_file_path) sbApi.deleteInvoiceDoc(inv.doc_file_path).catch(function(e){console.error("[invoice] usuwanie dokumentu",e);});
        setInvoices(function(prev){return prev.filter(function(i){return i.id!==id;});});
        if(reclaim) sbApi.decrementInvoiceCounter(reclaim.docType,reclaim.period,reclaim.entityId).catch(function(){});
      })
      .catch(function(e){ alert("B\u0142\u0105d usuwania: "+e.message); });
  }
  // Duplikuj fakturę: pobiera pełny rekord (z pozycjami), zdejmuje id/numer/status/daty/
  // dane KSeF i otwiera edytor tak jak dla nowej faktury — InvoiceEditor rozpozna brak
  // id jako isNew i przy zapisie nada świeży numer oraz dzisiejsze daty (issue/sale/due),
  // a resztę (nabywca, pozycje, forma płatności) przepisze 1:1 z oryginału.
  function onDuplicate(inv){
    setViewBusyId(inv.id);
    sbApi.getInvoice(inv.id)
      .then(function(full){
        var src=full||inv;
        var itemsCopy=(src.invoice_items||[]).map(function(it){
          return {
            position:it.position, name:it.name, quantity:it.quantity,
            unit:it.unit, unit_net:it.unit_net, vat_rate:it.vat_rate,
            line_net:it.line_net, line_vat:it.line_vat, line_gross:it.line_gross,
            pkwiu:it.pkwiu||""
          };
        });
        setEditInv({
          doc_type:src.doc_type, direction:invDirection(src), payment_method:src.payment_method, kasowa:src.kasowa,
          notes:src.notes, client_id:src.client_id, deal_id:src.deal_id,
          buyer_name:src.buyer_name, buyer_nip:src.buyer_nip,
          buyer_address:src.buyer_address, buyer_postal:src.buyer_postal,
          buyer_city:src.buyer_city, buyer_email:src.buyer_email,
          seller_snapshot:src.seller_snapshot, entity_id:src.entity_id,
          invoice_items:itemsCopy
        });
        invoiceNavigate("editor");
      })
      .catch(function(e){ alert("B\u0142\u0105d wczytywania faktury do duplikacji: "+(e.message||e)); })
      .finally(function(){ setViewBusyId(null); });
  }

  // Dodaj sprzedawcę z faktury zakupowej do kontrahentów i podepnij do faktury (contact_id).
  // Gdy kontrahent o tym NIP już istnieje, tylko go podpinamy (bez duplikatu).
  function onAddContact(inv){
    var snap=inv.seller_snapshot||{};
    var useSnap=!!(snap.name||snap.nip);
    var name=((useSnap?snap.name:inv.buyer_name)||"").trim();
    var nip=((useSnap?snap.nip:inv.buyer_nip)||"").replace(/[\s\-]/g,"");
    if(!name&&!nip){ alert("Brak danych sprzedawcy na tej fakturze."); return; }
    function link(cid){
      return sbApi.updateInvoice(inv.id,{contact_id:cid}).then(function(){
        setInvoices(function(prev){return prev.map(function(x){return x.id===inv.id?Object.assign({},x,{contact_id:cid}):x;});});
      });
    }
    sbApi.getContacts().then(function(rows){
      var ex=nip&&(rows||[]).find(function(c){return (c.nip||"").replace(/[\s\-]/g,"")===nip;});
      if(ex){
        return link(ex.id).then(function(){ alert("Kontakt „"+ex.name+"” już istnieje — powiązano z nim fakturę."); });
      }
      return sbApi.addContact({
        kind: nip?"firma":"osoba", role:"producent",
        name:name||nip, nip:nip,
        street:((useSnap?snap.address:inv.buyer_address)||"").trim(),
        postal:((useSnap?snap.postal:inv.buyer_postal)||"").trim(),
        city:((useSnap?snap.city:inv.buyer_city)||"").trim(),
        email:((useSnap?snap.email:inv.buyer_email)||"").trim(),
        phone:((useSnap?snap.phone:"")||"").trim(),
        default_vat:23, default_payment_days:14, tags:[]
      }).then(function(data){
        var cid=data&&data[0]?data[0].id:null;
        if(!cid) throw new Error("nie udało się utworzyć kontaktu");
        return link(cid).then(function(){ alert("Dodano kontakt „"+(name||nip)+"” (zakładka Kontakty)."); });
      });
    }).catch(function(e){ alert("Błąd dodawania kontaktu: "+(e.message||e)); });
  }

  // Brak ustawień — banner informacyjny
  var settingsEmpty=!(activeEntity&&activeEntity.name)&&!(settings&&settings.seller_name);

  return ce("div",{style:{padding:"0 4px"}},

    loading&&ce("div",{style:{textAlign:"center",padding:"60px 0",color:"var(--t3)"}},"\u23F3 Ładowanie..."),
    err&&ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:10,padding:"14px",fontSize:13,color:"var(--red)",marginBottom:16}},"\u26A0\uFE0F "+err),

    // Lista pozostaje zamontowana także podczas podglądu/edycji. Dzięki temu
    // powrót do niej zachowuje zakładkę Wydatki, wyszukiwarkę, okres i wszystkie
    // zaznaczone filtry — dokładnie tak, jak w poprzednim ekranie.
    !loading&&ce("div",{style:{display:view==="list"?"block":"none"}},
      settingsEmpty&&ce("div",{style:{background:"var(--amber-l)",border:"1px solid var(--amber)",borderRadius:12,padding:"12px 16px",marginBottom:16,fontSize:13,color:"var(--amber)",display:"flex",alignItems:"center",gap:10}},
        ce("span",{style:{fontSize:18}},"\u26A0\uFE0F"),
        ce("span",null,"Uzupełnij dane sprzedawcy przed wystawieniem pierwszej faktury. "),
        ce("button",{onClick:openSettings,style:Object.assign({},btnSecondary,{fontSize:12,padding:"5px 10px",marginLeft:4})},"Ustawienia")
      ),
      ce(InvoiceList,{
        invoices:invoices, viewBusyId:viewBusyId,
        clients:clientsAll, deals:dealsAll,
        // Przypisanie faktury kosztowej do zlecenia. Optymistycznie w UI, z cofnieciem
        // przy bledzie — tak samo jak zmiana statusu platnosci nizej.
        onAssignDeal:function(inv,newDealId){
          var prev=inv.deal_id||null;
          setInvoices(function(list){return list.map(function(x){
            return x.id===inv.id?Object.assign({},x,{deal_id:newDealId}):x;
          });});
          return sbApi.updateInvoice(inv.id,{deal_id:newDealId}).catch(function(e){
            setInvoices(function(list){return list.map(function(x){
              return x.id===inv.id?Object.assign({},x,{deal_id:prev}):x;
            });});
            throw e;
          });
        },
        entities:entities, activeEntityId:activeEntityId, onEntityChange:changeEntity,
        onNew:openNew, onEdit:openEdit, onSettings:openSettings, onDelete:onDelete, onDuplicate:onDuplicate, onAddContact:onAddContact,
        onSynced:function(){ sbApi.getInvoices().then(function(data){ setInvoices(data||[]); }); },
        onChangePayStatus:function(inv,newStatus,newAmount){
          // Uogólniony handler zmiany statusu płatności — zasila menu "Zapłacono"
          // (Wystawiona/Opłacona/Częściowo opł./Odrzucona/Wysłana), zastępuje dawny
          // checkbox onTogglePaid. `paid` (bool) trzymamy zsynchronizowane z
          // payment_status="paid" dla wstecznej zgodności ze starym schematem.
          var amount=+(newAmount)||0;
          var isPaid=newStatus==="paid";
          var prevPatch={paid:inv.paid,paid_amount:inv.paid_amount||0,payment_status:inv.payment_status||"unpaid"};
          setInvoices(function(prev){return prev.map(function(x){return x.id===inv.id?Object.assign({},x,{paid:isPaid,paid_amount:amount,payment_status:newStatus}):x;});});
          // Kolumna `paid` nie jest w żadnej migracji (mogła powstać ręcznie) — gdy jej brak,
          // zapis całego patcha padał i zmiana statusu cofała się po cichu. Wtedy ponawiamy
          // bez `paid` (źródłem prawdy jest payment_status).
          sbApi.updateInvoice(inv.id,{paid:isPaid,paid_amount:amount,payment_status:newStatus}).catch(function(e){
            var msg=String((e&&e.message)||e).replace(/paid_amount/g,"");
            if(/\bpaid\b/.test(msg)){
              return sbApi.updateInvoice(inv.id,{paid_amount:amount,payment_status:newStatus});
            }
            throw e;
          }).then(function(){
            // Opłacenie FV 50% dopisuje polecenie do zestawienia prowizji (błąd synchronizacji nie cofa płatności)
            syncReferralStatements().then(function(changed){
              if(changed)return sbApi.getInvoices().then(function(d){setInvoices(d||[]);});
            }).catch(function(e){console.error("[prowizje] synchronizacja zestawień",e);});
          },function(e){
            setInvoices(function(prev){return prev.map(function(x){return x.id===inv.id?Object.assign({},x,prevPatch):x;});});
            alert("Nie udało się zmienić statusu płatności: "+((e&&e.message)||e));
          });
        },
        onToggleApproved:function(inv,val){
          setInvoices(function(prev){return prev.map(function(x){return x.id===inv.id?Object.assign({},x,{approved:val}):x;});});
          sbApi.updateInvoice(inv.id,{approved:val}).catch(function(){
            setInvoices(function(prev){return prev.map(function(x){return x.id===inv.id?Object.assign({},x,{approved:!val}):x;});});
          });
        },
        onView:function(inv){
          setViewBusyId(inv.id);
          sbApi.getInvoice(inv.id)
            .then(function(full){
              setDetailInv(full||inv);
              invoiceNavigate("detail");
            })
            .catch(function(e){ alert("B\u0142\u0105d wczytywania faktury: "+(e.message||e)); })
            .finally(function(){ setViewBusyId(null); });
        }
      })
    ),

    !loading&&view==="detail"&&detailInv&&ce(InvoiceDetailView,{
      invoice:detailInv,
      settings:settings||{},
      onEdit:function(){ setEditInv(detailInv); invoiceNavigate("editor"); },
      onCorrect:function(draft){ setEditInv(draft); invoiceNavigate("editor"); },
      onClose:function(){invoiceNavigate("list");}
    }),

    !loading&&view==="editor"&&ce(InvoiceEditor,{
      // Edycja/duplikat istniejacej faktury -> uzyj JEJ podmiotu; nowa -> aktywny podmiot.
      invoice:editInv, settings:settings||{},
      entity:((editInv&&editInv.entity_id)?(entities.filter(function(e){return e.id===editInv.entity_id;})[0]||activeEntity):activeEntity)||{},
      clients:clientsAll, deals:dealsAll,
      onSave:onSaved,
      onClose:function(){invoiceNavigate("list");}
    }),

    !loading&&view==="settings"&&ce(InvoiceSettings,{
      settings:settings||{},
      entities:entities, activeEntityId:activeEntityId,
      onEntitiesChange:reloadEntities,
      onSaved:onSettingsSaved,
      onClose:function(){invoiceNavigate("list");}
    })
  );
}

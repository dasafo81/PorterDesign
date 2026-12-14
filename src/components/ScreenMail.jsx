import React, { useState, useRef, useEffect } from 'react';
import { roundTo10, buildOfferPDFHtml, buildOfferDetailRows, resolvePDFAssets, persistOfferFromRows, SELLER } from '../constants/data.js';
import { buildSimplifiedRows, buildSimplifiedPDFHtmlFromRows, htmlToPdfBase64 } from '../lib/pdf.js';
import { mailLogin, mailConnectCustom, mailLogout, mailGetToken, mailGetActiveAccount, mailFetch, getMailProvider, mailAuthIssue } from '../lib/mailClient.js';
import { consumeBrokerCallback, brokerTokenRetry } from '../lib/oauthBroker.js';
import { sbApi } from '../lib/supabase.js';
import { guessMailServers } from '../lib/imapApi.js';
import { fillTemplate, RichTextEditor } from './MailShared.jsx';
import { RecipientInput, parseRecipientList } from './RecipientInput.jsx';
import { Btn } from './ui.jsx';
import ModalSender from './ModalSender.jsx';
import { buildZip, base64ToBytes, safeFileName } from '../lib/zip.js';
import { SYSTEM_TEMPLATES, TEMPLATE_USAGE, HIDDEN_IN_COMPOSE, stripClosingGreeting, fallbackComposeTemplates } from '../lib/mailTemplates.js';
const ce = React.createElement;
// Reeksport dla zgodnosci — definicje mieszkaja teraz w MailShared.jsx.
export { fillTemplate, RichTextEditor };

export const MOCK_SENT = [];

export const MOCK_CONTACTS = [];

// Lista awaryjna szablonów (gdy szablony z bazy się nie wczytały) — ta sama co w Poczta → Szablony.
export const MAIL_TEMPLATES = fallbackComposeTemplates();

// Szablon otwierany domyślnie przy nowej wiadomości.
// Dopasowanie: najpierw po template_id, potem po nazwie (na wypadek innego id w bazie).
export const DEFAULT_TEMPLATE_ID = "wycena_po_spotkaniu";
export const DEFAULT_TEMPLATE_LABEL_RE = /wycena\s+po\s+spotkaniu/i;
export function findDefaultTemplate(list){
  var arr=list||[];
  return arr.find(function(t){return t.id===DEFAULT_TEMPLATE_ID;})
    ||arr.find(function(t){return DEFAULT_TEMPLATE_LABEL_RE.test(t.label||"");})
    ||arr[0]||null;
}

// ── Flagi (kolorowe oznaczenia maili) ──────────────────────────────
// Technicznie to kategorie Outlooka (message.categories) — dzięki temu oznaczenie
// jest widoczne także w samym Outlooku i synchronizuje się między urządzeniami.
// Per-tenant: każdy tenant może mieć własny zestaw — nadpisanie w localStorage
// pod kluczem "pd_mail_flags" (JSON: [{id,label,color,category,preset}]).
// preset = kolor kategorii w Outlooku (preset8 = fioletowy, preset0 = czerwony…)
// Brak flag domyślnych: zestaw (np. imiona osób w studiu) ustawia się per tenant przy onboardingu
// albo w Ustawieniach — nowe studio zaczyna bez cudzych flag.
export const DEFAULT_MAIL_FLAGS = [];
// Kolory dopuszczalne dla flag \u2014 celowo ograniczone do presetow Outlooka,
// zeby oznaczenie mialo ten sam kolor w aplikacji i w skrzynce Outlooka.
export const FLAG_PALETTE = [
  {preset:"preset8", color:"#8b5cf6", name:"Fioletowy"},
  {preset:"preset0", color:"#e11d48", name:"Czerwony"},
  {preset:"preset1", color:"#f97316", name:"Pomara\u0144czowy"},
  {preset:"preset3", color:"#eab308", name:"\u017b\u00f3\u0142ty"},
  {preset:"preset4", color:"#22c55e", name:"Zielony"},
  {preset:"preset5", color:"#14b8a6", name:"Turkusowy"},
  {preset:"preset7", color:"#3b82f6", name:"Niebieski"},
  {preset:"preset10",color:"#64748b", name:"Stalowy"}
];
// Slug z etykiety \u2014 stabilne id flagi (bez polskich znak\u00f3w i spacji)
export function flagSlug(label){
  var s=String(label||"").toLowerCase()
    .replace(/\u0105/g,"a").replace(/\u0107/g,"c").replace(/\u0119/g,"e").replace(/\u0142/g,"l")
    .replace(/\u0144/g,"n").replace(/\u00f3/g,"o").replace(/\u015b/g,"s").replace(/\u017a/g,"z").replace(/\u017c/g,"z")
    .replace(/[^a-z0-9]+/g,"_").replace(/^_+|_+$/g,"");
  return s||("flag_"+Date.now());
}
export function getMailFlags(){
  try{
    var raw=localStorage.getItem("pd_mail_flags");
    if(raw){var arr=JSON.parse(raw);if(Array.isArray(arr)&&arr.length)return arr;}
  }catch(e){}
  return DEFAULT_MAIL_FLAGS;
}

var APP_PDF_OPTIONS = [
  {id:"pdf_oferta",label:"Zam\u00f3wienie",icon:"\uD83D\uDCC4"},
  {id:"pdf_uproszczona",label:"Wycena uproszczona",icon:"\uD83D\uDCC3"}
  // Zlecenie szycia / Zamówienie tkaniny usunięte — nigdy nie były generowane przy wysyłce (znikały po cichu)
];

// ── PDF wyceny do maila — te same parametry co Podsumowanie klienta ──
// Prowizja i montaż zapisane na kliencie (commission, install_fee, install_fee_mode).
function clientPdfParams(cl){
  var comm=(+cl.commission||0)/100;
  var amount=cl.install_fee_mode==="amount";
  var v=+cl.install_fee||0;
  return {comm:comm,montaz:{mode:amount?"amount":"percent",value:amount?v:v/100}};
}
// Ustawienia z Podsumowania (montaż, rabat, koszt wizyty) zapisywane przez App.jsx
// w localStorage per klient — bez nich mail wysyłał PDF z innym montażem i bez
// odliczeń, niż widać w Podsumowaniu.
function clientAdjustments(cl,baseTotal){
  var adj=null;
  try{adj=JSON.parse(localStorage.getItem("pd_adj_"+cl.id)||"null");}catch(e){}
  var pp=clientPdfParams(cl);
  var montaz=pp.montaz;
  if(adj&&adj.mi!=null&&adj.mi!==""){
    var mv=+String(adj.mi).replace(",",".")||0;
    montaz=adj.mm==="amount"?{mode:"amount",value:mv}:{mode:"percent",value:mv/100};
  }
  var montazVal=montaz.mode==="amount"?roundTo10(montaz.value):roundTo10(baseTotal*montaz.value);
  var discount=0,visitFee=0;
  if(adj){
    var di=+String(adj.di).replace(",",".")||0,vi=+String(adj.vi).replace(",",".")||0;
    if(adj.de&&di>0)discount=adj.dm==="percent"?roundTo10((baseTotal+montazVal)*di/100):roundTo10(di);
    if(adj.ve&&vi>0)visitFee=roundTo10(vi);
  }
  return {comm:pp.comm,montaz:montaz,discount:discount,visitFee:visitFee};
}
// Wybór wariantów do PDF-a z modułu Mail — jak w App.jsx (makeSimplInitSel +
// computeSimplSelection), ale najpierw respektuje zapisany w karcie klienta wybór
// z podglądu "Wycena uproszczona" (simpl_draft.sel), żeby mail wysyłał dokładnie
// to, co realnie wybrano, a nie zawsze pierwszy wariant alfabetycznie (wcześniej
// to rozjeżdżało się z podglądem/Podsumowaniem — inny produkt, inna cena).
function defaultSimplSelection(client){
  var byLabel=function(a,b){return (a.variantLabel||"").localeCompare(b.variantLabel||"");};
  var savedSel=(client.simpl_draft&&client.simpl_draft.sel)||{};
  var rvMap={},rvOrder=[],plain=[],sel=[];
  (client.rooms||[]).forEach(function(room){
    if(room.variantGroup){if(!rvMap[room.variantGroup]){rvMap[room.variantGroup]=[];rvOrder.push(room.variantGroup);}rvMap[room.variantGroup].push(room);}
    else plain.push(room);
  });
  rvOrder.forEach(function(g){
    var opts=rvMap[g];
    var savedId=savedSel["rv__"+g];
    var r=(savedId&&opts.find(function(x){return x.id===savedId;}))||opts.slice().sort(byLabel)[0];
    if(r&&(r.windows||[]).length)sel.push({room:r,windows:r.windows});
  });
  plain.forEach(function(room){
    var groups={},order=[],chosen=[];
    (room.windows||[]).forEach(function(w){var k=w.variantGroup||("solo_"+w.id);if(!groups[k]){groups[k]={isVariant:!!w.variantGroup,wins:[]};order.push(k);}groups[k].wins.push(w);});
    order.forEach(function(k){
      var g=groups[k];
      var selKey=room.id+"__"+k;
      if(!g.isVariant){
        if(savedSel.hasOwnProperty(selKey)&&savedSel[selKey]!==true)return;
        chosen.push(g.wins[0]);
        return;
      }
      var savedId=savedSel[selKey];
      var w=(savedId&&g.wins.find(function(x){return x.id===savedId;}))||g.wins.slice().sort(byLabel)[0];
      chosen.push(w);
    });
    if(chosen.length)sel.push({room:room,windows:chosen});
  });
  return sel;
}
// Treść PDF-a wyceny + dane do zapisu oferty (offers), żeby kwota faktycznie wysłana mailem
// z Poczty trafiała do bazy tak samo jak przy wysyłce z Podsumowania.
function buildAppPdfParts(id,client){
  var pp=clientPdfParams(client);
  if(id==="pdf_uproszczona"){
    var rows=buildSimplifiedRows(client,defaultSimplSelection(client),pp.comm);
    var base=rows.reduce(function(a,rd){return a+(rd.windows||[]).reduce(function(b,wd){return b+(wd.items||[]).reduce(function(c,it){return c+(+it.total||0);},0);},0);},0);
    var ad=clientAdjustments(client,base);
    return {html:buildSimplifiedPDFHtmlFromRows(client,rows,ad.montaz,null,"",ad.discount,ad.visitFee),
      meta:{kind:"uproszczona",base:base,montaz:ad.montaz,discount:ad.discount,visitFee:ad.visitFee}};
  }
  if(id==="pdf_oferta"){
    var dRows=buildOfferDetailRows(client)||[];
    var dBase=dRows.reduce(function(a,r){return a+(pp.comm>0?roundTo10(r.total*(1+pp.comm)):(+r.total||0));},0);
    var da=clientAdjustments(client,dBase);
    return {html:buildOfferPDFHtml(client,pp.comm,da.montaz,"",null,da.discount,da.visitFee),
      meta:{kind:"szczegolowa",base:dBase,montaz:da.montaz,discount:da.discount,visitFee:da.visitFee}};
  }
  return null;
}
function buildAppPdfHtml(id,client){
  var r=buildAppPdfParts(id,client);
  return r?r.html:null;
}
function appPdfName(id,client){
  var who=(client.name||"klient").replace(/[\\/:*?"<>|]/g,"").trim();
  var no=client.quote_no?" "+String(client.quote_no).replace(/\//g,"-"):"";
  return (id==="pdf_oferta"?"Zam\u00f3wienie":"Oferta")+no+" - "+who+".pdf";
}
// Podgląd załącznika w nowej karcie: PDF i obrazy (plik z dysku, z przekazywanej wiadomości, z szablonu).
// Zwraca false dla typów, których przeglądarka nie wyświetli (Word, Excel…) — wtedy nie ma przycisku.
function attPreviewMime(att){
  if(!att||att.pending||att.error)return null;
  var ct=(att.file&&att.file.type)||att.contentType||"";
  var ext=((att.name||"").match(/\.([a-z0-9]+)$/i)||[])[1];
  ext=(ext||"").toLowerCase();
  if(ct==="application/pdf"||ext==="pdf")return "application/pdf";
  if(ct.indexOf("image/")===0&&ct!=="image/tiff")return ct;
  var imgExt={jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",gif:"image/gif",webp:"image/webp",svg:"image/svg+xml"};
  return imgExt[ext]||null;
}
function canPreviewAtt(att){
  if(!attPreviewMime(att))return false;
  return !!(att.type==="upload"&&att.file)||!!(att.type==="fwd"&&att.contentBytes)||!!(att.type==="template"&&att.url);
}
function previewAtt(att){
  var mime=attPreviewMime(att);
  if(!mime)return;
  if(att.type==="template"&&att.url){window.open(att.url,"_blank");return;}
  var blob=null;
  if(att.type==="upload"&&att.file){
    blob=att.file.type===mime?att.file:att.file.slice(0,att.file.size,mime);
  } else if(att.type==="fwd"&&att.contentBytes){
    var bin=atob(att.contentBytes),arr=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
    blob=new Blob([arr],{type:mime});
  }
  if(!blob)return;
  var url=URL.createObjectURL(blob);
  window.open(url,"_blank");
  setTimeout(function(){URL.revokeObjectURL(url);},60000);
}
function previewPdfB64(b64){
  var bin=atob(b64),arr=new Uint8Array(bin.length);
  for(var i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
  var url=URL.createObjectURL(new Blob([arr],{type:"application/pdf"}));
  window.open(url,"_blank");
  setTimeout(function(){URL.revokeObjectURL(url);},60000);
}

var SYSTEM_FOLDERS = [
  {id:"inbox",label:"Skrzynka",icon:"\uD83D\uDCE5"},
  {id:"compose",label:"Nowa wiadomo\u015b\u0107",icon:"\u270F\uFE0F"},
  {id:"sent",label:"Wys\u0142ane",icon:"\uD83D\uDCE4"},
  {id:"drafts",label:"Robocze",icon:"\uD83D\uDCDD"},
  {id:"trash",label:"Kosz",icon:"\uD83D\uDDD1\uFE0F"},
  {id:"spam",label:"Spam",icon:"\uD83D\uDEAB"},
  {id:"templates",label:"Szablony",icon:"\uD83D\uDCCB"},
  {id:"settings",label:"Ustawienia",icon:"\u2699\uFE0F"}
];


// ── Konwersja plain text ↔ HTML dla RichTextEditora ─────────────────────────
// Szablony i drafty są zapisywane jako plain text (z \n), ale RichTextEditor
// pracuje na HTML. Te helpery konwertują w obie strony.
export function plainToHtml(s){
  if(!s)return "";
  // Escape + zachowanie pustych linii ("\n\n" → akapity)
  var escaped=String(s)
    .replace(/&/g,"&amp;")
    .replace(/</g,"&lt;")
    .replace(/>/g,"&gt;");
  // Każda linia w osobnym divie — Outlook/Gmail tak renderuje akapity
  return escaped.split("\n").map(function(line){
    return "<div>"+(line||"<br>")+"</div>";
  }).join("");
}

export function htmlToPlain(html){
  if(!html)return "";
  var tmp=document.createElement("div");
  tmp.innerHTML=html;
  return (tmp.innerText||tmp.textContent||"").replace(/\n{3,}/g,"\n\n").trim();
}

export function fmtMailDate(iso){
  if(!iso)return "";
  var d=new Date(iso),t=new Date();
  if(d.toDateString()===t.toDateString())return d.toLocaleTimeString("pl-PL",{hour:"2-digit",minute:"2-digit"});
  return d.toLocaleDateString("pl-PL",{day:"2-digit",month:"2-digit"});
}

// Pełna data + godzina — używana w wynikach wyszukiwania, gdzie w jednym dniu
// może być kilka wiadomości z tej samej korespondencji i sam dzień nie wystarcza.
export function fmtMailDateFull(iso){
  if(!iso)return "";
  var d=new Date(iso);
  return d.toLocaleDateString("pl-PL",{day:"2-digit",month:"2-digit",year:"2-digit"})
    +", "+d.toLocaleTimeString("pl-PL",{hour:"2-digit",minute:"2-digit"});
}

// Formatuje listę odbiorców Graph (np. ccRecipients) do czytelnego stringa "Imię <adres>, ..."
function fmtRecipients(list){
  return (list||[]).map(function(r){
    var e=(r&&r.emailAddress)||{};
    if(!e.address)return "";
    return e.name&&e.name!==e.address?e.name+" <"+e.address+">":e.address;
  }).filter(Boolean).join(", ");
}

// To samo co fmtRecipients, ale jako lista {email,name} — potrzebne dla "Odpowiedz wszystkim"
// Temat bez prefiksów odpowiedzi/przekazania (Re:, Odp:, Fwd:, Prz:, SV:, AW: — także zagnieżdżonych).
function normSubject(s){
  var t=String(s||"").toLowerCase();
  var prev;
  do { prev=t; t=t.replace(/^\s*(re|odp|fw|fwd|prz|sv|aw)\s*(\[\d+\])?\s*:\s*/,""); } while(t!==prev);
  return t.replace(/\s+/g," ").trim();
}

// Adresy odbiorców wysłanej wiadomości (To + Cc), małymi literami.
function sentRecipientEmails(m){
  var out=[];
  (m.toAll||[]).concat(m.ccAll||[]).forEach(function(r){if(r&&r.email)out.push(String(r.email).toLowerCase());});
  if(!out.length&&m.to)String(m.to).split(/[,;]/).forEach(function(a){
    var x=a.match(/<([^>]+)>/);a=(x?x[1]:a).trim().toLowerCase();
    if(a)out.push(a);
  });
  return out;
}

// ── Ranking wyników wyszukiwania ─────────────────────────────────────────────
// Bez polskich znaków i interpunkcji, żeby "lukasz" łapał "Łukasz", a "jan kow" — "Jan Kowalski <jan.kowalski@x.pl>".
function foldText(s){
  return String(s||"").toLowerCase().replace(/\u0142/g,"l").normalize("NFD").replace(/[\u0300-\u036f]/g,"")
    .replace(/[^a-z0-9]+/g," ").trim();
}
// Czy któreś SŁOWO w tekście zaczyna się od frazy (pierwsze litery imienia, nazwiska, adresu, wyrazu w temacie).
function wordPrefixMatch(text,q){
  var f=" "+foldText(text);
  if(f===" "||!q)return false;
  // każde słowo frazy musi być początkiem jakiegoś słowa ("łuk ko" → "Łukasz Kowal")
  return q.split(" ").every(function(tok){return f.indexOf(" "+tok)>=0;});
}
// 1 = nadawca/adresat, 2 = temat, 3 = tylko treść (podgląd) — tak układamy wyniki.
function searchTier(m,qRaw){
  var q=foldText(qRaw);
  if(!q)return 3;
  var people=[m.fromName,m.from,m.toName,m.to];
  (m.toAll||[]).concat(m.ccAll||[]).forEach(function(r){if(r){people.push(r.name);people.push(r.email);}});
  for(var i=0;i<people.length;i++){if(wordPrefixMatch(people[i],q))return 1;}
  if(wordPrefixMatch(m.subject,q))return 2;
  return 3;
}
var SEARCH_TIER_LABELS={1:"Nadawca / adresat",2:"Temat",3:"W tre\u015bci wiadomo\u015bci"};

function recipObjs(list){
  return (list||[]).map(function(r){
    var e=(r&&r.emailAddress)||{};
    return e.address?{email:e.address,name:e.name||e.address}:null;
  }).filter(Boolean);
}

// Adres, na który ma pójść odpowiedź. Formularz kontaktowy wysyła maila "od nas do nas",
// więc nadawca (From) to własna skrzynka — prawdziwy autor zgłoszenia jest w Reply-To
// albo, gdy formularz go nie ustawia, w treści ("E-mail: ...").
function replyTarget(head,bodyCache,own){
  var ownLc=String(own||"").toLowerCase();
  var rt=head.replyTo&&String(head.replyTo).toLowerCase()!==ownLc?{email:head.replyTo,name:head.replyToName||head.replyTo}:null;
  if(rt)return rt;
  if(head.from&&String(head.from).toLowerCase()!==ownLc)return {email:head.from,name:head.fromName||head.from};
  // Nadawca = my sami, brak Reply-To: szukamy adresu z etykietą w treści zgłoszenia
  var cached=bodyCache&&bodyCache[head.id];
  var text=cached&&cached.content?(cached.isHtml?htmlToText(cached.content):String(cached.content)):"";
  var m=text.match(/(?:e-?mail|adres\s+e-?mail|mail)\s*[:\-]\s*<?([^\s<>"',;:]+@[^\s<>"',;:]+\.[^\s<>"',;:]*[A-Za-z])/i);
  if(m&&m[1].toLowerCase()!==ownLc)return {email:m[1],name:m[1]};
  return head.from?{email:head.from,name:head.fromName||head.from}:null;
}

function fmtBytes(n){
  if(!n)return "";
  if(n<1024)return n+"B";
  if(n<1048576)return Math.round(n/1024)+"KB";
  return (n/1048576).toFixed(1)+"MB";
}

function nextHourStr(){
  var d=new Date();d.setMinutes(0,0,0);d.setHours(d.getHours()+1);
  var p=function(x){return String(x).padStart(2,"0");};
  return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+"T"+p(d.getHours())+":00";
}

function initials(name){
  if(!name)return "?";
  var pts=name.trim().split(" ");
  if(pts.length>=2)return (pts[0][0]+pts[pts.length-1][0]).toUpperCase();
  return name[0].toUpperCase();
}

var INP={width:"100%",boxSizing:"border-box",padding:"10px 12px",fontSize:13,
  border:"1px solid var(--bd2)",borderRadius:9,background:"var(--bg)",
  color:"var(--t1)",outline:"none",fontFamily:"inherit",lineHeight:1.4};
var LSML={fontSize:10,fontWeight:700,letterSpacing:"0.08em",textTransform:"uppercase",color:"var(--t3)"};
var BPRIM={padding:"10px 18px",borderRadius:9,border:"none",background:"var(--t1)",
  color:"var(--bg)",fontSize:13,fontWeight:700,cursor:"pointer",
  display:"flex",alignItems:"center",justifyContent:"center",gap:6};
var BGHOST={padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",
  background:"var(--bg2)",color:"var(--t2)",fontSize:12,fontWeight:600,cursor:"pointer",
  display:"flex",alignItems:"center",gap:5};

function Avatar(props){
  var size=props.size||34;
  var bg=props.bg||"#c8a96a";
  var label=props.label||"?";
  return ce("div",{style:{width:size,height:size,borderRadius:"50%",background:bg,
    display:"flex",alignItems:"center",justifyContent:"center",
    fontSize:size*0.38,fontWeight:700,color:"#fff",flexShrink:0,userSelect:"none"}},label);
}

function ModalCalendar(p){
  var us=React.useState;
  var sd=us(nextHourStr()),dt=sd[0],setDt=sd[1];
  var sur=us(60),dur=sur[0],setDur=sur[1];
  var stit=us("Follow-up: "+(p.mail?p.mail.toName||p.mail.to:"")),title=stit[0],setTitle=stit[1];
  var snote=us(p.mail?"Temat: "+(p.mail.subject||""):""),note=snote[0],setNote=snote[1];
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:900,
    display:"flex",alignItems:"center",justifyContent:"center",padding:16}},
    ce("div",{style:{background:"var(--bg2)",borderRadius:16,padding:28,width:"100%",maxWidth:420,
      boxShadow:"0 20px 60px rgba(0,0,0,0.25)",display:"flex",flexDirection:"column",gap:16}},
      ce("div",{style:{display:"flex",alignItems:"center",gap:12}},
        ce("div",{style:{width:44,height:44,borderRadius:12,background:"#0078d4",display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,flexShrink:0}},"\uD83D\uDCC5"),
        ce("div",{style:{flex:1}},
          ce("div",{style:{fontWeight:700,fontSize:15,color:"var(--t1)"}},"Dodaj do kalendarza Outlook"),
          ce("div",{style:{fontSize:12,color:"var(--t3)",marginTop:2}},"Zaplanuj follow-up")
        ),
        ce("button",{onClick:p.onClose,style:{border:"none",background:"var(--bg2)",width:28,height:28,borderRadius:8,cursor:"pointer",color:"var(--t3)",fontSize:18,display:"flex",alignItems:"center",justifyContent:"center"}},"\u00d7")
      ),
      ce("div",null,
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Tytu\u0142"),
        ce("input",{type:"text",value:title,onChange:function(e){setTitle(e.target.value);},style:INP})
      ),
      ce("div",{style:{display:"flex",gap:10}},
        ce("div",{style:{flex:2}},
          ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Data i godzina"),
          ce("input",{type:"datetime-local",value:dt,onChange:function(e){setDt(e.target.value);},style:INP})
        ),
        ce("div",{style:{flex:1}},
          ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Czas"),
          ce("select",{value:dur,onChange:function(e){setDur(Number(e.target.value));},style:Object.assign({},INP,{appearance:"none"})},
            ce("option",{value:15},"15 min"),
            ce("option",{value:30},"30 min"),
            ce("option",{value:60},"1 godz"),
            ce("option",{value:90},"1,5 godz"),
            ce("option",{value:120},"2 godz")
          )
        )
      ),
      ce("div",null,
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Notatka"),
        ce("textarea",{value:note,onChange:function(e){setNote(e.target.value);},rows:3,style:Object.assign({},INP,{resize:"vertical",lineHeight:1.6})})
      ),
      ce("div",{style:{display:"flex",gap:8}},
        ce("button",{onClick:p.onClose,style:BGHOST},"Anuluj"),
        ce("button",{
            onClick:function(){
              var startDt=new Date(dt).toISOString();
              var endDt=new Date(new Date(dt).getTime()+dur*60000).toISOString();
              if(p.accessToken){
                mailFetch("https://graph.microsoft.com/v1.0/me/events",{
                  method:"POST",
                  headers:{"Authorization":"Bearer "+p.accessToken,"Content-Type":"application/json"},
                  body:JSON.stringify({subject:title,body:{contentType:"Text",content:note},start:{dateTime:startDt,timeZone:"Europe/Warsaw"},end:{dateTime:endDt,timeZone:"Europe/Warsaw"}})
                }).then(function(r){return r.json();}).then(function(evt){p.onSave({summary:evt.subject||title,description:note,start:{dateTime:startDt},end:{dateTime:endDt}});}).catch(function(){p.onSave({summary:title,description:note,start:{dateTime:startDt},end:{dateTime:endDt}});});
              } else {
                p.onSave({summary:title,description:note,start:{dateTime:startDt},end:{dateTime:endDt}});
              }
            },
            style:Object.assign({},BPRIM,{flex:1,background:"#0078d4"})
          },"\uD83D\uDCC5 Zapisz w kalendarzu"
        )
      ),
    )
  );
}

// ── Własne foldery: cache lokalny ──
var DEFAULT_USER_FOLDERS=[{id:"cenniki",label:"Cenniki",icon:"💰",system:false}];
function getCachedMailFolders(){
  try{
    var o=JSON.parse(localStorage.getItem("pd_mail_folders")||"null");
    if(o&&Array.isArray(o.folders))return {folders:o.folders,assignments:(o.assignments&&typeof o.assignments==="object")?o.assignments:{}};
  }catch(e){}
  return {folders:DEFAULT_USER_FOLDERS,assignments:{}};
}

function ModalNewFolder(p){
  var us=React.useState;
  var sn=us(""),name=sn[0],setName=sn[1];
  var ICONS=["\uD83D\uDCC1","\u2B50","\uD83D\uDCBC","\uD83D\uDD14","\uD83C\uDFE0","\uD83D\uDCA1","\uD83D\uDD12","\uD83C\uDF3F","\uD83D\uDCDD","\uD83D\uDD16"];
  var si=us(ICONS[0]),icon=si[0],setIcon=si[1];
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.5)",zIndex:900,
    display:"flex",alignItems:"center",justifyContent:"center",padding:16}},
    ce("div",{style:{background:"var(--bg2)",borderRadius:16,padding:28,width:"100%",maxWidth:360,
      boxShadow:"0 20px 60px rgba(0,0,0,0.25)",display:"flex",flexDirection:"column",gap:16}},
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between"}},
        ce("div",{style:{fontWeight:700,fontSize:15,color:"var(--t1)"}},"Nowy folder"),
        ce("button",{onClick:p.onClose,style:{border:"none",background:"var(--bg2)",width:28,height:28,borderRadius:8,cursor:"pointer",color:"var(--t3)",fontSize:18,display:"flex",alignItems:"center",justifyContent:"center"}},"\u00d7")
      ),
      ce("div",null,
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Nazwa"),
        ce("input",{type:"text",value:name,onChange:function(e){setName(e.target.value);},placeholder:"np. Realizacje 2025",style:INP,autoFocus:true})
      ),
      ce("div",null,
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:8})},"Ikona"),
        ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
          ICONS.map(function(ic){
            var active=icon===ic;
            return ce("button",{key:ic,onClick:function(){setIcon(ic);},
              style:{width:38,height:38,borderRadius:9,fontSize:18,cursor:"pointer",
                display:"flex",alignItems:"center",justifyContent:"center",
                border:"2px solid "+(active?"var(--gr)":"var(--bd2)"),
                background:active?"var(--grl)":"var(--bg2)"}},ic);
          })
        )
      ),
      ce("div",{style:{display:"flex",gap:8}},
        ce("button",{onClick:p.onClose,style:BGHOST},"Anuluj"),
        ce("button",{
            onClick:function(){if(name.trim())p.onSave({id:"f_"+Date.now(),label:name.trim(),icon:icon,system:false});},
            disabled:!name.trim(),
            style:Object.assign({},BPRIM,{flex:1,opacity:name.trim()?1:0.5})
          },"Utw\u00f3rz folder"
        )
      )
    )
  );
}

function AttachmentsSection(p){
  var fileRef=React.useRef();
  var us=React.useState;
  var sp=us(false),showPicker=sp[0],setShowPicker=sp[1];
  var scq=us(""),clQuery=scq[0],setClQuery=scq[1];
  // Wyszukiwarka klienta z wyceną: nazwisko / e-mail / nr oferty / adres, od 1 znaku
  var clQ=clQuery.trim().toLowerCase();
  var clMatches=clQ&&p.clients?p.clients.filter(function(cl){
    return [cl.name,cl.email,cl.quote_no,cl.addr].some(function(v){return (v||"").toLowerCase().indexOf(clQ)!==-1;});
  }).slice(0,10):[];
  var allTpls=p.templates&&p.templates.length?p.templates:MAIL_TEMPLATES;
  var tpl=allTpls.find(function(t){return t.id===p.selTemplate;})||allTpls[0];
  var suggested=tpl?tpl.suggestAttachments||[]:[];

  var sdo=us(false),dragOver=sdo[0],setDragOver=sdo[1];
  var dragDepth=React.useRef(0);

  function pushFiles(files){
    if(!files.length)return;
    p.setAttachments(function(prev){
      return prev.concat(files.map(function(f,i){
        return {id:"att_"+Date.now()+"_"+i+"_"+f.name,name:f.name,size:f.size,type:"upload",file:f};
      }));
    });
  }

  function addFiles(e){
    pushFiles(Array.from(e.target.files||[]));
    e.target.value="";
  }

  // Drag & drop: licznik wejść/wyjść, bo dragenter/dragleave odpalają się też dla elementów potomnych
  function hasFiles(e){
    var t=e.dataTransfer&&e.dataTransfer.types;
    return !!t&&Array.prototype.indexOf.call(t,"Files")!==-1;
  }
  function onDragEnter(e){
    if(!hasFiles(e))return;
    e.preventDefault();
    dragDepth.current++;
    setDragOver(true);
  }
  function onDragOver(e){
    if(!hasFiles(e))return;
    e.preventDefault();
    e.dataTransfer.dropEffect="copy";
  }
  function onDragLeave(e){
    if(!hasFiles(e))return;
    dragDepth.current=Math.max(0,dragDepth.current-1);
    if(dragDepth.current===0)setDragOver(false);
  }
  function onDrop(e){
    if(!hasFiles(e))return;
    e.preventDefault();
    dragDepth.current=0;
    setDragOver(false);
    pushFiles(Array.from(e.dataTransfer.files||[]));
  }

  function addPdf(opt){
    if(p.attachments.find(function(a){return a.id===opt.id||a.srcId===opt.id;}))return;
    p.setAttachments(function(prev){
      return prev.concat([{id:opt.id,name:opt.label+".pdf",size:null,type:"app"}]);
    });
  }

  function remove(id){
    p.setAttachments(function(prev){return prev.filter(function(a){return a.id!==id;});});
  }

  var pickerBtnStyle={
    padding:"8px 14px",borderRadius:9,fontSize:12,fontWeight:600,cursor:"pointer",
    display:"flex",alignItems:"center",gap:5,
    border:"1px solid "+(showPicker?"var(--gr)":"var(--bd2)"),
    background:showPicker?"var(--grl)":"var(--bg2)",
    color:showPicker?"var(--grd)":"var(--t2)"
  };

  return ce("div",{
      onDragEnter:onDragEnter,onDragOver:onDragOver,onDragLeave:onDragLeave,onDrop:onDrop,
      style:{padding:6,margin:"0 -6px 12px",borderRadius:12,
        border:"2px dashed "+(dragOver?"var(--gr)":"transparent"),
        background:dragOver?"var(--grl)":"transparent",transition:"background .12s,border-color .12s"}},
    dragOver?ce("div",{style:{textAlign:"center",fontSize:12,fontWeight:600,color:"var(--grd)",padding:"6px 0",pointerEvents:"none"}},
      "📎 Upuść pliki, aby dołączyć do wiadomości"):null,
    p.attachments.length>0?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6,marginBottom:8}},
      p.attachments.map(function(att){
        return ce("div",{key:att.id,style:{display:"flex",alignItems:"center",gap:6,
          padding:"5px 10px 5px 8px",borderRadius:20,
          background:"var(--bg3)",border:"1px solid var(--bd2)",fontSize:12}},
          ce("span",{style:{fontSize:13}},att.type==="app"?"\uD83D\uDCC4":att.type==="template"?"\uD83D\uDCCE":"\uD83D\uDCCE"),
          ce("span",{
            onClick:att.type==="pdfdata"&&att.contentBytes?function(){previewPdfB64(att.contentBytes);}:(canPreviewAtt(att)?function(){previewAtt(att);}:undefined),
            title:att.type==="pdfdata"&&att.contentBytes?"Kliknij, aby zobaczy\u0107 PDF":att.name,
            style:{color:att.type==="pdfdata"&&att.contentBytes?"var(--violet)":"var(--t1)",maxWidth:att.type==="pdfdata"?320:140,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",
              cursor:att.type==="pdfdata"&&att.contentBytes?"pointer":"default",textDecoration:att.type==="pdfdata"&&att.contentBytes?"underline":"none"}},att.name),
          att.type==="pdfdata"&&att.contentBytes?ce("button",{onClick:function(){previewPdfB64(att.contentBytes);},
            style:{border:"1px solid var(--bd2)",background:"var(--bg2)",borderRadius:12,cursor:"pointer",fontSize:10,fontWeight:700,color:"var(--t2)",padding:"2px 8px"}},"\uD83D\uDC41 Podgl\u0105d"):null,
          canPreviewAtt(att)?ce("button",{onClick:function(){previewAtt(att);},title:"Otw\u00f3rz podgl\u0105d w nowej karcie",
            style:{border:"1px solid var(--bd2)",background:"var(--bg2)",borderRadius:12,cursor:"pointer",fontSize:10,fontWeight:700,color:"var(--t2)",padding:"2px 8px"}},"\uD83D\uDC41 Podgl\u0105d"):null,
          att.pending
            ?ce("span",{style:{fontSize:10,color:"var(--t3)",fontWeight:600}},att.type==="fwd"?"pobieram\u2026":"generuj\u0119 PDF\u2026")
          :att.error
            ?ce("span",{style:{fontSize:10,color:"#e11d48",fontWeight:600}},"b\u0142\u0105d PDF")
          :att.size
            ?ce("span",{style:{color:"var(--t3)",fontSize:10}},fmtBytes(att.size))
            :att.type==="template"
              ?ce("span",{style:{fontSize:10,color:"#7c3aed",fontWeight:600}},"z szablonu")
              :ce("span",{style:{fontSize:10,color:"var(--gr)",fontWeight:600}},"z app"),
          ce("button",{onClick:function(){remove(att.id);},
            style:{border:"none",background:"none",cursor:"pointer",color:"var(--t3)",
              fontSize:14,lineHeight:1,padding:"0 2px",marginLeft:2}},"\u00d7")
        );
      })
    ):null,

    ce("div",{style:{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}},
      ce("button",{
          onClick:function(){if(fileRef.current)fileRef.current.click();},
          style:BGHOST
        },
        ce("span",{style:{fontSize:14}},"\uD83D\uDCCE"),"\u00a0Dodaj plik"
      ),
      ce("input",{ref:fileRef,type:"file",multiple:true,style:{display:"none"},onChange:addFiles}),

      p.selClient
        ?ce("div",{style:{position:"relative"}},
          ce("button",{
              onClick:function(){setShowPicker(function(v){return !v;});},
              style:pickerBtnStyle
            },
            ce("span",{style:{fontSize:14}},"\uD83D\uDCC4"),
            "\u00a0PDF z wyceny",
            ce("span",{style:{fontSize:10,marginLeft:4}},"\u25be")
          ),
          showPicker?ce("div",{style:{position:"absolute",top:"calc(100% + 4px)",left:0,
            background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:12,
            boxShadow:"0 10px 30px rgba(0,0,0,0.22)",zIndex:400,minWidth:240,overflow:"hidden"}},
            ce("div",{style:{padding:"8px 0"}},
              APP_PDF_OPTIONS.map(function(opt){
                var already=!!p.attachments.find(function(a){return a.id===opt.id||a.srcId===opt.id;});
                return ce("div",{key:opt.id,
                    onClick:function(){if(!already){addPdf(opt);setShowPicker(false);}},
                    style:{padding:"9px 14px",fontSize:13,
                      cursor:already?"default":"pointer",
                      display:"flex",alignItems:"center",gap:10,
                      background:already?"var(--bg3)":"transparent",
                      opacity:already?0.6:1}
                  },
                  ce("span",{style:{fontSize:15}},opt.icon),
                  ce("span",{style:{color:"var(--t1)",flex:1}},opt.label),
                  already?ce("span",{style:{fontSize:10,color:"var(--gr)",fontWeight:700}},"\u2713"):null
                );
              })
            ),
            suggested.length>0?ce("div",{style:{borderTop:"1px solid var(--bd2)",padding:"8px 14px"}},
              ce("div",{style:Object.assign({},LSML,{marginBottom:6})},"Sugerowane"),
              ce("div",{style:{display:"flex",gap:5,flexWrap:"wrap"}},
                suggested.map(function(sid){
                  var opt=APP_PDF_OPTIONS.find(function(o){return o.id===sid;});
                  if(!opt)return null;
                  var already=!!p.attachments.find(function(a){return a.id===sid;});
                  return ce("button",{key:sid,
                      onClick:function(){if(!already){addPdf(opt);setShowPicker(false);}},
                      style:{padding:"4px 10px",fontSize:11,borderRadius:20,
                        cursor:already?"default":"pointer",
                        border:"1px solid var(--gr)",
                        background:already?"var(--grl)":"transparent",
                        color:"var(--grd)",fontWeight:600,
                        display:"flex",alignItems:"center",gap:4}
                    },opt.icon," ",opt.label.split(" ")[0]
                  );
                })
              )
            ):null
          ):null
        )
        :(p.clients&&p.clients.length&&p.onPickClient)
          // Wybór klienta z wyceną — widoczny zawsze, także dla klientów bez e-maila
          ?ce("div",{style:{position:"relative",flex:"1 1 240px",maxWidth:340}},
            ce("input",{type:"text",value:clQuery,placeholder:"\uD83D\uDCC4 Klient z wycen\u0105 \u2014 wpisz nazwisko\u2026",
              onChange:function(e){setClQuery(e.target.value);},
              onBlur:function(){setTimeout(function(){setClQuery("");},150);},
              style:Object.assign({},INP,{padding:"8px 12px",fontSize:12})}),
            clMatches.length>0?ce("div",{style:{position:"absolute",top:"100%",left:0,right:0,marginTop:2,background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,zIndex:9999,boxShadow:"0 10px 30px rgba(0,0,0,0.22)",maxHeight:260,overflowY:"auto"}},
              clMatches.map(function(cl){
                return ce("div",{key:cl.id,onMouseDown:function(e){e.preventDefault();p.onPickClient(cl.id);setClQuery("");},
                  style:{padding:"8px 12px",fontSize:13,cursor:"pointer",borderBottom:"1px solid var(--bd3)"}},
                  ce("div",{style:{fontWeight:600,color:"var(--t1)"}},cl.name||"(bez nazwy)"),
                  ce("div",{style:{fontSize:11,color:"var(--t3)"}},[cl.quote_no,cl.email||"brak e-mail",cl.addr].filter(Boolean).join(" \u00b7 "))
                );
              })
            ):null
          )
          :ce("span",{style:{fontSize:11,color:"var(--t3)",padding:"6px 4px",fontStyle:"italic"}},
            "Wybierz klienta, by doda\u0107 PDF z wyceny")
    )
  );
}

function MailList(p){
  var us=React.useState;
  var sf=us(""),filter=sf[0],setFilter=sf[1];
  var sfu=us(false),onlyUnread=sfu[0],setOnlyUnread=sfu[1];
  var sff=us([]),selFlags=sff[0],setSelFlags=sff[1];        // id-ki flag w filtrze (multi)
  var sfm=us("any"),flagMode=sfm[0],setFlagMode=sfm[1];     // "any" = dowolna, "all" = wszystkie naraz
  var sfo=us(false),filterOpen=sfo[0],setFilterOpen=sfo[1]; // rozwiniety panel filtra
  var smk=us(null),menuKey=smk[0],setMenuKey=smk[1];        // klucz watku z otwartym menu "Oznacz jako"
  var scs=us([]),contactHits=scs[0],setContactHits=scs[1];  // osoby z książki adresowej pasujące do frazy
  var csSeq=React.useRef(0);
  var ue=React.useEffect;
  // "Wazne" (importance=high w Graph) traktujemy jak flage — dzieki temu jedno
  // menu i jeden filtr obsluguja i ja, i kategorie tenanta (Damian itd.).
  var allFlags=[{id:"__important",label:"Wa\u017cne",color:"var(--red)",important:true}].concat(p.flags||[]);
  function threadHasFlag(t,fl){
    if(fl.important)return t.mails.some(function(m){return m.isImportant;});
    return t.mails.some(function(m){return (m.categories||[]).indexOf(fl.category)>=0;});
  }
  // Ptaszek w menu = flaga na DOWOLNYM mailu wątku (threadHasFlag), więc odznaczenie
  // musi ją zdjąć ze wszystkich takich maili. Wcześniej przełączany był tylko head:
  // gdy flaga siedziała na starszym mailu, klik ją tam ZOSTAWIAŁ i dokładał na head.
  function toggleThreadFlag(t,fl){
    var has=threadHasFlag(t,fl);
    var targets=has
      ?t.mails.filter(function(m){return fl.important?m.isImportant:(m.categories||[]).indexOf(fl.category)>=0;})
      :[t.head];
    targets.forEach(function(m){
      if(fl.important){ if(p.onToggleImportant)p.onToggleImportant(m); }
      else { if(p.onToggleFlag)p.onToggleFlag(m,fl); }
    });
  }
  var isInbox=p.folder==="inbox";
  var searching=filter.trim().length>0;
  var serverMatched=searching&&p.searchResults!=null;
  // Debounce: po 400 ms od ostatniego znaku → wyszukiwanie server-side (cała historia + treść)
  ue(function(){
    if(!p.onSearch)return;
    var q=filter.trim();
    var t=setTimeout(function(){ if(q.length===0||q.length>=2) p.onSearch(p.folder,q); },400);
    return function(){clearTimeout(t);};
  },[filter,p.folder]);
  // Osoby z książki adresowej (klienci, kontrahenci, historia korespondencji) pasujące do wpisanych
  // liter — pokazujemy je NA GÓRZE wyników; kliknięcie zawęża wyszukiwanie do tej osoby.
  ue(function(){
    var q=filter.trim();
    var seq=++csSeq.current;
    if(!p.suggestContacts||q.length<2){setContactHits([]);return;}
    var tm=setTimeout(function(){
      p.suggestContacts(q.toLowerCase(),function(items){
        if(seq!==csSeq.current)return;
        var fq=foldText(q);
        var rank=function(c){return wordPrefixMatch(c.name,fq)?0:(wordPrefixMatch(c.email,fq)?1:2);};
        var list=(items||[]).slice().sort(function(a,b){return rank(a)-rank(b);});
        // Dopasowanie "gdzieś w środku" pomijamy, jeśli są trafienia po pierwszych literach.
        if(list.length&&rank(list[0])<2)list=list.filter(function(c){return rank(c)<2;});
        setContactHits(list.slice(0,5));
      });
    },200);
    return function(){clearTimeout(tm);};
  // eslint-disable-next-line
  },[filter]);
  // Źródło wątków: wyniki serwera gdy szukamy i już są, inaczej wczytany folder
  var sourceMails=(searching&&p.searchResults!=null)?p.searchResults:(p.mails||[]);

  // Pole do wyszukiwania zależne od folderu (Inbox: from, Sent: to)
  // Wyszukiwanie obejmuje Odebrane i Wysłane naraz — kierunek wiadomości bierzemy z jej własnego folderu
  function showsRecipient(m){return (searching&&p.searchResults!=null)?m.folder==="sent":!isInbox;}
  function searchableText(m){
    if(!showsRecipient(m))return ((m.fromName||"")+" "+(m.from||"")+" "+(m.subject||"")+" "+(m.preview||"")).toLowerCase();
    return ((m.toName||"")+" "+(m.to||"")+" "+(m.subject||"")+" "+(m.preview||"")).toLowerCase();
  }
  function displayName(m){
    if(!showsRecipient(m))return m.fromName||m.from||"(bez nadawcy)";
    return m.toName||m.to||"(bez adresata)";
  }

  // Grupowanie po conversationId — dla wszystkich folderów które mają tę informację
  // (Inbox + Sent z Outlooka). Drafts i custom foldery nie używają conversationId.
  // WYJĄTEK: podczas wyszukiwania NIE grupujemy — każda wiadomość (wysłana/odebrana)
  // jest osobnym wynikiem, żeby dało się trafić w konkretnego maila z załącznikiem,
  // a nie tylko w najnowszą wiadomość całego wątku.
  var threads=[];
  if(sourceMails&&sourceMails.length){
    var byConv={};
    sourceMails.forEach(function(m){
      var key=searching?("msg_"+m.id):(m.conversationId||("solo_"+m.id));
      if(!byConv[key]){byConv[key]={key:key,mails:[]};}
      byConv[key].mails.push(m);
    });
    Object.keys(byConv).forEach(function(k){
      var t=byConv[k];
      // Najnowsza wiadomość z wątku reprezentuje wątek
      t.mails.sort(function(a,b){return new Date(b.date)-new Date(a.date);});
      t.head=t.mails[0];
      t.count=t.mails.length;
      threads.push(t);
    });
    threads.sort(function(a,b){return new Date(b.head.date)-new Date(a.head.date);});
  }

  var filtered=threads.filter(function(t){
    if(onlyUnread&&isInbox&&!t.mails.some(function(m){return m.isRead===false;}))return false;
    if(selFlags.length){
      // "all" = watek ma WSZYSTKIE zaznaczone flagi naraz, "any" = przynajmniej jedna
      var picked=allFlags.filter(function(f){return selFlags.indexOf(f.id)>=0;});
      var hits=picked.filter(function(f){return threadHasFlag(t,f);}).length;
      if(flagMode==="all"?hits<picked.length:hits===0)return false;
    }
    if(!searching)return true;         // przeglądanie — pokaż wszystko
    if(serverMatched)return true;      // serwer już dopasował (adres/temat/treść)
    var q=filter.toLowerCase();
    // Pasuje jeśli którakolwiek wiadomość w wątku pasuje
    return t.mails.some(function(m){return searchableText(m).indexOf(q)>=0;});
  });

  // Podczas wyszukiwania: najpierw nadawca/adresat, potem temat, na końcu trafienia tylko w treści
  // (w obrębie grupy — od najnowszych). Bez tego dopasowanie w treści zasłaniało właściwą osobę.
  if(searching){
    filtered.forEach(function(t){t.tier=searchTier(t.head,filter.trim());});
    filtered.sort(function(a,b){return (a.tier-b.tier)||(new Date(b.head.date)-new Date(a.head.date));});
    filtered.forEach(function(t,i){t.tierHead=(i===0||filtered[i-1].tier!==t.tier);});
  }

  return ce("div",{style:{display:"flex",flexDirection:"column",height:"100%"}},
    ce("div",{style:{paddingBottom:10,flexShrink:0}},
      ce("div",{style:{position:"relative",marginBottom:6}},
        ce("span",{style:{position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",fontSize:13,color:"var(--t3)",pointerEvents:"none"}},"\uD83D\uDD0D"),
        ce("input",{type:"text",value:filter,onChange:function(e){setFilter(e.target.value);},
          placeholder:"Szukaj...",style:Object.assign({},INP,{paddingLeft:32,fontSize:12})})
      ),
      ce("div",{style:{display:"flex",gap:5,position:"relative"}},
        // Tylko nieprzeczytane — sens ma wyłącznie w Odebranych
        isInbox?ce("button",{onClick:function(){setOnlyUnread(function(v){return !v;});},
          title:onlyUnread?"Poka\u017c wszystkie":"Poka\u017c tylko nieprzeczytane",
          style:{display:"flex",alignItems:"center",gap:5,padding:"4px 10px",borderRadius:8,border:"1px solid "+(onlyUnread?"var(--violet)":"var(--bd2)"),background:onlyUnread?"var(--violet-l)":"transparent",color:onlyUnread?"var(--violet)":"var(--t3)",fontSize:11,fontWeight:onlyUnread?700:500,cursor:"pointer",flex:1,justifyContent:"center"}},
          ce("span",{style:{width:7,height:7,borderRadius:"50%",background:"var(--violet)",flexShrink:0}}),
          onlyUnread?"Wszystkie":"Nieprzeczytane"
        ):null,
        // Filtr po flagach — multi-select, tryb "dowolna" / "wszystkie naraz"
        ce("button",{onClick:function(){setFilterOpen(function(v){return !v;});},
          title:"Filtruj po oznaczeniach",
          style:{display:"flex",alignItems:"center",gap:5,padding:"4px 10px",borderRadius:8,border:"1px solid "+(selFlags.length?"var(--violet)":"var(--bd2)"),background:selFlags.length?"var(--violet-l)":"transparent",color:selFlags.length?"var(--violet)":"var(--t3)",fontSize:11,fontWeight:selFlags.length?700:500,cursor:"pointer",flex:1,justifyContent:"center"}},
          ce("span",{style:{fontSize:12}},"\u2691"),
          "Filtruj",
          selFlags.length?ce("span",{style:{background:"var(--violet)",color:"var(--bg)",borderRadius:9,fontSize:9,fontWeight:700,padding:"0 5px"}},selFlags.length):null,
          ce("span",{style:{fontSize:9,opacity:0.7}},"\u25be")
        ),
        filterOpen?ce("div",{style:{position:"absolute",top:"calc(100% + 5px)",right:0,zIndex:400,minWidth:210,
          background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,boxShadow:"0 10px 30px rgba(0,0,0,0.22)",overflow:"hidden"}},
          ce("div",{style:{padding:"8px 12px 6px",fontSize:10,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)"}},"Poka\u017c oznaczone"),
          allFlags.map(function(fl){
            var on=selFlags.indexOf(fl.id)>=0;
            return ce("div",{key:fl.id,onClick:function(){
                setSelFlags(function(prev){return on?prev.filter(function(x){return x!==fl.id;}):prev.concat([fl.id]);});
              },
              style:{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",fontSize:12,cursor:"pointer",
                background:on?"var(--menu-hover)":"transparent",borderTop:"1px solid var(--bd3)"}},
              ce("span",{style:{width:14,height:14,borderRadius:4,flexShrink:0,fontSize:10,lineHeight:"14px",textAlign:"center",
                border:"1px solid "+(on?fl.color:"var(--bd2)"),background:on?fl.color:"transparent",color:"#fff"}},on?"\u2713":""),
              ce("span",{style:{fontSize:13,color:fl.color}},"\u2691"),
              ce("span",{style:{color:"var(--t1)",fontWeight:on?700:500}},fl.label)
            );
          }),
          // Tryb łączenia — widoczny dopiero gdy zaznaczono co najmniej dwie flagi
          selFlags.length>1?ce("div",{style:{display:"flex",gap:4,padding:"8px 10px",borderTop:"1px solid var(--bd3)"}},
            [{id:"any",label:"Dowolna"},{id:"all",label:"Wszystkie naraz"}].map(function(mo){
              var on=flagMode===mo.id;
              return ce("button",{key:mo.id,onClick:function(){setFlagMode(mo.id);},
                style:{flex:1,padding:"4px 6px",borderRadius:7,fontSize:10,cursor:"pointer",
                  border:"1px solid "+(on?"var(--violet)":"var(--bd2)"),
                  background:on?"var(--violet-l)":"transparent",
                  color:on?"var(--violet)":"var(--t3)",fontWeight:on?700:500}},mo.label);
            })
          ):null,
          ce("div",{style:{display:"flex",gap:6,padding:"8px 10px",borderTop:"1px solid var(--bd3)"}},
            ce("button",{onClick:function(){setSelFlags([]);setFlagMode("any");},
              style:{flex:1,padding:"5px 8px",borderRadius:7,fontSize:11,cursor:"pointer",border:"1px solid var(--bd2)",background:"transparent",color:"var(--t2)"}},"Wyczy\u015b\u0107"),
            ce("button",{onClick:function(){setFilterOpen(false);},
              style:{flex:1,padding:"5px 8px",borderRadius:7,fontSize:11,cursor:"pointer",border:"none",background:"var(--t1)",color:"var(--bg)",fontWeight:700}},"Gotowe")
          )
        ):null
      )
    ),
    ce("div",{style:{flex:1,overflowY:"auto",display:"flex",flexDirection:"column",gap:2}},
      (searching&&contactHits.length)?ce("div",{style:{flexShrink:0,marginBottom:6}},
        ce("div",{style:{padding:"2px 4px 5px",fontSize:9,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)"}},"Osoby z ksi\u0105\u017cki adresowej"),
        contactHits.map(function(c){
          return ce("div",{key:c.email,onClick:function(){setFilter(c.email);},title:"Poka\u017c maile z t\u0105 osob\u0105",
            style:{display:"flex",alignItems:"center",gap:8,padding:"7px 10px",borderRadius:9,cursor:"pointer",border:"1px solid var(--bd2)",marginBottom:3,background:"var(--bd3)"}},
            ce(Avatar,{size:26,bg:"#c8a96a99",label:initials(c.name||c.email)}),
            ce("div",{style:{minWidth:0,flex:1}},
              ce("div",{style:{fontSize:12,fontWeight:700,color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},c.name||c.email),
              c.name&&c.name!==c.email?ce("div",{style:{fontSize:10,color:"var(--t3)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},c.email):null
            )
          );
        })
      ):null,
      (filtered.length===0&&!searching)
        ?ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",gap:8,color:"var(--t3)"}},
          ce("div",{style:{fontSize:32,opacity:0.4}},"\uD83D\uDCEC"),
          ce("div",{style:{fontSize:13}},"Brak wiadomo\u015bci")
        )
        :filtered.map(function(t){
          var m=t.head;
          var selectedInThread=p.selectedId&&t.mails.some(function(x){return x.id===p.selectedId;});
          var colors=["#c8a96a","#8b7355","#a0956e","#7a6e52","#b8a882"];
          var nm=displayName(m);
          var ci=Math.abs((nm||"").charCodeAt(0)||0)%colors.length;
          var unread=isInbox&&t.mails.some(function(x){return x.isRead===false;});
          // Odpisano = po najnowszej odebranej wiadomości wątku wysłaliśmy coś w tej samej konwersacji.
          var replied=!!p.isReplied&&p.isReplied(m);
          // Jedna ikona ⚑ na wątek: kolor pierwszej aktywnej flagi, licznik gdy jest ich więcej.
          // Najechanie (lub klik) otwiera menu "Oznacz jako" ze wszystkimi flagami.
          var onFlags=allFlags.filter(function(fl){return threadHasFlag(t,fl);});
          var menuOpen=menuKey===t.key;
          var row=ce("div",{key:t.key,onClick:function(){p.onSelect(t);},
            draggable:!!p.onDragThread,
            onDragStart:p.onDragThread?function(ev){
              try{ev.dataTransfer.setData("text/plain",m.subject||"");ev.dataTransfer.effectAllowed="move";}catch(e){}
              p.onDragThread(t);
            }:undefined,
            onDragEnd:p.onDragThread?function(){p.onDragThread(null);}:undefined,
            style:{padding:"10px 12px",borderRadius:10,cursor:"pointer",
              background:selectedInThread?"var(--wb)":(unread?"var(--bd3)":"transparent"),
              border:"1px solid "+(selectedInThread?"var(--wbd)":(unread?"var(--bd2)":"transparent")),
              borderLeft:!selectedInThread&&unread?"3px solid var(--violet)":"1px solid "+(selectedInThread?"var(--wbd)":"transparent"),
              transition:"all .12s",display:"flex",gap:8,alignItems:"flex-start"}},
            ce("span",{style:{position:"relative",alignSelf:"center",flexShrink:0},
              onMouseEnter:function(){setMenuKey(t.key);},
              onMouseLeave:function(){setMenuKey(function(k){return k===t.key?null:k;});}},
              ce("button",{onClick:function(ev){ev.stopPropagation();setMenuKey(menuOpen?null:t.key);},
                title:onFlags.length?onFlags.map(function(f){return f.label;}).join(", "):"Oznacz jako\u2026",
                style:{border:"none",background:"transparent",cursor:"pointer",padding:"2px 4px",fontSize:16,lineHeight:1,
                  color:onFlags.length?onFlags[0].color:"var(--bd2)",opacity:onFlags.length?1:0.5,
                  display:"flex",alignItems:"center",gap:1,transition:"opacity .12s"}},
                "\u2691",
                onFlags.length>1?ce("span",{style:{fontSize:9,fontWeight:700,color:"var(--t3)"}},onFlags.length):null
              ),
              menuOpen?ce("div",{onClick:function(ev){ev.stopPropagation();},
                style:{position:"absolute",top:"100%",left:0,zIndex:350,minWidth:170,paddingTop:2}},
                ce("div",{style:{background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,
                  boxShadow:"0 10px 30px rgba(0,0,0,0.22)",overflow:"hidden"}},
                  ce("div",{style:{padding:"7px 12px 5px",fontSize:9,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)"}},"Oznacz jako"),
                  allFlags.map(function(fl){
                    var on=onFlags.indexOf(fl)>=0;
                    return ce("div",{key:fl.id,onClick:function(ev){ev.stopPropagation();toggleThreadFlag(t,fl);},
                      style:{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",fontSize:12,cursor:"pointer",
                        borderTop:"1px solid var(--bd3)",background:on?"var(--menu-hover)":"transparent"}},
                      ce("span",{style:{fontSize:14,color:fl.color,width:14,flexShrink:0}},"\u2691"),
                      ce("span",{style:{flex:1,color:"var(--t1)",fontWeight:on?700:500}},fl.label),
                      on?ce("span",{style:{fontSize:11,color:fl.color,fontWeight:700}},"\u2713"):null
                    );
                  })
                )
              ):null
            ),
            ce(Avatar,{size:34,bg:selectedInThread?colors[ci]:colors[ci]+"99",label:initials(nm)}),
            ce("div",{style:{flex:1,minWidth:0}},
              ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:2}},
                ce("span",{style:{display:"flex",alignItems:"center",gap:6,minWidth:0,maxWidth:"72%"}},
                  unread?ce("span",{style:{width:8,height:8,borderRadius:"50%",background:"var(--violet)",flexShrink:0,boxShadow:"0 0 0 2px var(--violet-l)"}}):null,
                  ce("span",{style:{fontSize:13,fontWeight:unread?800:(selectedInThread?700:500),color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},
                    nm,
                    t.count>1?ce("span",{style:{fontSize:11,color:"var(--t3)",fontWeight:500,marginLeft:6}},"("+t.count+")"):null
                  )
                ),
                ce("span",{style:{display:"flex",alignItems:"center",gap:5,flexShrink:0}},
                  replied?ce("span",{title:"Odpisano na t\u0119 wiadomo\u015b\u0107",style:{fontSize:13,lineHeight:1,color:"var(--violet)",fontWeight:700}},"\u21A9"):null,
                  ce("span",{style:{fontSize:10,color:"var(--t3)"}},searching?fmtMailDateFull(m.date):fmtMailDate(m.date))
                )
              ),
              ce("div",{style:{fontSize:12,color:selectedInThread?"var(--wt)":"var(--t1)",fontWeight:unread?700:500,marginBottom:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},
                (searching&&p.searchResults!=null&&m.folder!==p.folder)?ce("span",{style:{fontSize:9,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.05em",color:"var(--violet)",background:"var(--violet-l)",borderRadius:6,padding:"1px 6px",marginRight:6}},m.folder==="sent"?"Wys\u0142ane":"Odebrane"):null,
                m.subject),
              ce("div",{style:{fontSize:11,color:"var(--t2)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},m.preview),
              (m.attachments&&m.attachments.length>0)?ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:4}},
                "\uD83D\uDCCE ",m.attachments.length," za\u0142."
              ):null
            )
          );
          if(!(searching&&t.tierHead))return row;
          return ce(React.Fragment,{key:t.key},
            ce("div",{style:{padding:"8px 4px 3px",fontSize:9,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)"}},SEARCH_TIER_LABELS[t.tier]),
            row);
        }),
      (searching||p.hasMore||p.searchLoading||p.searchHasMore)
        ?ce("div",{style:{flexShrink:0,paddingTop:4}},
            searching
              ?(p.searchLoading
                  ?ce("div",{style:{padding:"12px",textAlign:"center",color:"var(--t3)",fontSize:12}},"\uD83D\uDD0D Szukam w całej historii…")
                  :(p.searchHasMore
                      ?ce("button",{onClick:function(){p.onLoadMoreSearch&&p.onLoadMoreSearch(p.folder);},style:{width:"100%",padding:"9px",border:"1px solid var(--bd2)",borderRadius:8,background:"transparent",color:"var(--t2)",fontSize:12,fontWeight:600,cursor:"pointer"}},"Pokaż więcej wyników")
                      :ce("div",{style:{padding:"10px",textAlign:"center",color:"var(--t3)",fontSize:11}},filtered.length?"To wszystkie wyniki":"Brak wyników")))
              :(p.hasMore
                  ?ce("button",{onClick:function(){p.onLoadMore&&p.onLoadMore(p.folder);},disabled:p.loadingMore,style:{width:"100%",padding:"9px",border:"1px solid var(--bd2)",borderRadius:8,background:"transparent",color:"var(--t2)",fontSize:12,fontWeight:600,cursor:p.loadingMore?"default":"pointer",opacity:p.loadingMore?0.6:1}},p.loadingMore?"⏳ Wczytywanie…":"↓ Załaduj starsze wiadomości")
                  :null)
          )
        :null
    )
  );
}

// Pomocnik: zamienia HTML body z Outlooka na bezpieczny tekst do wyświetlenia
// Outlook może zwracać body jako HTML lub Text. Dla widoku w aplikacji konwertujemy
// HTML do "czystego" textu (zachowujemy paragrafy/linie), bo nie chcemy XSS-a.
function htmlToText(html){
  if(!html)return "";
  var tmp=document.createElement("div");
  tmp.innerHTML=html;
  // Usuń bloki <style>/<script>/<head> — ich zawartość tekstowa (CSS/JS) nie powinna być widoczna
  tmp.querySelectorAll("style,script,head").forEach(function(el){el.remove();});
  // <br> i bloki → newline
  tmp.querySelectorAll("br").forEach(function(br){br.replaceWith("\n");});
  tmp.querySelectorAll("p,div").forEach(function(p){p.append("\n");});
  return (tmp.innerText||tmp.textContent||"").trim();
}

// Mapuje surową wiadomość Graph → wewnętrzny kształt (spójny z efektem pobierającym foldery)
function mapGraphMsg(m,folder){
  var fromAddr=(m.from&&m.from.emailAddress)||{};
  var rec=(m.toRecipients&&m.toRecipients[0]&&m.toRecipients[0].emailAddress)||{};
  var isSent=folder==="sent";
  return {
    id:m.id,folder:folder,
    from:isSent?"":(fromAddr.address||""),
    fromName:isSent?"":(fromAddr.name||fromAddr.address||""),
    to:isSent?(rec.address||""):"",
    toName:isSent?(rec.name||rec.address||""):"",
    replyTo:isSent?"":((m.replyTo&&m.replyTo[0]&&m.replyTo[0].emailAddress&&m.replyTo[0].emailAddress.address)||""),
    replyToName:isSent?"":((m.replyTo&&m.replyTo[0]&&m.replyTo[0].emailAddress&&m.replyTo[0].emailAddress.name)||""),
    cc:fmtRecipients(m.ccRecipients),
    toAll:recipObjs(m.toRecipients),
    ccAll:recipObjs(m.ccRecipients),
    subject:m.subject||"",
    date:m.sentDateTime||m.receivedDateTime||new Date().toISOString(),
    preview:m.bodyPreview||"",body:null,
    attachments:m.hasAttachments?[{name:"Za\u0142\u0105czniki"}]:[],
    hasAttachments:!!m.hasAttachments,
    conversationId:m.conversationId||null,
    isRead:isSent?true:(m.isRead!==false),
    isImportant:m.importance==="high",
    categories:m.categories||[]
  };
}

function MailPreview(p){
  var thread=p.thread; // {key, head, mails:[...]} albo null
  var us=React.useState, ue=React.useEffect;
  var sm=us(false),showMove=sm[0],setShowMove=sm[1];
  var sfm2=us(false),showFlags=sfm2[0],setShowFlags=sfm2[1];   // menu "Oznacz jako"
  var ssc=us(null),senderCard=ssc[0],setSenderCard=ssc[1];     // karta nadawcy (klik w inicjały)
  // Cache body per messageId — żeby przy ponownym kliknięciu nie pobierać znowu
  var sb=us({}),bodies=sb[0],setBodies=sb[1];
  var sl=us({}),loadingBody=sl[0],setLoadingBody=sl[1];
  // Zwinięte/rozwinięte wiadomości w wątku — domyślnie tylko najnowsza rozwinięta
  var se=us({}),expanded=se[0],setExpanded=se[1];
  // Cache załączników per messageId — pobierane on-demand przy rozwinięciu
  var sfa=us({}),fetchedAtts=sfa[0],setFetchedAtts=sfa[1];
  var sla=us({}),loadingAtts=sla[0],setLoadingAtts=sla[1];
  var szb=us({}),zipBusy=szb[0],setZipBusy=szb[1];   // messageId → tekst postępu pobierania ZIP-a
  var sae=us({}),attErrors=sae[0],setAttErrors=sae[1];   // messageId → true, gdy pobranie załączników się nie udało
  // Resolved srcDoc per messageId — aktualizowany po załadowaniu obrazków cid:
  var ssd=us({}),resolvedSrcDocs=ssd[0],setResolvedSrcDocs=ssd[1];
  // Galeria (lightbox) załączników-obrazków: {mid, idx} albo null
  var slb=us(null),lightbox=slb[0],setLightbox=slb[1];
  var slbl=us(false),lbLoading=slbl[0],setLbLoading=slbl[1];
  var slbt=us(0),lbTick=slbt[0],setLbTick=slbt[1]; // wymusza re-render po dociągnięciu obrazka do cache

  // Buduje pełny srcDoc z podmienionym cid:→data: i zapisuje w stanie
  // Wywoływany po każdym załadowaniu obrazka, żeby iframe się odświeżył
  function buildSrcDoc(mid,htmlContent){
    // Wyjatek w budowaniu srcDoc zostawial resolvedSrcDocs[mid] pusty,
    // a iframe dostawal srcDoc="" -> bialy prostokat bez sladu w UI.
    try{ buildSrcDocUnsafe(mid,htmlContent); }
    catch(err){
      console.error("[mail] buildSrcDoc failed dla",mid,err);
      var esc=String(htmlContent||"").replace(/&/g,"&amp;").replace(/</g,"&lt;");
      var fb="<!DOCTYPE html><html><head><meta charset='UTF-8'></head><body style=\"margin:0;padding:16px 20px;"
        +"font:13px Montserrat,Arial,sans-serif;color:#1a1a1a;white-space:pre-wrap;word-break:break-word;\">"+esc+"</body></html>";
      setResolvedSrcDocs(function(prev){var n=Object.assign({},prev);n[mid]=fb;return n;});
    }
  }

  function buildSrcDocUnsafe(mid,htmlContent){
    var IFRAME_STYLES="@import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700&display=swap');html{-webkit-text-size-adjust:100%;}body{margin:0;padding:16px 20px;overflow-wrap:anywhere;font-family:Montserrat,Arial,Helvetica,sans-serif;font-size:13px;color:#1a1a1a;background:#fff;line-height:1.75;word-break:break-word;}img{max-width:100%!important;height:auto!important;}table{max-width:100%!important;}blockquote{border-left:3px solid #ccc;padding-left:12px;color:#666;margin:8px 0;}a{color:#7c3aed;}p{margin:0 0 8px;}table{border-collapse:collapse;}td,th{padding:4px 8px;}@media(max-width:600px){body{padding:10px 12px!important;font-size:15px!important;line-height:1.6!important;}}";
    var cache=window._porterAttImgCache||{};
    // Usuń <script> i obsługę zdarzeń — sandbox i tak je blokuje, ale to ucisza ostrzeżenia w konsoli
    var clean=(htmlContent||"").replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi,"").replace(/\son\w+\s*=\s*"[^"]*"/gi,"").replace(/\son\w+\s*=\s*'[^']*'/gi,"");
    // Niektóre maile (newslettery/cenniki dostawców, np. z Mailchimp/GetResponse) przychodzą
    // z Grapha jako PEŁNY dokument HTML (własny <!doctype><html><head><style>...<body>...).
    // Zagnieżdżenie takiego dokumentu wewnątrz naszej własnej powłoki <html><body> tworzy
    // podwójny <html>/<head>/<body> — przeglądarka dostaje niepoprawny DOM i renderuje pustą
    // (białą) stronę, mimo że treść "załadowała się" poprawnie. Wyciągamy więc samą zawartość
    // <body> i dokładamy oryginalne <style> z <head>, żeby layout maila się nie rozjechał.
    var extraStyles="";
    var styleMatches=clean.match(/<style[^>]*>[\s\S]*?<\/style>/gi);
    if(styleMatches)extraStyles=styleMatches.join("");
    var bodyMatch=clean.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    if(bodyMatch)clean=bodyMatch[1];
    // Wymuś otwieranie linków w nowej karcie — sandbox iframe'a blokuje nawigację
    // samego iframe'a/top window, więc bez target="_blank" klik w link nic nie robi.
    clean=clean.replace(/<a\b((?:(?!target=)[^>])*)>/gi,function(whole,attrs){
      var withoutRel=attrs.replace(/\srel=["'][^"']*["']/gi,"");
      return "<a"+withoutRel+' target="_blank" rel="noopener noreferrer">';
    });
    var resolved=clean.replace(/<img\b[^>]*\bsrc=["']cid:([^"'>]+)["'][^>]*>/gi,function(whole,cid){
      var cleanCid=cid.replace(/^<|>$/g,"").trim();
      var dataUri=cache[mid+"__cid__"+cleanCid];
      // Jeśli mamy obrazek w cache — osadź inline, inaczej usuń <img> (obrazki dostępne jako kafelki nad mailem)
      if(dataUri)return whole.replace(/src=["']cid:[^"'>]+["']/i,'src="'+dataUri+'"');
      return "";
    });
    var doc="<!DOCTYPE html><html><head><meta charset='UTF-8'><style>"+IFRAME_STYLES+"</style>"+extraStyles+"</head><body>"+resolved+"</body></html>";
    setResolvedSrcDocs(function(prev){var n=Object.assign({},prev);n[mid]=doc;return n;});
  }



  // Pobiera załączniki jednym GET BEZ $select — zwraca metadane + contentBytes (<3MB) + contentId.
  // $select=contentId daje 400, bo contentId nie jest polem bazowego attachment (tylko fileAttachment).
  // B\u0142\u0105d pobierania za\u0142\u0105cznik\u00f3w pokazujemy w UI (z przyciskiem "Spr\u00f3buj ponownie") \u2014
  // wcze\u015bniej pora\u017cka ko\u0144czy\u0142a si\u0119 pust\u0105 list\u0105 i u\u017cytkownik my\u015bla\u0142, \u017ce maila nie ma za\u0142\u0105cznik\u00f3w.
  function failAttachments(mid){
    setFetchedAtts(function(prev){var n=Object.assign({},prev);n[mid]=[];return n;});
    setLoadingAtts(function(prev){var n=Object.assign({},prev);n[mid]=false;return n;});
    setAttErrors(function(prev){var n=Object.assign({},prev);n[mid]=true;return n;});
  }
  function fetchAttachments(mid){
    if(!mid)return;
    // Placeholder \u015bwie\u017co wys\u0142anego maila (id "m_...") \u2014 Graph go jeszcze nie zna
    if(String(mid).indexOf("m_")===0)return;
    if(fetchedAtts[mid]&&fetchedAtts[mid].length>0)return;
    if(loadingAtts[mid])return;
    setLoadingAtts(function(prev){var n=Object.assign({},prev);n[mid]=true;return n;});
    setAttErrors(function(prev){if(!prev[mid])return prev;var n=Object.assign({},prev);delete n[mid];return n;});
    doFetchAttachments(mid,0);
  }
  function retryAttachments(mid){
    setFetchedAtts(function(prev){var n=Object.assign({},prev);delete n[mid];return n;});
    setAttErrors(function(prev){var n=Object.assign({},prev);delete n[mid];return n;});
    setLoadingAtts(function(prev){var n=Object.assign({},prev);n[mid]=true;return n;});
    doFetchAttachments(mid,0);
  }
  // tryNo \u2014 numer pr\u00f3by przy throttlingu (429): do 3 ponowie\u0144 zamiast jednego
  function doFetchAttachments(mid,tryNo){
    mailGetToken().then(function(tok){
      if(tok&&p.onTokenRefresh)p.onTokenRefresh(tok);
      var useToken=tok||p.accessToken;
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments",{
        headers:{"Authorization":"Bearer "+useToken}
      });
    })
    .then(function(r){
      if(r.status===429){
        if(tryNo>=3){failAttachments(mid);return null;}
        var wait=Math.max(parseInt(r.headers.get("Retry-After")||"2",10)||2,1)*1000;
        setTimeout(function(){doFetchAttachments(mid,tryNo+1);},wait);
        return null;
      }
      if(!r.ok){console.error("[mail] fetchAttachments HTTP "+r.status+" dla",mid);failAttachments(mid);return null;}
      return r.json();
    })
    .then(function(data){
      if(!data)return;
      var list=(data.value)||[];
      var metaList=list.map(function(a){return {id:a.id,name:a.name,size:a.size,contentType:a.contentType,contentId:a.contentId||null,isInline:!!a.isInline};});
      setFetchedAtts(function(prev){var n=Object.assign({},prev);n[mid]=metaList;return n;});
      setLoadingAtts(function(prev){var n=Object.assign({},prev);n[mid]=false;return n;});
      // Cache miniatur obrazków — contentBytes już mamy z tego samego requestu (pliki <3MB)
      if(!window._porterAttImgCache)window._porterAttImgCache={};
      var gotImg=false;
      list.forEach(function(att){
        if(!att.contentType||att.contentType.indexOf("image/")!==0)return;
        if(!att.contentBytes)return; // plik >3MB — brak miniatury, ale klik pobierze osobno
        var dataUri="data:"+att.contentType+";base64,"+att.contentBytes;
        window._porterAttImgCache[mid+"__"+att.id]=dataUri;
        if(att.contentId){
          var cleanCid=att.contentId.replace(/^<|>$/g,"");
          window._porterAttImgCache[mid+"__cid__"+cleanCid]=dataUri;
        }
        gotImg=true;
      });
      if(gotImg){
        setFetchedAtts(function(prev){return Object.assign({},prev);});
        var bodyObj=bodies[mid];
        if(bodyObj&&bodyObj.isHtml&&bodyObj.content)buildSrcDoc(mid,bodyObj.content);
      }
    })
    .catch(function(){failAttachments(mid);});
  }

  // ── Galeria obrazków ────────────────────────────────────────────────────
  // Załączniki-obrazki danej wiadomości (kolejność taka jak kafelków)
  function imageAtts(mid){
    return (fetchedAtts[mid]||[]).filter(function(a){
      return a.contentType&&a.contentType.indexOf("image/")===0;
    });
  }

  // Data-URI obrazka z cache; jeśli brak (plik >3MB) — dociąga z Graph i cache'uje
  function ensureAttImage(mid,att){
    if(!window._porterAttImgCache)window._porterAttImgCache={};
    var key=mid+"__"+att.id;
    if(window._porterAttImgCache[key])return Promise.resolve(window._porterAttImgCache[key]);
    setLbLoading(true);
    return mailGetToken().then(function(tok){
      if(tok&&p.onTokenRefresh)p.onTokenRefresh(tok);
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments/"+att.id,{
        headers:{"Authorization":"Bearer "+(tok||p.accessToken)}
      });
    })
    .then(function(r){return r.ok?r.json():null;})
    .then(function(data){
      setLbLoading(false);
      if(!data||!data.contentBytes)return null;
      var uri="data:"+(att.contentType||data.contentType||"image/jpeg")+";base64,"+data.contentBytes;
      window._porterAttImgCache[key]=uri;
      setLbTick(function(t){return t+1;});
      return uri;
    })
    .catch(function(){setLbLoading(false);return null;});
  }

  function openLightbox(mid,attId){
    var imgs=imageAtts(mid);
    var idx=-1;
    imgs.forEach(function(a,i){if(a.id===attId)idx=i;});
    if(idx<0)idx=0;
    setLightbox({mid:mid,idx:idx});
    if(imgs[idx])ensureAttImage(mid,imgs[idx]);
  }

  function lightboxStep(delta){
    if(!lightbox)return;
    var imgs=imageAtts(lightbox.mid);
    if(imgs.length<2)return;
    var ni=(lightbox.idx+delta+imgs.length)%imgs.length;
    setLightbox({mid:lightbox.mid,idx:ni});
    if(imgs[ni])ensureAttImage(lightbox.mid,imgs[ni]);
  }

  // Nawigacja klawiaturą w galerii: ← → Esc
  ue(function(){
    if(!lightbox)return;
    function onKey(e){
      if(e.key==="Escape"){setLightbox(null);}
      else if(e.key==="ArrowRight"){e.preventDefault();lightboxStep(1);}
      else if(e.key==="ArrowLeft"){e.preventDefault();lightboxStep(-1);}
    }
    window.addEventListener("keydown",onKey);
    // Znacznik "otwarta galeria" — klawisz Delete na liście maili nie może wtedy kasować wątku.
    window.__pdMailLightbox=true;
    return function(){window.removeEventListener("keydown",onKey);window.__pdMailLightbox=false;};
  // eslint-disable-next-line
  },[lightbox]);

  // Otwiera plik załącznika w nowym oknie (obrazki/PDF wyświetlają się, reszta pobiera)
  function downloadAttachment(mid,attId,attName,contentType){
    // Otwórz okno OD RAZU (synchronicznie) — inaczej przeglądarka zablokuje popup po async fetch
    var win=window.open("","_blank");
    if(win){win.document.write("<!DOCTYPE html><html><head><meta charset='UTF-8'><title>"+(attName||"Za\u0142\u0105cznik")+"</title></head><body style='margin:0;background:#1a1a1a;display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial,sans-serif;color:#aaa;'>\u23F3 \u0141adowanie\u2026</body></html>");}
    mailGetToken().then(function(tok){
      if(tok&&p.onTokenRefresh)p.onTokenRefresh(tok);
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments/"+attId,{
        headers:{"Authorization":"Bearer "+(tok||p.accessToken)}
      });
    })
    .then(function(r){return r.ok?r.json():null;})
    .then(function(data){
      if(!data||!data.contentBytes){if(win)win.close();alert("Nie uda\u0142o si\u0119 pobra\u0107 za\u0142\u0105cznika.");return;}
      var ct=contentType||data.contentType||"application/octet-stream";
      var byteStr=atob(data.contentBytes);
      var ab=new ArrayBuffer(byteStr.length);
      var ia=new Uint8Array(ab);
      for(var i=0;i<byteStr.length;i++)ia[i]=byteStr.charCodeAt(i);
      var blob=new Blob([ab],{type:ct});
      var url=URL.createObjectURL(blob);
      var isViewable=ct.indexOf("image/")===0||ct.indexOf("pdf")>=0;
      if(win&&isViewable){
        // Obrazek/PDF — pokaż bezpośrednio w nowym oknie
        if(ct.indexOf("image/")===0){
          win.document.open();
          win.document.write("<!DOCTYPE html><html><head><meta charset='UTF-8'><title>"+(attName||"obraz")+"</title></head><body style='margin:0;background:#1a1a1a;display:flex;align-items:center;justify-content:center;min-height:100vh;'><img src='"+url+"' style='max-width:100%;max-height:100vh;object-fit:contain;'/></body></html>");
          win.document.close();
        } else {
          win.location.href=url;
        }
      } else if(win){
        // Inny typ — wymuś pobranie
        var a=win.document.createElement("a");
        a.href=url; a.download=attName||"za\u0142\u0105cznik"; win.document.body.appendChild(a); a.click();
        setTimeout(function(){win.close();},500);
      } else {
        // Popup zablokowany — fallback do pobierania w bieżącej karcie
        var a2=document.createElement("a");
        a2.href=url; a2.download=attName||"za\u0142\u0105cznik"; a2.click();
      }
      setTimeout(function(){URL.revokeObjectURL(url);},60000);
    })
    .catch(function(){if(win)win.close();alert("B\u0142\u0105d pobierania za\u0142\u0105cznika.");});
  }

  // Załączniki do ZIP-a = dokładnie to, co widać jako kafelki nad treścią maila.
  // Nie filtrujemy po isInline/cid: Apple Mail i Gmail oznaczają tak zwykłe zdjęcia i PDF-y.
  function zipAttachments(mid){
    return fetchedAtts[mid]||[];
  }
  // Pobiera WSZYSTKIE załączniki wiadomości jako jeden plik ZIP.
  // Pliki dociągamy po kolei (Graph throttluje równoległe zapytania), z jednym ponowieniem przy 429.
  function downloadAllAttachments(mid,subject){
    var list=zipAttachments(mid);
    if(!list.length||zipBusy[mid])return;
    function setProg(v){setZipBusy(function(prev){var n=Object.assign({},prev);if(v)n[mid]=v;else delete n[mid];return n;});}
    function fetchOne(att,retry){
      return mailGetToken().then(function(tok){
        if(tok&&p.onTokenRefresh)p.onTokenRefresh(tok);
        return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments/"+att.id,{
          headers:{"Authorization":"Bearer "+(tok||p.accessToken)}
        });
      }).then(function(r){
        if(r.status===429&&!retry){
          var wait=Math.max(parseInt(r.headers.get("Retry-After")||"2",10)||2,1)*1000;
          return new Promise(function(res){setTimeout(res,wait);}).then(function(){return fetchOne(att,true);});
        }
        return r.ok?r.json():null;
      });
    }
    var files=[],failed=[];
    setProg("0/"+list.length);
    list.reduce(function(chain,att,i){
      return chain.then(function(){
        setProg((i+1)+"/"+list.length);
        return fetchOne(att,false).then(function(data){
          if(data&&data.contentBytes)files.push({name:att.name||("zalacznik-"+(i+1)),data:base64ToBytes(data.contentBytes)});
          else failed.push(att.name||"załącznik");
        }).catch(function(){failed.push(att.name||"załącznik");});
      });
    },Promise.resolve()).then(function(){
      setProg(null);
      if(!files.length){alert("Nie udało się pobrać załączników.");return;}
      var blob=buildZip(files);
      var url=URL.createObjectURL(blob);
      var a=document.createElement("a");
      a.href=url;
      a.download=safeFileName("Załączniki - "+(subject||"wiadomość"),"zalaczniki").slice(0,100)+".zip";
      document.body.appendChild(a);a.click();document.body.removeChild(a);
      setTimeout(function(){URL.revokeObjectURL(url);},60000);
      if(failed.length)alert("Nie udało się pobrać "+failed.length+" z "+list.length+" plików:\n"+failed.join("\n")+"\n\nPozostałe są w archiwum ZIP.");
    }).catch(function(){setProg(null);alert("Błąd tworzenia archiwum ZIP.");});
  }

  function fetchBody(mid,_retry){
    if(!mid)return;
    if(bodies[mid]||loadingBody[mid])return;
    setLoadingBody(function(prev){var n=Object.assign({},prev);n[mid]=true;return n;});
    mailGetToken().then(function(tok){
      if(tok&&p.onTokenRefresh)p.onTokenRefresh(tok);
      var useToken=tok||p.accessToken;
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"?$select=body",{
        headers:{"Authorization":"Bearer "+useToken}
      });
    })
    .then(function(r){
      if(r.status===429){
        // Graph throttling — retry po Retry-After lub 2s
        var wait=parseInt(r.headers.get("Retry-After")||"2",10)*1000;
        setLoadingBody(function(prev){var n=Object.assign({},prev);n[mid]=false;return n;});
        if(!_retry){setTimeout(function(){fetchBody(mid,true);},wait);}
        return null;
      }
      if(!r.ok){
        // Graph zwrocil blad (401/403/404/5xx). Wczesniej wracalismy null i
        // loadingBody[mid] zostawalo TRUE na zawsze -> wieczny spinner bez retry.
        console.error("[mail] fetchBody HTTP "+r.status+" dla",mid);
        setBodyError(mid,"B\u0142\u0105d pobierania tre\u015bci (HTTP "+r.status+")");
        return null;
      }
      return r.json();
    })
    .then(function(data){
      if(!data)return;
      var rawContent="";
      var isHtml=false;
      if(data&&data.body){
        isHtml=!!(data.body.contentType&&data.body.contentType.toLowerCase()==="html");
        rawContent=data.body.content||"";
      }
      setBodies(function(prev){var n=Object.assign({},prev);n[mid]={isHtml:isHtml,content:rawContent||"(pusta tre\u015b\u0107)"};return n;});
      setLoadingBody(function(prev){var n=Object.assign({},prev);n[mid]=false;return n;});
    })
    .catch(function(err){
      console.error("[mail] fetchBody wyjatek dla",mid,err);
      setBodyError(mid,"B\u0142\u0105d pobierania tre\u015bci: "+((err&&err.message)||err));
    });
  }

  // Zapisuje blad pobierania jako PELNOPRAWNY obiekt body (nie goly string).
  // Wczesniej catch zapisywal string -> bodyObj.content bylo undefined,
  // a hasBody bylo true, wiec render pokazywal pusty (bialy) prostokat.
  function setBodyError(mid,msg){
    setBodies(function(prev){var n=Object.assign({},prev);n[mid]={isHtml:false,content:msg,error:true};return n;});
    setLoadingBody(function(prev){var n=Object.assign({},prev);n[mid]=false;return n;});
  }

  // Ponowna proba pobrania tresci — czysci cache, zeby fetchBody nie zrobil early-return
  function retryBody(mid){
    setBodies(function(prev){var n=Object.assign({},prev);delete n[mid];return n;});
    setResolvedSrcDocs(function(prev){var n=Object.assign({},prev);delete n[mid];return n;});
    setLoadingBody(function(prev){var n=Object.assign({},prev);delete n[mid];return n;});
    setTimeout(function(){fetchBody(mid);},60);
  }

  // Przy zmianie wątku — rozwiń najnowszą wiadomość i pobierz jej body jeśli jeszcze nie ma
  ue(function(){
    setLightbox(null);
    if(!thread)return;
    var head=thread.head;
    if(head){
      setExpanded(function(prev){var n={};n[head.id]=true;return n;});
      if(!head.body&&!bodies[head.id])fetchBody(head.id);
      // Lokalny mail (np. dopiero wysłany) ma już body w m.body — zbuduj srcDoc od razu
      if(head.body&&/<[a-z][\s\S]*>/i.test(head.body)&&!resolvedSrcDocs[head.id])buildSrcDoc(head.id,head.body);
      // Opóźnienie 350ms — Graph throttling: body i attachments nie mogą lecieć jednocześnie
      var t=setTimeout(function(){fetchAttachments(head.id);},350);
      return function(){clearTimeout(t);};
    }
  // eslint-disable-next-line
  },[thread?thread.key:null]);

  // Gdy body załadowane — zbuduj srcDoc (pierwsze przybliżenie bez obrazków cid:)
  // Po załadowaniu każdego obrazka buildSrcDoc jest wywoływane ponownie
  ue(function(){
    var mids=Object.keys(bodies);
    mids.forEach(function(mid){
      var bodyObj=bodies[mid];
      if(bodyObj&&bodyObj.isHtml&&bodyObj.content&&!resolvedSrcDocs[mid]){
        buildSrcDoc(mid,bodyObj.content);
      }
    });
  // eslint-disable-next-line
  },[bodies]);

  if(!thread)return ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",gap:12,color:"var(--t3)"}},
    ce("div",{style:{fontSize:48,opacity:0.2}},"\uD83D\uDCE9"),
    ce("div",{style:{fontSize:13}},"Wybierz wiadomo\u015b\u0107")
  );

  // mails posortowane od najnowszej do najstarszej (już posortowane w MailList)
  var mails=thread.mails;
  var head=thread.head;

  function displayPerson(m){
    if(m.folder==="inbox")return {name:m.fromName||m.from||"(bez nadawcy)",addr:m.from||""};
    return {name:m.toName||m.to||"(bez adresata)",addr:m.to||""};
  }

  function toggleExpand(mid){
    setExpanded(function(prev){
      var n=Object.assign({},prev);
      n[mid]=!n[mid];
      return n;
    });
    if(!expanded[mid]){
      // Przy rozwijaniu pobierz body jeśli jeszcze nie ma
      var msg=mails.find(function(x){return x.id===mid;});
      if(msg&&!msg.body&&!bodies[mid])fetchBody(mid);
      // Zawsze próbuj — inline images dają hasAttachments=false
      fetchAttachments(mid);
    }
  }

  // Header wątku — bierze nazwę z najnowszej wiadomości
  var headPerson=displayPerson(head);
  // "Ważne" traktujemy jak flagę — jedno menu obsługuje importance i kategorie tenanta
  var previewFlags=[{id:"__important",label:"Wa\u017cne",color:"var(--red)",important:true}].concat(p.flags||[]);
  var headFlags=previewFlags.filter(function(fl){
    return fl.important?!!head.isImportant:(head.categories||[]).indexOf(fl.category)>=0;
  });

  // ── Overlay galerii ─────────────────────────────────────────────────────
  var lbNode=null;
  if(lightbox){
    var lbImgs=imageAtts(lightbox.mid);
    var lbAtt=lbImgs[lightbox.idx]||null;
    var lbSrc=(lbAtt&&window._porterAttImgCache)?window._porterAttImgCache[lightbox.mid+"__"+lbAtt.id]||null:null;
    var LB_NAV={position:"absolute",top:"50%",transform:"translateY(-50%)",width:46,height:46,borderRadius:"50%",
      border:"none",background:"rgba(255,255,255,0.16)",color:"#fff",fontSize:24,lineHeight:1,cursor:"pointer",
      display:"flex",alignItems:"center",justifyContent:"center"};
    var LB_BTN={border:"none",background:"rgba(255,255,255,0.16)",color:"#fff",borderRadius:8,
      padding:"6px 12px",fontSize:14,cursor:"pointer",flexShrink:0};
    lbNode=ce("div",{"data-tick":lbTick,
      onClick:function(){setLightbox(null);},
      style:{position:"fixed",top:0,left:0,right:0,bottom:0,zIndex:9999,background:"rgba(15,15,18,0.93)",
        display:"flex",alignItems:"center",justifyContent:"center"}},
      // Górny pasek
      ce("div",{onClick:function(e){e.stopPropagation();},
        style:{position:"absolute",top:0,left:0,right:0,display:"flex",alignItems:"center",gap:10,
          padding:"14px 18px",color:"#fff",background:"linear-gradient(180deg,rgba(0,0,0,0.6),transparent)"}},
        ce("span",{style:{fontSize:13,fontWeight:600,flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},
          (lbAtt&&lbAtt.name)||"obraz"),
        lbImgs.length>1?ce("span",{style:{fontSize:12,opacity:0.75,flexShrink:0}},(lightbox.idx+1)+" / "+lbImgs.length):null,
        ce("button",{title:"Pobierz / otw\u00f3rz w nowym oknie",style:LB_BTN,
          onClick:function(){if(lbAtt)downloadAttachment(lightbox.mid,lbAtt.id,lbAtt.name,lbAtt.contentType);}},"\u2913"),
        ce("button",{title:"Zamknij (Esc)",style:LB_BTN,onClick:function(){setLightbox(null);}},"\u2715")
      ),
      // Obraz
      ce("div",{onClick:function(e){e.stopPropagation();},
        style:{display:"flex",alignItems:"center",justifyContent:"center",maxWidth:"90vw",maxHeight:"80vh"}},
        lbSrc
          ?ce("img",{src:lbSrc,alt:(lbAtt&&lbAtt.name)||"",
            style:{maxWidth:"90vw",maxHeight:"80vh",objectFit:"contain",borderRadius:8,
              boxShadow:"0 8px 40px rgba(0,0,0,0.55)",display:"block"}})
          :ce("div",{style:{color:"#bbb",fontSize:14,fontStyle:"italic"}},
            lbLoading?"\u23F3 \u0141adowanie obrazu\u2026":"Nie uda\u0142o si\u0119 wczyta\u0107 obrazu")
      ),
      // Strzałki
      lbImgs.length>1?ce("button",{title:"Poprzedni (\u2190)",style:Object.assign({},LB_NAV,{left:16}),
        onClick:function(e){e.stopPropagation();lightboxStep(-1);}},"\u2039"):null,
      lbImgs.length>1?ce("button",{title:"Nast\u0119pny (\u2192)",style:Object.assign({},LB_NAV,{right:16}),
        onClick:function(e){e.stopPropagation();lightboxStep(1);}},"\u203a"):null,
      // Pasek miniatur
      lbImgs.length>1?ce("div",{onClick:function(e){e.stopPropagation();},
        style:{position:"absolute",bottom:0,left:0,right:0,display:"flex",gap:8,justifyContent:"center",
          overflowX:"auto",padding:"14px 18px",background:"linear-gradient(0deg,rgba(0,0,0,0.6),transparent)"}},
        lbImgs.map(function(a,i){
          var th=(window._porterAttImgCache&&window._porterAttImgCache[lightbox.mid+"__"+a.id])||null;
          return ce("div",{key:a.id||i,title:a.name||"",
            onClick:function(){setLightbox({mid:lightbox.mid,idx:i});ensureAttImage(lightbox.mid,a);},
            style:{width:56,height:56,flexShrink:0,borderRadius:6,cursor:"pointer",overflow:"hidden",
              border:i===lightbox.idx?"2px solid #fff":"2px solid rgba(255,255,255,0.25)",
              opacity:i===lightbox.idx?1:0.6,background:"rgba(255,255,255,0.1)",
              display:"flex",alignItems:"center",justifyContent:"center"}},
            th?ce("img",{src:th,alt:"",style:{width:"100%",height:"100%",objectFit:"cover",display:"block"}})
              :ce("span",{style:{fontSize:18}},"\uD83D\uDDBC\uFE0F")
          );
        })
      ):null
    );
  }

  // Wąski ekran (telefon): nagłówek z przyciskami zajmuje pół ekranu, więc przewija się razem z treścią
  var narrow=typeof window!=="undefined"&&window.innerWidth<720;
  return ce("div",{style:narrow?{display:"block",height:"100%",overflowY:"auto",WebkitOverflowScrolling:"touch",overscrollBehaviorY:"contain"}:{display:"flex",flexDirection:"column",height:"100%"}},
    lbNode,
    senderCard?ce(ModalSender,{name:senderCard.name,email:senderCard.email,contacts:p.contacts||[],
      onAdded:function(row){if(p.onContactAdded)p.onContactAdded(row);},onUpdated:function(row){if(p.onContactUpdated)p.onContactUpdated(row);},onClose:function(){setSenderCard(null);}}):null,
    ce("div",{style:{padding:narrow?"6px 12px 10px":"16px 20px 14px",borderBottom:"1px solid var(--bd2)",flexShrink:0}},
      ce("div",{style:{fontWeight:700,fontSize:narrow?15:16,color:"var(--t1)",marginBottom:narrow?8:10,lineHeight:1.3,display:"flex",alignItems:"center",gap:8}},
        head.subject,
        mails.length>1?ce("span",{style:{fontSize:11,color:"var(--t3)",fontWeight:500,padding:"2px 8px",borderRadius:10,background:"var(--bg3)"}},mails.length+" wiadomo\u015bci"):null
      ),
      ce("div",{className:"pd-mail-actions",style:{display:"flex",gap:6,flexWrap:"wrap"}},
        p.activeFolder!=="trash"&&p.activeFolder!=="spam"
          ?ce("button",{onClick:function(){p.onReply&&p.onReply(head,bodies);},style:Object.assign({},BGHOST,{color:"var(--violet)",borderColor:"var(--violet)",fontWeight:600})},"\u21a9 Odpowiedz")
          :null,
        p.activeFolder!=="trash"&&p.activeFolder!=="spam"&&(p.activeFolder!=="sent"||((head.toAll||[]).length+(head.ccAll||[]).length)>1)
          ?ce("button",{onClick:function(){
              if(!p.onReplyAll)return;
              var senderObj=replyTarget(head,bodies,msAccount&&(msAccount.email||msAccount.username));
              var toList=(senderObj?[senderObj]:[]).concat(head.toAll||[]);
              p.onReplyAll(head,bodies,toList,head.ccAll||[]);
            },style:Object.assign({},BGHOST,{color:"var(--violet)",opacity:0.75})},"\u21a9 Odpowiedz wszystkim")
          :null,
        ce("button",{onClick:function(){p.onForward&&p.onForward(head,bodies);},style:BGHOST},"\u27A1 Przeka\u017c"),
        p.activeFolder==="inbox"
          ?ce("button",{onClick:function(){p.onMarkRead&&p.onMarkRead(head,!head.isRead);},style:BGHOST},head.isRead?"\uD83D\uDCEC Oznacz jako nieprzeczytane":"\uD83D\uDCEC Oznacz jako przeczytane")
          :null,
        // Jedno menu "Oznacz jako": Wa\u017cne (importance) + flagi tenanta (kategorie Outlooka)
        p.activeFolder!=="trash"&&p.activeFolder!=="spam"
          ?ce("div",{style:{position:"relative"},
              onMouseEnter:function(){setShowFlags(true);},
              onMouseLeave:function(){setShowFlags(false);}},
            ce("button",{onClick:function(){setShowFlags(function(v){return !v;});},
              style:Object.assign({},BGHOST,headFlags.length?{color:headFlags[0].color,borderColor:headFlags[0].color,fontWeight:700,background:headFlags[0].color+"1f"}:{})},
              "\u2691 "+(headFlags.length?headFlags.map(function(f){return f.label;}).join(", "):"Oznacz jako")+" \u25be"),
            showFlags?ce("div",{style:{position:"absolute",top:"100%",left:0,zIndex:350,minWidth:180,paddingTop:4}},
              ce("div",{style:{background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,
                boxShadow:"0 10px 30px rgba(0,0,0,0.22)",overflow:"hidden"}},
                previewFlags.map(function(fl,i){
                  var on=headFlags.indexOf(fl)>=0;
                  return ce("div",{key:fl.id,onClick:function(){
                      if(fl.important){p.onToggleImportant&&p.onToggleImportant(head);}
                      else {p.onToggleFlag&&p.onToggleFlag(head,fl);}
                    },
                    style:{display:"flex",alignItems:"center",gap:8,padding:"9px 12px",fontSize:12,cursor:"pointer",
                      borderTop:i===0?"none":"1px solid var(--bd3)",background:on?"var(--menu-hover)":"transparent"}},
                    ce("span",{style:{fontSize:14,color:fl.color,width:14,flexShrink:0}},"\u2691"),
                    ce("span",{style:{flex:1,color:"var(--t1)",fontWeight:on?700:500}},fl.label),
                    on?ce("span",{style:{fontSize:11,color:fl.color,fontWeight:700}},"\u2713"):null
                  );
                })
              )
            ):null
          )
          :null,
        ce("button",{onClick:p.onCalendar,style:BGHOST},"\uD83D\uDCC5 Dodaj do kalendarza"),
        p.activeFolder==="trash"||p.activeFolder==="spam"
          ?ce("button",{onClick:function(){p.onRestore&&p.onRestore(head);},style:Object.assign({},BGHOST,{color:"var(--gr)",borderColor:"var(--gr)"})},"↩ Przywróć do skrzynki")
          :null,
        p.activeFolder!=="trash"&&p.activeFolder!=="spam"
          ?ce("button",{onClick:function(){p.onSpam&&p.onSpam(head);},style:Object.assign({},BGHOST,{color:"var(--amber)",borderColor:"var(--amber)"})},"🚫 Spam")
          :null,
        ce("button",{onClick:function(){p.onTrash&&p.onTrash(head);},title:"Klawisz Delete / Backspace",style:Object.assign({},BGHOST,{color:"var(--red)",borderColor:"var(--red)"})},
          p.activeFolder==="trash"?"🗑️ Usu\u0144 na zawsze":"🗑️ Kosz"
        ),
        ce("div",{style:{position:"relative"}},
          ce("button",{onClick:function(){setShowMove(function(v){return !v;});},style:BGHOST},"\uD83D\uDCC1 Przenie\u015b \u25be"),
          showMove?ce("div",{style:{position:"absolute",top:"calc(100% + 4px)",left:0,background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,boxShadow:"0 10px 30px rgba(0,0,0,0.22)",zIndex:300,minWidth:190,overflow:"hidden"}},
            (p.customFolders||[]).length===0
              ?ce("div",{style:{padding:"12px 14px",fontSize:12,color:"var(--t3)",fontStyle:"italic"}},"Brak w\u0142asnych folder\u00f3w")
              :(p.customFolders||[]).map(function(f){
                return ce("div",{key:f.id,onClick:function(){p.onMove(head,f.id);setShowMove(false);},
                  style:{padding:"9px 14px",fontSize:13,cursor:"pointer",borderBottom:"1px solid var(--bd3)",display:"flex",alignItems:"center",gap:8}},
                  f.icon," ",f.label);
              })
          ):null
        )
      )
    ),
    ce("div",{style:narrow?{padding:"0 0 24px"}:{flex:1,overflowY:"auto"}},
      mails.map(function(m,idx){
        var per=displayPerson(m);
        var isExp=!!expanded[m.id];
        var bodyObj=bodies[m.id];
        // Zabezpieczenie: bodies[mid] MUSI byc obiektem {isHtml,content}.
        // Gdyby kiedykolwiek trafil tu goly string, zamien go na poprawny ksztalt.
        if(typeof bodyObj==="string")bodyObj={isHtml:false,content:bodyObj,error:true};
        var bodyErr=!!(bodyObj&&bodyObj.error);
        var mBodyIsHtml=m.body&&/<[a-z][\s\S]*>/i.test(m.body);
        var bodyIsHtml=!bodyErr&&((bodyObj&&bodyObj.isHtml)||mBodyIsHtml);
        var bodyContent=m.body||(bodyObj&&bodyObj.content)||"";
        var hasBody=!!(m.body||bodyObj);
        var loading=!!loadingBody[m.id];
        var sentByMe=m.folder==="sent";
        return ce("div",{key:m.id,style:{borderBottom:"1px solid var(--bd2)"}},
          ce("div",{onClick:function(){toggleExpand(m.id);},
            style:{padding:narrow?"10px 12px 8px":"14px 20px 10px",cursor:"pointer",display:"flex",gap:10,alignItems:"flex-start",
              background:isExp?"transparent":"var(--bg2)"}},
            ce("div",{title:"Poka\u017c kart\u0119 kontaktu",style:{cursor:"pointer",flexShrink:0,borderRadius:"50%"},
              onClick:function(e){e.stopPropagation();if(per.addr)setSenderCard({name:per.name,email:per.addr});}},
              ce(Avatar,{size:32,bg:sentByMe?"#a0956e":"#c8a96a",label:initials(per.name)})),
            ce("div",{style:{flex:1,minWidth:0}},
              ce("div",{style:{display:"flex",alignItems:"baseline",justifyContent:"space-between",gap:10,marginBottom:2}},
                ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},
                  sentByMe?ce("span",{style:{color:"var(--t3)",fontWeight:500,marginRight:4}},"Ja \u2192"):null,
                  per.name
                ),
                ce("div",{style:{display:"flex",alignItems:"center",gap:8,flexShrink:0}},
                  ce("span",{style:{fontSize:11,color:"var(--t3)"}},
                    new Date(m.date).toLocaleString("pl-PL",{day:"2-digit",month:"short",year:"2-digit",hour:"2-digit",minute:"2-digit"})
                  ),
                  ce("span",{style:{fontSize:11,color:"var(--t3)"}},isExp?"\u25B4":"\u25BE")
                )
              ),
              ce("div",{style:{fontSize:11,color:"var(--t3)"}},per.addr),
              (isExp&&m.cc)?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},"DW: "+m.cc):null,
              !isExp?ce("div",{style:{fontSize:12,color:"var(--t2)",marginTop:4,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},m.preview):null
            )
          ),
          isExp?ce("div",{style:{padding:narrow?"0 0 12px":"8px 12px 16px",background:"transparent"}},
            // \u015awie\u017co wys\u0142any mail: mamy tylko lokalny placeholder (id "m_..."), Graph
            // nie zwr\u00f3ci dla niego za\u0142\u0105cznik\u00f3w \u2014 pokazujemy list\u0119 z kompozytora.
            (String(m.id).indexOf("m_")===0&&(m.localAttachments||[]).length>0)
              ?ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10,padding:"0 4px"}},
                  (m.localAttachments||[]).map(function(att,j){
                    return ce("div",{key:att.id||j,
                      style:{display:"flex",alignItems:"center",gap:6,padding:"7px 14px 7px 10px",borderRadius:10,
                        background:"var(--bg3)",border:"1px solid var(--bd2)",fontSize:12}},
                      ce("span",{style:{fontSize:16}},"\uD83D\uDCCE"),
                      ce("span",{style:{color:"var(--t1)",fontWeight:500,minWidth:0,overflowWrap:"anywhere"}},att.name||"Za\u0142\u0105cznik"),
                      att.size?ce("span",{style:{color:"var(--t3)",fontSize:10,marginLeft:4}},fmtBytes(att.size)):null
                    );
                  })
                )
              :null,
            (attErrors[m.id]&&!loadingAtts[m.id])
              ?ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:10,padding:"0 4px",fontSize:12,color:"var(--red)"}},
                  ce("span",null,"⚠️ Nie udało się pobrać załączników."),
                  ce("button",{onClick:function(){retryAttachments(m.id);},
                    style:{padding:"5px 12px",borderRadius:8,border:"1px solid var(--bd2)",background:"transparent",
                      color:"var(--t1)",fontSize:12,fontWeight:600,cursor:"pointer"}},"↻ Spróbuj ponownie")
                )
              :null,
            (loadingAtts[m.id]||(fetchedAtts[m.id]&&fetchedAtts[m.id].length>0))?ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10,padding:"0 4px"}},
              loadingAtts[m.id]
                ?ce("div",{style:{fontSize:11,color:"var(--t3)",fontStyle:"italic"}},"\u23F3 \u0141adowanie za\u0142\u0105cznik\u00f3w\u2026")
                :(zipAttachments(m.id).length>1?[ce("div",{key:"zip-all",style:{display:"flex",alignItems:"center",gap:10,width:"100%",fontSize:12,color:"var(--t2)"}},
                    ce("span",null,"\uD83D\uDCCE Za\u0142\u0105czniki: "+zipAttachments(m.id).length),
                    ce(Btn,{size:"sm",variant:"outline",icon:"\uD83D\uDCE6",disabled:!!zipBusy[m.id],
                      title:"Pobierz wszystkie za\u0142\u0105czniki jako jeden plik ZIP",
                      onClick:function(){downloadAllAttachments(m.id,m.subject||head.subject);}},
                      zipBusy[m.id]?"Pakowanie\u2026 "+zipBusy[m.id]:"Zapisz wszystkie (ZIP)"))]:[]).concat((fetchedAtts[m.id]||[]).map(function(att,j){
                  var isImg=att.contentType&&att.contentType.startsWith("image/");
                  var isPdf=att.contentType&&att.contentType.includes("pdf");
                  var cacheKey=m.id+"__"+att.id;
                  var imgSrc=window._porterAttImgCache&&window._porterAttImgCache[cacheKey]||null;
                  // Obrazek z miniaturą w cache — pokaż podgląd, klik otwiera w nowym oknie
                  if(isImg&&imgSrc){
                    return ce("div",{key:att.id||j,
                      title:"Kliknij, aby otworzy\u0107 galeri\u0119",
                      style:{display:"flex",flexDirection:"column",alignItems:"center",gap:4,cursor:"pointer"},
                      onClick:function(){openLightbox(m.id,att.id);}},
                      ce("img",{src:imgSrc,alt:att.name||"",
                        style:{maxWidth:140,maxHeight:140,borderRadius:8,border:"1px solid var(--bd2)",
                          objectFit:"cover",boxShadow:"0 2px 8px rgba(0,0,0,0.13)",display:"block"}}),
                      ce("div",{style:{fontSize:10,color:"var(--t3)",maxWidth:140,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},(att.name||"obraz"))
                    );
                  }
                  // Obrazek bez miniatury (jeszcze nie pobrany) lub inny plik — kafelek klikalny
                  return ce("div",{key:att.id||j,
                    title:isImg?"Kliknij, aby otworzy\u0107 galeri\u0119":"Kliknij, aby otworzy\u0107 w nowym oknie",
                    onClick:function(){
                      if(isImg)openLightbox(m.id,att.id);
                      else downloadAttachment(m.id,att.id,att.name,att.contentType);
                    },
                    style:{display:"flex",alignItems:"center",gap:6,padding:"7px 14px 7px 10px",borderRadius:10,
                      background:"var(--bg3)",border:"1px solid var(--bd2)",fontSize:12,cursor:"pointer",
                      boxShadow:"0 1px 3px rgba(0,0,0,0.07)"}},
                    ce("span",{style:{fontSize:16}},isPdf?"\uD83D\uDCC4":isImg?"\uD83D\uDDBC\uFE0F":"\uD83D\uDCCE"),
                    ce("span",{style:{color:"var(--t1)",fontWeight:500,minWidth:0,overflowWrap:"anywhere"}},att.name||"Za\u0142\u0105cznik"),
                    att.size?ce("span",{style:{color:"var(--t3)",fontSize:10,marginLeft:4}},fmtBytes(att.size)):null,
                    ce("span",{style:{fontSize:11,color:"var(--accent)",marginLeft:6,fontWeight:700}},isImg?"\uD83D\uDD0D":"\u2197")
                  );
                }))
            ):null,
            ce("div",{style:narrow?{background:"#fff",overflow:"hidden",minHeight:60,borderTop:"1px solid var(--bd2)"}:{background:"var(--bg2)",borderRadius:10,border:"1px solid var(--bd2)",
              boxShadow:"0 1px 6px rgba(0,0,0,0.08)",overflow:"hidden",minHeight:60}},
              loading
                ?ce("div",{style:{padding:"18px 20px",color:"#888",fontStyle:"italic",fontSize:13}},"\u23F3 Wczytywanie tre\u015bci\u2026")
                :bodyErr
                  ?ce("div",{style:{padding:"16px 20px",fontSize:13,color:"var(--red)",display:"flex",
                      alignItems:"center",gap:12,flexWrap:"wrap"}},
                    ce("span",null,"\u26A0\uFE0F "+bodyContent),
                    ce("button",{onClick:function(){retryBody(m.id);},
                      style:{padding:"6px 12px",borderRadius:8,border:"1px solid var(--bd2)",
                        background:"transparent",color:"var(--t1)",fontSize:12,fontWeight:600,cursor:"pointer"}},
                      "\u21BB Spr\u00f3buj ponownie")
                  )
                :hasBody
                  ?(bodyIsHtml
                    ?(resolvedSrcDocs[m.id]
                      ?ce("iframe",{
                        srcDoc:resolvedSrcDocs[m.id],
                        sandbox:"allow-same-origin allow-popups allow-popups-to-escape-sandbox",
                        style:{width:"100%",border:"none",minHeight:200,display:"block",background:"#fff"},
                        onLoad:function(e){
                          var fr=e.target;
                          try{
                            var idoc=fr.contentDocument,iw=fr.clientWidth,sw=idoc.documentElement.scrollWidth;
                            // Szeroki mail (np. tabela 600-700px) na telefonie: skaluj do szerokosci ekranu jak Gmail
                            if(iw>0&&sw>iw+2&&iw<720){idoc.body.style.zoom=String(iw/sw);}
                            fr.style.height=(idoc.documentElement.scrollHeight+24)+"px";
                          }catch(ex){}
                        }
                      })
                      // srcDoc jeszcze nie zbudowany — wczesniej renderowal sie pusty iframe (bialo)
                      :ce("div",{style:{padding:"16px 20px",color:"var(--t3)",fontStyle:"italic",fontSize:13}},
                        "\u23F3 Przygotowywanie tre\u015bci\u2026")
                    )
                    :ce("div",{style:{padding:narrow?"12px":"16px 20px",whiteSpace:"pre-wrap",fontSize:narrow?15:13,color:"#1a1a1a",lineHeight:1.75}},bodyContent)
                  )
                  :ce("div",{style:{padding:"16px 20px",color:"#999",fontStyle:"italic",fontSize:13}},m.preview||"(brak tre\u015bci)")
            )
          ):null
        );
      })
    )
  );
}

// ── SettingsView ────────────────────────────────────────────────────────────
// Edytor podpisu (HTML + obrazek) zapisywany w Supabase per email użytkownika MS
function SettingsView(p){
  var us=React.useState, ue=React.useEffect, ur=React.useRef;

  // Lokalny stan formularza (osobny od props.userSettings — żeby Paulina mogła
  // edytować bez auto-zapisu, dopiero przycisk "Zapisz" propaguje zmiany)
  var sH=us((p.userSettings&&p.userSettings.signature_html)||""),sigHtml=sH[0],setSigHtml=sH[1];
  var sI=us((p.userSettings&&p.userSettings.signature_image_url)||""),sigImg=sI[0],setSigImg=sI[1];
  var sUp=us(false),uploading=sUp[0],setUploading=sUp[1];
  var sSv=us(false),saving=sSv[0],setSaving=sSv[1];
  var sMsg=us(null),msg=sMsg[0],setMsg=sMsg[1];
  var fileRef=ur(null);
  // Edytor flag (kolorowych oznacze\u0144) \u2014 lokalna kopia, zapis osobnym przyciskiem
  var sFl=us((p.flags||[]).slice()),flags=sFl[0],setFlags=sFl[1];
  var sFlSv=us(false),flagsSaving=sFlSv[0],setFlagsSaving=sFlSv[1];
  var sFlMsg=us(null),flagsMsg=sFlMsg[0],setFlagsMsg=sFlMsg[1];

  ue(function(){ setFlags((p.flags||[]).slice()); },[p.flags]);

  function updFlag(idx,patch){
    setFlags(function(prev){
      return prev.map(function(f,i){return i===idx?Object.assign({},f,patch):f;});
    });
    setFlagsMsg(null);
  }
  function addFlag(){
    var pal=FLAG_PALETTE[(flags.length)%FLAG_PALETTE.length];
    setFlags(function(prev){return prev.concat([{id:"flag_"+Date.now(),label:"Nowa flaga",
      color:pal.color,preset:pal.preset,category:"Nowa flaga"}]);});
    setFlagsMsg(null);
  }
  function removeFlag(idx){
    if(!window.confirm("Usun\u0105\u0107 t\u0119 flag\u0119? Wiadomo\u015bci ju\u017c oznaczone zachowaj\u0105 kategori\u0119 w Outlooku."))return;
    setFlags(function(prev){return prev.filter(function(_,i){return i!==idx;});});
    setFlagsMsg(null);
  }
  function saveFlags(){
    // category = etykieta (to nazwa kategorii widoczna w Outlooku), id = slug
    var clean=flags
      .filter(function(f){return String(f.label||"").trim().length>0;})
      .map(function(f){
        var label=String(f.label).trim();
        return {id:f.id||flagSlug(label),label:label,color:f.color||"#8b5cf6",
          category:label,preset:f.preset||"preset8"};
      });
    setFlagsSaving(true);setFlagsMsg(null);
    Promise.resolve(p.onSaveFlags?p.onSaveFlags(clean):null).then(function(){
      setFlagsSaving(false);
      setFlagsMsg({type:"ok",text:"Flagi zapisane"});
    }).catch(function(err){
      setFlagsSaving(false);
      setFlagsMsg({type:"err",text:"B\u0142\u0105d zapisu flag: "+(err.message||"nieznany")});
    });
  }

  // Resync kiedy props się zmienią (np. po pierwszym załadowaniu z bazy)
  ue(function(){
    if(p.userSettings){
      setSigHtml(p.userSettings.signature_html||"");
      setSigImg(p.userSettings.signature_image_url||"");
    }
  // eslint-disable-next-line
  },[p.userSettings?p.userSettings.id:null]);

  function onPickFile(){
    if(fileRef.current)fileRef.current.click();
  }
  function onFileChange(e){
    var f=e.target.files&&e.target.files[0];
    if(!f)return;
    if(!p.userEmail){setMsg({type:"err",text:"Brak zalogowanego konta MS"});return;}
    if(f.size>5*1024*1024){setMsg({type:"err",text:"Plik wi\u0119kszy ni\u017c 5 MB"});return;}
    setUploading(true);setMsg(null);
    sbApi.uploadSignatureImage(p.userEmail,f).then(function(url){
      setSigImg(url);
      setUploading(false);
      setMsg({type:"ok",text:"Wgrano obrazek \u2014 nie zapomnij klikn\u0105\u0107 \"Zapisz\""});
    }).catch(function(err){
      setUploading(false);
      setMsg({type:"err",text:"B\u0142\u0105d uploadu: "+(err.message||"nieznany")});
    });
    e.target.value="";
  }
  function onRemoveImage(){
    if(!sigImg)return;
    if(!window.confirm("Usun\u0105\u0107 obrazek z podpisu?"))return;
    var oldUrl=sigImg;
    setSigImg("");
    setMsg({type:"ok",text:"Obrazek usuni\u0119ty z podpisu \u2014 nie zapomnij klikn\u0105\u0107 \"Zapisz\""});
    // Best-effort delete ze Storage (nie blokuje UI)
    sbApi.deleteSignatureImage(oldUrl);
  }
  function onSave(){
    if(!p.userEmail){setMsg({type:"err",text:"Brak zalogowanego konta MS"});return;}
    setSaving(true);setMsg(null);
    sbApi.upsertUserSettings(p.userEmail,{
      signature_html:sigHtml,
      signature_image_url:sigImg
    }).then(function(){
      // Po upsert odczytaj świeże dane — PATCH nie zwraca body, więc nie polegamy na rows
      return sbApi.getUserSettings(p.userEmail);
    }).then(function(row){
      setSaving(false);
      setMsg({type:"ok",text:"Zapisano \u2713"});
      if(p.onSaved&&row)p.onSaved(row);
    }).catch(function(err){
      setSaving(false);
      setMsg({type:"err",text:"B\u0142\u0105d zapisu: "+(err.message||"nieznany")});
    });
  }

  return ce("div",{style:{height:"100%",overflowY:"auto",padding:"4px 4px 20px"}},
    ce("div",{style:{maxWidth:720,margin:"0 auto"}},
      ce("h2",{style:{fontSize:18,fontWeight:700,color:"var(--t1)",marginBottom:6}},"Ustawienia poczty"),
      ce("p",{style:{fontSize:12,color:"var(--t3)",marginBottom:20}},
        "Konto: ",ce("strong",null,p.userEmail||"\u2014")
      ),

      // ── Sekcja: Podpis ─────────────────────────────────────────────────
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:16,marginBottom:16}},
        ce("h3",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",marginBottom:4}},"Podpis"),
        ce("p",{style:{fontSize:11,color:"var(--t3)",marginBottom:12}},
          "Tekst dopisywany automatycznie pod ka\u017cd\u0105 wysy\u0142an\u0105 wiadomo\u015bci\u0105. Mo\u017cesz formatowa\u0107 tekst, dodawa\u0107 linki i zmienia\u0107 kolor."
        ),
        ce(RichTextEditor,{value:sigHtml,onChange:setSigHtml,minHeight:120,
          placeholder:"Pozdrawiam,\n"+(SELLER.signature||"Imi\u0119 i nazwisko")+"\ntel. 600 000 000"})
      ),

      // ── Sekcja: Obrazek (logo/baner) ───────────────────────────────────
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:16,marginBottom:16}},
        ce("h3",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",marginBottom:4}},"Obrazek w stopce"),
        ce("p",{style:{fontSize:11,color:"var(--t3)",marginBottom:12}},"Logo lub baner pojawiaj\u0105cy si\u0119 pod tekstem podpisu (max 5 MB)."),
        ce("input",{ref:fileRef,type:"file",accept:"image/*",style:{display:"none"},onChange:onFileChange}),
        sigImg
          ?ce("div",{style:{display:"flex",gap:14,alignItems:"flex-start"}},
            ce("div",{style:{flexShrink:0,padding:8,background:"#fff",borderRadius:8,border:"1px solid var(--bd2)"}},
              ce("img",{src:sigImg,alt:"Podpis",style:{maxWidth:200,maxHeight:120,display:"block"}})
            ),
            ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
              ce("button",{onClick:onPickFile,disabled:uploading,style:BGHOST},uploading?"\u23F3 Wgrywam\u2026":"Zmie\u0144 obrazek"),
              ce("button",{onClick:onRemoveImage,style:Object.assign({},BGHOST,{color:"var(--red)"})},"Usu\u0144 obrazek")
            )
          )
          :ce("button",{onClick:onPickFile,disabled:uploading,style:BGHOST},
            uploading?"\u23F3 Wgrywam\u2026":"\uD83D\uDCCE Wgraj obrazek"
          )
      ),

      // ── Sekcja: Podgląd ────────────────────────────────────────────────
      // RichTextEditor renderuje HTML live — podgląd pokazuje tylko obrazek (tekst widać w edytorze)
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:16,marginBottom:16}},
        ce("h3",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",marginBottom:10}},"Podgl\u0105d stopki"),
        ce("div",{style:{padding:14,background:"#fff",borderRadius:8,border:"1px solid var(--bd2)",fontSize:13,color:"#333",fontFamily:"Montserrat, Arial, sans-serif"}},
          (sigHtml||sigImg)
            ?ce("div",null,
              sigHtml?ce("div",{style:{marginBottom:sigImg?10:0},
                dangerouslySetInnerHTML:{__html:sigHtml}}):null,
              sigImg?ce("img",{src:sigImg,alt:"",style:{maxWidth:250,maxHeight:100,display:"block"}}):null
            )
            :ce("div",{style:{color:"#999",fontStyle:"italic"}},"(podpis pusty)")
        )
      ),

      // ── Sekcja: Flagi (kolorowe oznaczenia) ────────────────────────────
      // Zapisywane osobno od podpisu — to ustawienie całego studia, nie użytkownika.
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:16,marginBottom:16}},
        ce("h3",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",marginBottom:4}},"Flagi (kolorowe oznaczenia)"),
        ce("p",{style:{fontSize:11,color:"var(--t3)",marginBottom:12,lineHeight:1.6}},
          "Oznaczenia wiadomo\u015bci widoczne na li\u015bcie mail\u00f3w i jako filtr. Technicznie to kategorie Outlooka \u2014 "+
          "flaga postawiona tutaj jest widoczna tak\u017ce w samym Outlooku i na telefonie. Ustawienie dotyczy ca\u0142ego studia."),
        flags.length===0
          ?ce("div",{style:{fontSize:12,color:"var(--t3)",fontStyle:"italic",marginBottom:10}},"Brak flag \u2014 dodaj pierwsz\u0105 poni\u017cej.")
          :ce("div",{style:{display:"flex",flexDirection:"column",gap:8,marginBottom:10}},
            flags.map(function(f,idx){
              return ce("div",{key:f.id||idx,style:{display:"flex",alignItems:"center",gap:8,
                padding:"8px 10px",borderRadius:10,background:"var(--bg3)",border:"1px solid var(--bd2)"}},
                ce("span",{style:{fontSize:17,lineHeight:1,color:f.color,flexShrink:0}},"\u2691"),
                ce("input",{value:f.label||"",placeholder:"Nazwa flagi",
                  onChange:function(ev){updFlag(idx,{label:ev.target.value});},
                  style:Object.assign({},INP,{flex:1,fontSize:13,padding:"7px 10px"})}),
                ce("div",{style:{display:"flex",gap:4,flexShrink:0}},
                  FLAG_PALETTE.map(function(pal){
                    var on=(f.color||"").toLowerCase()===pal.color;
                    return ce("button",{key:pal.preset,title:pal.name,
                      onClick:function(){updFlag(idx,{color:pal.color,preset:pal.preset});},
                      style:{width:20,height:20,borderRadius:"50%",background:pal.color,cursor:"pointer",
                        border:on?"2px solid var(--t1)":"2px solid transparent",padding:0,flexShrink:0}});
                  })
                ),
                ce("button",{onClick:function(){removeFlag(idx);},title:"Usu\u0144 flag\u0119",
                  style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:16,padding:"2px 4px",flexShrink:0}},"\u00d7")
              );
            })
          ),
        ce("div",{style:{display:"flex",alignItems:"center",gap:8}},
          ce("button",{onClick:addFlag,style:BGHOST},"+ Dodaj flag\u0119"),
          ce("button",{onClick:saveFlags,disabled:flagsSaving,
            style:Object.assign({},BGHOST,flagsSaving?{opacity:0.5,cursor:"not-allowed"}:{fontWeight:700})},
            flagsSaving?"\u23F3 Zapisuj\u0119\u2026":"\uD83D\uDCBE Zapisz flagi"),
          flagsMsg?ce("span",{style:{fontSize:12,color:flagsMsg.type==="ok"?"var(--gr)":"var(--red)"}},flagsMsg.text):null
        )
      ),

      // ── Komunikaty ─────────────────────────────────────────────────────
      msg?ce("div",{style:{marginBottom:12,padding:"10px 14px",borderRadius:8,fontSize:13,
        background:msg.type==="ok"?"var(--grl)":"var(--red-l)",
        color:msg.type==="ok"?"var(--gr)":"var(--red)",
        border:"1px solid "+(msg.type==="ok"?"var(--gr)":"var(--red-border)")}},msg.text):null,

      // ── Akcje ──────────────────────────────────────────────────────────
      ce("div",{style:{display:"flex",justifyContent:"flex-end",gap:8}},
        ce("button",{onClick:onSave,disabled:saving||!p.userEmail,
          style:Object.assign({},BPRIM,saving||!p.userEmail?{opacity:0.5,cursor:"not-allowed"}:{})},
          saving?"\u23F3 Zapisuj\u0119\u2026":"\uD83D\uDCBE Zapisz")
      )
    )
  );
}

function TemplatesView(p){
  var us=React.useState, ue=React.useEffect, ur=React.useRef;
  var ss=us(null),selId=ss[0],setSelId=ss[1];
  var sMode=us("view"),mode=sMode[0],setMode=sMode[1]; // "view"|"edit"|"new"
  var sLabel=us(""),editLabel=sLabel[0],setEditLabel=sLabel[1];
  var sIcon=us("\uD83D\uDCCB"),editIcon=sIcon[0],setEditIcon=sIcon[1];
  var sSubj=us(""),editSubj=sSubj[0],setEditSubj=sSubj[1];
  var sBody=us(""),editBody=sBody[0],setEditBody=sBody[1];
  var sFiles=us([]),editFiles=sFiles[0],setEditFiles=sFiles[1];
  var sSaving=us(false),saving=sSaving[0],setSaving=sSaving[1];
  var sUploading=us(false),uploading=sUploading[0],setUploading=sUploading[1];
  var sMsg=us(null),msg=sMsg[0],setMsg=sMsg[1];
  var sConfDel=us(false),confDel=sConfDel[0],setConfDel=sConfDel[1];
  var sReord=us(false),reordering=sReord[0],setReordering=sReord[1];
  var fileRef=ur(null);

  var templates=p.templates||[];
  var sel=templates.find(function(t){return t.id===selId;})||null;

  function startEdit(tpl){
    setEditLabel(tpl.label);
    setEditIcon(tpl.icon||"\uD83D\uDCCB");
    setEditSubj(tpl.subject||"");
    // Body może być plain text albo HTML — detektujemy
    var isHtml=/<[a-z][\s\S]*>/i.test(tpl.body||"");
    setEditBody(isHtml?tpl.body:plainToHtml(tpl.body||""));
    setEditFiles((tpl.templateFiles||[]).slice());
    setMsg(null);
    setConfDel(false);
    setMode("edit");
  }
  function startNew(){
    setSelId(null);
    setEditLabel("");
    setEditIcon("\uD83D\uDCCB");
    setEditSubj("");
    setEditBody("");
    setEditFiles([]);
    setMsg(null);
    setConfDel(false);
    setMode("new");
  }
  function cancelEdit(){
    setMode("view");
    setMsg(null);
    setConfDel(false);
  }

  // Zmiana kolejności strzałkami: zamiana sąsiadów + zapis sort_order = pozycja na liście
  function moveTemplate(tplId,dir){
    var idx=templates.findIndex(function(t){return t.id===tplId;});
    var to=idx+dir;
    if(idx<0||to<0||to>=templates.length)return;
    var prev=templates;
    var next=templates.slice();
    var tmp=next[idx];next[idx]=next[to];next[to]=tmp;
    next=next.map(function(t,i){return Object.assign({},t,{sortOrder:i});});
    if(p.onTemplatesChange)p.onTemplatesChange(next);
    setReordering(true);setMsg(null);
    Promise.all(next.map(function(t,i){
      if(prev[i]&&prev[i].id===t.id&&prev[i].sortOrder===i)return null;
      return sbApi.updateMailTemplate(t.id,{sort_order:i});
    })).then(function(){
      setReordering(false);
    }).catch(function(err){
      setReordering(false);
      if(p.onTemplatesChange)p.onTemplatesChange(prev);
      setMsg({type:"err",text:"Błąd zmiany kolejności: "+(err.message||"nieznany")});
    });
  }

  // Wczytuje do edytora treść domyślną z kodu (zapis dopiero po kliknięciu „Zapisz")
  function restoreDefault(){
    var def=SYSTEM_TEMPLATES[selId];
    if(!def)return;
    setEditSubj(def.subject);
    setEditBody(def.body);
    setMsg({type:"ok",text:"Wczytano tre\u015b\u0107 domy\u015bln\u0105 \u2014 kliknij Zapisz, \u017ceby j\u0105 zachowa\u0107"});
  }

  function onPickFile(){if(fileRef.current)fileRef.current.click();}

  function onFileChange(e){
    var f=e.target.files&&e.target.files[0];
    if(!f)return;
    if(f.size>10*1024*1024){setMsg({type:"err",text:"Plik wi\u0119kszy ni\u017c 10 MB"});return;}
    setUploading(true);setMsg(null);
    var tmpId=selId||("new_"+Date.now());
    sbApi.uploadTemplateFile(tmpId,f).then(function(fileObj){
      setEditFiles(function(prev){return prev.concat([fileObj]);});
      setUploading(false);
    }).catch(function(err){
      setUploading(false);
      setMsg({type:"err",text:"B\u0142\u0105d uploadu: "+(err.message||"nieznany")});
    });
    e.target.value="";
  }

  function removeFile(url){
    setEditFiles(function(prev){return prev.filter(function(f){return f.url!==url;});});
    // Best-effort delete ze Storage
    sbApi.deleteTemplateFile(url);
  }

  function onSave(){
    if(!editLabel.trim()){setMsg({type:"err",text:"Podaj nazw\u0119 szablonu"});return;}
    setSaving(true);setMsg(null);
    var data={
      label:editLabel.trim(),
      icon:editIcon||"\uD83D\uDCCB",
      subject:editSubj||"",
      body:editBody||"",
      template_files:editFiles,
      suggest_attachments:sel&&sel.suggestAttachments||[]
    };
    // Nowy szablon ląduje na końcu listy
    if(mode==="new")data.sort_order=templates.length;
    var promise=mode==="new"
      ?sbApi.addMailTemplate(data)
      :sbApi.updateMailTemplate(selId,data);
    promise.then(function(){
      setSaving(false);
      setMsg({type:"ok",text:"Zapisano \u2713"});
      // Odśwież listę szablonów
      return sbApi.getMailTemplates().then(function(rows){
        var mapped=(rows||[]).map(function(r){return {
          id:r.template_id,dbId:r.id,label:r.label,icon:r.icon||"\uD83D\uDCCB",
          subject:r.subject||"",body:r.body||"",
          suggestAttachments:r.suggest_attachments||[],
          templateFiles:r.template_files||[],
          isSystem:r.is_system||false,sortOrder:r.sort_order||0
        };});
        if(p.onTemplatesChange)p.onTemplatesChange(mapped);
        // Ustaw zaznaczony na nowo dodany lub obecny
        if(mode==="new"&&mapped.length>0){
          var newest=mapped[mapped.length-1];
          setSelId(newest.id);
        }
        setMode("view");
      });
    }).catch(function(err){
      setSaving(false);
      setMsg({type:"err",text:"B\u0142\u0105d zapisu: "+(err.message||"nieznany")});
    });
  }

  function onDelete(){
    if(!selId)return;
    setSaving(true);
    sbApi.deleteMailTemplate(selId).then(function(){
      // Usuń pliki ze Storage (best-effort)
      (sel&&sel.templateFiles||[]).forEach(function(f){sbApi.deleteTemplateFile(f.url);});
      return sbApi.getMailTemplates().then(function(rows){
        var mapped=(rows||[]).map(function(r){return {
          id:r.template_id,dbId:r.id,label:r.label,icon:r.icon||"\uD83D\uDCCB",
          subject:r.subject||"",body:r.body||"",
          suggestAttachments:r.suggest_attachments||[],
          templateFiles:r.template_files||[],
          isSystem:r.is_system||false,sortOrder:r.sort_order||0
        };});
        if(p.onTemplatesChange)p.onTemplatesChange(mapped);
        setSelId(null);
        setMode("view");
        setConfDel(false);
        setSaving(false);
      });
    }).catch(function(err){
      setSaving(false);
      setMsg({type:"err",text:"B\u0142\u0105d usuwania: "+(err.message||"nieznany")});
    });
  }

  // Prawa strona — podgląd lub edytor
  var rightPane;
  if(mode==="view"){
    rightPane=sel
      ?ce("div",{style:{display:"flex",flexDirection:"column",height:"100%",gap:12}},
        ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexShrink:0}},
          ce("span",{style:{fontSize:22}},sel.icon),
          ce("div",{style:{fontWeight:700,fontSize:16,color:"var(--t1)",flex:1}},sel.label),
          ce("button",{onClick:function(){startEdit(sel);},style:BGHOST},"\u270F\uFE0F Edytuj")
        ),
        TEMPLATE_USAGE[sel.id]?ce("div",{style:{fontSize:12,color:"var(--violet)",padding:"6px 10px",background:"var(--bg3)",borderRadius:8,flexShrink:0,lineHeight:1.5}},
          ce("b",null,"U\u017cywany w: "),TEMPLATE_USAGE[sel.id].where):null,
        ce("div",{style:{fontSize:12,color:"var(--t3)",padding:"6px 10px",background:"var(--bg3)",borderRadius:8,flexShrink:0}},
          "Temat: ",sel.subject||ce("em",null,"(brak)")),
        // Podgląd treści
        ce("div",{style:{flex:1,padding:14,background:"var(--bg2)",borderRadius:10,
          border:"1px solid var(--bd2)",overflowY:"auto",fontSize:13,color:"var(--t1)",lineHeight:1.8},
          dangerouslySetInnerHTML:{__html:sel.body||"<em style='color:var(--t3)'>(pusty szablon)</em>"}}),
        // Pliki załączone do szablonu
        (sel.templateFiles&&sel.templateFiles.length>0)?ce("div",{style:{flexShrink:0}},
          ce("div",{style:{fontSize:12,fontWeight:600,color:"var(--t2)",marginBottom:6}},"Za\u0142\u0105czniki szablonu:"),
          ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6}},
            sel.templateFiles.map(function(f){
              return ce("div",{key:f.url,style:{display:"flex",alignItems:"center",gap:6,
                padding:"5px 12px 5px 8px",borderRadius:20,background:"var(--bg3)",
                border:"1px solid var(--bd2)",fontSize:12}},
                ce("span",null,"\uD83D\uDCCE"),
                ce("span",{style:{color:"var(--t1)",maxWidth:160,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},f.name),
                f.size?ce("span",{style:{color:"var(--t3)",fontSize:10}},fmtBytes(f.size)):null
              );
            })
          )
        ):null,
        ce("div",{style:{display:"flex",gap:8,flexShrink:0}},
          HIDDEN_IN_COMPOSE[sel.id]?ce("div",{style:{flex:1,fontSize:12,color:"var(--t3)",alignSelf:"center"}},
            "Wstawia si\u0119 automatycznie przy wysy\u0142ce z aplikacji."):
          ce("button",{onClick:function(){p.onUseTemplate(sel);},
            style:Object.assign({},BPRIM,{flex:1})},"\u270F\uFE0F U\u017cyj szablonu"),
          ce("button",{onClick:function(){startEdit(sel);},style:BGHOST},"\u2699\uFE0F Edytuj")
        )
      )
      :ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"center",
        justifyContent:"center",flex:1,gap:8,color:"var(--t3)"}},
        ce("div",{style:{fontSize:40,opacity:0.2}},"\uD83D\uDCCB"),
        ce("div",{style:{fontSize:13}},"Wybierz szablon lub utw\u00f3rz nowy")
      );
  } else {
    // Tryb edycji / nowego szablonu
    rightPane=ce("div",{style:{display:"flex",flexDirection:"column",height:"100%",gap:12,overflowY:"auto"}},
      ce("div",{style:{fontWeight:700,fontSize:15,color:"var(--t1)",flexShrink:0}},
        mode==="new"?"+ Nowy szablon":"Edytuj: "+editLabel),
      // Nazwa + ikona
      ce("div",{style:{display:"flex",gap:8,flexShrink:0}},
        ce("input",{type:"text",value:editIcon,onChange:function(e){setEditIcon(e.target.value);},
          placeholder:"\uD83D\uDCCB",style:Object.assign({},INP,{width:52,textAlign:"center",fontSize:18,padding:"8px 4px"})}),
        ce("input",{type:"text",value:editLabel,onChange:function(e){setEditLabel(e.target.value);},
          placeholder:"Nazwa szablonu",style:Object.assign({},INP,{flex:1})})
      ),
      // Temat
      ce("input",{type:"text",value:editSubj,onChange:function(e){setEditSubj(e.target.value);},
        placeholder:"Temat wiadomo\u015bci (opcjonalne: {clientName})",style:Object.assign({},INP,{flexShrink:0})}),
      // Gdzie szablon działa i jakie zmienne podstawia aplikacja
      mode==="edit"&&TEMPLATE_USAGE[selId]?ce("div",{style:{fontSize:12,color:"var(--t3)",lineHeight:1.5,flexShrink:0}},
        ce("div",null,ce("b",null,"U\u017cywany w: "),TEMPLATE_USAGE[selId].where),
        ce("div",null,ce("b",null,"Zmienne: "),TEMPLATE_USAGE[selId].vars),
        SYSTEM_TEMPLATES[selId]?ce("button",{onClick:restoreDefault,style:Object.assign({},BGHOST,{marginTop:6,fontSize:12})},
          "\u21A9\uFE0F Przywr\u00f3\u0107 tre\u015b\u0107 domy\u015bln\u0105"):null
      ):null,
      // Treść — RichTextEditor
      ce("div",{style:{flex:1,minHeight:180,display:"flex",flexDirection:"column"}},
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:4})},"Tre\u015b\u0107"),
        ce(RichTextEditor,{value:editBody,onChange:setEditBody,minHeight:160,
          placeholder:"Wpisz tre\u015b\u0107 szablonu\u2026 Dost\u0119pne zmienne: {clientName}, {total}, {zaliczka}"})
      ),
      // Pliki załączników
      ce("div",{style:{flexShrink:0}},
        ce("div",{style:{fontSize:12,fontWeight:600,color:"var(--t2)",marginBottom:8}},
          "\uD83D\uDCCE Za\u0142\u0105czniki sta\u0142e szablonu"),
        ce("input",{ref:fileRef,type:"file",style:{display:"none"},onChange:onFileChange}),
        editFiles.length>0?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6,marginBottom:8}},
          editFiles.map(function(f){
            return ce("div",{key:f.url,style:{display:"flex",alignItems:"center",gap:6,
              padding:"5px 10px 5px 8px",borderRadius:20,background:"var(--bg3)",
              border:"1px solid var(--bd2)",fontSize:12}},
              ce("span",null,"\uD83D\uDCCE"),
              ce("span",{style:{color:"var(--t1)",maxWidth:150,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},f.name),
              f.size?ce("span",{style:{color:"var(--t3)",fontSize:10}},fmtBytes(f.size)):null,
              ce("button",{onClick:function(){removeFile(f.url);},
                style:{border:"none",background:"none",cursor:"pointer",color:"var(--t3)",fontSize:14,marginLeft:2}},"\u00d7")
            );
          })
        ):null,
        ce("button",{onClick:onPickFile,disabled:uploading,style:BGHOST},
          uploading?"\u23F3 Wgrywam\u2026":"\uD83D\uDCCE Za\u0142\u0105cz plik")
      ),
      // Komunikaty
      msg?ce("div",{style:{padding:"10px 14px",borderRadius:8,fontSize:13,flexShrink:0,
        background:msg.type==="ok"?"var(--grl)":"var(--red-l)",
        color:msg.type==="ok"?"var(--gr)":"var(--red)",
        border:"1px solid "+(msg.type==="ok"?"var(--gr)":"var(--red-border)")}},msg.text):null,
      // Przyciski akcji
      ce("div",{style:{display:"flex",gap:8,flexShrink:0,flexWrap:"wrap"}},
        ce("button",{onClick:onSave,disabled:saving,
          style:Object.assign({},BPRIM,{flex:1,opacity:saving?0.6:1})},
          saving?"\u23F3 Zapisuj\u0119\u2026":"\uD83D\uDCBE Zapisz"),
        ce("button",{onClick:cancelEdit,disabled:saving,style:BGHOST},"Anuluj"),
        // Usuń szablon — tylko w trybie edycji istniejącego
        mode==="edit"?ce("div",{style:{marginLeft:"auto"}},
          !confDel
            ?ce("button",{onClick:function(){setConfDel(true);},
              style:Object.assign({},BGHOST,{color:"#b91c1c",borderColor:"#fca5a5"})},
              "\uD83D\uDDD1\uFE0F Usu\u0144 szablon")
            :ce("div",{style:{display:"flex",gap:6,alignItems:"center"}},
              ce("span",{style:{fontSize:12,color:"#b91c1c"}},TEMPLATE_USAGE[selId]
                ?"U\u017cywany w aplikacji \u2014 po usuni\u0119ciu wr\u00f3ci tre\u015b\u0107 wbudowana. Na pewno?"
                :"Na pewno?"),
              ce("button",{onClick:onDelete,disabled:saving,
                style:Object.assign({},BGHOST,{color:"#b91c1c",borderColor:"#fca5a5",fontWeight:700})},
                saving?"\u23F3 Usuwam\u2026":"Tak, usu\u0144"),
              ce("button",{onClick:function(){setConfDel(false);},style:BGHOST},"Anuluj")
            )
        ):null
      )
    );
  }

  var modalOpen=mode!=="view"||!!sel;
  function closeModal(){setSelId(null);setMode("view");setMsg(null);setConfDel(false);}
  // Esc zamyka okno tylko w podglądzie, żeby w edycji nie zgubić zmian
  ue(function(){
    if(!modalOpen||mode!=="view")return;
    function onKey(e){if(e.key==="Escape")closeModal();}
    document.addEventListener("keydown",onKey);
    return function(){document.removeEventListener("keydown",onKey);};
  },[modalOpen,mode]);

  var clamp2={display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical",overflow:"hidden"};
  function tile(tpl,idx){
    var isFirst=idx===0,isLast=idx===templates.length-1;
    var usage=TEMPLATE_USAGE[tpl.id];
    function arrowBtn(dir,label,glyph,disabled){
      return ce("button",{
        onClick:function(ev){ev.stopPropagation();moveTemplate(tpl.id,dir);},
        disabled:disabled||reordering,
        title:label,
        style:{border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:disabled?"not-allowed":"pointer",fontSize:11,
          color:disabled?"var(--t3)":"var(--t1)",width:26,height:24,borderRadius:5,display:"flex",
          alignItems:"center",justifyContent:"center",padding:0,lineHeight:1,opacity:disabled?0.35:0.7}
      },glyph);
    }
    return ce("div",{key:tpl.id,
      onClick:function(){setSelId(tpl.id);setMode("view");setMsg(null);setConfDel(false);},
      style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 14px 10px",cursor:"pointer",
        display:"flex",flexDirection:"column",gap:6,minHeight:150,minWidth:0,boxShadow:"0 1px 6px rgba(0,0,0,0.04)"}},
      ce("div",{style:{display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:8}},
        ce("span",{style:{fontSize:26,lineHeight:1}},tpl.icon),
        usage?ce("span",{style:{fontSize:10,fontWeight:700,color:"var(--violet)",border:"1px solid var(--violet)",
          borderRadius:20,padding:"1px 8px",whiteSpace:"nowrap"}},"w aplikacji"):null
      ),
      ce("div",{style:Object.assign({fontSize:14,fontWeight:700,color:"var(--t1)",lineHeight:1.3},clamp2)},tpl.label),
      ce("div",{style:Object.assign({fontSize:11.5,color:"var(--t3)",lineHeight:1.4,flex:1},clamp2)},
        usage?usage.where:(tpl.subject?"Temat: "+tpl.subject:"Brak tematu")),
      ce("div",{style:{display:"flex",alignItems:"center",gap:6}},
        ce("span",{style:{fontSize:11,color:"var(--t3)",flex:1}},
          (tpl.templateFiles&&tpl.templateFiles.length>0)?"\uD83D\uDCCE "+tpl.templateFiles.length:""),
        arrowBtn(-1,"Przesuń wcześniej","◀",isFirst),
        arrowBtn(1,"Przesuń później","▶",isLast)
      )
    );
  }

  return ce("div",{style:{height:"100%",overflowY:"auto",padding:16}},
    ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,marginBottom:14,flexWrap:"wrap"}},
      ce("div",{style:{fontSize:12,color:"var(--t3)"}},"Kliknij szablon, \u017ceby zobaczy\u0107 tre\u015b\u0107 i go edytowa\u0107. Strza\u0142kami \u25C0 \u25B6 zmienisz kolejno\u015b\u0107 na li\u015bcie."),
      ce("button",{onClick:startNew,style:BGHOST},"+ Nowy szablon")
    ),
    templates.length===0
      ?ce("div",{style:{padding:14,fontSize:13,color:"var(--t3)",fontStyle:"italic"}},"Brak szablon\u00f3w")
      :ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(210px,1fr))",gap:12}},
        templates.map(tile)),
    modalOpen?ce("div",{onClick:function(){if(mode==="view")closeModal();},
      style:{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.5)",zIndex:900,
        display:"flex",alignItems:"center",justifyContent:"center",padding:16}},
      ce("div",{onClick:function(ev){ev.stopPropagation();},
        style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:14,width:"100%",maxWidth:780,
          height:"min(86vh,720px)",display:"flex",flexDirection:"column",padding:"30px 20px 16px",
          boxShadow:"0 20px 60px rgba(0,0,0,0.35)",position:"relative",boxSizing:"border-box"}},
        ce("button",{onClick:closeModal,title:"Zamknij",
          style:{position:"absolute",top:6,right:10,border:"none",background:"none",cursor:"pointer",
            color:"var(--t3)",fontSize:22,lineHeight:1,padding:"2px 6px"}},"\u00d7"),
        ce("div",{style:{flex:1,minHeight:0,display:"flex",flexDirection:"column",overflow:"hidden"}},rightPane)
      )
    ):null
  );
}

function DraftsView(p){
  if(!p.drafts||p.drafts.length===0)return ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",gap:8,color:"var(--t3)"}},
    ce("div",{style:{fontSize:40,opacity:0.2}},"\uD83D\uDCDD"),
    ce("div",{style:{fontSize:13}},"Brak projekt\u00f3w")
  );
  return ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
    p.drafts.map(function(d){
      return ce("div",{key:d.id,style:{display:"flex",alignItems:"center",gap:12,padding:"12px 16px",borderRadius:12,background:"var(--bg2)",border:"1px solid var(--bd2)"}},
        ce("div",{style:{width:36,height:36,borderRadius:9,background:"var(--bg3)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,flexShrink:0}},"\uD83D\uDCDD"),
        ce("div",{style:{flex:1,cursor:"pointer",minWidth:0},onClick:function(){p.onOpen(d);}},
          ce("div",{style:{fontWeight:600,fontSize:13,color:"var(--t1)",marginBottom:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},d.subject||"(bez tematu)"),
          ce("div",{style:{fontSize:11,color:"var(--t3)"}},"Do: "+(d.to||"\u2014")+" \u00b7 "+fmtMailDate(d.savedAt))
        ),
        ce("button",{onClick:function(){p.onDelete(d.id);},style:{border:"none",background:"var(--bg3)",borderRadius:8,cursor:"pointer",color:"var(--t3)",fontSize:14,width:30,height:30,display:"flex",alignItems:"center",justifyContent:"center"}},"\uD83D\uDDD1\uFE0F")
      );
    })
  );
}

// ── RichTextEditor ──────────────────────────────────────────────────────────
// Edytor WYSIWYG bazujący na contentEditable + document.execCommand.
// Toolbar: B / I / U / listy (UL/OL) / link / kolor / wyczyść formatowanie.
// Wartość przekazywana jest jako HTML string (props.value/onChange).
//
// Uwaga implementacyjna: contentEditable jest "uncontrolled" z natury.
// Synchronizujemy props.value → DOM tylko gdy faktycznie się różni od bieżącego
// innerHTML (np. wczytanie szablonu, draftu). W innym przypadku zostawiamy
// edytor w spokoju, żeby nie tracić cursor position.

export function ScreenMail(p){
  var us=React.useState, ue=React.useEffect;
  var clients=p.clients||[];

  // ── Widok mobilny (telefon): panele jeden na raz zamiast 3 kolumn obok siebie ──
  // Szerokosc dostepna dla Maila = okno minus pasek boczny (232px + 16px odstepu),
  // ale tylko od 1050px — ponizej progu pasek stoi na gorze i nic nie zabiera.
  function mailAvailW(){
    if(typeof window==="undefined")return 9999;
    return window.innerWidth>=1050?window.innerWidth-248:window.innerWidth;
  }
  var smob=us(function(){return mailAvailW()<720;}),isMobile=smob[0],setIsMobile=smob[1];
  var smdrw=us(false),mobileFoldersOpen=smdrw[0],setMobileFoldersOpen=smdrw[1];
  ue(function(){
    function onResize(){setIsMobile(mailAvailW()<720);}
    window.addEventListener("resize",onResize);
    return function(){window.removeEventListener("resize",onResize);};
  },[]);

  var sa=us(false),logged=sa[0],setLogged=sa[1];
  var stok=us(null),accessToken=stok[0],setAccessToken=stok[1];
  var sacc=us(null),msAccount=sacc[0],setMsAccount=sacc[1];
  var slogging=us(false),logging=slogging[0],setLogging=slogging[1];
  // Formularz własnej skrzynki (IMAP/SMTP); null = ukryty. Serwery podpowiadamy z domeny adresu.
  var scf=us(null),customForm=scf[0],setCustomForm=scf[1];
  var scErr=us(""),customError=scErr[0],setCustomError=scErr[1];
  var sliss=us(null),loginIssue=sliss[0],setLoginIssue=sliss[1];   // dlaczego powrót z OAuth nie zalogował
  // Własne foldery + przypisanie wiadomości do folderów: Supabase per tenant (tabela mail_folders),
  // lokalny cache w localStorage na czas wczytywania / tryb offline.
  var suf=us(function(){return getCachedMailFolders().folders;}),userFolders=suf[0],setUserFolders=suf[1];
  var sfa=us(function(){return getCachedMailFolders().assignments;}),folderAssign=sfa[0],setFolderAssign=sfa[1];
  var foldersRef=React.useRef({folders:userFolders,assignments:folderAssign});
  foldersRef.current={folders:userFolders,assignments:folderAssign};
  var saf=us("inbox"),activeFolder=saf[0],setActiveFolder=saf[1];
  var snf=us(false),showNF=snf[0],setShowNF=snf[1];
  var smails=us([]),rawMails=smails[0],setAllMails=smails[1];
  // Wiadomości w własnych folderach nadal leżą w Odebranych po stronie serwera —
  // folder z przypisania nakładamy tu, żeby przetrwał odświeżenie i ponowne wejście w pocztę.
  var allMails=React.useMemo(function(){
    var fa=folderAssign||{};
    var ids={};userFolders.forEach(function(f){ids[f.id]=true;});
    return rawMails.map(function(m){
      var fid=fa[m.id];
      return (fid&&ids[fid]&&m.folder!==fid&&m.folder!=="sent")?Object.assign({},m,{folder:fid}):m;
    });
  },[rawMails,folderAssign,userFolders]);
  var sloadingMails=us(false),loadingMails=sloadingMails[0],setLoadingMails=sloadingMails[1];
  var smlo=us(false),mailsLoadedOnce=smlo[0],setMailsLoadedOnce=smlo[1];   // true po pierwszej próbie wczytania listy
  var srk=us(0),refreshKey=srk[0],setRefreshKey=srk[1];
  var sflg=us(getMailFlags),mailFlags=sflg[0],setMailFlags=sflg[1];   // flagi per tenant
  // ── Paginacja historii (per folder) + wyszukiwanie server-side ──
  var snl=us({}),nextLinks=snl[0],setNextLinks=snl[1];            // @odata.nextLink per folder
  var slm=us(false),loadingMore=slm[0],setLoadingMore=slm[1];
  var ssr=us(null),searchResults=ssr[0],setSearchResults=ssr[1]; // null = brak aktywnego wyszukiwania
  var ssrl=us(false),searchLoading=ssrl[0],setSearchLoading=ssrl[1];
  var ssnl=us(null),searchNextLink=ssnl[0],setSearchNextLink=ssnl[1];   // {folder:nextLink} albo null
  var searchSeq=React.useRef(0);
  var ssel=us(null),selThread=ssel[0],setSelThread=ssel[1];
  var sdr=us(function(){try{return JSON.parse(localStorage.getItem("pd_mail_drafts")||"[]");}catch(e){return[];}}),drafts=sdr[0],setDrafts=sdr[1];
  var sc=us(null),selClientId=sc[0],setSelClientId=sc[1];
  // "__none__" = domyślnie bez szablonu — szablon wkleja się dopiero po wyborze z listy
  var st=us("__none__"),selTemplate=st[0],setSelTemplate=st[1];
  // true = użytkownik ruszył temat/treść ręcznie → szablon nie nadpisuje już kompozytora
  var sdty=us(false),composeDirty=sdty[0],setComposeDirty=sdty[1];
  var sto=us(""),toEmail=sto[0],setToEmail=sto[1];
  var scc=us(""),ccEmail=scc[0],setCcEmail=scc[1];
  var sbcc=us(""),bccEmail=sbcc[0],setBccEmail=sbcc[1];
  var sccvis=us(false),showCcBcc=sccvis[0],setShowCcBcc=sccvis[1];
  var ssub=us(""),subject=ssub[0],setSubject=ssub[1];
  var sbod=us(""),body=sbod[0],setBody=sbod[1];
  // Cytowany wątek (Odpowiedz/Odpowiedz wszystkim/Przekaż) — trzymany osobno od `body`,
  // żeby podpis dało się wstawić między własną treścią a cytatem, a nie za nim.
  var sqt=us(""),quotedHtml=sqt[0],setQuotedHtml=sqt[1];
  var satt=us([]),attachments=satt[0],setAttachments=satt[1];
  var ssent=us(false),justSent=ssent[0],setJustSent=ssent[1];
  var srconv=us(null),replyConv=srconv[0],setReplyConv=srconv[1]; // konwersacja, na którą odpisujemy (strzałka "odpisano" od razu po wysłaniu)
  var ssending=us(false),sending=ssending[0],setSending=ssending[1];
  var scal=us(null),calMail=scal[0],setCalMail=scal[1];
  var scalok=us(null),calSaved=scalok[0],setCalSaved=scalok[1];
  var serr=us(null),sendError=serr[0],setSendError=serr[1];
  var stplpick=us(false),showTplPicker=stplpick[0],setShowTplPicker=stplpick[1];
  // Esc zamyka listę szablonów
  React.useEffect(function(){
    if(!showTplPicker)return;
    function onKey(e){if(e.key==="Escape")setShowTplPicker(false);}
    document.addEventListener("keydown",onKey);
    return function(){document.removeEventListener("keydown",onKey);};
  },[showTplPicker]);
  // Per-user ustawienia z Supabase (podpis, obrazek). null = nie załadowane jeszcze
  var sset=us(null),userSettings=sset[0],setUserSettings=sset[1];
  // Szablony z bazy — null = ładowanie, [] = puste, [...] = załadowane
  var sdbt=us(null),dbTemplates=sdbt[0],setDbTemplates=sdbt[1];
  // Kontrahenci (baza Kontakty) — do podpowiedzi w polu "Do:", niezależnie od wycen
  var sctc=us([]),contacts=sctc[0],setContacts=sctc[1];

  var selClient=clients.find(function(c){return String(c.id)===String(selClientId);})||null;

  // Załączniki "app" (PDF wyceny) → od razu prawdziwy PDF z nazwą i podglądem,
  // z prowizją i montażem klienta (wcześniej szedł HTML z prowizją/montażem = 0).
  ue(function(){
    if(!selClient)return;
    var todo=attachments.filter(function(a){return a.type==="app"&&(a.id==="pdf_oferta"||a.id==="pdf_uproszczona");});
    if(!todo.length)return;
    var cl=selClient;
    var jobs=todo.map(function(a){
      var parts=buildAppPdfParts(a.id,cl);
      return {srcId:a.id,key:"pdfd_"+a.id+"_"+cl.id+"_"+Date.now(),name:appPdfName(a.id,cl),html:parts?parts.html:null,meta:parts?parts.meta:null};
    });
    setAttachments(function(prev){
      return prev.map(function(a){
        var j=a.type==="app"&&jobs.find(function(x){return x.srcId===a.id;});
        if(!j)return a;
        return j.html?{id:j.key,srcId:j.srcId,name:j.name,type:"pdfdata",pending:true,offerMeta:j.meta,offerClientId:cl.id}
                     :{id:j.key,srcId:j.srcId,name:j.name,type:"pdfdata",error:true};
      });
    });
    jobs.forEach(function(j){
      if(!j.html)return;
      htmlToPdfBase64(j.html).then(function(b64){
        setAttachments(function(prev){return prev.map(function(a){return a.id===j.key?{id:a.id,srcId:a.srcId,name:a.name,type:"pdfdata",contentBytes:b64,size:Math.round(b64.length*3/4),offerMeta:a.offerMeta,offerClientId:a.offerClientId}:a;});});
      }).catch(function(e){
        console.error("htmlToPdfBase64",e);
        setAttachments(function(prev){return prev.map(function(a){return a.id===j.key?{id:a.id,srcId:a.srcId,name:a.name,type:"pdfdata",error:true}:a;});});
      });
    });
  },[attachments,selClientId]);
  var userEmail=msAccount&&(msAccount.username||msAccount.email)||"";
  // Aktywna lista szablonów — z bazy jeśli załadowane, fallback na MAIL_TEMPLATES
  var allTemplates=dbTemplates!==null?dbTemplates:MAIL_TEMPLATES;
  // Szablony faktur i zamówień zna tylko aplikacja (zmienne {numer}, {kwota}…), więc nie trafiają do zwykłej wiadomości
  var activeTemplates=allTemplates.filter(function(t){return !HIDDEN_IN_COMPOSE[t.id];});
  // Aktualnie wybrany szablon (obiekt) — etykieta w polu wyboru
  var selTpl=activeTemplates.find(function(t){return t.id===selTemplate;})||null;

  // Synchronizuj widok poczty z historią przeglądarki. Dzięki temu „wstecz”
  // wraca z compose/podglądu do poprzedniego kroku zamiast do głównego ekranu.
  function mailNavigate(folder, thread){
    setActiveFolder(folder);
    setSelThread(thread||null);
    try { window.history.pushState({pdMail:true,folder:folder}, "", window.location.href); } catch(e) {}
  }
  ue(function(){
    function onPop(ev){
      if(!ev.state||!ev.state.pdMail){
        setActiveFolder("inbox");
        setSelThread(null);
        return;
      }
      setActiveFolder(ev.state.folder||"inbox");
      setSelThread(null);
    }
    window.addEventListener("popstate",onPop);
    return function(){window.removeEventListener("popstate",onPop);};
  },[]);

  // Po wejściu do modułu otwórz domyślnie najnowszy wątek z Odebranych (zamiast pustego
  // "Wybierz wiadomość"). Tylko raz na wejście, tylko gdy lista i podgląd są obok siebie
  // (na telefonie podgląd zasłania listę) i tylko gdy nic jeszcze nie wybrano.
  // Świadomie NIE oznacza jako przeczytane — to robi dopiero kliknięcie w wątek na liście.
  var autoOpenedRef=React.useRef(false);
  ue(function(){
    if(autoOpenedRef.current||loadingMails||isMobile||selThread||activeFolder!=="inbox")return;
    var inbox=allMails.filter(function(m){return m.folder==="inbox";});
    if(!inbox.length)return;
    var newest=inbox.reduce(function(a,b){return new Date(b.date)>new Date(a.date)?b:a;});
    var key=newest.conversationId||("solo_"+newest.id);
    var tMails=inbox.filter(function(m){return (m.conversationId||("solo_"+m.id))===key;})
      .sort(function(a,b){return new Date(b.date)-new Date(a.date);});
    autoOpenedRef.current=true;
    setSelThread({key:key,mails:tMails,head:tMails[0],count:tMails.length});
  },[allMails,loadingMails,isMobile,activeFolder,selThread]);

  // Przejście z karty deala (korespondencja z klientem): otwórz wskazaną wiadomość razem z jej wątkiem,
  // żeby od razu dało się odpisać. Wiadomości spoza ostatnich 50 w folderze dociągamy po id.
  ue(function(){
    var om=p.openMail;
    if(!om||om.handled||!logged||!accessToken||!mailsLoadedOnce||loadingMails)return;
    var folder=om.out?"sent":"inbox";
    function show(list){
      var found=list.find(function(m){return m.id===om.id;});
      if(!found)return false;
      var key=found.conversationId||("solo_"+found.id);
      var tMails=list.filter(function(m){return m.folder===found.folder&&(m.conversationId||("solo_"+m.id))===key;})
        .sort(function(a,b){return new Date(b.date)-new Date(a.date);});
      autoOpenedRef.current=true;
      mailNavigate(found.folder,{key:key,mails:tMails,head:tMails[0],count:tMails.length});
      tMails.forEach(function(mm){if(mm.isRead===false)markAsRead(mm,true);});
      p.onOpenMailConsumed&&p.onOpenMailConsumed();
      return true;
    }
    if(show(allMails))return;
    var alive=true;
    withFreshToken(function(tok){
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+encodeURIComponent(om.id)+"?$select="+encodeURIComponent(MAIL_SELECT),{headers:{"Authorization":"Bearer "+tok}}).then(function(r){return r.ok?r.json():null;});
    }).then(function(data){
      if(!alive)return;
      if(!data){mailNavigate(folder);p.onOpenMailConsumed&&p.onOpenMailConsumed();return;}
      var nm=mapGraphMsg(data,folder);
      var merged=allMails.concat([nm]);
      setAllMails(merged);
      if(!show(merged)){mailNavigate(folder);p.onOpenMailConsumed&&p.onOpenMailConsumed();}
    }).catch(function(){if(alive){mailNavigate(folder);p.onOpenMailConsumed&&p.onOpenMailConsumed();}});
    return function(){alive=false;};
  },[p.openMail,logged,accessToken,mailsLoadedOnce,loadingMails]);

  // Sprawdź czy user wraca z redirect MS lub ma aktywną sesję
  ue(function(){
    var mailProvider = getMailProvider();
    var returnedFromMicrosoft = consumeBrokerCallback(mailProvider === 'google' ? 'google' : 'microsoft');
    var finish = function(acc) {
      if(acc){
        setMsAccount(acc);
        return mailGetToken().then(function(token){
          if(token){
            setAccessToken(token);
            setLogged(true);
          }
        });
      }
      if (returnedFromMicrosoft) {
        // The callback marker confirms the redirect, but make the error visible
        // instead of silently falling back to the login card.
        console.error("OAuth callback returned without a usable broker connection", mailAuthIssue());
        setLoginIssue(mailAuthIssue()||"reconnect");
      }
      return null;
    };
    (returnedFromMicrosoft
      ? brokerTokenRetry(mailProvider === 'google' ? 'google' : 'microsoft', 5, mailProvider === 'google' ? { mail: true } : undefined).then(function(){ return mailGetActiveAccount(); })
      : mailGetActiveAccount()
    ).then(finish).catch(function(e){console.error("MSAL session check error",e);if(returnedFromMicrosoft)setLoginIssue(mailAuthIssue()||("error:"+(e&&e.message||"")));});
  },[]);

  // Załaduj szablony z bazy (nie wymaga auth — baza jest publiczna)
  ue(function(){
    sbApi.getMailTemplates().then(function(rows){
      // Mapuj kolumny bazy na format używany w app (template_id → id)
      var mapped=(rows||[]).map(function(r){return {
        id:r.template_id,
        dbId:r.id,
        label:r.label||"",
        icon:r.icon||"\uD83D\uDCCB",
        subject:r.subject||"",
        body:r.body||"",
        suggestAttachments:r.suggest_attachments||[],
        templateFiles:r.template_files||[],
        isSystem:r.is_system||false,
        sortOrder:r.sort_order||0
      };});
      setDbTemplates(mapped);
    }).catch(function(e){
      console.error("getMailTemplates error",e);
      setDbTemplates([]); // puste — Paulina może tworzyć nowe
    });
  },[]);


  // Załaduj Kontrahentów — trzecie źródło podpowiedzi w polu "Do:" (obok wycen i historii wysyłek),
  // bo kontrahent często nie ma jeszcze wyceny ani nie dostał żadnego maila.
  ue(function(){
    sbApi.getContacts().then(function(rows){setContacts(rows||[]);}).catch(function(e){
      console.error("getContacts error",e);
      setContacts([]);
    });
  },[]);

  // Załaduj ustawienia użytkownika (podpis itp.) po zalogowaniu MS
  ue(function(){
    if(!userEmail)return;
    sbApi.getUserSettings(userEmail).then(function(row){
      setUserSettings(row||{user_email:userEmail,signature_html:"",signature_image_url:""});
    }).catch(function(e){
      console.error("getUserSettings error",e);
      setUserSettings({user_email:userEmail,signature_html:"",signature_image_url:""});
    });
  },[userEmail]);

  function doLoadMails(){
    if(!accessToken)return;
    setLoadingMails(true);
  }

  ue(function(){
    if(!accessToken)return;
    setLoadingMails(true);

    var inboxUrl="https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=50&$select=subject,from,replyTo,toRecipients,ccRecipients,receivedDateTime,bodyPreview,hasAttachments,categories,conversationId,isRead,importance&$orderby=receivedDateTime desc";
    var sentUrl="https://graph.microsoft.com/v1.0/me/mailFolders/sentItems/messages?$top=50&$select=subject,toRecipients,ccRecipients,sentDateTime,bodyPreview,hasAttachments,categories,conversationId,importance&$orderby=sentDateTime desc";
    var trashUrl="https://graph.microsoft.com/v1.0/me/mailFolders/deletedItems/messages?$top=50&$select=subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,hasAttachments,categories,conversationId,isRead&$orderby=receivedDateTime desc";
    var spamUrl="https://graph.microsoft.com/v1.0/me/mailFolders/junkEmail/messages?$top=50&$select=subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,hasAttachments,categories,conversationId,isRead&$orderby=receivedDateTime desc";

    // Odśwież token przed każdym pobraniem — stary token wygasa po ~1h
    mailGetToken().then(function(freshToken){
      if(freshToken&&freshToken!==accessToken)setAccessToken(freshToken);
      var tok=freshToken||accessToken;

      function fetchJson(url){
        return mailFetch(url,{headers:{"Authorization":"Bearer "+tok}})
          .then(function(r){return r.ok?r.json():{value:[]};});
      }

      return Promise.all([fetchJson(inboxUrl),fetchJson(sentUrl),fetchJson(trashUrl),fetchJson(spamUrl)]);
    }).catch(function(e){
      if(e&&e.code==="MS_INTERACTION_REQUIRED"){
        setLogged(false);setAccessToken(null);setMsAccount(null);
      }
      setLoadingMails(false);setMailsLoadedOnce(true);
      return null;
    }).then(function(results){
      if(!results)return;
      var inboxData=results[0],sentData=results[1],trashData=results[2],spamData=results[3];
      var inboxMails=(inboxData.value||[]).map(function(m){
        var fromAddr=(m.from&&m.from.emailAddress)||{};
        return {
          id:m.id,folder:"inbox",
          from:fromAddr.address||"",fromName:fromAddr.name||fromAddr.address||"",
          replyTo:(m.replyTo&&m.replyTo[0]&&m.replyTo[0].emailAddress&&m.replyTo[0].emailAddress.address)||"",
          replyToName:(m.replyTo&&m.replyTo[0]&&m.replyTo[0].emailAddress&&m.replyTo[0].emailAddress.name)||"",
          to:"",toName:"",
          cc:fmtRecipients(m.ccRecipients),
          toAll:recipObjs(m.toRecipients),
          ccAll:recipObjs(m.ccRecipients),
          subject:m.subject||"",
          date:m.receivedDateTime||new Date().toISOString(),
          preview:m.bodyPreview||"",body:null, // body dociągamy on-demand
          attachments:m.hasAttachments?[{name:"Za\u0142\u0105czniki"}]:[],
          hasAttachments:!!m.hasAttachments,
          conversationId:m.conversationId||null,
          isRead:m.isRead!==false,
          isImportant:m.importance==="high",
          categories:m.categories||[]
        };
      });
      var sentMails=(sentData.value||[]).map(function(m){
        var rec=(m.toRecipients&&m.toRecipients[0]&&m.toRecipients[0].emailAddress)||{};
        return {
          id:m.id,folder:"sent",
          from:"",fromName:"",
          to:rec.address||"",toName:rec.name||rec.address||"",
          toAll:recipObjs(m.toRecipients),ccAll:recipObjs(m.ccRecipients),
          cc:fmtRecipients(m.ccRecipients),
          subject:m.subject||"",
          date:m.sentDateTime||new Date().toISOString(),
          preview:m.bodyPreview||"",body:null,
          attachments:m.hasAttachments?[{name:"Za\u0142\u0105czniki"}]:[],
          hasAttachments:!!m.hasAttachments,
          conversationId:m.conversationId||null,
          isRead:true,
          isImportant:m.importance==="high",
          categories:m.categories||[]
        };
      });
      var trashMails=(trashData.value||[]).map(function(m){var fa=(m.from&&m.from.emailAddress)||{};return {id:m.id,folder:"trash",from:fa.address||"",fromName:fa.name||fa.address||"",to:"",toName:"",cc:fmtRecipients(m.ccRecipients),subject:m.subject||"",date:m.receivedDateTime||new Date().toISOString(),preview:m.bodyPreview||"",body:null,attachments:m.hasAttachments?[{name:"Za\u0142\u0105czniki"}]:[],hasAttachments:!!m.hasAttachments,conversationId:m.conversationId||null,isRead:m.isRead!==false,categories:m.categories||[]};});
      var spamMails=(spamData.value||[]).map(function(m){var fa=(m.from&&m.from.emailAddress)||{};return {id:m.id,folder:"spam",from:fa.address||"",fromName:fa.name||fa.address||"",to:"",toName:"",cc:fmtRecipients(m.ccRecipients),subject:m.subject||"",date:m.receivedDateTime||new Date().toISOString(),preview:m.bodyPreview||"",body:null,attachments:m.hasAttachments?[{name:"Za\u0142\u0105czniki"}]:[],hasAttachments:!!m.hasAttachments,conversationId:m.conversationId||null,isRead:m.isRead!==false,categories:m.categories||[]};});
      setAllMails(inboxMails.concat(sentMails).concat(trashMails).concat(spamMails));
      setNextLinks({
        inbox:inboxData["@odata.nextLink"]||null,
        sent:sentData["@odata.nextLink"]||null,
        trash:trashData["@odata.nextLink"]||null,
        spam:spamData["@odata.nextLink"]||null
      });
      setSearchResults(null);setSearchNextLink(null); // odświeżenie resetuje wyszukiwanie
      setLoadingMails(false);setMailsLoadedOnce(true);
    });
  },[accessToken,refreshKey]);

  // Flagi per tenant z Supabase. Do czasu odpowiedzi dziala fallback
  // (localStorage \u2192 DEFAULT_MAIL_FLAGS) ustawiony w inicjalizatorze stanu.
  ue(function(){
    sbApi.getMailFlags().then(function(list){
      if(!list)return;
      setMailFlags(list);
    }).catch(function(){});
  },[]);

  // Własne foldery per tenant z Supabase (do czasu odpowiedzi działa cache z localStorage).
  ue(function(){
    sbApi.getMailFolders().then(function(r){
      if(!r)return;
      // Wiersz istnieje, ale pusty = użytkownik nie ma folderów; brak wiersza (null) = foldery domyślne.
      setUserFolders(r.folders);setFolderAssign(r.assignments);
      try{localStorage.setItem("pd_mail_folders",JSON.stringify(r));}catch(e){}
    }).catch(function(){});
  },[]);

  function persistFolders(folders,assignments){
    setUserFolders(folders);setFolderAssign(assignments);
    foldersRef.current={folders:folders,assignments:assignments};
    try{localStorage.setItem("pd_mail_folders",JSON.stringify({folders:folders,assignments:assignments}));}catch(e){}
    sbApi.saveMailFolders(folders,assignments).catch(function(){});
  }
  function addUserFolder(f){
    var cur=foldersRef.current;
    persistFolders(cur.folders.concat([f]),cur.assignments);
  }
  // Zapamiętaj, do którego własnego folderu trafiły wiadomości (system. folder = zdjęcie przypisania).
  function assignMailsToFolder(ids,fid){
    var cur=foldersRef.current;
    var isCustom=cur.folders.some(function(f){return f.id===fid;});
    var next=Object.assign({},cur.assignments);
    var changed=false;
    (ids||[]).forEach(function(id){
      if(isCustom){if(next[id]!==fid){next[id]=fid;changed=true;}}
      else if(id in next){delete next[id];changed=true;}
    });
    if(changed)persistFolders(cur.folders,next);
  }

  // Zapis definicji flag (Ustawienia) \u2014 Supabase + lokalny cache offline
  function saveMailFlags(list){
    setMailFlags(list);
    try{localStorage.setItem("pd_mail_flags",JSON.stringify(list));}catch(e){}
    return sbApi.saveMailFlags(list);
  }

  // Zmiana folderu → wyczyść aktywne wyszukiwanie
  ue(function(){ setSearchResults(null); setSearchNextLink(null); }, [activeFolder]);
  // Zmiana folderu na mobile → zamknij nakładkę z folderami
  ue(function(){ setMobileFoldersOpen(false); }, [activeFolder]);

  // Klawisz Delete lub Backspace (na Macu „delete” to Backspace) usuwa otwarty wątek
  // (do Kosza; w Koszu — na zawsze, po potwierdzeniu).
  // Nie reaguje, gdy piszesz w polu tekstowym, ma otwarte okno (kalendarz, galeria) albo
  // jesteś w kreatorze / szkicach / ustawieniach.
  ue(function(){
    function onKey(e){
      if((e.key!=="Delete"&&e.key!=="Backspace")||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
      var t=e.target,tag=t&&t.tagName;
      if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT"||(t&&t.isContentEditable))return;
      if(activeFolder==="compose"||activeFolder==="drafts"||activeFolder==="settings")return;
      if(calMail||window.__pdMailLightbox||!selThread||!selThread.mails||!selThread.mails.length)return;
      e.preventDefault();
      trashMails(selThread.mails);
    }
    window.addEventListener("keydown",onKey);
    return function(){window.removeEventListener("keydown",onKey);};
  // eslint-disable-next-line
  }, [selThread,activeFolder,calMail,accessToken]);

  ue(function(){
    // Bez szablonu nic nie wklejamy, ale adres klienta nadal uzupełniamy
    if(selTemplate==="__none__"){
      if(selClient&&selClient.email)setToEmail(selClient.email);
      return;
    }
    if(!activeTemplates.length)return;
    var tpl=activeTemplates.find(function(t){return t.id===selTemplate;})||findDefaultTemplate(activeTemplates);
    if(!tpl)return;
    if(selTemplate!==tpl.id)setSelTemplate(tpl.id);
    // Podpięcie klienta do zaczętej wiadomości uzupełnia tylko adres —
    // temat, treść i załączniki zostają takie, jakie napisał użytkownik.
    if(selClient&&selClient.email)setToEmail(selClient.email);
    if(composeDirty)return;
    var filled=fillTemplate(tpl,selClient);
    setSubject(filled.subject);
    // Body szablonu może być plain text (stare) lub HTML (nowe z edytora) — konwertujemy jeśli plain
    var isHtml=/<[a-z][\s\S]*>/i.test(filled.body);
    setBody(isHtml?filled.body:plainToHtml(filled.body));
    // Attachments: pliki PDF z app + pliki szablonu z Storage
    var appAtts=(tpl.suggestAttachments||[]).map(function(sid){
      var opt=APP_PDF_OPTIONS.find(function(o){return o.id===sid;});
      return opt?{id:opt.id,name:opt.label+".pdf",size:null,type:"app"}:null;
    }).filter(Boolean);
    var tplAtts=(tpl.templateFiles||[]).map(function(f){
      return {id:"tplf_"+f.url,name:f.name,size:f.size||null,type:"template",url:f.url};
    });
    // Załączniki szablonu — niezależnie od wybranego klienta
    setAttachments(appAtts.concat(tplAtts));
  },[selClientId,selTemplate,dbTemplates,composeDirty]);

  // Podpowiedzi adresów dla pól Do / CC / UDW. q = ostatni wpisywany fragment (małe litery).
  // withClients=true dodaje klientów z wycen (po wybraniu wiążą wycenę z mailem) — tylko dla "Do".
  // cb woła się dwa razy: od razu z lokalnymi, potem po dociągnięciu historii z Supabase.
  function suggestRecipients(q,cb,withClients){
    var fc=withClients?clients.filter(function(c){return c.email&&((c.name||"").toLowerCase().includes(q)||c.email.toLowerCase().includes(q));}).map(function(c){return {email:c.email,name:c.name,clientId:c.id,quoteNo:c.quote_no||null};}):[];
    // Kontrahenci (baza Kontakty) — dopisz tych, których nie ma jeszcze wśród klientów z wycen
    contacts.filter(function(c){return c.email&&((c.name||"").toLowerCase().includes(q)||c.email.toLowerCase().includes(q));}).forEach(function(c){
      if(!fc.find(function(x){return x.email.toLowerCase()===c.email.toLowerCase();}))fc.push({email:c.email,name:c.name});
    });
    // Osoby, z którymi już była korespondencja w Outlooku (inbox/sent/trash/spam — już wczytane w allMails).
    // To realna historia maili, nie tylko to co wysłano przez Kompozytor tej appki.
    var seenMail={};
    allMails.forEach(function(m){
      var addr=m.folder==="sent"?m.to:m.from;
      var nm=m.folder==="sent"?m.toName:m.fromName;
      if(!addr)return;
      // Wysłany mail z wieloma odbiorcami ma w "to" listę po przecinku — nie jest jednym adresem
      if(/[,;]/.test(addr))return;
      var al=addr.toLowerCase();
      if(seenMail[al])return;
      if(al.indexOf(q)===-1&&(nm||"").toLowerCase().indexOf(q)===-1)return;
      seenMail[al]=1;
      if(!fc.find(function(x){return x.email.toLowerCase()===al;}))fc.push({email:addr,name:nm||addr});
    });
    // Pokaż lokalnych od razu, Supabase dopełni za chwilę
    cb(fc.slice(0,8));
    // Dociągnij historię adresów z Supabase (cross-device, cross-session)
    sbApi.searchMailRecipients(q).then(function(rows){
      var combined=fc.slice();
      (rows||[]).filter(function(r){
        return r.email&&!/[,;]/.test(r.email)&&(r.email.toLowerCase().includes(q)||(r.name||"").toLowerCase().includes(q));
      }).forEach(function(r){
        if(!combined.find(function(x){return x.email.toLowerCase()===r.email.toLowerCase();}))combined.push({email:r.email,name:r.name||""});
      });
      cb(combined.slice(0,8));
    }).catch(function(){});
  }

  // Czy treść maila (HTML z RichTextEditora) jest faktycznie pusta?
  // Pusty contentEditable może mieć w sobie <br>, <div><br></div> itp.
  function isBodyEmpty(html){
    if(!html)return true;
    return htmlToPlain(html).length===0;
  }
  var bodyEmpty=isBodyEmpty(body);
  // Przekazanie dalej: treść własna może być pusta, jeśli jest cytowany oryginał albo załączniki.
  var canSend=!!toEmail&&!!subject&&(!bodyEmpty||!!quotedHtml||attachments.length>0);
  var sendHint=!toEmail?"Wpisz adresata":!subject?"Wpisz temat":!canSend?"Wpisz tre\u015b\u0107 wiadomo\u015bci":"";

  function handleSaveDraft(){
    if(!toEmail&&!subject&&bodyEmpty)return;
    var d={id:"d_"+Date.now(),to:toEmail,cc:ccEmail,bcc:bccEmail,subject:subject,body:body,quote:quotedHtml,attachments:attachments.slice(),savedAt:new Date().toISOString()};
    setDrafts(function(prev){
      var next=[d].concat(prev);
      try{localStorage.setItem("pd_mail_drafts",JSON.stringify(next));}catch(e){}
      return next;
    });
    setToEmail(""); setSubject(""); setBody(""); setQuotedHtml(""); setAttachments([]); setSelClientId(null);
    setCcEmail(""); setBccEmail(""); setComposeDirty(false);
  }

  // Dociąga oryginalne załączniki przekazywanej wiadomości (Przekaż) i dokłada je do kompozytora.
  // GET .../attachments zwraca metadane + contentBytes od razu dla plików <3MB; większe pliki
  // wymagają osobnego GET na pojedynczy załącznik (tak jak downloadAttachment w MailPreview).
  // Pomijamy tylko obrazki osadzone w treści (podpis, logo — wskazuje je "cid:" w body).
  // Flaga isInline sama nie wystarcza: część programów pocztowych (np. Apple Mail) oznacza nią
  // zwykłe pliki (PDF, zdjęcia), które użytkownik chce przekazać dalej.
  // Błędy pokazujemy użytkownikowi — wcześniej załączniki znikały bez żadnej informacji.
  function forwardOriginalAttachments(mid,bodyHtml){
    var html=String(bodyHtml||"").toLowerCase();
    var failed=[];
    var LOADING_ID="fwd_loading";
    function dropLoading(){setAttachments(function(prev){return prev.filter(function(a){return a.id!==LOADING_ID;});});}
    setAttachments(function(prev){return prev.concat([{id:LOADING_ID,name:"Za\u0142\u0105czniki oryginalnej wiadomo\u015bci",type:"fwd",pending:true}]);});
    // Pomijamy tylko drobne obrazki osadzone w treści (podpis, logo, piksele śledzące).
    // Zdjęcia z Apple Mail też są wskazane przez cid: w treści, a trzeba je przekazać dalej.
    function isEmbedded(a){
      if(!a.isInline)return false;
      if(String(a.contentType||"").indexOf("image/")!==0)return false;
      var cid=String(a.contentId||"").replace(/^<|>$/g,"").toLowerCase();
      var referenced=cid&&html?html.indexOf("cid:"+cid)!==-1:true;
      return referenced&&(a.size||0)<20480;
    }
    mailGetToken().then(function(tok){
      var useTok=tok||accessToken;
      if(tok)setAccessToken(tok);
      return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments",{
        headers:{"Authorization":"Bearer "+useTok}
      }).then(function(r){
        if(!r.ok)throw new Error("Nie udało się pobrać listy załączników (HTTP "+r.status+")");
        return r.json();
      }).then(function(data){
        var list=(data&&data.value||[]).filter(function(a){return !isEmbedded(a);});
        return Promise.all(list.map(function(a){
          if(a.contentBytes)return a;
          return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mid+"/attachments/"+a.id,{
            headers:{"Authorization":"Bearer "+useTok}
          }).then(function(r2){return r2.ok?r2.json():null;})
            .then(function(full){
              if(full&&full.contentBytes)return Object.assign({},a,{contentBytes:full.contentBytes});
              failed.push(a.name||"załącznik");return null;
            })
            .catch(function(){failed.push(a.name||"załącznik");return null;});
        }));
      });
    }).then(function(list){
      var fwdAtts=(list||[]).filter(function(a){return a&&a.contentBytes;}).map(function(a){
        return {id:"fwd_"+a.id,name:a.name,size:a.size,type:"fwd",contentBytes:a.contentBytes,contentType:a.contentType||"application/octet-stream"};
      });
      setAttachments(function(prev){return prev.filter(function(a){return a.id!==LOADING_ID;}).concat(fwdAtts);});
      if(failed.length)alert("Nie udało się dołączyć: "+failed.join(", ")+".\nMożesz dodać je ręcznie przyciskiem „Dodaj plik”.");
      else if(!fwdAtts.length)alert("Nie znaleziono załączników do dołączenia (wiadomość zawiera tylko obrazki osadzone w treści).");
    }).catch(function(e){
      dropLoading();
      alert("Nie udało się dołączyć załączników: "+((e&&e.message)||"błąd połączenia")+".\nMożesz dodać je ręcznie przyciskiem „Dodaj plik”.");
    });
  }

  function openDraft(d){
    setToEmail(d.to||""); setSubject(d.subject||""); setBody(d.body||"");
    setQuotedHtml(d.quote||"");
    setCcEmail(d.cc||""); setBccEmail(d.bcc||"");
    if(d.cc||d.bcc)setShowCcBcc(true);
    setAttachments(d.attachments||[]);
    setDrafts(function(prev){return prev.filter(function(x){return x.id!==d.id;});});
    setComposeDirty(true);
    mailNavigate("compose");
  }

  // Wybór szablonu z listy rozwijanej.
  // Nowa wiadomość → pełne przestawienie (efekt przepisze temat/treść/załączniki).
  // Odpowiedź/przekazanie (jest cytat) → wklejenie treści bez kasowania tematu Re:/Fwd:.
  function pickTemplate(tpl){
    setShowTplPicker(false);
    setComposeDirty(false);
    if(!tpl){
      setSelTemplate("__none__");
      setSubject(""); setBody(""); setAttachments([]);
      return;
    }
    if(quotedHtml){ applyTemplateToCompose(tpl); return; }
    setSelTemplate(tpl.id);
  }

  // Wkleja treść i załączniki szablonu do bieżącego compose
  // Treść szablonu jest wstawiana PRZED istniejącym body (cytatem z odpowiedzi)
  function applyTemplateToCompose(tpl){
    if(!tpl)return;
    var filled=fillTemplate(tpl,selClient);
    var isHtml=/<[a-z][\s\S]*>/i.test(filled.body);
    var tplHtml=isHtml?filled.body:plainToHtml(filled.body);
    setBody(tplHtml+(body?"<br><br>"+body:""));
    // Suffix Re:/Fwd: zachowaj, nie nadpisuj tematu
    if(filled.subject&&(!subject||(!subject.startsWith("Re:")&&!subject.startsWith("Fwd:")))){
      setSubject(filled.subject);
    }
    // Załączniki szablonu — dołącz bez duplikatów
    var appAtts2=(tpl.suggestAttachments||[]).map(function(sid){
      var opt=APP_PDF_OPTIONS.find(function(o){return o.id===sid;});
      return opt?{id:opt.id,name:opt.label+".pdf",size:null,type:"app"}:null;
    }).filter(Boolean);
    var tplAtts2=(tpl.templateFiles||[]).map(function(f){
      return {id:"tplf_"+f.url,name:f.name,size:f.size||null,type:"template",url:f.url};
    });
    var toAdd=appAtts2.concat(tplAtts2);
    setAttachments(function(prev){
      var merged=prev.slice();
      toAdd.forEach(function(a){
        if(!merged.find(function(x){return x.id===a.id;}))merged.push(a);
      });
      return merged;
    });
    setShowTplPicker(false);
  }

  // Składa pełny HTML body wiadomości — treść użytkownika (HTML z RichTextEditora)
  // + podpis (HTML + obrazek z Ustawień). Treść już jest HTML, nie escapujemy.
  // useCid=true → obrazek wstawiany jako <img src="cid:signature-image">,
  // wtedy musi być dołączony jako inline attachment w handleSend.
  function buildMailHtml(htmlBodyInput, settings, useCid, quotedHtmlInput){
    // Domyślna czcionka maila: Montserrat (spójna z marką / PDF-ami).
    // @import ładuje Montserrat w klientach, które to wspierają (np. Apple Mail);
    // pozostałe (Gmail/Outlook zwykle blokują web-fonty) użyją fallbacku Arial.
    var fontImport="<style>@import url('https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700&display=swap');</style>";
    var sig=settings||{};
    var sigHtml=sig.signature_html||"";
    var sigImg=sig.signature_image_url||"";
    // Podpis ma własne „Pozdrawiam” — nie dublujemy go końcówką treści
    var bodyHtml="<div style=\"font-family:Montserrat,Arial,Helvetica,sans-serif;font-size:14px;color:#222;\">"
      +((sigHtml||sigImg)?stripClosingGreeting(htmlBodyInput||""):(htmlBodyInput||""))
      +"</div>";
    var sigBlock="";
    if(sigHtml||sigImg){
      // Podpis wchodzi zaraz po treści wiadomości, PRZED cytowanym wątkiem — nie na jego końcu
      sigBlock="<br><br><div style=\"font-family:Montserrat,Arial,Helvetica,sans-serif;font-size:13px;color:#444;\">";
      if(sigHtml){
        // signature_html jest HTML z RichTextEditora — nie konwertujemy, używamy bezpośrednio
        sigBlock+=String(sigHtml);
      }
      if(sigImg){
        if(sigHtml)sigBlock+="<br>";
        var imgSrc=useCid?"cid:signature-image":sigImg;
        sigBlock+="<img src=\""+imgSrc+"\" alt=\"\" style=\"max-width:250px;height:auto;display:block;margin-top:8px;\">";
      }
      sigBlock+="</div>";
    }
    var quotedBlock=quotedHtmlInput
      ?"<div style=\"font-family:Montserrat,Arial,Helvetica,sans-serif;font-size:14px;color:#222;\">"+quotedHtmlInput+"</div>"
      :"";
    return fontImport+bodyHtml+sigBlock+quotedBlock;
  }

  // Pobiera obrazek z URL i konwertuje na base64 (dla embedowania jako CID)
  // Cache na poziomie window — jeden URL pobierany raz na sesję.
  function fetchImageAsBase64(url){
    if(!url)return Promise.reject(new Error("Brak URL"));
    if(!window._porterSigImgCache)window._porterSigImgCache={};
    var cache=window._porterSigImgCache;
    if(cache[url])return Promise.resolve(cache[url]);
    return fetch(url).then(function(r){
      if(!r.ok)throw new Error("Nie uda\u0142o si\u0119 pobra\u0107 obrazka podpisu");
      var contentType=r.headers.get("content-type")||"image/png";
      return r.blob().then(function(blob){
        return new Promise(function(resolve,reject){
          var reader=new FileReader();
          reader.onloadend=function(){
            // FileReader zwraca "data:image/png;base64,XXXX" — wycinamy tylko XXXX
            var dataUrl=reader.result;
            var base64=String(dataUrl).split(",")[1]||"";
            var result={base64:base64,contentType:contentType};
            cache[url]=result;
            resolve(result);
          };
          reader.onerror=function(){reject(new Error("B\u0142\u0105d odczytu obrazka"));};
          reader.readAsDataURL(blob);
        });
      });
    });
  }

  // Wyciąga plain-text preview z HTML — używane do listy w Sent (255 znaków)
  function htmlToPreview(html){
    if(!html)return "";
    var tmp=document.createElement("div");
    tmp.innerHTML=html;
    var txt=(tmp.innerText||tmp.textContent||"").replace(/\s+/g," ").trim();
    return txt.slice(0,255);
  }

  // Wycena wysłana z Poczty jako załącznik (PDF z aplikacji): zapisujemy ją jako ofertę klienta
  // (offers, z rabatem i kosztem wizyty) oraz znacznik wysłania na jego zleceniu — tak jak przy
  // wysyłce z Podsumowania. Dzięki temu karta deala zna kwotę, którą klient faktycznie dostał.
  function recordSentQuotes(sentAtts,cl){
    var qs=(sentAtts||[]).filter(function(a){return a.type==="pdfdata"&&a.contentBytes&&a.offerMeta;});
    if(!qs.length||!cl)return;
    qs.forEach(function(a){
      var m=a.offerMeta;
      persistOfferFromRows(cl,m.kind,[{total:m.base}],m.montaz,null,"",m.discount,m.visitFee);
    });
    var now=new Date().toISOString();
    var kind=qs[qs.length-1].offerMeta.kind;
    sbApi.getDeals().then(function(rows){
      var mine=(rows||[]).filter(function(d){return String(d.client_id)===String(cl.id)&&!d.closed_at;});
      if(!mine.length)return;
      return sbApi.updateDeal(mine[mine.length-1].id,{quote_sent_at:now,quote_sent_kind:kind,updated_at:now});
    }).catch(function(e){console.warn("[mail] znacznik wysłania wyceny",e);});
  }

  function handleSend(){
    if(!canSend)return;
    if(attachments.some(function(a){return a.pending;})){alert("Poczekaj chwil\u0119 \u2014 za\u0142\u0105czniki jeszcze si\u0119 przygotowuj\u0105.");return;}
    if(attachments.some(function(a){return a.type==="pdfdata"&&a.error;})&&!window.confirm("Nie uda\u0142o si\u0119 wygenerowa\u0107 PDF wyceny. Wys\u0142a\u0107 bez niego?"))return;
    setSending(true);
    setSendError(null);
    // Nazwę klienta wolno przypisać tylko adresowi, który faktycznie należy do tego klienta —
    // inaczej (np. wycena podpięta, a "Do:" zmienione ręcznie) obcy adres dostaje cudze imię.
    var toName=(selClient&&selClient.email&&String(selClient.email).trim().toLowerCase()===String(toEmail).trim().toLowerCase())?selClient.name:"";
    var uploadFiles=attachments.filter(function(a){return a.type==="upload"&&a.file instanceof File;}).map(function(a){return a.file;});
    var sigImgUrl=(userSettings&&userSettings.signature_image_url)||"";
    var hasSigImg=!!sigImgUrl;
    // useCid=true tylko gdy faktycznie mamy obrazek do osadzenia
    var htmlBody=buildMailHtml(body, userSettings, hasSigImg, quotedHtml);

    function doSend(atts){
      // Odśwież token tuż przed wysyłką — może wygasnąć podczas pracy w app
      mailGetToken().then(function(freshToken){
        if(freshToken)setAccessToken(freshToken);
        var tok=freshToken||accessToken;
        var parseRecips=function(str){
          return String(str||"").split(/[,;]/).map(function(s){return s.trim();}).filter(Boolean)
            .map(function(addr){return {emailAddress:{address:addr}};});
        };
        // "Do" może zawierać kilka adresów oddzielonych przecinkiem/średnikiem — tak samo jak CC/BCC
        var toList=parseRecips(toEmail);
        if(toList.length===1&&toName)toList[0].emailAddress.name=toName;
        var msgPayload={
          subject:subject,
          body:{contentType:"HTML",content:htmlBody},
          toRecipients:toList
        };
        var ccList=parseRecips(ccEmail),bccList=parseRecips(bccEmail);
        if(ccList.length)msgPayload.ccRecipients=ccList;
        if(bccList.length)msgPayload.bccRecipients=bccList;
        if(atts&&atts.length>0)msgPayload.attachments=atts;
        mailFetch("https://graph.microsoft.com/v1.0/me/sendMail",{
          method:"POST",
          headers:{"Authorization":"Bearer "+tok,"Content-Type":"application/json"},
          body:JSON.stringify({message:msgPayload,saveToSentItems:true})
        })
        .then(function(r){
          if(!r.ok)return r.json().then(function(e){throw new Error(e.error&&e.error.message?e.error.message:"B\u0142\u0105d wysy\u0142ania ("+r.status+")");});
          var sentAtts=attachments.slice();
          recordSentQuotes(sentAtts,selClient);
          var nm={id:"m_"+Date.now(),folder:"sent",to:toEmail,toName:toName,
            subject:subject,date:new Date().toISOString(),preview:htmlToPreview(body).slice(0,80)+"...",
            body:body+(quotedHtml||""),attachments:sentAtts,
            // localAttachments \u2014 pe\u0142ne metadane z kompozytora; Graph nie zwr\u00f3ci
            // za\u0142\u0105cznik\u00f3w dla sztucznego id "m_...", wi\u0119c renderujemy je lokalnie
            localAttachments:sentAtts,
            hasAttachments:sentAtts.length>0,
            isRead:true,isImportant:false,categories:[]};
          // Odpowiedź ("Re:") dziedziczy konwersację, więc lista od razu oznaczy wątek strzałką.
          if(replyConv&&/^re:/i.test(subject||""))nm.conversationId=replyConv;
          setReplyConv(null);
          setAllMails(function(prev){return [nm].concat(prev);});
          // Po chwili od\u015bwie\u017c foldery \u2014 placeholder zostanie zast\u0105piony prawdziw\u0105
          // wiadomo\u015bci\u0105 z Sent Items (z klikalnymi, pobieralnymi za\u0142\u0105cznikami)
          setTimeout(function(){setRefreshKey(function(k){return k+1;});},6000);
          setSending(false); setJustSent(true);
          // Zapisz adres odbiorcy w historii (Supabase — działa cross-device)
          parseRecipientList(toEmail).concat(parseRecipientList(ccEmail),parseRecipientList(bccEmail)).forEach(function(addr,i,all){
            sbApi.upsertMailRecipient(addr, all.length===1?toName:"").catch(function(){});
          });
          setTimeout(function(){setJustSent(false);},3000);
          setToEmail(""); setSubject(""); setBody(""); setQuotedHtml(""); setAttachments([]); setSelClientId(null);
          setCcEmail(""); setBccEmail(""); setComposeDirty(false);
        })
        .catch(function(e){setSending(false);setSendError(e.message||"Nieznany b\u0142\u0105d");});
      }).catch(function(e){
        setSending(false);
        setSendError("Sesja wygas\u0142a — zaloguj si\u0119 ponownie ("+(e.message||"token expired")+")");
      });
    }

    // Buduj attachments równolegle: (1) pliki uploadowane przez użytkownika, (2) pliki szablonu, (3) obrazek podpisu CID
    var promises=[];
    // Uploaded files (type="upload") — bezpośrednio z File obiektu
    promises.push(Promise.all(uploadFiles.map(function(file){
      return file.arrayBuffer().then(function(ab){
        var bytes=new Uint8Array(ab),binary="";
        for(var i=0;i<bytes.byteLength;i++)binary+=String.fromCharCode(bytes[i]);
        return {"@odata.type":"#microsoft.graph.fileAttachment",name:file.name,contentType:file.type||"application/octet-stream",contentBytes:btoa(binary)};
      });
    })));
    // Gotowe PDF-y wygenerowane w app (type="pdfdata", np. wycena z karty Podsumowanie)
    var pdfDataAtts=attachments.filter(function(a){return a.type==="pdfdata"&&a.contentBytes;}).map(function(a){
      return {"@odata.type":"#microsoft.graph.fileAttachment",name:a.name,contentType:"application/pdf",contentBytes:a.contentBytes};
    });
    if(pdfDataAtts.length)promises.push(Promise.resolve(pdfDataAtts));
    // Oryginalne załączniki z przekazywanej wiadomości (type="fwd") — contentBytes już
    // dociągnięte przy kliknięciu "Przekaż" (forwardOriginalAttachments), tu tylko mapujemy na Graph
    var fwdAtts=attachments.filter(function(a){return a.type==="fwd"&&a.contentBytes;}).map(function(a){
      return {"@odata.type":"#microsoft.graph.fileAttachment",name:a.name,contentType:a.contentType||"application/octet-stream",contentBytes:a.contentBytes};
    });
    if(fwdAtts.length)promises.push(Promise.resolve(fwdAtts));
    // Template files (type="template") — pobieramy z Supabase Storage URL
    var templateFiles=attachments.filter(function(a){return a.type==="template"&&a.url;});
    if(templateFiles.length>0){
      promises.push(Promise.all(templateFiles.map(function(att){
        return fetch(att.url).then(function(r){
          if(!r.ok)throw new Error("Nie mo\u017cna pobra\u0107 za\u0142\u0105cznika: "+att.name);
          var ct=r.headers.get("content-type")||"application/octet-stream";
          return r.blob().then(function(blob){
            return new Promise(function(resolve,reject){
              var reader=new FileReader();
              reader.onloadend=function(){
                var b64=String(reader.result).split(",")[1]||"";
                resolve({"@odata.type":"#microsoft.graph.fileAttachment",name:att.name,contentType:ct,contentBytes:b64});
              };
              reader.onerror=function(){reject(new Error("B\u0142\u0105d odczytu: "+att.name));};
              reader.readAsDataURL(blob);
            });
          });
        }).catch(function(e){
          console.error("Template file fetch error:",e);
          return null; // best-effort — nie blokuj wysyłki
        });
      })).then(function(atts){return atts.filter(Boolean);}));
    }
    // App PDFs (type="app") — wysyłane jako załącznik HTML (identyczny wygląd, wszystkie obrazki działają).
    // Odbiorca otwiera w przeglądarce → Ctrl+P → Zapisz jako PDF.
    // html2canvas/html2pdf nie działa po stronie klienta z obrazkami base64 poza viewport.
    var appItems=attachments.filter(function(a){return a.type==="app";});
    if(appItems.length>0&&selClient){
      var appPdfPromises=appItems.map(function(att){
        var html=buildAppPdfHtml(att.id,selClient);
        if(!html)return Promise.resolve(null);
        var finalHtml=html.replace("</head>",
          "<style>@media print{@page{size:A4;margin:0;}body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}}</style>\n</head>"
        );
        // Logo/banner sa placeholderami az do tego momentu (base64 siedzi w osobnym
        // chunku ladowanym dynamicznie) — bez tego zalacznik poszedlby bez grafiki.
        return resolvePDFAssets(finalHtml).then(function(resolvedHtml){
          var blob=new Blob([resolvedHtml],{type:"text/html;charset=utf-8"});
          return new Promise(function(resolve){
            var reader=new FileReader();
            reader.onloadend=function(){
              var b64=String(reader.result).split(",")[1]||"";
              resolve({"@odata.type":"#microsoft.graph.fileAttachment",
                name:att.name.replace(/\.pdf$/i,".html"),
                contentType:"text/html",
                contentBytes:b64});
            };
            reader.onerror=function(){resolve(null);};
            reader.readAsDataURL(blob);
          });
        }).catch(function(){return null;});
      });
      promises.push(Promise.all(appPdfPromises).then(function(atts){return atts.filter(Boolean);}));
    }
    // Inline signature image (CID)
    if(hasSigImg){
      promises.push(
        fetchImageAsBase64(sigImgUrl).then(function(img){
          return [{
            "@odata.type":"#microsoft.graph.fileAttachment",
            name:"signature.png",
            contentType:img.contentType,
            contentBytes:img.base64,
            isInline:true,
            contentId:"signature-image"
          }];
        }).catch(function(e){
          console.error("Nie uda\u0142o si\u0119 pobra\u0107 obrazka podpisu:",e);
          return [];
        })
      );
    }

    Promise.all(promises).then(function(results){
      // Spłaszcz wyniki — każda promise zwraca tablicę attachmentów
      var allAtts=[];
      results.forEach(function(arr){if(arr&&arr.length)allAtts=allAtts.concat(arr);});
      doSend(allAtts);
    }).catch(function(){doSend([]);});
  }

  function moveMailToFolder(mailId,token,targetFolder){
    var folderMap={"trash":"deletedItems","spam":"junkEmail","inbox":"inbox","sent":"sentItems"};
    var destId=folderMap[targetFolder];
    if(!destId)return Promise.resolve(null);   // własny folder aplikacji — nie ma go na serwerze poczty
    return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mailId+"/move",{
      method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({destinationId:destId})
    }).then(function(r){return r.ok?r.json():null;}).catch(function(){return null;});
  }
  function deleteMailPermanent(mailId,token){
    return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mailId,{
      method:"DELETE",headers:{"Authorization":"Bearer "+token}
    }).then(function(){return true;}).catch(function(){return false;});
  }
  function moveMail(mail,folderId){
    setAllMails(function(prev){return prev.map(function(m){return m.id===mail.id?Object.assign({},m,{folder:folderId}):m;});});
    assignMailsToFolder([mail.id],folderId);
    setSelThread(null);
    if(accessToken&&mail.id&&mail.id.indexOf("m_")!==0) moveMailToFolder(mail.id,accessToken,folderId);
  }
  // Przeciąganie wątku na folder w panelu bocznym (drag & drop).
  // Wątek trzymamy w refie, bo podczas dragover przeglądarka nie udostępnia dataTransfer.
  var dragThreadRef=React.useRef(null);
  var sdt=us(null),dropTarget=sdt[0],setDropTarget=sdt[1];
  var sdg=us(false),dragging=sdg[0],setDragging=sdg[1];
  function onDragThread(t){
    dragThreadRef.current=t||null;
    setDragging(!!t);
    if(!t)setDropTarget(null);
  }
  function canDropOn(fid){
    var t=dragThreadRef.current;
    if(!t||!t.mails||!t.mails.length)return false;
    var okTarget=fid==="inbox"||fid==="trash"||fid==="spam"||userFolders.some(function(f){return f.id===fid;});
    if(!okTarget)return false;
    return t.mails.some(function(m){return m.folder!==fid;});
  }
  function dropThreadOn(fid){
    var t=dragThreadRef.current;
    onDragThread(null);
    if(!t||!t.mails)return;
    var list=t.mails.filter(function(m){return m.folder!==fid;});
    if(!list.length)return;
    var ids={};
    list.forEach(function(m){ids[m.id]=true;});
    setAllMails(function(prev){return prev.map(function(m){return ids[m.id]?Object.assign({},m,{folder:fid}):m;});});
    assignMailsToFolder(Object.keys(ids),fid);
    setSelThread(function(cur){return cur&&cur.mails&&cur.mails.some(function(m){return ids[m.id];})?null:cur;});
    if(accessToken)list.forEach(function(m){if(m.id&&m.id.indexOf("m_")!==0)moveMailToFolder(m.id,accessToken,fid);});
  }
  // Atrybuty zdarzeń dla przycisku folderu w panelu bocznym
  function folderDropProps(fid){
    if(isMobile)return {};
    return {
      onDragOver:function(e){if(!canDropOn(fid))return;e.preventDefault();e.dataTransfer.dropEffect="move";if(dropTarget!==fid)setDropTarget(fid);},
      onDragLeave:function(e){if(!e.currentTarget.contains(e.relatedTarget)&&dropTarget===fid)setDropTarget(null);},
      onDrop:function(e){if(!canDropOn(fid))return;e.preventDefault();dropThreadOn(fid);}
    };
  }
  function folderDropStyle(fid){
    if(!dragging||isMobile||!canDropOn(fid))return {};
    return dropTarget===fid
      ?{background:"var(--violet-l)",outline:"2px dashed var(--violet)",outlineOffset:-2,color:"var(--violet-dark)"}
      :{outline:"1px dashed var(--bd2)",outlineOffset:-1};
  }
  // Kosz / trwałe usunięcie jednej lub wielu wiadomości (cały wątek naraz).
  function trashMails(list){
    list=(list||[]).filter(Boolean);
    if(!list.length)return;
    var inTrash=list.filter(function(m){return m.folder==="trash";});
    var others=list.filter(function(m){return m.folder!=="trash";});
    if(inTrash.length&&getMailProvider()==="google"){
      // Aplikacja nie ma uprawnienia do trwałego usuwania w Gmailu (zakres gmail.modify) —
      // Gmail sam czyści kosz po 30 dniach.
      window.alert("Gmail usuwa wiadomości z kosza automatycznie po 30 dniach. Aby usunąć od razu, opróżnij Kosz w Gmailu.");
      inTrash=[];
      if(!others.length)return;
    }
    if(inTrash.length&&!window.confirm(inTrash.length>1
      ?"Trwale usun\u0105\u0107 te wiadomo\u015bci ("+inTrash.length+")? Tej operacji nie mo\u017cna cofn\u0105\u0107."
      :"Trwale usun\u0105\u0107 t\u0119 wiadomo\u015b\u0107? Tej operacji nie mo\u017cna cofn\u0105\u0107."))return;
    var delIds={},movIds={};
    inTrash.forEach(function(m){delIds[m.id]=true;});
    others.forEach(function(m){movIds[m.id]=true;});
    setAllMails(function(prev){
      return prev.filter(function(m){return !delIds[m.id];})
        .map(function(m){return movIds[m.id]?Object.assign({},m,{folder:"trash"}):m;});
    });
    assignMailsToFolder(Object.keys(delIds).concat(Object.keys(movIds)),"trash");
    setSelThread(null);
    if(!accessToken)return;
    inTrash.forEach(function(m){if(m.id&&m.id.indexOf("m_")!==0)deleteMailPermanent(m.id,accessToken);});
    others.forEach(function(m){if(m.id&&m.id.indexOf("m_")!==0)moveMailToFolder(m.id,accessToken,"trash");});
  }
  function trashMail(mail){ if(mail)trashMails([mail]); }
  function spamMail(mail){
    if(!mail)return;
    setAllMails(function(prev){return prev.map(function(m){return m.id===mail.id?Object.assign({},m,{folder:"spam"}):m;});});
    assignMailsToFolder([mail.id],"spam");
    setSelThread(null);
    if(accessToken&&mail.id&&mail.id.indexOf("m_")!==0) moveMailToFolder(mail.id,accessToken,"spam");
  }
  function restoreMail(mail){
    if(!mail)return;
    setAllMails(function(prev){return prev.map(function(m){return m.id===mail.id?Object.assign({},m,{folder:"inbox"}):m;});});
    assignMailsToFolder([mail.id],"inbox");
    setSelThread(null);
    if(accessToken&&mail.id&&mail.id.indexOf("m_")!==0) moveMailToFolder(mail.id,accessToken,"inbox");
  }
  // Świeży token (odświeża wygasający) → callback(token)
  function withFreshToken(fn){
    return mailGetToken().then(function(tok){
      if(tok&&tok!==accessToken)setAccessToken(tok);
      return fn(tok||accessToken);
    });
  }
  var GRAPH_FOLDER={inbox:"inbox",sent:"sentItems",trash:"deletedItems",spam:"junkEmail"};
  var MAIL_SELECT="subject,from,replyTo,toRecipients,ccRecipients,receivedDateTime,sentDateTime,bodyPreview,hasAttachments,categories,conversationId,isRead,importance";

  // Doładuj starsze wiadomości bieżącego folderu (podąża za @odata.nextLink)
  function loadMore(folder){
    var link=nextLinks[folder];
    if(!link||loadingMore)return;
    setLoadingMore(true);
    withFreshToken(function(tok){
      return mailFetch(link,{headers:{"Authorization":"Bearer "+tok}}).then(function(r){return r.ok?r.json():null;});
    }).then(function(data){
      if(!data){setLoadingMore(false);return;}
      var mapped=(data.value||[]).map(function(m){return mapGraphMsg(m,folder);});
      setAllMails(function(prev){
        var seen={};prev.forEach(function(m){seen[m.id]=true;});
        return prev.concat(mapped.filter(function(m){return !seen[m.id];}));
      });
      setNextLinks(function(prev){var n=Object.assign({},prev);n[folder]=data["@odata.nextLink"]||null;return n;});
      setLoadingMore(false);
    }).catch(function(){setLoadingMore(false);});
  }

  // Wyszukiwanie server-side (Graph $search): nadawca, adresat, temat I TREŚĆ w CAŁEJ historii folderu.
  // $search nie łączy się z $orderby → sortujemy wyniki po dacie po stronie klienta.
  // Szukamy równolegle w Odebranych i Wysłanych (+ otwarty folder) — tak samo jak karta deala,
  // inaczej mail wysłany do klienta nie znajdzie się z poziomu Skrzynki. Linki "dalej" trzymamy per folder.
  function searchFolders(folder){
    var list=[GRAPH_FOLDER[folder]?folder:"inbox","inbox","sent"];
    return list.filter(function(f,i){return list.indexOf(f)===i;});
  }
  function runSearch(folder,query){
    var q=(query||"").trim();
    var seq=++searchSeq.current;
    if(!q){setSearchResults(null);setSearchNextLink(null);setSearchLoading(false);return;}
    setSearchLoading(true);
    withFreshToken(function(tok){
      return Promise.all(searchFolders(folder).map(function(f){
        var url="https://graph.microsoft.com/v1.0/me/mailFolders/"+(GRAPH_FOLDER[f]||"inbox")+"/messages"
          +"?$search="+encodeURIComponent('"'+q+'"')
          +"&$top=25&$select="+encodeURIComponent(MAIL_SELECT);
        return mailFetch(url,{headers:{"Authorization":"Bearer "+tok}}).then(function(r){return r.ok?r.json():null;})
          .then(function(data){return {folder:f,data:data};}).catch(function(){return {folder:f,data:null};});
      }));
    }).then(function(parts){
      if(seq!==searchSeq.current)return;   // przyszła nowsza fraza — ta odpowiedź jest nieaktualna
      var mapped=[],links={};
      parts.forEach(function(pt){
        if(!pt.data)return;
        (pt.data.value||[]).forEach(function(m){mapped.push(mapGraphMsg(m,pt.folder));});
        if(pt.data["@odata.nextLink"])links[pt.folder]=pt.data["@odata.nextLink"];
      });
      mapped.sort(function(a,b){return new Date(b.date)-new Date(a.date);});
      setSearchResults(mapped);
      setSearchNextLink(Object.keys(links).length?links:null);
      setSearchLoading(false);
    }).catch(function(){if(seq!==searchSeq.current)return;setSearchResults([]);setSearchNextLink(null);setSearchLoading(false);});
  }

  // Kolejna strona wyników wyszukiwania (z każdego folderu, który ma jeszcze wyniki)
  function loadMoreSearch(){
    if(!searchNextLink||searchLoading)return;
    var seq=searchSeq.current;
    setSearchLoading(true);var links=searchNextLink;
    withFreshToken(function(tok){
      return Promise.all(Object.keys(links).map(function(f){
        return mailFetch(links[f],{headers:{"Authorization":"Bearer "+tok}}).then(function(r){return r.ok?r.json():null;})
          .then(function(data){return {folder:f,data:data};}).catch(function(){return {folder:f,data:null};});
      }));
    }).then(function(parts){
      if(seq!==searchSeq.current)return;
      var mapped=[],next={};
      parts.forEach(function(pt){
        if(!pt.data)return;
        (pt.data.value||[]).forEach(function(m){mapped.push(mapGraphMsg(m,pt.folder));});
        if(pt.data["@odata.nextLink"])next[pt.folder]=pt.data["@odata.nextLink"];
      });
      setSearchResults(function(prev){
        var base=prev||[];var seen={};base.forEach(function(m){seen[m.id]=true;});
        var merged=base.concat(mapped.filter(function(m){return !seen[m.id];}));
        merged.sort(function(a,b){return new Date(b.date)-new Date(a.date);});
        return merged;
      });
      setSearchNextLink(Object.keys(next).length?next:null);
      setSearchLoading(false);
    }).catch(function(){if(seq===searchSeq.current)setSearchLoading(false);});
  }

  function markAsRead(mail,readVal){
    if(!mail||mail.id.indexOf("m_")===0)return;
    setAllMails(function(prev){return prev.map(function(m){return m.id===mail.id?Object.assign({},m,{isRead:readVal}):m;});});
    mailGetToken().then(function(tok){
      var token=tok||accessToken;
      if(!token)return;
      mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mail.id,{
        method:"PATCH",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({isRead:readVal})
      }).catch(function(e){console.warn("markAsRead PATCH failed",e);});
    }).catch(function(){});
  }
  function toggleImportant(mail){
    if(!mail||mail.id.indexOf("m_")===0)return;
    var newVal=!mail.isImportant;
    setAllMails(function(prev){return prev.map(function(m){return m.id===mail.id?Object.assign({},m,{isImportant:newVal}):m;});});
    if(selThread&&selThread.head&&selThread.head.id===mail.id){
      setSelThread(function(prev){if(!prev)return prev;var newHead=Object.assign({},prev.head,{isImportant:newVal});return Object.assign({},prev,{head:newHead,mails:prev.mails.map(function(m){return m.id===mail.id?Object.assign({},m,{isImportant:newVal}):m;})});});
    }
    mailGetToken().then(function(tok){
      var token=tok||accessToken;
      if(!token)return;
      mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mail.id,{
        method:"PATCH",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
        body:JSON.stringify({importance:newVal?"high":"normal"})
      }).catch(function(e){console.warn("toggleImportant PATCH failed",e);});
    }).catch(function(){});
  }

  // Flaga = kategoria Outlooka. Kolor bierze si\u0119 z master category \u2014 tworzymy j\u0105
  // raz (jednorazowo na sesj\u0119), \u017ceby oznaczenie mia\u0142o w\u0142a\u015bciwy kolor tak\u017ce w Outlooku.
  function ensureMasterCategory(flag,token){
    if(!flag||!flag.category||!token)return Promise.resolve();
    if(!window._porterMailCats)window._porterMailCats={};
    if(window._porterMailCats[flag.category])return Promise.resolve();
    window._porterMailCats[flag.category]=true;
    return mailFetch("https://graph.microsoft.com/v1.0/me/outlook/masterCategories",{
      method:"POST",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
      body:JSON.stringify({displayName:flag.category,color:flag.preset||"preset8"})
    }).catch(function(){});   // 409 = kategoria ju\u017c istnieje \u2014 ignorujemy
  }
  function toggleFlag(mail,flag){
    if(!mail||!flag||mail.id.indexOf("m_")===0)return;
    var cur=(mail.categories||[]).slice();
    var idx=cur.indexOf(flag.category);
    if(idx>=0)cur.splice(idx,1); else cur.push(flag.category);
    var upd=function(m){return m.id===mail.id?Object.assign({},m,{categories:cur}):m;};
    setAllMails(function(prev){return prev.map(upd);});
    setSearchResults(function(prev){return prev?prev.map(upd):prev;});
    if(selThread&&selThread.mails&&selThread.mails.some(function(m){return m.id===mail.id;})){
      setSelThread(function(prev){
        if(!prev)return prev;
        return Object.assign({},prev,{head:upd(prev.head),mails:prev.mails.map(upd)});
      });
    }
    mailGetToken().then(function(tok){
      var token=tok||accessToken;
      if(!token)return;
      return Promise.resolve(ensureMasterCategory(flag,token)).then(function(){
        return mailFetch("https://graph.microsoft.com/v1.0/me/messages/"+mail.id,{
          method:"PATCH",headers:{"Authorization":"Bearer "+token,"Content-Type":"application/json"},
          body:JSON.stringify({categories:cur})
        });
      });
    }).catch(function(e){console.warn("toggleFlag PATCH failed",e);});
  }

  if(!logged){
    // Wybór skrzynki: oba przyciski przekierowują do logowania dostawcy (strona się przeładuje),
    // a po powrocie efekt sesji wyżej dociąga token i konto.
    var providerBtnStyle={display:"flex",alignItems:"center",gap:12,padding:"12px 24px",borderRadius:10,border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:logging?"wait":"pointer",fontSize:14,fontWeight:600,color:"var(--t1)",boxShadow:"0 2px 8px rgba(0,0,0,0.06)",width:"100%",maxWidth:300,justifyContent:"center",opacity:logging?0.6:1};
    var startLogin=function(provider){
      setLogging(true);
      mailLogin(provider).catch(function(e){
        setLogging(false);
        console.error("Mail login error",e);
        if(e&&e.errorCode!=="user_cancelled"){alert("B\u0142\u0105d logowania: "+(e.message||e.errorCode||"nieznany b\u0142\u0105d"));}
      });
    };
    var cf=customForm||{email:"",username:"",password:"",imap_host:"",imap_port:"993",smtp_host:"",smtp_port:"465"};
    var setCf=function(patch){setCustomForm(Object.assign({},cf,patch));};
    var onEmail=function(v){
      var g=guessMailServers(v);
      // Podpowiedź nadpisuje tylko pola, których użytkownik jeszcze nie edytował ręcznie.
      var patch={email:v};
      if(g){
        if(!cf.imapEdited)patch.imap_host=g.imap_host;
        if(!cf.smtpEdited)patch.smtp_host=g.smtp_host;
      }
      setCf(patch);
    };
    var fieldStyle=Object.assign({},INP,{marginBottom:8});
    var field=function(label,key,opts){
      opts=opts||{};
      return ce("div",{style:{flex:opts.flex||1,minWidth:0,textAlign:"left"}},
        ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:4})},label),
        ce("input",{type:opts.type||"text",value:cf[key],placeholder:opts.placeholder||"",autoComplete:opts.auto||"off",
          onChange:function(e){
            var patch={};patch[key]=e.target.value;
            if(key==="imap_host")patch.imapEdited=true;
            if(key==="smtp_host")patch.smtpEdited=true;
            setCf(patch);
          },style:fieldStyle}));
    };
    var canConnect=cf&&cf.email&&cf.password&&cf.imap_host&&cf.smtp_host&&!logging;
    var submitCustom=function(){
      setLogging(true);setCustomError("");
      var imapPort=parseInt(cf.imap_port,10)||993,smtpPort=parseInt(cf.smtp_port,10)||465;
      mailConnectCustom({
        email:cf.email.trim(),username:(cf.username||cf.email).trim(),password:cf.password,
        imap_host:cf.imap_host.trim(),imap_port:imapPort,imap_secure:imapPort!==143,
        smtp_host:cf.smtp_host.trim(),smtp_port:smtpPort,smtp_secure:smtpPort===465
      }).then(function(acc){
        return mailGetToken().then(function(token){
          setMsAccount(acc);setAccessToken(token);setLogged(true);setLogging(false);setCustomForm(null);
        });
      }).catch(function(e){
        setLogging(false);
        setCustomError(e&&e.message||"Nie uda\u0142o si\u0119 po\u0142\u0105czy\u0107 ze skrzynk\u0105");
      });
    };
    var customMailForm=ce("div",{style:{width:"100%",maxWidth:340,padding:14,border:"1px solid var(--bd2)",borderRadius:12,background:"var(--bg2)",display:"flex",flexDirection:"column",gap:0}},
      field("Adres e-mail","email",{type:"email",placeholder:"ty@twojadomena.pl",auto:"email"}),
      field("Has\u0142o (lub has\u0142o aplikacji)","password",{type:"password",auto:"new-password"}),
      field("Login (je\u015bli inny ni\u017c e-mail)","username",{placeholder:cf.email||"zwykle adres e-mail"}),
      ce("div",{style:{display:"flex",gap:8}},field("Serwer IMAP","imap_host",{flex:3,placeholder:"imap.twojadomena.pl"}),field("Port","imap_port",{flex:1})),
      ce("div",{style:{display:"flex",gap:8}},field("Serwer SMTP","smtp_host",{flex:3,placeholder:"smtp.twojadomena.pl"}),field("Port","smtp_port",{flex:1})),
      ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.6,textAlign:"left",marginBottom:8}},"Porty: IMAP 993 (SSL) lub 143 (STARTTLS), SMTP 465 (SSL) lub 587 (STARTTLS). Przy w\u0142\u0105czonej weryfikacji dwuetapowej u\u017cyj has\u0142a aplikacji."),
      customError?ce("div",{style:{padding:"8px 10px",background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:8,fontSize:12,color:"var(--red)",lineHeight:1.5,textAlign:"left",marginBottom:8}},customError):null,
      ce("button",{disabled:!canConnect,onClick:submitCustom,style:Object.assign({},BPRIM,{opacity:canConnect?1:0.6,cursor:canConnect?"pointer":"default"})},logging?"\u0141\u0105czenie...":"Po\u0142\u0105cz skrzynk\u0119")
    );
    return ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"40px 20px",minHeight:300,gap:16,textAlign:"center"}},
      ce("div",{style:{width:64,height:64,borderRadius:16,background:"#0078d4",display:"flex",alignItems:"center",justifyContent:"center",fontSize:28,marginBottom:4}},"\u2709\uFE0F"),
      ce("div",{style:{fontSize:17,fontWeight:700,color:"var(--t1)"}},"Modu\u0142 Mail"),
      ce("div",{style:{fontSize:13,color:"var(--t2)",maxWidth:320,lineHeight:1.7}},"Pod\u0142\u0105cz swoj\u0105 skrzynk\u0119 Gmail, Outlook albo dowoln\u0105 inn\u0105 poczt\u0119 (IMAP/SMTP), by czyta\u0107 i wysy\u0142a\u0107 maile z aplikacji oraz zapisywa\u0107 terminy w kalendarzu."),
      ce("button",{disabled:logging,onClick:function(){startLogin("google");},style:providerBtnStyle},
        logging?ce("span",{style:{fontSize:16}},"\u23F3")
          :ce("svg",{width:20,height:20,viewBox:"0 0 48 48"},
            ce("path",{fill:"#EA4335",d:"M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"}),
            ce("path",{fill:"#4285F4",d:"M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z"}),
            ce("path",{fill:"#FBBC05",d:"M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z"}),
            ce("path",{fill:"#34A853",d:"M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"})
          ),
        logging?"Logowanie...":"Po\u0142\u0105cz Gmail"
      ),
      ce("button",{disabled:logging,onClick:function(){startLogin("microsoft");},style:providerBtnStyle},
        logging
          ?ce("span",{style:{fontSize:16}},"\u23F3")
          :ce("svg",{width:20,height:20,viewBox:"0 0 21 21"},
            ce("rect",{x:1,y:1,width:9,height:9,fill:"#f25022"}),
            ce("rect",{x:11,y:1,width:9,height:9,fill:"#7fba00"}),
            ce("rect",{x:1,y:11,width:9,height:9,fill:"#00a4ef"}),
            ce("rect",{x:11,y:11,width:9,height:9,fill:"#ffb900"})
          ),
        logging?"Logowanie...":"Po\u0142\u0105cz Outlook (Microsoft)"
      ),
      ce("button",{disabled:logging,onClick:function(){setCustomError("");setCustomForm(customForm?null:{email:"",username:"",password:"",imap_host:"",imap_port:"993",smtp_host:"",smtp_port:"465"});},style:providerBtnStyle},
        ce("span",{style:{fontSize:18}},"\uD83D\uDCEC"),
        "Inna poczta (IMAP/SMTP)"
      ),
      customForm?customMailForm:null,
      loginIssue?ce("div",{style:{maxWidth:320,padding:"10px 12px",background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:9,fontSize:12,color:"var(--red)",lineHeight:1.6,textAlign:"left"}},
        loginIssue==="gmail_scope"?"Google nie nada\u0142 dost\u0119pu do Gmaila. Po\u0142\u0105cz ponownie i na ekranie zgody zaznacz wszystkie uprawnienia (odczyt i wysy\u0142anie poczty)."
        :loginIssue.indexOf("error:")===0?"B\u0142\u0105d po\u0142\u0105czenia: "+loginIssue.slice(6)
        :"Po\u0142\u0105czenie nie zosta\u0142o zapisane. Spr\u00f3buj ponownie."
      ):null,
      ce("div",{style:{fontSize:11,color:"var(--t3)",maxWidth:320,lineHeight:1.6}},"Gmail i Outlook: przejdziesz na stron\u0119 logowania dostawcy, a aplikacja nie pozna Twojego has\u0142a. Inna poczta: has\u0142o jest przechowywane na serwerze w formie zaszyfrowanej i mo\u017cesz je w ka\u017cdej chwili usun\u0105\u0107 przyciskiem Wyloguj.")
    );
  }

  var accountEmail=msAccount?(msAccount.username||SELLER.email||""):(SELLER.email||"");

  var composerPanel=ce("div",{style:{flex:1,display:"flex",flexDirection:"column",overflowY:"auto",gap:0}},
    ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12,gap:10}},
      ce("div",{style:LSML},"Nowa wiadomo\u015b\u0107"),
      ce("button",{onClick:handleSend,disabled:!canSend||sending,title:sendHint||undefined,
        style:Object.assign({},BPRIM,{padding:"8px 18px",fontSize:13,flexShrink:0,
          background:justSent?"#059669":sending?"var(--bd2)":"var(--t1)",
          transition:"background .3s",
          opacity:(!canSend||sending)?0.6:1,
          cursor:(!canSend||sending)?"default":"pointer"})},
        sending?"\u2026 Wysy\u0142anie":justSent?"\u2713 Wys\u0142ano!":"\uD83D\uDCEC Wy\u015blij"
      )
    ),
    sendError?ce("div",{style:{marginBottom:10,padding:"10px 12px",background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:9,fontSize:12,color:"var(--red)",display:"flex",alignItems:"center",gap:8}},ce("span",{style:{fontSize:16}},"\u26a0\ufe0f"),ce("span",{style:{flex:1}},sendError),ce("button",{onClick:function(){setSendError(null);},style:{border:"none",background:"none",cursor:"pointer",color:"var(--red)",fontSize:16}},"\u00d7")):null,
    ce("div",{style:{marginBottom:10,position:"relative"}},
      ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Szablon"),
      ce("div",{onClick:function(){setShowTplPicker(function(v){return !v;});},
        style:Object.assign({},INP,{display:"flex",alignItems:"center",justifyContent:"space-between",
          cursor:"pointer",borderColor:showTplPicker?"var(--wbd)":"var(--bd2)"})},
        ce("span",{style:{display:"flex",alignItems:"center",gap:8,color:selTpl?"var(--t1)":"var(--t3)"}},
          ce("span",null,selTpl?selTpl.icon:"\u2014"),
          ce("span",null,selTpl?selTpl.label:"Bez szablonu")
        ),
        ce("span",{style:{color:"var(--t3)",fontSize:11}},"\u25BE")
      ),
      // Przezroczyste tło: kliknięcie poza listą ją zamyka
      showTplPicker?ce("div",{onClick:function(){setShowTplPicker(false);},
        style:{position:"fixed",top:0,left:0,right:0,bottom:0,zIndex:399}}):null,
      showTplPicker?ce("div",{style:{
        position:"absolute",left:0,right:0,top:"100%",marginTop:4,zIndex:400,
        background:"var(--menu-bg)",border:"1px solid var(--bd2)",borderRadius:10,
        boxShadow:"0 10px 30px rgba(0,0,0,0.22)",maxHeight:280,overflowY:"auto"
      }},
        activeTemplates.map(function(tpl){
          var active=selTemplate===tpl.id;
          var isDef=DEFAULT_TEMPLATE_ID===tpl.id||DEFAULT_TEMPLATE_LABEL_RE.test(tpl.label||"");
          return ce("div",{key:tpl.id,onClick:function(){pickTemplate(tpl);},
            style:{padding:"10px 14px",cursor:"pointer",fontSize:13,display:"flex",
              alignItems:"center",gap:8,borderBottom:"1px solid var(--bd3)",
              background:active?"var(--wb)":"transparent",
              color:active?"var(--wt)":"var(--t1)",fontWeight:active?700:500}},
            ce("span",null,tpl.icon),
            ce("span",{style:{flex:1}},tpl.label),
            isDef?ce("span",{style:{fontSize:10,color:active?"var(--wt)":"var(--t3)"}},"domy\u015blny"):null
          );
        }),
        ce("div",{onClick:function(){pickTemplate(null);},
          style:{padding:"10px 14px",cursor:"pointer",fontSize:12,color:"var(--t3)"}},
          "\u2014 Bez szablonu (pusta wiadomo\u015b\u0107)")
      ):null
    ),
    ce("div",{style:{marginBottom:10,position:"relative"}},
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}},
        ce("label",{style:LSML},"Do:"),
        ce("button",{onClick:function(){setShowCcBcc(function(v){return !v;});},
          style:{border:"none",background:"none",cursor:"pointer",fontSize:11,fontWeight:600,color:"var(--violet)",padding:"2px 4px"}},
          showCcBcc?"\u2212 Ukryj CC/UDW":"+ CC / UDW")
      ),
      ce(RecipientInput,{value:toEmail,onChange:setToEmail,suggest:function(q,cb){suggestRecipients(q,cb,true);},
        onPick:function(c){
          // Klient z wyceną → powiąż (PDF z wyceny + placeholdery szablonu)
          if(c.clientId)setSelClientId(String(c.clientId));
        },placeholder:"adres@email.com (kilka adres\u00f3w po przecinku)",style:INP}),
      selClient?ce("div",{style:{marginTop:6,display:"inline-flex",alignItems:"center",gap:6,padding:"3px 6px 3px 10px",borderRadius:20,fontSize:11,background:"var(--grl)",border:"1px solid var(--gr)",color:"var(--grd)",fontWeight:600}},
        "\uD83D\uDCC4 Powi\u0105zano z wycen\u0105: "+selClient.name+(selClient.quote_no?" ("+selClient.quote_no+")":""),
        ce("button",{onClick:function(){setSelClientId(null);},title:"Od\u0142\u0105cz wycen\u0119",
          style:{border:"none",background:"none",cursor:"pointer",color:"var(--grd)",fontSize:13,lineHeight:1,padding:"0 2px"}},"\u00d7")
      ):null
    ),
    (showCcBcc||ccEmail)?ce("div",{style:{marginBottom:10}},
      ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"CC (do wiadomo\u015bci):"),
      ce(RecipientInput,{value:ccEmail,onChange:setCcEmail,suggest:function(q,cb){suggestRecipients(q,cb,false);},placeholder:"adresy oddzielone przecinkiem",style:INP})
    ):null,
    (showCcBcc||bccEmail)?ce("div",{style:{marginBottom:10}},
      ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"UDW (ukryte):"),
      ce(RecipientInput,{value:bccEmail,onChange:setBccEmail,suggest:function(q,cb){suggestRecipients(q,cb,false);},placeholder:"adresy oddzielone przecinkiem",style:INP})
    ):null,
    ce("div",{style:{marginBottom:10}},
      ce("label",{style:Object.assign({},LSML,{display:"block",marginBottom:6})},"Temat"),
      ce("input",{type:"text",value:subject,onChange:function(e){setComposeDirty(true);setSubject(e.target.value);},placeholder:"Temat wiadomo\u015bci",style:INP})
    ),
    ce(AttachmentsSection,{attachments:attachments,setAttachments:setAttachments,selClient:selClient,selTemplate:selTemplate,templates:activeTemplates,clients:clients,onPickClient:function(id){setSelClientId(String(id));}}),
    ce("div",{style:{flex:1,display:"flex",flexDirection:"column",marginBottom:10}},
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}},
        ce("label",{style:LSML},"Tre\u015b\u0107")
      ),
      ce(RichTextEditor,{value:body,onChange:function(html){setComposeDirty(true);setBody(html);},minHeight:200,bg:"var(--bg)",placeholder:"Wpisz tre\u015b\u0107 wiadomo\u015bci\u2026"}),
      // Podpis — zawsze widoczny, bezpo\u015brednio pod tre\u015bci\u0105 aktualnie pisanej wiadomo\u015bci
      // (nie na ko\u0144cu cytowanego w\u0105tku, kt\u00f3ry renderuje si\u0119 osobno ni\u017cej). Doklejany
      // automatycznie przy wysy\u0142ce — patrz buildMailHtml.
      (userSettings&&(userSettings.signature_html||userSettings.signature_image_url))
        ?ce("div",{style:{marginTop:8,padding:"10px 12px",border:"1px dashed var(--bd2)",borderRadius:8,background:"var(--bg)"}},
          ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:6,fontStyle:"italic"}},
            "\u2139\uFE0F Podpis (doklejany automatycznie) \u2014 zmie\u0144 go w ",
            ce("a",{href:"#",onClick:function(e){e.preventDefault();mailNavigate("settings");},
              style:{color:"var(--t2)",textDecoration:"underline"}},"Ustawieniach"),"."
          ),
          userSettings.signature_html?ce("div",{style:{fontSize:13,color:"var(--t1)",lineHeight:1.6,fontFamily:"Montserrat, Arial, sans-serif"},
            dangerouslySetInnerHTML:{__html:userSettings.signature_html}}):null,
          userSettings.signature_image_url?ce("img",{src:userSettings.signature_image_url,alt:"",
            style:{maxWidth:200,maxHeight:90,display:"block",marginTop:userSettings.signature_html?8:0}}):null
        )
        :ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:6,fontStyle:"italic"}},
          "\u2139\uFE0F Brak podpisu. Skonfiguruj go w ",
          ce("a",{href:"#",onClick:function(e){e.preventDefault();mailNavigate("settings");},
            style:{color:"var(--t2)",textDecoration:"underline"}},"Ustawieniach"),"."
        ),
      // Cytowany w\u0105tek (Odpowiedz / Przeka\u017c) — pod podpisem, edytowalny osobno,
      // \u017ceby podpis zawsze zosta\u0142 mi\u0119dzy w\u0142asn\u0105 tre\u015bci\u0105 a cytatem, nie po nim.
      quotedHtml
        ?ce("div",{style:{marginTop:14}},
          ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:4,fontStyle:"italic"}},"Poprzednia wiadomo\u015b\u0107"),
          ce(RichTextEditor,{value:quotedHtml,onChange:setQuotedHtml,minHeight:120,bg:"var(--bg)"})
        )
        :null
    ),
    ce("div",{style:{display:"flex",gap:8,paddingTop:4,borderTop:"1px solid var(--bd2)"}},
      ce("button",{onClick:handleSaveDraft,disabled:!toEmail&&!subject&&bodyEmpty,style:Object.assign({},BGHOST,{opacity:(!toEmail&&!subject&&bodyEmpty)?0.4:1})},"\uD83D\uDCDD Zapisz roboczy"),
      ce("button",{onClick:handleSend,disabled:!canSend||sending,title:sendHint||undefined,
        style:Object.assign({},BPRIM,{flex:1,
          background:justSent?"#059669":sending?"var(--bd2)":"var(--t1)",
          transition:"background .3s",
          opacity:(!canSend||sending)?0.6:1,
          cursor:(!canSend||sending)?"default":"pointer"})},
        sending?"\u2026 Wysy\u0142anie":justSent?"\u2713 Wys\u0142ano!":"\uD83D\uDCEC Wy\u015blij przez Outlook"
      )
    )
  );

  var rightContent;
  if(activeFolder==="compose"){
    rightContent=composerPanel;
  } else if(activeFolder==="drafts"){
    rightContent=ce("div",{style:{height:"100%",overflowY:"auto"}},
      ce(DraftsView,{drafts:drafts,onOpen:openDraft,onDelete:function(id){setDrafts(function(prev){
  var next=prev.filter(function(x){return x.id!==id;});
  try{localStorage.setItem("pd_mail_drafts",JSON.stringify(next));}catch(e){}
  return next;
});}})
    );
  } else if(activeFolder==="templates"){
    rightContent=ce(TemplatesView,{
      templates:allTemplates,
      onUseTemplate:function(tpl){
        setSelTemplate(tpl.id);
        mailNavigate("compose");
      },
      onTemplatesChange:function(mapped){
        setDbTemplates(mapped);
      }
    });
  } else if(activeFolder==="settings"){
    rightContent=ce(SettingsView,{
      userEmail:userEmail,
      userSettings:userSettings,
      onSaved:function(row){setUserSettings(row);},
      flags:mailFlags,
      onSaveFlags:saveMailFlags
    });
  } else {
    var folderMails=allMails.filter(function(m){return m.folder===activeFolder;});
    // "Odpisano": po odebranej wiadomości poszła wysłana (a) w tej samej konwersacji albo
    // (b) z tym samym tematem do jej nadawcy. (b) jest potrzebne, bo odpowiedź wysłana z tej
    // aplikacji to nowa wiadomość bez nagłówków In-Reply-To — Outlook/Gmail/IMAP nie wiążą jej
    // z oryginałem, więc samo conversationId jej nie widzi.
    var sentByConv={},sentBySubj={};
    allMails.forEach(function(m){
      if(m.folder!=="sent")return;
      var d=new Date(m.date).getTime();
      if(m.conversationId&&!(sentByConv[m.conversationId]>=d))sentByConv[m.conversationId]=d;
      var subj=normSubject(m.subject);
      if(!subj)return;
      sentRecipientEmails(m).forEach(function(addr){
        var k=subj+"|"+addr;
        if(!(sentBySubj[k]>=d))sentBySubj[k]=d;
      });
    });
    var isReplied=function(m){
      if(!m||m.folder!=="inbox")return false;
      var d=new Date(m.date).getTime();
      if(m.conversationId&&sentByConv[m.conversationId]>d)return true;
      var subj=normSubject(m.subject);
      return !!subj&&!!m.from&&sentBySubj[subj+"|"+String(m.from).toLowerCase()]>d;
    };
    var loaderActive=loadingMails&&(activeFolder==="sent"||activeFolder==="inbox"||activeFolder==="trash"||activeFolder==="spam");
    var mobileShowingThread=isMobile&&!!selThread;
    rightContent=ce("div",{style:{display:"flex",height:"100%",minHeight:0}},
      ce("div",{style:isMobile?{
          width:"100%",flexShrink:0,display:mobileShowingThread?"none":"flex",flexDirection:"column"
        }:{width:280,flexShrink:0,borderRight:"1px solid var(--bd2)",paddingRight:12,display:"flex",flexDirection:"column"}},
        loaderActive
          ?ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"center",flex:1,gap:8,color:"var(--t3)",fontSize:13}},"\u23F3 Wczytywanie\u2026")
          :ce(MailList,{key:activeFolder,mails:folderMails,folder:activeFolder,onSelect:function(t){
              mailNavigate(activeFolder,t);
              if(t&&t.mails){t.mails.forEach(function(mm){if(mm.isRead===false)markAsRead(mm,true);});}
            },onToggleImportant:function(m){toggleImportant(m);},selectedId:selThread&&selThread.head?selThread.head.id:null,
            onLoadMore:loadMore,hasMore:!!nextLinks[activeFolder],loadingMore:loadingMore,
            onSearch:runSearch,searchResults:searchResults,searchLoading:searchLoading,
            onLoadMoreSearch:loadMoreSearch,searchHasMore:!!searchNextLink,
            flags:mailFlags,onToggleFlag:toggleFlag,isReplied:isReplied,
            onDragThread:isMobile?null:onDragThread,
            suggestContacts:function(q,cb){suggestRecipients(q,cb,true);}})
      ),
      ce("div",{style:isMobile?{width:"100%",display:mobileShowingThread?"flex":"none",flexDirection:"column",minWidth:0,overflow:"hidden"}:{flex:1,minWidth:0,overflow:"hidden"}},
        isMobile?ce("button",{onClick:function(){setSelThread(null);},style:{flexShrink:0,alignSelf:"flex-start",margin:"0 0 8px",padding:"6px 12px",borderRadius:8,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t2)",fontSize:12,cursor:"pointer"}},"\u2039 Wr\u00f3\u0107 do listy"):null,
        ce(MailPreview,{thread:selThread,accessToken:accessToken,contacts:contacts,onContactAdded:function(row){setContacts(function(prev){return (prev||[]).concat([row]);});},onContactUpdated:function(row){setContacts(function(prev){return (prev||[]).map(function(c){return c.id===row.id?row:c;});});},onTokenRefresh:function(tok){setAccessToken(tok);},onCalendar:function(){if(selThread&&selThread.head)setCalMail(selThread.head);},
          flags:mailFlags,onToggleFlag:toggleFlag,
          onReply:function(head,bodyCache){
            setReplyConv(head.conversationId||null);
            // Mail z Wysłanych: "odpowiedź" to kolejna wiadomość do tych samych adresatów
            var sentHead=head.folder==="sent";
            var replyTgt=sentHead?null:replyTarget(head,bodyCache,msAccount&&(msAccount.email||msAccount.username));
            setToEmail(sentHead?((head.toAll||[]).map(function(r){return r.email;}).join(", ")||head.to||""):(replyTgt?replyTgt.email:(head.from||"")));
            setCcEmail("");
            var subj=head.subject||"";
            setSubject(subj.startsWith("Re:")?subj:"Re: "+subj);
            var cachedBody=bodyCache&&bodyCache[head.id];
            var quoteHtml=cachedBody&&cachedBody.isHtml
              ?cachedBody.content
              :cachedBody&&cachedBody.content
                ?"<pre style=\"font-family:inherit;white-space:pre-wrap;margin:0\">"+String(cachedBody.content).replace(/</g,"&lt;")+"</pre>"
                :"<em style=\"color:#999\">"+(head.preview||"")+"</em>";
            var quoted="<br><br><blockquote style=\"border-left:3px solid #ccc;padding-left:14px;color:#555;margin:8px 0;font-size:13px\">"
              +"<div style=\"font-size:11px;color:#999;margin-bottom:8px;font-style:italic\">W dniu "
              +new Date(head.date||"").toLocaleDateString("pl-PL")+" "+(head.fromName||head.from||(msAccount&&(msAccount.username||msAccount.email))||"Ja")+" napisa\u0142(a):</div>"
              +quoteHtml+"</blockquote>";
            setBody("");
            setQuotedHtml(quoted);
            setAttachments([]);
            setComposeDirty(true);
            mailNavigate("compose");
          },
          onReplyAll:function(head,bodyCache,toRecipients,ccRecipients){
            setReplyConv(head.conversationId||null);
            var own=msAccount&&(msAccount.username||msAccount.email)||"";
            var dedupe=function(list,exclude){
              var seen={};
              return (list||[]).filter(function(r){
                if(!r.email)return false;
                var k=r.email.toLowerCase();
                if(k===own.toLowerCase())return false;
                if(seen[k])return false;
                if(exclude&&exclude[k])return false;
                seen[k]=true;
                return true;
              });
            };
            var toRecs=dedupe(toRecipients);
            var toKeys={};toRecs.forEach(function(r){toKeys[r.email.toLowerCase()]=true;});
            var ccRecs=dedupe(ccRecipients,toKeys);
            setToEmail(toRecs.length?toRecs.map(function(r){return r.email;}).join(", "):(head.from||""));
            setCcEmail(ccRecs.length?ccRecs.map(function(r){return r.email;}).join(", "):"");
            setShowCcBcc(ccRecs.length>0);
            var subj=head.subject||"";
            setSubject(subj.startsWith("Re:")?subj:"Re: "+subj);
            var cachedBody=bodyCache&&bodyCache[head.id];
            var quoteHtml=cachedBody&&cachedBody.isHtml?cachedBody.content:cachedBody&&cachedBody.content?"<pre style=\"font-family:inherit;white-space:pre-wrap;margin:0\">"+String(cachedBody.content).replace(/</g,"&lt;")+"</pre>":"<em style=\"color:#999\">"+(head.preview||"")+"</em>";
            var quoted="<br><br><blockquote style=\"border-left:3px solid #ccc;padding-left:14px;color:#555;margin:8px 0;font-size:13px\">"
              +"<div style=\"font-size:11px;color:#999;margin-bottom:8px;font-style:italic\">W dniu "+new Date(head.date||"").toLocaleDateString("pl-PL")+" "+(head.fromName||head.from||(msAccount&&(msAccount.username||msAccount.email))||"Ja")+" napisa\u0142(a):</div>"
              +quoteHtml+"</blockquote>";
            setBody("");
            setQuotedHtml(quoted);
            setAttachments([]);
            setComposeDirty(true);
            mailNavigate("compose");
          },
          onForward:function(head,bodyCache){
            setToEmail("");
            var subj=head.subject||"";
            setSubject(subj.startsWith("Fwd:")?subj:"Fwd: "+subj);
            var cachedBody=bodyCache&&bodyCache[head.id];
            var quoteHtml=cachedBody&&cachedBody.isHtml?cachedBody.content:cachedBody&&cachedBody.content?"<pre style=\"font-family:inherit;white-space:pre-wrap;margin:0\">"+String(cachedBody.content).replace(/</g,"&lt;")+"</pre>":"<em style=\"color:#999\">"+(head.preview||"")+"</em>";
            var fwdBlock="<br><br><hr style=\"border:none;border-top:1px solid #ddd;margin:8px 0\"><div style=\"font-size:11px;color:#999;margin-bottom:8px;font-style:italic\">"
              +"Od: "+(head.fromName||head.from)+" &lt;"+(head.from||"")+"&gt;<br>"
              +"Data: "+new Date(head.date||"").toLocaleString("pl-PL")+"<br>"
              +"Temat: "+subj+"</div>"
              +quoteHtml;
            setBody("");
            setQuotedHtml(fwdBlock);
            setAttachments([]);
            setComposeDirty(true);
            mailNavigate("compose");
            // Oryginał ma załączniki — zapytaj, czy dołączyć je do przekazywanej wiadomości
            if(head.hasAttachments&&window.confirm("Ta wiadomość ma załączniki. Czy dołączyć je do przekazywanej wiadomości?")){
              forwardOriginalAttachments(head.id,cachedBody&&cachedBody.isHtml?cachedBody.content:"");
            }
          },
          onMarkRead:function(mail,val){markAsRead(mail,val);},
          onToggleImportant:function(mail){toggleImportant(mail);},
          customFolders:userFolders,onMove:moveMail,onTrash:function(m){trashMails(selThread&&selThread.mails&&selThread.mails.indexOf(m)>=0?selThread.mails:[m]);},onSpam:function(m){spamMail(m);},onRestore:function(m){restoreMail(m);},activeFolder:(selThread&&selThread.head&&selThread.head.folder)||activeFolder})
      )
    );
  }

  return ce("div",{style:{display:"flex",flexDirection:"column",height:"100%",background:isMobile?"transparent":"var(--bg2)",borderRadius:isMobile?0:16,padding:isMobile?0:16,border:isMobile?"none":"1px solid var(--bd2)",boxSizing:"border-box"}},
    ce("div",{style:{display:(isMobile&&selThread)?"none":"flex",alignItems:"center",justifyContent:"space-between",padding:isMobile?"4px 8px":"7px 14px",gap:6,background:"var(--bg2)",borderRadius:10,marginBottom:isMobile?6:12,border:"1px solid var(--bd2)",flexShrink:0,boxShadow:"0 1px 4px rgba(0,0,0,0.04)"}},
      ce("div",{style:{display:"flex",alignItems:"center",gap:8}},
        isMobile?ce("button",{onClick:function(){setMobileFoldersOpen(true);},style:{border:"1px solid var(--bd2)",background:"var(--bg)",borderRadius:8,width:30,height:30,fontSize:15,cursor:"pointer",flexShrink:0}},"\u2630"):null,
        ce("div",{style:{width:8,height:8,borderRadius:"50%",background:"#10b981",flexShrink:0,boxShadow:"0 0 0 2px rgba(16,185,129,0.2)"}}),
        ce("span",{style:{fontSize:12,color:"var(--t2)",minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},isMobile?null:"Zalogowano jako\u00a0",ce("strong",{style:{color:"var(--t1)"}},accountEmail))
      ),
      ce("button",{onClick:function(){setRefreshKey(function(k){return k+1;});},disabled:loadingMails,style:{fontSize:11,color:"var(--t3)",border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:loadingMails?"default":"pointer",padding:"4px 10px",borderRadius:6,opacity:loadingMails?0.5:1}},loadingMails?"⏳":(isMobile?"🔄":"🔄 Odśwież")),
      ce("button",{onClick:function(){
        mailLogout().then(function(){setLogged(false);setAccessToken(null);setMsAccount(null);setAllMails([]);setSelThread(null);}).catch(function(e){alert("Nie uda\u0142o si\u0119 wylogowa\u0107 \u2014 spr\u00f3buj ponownie. ("+(e.message||"b\u0142\u0105d po\u0142\u0105czenia")+")");});},style:{fontSize:11,color:"var(--t3)",border:"none",background:"none",cursor:"pointer",padding:"4px 8px",borderRadius:6}},"Wyloguj")
    ),

    calSaved?ce("div",{style:{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",background:"var(--grl)",borderRadius:10,marginBottom:10,flexShrink:0,border:"1px solid var(--gr)",fontSize:13,color:"var(--gr)"}},
      ce("span",{style:{fontSize:18}},"\uD83D\uDCC5"),
      ce("div",null,"Dodano do kalendarza: ",ce("strong",null,calSaved.summary)),
      ce("button",{onClick:function(){setCalSaved(null);},style:{marginLeft:"auto",border:"none",background:"var(--grl)",borderRadius:6,cursor:"pointer",color:"var(--gr)",fontSize:16,width:24,height:24,display:"flex",alignItems:"center",justifyContent:"center"}},"\u00d7")
    ):null,

    ce("div",{style:{display:"flex",flex:1,minHeight:0,position:"relative"}},
      isMobile&&mobileFoldersOpen?ce("div",{onClick:function(){setMobileFoldersOpen(false);},style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",zIndex:499}}):null,
      ce("div",{style:isMobile?{
          position:"fixed",top:0,left:0,bottom:0,width:"78%",maxWidth:280,zIndex:500,
          background:"var(--bg2)",display:mobileFoldersOpen?"flex":"none",flexDirection:"column",
          padding:"14px 10px",overflowY:"auto",boxShadow:"6px 0 24px rgba(0,0,0,0.25)"
        }:{width:186,flexShrink:0,display:"flex",flexDirection:"column",borderRight:"1px solid var(--bd2)",paddingRight:8,marginRight:14,overflowY:"auto"}},
        SYSTEM_FOLDERS.map(function(f){
          var active=activeFolder===f.id;
          var badge=f.id==="drafts"&&drafts.length>0?drafts.length:null;
          var unreadCnt=0;
          if(f.id==="inbox"){var _convs={};allMails.forEach(function(m){if(m.folder!=="inbox"||m.isRead!==false)return;var k=m.conversationId||("solo_"+m.id);_convs[k]=true;});unreadCnt=Object.keys(_convs).length;}
          return ce("button",Object.assign({key:f.id,onClick:function(){mailNavigate(f.id);},
            style:Object.assign({width:"100%",textAlign:"left",padding:"8px 10px",borderRadius:9,border:"none",
              background:active?"var(--wb)":"transparent",color:active?"var(--wt)":"var(--t2)",
              fontSize:13,fontWeight:(active||unreadCnt>0)?700:500,cursor:"pointer",
              display:"flex",alignItems:"center",gap:8,marginBottom:1,
              borderLeft:"3px solid "+(active?"var(--wbd)":"transparent")},folderDropStyle(f.id))},folderDropProps(f.id)),
            ce("span",{style:{fontSize:15,width:20,textAlign:"center",flexShrink:0}},f.icon),
            ce("span",{style:{flex:1}},f.label),
            unreadCnt>0?ce("span",{style:{background:"var(--violet)",color:"var(--bg)",borderRadius:10,fontSize:10,fontWeight:700,padding:"1px 6px",minWidth:16,textAlign:"center"}},unreadCnt):null,
            badge?ce("span",{style:{background:"var(--wbd)",color:"var(--wt)",borderRadius:10,fontSize:10,fontWeight:700,padding:"1px 6px"}},badge):null
          );
        }),
        userFolders.length>0?ce("div",{style:{borderTop:"1px solid var(--bd2)",marginTop:8,paddingTop:8}},
          ce("div",{style:Object.assign({},LSML,{padding:"0 8px",marginBottom:6})},"Moje foldery"),
          userFolders.map(function(f){
            var active=activeFolder===f.id;
            var cnt=allMails.filter(function(m){return m.folder===f.id;}).length;
            return ce("button",Object.assign({key:f.id,onClick:function(){mailNavigate(f.id);},
              style:Object.assign({width:"100%",textAlign:"left",padding:"8px 10px",borderRadius:9,border:"none",
                background:active?"var(--wb)":"transparent",color:active?"var(--wt)":"var(--t2)",
                fontSize:13,fontWeight:active?700:500,cursor:"pointer",
                display:"flex",alignItems:"center",gap:8,marginBottom:1,
                borderLeft:"3px solid "+(active?"var(--wbd)":"transparent")},folderDropStyle(f.id))},folderDropProps(f.id)),
              ce("span",{style:{fontSize:15,width:20,textAlign:"center",flexShrink:0}},f.icon),
              ce("span",{style:{flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},f.label),
              cnt>0?ce("span",{style:{fontSize:10,color:"var(--t3)"}},cnt):null
            );
          })
        ):null,
        ce("button",{onClick:function(){setShowNF(true);},style:{marginTop:userFolders.length>0?4:12,width:"100%",textAlign:"left",padding:"7px 10px",borderRadius:9,border:"1px dashed var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:12,cursor:"pointer",display:"flex",alignItems:"center",gap:6}},"\u002B Nowy folder")
      ),
      ce("div",{style:{flex:1,minWidth:0,height:"100%",display:"flex",flexDirection:"column",overflow:"hidden"}},rightContent)
    ),

    calMail&&!calSaved?ce(ModalCalendar,{mail:calMail,onClose:function(){setCalMail(null);},onSave:function(evt){setCalSaved(evt);setCalMail(null);}}):null,
    showNF?ce(ModalNewFolder,{onClose:function(){setShowNF(false);},onSave:function(f){addUserFolder(f);setShowNF(false);mailNavigate(f.id);}}):null
  );
}

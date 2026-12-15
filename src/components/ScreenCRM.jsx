import React, { useState, useRef, useEffect, Fragment } from 'react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import { sbApi, ksefApi, SB_URL, SB_KEY } from '../lib/supabase.js';
import { LOGO_SRC, SELLER, mg, calc, getPanelsForProd, roundTo10, costOf, getFabricEffective, buildOfferDetailRows, buildOfferPDFHtmlFromRows, listSewnItems, planRailScraps } from '../constants/data.js';
import { htmlToPdfBase64 } from '../lib/pdf.js';
import { gcalLogin, gcalLogout, gcalGetToken, gcalHasValidToken, gcalWaitReady, GCAL_CLIENT_ID, GCAL_SCOPES } from '../lib/gcal.js';
import { montazLinkOrNull, buildMontazPayload } from '../lib/montazShare.js';
import { renderMontazHtml } from '../../api/_montazView.js';
import { mergeDuplicateEvents, deleteDealEventCopies, DEAL_DATE_FIELDS, dealKey, parseDealKey, eventDealKey, syncDealDateToGcal, installerCalendarId, installerNameFor, moveDealTwins, dealStartDate, dealFieldTitle } from '../lib/gcalDealSync.js';
import { mailGetToken, mailGetActiveAccount, mailFetch, mailProviderLabel } from '../lib/mailClient.js';
import { DealCorrespondence } from './DealCorrespondence.jsx';
import { fillTemplate, RichTextEditor } from './MailShared.jsx';
import { loadSystemTemplate, SYSTEM_TEMPLATES, fillVars, dropEmptyParas, loadMailSignature, appendSignature, signatureAttachment } from '../lib/mailTemplates.js';
import { ACQ_DIRECT, ACQUISITION_OPTIONS, dealQuoteBreakdown, referralGross } from '../lib/referrals.js';
import { buildInvoicePDFHtml, buildInvoicePdfFile, InvoiceEditor, calcLineFromGross, splitClientAddr } from './ScreenInvoices.jsx';
import { isSupplierType } from '../lib/contactTypes.js';
const ce = React.createElement;



export const CRM_STAGES =[
  {id:"pomiar",     label:"Pomiar",     color:"#f59e0b", clientStatus:"nowe"},
  {id:"wycena",     label:"Wycena",     color:"#3b82f6", clientStatus:"nowe"},
  {id:"zaliczka",   label:"Zaliczka 50% i OWU", color:"#ec4899", clientStatus:"nowe"},
  {id:"zamowienie", label:"Zamówienie", color:"#8b5cf6", clientStatus:"nowe"},
  {id:"realizacja", label:"Realizacja", color:"#10b981", clientStatus:"nowe"},
  {id:"montaz",     label:"Monta\u017c",     color:"#f97316", clientStatus:"nowe"},
  {id:"posprzedazowa", label:"Obs\u0142uga posprzeda\u017cowa", color:"#14b8a6", clientStatus:"zrealizowane"}
];
// Kroki zamówienia widoczne jako "paseczki" na karcie w kolumnie Zamówienie.
// Po zaznaczeniu wszystkich trzech deal automatycznie przechodzi do Realizacji.
export const ORDER_STEPS=[
  {field:"order_hardware",label:"Osprz\u0119t", icon:"\uD83D\uDD29", doneLabel:"Osprz\u0119t zam\u00f3wiony"},
  {field:"order_fabric",  label:"Tkanina", icon:"\uD83E\uDDF5", doneLabel:"Tkanina zam\u00f3wiona"},
  {field:"order_sewing",  label:"Szycie",  icon:"\u2702\uFE0F", doneLabel:"Szycie zlecone"}
];
// Plik OWU dołączany do maila z fakturą zaliczkową (public/mail-att/)
export const OWU_URL="/mail-att/OWU.pdf";
export const OWU_NAME="OWU.pdf";
// Wstrzymane do czasu finalnej wersji OWU (uzupełnienie e-maila Wykonawcy w § 1). Zmień na true, aby włączyć sekcję.
export const ADVANCE_MAIL_ENABLED=false;
export const STAGE_ZAKONCZONE={id:"zakonczone",label:"Zako\u0144czone",color:"#6b7280",clientStatus:"zrealizowane",archiveDays:30};
export const STAGE_ODRZUCONE ={id:"odrzucone",label:"Odrzucone",color:"#ef4444",clientStatus:"odrzucone",archiveDays:30};

export function clientTotal2(cl){
  if(!cl||!cl.rooms)return 0;
  var comm=parseFloat(cl.commission)||0;
  var sum=0;
  (cl.rooms||[]).forEach(function(r){
    var wins=r.windows||[];
    var groups={};
    wins.forEach(function(w){
      var wVal=(w.products||[]).reduce(function(c,p){
        var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;
        return c+(p.mp!=null?p.mp:(calc(pfc).total||0));
      },0);
      if(w.variantGroup){
        if(!groups[w.variantGroup])groups[w.variantGroup]=[];
        groups[w.variantGroup].push({w:w,val:wVal});
      } else {
        sum+=wVal;
      }
    });
    Object.keys(groups).forEach(function(gid){
      var sorted=groups[gid].slice().sort(function(a,b){return(a.w.variantLabel||"").localeCompare(b.w.variantLabel||"");});
      sum+=sorted[0].val;
    });
  });
  return comm>0?sum*(1+comm/100):sum;
}

// Koszt wizyty pomiarowej odliczany od wyceny. Źródło prawdy to klient w bazie (migracja 0072),
// więc wynik jest taki sam na każdym urządzeniu; localStorage (pd_adj_) tylko jako zapas, gdy kolumn
// jeszcze nie ma. Zwraca kwotę w zł (0 = bez odliczenia), zaokrągloną do 10 zł.
export function dealVisitFee(cl,adj){
  if(cl&&cl.visit_fee_enabled!==undefined){
    var v=+String(cl.visit_fee==null?"":cl.visit_fee).replace(",",".")||0;
    return (cl.visit_fee_enabled&&v>0)?roundTo10(v):0;
  }
  var vi=adj?(+String(adj.vi).replace(",",".")||0):0;
  return (adj&&adj.ve&&vi>0)?roundTo10(vi):0;
}

// Rabat i koszt wizyty z Podsumowania (pd_adj_<id> w localStorage; App.jsx zapisuje je per klient).
export function dealAdj(cl){
  try{return cl?JSON.parse(localStorage.getItem("pd_adj_"+cl.id)||"null"):null;}catch(e){return null;}
}

// JEDNO źródło kwoty deala — używają go karta w Kanbanie, sumy etapów i karta deala (ModalDeal),
// więc wszędzie wychodzi ta sama liczba. Reguła zaokrągleń jest taka jak na ofercie / w PDF
// (App.jsx: Podsumowanie, lib/pdf.js): każdy składnik zaokrąglony do 10 zł osobno, w tej kolejności:
//   montaż = roundTo10(baza × %) lub roundTo10(kwota)
//   brutto = roundTo10(baza + montaż)
//   rabat  = roundTo10(kwota) lub roundTo10(brutto × %)
//   razem  = roundTo10(brutto − rabat − koszt wizyty)
// Wcześniej Kanban zaokrąglał raz (baza + niezaokrąglony montaż), przez co potrafił różnić się o 10 zł.
export function dealPricing(cl,adj){
  var z={base:0,montaz:0,montazRate:0,gross:0,discount:0,visitFee:0,total:0};
  if(!cl)return z;
  if(adj===undefined)adj=dealAdj(cl);
  var base=clientTotal2(cl);
  var fee=parseFloat(cl.install_fee)||0;
  var isAmount=cl.install_fee_mode==="amount";
  var montaz=fee>0?(isAmount?roundTo10(fee):roundTo10(base*fee/100)):0;
  var gross=roundTo10(base+montaz);
  var discIn=adj?(+String(adj.di).replace(",",".")||0):0;
  var discount=(adj&&adj.de&&discIn>0)?(adj.dm==="percent"?roundTo10(gross*discIn/100):roundTo10(discIn)):0;
  var visitFee=dealVisitFee(cl,adj);
  return {
    base:base, montaz:montaz, montazRate:(!isAmount&&fee>0)?fee/100:0,
    gross:gross, discount:discount, visitFee:visitFee,
    total:gross>0?Math.max(0,roundTo10(gross-discount-visitFee)):0
  };
}

// Wartość deala (po rabacie i koszcie wizyty) — to samo, co na karcie w Kanbanie i w karcie deala.
export function dealTotal(cl){
  return dealPricing(cl).total;
}

// Termin z bazy (timestamptz, ISO z strefą) → wartość dla <input type="datetime-local"> w czasie lokalnym.
// Samo ucięcie stringa (slice) pokazywało czas UTC, czyli o 1-2 h inny niż w kalendarzu.
export function dealDateToInput(v){
  if(!v)return "";
  var d=new Date(v);
  if(isNaN(d.getTime()))return String(v).slice(0,16);
  function z(n){return (n<10?"0":"")+n;}
  return d.getFullYear()+"-"+z(d.getMonth()+1)+"-"+z(d.getDate())+"T"+z(d.getHours())+":"+z(d.getMinutes());
}
// Wartość z <input type="datetime-local"> (czas lokalny, bez strefy) → ISO UTC do zapisu w bazie.
export function dealDateFromInput(v){
  if(!v)return null;
  var d=new Date(v);
  return isNaN(d.getTime())?v:d.toISOString();
}

export function fmtDate(iso){
  if(!iso)return null;
  var d=new Date(iso);
  return d.toLocaleDateString("pl-PL",{day:"2-digit",month:"2-digit",year:"numeric"});
}

// Domyślny czas realizacji (w tygodniach) w mailu z potwierdzeniem wpłaty; ostatni wybór zapamiętany w przeglądarce
var REALIZATION_WEEKS_DEFAULT=6;
var REALIZATION_WEEKS_KEY="pd_realization_weeks";
function readRealizationWeeks(){
  try{
    var n=parseInt(localStorage.getItem(REALIZATION_WEEKS_KEY),10);
    if(n>=1&&n<=26)return n;
  }catch(e){}
  return REALIZATION_WEEKS_DEFAULT;
}
function saveRealizationWeeks(n){
  try{localStorage.setItem(REALIZATION_WEEKS_KEY,String(n));}catch(e){}
}

// Deadline zamówienia: 4 tygodnie od dziś, jako lokalna data YYYY-MM-DD
export function deadlineFromNow(){
  var t=new Date();
  t.setDate(t.getDate()+28);
  return t.getFullYear()+"-"+String(t.getMonth()+1).padStart(2,"0")+"-"+String(t.getDate()).padStart(2,"0");
}

// Kolumna z czasem trwania (min) dla każdego pola terminu w dealu
export var DEAL_DURATION_FIELD={visit_date:"visit_duration_min",delivery_date:"delivery_duration_min",delivery_date2:"delivery2_duration_min",followup_date:"followup_duration_min"};

// Montażyści do wyboru w karcie deala i w oknie „Nowe zdarzenie” kalendarza
export var INSTALLER_NAMES=["Darek","Grzesiek","Damian"];

export function gcalLink(title,date,desc){
  if(!date)return null;
  var d=new Date(date);
  var pad=function(n){return String(n).padStart(2,"0");};
  var ymd=d.getFullYear()+""+pad(d.getMonth()+1)+""+pad(d.getDate());
  var start=ymd+"T090000";
  var end=ymd+"T100000";
  return "https://calendar.google.com/calendar/render?action=TEMPLATE&text="+encodeURIComponent(title)+"&dates="+start+"/"+end+"&details="+encodeURIComponent(desc||"");
}

// Komponenty pomocnicze karty deala — MUSZĄ być zdefiniowane poza ModalDeal.
// Zdefiniowane w środku tworzyły nowy typ komponentu przy każdym renderze, przez co
// React montował wszystkie sekcje od nowa: karta przewijała się do góry, a otwarty
// natywny picker daty był niszczony w trakcie wybierania terminu.
// Termin = data + godzina z listy co 30 min (domyślnie 9:00) zamiast natywnego datetime-local,
// w którym godzinę trzeba było przewijać co minutę, a start był na aktualnej godzinie.
// value: "YYYY-MM-DDTHH:mm" lub "". onChange — każda zmiana; onCommit — zapis (blur/Enter daty, wybór godziny).
var DEAL_TIME_DEFAULT="09:00";
var DEAL_TIME_OPTIONS=(function(){
  var o=[];
  for(var h=6;h<=23;h++){
    var hh=(h<10?"0":"")+h;
    o.push(hh+":00");
    o.push(hh+":30");
  }
  return o;
})();
// Lista godzin co 30 min; zachowuje bieżącą wartość spoza siatki (np. 07:10 z istniejącego wydarzenia).
function dealTimeOptions(cur){
  return (cur&&DEAL_TIME_OPTIONS.indexOf(cur)<0?DEAL_TIME_OPTIONS.concat([cur]).sort():DEAL_TIME_OPTIONS)
    .map(function(o){return ce("option",{key:o,value:o},o);});
}
function DealDateTimeInput(rp){
  var v=rp.value||"";
  var date=v.slice(0,10);
  var time=v.length>=16?v.slice(11,16):DEAL_TIME_DEFAULT;
  var opts=DEAL_TIME_OPTIONS.indexOf(time)<0?DEAL_TIME_OPTIONS.concat([time]).sort():DEAL_TIME_OPTIONS;
  var base=Object.assign({},rp.style||{});
  return ce("div",{style:{display:"flex",gap:6,flex:"0 1 240px",minWidth:0}},
    ce("input",{
      type:"date",value:date,
      onChange:function(ev){var d=ev.target.value;rp.onChange(d?d+"T"+time:"");},
      onBlur:function(ev){var d=ev.target.value;rp.onCommit(d?d+"T"+time:"");},
      onKeyDown:function(ev){if(ev.key==="Enter"){var d=ev.target.value;rp.onCommit(d?d+"T"+time:"");ev.target.blur();}},
      title:rp.title,
      style:Object.assign({},base,{flex:"1 1 130px",minWidth:0})
    }),
    ce("select",{
      value:time,disabled:!date,
      onChange:function(ev){var nv=date+"T"+ev.target.value;rp.onChange(nv);rp.onCommit(nv);},
      title:"Godzina (co 30 min)",
      style:Object.assign({},base,{flex:"0 0 82px",minWidth:0})
    },opts.map(function(o){return ce("option",{key:o,value:o},o);})),
    date?ce("button",{
      type:"button",
      onClick:function(){rp.onChange("");rp.onCommit("");},
      title:"Usuń termin",
      style:{flex:"0 0 auto",padding:"0 10px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:14,color:"var(--t3)"}
    },"✕"):null
  );
}

function CheckRow(rp){
  return ce("div",{
    style:{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",borderRadius:9,
      background:rp.checked?"rgba(124,58,237,0.08)":"transparent",
      border:"1px solid "+(rp.checked?"var(--t1)":"var(--bd2)"),
      transition:"all .15s",userSelect:"none"}
  },
    ce("div",{
      onClick:function(){rp.onChange(!rp.checked);},
      style:{display:"flex",alignItems:"center",gap:10,cursor:"pointer",flex:1,minWidth:0}
    },
      ce("div",{style:{
        width:20,height:20,borderRadius:5,flexShrink:0,
        background:rp.checked?"var(--t1)":"transparent",
        border:"1.5px solid "+(rp.checked?"var(--t1)":"var(--bd2)"),
        display:"flex",alignItems:"center",justifyContent:"center",
        transition:"all .15s"
      }},rp.checked?ce("span",{style:{color:"#fff",fontSize:13,lineHeight:1}},"✓"):null),
      ce("div",null,
        ce("div",{style:{fontSize:13,fontWeight:rp.checked?600:400,color:"var(--t1)"}},(rp.checked?"✅ ":"")+rp.label),
        rp.sublabel?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:1,whiteSpace:"pre-line"}},rp.sublabel):null
      )
    ),
    rp.action||null
  );
}

function SectionCard(rp){
  return ce("div",{style:{
    border:"1.5px solid "+(rp.done?"var(--t1)":"var(--bd2)"),
    borderRadius:14,overflow:"hidden",marginBottom:12,
    breakInside:"avoid",WebkitColumnBreakInside:"avoid",pageBreakInside:"avoid",
    background:rp.done?"rgba(124,58,237,0.04)":"var(--bg2,#f8f8f6)",
    transition:"all .2s"
  }},
    ce("div",{style:{
      display:"flex",alignItems:"center",gap:8,padding:"10px 14px",
      borderBottom:"1px solid "+(rp.done?"rgba(124,58,237,0.2)":"var(--bd2)"),
      background:rp.done?"rgba(124,58,237,0.07)":"transparent"
    }},
      ce("span",{style:{fontSize:16}},rp.icon),
      ce("span",{style:{fontSize:12,fontWeight:700,letterSpacing:"0.08em",color:rp.done?"var(--t1)":"var(--t2)",textTransform:"uppercase"}},(rp.done?"✓ ":"")+rp.title),
      rp.done?ce("span",{style:{marginLeft:"auto",fontSize:10,background:"var(--t1)",color:"#fff",borderRadius:20,padding:"2px 8px",fontWeight:600}},"ZROBIONE"):null
    ),
    ce("div",{style:{padding:"12px 14px",display:"flex",flexDirection:"column",gap:10}},
      rp.children
    )
  );
}

// Widok "Do montażu" — checklista z Zamówienia (buildOfferDetailRows):
// wszystkie produkty pogrupowane wg pomieszczenia, z wymiarami i uwagami przy
// pozycji, bez cen — do szybkiego podglądu/wydruku przez ekipę montażową.
// Otwierany w osobnym oknie przeglądarki (jak podgląd faktury); musi być wywołany
// synchronicznie z kliknięcia, inaczej przeglądarka zablokuje popup — dlatego okno otwieramy
// od razu, a treść (z szynami KS pobranymi z magazynu) wpisujemy po załadowaniu.
function openMontazWindow(cl){
  var w=window.open("","_blank");
  if(!w){alert("Zablokowano popup. Zezwól na wyskakujące okna.");return;}
  w.document.write('<!DOCTYPE html><meta charset="UTF-8"><title>Do montażu</title><p style="font-family:Arial;color:#777;padding:30px">Ładowanie…</p>');
  w.document.close();
  sbApi.getRailScraps().catch(function(){return [];}).then(function(scraps){renderMontazWindow(w,cl,scraps||[]);});
}
function renderMontazWindow(w,cl,scraps){
  // Ten sam widok co publiczny link dla montażysty (api/_montazView.js) — jedno źródło HTML.
  var html=renderMontazHtml(buildMontazPayload(cl||{},scraps||[]));
  if(w.closed)return;
  w.document.open();
  w.document.write(html);
  w.document.close();
}

// Podpowiedź w etapie Montaż: z których szyn KS w magazynie (Magazyn → Szyny) zrobić szyny
// z wyceny klienta — kilka odcinków może iść z jednej szyny. Tylko podpowiada, nic nie rezerwuje.
function RailScrapHint(rp){
  var s1=useState(null),scraps=s1[0],setScraps=s1[1];
  useEffect(function(){
    var alive=true;
    sbApi.getRailScraps().then(function(d){if(alive)setScraps(d||[]);}).catch(function(){if(alive)setScraps([]);});
    return function(){alive=false;};
  },[]);
  if(!scraps||!rp.client)return null;
  var plan={needs:[],rails:[]};
  try{plan=planRailScraps(rp.client,scraps);}catch(e){plan={needs:[],rails:[]};}
  var needs=plan.needs,rails=plan.rails;
  if(!needs.length)return null;
  var found=needs.filter(function(n){return !!n.scrap;}).length;
  return ce("div",{style:{borderTop:"1px dashed var(--bd2)",paddingTop:10}},
    ce("div",{style:{display:"flex",alignItems:"center",gap:8,marginBottom:8}},
      ce("div",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.08em",color:"var(--t2)",textTransform:"uppercase"}},"\uD83D\uDCCF Szyny z magazynu"),
      ce("span",{style:{marginLeft:"auto",fontSize:10,fontWeight:700,padding:"2px 8px",borderRadius:20,
        background:found?"rgba(16,185,129,0.12)":"var(--bg)",color:found?"#059669":"var(--t3)",border:"1px solid "+(found?"rgba(16,185,129,0.4)":"var(--bd2)")}},
        "z magazynu: "+found+"/"+needs.length+(rails.length?" \u00b7 "+rails.length+" szt.":""))
    ),
    rails.length?ce("div",{style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:10,padding:"8px 10px",marginBottom:8}},
      ce("div",{style:{fontSize:10,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.06em",marginBottom:4}},"Weź z magazynu"),
      rails.map(function(r){
        return ce("div",{key:r.no,style:{fontSize:12,color:"var(--t1)",padding:"2px 0",lineHeight:1.4}},
          ce("b",null,"#"+r.no+" szyna "+r.scrap.length_cm+" cm"+(r.scrap.color?" ("+r.scrap.color+")":"")),
          " \u2192 tnij: "+r.cuts.map(function(c){return c.len;}).join(" + ")+" cm"
            +(r.spare>0?" \u00b7 zostanie "+r.spare+" cm":" \u00b7 bez reszty"));
      })
    ):null,
    needs.map(function(n,i){
      var label=[n.room,n.win].filter(Boolean).join(" / ")+" \u2014 "+n.type+", "+n.len+" cm"+(n.pieces>1?" ("+n.piece+"/"+n.pieces+")":"");
      return ce("div",{key:i,style:{display:"flex",justifyContent:"space-between",gap:10,fontSize:12,padding:"4px 0",borderBottom:i<needs.length-1?"1px solid var(--bd2)":"none"}},
        ce("span",{style:{color:"var(--t1)"}},label),
        n.scrap
          ?ce("span",{style:{color:"#059669",fontWeight:600,textAlign:"right",flexShrink:0}},
            "\u2713 z szyny #"+n.railNo)
          :ce("span",{style:{color:"var(--t3)",textAlign:"right",flexShrink:0}},"brak w magazynie")
      );
    }),
    ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:6,lineHeight:1.4}},
      "Podpowiedź wg koloru i długości (odcinki układane tak, by zużyć jak najmniej szyn, z zapasem 1 cm na każde cięcie). Magazyn nie jest zmieniany — po użyciu szyny zaktualizuj stan w Magazyn \u2192 Szyny.")
  );
}

// ── MODAL DEAL ───────────────────────────────────────────────────────────────
export function ModalDeal(p){
  var d=p.deal;
  var gcalToken=p.gcalToken||null;
  var setGcalToken=p.setGcalToken||function(){};
  var gsiReady=!!p.gsiReady;
  var calList=p.calList||[];
  var cl=p.client;

  var sn=useState(d.notes||""),notes=sn[0],setNotes=sn[1];
  var sv=useState(dealDateToInput(d.visit_date)),visitDate=sv[0],setVisitDate=sv[1];
  var svd=useState(!!d.visit_done),visitDone=svd[0],setVisitDone=svd[1];
  var sdel=useState(dealDateToInput(d.delivery_date)),delivDate=sdel[0],setDelivDate=sdel[1];
  var sid=useState(!!d.install_done),installDone=sid[0],setInstallDone=sid[1];
  var sinst=useState(d.installer_name||""),installerName=sinst[0],setInstallerName=sinst[1];
  var sinstcal=useState(d.installer_calendar_id||""),installerCalId=sinstcal[0],setInstallerCalId=sinstcal[1];
  var sdel2=useState(dealDateToInput(d.delivery_date2)),delivDate2=sdel2[0],setDelivDate2=sdel2[1];
  var sinst2=useState(d.installer_name2||""),installerName2=sinst2[0],setInstallerName2=sinst2[1];
  var sinstcal2=useState(d.installer_calendar_id2||""),installerCalId2=sinstcal2[0],setInstallerCalId2=sinstcal2[1];
  var sinslbl2=useState(d.install_label2||""),installLabel2=sinslbl2[0],setInstallLabel2=sinslbl2[1];
  var sac=useState(d.acquisition||""),acquisition=sac[0],setAcquisition=sac[1];
  // Własne źródło wpisane ręcznie (poza listą polecających — bez prowizji)
  var sacc=useState(!!(d.acquisition&&ACQUISITION_OPTIONS.indexOf(d.acquisition)<0)),acqCustom=sacc[0],setAcqCustom=sacc[1];
  var sdl=useState(d.deadline?String(d.deadline).slice(0,10):""),deadline=sdl[0],setDeadline=sdl[1];
  var ssh=useState(d.sewing_house||""),sewingHouse=ssh[0],setSewingHouse=ssh[1];
  // Historia zleceń szycia (kolumna sewing_orders); deal sprzed historii pokazuje dotychczasowe pojedyncze zlecenie.
  var sso=useState(function(){
    if(Array.isArray(d.sewing_orders)&&d.sewing_orders.length)return d.sewing_orders;
    return d.sewing_house?[{house:d.sewing_house,sent_date:d.sewing_sent_date?String(d.sewing_sent_date).slice(0,10):null,term:d.sewing_term||null}]:[];
  }),sewingOrders=sso[0],setSewingOrders=sso[1];
  function fmtSewDate(v){var m=/^(\d{4})-(\d{2})-(\d{2})/.exec(v||"");return m?m[3]+"."+m[2]+"."+m[1]:(v||"");}
  function removeSewingOrder(i){
    if(!window.confirm("Usunąć ten wpis z historii zleceń szycia?"))return;
    var next=sewingOrders.filter(function(_,j){return j!==i;});
    var patch={sewing_orders:next,updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){setSewingOrders(next);if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Błąd zapisu: "+e.message);});
  }
  // Ręczne dopisanie zlecenia do historii (np. wysłanego, zanim aplikacja zaczęła je zapisywać).
  var sna=useState(null),newSewOrder=sna[0],setNewSewOrder=sna[1];
  function addSewingOrder(){
    var o=newSewOrder;
    var houseName=o&&o.house==="__custom__"?String(o.custom||"").trim():(o&&o.house);
    if(!houseName){alert("Wybierz szwalnię.");return;}
    var next=sewingOrders.concat([{house:houseName,sent_date:o.sent_date||null,term:o.term||null}])
      .sort(function(a,b){return String(a.sent_date||"").localeCompare(String(b.sent_date||""));});
    var patch={sewing_orders:next,updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){setSewingOrders(next);setNewSewOrder(null);if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Błąd zapisu: "+e.message);});
  }
  // Odebrane ze szwalni (na stanie, gotowe do montażu): {id produktu: data odbioru}.
  // Pozycje pochodzą z wyceny klienta (zasłony, firany, rolety, narzuty/poduszki).
  var ssr=useState(function(){return d.sewing_received&&typeof d.sewing_received==="object"?d.sewing_received:{};}),sewingReceived=ssr[0],setSewingReceived=ssr[1];
  var sewnItems=cl?listSewnItems(cl):[];
  var sewnReceivedCount=sewnItems.filter(function(it){return !!sewingReceived[it.key];}).length;
  function saveSewingReceived(next){
    var prev=sewingReceived;
    setSewingReceived(next);
    var patch={sewing_received:next,updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){setSewingReceived(prev);alert("Błąd zapisu (czy migracja 0071 została uruchomiona w Supabase?): "+e.message);});
  }
  function toggleSewnReceived(key){
    var next=Object.assign({},sewingReceived);
    if(next[key])delete next[key];else next[key]=new Date().toISOString().slice(0,10);
    saveSewingReceived(next);
  }
  function setAllSewnReceived(on){
    var next=Object.assign({},sewingReceived);
    sewnItems.forEach(function(it){if(on){if(!next[it.key])next[it.key]=new Date().toISOString().slice(0,10);}else delete next[it.key];});
    saveSewingReceived(next);
  }
  var sst=useState(d.sewing_term||""),sewingTerm=sst[0],setSewingTerm=sst[1];
  var ssd=useState(d.sewing_sent_date?d.sewing_sent_date.slice(0,10):""),sewingSentDate=ssd[0],setSewingSentDate=ssd[1];
  var srev=useState(!!d.review_sent),reviewSent=srev[0],setReviewSent=srev[1];
  var sinv=useState(!!d.invoice_sent),invoiceSent=sinv[0],setInvoiceSent=sinv[1];
  var swash=useState(!!d.washing_sent),washingSent=swash[0],setWashingSent=swash[1];
  var sat=useState([]),attachments=sat[0],setAttachments=sat[1];
  // Koszty zlecenia (deal_costs) — strona kosztowa, osobna tabela
  var scst=useState([]),costs=scst[0],setCosts=scst[1];
  var scstb=useState(false),costBusy=scstb[0],setCostBusy=scstb[1];
  var sinvc=useState([]),invCosts=sinvc[0],setInvCosts=sinvc[1];
  var srat=useState(null),rates=srat[0],setRates=srat[1];
  var sratE=useState(false),ratesEdit=sratE[0],setRatesEdit=sratE[1];
  var sratD=useState({sew_quote_pct:"100",sew_curtain_mb:"",sew_roman_m2:"",lining_mb:"",mech_divisor:""}),
      ratesDraft=sratD[0],setRatesDraft=sratD[1];
  var scste=useState(false),costErr=scste[0],setCostErr=scste[1];
  var scstd=useState({kind:"tkanina",amount:"",supplier:"",installer_name:"",paid_at:"",planned_delivery:"",actual_delivery:"",note:""}),
      costDraft=scstd[0],setCostDraft=scstd[1];
  var sul=useState(false),uploading=sul[0],setUploading=sul[1];
  var sbusy=useState(false),busy=sbusy[0],setBusy=sbusy[1];
  var sgcd=useState(null),gcalDraft=sgcd[0],setGcalDraft=sgcd[1];
  var persistedDatesRef=useRef({});
  // Szablony maili "Opinia - swobodna" / "Instrukcja prania i czyszczenia" oraz stan modala wysyłki
  var smt=useState(null),mailTpls=smt[0],setMailTpls=smt[1];
  var smk=useState(null),mailKind=smk[0],setMailKind=smk[1]; // "opinia" | "instrukcja" | "zaliczka" | null
  // Mail "potwierdzenie wpłaty i start realizacji": wybrana liczba tygodni realizacji (pamiętana między mailami)
  var smw=useState(readRealizationWeeks),mailWeeks=smw[0],setMailWeeks=smw[1];
  var payTplRef=useRef(null);
  // Start realizacji dla klienta z fakturą EKO: zamiast potwierdzenia wpłaty idzie mail z zamówieniem + OWU
  var spe=useState(false),payEko=spe[0],setPayEko=spe[1];
  var spb=useState(false),payPrepBusy=spb[0],setPayPrepBusy=spb[1];
  // Zaliczka 50% i OWU: faktury kandydujące do wysyłki, wybrana faktura, stan przygotowania maila
  // Podpis z Poczta \u2192 Ustawienia pokazywany w oknie maila (doklejany przy wysy\u0142ce); undefined = \u0142adowanie, null = brak
  var ssig=useState(undefined),mailSig=ssig[0],setMailSig=ssig[1];
  var sadvL=useState([]),advInvoices=sadvL[0],setAdvInvoices=sadvL[1];
  var sadvI=useState(""),advInvoiceId=sadvI[0],setAdvInvoiceId=sadvI[1];
  var sadvB=useState(false),advBusy=sadvB[0],setAdvBusy=sadvB[1];
  var sadvE=useState(null),advErr=sadvE[0],setAdvErr=sadvE[1];
  // Rozliczenie z klientem: faktury sprzedażowe zlecenia + podmioty (Paulina VAT / Damian zw.)
  var sbil=useState(null),billInvoices=sbil[0],setBillInvoices=sbil[1]; // null = ładowanie
  var sbent=useState([]),billEntities=sbent[0],setBillEntities=sbent[1];
  var sbilB=useState(false),billBusy=sbilB[0],setBillBusy=sbilB[1];
  var sbilE=useState(null),billErr=sbilE[0],setBillErr=sbilE[1];
  // Wysyłka faktury z sekcji Rozliczenie: id faktury w przygotowaniu + jej pozycja na liście (0 = zaliczka)
  var sbilM=useState(null),billMailId=sbilM[0],setBillMailId=sbilM[1];
  var sbilX=useState(null),billMailIdx=sbilX[0],setBillMailIdx=sbilX[1];
  var sbilT=useState(null),billMailInvId=sbilT[0],setBillMailInvId=sbilT[1]; // faktura w otwartym mailu
  var sbilS=useState(null),billSettings=sbilS[0],setBillSettings=sbilS[1];
  var sbilEd=useState(null),billEditor=sbilEd[0],setBillEditor=sbilEd[1]; // {invoice, entity} — popup edytora faktury
  var sbilEdId=useState(null),billEditId=sbilEdId[0],setBillEditId=sbilEdId[1]; // id faktury, której edycja się ładuje
  var sbilK=useState(null),billKsefId=sbilK[0],setBillKsefId=sbilK[1];
  // Wyszukiwarka niepowiązanych faktur (bez deal_id) — do ręcznego podpięcia pod to zlecenie,
  // np. faktur wystawionych zanim istniała ta sekcja albo bez wyboru klienta z CRM.
  var sblAll=useState([]),billUnlinked=sblAll[0],setBillUnlinked=sblAll[1];
  var sblO=useState(false),billLinkOpen=sblO[0],setBillLinkOpen=sblO[1];
  var sblQ=useState(""),billLinkQuery=sblQ[0],setBillLinkQuery=sblQ[1];
  // Dowolna faktura rozliczenia (typ VAT/EKO, kwota, podmiot) — do konfiguracji innych niż 2×50%,
  // np. 3 faktury: 2 zwykłe + 1 EKO. null = panel zamknięty.
  var sbc=useState(null),billCustom=sbc[0],setBillCustom=sbc[1]; // {type,mode,amount,pct,entityId}
  var sblB=useState(null),billLinkBusyId=sblB[0],setBillLinkBusyId=sblB[1];
  var smb=useState(false),mailBusy=smb[0],setMailBusy=smb[1];
  var sme=useState(null),mailErr=sme[0],setMailErr=sme[1];
  var smm=useState(null),mailMsg=smm[0],setMailMsg=smm[1];
  var smsub=useState(""),mailSubject=smsub[0],setMailSubject=smsub[1];
  var smbod=useState(""),mailBodyText=smbod[0],setMailBodyText=smbod[1];
  var smto=useState(""),mailTo=smto[0],setMailTo=smto[1];
  var smatt=useState([]),mailAttachments=smatt[0],setMailAttachments=smatt[1];

  var SEWING_HOUSES_OPT=[
    "TRINITAS — ul. Składowa 9, 86-300 Grudziądz",
    "LaurAles — ul. Kolegialna 35 lok.1, 09-402 Płock",
    "Marcin Dekor — ul. Terespolska 75, 05-074 Halinów",
    "Szwalnia Niteczkami — Barbara Jasińska, Troszyn Polski 38B",
    "Ala Pawlak — ul. Podleśna 13, 05-205 Sitki"
  ];
  var INSTALLER_OPTIONS=[""].concat(INSTALLER_NAMES);
  // Rodzaje kosztow — te same wartosci co CHECK-lista w komentarzu migracji 0034
  var COST_KINDS=[
    {id:"tkanina",  label:"Tkanina",           icon:"🧵"},
    {id:"szycie",   label:"Szycie",            icon:"✂️"},
    {id:"osprzet",  label:"Karnisz / osprzęt", icon:"🔩"},
    {id:"montaz",   label:"Wypłata montażysty",icon:"🔧"},
    {id:"transport",label:"Transport",         icon:"🚚"},
    {id:"inne",     label:"Inne",              icon:"📎"}
  ];
  var COST_SUPPLIERS=["","Vadain","LaurAles","Szyny KS","TRINITAS","Marcin Dekor","Margo Textil","Sama Tekstil"];
  function costKindMeta(id){
    return COST_KINDS.find(function(k){return k.id===id;})||{id:id,label:id,icon:"📎"};
  }
  // Faktura zakupowa nie niesie informacji o rodzaju kosztu — zgadujemy po dostawcy,
  // wylacznie do ikony i grupowania. Nieznany dostawca ląduje w "inne".
  function guessKindFromSupplier(name){
    var n=String(name||"").toLowerCase();
    if(n.indexOf("vadain")>=0||n.indexOf("textil")>=0||n.indexOf("tkanin")>=0)return "tkanina";
    if(n.indexOf("laurales")>=0||n.indexOf("trinitas")>=0||n.indexOf("szwalnia")>=0||n.indexOf("dekor")>=0)return "szycie";
    if(n.indexOf("szyny")>=0||n.indexOf("szyn ks")>=0||n.indexOf("karnisz")>=0)return "osprzet";
    return "inne";
  }

  var clientName=cl?cl.name:"(brak klienta)";
  var quoteBreak=dealQuoteBreakdown(cl);
  // Rabat i koszt wizyty z Podsumowania (App.jsx zapisuje je per klient w localStorage) —
  // wartość zlecenia, zaliczka i marża muszą liczyć się od kwoty po rabacie, tak jak "Razem" w Podsumowaniu.
  // Kwotę liczy dealPricing — to samo źródło co karta w Kanbanie, więc obie kwoty są identyczne.
  var pricing=dealPricing(cl);
  var montazRateD=pricing.montazRate;
  var quoteBezMontazu=roundTo10(quoteBreak.total);
  var quoteMontazVal=pricing.montaz;
  var quoteDiscountVal=pricing.discount;
  var quoteVisitFeeVal=pricing.visitFee;
  var clientTotal=pricing.total;

  // Wycena zamrożona przy wystawieniu pierwszej faktury (deals.invoiced_quote, migracja 0065).
  // To ona — a nie bieżąca wycena — jest podstawą rozliczenia, więc późniejsza zmiana
  // (np. zamiennik tkaniny z magazynu) nie rusza kwoty drugiej faktury.
  var sfq=useState(d.invoiced_quote||null),frozenQuote=sfq[0],setFrozenQuote=sfq[1];
  // (billTotal — podstawa rozliczenia — liczymy niżej, po kwocie z wysłanej oferty.)
  // Wycena faktycznie wysłana/wygenerowana dla klienta = najnowsza oferta z tabeli offers.
  // Kwota na ofercie: total_gross (pozycje + montaż) − rabat − koszt wizyty (migracja 0073),
  // czyli to samo "Razem", które klient widział w PDF/mailu. Karta deala liczy "bieżącą" wycenę
  // na żywo z klienta, więc po późniejszych zmianach obie kwoty mogą się różnić.
  var sofr=useState(null),sentOffer=sofr[0],setSentOffer=sofr[1];
  React.useEffect(function(){
    if(!cl)return;
    var alive=true;
    sbApi.getClientOffers(cl.id).then(function(rows){if(alive)setSentOffer((rows||[])[0]||null);}).catch(function(){});
    return function(){alive=false;};
  },[cl&&cl.id]);
  // Ręczna korekta kwoty wysłanej — gdy mail poszedł (np. z Poczty) bez zapisu oferty albo z inną
  // kwotą niż oferta w bazie. Wpisana kwota to dokładnie "Razem" z PDF-a w mailu: zapisujemy ją
  // jako total_gross oferty i zerujemy rabat / koszt wizyty, żeby wzór total − rabat − wizyta dał ją 1:1.
  var svf=useState(null),sentAmtEdit=svf[0],setSentAmtEdit=svf[1]; // null = zamknięte, string = wpisywana kwota
  function saveSentAmount(){
    if(!sentOffer)return;
    var v=roundTo10(+String(sentAmtEdit).replace(",",".")||0);
    if(!(v>0)){alert("Podaj kwotę z maila (zł).");return;}
    var patch={total_gross:v,discount_amount:0};
    if((+sentOffer.visit_fee||0)>0)patch.visit_fee=0;
    sbApi.updateOffer(sentOffer.id,patch).then(function(){
      setSentOffer(Object.assign({},sentOffer,patch));setSentAmtEdit(null);
    }).catch(function(e){
      alert("Nie udało się zapisać kwoty oferty: "+((e&&e.message)||e));
    });
  }
  var sentTotal=sentOffer?Math.max(0,roundTo10((+sentOffer.total_gross||0)-(+sentOffer.discount_amount||0)-(+sentOffer.visit_fee||0))):0;
  // Podstawa rozliczenia: 1) wycena zamrożona przy pierwszej fakturze; 2) gdy jej brak (zlecenia sprzed
  // migracji 0065) a faktury już są — kwota z wysłanej oferty, bo to ją klient zna i od niej liczone było
  // pierwsze 50%; 3) w ostateczności bieżąca wycena z karty. Bez 2) późniejsza zmiana wyceny zaniżała
  // drugą fakturę (np. 1460 zł z oferty → reszta 380 zamiast 730).
  var billFromSent=!frozenQuote&&sentTotal>0&&!!billInvoices&&billInvoices.length>0;
  var billTotal=(frozenQuote&&+frozenQuote.total>0)?+frozenQuote.total:(billFromSent?sentTotal:clientTotal);
  // Pierwsza faktura (jeszcze bez zamrożonej wyceny): gdy kwota wysłana różni się od bieżącej,
  // domyślnie liczymy od wysłanej — klient dostał ją mailem i tę zna.
  var sbp=useState("sent"),basisPick=sbp[0],setBasisPick=sbp[1];
  var sentMismatchFirst=!frozenQuote&&sentTotal>0&&Math.abs(sentTotal-clientTotal)>=1;
  var firstFromSent=sentMismatchFirst&&basisPick==="sent";
  var firstBasis=firstFromSent?sentTotal:clientTotal;
  function buildQuoteSnapshot(invoiceNumber,fromSent){
    if(fromSent&&sentTotal>0)return {
      frozen_at:new Date().toISOString(), total:sentTotal, source:"offer",
      offer_id:sentOffer.id, offer_number:sentOffer.number||null,
      bez_montazu:null, montaz:0, montaz_pct:0, rabat:0, wizyta:0, rooms:[],
      invoice_number:invoiceNumber||null
    };
    return {
      frozen_at:new Date().toISOString(), total:clientTotal,
      bez_montazu:quoteBezMontazu, montaz:quoteMontazVal, montaz_pct:Math.round(montazRateD*100),
      rabat:quoteDiscountVal, wizyta:quoteVisitFeeVal,
      rooms:quoteBreak.rooms.map(function(rm){return {name:rm.name,total:roundTo10(rm.total)};}),
      invoice_number:invoiceNumber||null
    };
  }
  function freezeQuote(snap){
    var patch={invoiced_quote:snap};
    return sbApi.updateDeal(d.id,patch).then(function(){
      setFrozenQuote(snap);if(p.onPatch)p.onPatch(patch);
    }).catch(function(e){
      alert("Nie udało się zapisać podstawy faktur (czy uruchomiono migrację 0065?): "+((e&&e.message)||e));
    });
  }

  React.useEffect(function(){
    if(!mailKind)return;
    var alive=true;
    setMailSig(undefined);
    mailGetActiveAccount().then(loadMailSignature).catch(function(){return null;}).then(function(sig){if(alive)setMailSig(sig||null);});
    return function(){alive=false;};
  },[mailKind]);

  React.useEffect(function(){
    sbApi.getAttachments(d.id).then(function(a){setAttachments(a||[]);});
  },[d.id]);

  // Etap "Zaliczka 50% i OWU": faktury sprzedażowe tego zlecenia (deal_id), a gdy brak — klienta.
  // Domyślnie wybierana ta, której kwota brutto jest najbliższa 50% wyceny.
  React.useEffect(function(){
    if(!ADVANCE_MAIL_ENABLED||d.stage!=="zaliczka")return;
    var alive=true;
    sbApi.getInvoices().then(function(list){
      if(!alive)return;
      var mine=(list||[]).filter(function(x){
        var dir=(x&&x.direction)||(x&&x.doc_type==="zakup"?"zakup":"sprzedaz");
        if(dir==="zakup"||x.doc_type==="korekta")return false;
        return String(x.deal_id||"")===String(d.id)||(cl&&x.client_id&&String(x.client_id)===String(cl.id));
      });
      var byDeal=mine.filter(function(x){return String(x.deal_id||"")===String(d.id);});
      var cands=byDeal.length?byDeal:mine;
      setAdvInvoices(cands);
      var half=billTotal/2,best=null;
      cands.forEach(function(x){
        if(!best||Math.abs((+x.total_gross||0)-half)<Math.abs((+best.total_gross||0)-half))best=x;
      });
      if(best)setAdvInvoiceId(function(prev){return prev||String(best.id);});
    }).catch(function(){});
    return function(){alive=false;};
  },[d.id,d.stage]);

  // ── ROZLICZENIE Z KLIENTEM ────────────────────────────────────────────────
  // Faktury sprzedażowe zlecenia (deal_id). Fallback na klienta — ale tylko faktury BEZ deal_id,
  // żeby nie wciągać faktur z innego zlecenia tego samego klienta. Proformy i korekty pomijamy.
  function loadBill(){
    return Promise.all([
      sbApi.getInvoicesForDeal(d.id),
      sbApi.getEntities().catch(function(){return [];}),
      sbApi.getInvoiceSettings().catch(function(){return null;})
    ]).then(function(res){
      var sales=(res[0]||[]).filter(function(x){
        var dir=x.direction||(x.doc_type==="zakup"?"zakup":"sprzedaz");
        return dir!=="zakup"&&x.doc_type!=="korekta"&&x.doc_type!=="proforma"&&x.status!=="cancelled";
      });
      var byDeal=sales.filter(function(x){return String(x.deal_id||"")===String(d.id);});
      var list=byDeal.length?byDeal:sales.filter(function(x){
        return !x.deal_id&&cl&&x.client_id&&String(x.client_id)===String(cl.id);
      });
      list.sort(function(a,b){return String(a.issue_date||a.created_at||"").localeCompare(String(b.issue_date||b.created_at||""))||String(a.created_at||"").localeCompare(String(b.created_at||""));});
      setBillInvoices(list);
      setBillEntities(res[1]||[]);
      setBillSettings(res[2]||{});
      // Faktury bez deal_id, jeszcze nieprzypisane do żadnego zlecenia — kandydaci do ręcznego
      // powiązania (np. wystawione przed wprowadzeniem tej sekcji, bez wyboru klienta z CRM).
      setBillUnlinked(sales.filter(function(x){return !x.deal_id&&list.indexOf(x)<0;}));
    }).catch(function(){setBillInvoices(function(prev){return prev||[];});});
  }
  React.useEffect(function(){loadBill();},[d.id]);

  // Domknięcie "Wysłano fakturę (FV)" dla dealów sprzed tej poprawki: jeśli druga (lub kolejna)
  // faktura ma już zapisane sent_at, a ogólny checkbox nie był wtedy odhaczony, uzupełniamy go
  // przy pierwszym załadowaniu listy faktur — bez czekania na kolejną wysyłkę.
  React.useEffect(function(){
    if(!billInvoices||invoiceSent)return;
    // Przy 3+ fakturach "Wysłano fakturę (FV)" dopiero gdy wysłano wszystkie po zaliczce.
    var later=billInvoices.slice(1);
    if(later.length>0&&later.every(function(x){return !!x.sent_at;}))markInvoiceSent();
  },[billInvoices]);

  // Powiązanie istniejącej, dotąd niepodpiętej faktury z tym zleceniem (deal_id), a gdy
  // faktura nie miała wybranego klienta w CRM — uzupełnienie też client_id.
  function linkExistingInvoice(inv){
    setBillLinkBusyId(inv.id);setBillErr(null);
    var patch={deal_id:d.id};
    if(!inv.client_id&&cl)patch.client_id=cl.id;
    sbApi.updateInvoice(inv.id,patch).then(function(){
      setBillLinkOpen(false);setBillLinkQuery("");
      loadBill();
    }).catch(function(e){
      setBillErr("Nie udało się powiązać faktury: "+((e&&e.message)||e));
    }).finally(function(){setBillLinkBusyId(null);});
  }

  function billFmt(v){return (+v||0).toLocaleString("pl-PL",{minimumFractionDigits:2,maximumFractionDigits:2})+" zł";}
  function billPaidAmount(x){
    if(x.payment_status==="paid"||(x.paid&&x.payment_status!=="partial"))return +x.total_gross||0;
    if(x.payment_status==="partial")return +x.paid_amount||0;
    return 0;
  }
  var billList=billInvoices||[];
  var billInvoiced=billList.reduce(function(a,x){return a+(+x.total_gross||0);},0);
  var billPaid=billList.reduce(function(a,x){return a+billPaidAmount(x);},0);
  var billRemaining=billTotal>0?Math.max(0,billTotal-billInvoiced):null;
  var billDone=billTotal>0&&billPaid>=billTotal-10;
  // Druga faktura: tylko gdy jest dokładnie jedna faktura (jeszcze nie wystawiono drugiej)
  // i — przy znanej wycenie — zostało do zafakturowania > 10 zł. Po wystawieniu drugiej
  // przycisk znika (na ewentualną dopłatę wystawia się fakturę wprost w module Faktury).
  var canIssueSecond=billList.length===1&&
    (billRemaining===null||billRemaining>10);

  // "Wystaw drugą fakturę": ten sam podmiot, nabywca i stawka VAT co pierwsza, kwota = reszta
  // należności (wycena − zafakturowane; bez wyceny kopia pozycji) jako zwykła Faktura VAT. Otwiera edytor w module Faktury — numer, daty i KSeF jak przy Duplikuj.
  function issueSecondHalf(){
    var first=billList[0];
    if(!first)return;
    setBillBusy(true);setBillErr(null);
    sbApi.getInvoice(first.id).then(function(full){
      if(!full)throw new Error("Nie udało się pobrać pierwszej faktury.");
      // Nazwa i Uwagi zawsze wg tego samego standardu co pierwsza faktura (issueFirstHalf) —
      // niezależnie od tego, jak nazwana była pozycja na pierwszej fakturze.
      var srcItems=full.invoice_items||[];
      var items;
      if(billRemaining!==null&&billRemaining>0&&srcItems.length){
        // Druga faktura = faktyczna reszta należności (wycena − już zafakturowane), a nie kopia
        // pierwszej: pierwsza faktura nie musi wynosić dokładnie 50%. Stawka VAT i jednostka jak na pierwszej.
        var it0=srcItems[0];
        var rest=+billRemaining.toFixed(2);
        var vr2=it0.vat_rate;
        items=[Object.assign({position:1,name:"Aranżacje okienne",quantity:1,unit:it0.unit,vat_rate:vr2,pkwiu:it0.pkwiu||""},
          calcLineFromGross(rest,1,vr2),{unit_gross:rest})];
      } else {
        items=srcItems.map(function(it){
          return {position:it.position,name:"Aranżacje okienne",quantity:it.quantity,unit:it.unit,unit_net:it.unit_net,
            vat_rate:it.vat_rate,line_net:it.line_net,line_vat:it.line_vat,line_gross:it.line_gross,pkwiu:it.pkwiu||""};
        });
      }
      var ent=billEntities.find(function(e){return e.id===full.entity_id;})||{};
      var exempt2=!!(ent.vat_status==="zwolniony");
      var notes=exempt2?"Zwolnienie z VAT na podstawie art. 113 ust. 1 ustawy o VAT":"";
      // Drugie 50% domyślnie z terminem płatności 1 dzień (do ręcznej zmiany w edytorze).
      var dueTomorrow=new Date();dueTomorrow.setDate(dueTomorrow.getDate()+1);
      setBillEditor({entity:ent,invoice:{
        doc_type:"vat", direction:"sprzedaz", payment_method:full.payment_method,
        due_date:dueTomorrow.toISOString().slice(0,10),
        client_id:full.client_id||(cl&&cl.id)||null, deal_id:d.id,
        offer_id:full.offer_id||null, offer_number:full.offer_number||"",
        buyer_name:full.buyer_name, buyer_nip:full.buyer_nip,
        buyer_address:full.buyer_address, buyer_postal:full.buyer_postal,
        buyer_city:full.buyer_city, buyer_email:full.buyer_email,
        seller_snapshot:full.seller_snapshot, entity_id:full.entity_id,
        notes:notes, invoice_items:items
      }});
    }).catch(function(e){
      setBillErr((e&&e.message)||"Nie udało się przygotować faktury.");
    }).finally(function(){setBillBusy(false);});
  }

  // ── DOWOLNA FAKTURA ROZLICZENIA (np. 3 faktury: 2 zwykłe + 1 EKO) ─────────
  // Podstawa % wyceny i "reszta": przy pierwszej fakturze — kwota z wyceny (firstBasis),
  // później — wycena zamrożona (billTotal) pomniejszona o już zafakturowane.
  var customBasis=billList.length?billTotal:firstBasis;
  var customRest=billList.length?billRemaining:(firstBasis>0?firstBasis:null);
  function openBillCustom(){
    var first=billList[0];
    var entId=(first&&first.entity_id)||(billEntities[0]&&billEntities[0].id)||"";
    setBillErr(null);
    setBillCustom({type:"vat",mode:(customRest!==null&&customRest>10)?"rest":"amount",amount:"",pct:"",entityId:entId});
  }
  function billCustomAmount(c){
    if(!c)return 0;
    if(c.mode==="rest")return customRest>0?+customRest.toFixed(2):0;
    if(c.mode==="pct")return +(customBasis*(+String(c.pct).replace(",",".")||0)/100).toFixed(2);
    return +(+String(c.amount).replace(",",".")||0).toFixed(2);
  }
  function issueCustomInvoice(){
    var c=billCustom;
    if(!c||!cl)return;
    var gross=billCustomAmount(c);
    if(!(gross>0)){setBillErr("Podaj kwotę faktury większą od zera.");return;}
    if(customRest!==null&&gross>customRest+10&&
      !confirm("Kwota "+billFmt(gross)+" jest większa niż pozostałe do zafakturowania ("+billFmt(customRest)+"). Kontynuować?"))return;
    var ent=billEntities.find(function(e){return String(e.id)===String(c.entityId);})||{};
    var eko=c.type==="eko";
    var exempt=!!(ent.vat_status==="zwolniony");
    var s=billSettings||{};
    var first=billList[0];
    var isFirstInv=!first;
    var basisTotal=firstBasis,basisFromSent=firstFromSent;
    setBillBusy(true);setBillErr(null);
    (first?sbApi.getInvoice(first.id):Promise.resolve(null)).then(function(full){
      if(first&&!full)throw new Error("Nie udało się pobrać pierwszej faktury.");
      // Oferta: jak na pierwszej fakturze; przy pierwszej — najnowsza oferta klienta
      // (a gdy jej brak, a klient ma numer wyceny — zapisujemy ją, jak przy "Wystaw fakturę 50%").
      var offerP=full
        ?Promise.resolve(full.offer_id?{id:full.offer_id,number:full.offer_number||""}:null)
        :sbApi.getClientOffers(cl.id).catch(function(){return [];}).then(function(offers){
          var o=(offers||[])[0]||null;
          if(o)return o;
          if(!cl.quote_no||!(basisTotal>0))return null;
          return sbApi.addOffer({client_id:cl.id,number:cl.quote_no,kind:"uproszczona",total_gross:basisTotal,
            valid_until:null,notes:"",discount_amount:0}).catch(function(){return null;});
        });
      return offerP.then(function(o){
        var srcItems=(full&&full.invoice_items)||[];
        var it0=srcItems[0]||null;
        // Stawka VAT: EKO zawsze 0%; zwykła — jak na pierwszej fakturze tego samego podmiotu
        // (o ile nie była EKO), w przeciwnym razie wg statusu VAT wybranego podmiotu.
        var vr;
        if(eko)vr=0;
        else if(it0&&full.doc_type!=="eko"&&String(full.entity_id||"")===String(ent.id||""))vr=it0.vat_rate;
        else vr=exempt?-1:(+(s.default_vat)||23);
        var item=Object.assign({position:1,name:"Aranżacje okienne",quantity:1,
          unit:(it0&&it0.unit)||s.default_unit||"szt",vat_rate:vr,pkwiu:""},
          calcLineFromGross(gross,1,vr),{unit_gross:gross});
        var sa=full?null:((cl.postal||cl.city)?{addr:cl.addr||"",postal:cl.postal||"",city:cl.city||""}:splitClientAddr(cl.addr));
        var inv={
          doc_type:eko?"eko":"vat", direction:"sprzedaz",
          payment_method:full?full.payment_method:(s.default_payment_method||"przelew"),
          client_id:(full&&full.client_id)||cl.id, deal_id:d.id,
          contact_id:full?(full.contact_id||null):(cl.contact_id||null),
          offer_id:o?o.id:null, offer_number:o?(o.number||""):"",
          buyer_name:full?full.buyer_name:(cl.name||""), buyer_nip:full?full.buyer_nip:(cl.nip||""),
          buyer_address:full?full.buyer_address:(sa.addr||""), buyer_postal:full?full.buyer_postal:(sa.postal||""),
          buyer_city:full?full.buyer_city:(sa.city||""), buyer_email:full?full.buyer_email:(cl.email||""),
          entity_id:ent.id||(full?full.entity_id:undefined),
          notes:(!eko&&exempt)?"Zwolnienie z VAT na podstawie art. 113 ust. 1 ustawy o VAT":"",
          invoice_items:[item]
        };
        if(full&&full.seller_snapshot&&String(full.entity_id||"")===String(ent.id||""))inv.seller_snapshot=full.seller_snapshot;
        setBillEditor({entity:ent,invoice:inv,
          snap:isFirstInv?buildQuoteSnapshot(null,basisFromSent):undefined});
        setBillCustom(null);
      });
    }).catch(function(e){
      setBillErr((e&&e.message)||"Nie udało się przygotować faktury.");
    }).finally(function(){setBillBusy(false);});
  }

  // Panel "Kolejna faktura": typ dokumentu, kwota (reszta / kwota / % wyceny) i podmiot.
  function renderBillCustom(){
    var c=billCustom;
    var btnOpen=function(label){return ce("button",{onClick:openBillCustom,disabled:billBusy||!billSettings||!cl,
      style:{marginTop:4,padding:"9px",borderRadius:9,border:"1px dashed var(--bd2)",background:"transparent",color:"var(--t1)",
        fontSize:12,fontWeight:700,cursor:(billBusy||!billSettings||!cl)?"not-allowed":"pointer",opacity:(billBusy||!billSettings||!cl)?0.6:1}},label);};
    if(!c)return btnOpen(billList.length?"➕ Kolejna faktura (inna kwota / EKO)…":"➕ Inna konfiguracja faktur (kwota / EKO)…");
    var upd=function(patch){setBillCustom(function(s){return Object.assign({},s,patch);});};
    var chip=function(on,label,onClick){return ce("button",{type:"button",onClick:onClick,
      style:{padding:"5px 10px",borderRadius:7,fontSize:11,fontWeight:700,cursor:"pointer",
        border:"1.5px solid "+(on?"var(--t1)":"var(--bd2)"),background:on?"var(--t1)":"transparent",color:on?"#fff":"var(--t2)"}},label);};
    var lbl=function(t){return ce("div",{style:{fontSize:10,fontWeight:700,color:"var(--t3)",margin:"6px 0 3px"}},t);};
    var amt=billCustomAmount(c);
    var modes=[];
    if(customRest!==null&&customRest>0)modes.push(["rest","Reszta "+billFmt(customRest)]);
    modes.push(["amount","Kwota brutto"]);
    if(customBasis>0)modes.push(["pct","% wyceny"]);
    return ce("div",{style:{marginTop:6,padding:"10px 12px",borderRadius:10,border:"1px solid var(--bd2)",background:"var(--bg2, #f4f4f2)"}},
      ce("div",{style:{fontSize:12,fontWeight:700,color:"var(--t1)"}},billList.length?"➕ Kolejna faktura":"➕ Pierwsza faktura — własna kwota / typ"),
      lbl("TYP DOKUMENTU"),
      ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
        chip(c.type==="vat","Faktura VAT",function(){upd({type:"vat"});}),
        chip(c.type==="eko","Dokument EKO (0% VAT, gotówka)",function(){upd({type:"eko"});})),
      lbl("KWOTA"),
      ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}},
        modes.map(function(m){return chip(c.mode===m[0],m[1],function(){upd({mode:m[0]});});}),
        c.mode==="amount"?ce("input",{type:"text",inputMode:"decimal",value:c.amount,placeholder:"kwota brutto zł",autoFocus:true,
          onChange:function(ev){upd({amount:ev.target.value});},style:Object.assign({},INP,{width:130,textAlign:"right"})}):null,
        c.mode==="pct"?ce("input",{type:"text",inputMode:"decimal",value:c.pct,placeholder:"% wyceny",autoFocus:true,
          onChange:function(ev){upd({pct:ev.target.value});},style:Object.assign({},INP,{width:100,textAlign:"right"})}):null),
      billEntities.length>1?ce("div",null,lbl("PODMIOT"),
        ce("select",{value:c.entityId,onChange:function(ev){upd({entityId:ev.target.value});},style:INP},
          billEntities.map(function(e){return ce("option",{key:e.id,value:e.id},(e.name||"Podmiot")+(e.vat_status==="zwolniony"?" (zw. VAT)":""));}))):null,
      ce("div",{style:{fontSize:11,color:"var(--t2)",marginTop:8}},
        "Kwota faktury: ",ce("b",null,amt>0?billFmt(amt):"—"),
        c.type==="eko"?" · numer EKO/nr/miesiąc, bez KSeF":""),
      ce("div",{style:{display:"flex",gap:8,marginTop:8}},
        ce("button",{onClick:issueCustomInvoice,disabled:billBusy||!(amt>0),
          style:{flex:1,padding:"9px",borderRadius:9,border:"none",background:"var(--t1)",color:"#fff",fontSize:12,fontWeight:700,
            cursor:(billBusy||!(amt>0))?"not-allowed":"pointer",opacity:(billBusy||!(amt>0))?0.6:1}},
          billBusy?"⏳ Przygotowuję...":"🧾 Przygotuj fakturę"),
        ce("button",{onClick:function(){setBillCustom(null);setBillErr(null);},
          style:{padding:"9px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:12,fontWeight:700,cursor:"pointer"}},"Anuluj"))
    );
  }

  // Mail z fakturą do klienta — ten sam modal i wysyłka co Opinia / Instrukcja / Zaliczka.
  // Załącznik: HTML faktury z tego samego generatora co moduł Faktury (jak w openAdvanceMail).
  // Podgląd dowolnego załącznika w oknie wysyłki maila — plik wgrany ręcznie (html faktury,
  // zdjęcie) otwiera się z lokalnego Blobu, plik szablonu (OWU) z jego URL w Storage.
  function previewMailAttachment(a){
    if(a.type==="upload"&&a.file){
      var url=URL.createObjectURL(a.file);
      window.open(url,"_blank");
      setTimeout(function(){URL.revokeObjectURL(url);},60000);
    } else if(a.url){
      window.open(a.url,"_blank");
    }
  }

  function openInvoiceMail(inv,reminder){
    var idx=billList.findIndex(function(x){return x.id===inv.id;});
    // Pierwsza faktura (50% zaliczki) idzie z szablonem "faktura_zaliczkowa" i załącznikiem OWU
    var advance=!reminder&&idx===0;
    setBillMailId(inv.id);setBillErr(null);
    Promise.all([
      sbApi.getInvoice(inv.id),
      sbApi.getInvoiceSettings().catch(function(){return null;}),
      loadSystemTemplate(reminder?"ponaglenie":(advance?"faktura_zaliczkowa":"faktura")),
      // brak pliku OWU nie może przejść po cichu (załączniki szablonu są best-effort); hosting potrafi
      // zwrócić index.html zamiast 404, więc sprawdzamy też typ zawartości
      advance?fetch(OWU_URL,{cache:"no-store"}).then(function(r){
        return r.ok&&/pdf/i.test(r.headers.get("content-type")||"");
      }).catch(function(){return false;}):Promise.resolve(true)
    ]).then(function(res){
      var full=res[0];
      if(!full)throw new Error("Nie udało się pobrać faktury.");
      if(!res[3])throw new Error("Brak pliku OWU na serwerze ("+OWU_URL+").");
      var number=full.number||"";
      return buildInvoicePdfFile(full,res[1]||{}).then(function(invFile){
      var fname=invFile.name;
      var gross=billFmt(full.total_gross);
      var due=full.due_date?String(full.due_date).split("-").reverse().join("."):"";
      var part=billList.length>1?(idx===0?" (zaliczka)":(idx===billList.length-1?" (pozostała część wartości zamówienia)":" (kolejna część wartości zamówienia)")):"";
      // Treść z szablonu "faktura" (Poczta → Szablony)
      var tpl=res[2];
      var daysLate=full.due_date?Math.max(0,Math.floor((Date.now()-new Date(full.due_date+"T23:59:59").getTime())/86400000)):0;
      var vars={numer:number,kwota:gross,czesc:part,
        terminZdanie:reminder
          ?(due?" (termin: <b>"+due+"</b>"+(daysLate>0?", opóźnienie: "+daysLate+" dni":"")+")":"")
          :(due?"Termin płatności: <b>"+due+"</b>.":""),
        sprzedawca:SELLER.shortName||"",podpis:""};
      var body=dropEmptyParas(fillVars(tpl.body,vars));
      setMailErr(null);setMailMsg(null);
      setMailSubject(fillVars(tpl.subject,vars));
      setMailBodyText(body);
      setMailTo((cl&&cl.email)||full.buyer_email||"");
      var atts=[{id:"inv_"+Date.now(),name:fname,size:invFile.size,type:"upload",file:invFile}];
      if(advance)atts.push({id:"owu_"+Date.now(),name:OWU_NAME,size:null,type:"template",url:OWU_URL});
      setMailAttachments(atts);
      setBillMailIdx(idx);
      setBillMailInvId(inv.id);
      setMailKind(reminder?"ponaglenie":"faktura");
      });
    }).catch(function(e){
      setBillErr((e&&e.message)||"Nie udało się przygotować wiadomości.");
    }).finally(function(){setBillMailId(null);});
  }

  // Pierwsza faktura (50% wyceny) wystawiana z karty deala — wybrany podmiot decyduje o VAT
  // (Paulina: stawka domyślna, Damian: zw. z art. 113). Nabywca z klienta, oferta = najnowsza oferta klienta.
  function issueFirstHalf(ent){
    if(!cl||!(firstBasis>0))return;
    // Kwota, od której liczymy fakturę, i skąd pochodzi — ustalone w chwili kliknięcia
    var basisTotal=firstBasis,basisFromSent=firstFromSent;
    setBillBusy(true);setBillErr(null);
    sbApi.getClientOffers(cl.id).catch(function(){return [];}).then(function(offers){
      var o=(offers||[])[0]||null;
      if(o)return o;
      // Brak oferty w tabeli offers (np. wycena poszła mailem albo zapis w tle się nie udał),
      // a klient ma numer wyceny i kwotę: zapisujemy ofertę teraz, żeby faktura miała
      // z czym się powiązać. total_gross = kwota po rabacie/koszcie wizyty (jak podstawa
      // tej faktury), więc ponowny wybór oferty w fakturze daje tę samą kwotę.
      if(!cl.quote_no)return null;
      return sbApi.addOffer({
        client_id:cl.id, number:cl.quote_no, kind:"uproszczona",
        total_gross:basisTotal, valid_until:null, notes:"", discount_amount:0
      }).catch(function(e){console.error("Błąd zapisu oferty:",e);return null;});
    }).then(function(o){
      var s=billSettings||{};
      var exempt=!!(ent&&ent.vat_status==="zwolniony");
      var vr=exempt?-1:(+(s.default_vat)||23);
      var gross=+(basisTotal/2).toFixed(2);
      var item=Object.assign({position:1,name:"Aranżacje okienne",quantity:1,unit:s.default_unit||"szt",vat_rate:vr,pkwiu:""},
        calcLineFromGross(gross,1,vr),{unit_gross:gross});
      var sa=(cl.postal||cl.city)?{addr:cl.addr||"",postal:cl.postal||"",city:cl.city||""}:splitClientAddr(cl.addr);
      var notes=exempt?"Zwolnienie z VAT na podstawie art. 113 ust. 1 ustawy o VAT":"";
      setBillEditor({entity:ent||{},invoice:{
        doc_type:"vat", direction:"sprzedaz", payment_method:s.default_payment_method||"przelew",
        client_id:cl.id, deal_id:d.id, contact_id:cl.contact_id||null,
        offer_id:o?o.id:null, offer_number:o?(o.number||""):"",
        buyer_name:cl.name||"", buyer_nip:cl.nip||"",
        buyer_address:sa.addr||"", buyer_postal:sa.postal||"", buyer_city:sa.city||"",
        buyer_email:cl.email||"",
        entity_id:ent&&ent.id?ent.id:undefined,
        notes:notes, invoice_items:[item]
      },snap:buildQuoteSnapshot(null,basisFromSent)});
    }).finally(function(){setBillBusy(false);});
  }

  // Po wystawieniu w popupie: zamknij edytor i odśwież listę faktur w karcie
  function onBillInvoiceSaved(saved){
    // Pierwsza faktura z karty: zamroź wycenę, z której została wystawiona
    var snap=billEditor&&billEditor.snap;
    if(snap){
      snap.invoice_number=(saved&&saved.number)||null;
      freezeQuote(snap);
    }
    setBillEditor(null);
    loadBill();
  }

  // Znacznik wysyłki na samej fakturze (invoices.sent_at, migracja 0054) — ten sam, który ustawia moduł Faktury
  function markBillInvoiceSent(id){
    if(!id)return;
    var at=new Date().toISOString();
    setBillInvoices(function(prev){return (prev||[]).map(function(x){return x.id===id?Object.assign({},x,{sent_at:at}):x;});});
    sbApi.updateInvoice(id,{sent_at:at}).catch(function(e){console.error("[deal] sent_at (migracja 0054?)",e);});
    // Druga (i kolejne) faktura wysłana klientowi — niezależnie czy mailem z tej karty, czy
    // ręcznym oznaczeniem "Nie wysłano" — odhaczamy też ogólny checkbox "Wysłano fakturę (FV)".
    var idx=billList.findIndex(function(x){return x.id===id;});
    var othersUnsent=billList.some(function(x,i){return i>0&&x.id!==id&&!x.sent_at;});
    if(idx>0&&!othersUnsent)markInvoiceSent();
  }

  // Cofnięcie znacznika wysyłki (invoices.sent_at = null) — np. gdy fakturę zmieniono po wysłaniu
  function unmarkBillInvoiceSent(id){
    if(!id)return;
    setBillInvoices(function(prev){return (prev||[]).map(function(x){return x.id===id?Object.assign({},x,{sent_at:null}):x;});});
    sbApi.updateInvoice(id,{sent_at:null}).catch(function(e){console.error("[deal] cofnięcie sent_at",e);});
    // Stare znaczniki deala też czyścimy, żeby fallback dla zleceń sprzed migracji 0054 nie przywrócił "wysłano"
    var idx=billList.findIndex(function(x){return x.id===id;});
    var patch=idx===0?{advance_sent_at:null}:(idx>0?{invoice_sent:false}:null);
    if(!patch)return;
    if(idx>0)setInvoiceSent(false);
    patch.updated_at=new Date().toISOString();
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){console.error("[deal] cofnięcie znacznika deala",e);});
  }

  // Wysyłka do KSeF z karty deala — ta sama ścieżka co przycisk w szczególe faktury
  function sendBillToKsef(x){
    setBillKsefId(x.id);setBillErr(null);
    ksefApi.openSession(x.entity_id)
      .then(function(sess){return ksefApi.sendInvoice(x.id,sess.accessToken,sess.baseUrl);})
      .then(function(){return loadBill();})
      .catch(function(e){setBillErr("KSeF: "+((e&&e.message)||"błąd wysyłki"));})
      .finally(function(){setBillKsefId(null);});
  }

  // Podgląd faktury w nowej karcie (ten sam generator HTML co PDF/mail) — dostępny
  // niezależnie od tego, czy faktura została już wysłana klientowi.
  function previewBillInvoice(inv){
    setBillErr(null);
    sbApi.getInvoice(inv.id).then(function(full){
      if(!full)throw new Error("Nie udało się pobrać faktury.");
      var html=buildInvoicePDFHtml(full,billSettings||{},null);
      var w=window.open("","_blank");
      if(!w){alert("Zablokowano popup. Zezwól na wyskakujące okna.");return;}
      w.document.write(html);
      w.document.close();
    }).catch(function(e){setBillErr((e&&e.message)||"Nie udało się otworzyć podglądu.");});
  }

  // Edycja już wystawionej faktury z karty deala — zawsze dostępna (także po wysłaniu klientowi / do KSeF),
  // tak samo jak przycisk "Edytuj" w module Faktury. Pobieramy pełny rekord z pozycjami, bo wiersz
  // z listy ich nie zawiera (zapis zastąpiłby pozycje pustą).
  function openBillEdit(inv){
    setBillErr(null);setBillEditId(inv.id);
    sbApi.getInvoice(inv.id).then(function(full){
      if(!full)throw new Error("Nie udało się pobrać faktury.");
      var ent=billEntities.find(function(e){return e.id===full.entity_id;});
      setBillEditor({entity:ent||{},invoice:full});
    }).catch(function(e){setBillErr((e&&e.message)||"Nie udało się otworzyć edycji faktury.");})
      .finally(function(){setBillEditId(null);});
  }

  // Znacznik wysłania faktury końcowej (deals.invoice_sent) — zapis od razu, nie dopiero przy "Zapisz"
  function markInvoiceSent(){
    setInvoiceSent(true);
    var patch={invoice_sent:true,updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Mail został wysłany, ale nie udało się zapisać znacznika wysyłki: "+e.message);});
  }

  // Koszty zlecenia. Blad (np. brak tabeli przed uruchomieniem migracji 0034)
  // nie moze wywalic calego modala — panel po prostu pokazuje komunikat.
  React.useEffect(function(){
    sbApi.getDealCosts(d.id)
      .then(function(rows){setCosts(rows||[]);setCostErr(false);})
      .catch(function(){setCosts([]);setCostErr(true);});
    sbApi.getDealInvoiceCosts(d.id)
      .then(function(rows){setInvCosts(rows||[]);})
      .catch(function(){setInvCosts([]);});
    sbApi.getCostRates()
      .then(function(r){
        setRates(r);
        setRatesDraft({
          sew_quote_pct: r&&r.sew_quote_pct!=null?String(r.sew_quote_pct):"50",
          sew_curtain_mb:r&&r.sew_curtain_mb!=null?String(r.sew_curtain_mb):"",
          sew_roman_m2:  r&&r.sew_roman_m2!=null?String(r.sew_roman_m2):"",
          lining_mb:     r&&r.lining_mb!=null?String(r.lining_mb):"",
          mech_divisor:  r&&r.mech_divisor!=null?String(r.mech_divisor):"2"
        });
      })
      .catch(function(){setRates(null);});
  },[d.id]);

  // ── KOSZT WŁASNY WYLICZONY Z WYCENY ──────────────────────────────────────
  // Przechodzi po wszystkich pozycjach wyceny, zbiera zuzycie z calc().usage
  // i mnozy przez ceny zakupu. To jedyna droga do marzy przy fakturach zbiorczych
  // od Vadaina i szwalni — z samej faktury nie da sie odtworzyc, ile materialu
  // poszlo na ktore zlecenie.
  var calcRates=rates?{
    sewCurtainMb:rates.sew_curtain_mb,
    sewRomanM2:rates.sew_roman_m2,
    liningMb:rates.lining_mb,
    mechDivisor:rates.mech_divisor,
    sewQuotePct:rates.sew_quote_pct
  }:{sewCurtainMb:null,sewRomanM2:null,liningMb:null,mechDivisor:2,sewQuotePct:50};

  var quoteCost=React.useMemo(function(){
    if(!cl||!cl.rooms)return null;
    var acc={fabric:0,lining:0,sewing:0,hardware:0,total:0,missing:{},items:0,fabMb:0,sewMb:0,sewM2:0};
    (cl.rooms||[]).forEach(function(room){
      (room.windows||[]).forEach(function(win){
        (win.products||[]).forEach(function(prod){
          var pfc=(prod.type==="zaslona"||prod.type==="firana")
            ? mg(prod,{panels:getPanelsForProd(prod)}) : prod;
          var res;
          try{ res=calc(pfc); }catch(e){ return; }
          if(!res||!res.usage)return;
          var co=costOf(res.usage,calcRates,getFabricEffective);
          if(!co)return;
          acc.items++;
          acc.fabric+=co.fabric; acc.lining+=co.lining;
          acc.sewing+=co.sewing; acc.hardware+=co.hardware; acc.total+=co.total;
          acc.fabMb+=res.usage.fabMb+res.usage.fab2Mb;
          acc.sewMb+=res.usage.sewMb; acc.sewM2+=res.usage.sewM2;
          (co.missing||[]).forEach(function(m){acc.missing[m]=(acc.missing[m]||0)+1;});
        });
      });
    });
    acc.missingList=Object.keys(acc.missing);
    acc.complete=acc.missingList.length===0;
    return acc.items?acc:null;
  },[cl,rates]);

  function saveRates(){
    var num=function(v){var n=parseFloat(String(v).replace(",","."));return isFinite(n)?n:null;};
    var payload={
      sew_quote_pct:num(ratesDraft.sew_quote_pct)!=null?num(ratesDraft.sew_quote_pct):50,
      sew_curtain_mb:num(ratesDraft.sew_curtain_mb),
      sew_roman_m2:num(ratesDraft.sew_roman_m2),
      lining_mb:num(ratesDraft.lining_mb),
      mech_divisor:num(ratesDraft.mech_divisor)||2
    };
    sbApi.upsertCostRates(payload).then(function(){
      setRates(Object.assign({},rates||{},payload));
      setRatesEdit(false);
    }).catch(function(e){alert("Błąd zapisu stawek: "+e.message);});
  }

  // Koszty fakturowane (netto) z faktur zakupowych przypisanych do tego zlecenia,
  // znormalizowane do tego samego ksztaltu co wiersze deal_costs. Sa READ-ONLY —
  // zrodlem prawdy jest faktura, wiec edycja idzie przez modul Faktury.
  var invCostRows=(invCosts||[]).map(function(iv){
    var supplier=(iv.seller_snapshot&&iv.seller_snapshot.name)||"";
    return {
      id:"inv:"+iv.id,
      kind:guessKindFromSupplier(supplier),
      amount:parseFloat(iv.total_net)||0,
      supplier:supplier,
      installer_name:"",
      paid_at:iv.issue_date||null,
      fromInvoice:true,
      invoiceNumber:iv.number||"",
      unpaid:iv.payment_status!=="paid"
    };
  });

  // Suma kosztow + marza wzgledem wartosci wyceny dla klienta (clientTotal).
  // clientTotal jest kwota BRUTTO z wyceny — marza jest wiec orientacyjna,
  // do czasu az zlecenia beda spinane z faktura sprzedazowa.
  // Reczne wpisy (wyplaty montazystow, gotowka) + koszty z faktur w jednej liscie.
  var allCostRows=invCostRows.concat(costs||[]);
  var costsTotal=allCostRows.reduce(function(a,x){return a+(parseFloat(x.amount)||0);},0);
  var costsByKind=allCostRows.reduce(function(a,x){
    a[x.kind]=(a[x.kind]||0)+(parseFloat(x.amount)||0);
    return a;
  },{});
  var marzaVal=clientTotal-costsTotal;
  var marzaPct=clientTotal>0?Math.round(marzaVal/clientTotal*100):0;

  function addCost(){
    var amt=parseFloat(String(costDraft.amount).replace(",","."));
    if(!amt||amt<=0){alert("Podaj kwotę kosztu.");return;}
    setCostBusy(true);
    var row={
      deal_id:d.id,
      kind:costDraft.kind,
      amount:amt,
      supplier:costDraft.supplier||"",
      installer_name:costDraft.kind==="montaz"?(costDraft.installer_name||""):"",
      paid_at:costDraft.paid_at||null,
      planned_delivery:costDraft.planned_delivery||null,
      actual_delivery:costDraft.actual_delivery||null,
      note:costDraft.note||""
    };
    sbApi.addDealCost(row).then(function(saved){
      setCosts(function(prev){return prev.concat([saved||row]);});
      setCostDraft({kind:costDraft.kind,amount:"",supplier:"",installer_name:"",paid_at:"",planned_delivery:"",actual_delivery:"",note:""});
      setCostBusy(false);
    }).catch(function(e){alert("Błąd zapisu kosztu: "+e.message);setCostBusy(false);});
  }

  function deleteCost(id){
    if(!confirm("Usunąć ten koszt?"))return;
    sbApi.deleteDealCost(id).then(function(){
      setCosts(function(prev){return prev.filter(function(x){return x.id!==id;});});
    }).catch(function(e){alert("Błąd: "+e.message);});
  }

  // Szablony maili "Opinia - swobodna" i "Instrukcja prania i czyszczenia" — do wysyłki z karty deala,
  // analogicznie do wysyłki faktury z modułu Faktury.
  React.useEffect(function(){
    sbApi.getMailTemplates().then(function(rows){
      // Normalizacja: małe litery, pojedyncze spacje, wszystkie warianty myślnika (-, –, —) ujednolicone na "-"
      var norm=function(s){return String(s||"").trim().toLowerCase().replace(/[\u2010-\u2015]/g,"-").replace(/\s*-\s*/g," - ").replace(/\s+/g," ").trim();};
      var byLabel=function(lbl){var n=norm(lbl);return (rows||[]).find(function(r){return norm(r.label)===n;})||null;};
      // Po template_id (stałe, migracja 0057); po nazwie tylko jako awaryjne dopasowanie starych wierszy
      var byId=function(id){return (rows||[]).find(function(r){return r.template_id===id;})||null;};
      // Brak wiersza w bazie (migracja 0085 jeszcze nie uruchomiona) → domyślna treść z mailTemplates.js
      setMailTpls({
        opinia:byId("opinia")||byLabel("Opinia - swobodna")||byLabel("Prośba o opinię")||SYSTEM_TEMPLATES.opinia,
        instrukcja:byId("instrukcja_prania")||byLabel("Instrukcja prania i czyszczenia")||SYSTEM_TEMPLATES.instrukcja_prania
      });
    }).catch(function(){setMailTpls({opinia:SYSTEM_TEMPLATES.opinia,instrukcja:SYSTEM_TEMPLATES.instrukcja_prania});});
  },[]);

  function save(){
    setBusy(true);
    var patch={
      notes:notes,
      visit_date:dealDateFromInput(visitDate),
      visit_done:visitDone,
      delivery_date:dealDateFromInput(delivDate),
      install_done:installDone,
      installer_name:installerName||null,
      installer_calendar_id:installerCalId||null,
      delivery_date2:dealDateFromInput(delivDate2),
      installer_name2:installerName2||null,
      installer_calendar_id2:installerCalId2||null,
      install_label2:installLabel2||null,
      acquisition:(acquisition||"").trim()||null,
      sewing_house:sewingHouse||null,
      sewing_sent_date:sewingSentDate||null,
      sewing_term:sewingTerm||null,
      review_sent:reviewSent,
      invoice_sent:invoiceSent,
      washing_sent:washingSent,
      updated_at:new Date().toISOString()
    };
    sbApi.updateDeal(d.id,patch).then(function(){
      // Zmiana montażysty/terminu → dosyłamy kalendarz montażysty (zanim karta się zamknie)
      return syncDealDatesToGcal(["visit_date","delivery_date","delivery_date2"]);
    }).then(function(){
      p.onSave(patch);
      setBusy(false);
      p.onClose();
    }).catch(function(e){alert("Błąd: "+e.message);setBusy(false);});
  }

  // Termin ustawiony z karty deala musi trafić do bazy OD RAZU — wcześniej
  // zapisywał się tylko w stanie lokalnym i znikał, jeśli karta została zamknięta
  // bez kliknięcia „Zapisz” (przez co nie pojawiał się też na kafelku w CRM).
  function persistDealDuration(field,min){
    if(!(min>0))return;
    var patch={};
    patch[field]=min;
    sbApi.updateDeal(d.id,patch)
      .then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){console.warn("[deal] czas trwania nie zapisany",e&&e.message);});
  }
  // skipGcal: termin właśnie trafił do Google oknem „Dodaj do kalendarza” — nie synchronizujemy drugi raz.
  function persistDealDate(field,val,setter,skipGcal){
    if(setter)setter(val);
    // Natywny picker <input type="datetime-local"> wywołuje onChange przy KAŻDEJ
    // zmianie w kalendarzyku (także przy przewijaniu miesięcy), więc zapis leci
    // dopiero z onBlur/Enter. Tu dodatkowo ucinamy powtórzenia tej samej wartości.
    var prev=persistedDatesRef.current[field];
    if(prev===undefined)prev=DEAL_DATE_FIELDS.indexOf(field)>=0?dealDateToInput(d[field]):(d[field]?String(d[field]).slice(0,16):"");
    if(prev===(val||"")) return;
    persistedDatesRef.current[field]=val||"";
    var patch={};
    patch[field]=DEAL_DATE_FIELDS.indexOf(field)>=0?dealDateFromInput(val):(val||null);
    patch.updated_at=new Date().toISOString();
    sbApi.updateDeal(d.id,patch)
      .then(function(){
        console.log("[deal] zapisano termin",d.id,patch);
        if(p.onPatch)p.onPatch(patch);
        // Każdy termin z karty deala ma być widoczny w Google Calendar
        if(!skipGcal&&val&&DEAL_DATE_FIELDS.indexOf(field)>=0){
          var ov={};ov[field]=val;
          syncDealDatesToGcal([field],ov);
        }
      })
      .catch(function(e){alert("Termin zapisany w kalendarzu, ale nie udało się zapisać go w dealu: "+e.message);});
  }

  // Wysyła terminy deala do Google: kalendarz główny + kalendarz wybranego montażysty.
  // Gdy wybrano montażystę, a nie ma jego kalendarza na liście — głośno ostrzega.
  function syncDealDatesToGcal(fields,overrides){
    if(!gcalToken||!calList.length)return Promise.resolve();
    var snap=Object.assign({},d,{
      visit_date:visitDate||null,delivery_date:delivDate||null,delivery_date2:delivDate2||null,
      installer_name:installerName||null,installer_name2:installerName2||null,
      installer_calendar_id:installerCalId||null,installer_calendar_id2:installerCalId2||null,
      install_label2:installLabel2||null
    },overrides||{});
    var gctx={montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);},token:gcalToken,getFresh:function(){return gcalGetToken().then(function(t){setGcalToken(t);return t;});}};
    var missing=[];
    return fields.reduce(function(chain,f){
      if(!snap[f])return chain;
      return chain.then(function(){
        return syncDealDateToGcal(gctx,snap,cl,f,calList).then(function(r){
          if(r&&r.missingInstaller&&missing.indexOf(r.missingInstaller)<0)missing.push(r.missingInstaller);
        });
      });
    },Promise.resolve()).then(function(){
      if(missing.length)alert("Termin dodany do kalendarza głównego, ale nie znaleziono w Google kalendarza montażysty: "+missing.join(", ")+".\nMontażysta nie zobaczy tego terminu, dopóki kalendarz o takiej nazwie nie będzie dostępny dla tego konta (z prawem zapisu).");
    }).catch(function(e){
      console.warn("[gcal] synchronizacja terminu nie powiodła się",e);
      alert("Termin zapisany w CRM, ale nie udało się dodać go do Google Calendar: "+((e&&e.message)||"błąd"));
    });
  }

  // Kroki zamówienia (osprzęt / tkanina / szycie) — w CRM przez toggleOrder z tablicy (auto-przejście
  // do Realizacji); w widoku bez tablicy (np. kalendarz) zapis bezpośredni z tym samym przeskokiem.
  function toggleOrderStep(field){
    if(p.onToggleOrder){p.onToggleOrder(field);return;}
    var patch={updated_at:new Date().toISOString()};
    patch[field]=!d[field];
    var next=Object.assign({},d,patch);
    if(d.stage==="zamowienie"&&ORDER_STEPS.every(function(s){return !!next[s.field];}))patch.stage="realizacja";
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Błąd zapisu: "+e.message);});
  }

  // Przygotowuje mail "faktura zaliczkowa + OWU": pobiera fakturę wraz z pozycjami, buduje jej HTML
  // (ten sam generator co w module Faktury) i dołącza plik OWU z public/mail-att/.
  function openAdvanceMail(){
    var inv=advInvoices.find(function(x){return String(x.id)===String(advInvoiceId);});
    if(!inv){setAdvErr("Wybierz fakturę do wysłania.");return;}
    setAdvBusy(true);setAdvErr(null);
    Promise.all([
      sbApi.getInvoice(inv.id),
      sbApi.getInvoiceSettings().catch(function(){return null;}),
      // brak pliku OWU nie może przejść po cichu (załączniki szablonu są best-effort) — sprawdzamy z góry;
      // hosting potrafi zwrócić index.html zamiast 404, więc sprawdzamy też typ zawartości
      fetch(OWU_URL,{cache:"no-store"}).then(function(r){
        return r.ok&&/pdf/i.test(r.headers.get("content-type")||"");
      }).catch(function(){return false;}),
      loadSystemTemplate("faktura_zaliczkowa")
    ]).then(function(res){
      var full=res[0];
      if(!full)throw new Error("Nie udało się pobrać faktury.");
      if(!res[2])throw new Error("Brak pliku OWU na serwerze ("+OWU_URL+").");
      var number=full.number||"";
      return buildInvoicePdfFile(full,res[1]||{}).then(function(invFile){
      var fname=invFile.name;
      var gross=(+full.total_gross||0).toLocaleString("pl-PL",{minimumFractionDigits:2,maximumFractionDigits:2})+" zł";
      // Treść z szablonu "faktura_zaliczkowa" (Poczta → Szablony)
      var tpl=res[3];
      var vars={numer:number,kwota:gross,podpis:""};
      var body=dropEmptyParas(fillVars(tpl.body,vars));
      setMailErr(null);setMailMsg(null);
      setMailSubject(fillVars(tpl.subject,vars));
      setMailBodyText(body);
      setMailTo((cl&&cl.email)||"");
      setMailAttachments([
        {id:"adv_inv_"+Date.now(),name:fname,size:invFile.size,type:"upload",file:invFile},
        {id:"adv_owu_"+Date.now(),name:OWU_NAME,size:null,type:"template",url:OWU_URL}
      ]);
      setMailKind("zaliczka");
      });
    }).catch(function(e){
      setAdvErr((e&&e.message)||"Nie udało się przygotować wiadomości.");
    }).finally(function(){setAdvBusy(false);});
  }

  // Mail z opinią / instrukcją prania wysłany → ptaszek zapisujemy w bazie od razu. Wcześniej zmieniał się
  // tylko stan karty i znikał, jeśli karta została zamknięta bez „Zapisz zmiany”.
  // Używane też przez ręczne odhaczanie w sekcji „Obsługa posprzedażowa” (val = true/false).
  function markFlagSent(field,setter,val){
    if(val===undefined)val=true;
    setter(val);
    var patch={updated_at:new Date().toISOString()};
    patch[field]=!!val;
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){
        setter(!val); // zapis się nie udał — cofamy ptaszek, żeby nie udawał zapisanego
        alert("Nie udało się zapisać znacznika: "+e.message);
      });
  }

  // Znacznik wysłania maila z fakturą zaliczkową (deals.advance_sent_at, migracja 0053)
  function markAdvanceSent(){
    var patch={advance_sent_at:new Date().toISOString(),updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Mail został wysłany, ale nie udało się zapisać znacznika wysyłki (czy uruchomiona migracja 0053?): "+e.message);});
  }

  function deleteAttach(id){
    sbApi.deleteAttachment(id).then(function(){
      setAttachments(function(a){return a.filter(function(x){return x.id!==id;});});
    });
  }

  function uploadFile(file){
    setUploading(true);
    var path="deals/"+d.id+"/"+Date.now()+"_"+file.name.replace(/\s/g,"_");
    var uploadUrl=SB_URL+"/storage/v1/object/deal-attachments/"+path;
    fetch(uploadUrl,{
      method:"POST",
      headers:{"apikey":SB_KEY,"Authorization":"Bearer "+SB_KEY,"Content-Type":file.type,"x-upsert":"true"},
      body:file
    }).then(function(r){
      if(!r.ok)return r.text().then(function(t){throw new Error(t);});
      var publicUrl=SB_URL+"/storage/v1/object/public/deal-attachments/"+path;
      return sbApi.addAttachment(d.id,publicUrl,file.name);
    }).then(function(res){
      var att=res&&res[0]?res[0]:{id:Date.now(),url:"",name:file.name};
      setAttachments(function(a){return a.concat([att]);});
      setUploading(false);
    }).catch(function(e){alert("Błąd uploadu: "+e.message);setUploading(false);});
  }

  // Otwiera modal z podglądem/edycją treści maila wg szablonu z bazy (Opinia / Instrukcja prania)
  function openMailTplModal(kind){
    if(!cl)return;
    var tpl=mailTpls&&mailTpls[kind];
    if(!tpl){
      alert("Brak szablonu \""+(kind==="opinia"?"Prośba o opinię":"Instrukcja prania i czyszczenia")+"\" w bazie (zakładka Mail → Szablony).");
      return;
    }
    setMailErr(null);setMailMsg(null);
    var filled=fillTemplate({subject:tpl.subject||"",body:tpl.body||""},cl);
    setMailSubject(filled.subject);
    setMailBodyText(filled.body);
    setMailTo(cl.email||"");
    // Domyślne załączniki = pliki stałe przypięte do szablonu (Storage) — użytkownik może je usunąć / dodać własne
    var tplFiles=(tpl.template_files||[]).map(function(f,idx){
      return {id:"tplf_"+idx+"_"+Date.now(),name:f.name,size:f.size||null,type:"template",url:f.url};
    });
    setMailAttachments(tplFiles);
    setMailKind(kind);
  }

  // Mail "potwierdzenie wpłaty + start realizacji": kwota i numer z ostatniej opłaconej faktury zlecenia,
  // termin: liczba tygodni wybierana w oknie maila (domyślnie 6) albo data z deadline'u karty ("deadline")
  function paymentStartVars(tpl,weeks){
    var paidInv=billList.filter(function(x){return billPaidAmount(x)>0;}).pop();
    var wplata=paidInv?" "+billFmt(billPaidAmount(paidInv))+(paidInv.number?" (faktura nr "+paidInv.number+")":""):"";
    var useDeadline=weeks==="deadline"&&deadline;
    var n=parseInt(weeks,10)||REALIZATION_WEEKS_DEFAULT;
    return {wplata:wplata,
      terminZdanie:useDeadline?"Planowany termin realizacji: <b>"+fmtDate(deadline)+"</b>."
        :"Czas realizacji wynosi ok. "+n+(n===1?" tygodnia":" tygodni")+" od momentu zaksięgowania wpłaty."};
  }
  function fillPaymentStartMail(tpl,weeks){
    var vars=paymentStartVars(tpl,weeks);
    setMailSubject(fillVars(tpl.subject,vars));
    setMailBodyText(dropEmptyParas(fillVars(tpl.body,vars)));
  }
  // Faktura EKO klienta (ta sama reguła co przy wysyłce zamówienia z podglądu: niezanulowana faktura
  // sprzedażowa EKO). Gdy nie da się sprawdzić w bazie, patrzymy na faktury zlecenia z karty.
  function clientHasEkoInvoice(){
    return sbApi.hasEkoInvoice(cl.id).catch(function(){
      return billList.some(function(x){return x.doc_type==="eko"&&x.status!=="cancelled";});
    });
  }
  // Zamówienie (bez kwot) jako PDF — ten sam dokument co "Zamówienie — podgląd" w Podsumowaniu:
  // zapisany szkic (ręczne poprawki wierszy i uwagi), a gdy wycena zmieniła się od zapisu — wiersze z bieżącej wyceny.
  function buildOrderPdfFile(){
    var baseRows=buildOfferDetailRows(cl);
    if(!baseRows.length)return Promise.reject(new Error("Brak wycenionych produktów — nie ma z czego zrobić zamówienia."));
    var draft=cl.offer_draft;
    var unchanged=draft&&draft.rows&&JSON.stringify(draft.baseRows)===JSON.stringify(baseRows);
    var vu=draft&&draft.validUntil?new Date(draft.validUntil):null;
    var html=buildOfferPDFHtmlFromRows(cl,unchanged?draft.rows:baseRows,0,(draft&&draft.notes)||"",(vu&&!isNaN(vu))?vu:null,0,0);
    if(!html)return Promise.reject(new Error("Brak wycenionych produktów — nie ma z czego zrobić zamówienia."));
    return htmlToPdfBase64(html).then(function(b64){
      var bin=atob(b64),bytes=new Uint8Array(bin.length);
      for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
      return new File([bytes],"Zamówienie - "+(cl.name||"klient")+".pdf",{type:"application/pdf"});
    });
  }
  function openEkoStartMail(){
    setPayPrepBusy(true);
    Promise.all([
      loadSystemTemplate("eko_start"),
      buildOrderPdfFile(),
      // brak pliku OWU nie może przejść po cichu (załączniki szablonu są best-effort); hosting potrafi
      // zwrócić index.html zamiast 404, więc sprawdzamy też typ zawartości
      fetch(OWU_URL,{cache:"no-store"}).then(function(r){
        return r.ok&&/pdf/i.test(r.headers.get("content-type")||"");
      }).catch(function(){return false;})
    ]).then(function(res){
      if(!res[2])throw new Error("Brak pliku OWU na serwerze ("+OWU_URL+").");
      var tpl=res[0],orderFile=res[1];
      payTplRef.current=null;
      setPayEko(true);
      setMailErr(null);setMailMsg(null);
      setMailSubject(tpl.subject);
      setMailBodyText(dropEmptyParas(tpl.body));
      setMailTo(cl.email||"");
      var ts=Date.now();
      setMailAttachments([
        {id:"eko_order_"+ts,name:orderFile.name,size:orderFile.size,type:"upload",file:orderFile},
        {id:"eko_owu_"+ts,name:OWU_NAME,size:null,type:"template",url:OWU_URL}
      ]);
      setMailKind("wplata_start");
    }).catch(function(e){
      alert("Nie udało się przygotować maila z zamówieniem: "+((e&&e.message)||e));
    }).finally(function(){setPayPrepBusy(false);});
  }
  function openPaymentStartMail(){
    if(!cl||payPrepBusy)return;
    setMailBusy(false);
    setPayPrepBusy(true);
    clientHasEkoInvoice().then(function(eko){
      setPayPrepBusy(false);
      if(eko)return openEkoStartMail();
      return loadSystemTemplate("wplata_start").then(function(tpl){
        payTplRef.current=tpl;
        setPayEko(false);
        var weeks=readRealizationWeeks();
        setMailWeeks(weeks);
        setMailErr(null);setMailMsg(null);
        fillPaymentStartMail(tpl,weeks);
        setMailTo(cl.email||"");
        setMailAttachments([]);
        setMailKind("wplata_start");
      });
    });
  }
  // Zmiana liczby tygodni odtwarza treść maila z szablonu (nadpisuje ręczne zmiany w treści)
  function changePaymentWeeks(v){
    var weeks=v==="deadline"?"deadline":parseInt(v,10);
    setMailWeeks(weeks);
    if(weeks!=="deadline")saveRealizationWeeks(weeks);
    if(payTplRef.current)fillPaymentStartMail(payTplRef.current,weeks);
  }

  // Znacznik wysłania potwierdzenia wpłaty i startu realizacji (deals.payment_confirm_sent_at, migracja 0067)
  function markPaymentStartSent(val){
    var patch={payment_confirm_sent_at:val,updated_at:new Date().toISOString()};
    sbApi.updateDeal(d.id,patch).then(function(){if(p.onPatch)p.onPatch(patch);})
      .catch(function(e){alert("Nie udało się zapisać znacznika wysyłki (czy uruchomiona migracja 0067?): "+e.message);});
  }

  // Dodaje plik wybrany ręcznie przez użytkownika (wysyłany bezpośrednio z File, bez uploadu do Storage)
  function addManualAttachment(file){
    if(!file)return;
    setMailAttachments(function(prev){return prev.concat([{id:"up_"+Date.now(),name:file.name,size:file.size,type:"upload",file:file}]);});
  }
  function removeMailAttachment(attId){
    setMailAttachments(function(prev){return prev.filter(function(a){return a.id!==attId;});});
  }

  // Zamienia listę załączników modala (template/upload) na format Microsoft Graph fileAttachment.
  // Pliki szablonu pobiera z Storage (URL), pliki dodane ręcznie czyta bezpośrednio z obiektu File.
  function buildGraphAttachments(list){
    var proms=(list||[]).map(function(att){
      if(att.type==="upload"&&att.file){
        return att.file.arrayBuffer().then(function(ab){
          var bytes=new Uint8Array(ab),binary="";
          for(var i=0;i<bytes.byteLength;i++)binary+=String.fromCharCode(bytes[i]);
          return {"@odata.type":"#microsoft.graph.fileAttachment",name:att.name,
            contentType:att.file.type||"application/octet-stream",contentBytes:btoa(binary)};
        }).catch(function(){return null;});
      }
      if(att.type==="template"&&att.url){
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
        }).catch(function(e){console.error("Template file fetch error:",e);return null;}); // best-effort — nie blokuj wysyłki
      }
      return Promise.resolve(null);
    });
    return Promise.all(proms).then(function(arr){return arr.filter(Boolean);});
  }

  // Wysyła mail (opinia / instrukcja prania) bezpośrednio z aplikacji przez podłączoną skrzynkę (Outlook lub Gmail)
  // (Microsoft Graph), analogicznie do wysyłki faktury w module Faktury. Wymaga wcześniejszego
  // zalogowania w zakładce Poczta — tu tylko odświeżamy token w tle (silent).
  function sendTplEmail(){
    if(!mailKind)return;
    var toList=String(mailTo||"").split(/[,;]/).map(function(s){return s.trim();}).filter(Boolean);
    if(!toList.length){setMailErr("Podaj adres e-mail odbiorcy.");return;}
    setMailBusy(true);setMailErr(null);setMailMsg(null);
    var tokenRef=null,sigRef=null;
    mailGetActiveAccount().then(function(acc){
      if(!acc){
        var e=new Error("Zaloguj si\u0119 do poczty (zak\u0142adka Poczta), a potem spr\u00f3buj ponownie.");
        e.code="MS_NO_ACCOUNT"; throw e;
      }
      return loadMailSignature(acc);
    }).then(function(sig){
      sigRef=sig;
      return mailGetToken();
    }).then(function(token){
      tokenRef=token;
      return Promise.all([buildGraphAttachments(mailAttachments),signatureAttachment(sigRef)]);
    }).then(function(res){
      var graphAtts=res[0].slice();
      if(res[1])graphAtts.push(res[1]);
      // Podpis z Poczta \u2192 Ustawienia doklejany do ka\u017cdego maila
      var message={
        subject:mailSubject||"",
        body:{contentType:"HTML",content:appendSignature(mailBodyText||"",sigRef)},
        toRecipients:toList.map(function(addr){return {emailAddress:{address:addr}};})
      };
      if(graphAtts.length)message.attachments=graphAtts;
      return mailFetch("https://graph.microsoft.com/v1.0/me/sendMail",{
        method:"POST",
        headers:{"Authorization":"Bearer "+tokenRef,"Content-Type":"application/json"},
        body:JSON.stringify({message:message,saveToSentItems:true})
      });
    }).then(function(r){
      if(!r.ok){
        return r.json().catch(function(){return{};}).then(function(e){
          throw new Error(e.error&&e.error.message?e.error.message:"B\u0142\u0105d wysy\u0142ki ("+r.status+")");
        });
      }
      if(mailKind==="opinia")markFlagSent("review_sent",setReviewSent);
      else if(mailKind==="instrukcja")markFlagSent("washing_sent",setWashingSent);
      else if(mailKind==="zaliczka")markAdvanceSent();
      else if(mailKind==="wplata_start")markPaymentStartSent(new Date().toISOString());
      else if(mailKind==="faktura"){if(billMailIdx===0)markAdvanceSent();markBillInvoiceSent(billMailInvId);}
      setMailMsg("\u2705 Wiadomo\u015b\u0107 wys\u0142ana na "+toList.join(", "));
      setMailKind(null);
    }).catch(function(e){
      if(e&&e.code==="MS_NO_ACCOUNT")setMailErr(e.message);
      else if(e&&e.code==="MS_INTERACTION_REQUIRED")setMailErr("Sesja poczty wygas\u0142a \u2014 zaloguj si\u0119 ponownie w zak\u0142adce Poczta.");
      else setMailErr((e&&e.message)||"B\u0142\u0105d wysy\u0142ki");
    }).finally(function(){setMailBusy(false);});
  }

  function addToGcal(title,dateStr,calIdOvr,onSave,dateField){
    if(!gcalToken){alert("Zaloguj si\u0119 najpierw do Google Calendar.");return;}
    if(!calList.length){alert("Brak dost\u0119pnych kalendarzy.");return;}
    var pad=function(n){return String(n).padStart(2,"0");};
    var baseDate=dateStr?new Date(dateStr):new Date();
    var dateVal=baseDate.getFullYear()+"-"+pad(baseDate.getMonth()+1)+"-"+pad(baseDate.getDate());
    // Czy użytkownik wybrał godzinę inną niż północ
    var hasTime=dateStr&&dateStr.includes("T")&&!dateStr.endsWith("T00:00")&&!dateStr.endsWith("T00:00:00");
    var hh=hasTime?pad(baseDate.getHours()):"09";
    var mm=hasTime?pad(baseDate.getMinutes()):"00";
    // Domyślny czas trwania: pomiar 1 h, montaż (i Termin 2) 3 h
    var durMin=/pomiar/i.test(title||"")?60:180;
    var endMinTot=Math.min(parseInt(hh,10)*60+parseInt(mm,10)+durMin,23*60+45);
    var endHH=pad(Math.floor(endMinTot/60));
    var endMM=pad(endMinTot%60);
    // Auto-dopasuj kalendarz montazysta po nazwie
    var autoCalId=(function(){
      if(calIdOvr)return calIdOvr;
      var snapD={installer_name:installerName,installer_name2:installerName2,installer_calendar_id:installerCalId,installer_calendar_id2:installerCalId2};
      var iid=installerCalendarId(snapD,dateField,calList);
      if(iid)return iid;
      // Terminy deala inne niż montaż (np. Pomiar) idą do kalendarza głównego — tak samo jak w automatycznej
      // synchronizacji terminów (gcalDealSync). Wcześniej okno wrzucało Pomiar do kalendarza montażysty,
      // a synchronizacja dokładała drugi wpis w głównym (duplikat bez uwagi).
      if(!dateField){
        if(installerName){
          var matched=calList.find(function(c){return c.summary&&c.summary.toLowerCase().indexOf(installerName.toLowerCase())>=0;});
          if(matched)return matched.id;
        }
      }
      return (calList.find(function(c){return c.primary;})||calList[0]||{}).id||"primary";
    })();
    var calId=autoCalId;
    var wantInst=installerNameFor({installer_name:installerName,installer_name2:installerName2},dateField);
    var primaryId=(calList.find(function(c){return c.primary;})||calList[0]||{}).id||"primary";
    var missingInstaller=wantInst&&autoCalId===primaryId&&!calList.some(function(c){return c.id===autoCalId&&c.summary&&c.summary.toLowerCase().indexOf(wantInst.toLowerCase())>=0;})?wantInst:null;
    var isInstallDate=dateField==='delivery_date'||dateField==='delivery_date2'||(!dateField&&!/pomiar|follow/i.test(title||''));
    setGcalDraft({withMontaz:!!cl&&isInstallDate,canMontaz:!!cl&&isInstallDate,title:title,date:dateVal,timeFrom:hh+":"+mm,timeTo:endHH+":"+endMM,durMin:durMin,addPrimary:false,note:"",calId:calId,saving:false,onSave:onSave||null,pdKey:dateField?dealKey(d.id,dateField):null,missingInstaller:missingInstaller});
  }

  function submitGcalDraft(){
    var dft=gcalDraft;
    if(!dft||dft.saving)return;
    if(!dft.date){alert("Podaj datę.");return;}
    setGcalDraft(function(d){return Object.assign({},d,{saving:true});});
    var pad=function(n){return String(n).padStart(2,"0");};
    var tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
    var startDt=new Date(dft.date+"T"+dft.timeFrom+":00");
    var endDt=new Date(dft.date+"T"+dft.timeTo+":00");
    if(endDt<=startDt)endDt=new Date(startDt.getTime()+60*60*1000);
    function fmtLocal(dt){return dt.getFullYear()+"-"+pad(dt.getMonth()+1)+"-"+pad(dt.getDate())+"T"+pad(dt.getHours())+":"+pad(dt.getMinutes())+":00";}
    var clData=cl||null;
    var clAddr=clData?[clData.addr,[clData.postal,clData.city].filter(Boolean).join(" ")].filter(Boolean).join(", "):"";
    var descParts=[];
    if(clData&&clData.name)descParts.push("Klient: "+clData.name);
    if(clAddr)descParts.push("Adres: "+clAddr);
    if(clData&&clData.phone)descParts.push("Tel: "+clData.phone);
    if(dft.note)descParts.push(dft.note);
    var eventBody={
      summary:dft.title+(clData?" — "+clData.name:""),
      description:descParts.join("\n"),
      location:clAddr||undefined,
      start:{dateTime:fmtLocal(startDt),timeZone:tz},
      end:{dateTime:fmtLocal(endDt),timeZone:tz}
    };
    // Znacznik deala — kalendarz wie, że to wydarzenie jest odpowiednikiem terminu z CRM
    if(dft.pdKey)eventBody.extendedProperties={"private":{pdKey:dft.pdKey}};
    var primaryCal=(calList.find(function(c){return c.primary;})||calList[0]||{}).id||"primary";
    var targets=[dft.calId];
    // Kalendarz główny (Pauliny) — tylko gdy zaznaczone; gdy jedzie sam montażysta, można odhaczyć
    if(dft.calId!==primaryCal&&dft.addPrimary===true)targets.push(primaryCal);
    function postToCalendar(calId,tok){
      return fetch("https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(calId)+"/events",{
        method:"POST",
        headers:{"Authorization":"Bearer "+tok,"Content-Type":"application/json"},
        body:JSON.stringify(eventBody)
      }).then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return postToCalendar(calId,fresh);});}
        if(!r.ok)return r.text().then(function(t){throw new Error(t);});
        return r.json();
      });
    }
    var toMinD=function(t){var a=String(t||"").split(":");return parseInt(a[0],10)*60+parseInt(a[1]||"0",10);};
    var parsedKey=dft.pdKey?parseDealKey(dft.pdKey):null;
    // Termin deala: ta sama ścieżka co automatyczna synchronizacja (upsert po pdKey) — wydarzenie jest
    // tworzone albo uzupełniane, nigdy dublowane, a uwaga trafia do opisu także istniejącego wpisu.
    if(parsedKey&&DEAL_DATE_FIELDS.indexOf(parsedKey.field)>=0){
      var snap=Object.assign({},d,{
        installer_name:installerName||null,installer_name2:installerName2||null,
        installer_calendar_id:installerCalId||null,installer_calendar_id2:installerCalId2||null,
        install_label2:installLabel2||null
      });
      snap[parsedKey.field]=dft.date+"T"+dft.timeFrom;
      var gctx={montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);},token:gcalToken,getFresh:function(){return gcalGetToken().then(function(t){setGcalToken(t);return t;});}};
      syncDealDateToGcal(gctx,snap,clData,parsedKey.field,calList,{
        targets:targets,note:dft.note||"",forceDur:true,forceDesc:!!dft.note,
        durMin:Math.max(toMinD(dft.timeTo)-toMinD(dft.timeFrom),15),
        noMontazLink:dft.withMontaz===false
      }).then(function(){
        var dtStr0=dft.date+"T"+dft.timeFrom;
        if(dft.onSave)dft.onSave(dtStr0,Math.max(toMinD(dft.timeTo)-toMinD(dft.timeFrom),0));
        setGcalDraft(null);
        alert("Dodano do kalendarza! ✅"+(targets.length>1?" ("+targets.length+" kalendarze)":""));
      }).catch(function(e){
        setGcalDraft(function(x){return Object.assign({},x,{saving:false});});
        alert("Błąd GCal: "+e.message);
      });
      return;
    }
    // Link do listy „Do montażu” dla montażysty (migracja 0075) — gdy się nie uda, wydarzenie i tak powstaje
    var linkP=(dft.withMontaz&&clData)?montazLinkOrNull(clData,d.id):Promise.resolve(null);
    linkP.then(function(url){
        if(url)eventBody.description=(eventBody.description?eventBody.description+"\n":"")+"Do montażu (lista dla montażysty): "+url;
        return Promise.all(targets.map(function(cid){return postToCalendar(cid,gcalToken);}));
      })
      .then(function(){
        var dtStr=dft.date+"T"+dft.timeFrom;
        var toMin=function(t){var a=String(t||"").split(":");return parseInt(a[0],10)*60+parseInt(a[1]||"0",10);};
        if(dft.onSave)dft.onSave(dtStr,Math.max(toMin(dft.timeTo)-toMin(dft.timeFrom),0));
        setGcalDraft(null);
        var msg="Dodano do kalendarza! ✅"+(targets.length>1?" ("+targets.length+" kalendarze)":"");
        alert(msg);
      })
      .catch(function(e){
        setGcalDraft(function(d){return Object.assign({},d,{saving:false});});
        alert("Błąd GCal: "+e.message);
      });
  }

  var INP={padding:"10px 12px",fontSize:13,border:"1px solid var(--bd2)",borderRadius:9,background:"var(--bg)",color:"var(--t1)",width:"100%",boxSizing:"border-box",outline:"none"};

  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:"12px"}},
    ce("div",{style:{background:"var(--bg)",width:"100%",maxWidth:"none",borderRadius:18,maxHeight:"96vh",overflowY:"auto",boxShadow:"0 24px 64px rgba(0,0,0,0.25)"}},

      ce("div",{style:{
        background:"radial-gradient(ellipse at 75% 30%,var(--hero-glow-1) 0%,transparent 65%),radial-gradient(ellipse at 15% 90%,var(--hero-glow-2) 0%,transparent 55%),var(--hero-gradient)",
        borderBottom:"3px solid var(--violet)",
        padding:"20px 22px 18px",borderRadius:"18px 18px 0 0",position:"relative"
      }},
        ce("button",{onClick:p.onClose,style:{position:"absolute",top:14,right:16,border:"none",background:"rgba(255,255,255,0.2)",color:"#fff",borderRadius:8,width:30,height:30,fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1}},"×"),
        ce("div",{style:{fontSize:11,letterSpacing:"0.12em",textTransform:"uppercase",color:"rgba(255,255,255,0.7)",marginBottom:4}},"KARTA DEALA"),
        ce("div",{style:{fontSize:22,fontWeight:700,color:"#fff",marginBottom:2}},clientName),
        cl&&(cl.phone||cl.email||cl.addr||cl.street||cl.city||cl.postal)
          ?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:8,marginTop:6}},
              cl.phone?ce("a",{href:"tel:"+cl.phone.replace(/\s+/g,""),style:{display:"flex",alignItems:"center",gap:5,fontSize:12,color:"#fff",textDecoration:"none",background:"rgba(255,255,255,0.16)",border:"1px solid rgba(255,255,255,0.25)",borderRadius:20,padding:"4px 11px",whiteSpace:"nowrap"}},"📞 ",cl.phone):null,
              cl.email?ce("a",{href:"mailto:"+cl.email,style:{display:"flex",alignItems:"center",gap:5,fontSize:12,color:"#fff",textDecoration:"none",background:"rgba(255,255,255,0.16)",border:"1px solid rgba(255,255,255,0.25)",borderRadius:20,padding:"4px 11px",whiteSpace:"nowrap"}},"✉️ ",cl.email):null,
              (cl.addr||cl.street||cl.city||cl.postal)?ce("span",{style:{display:"flex",alignItems:"center",gap:5,fontSize:12,color:"#fff",background:"rgba(255,255,255,0.16)",border:"1px solid rgba(255,255,255,0.25)",borderRadius:20,padding:"4px 11px",whiteSpace:"nowrap"}},"📍 ",[cl.addr||cl.street,[cl.postal,cl.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")):null
            )
          :null,
        ce("div",{style:{display:"flex",alignItems:"center",gap:12,marginTop:6,flexWrap:"wrap"}},
          ce("span",{style:{background:"rgba(255,255,255,0.2)",borderRadius:20,padding:"3px 12px",fontSize:12,color:"#fff",fontWeight:600}},
            (CRM_STAGES.find(function(s){return s.id===d.stage;})||{label:d.stage}).label
          ),
          clientTotal>0?ce("span",{style:{fontSize:14,color:"rgba(255,255,255,0.9)",fontWeight:700}},
            clientTotal.toLocaleString("pl-PL")+" zł"
          ):null,
          sewnReceivedCount>0?ce("span",{title:"Zasłony/rolety, plisy i żaluzje odebrane — gotowe do montażu",style:{background:sewnReceivedCount===sewnItems.length?"#10b981":"rgba(255,255,255,0.2)",borderRadius:20,padding:"3px 12px",fontSize:12,color:"#fff",fontWeight:600}},
            "📦 Na stanie: "+sewnReceivedCount+"/"+sewnItems.length+(sewnReceivedCount===sewnItems.length?" ✓ gotowe do montażu":"")
          ):null,
          ce("div",{style:{marginLeft:"auto",display:"flex",gap:8,flexWrap:"wrap"}},
            ce("button",{onClick:p.onGoToClient,style:{background:"rgba(255,255,255,0.15)",border:"1.5px solid rgba(255,255,255,0.4)",borderRadius:8,color:"#fff",fontSize:11,padding:"4px 10px",cursor:"pointer",fontWeight:600,whiteSpace:"nowrap"}},
              "→ Wycena"
            ),
            // Lista wszystkich produktow z wyceny szczegolowej (wymiary + uwagi,
            // bez cen) — checklista dla ekipy montazowej, bez wychodzenia z karty deala.
            cl?ce("button",{onClick:function(){openMontazWindow(cl);},style:{background:"rgba(255,255,255,0.15)",border:"1.5px solid rgba(255,255,255,0.4)",borderRadius:8,color:"#fff",fontSize:11,padding:"4px 10px",cursor:"pointer",fontWeight:600,whiteSpace:"nowrap"}},
              "🔧 Do montażu"
            ):null,
            // Wyrazisty (bialy, pelny) przycisk — glowne CTA karty deala, zeby bylo
            // od razu widac skrot do wyceny bez szukania w tle nagłówka.
            ce("button",{onClick:p.onGoToSummary,style:{background:"#fff",border:"none",borderRadius:8,color:"var(--t1)",fontSize:11,padding:"4px 10px",cursor:"pointer",fontWeight:700,whiteSpace:"nowrap",boxShadow:"0 1px 4px rgba(0,0,0,0.2)"}},
              "\uD83D\uDCCB Podsumowanie →"
            )
          )
        )
      ),

      ce("div",{style:{padding:"18px 20px 24px"}},

        // Sekcje układają się w kolumny (do 3, min. 360 px każda) — na szerokim ekranie widać więcej naraz
        ce("div",{style:{columnCount:3,columnWidth:360,columnGap:16}},

        frozenQuote?ce(SectionCard,{icon:"🔒",title:"Wycena — podstawa faktur"},
          ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.5,marginBottom:8}},
            (frozenQuote.source==="offer"
              ?"Kwota z oferty wysłanej klientowi"+(frozenQuote.offer_number?" ("+frozenQuote.offer_number+")":"")+(frozenQuote.invoice_number?", od której wystawiono pierwszą fakturę ("+frozenQuote.invoice_number+")":"")
              :"Wycena wysłana klientowi, z której wystawiono pierwszą fakturę"+(frozenQuote.invoice_number?" ("+frozenQuote.invoice_number+")":""))+
            (frozenQuote.frozen_at?" — zapisana "+fmtDate(frozenQuote.frozen_at):"")+
            ". Druga faktura liczy się z tej kwoty, nawet gdy bieżąca wycena się zmieni."),
          ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:10}},
            (frozenQuote.rooms||[]).map(function(rm,i){
              return ce("div",{key:i,style:{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--t2)"}},
                ce("span",null,rm.name),
                ce("span",{style:{fontWeight:600,color:"var(--t1)"}},(+rm.total||0).toLocaleString("pl-PL")+" zł"));
            })
          ),
          ce("div",{style:{borderTop:"1px solid var(--bd2)",paddingTop:8,display:"flex",flexDirection:"column",gap:4}},
            +frozenQuote.montaz>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Montaż"+(frozenQuote.montaz_pct?" ("+frozenQuote.montaz_pct+"%)":"")),
              ce("span",null,(+frozenQuote.montaz).toLocaleString("pl-PL")+" zł")):null,
            +frozenQuote.rabat>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Rabat"),ce("span",null,"−"+(+frozenQuote.rabat).toLocaleString("pl-PL")+" zł")):null,
            +frozenQuote.wizyta>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Koszt wizyty pomiarowej"),ce("span",null,"−"+(+frozenQuote.wizyta).toLocaleString("pl-PL")+" zł")):null,
            ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:14,fontWeight:700,color:"var(--t1)"}},
              ce("span",null,"Razem (podstawa faktur)"),ce("span",null,billTotal.toLocaleString("pl-PL")+" zł")),
            ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Zafakturowano / do zafakturowania"),
              ce("span",null,billFmt(billInvoiced)+" / "+billFmt(billRemaining||0)))
          ),
          Math.abs(clientTotal-billTotal)>=1?ce("div",{style:{marginTop:8,padding:"7px 9px",borderRadius:8,background:"var(--amber-l, var(--bg2))",
            fontSize:11,color:"var(--t2)",lineHeight:1.5}},
            "Bieżąca wycena: ",ce("b",null,clientTotal.toLocaleString("pl-PL")+" zł"),
            " (różnica "+(clientTotal-billTotal>0?"+":"−")+Math.abs(clientTotal-billTotal).toLocaleString("pl-PL")+" zł). Faktury nadal liczone z wyceny zamrożonej.",
            ce("div",null,ce("button",{onClick:function(){
              if(confirm("Zastąpić podstawę faktur bieżącą wyceną ("+clientTotal.toLocaleString("pl-PL")+" zł)? Kwota do zafakturowania przeliczy się od nowa."))
                freezeQuote(buildQuoteSnapshot(frozenQuote.invoice_number));
            },style:{marginTop:4,border:"none",background:"none",padding:0,color:"var(--violet)",fontSize:11,fontWeight:700,cursor:"pointer",textDecoration:"underline"}},
              "Zaktualizuj podstawę do bieżącej wyceny"))
          ):null
        ):null,

        // Wycena faktycznie wysłana klientowi (najnowsza oferta) obok bieżącego podglądu z karty
        sentTotal>0?ce(SectionCard,{icon:"📨",title:"Wycena wysłana klientowi"+(sentOffer.number?" — "+sentOffer.number:"")},
          ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:14,fontWeight:700,color:"var(--t1)"}},
            ce("span",null,"Kwota z oferty"+(sentOffer.created_at?" ("+fmtDate(sentOffer.created_at)+")":"")),
            ce("span",null,sentTotal.toLocaleString("pl-PL")+" zł")),
          ((+sentOffer.discount_amount||0)>0||(+sentOffer.visit_fee||0)>0)?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2}},
            "po odliczeniu"+((+sentOffer.discount_amount||0)>0?" rabatu "+(+sentOffer.discount_amount).toLocaleString("pl-PL")+" zł":"")
            +(((+sentOffer.discount_amount||0)>0&&(+sentOffer.visit_fee||0)>0)?" i":"")
            +((+sentOffer.visit_fee||0)>0?" kosztu wizyty "+(+sentOffer.visit_fee).toLocaleString("pl-PL")+" zł":"")):null,
          sentAmtEdit===null
            ?ce("button",{type:"button",onClick:function(){setSentAmtEdit(String(sentTotal));},
              style:{marginTop:4,border:"none",background:"none",padding:0,color:"var(--t3)",fontSize:11,cursor:"pointer",textDecoration:"underline dotted"}},
              "✎ Klient dostał w mailu inną kwotę? Wpisz ją")
            :ce("div",{style:{display:"flex",gap:6,alignItems:"center",marginTop:6,flexWrap:"wrap"}},
              ce("span",{style:{fontSize:11,color:"var(--t3)"}},"Kwota „Razem” z PDF-a w mailu:"),
              ce("input",{value:sentAmtEdit,autoFocus:true,inputMode:"decimal",onChange:function(ev){setSentAmtEdit(ev.target.value);},
                style:Object.assign({},INP,{width:110,padding:"5px 8px",textAlign:"right"})}),
              ce("span",{style:{fontSize:11,color:"var(--t3)"}},"zł"),
              ce("button",{type:"button",onClick:saveSentAmount,
                style:{padding:"5px 10px",borderRadius:7,border:"none",background:"var(--t1)",color:"#fff",fontSize:11,fontWeight:700,cursor:"pointer"}},"Zapisz"),
              ce("button",{type:"button",onClick:function(){setSentAmtEdit(null);},
                style:{border:"none",background:"none",color:"var(--t3)",fontSize:11,cursor:"pointer"}},"Anuluj")),
          (function(){
            var cmp=frozenQuote?billTotal:clientTotal;
            var diff=sentTotal-cmp;
            if(Math.abs(diff)<1)return ce("div",{style:{fontSize:11,color:"var(--gr)",marginTop:6}},
              "✓ Zgodna z "+(frozenQuote?"podstawą faktur":"bieżącą wyceną w karcie"));
            return ce("div",{style:{marginTop:8,padding:"7px 9px",borderRadius:8,background:"var(--amber-l, var(--bg2))",fontSize:11,color:"var(--t2)",lineHeight:1.5}},
              (frozenQuote?"Podstawa faktur: ":"Bieżąca wycena w karcie: "),ce("b",null,cmp.toLocaleString("pl-PL")+" zł"),
              " (wysłana jest o "+Math.abs(diff).toLocaleString("pl-PL")+" zł "+(diff>0?"wyższa":"niższa")+"). Sprawdź, którą kwotę klient dostał w mailu.",
              frozenQuote?ce("div",null,ce("button",{onClick:function(){
                if(confirm("Ustawić podstawę faktur na kwotę wysłaną klientowi ("+sentTotal.toLocaleString("pl-PL")+" zł)? Kwota do zafakturowania przeliczy się od nowa."))
                  freezeQuote(buildQuoteSnapshot(frozenQuote.invoice_number,true));
              },style:{marginTop:4,border:"none",background:"none",padding:0,color:"var(--violet)",fontSize:11,fontWeight:700,cursor:"pointer",textDecoration:"underline"}},
                "Ustaw podstawę faktur na kwotę wysłaną")):null
            );
          })()
        ):null,

        quoteBreak.rooms.length>0?ce(SectionCard,{icon:"📋",title:frozenQuote?"Bieżąca wycena (roboczo)":"Podgląd wyceny"},
          ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:10}},
            quoteBreak.rooms.map(function(rm,i){
              return ce("div",{key:i,style:{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--t2)"}},
                ce("span",null,rm.name),
                ce("span",{style:{fontWeight:600,color:"var(--t1)"}},roundTo10(rm.total).toLocaleString("pl-PL")+" zł")
              );
            })
          ),
          ce("div",{style:{borderTop:"1px solid var(--bd2)",paddingTop:8,display:"flex",flexDirection:"column",gap:4}},
            montazRateD>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Bez montażu"),
              ce("span",null,quoteBezMontazu.toLocaleString("pl-PL")+" zł")
            ):null,
            montazRateD>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Montaż ("+Math.round(montazRateD*100)+"%)"),
              ce("span",null,quoteMontazVal.toLocaleString("pl-PL")+" zł")
            ):null,
            quoteDiscountVal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Rabat"),
              ce("span",null,"−"+quoteDiscountVal.toLocaleString("pl-PL")+" zł")
            ):null,
            quoteVisitFeeVal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--t3)"}},
              ce("span",null,"Koszt wizyty pomiarowej"),
              ce("span",null,"−"+quoteVisitFeeVal.toLocaleString("pl-PL")+" zł")
            ):null,
            ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:14,fontWeight:700,color:"var(--t1)"}},
              ce("span",null,(montazRateD>0||quoteMontazVal>0)?"Łącznie z montażem":"Łącznie"),
              ce("span",null,clientTotal.toLocaleString("pl-PL")+" zł")
            )
          )
        ):null,

        ce(SectionCard,{icon:"💰",title:"Ekonomia zlecenia",done:costsTotal>0},
          // Wyliczenie z wyceny liczy sie w przegladarce z clients.rooms i cennika —
          // nie dotyka zadnej nowej tabeli, wiec musi byc widoczne NIEZALEZNIE od
          // tego, czy migracje 0034/0035 zostaly juz uruchomione. Wczesniej siedzialo
          // wewnatrz galezi costErr i znikalo razem z lista recznych kosztow.
          ce(Fragment,null,
            // ── Koszt wyliczony z wyceny (ze zużycia materiałów) ───────────
            quoteCost?ce("div",{style:{marginBottom:12,padding:"10px 12px",borderRadius:10,
              background:"var(--bg2)",border:"1px solid var(--bd2)"}},
              ce("div",{style:{display:"flex",alignItems:"center",gap:8,marginBottom:8}},
                ce("div",{style:{flex:1,fontSize:10,fontWeight:700,letterSpacing:"0.05em",
                  color:"var(--t3)",textTransform:"uppercase"}},"Koszt wyliczony z wyceny"),
                ce("button",{onClick:function(){setRatesEdit(!ratesEdit);},
                  style:{border:"none",background:"none",color:"var(--violet)",fontSize:11,
                    fontWeight:700,cursor:"pointer",padding:0,fontFamily:"inherit"}},
                  ratesEdit?"zwiń":"stawki")
              ),
              ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:8,lineHeight:1.5}},
                "Zu\u017cycie odczytane z "+quoteCost.items+" pozycji wyceny: "+
                quoteCost.fabMb.toFixed(1)+" mb tkaniny"+
                (quoteCost.sewMb?", "+quoteCost.sewMb.toFixed(1)+" mb szycia":"")+
                (quoteCost.sewM2?", "+quoteCost.sewM2.toFixed(2)+" m\u00b2 szycia":"")+"."),

              // Edycja stawek — inline, bez osobnego ekranu ustawień
              ratesEdit?ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:10,
                paddingBottom:10,borderBottom:"1px solid var(--bd2)"}},
                [["sew_quote_pct","Koszt szycia jako % wyceny"],
                 ["sew_curtain_mb","Szycie zas\u0142on \u2014 dok\u0142adnie (z\u0142/mb)"],
                 ["sew_roman_m2","Szycie rolet \u2014 dok\u0142adnie (z\u0142/m\u00b2)"],
                 ["lining_mb","Podszewka zakup (z\u0142/mb)"],
                 ["mech_divisor","Dzielnik pozycji gotowych"]].map(function(f){
                  return ce("div",{key:f[0],style:{display:"flex",alignItems:"center",gap:8}},
                    ce("span",{style:{flex:1,fontSize:11,color:"var(--t2)"}},f[1]),
                    ce("input",{type:"text",inputMode:"decimal",value:ratesDraft[f[0]],
                      placeholder:"\u2014",
                      onChange:function(ev){var v=ev.target.value;
                        setRatesDraft(function(s){var n={};n[f[0]]=v;return Object.assign({},s,n);});},
                      style:Object.assign({},INP,{width:90,textAlign:"right",padding:"6px 9px",fontSize:12})}));
                }),
                ce("button",{onClick:saveRates,
                  style:{padding:"7px",borderRadius:8,border:"none",background:"var(--violet)",
                    color:"#fff",fontSize:11,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}},
                  "Zapisz stawki (wsp\u00f3lne dla wszystkich zlece\u0144)")
              ):null,

              [["Tkanina",quoteCost.fabric],["Podszewka",quoteCost.lining],
               ["Szycie",quoteCost.sewing],["Mechanizmy / osprz\u0119t",quoteCost.hardware]]
                .filter(function(r){return r[1]>0;})
                .map(function(r,i){
                  return ce("div",{key:i,style:{display:"flex",justifyContent:"space-between",
                    fontSize:11,color:"var(--t3)",marginBottom:3}},
                    ce("span",null,r[0]),
                    ce("span",null,r[1].toLocaleString("pl-PL",{maximumFractionDigits:0})+" z\u0142"));
                }),
              ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:13,
                fontWeight:700,color:"var(--t2)",paddingTop:5,borderTop:"1px solid var(--bd3)",marginTop:4}},
                ce("span",null,"Koszt materia\u0142\u00f3w i szycia"),
                ce("span",null,quoteCost.total.toLocaleString("pl-PL",{maximumFractionDigits:0})+" z\u0142")),
              clientTotal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:14,
                fontWeight:800,marginTop:5,
                color:(clientTotal-quoteCost.total)>=0?"var(--gr)":"var(--red, #ef4444)"}},
                ce("span",null,"Mar\u017ca na produkcie"),
                ce("span",null,(clientTotal-quoteCost.total).toLocaleString("pl-PL",{maximumFractionDigits:0})+
                  " z\u0142 \u00b7 "+Math.round((clientTotal-quoteCost.total)/clientTotal*100)+"%")):null,
              !quoteCost.complete?ce("div",{style:{marginTop:8,padding:"7px 9px",borderRadius:8,
                background:"var(--red-l)",fontSize:10,color:"var(--red)",lineHeight:1.5}},
                "\u26a0 Mar\u017ca zawy\u017cona \u2014 brakuje: "+quoteCost.missingList.join(", ")+
                ". Uzupe\u0142nij w Cenniki \u2192 Produkty albo w stawkach powy\u017cej."
              ):null
            ):ce("div",{style:{fontSize:12,color:"var(--t3)",lineHeight:1.5,marginBottom:10}},
              "Brak pozycji w wycenie \u2014 nie ma z czego policzy\u0107 zu\u017cycia materia\u0142\u00f3w."),

            costErr?ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.5,
              padding:"8px 10px",borderRadius:8,background:"var(--bg2)",border:"1px dashed var(--bd2)"}},
              "Wydatki got\u00f3wkowe (wyp\u0142aty monta\u017cyst\u00f3w) niedost\u0119pne \u2014 uruchom migracj\u0119 0034_deal_costs.sql w Supabase."
            ):ce(Fragment,null,

            // Lista zapisanych kosztow
            allCostRows.length>0?ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:10}},
              allCostRows.map(function(x){
                var km=costKindMeta(x.kind);
                var sub=[x.supplier||null,x.installer_name||null,
                  x.fromInvoice?("FV "+(x.invoiceNumber||"\u2014")):null,
                  x.paid_at?fmtDate(x.paid_at):null,
                  (x.planned_delivery&&x.actual_delivery&&x.actual_delivery>x.planned_delivery)?"⚠ dostawa +"+Math.round((new Date(x.actual_delivery)-new Date(x.planned_delivery))/86400000)+" dni":null
                ].filter(Boolean).join(" · ");
                return ce("div",{key:x.id,style:{display:"flex",alignItems:"center",gap:8,padding:"7px 10px",background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:9}},
                  ce("span",{style:{fontSize:14,flexShrink:0}},km.icon),
                  ce("div",{style:{flex:1,minWidth:0}},
                    ce("div",{style:{fontSize:12,fontWeight:600,color:"var(--t1)"}},km.label),
                    sub?ce("div",{style:{fontSize:10,color:"var(--t3)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},sub):null
                  ),
                  x.fromInvoice?ce("span",{title:"Koszt z faktury zakupowej \u2014 edycja w module Faktury",
                    style:{fontSize:9,fontWeight:700,padding:"2px 6px",borderRadius:20,flexShrink:0,
                      background:"var(--violet-l)",color:"var(--violet)"}},"FV"):null,
                  ce("span",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",flexShrink:0}},
                    (parseFloat(x.amount)||0).toLocaleString("pl-PL")+" zł"),
                  x.fromInvoice
                    ?ce("span",{style:{width:22,flexShrink:0}})
                    :ce("button",{onClick:function(){deleteCost(x.id);},
                      style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:14,padding:"2px 4px",flexShrink:0}},"×")
                );
              })
            ):ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:10,lineHeight:1.5}},
              "Brak koszt\u00f3w. Faktury zakupowe dopisuj\u0105 si\u0119 tu automatycznie po przypisaniu do zlecenia (Faktury \u2192 Wydatki \u2192 Przypisz do zlece\u0144)."),

            // Podsumowanie: koszty vs marza
            allCostRows.length>0?ce("div",{style:{borderTop:"1px solid var(--bd2)",paddingTop:8,marginBottom:12,display:"flex",flexDirection:"column",gap:4}},
              COST_KINDS.filter(function(k){return costsByKind[k.id]>0;}).map(function(k){
                return ce("div",{key:k.id,style:{display:"flex",justifyContent:"space-between",fontSize:11,color:"var(--t3)"}},
                  ce("span",null,k.label),
                  ce("span",null,costsByKind[k.id].toLocaleString("pl-PL")+" zł"));
              }),
              ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:13,fontWeight:600,color:"var(--t2)"}},
                ce("span",null,"Koszty razem"),
                ce("span",null,costsTotal.toLocaleString("pl-PL")+" zł")),
              clientTotal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:14,fontWeight:700,
                color:marzaVal>=0?"var(--gr)":"var(--red, #ef4444)"}},
                ce("span",null,"Marża (orientacyjnie)"),
                ce("span",null,marzaVal.toLocaleString("pl-PL")+" zł · "+marzaPct+"%")):null,
              clientTotal>0?ce("div",{style:{fontSize:10,color:"var(--t3)",lineHeight:1.4}},
                "Liczona od wartości wyceny brutto, nie od faktury sprzedażowej."):null
            ):null,

            // Formularz dodania kosztu
            ce("div",{style:{display:"flex",flexDirection:"column",gap:8,padding:"10px 12px",border:"1px dashed var(--bd2)",borderRadius:10}},
              ce("div",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.05em",color:"var(--t3)",textTransform:"uppercase"}},
                "Koszt bez faktury (wyp\u0142ata monta\u017cysty, got\u00f3wka)"),
              ce("div",{style:{display:"flex",gap:8}},
                ce("select",{value:costDraft.kind,
                  onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{kind:v});});},
                  style:Object.assign({},INP,{flex:1})},
                  COST_KINDS.map(function(k){return ce("option",{key:k.id,value:k.id},k.icon+" "+k.label);})
                ),
                ce("input",{type:"text",inputMode:"decimal",value:costDraft.amount,placeholder:"kwota zł",
                  onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{amount:v});});},
                  style:Object.assign({},INP,{width:110,textAlign:"right"})})
              ),
              costDraft.kind==="montaz"
                ?ce("select",{value:costDraft.installer_name,
                    onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{installer_name:v});});},
                    style:INP},
                    INSTALLER_OPTIONS.map(function(o,i){return ce("option",{key:i,value:o},o||"— montażysta —");}))
                :ce("select",{value:costDraft.supplier,
                    onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{supplier:v});});},
                    style:INP},
                    COST_SUPPLIERS.map(function(o,i){return ce("option",{key:i,value:o},o||"— dostawca —");})),
              ce("div",{style:{display:"flex",gap:8}},
                ce("div",{style:{flex:1}},
                  ce("label",{style:{fontSize:10,color:"var(--t3)",display:"block",marginBottom:3}},"ZAPŁACONO"),
                  ce("input",{type:"date",value:costDraft.paid_at,
                    onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{paid_at:v});});},
                    style:INP})),
                costDraft.kind!=="montaz"?ce("div",{style:{flex:1}},
                  ce("label",{style:{fontSize:10,color:"var(--t3)",display:"block",marginBottom:3}},"DOSTAWA PLAN."),
                  ce("input",{type:"date",value:costDraft.planned_delivery,
                    onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{planned_delivery:v});});},
                    style:INP})):null,
                costDraft.kind!=="montaz"?ce("div",{style:{flex:1}},
                  ce("label",{style:{fontSize:10,color:"var(--t3)",display:"block",marginBottom:3}},"DOSTAWA FAKT."),
                  ce("input",{type:"date",value:costDraft.actual_delivery,
                    onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{actual_delivery:v});});},
                    style:INP})):null
              ),
              ce("input",{type:"text",value:costDraft.note,placeholder:"Uwagi (nr zamówienia, tkanina...)",
                onChange:function(ev){var v=ev.target.value;setCostDraft(function(s){return Object.assign({},s,{note:v});});},
                style:INP}),
              ce("button",{onClick:addCost,disabled:costBusy,
                style:{padding:"9px",borderRadius:9,border:"none",background:"var(--t1)",color:"#fff",
                  fontSize:12,fontWeight:700,cursor:costBusy?"not-allowed":"pointer",opacity:costBusy?0.6:1}},
                costBusy?"⏳ Zapisuję...":"+ Dodaj koszt")
            )
            )
          )
        ),

        // Podczas ładowania faktur (billInvoices===null) pokazujemy kartę od razu z placeholderem,
        // żeby sekcja nie "wskakiwała" po chwili i nie przesuwała układu.
        (billInvoices===null&&d.stage!=="pomiar")?ce(SectionCard,{icon:"🧾",title:"Rozliczenie z klientem",done:false},
          ce("div",{style:{fontSize:12,color:"var(--t3)"}},"⏳ Ładuję faktury...")
        ):(billInvoices&&(billList.length>0||d.stage!=="pomiar"))?ce(SectionCard,{icon:"🧾",title:"Rozliczenie z klientem",done:billDone},
          billList.length===0
            ?ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
              ce("div",{style:{fontSize:12,color:"var(--t3)",lineHeight:1.5}},
                "Brak faktur sprzedażowych powiązanych z tym zleceniem."+(firstBasis>0
                  ?" Zaliczka 50%: "+billFmt(firstBasis/2)+(firstFromSent?" (z kwoty wysłanej klientowi).":".")
                  :" Brak kwoty wyceny — uzupełnij wycenę, aby wystawić zaliczkę.")),
              sentMismatchFirst?ce("div",{style:{padding:"8px 10px",borderRadius:8,background:"var(--amber-l, var(--bg2))",fontSize:11,color:"var(--t2)",lineHeight:1.5}},
                ce("div",{style:{fontWeight:700,marginBottom:4}},"⚠ Wycena wysłana klientowi różni się od bieżącej w karcie"),
                ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
                  [["sent","Wysłana: "+sentTotal.toLocaleString("pl-PL")+" zł"],["current","Bieżąca: "+clientTotal.toLocaleString("pl-PL")+" zł"]].map(function(o){
                    var on=basisPick===o[0];
                    return ce("button",{key:o[0],type:"button",onClick:function(){setBasisPick(o[0]);},
                      style:{padding:"5px 10px",borderRadius:7,fontSize:11,fontWeight:700,cursor:"pointer",
                        border:"1.5px solid "+(on?"var(--t1)":"var(--bd2)"),background:on?"var(--t1)":"transparent",color:on?"#fff":"var(--t2)"}},
                      (on?"● ":"○ ")+o[1]);
                  })
                ),
                ce("div",{style:{marginTop:4}},"Faktura 50% zostanie wystawiona od kwoty zaznaczonej powyżej.")
              ):null,
              (firstBasis>0&&cl)?(billEntities.length?billEntities:[{}]).map(function(ent){
                return ce("button",{key:ent.id||"def",onClick:function(){issueFirstHalf(ent);},disabled:billBusy||!billSettings,
                  style:{padding:"9px",borderRadius:9,border:"none",background:"var(--t1)",color:"#fff",
                    fontSize:12,fontWeight:700,cursor:(billBusy||!billSettings)?"not-allowed":"pointer",opacity:(billBusy||!billSettings)?0.6:1}},
                  billBusy?"⏳ Przygotowuję...":"🧾 Wystaw fakturę 50%"+(ent.name?" — "+ent.name:"")+(ent.vat_status==="zwolniony"?" (zw. VAT)":""));
              }):null,
              cl?renderBillCustom():null,
              billErr?ce("div",{style:{fontSize:11,color:"var(--red, #ef4444)"}},billErr):null
            )
            :ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
              billList.map(function(x){
                var ent=billEntities.find(function(e){return e.id===x.entity_id;});
                var paidAmt=billPaidAmount(x);
                var gross=+x.total_gross||0;
                var overdue=paidAmt<gross&&x.due_date&&x.due_date<new Date().toISOString().slice(0,10);
                var st=paidAmt>=gross&&gross>0?{t:"Opłacona",c:"var(--gr)"}
                  :paidAmt>0?{t:"Częściowo: "+billFmt(paidAmt),c:"var(--amber)"}
                  :overdue?{t:"Po terminie",c:"var(--red, #ef4444)"}
                  :{t:"Nieopłacona",c:"var(--t3)"};
                var tl={vat:"VAT",zaliczka:"zaliczkowa",eko:"EKO"}[x.doc_type]||x.doc_type||"";
                return ce("div",{key:x.id,style:{border:"1px solid var(--bd3)",borderRadius:9,padding:"8px 10px",fontSize:12}},
                  ce("div",{style:{display:"flex",justifyContent:"space-between",gap:8,alignItems:"baseline"}},
                    ce("span",{style:{fontWeight:700,color:"var(--t1)"}},(x.number||"—")+(tl?" · "+tl:"")),
                    ce("span",{style:{fontWeight:700,color:"var(--t1)",whiteSpace:"nowrap"}},billFmt(gross))
                  ),
                  ce("div",{style:{display:"flex",justifyContent:"space-between",gap:8,marginTop:3,color:"var(--t3)",fontSize:11}},
                    ce("span",null,(ent&&ent.name?ent.name+" · ":"")+(x.issue_date||"")+(x.ksef_status==="confirmed"?" · KSeF ✓":"")),
                    ce("span",{style:{fontWeight:700,color:st.c,whiteSpace:"nowrap"}},st.t)
                  ),
                  (function(){
                    var isFirst=billList[0]&&billList[0].id===x.id;
                    // Źródło prawdy: invoices.sent_at (moduł Faktury i karta deala). Fallback: stare znaczniki deala.
                    // Stare znaczniki deala (advance_sent_at / invoice_sent) tylko dla zleceń sprzed migracji 0054,
                    // gdzie żadna faktura nie ma sent_at — inaczej nowa faktura (np. EKO) wyglądałaby na wysłaną.
                    var legacy=!billList.some(function(i){return !!i.sent_at;});
                    var sentAt=x.sent_at||((legacy&&isFirst)?d.advance_sent_at:null);
                    var sent=!!x.sent_at||(legacy&&(isFirst?!!d.advance_sent_at:(billList.length>1&&invoiceSent)));
                    var needKsef=x.doc_type!=="eko"&&["confirmed","sent","pending"].indexOf(x.ksef_status)<0;
                    var btn=function(extra){return Object.assign({padding:"5px 10px",borderRadius:8,border:"1px solid var(--bd2)",background:"transparent",
                      color:"var(--t1)",fontSize:11,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap"},extra||{});};
                    return ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:6}},
                      sent
                        ?ce("span",{style:{fontSize:11,color:"var(--gr)"}},"✓ Wysłano klientowi"+(sentAt?" "+new Date(sentAt).toLocaleDateString("pl-PL"):""),
                            x.sent_at?ce("span",{title:"Cofnij znacznik wysyłki (np. faktura była zmieniana po wysłaniu)",
                              onClick:function(){if(confirm("Cofnąć znacznik „wysłano” dla faktury "+(x.number||"")+"?"))unmarkBillInvoiceSent(x.id);},
                              style:{marginLeft:6,color:"var(--t3)",cursor:"pointer",textDecoration:"underline dotted"}},"cofnij"):null)
                        :ce("span",{title:"Kliknij, jeśli faktura została wysłana poza aplikacją",
                            onClick:function(){if(confirm("Oznaczyć fakturę "+(x.number||"")+" jako wysłaną do klienta?"))markBillInvoiceSent(x.id);},
                            style:{fontSize:11,color:"var(--t3)",cursor:"pointer",textDecoration:"underline dotted"}},"Nie wysłano"),
                      ce("div",{style:{display:"flex",gap:6,flexShrink:0}},
                        ce("button",{onClick:function(){previewBillInvoice(x);},
                          style:btn()},"👁 Podgląd"),
                        ce("button",{onClick:function(){openBillEdit(x);},disabled:!!billEditId,
                          title:"Edytuj fakturę (także po wysłaniu klientowi)",
                          style:btn({opacity:billEditId?0.5:1,cursor:billEditId?"not-allowed":"pointer"})},
                          billEditId===x.id?"⏳ ...":"✏️ Edytuj"),
                        needKsef?ce("button",{onClick:function(){sendBillToKsef(x);},disabled:!!billKsefId,
                          style:btn({opacity:billKsefId&&billKsefId!==x.id?0.5:1,cursor:billKsefId?"not-allowed":"pointer"})},
                          billKsefId===x.id?"⏳ KSeF...":((x.ksef_status==="error"||x.ksef_status==="offline")?"↻ KSeF":"→ KSeF")):null,
                        overdue?ce("button",{onClick:function(){openInvoiceMail(x,true);},disabled:!!billMailId||!cl,
                          title:"Wyślij klientowi przypomnienie o płatności",
                          style:btn({borderColor:"var(--red, #ef4444)",color:"var(--red, #ef4444)",opacity:billMailId?0.5:1,cursor:billMailId?"not-allowed":"pointer"})},
                          "⏰ Ponagl"):null,
                        ce("button",{onClick:function(){openInvoiceMail(x);},disabled:!!billMailId||!cl,
                          style:btn({opacity:billMailId&&billMailId!==x.id?0.5:1,cursor:billMailId?"not-allowed":"pointer"})},
                          billMailId===x.id?"⏳ Przygotowuję...":(sent?"📤 Wyślij ponownie":"📤 Wyślij klientowi"))
                      )
                    );
                  })()
                );
              }),
              ce("div",{style:{fontSize:11,color:"var(--t2)",lineHeight:1.6,marginTop:4}},
                "Zafakturowano: ",ce("b",null,billFmt(billInvoiced)),
                " · Wpłacono: ",ce("b",null,billFmt(billPaid)),
                billTotal>0?ce("span",null," · Wycena"+(frozenQuote?" (podstawa faktur)":(billFromSent?" (z wysłanej oferty)":""))+": ",ce("b",null,billFmt(billTotal))):null,
                billRemaining!==null?ce("span",null," · Do zafakturowania: ",ce("b",{style:{color:billRemaining>10?"var(--red, #ef4444)":"var(--gr)"}},billFmt(billRemaining))):null
              ),
              (!frozenQuote&&billTotal>0)?ce("button",{onClick:function(){
                if(confirm("Zapisać "+(billFromSent?"kwotę z wysłanej oferty":"bieżącą wycenę")+" ("+billTotal.toLocaleString("pl-PL")+" zł) jako stałą podstawę faktur tego zlecenia?"))
                  freezeQuote(buildQuoteSnapshot(billList[0]&&billList[0].number,billFromSent));
              },style:{marginTop:4,padding:"7px",borderRadius:9,border:"1px dashed var(--bd2)",background:"transparent",color:"var(--t2)",
                fontSize:11,fontWeight:700,cursor:"pointer"}},billFromSent?"🔒 Zapisz kwotę z oferty jako podstawę faktur":"🔒 Zapisz bieżącą wycenę jako podstawę faktur"):null,
              canIssueSecond?ce("button",{onClick:issueSecondHalf,disabled:billBusy,
                style:{marginTop:4,padding:"9px",borderRadius:9,border:"none",background:"var(--t1)",color:"#fff",
                  fontSize:12,fontWeight:700,cursor:billBusy?"not-allowed":"pointer",opacity:billBusy?0.6:1}},
                billBusy?"⏳ Przygotowuję...":(billRemaining!==null?"🧾 Wystaw drugą fakturę — reszta "+billFmt(billRemaining):"🧾 Wystaw drugą fakturę")):null,
              cl?renderBillCustom():null,
              billErr?ce("div",{style:{fontSize:11,color:"var(--red, #ef4444)"}},billErr):null
            ),
          billUnlinked.length>0?ce("div",{style:{marginTop:10,paddingTop:10,borderTop:"1px solid var(--bd3)"}},
            billLinkOpen
              ? ce("div",null,
                  ce("input",{value:billLinkQuery,autoFocus:true,
                    placeholder:"Szukaj po numerze faktury lub nazwisku klienta...",
                    onChange:function(ev){setBillLinkQuery(ev.target.value);},
                    style:Object.assign({},INP,{marginBottom:6})}),
                  (function(){
                    var q=billLinkQuery.trim().toLowerCase();
                    if(!q)return null;
                    var results=billUnlinked.filter(function(x){
                      return (x.number||"").toLowerCase().indexOf(q)>=0||(x.buyer_name||"").toLowerCase().indexOf(q)>=0;
                    }).slice(0,8);
                    if(results.length===0)return ce("div",{style:{fontSize:11,color:"var(--t3)"}},"Brak wyników.");
                    return ce("div",{style:{display:"flex",flexDirection:"column",gap:4}},
                      results.map(function(x){
                        return ce("div",{key:x.id,style:{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,
                          padding:"6px 8px",borderRadius:7,background:"var(--bg2, #f4f4f2)",fontSize:11}},
                          ce("span",null,(x.number||"—")+" · "+(x.buyer_name||"—")+" · "+billFmt(x.total_gross)),
                          ce("button",{onClick:function(){linkExistingInvoice(x);},disabled:!!billLinkBusyId,
                            style:{padding:"4px 8px",borderRadius:7,border:"1px solid var(--bd2)",background:"transparent",
                              color:"var(--t1)",fontSize:11,fontWeight:700,cursor:billLinkBusyId?"not-allowed":"pointer"}},
                            billLinkBusyId===x.id?"⏳":"🔗 Powiąż")
                        );
                      })
                    );
                  })(),
                  ce("button",{onClick:function(){setBillLinkOpen(false);setBillLinkQuery("");},
                    style:{marginTop:6,fontSize:11,color:"var(--t3)",background:"none",border:"none",cursor:"pointer",padding:0}},"Anuluj")
                )
              : ce("button",{onClick:function(){setBillLinkOpen(true);},
                  style:{fontSize:11,color:"var(--t2)",background:"none",border:"none",cursor:"pointer",padding:0,textDecoration:"underline dotted"}},
                  "🔎 Powiąż istniejącą fakturę ("+billUnlinked.length+" niepowiązanych)")
          ):null
        ):null,
        (ADVANCE_MAIL_ENABLED&&d.stage==="zaliczka")?ce(SectionCard,{icon:"💳",title:"Zaliczka 50% i OWU",done:!!d.advance_sent_at},
          advInvoices.length===0
            ?ce("div",{style:{fontSize:12,color:"var(--t3)",lineHeight:1.5}},
              "Nie znaleziono faktury powiązanej z tym zleceniem ani klientem. Wystaw fakturę na 50% w module Faktury (wybierz klienta i ofertę), potem wróć tutaj.")
            :ce("div",null,
              ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"FAKTURA DO WYSŁANIA"),
              ce("select",{value:advInvoiceId,onChange:function(ev){setAdvInvoiceId(ev.target.value);},style:INP},
                advInvoices.map(function(x){
                  var tl={vat:"VAT",proforma:"proforma",zaliczka:"zaliczkowa",eko:"EKO"}[x.doc_type]||x.doc_type||"";
                  return ce("option",{key:x.id,value:String(x.id)},
                    (x.number||"—")+" · "+(+x.total_gross||0).toLocaleString("pl-PL",{minimumFractionDigits:2,maximumFractionDigits:2})+" zł"+(tl?" · "+tl:""));
                })
              ),
              (function(){
                var sel=advInvoices.find(function(x){return String(x.id)===String(advInvoiceId);});
                if(!sel||!(billTotal>0))return null;
                var half=billTotal/2,diff=Math.abs((+sel.total_gross||0)-half);
                var ok=diff<=10;
                return ce("div",{style:{fontSize:11,marginTop:6,lineHeight:1.4,color:ok?"var(--gr)":"var(--red, #ef4444)"}},
                  ok?"✓ Kwota zgodna z 50% wyceny ("+half.toLocaleString("pl-PL",{maximumFractionDigits:0})+" zł)"
                    :"⚠ Kwota faktury różni się od 50% wyceny ("+half.toLocaleString("pl-PL",{maximumFractionDigits:0})+" zł) o "+diff.toLocaleString("pl-PL",{maximumFractionDigits:0})+" zł");
              })()
            ),
          advErr?ce("div",{style:{fontSize:12,color:"var(--red, #ef4444)"}},"⚠️ "+advErr):null,
          d.advance_sent_at?ce("div",{style:{fontSize:12,color:"var(--gr)"}},
            "✓ Wysłano "+new Date(d.advance_sent_at).toLocaleString("pl-PL",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"})):null,
          ce("button",{
            onClick:openAdvanceMail,disabled:advBusy||!advInvoiceId,
            style:{padding:"10px 14px",borderRadius:9,border:"none",background:"var(--t1)",color:"#fff",fontSize:13,fontWeight:700,
              cursor:(advBusy||!advInvoiceId)?"not-allowed":"pointer",opacity:(advBusy||!advInvoiceId)?0.5:1}
          },advBusy?"⏳ Przygotowuję…":(d.advance_sent_at?"✉ Wyślij ponownie fakturę + OWU":"✉ Wyślij fakturę + OWU"))
        ):null,

        ce(SectionCard,{icon:"📨",title:"Wycena wysłana klientowi",done:!!d.quote_sent_at},
          d.quote_sent_at
            ?ce("div",{style:{fontSize:12,color:"var(--gr)"}},
              "✓ Wysłano "+new Date(d.quote_sent_at).toLocaleString("pl-PL",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"})
              +(d.quote_sent_kind?" ("+(d.quote_sent_kind==="uproszczona"?"wycena uproszczona":"zamówienie")+")":""))
            :ce("div",{style:{fontSize:12,color:"var(--t3)"}},"Brak śladu wysyłki wyceny z aplikacji (ekran Podsumowanie → Mail do klienta). Mail wysłany poza aplikacją nie jest tu widoczny.")
        ),

        ce(SectionCard,{icon:"✉️",title:"Korespondencja z klientem"},
          ce(DealCorrespondence,{email:(cl&&cl.email)||d.buyer_email||"",onOpenMail:p.onOpenMail?function(m){p.onOpenMail(m,d.id);}:null})
        ),

        ce(SectionCard,{icon:"📅",title:"Spotkanie",done:visitDone},
          ce("div",{style:{display:"flex",gap:8,alignItems:"center"}},
            visitDate?ce("div",{style:{fontSize:13,color:"var(--t1)",flex:1}},
              "📅 "+fmtDate(visitDate)+(visitDate.length>10?" "+visitDate.slice(11,16):"")
            ):ce("div",{style:{fontSize:13,color:"var(--t3)",flex:1}},"Brak terminu"),
            ce(DealDateTimeInput,{
              value:visitDate,
              onChange:setVisitDate,
              onCommit:function(val){persistDealDate("visit_date",val,setVisitDate);},
              title:"Termin spotkania (zapisywany od razu w dealu)",
              style:Object.assign({},INP,{width:"auto"})
            }),
            gcalToken?ce("button",{
              onClick:function(){addToGcal("Pomiar",visitDate,"",function(dt,dur){persistDealDate("visit_date",dt,setVisitDate,true);persistDealDuration("visit_duration_min",dur);},"visit_date");},
              title:"Ustaw termin i dodaj do Google Calendar",
              style:{padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600,flexShrink:0,color:"var(--t1)"}
            },"📅 "+ (visitDate?"Zmień":"Ustaw termin")):null
          ),
          ce("div",null,
            ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"SKĄD KLIENT"),
            ce("select",{
              value:acqCustom?"__custom__":acquisition,
              onChange:function(ev){
                var v=ev.target.value;
                if(v==="__custom__"){
                  setAcqCustom(true);
                  if(ACQUISITION_OPTIONS.indexOf(acquisition)>=0)setAcquisition("");
                } else {
                  setAcqCustom(false);
                  setAcquisition(v);
                }
              },
              style:INP},
              ACQUISITION_OPTIONS.map(function(o,i){return ce("option",{key:i,value:o},o||"— wybierz —");})
                .concat([ce("option",{key:"custom",value:"__custom__"},"Inne (wpisz ręcznie)…")])
            ),
            acqCustom?ce("input",{
              type:"text",value:acquisition,placeholder:"Wpisz źródło, np. Instagram, polecenie sąsiada…",
              onChange:function(ev){setAcquisition(ev.target.value);},
              style:Object.assign({},INP,{marginTop:6})
            }):null,
            (function(){
              // Prowizja: polecający + Polecenie % na wycenie -> kwota trafia do zestawienia w Faktury → Wydatki
              var g=(acquisition&&acquisition!==ACQ_DIRECT&&ACQUISITION_OPTIONS.indexOf(acquisition)>=0)?referralGross(cl):0;
              if(!(g>0))return null;
              return ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:4,lineHeight:1.4}},
                "Polecenie "+(parseFloat(cl.commission)||0)+"% (bez montażu): "+g.toLocaleString("pl-PL")+" zł brutto dla polecającego — wpada do zestawienia prowizji (Faktury → Wydatki) po opłaceniu FV 50%.");
            })()
          ),
          (p.teamUsers||[]).length?ce("div",null,
            ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"PRZYPISANI"),
            ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6}},
              (p.teamUsers||[]).map(function(u){
                var on=(d.assigned_to||[]).indexOf(u.id)>=0;
                return ce("button",{
                  key:u.id,type:"button",
                  onClick:function(){if(p.onToggleAssigned)p.onToggleAssigned(u.id);},
                  style:{display:"flex",alignItems:"center",gap:6,padding:"5px 10px 5px 6px",
                          borderRadius:20,cursor:"pointer",fontFamily:"inherit",fontSize:12,fontWeight:600,
                          border:"1.5px solid "+(on?(u.color||"var(--t1)"):"var(--bd2)"),
                          background:on?(u.color||"var(--t1)"):"transparent",
                          color:on?"#fff":"var(--t2)"}
                },
                  ce("div",{style:{width:16,height:16,borderRadius:"50%",
                                     background:on?"rgba(255,255,255,0.3)":(u.color||"var(--t3)"),
                                     flexShrink:0}}),
                  ce("span",null,u.display_name||u.email)
                );
              })
            )
          ):null,
          ce(CheckRow,{checked:visitDone,onChange:setVisitDone,label:"Spotkanie odbyło się",sublabel:visitDate?("Zaplanowane: "+fmtDate(visitDate)):null})
        ),

        ce(SectionCard,{icon:"🔧",title:"Montaż",done:installDone},
          ce("div",{style:{display:"flex",gap:8,alignItems:"center"}},
            delivDate?ce("div",{style:{fontSize:13,color:"var(--t1)",flex:1}},
              "📅 "+fmtDate(delivDate)+(delivDate.length>10?" "+delivDate.slice(11,16):"")
            ):ce("div",{style:{fontSize:13,color:"var(--t3)",flex:1}},"Brak terminu"),
            ce(DealDateTimeInput,{
              value:delivDate,
              onChange:setDelivDate,
              onCommit:function(val){persistDealDate("delivery_date",val,setDelivDate);},
              title:"Termin montażu (zapisywany od razu w dealu)",
              style:Object.assign({},INP,{width:"auto"})
            }),
            gcalToken?ce("button",{
              onClick:function(){addToGcal("Montaż",delivDate,"",function(dt,dur){persistDealDate("delivery_date",dt,setDelivDate,true);persistDealDuration("delivery_duration_min",dur);},"delivery_date");},
              title:"Ustaw termin i dodaj do Google Calendar",
              style:{padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600,flexShrink:0,color:"var(--t1)"}
            },"📅 "+(delivDate?"Zmień":"Ustaw termin")):null
          ),
          ce("div",{style:{display:"flex",gap:8}},
            ce("div",{style:{flex:1}},
              ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"MONTAŻYSTA"),
              ce("select",{value:installerName,onChange:function(ev){setInstallerName(ev.target.value);},style:INP},
                INSTALLER_OPTIONS.map(function(o,i){return ce("option",{key:i,value:o},o||"— wybierz —");})
              )
            ),
            null
          ),
          d.stage==="montaz"?ce(RailScrapHint,{client:cl}):null,
          ce(CheckRow,{checked:installDone,onChange:setInstallDone,label:"Montaż zrealizowany",sublabel:delivDate?("Zaplanowany: "+fmtDate(delivDate)+(installerName?" — "+installerName:"")):null}),

          ce("div",{style:{borderTop:"1px dashed var(--bd2)",marginTop:4,paddingTop:10}},
            ce("div",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.08em",color:"var(--t2)",textTransform:"uppercase",marginBottom:8}},"TERMIN 2 — WIESZANIE I PRASOWANIE"),
            ce("div",{style:{display:"flex",gap:8,alignItems:"center"}},
              delivDate2?ce("div",{style:{fontSize:13,color:"var(--t1)",flex:1}},
                "📅 "+fmtDate(delivDate2)+(delivDate2.length>10?" "+delivDate2.slice(11,16):"")
              ):ce("div",{style:{fontSize:13,color:"var(--t3)",flex:1}},"Brak terminu"),
              delivDate2?ce("button",{
                type:"button",
                onClick:function(){persistDealDate("delivery_date2","",setDelivDate2);},
                title:"Usuń termin",
                style:{padding:"8px 10px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:14,color:"var(--t3)",flexShrink:0}
              },"✕"):null,
              gcalToken?ce("button",{
                onClick:function(){addToGcal(installLabel2||"Wieszanie",delivDate2,"",function(dt,dur){persistDealDate("delivery_date2",dt,setDelivDate2,true);persistDealDuration("delivery2_duration_min",dur);},"delivery_date2");},
                title:"Ustaw termin i dodaj do Google Calendar",
                style:{padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600,flexShrink:0,color:"var(--t1)"}
              },"📅 "+(delivDate2?"Zmień":"Ustaw termin")):null
            ),
            ce("div",{style:{display:"flex",gap:8}},
              ce("div",{style:{flex:1}},
                ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"OPIS (domyślnie: Wieszanie)"),
                ce("input",{type:"text",value:installLabel2,onChange:function(ev){setInstallLabel2(ev.target.value);},placeholder:"Wieszanie",style:INP})
              )
            ),
            ce("div",{style:{display:"flex",gap:8}},
              ce("div",{style:{flex:1}},
                ce("label",{style:{fontSize:11,color:"var(--t3)",display:"block",marginBottom:4}},"MONTAŻYSTA"),
                ce("select",{value:installerName2,onChange:function(ev){setInstallerName2(ev.target.value);},style:INP},
                  INSTALLER_OPTIONS.map(function(o,i){return ce("option",{key:i,value:o},o||"— wybierz —");})
                )
              ),
     null
            )
          )
        ),

        ce(SectionCard,{icon:"✅",title:"Start realizacji",done:!!d.payment_confirm_sent_at},
          ce(CheckRow,{
            checked:!!d.payment_confirm_sent_at,
            onChange:function(v){markPaymentStartSent(v?new Date().toISOString():null);},
            label:"Wysłano potwierdzenie wpłaty i start realizacji",
            sublabel:d.payment_confirm_sent_at?"Wysłano "+new Date(d.payment_confirm_sent_at).toLocaleDateString("pl-PL"):"Wpłata zarejestrowana, zlecenie rusza",
            action:cl?ce("button",{
              onClick:function(ev){ev.stopPropagation();openPaymentStartMail();},
              disabled:payPrepBusy,
              title:"Wyślij klientowi potwierdzenie wpłaty i informację o rozpoczęciu realizacji (przy fakturze EKO: zamówienie + OWU, bez wzmianki o płatności)",
              style:{flexShrink:0,padding:"6px 10px",borderRadius:8,border:"1px solid var(--violet, #7c3aed)",background:"var(--bg)",color:"var(--violet, #7c3aed)",cursor:"pointer",fontSize:11,fontWeight:600}
            },payPrepBusy?"⏳ Przygotowuję…":(d.payment_confirm_sent_at?"✉ Wyślij ponownie":"✉ Wyślij")):null
          })
        ),

        ce(SectionCard,{icon:"⏳",title:"Deadline"},
          ce("div",{style:{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}},
            deadline?ce("div",{style:{fontSize:13,color:"var(--t1)",flex:1,minWidth:110}},"⏳ "+fmtDate(deadline))
              :ce("div",{style:{fontSize:13,color:"var(--t3)",flex:1,minWidth:110}},"Brak terminu"),
            ce("input",{
              type:"date",value:deadline,
              onChange:function(ev){
                var v=ev.target.value;
                // zapis dopiero przy pełnej, sensownej dacie (nie przy wpisywaniu roku z klawiatury)
                if(v===""||/^20\d\d-\d\d-\d\d$/.test(v))persistDealDate("deadline",v,setDeadline);else setDeadline(v);
              },
              title:"Deadline zamówienia (zapisywany od razu w dealu)",
              style:Object.assign({},INP,{flex:"0 0 160px",width:"auto"})
            }),
            ce("button",{
              onClick:function(){persistDealDate("deadline",deadlineFromNow(),setDeadline);},
              title:"Ustaw deadline na 4 tygodnie od dziś",
              style:{padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600,flexShrink:0,color:"var(--t1)"}
            },"+4 tyg."),
            deadline?ce("button",{
              onClick:function(){persistDealDate("deadline","",setDeadline);},
              title:"Usuń deadline",
              style:{padding:"8px 12px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",cursor:"pointer",fontSize:13,flexShrink:0,color:"var(--t3)"}
            },"✕"):null
          )
        ),

        ce(SectionCard,{icon:"📦",title:"Etapy zamówienia",done:ORDER_STEPS.every(function(s){return !!d[s.field];})},
          ORDER_STEPS.map(function(st){
            return ce(CheckRow,{key:st.field,checked:!!d[st.field],onChange:function(){toggleOrderStep(st.field);},
              label:st.icon+" "+st.doneLabel,
              sublabel:st.field==="order_sewing"?(sewingOrders.length
                ?sewingOrders.map(function(o){return o.house+(o.sent_date?" · wysłano "+fmtSewDate(o.sent_date):"")+(o.term?" · termin: "+o.term:"");}).join("\n")
                :(sewingHouse&&sewingHouse!=="__custom__"?(sewingHouse+(sewingTerm?" · termin: "+sewingTerm:"")):null)):null});
          }),
          (ORDER_STEPS.every(function(s){return !!d[s.field];})&&d.stage==="realizacja")
            ?ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.4}},"✓ Wszystko zamówione — deal przeniesiony do Realizacji")
            :null
        ),

        ce(SectionCard,{icon:"✂️",title:"Zamówienie szycia",done:!!d.order_sewing},
          sewingOrders.length?ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
            ce("label",{style:{fontSize:11,color:"var(--t3)"}},"WYSŁANE ZLECENIA ("+sewingOrders.length+")"),
            sewingOrders.map(function(o,i){
              return ce("div",{key:i,style:{display:"flex",alignItems:"flex-start",gap:8,padding:"8px 10px",borderRadius:8,background:"var(--bg)",fontSize:12,lineHeight:1.4,color:"var(--t1)"}},
                ce("div",{style:{flex:1}},
                  ce("div",{style:{fontWeight:600}},o.house),
                  ce("div",{style:{color:"var(--t3)"}},(o.sent_date?"wysłano "+fmtSewDate(o.sent_date):"")+(o.term?(o.sent_date?" · ":"")+"termin: "+o.term:""))),
                ce("button",{onClick:function(){removeSewingOrder(i);},title:"Usuń wpis",style:{border:"none",background:"none",cursor:"pointer",color:"var(--t3)",fontSize:14,padding:0}},"✕"));
            })
          ):null,
          newSewOrder
            ?ce("div",{style:{display:"flex",flexDirection:"column",gap:8,padding:10,borderRadius:8,background:"var(--bg)"}},
                ce("select",{value:newSewOrder.house,onChange:function(ev){setNewSewOrder(Object.assign({},newSewOrder,{house:ev.target.value}));},style:INP},
                  ce("option",{value:""},"— wybierz szwalnię —"),
                  SEWING_HOUSES_OPT.map(function(o,i){return ce("option",{key:i,value:o},o);}),
                  ce("option",{value:"__custom__"},"— inna (wpisz) —")),
                newSewOrder.house==="__custom__"?ce("input",{type:"text",value:newSewOrder.custom||"",placeholder:"Nazwa szwalni...",onChange:function(ev){setNewSewOrder(Object.assign({},newSewOrder,{custom:ev.target.value}));},style:INP}):null,
                ce("input",{type:"date",value:newSewOrder.sent_date,onChange:function(ev){setNewSewOrder(Object.assign({},newSewOrder,{sent_date:ev.target.value}));},style:INP}),
                ce("input",{type:"text",value:newSewOrder.term,placeholder:"Termin realizacji, np. 25.04.2026",onChange:function(ev){setNewSewOrder(Object.assign({},newSewOrder,{term:ev.target.value}));},style:INP}),
                ce("div",{style:{display:"flex",gap:8}},
                  ce("button",{onClick:addSewingOrder,style:{padding:"8px 14px",borderRadius:9,border:"none",background:"var(--t1)",color:"var(--bg)",cursor:"pointer",fontSize:13,fontWeight:600}},"Dodaj"),
                  ce("button",{onClick:function(){setNewSewOrder(null);},style:{padding:"8px 14px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t2)",cursor:"pointer",fontSize:13}},"Anuluj")))
            :ce("button",{onClick:function(){setNewSewOrder({house:"",sent_date:"",term:""});},style:{alignSelf:"flex-start",padding:"6px 12px",borderRadius:9,border:"1px dashed var(--bd2)",background:"none",color:"var(--t2)",cursor:"pointer",fontSize:12}},"+ Dodaj zlecenie")
        ),

        // Odebrane ze szwalni — odhaczasz, co z wyceny jest już uszyte i leży na stanie;
        // licznik widać w nagłówku karty i na kafelku deala w CRM.
        sewnItems.length?ce(SectionCard,{icon:"📦",title:"Odebrane — na stanie (szwalnia / plisy / żaluzje)",done:sewnReceivedCount===sewnItems.length},
          ce("div",{style:{fontSize:11,color:"var(--t3)",lineHeight:1.5}},
            "Zaznacz zasłony, rolety, plisy i żaluzje, które już odebrałeś — będą widoczne jako gotowe do montażu. Odebrano: "+sewnReceivedCount+" z "+sewnItems.length+"."),
          sewnItems.map(function(it,i){
            var rcv=sewingReceived[it.key];
            var showRoom=i===0||sewnItems[i-1].room!==it.room;
            return ce(Fragment,{key:it.key},
              showRoom&&it.room?ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t2)",textTransform:"uppercase",letterSpacing:"0.06em",marginTop:i===0?0:4}},it.room):null,
              ce(CheckRow,{checked:!!rcv,onChange:function(){toggleSewnReceived(it.key);},
                label:it.label+(it.qty>1?" ×"+it.qty:"")+(it.win?" — "+it.win:""),
                sublabel:[it.fabric,it.dim,rcv?"odebrano "+fmtSewDate(rcv):""].filter(Boolean).join("\n")}));
          }),
          ce("div",{style:{display:"flex",gap:8}},
            sewnReceivedCount<sewnItems.length?ce("button",{onClick:function(){setAllSewnReceived(true);},style:{padding:"6px 12px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t2)",cursor:"pointer",fontSize:12}},"Zaznacz wszystko"):null,
            sewnReceivedCount>0?ce("button",{onClick:function(){setAllSewnReceived(false);},style:{padding:"6px 12px",borderRadius:9,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t3)",cursor:"pointer",fontSize:12}},"Wyczyść"):null)
        ):null,

        ce(SectionCard,{icon:"🌟",title:"Obsługa posprzedażowa",done:reviewSent&&invoiceSent&&washingSent},
          ce(CheckRow,{
            checked:reviewSent,onChange:function(v){markFlagSent("review_sent",setReviewSent,v);},label:"Wysłano prośbę o opinię",sublabel:"Google / Facebook / referencja",
            action:cl?ce("button",{
              onClick:function(ev){ev.stopPropagation();openMailTplModal("opinia");},
              title:"Wyślij prośbę o opinię mailem",
              style:{flexShrink:0,padding:"6px 10px",borderRadius:8,border:"1px solid var(--violet, #7c3aed)",background:"var(--bg)",color:"var(--violet, #7c3aed)",cursor:"pointer",fontSize:11,fontWeight:600}
            },"✉ Wyślij"):null
          }),
          ce(CheckRow,{
            checked:washingSent,onChange:function(v){markFlagSent("washing_sent",setWashingSent,v);},label:"Wysłano instrukcję prania",sublabel:"Pielęgnacja i konserwacja tkanin",
            action:cl?ce("button",{
              onClick:function(ev){ev.stopPropagation();openMailTplModal("instrukcja");},
              title:"Wyślij instrukcję prania i czyszczenia mailem",
              style:{flexShrink:0,padding:"6px 10px",borderRadius:8,border:"1px solid var(--violet, #7c3aed)",background:"var(--bg)",color:"var(--violet, #7c3aed)",cursor:"pointer",fontSize:11,fontWeight:600}
            },"✉ Wyślij"):null
          }),
          ce(CheckRow,{checked:invoiceSent,onChange:function(v){markFlagSent("invoice_sent",setInvoiceSent,v);},label:"Wysłano fakturę (FV)",sublabel:"Dokument księgowy do klienta"})
        ),

        ce("div",{style:{marginBottom:12,breakInside:"avoid",WebkitColumnBreakInside:"avoid"}},
          ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"NOTATKI"),
          ce("textarea",{value:notes,onChange:function(ev){setNotes(ev.target.value);},rows:3,placeholder:"Uwagi, szczegóły rozmowy...",style:Object.assign({},INP,{resize:"vertical",lineHeight:1.6})})
        ),

        ce("div",{style:{marginBottom:16,breakInside:"avoid",WebkitColumnBreakInside:"avoid"}},
          ce("div",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",marginBottom:8}},"ZAŁĄCZNIKI"),
          attachments.map(function(a){
            return ce("div",{key:a.id,style:{display:"flex",alignItems:"center",gap:8,marginBottom:6}},
              ce("a",{href:a.url,target:"_blank",rel:"noopener noreferrer",style:{flex:1,fontSize:12,color:"var(--t1)",textDecoration:"none",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},a.name||a.url),
              ce("button",{onClick:function(){deleteAttach(a.id);},style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:14,padding:"2px 4px"}},"×")
            );
          }),
          ce("label",{style:{display:"inline-flex",alignItems:"center",gap:6,padding:"7px 12px",borderRadius:8,border:"1px dashed var(--bd2)",cursor:"pointer",fontSize:12,color:"var(--t2)"}},
            ce("input",{type:"file",style:{display:"none"},onChange:function(ev){var f=ev.target.files&&ev.target.files[0];if(f)uploadFile(f);ev.target.value="";}}),
            uploading?"⏳ Wgrywam...":"⬆ Dodaj plik PDF / zdjęcie"
          )
        )
        ),

        ce("div",{style:{display:"flex",gap:8,justifyContent:"flex-end",position:"sticky",bottom:0,zIndex:5,background:"var(--bg)",padding:"12px 0 4px",marginTop:4,borderTop:"1px solid var(--bd2)"}},
          ce("button",{
            onClick:save,disabled:busy,
            style:{flex:"0 1 320px",padding:"13px",borderRadius:11,border:"none",background:"var(--t1)",color:"#fff",fontSize:14,fontWeight:700,cursor:busy?"not-allowed":"pointer",opacity:busy?0.6:1}
          },busy?"⏳ Zapisuję...":"Zapisz zmiany"),
          ce("button",{
            onClick:function(){if(confirm("Usunąć tego deala?"))p.onDelete();},
            style:{padding:"13px 16px",borderRadius:11,border:"1px solid #fca5a5",background:"transparent",color:"#ef4444",fontSize:13,cursor:"pointer",fontWeight:600}
          },"🗑")
        )

      )
    )
    ,

    // Modal: wysyłka maila (Opinia / Instrukcja prania) wg szablonu z bazy — analogicznie do wysyłki faktury w module Faktury
    mailKind?ce("div",{
      onClick:function(){if(!mailBusy)setMailKind(null);},
      style:{position:"fixed",top:0,left:0,right:0,bottom:0,zIndex:3200,
        background:"rgba(0,0,0,0.5)",display:"flex",alignItems:"center",justifyContent:"center",padding:16}
    },
      ce("div",{
        onClick:function(ev){ev.stopPropagation();},
        style:{background:"var(--bg)",borderRadius:18,width:"100%",maxWidth:560,
          maxHeight:"92vh",overflowY:"auto",boxShadow:"0 24px 64px rgba(0,0,0,0.3)"}
      },
        // Nagłówek
        ce("div",{style:{
          display:"flex",alignItems:"center",gap:12,padding:"18px 22px",
          borderBottom:"1px solid var(--bd2)",position:"sticky",top:0,background:"var(--bg)",
          borderRadius:"18px 18px 0 0",zIndex:1
        }},
          ce("div",{style:{
            width:38,height:38,borderRadius:10,flexShrink:0,fontSize:18,
            background:"rgba(124,58,237,0.12)",display:"flex",alignItems:"center",justifyContent:"center"
          }},"📤"),
          ce("div",{style:{flex:1,minWidth:0}},
            ce("div",{style:{fontSize:15,fontWeight:800,color:"var(--t1)"}},
              mailKind==="opinia"?"Prośba o opinię":mailKind==="zaliczka"?"Faktura zaliczkowa i OWU":mailKind==="faktura"?(billMailIdx===0?"Faktura zaliczkowa i OWU":"Faktura dla klienta"):mailKind==="ponaglenie"?"Ponaglenie do zapłaty":mailKind==="wplata_start"?(payEko?"Zamówienie i start realizacji":"Potwierdzenie wpłaty i start realizacji"):"Instrukcja prania i czyszczenia"
            ),
            ce("div",{style:{fontSize:12,color:"var(--t3)",marginTop:1}},"Wysyłka z Twojej skrzynki ("+mailProviderLabel()+")")
          ),
          ce("button",{onClick:function(){setMailKind(null);},disabled:mailBusy,
            style:{border:"none",background:"var(--bg2, #f1f1ee)",color:"var(--t2)",borderRadius:8,
              width:30,height:30,fontSize:16,cursor:mailBusy?"not-allowed":"pointer",flexShrink:0,lineHeight:1}
          },"×")
        ),
        // Treść
        ce("div",{style:{padding:"18px 22px 22px",display:"flex",flexDirection:"column",gap:14}},
          ce("div",null,
            ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"Do"),
            ce("input",{value:mailTo,onChange:function(ev){setMailTo(ev.target.value);},
              placeholder:"adres@email.pl, drugi@email.pl",style:INP}),
            ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:5}},
              "Możesz dodać kilka adresów oddzielając przecinkiem — np. mąż/żona klientki")
          ),
          mailKind==="wplata_start"&&!payEko?ce("div",null,
            ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"Czas realizacji"),
            ce("select",{value:String(mailWeeks),onChange:function(ev){changePaymentWeeks(ev.target.value);},style:INP},
              deadline?ce("option",{value:"deadline"},"Data z deadline'u karty ("+fmtDate(deadline)+")"):null,
              [1,2,3,4,5,6,7,8,9,10,11,12].map(function(n){
                return ce("option",{key:n,value:String(n)},"ok. "+n+" "+(n===1?"tydzień":(n>=2&&n<=4)?"tygodnie":"tygodni"));
              })
            ),
            ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:5}},
              "Zmiana wstawia termin do treści maila od nowa (nadpisuje ręczne poprawki w treści).")
          ):null,
          ce("div",null,
            ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"Temat"),
            ce("input",{value:mailSubject,onChange:function(ev){setMailSubject(ev.target.value);},style:INP})
          ),
          ce("div",{style:{display:"flex",flexDirection:"column",flex:1,minHeight:0}},
            ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"Treść"),
            ce(RichTextEditor,{value:mailBodyText,onChange:setMailBodyText,minHeight:200,bg:"var(--bg2)",
              placeholder:"Wpisz treść wiadomości…"}),
            // Podpis z Poczta → Ustawienia — doklejany automatycznie przy wysyłce
            mailSig===undefined?null
              :mailSig
                ?ce("div",{style:{marginTop:8,padding:"10px 12px",border:"1px dashed var(--bd2)",borderRadius:8,background:"var(--bg)"}},
                  ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:6,fontStyle:"italic"}},
                    "ℹ️ Podpis (doklejany automatycznie) — zmienisz go w Poczta → Ustawienia."),
                  mailSig.html?ce("div",{style:{fontSize:13,color:"var(--t1)",lineHeight:1.6},
                    dangerouslySetInnerHTML:{__html:mailSig.html}}):null,
                  mailSig.imageUrl?ce("img",{src:mailSig.imageUrl,alt:"",
                    style:{maxWidth:200,maxHeight:90,display:"block",marginTop:mailSig.html?8:0}}):null)
                :ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:6,fontStyle:"italic"}},
                  "ℹ️ Brak podpisu dla tego konta — ustaw go w Poczta → Ustawienia, a będzie doklejany do maili.")
          ),
          ce("div",null,
            ce("label",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.07em",color:"var(--t2)",textTransform:"uppercase",display:"block",marginBottom:6}},"Załączniki"),
            mailAttachments.length===0?ce("div",{style:{fontSize:12,color:"var(--t3)",fontStyle:"italic",marginBottom:8}},"Brak załączników"):null,
            ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:8}},
              mailAttachments.map(function(a){
                return ce("div",{key:a.id,style:{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",
                  borderRadius:9,background:"var(--bg2, #f4f4f2)",border:"1px solid var(--bd2)"}},
                  ce("span",{style:{fontSize:14}},a.type==="upload"?"📎":"📄"),
                  ce("span",{style:{flex:1,fontSize:12,color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},a.name),
                  a.size?ce("span",{style:{fontSize:11,color:"var(--t3)",flexShrink:0}},Math.round(a.size/1024)+" KB"):null,
                  ce("button",{onClick:function(){previewMailAttachment(a);},title:"Podgląd",
                    style:{border:"none",background:"none",color:"var(--t2)",cursor:"pointer",fontSize:14,padding:"2px 4px",flexShrink:0}},"👁"),
                  ce("button",{onClick:function(){removeMailAttachment(a.id);},
                    style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:15,padding:"2px 4px",flexShrink:0}},"×")
                );
              })
            ),
            ce("label",{style:{display:"inline-flex",alignItems:"center",gap:6,padding:"8px 14px",borderRadius:9,
              border:"1px dashed var(--bd2)",cursor:"pointer",fontSize:12,color:"var(--t2)",fontWeight:600}},
              ce("input",{type:"file",style:{display:"none"},onChange:function(ev){var f=ev.target.files&&ev.target.files[0];if(f)addManualAttachment(f);ev.target.value="";}}),
              "⬆ Dodaj załącznik"
            )
          ),
          mailMsg?ce("div",{style:{padding:"10px 14px",background:"var(--grl, rgba(16,185,129,0.12))",
            borderRadius:9,fontSize:13,color:"var(--gr, #059669)"}},mailMsg):null,
          mailErr?ce("div",{style:{padding:"10px 14px",background:"var(--red-l, rgba(239,68,68,0.12))",
            borderRadius:9,fontSize:13,color:"var(--red, #dc2626)"}},"⚠️ "+mailErr):null,
          ce("div",{style:{display:"flex",gap:10,justifyContent:"flex-end",paddingTop:6,borderTop:"1px solid var(--bd2)"}},
            ce("button",{onClick:function(){setMailKind(null);},disabled:mailBusy,
              style:{padding:"11px 20px",borderRadius:10,border:"1px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:13,fontWeight:600,cursor:mailBusy?"not-allowed":"pointer"}},"Anuluj"),
            ce("button",{onClick:sendTplEmail,disabled:mailBusy||!mailSubject.trim()||!mailTo.trim(),
              style:{padding:"11px 22px",borderRadius:10,border:"none",background:"var(--t1)",color:"#fff",fontSize:13,fontWeight:700,
                cursor:(mailBusy||!mailSubject.trim()||!mailTo.trim())?"not-allowed":"pointer",opacity:(mailBusy||!mailSubject.trim()||!mailTo.trim())?0.6:1}},
              mailBusy?"⏳ Wysyłam...":"📤 Wyślij")
          )
        )
      )
    ):null

    ,

    // Popup: edytor faktury (pierwsze / drugie 50%) — ten sam InvoiceEditor co w module Faktury.
    // Kliknięcie tła celowo nie zamyka (żeby nie stracić wpisanych danych) — tylko Anuluj / Wróć.
    billEditor?ce("div",{
      style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:3000,display:"flex",
        alignItems:"flex-start",justifyContent:"center",padding:"16px",overflowY:"auto"}
    },
      ce("div",{style:{background:"var(--bg)",borderRadius:18,width:"100%",maxWidth:960,padding:"20px 22px",
        boxShadow:"0 24px 64px rgba(0,0,0,0.3)",boxSizing:"border-box"}},
        ce(InvoiceEditor,{
          invoice:billEditor.invoice, settings:billSettings||{}, entity:billEditor.entity||{},
          clients:cl?[cl]:[], deals:[d],
          onSave:onBillInvoiceSaved,
          onClose:function(){setBillEditor(null);}
        })
      )
    ):null,

    gcalDraft?ce("div",{
      style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",zIndex:3100,display:"flex",alignItems:"center",justifyContent:"center",padding:"12px"},
      onClick:function(ev){if(ev.target===ev.currentTarget)setGcalDraft(null);}
    },
      ce("div",{style:{background:"var(--bg)",borderRadius:16,padding:24,width:"100%",maxWidth:380,boxShadow:"0 8px 40px rgba(0,0,0,0.25)"}},
        ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:4}},"📅 Dodaj do kalendarza"),
        // Podsumowanie terminu (tylko info, nie edytowalne)
        ce("div",{style:{marginBottom:12}},
          ce("label",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",display:"block",marginBottom:4}},"DATA"),
          ce("input",{type:"date",value:gcalDraft.date,style:Object.assign({},INP),
            onChange:function(ev){setGcalDraft(function(d){return Object.assign({},d,{date:ev.target.value});});}})
        ),
        ce("div",{style:{display:"flex",gap:8,marginBottom:12}},
          ce("div",{style:{flex:1}},
            ce("label",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",display:"block",marginBottom:4}},"OD"),
            ce("select",{value:gcalDraft.timeFrom,style:Object.assign({},INP),
              onChange:function(ev){
                var v=ev.target.value;
                setGcalDraft(function(d){
                  // Przesuń godzinę końca razem ze startem (zachowaj czas trwania, domyślnie 3 h dla montażu)
                  var toMin=function(t){var a=String(t||"").split(":");return parseInt(a[0],10)*60+parseInt(a[1]||"0",10);};
                  var dur=toMin(d.timeTo)-toMin(d.timeFrom);
                  if(!(dur>0))dur=d.durMin||180;
                  var e=Math.min(toMin(v)+dur,23*60+45);
                  var nt=String(Math.floor(e/60)).padStart(2,"0")+":"+String(e%60).padStart(2,"0");
                  return Object.assign({},d,{timeFrom:v,timeTo:nt});
                });
              }},
              (function(){var opts=[];for(var h=6;h<22;h++){["00","15","30","45"].forEach(function(m){opts.push(String(h).padStart(2,"0")+":"+m);});}return opts.map(function(o){return ce("option",{key:o,value:o},o);});})())
          ),
          ce("div",{style:{flex:1}},
            ce("label",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",display:"block",marginBottom:4}},"DO"),
            ce("select",{value:gcalDraft.timeTo,style:Object.assign({},INP),
              onChange:function(ev){setGcalDraft(function(d){return Object.assign({},d,{timeTo:ev.target.value});});}},
              (function(){var opts=[];for(var h=6;h<24;h++){["00","15","30","45"].forEach(function(m){opts.push(String(h).padStart(2,"0")+":"+m);});}return opts.map(function(o){return ce("option",{key:o,value:o},o);});})())
          )
        ),
        // Uwaga
        ce("div",{style:{marginBottom:16}},
          ce("label",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",display:"block",marginBottom:4}},"UWAGA (opcjonalnie)"),
          ce("input",{type:"text",value:gcalDraft.note,placeholder:"np. dzie\u0144 wcze\u015bniej zadzwoni\u0107...",style:Object.assign({},INP),autoFocus:true,
            onChange:function(ev){setGcalDraft(function(d){return Object.assign({},d,{note:ev.target.value});});},
            onKeyDown:function(ev){if(ev.key==="Enter")submitGcalDraft();if(ev.key==="Escape")setGcalDraft(null);}})
        ),
        gcalDraft.canMontaz?ce("label",{style:{display:"flex",alignItems:"flex-start",gap:8,fontSize:12,color:"var(--t2)",marginTop:-4,marginBottom:16,cursor:"pointer"}},
          ce("input",{type:"checkbox",checked:gcalDraft.withMontaz!==false,style:{marginTop:2},
            onChange:function(ev){var v=ev.target.checked;setGcalDraft(function(x){return Object.assign({},x,{withMontaz:v});});}}),
          "Dołącz link do listy „Do montażu” (montażysta otworzy ją z kalendarza, bez ceny)"
        ):null,
        // Info kalendarze
        ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:16,padding:"8px 10px",background:"var(--bg2)",borderRadius:8}},
          "📅 Dodaje do: ",
          (function(){
            var primaryCal=(calList.find(function(c){return c.primary;})||calList[0]||{});
            var instCal=calList.find(function(c){return c.id===gcalDraft.calId;});
            var labels=[];
            if(instCal&&instCal.id!==primaryCal.id)labels.push(instCal.summary||installerName||gcalDraft.calId);
            if(!(instCal&&instCal.id!==primaryCal.id)||gcalDraft.addPrimary===true)labels.push(primaryCal.summary||"primary");
            return labels.join(" + ");
          })()
        ),
        gcalDraft.missingInstaller?ce("div",{style:{fontSize:12,color:"#b45309",background:"#fef3c7",border:"1px solid #f59e0b",borderRadius:8,padding:"8px 10px",marginTop:-8,marginBottom:16}},
          "⚠ Nie znaleziono kalendarza montażysty „"+gcalDraft.missingInstaller+"” — montażysta nie zobaczy tego terminu. Wybierz kalendarz ręcznie lub udostępnij go temu kontu Google."
        ):null,
        // Opcja: nie dodawaj do kalendarza głównego (gdy na montaż jedzie sam montażysta)
        (function(){
          var primaryCal=(calList.find(function(c){return c.primary;})||calList[0]||{});
          if(!gcalDraft.calId||gcalDraft.calId===primaryCal.id)return null;
          return ce("label",{style:{display:"flex",alignItems:"center",gap:8,fontSize:12,color:"var(--t2)",marginTop:-8,marginBottom:16,cursor:"pointer"}},
            ce("input",{type:"checkbox",checked:gcalDraft.addPrimary===true,
              onChange:function(ev){var v=ev.target.checked;setGcalDraft(function(d){return Object.assign({},d,{addPrimary:v});});}}),
            "Dodaj też do kalendarza "+(primaryCal.summary||"głównego")
          );
        })(),
        // Przyciski
        ce("div",{style:{display:"flex",gap:8}},
          ce("button",{
            onClick:function(){setGcalDraft(null);},
            style:{flex:1,padding:"10px",borderRadius:9,border:"1px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:13,cursor:"pointer"}
          },"Anuluj"),
          ce("button",{
            onClick:submitGcalDraft,
            disabled:gcalDraft.saving,
            style:{flex:2,padding:"10px",borderRadius:9,border:"none",background:"#4285f4",color:"#fff",fontSize:13,fontWeight:700,cursor:gcalDraft.saving?"wait":"pointer"}
          },gcalDraft.saving?"⏳ Dodaję...":"✅ Dodaj do kalendarza")
        )
      )
    ):null
  );
}

// ── CRM KALENDARZ ────────────────────────────────────────────────────────────
// Stałe re-eksportowane z gcal.js dla wstecznej kompatybilności
export { GCAL_CLIENT_ID, GCAL_SCOPES };

export function CRMKalendarz(p){
  // p: deals, clients, onDealClick
  // Token i GSI przekazywane z ScreenCRM (przeżywają przełączanie zakładek)
  var gcalToken=p.gcalToken, setGcalToken=p.setGcalToken, gsiReady=p.gsiReady;
  var sEvents=useState([]),gcalEvents=sEvents[0],setGcalEvents=sEvents[1];
  var sLoadingEv=useState(false),loadingEv=sLoadingEv[0],setLoadingEv=sLoadingEv[1];
  var sErrEv=useState(null),errEv=sErrEv[0],setErrEv=sErrEv[1];
  var sView=useState("week"),calView=sView[0],setCalView=sView[1];
  var sRefDate=useState(function(){return new Date();}),refDate=sRefDate[0],setRefDate=sRefDate[1];
  var sNewEv=useState(null),newEvDraft=sNewEv[0],setNewEvDraft=sNewEv[1];
  var sCalList=useState([]),calList=sCalList[0],setCalList=sCalList[1];
  var sSelGcalEv=useState(null),selectedGcalEv=sSelGcalEv[0],setSelectedGcalEv=sSelGcalEv[1];
  var sSelDeal=useState(null),selectedDeal=sSelDeal[0],setSelectedDeal=sSelDeal[1];
  var sCalendarDeals=useState(p.deals||[]),calendarDeals=sCalendarDeals[0],setCalendarDeals=sCalendarDeals[1];
  var sDragOver=useState(null),dragOverDay=sDragOver[0],setDragOverDay=sDragOver[1];
  var dragEvRef=React.useRef(null);
  function openDealEventPreview(ev){
    var twinKey=dealKey(ev.deal.id,{visit:"visit_date",delivery:"delivery_date",delivery2:"delivery_date2",followup:"followup_date"}[ev.type]);
    var twin=gcalEvents.find(function(g){return eventDealKey(g)===twinKey;});
    if(twin){setSelectedGcalEv(twin);return;}
    var deal=ev.deal,client=(p.clients||[]).find(function(c){return String(c.id)===String(deal.client_id);})||{};
    var address=[client.addr,[client.postal,client.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    var start=new Date(ev.date),end=dealEventEnd(start,ev.client,ev.type,deal);
    setSelectedGcalEv({id:"crm-"+deal.id+"-"+ev.type,summary:ev.label+" — "+ev.client,start:{dateTime:start.toISOString()},end:{dateTime:end.toISOString()},location:address,description:["Klient: "+(client.name||ev.client),client.phone?"Telefon: "+client.phone:null,deal.installer_name?"Montażysta: "+deal.installer_name:null].filter(Boolean).join("\n"),_calName:"Termin z CRM",_readOnly:false,_crmDealId:deal.id,_crmDateField:ev.type==="visit"?"visit_date":(ev.type==="delivery2"?"delivery_date2":(ev.type==="delivery"?"delivery_date":"followup_date"))});
  }

  // Fetch zdarzeń gdy mamy token i zmienia się refDate/view
  React.useEffect(function(){
    if(!gcalToken) return;
    fetchCalendarList(gcalToken);
  },[gcalToken, refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), calView]);

  function fetchCalendarList(token){
    function doFetch(t){
      return fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer",{
        headers:{Authorization:"Bearer "+t}
      });
    }
    doFetch(token)
      .then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return doFetch(fresh);});}
        return r;
      })
      .then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();})
      .then(function(data){
        var items=(data.items||[]).map(function(c){
          return {id:c.id,summary:c.summary,color:c.backgroundColor||"#4285f4",primary:!!c.primary};
        });
        // primary first, then alphabetic
        items.sort(function(a,b){
          if(a.primary&&!b.primary)return -1;
          if(!a.primary&&b.primary)return 1;
          return (a.summary||"").localeCompare(b.summary||"","pl");
        });
        setCalList(items);
        // Przekaż świeżo pobraną listę bezpośrednio — stan React może być
        // jeszcze nieaktualny, co wcześniej powodowało brak części wydarzeń
        // przy pierwszym wejściu do kalendarza.
        fetchEvents(token, items);
      })
      .catch(function(){});
  }

  function login(){
    if(!gsiReady){setErrEv("Biblioteka Google jeszcze się ładuje, spróbuj za chwilę.");return;}
    gcalLogin().then(function(tok){
      setGcalToken(tok);
      setErrEv(null);
    }).catch(function(e){
      setErrEv("Błąd logowania: "+(e.message||"nieznany"));
    });
  }

  function logout(){
    gcalLogout().finally(function(){
      setGcalToken(null);
      setGcalEvents([]);
    });
  }

  function fetchEvents(token, calendarsOverride){
    setLoadingEv(true);setErrEv(null);
    // Oblicz zakres dat wg widoku
    var from,to;
    if(calView==="week"){
      var dow=refDate.getDay();
      var mon=new Date(refDate);mon.setDate(refDate.getDate()-(dow===0?6:dow-1));mon.setHours(0,0,0,0);
      var sun=new Date(mon);sun.setDate(mon.getDate()+6);sun.setHours(23,59,59,999);
      from=mon;to=sun;
    } else if(calView==="day"){
      from=new Date(refDate);from.setHours(0,0,0,0);
      to=new Date(refDate);to.setHours(23,59,59,999);
    } else {
      from=new Date(refDate.getFullYear(),refDate.getMonth(),1);
      to=new Date(refDate.getFullYear(),refDate.getMonth()+1,0,23,59,59,999);
    }
    // Lista kalendarzy do odpytania: jeśli mamy listę, pobierz ze wszystkich; w przeciwnym razie tylko primary
    var calsToFetch = calendarsOverride&&calendarsOverride.length
      ? calendarsOverride
      : (calList.length>0 ? calList : [{id:"primary",summary:"",color:"#4285f4",primary:true}]);
    function buildUrl(calId){
      return "https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(calId)+"/events"
        +"?timeMin="+encodeURIComponent(from.toISOString())
        +"&timeMax="+encodeURIComponent(to.toISOString())
        +"&singleEvents=true&orderBy=startTime&maxResults=200";
    }
    function doFetchOne(calMeta,t){
      return fetch(buildUrl(calMeta.id),{headers:{Authorization:"Bearer "+t}})
        .then(function(r){
          if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return fetch(buildUrl(calMeta.id),{headers:{Authorization:"Bearer "+fresh}});});}
          return r;
        })
        .then(function(r){if(!r.ok)return {items:[]};return r.json();})
        .then(function(data){
          return (data.items||[]).map(function(ev){
            return Object.assign({},ev,{_calId:calMeta.id,_calColor:calMeta.color,_calName:calMeta.summary,_calPrimary:!!calMeta.primary});
          });
        })
        .catch(function(){return [];});
    }
    Promise.all(calsToFetch.map(function(c){return doFetchOne(c,token);}))
      .then(function(arrays){
        var merged=[];
        arrays.forEach(function(a){merged=merged.concat(a);});
        // Ten sam termin bywa obecny w kilku kalendarzach (główny, montażysty, kopia z Outlooka)
        // jako kopie z różnymi ID i drobnymi różnicami (zapis czasu, tytuł, lokalizacja).
        // Pokazujemy jedną, preferując wpis z kalendarza głównego.
        setGcalEvents(mergeDuplicateEvents(merged));
        setLoadingEv(false);
      })
      .catch(function(e){
        setLoadingEv(false);
        if(e&&e.code==="GCAL_INTERACTION_REQUIRED"){
          setGcalToken(null);
          setErrEv("Sesja Google wygasła — zaloguj się ponownie.");
        } else {
          setErrEv("Błąd pobierania kalendarza.");
        }
      });
  }

  // Zbierz terminy z dealów
  var now=new Date();
  var dealEvents=[];
  // Termin w dealu przechowuje tylko początek. Koniec bierzemy z wpisu w Google
  // Calendar o tym samym starcie i kliencie (tam zapisała go godzina „DO”),
  // a bez takiego wpisu — z domyślnego czasu: pomiar 1 h, montaż/wieszanie 3 h.
  function dealEventEnd(start,clientName,type,deal){
    var dField=DEAL_DURATION_FIELD[type==="visit"?"visit_date":type==="delivery"?"delivery_date":type==="delivery2"?"delivery_date2":"followup_date"];
    if(deal&&deal[dField]>0)return new Date(start.getTime()+deal[dField]*60000);
    var match=gcalEvents.find(function(g){
      if(!g.start||!g.start.dateTime||!g.end||!g.end.dateTime)return false;
      return new Date(g.start.dateTime).getTime()===start.getTime()&&(!clientName||(g.summary||"").indexOf(clientName)>=0);
    });
    if(match)return new Date(match.end.dateTime);
    var durMin=(type==="visit"||type==="followup")?60:180;
    return new Date(start.getTime()+durMin*60000);
  }
  calendarDeals.forEach(function(deal){
    var cl=p.clients.find(function(c){return String(c.id)===String(deal.client_id);})||null;
    var name=cl?cl.name:"Klient";
    if(deal.visit_date){dealEvents.push({date:new Date(deal.visit_date),label:"\uD83D\uDCCF Pomiar",client:name,deal:deal,color:"#3b82f6",type:"visit"});}
    if(deal.delivery_date){dealEvents.push({date:new Date(deal.delivery_date),label:"\uD83D\uDE9A Realizacja",client:name,deal:deal,color:"#10b981",type:"delivery"});}
    if(deal.delivery_date2){dealEvents.push({date:new Date(deal.delivery_date2),label:"\uD83D\uDD27 "+(deal.install_label2||"Wieszanie"),client:name,deal:deal,color:"#8b5cf6",type:"delivery2"});}
    if(deal.followup_date){dealEvents.push({date:new Date(deal.followup_date),label:"\u23F0 Follow-up",client:name,deal:deal,color:"#f59e0b",type:"followup"});}
  });
  dealEvents.sort(function(a,b){return a.date-b.date;});
  var upcoming=dealEvents.filter(function(e){return e.date>=now;});

  // Terminy z kart dealów (pomiar / realizacja / termin 2 / follow-up) mają być widoczne
  // w Google Calendar. Przy otwarciu kalendarza dosyłamy te, których tam jeszcze nie ma
  // (raz na sesję na każdą wartość daty); późniejsze zmiany dat synchronizuje karta deala.
  var syncedDealsRef=React.useRef({});
  function dealSyncKey(deal,f){
    return [deal.id,f,deal[f],deal.installer_name||"",deal.installer_name2||"",deal.installer_calendar_id||"",deal.installer_calendar_id2||""].join("|");
  }
  // Termin zapisany właśnie ręcznie (okno zdarzenia / edycja) — automat poniżej ma go nie wysyłać drugi raz
  function markDealSynced(deal,f){syncedDealsRef.current[dealSyncKey(deal,f)]=true;}
  React.useEffect(function(){
    if(!gcalToken||!calList.length)return;
    var todayStart=new Date();todayStart.setHours(0,0,0,0);
    var jobs=[];
    calendarDeals.forEach(function(deal){
      var client=(p.clients||[]).find(function(c){return String(c.id)===String(deal.client_id);})||null;
      DEAL_DATE_FIELDS.forEach(function(f){
        if(!deal[f])return;
        var dt=new Date(deal[f]);
        if(isNaN(dt.getTime())||dt<todayStart)return;
        var sk=dealSyncKey(deal,f);
        if(syncedDealsRef.current[sk])return;
        syncedDealsRef.current[sk]=true;
        jobs.push({sk:sk,deal:deal,client:client,field:f});
      });
    });
    if(!jobs.length)return;
    var ctx={montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);},token:gcalToken,getFresh:function(){return gcalGetToken().then(function(t){setGcalToken(t);return t;});}};
    // Po kolei, żeby nie przekroczyć limitów API
    var missingInst=[];
    var syncErrors=[];
    jobs.reduce(function(chain,j){
      return chain.then(function(){
        return syncDealDateToGcal(ctx,j.deal,j.client,j.field,calList).then(function(r){
          if(r&&r.missingInstaller&&missingInst.indexOf(r.missingInstaller)<0)missingInst.push(r.missingInstaller);
        }).catch(function(e){
          delete syncedDealsRef.current[j.sk]; // spróbujemy ponownie przy następnym otwarciu
          console.warn("[gcal] synchronizacja terminu deala nie powiodła się",j.deal.id,j.field,e);
          syncErrors.push((j.client&&j.client.name||"deal")+": "+((e&&e.message)||"błąd"));
        });
      });
    },Promise.resolve()).then(function(){
      fetchEvents(ctx.token);
      if(syncErrors.length)alert("Nie udało się dodać części terminów z CRM do Google Calendar:\n"+syncErrors.slice(0,5).join("\n"));
      if(missingInst.length)alert("Nie znaleziono w Google kalendarza montażysty: "+missingInst.join(", ")+".\nTerminy montaży tych osób są tylko w kalendarzu głównym — udostępnij ich kalendarze temu kontu Google (z prawem zapisu).");
    });
  },[gcalToken,calList,calendarDeals]);

  function addDealEventToGcal(ev){
    if(!gcalToken){alert("Zaloguj si\u0119 najpierw do Google Calendar.");return;}
    var d=ev.date;
    
    // Jeśli to montaż i deal ma przypisany kalendarz montażysty -> użyj go
    var clData=(p.clients||[]).find(function(c){return ev.deal&&String(c.id)===String(ev.deal.client_id);})||null;
    var targetCalId = "primary";
    var clAddr=clData?[clData.addr,[clData.postal,clData.city].filter(Boolean).join(" ")].filter(Boolean).join(", "):"";
    var descParts=["Klient: "+ev.client];
    if(clAddr)descParts.push("Adres: "+clAddr);
    if(clData&&clData.phone)descParts.push("Tel: "+clData.phone);
    if(ev.deal&&ev.deal.title)descParts.push("Deal: "+ev.deal.title);
    
    if(ev.type==="delivery"&&ev.deal&&ev.deal.installer_calendar_id){
      targetCalId = ev.deal.installer_calendar_id;
      var installerCal = calList.find(function(c){return c.id===ev.deal.installer_calendar_id;});
      if(installerCal) descParts.push("Monta\u017cysta: "+installerCal.summary);
    }
    if(ev.type==="delivery2"&&ev.deal&&ev.deal.installer_calendar_id2){
      targetCalId = ev.deal.installer_calendar_id2;
      var installerCal2 = calList.find(function(c){return c.id===ev.deal.installer_calendar_id2;});
      if(installerCal2) descParts.push("Monta\u017cysta: "+installerCal2.summary);
    }
    
    var body={
      summary:ev.label+" \u2014 "+ev.client,
      description:descParts.join(" | "),
      location:clAddr||undefined,
      start:{dateTime:d.toISOString(),timeZone:"Europe/Warsaw"},
      end:{dateTime:new Date(d.getTime()+60*60000).toISOString(),timeZone:"Europe/Warsaw"}
    };
    function doPost(t){
      return fetch("https://www.googleapis.com/calendar/v3/calendars/"+encodeURIComponent(targetCalId)+"/events",{
        method:"POST",
        headers:{Authorization:"Bearer "+t,"Content-Type":"application/json"},
        body:JSON.stringify(body)
      });
    }
    doPost(gcalToken)
      .then(function(r){
        if(r.status===401){
          return gcalGetToken().then(function(fresh){
            setGcalToken(fresh);
            return doPost(fresh);
          });
        }
        return r;
      })
      .then(function(r){
        if(!r.ok)throw new Error("HTTP "+r.status);
        return r.json();
      })
      .then(function(){
        fetchEvents(gcalToken);
        alert("Dodano do Google Calendar!");
      })
      .catch(function(e){
        if(e&&e.code==="GCAL_INTERACTION_REQUIRED"){
          setGcalToken(null);
          alert("Sesja Google wygasła — zaloguj się ponownie.");
        } else {
          alert("B\u0142\u0105d dodawania zdarzenia.");
        }
      });
  }

  function openNewEventModal(defaultDate){
    var d=defaultDate||new Date();
    var pad=function(n){return String(n).padStart(2,'0');};
    var dateStr=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
    var h=d.getHours();
    // Domyślnie zaznaczony: primary jeśli istnieje, inaczej pierwszy z listy
    var defaultCals=[];
    var primary=calList.find(function(c){return c.primary;});
    if(primary) defaultCals=[primary.id];
    else if(calList.length>0) defaultCals=[calList[0].id];
    setNewEvDraft({title:'',date:dateStr,timeFrom:pad(h)+':00',timeTo:pad(Math.min(h+1,23))+':00',description:'',saving:false,selectedCals:defaultCals,
      dealId:null,dealQuery:'',evType:'other',installer:'',instCal:null,withMontaz:true,titleTouched:false,durTouched:false});
  }

  // ── Powiązanie wydarzenia z dealem / klientem ──
  // Typy terminów deala: zapisują się w karcie deala (data + czas trwania + montażysta)
  // i trafiają do Google tak samo jak terminy ustawiane w karcie deala.
  var EV_TYPE_DURATION={visit_date:60,delivery_date:180,delivery_date2:180,followup_date:30,other:60};
  function evTypeIcon(t){return {visit_date:'\uD83D\uDCCF',delivery_date:'\uD83D\uDD27',delivery_date2:'\uD83D\uDD27',followup_date:'\u23F0',other:'\uD83D\uDCDD'}[t]||'';}
  function evTypeLabel(t,deal){return t==='other'?'Inne':dealFieldTitle(t,deal);}
  function clientOfDeal(deal){return deal?((p.clients||[]).find(function(c){return String(c.id)===String(deal.client_id);})||null):null;}
  function clientAddress(c){return c?[c.addr||c.street,[c.postal,c.city].filter(Boolean).join(' ')].filter(Boolean).join(', '):'';}
  function draftDeal(d){return d&&d.dealId?(calendarDeals.find(function(x){return String(x.id)===String(d.dealId);})||null):null;}
  function timeToMin(t){var a=String(t||'').split(':');return parseInt(a[0],10)*60+parseInt(a[1]||'0',10);}
  function minToTime(m){m=Math.max(0,Math.min(m,23*60+30));return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');}
  // Kalendarz wybranego montażysty (po nazwie w nazwie kalendarza) albo null
  function installerCalFor(name){
    return name?installerCalendarId({installer_name:name},'delivery_date',calList):null;
  }
  // Pierwszy jeszcze nieustawiony termin deala (pomiar → montaż → termin 2 → follow-up)
  function firstFreeField(deal){
    var order=['visit_date','delivery_date','delivery_date2','followup_date'];
    for(var i=0;i<order.length;i++){if(!deal[order[i]])return order[i];}
    return 'delivery_date';
  }
  // Przelicza pola zależne od deala i typu (tytuł, czas trwania, montażysta, kalendarz montażysty)
  function relinkDraft(d,changes){
    var n=Object.assign({},d,changes);
    var deal=draftDeal(n),client=clientOfDeal(deal);
    if(!n.titleTouched){
      if(deal){
        var nm=client&&client.name;
        n.title=n.evType==='other'?(nm?'Spotkanie \u2014 '+nm:''):(evTypeLabel(n.evType,deal)+(nm?' \u2014 '+nm:''));
      } else if(changes.dealId===null){n.title='';}
    }
    if(deal&&!n.durTouched&&(changes.evType!==undefined||changes.dealId!==undefined)&&n.evType!=='other'){
      n.timeTo=minToTime(timeToMin(n.timeFrom)+EV_TYPE_DURATION[n.evType]);
    }
    if(deal&&(changes.evType!==undefined||changes.dealId!==undefined)){
      var saved=n.evType==='delivery_date'?deal.installer_name:(n.evType==='delivery_date2'?deal.installer_name2:'');
      if(saved)n.installer=saved;
    }
    // Kalendarz montażysty zaznaczamy sami; poprzedni (wybrany automatycznie) odznaczamy
    var wantCal=installerCalFor(n.installer);
    if(!n._editId&&(wantCal!==n.instCal||changes.dealId!==undefined)){
      var cals=(n.selectedCals||[]).filter(function(x){return x!==n.instCal;});
      if(wantCal&&cals.indexOf(wantCal)<0)cals.push(wantCal);
      n.selectedCals=cals;n.instCal=wantCal;
    }
    return n;
  }
  function pickDealForDraft(deal){
    setNewEvDraft(function(d){
      if(!d)return d;
      // Edycja istniejącego wydarzenia: tylko dołączamy dane klienta, nie zamieniamy go w termin deala
      if(d._editId)return relinkDraft(d,{dealId:deal.id,dealQuery:'',evType:'other'});
      return relinkDraft(d,{dealId:deal.id,dealQuery:'',evType:firstFreeField(deal),installer:''});
    });
  }
  function setDraftField(changes){
    setNewEvDraft(function(d){return d?relinkDraft(d,changes):d;});
  }

  // ── Edycja: montażysta i deal przy istniejącym wydarzeniu ──
  function gfetch(url,opts){
    function go(t){return fetch(url,Object.assign({},opts,{headers:Object.assign({Authorization:'Bearer '+t},(opts&&opts.headers)||{})}));}
    return go(gcalToken).then(function(r){
      if(r.status===401)return gcalGetToken().then(function(f){setGcalToken(f);return go(f);});
      return r;
    });
  }
  // Pola dealu opisujące wybranego montażystę dla danego terminu (tylko montaż / wieszanie)
  function installerPatch(ev,field){
    var pt={},ic=installerCalFor(ev.installer)||null;
    if(field==='delivery_date'){pt.installer_name=ev.installer||null;pt.installer_calendar_id=ic;}
    if(field==='delivery_date2'){pt.installer_name2=ev.installer||null;pt.installer_calendar_id2=ic;}
    return pt;
  }
  // Kopia terminu deala w kalendarzu montażysty (to samo, co robi karta deala); błąd nie blokuje zapisu
  function syncInstallerCopy(ev,field,patch){
    var deal=draftDeal(ev);
    if(!deal||!ev.installer)return Promise.resolve();
    var ctx=Object.assign(gcalCtx(),{montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);}});
    markDealSynced(Object.assign({},deal,patch),field);
    return syncDealDateToGcal(ctx,Object.assign({},deal,patch),clientOfDeal(deal),field,calList,{forceDur:true})
      .catch(function(e){console.warn('[gcal] kopia terminu w kalendarzu monta\u017cysty',e);});
  }
  // Zmiana / zdjęcie montażysty: kopia terminu w kalendarzu poprzedniego montażysty ma zniknąć,
  // inaczej on dalej widzi cudzy montaż. oldCalId liczymy przed zapisem (ze stanu deala sprzed zmiany).
  function oldInstallerCalFor(ev,field){
    var deal=draftDeal(ev);
    if(!deal)return null;
    var primary=(calList.find(function(c){return c.primary;})||calList[0]||{}).id||'primary';
    var oc=installerCalendarId(deal,field,calList);
    return oc&&oc!==primary&&oc!=='primary'?oc:null;
  }
  function dropOldInstallerCopy(ev,field,oldCalId,keepCalIds){
    var deal=draftDeal(ev);
    var newCal=ev.installer?installerCalFor(ev.installer):null;
    if(!deal||!oldCalId||oldCalId===newCal||(keepCalIds||[]).indexOf(oldCalId)>=0)return Promise.resolve();
    return deleteDealEventCopies(gcalCtx(),oldCalId,dealKey(deal.id,field));
  }
  function warnMissingInstaller(ev){
    if(ev.installer&&!installerCalFor(ev.installer))
      alert('Zapisano, ale nie znaleziono w Google kalendarza monta\u017cysty: '+ev.installer+'.\nMonta\u017cysta nie zobaczy tego terminu, dop\u00f3ki kalendarz o takiej nazwie nie b\u0119dzie dost\u0119pny dla tego konta (z prawem zapisu).');
  }
  function mergeDealPatch(dealId,patch){
    setCalendarDeals(function(ds){return ds.map(function(x){return String(x.id)===String(dealId)?Object.assign({},x,patch):x;});});
    if(p.onDealsSync)p.onDealsSync(function(prev){return (prev||[]).map(function(x){return String(x.id)===String(dealId)?Object.assign({},x,patch):x;});});
  }
  // Zwykłe wydarzenie z montażystą: dopilnuj kopii w jego kalendarzu (przesuwa istniejącą, zamiast dublować)
  function ensureEventCopy(calId,body,oldStart,oldSummary){
    var base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calId)+'/events';
    function findAt(st,summary){
      var url=base+'?singleEvents=true&timeMin='+encodeURIComponent(st.toISOString())+'&timeMax='+encodeURIComponent(new Date(st.getTime()+60000).toISOString())+'&q='+encodeURIComponent(summary);
      return gfetch(url).then(function(r){return r.ok?r.json():{items:[]};}).then(function(d){
        return (d.items||[]).find(function(e){
          var s0=e.start&&e.start.dateTime;
          return s0&&Math.abs(new Date(s0)-st)<60000&&(e.summary||'')===summary&&e.status!=='cancelled';
        })||null;
      }).catch(function(){return null;});
    }
    var newStart=new Date(body.start.dateTime);
    return findAt(newStart,body.summary).then(function(f){
      if(f)return f;
      if(oldStart&&Math.abs(oldStart-newStart)>=60000)return findAt(oldStart,oldSummary||body.summary);
      return null;
    }).then(function(f){
      var hdr={'Content-Type':'application/json'};
      if(f)return gfetch(base+'/'+encodeURIComponent(f.id),{method:'PATCH',headers:hdr,body:JSON.stringify(body)});
      return gfetch(base,{method:'POST',headers:hdr,body:JSON.stringify(body)});
    });
  }

  var EV_INP={width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',fontFamily:'inherit'};
  var EV_LBL={fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4};

  // Sekcja „Powiąż z dealem / klientem” + wybór typu terminu (tylko przy tworzeniu nowego wydarzenia)
  function renderEventLinkSection(){
    var d=newEvDraft,deal=draftDeal(d),client=clientOfDeal(deal);
    if(!deal){
      var q=(d.dealQuery||'').toLowerCase().trim();
      var rows=calendarDeals.map(function(x){return {deal:x,client:clientOfDeal(x)};}).filter(function(r){return r.client;});
      if(q)rows=rows.filter(function(r){
        return [r.client.name,r.client.phone,r.client.email,clientAddress(r.client),r.deal.title].join(' ').toLowerCase().indexOf(q)>=0;
      });
      rows.sort(function(a,b){return String(b.deal.created_at||'').localeCompare(String(a.deal.created_at||''));});
      rows=rows.slice(0,40);
      return ce('div',{style:{marginBottom:14}},
        ce('label',{style:EV_LBL},'POWI\u0104\u017b Z DEALEM / KLIENTEM (opcjonalnie)'),
        ce('input',{type:'text',value:d.dealQuery||'',placeholder:'Szukaj klienta: nazwisko, telefon, adres…',
          onChange:function(e){var v=e.target.value;setNewEvDraft(function(x){return Object.assign({},x,{dealQuery:v});});},
          style:EV_INP}),
        ce('div',{style:{marginTop:6,maxHeight:150,overflowY:'auto',background:'var(--bg2)',borderRadius:8,border:'1.5px solid var(--bd2)'}},
          rows.length===0
            ?ce('div',{style:{padding:'10px',fontSize:11,color:'var(--t3)'}},'Brak pasujących deali.')
            :rows.map(function(r){
                var st=CRM_STAGES.find(function(x){return x.id===r.deal.stage;});
                return ce('div',{key:r.deal.id,onClick:function(){pickDealForDraft(r.deal);},
                  style:{padding:'7px 10px',cursor:'pointer',borderBottom:'1px solid var(--bd2)',display:'flex',alignItems:'center',gap:8}},
                  ce('div',{style:{flex:1,minWidth:0}},
                    ce('div',{style:{fontSize:12,fontWeight:600,color:'var(--t1)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},r.client.name),
                    ce('div',{style:{fontSize:10,color:'var(--t3)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},
                      [clientAddress(r.client),r.deal.title].filter(Boolean).join(' · ')||'bez adresu')
                  ),
                  st?ce('span',{style:{fontSize:9,fontWeight:700,color:st.color,background:'var(--bg)',padding:'2px 7px',borderRadius:10,flexShrink:0}},st.label):null
                );
              })
        )
      );
    }
    var addr=clientAddress(client);
    var st=CRM_STAGES.find(function(x){return x.id===deal.stage;});
    var types=['visit_date','delivery_date','delivery_date2','followup_date','other'];
    var editing=!!d._editId;
    var existing=d.evType!=='other'&&deal[d.evType]?new Date(deal[d.evType]):null;
    return ce('div',{style:{marginBottom:14}},
      ce('label',{style:EV_LBL},'POWIĄZANE Z DEALEM'),
      ce('div',{style:{padding:'9px 10px',background:'var(--bg2)',borderRadius:8,border:'1.5px solid #4285f4',display:'flex',gap:8,alignItems:'flex-start'}},
        ce('div',{style:{flex:1,minWidth:0}},
          ce('div',{style:{fontSize:13,fontWeight:700,color:'var(--t1)'}},(client&&client.name)||'Klient',
            st?ce('span',{style:{fontSize:9,fontWeight:700,color:st.color,background:'var(--bg)',padding:'2px 7px',borderRadius:10,marginLeft:8}},st.label):null),
          addr?ce('div',{style:{fontSize:11,color:'var(--t2)',marginTop:2}},'📍 '+addr):null,
          client&&client.phone?ce('div',{style:{fontSize:11,color:'var(--t2)',marginTop:1}},'📞 '+client.phone):null,
          deal.title?ce('div',{style:{fontSize:11,color:'var(--t3)',marginTop:1}},deal.title):null
        ),
        // Termin już należący do deala nie zmienia właściciela; zwykłe wydarzenie można odpiąć
        (!editing||!d._linked)?ce('button',{onClick:function(){setDraftField({dealId:null,evType:'other',dealQuery:''});},title:'Od\u0142\u0105cz od deala',
          style:{border:'none',background:'none',color:'var(--t3)',fontSize:18,cursor:'pointer',padding:'0 4px',lineHeight:1}},'\u00D7'):null
      ),
      editing&&d._linked
        ?ce('div',{style:{fontSize:11,color:'var(--t2)',marginTop:6}},evTypeIcon(d.evType)+' Termin deala: '+evTypeLabel(d.evType,deal)+' \u2014 zmiany zapisz\u0105 si\u0119 te\u017c w dealu.')
        :ce('div',{style:{fontSize:10,color:'var(--t3)',marginTop:5}},'Adres i dane klienta zostan\u0105 do\u0142\u0105czone do wydarzenia automatycznie.'),
      editing?null:ce('label',{style:Object.assign({},EV_LBL,{marginTop:10})},'RODZAJ TERMINU'),
      editing?null:ce('div',{style:{display:'flex',flexWrap:'wrap',gap:6}},
        types.map(function(t){
          var on=d.evType===t;
          return ce('button',{key:t,onClick:function(){setDraftField({evType:t});},
            style:{padding:'6px 10px',borderRadius:16,border:'1.5px solid '+(on?'#4285f4':'var(--bd2)'),background:on?'rgba(66,133,244,0.12)':'var(--bg2)',color:on?'#4285f4':'var(--t1)',fontSize:12,fontWeight:on?700:500,cursor:'pointer',fontFamily:'inherit'}},
            evTypeIcon(t)+' '+evTypeLabel(t,deal));
        })
      ),
      editing?null:ce('div',{style:{fontSize:10,color:'var(--t3)',marginTop:5}},
        d.evType==='other'
          ?'Samo wydarzenie w Google Calendar — bez zmiany terminów w dealu.'
          :'Termin zostanie zapisany też w karcie deala (jak termin ustawiany w deal­zie).'),
      (existing&&!editing)?ce('div',{style:{fontSize:11,color:'#b45309',marginTop:5}},
        '⚠ Ten deal ma już termin: '+existing.toLocaleString('pl-PL',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})+' — zostanie zmieniony.'):null,
      (d.evType==='delivery_date'||d.evType==='delivery_date2')&&client&&!editing
        ?ce('div',{onClick:function(){setDraftField({withMontaz:!d.withMontaz});},style:{display:'flex',alignItems:'center',gap:8,marginTop:8,cursor:'pointer'}},
            ce('div',{style:{width:16,height:16,borderRadius:4,border:'1.5px solid '+(d.withMontaz?'#4285f4':'var(--bd2)'),background:d.withMontaz?'#4285f4':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}},
              d.withMontaz?ce('span',{style:{color:'#fff',fontSize:10,fontWeight:700,lineHeight:1}},'✓'):null),
            ce('span',{style:{fontSize:11,color:'var(--t2)'}},'Dołącz link do listy „Do montażu” (bez cen)'))
        :null
    );
  }

  // Wybór montażysty — jego kalendarz zaznaczamy automatycznie
  function renderInstallerField(){
    var d=newEvDraft;
    var calFound=d.installer?installerCalFor(d.installer):null;
    var calObj=calFound?calList.find(function(c){return c.id===calFound;}):null;
    return ce('div',{style:{marginBottom:12}},
      ce('label',{style:EV_LBL},'MONTAŻYSTA (opcjonalnie)'),
      ce('select',{value:d.installer||'',onChange:function(e){setDraftField({installer:e.target.value});},style:EV_INP},
        [''].concat(INSTALLER_NAMES).map(function(o,i){return ce('option',{key:i,value:o},o||'— brak —');})),
      d.installer
        ?(calObj
            ?ce('div',{style:{fontSize:10,color:'#059669',marginTop:4}},'\u2713 Wydarzenie '+(d._editId?'b\u0119dzie te\u017c':'trafi te\u017c')+' w kalendarzu: '+calObj.summary)
            :ce('div',{style:{fontSize:10,color:'#b45309',marginTop:4}},'⚠ Nie znaleziono w Google kalendarza montażysty „'+d.installer+'” — zaznacz kalendarz ręcznie lub udostępnij go temu kontu Google.'))
        :null
    );
  }

  function openEditEventModal(ev){
    var startDT=ev.start&&(ev.start.dateTime||ev.start.date);
    var endDT=ev.end&&(ev.end.dateTime||ev.end.date);
    var isAllDay=!!(ev.start&&ev.start.date&&!ev.start.dateTime);
    var pad=function(n){return String(n).padStart(2,'0');};
    var d=startDT?new Date(startDT):new Date();
    var dateStr=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
    var timeFrom=isAllDay?'09:00':pad(d.getHours())+':'+pad(d.getMinutes());
    var dEnd=endDT?new Date(endDT):new Date(d.getTime()+60*60*1000);
    var timeTo=isAllDay?'10:00':pad(dEnd.getHours())+':'+pad(dEnd.getMinutes());
    var calId=ev._calId||'primary';
    // Deal, do którego należy wydarzenie (termin z CRM / znacznik pdKey / starsze wydarzenie dopasowane po kliencie)
    var lnk=null;
    if(ev._crmDealId)lnk={dealId:ev._crmDealId,field:ev._crmDateField||'delivery_date'};
    else{var dl=dealLinkForEvent(ev),dpk=dl&&parseDealKey(dl.key);if(dpk)lnk={dealId:dpk.dealId,field:dpk.field};}
    var lDeal=lnk&&calendarDeals.find(function(x){return String(x.id)===String(lnk.dealId);});
    if(!lDeal)lnk=null;
    var lInst=lDeal?((lnk.field==='delivery_date'?lDeal.installer_name:(lnk.field==='delivery_date2'?lDeal.installer_name2:''))||''):'';
    setNewEvDraft({title:ev.summary||'',date:dateStr,timeFrom:timeFrom,timeTo:timeTo,
      description:ev.description||'',saving:false,selectedCals:[calId],
      _editId:ev.id,_editCalId:calId,_crmDealId:ev._crmDealId||null,_pdEv:eventDealKey(ev)?ev:null,_rawEv:ev._crmDealId?null:ev,
      _crmDateField:ev._crmDateField||null,
      dealId:lnk?lDeal.id:null,dealQuery:'',evType:lnk?lnk.field:'other',_linked:!!lnk,
      installer:lInst,instCal:null,withMontaz:true,titleTouched:true,durTouched:true});
    setSelectedGcalEv(null);
  }

  function toggleCalInDraft(calId){
    setNewEvDraft(function(d){
      if(!d) return d;
      var cur=d.selectedCals||[];
      var next=cur.indexOf(calId)>=0 ? cur.filter(function(x){return x!==calId;}) : cur.concat([calId]);
      return Object.assign({},d,{selectedCals:next});
    });
  }

  function addCustomEvent(){
    if(!gcalToken){alert('Zaloguj si\u0119 najpierw do Google Calendar.');return;}
    var ev=newEvDraft;
    if(!ev.title.trim()){alert('Podaj tytu\u0142 zdarzenia.');return;}
    if(!ev.date){alert('Podaj dat\u0119.');return;}
    var start=new Date(ev.date+'T'+ev.timeFrom+':00');
    var end=new Date(ev.date+'T'+ev.timeTo+':00');
    if(end<=start){alert('Godzina zako\u0144czenia musi by\u0107 p\u00f3\u017aniejsza ni\u017c rozpocz\u0119cia.');return;}
    // ── TRYB EDYCJI ──
    if(ev._editId){
      // Termin z CRM nie jest wydarzeniem Google — zapisujemy go w dealu.
      // Próba PATCH na sztucznym identyfikatorze "crm-..." kończyła się
      // komunikatem „Błąd edycji wydarzenia”.
      if(ev._crmDealId){
        var crmPatch={};
        // CRM terms are stored as timestamps. The previous fix sent only
        // YYYY-MM-DD, so changing the hour appeared to save but was lost.
        var crmDateTime=new Date(ev.date+"T"+ev.timeFrom+":00");
        crmPatch[ev._crmDateField||"delivery_date"]=crmDateTime.toISOString();
        crmPatch[DEAL_DURATION_FIELD[ev._crmDateField||"delivery_date"]]=Math.round((end-start)/60000);
        setNewEvDraft(function(d){return Object.assign({},d,{saving:true});});
        // Jeśli ten termin ma już starsze wydarzenie w Google (bez znacznika), przenieś je razem
        // z terminem — inaczej zostanie na starej godzinie, a synchronizacja doda drugie.
        var crmField=ev._crmDateField||"delivery_date";
        Object.assign(crmPatch,installerPatch(ev,crmField));
        var crmDeal=calendarDeals.find(function(x){return String(x.id)===String(ev._crmDealId);});
        var crmClient=crmDeal&&(p.clients||[]).find(function(c){return String(c.id)===String(crmDeal.client_id);});
        var crmOld=crmDeal&&crmDeal[crmField]?dealStartDate(crmDeal[crmField]):null;
        var crmOldInstCal=oldInstallerCalFor(ev,crmField);
        (crmOld&&crmClient&&crmClient.name
          ? moveDealTwins(gcalCtx(),calList,{key:dealKey(ev._crmDealId,crmField),clientName:crmClient.name,oldStart:crmOld,newStart:crmDateTime,newEnd:end})
          : Promise.resolve())
          .catch(function(e){console.warn("[gcal] kopie wydarzenia",e);})
          .then(function(){return sbApi.updateDeal(ev._crmDealId,crmPatch);})
          .then(function(){
            mergeDealPatch(ev._crmDealId,crmPatch);
            if(crmField!=='delivery_date'&&crmField!=='delivery_date2')return null;
            return syncInstallerCopy(ev,crmField,crmPatch).then(function(){return dropOldInstallerCopy(ev,crmField,crmOldInstCal,[]);});
          })
          .then(function(){
            setNewEvDraft(null);
            setSelectedGcalEv(null);
            fetchEvents(gcalToken);
            warnMissingInstaller(ev);
          })
          .catch(function(e){
            setNewEvDraft(function(d){return Object.assign({},d,{saving:false});});
            alert("Błąd edycji wydarzenia: "+((e&&e.message)||"nie udało się zapisać terminu."));
          });
        return;
      }
      var patchCalId=ev._editCalId||'primary';
      var patchBody={summary:ev.title.trim(),description:ev.description||'',
        start:{dateTime:start.toISOString(),timeZone:'Europe/Warsaw'},
        end:{dateTime:end.toISOString(),timeZone:'Europe/Warsaw'}};
      // Wydarzenie powiązane z terminem deala (też starsze, bez znacznika): oznacz je i przenieś kopie
      var editLink=ev._rawEv?dealLinkForEvent(ev._rawEv):null;
      var editLk=editLink&&parseDealKey(editLink.key);
      var editOldInstCal=(editLk&&ev.dealId&&(editLk.field==='delivery_date'||editLk.field==='delivery_date2'))?oldInstallerCalFor(ev,editLk.field):null;
      if(editLink&&!eventDealKey(ev._rawEv))patchBody.extendedProperties={"private":{pdKey:editLink.key}};
      // Zwykłe wydarzenie z wybranym dealem/montażystą: dołącz dane klienta, adres i montażystę
      var freeDeal=!editLink?draftDeal(ev):null,freeClient=clientOfDeal(freeDeal),freeAddr=clientAddress(freeClient);
      if(!editLink&&(freeDeal||ev.installer)){
        var curDesc=ev.description||'';
        var info=[];
        if(freeClient&&freeClient.name)info.push('Klient: '+freeClient.name);
        if(freeAddr)info.push('Adres: '+freeAddr);
        if(freeClient&&freeClient.phone)info.push('Tel: '+freeClient.phone);
        if(freeDeal&&freeDeal.title)info.push('Deal: '+freeDeal.title);
        var absent=info.filter(function(l){return curDesc.indexOf(l)<0;});
        if(absent.length)curDesc=absent.join('\n')+(curDesc?'\n'+curDesc:'');
        if(ev.installer&&curDesc.indexOf('Monta\u017cysta: '+ev.installer)<0){
          // zamiast dopisywa\u0107 drug\u0105 lini\u0119 \u2014 podmie\u0144 dotychczasow\u0105 (zmiana monta\u017cysty)
          curDesc=curDesc.split('\n').filter(function(l){return l.indexOf('Monta\u017cysta: ')!==0;}).join('\n');
          curDesc+=(curDesc?'\n':'')+'Monta\u017cysta: '+ev.installer;
        }
        patchBody.description=curDesc;
        if(freeAddr)patchBody.location=freeAddr;
      }
      var freeInstCal=(!editLink&&ev.installer)?installerCalFor(ev.installer):null;
      function doPatch(t){
        return fetch('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(patchCalId)+'/events/'+encodeURIComponent(ev._editId),{
          method:'PATCH',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},
          body:JSON.stringify(patchBody)
        });
      }
      setNewEvDraft(function(d){return Object.assign({},d,{saving:true});});
      doPatch(gcalToken)
        .then(function(r){
          if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return doPatch(fresh);});}
          return r;
        })
        .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);})
        .then(function(){
          return editLink?relinkDealEvent(ev._rawEv,editLink,start,end):null;
        })
        .then(function(){
          // Termin deala: montażysta zapisuje się w dealu, a jego kalendarz dostaje kopię
          var lk=editLink&&parseDealKey(editLink.key);
          if(lk&&ev.dealId&&(lk.field==='delivery_date'||lk.field==='delivery_date2')){
            var ip=installerPatch(ev,lk.field);
            ip[DEAL_DURATION_FIELD[lk.field]]=Math.round((end-start)/60000);
            return sbApi.updateDeal(ev.dealId,ip).then(function(){mergeDealPatch(ev.dealId,ip);var np={};np[lk.field]=start.toISOString();return syncInstallerCopy(ev,lk.field,Object.assign({},ip,np));})
              .then(function(){return dropOldInstallerCopy(ev,lk.field,editOldInstCal,[patchCalId]);});
          }
          // Zwykłe wydarzenie: kopia w kalendarzu montażysty
          if(freeInstCal&&freeInstCal!==patchCalId){
            var cb=Object.assign({},patchBody);delete cb.extendedProperties;
            var rawStart=ev._rawEv&&ev._rawEv.start&&ev._rawEv.start.dateTime?new Date(ev._rawEv.start.dateTime):null;
            return ensureEventCopy(freeInstCal,cb,rawStart,ev._rawEv&&ev._rawEv.summary);
          }
          return null;
        })
        .then(function(){setNewEvDraft(null);fetchEvents(gcalToken);warnMissingInstaller(ev);})
        .catch(function(){
          setNewEvDraft(function(d){return Object.assign({},d,{saving:false});});
          alert('B\u0142\u0105d edycji wydarzenia.');
        });
      return;
    }
    var sel=ev.selectedCals||[];
    if(sel.length===0){alert('Wybierz co najmniej jeden kalendarz.');return;}
    // ── Wydarzenie powiązane z dealem / klientem ──
    var linkDeal=draftDeal(ev),linkClient=clientOfDeal(linkDeal);
    var linkAddr=clientAddress(linkClient);
    var noteLines=[];
    if(ev.installer)noteLines.push('Monta\u017cysta: '+ev.installer);
    if(ev.description&&ev.description.trim())noteLines.push(ev.description.trim());
    var missingInst=ev.installer&&!installerCalFor(ev.installer)?ev.installer:null;
    function afterLinkedSave(){
      setNewEvDraft(null);
      fetchEvents(gcalToken);
      if(missingInst)alert('Dodano, ale nie znaleziono w Google kalendarza monta\u017cysty: '+missingInst+'.\nMonta\u017cysta nie zobaczy tego terminu, dop\u00f3ki kalendarz o takiej nazwie nie b\u0119dzie dost\u0119pny dla tego konta (z prawem zapisu).');
    }
    // Typ terminu deala (pomiar / montaż / wieszanie / follow-up): zapis w dealu + synchronizacja do Google
    if(linkDeal&&ev.evType&&ev.evType!=='other'){
      var lField=ev.evType;
      var lPatch={};
      lPatch[lField]=start.toISOString();
      lPatch[DEAL_DURATION_FIELD[lField]]=Math.round((end-start)/60000);
      if(lField==='delivery_date'){lPatch.installer_name=ev.installer||null;lPatch.installer_calendar_id=installerCalFor(ev.installer)||null;}
      if(lField==='delivery_date2'){lPatch.installer_name2=ev.installer||null;lPatch.installer_calendar_id2=installerCalFor(ev.installer)||null;}
      var lUpdated=Object.assign({},linkDeal,lPatch);
      markDealSynced(lUpdated,lField);
      var lCtx=Object.assign(gcalCtx(),{montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);}});
      setNewEvDraft(function(d){return Object.assign({},d,{saving:true});});
      sbApi.updateDeal(linkDeal.id,lPatch)
        .then(function(){
          setCalendarDeals(function(ds){return ds.map(function(x){return String(x.id)===String(linkDeal.id)?lUpdated:x;});});
          if(p.onDealsSync)p.onDealsSync(function(prev){return (prev||[]).map(function(x){return String(x.id)===String(linkDeal.id)?Object.assign({},x,lPatch):x;});});
          return syncDealDateToGcal(lCtx,lUpdated,linkClient,lField,calList,{
            targets:sel,summary:ev.title.trim(),note:noteLines.join('\n'),noMontazLink:!ev.withMontaz,forceDur:true
          });
        })
        .then(afterLinkedSave)
        .catch(function(e){
          setNewEvDraft(function(d){return Object.assign({},d,{saving:false});});
          alert('B\u0142\u0105d zapisu terminu: '+((e&&e.message)||'nie uda\u0142o si\u0119 zapisa\u0107.'));
        });
      return;
    }
    // Zwykłe wydarzenie — jeśli wskazano klienta, dosyłamy jego adres i dane kontaktowe
    var descParts=[];
    if(linkClient&&linkClient.name)descParts.push('Klient: '+linkClient.name);
    if(linkAddr)descParts.push('Adres: '+linkAddr);
    if(linkClient&&linkClient.phone)descParts.push('Tel: '+linkClient.phone);
    if(linkDeal&&linkDeal.title)descParts.push('Deal: '+linkDeal.title);
    var body={
      summary:ev.title.trim(),
      description:descParts.concat(noteLines).join('\n'),
      location:linkAddr||undefined,
      start:{dateTime:start.toISOString(),timeZone:'Europe/Warsaw'},
      end:{dateTime:end.toISOString(),timeZone:'Europe/Warsaw'}
    };
    function postToCal(calId,t){
      return fetch('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calId)+'/events',{
        method:'POST',
        headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      }).then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return fetch('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calId)+'/events',{method:'POST',headers:{Authorization:'Bearer '+fresh,'Content-Type':'application/json'},body:JSON.stringify(body)});});}
        return r;
      }).then(function(r){
        if(!r.ok)return r.text().then(function(){return {ok:false,calId:calId};});
        return {ok:true,calId:calId};
      }).catch(function(){return {ok:false,calId:calId};});
    }
    setNewEvDraft(function(d){return Object.assign({},d,{saving:true});});
    Promise.all(sel.map(function(cid){return postToCal(cid,gcalToken);}))
      .then(function(results){
        var failed=results.filter(function(r){return !r.ok;});
        if(failed.length===0){
          afterLinkedSave();
        } else {
          setNewEvDraft(function(d){return Object.assign({},d,{saving:false});});
          var failedNames=failed.map(function(f){var c=calList.find(function(x){return x.id===f.calId;});return c?c.summary:f.calId;}).join(', ');
          alert('Niektóre kalendarze nie przyjęły zdarzenia: '+failedNames);
          fetchEvents(gcalToken);
        }
      });
  }

  // ── Pomocniki kalendarza ──
  function isSameDay(a,b){return a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate();}

  // Bez kalendarza montażysty: montaże (termin realizacji z deala) na zielono, reszta w kolorze kalendarza.
  function gcalEventColor(ev){
    // Wydarzenie leży też w kalendarzu montażysty — pokaż kolor jego kalendarza, a nie głównego (niebieskiego),
    // żeby od razu było widać, czyje to zlecenie. Pokazujemy jedną kopię (główną), stąd osobna lista kolorów.
    if(ev._calOtherColors&&ev._calOtherColors.length)return ev._calOtherColors[0];
    var k=eventDealKey(ev),pk=k&&parseDealKey(k);
    if(pk&&pk.field==="delivery_date")return "#10b981";
    // Wydarzenia bez znacznika pdKey (starsze / dodane ręcznie) — rozpoznaj po tytule
    if(!pk&&/^[^a-ząćęłńóśźż]*(monta[żz]|realizacja)/i.test(ev.summary||""))return "#10b981";
    return ev._calColor||"#4285f4";
  }

  function getEventsForDay(date){
    var result=[];
    // GCal events
    gcalEvents.forEach(function(ev){
      var start=ev.start&&(ev.start.dateTime||ev.start.date);
      if(!start) return;
      var d=new Date(start);
      var endRaw=ev.end&&(ev.end.dateTime||ev.end.date);
      var endD=ev.start.dateTime?(endRaw?new Date(endRaw):new Date(d.getTime()+3600000)):null;
      if(isSameDay(d,date)) result.push({type:"gcal",title:ev.summary||"(bez tytułu)",color:gcalEventColor(ev),time:ev.start.dateTime?d:null,end:endD,calName:ev._calName||"",gcalRaw:ev});
    });
    // Deal events
    var FIELD_BY_TYPE={visit:"visit_date",delivery:"delivery_date",delivery2:"delivery_date2",followup:"followup_date"};
    var gcalDealKeys={};
    gcalEvents.forEach(function(g){var k=eventDealKey(g);if(k)gcalDealKeys[k]=true;});
    dealEvents.forEach(function(ev){
      // Termin ma już wydarzenie w Google (rysowane wyżej) — nie pokazuj drugiej kopii z CRM
      if(gcalDealKeys[dealKey(ev.deal.id,FIELD_BY_TYPE[ev.type])])return;
      if(isSameDay(ev.date,date)) result.push({type:"deal",title:ev.label+" "+ev.client,color:ev.color,time:ev.date,end:dealEventEnd(ev.date,ev.client,ev.type,ev.deal),dealEv:ev});
    });
    result.sort(function(a,b){return (a.time||0)-(b.time||0);});
    return result;
  }

  // ── Klucz dnia (porównania / podświetlenie drop) ──
  function dayKeyStr(d){var pad=function(n){return String(n).padStart(2,'0');};return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());}

  // ── Układ bloków czasowych (wydarzenie zajmuje tyle miejsca, ile trwa) ──
  // Zwraca listę {ev, top, height, col, cols} w pikselach dla siatki godzin
  // od hourFrom do hourTo (hourTo wyłącznie), przy wysokości godziny hourPx.
  function layoutTimedEvents(evs, day, hourFrom, hourTo, hourPx, minPx){
    var dayStart=new Date(day);dayStart.setHours(0,0,0,0);
    var gridStart=hourFrom*60, gridEnd=hourTo*60;
    var items=[];
    evs.forEach(function(ev){
      if(!ev.time) return;
      var s=new Date(ev.time);
      var startMin=(s-dayStart)/60000;
      var e=ev.end?new Date(ev.end):new Date(s.getTime()+3600000);
      var endMin=(e-dayStart)/60000;
      if(!(endMin>startMin)) endMin=startMin+60;      // zabezpieczenie
      if(endMin>1440) endMin=1440;                    // wydarzenie przez północ – tnij do końca dnia
      if(endMin<=gridStart||startMin>=gridEnd) {      // poza widoczną siatką – przypnij do krawędzi
        startMin=Math.min(Math.max(startMin,gridStart),gridEnd-30);
        endMin=Math.min(Math.max(endMin,startMin+30),gridEnd);
      }
      var visStart=Math.max(startMin,gridStart), visEnd=Math.min(endMin,gridEnd);
      var top=(visStart-gridStart)/60*hourPx;
      var height=Math.max(((visEnd-visStart)/60)*hourPx, minPx||18);
      items.push({ev:ev,top:top,height:height,startMin:startMin,endMin:endMin,col:0,cols:1,
        clippedTop:startMin<gridStart,clippedBottom:endMin>gridEnd});
    });
    items.sort(function(a,b){return a.startMin-b.startMin||b.endMin-a.endMin;});
    // Grupy nachodzących się wydarzeń → kolumny obok siebie
    var group=[],groupEnd=-1;
    function flush(){
      if(!group.length) return;
      var colEnds=[];
      group.forEach(function(it){
        var placed=-1;
        for(var c=0;c<colEnds.length;c++){ if(it.startMin>=colEnds[c]){placed=c;break;} }
        if(placed<0){colEnds.push(it.endMin);placed=colEnds.length-1;}
        else colEnds[placed]=it.endMin;
        it.col=placed;
      });
      group.forEach(function(it){it.cols=colEnds.length;});
      group=[];groupEnd=-1;
    }
    items.forEach(function(it){
      if(group.length&&it.startMin>=groupEnd) flush();
      group.push(it);
      groupEnd=Math.max(groupEnd,it.endMin);
    });
    flush();
    return items;
  }

  function fmtHM(d){return d.getHours()+":"+String(d.getMinutes()).padStart(2,"0");}
  function evRangeLabel(ev){
    if(!ev.time) return "";
    var s=new Date(ev.time);
    var e=ev.end?new Date(ev.end):null;
    return fmtHM(s)+(e?"–"+fmtHM(e):"");
  }

  // ── Godzina odpowiadająca pozycji Y upuszczenia w siatce godzin ──
  // Zwraca początek bloku godzinowego, w który upuszczono wydarzenie (pełna
  // godzina, bez zaokrąglania do minut) — przycięty do zakresu [hourFrom, hourTo).
  function timeFromDropY(e,hourFrom,hourTo,hourPx){
    var rect=e.currentTarget.getBoundingClientRect();
    var offY=e.clientY-rect.top;
    var totalMin=hourFrom*60+(offY/hourPx)*60;
    var snappedHour=Math.max(hourFrom,Math.min(hourTo-1,Math.floor(totalMin/60)));
    return {h:snappedHour,m:0};
  }

  // Wydarzenie Google powiązane z dealem (znacznik pdKey) — zmiana/usunięcie terminu
  // ma się odbić także w dealu, inaczej CRM i Google rozjadą się. newStart=null → czyści datę.
  function syncDealByKey(k,newStart){
    var pk=k&&parseDealKey(k);
    if(!pk||DEAL_DATE_FIELDS.indexOf(pk.field)<0)return Promise.resolve();
    var patch={};
    patch[pk.field]=newStart?newStart.toISOString():null;
    // Termin przenosi się razem z wydarzeniem (kopie przesunięte wcześniej) — automat synchronizujący
    // nie ma wysyłać go jeszcze raz na stan pośredni (nowa data, stary montażysta).
    var curDeal=calendarDeals.find(function(x){return String(x.id)===String(pk.dealId);});
    if(curDeal&&newStart)markDealSynced(Object.assign({},curDeal,patch),pk.field);
    return sbApi.updateDeal(pk.dealId,patch).then(function(){
      setCalendarDeals(function(deals){
        return deals.map(function(deal){return String(deal.id)===String(pk.dealId)?Object.assign({},deal,patch):deal;});
      });
    }).catch(function(e){console.warn("[deal] nie udało się zaktualizować terminu w dealu",e);});
  }
  function syncDealFromGcalEvent(raw,newStart){
    return syncDealByKey(raw&&eventDealKey(raw),newStart);
  }

  function gcalCtx(){
    return {token:gcalToken,getFresh:function(){return gcalGetToken().then(function(t){setGcalToken(t);return t;});}};
  }

  // Do którego terminu deala należy wydarzenie Google? Ze znacznika pdKey, a dla starszych
  // wydarzeń (dodanych z karty deala, zanim dostały znacznik) — po kliencie w nazwie i godzinie
  // startu równej terminowi w dealu. Zwraca {key,clientName} albo null.
  function dealLinkForEvent(raw){
    var sdt=raw&&raw.start&&raw.start.dateTime;
    if(!sdt)return null;
    var k=eventDealKey(raw),pk=k&&parseDealKey(k);
    var summary=raw.summary||"";
    if(pk&&DEAL_DATE_FIELDS.indexOf(pk.field)>=0){
      var kd=calendarDeals.find(function(x){return String(x.id)===String(pk.dealId);});
      var kc=kd&&(p.clients||[]).find(function(c){return String(c.id)===String(kd.client_id);});
      return {key:k,clientName:kc?kc.name:null};
    }
    if(k)return null;
    var s=new Date(sdt),best=null;
    calendarDeals.forEach(function(deal){
      var cl=(p.clients||[]).find(function(c){return String(c.id)===String(deal.client_id);});
      if(!cl||!cl.name||summary.indexOf(cl.name)<0)return;
      DEAL_DATE_FIELDS.forEach(function(f){
        if(!deal[f])return;
        var ds=dealStartDate(deal[f]);
        if(!ds||Math.abs(ds-s)>=60000)return;
        var titled=summary.toLowerCase().indexOf(dealFieldTitle(f,deal).toLowerCase())===0;
        if(!best||(titled&&!best.titled))best={key:dealKey(deal.id,f),clientName:cl.name,titled:titled};
      });
    });
    return best;
  }

  // Po zmianie godziny jednej kopii wydarzenia: przenieś pozostałe kopie (kalendarz główny / montażysty),
  // oznacz je znacznikiem deala i zapisz nowy termin w dealu — żeby nic się nie zdublowało.
  function relinkDealEvent(raw,link,newStart,newEnd){
    var oldStart=new Date(raw.start.dateTime);
    return moveDealTwins(gcalCtx(),calList,{key:link.key,clientName:link.clientName,oldStart:oldStart,
      newStart:newStart,newEnd:newEnd,skipCalId:raw._calId||"primary",skipId:raw.id})
      .catch(function(e){console.warn("[gcal] kopie wydarzenia",e);})
      .then(function(){return syncDealByKey(link.key,newStart);});
  }

  // ── Przeniesienie zdarzenia GCal na inny dzień i/lub godzinę (drag&drop) ──
  // targetTime: opcjonalny {h,m} wyliczony z pozycji upuszczenia w siatce
  // godzinowej (widok tygodnia/dnia) — nadpisuje godzinę zamiast zawsze
  // zachowywać oryginalną, jak to było wcześniej, i ustawia czas trwania
  // na stałe 30 minut (zamiast zachowywać oryginalny czas trwania).
  // Zwykłe wydarzenie (bez deala) bywa skopiowane do kalendarza montażysty — bez znacznika pdKey.
  // Przy przeciąganiu przesuwamy też takie kopie (ten sam początek i tytuł w innym kalendarzu),
  // bo inaczej zostają na starej godzinie i w kalendarzu pojawia się dubel.
  function moveLooseCopies(raw,oldStart,newStartObj,newEndObj){
    var summary=raw.summary||'';
    if(!summary)return Promise.resolve();
    var own=[raw._calId||'primary'];
    if(own[0]==='primary'){var pc=calList.find(function(c){return c.primary;});if(pc)own.push(pc.id);}
    return Promise.all(calList.filter(function(c){return own.indexOf(c.id)<0;}).map(function(c){
      var base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(c.id)+'/events';
      var url=base+'?singleEvents=true&timeMin='+encodeURIComponent(oldStart.toISOString())+'&timeMax='+encodeURIComponent(new Date(oldStart.getTime()+60000).toISOString())+'&q='+encodeURIComponent(summary);
      return gfetch(url).then(function(r){return r.ok?r.json():{items:[]};}).then(function(d){
        var same=(d.items||[]).filter(function(e){
          var s0=e.start&&e.start.dateTime;
          return s0&&Math.abs(new Date(s0)-oldStart)<60000&&(e.summary||'')===summary&&e.status!=='cancelled'&&!eventDealKey(e);
        });
        return Promise.all(same.map(function(e){
          return gfetch(base+'/'+encodeURIComponent(e.id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({start:newStartObj,end:newEndObj})});
        }));
      }).catch(function(err){console.warn('[gcal] przesuwanie kopii wydarzenia',c.id,err);});
    }));
  }

  // Usuwanie wydarzenia z kalendarza. Wydarzenie bywa w kilku kalendarzach naraz (główny + montażysty),
  // a w widoku jest pokazane jako jedno — usuwamy więc wszystkie kopie, inaczej po odświeżeniu „wraca”.
  //  • kopie terminu deala: po znaczniku pdKey (też starsze wydarzenia rozpoznane po kliencie i godzinie),
  //  • zwykłe kopie: ten sam początek i tytuł, tylko w kalendarzach wymienionych w oknie (_calNames).
  // Termin deala jest czyszczony, żeby synchronizacja nie odtworzyła wydarzenia.
  function deleteSelectedGcalEvent(ev){
    // Wpis „Termin z CRM” nie istnieje w Google — usunięcie = wyczyszczenie terminu w dealu
    if(ev._crmDealId&&!ev.htmlLink){
      if(!window.confirm('Wyczyścić ten termin w dealu? (Nie ma go jeszcze w Google Calendar.)'))return;
      var cf=ev._crmDateField||'delivery_date';
      var cp={};cp[cf]=null;
      sbApi.updateDeal(ev._crmDealId,cp)
        .then(function(){mergeDealPatch(ev._crmDealId,cp);setSelectedGcalEv(null);})
        .catch(function(e){alert('Błąd usuwania terminu: '+((e&&e.message)||'nie udało się zapisać.'));});
      return;
    }
    var link=dealLinkForEvent(ev);
    var names=(ev._calNames||[]).filter(function(n){return n!==ev._calName;});
    if(!window.confirm('Usunąć to wydarzenie z Google Calendar?'
      +(names.length?'\n\nZostaną usunięte też jego kopie w kalendarzach: '+names.join(', ')+'.':'')
      +(link?'\n\nTermin zostanie też wyczyszczony w dealu.':'')))return;
    var calId=ev._calId||'primary';
    function doDel(t){
      return fetch('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calId)+'/events/'+encodeURIComponent(ev.id),{
        method:'DELETE',headers:{Authorization:'Bearer '+t}
      });
    }
    var oldStart=ev.start&&ev.start.dateTime?new Date(ev.start.dateTime):null;
    var own=[calId];
    if(calId==='primary'){var pc=calList.find(function(c){return c.primary;});if(pc)own.push(pc.id);}
    function deleteCopies(){
      return Promise.all(calList.filter(function(c){return own.indexOf(c.id)<0;}).map(function(c){
        var keyed=link?deleteDealEventCopies(gcalCtx(),c.id,link.key):Promise.resolve();
        var loose=Promise.resolve();
        if(oldStart&&ev.summary&&(ev._calNames||[]).indexOf(c.summary)>=0){
          var base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(c.id)+'/events';
          var url=base+'?singleEvents=true&timeMin='+encodeURIComponent(oldStart.toISOString())+'&timeMax='+encodeURIComponent(new Date(oldStart.getTime()+60000).toISOString())+'&q='+encodeURIComponent(ev.summary);
          loose=gfetch(url).then(function(r){return r.ok?r.json():{items:[]};}).then(function(d){
            return Promise.all((d.items||[]).filter(function(e){
              var s0=e.start&&e.start.dateTime;
              return s0&&Math.abs(new Date(s0)-oldStart)<60000&&(e.summary||'')===ev.summary&&e.status!=='cancelled';
            }).map(function(e){return gfetch(base+'/'+encodeURIComponent(e.id),{method:'DELETE'});}));
          }).catch(function(err){console.warn('[gcal] usuwanie kopii wydarzenia',c.id,err);});
        }
        return Promise.all([keyed,loose]);
      }));
    }
    doDel(gcalToken)
      .then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return doDel(fresh);});}
        return r;
      })
      .then(function(r){
        // 404/410 — już skasowane (np. przez kopię z innego kalendarza): też traktujemy jako sukces
        if(!(r.ok||r.status===404||r.status===410)){alert('Błąd usuwania (HTTP '+r.status+').');return;}
        if(link)syncDealByKey(link.key,null);
        setSelectedGcalEv(null);
        setGcalEvents(function(evs){return evs.filter(function(e){return !(e.id===ev.id&&(e._calId||'primary')===calId);});});
        return deleteCopies().then(function(){fetchEvents(gcalToken);});
      })
      .catch(function(){alert('Błąd usuwania wydarzenia.');});
  }

  function moveEventToDate(raw,targetDate,targetTime){
    if(!raw||!gcalToken) return;
    var calId=raw._calId||'primary';
    var startDT=raw.start&&(raw.start.dateTime||raw.start.date);
    var endDT=raw.end&&(raw.end.dateTime||raw.end.date);
    if(!startDT) return;
    var isAllDay=!!(raw.start&&raw.start.date&&!raw.start.dateTime);
    var oldStart=new Date(startDT);
    var sameDay=isSameDay(oldStart,targetDate);
    var sameTime=isAllDay||!targetTime||(oldStart.getHours()===targetTime.h&&oldStart.getMinutes()===targetTime.m);
    if(sameDay&&sameTime) return;
    var pad=function(n){return String(n).padStart(2,'0');};
    var body,newStartObj,newEndObj;
    if(isAllDay){
      var oldEndDate=endDT?new Date(endDT):new Date(oldStart.getTime()+86400000);
      var durDays=Math.max(1,Math.round((oldEndDate-oldStart)/86400000));
      var ns=new Date(targetDate);ns.setHours(0,0,0,0);
      var ne=new Date(ns);ne.setDate(ne.getDate()+durDays);
      var fmtD=function(d){return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());};
      newStartObj={date:fmtD(ns)};newEndObj={date:fmtD(ne)};
      body={start:newStartObj,end:newEndObj};
    } else {
      var oldEnd=endDT?new Date(endDT):new Date(oldStart.getTime()+3600000);
      var durMs=targetTime?(30*60000):Math.max(0,oldEnd-oldStart);
      var ns2=new Date(targetDate);ns2.setHours(targetTime?targetTime.h:oldStart.getHours(),targetTime?targetTime.m:oldStart.getMinutes(),0,0);
      var ne2=new Date(ns2.getTime()+durMs);
      newStartObj={dateTime:ns2.toISOString(),timeZone:'Europe/Warsaw'};
      newEndObj={dateTime:ne2.toISOString(),timeZone:'Europe/Warsaw'};
      body={start:newStartObj,end:newEndObj};
    }
    // Termin deala (też starsze wydarzenie bez znacznika): oznacz i przenieś razem z kopiami
    var dragLink=isAllDay?null:dealLinkForEvent(raw);
    if(dragLink&&!eventDealKey(raw))body.extendedProperties={"private":{pdKey:dragLink.key}};
    var prevSnapshot=gcalEvents;
    setGcalEvents(function(evs){
      return evs.map(function(e){
        return e.id===raw.id&&e._calId===raw._calId ? Object.assign({},e,{start:newStartObj,end:newEndObj}) : e;
      });
    });
    function doPatch(t){
      return fetch('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calId)+'/events/'+encodeURIComponent(raw.id),{
        method:'PATCH',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
    }
    doPatch(gcalToken)
      .then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return doPatch(fresh);});}
        return r;
      })
      .then(function(r){
        if(!r.ok)throw new Error('HTTP '+r.status);
        if(dragLink)relinkDealEvent(raw,dragLink,new Date(newStartObj.dateTime),new Date(newEndObj.dateTime)).then(function(){fetchEvents(gcalToken);});
        else if(!isAllDay)moveLooseCopies(raw,oldStart,newStartObj,newEndObj).then(function(){fetchEvents(gcalToken);});
      })
      .catch(function(){
        setGcalEvents(prevSnapshot);
        fetchEvents(gcalToken);
        alert('Nie uda\u0142o si\u0119 przenie\u015b\u0107 wydarzenia.');
      });
  }

  function prevPeriod(){
    var d=new Date(refDate);
    if(calView==="week") d.setDate(d.getDate()-7);
    else if(calView==="day") d.setDate(d.getDate()-1);
    else d.setMonth(d.getMonth()-1);
    setRefDate(d);
  }
  function nextPeriod(){
    var d=new Date(refDate);
    if(calView==="week") d.setDate(d.getDate()+7);
    else if(calView==="day") d.setDate(d.getDate()+1);
    else d.setMonth(d.getMonth()+1);
    setRefDate(d);
  }
  function goToday(){setRefDate(new Date());}

  // ── Render widoku miesięcznego ──
  function renderMonthView(){
    var year=refDate.getFullYear(),month=refDate.getMonth();
    var firstDay=new Date(year,month,1);
    var lastDay=new Date(year,month+1,0);
    var startDow=firstDay.getDay()===0?6:firstDay.getDay()-1; // Mon=0
    var totalCells=Math.ceil((startDow+lastDay.getDate())/7)*7;
    var days=[];
    for(var i=0;i<totalCells;i++){
      var dayNum=i-startDow+1;
      if(dayNum<1||dayNum>lastDay.getDate()) days.push(null);
      else days.push(new Date(year,month,dayNum));
    }
    var today=new Date();
    var DOW_LABELS=["\u2160 Pon","\u2161 Wt","\u2162 \u015ar","\u2163 Czw","\u2164 Pt","\u2165 Sob","\u2166 Nd"];
    var DOW_PL=["Pon","Wt","\u015ar","Czw","Pt","Sob","Nd"];
    return ce("div",null,
      // Nagłówki dni
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(7,minmax(0,1fr))",gap:1,marginBottom:1}},
        DOW_PL.map(function(d,i){return ce("div",{key:i,style:{textAlign:"center",fontSize:10,fontWeight:700,color:"var(--t3)",padding:"6px 0",letterSpacing:"0.07em",textTransform:"uppercase",background:"var(--bg2)"}},d);})
      ),
      // Siatka dni
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(7,minmax(0,1fr))",gap:1}},
        days.map(function(d,i){
          if(!d) return ce("div",{key:i,style:{background:"var(--bg2)",minHeight:80,opacity:0.3}});
          var evs=getEventsForDay(d);
          var isToday=isSameDay(d,today);
          var isCurrentMonth=d.getMonth()===month;
          var dk=dayKeyStr(d);
          var isDragOver=dragOverDay===dk;
          return ce("div",{key:i,
            onDoubleClick:function(){openNewEventModal(d);},
            onDragOver:function(e){e.preventDefault();e.dataTransfer.dropEffect="move";if(dragOverDay!==dk)setDragOverDay(dk);},
            onDragLeave:function(){if(dragOverDay===dk)setDragOverDay(null);},
            onDrop:function(e){e.preventDefault();setDragOverDay(null);var raw=dragEvRef.current;dragEvRef.current=null;if(raw)moveEventToDate(raw,d);},
            style:{background:isDragOver?"rgba(124,58,237,0.08)":"var(--bg)",minHeight:80,minWidth:0,overflow:"hidden",padding:"4px 5px",border:isDragOver?"1px dashed var(--violet)":"1px solid var(--bd2)",borderTop:isToday?"2px solid var(--t1)":(isDragOver?"1px dashed var(--violet)":"1px solid var(--bd2)"),position:"relative",cursor:"default"}},
            ce("div",{style:{fontSize:11,fontWeight:isToday?700:400,background:isToday?"var(--t1)":null,color:isToday?"var(--bg)":"var(--t2)",width:isToday?20:null,height:isToday?20:null,borderRadius:isToday?10:null,display:"flex",alignItems:"center",justifyContent:"center",marginBottom:2}},d.getDate()),
            evs.slice(0,3).map(function(ev,ei){var canDrag=!!ev.gcalRaw;return ce("div",{key:ei,title:ev.title,
              draggable:canDrag,
              onDragStart:canDrag?function(e){dragEvRef.current=ev.gcalRaw;e.dataTransfer.effectAllowed="move";try{e.dataTransfer.setData("text/plain",ev.gcalRaw.id||"");}catch(_){}}:undefined,
              onDragEnd:function(){dragEvRef.current=null;setDragOverDay(null);},
              onDoubleClick:function(e){e.stopPropagation();},
              style:{fontSize:10,padding:"1px 4px",borderRadius:3,background:ev.color+"22",color:ev.color,marginBottom:1,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",cursor:canDrag?"grab":"pointer",fontWeight:600},onClick:function(){if(ev.dealEv){openDealEventPreview(ev.dealEv);}else if(ev.gcalRaw){setSelectedGcalEv(ev.gcalRaw);}}},
              (ev.time?(new Date(ev.time).getHours()+":"+String(new Date(ev.time).getMinutes()).padStart(2,"0")+" "):"")+ ev.title
            );}),
            evs.length>3?ce("div",{onClick:function(e){e.stopPropagation();setRefDate(new Date(d));setCalView("day");},
              style:{fontSize:9,color:"var(--t3)",marginTop:1,cursor:"pointer",fontWeight:600}},
              "+"+( evs.length-3)+" więcej →"):null
          );
        })
      )
    );
  }

  // ── Render widoku tygodniowego ──
  function renderWeekView(){
    var dow=refDate.getDay();
    var mon=new Date(refDate);mon.setDate(refDate.getDate()-(dow===0?6:dow-1));mon.setHours(0,0,0,0);
    var weekDays=[];
    for(var i=0;i<7;i++){var d2=new Date(mon);d2.setDate(mon.getDate()+i);weekDays.push(d2);}
    var DOW_PL=["Pon","Wt","\u015ar","Czw","Pt","Sob","Nd"];
    var today=new Date();
    var HOUR_FROM=7,HOUR_TO=22,HOUR_PX=44;
    var hours=[];for(var h=HOUR_FROM;h<HOUR_TO;h++) hours.push(h);
    var gridH=hours.length*HOUR_PX;
    var dayData=weekDays.map(function(d){
      var evs=getEventsForDay(d);
      return {date:d,allDay:evs.filter(function(e){return !e.time;}),
        blocks:layoutTimedEvents(evs,d,HOUR_FROM,HOUR_TO,HOUR_PX,16)};
    });
    var hasAllDay=dayData.some(function(x){return x.allDay.length>0;});

    function evBlock(it,key,compact){
      var ev=it.ev,canDrag=!!ev.gcalRaw;
      var w=100/it.cols;
      return ce("div",{key:key,title:evRangeLabel(ev)+" "+ev.title,
        draggable:canDrag,
        onDragStart:canDrag?function(e){e.stopPropagation();dragEvRef.current=ev.gcalRaw;e.dataTransfer.effectAllowed="move";try{e.dataTransfer.setData("text/plain",ev.gcalRaw.id||"");}catch(_){}}:undefined,
        onDragEnd:function(){dragEvRef.current=null;setDragOverDay(null);},
        onDoubleClick:function(e){e.stopPropagation();},
        onClick:function(e){e.stopPropagation();if(ev.dealEv){openDealEventPreview(ev.dealEv);}else if(ev.gcalRaw){setSelectedGcalEv(ev.gcalRaw);}},
        style:{position:"absolute",top:it.top,height:it.height,
          left:"calc("+(it.col*w)+"% + 1px)",width:"calc("+w+"% - 3px)",
          boxSizing:"border-box",overflow:"hidden",
          padding:it.height>=28?"2px 4px":"0 4px",
          borderRadius:4,background:ev.color,color:"#fff",
          borderTop:it.clippedTop?"2px dotted rgba(255,255,255,0.7)":undefined,
          borderBottom:it.clippedBottom?"2px dotted rgba(255,255,255,0.7)":undefined,
          fontSize:9,lineHeight:1.15,fontWeight:600,
          cursor:canDrag?"grab":"pointer",boxShadow:"0 1px 2px rgba(0,0,0,0.15)"}},
        it.height>=28
          ?[ce("div",{key:"t",style:{opacity:0.85,fontSize:8,whiteSpace:"nowrap"}},evRangeLabel(ev)),
            ce("div",{key:"s",style:{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:it.height>=44?"normal":"nowrap"}},ev.title)]
          :ce("div",{style:{whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}},evRangeLabel(ev)+" "+ev.title)
      );
    }

    return ce("div",{style:{overflowX:"auto"}},
      ce("div",{style:{minWidth:560}},
        // Nagłówek dni
        ce("div",{style:{display:"grid",gridTemplateColumns:"44px repeat(7,1fr)"}},
          ce("div",{style:{background:"var(--bg2)"}}),
          weekDays.map(function(d,i){
            var isToday=isSameDay(d,today);
            return ce("div",{key:i,
              onClick:function(){setRefDate(new Date(d));setCalView("day");},
              style:{textAlign:"center",padding:"6px 2px",background:"var(--bg2)",borderLeft:"1px solid var(--bd2)",cursor:"pointer"},
              title:"Pokaż dzień"},
              ce("div",{style:{fontSize:9,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.07em"}},DOW_PL[i]),
              ce("div",{style:{fontSize:16,fontWeight:700,background:isToday?"var(--t1)":null,color:isToday?"var(--bg)":"var(--t2)",width:isToday?28:null,height:isToday?28:null,borderRadius:isToday?14:null,display:"flex",alignItems:"center",justifyContent:"center",margin:"0 auto",textDecoration:"underline dotted",textUnderlineOffset:2}},d.getDate())
            );
          })
        ),
        // Pas wydarzeń całodniowych
        hasAllDay?ce("div",{style:{display:"grid",gridTemplateColumns:"44px repeat(7,1fr)",borderTop:"1px solid var(--bd2)"}},
          ce("div",{style:{fontSize:8,color:"var(--t3)",textAlign:"right",paddingRight:6,paddingTop:4,textTransform:"uppercase"}},"ca\u0142y dzie\u0144"),
          dayData.map(function(dd,di){
            return ce("div",{key:di,style:{borderLeft:"1px solid var(--bd2)",padding:2,minHeight:20}},
              dd.allDay.map(function(ev,ei){
                return ce("div",{key:ei,title:ev.title,
                  onClick:function(){if(ev.dealEv){openDealEventPreview(ev.dealEv);}else if(ev.gcalRaw){setSelectedGcalEv(ev.gcalRaw);}},
                  style:{fontSize:9,padding:"1px 4px",borderRadius:3,background:ev.color+"33",color:ev.color,marginBottom:1,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",cursor:"pointer",fontWeight:600}},ev.title);
              })
            );
          })
        ):null,
        // Siatka godzin + wydarzenia
        ce("div",{style:{display:"grid",gridTemplateColumns:"44px repeat(7,1fr)"}},
          // Kolumna godzin
          ce("div",{style:{position:"relative",height:gridH}},
            hours.map(function(hh,hi){
              return ce("div",{key:hh,style:{position:"absolute",top:hi*HOUR_PX,right:6,fontSize:9,color:"var(--t3)",borderTop:"1px solid transparent"}},hh+":00");
            })
          ),
          dayData.map(function(dd,di){
            var d=dd.date,wdk=dayKeyStr(d);
            return ce("div",{key:di,
              onDragOver:function(e){e.preventDefault();e.dataTransfer.dropEffect="move";if(dragOverDay!==wdk)setDragOverDay(wdk);},
              onDragLeave:function(){if(dragOverDay===wdk)setDragOverDay(null);},
              onDrop:function(e){e.preventDefault();setDragOverDay(null);var raw=dragEvRef.current;dragEvRef.current=null;if(raw)moveEventToDate(raw,d,timeFromDropY(e,HOUR_FROM,HOUR_TO,HOUR_PX));},
              style:{position:"relative",height:gridH,borderLeft:"1px solid var(--bd2)",background:dragOverDay===wdk?"rgba(124,58,237,0.08)":undefined}},
              // linie godzin (i podwójny klik = nowe wydarzenie o tej godzinie)
              hours.map(function(hh,hi){
                return ce("div",{key:"h"+hh,
                  onDoubleClick:function(){var ddte=new Date(d);ddte.setHours(hh,0,0,0);openNewEventModal(ddte);},
                  style:{position:"absolute",top:hi*HOUR_PX,left:0,right:0,height:HOUR_PX,borderTop:"1px solid var(--bd2)",boxSizing:"border-box"}});
              }),
              dd.blocks.map(function(it,bi){return evBlock(it,bi,true);})
            );
          })
        )
      )
    );
  }

  // ── Render widoku dziennego ──
  function renderDayView(){
    var evs=getEventsForDay(refDate);
    var allDayEvs=evs.filter(function(e){return !e.time;});
    var HOUR_FROM=7,HOUR_TO=23,HOUR_PX=56;
    var hours=[];for(var h=HOUR_FROM;h<HOUR_TO;h++) hours.push(h);
    var gridH=hours.length*HOUR_PX;
    var blocks=layoutTimedEvents(evs,refDate,HOUR_FROM,HOUR_TO,HOUR_PX,22);
    var today=new Date();
    var isToday=isSameDay(refDate,today);
    var nowTop=null;
    if(isToday){
      var nowMin=today.getHours()*60+today.getMinutes();
      if(nowMin>=HOUR_FROM*60&&nowMin<=HOUR_TO*60) nowTop=(nowMin-HOUR_FROM*60)/60*HOUR_PX;
    }
    return ce("div",{style:{overflowY:"auto",maxHeight:600}},
      evs.length===0?ce("div",{style:{padding:"40px 24px",textAlign:"center",color:"var(--t3)",fontSize:13}},
        ce("div",{style:{fontSize:40,marginBottom:8,opacity:0.25}},"📅"),
        "Brak wydarzeń w tym dniu"
      ):null,
      allDayEvs.length?ce("div",{style:{display:"flex",gap:0,borderBottom:"1px solid var(--bd2)",padding:"4px 0"}},
        ce("div",{style:{width:52,flexShrink:0,fontSize:9,color:"var(--t3)",textAlign:"right",paddingRight:8,paddingTop:6,textTransform:"uppercase"}},"ca\u0142y dzie\u0144"),
        ce("div",{style:{flex:1,padding:"0 8px",display:"flex",flexDirection:"column",gap:4}},
          allDayEvs.map(function(ev,ei){
            return ce("div",{key:"ad"+ei,
              onClick:function(){if(ev.dealEv){openDealEventPreview(ev.dealEv);}else if(ev.gcalRaw){setSelectedGcalEv(ev.gcalRaw);}},
              style:{padding:"5px 10px",borderRadius:6,background:ev.color+"22",borderLeft:"3px solid "+ev.color,
                color:ev.color,fontSize:12,fontWeight:700,cursor:"pointer"}},ev.title);
          })
        )
      ):null,
      ce("div",{style:{display:"flex"}},
        // Kolumna godzin
        ce("div",{style:{width:52,flexShrink:0,position:"relative",height:gridH}},
          hours.map(function(hh,hi){
            return ce("div",{key:hh,style:{position:"absolute",top:hi*HOUR_PX-1,right:8,fontSize:10,color:"var(--t3)",fontWeight:600}},hh+":00");
          })
        ),
        // Siatka + bloki wydarzeń
        ce("div",{style:{flex:1,position:"relative",height:gridH,borderLeft:"1px solid var(--bd2)"},
          onDragOver:function(e){e.preventDefault();e.dataTransfer.dropEffect="move";},
          onDrop:function(e){e.preventDefault();var raw=dragEvRef.current;dragEvRef.current=null;if(raw)moveEventToDate(raw,refDate,timeFromDropY(e,HOUR_FROM,HOUR_TO,HOUR_PX));}},
          hours.map(function(hh,hi){
            return ce("div",{key:"h"+hh,
              onDoubleClick:function(){var dd=new Date(refDate);dd.setHours(hh,0,0,0);openNewEventModal(dd);},
              style:{position:"absolute",top:hi*HOUR_PX,left:0,right:0,height:HOUR_PX,borderTop:"1px solid var(--bd3)",boxSizing:"border-box"}},
              ce("div",{style:{position:"absolute",top:HOUR_PX/2,left:0,right:0,borderTop:"1px dotted var(--bd3)",opacity:0.5}})
            );
          }),
          nowTop!==null?ce("div",{style:{position:"absolute",top:nowTop,left:0,right:0,borderTop:"2px solid #ef4444",zIndex:5,pointerEvents:"none"}},
            ce("div",{style:{position:"absolute",top:-4,left:-4,width:7,height:7,borderRadius:4,background:"#ef4444"}})
          ):null,
          blocks.map(function(it,bi){
            var ev=it.ev,canDrag=!!ev.gcalRaw,w=100/it.cols;
            return ce("div",{key:bi,title:evRangeLabel(ev)+" "+ev.title,
              draggable:canDrag,
              onDragStart:canDrag?function(e){dragEvRef.current=ev.gcalRaw;e.dataTransfer.effectAllowed="move";try{e.dataTransfer.setData("text/plain",ev.gcalRaw.id||"");}catch(_){}}:undefined,
              onDragEnd:function(){dragEvRef.current=null;setDragOverDay(null);},
              onDoubleClick:function(e){e.stopPropagation();},
              onClick:function(){if(ev.dealEv){openDealEventPreview(ev.dealEv);}else if(ev.gcalRaw){setSelectedGcalEv(ev.gcalRaw);}},
              style:{position:"absolute",top:it.top,height:it.height,
                left:"calc("+(it.col*w)+"% + 6px)",width:"calc("+w+"% - 12px)",
                boxSizing:"border-box",overflow:"hidden",
                padding:it.height>=34?"6px 9px":"1px 9px",
                borderRadius:8,background:ev.color+"22",borderLeft:"3px solid "+ev.color,
                borderTop:it.clippedTop?"2px dotted "+ev.color:undefined,
                borderBottom:it.clippedBottom?"2px dotted "+ev.color:undefined,
                cursor:canDrag?"grab":"pointer"}},
              ce("div",{style:{fontSize:11,color:ev.color,fontWeight:700,lineHeight:1.3}},evRangeLabel(ev)),
              it.height>=34?ce("div",{style:{fontSize:13,color:"var(--t1)",fontWeight:600,lineHeight:1.35,overflow:"hidden"}},
                ev.title,
                (it.height>=60&&ev.gcalRaw&&ev.gcalRaw._calName)
                  ?ce("div",{style:{fontSize:10,color:"var(--t3)",fontWeight:400,marginTop:2}},ev.gcalRaw._calName)
                  :null
              ):ce("span",{style:{fontSize:11,color:"var(--t1)",fontWeight:600,marginLeft:6}},ev.title)
            );
          })
        )
      )
    );
  }

  // ── Nagłówek okresu ──
  var MONTHS_PL=["\u0161ycze\u0144","luty","marzec","kwiecień","maj","czerwiec","lipiec","sierpień","wrzesień","październik","listopad","grudzień"];
  var MONTHS_PL2=["Styczeń","Luty","Marzec","Kwiecień","Maj","Czerwiec","Lipiec","Sierpień","Wrzesień","Październik","Listopad","Grudzień"];
  function periodLabel(){
    if(calView==="month") return MONTHS_PL2[refDate.getMonth()]+" "+refDate.getFullYear();
    if(calView==="day") return refDate.toLocaleDateString("pl-PL",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
    var dow=refDate.getDay();
    var mon=new Date(refDate);mon.setDate(refDate.getDate()-(dow===0?6:dow-1));
    var sun=new Date(mon);sun.setDate(mon.getDate()+6);
    return mon.getDate()+"."+(mon.getMonth()+1<10?"0":"")+(mon.getMonth()+1)+" \u2014 "+sun.getDate()+"."+(sun.getMonth()+1<10?"0":"")+(sun.getMonth()+1)+"."+sun.getFullYear();
  }

  var BTN={padding:"7px 14px",borderRadius:8,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t1)",fontSize:12,fontWeight:600,cursor:"pointer"};
  var BTN_ACT={padding:"7px 14px",borderRadius:8,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:12,fontWeight:600,cursor:"pointer"};

  return ce("div",null,

    // ── Pasek logowania Google ──
    ce("div",{style:{display:"flex",alignItems:"center",gap:10,marginBottom:14,background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"10px 14px"}},
      ce("span",{style:{fontSize:13,fontWeight:700,color:"var(--t2)",flex:1}},
        gcalToken?"\u2713 Po\u0142\u0105czono z Google Calendar":"Google Calendar"
      ),
      gcalToken
        ?ce("button",{onClick:function(){fetchCalendarList(gcalToken);fetchEvents(gcalToken);},disabled:loadingEv,style:{...BTN,borderColor:"#4285f4",color:"#4285f4",marginRight:4}},loadingEv?"\u23F3 Odświeżam...":"\u21BA Odśwież")
        :null,
      gcalToken
        ?ce("button",{onClick:logout,style:{...BTN,color:"#ef4444",borderColor:"#ef4444"}},"Wyloguj")
        :ce("button",{onClick:login,style:{...BTN_ACT,background:"#4285f4"}},"\uD83D\uDD11 Zaloguj przez Google")
    ),

    errEv?ce("div",{style:{background:"#fef2f2",border:"1px solid #fca5a5",borderRadius:8,padding:"8px 12px",fontSize:12,color:"#ef4444",marginBottom:12}},errEv):null,

    // ── Nadchodzące terminy z dealów ──
    upcoming.length>0?ce("div",{style:{marginBottom:14}},
      ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:8}},"Nadchodz\u0105ce terminy ("+upcoming.length+")"),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:6}},
        upcoming.slice(0,6).map(function(ev,i){
          return ce("div",{key:i,style:{display:"flex",alignItems:"center",gap:10,padding:"8px 12px",background:"var(--bg2)",borderRadius:10,border:"1px solid var(--bd2)",borderLeft:"3px solid "+ev.color,cursor:"pointer"},onClick:function(){openDealEventPreview(ev);}},
            ce("div",{style:{flexShrink:0,textAlign:"center",minWidth:32}},
              ce("div",{style:{fontSize:16,fontWeight:700,color:ev.color,lineHeight:1}},ev.date.getDate()),
              ce("div",{style:{fontSize:9,color:"var(--t3)",textTransform:"uppercase"}},ev.date.toLocaleDateString("pl-PL",{month:"short"}))
            ),
            ce("div",{style:{flex:1,fontSize:12,fontWeight:600,color:"var(--t1)"}},ev.label+" \u2014 "+ev.client),
          );
        })
      )
    ):null,

    // ── Widok kalendarza ──
    ce("div",{style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:12,overflow:"hidden"}},

      // Toolbar
      ce("div",{style:{display:"flex",alignItems:"center",gap:8,padding:"10px 14px",borderBottom:"1px solid var(--bd2)",background:"var(--bg2)",flexWrap:"wrap",rowGap:8}},
        ce("button",{onClick:goToday,style:BTN},"Dzisiaj"),
        ce("button",{onClick:prevPeriod,style:{...BTN,padding:"7px 10px"}},"\u2039"),
        ce("button",{onClick:nextPeriod,style:{...BTN,padding:"7px 10px"}},"\u203a"),
        ce("span",{style:{flex:"1 1 100%",fontSize:14,fontWeight:700,color:"var(--t1)",textAlign:"center"}},periodLabel()),
        ce("div",{style:{display:"flex",gap:4,flexWrap:"wrap",flex:"1 1 100%",justifyContent:"center"}},
          ce("button",{onClick:function(){setCalView("month");},style:calView==="month"?BTN_ACT:BTN},"Miesi\u0105c"),
          ce("button",{onClick:function(){setCalView("week");},style:calView==="week"?BTN_ACT:BTN},"Tydzie\u0144"),
          ce("button",{onClick:function(){setCalView("day");},style:calView==="day"?BTN_ACT:BTN},"Dzie\u0144"),
          gcalToken?ce("button",{onClick:function(){if(gcalToken)fetchCalendarList(gcalToken);openNewEventModal(null);},style:Object.assign({},BTN_ACT,{background:"#4285f4",marginLeft:4})},"＋ Wydarzenie"):null
        )
      ),

      // Legenda (dynamicznie z calList + typy z dealów)
      ce("div",{style:{display:"flex",gap:12,padding:"6px 14px",borderBottom:"1px solid var(--bd2)",background:"var(--bg2)",flexWrap:"wrap"}},
        // Kalendarze Google
        calList.map(function(c){
          return ce("span",{key:c.id,style:{fontSize:10,color:c.color,fontWeight:600,display:"inline-flex",alignItems:"center",gap:4}},
            ce("span",{style:{width:8,height:8,borderRadius:"50%",background:c.color,display:"inline-block"}}),
            c.summary||"(bez nazwy)"
          );
        }),
        // Separator wizualny jeśli są kalendarze i są też terminy z dealów
        calList.length>0?ce("span",{style:{fontSize:10,color:"var(--t3)",opacity:0.4}},"|"):null,
        // Typy zdarzeń z dealów
        ce("span",{style:{fontSize:10,color:"#3b82f6",fontWeight:600}},"● Pomiar"),
        ce("span",{style:{fontSize:10,color:"#10b981",fontWeight:600}},"● Realizacja"),
        loadingEv?ce("span",{style:{fontSize:10,color:"var(--t3)",marginLeft:"auto"}},"\u23F3 Ładuję zdarzenia..."):null
      ),

      // Kalendarz
      ce("div",{style:{padding:calView==="month"?0:0}},
        !gcalToken?ce("div",{style:{padding:"32px",textAlign:"center",color:"var(--t3)",fontSize:13}},
          "Zaloguj si\u0119 przez Google, aby zobaczy\u0107 pe\u0142ny kalendarz ze zdarzeniami.\nTerminy z deal\u00f3w widoczne powy\u017cej."
        ):
        calView==="day"?renderDayView():calView==="month"?renderMonthView():renderWeekView()
      )
    )

    ,newEvDraft?ce('div',{
      style:{position:'fixed',inset:0,background:'rgba(0,0,0,0.5)',zIndex:2000,display:'flex',alignItems:'center',justifyContent:'center'},
      onClick:function(e){if(e.target===e.currentTarget)setNewEvDraft(null);}
    },
      ce('div',{style:{background:'var(--bg)',borderRadius:16,padding:24,width:'100%',maxWidth:460,maxHeight:'92vh',overflowY:'auto',boxShadow:'0 8px 40px rgba(0,0,0,0.2)',margin:'0 16px'}},
        ce('div',{style:{fontSize:16,fontWeight:700,color:'var(--t1)',marginBottom:16}},
          newEvDraft._editId?'\u270F\uFE0F Edytuj wydarzenie':'\uD83D\uDCC5 Nowe zdarzenie w Google Calendar'
        ),
        renderEventLinkSection(),
        ce('div',{style:{marginBottom:12}},
          ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4}},'TYTU\u0141 *'),
          ce('input',{
            type:'text',value:newEvDraft.title,autoFocus:true,
            onChange:function(e){var v=e.target.value;setNewEvDraft(function(d){return Object.assign({},d,{title:v,titleTouched:true});});},
            onKeyDown:function(e){if(e.key==='Enter')addCustomEvent();if(e.key==='Escape')setNewEvDraft(null);},
            placeholder:'np. Pomiar u klienta, Dostawa...',
            style:{width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',fontFamily:'inherit'}
          })
        ),
        ce('div',{style:{marginBottom:12}},
          ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4}},'DATA *'),
          ce('input',{
            type:'date',value:newEvDraft.date,
            onChange:function(e){setNewEvDraft(function(d){return Object.assign({},d,{date:e.target.value});});},
            style:{width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',fontFamily:'inherit'}
          })
        ),
        ce('div',{style:{display:'flex',gap:10,marginBottom:12}},
          ce('div',{style:{flex:1}},
            ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4}},'OD'),
            ce('select',{
              value:newEvDraft.timeFrom,
              onChange:function(e){
                var v=e.target.value;
                setNewEvDraft(function(d){
                  // Koniec przesuwa się razem ze startem (zachowaj czas trwania)
                  var toMin=function(t){var a=String(t||'').split(':');return parseInt(a[0],10)*60+parseInt(a[1]||'0',10);};
                  var dur=toMin(d.timeTo)-toMin(d.timeFrom);
                  if(!(dur>0))dur=60;
                  var m=Math.min(toMin(v)+dur,23*60+30);
                  var nt=String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
                  return Object.assign({},d,{timeFrom:v,timeTo:nt});
                });
              },
              style:{width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',fontFamily:'inherit'}
            },dealTimeOptions(newEvDraft.timeFrom))
          ),
          ce('div',{style:{flex:1}},
            ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4}},'DO'),
            ce('select',{
              value:newEvDraft.timeTo,
              onChange:function(e){var v=e.target.value;setNewEvDraft(function(d){return Object.assign({},d,{timeTo:v,durTouched:true});});},
              style:{width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',fontFamily:'inherit'}
            },dealTimeOptions(newEvDraft.timeTo))
          )
        ),
        (!newEvDraft._editId||!newEvDraft._linked||newEvDraft.evType==='delivery_date'||newEvDraft.evType==='delivery_date2')?renderInstallerField():null,
        ce('div',{style:{marginBottom:16}},
          ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:4}},(newEvDraft.dealId&&!newEvDraft._editId)?'NOTATKA (opcjonalnie)':'OPIS (opcjonalnie)'),
          ce('textarea',{
            value:newEvDraft.description,rows:3,
            onChange:function(e){setNewEvDraft(function(d){return Object.assign({},d,{description:e.target.value});});},
            placeholder:'Dodatkowe informacje...',
            style:{width:'100%',padding:'8px 10px',borderRadius:8,border:'1.5px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,boxSizing:'border-box',outline:'none',resize:'none',fontFamily:'inherit'}
          })
        ),
        !newEvDraft._editId?ce('div',{style:{marginBottom:16}},
          ce('label',{style:{fontSize:11,fontWeight:700,color:'var(--t3)',display:'block',marginBottom:6}},'KALENDARZE *'),
          calList.length===0
            ?ce('div',{style:{fontSize:11,color:'var(--t3)',padding:'8px 10px',background:'var(--bg2)',borderRadius:8,border:'1.5px solid var(--bd2)'}},'\u23F3 \u0141aduj\u0119 list\u0119 kalendarzy...')
            :ce('div',{style:{display:'flex',flexDirection:'column',gap:4,maxHeight:160,overflowY:'auto',padding:6,background:'var(--bg2)',borderRadius:8,border:'1.5px solid var(--bd2)'}},
                calList.map(function(c){
                  var checked=(newEvDraft.selectedCals||[]).indexOf(c.id)>=0;
                  return ce('div',{
                    key:c.id,
                    onClick:function(){toggleCalInDraft(c.id);},
                    style:{display:'flex',alignItems:'center',gap:8,padding:'7px 8px',borderRadius:6,cursor:'pointer',background:checked?'rgba(66,133,244,0.08)':'transparent',transition:'background .12s'}
                  },
                    ce('div',{style:{width:16,height:16,borderRadius:4,border:'1.5px solid '+(checked?'#4285f4':'var(--bd2)'),background:checked?'#4285f4':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}},
                      checked?ce('span',{style:{color:'#fff',fontSize:10,fontWeight:700,lineHeight:1}},'\u2713'):null
                    ),
                    ce('div',{style:{width:10,height:10,borderRadius:'50%',background:c.color,flexShrink:0}}),
                    ce('span',{style:{fontSize:12,color:'var(--t1)',flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},c.summary||'(bez nazwy)'),
                    c.primary?ce('span',{style:{fontSize:9,color:'var(--t3)',background:'var(--bg)',padding:'2px 6px',borderRadius:4,letterSpacing:'0.05em'}},'GŁÓWNY'):null
                  );
                })
              )
        ):null,
        ce('div',{style:{display:'flex',gap:10}},
          ce('button',{
            onClick:function(){setNewEvDraft(null);},
            disabled:newEvDraft.saving,
            style:{flex:1,padding:'10px',borderRadius:10,border:'1px solid var(--bd2)',background:'var(--bg2)',color:'var(--t1)',fontSize:13,fontWeight:600,cursor:'pointer',fontFamily:'inherit'}
          },'Anuluj'),
          ce('button',{
            onClick:addCustomEvent,
            disabled:newEvDraft.saving||!newEvDraft.title.trim()||!newEvDraft.date||(!newEvDraft._editId&&(newEvDraft.selectedCals||[]).length===0),
            style:{flex:2,padding:'10px',borderRadius:10,border:'none',
              background:(newEvDraft.saving||!newEvDraft.title.trim()||!newEvDraft.date||(!newEvDraft._editId&&(newEvDraft.selectedCals||[]).length===0))?'var(--bd2)':'#4285f4',
              color:(newEvDraft.saving||!newEvDraft.title.trim()||!newEvDraft.date||(!newEvDraft._editId&&(newEvDraft.selectedCals||[]).length===0))?'var(--t3)':'#fff',
              fontSize:13,fontWeight:700,cursor:newEvDraft.saving?'wait':'pointer',fontFamily:'inherit'}
          },newEvDraft.saving?'\u23F3 Zapisuj\u0119...':(newEvDraft._editId?'\uD83D\uDCBE Zapisz zmiany':((newEvDraft.selectedCals||[]).length>1?'\uD83D\uDCC5 Dodaj do '+(newEvDraft.selectedCals||[]).length+' kalendarzy':'\uD83D\uDCC5 Dodaj do Google Calendar')))
        )
      )
    ):null

    ,selectedGcalEv?ce('div',{
      style:{position:'fixed',inset:0,background:'rgba(0,0,0,0.45)',zIndex:2100,display:'flex',alignItems:'center',justifyContent:'center'},
      onClick:function(e){if(e.target===e.currentTarget)setSelectedGcalEv(null);}
    },
      ce('div',{style:{background:'var(--bg)',borderRadius:16,padding:24,width:'100%',maxWidth:420,boxShadow:'0 8px 40px rgba(0,0,0,0.2)',margin:'0 16px',position:'relative'}},
        ce('button',{onClick:function(){setSelectedGcalEv(null);},style:{position:'absolute',top:12,right:14,border:'none',background:'none',fontSize:22,cursor:'pointer',color:'var(--t3)',padding:'4px 6px'}},'\u00D7'),
        ce('div',{style:{fontSize:15,fontWeight:700,color:'var(--t1)',marginBottom:14,paddingRight:28}},
          selectedGcalEv.summary||'(bez tytułu)'
        ),
        (function(){
          var raw=selectedGcalEv;
          var startDT=raw.start&&(raw.start.dateTime||raw.start.date);
          var endDT=raw.end&&(raw.end.dateTime||raw.end.date);
          var isAllDay=!!(raw.start&&raw.start.date&&!raw.start.dateTime);
          var fmtDT=function(s){if(!s)return null;var d=new Date(s);return d.toLocaleString('pl-PL',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:isAllDay?undefined:'2-digit',minute:isAllDay?undefined:'2-digit'});};
          var rows=[];
          if(raw._calName) rows.push(['Kalendarz',(raw._calNames&&raw._calNames.length>1)?raw._calNames.join(', '):raw._calName]);
          if(startDT) rows.push([isAllDay?'Dzień':'Początek',fmtDT(startDT)]);
          if(endDT&&!isAllDay) rows.push(['Koniec',fmtDT(endDT)]);
          if(raw.location) rows.push(['Lokalizacja',raw.location]);
          if(raw.description) rows.push(['Opis',raw.description]);
          if(raw.organizer&&raw.organizer.displayName) rows.push(['Organizator',raw.organizer.displayName]);
          return rows.map(function(r,i){return ce('div',{key:i,style:{display:'flex',gap:10,marginBottom:8,alignItems:'flex-start'}},
            ce('div',{style:{fontSize:10,fontWeight:700,color:'var(--t3)',minWidth:80,paddingTop:1,textTransform:'uppercase',letterSpacing:'0.06em'}},r[0]),
            ce('div',{style:{fontSize:13,color:'var(--t1)',lineHeight:1.5,wordBreak:'break-word',whiteSpace:'pre-wrap'}},r[1])
          );});
        })(),
        (selectedGcalEv._crmDealId&&!selectedGcalEv.htmlLink)?ce('div',{
          style:{marginTop:16,padding:'9px',borderRadius:10,background:'#4285f4',color:'#fff',fontSize:12,fontWeight:700,textAlign:'center',cursor:'pointer'},
          onClick:function(){
            var ev=selectedGcalEv;
            var deal=calendarDeals.find(function(x){return String(x.id)===String(ev._crmDealId);});
            if(!deal||!gcalToken){alert('Zaloguj się do Google Calendar.');return;}
            var client=(p.clients||[]).find(function(c){return String(c.id)===String(deal.client_id);})||null;
            var ctx={montazLink:function(dl,cli){return montazLinkOrNull(cli,dl.id);},token:gcalToken,getFresh:function(){return gcalGetToken().then(function(t){setGcalToken(t);return t;});}};
            syncDealDateToGcal(ctx,deal,client,ev._crmDateField,calList).then(function(r){
              setSelectedGcalEv(null);
              fetchEvents(ctx.token);
              if(r&&r.missingInstaller)alert('Dodano do kalendarza głównego, ale nie znaleziono w Google kalendarza montażysty: '+r.missingInstaller+'.');
            }).catch(function(e){alert('Błąd dodawania do Google Calendar: '+((e&&e.message)||'nieznany'));});
          }
        },'\uD83D\uDCC5 Dodaj do Google Calendar'):null,
        (!selectedGcalEv._readOnly&&selectedGcalEv.htmlLink)?ce('a',{href:selectedGcalEv.htmlLink,target:'_blank',rel:'noopener noreferrer',style:{display:'block',marginTop:16,textAlign:'center',padding:'9px',borderRadius:10,border:'1px solid #4285f4',color:'#4285f4',fontSize:12,fontWeight:700,textDecoration:'none'}},'Otwórz w Google Calendar \u2197'):null,
        ce('div',{
          style:{marginTop:10,padding:'9px',borderRadius:10,border:'1px solid #4285f4',color:'#4285f4',fontSize:12,fontWeight:700,textAlign:'center',cursor:'pointer'},
          onClick:function(){openEditEventModal(selectedGcalEv);}
        },'\u270F\uFE0F Edytuj wydarzenie'),
        ce('div',{
          style:{marginTop:10,padding:'9px',borderRadius:10,border:'1px solid #ef4444',color:'#ef4444',fontSize:12,fontWeight:700,textAlign:'center',cursor:'pointer'},
          onClick:function(){deleteSelectedGcalEvent(selectedGcalEv);}
        },'\uD83D\uDDD1 Usuń wydarzenie')
      )
    ):null,
    selectedDeal?ce(ModalDeal,{
      deal:selectedDeal,
      client:(p.clients||[]).find(function(c){return String(c.id)===String(selectedDeal.client_id);})||null,
      gcalToken:gcalToken,setGcalToken:setGcalToken,gsiReady:gsiReady,calList:calList,
      onClose:function(){setSelectedDeal(null);},
      onSave:function(data){
        sbApi.updateDeal(selectedDeal.id,data).then(function(){setSelectedDeal(Object.assign({},selectedDeal,data));})
          .catch(function(e){alert("Błąd zapisu: "+e.message);});
      },
      // Zapis cząstkowy (termin) — aktualizuje dane bez zamykania karty
      onPatch:function(data){
        setSelectedDeal(function(sd){return sd?Object.assign({},sd,data):sd;});
        setCalendarDeals(function(deals){
          return deals.map(function(dl){return String(dl.id)===String(selectedDeal.id)?Object.assign({},dl,data):dl;});
        });
      },
      onDelete:function(){sbApi.deleteDeal(selectedDeal.id).then(function(){setSelectedDeal(null);}).catch(function(e){alert("Błąd usuwania: "+e.message);});},
      onGoToClient:function(){},onGoToSummary:function(){}
    }):null
  );
}

// ── SCREEN CRM ───────────────────────────────────────────────────────────────

// ── Kanban — @hello-pangea/dnd ───────────────────────────────────────────────

// Inicjaly z display_name (lub emaila jako fallback) — spojne z panelem admina
function teamInitials(name,email){
  var n=(name||"").trim();
  if(n){
    var parts=n.split(/\s+/);
    return parts.length>=2?(parts[0][0]+parts[parts.length-1][0]).toUpperCase():n[0].toUpperCase();
  }
  return ((email||"?")[0]||"?").toUpperCase();
}

// Awatary przypisanych osob na kafelku deala + szybki popover do zmiany przypisania,
// bez otwierania calej karty deala. teamUsers = [{id,email,display_name,color}].
function AssignedAvatars(cp){
  var deal=cp.deal; var teamUsers=cp.teamUsers||[]; var onToggle=cp.onToggle;
  var sOpen=useState(false),open=sOpen[0],setOpen=sOpen[1];
  var ref=useRef(null);
  useEffect(function(){
    if(!open)return;
    function onDocClick(e){if(ref.current&&!ref.current.contains(e.target))setOpen(false);}
    document.addEventListener("mousedown",onDocClick);
    return function(){document.removeEventListener("mousedown",onDocClick);};
  },[open]);
  if(!teamUsers.length)return null;
  var assignedIds=deal.assigned_to||[];
  var assignedUsers=assignedIds.map(function(id){return teamUsers.find(function(u){return u.id===id;});}).filter(Boolean);
  return ce("div",{ref:ref,style:{position:"absolute",top:8,right:8,zIndex:1}},
    ce("div",{
      onClick:function(ev){ev.stopPropagation();setOpen(!open);},
      style:{display:"flex",cursor:"pointer"}
    },
      assignedUsers.length?assignedUsers.slice(0,3).map(function(u,i){
        return ce("div",{key:u.id,title:u.display_name||u.email,style:{
          width:18,height:18,borderRadius:"50%",background:u.color||"var(--t3)",
          display:"flex",alignItems:"center",justifyContent:"center",
          fontSize:8,fontWeight:700,color:"#fff",border:"1.5px solid var(--bg)",
          marginLeft:i>0?-6:0,flexShrink:0
        }},teamInitials(u.display_name,u.email));
      }):ce("div",{title:"Przypisz osob\u0119",style:{
        width:18,height:18,borderRadius:"50%",border:"1.5px dashed var(--bd2)",
        display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,color:"var(--t3)"
      }},"+")
    ),
    open?ce("div",{
      onClick:function(ev){ev.stopPropagation();},
      style:{position:"absolute",top:22,right:0,background:"var(--bg)",border:"1px solid var(--bd2)",
              borderRadius:10,padding:6,minWidth:150,boxShadow:"0 6px 20px rgba(0,0,0,0.15)"}
    },
      teamUsers.map(function(u){
        var on=assignedIds.indexOf(u.id)>=0;
        return ce("label",{key:u.id,style:{display:"flex",alignItems:"center",gap:6,padding:"4px 6px",
                                              borderRadius:6,cursor:"pointer",fontSize:12,color:"var(--t2)"}},
          ce("input",{type:"checkbox",checked:on,onChange:function(){onToggle(deal.id,u.id);}}),
          ce("div",{style:{width:14,height:14,borderRadius:"50%",background:u.color||"var(--t3)",flexShrink:0}}),
          ce("span",null,u.display_name||u.email)
        );
      })
    ):null
  );
}

function DealCard(cp){
  var deal=cp.deal; var stage=cp.stage; var index=cp.index;
  var clients=cp.clients; var openDeal=cp.openDeal;
  var fmtDate=cp.fmtDate;
  var cl=clients.find(function(c){return String(c.id)===String(deal.client_id);})||null;
  var name=cl?cl.name:"(nieznany)";
  // Ta sama funkcja co w ModalDeal i w sumach etapów (rabat, koszt wizyty, zaokrąglenia) — jedna kwota wszędzie.
  var total=dealPricing(cl).total;
  // Terminy na karcie zależne od etapu: Pomiar → termin pomiaru; Zamówienie/Realizacja → deadline;
  // Montaż → deadline + termin montażu
  var sid=stage.id;
  var hasVisit=sid==="pomiar"&&deal.visit_date;
  var hasDeadline=(sid==="zamowienie"||sid==="realizacja"||sid==="montaz")&&deal.deadline;
  var hasDelivery=sid==="montaz"&&deal.delivery_date;
  var hasDelivery2=sid==="montaz"&&deal.delivery_date2;
  // Przypomnienie: deal wisi w Realizacji ≥10 dni — sprawdzić status zamówienia w szwalni
  var daysInRealizacja=sid==="realizacja"&&deal.realizacja_since?Math.floor((Date.now()-new Date(deal.realizacja_since).getTime())/86400000):0;
  var showStuckWarning=sid==="realizacja"&&daysInRealizacja>=10;
  // Uszyte i odebrane ze szwalni (na stanie) — liczymy tylko, gdy cokolwiek odhaczono.
  var recvMap=deal.sewing_received&&typeof deal.sewing_received==="object"?deal.sewing_received:null;
  var sewnAll=cl&&recvMap&&Object.keys(recvMap).length?listSewnItems(cl):[];
  var sewnRecv=sewnAll.filter(function(it){return !!recvMap[it.key];}).length;
  return ce(Draggable,{draggableId:String(deal.id),index:index},function(provided,snapshot){
    return ce("div",Object.assign({
      ref:provided.innerRef
    },provided.draggableProps,provided.dragHandleProps,{
      onClick:function(){if(!snapshot.isDragging){openDeal(deal);}},
      style:Object.assign({},provided.draggableProps.style,{
        background:"var(--bg)",
        border:"1px solid var(--bd2)",
        borderRadius:11,
        padding:"10px 11px",
        marginBottom:8,
        // Podczas przeciągania @hello-pangea/dnd ustawia position:"fixed" (i transform
        // liczony właśnie dla fixed), żeby kafelek unosił się nad stroną i śledził kursor.
        // Odznaczanie tego na sztywno na "relative" (jak było wcześniej) łamało to
        // pozycjonowanie — kafelek "teleportował się" w róg zamiast jechać za kursorem,
        // a drop działał tylko na widocznym placeholderze w kolumnie (który jest osobnym
        // elementem, więc pozycjonował się poprawnie). "relative" potrzebne jest tylko
        // w spoczynku, dla znaczka ⚠️ pozycjonowanego position:"absolute" wewnątrz karty.
        position:snapshot.isDragging?provided.draggableProps.style.position:"relative",
        cursor:snapshot.isDragging?"grabbing":"grab",
        boxShadow:snapshot.isDragging?"0 8px 24px rgba(0,0,0,0.18)":"0 1px 4px rgba(0,0,0,0.05)",
        borderLeft:"3px solid "+stage.color,
        opacity:snapshot.isDragging?0.95:1,
        transform:snapshot.isDragging?provided.draggableProps.style.transform+" rotate(1deg)":provided.draggableProps.style.transform,
        userSelect:"none"
      })
    }),
      ce(AssignedAvatars,{deal:deal,teamUsers:cp.teamUsers,onToggle:cp.onToggleAssigned}),
      showStuckWarning?ce("div",{
        title:"W realizacji od "+daysInRealizacja+" dni \u2014 sprawd\u017a status zam\u00f3wienia w szwalni",
        style:{position:"absolute",top:8,left:8,fontSize:14,lineHeight:1,zIndex:1}
      },"\u26A0\uFE0F"):null,
      ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)",marginBottom:4,lineHeight:1.3}},name),
      total>0?ce("div",{style:{fontSize:12,fontWeight:700,color:stage.color,marginBottom:4}},Math.round(total/10)*10+" z\u0142"):null,
      (hasVisit||hasDeadline||hasDelivery||hasDelivery2)?ce("div",{style:{display:"flex",flexDirection:"column",gap:2,marginTop:4}},
        hasVisit?ce("div",{style:{fontSize:10,color:"var(--t3)",display:"flex",alignItems:"center",gap:3}},
          ce("span",null,"\uD83D\uDCCF"),ce("span",null,"Pomiar: "+fmtDate(deal.visit_date))
        ):null,
        hasDeadline?ce("div",{style:{fontSize:10,color:"var(--t2)",fontWeight:600,display:"flex",alignItems:"center",gap:3}},
          ce("span",null,"\u23F3"),ce("span",null,"Deadline: "+fmtDate(deal.deadline))
        ):null,
        hasDelivery?ce("div",{style:{fontSize:10,color:"var(--t3)",display:"flex",alignItems:"center",gap:3}},
          ce("span",null,"\uD83D\uDD27"),ce("span",null,"Monta\u017c: "+fmtDate(deal.delivery_date))
        ):null,
        hasDelivery2?ce("div",{style:{fontSize:10,color:"var(--t3)",display:"flex",alignItems:"center",gap:3}},
          ce("span",null,"\uD83E\uDE9D"),ce("span",null,(deal.install_label2||"Wieszanie")+": "+fmtDate(deal.delivery_date2))
        ):null
      ):null,
      sewnRecv>0?ce("div",{
        title:"Zasłony/rolety, plisy i żaluzje odebrane"+(sewnRecv===sewnAll.length?" — komplet, gotowe do montażu":""),
        style:{display:"inline-block",marginTop:6,padding:"2px 8px",borderRadius:20,fontSize:10,fontWeight:700,
          background:sewnRecv===sewnAll.length?"#10b981":"var(--bg2)",color:sewnRecv===sewnAll.length?"#fff":"var(--t2)",
          border:"1px solid "+(sewnRecv===sewnAll.length?"#10b981":"var(--bd2)")}
      },"📦 Na stanie "+sewnRecv+"/"+sewnAll.length+(sewnRecv===sewnAll.length?" ✓":"")):null,
      sid==="zamowienie"?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:4,marginTop:7}},
        ORDER_STEPS.map(function(st){
          var on=!!deal[st.field];
          return ce("button",{
            key:st.field,type:"button",
            onClick:function(ev){ev.stopPropagation();if(cp.toggleOrder)cp.toggleOrder(deal.id,st.field);},
            title:st.label+(on?" \u2014 zam\u00f3wione (kliknij, aby cofn\u0105\u0107)":" \u2014 kliknij, gdy zam\u00f3wione"),
            style:{
              flex:"1 1 auto",display:"flex",alignItems:"center",justifyContent:"center",gap:3,
              padding:"4px 6px",borderRadius:20,cursor:"pointer",fontFamily:"inherit",
              fontSize:10,fontWeight:700,lineHeight:1.2,whiteSpace:"nowrap",
              border:"1.5px solid "+(on?stage.color:"var(--bd2)"),
              background:on?stage.color:"transparent",
              color:on?"#fff":"var(--t3)"
            }
          },ce("span",null,st.icon),ce("span",null,st.label),on?ce("span",null,"\u2713"):null);
        })
      ):null,
      deal.notes?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:5,lineHeight:1.4,overflow:"hidden",textOverflow:"ellipsis",display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical"}},deal.notes):null
    );
  });
}

function KanbanCol(kp){
  var stage=kp.stage; var deals=kp.deals;
  var clients=kp.clients; var openDeal=kp.openDeal;
  var fmtDate=kp.fmtDate; var clientTotal2=kp.clientTotal2;
  var wide=!!kp.wide;
  var full=!!kp.full; var inGrid=!!kp.grid;
  var stageDeals=(deals||[]).filter(function(d){
    if(d.stage!==stage.id)return false;
    // Zakonczone/Odrzucone: deale starsze niz archiveDays chowamy z widoku,
    // zeby kolumna nie rosla w nieskonczonosc. Dane zostaja w bazie —
    // to filtr tylko na froncie.
    if(stage.archiveDays&&d.closed_at){
      var ageDays=(Date.now()-new Date(d.closed_at).getTime())/86400000;
      if(ageDays>stage.archiveDays)return false;
    }
    return true;
  });
  if(stage.id==="zakonczone"){
    stageDeals=stageDeals.slice().sort(function(a,b){
      if(!a.closed_at&&!b.closed_at)return 0;
      if(!a.closed_at)return 1;
      if(!b.closed_at)return -1;
      return new Date(b.closed_at).getTime()-new Date(a.closed_at).getTime();
    });
  }
  var colWrapStyle=full?{width:"100%"}:inGrid?{minWidth:0}:wide?{flex:"1 1 0",minWidth:280}:{flex:"1 1 0",minWidth:190,maxWidth:280};
  var onToggle=kp.onToggle; var chevron=onToggle?(kp.collapsed?"\u25B8":"\u25BE"):null;
  // Zwinieta kolumna (Zakonczone/Odrzucone): sam naglowek z licznikiem. Nadal jest
  // obszarem upuszczania, zeby mozna bylo przeciagnac deal na "Zakonczone" bez rozwijania.
  if(kp.collapsed){
    return ce("div",{style:colWrapStyle},
      ce(Droppable,{droppableId:stage.id},function(provided,snapshot){
        return ce("div",Object.assign({
          ref:provided.innerRef,onClick:onToggle,title:"Rozwi\u0144",
          style:{
            display:"flex",alignItems:"center",gap:6,cursor:"pointer",
            background:snapshot.isDraggingOver?"rgba(99,102,241,0.10)":"var(--bg2)",
            border:"1px solid var(--bd2)",borderRadius:14,padding:"10px 12px",
            transition:"background .15s"
          }
        },provided.droppableProps),
          ce("div",{style:{width:9,height:9,borderRadius:"50%",background:stage.color,flexShrink:0}}),
          ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t1)",letterSpacing:"0.06em",textTransform:"uppercase",flex:1}},stage.label),
          ce("div",{style:{fontSize:11,color:"var(--t3)",fontWeight:500}},stageDeals.length),
          ce("div",{style:{fontSize:12,color:"var(--t2)",width:12,textAlign:"center"}},chevron),
          provided.placeholder
        );
      })
    );
  }
  return ce("div",{style:colWrapStyle},
    ce("div",{style:{
      background:"var(--bg2)",border:"1px solid var(--bd2)",
      borderRadius:14,padding:"10px 8px",height:"100%",
      display:"flex",flexDirection:"column"
    }},
      ce("div",{onClick:onToggle,title:onToggle?"Zwi\u0144":undefined,style:{display:"flex",alignItems:"center",gap:6,marginBottom:10,paddingBottom:8,borderBottom:"1px solid var(--bd3)",flexShrink:0,cursor:onToggle?"pointer":"default"}},
        ce("div",{style:{width:9,height:9,borderRadius:"50%",background:stage.color,flexShrink:0}}),
        ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t1)",letterSpacing:"0.06em",textTransform:"uppercase",flex:1}},stage.label),
        ce("div",{style:{fontSize:11,color:"var(--t3)",fontWeight:500}},stageDeals.length||""),
        chevron?ce("div",{style:{fontSize:12,color:"var(--t2)",width:12,textAlign:"center"}},chevron):null
      ),
      ce(Droppable,{droppableId:stage.id},function(provided,snapshot){
        return ce("div",Object.assign({
          ref:provided.innerRef,
          style:Object.assign({
            // flex:"1 1 auto" — kolumna w wierszu siatki jest zawsze tak wysoka jak
            // najwyższa sąsiadka (height:"100%" na panelu wyżej); bez tego obszar
            // upuszczania kończył się tuż pod ostatnią kartą, a widocznie pusty kawałek
            // panelu poniżej wyglądał jak część kolumny, ale drop tam się nie liczył
            // ("wisiał w powietrzu"). Teraz cały panel jest jednym obszarem drop.
            flex:"1 1 auto",
            minHeight:60,
            background:snapshot.isDraggingOver?"rgba(99,102,241,0.06)":"transparent",
            borderRadius:8,
            transition:"background .15s",
            padding:"2px 0"
          },full?{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",columnGap:8}:null)
        },provided.droppableProps),
          stageDeals.map(function(deal,i){
            return ce(DealCard,{
              key:deal.id,deal:deal,stage:stage,index:i,
              clients:clients,openDeal:openDeal,
              fmtDate:fmtDate,clientTotal2:clientTotal2,toggleOrder:kp.toggleOrder,
              teamUsers:kp.teamUsers,onToggleAssigned:kp.onToggleAssigned
            });
          }),
          provided.placeholder,
          stageDeals.length===0&&!snapshot.isDraggingOver?
            ce("div",{style:{fontSize:11,color:"var(--t3)",textAlign:"center",padding:"18px 0",opacity:0.5,gridColumn:"1 / -1"}},"Brak"):null
        );
      })
    )
  );
}

function KanbanBoard(kp){
  var deals=kp.deals; var clients=kp.clients; var moveStage=kp.moveStage;
  var openDeal=kp.openDeal; var fmtDate=kp.fmtDate; var clientTotal2=kp.clientTotal2;

  function onDragEnd(result){
    if(!result.destination)return;
    var dealId=result.draggableId;
    var toStage=result.destination.droppableId;
    var fromStage=result.source.droppableId;
    if(toStage===fromStage)return;
    moveStage(dealId,toStage);
  }

  var colProps={deals:deals,clients:clients,openDeal:openDeal,fmtDate:fmtDate,clientTotal2:clientTotal2,toggleOrder:kp.toggleOrder,teamUsers:kp.teamUsers,onToggleAssigned:kp.onToggleAssigned};
  var mainStages=CRM_STAGES.filter(function(s){return s.id!=="posprzedazowa";});
  var stagePosprz=CRM_STAGES.find(function(s){return s.id==="posprzedazowa";});
  // Symetryczny układ górnego rzędu: 6 / 3 / 2 / 1 kolumn wg szerokości samej tablicy
  var boardRef=useRef(null);
  var sBoardW=useState(1200),boardW=sBoardW[0],setBoardW=sBoardW[1];
  useEffect(function(){
    var el=boardRef.current;
    if(!el||typeof ResizeObserver==="undefined")return;
    var ro=new ResizeObserver(function(es){setBoardW(es[0].contentRect.width);});
    ro.observe(el);
    return function(){ro.disconnect();};
  },[]);
  var cols=boardW>=1150?6:boardW>=700?3:boardW>=460?2:1;
  // Zakonczone/Odrzucone: domyslnie zwiniete (sekcja potrafi byc bardzo dluga)
  var sClosedOpen=useState(false),closedOpen=sClosedOpen[0],setClosedOpen=sClosedOpen[1];
  var closedProps=Object.assign({wide:true,collapsed:!closedOpen,onToggle:function(){setClosedOpen(function(v){return !v;});}},colProps);
  return ce(DragDropContext,{onDragEnd:onDragEnd},
    ce(Fragment,null,
      ce("div",{ref:boardRef,style:{display:"grid",gridTemplateColumns:"repeat("+cols+",minmax(0,1fr))",gap:10,paddingBottom:12,marginLeft:-4,paddingLeft:4}},
        mainStages.map(function(stage){
          return ce(KanbanCol,Object.assign({key:stage.id,stage:stage,grid:true},colProps));
        })
      ),
      // Obsługa posprzedażowa — na całą szerokość
      stagePosprz?ce("div",{style:{paddingBottom:4,marginLeft:-4,paddingLeft:4}},
        ce(KanbanCol,Object.assign({stage:stagePosprz,full:true},colProps))
      ):null,
      ce("div",{style:{margin:"16px 0 10px",height:1,background:"var(--bd2)"}}),
      ce("div",{style:{display:"flex",gap:10,paddingBottom:4,marginLeft:-4,paddingLeft:4}},
        ce(KanbanCol,Object.assign({stage:STAGE_ZAKONCZONE},closedProps)),
        ce(KanbanCol,Object.assign({stage:STAGE_ODRZUCONE},closedProps))
      )
    )
  );
}


export function ScreenCRM(p){
  // p: clients, setScreen, setAppMode, setCurClientId, pushModeReturn
  // gcalToken/setGcalToken/gsiReady przekazywane z App
  var gcalToken=p.gcalToken||null, setGcalToken=p.setGcalToken||function(){}, gsiReady=!!p.gsiReady;
  var sDeals=useState(null),deals=sDeals[0],setDeals=sDeals[1];
  var sModal=useState(null),modalDeal=sModal[0],setModalDeal=sModal[1];
  var sLoading=useState(true),loadingDeals=sLoading[0],setLoadingDeals=sLoading[1];
  var sNewClient=useState(""),newClientId=sNewClient[0],setNewClientId=sNewClient[1];
  var sAdding=useState(false),adding=sAdding[0],setAdding=sAdding[1];
  var sCalList=useState([]),calList=sCalList[0],setCalList=sCalList[1];
  var sTeam=useState([]),teamUsers=sTeam[0],setTeamUsers=sTeam[1];

  React.useEffect(function(){
    sbApi.getTenantUsers().then(function(data){setTeamUsers(data||[]);}).catch(function(){setTeamUsers([]);});
  },[]);

  React.useEffect(function(){
    sbApi.getDeals().then(function(data){
      setDeals(data||[]);
      setLoadingDeals(false);
    }).catch(function(){setDeals([]);setLoadingDeals(false);});
  },[]);

  // Hero na stronie głównej (App) trzyma własną kopię deali — przekazujemy mu każdą zmianę z Kanbanu
  React.useEffect(function(){
    if(deals&&p.onDealsSync)p.onDealsSync(deals);
  },[deals]);

  // Pobierz listę kalendarzy gdy mamy token
  React.useEffect(function(){
    if(!gcalToken) return;
    function doFetch(t){
      return fetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer",{
        headers:{Authorization:"Bearer "+t}
      });
    }
    doFetch(gcalToken)
      .then(function(r){
        if(r.status===401){return gcalGetToken().then(function(fresh){setGcalToken(fresh);return doFetch(fresh);});}
        return r;
      })
      .then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();})
      .then(function(data){
        var items=(data.items||[]).map(function(c){
          return {id:c.id,summary:c.summary,color:c.backgroundColor||"#4285f4",primary:!!c.primary};
        });
        items.sort(function(a,b){
          if(a.primary&&!b.primary)return -1;
          if(!a.primary&&b.primary)return 1;
          return (a.summary||"").localeCompare(b.summary||"","pl");
        });
        setCalList(items);
      })
      .catch(function(){});
  },[gcalToken]);

  // Zapewnia kontakt typu „klient” dla klienta z dealem: awansuje jednorazowego,
  // dopasowuje istniejący (telefon / e-mail / nazwa) albo zakłada nowy i podpina do wyceny.
  function ensureClientContact(cl){
    if(cl.contact_id)return sbApi.promoteContactToClient(cl.contact_id);
    function nm(s){return String(s||"").toLowerCase().replace(/\s+/g," ").trim();}
    function ph(s){var d=String(s||"").replace(/\D/g,"");return d.length>=9?d.slice(-9):"";}
    function link(id){
      cl.contact_id=id;
      return sbApi.updateClient(cl.id,{contact_id:id});
    }
    return sbApi.getContacts().then(function(rows){
      var ex=(rows||[]).find(function(c){
        if(isSupplierType(c.role))return false;
        return (nm(cl.name)&&nm(c.name)===nm(cl.name))
          ||(ph(cl.phone)&&ph(c.phone)===ph(cl.phone))
          ||((cl.email||"").trim()&&(c.email||"").trim().toLowerCase()===(cl.email||"").trim().toLowerCase());
      });
      if(ex)return sbApi.promoteContactToClient(ex.id).then(function(){return link(ex.id);});
      var name=(cl.name||"").trim();
      return sbApi.addContact({
        kind: name.indexOf(" ")>0&&!/(sp\.|s\.c\.|sp\.z|z o\.o|s\.a|firma|studio|salon|fhu|p\.h\.u)/i.test(name)?"osoba":"firma",
        role:"klient", name:name, street:(cl.addr||"").trim(), postal:(cl.postal||"").trim(), city:(cl.city||"").trim(),
        email:(cl.email||"").trim(), phone:(cl.phone||"").trim(), default_vat:23, default_payment_days:14, tags:[]
      }).then(function(data){
        var id=data&&data[0]?data[0].id:null;
        return id?link(id):null;
      });
    });
  }

  function addDeal(){
    if(!newClientId){return;}
    setAdding(true);
    sbApi.addDeal(newClientId).then(function(res){
      var d=res&&res[0]?res[0]:null;
      if(d){setDeals(function(prev){return prev.concat([d]);});}
      // Deal = klient w Kontaktach (wycena sama nie tworzy kontaktu)
      var dealCl=(p.clients||[]).find(function(c){return String(c.id)===String(newClientId);});
      if(dealCl)ensureClientContact(dealCl).catch(function(e){console.error("Kontakt dla dealu:",e);});
      setNewClientId("");
      setAdding(false);
    }).catch(function(e){alert("Błąd: "+e.message);setAdding(false);});
  }

  function moveStage(dealId,stage){
    var deal=(deals||[]).find(function(d){return String(d.id)===String(dealId);});
    var stageObj=CRM_STAGES.find(function(s){return s.id===stage;});
    var patch={stage:stage,updated_at:new Date().toISOString()};
    // Zaliczka 50% i OWU → Zamówienie: deadline automatycznie +4 tygodnie (edytowalny w karcie deala)
    if(deal&&deal.stage==="zaliczka"&&stage==="zamowienie")patch.deadline=deadlineFromNow();
    // Znacznik wejścia do Realizacji (przypomnienie na kafelku po 10 dniach) —
    // ustawiany WYŁĄCZNIE tutaj, więc notatki/zmiana przypisanej osoby go nie zerują.
    // Przy zejściu z Realizacji do innego etapu czyścimy, żeby ewentualny powrót liczył od nowa.
    if(stage==="realizacja")patch.realizacja_since=new Date().toISOString();
    else if(deal&&deal.stage==="realizacja")patch.realizacja_since=null;
    // Znacznik wejscia do Zakonczone/Odrzucone — do automatycznego chowania starych
    // deali w Kanbanie (patrz KanbanCol -> archiveDays). Ten sam wzorzec co wyzej:
    // ustawiany tylko tutaj, zeby edycja karty po zamknieciu deala go nie zerowala.
    if(stage==="zakonczone"||stage==="odrzucone")patch.closed_at=new Date().toISOString();
    else if(deal&&(deal.stage==="zakonczone"||deal.stage==="odrzucone"))patch.closed_at=null;
    setDeals(function(prev){return prev.map(function(d){return String(d.id)===String(dealId)?Object.assign({},d,patch):d;});});
    setModalDeal(function(md){return md&&String(md.id)===String(dealId)?Object.assign({},md,patch):md;});
    sbApi.updateDeal(dealId,patch);
    // Zaktualizuj status klienta
    if(deal&&stageObj){
      var newStatus=stageObj.clientStatus||"nowe";
      sbApi.updateClientStatus(deal.client_id,newStatus);
      p.onClientStatusChange&&p.onClientStatusChange(deal.client_id,newStatus);
    }
  }

  // Odklikanie kroku zamówienia (osprzęt / tkanina / szycie) — z karty na tablicy i z otwartego deala.
  // Gdy zaznaczone są wszystkie trzy, a deal jest w Zamówieniu — automatycznie do Realizacji.
  function toggleOrder(dealId,field){
    var deal=(deals||[]).find(function(d){return String(d.id)===String(dealId);});
    if(!deal)return;
    var prevVal=!!deal[field];
    var patch={updated_at:new Date().toISOString()};
    patch[field]=!prevVal;
    function applyPatch(pt){
      setDeals(function(prev){return prev.map(function(d){return String(d.id)===String(dealId)?Object.assign({},d,pt):d;});});
      setModalDeal(function(md){return md&&String(md.id)===String(dealId)?Object.assign({},md,pt):md;});
    }
    applyPatch(patch);
    sbApi.updateDeal(dealId,patch).then(function(){
      var next=Object.assign({},deal,patch);
      var allDone=ORDER_STEPS.every(function(s){return !!next[s.field];});
      if(deal.stage==="zamowienie"&&allDone)moveStage(dealId,"realizacja");
    }).catch(function(e){
      var back={};back[field]=prevVal;
      applyPatch(back);
      alert("Błąd zapisu: "+(e&&e.message?e.message:e));
    });
  }

  // Przypisanie/odpisanie osoby od dealu (awatary na kafelku + popover) — zapis natychmiastowy,
  // z optymistycznym update i cofnięciem przy błędzie (ten sam wzorzec co toggleOrder).
  function toggleAssigned(dealId,userId){
    var deal=(deals||[]).find(function(d){return String(d.id)===String(dealId);});
    if(!deal)return;
    var prevList=deal.assigned_to||[];
    var nextList=prevList.indexOf(userId)>=0
      ?prevList.filter(function(id){return id!==userId;})
      :prevList.concat([userId]);
    var patch={assigned_to:nextList,updated_at:new Date().toISOString()};
    function applyPatch(pt){
      setDeals(function(prev){return prev.map(function(d){return String(d.id)===String(dealId)?Object.assign({},d,pt):d;});});
      setModalDeal(function(md){return md&&String(md.id)===String(dealId)?Object.assign({},md,pt):md;});
    }
    applyPatch(patch);
    sbApi.updateDeal(dealId,{assigned_to:nextList,updated_at:patch.updated_at}).catch(function(e){
      applyPatch({assigned_to:prevList});
      alert("Błąd zapisu przypisania: "+(e&&e.message?e.message:e));
    });
  }

  function openDeal(deal){setModalDeal(deal);}

  function onDealSave(dealId,data){
    setDeals(function(prev){return prev.map(function(d){return d.id===dealId?Object.assign({},d,data):d;});});
    setModalDeal(null);
  }

  // Zapis cząstkowy z karty deala (np. termin spotkania/montażu) — odświeża
  // kafelek w Kanbanie i dane w otwartej karcie, ale jej nie zamyka.
  function onDealPatch(dealId,data){
    setDeals(function(prev){return prev.map(function(d){return d.id===dealId?Object.assign({},d,data):d;});});
    setModalDeal(function(md){return md&&md.id===dealId?Object.assign({},md,data):md;});
  }

  function onDealDelete(dealId){
    sbApi.deleteDeal(dealId).then(function(){
      setDeals(function(prev){return prev.filter(function(d){return d.id!==dealId;});});
      setModalDeal(null);
    }).catch(function(e){alert("Błąd: "+e.message);});
  }

  function goToClient(clientId,dealId){
    p.pushModeReturn&&p.pushModeReturn(dealId);
    p.setCurClientId(clientId);
    p.setScreen("rooms");
    p.setAppMode("wyceniarka");
  }

  // Skrot z karty deala prosto do ekranu "Podsumowanie" danego klienta
  // (bez przechodzenia przez karte klienta / liste pomieszczen).
  function goToClientSummary(clientId,dealId){
    p.pushModeReturn&&p.pushModeReturn(dealId);
    p.setCurClientId(clientId);
    p.setScreen("sum");
    p.setAppMode("wyceniarka");
  }

  // Otwiera kartę deala wskazaną z zewnątrz (np. przycisk "Karta deala" w wyceniarce).
  React.useEffect(function(){
    if(!p.openDealId||!deals)return;
    var d=deals.find(function(x){return String(x.id)===String(p.openDealId);});
    if(d)setModalDeal(d);
    p.onOpenDealConsumed&&p.onOpenDealConsumed();
  },[p.openDealId,deals]);

  if(loadingDeals){
    return ce("div",{style:{textAlign:"center",padding:"3rem",color:"var(--t3)",fontSize:13}},"Ładowanie CRM...");
  }

  // Klienci bez dealu (do dodania)
  var dealClientIds=(deals||[]).map(function(d){return String(d.client_id);});
  var clientsForSelect=p.clients.filter(function(cl){return !dealClientIds.includes(String(cl.id));});

  return ce("div",null,
    // Panel dodawania dealu
    ce("div",{style:{display:"flex",gap:8,marginBottom:"1.2rem",alignItems:"center"}},
      ce("select",{
        value:newClientId,
        onChange:function(e){setNewClientId(e.target.value);},
        style:{flex:1,padding:"9px 11px",borderRadius:10,border:"1px solid var(--bd2)",background:"var(--bg)",fontSize:13,color:newClientId?"var(--t1)":"var(--t3)",fontFamily:"inherit"}
      },
        ce("option",{value:""},"Wybierz klienta…"),
        clientsForSelect.map(function(cl){
          return ce("option",{key:cl.id,value:cl.id},cl.name);
        })
      ),
      ce("button",{
        onClick:addDeal,
        disabled:!newClientId||adding,
        style:{padding:"9px 16px",borderRadius:10,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:13,fontWeight:700,cursor:!newClientId||adding?"not-allowed":"pointer",opacity:!newClientId?0.4:1,whiteSpace:"nowrap"}
      },adding?"\u23F3":"+ Deal")
    ),
    // Kanban
    ce(KanbanBoard,{
      deals:deals,clients:p.clients,moveStage:moveStage,toggleOrder:toggleOrder,
      openDeal:openDeal,fmtDate:fmtDate,clientTotal2:clientTotal2,
      teamUsers:teamUsers,onToggleAssigned:toggleAssigned
    }),
    // Modall
    modalDeal?ce(ModalDeal,{
      deal:modalDeal,
      client:p.clients.find(function(c){return String(c.id)===String(modalDeal.client_id);})||null,
      gcalToken:gcalToken,
      setGcalToken:setGcalToken,
      gsiReady:gsiReady,
      calList:calList,
      onSave:function(data){onDealSave(modalDeal.id,data);},
      onPatch:function(data){onDealPatch(modalDeal.id,data);},
      onToggleOrder:function(field){toggleOrder(modalDeal.id,field);},
      teamUsers:teamUsers,
      onToggleAssigned:function(userId){toggleAssigned(modalDeal.id,userId);},
      onDelete:function(){onDealDelete(modalDeal.id);},
      onClose:function(){setModalDeal(null);},
      onGoToClient:function(){goToClient(modalDeal.client_id,modalDeal.id);},
      onGoToSummary:function(){goToClientSummary(modalDeal.client_id,modalDeal.id);},
      onOpenMail:p.onOpenMail,
      onIssueInvoice:p.onIssueInvoice
    }):null
  );
}

// ── APP ────────────────────────────────────────────────────────────────────

import React from 'react';
import { sbApi } from './supabase.js';
const ce = React.createElement;

import {
  BANNER_PDF_G, FABRICS, LOGO_PDF_G, PROD_TYPES, karniszBrandLabel,
  SELLER, hardwareRoomLabel, buildFabricRows, buildSewingRows, sewFabKind, calc,
  getPDFOfferNumber, getPanelsForProd, makeTableHTML, mg,
  openPDFWindow, pdfStyles, resolvePDFAssets, roundTo10, rowsTotal
} from '../constants/data.js';

// Lista dostawców tkanin dla klienta — do wygenerowania osobnego PDF na każdego.
// Zwraca [{sup, count, metry}] posortowane alfabetycznie.
export function getFabricOrderSuppliers(client){
  var agg={};
  (buildFabricRows(client)||[]).forEach(function(r){
    if(!r.metry||r.metry<=0)return;
    var key=r.prod||"Inny";
    if(key==="-")key="Bez producenta";
    if(!agg[key])agg[key]={sup:key,count:0,metry:0};
    agg[key].count++;
    agg[key].metry+=(r.metry||0);
  });
  return Object.keys(agg).sort().map(function(k){return agg[k];});
}

// Buduje HTML zamówienia tkaniny dla JEDNEGO dostawcy z już gotowych
// (ewentualnie ręcznie doedytowanych na ekranie podglądu) wierszy szczegółowych.
// Agregacja po tkaninie/kolorze (tabela "Zamówienie") liczona jest na bieżąco
// z tych wierszy, więc odzwierciedla wszystkie ręczne poprawki.
export function buildFabricOrderHtmlFromRows(client,supplierLabel,rows,opts){
  if(!rows||!rows.length)return null;
  opts=opts||{};
  var sewingHouse=opts.sewingHouse||"";
  var notes=opts.notes||"";
  var now=new Date();var dateStr=now.toLocaleDateString("pl-PL");

  var extraStyles=`
    .supplier-header{background:#f2f2ef;border:0.5px solid #c8c8c4;border-radius:4px;padding:8px 12px;margin-bottom:5mm;}
    .supplier-name{font-size:14px;font-weight:700;color:#1a1a18;margin-bottom:3px;letter-spacing:0.03em;}
    .supplier-meta{font-size:9px;color:#6b6b66;margin-top:2px;}
    .party-table{width:100%;border-collapse:collapse;margin-bottom:5mm;table-layout:fixed;}
    .party-table th{background:#f2f2ef;font-size:9px;letter-spacing:0.07em;text-transform:uppercase;color:#6b6b66;text-align:left;padding:5px 8px;border:0.5px solid #c8c8c4;}
    .party-table td{font-size:10px;line-height:1.5;color:#1a1a18;vertical-align:top;padding:6px 8px;border:0.5px solid #c8c8c4;}
    .ship-block{background:#f7f7f5;border:0.5px solid #c8c8c4;border-radius:4px;padding:8px 12px;margin-top:5mm;}
    .ship-block h4{font-size:9px;letter-spacing:0.07em;text-transform:uppercase;color:#6b6b66;margin:0 0 4px;}
    .ship-block .ship-val{font-size:11px;color:#1a1a18;font-weight:600;white-space:pre-line;}
    .notes-block{margin-top:4mm;font-size:10px;color:#3a3a38;}
    .notes-block .lbl{font-weight:700;text-transform:uppercase;letter-spacing:0.05em;font-size:9px;color:#6b6b66;margin-bottom:3px;}
    .notes-block .val{white-space:pre-line;line-height:1.5;}
  `;

  // Agregacja po rodzaju tkaniny (tkanina + kolor) — metraż zamawiamy
  // osobno dla każdej tkaniny, nie jako jedną sumę wszystkich razem.
  var byFabric={};var fabKeys=[];
  rows.forEach(function(r){
    var fk=(r.fabName||"-")+"||"+(r.kolor||"-");
    if(!byFabric[fk]){
      byFabric[fk]={fabName:r.fabName||"-",kolor:r.kolor||"-",width:r.width||null,metry:0,rows:[]};
      fabKeys.push(fk);
    }
    var g=byFabric[fk];
    g.metry+=(+r.metry||0);
    if(!g.width&&r.width)g.width=r.width;
    g.rows.push(r);
  });
  fabKeys.sort(function(a,b){
    return byFabric[a].fabName.localeCompare(byFabric[b].fabName,"pl")
      ||byFabric[a].kolor.localeCompare(byFabric[b].kolor,"pl");
  });

  // Tabela 1 — właściwe zamówienie: jedna pozycja = jedna tkanina
  var fabNotes=opts.fabNotes||{};
  var hasFabNotes=fabKeys.some(function(fk){return fabNotes[fk];});
  function escNote(t){return String(t).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\n/g,"<br>");}
  var orderRows=fabKeys.map(function(fk){
    var g=byFabric[fk];
    return [
      "<strong>"+g.fabName+"</strong>",
      g.kolor||"-",
      g.width?(g.width+" cm"):"-",
      "<strong>"+g.metry.toFixed(2).replace(".",",")+" mb</strong>",
      g.rows.length+" szt."
    ].concat(hasFabNotes?[fabNotes[fk]?escNote(fabNotes[fk]):"-"]:[]);
  });
  var orderTableHTML=makeTableHTML(
    ["Tkanina","Kolor","Szer. tkaniny","Do zamówienia (mb)","Pozycji"].concat(hasFabNotes?["Uwagi"]:[]),
    orderRows,
    "Podsumowanie ilości tkanin"
  );

  // Tabela 2 — rozbicie pomocnicze: co i gdzie idzie
  // Szwalnia per pozycja (r.house) — gdy pozycje idą do różnych szwalni, dodajemy
  // kolumnę "Szwalnia" i podsumowanie metrażu per szwalnia.
  var houseOf=function(r){return r.house||sewingHouse||"";};
  var houseNames=[];
  rows.forEach(function(r){var h=houseOf(r);if(h&&houseNames.indexOf(h)<0)houseNames.push(h);});
  var multiHouse=houseNames.length>1||(houseNames.length===1&&rows.some(function(r){return !houseOf(r);}));
  var shortHouse=function(h){return h?escNote(String(h).split(" — ")[0]):"<em>nie wybrano</em>";};
  var detailRows=[];
  fabKeys.forEach(function(fk){
    var g=byFabric[fk];
    g.rows.forEach(function(r){
      detailRows.push([
        g.fabName,
        g.kolor||"-",
        (+r.metry||0).toFixed(2).replace(".",",")+" mb",
        hardwareRoomLabel(r)
      ].concat(multiHouse?["<strong>"+shortHouse(houseOf(r))+"</strong>"]:[]));
    });
  });
  var tableHTML=orderTableHTML+makeTableHTML(
    ["Tkanina","Kolor","Ilość (mb)","Przeznaczenie"].concat(multiHouse?["Szwalnia"]:[]),
    detailRows,
    "Rozbicie tkanin na poszczególne kawałki w pomieszczeniach"
  );

  if(!multiHouse&&houseNames.length===1)sewingHouse=houseNames[0];
  var shipHTML=multiHouse
    ? (function(){
        var groups={},order=[];
        rows.forEach(function(r){
          var h=houseOf(r);
          if(!groups[h]){groups[h]={h:h,items:{},keys:[]};order.push(h);}
          var k=(r.fabName||"-")+" — "+(r.kolor||"-");
          if(!groups[h].items[k]){groups[h].items[k]=0;groups[h].keys.push(k);}
          groups[h].items[k]+=(+r.metry||0);
        });
        return '<div class="ship-block"><h4>Wysyłka tkaniny — podział na szwalnie</h4>'+order.map(function(h){
          var g=groups[h];
          return '<div class="ship-val" style="margin-top:4px">'+(h?escNote(h):"(szwalnia nie wybrana)")+'</div>'
            +'<div style="font-size:10px;color:#3a3a38;margin-bottom:3px">'+g.keys.map(function(k){return escNote(k)+": <strong>"+g.items[k].toFixed(2).replace(".",",")+" mb</strong>";}).join("<br>")+'</div>';
        }).join("")+'</div>';
      })()
    : "";
  var notesHTML=notes
    ? `<div class="notes-block"><div class="lbl">Uwagi do zlecenia</div><div class="val">${notes}</div></div>`
    : "";

  // Mini tabelka: zamawiający | dostawca | adres wysyłki
  var splitHouse=function(h){var p=String(h||"").split(" — ");return {name:p[0]||"",addr:p.slice(1).join(" — ")};};
  var buyerHTML="<strong>"+escNote(SELLER.name)+"</strong><br>"+escNote(SELLER.addr)+"<br>"+escNote(SELLER.city)
    +(SELLER.nip?"<br>NIP: "+escNote(SELLER.nip):"")+"<br>Tel.: "+escNote(SELLER.tel)+"<br>"+escNote(SELLER.email);
  var supplierHTML="<strong>"+escNote(supplierLabel)+"</strong>";
  var shipTo=(multiHouse?houseNames:(sewingHouse?[sewingHouse]:[])).map(function(h){
    var sp=splitHouse(h);
    return "<strong>"+escNote(sp.name)+"</strong>"+(sp.addr?"<br>"+escNote(sp.addr):"");
  }).join("<br><br>");
  var partyHTML='<table class="party-table"><thead><tr><th>Zamawiający</th><th>Dostawca</th><th>Adres wysyłki</th></tr></thead>'
    +'<tbody><tr><td>'+buyerHTML+'</td><td>'+supplierHTML+'</td><td>'+(shipTo||"-")+'</td></tr></tbody></table>';

  var bodySection=`
    ${partyHTML}
    ${tableHTML}
    ${shipHTML}
    ${notesHTML}`;

  return '<!DOCTYPE html><html lang="pl"><head><meta charset="UTF-8"><title>Zamówienie tkaniny — '+supplierLabel+' — '+client.name+'</title>'+pdfStyles().replace('</style>',extraStyles+'</style>')+'</head><body>'
    +'<div class="header"><div><div class="logo-text">PORTER<br>DESIGN</div><div class="logo-sub">Dekoracje okienne</div></div>'
    +'<div style="text-align:right"><div style="font-size:18px;font-weight:700">Zamówienie tkaniny</div>'
    +'<div style="font-size:9px;color:#6b6b66;margin-top:4px">'+(opts.bulkLabel?'Zamówienie zbiorcze':'Klient')+': <strong>'+client.name+'</strong> &nbsp;|&nbsp; Data: '+dateStr+'</div></div></div>'
    +bodySection
    +'<div class="footer" style="margin-top:8mm"><span>'+SELLER.name+' | '+SELLER.city+'</span><span>Generowano: '+dateStr+'</span></div>'
    +'</body></html>';
}

export function generateFabricOrderPDFFromRows(client,supplierLabel,rows,opts){
  var html=buildFabricOrderHtmlFromRows(client,supplierLabel,rows,opts);
  if(!html){alert("Brak tkanin do zamówienia.");return;}
  openPDFWindow(html,'zamowienie-tkaniny-'+supplierLabel.replace(/\s+/g,'-').toLowerCase());
}

export function generateFabricOrderPDF(client,opts){
  opts=opts||{};
  var rows=buildFabricRows(client);
  if(!rows.length){alert("Brak tkanin do zamówienia.");return;}

  // Group rows by supplier (skip manual fabrics with no meters)
  var bySupplier={};
  rows.forEach(function(r){
    if(!r.metry||r.metry<=0)return; // skip zero-meter rows
    var key=r.prod||"Inny";
    if(key==="-")key="Bez producenta"; // group manual/custom fabrics under generic key
    if(!bySupplier[key])bySupplier[key]=[];
    bySupplier[key].push(r);
  });
  var suppliers=Object.keys(bySupplier).sort();
  // opts.supplier → generujemy tylko jednego dostawcę (jedno okno = brak blokady popup)
  if(opts.supplier)suppliers=suppliers.filter(function(s){return s===opts.supplier;});
  if(!suppliers.length){alert("Brak tkanin do zamówienia (brak metrażu lub producenta).");return;}

  suppliers.forEach(function(sup){
    generateFabricOrderPDFFromRows(client,sup,bySupplier[sup],opts);
  });
}

// ── WYCENA UPROSZCZONA PDF ─────────────────────────────────────────────────
export function buildSimplifiedPDFHtml(client,comm,montaz,variantLabel,roomVariantLabel,validUntil){
  comm=comm||0;montaz=montaz||0;
  if(!(client.rooms||[]).length)return null;
  var now=new Date();
  var dateStr=now.toLocaleDateString("pl-PL");
  var validDate=((validUntil instanceof Date)&&!isNaN(validUntil))?validUntil:new Date(now.getTime()+30*24*60*60*1000);
  var validStr=validDate.toLocaleDateString("pl-PL");
  var offerNo=getPDFOfferNumber(client);

  function calcProd(p){
    var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;
    var base=p.mp!=null?p.mp:(calc(pfc).total||0);
    // Zaokraglenie do groszy — bez niego base*(1+comm) daje ogony typu
    // 3432.0000000000005, ktore wychodza na wierzch w polach kwot.
    return comm>0?Math.round(base*(1+comm)*100)/100:base;
  }
  function pluralProd(type,count){
    if(type==="zaslona")return "Zas\u0142ony";
    if(type==="firana")return "Firany";
    if(type==="roleta")return count===1?"Roleta":"Rolety";
    if(type==="zaluzja")return count===1?"\u017baluzje":count<5?"\u017baluzje":"\u017baluzji";
    if(type==="plisa")return count===1?"Plisa":"Plisy";
    if(type==="karnisz")return count===1?"Karnisz":"Karnisze";
    if(type==="shuttle")return count===1?"Karnisz Shuttle":"Karnisze Shuttle";
    if(type==="szyna")return count===1?"Szyna":"Szyny";
    var lbl=(PROD_TYPES.find(function(t){return t.id===type;})||{label:type}).label;
    return lbl;
  }
  function sewingInfo(p){
    var c=p.c||{};
    var sz;
    if(c.sz==="wave"||c.model==="wave"){
      sz="Wave"+(c.waveMask==="tak"?" z maskownic\u0105":"");
    }else if(c.model==="falda"){
      var foldMap={pojedyncza:"Flex Pojedynczy",podwojna:"Flex Podw\xf3jny",potrojna:"Flex Potr\xf3jny",plaska:"Fa\u0142da P\u0142aska",studio:"Fa\u0142da Studio"};
      sz=c.foldType?foldMap[c.foldType]||("Fa\u0142da "+c.foldType):"Fa\u0142da";
    }else if(c.model==="tasma"){
      sz=c.typMarszczenia||"Smok";
    }else{
      sz="Flex";
    }
    var mars=c.mars?(Math.round(+(c.mars)*100))+"%":"150%";
    return sz+" "+mars;
  }
  function buildWinRows(windows){
    var typeData={};var typeOrder=[];var total=0;
    (windows||[]).forEach(function(w){
      (w.products||[]).forEach(function(p){
        var t=calcProd(p);if(!t)return;
        // Build a specific subtype label and grouping key for rail/rod types
        var subtypeLabel=null;
        if(p.type==="szyna"){
          var ksMode=(p.c||{}).ks||"flex";
          if((p.c||{}).ksBrand==="marcin"){
            subtypeLabel="Szyna KS Marcin Dekor";
          }else if((p.c||{}).ksBrand==="msigma"){
            subtypeLabel="Szyna mSigma "+(ksMode==="wave"?"Wave":"Flex");
          }else{
            var ksLbl=ksMode==="manual"?"Szyna KS Manualna":ksMode==="flex"?"Szyna KS Flex":ksMode==="wave"?"Szyna KS Wave":("Szyna KS "+ksMode);
            subtypeLabel=ksLbl;
          }
        }else if(p.type==="karnisz"){
          subtypeLabel=karniszBrandLabel(p.c);
        }else if(p.type==="shuttle"){
          subtypeLabel="Karnisz Shuttle";
        }else if(p.type==="prestige_round"){
          subtypeLabel="Karnisz Prestige ROUND";
        }else if(p.type==="prestige_square"){
          subtypeLabel="Karnisz Prestige SQUARE";
        }else if(p.type==="karnisz_dek"){
          subtypeLabel="Karnisz dekoracyjny";
        }else if(p.type==="zaluzja"){
          var jt2=(p.c||{}).jt||"al25";
          var JL2={al25:"\u017baluzja Alu 25mm",al35:"\u017baluzja Alu 35mm",al50:"\u017baluzja Alu 50mm",ba35:"\u017baluzja Bamboo 35mm",ba50:"\u017baluzja Bamboo 50mm",bs50:"\u017baluzja Basswood 50mm"};
          subtypeLabel=JL2[jt2]||("\u017baluzja "+jt2);
        }else if(p.type==="roleta"){
          var rM=(p.c||{}).rModel||"relax";var RML={relax:"Relax",print:"Print",back:"Back",front:"Front",cascade:"Cascade",duo:"Duo"};
          subtypeLabel="Roleta Rzymska - model "+(RML[rM]||rM);
        }else if(p.type==="shadow"){
          subtypeLabel=(p.c||{}).sModel==="uni"?"Roleta Shadow UNI":"Roleta Rzymska - model Shadow";
        }
        var key=p.type==="inny"?(p.innyNazwa||"Dodatki dekoracyjne"):(p.type==="zaluzja"?(subtypeLabel+"__"+p.id):(subtypeLabel||p.type));
        if(!typeData[key]){typeData[key]={count:0,total:0,type:p.type,innyNazwa:p.innyNazwa,subtypeLabel:subtypeLabel,sewings:[]};typeOrder.push(key);}
        typeData[key].count+=(p.par&&p.par.qty?p.par.qty:1);typeData[key].total+=t;
        if(p.type==="zaslona"||p.type==="firana"){var si=sewingInfo(p);if(typeData[key].sewings.indexOf(si)<0)typeData[key].sewings.push(si);}
        total+=t;
      });
    });
    var rows="";var items=[];
    typeOrder.forEach(function(key){
      var d=typeData[key];
      var lbl=d.type==="inny"?(d.innyNazwa||"Dodatki dekoracyjne"):(d.subtypeLabel||pluralProd(d.type,d.count));
      var extra=d.sewings.length>0?" <span style=\"font-size:9px;color:#888;font-weight:400;\">("+d.sewings.join(", ")+")</span>":"";
      var isKpl=(d.type==="zaslona"||d.type==="firana");
      var hasQty=(d.type==="szyna"||d.type==="karnisz"||d.type==="prestige_round"||d.type==="prestige_square"||d.type==="karnisz_dek"||d.type==="roleta"||d.type==="shadow"||d.type==="shuttle"||d.type==="plisa"||d.type==="inny");
      var qtyTag=hasQty&&(d.count>1||d.type==="plisa")?" <span style=\"font-size:9px;color:#888;\">("+d.count+" szt.)</span>":"";
      var labelHTML=lbl+(isKpl?" <span style=\"font-size:9px;color:#888;\">(kpl.)</span>":"")+qtyTag+extra;
      items.push({label:labelHTML,total:d.total});
      rows+="<tr><td style=\"padding:7px 10px;font-size:11px;color:#333;\">"+labelHTML+"</td><td style=\"padding:7px 10px;text-align:right;font-size:11px;font-weight:600;color:#333;\">"+roundTo10(d.total)+" z\u0142</td></tr>";
    });
    return {rows:rows,total:total,items:items};
  }

  // variantLabel=undefined/null → plain PDF; variantLabel=string → filtruj wariant
  var roomSections2="";var grandTotal2=0;
  (client.rooms||[]).forEach(function(room){
    if(!(room.windows||[]).length)return;
    // Filtruj warianty pomieszczeń
    if(room.variantGroup){
      if(roomVariantLabel){if(room.variantLabel!==roomVariantLabel)return;}
      else{return;}
    }
    var wins=room.windows||[];
    var selectedWins=wins.filter(function(w){
      if(!w.variantGroup)return true;
      return variantLabel?w.variantLabel===variantLabel:!w.variantGroup;
    });
    if(!selectedWins.length)return;
    var roomSection2="";var roomTotal2=0;
    selectedWins.forEach(function(w){
      var wr=buildWinRows([w]);if(!wr.total)return;
      var isVariantWin=!!w.variantGroup;
      var headerColor=isVariantWin?"#1a1a18":"#1a1a18";
      var totalRowBg=isVariantWin?"#eeece9":"#f5ede0";
      var winLabel=isVariantWin?(w.variantBaseName||w.name):w.name;
      var winBody;
      if(wr.items.length===1){
        // Pojedynczy produkt — jeden wiersz (nazwa okna + produkt), bez powtórzonej sumy
        winBody="<tr style=\"background:"+totalRowBg+"\"><td style=\"padding:8px 10px;background:"+totalRowBg+";font-size:11px;font-weight:700;color:"+headerColor+";\">"+winLabel+"<br><span style=\"font-size:9px;font-weight:400;color:#888;\">"+wr.items[0].label+"</span></td><td style=\"padding:8px 10px;background:"+totalRowBg+";text-align:right;font-size:12px;font-weight:700;color:"+headerColor+";\">"+roundTo10(wr.total)+" z\u0142</td></tr>";
      }else{
        // Kilka produktów — pozycje + podsumowanie okna
        var totalRow2="<tr style=\"background:"+totalRowBg+"\"><td style=\"padding:8px 10px;background:"+totalRowBg+";font-size:11px;font-weight:700;color:"+headerColor+";\">"+winLabel+"</td><td style=\"padding:8px 10px;background:"+totalRowBg+";text-align:right;font-size:12px;font-weight:700;color:"+headerColor+";\">" +roundTo10(wr.total)+" z\u0142</td></tr>";
        winBody=wr.rows+totalRow2;
      }
      roomSection2+="<table style=\"width:100%;table-layout:fixed;border-collapse:collapse;border:1px solid #ede3d9;margin-bottom:3mm;\"><colgroup><col><col style=\"width:30mm;\"></colgroup><tbody>"+winBody+"</tbody></table>";
      roomTotal2+=wr.total;
    });
    if(!roomTotal2)return;
    grandTotal2+=roomTotal2;
    roomSections2+="<div style=\"margin-bottom:8mm;\"><div style=\"font-size:13px;font-weight:700;color:#1a1a18;letter-spacing:0.04em;text-transform:uppercase;padding:8px 10px;background:#f4f4f2;border-left:3px solid #1a1a18;margin-bottom:3mm;\">"+room.name+"</div>"+roomSection2+"</div>";
  });
  if(!grandTotal2)return null;

  var variantSuffix=(roomVariantLabel?" \u2014 Wariant pom. "+roomVariantLabel:"")+(variantLabel?" \u2014 Wariant okna "+variantLabel:"");
  var h="<!DOCTYPE html><html lang=\"pl\"><head><meta charset=\"UTF-8\"><title>"+client.name+" - Oferta Aranżacji Okiennych"+variantSuffix+"</title>"+pdfStyles()+"</head><body>"
    +"<div style=\"text-align:center;margin-bottom:8mm;line-height:0;\"><img src=\""+BANNER_PDF_G+"\" style=\"width:520px;max-width:100%;height:auto;display:inline-block;\" alt=\"\"/></div>"
    +"<div class=\"header\" style=\"padding-top:2mm;\">"
    +"<div><img src=\""+LOGO_PDF_G+"\" style=\"height:54px;width:auto;\" alt=\""+SELLER.shortName+"\"/></div>"
    +"<div style=\"text-align:right\"><div style=\"font-size:18px;font-weight:700\">Oferta nr "+offerNo+variantSuffix+"</div>"
    +"<div style=\"font-size:10px;color:#1a1a18;font-weight:600;margin-top:2px;\">"+client.name+"</div>"
    +"<div style=\"font-size:9px;color:#6b6b66;margin-top:4px\">Data: "+dateStr+" &nbsp;|&nbsp; Wa\u017cne do: "+validStr+"</div></div></div>"
    +roomSections2
    +(montaz>0?"<div style=\"margin-top:6mm;padding:10px 14px;background:#f5ede0;border-radius:8px;display:flex;justify-content:space-between;align-items:center;margin-bottom:3mm;\"><span style=\"font-size:12px;color:#1a1a18;\">Monta\u017c dekoracji okiennych ("+Math.round(montaz*100)+"%):</span><span style=\"font-size:14px;font-weight:700;color:#1a1a18;\">"+roundTo10(grandTotal2*montaz)+" z\u0142</span></div>":"")
    +(montaz>0?"<div style=\"margin-bottom:3mm;padding:10px 14px;background:#e8e8e4;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\"><span style=\"font-size:12px;color:#555;\">\u0141\u0105cznie bez monta\u017cu</span><span style=\"font-size:14px;font-weight:700;color:#555;\">"+roundTo10(grandTotal2)+" z\u0142</span></div>":"")
    +"<div style=\"margin-top:"+(montaz>0?"0":"6mm")+";padding:12px 16px;background:#1a1a18;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\">"
    +"<span style=\"font-size:13px;color:#fff;letter-spacing:0.04em;\">"+(montaz>0?"\u0141\u0105cznie z monta\u017cem":"\u0141\u0105cznie ca\u0142a realizacja")+"</span>"
    +"<span style=\"font-size:20px;font-weight:700;color:#fff;\">"+(montaz>0?roundTo10(grandTotal2*(1+montaz)):roundTo10(grandTotal2))+" z\u0142</span></div>"
    +"<div class=\"footer\"><span>"+SELLER.name+" | "+SELLER.city+"</span><span>"+offerNo+"</span></div>"
    +"</body></html>";
  return h;
}

export function generateSimplifiedPDF(client,comm,montaz){
  comm=comm||0;montaz=montaz||0;
  if(!(client.rooms||[]).length){alert("Brak pomieszczeń.");return;}
  // Zbierz etykiety wariantów okien
  var allWinLabels={};
  (client.rooms||[]).forEach(function(room){
    (room.windows||[]).forEach(function(w){
      if(w.variantGroup&&w.variantLabel){allWinLabels[w.variantLabel]=true;}
    });
  });
  var winLabels=Object.keys(allWinLabels).sort();
  // Zbierz etykiety wariantów pomieszczeń
  var allRoomLabels={};
  (client.rooms||[]).forEach(function(room){
    if(room.variantGroup&&room.variantLabel){allRoomLabels[room.variantLabel]=true;}
  });
  var roomLabels=Object.keys(allRoomLabels).sort();
  var hasWinVariants=winLabels.length>0;
  var hasRoomVariants=roomLabels.length>0;
  if(!hasWinVariants&&!hasRoomVariants){
    var h=buildSimplifiedPDFHtml(client,comm,montaz,null,null);
    if(!h){alert("Brak pozycji do wyceny.");return;}
    openPDFWindow(h,(client.name||"")+" - Oferta");
    return;
  }
  var roomDim=hasRoomVariants?roomLabels:[null];
  var winDim=hasWinVariants?winLabels:[null];
  var opened=0;
  roomDim.forEach(function(rl){
    winDim.forEach(function(wl){
      var h=buildSimplifiedPDFHtml(client,comm,montaz,wl,rl);
      if(!h)return;
      var suffix="";
      if(rl)suffix+=" (pomieszczenie "+rl+")";
      if(wl)suffix+=" (okno "+wl+")";
      openPDFWindow(h,(client.name||"")+" - Oferta"+suffix);
      opened++;
    });
  });
  if(!opened){alert("Brak pozycji do wyceny.");}
}

// -- WYCENA UPROSZCZONA -- z selekcji zestawu
function roomBaseName(room){
  var n=room.variantBaseName||room.name||'';
  return n.replace(/ — Wariant [A-Z\.]+$/,'').replace(/ — Wariant [A-Z\.]+$/,'');
}

// Buduje strukturę danych (pokój -> okno -> pozycje) na podstawie selekcji
// wariantów — bez renderowania HTML. Ta struktura jest tym, co pokazuje się
// jako edytowalne na ekranie podglądu, zanim wygeneruje się PDF.
export function buildSimplifiedRows(client,selection,comm){
  comm=comm||0;
  if(!selection||!selection.length)return [];
  function calcProd(p){var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;var base=p.mp!=null?p.mp:(calc(pfc).total||0);return comm>0?Math.round(base*(1+comm)*100)/100:base;}
  function sewingInfo(p){var c=p.c||{};var sz;if(c.sz==="wave"||c.model==="wave"){sz="Wave"+(c.waveMask==="tak"?" z maskownic\u0105":"");}else if(c.model==="falda"){var foldMap={pojedyncza:"Flex Pojedynczy",podwojna:"Flex Podwójny",potrojna:"Flex Potrójny",plaska:"Fałda Płaska",studio:"Fałda Studio"};sz=c.foldType?foldMap[c.foldType]||("Fałda "+c.foldType):"Fałda";}else if(c.model==="tasma"){sz=c.typMarszczenia||"Smok";}else{sz="Flex";}var mars=c.mars?(Math.round(+(c.mars)*100))+"%":"150%";return sz+" "+mars;}
  function buildWinRowsSel(windows){
    var typeData={};var typeOrder=[];var total=0;
    (windows||[]).forEach(function(w){(w.products||[]).forEach(function(p){
      var t=calcProd(p);if(!t)return;
      var subtypeLabel="";
      if(p.type==="roleta"){var m=(p.c||{}).rModel||"relax";var ML={relax:"Relax",print:"Print",back:"Back",front:"Front",cascade:"Cascade",duo:"Duo"};subtypeLabel="Roleta Rzymska - model "+(ML[m]||m);}
      else if(p.type==="shadow"){subtypeLabel=(p.c||{}).sModel==="uni"?"Roleta Shadow UNI":"Roleta Rzymska - model Shadow";}
      else if(p.type==="zaluzja"){var jt=(p.c||{}).jt||"al25";var JL={al25:"Alu 25mm",al35:"Alu 35mm",al50:"Alu 50mm",ba35:"Bamboo 35mm",ba50:"Bamboo 50mm",bs50:"Basswood 50mm"};subtypeLabel="\u017baluzja "+(JL[jt]||jt);}
      else if(p.type==="szyna"){subtypeLabel=(p.c||{}).ksBrand==="marcin"?"Szyna KS Marcin Dekor":((p.c||{}).ksBrand==="msigma"?"Szyna mSigma ":"Szyna KS ")+((p.c||{}).ks==="wave"?"Wave":"Flex");}
      else if(p.type==="karnisz"){subtypeLabel=karniszBrandLabel(p.c);}
      else if(p.type==="shuttle")subtypeLabel="Karnisz Shuttle";
      else if(p.type==="prestige_round")subtypeLabel="Karnisz Prestige ROUND";
      else if(p.type==="prestige_square")subtypeLabel="Karnisz Prestige SQUARE";
      else if(p.type==="karnisz_dek")subtypeLabel="Karnisz dekoracyjny";
      var key=p.type==="inny"?(p.innyNazwa||"Dodatki dekoracyjne"):(p.type==="zaluzja"?(subtypeLabel+"__"+p.id):(subtypeLabel||p.type));
      if(!typeData[key]){typeData[key]={count:0,total:0,type:p.type,innyNazwa:p.innyNazwa,subtypeLabel:subtypeLabel,sewings:[]};typeOrder.push(key);}
      typeData[key].count+=(p.par&&p.par.qty?p.par.qty:1);typeData[key].total+=t;
      if(p.type==="zaslona"||p.type==="firana"){var si=sewingInfo(p);if(typeData[key].sewings.indexOf(si)<0)typeData[key].sewings.push(si);}
      total+=t;
    });});
    var items=[];
    typeOrder.forEach(function(key){var d=typeData[key];
      var lbl=d.type==="inny"?(d.innyNazwa||"Dodatki dekoracyjne"):(d.subtypeLabel||(d.type==="zaslona"?"Zas\u0142ony":d.type==="firana"?"Firany":d.type==="plisa"?(d.count===1?"Plisa":"Plisy"):d.type));
      var extra=d.sewings.length>0?" ("+d.sewings.join(", ")+")":"";
      var isKpl=d.type==="zaslona"||d.type==="firana";
      var hasQty=d.type==="szyna"||d.type==="karnisz"||d.type==="prestige_round"||d.type==="prestige_square"||d.type==="karnisz_dek"||d.type==="roleta"||d.type==="shadow"||d.type==="shuttle"||d.type==="plisa"||d.type==="inny";
      var qtyTag=hasQty&&(d.count>1||d.type==="plisa")?" ("+d.count+" szt.)":"";
      var label=lbl+(isKpl?" (kpl.)":"")+qtyTag+extra;
      items.push({label:label,total:d.total});
    });
    return {total:total,items:items};
  }
  var roomsData=[];
  selection.forEach(function(item){
    var room=item.room;var wins=item.windows;if(!wins||!wins.length)return;
    var winsData=[];var roomTotal=0;
    wins.forEach(function(w){var wr=buildWinRowsSel([w]);if(!wr.total)return;
      var isV=!!w.variantGroup;
      // "Razem" tylko gdy w pomieszczeniu jest realnie jedno okno (spójnie z
      // single-window mode w edycji, gdzie nazwa okna jest wtedy ukryta i
      // nieedytowalna). Bez tego stara nazwa sprzed zejscia z 2+ okien do 1
      // (np. po usunieciu sasiedniego okna) "wyciekala" tutaj i na PDF, mimo
      // ze nigdzie w UI nie dalo sie jej juz zobaczyc ani wyczyscic.
      var wLabel=isV?((w.variantBaseName||w.name)+" \u2014 Wariant "+w.variantLabel):(wins.length>1?(w.name||"Okno"):"Razem");
      winsData.push({winId:w.id,label:wLabel,isVariant:isV,items:wr.items,total:wr.total});
      roomTotal+=wr.total;
    });
    if(!roomTotal)return;
    roomsData.push({roomId:room.id,name:roomBaseName(room),windows:winsData,total:roomTotal});
  });
  return roomsData;
}

// ── Wysyłka kilku wariantów w jednym PDF ─────────────────────────────────────
// groups = buildSimplifiedGroups(client), sel = wybór z ekranu podglądu.
// Zwraca [{label:"A",sel:{...}}, ...] — po jednym wyborze na każdą literę wariantu.
// Pozycje wykluczone zostają wykluczone; grupa bez danej litery zostaje przy
// wariancie zaznaczonym na ekranie. Mniej niż 2 litery → [] (nie ma czego łączyć).
export function simplifiedVariantSelections(groups,sel){
  var slots=[];
  (groups||[]).forEach(function(item){
    if(item.type==="roomVariant"){slots.push({key:"rv__"+item.grpId,options:item.rooms});return;}
    item.order.forEach(function(key){
      var g=item.groups[key];
      if(g.isVariant)slots.push({key:item.room.id+"__"+key,options:g.wins});
    });
  });
  slots=slots.filter(function(s){return !!sel[s.key];});
  var labels=[];
  slots.forEach(function(s){s.options.forEach(function(o){
    if(o.variantLabel&&labels.indexOf(o.variantLabel)<0)labels.push(o.variantLabel);
  });});
  if(labels.length<2)return [];
  return labels.sort().map(function(label){
    var next=Object.assign({},sel);
    slots.forEach(function(s){
      var hit=s.options.find(function(o){return o.variantLabel===label;});
      if(hit)next[s.key]=hit.id;
    });
    return {label:label,sel:next};
  });
}

// Okna widoczne na ekranie podglądu biorą ręcznie poprawione etykiety i ceny
// również wtedy, gdy trafiają do drugiego wariantu (to samo pomieszczenie+okno).
export function mergeEditedRows(computed,edited){
  var map={};
  (edited||[]).forEach(function(rd){rd.windows.forEach(function(wd){map[rd.roomId+"__"+wd.winId]=wd;});});
  return (computed||[]).map(function(rd){
    var windows=rd.windows.map(function(wd){return map[rd.roomId+"__"+wd.winId]||wd;});
    return Object.assign({},rd,{windows:windows,total:rowsTotal([{windows:windows}])});
  });
}

// "Ukryty rabat": rozkłada kwotę rabatu proporcjonalnie na ceny pozycji, tak żeby
// suma w PDF była już po rabacie, a sam rabat nie był nigdzie wyszczególniony.
export function spreadDiscountOnRows(roomsData,discount){
  discount=(+discount>0)?roundTo10(+discount):0;
  if(!discount||!roomsData||!roomsData.length)return roomsData;
  var sum=0,maxIdx=0,maxVal=-1,n=0;
  roomsData.forEach(function(rd){rd.windows.forEach(function(wd){wd.items.forEach(function(it){
    var v=+it.total||0;sum+=v;if(v>maxVal){maxVal=v;maxIdx=n;}n++;
  });});});
  if(sum<=0)return roomsData;
  discount=Math.min(discount,sum);
  var newTotals=[];
  roomsData.forEach(function(rd){rd.windows.forEach(function(wd){wd.items.forEach(function(it){
    newTotals.push(roundTo10((+it.total||0)*(1-discount/sum)));
  });});});
  var rest=roundTo10(sum-discount-newTotals.reduce(function(a,b){return a+b;},0));
  newTotals[maxIdx]=Math.max(0,roundTo10(newTotals[maxIdx]+rest));
  var k=0;
  return roomsData.map(function(rd){
    var windows=rd.windows.map(function(wd){
      var items=wd.items.map(function(it){return Object.assign({},it,{total:newTotals[k++]});});
      return Object.assign({},wd,{items:items,total:items.reduce(function(a,it){return a+it.total;},0)});
    });
    return Object.assign({},rd,{windows:windows,total:windows.reduce(function(a,wd){return a+wd.total;},0)});
  });
}

// Renderuje HTML "Wyceny uproszczonej" z już gotowej (ewentualnie ręcznie
// doedytowanej na ekranie podglądu) struktury pokój -> okno -> pozycje.
// Treść jednej wyceny: pomieszczenia + montaż/rabat/suma. Wspólna dla PDF z jednym
// wariantem i dla PDF z kilkoma wariantami. null = brak pozycji.
function simplifiedBody(roomsData,montaz,discount,visitFee){
  montaz=montaz||0;
  // Rabat i koszt wizyty pomiarowej — kwoty odejmowane od całości, tak samo jak
  // w wycenie szczegółowej (_offerPDFHtmlCore w constants/data.js).
  discount=(+discount>0)?roundTo10(+discount):0;
  visitFee=(+visitFee>0)?roundTo10(+visitFee):0;
  var montazMode=montaz.mode||"percent";
  var montazInputValue=montaz.mode?montaz.value:montaz;
  montaz=montazMode==="amount"?0:montazInputValue;
  if(!roomsData||!roomsData.length)return null;
  var grandTotal=0;
  var roomSections=roomsData.map(function(rd){
    var winBodies=rd.windows.map(function(wd){
      var rb=wd.isVariant?"#eeece9":"#f5ede0";var hc="#1a1a18";
      var wTotal=(wd.items||[]).reduce(function(a,it){return a+(+it.total||0);},0);
      var rows=wd.items.map(function(it){
        return "<tr><td style=\"padding:7px 10px;font-size:11px;color:#333;\">"+it.label+"</td>"
             +"<td style=\"padding:7px 10px;text-align:right;font-size:11px;font-weight:600;color:#333;\">"+roundTo10(+it.total||0)+" z\u0142</td></tr>";
      }).join("");
      var totalRow="<tr style=\"background:"+rb+"\"><td style=\"padding:8px 10px;background:"+rb+";font-size:11px;font-weight:700;color:"+hc+"\">"+wd.label+"</td>"
                  +"<td style=\"padding:8px 10px;background:"+rb+";text-align:right;font-size:12px;font-weight:700;color:"+hc+"\">"+roundTo10(wTotal)+" z\u0142</td></tr>";
      var body=rows+totalRow;
      return "<table style=\"width:100%;table-layout:fixed;border-collapse:collapse;border:1px solid #ede3d9;margin-bottom:3mm;\"><colgroup><col><col style=\"width:30mm;\"></colgroup><tbody>"+body+"</tbody></table>";
    }).join("");
    var roomTotal=rd.windows.reduce(function(a,wd){return a+(wd.items||[]).reduce(function(b,it){return b+(+it.total||0);},0);},0);
    grandTotal+=roomTotal;
    return "<div style=\"margin-bottom:8mm;\"><div style=\"font-size:13px;font-weight:700;color:#1a1a18;letter-spacing:0.04em;text-transform:uppercase;padding:8px 10px;background:#f4f4f2;border-left:3px solid #1a1a18;margin-bottom:3mm;\">"+rd.name+"</div>"+winBodies+"</div>";
  }).join("");
  if(!grandTotal)return null;
  var montazVal=montazMode==="amount"?roundTo10(montazInputValue):(montaz>0?roundTo10(grandTotal*montaz):0);
  var hasMontaz=montazVal>0;
  var deduction=discount+visitFee;
  var totalWithMontaz=hasMontaz?roundTo10(grandTotal+montazVal):roundTo10(grandTotal);
  var finalTotal=Math.max(0,roundTo10(totalWithMontaz-deduction));

  var totals=
    (hasMontaz?"<div style=\"margin-top:6mm;padding:10px 14px;background:#f5ede0;border-radius:8px;display:flex;justify-content:space-between;align-items:center;margin-bottom:3mm;\"><span style=\"font-size:12px;color:#1a1a18;\">Monta\u017c dekoracji okiennych ("+(montazMode==="amount"?montazVal.toFixed(2).replace(".",",")+" zł":Math.round(montaz*100)+"%")+"):</span><span style=\"font-size:14px;font-weight:700;color:#1a1a18;\">"+montazVal+" z\u0142</span></div>":"")
    +(hasMontaz?"<div style=\"margin-bottom:3mm;padding:10px 14px;background:#e8e8e4;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\"><span style=\"font-size:12px;color:#555;font-weight:600;\">\u0141\u0105cznie bez monta\u017cu:</span><span style=\"font-size:14px;font-weight:700;color:#555;\">"+roundTo10(grandTotal)+" z\u0142</span></div>":"")
    +(discount>0?"<div style=\"margin-bottom:3mm;padding:10px 14px;background:#f5ede0;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\"><span style=\"font-size:12px;color:#1a1a18;\">Przyznany rabat:</span><span style=\"font-size:14px;font-weight:700;color:#1a1a18;\">\u2212"+discount+" z\u0142</span></div>":"")
    +(visitFee>0?"<div style=\"margin-bottom:3mm;padding:10px 14px;background:#f5ede0;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\"><span style=\"font-size:12px;color:#1a1a18;\">Koszt wizyty (odliczony od zam\u00f3wienia):</span><span style=\"font-size:14px;font-weight:700;color:#1a1a18;\">\u2212"+visitFee+" z\u0142</span></div>":"")
    +"<div style=\"margin-top:"+((hasMontaz||deduction>0)?"0":"6mm")+";padding:12px 16px;background:#1a1a18;border-radius:8px;display:flex;justify-content:space-between;align-items:center;\">"
    +"<span style=\"font-size:13px;color:#fff;letter-spacing:0.04em;\">"+(hasMontaz?"\u0141\u0105cznie z monta\u017cem":"\u0141\u0105cznie ca\u0142a realizacja")+"</span>"
    +"<span style=\"font-size:20px;font-weight:700;color:#fff;\">"+finalTotal+" z\u0142</span></div>";
  return {rooms:roomSections,totals:totals};
}

// Wspólna rama dokumentu: baner, logo, numer oferty, stopka.
function simplifiedDoc(client,validUntil,titleSuffix,content){
  var now=new Date();var dateStr=now.toLocaleDateString("pl-PL");
  var validDate=((validUntil instanceof Date)&&!isNaN(validUntil))?validUntil:new Date(now.getTime()+30*24*60*60*1000);var validStr=validDate.toLocaleDateString("pl-PL");
  var offerNo=getPDFOfferNumber(client);
  titleSuffix=titleSuffix||"";
  var h="<!DOCTYPE html><html lang=\"pl\"><head><meta charset=\"UTF-8\"><title>"+client.name+" - Oferta Ara\u017c. Okiennych"+titleSuffix+"</title>"+pdfStyles()+"</head><body>"
    +"<div style=\"text-align:center;margin-bottom:8mm;line-height:0;\"><img src=\""+BANNER_PDF_G+"\" style=\"width:520px;max-width:100%;height:auto;display:inline-block;\" alt=\"\"/></div>"
    +"<div class=\"header\" style=\"padding-top:2mm;\">"
    +"<div><img src=\""+LOGO_PDF_G+"\" style=\"height:54px;width:auto;\" alt=\""+SELLER.shortName+"\"/></div>"
    +"<div style=\"text-align:right\"><div style=\"font-size:18px;font-weight:700\">Oferta nr "+offerNo+titleSuffix+"</div>"
    +"<div style=\"font-size:10px;color:#1a1a18;font-weight:600;margin-top:2px;\">"+client.name+"</div>"
    +"<div style=\"font-size:9px;color:#6b6b66;margin-top:4px\">Data: "+dateStr+" &nbsp;|&nbsp; Wa\u017cne do: "+validStr+"</div></div></div>"
    +content
    +"<div class=\"footer\"><span>"+SELLER.name+" | "+SELLER.city+"</span><span>"+offerNo+"</span></div>"
    +"</body></html>";
  return h;
}

// Renderuje HTML "Wyceny uproszczonej" z już gotowej (ewentualnie ręcznie
// doedytowanej na ekranie podglądu) struktury pokój -> okno -> pozycje.
export function buildSimplifiedPDFHtmlFromRows(client,roomsData,montaz,validUntil,titleSuffix,discount,visitFee){
  var body=simplifiedBody(roomsData,montaz,discount,visitFee);
  if(!body)return null;
  return simplifiedDoc(client,validUntil,titleSuffix,body.rooms+body.totals);
}

// Jeden PDF z kilkoma wariantami, każdy z własną sumą (nie sumujemy ich razem).
// variants: [{label,rows,montaz,discount,visitFee}]
export function buildSimplifiedVariantsPDFHtml(client,variants,validUntil){
  var parts=(variants||[]).map(function(v){
    var body=simplifiedBody(v.rows,v.montaz,v.discount,v.visitFee);
    if(!body)return "";
    var heading="<div style=\"margin:8mm 0 5mm;padding:8px 14px;border:2px solid #1a1a18;border-radius:8px;font-size:15px;font-weight:700;color:#1a1a18;letter-spacing:0.06em;text-transform:uppercase;text-align:center;\">Wariant "+v.label+"</div>";
    // Nagłówek w jednym bloku z pierwszym pomieszczeniem, a sumy w jednym bloku —
    // żeby podział stron ich nie rozrywał (htmlToPdfBase64 tnie między blokami).
    return body.rooms.replace(/^<div[^>]*>/,function(open){return open+heading;})+"<div>"+body.totals+"</div>";
  }).filter(Boolean);
  if(!parts.length)return null;
  return simplifiedDoc(client,validUntil,"",parts.join(""));
}

export function generateSimplifiedPDFFromRows(client,roomsData,montaz,validUntil,titleSuffix,discount,visitFee){
  var html=buildSimplifiedPDFHtmlFromRows(client,roomsData,montaz,validUntil,titleSuffix,discount,visitFee);
  if(!html){alert("Brak pozycji do wyceny.");return;}
  var offerNo=getPDFOfferNumber(client);
  var offerTotal=rowsTotal(roomsData);
  // Kwota zapisywana w offers.total_gross musi zawierać montaż — inaczej faktura
  // wystawiana "na podstawie oferty" (ScreenInvoices.applyOfferAmount liczy % od
  // total_gross) nie doliczy montażu, mimo że PDF oferty go pokazuje. Ta sama
  // logika co w generateOfferPDFFromRows (constants/data.js).
  var montazParam=montaz||0;
  var montazModeV=montazParam.mode||"percent";
  var montazInputV=montazParam.mode?montazParam.value:montazParam;
  var montazPctV=montazModeV==="amount"?0:montazInputV;
  var montazAmount=montazModeV==="amount"?roundTo10(montazInputV):(montazPctV>0?roundTo10(offerTotal*montazPctV):0);
  // Zapis w tle do historii ofert klienta (pozwala później wystawić fakturę
  // "na podstawie" tej oferty) — nie blokuje otwarcia okna PDF.
  if(client&&client.id){
    var offerPayload={
      client_id:client.id, number:offerNo, kind:"uproszczona",
      total_gross:roundTo10((offerTotal+montazAmount)||0),
      valid_until:((validUntil instanceof Date)&&!isNaN(validUntil))?validUntil.toISOString().slice(0,10):null,
      notes:titleSuffix||"",
      discount_amount:roundTo10(+discount>0?+discount:0)
    };
    // Koszt wizyty (migracja 0073) tylko gdy > 0; bez kolumny ponawiamy zapis bez niego.
    var vfee=roundTo10(+visitFee>0?+visitFee:0);
    if(vfee>0){
      sbApi.addOffer(Object.assign({},offerPayload,{visit_fee:vfee})).catch(function(e){
        console.error("Błąd zapisu oferty z kosztem wizyty (migracja 0073?):",e);
        return sbApi.addOffer(offerPayload).catch(function(e2){console.error("Błąd zapisu oferty:",e2);});
      });
    }else{
      sbApi.addOffer(offerPayload).catch(function(e){console.error("Błąd zapisu oferty:",e);});
    }
  }
  openPDFWindow(html,(client.name||"")+" - Oferta "+offerNo+(titleSuffix||""));
}

export function buildSimplifiedPDFFromSelection(client,comm,montaz,selection,setTitle,validUntil,discount,visitFee){
  var roomsData=buildSimplifiedRows(client,selection,comm);
  var titleSuffix=setTitle?" \u2014 "+setTitle:"";
  return buildSimplifiedPDFHtmlFromRows(client,roomsData,montaz,validUntil,titleSuffix,discount,visitFee);
}


// ── HTML → PRAWDZIWY PDF (base64) — do wysyłki jako załącznik maila ─────────
// Renderuje HTML w niewidocznym iframe o szerokości A4 (794px), żeby style PDF
// (body{padding}, *{margin:0}) nie wyciekały do aplikacji, a obrazki base64 były
// w obrębie "viewportu" iframe. Strony tniemy między wierszami tabel/blokami,
// nie w połowie tekstu. Biblioteki ładowane dynamicznie (osobny chunk).
export function htmlToPdfBase64(html){
  var A4W=794, A4H=1123, PAD_TOP=40; // px przy 96 dpi; PAD_TOP = górny margines stron 2+
  // Dokumenty poziome (zlecenie szycia) oznaczają się meta pd-orientation=landscape —
  // bez tego szerokie tabele były ucinane do szerokości pionowej kartki.
  var landscape=/<meta\s+name=["']pd-orientation["']\s+content=["']landscape["']/i.test(html);
  if(landscape){A4W=1123;A4H=794;}
  return Promise.all([import('html2canvas'),import('jspdf'),resolvePDFAssets(html)]).then(function(res){
    var html2canvas=res[0].default, JsPDF=res[1].jsPDF, full=res[2];
    var ifr=document.createElement("iframe");
    ifr.setAttribute("aria-hidden","true");
    ifr.style.cssText="position:fixed;left:0;top:0;width:"+A4W+"px;height:"+A4H+"px;border:0;opacity:0;pointer-events:none;z-index:-1;";
    document.body.appendChild(ifr);
    function cleanup(){if(ifr.parentNode)ifr.parentNode.removeChild(ifr);}
    return new Promise(function(resolve){
      var done=false;function fin(){if(!done){done=true;resolve();}}
      ifr.onload=fin;
      // Te same marginesy co w wydruku (openPDFWindow)
      full=full.replace("</head>","<style>body{padding:"+(landscape?"12mm 14mm":"14mm 12mm")+" !important;margin:0;}</style></head>");
      var d=ifr.contentDocument;d.open();d.write(full);d.close();
      setTimeout(fin,4000);
    }).then(function(){
      var d=ifr.contentDocument;
      var imgs=Array.prototype.slice.call(d.images).map(function(im){
        return im.complete?Promise.resolve():new Promise(function(r){im.onload=im.onerror=r;});
      });
      var fonts=d.fonts&&d.fonts.ready?Promise.race([d.fonts.ready,new Promise(function(r){setTimeout(r,3000);})]):Promise.resolve();
      return Promise.all(imgs.concat([fonts]));
    }).then(function(){
      var d=ifr.contentDocument, body=d.body;
      body.style.width=A4W+"px";
      // Wysokość = dół ostatniego elementu (bez dolnego paddingu body) — bez pustej ostatniej strony
      var lastBottom=0;
      Array.prototype.slice.call(body.children).forEach(function(el){lastBottom=Math.max(lastBottom,el.getBoundingClientRect().bottom);});
      var totalH=Math.ceil(Math.min(body.scrollHeight,(lastBottom||body.scrollHeight)+16));
      // Bezpieczne miejsca cięcia: dół każdego wiersza tabeli i bloku sekcji
      var cuts=Array.prototype.slice.call(body.querySelectorAll("tr,table,.header,.sign-block,.footer,body>div"))
        .map(function(el){return Math.round(el.getBoundingClientRect().bottom);})
        .sort(function(a,b){return a-b;});
      // Podsumowanie (montaż, suma, podpisy, stopka) trzymamy razem — nie tniemy za ostatnią tabelą
      var tables=body.querySelectorAll("table");
      if(tables.length){
        var blk=tables[tables.length-1];
        while(blk.parentNode&&blk.parentNode!==body)blk=blk.parentNode;
        var tailStart=Math.round(blk.getBoundingClientRect().bottom);
        cuts=cuts.filter(function(c){return c<=tailStart;});
      }
      return html2canvas(body,{scale:2,useCORS:true,logging:false,backgroundColor:"#ffffff",width:A4W,windowWidth:A4W,height:totalH,windowHeight:totalH})
        .then(function(canvas){
          var orient=landscape?"landscape":"portrait";
          var pdf=new JsPDF({unit:"px",format:[A4W,A4H],orientation:orient,hotfixes:["px_scaling"],compress:true});
          var k=canvas.width/A4W, y=0, page=0;
          while(y<totalH-2){
            var top=page===0?0:PAD_TOP, room=A4H-top-30, end=y+room;
            // Krótka końcówka (np. sama stopka) — zmieść na bieżącej stronie kosztem dolnego marginesu
            if(end<totalH&&totalH-y<=A4H-top-6)end=totalH;
            if(end<totalH){
              var best=null;
              cuts.forEach(function(c){if(c>y+room*0.4&&c<=end)best=c;});
              if(best)end=best;
            } else end=totalH;
            var sliceH=end-y;
            var pc=document.createElement("canvas");
            pc.width=canvas.width;pc.height=Math.ceil(sliceH*k);
            var ctx=pc.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,pc.width,pc.height);
            ctx.drawImage(canvas,0,Math.floor(y*k),canvas.width,Math.ceil(sliceH*k),0,0,pc.width,pc.height);
            if(page>0)pdf.addPage([A4W,A4H],orient);
            pdf.addImage(pc.toDataURL("image/jpeg",0.92),"JPEG",0,top,A4W,sliceH);
            y=end;page++;
            if(page>20)break;
          }
          cleanup();
          return String(pdf.output("datauristring")).split(",")[1]||"";
        });
    }).catch(function(e){cleanup();throw e;});
  });
}

// ── GENEROWANIE MAILA DO KLIENTA ──────────────────────────────────────────
export function generateClientEmail(client){
  var total=roundTo10((client.rooms||[]).reduce(function(a,r){return a+(r.windows||[]).reduce(function(b,w){return b+(w.products||[]).reduce(function(c,p){var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;return c+(p.mp!=null?p.mp:(calc(pfc).total||0));},0);},0);},0));
  var zaliczka=roundTo10(total*0.5);
  var clientTitle=client.gender==="male"?"Pana":"Pani";
  var mail="Dzień dobry,\n\nW nawiązaniu do rozmowy / spotkania / przesłanych wymiarów, przesyłam w załączeniu PDF z uproszczoną, przybliżoną wyceną "+(client.gender==="male"?"Pana":"Pani")+" zamówienia.\n\nŁączna orientacyjna wartość realizacji: "+total+" zł brutto\n(zaliczka 50% = "+zaliczka+" zł)\n\nCzas realizacji: ok. 4 tygodnie od akceptacji i wpłaty zaliczki w wysokości 50% wartości zamówienia.\n\nChętnie przyjadę z wzornikami tkanin, aby dobrać kolor i fakturę do wnętrza.\n\nKoszt pomiaru z dojazdem wynosi 250 zł brutto i jest w całości odliczany od wartości zamówienia, jeśli przekracza ono 6 000 zł brutto.\n\nPozdrawiam serdecznie,\n"+SELLER.signature+"\nTel.: "+SELLER.tel+"\nE-mail: "+SELLER.email;
  return mail;
}


// ── Helper: zbiera opcje szycia zasłon i generuje blok „opcji” pod tabelą ──
// ── Helper: opcje szycia zasłon — z modalu (sewOpts) lub agregowane z wierszy ──
function buildCurtainOptionsHTML(curtainRows, sewOpts){
  if(!curtainRows.length)return '';
  var items=[];
  if(sewOpts){
    // Użyj wartości z modalu
    if(sewOpts.leadInSides)items.push('<strong>Ołów w bokach:</strong> tak');
    if(sewOpts.tasmaNaStojaco)items.push('<strong>Taśma na stojąco:</strong> tak');
    if(sewOpts.podszewka)items.push('<strong>Podszewka:</strong> '+(sewOpts.podszewkaNazwa||'tak'));
    if(sewOpts.ryszka)items.push('<strong>Wysokość ryszki:</strong> '+(sewOpts.ryszkaNazwa||''));
    if(sewOpts.tasmyH)items.push('<strong>Wysokość taśmy:</strong> '+(sewOpts.tasmyHNazwa||''));
    if(sewOpts.glide)items.push('<strong>Odstępy między ślizgami (Wave):</strong> '+(sewOpts.glideNazwa||''));
    if(sewOpts.bottom)items.push('<strong>Typ dołu:</strong> '+(sewOpts.bottomNazwa||''));
  }else{
    // Fallback: agreguj z wierszy
    var hasLead=curtainRows.some(function(r){return r.leadInSides==='tak';});
    var hasTasmaNaStojaco=curtainRows.some(function(r){return r.tasmaNaStojaco==='tak';});
    var pv=[];curtainRows.forEach(function(r){if(r.podszewka&&r.podszewka!=='nie'&&r.podszewka!=='-'){var v=r.podszewka;if(pv.indexOf(v)<0)pv.push(v);}});
    var tv=[];curtainRows.forEach(function(r){if(r.tasma&&r.tasma!=='-'){var v=r.tasma;if(tv.indexOf(v)<0)tv.push(v);}});
    var hv=[];curtainRows.forEach(function(r){if(r.haczyk&&r.haczyk!=='-'){var v=r.haczyk;if(hv.indexOf(v)<0)hv.push(v);}});
    var gv=[];curtainRows.forEach(function(r){if(r.glide&&r.glide!=='-'){var v=r.glide;if(gv.indexOf(v)<0)gv.push(v);}});
    if(hasLead)items.push('<strong>Ołów w bokach:</strong> tak');
    if(hasTasmaNaStojaco)items.push('<strong>Taśma na stojąco:</strong> tak');
    if(pv.length)items.push('<strong>Podszewka:</strong> '+pv.join(', '));
    if(hv.length)items.push('<strong>Wysokość ryszki:</strong> '+hv.join(' / '));
    if(tv.length)items.push('<strong>Wysokość taśmy:</strong> '+tv.join(' / '));
    if(gv.length)items.push('<strong>Odstępy między ślizgami (Wave):</strong> '+gv.join(' / '));
    var bv=[];curtainRows.forEach(function(r){if(r.bottom&&r.bottom!=='-'){var v=r.bottom;if(bv.indexOf(v)<0)bv.push(v);}});
    if(bv.length)items.push('<strong>Typ dołu:</strong> '+bv.join(' / '));
  }
  if(!items.length)return '';
  return '<div style="margin:4mm 0 6mm;padding:8px 14px;border:1px solid #c8c8c4;border-radius:5px;background:#f9f9f7;font-size:11px;line-height:1.9;">'
    +'<div style="font-size:9px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b6b66;margin-bottom:4px;">Dodatkowe informacje</div>'
    +items.join(' &nbsp;&bull;&nbsp; ')
    +'</div>';
}

// Kółko z literą Z (zasłonowa) / F (firanowa) przy nazwie tkaniny w zleceniu szycia
function sewFabBadge(r){
  var k=sewFabKind(r);
  if(!k)return '';
  return '<span title="'+(k==='Z'?'Tkanina zas\u0142onowa':'Tkanina firanowa')+'" style="display:inline-block;width:14px;height:14px;line-height:13px;margin-right:5px;border:1.2px solid #1a1a18;border-radius:50%;text-align:center;font-size:9px;font-weight:700;vertical-align:1px;">'+k+'</span>';
}

// Zlecenie szycia musi rozróżniać konkretne okna: wiersze pogrupowane pod nagłówkiem "Pomieszczenie — okno"
function sewGroupRows(rows, mapFn){
  var esc=function(t){return String(t==null?'':t).replace(/&/g,'&amp;').replace(/</g,'&lt;');};
  var out=[],last=null,n=0;
  rows.forEach(function(r){
    var key=(r.room||'')+'\u0000'+(r.win||'');
    if(key!==last){
      last=key;
      out.push({group:esc(r.room)+(r.win?' \u2014 '+esc(r.win):'')});
    }
    out.push(mapFn(r,n++));
  });
  return out;
}

// Tabela narzut / poduszek (kategorie "Inny") w zleceniu szycia
function buildInneSewingTableHTML(inneRows){
  if(!inneRows||!inneRows.length)return "";
  var hdr=["Lp.","Produkt","Model szycia","Tkanina","Szerokość","Długość / wysokość","Ilość","Uwagi"];
  var trs=sewGroupRows(inneRows,function(r,i){
    return [String(i+1),'<strong>'+r.type+'</strong>',r.szStyle&&r.szStyle!=='-'?r.szStyle:'-',r.fabric||'-',
      r.wCm?(r.wCm+' cm'):'-',r.hCm?(r.hCm+' cm'):'-',
      String(r.qty||1)+' szt.',r.note||''];
  });
  return makeTableHTML(hdr,trs,"Narzuty i poduszki \u2014 specyfikacja szycia",['3%','13%','11%','17%','9%','11%','7%','29%']);
}

export function generateSewingOrderPDF(client, modalData){
  var rows=buildSewingRows(client);
  if(!rows.length){alert("Brak pozycji szycia.");return;}
  var sewingHouse=modalData.sewingHouse||"";
  var notes=modalData.notes||"";
  var termStr=modalData.term||"________________";
  var termCurtainsStr=modalData.termCurtains||termStr;
  var termRoletyStr=modalData.termRolety||termStr;
  var attachB64=modalData.attachB64||null;
  var now=new Date();var dateStr=now.toLocaleDateString("pl-PL");
  var totalMetry=rows.reduce(function(a,r){return a+r.metry;},0);

  var curtainRows=rows.filter(function(r){return r._type!=="roleta"&&r._type!=="inne";});
  var inneRows=rows.filter(function(r){return r._type==="inne";});
  var romanRows=rows.filter(function(r){return r._type==="roleta";});
  var hasBothTypes=curtainRows.length>0&&romanRows.length>0;

  // Tabela zasłon/firan — uproszczone kolumny
  var tableHeader=["Lp.","Model szycia","Tkanina / Kolor","Producent","Szerokość","Wysokość","Podział","Dół","Podszewka","Uwagi"];
  var tableRows=sewGroupRows(curtainRows,function(r,i){
    var modelStr=r.szStyle+(r.marszczenie&&r.marszczenie!=='-'?' '+r.marszczenie:'');
    var tkaninaPlusKolor=sewFabBadge(r)+'<strong>'+r.fabric+'</strong>'+(r.kolor&&r.kolor!=='-'?'<br><span style="color:#6b6b66;font-size:10px">'+r.kolor+'</span>':'');
    return [
      String(i+1),
      modelStr,
      tkaninaPlusKolor,
      r.prod||'-',
      r.wCm?(r.wCm+' cm'):'-',
      r.hCm?(r.hCm+' cm'):'-',
      r.split,
      r.bottom&&r.bottom!=='-'?r.bottom:'-',
      r.podszewka||'nie',
      r.note||''
    ];
  });
  // RAZEM row removed
  var curtainOptionsHTML=buildCurtainOptionsHTML(curtainRows,modalData.sewOpts||null);

  // Tabela rolet rzymskich
  var romanHeader=["Lp.","Model szycia","Tkanina / Kolor","Producent",
    "Szerokość","Wysokość","Wys. nadproża",
    "Mechanizm","Strona łańcuszka","Kolor łańcuszka","Podszewka","Uwagi"];
  var romanTableRows=sewGroupRows(romanRows,function(r,i){
    var tkR="<strong>"+r.fabric+"</strong>"+(r.kolor&&r.kolor!=="-"?"<br><span style=\"color:#6b6b66;font-size:10px\">"+r.kolor+"</span>":"");
    return [String(i+1),(r.type||"-").replace(/^[^(]+\((.+)\)$/,"$1"),tkR,r.prod||"-",
      r.wCm?(r.wCm+" cm"):"-",r.hCm?(r.hCm+" cm"):"-",
      r.nadprozeCm&&r.nadprozeCm!=="-"?(r.nadprozeCm+" cm"):"-",
      r.rSystem||"-",r.stronaObslugi||"-",r.kolorLancuszka||"-",
      r.podszewka||"nie",
      r.note||""];
  });

  // Adnotacje zależne od modelu: szprosy dotyczą tylko Front, oznaczenie ①/② tylko Duo
  var rHasFront=romanRows.some(function(r){return r.rModel==="front"||r.rDuoModel==="front";});
  var rHasDuo=romanRows.some(function(r){return r.rModel==="duo";});
  var rOI=["<strong>Mechanizm system zamknięty</strong>"];
  if(rHasFront)rOI.push("<strong>Szprosy 6mm w opcji front</strong>");
  rOI.push("<strong>Sprawdzenie tkaniny przed szyciem</strong>");
  if(rHasDuo)rOI.push("<strong>Oznaczenie DUO: ① Zasłona, ② Firana</strong>");
  var hBcz=romanRows.some(function(r){return r.boczki&&r.boczki!=="nie"&&r.boczki!=="-";});
  if(hBcz)rOI.push("<strong>Boczki/maskownice:</strong> tak");
  var romanOptsHTML='<div style="margin:4mm 0 6mm;padding:8px 14px;border:1px solid #c8c8c4;border-radius:5px;background:#f9f9f7;font-size:11px;line-height:1.9;"><div style="font-size:9px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b6b66;margin-bottom:4px;">Dodatkowe informacje</div>'+rOI.join(" &nbsp;&bull;&nbsp; ")+'</div>';
  var notesFieldHTML=''; // uwagi są już w kolumnie tabeli — nie powielamy

  var _sh=sewingHouse||'';var _shParts=_sh.split(' — ');var _shName=_shParts[0]||_sh;var _shAddr=_shParts.slice(1).join(' — ');
  var _shAddrParts=_shAddr?_shAddr.split(', '):[]; var _shStreet=_shAddrParts[0]||''; var _shCity=_shAddrParts.slice(1).join(', ');
  var sewHouseBlock=sewingHouse
    ?('<strong style="font-size:12px;font-weight:700">'+_shName.toUpperCase().replace(/</g,'&lt;')+'</strong>'+(_shStreet?'<br><span style="font-size:12px">'+_shStreet.replace(/</g,'&lt;')+'</span>':'')+(_shCity?'<br><span style="font-size:12px">'+_shCity.replace(/</g,'&lt;')+'</span>':''))
    :'<div style="color:#a8a8a4;font-style:italic;font-size:10px">____________________________<br>____________________________<br>____________________________</div>';

  var notesBlock=notes
    ?'<div class="notes"><strong>Uwagi do zlecenia:</strong><br>'+notes.replace(/</g,'&lt;').replace(/\n/g,'<br>')+'</div>'
    :'';

  var extraStyles=`
    body{font-size:13px;}
    table{font-size:12px;border-collapse:collapse!important;border:1.5px solid #999!important;}
    caption{font-size:11px;}
    th{font-size:10px;padding:5px 8px;border:1px solid #999!important;background:#ebebeb!important;}
    td{padding:5px 8px;font-size:12px;line-height:1.5;border:1px solid #bbb!important;vertical-align:top;}
    tr:nth-child(even) td{background:#fafaf8;}
  `;

  var html='<!DOCTYPE html><html lang="pl"><head><meta charset="UTF-8"><title>Zlecenie szycia</title>'
    +pdfStyles().replace('@media print{@page{size:A4;','@media print{@page{size:A4 landscape;')
    .replace('</style>',extraStyles+'</style>')
    +'</head><body>'
    +'<div class="header"><div><img src="'+LOGO_PDF_G+'" style="height:50px;width:auto;" alt="'+SELLER.shortName+'"/></div>'
    +'<div style="text-align:right"><div style="font-size:20px;font-weight:700">Zlecenie szycia</div>'
    +'<div style="font-size:11px;color:#6b6b66;margin-top:4px">Data: '+dateStr+' &nbsp;|&nbsp; Klient: <strong>'+client.name+'</strong></div></div></div>'
    +'<div class="meta">'
    +'<div class="meta-block"><h4>Zleceniodawca</h4><p><strong style="font-weight:700">'+SELLER.shortName+'</strong><br>'+SELLER.addr+'<br>'+SELLER.city+'<br>'+SELLER.tel+'<br>'+SELLER.email+'</p></div>'
    +'<div class="meta-block"><h4>Szwalnia</h4>'+sewHouseBlock+'</div>'
    +'<div class="meta-block"><h4>Klient ko\u0144cowy</h4><p><strong>'+client.name+'</strong></p>'
    +(hasBothTypes
      ?'<p style="margin-top:6px;font-size:9px;color:#6b6b66">Termin (zas\u0142ony/firany): <strong>'+termCurtainsStr+'</strong><br>Termin (rolety rzymskie): <strong>'+termRoletyStr+'</strong></p>'
      :'<p style="margin-top:6px;font-size:9px;color:#6b6b66">Termin: <strong>'+termStr+'</strong></p>')
    +'</div>'
    +'</div>'
    +(curtainRows.length?makeTableHTML(tableHeader,tableRows,"Zasłony i firany — specyfikacja szycia",['3%','8%','16%','9%','7%','7%','12%','10%','8%','20%'])+curtainOptionsHTML:"")
    +(romanRows.length?makeTableHTML(romanHeader,romanTableRows,"Rolety rzymskie \u2014 specyfikacja szycia",['3%','12%','13%','9%','6%','6%','7%','8%','9%','9%','8%','10%'])+romanOptsHTML+notesFieldHTML:"")
    +buildInneSewingTableHTML(inneRows)
    +notesBlock

    +'<div class="footer"><span>'+SELLER.name+' | '+SELLER.city+'</span><span>Strona 1</span></div>'
    +"</body></html>";

  if(attachB64){
    // Second page with the attached PDF
    var html2='<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Za\u0142\u0105cznik</title>'
      +'<style>*{margin:0;padding:0;box-sizing:border-box;}body{background:#fff;}'
      +'@media print{@page{size:A4;margin:0;} body{margin:0;}}'
      +'</style></head><body>'
      +'<div style="page-break-before:always;">'
      +'<iframe src="'+attachB64+'" style="width:100%;height:297mm;border:none;"></iframe>'
      +'</div></body></html>';
    html=html.replace('</body></html>',
      '<div style="page-break-before:always;padding:10mm;">'
      +'<div style="font-size:9px;color:#6b6b66;margin-bottom:4mm;text-transform:uppercase;letter-spacing:0.08em;">Za\u0142\u0105cznik — rysunek techniczny</div>'
      +'<embed src="'+attachB64+'" type="application/pdf" style="width:100%;height:240mm;border:1px solid #e0e0e0;" />'
      +'</div></body></html>');
  }

  openPDFWindow(html,"Zlecenie szycia - "+(client.name||""),{landscape:true});
}


// ── UI COMPONENTS ──────────────────────────────────────────────────────────

// Buduje HTML zlecenia szycia z gotowych wierszy. Wydzielone z generateSewingOrderPDFFromRows,
// zeby ten sam dokument dalo sie nie tylko podejrzec, ale tez wyslac mailem (zalacznik PDF).
export function buildSewingOrderHtmlFromRows(rows, client, modalData){
  if(!rows||!rows.length)return null;
  client=client||{};
  modalData=modalData||{};
  var sewingHouse=modalData.sewingHouse||'';
  var notes=modalData.notes||'';
  var termStr=modalData.term||'________________';
  var termCurtainsStr2=modalData.termCurtains||termStr;
  var termRoletyStr2=modalData.termRolety||termStr;
  var attachB64=modalData.attachB64||null;
  var now=new Date();var dateStr=now.toLocaleDateString('pl-PL');
  var curtainRows2=rows.filter(function(r){return r._type!=='roleta'&&r._type!=='inne';});
  var inneRows2=rows.filter(function(r){return r._type==='inne';});
  var romanRows2=rows.filter(function(r){return r._type==='roleta';});
  var hasBothTypes2=curtainRows2.length>0&&romanRows2.length>0;
  var tableHeader=['Lp.','Model szycia','Tkanina / Kolor','Producent','Szerokość','Wysokość','Podział','Dół','Podszewka','Uwagi'];
  var tableRows=sewGroupRows(curtainRows2,function(r,i){
    var modelStr=r.szStyle+(r.marszczenie&&r.marszczenie!=='-'?' '+r.marszczenie:'');
    var tkaninaPlusKolor=sewFabBadge(r)+'<strong>'+r.fabric+'</strong>'+(r.kolor&&r.kolor!=='-'?'<br><span style="color:#6b6b66;font-size:10px">'+r.kolor+'</span>':'');
    return [String(i+1),modelStr,tkaninaPlusKolor,r.prod||'-',
      r.wCm?(r.wCm+' cm'):'-',r.hCm?(r.hCm+' cm'):'-',
      r.split,(r.bottom&&r.bottom!=='-'?r.bottom:'-'),r.podszewka||'nie',r.note||''];
  });
  var curtainOptionsHTML2=buildCurtainOptionsHTML(curtainRows2,modalData.sewOpts||null);
  var romanHeader2=['Lp.','Model szycia','Tkanina / Kolor','Producent',
    'Szerokość','Wysokość','Wys. nadproża',
    'Mechanizm','Strona łańcuszka','Kolor łańcuszka','Podszewka','Uwagi'];
  var romanTableRows2=sewGroupRows(romanRows2,function(r,i){
    var tkR2='<strong>'+r.fabric+'</strong>'+(r.kolor&&r.kolor!=='-'?'<br><span style="color:#6b6b66;font-size:10px">'+r.kolor+'</span>':'');
    return [String(i+1),(r.type||'-').replace(/^[^(]+\((.+)\)$/,'$1'),tkR2,r.prod||'-',
      r.wCm?(r.wCm+' cm'):'-',r.hCm?(r.hCm+' cm'):'-',
      r.nadprozeCm&&r.nadprozeCm!=='-'?(r.nadprozeCm+' cm'):'-',
      r.rSystem||'-',r.stronaObslugi||'-',r.kolorLancuszka||"-",
      r.podszewka||'nie',
      r.note||''];
  });
  var rHasFront2=romanRows2.some(function(r){return r.rModel==='front'||r.rDuoModel==='front';});
  var rHasDuo2=romanRows2.some(function(r){return r.rModel==='duo';});
  var rOI2=['<strong>Mechanizm system zamknięty</strong>'];
  if(rHasFront2)rOI2.push('<strong>Szprosy 6mm w opcji front</strong>');
  rOI2.push('<strong>Sprawdzenie tkaniny przed szyciem</strong>');
  if(rHasDuo2)rOI2.push('<strong>Oznaczenie DUO: ① Zasłona, ② Firana</strong>');
  var hBcz2=romanRows2.some(function(r){return r.boczki&&r.boczki!=='nie'&&r.boczki!=='-';});
  if(hBcz2)rOI2.push('<strong>Boczki/maskownice:</strong> tak');
  var romanOptsHTML2='<div style="margin:4mm 0 6mm;padding:8px 14px;border:1px solid #c8c8c4;border-radius:5px;background:#f9f9f7;font-size:11px;line-height:1.9;"><div style="font-size:9px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#6b6b66;margin-bottom:4px;">Dodatkowe informacje</div>'+rOI2.join(' &nbsp;&bull;&nbsp; ')+'</div>';
  var notesFieldHTML2=''; // uwagi są już w kolumnie tabeli — nie powielamy
  var _sh2=sewingHouse||'';var _shParts2=_sh2.split(' — ');var _shName2=_shParts2[0]||_sh2;var _shAddr2=_shParts2.slice(1).join(' — ');
  var _shAddrParts2=_shAddr2?_shAddr2.split(', '):[]; var _shStreet2=_shAddrParts2[0]||''; var _shCity2=_shAddrParts2.slice(1).join(', ');
  var sewHouseBlock=sewingHouse
    ?('<strong style="font-size:12px;font-weight:700">'+_shName2.toUpperCase().replace(/</g,'&lt;')+'</strong>'+(_shStreet2?'<br><span style="font-size:12px">'+_shStreet2.replace(/</g,'&lt;')+'</span>':'')+(_shCity2?'<br><span style="font-size:12px">'+_shCity2.replace(/</g,'&lt;')+'</span>':''))
    :'<div style="color:#a8a8a4;font-style:italic;font-size:10px">____________________________<br>____________________________</div>';
  var notesBlock=notes?('<div class="notes"><strong>Uwagi:</strong><br>'+notes.replace(/</g,'&lt;').replace(/\n/g,'<br>')+'</div>'):""; 
  var extraStyles='body{font-size:13px;}table{font-size:12px;border-collapse:collapse!important;border:1.5px solid #999!important;}caption{font-size:11px;}th{font-size:10px;padding:5px 8px;border:1px solid #999!important;background:#ebebeb!important;}td{padding:5px 8px;font-size:12px;line-height:1.5;border:1px solid #bbb!important;vertical-align:top;}tr:nth-child(even) td{background:#fafaf8;}';
  var h='<!DOCTYPE html><html lang="pl"><head><meta charset="UTF-8"><meta name="pd-orientation" content="landscape"><title>Zlecenie szycia</title>'
    +pdfStyles().replace('@media print{@page{size:A4;','@media print{@page{size:A4 landscape;}')
    .replace('</style>',extraStyles+'</style>')
    +'</head><body>'
    +'<div class="header"><div><img src="'+LOGO_PDF_G+'" style="height:50px;width:auto;" alt="'+SELLER.shortName+'"/></div>'
    +'<div style="text-align:right"><div style="font-size:20px;font-weight:700">Zlecenie szycia</div>'
    +'<div style="font-size:11px;color:#6b6b66;margin-top:4px">Data: '+dateStr+'</div></div></div>'
    +'<div class="meta">'
    +'<div class="meta-block"><h4>Zleceniodawca</h4><p><strong style="font-weight:700">'+SELLER.shortName+'</strong><br>'+SELLER.addr+'<br>'+SELLER.city+'<br>'+SELLER.tel+'<br>'+SELLER.email+'</p></div>'
    +'<div class="meta-block"><h4>Szwalnia</h4>'+sewHouseBlock+'</div>'
    +'<div class="meta-block"><h4>Klient ko\u0144cowy</h4><p><strong>'+(client.name||'')+'</strong></p>'
    +'<p style="font-size:9px;color:#6b6b66;margin-top:4px">Termin: <strong>'+termStr+'</strong></p>'+'</div>'
    +'</div>'
    +(curtainRows2.length?makeTableHTML(tableHeader,tableRows,'Zasłony i firany — specyfikacja szycia',['3%','8%','16%','9%','7%','7%','12%','10%','8%','20%'])+curtainOptionsHTML2:'')
    +(romanRows2.length?makeTableHTML(romanHeader2,romanTableRows2,'Rolety rzymskie \u2014 specyfikacja szycia',['3%','12%','13%','9%','6%','6%','7%','8%','9%','9%','8%','10%'])+romanOptsHTML2+notesFieldHTML2:'')
    +buildInneSewingTableHTML(inneRows2)
    +notesBlock
    +'</body></html>';
  return h;
}

export function generateSewingOrderPDFFromRows(rows, client, modalData){
  var h=buildSewingOrderHtmlFromRows(rows,client,modalData);
  if(!h){alert('Brak wybranych pozycji.');return;}
  openPDFWindow(h,'Zlecenie szycia - '+((client&&client.name)||''),{landscape:true});
  var attachB64=(modalData||{}).attachB64||null;
  if(attachB64){
    setTimeout(function(){
      var w2=window.open('','_blank','width=900,height=700');
      if(w2){w2.document.open();w2.document.write('<html><body style="margin:0"><iframe src="'+attachB64+'" style="width:100%;height:100vh;border:none"></iframe></body></html>');w2.document.close();}
    },800);
  }
}

import React, { useState, useRef } from 'react';
import { Btn, S } from './ui.jsx';
import { sbApi, INVOICE_DOC_MAX_BYTES, INVOICE_DOC_TYPES } from '../lib/supabase.js';
const ce = React.createElement;

function fmtSize(b){
  b=+b||0;
  return b>=1048576?(b/1048576).toFixed(1).replace(".",",")+" MB":Math.max(1,Math.round(b/1024))+" KB";
}

// Otwiera zapisany dokument faktury w nowej karcie. Okno otwieramy synchronicznie
// (w obsłudze kliknięcia), inaczej przeglądarka zablokuje wyskakujące okno po fetchu.
export function openInvoiceDoc(path){
  var win=window.open("","_blank");
  return sbApi.getInvoiceDocUrl(path).then(function(url){
    if(win) win.location.href=url; else window.open(url,"_blank");
    setTimeout(function(){URL.revokeObjectURL(url);},120000);
  }).catch(function(e){
    if(win) win.close();
    throw e;
  });
}

// Panel „Dokument od dostawcy” w edytorze faktury kosztowej.
//   saved   — {path,name,type,size} już zapisany przy fakturze (albo null)
//   pending — File wybrany, ale jeszcze niewgrany (wgrywa się przy zapisie faktury)
//   removed — zapisany plik oznaczony do usunięcia przy zapisie
export default function InvoiceDocPanel(p){
  var inputRef=useRef(null);
  var [drag,setDrag]=useState(false);
  var [err,setErr]=useState(null);
  var [busy,setBusy]=useState(false);
  var [aiBusy,setAiBusy]=useState(false);
  var [aiMsg,setAiMsg]=useState(null);   // {ok:bool,text:string}

  var hasSaved=!!(p.saved&&p.saved.path)&&!p.removed;
  var has=!!p.pending||hasSaved;
  var name=p.pending?p.pending.name:(hasSaved?p.saved.name:"");
  var size=p.pending?p.pending.size:(hasSaved?p.saved.size:0);

  function pick(file){
    setErr(null);
    if(!file) return;
    setAiMsg(null);
    if(INVOICE_DOC_TYPES.indexOf(file.type)<0){ setErr("Dozwolone formaty: PDF, JPG, PNG, WEBP, HEIC."); return; }
    if(file.size>INVOICE_DOC_MAX_BYTES){ setErr("Plik jest za duży (limit 10 MB)."); return; }
    p.onPick(file);
  }
  function view(){
    setErr(null);
    if(p.pending){
      var url=URL.createObjectURL(p.pending);
      window.open(url,"_blank");
      setTimeout(function(){URL.revokeObjectURL(url);},120000);
      return;
    }
    setBusy(true);
    openInvoiceDoc(p.saved.path).catch(function(e){setErr(e.message||"Nie udało się otworzyć pliku");}).then(function(){setBusy(false);});
  }

  function extract(){
    setErr(null); setAiMsg(null); setAiBusy(true);
    p.onExtract().then(function(res){
      setAiMsg({ok:true,text:res});
    }).catch(function(e){
      setAiMsg({ok:false,text:(e&&e.message)||"Nie udało się odczytać dokumentu"});
    }).then(function(){setAiBusy(false);});
  }

  return ce("div",{style:S.card},
    ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",marginBottom:12,borderBottom:"1px solid var(--bd3)",paddingBottom:8}},
      "📎 Dokument od dostawcy"),
    ce("input",{ref:inputRef,type:"file",style:{display:"none"},
      accept:"application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.webp,.heic",
      onChange:function(e){var f=e.target.files&&e.target.files[0];e.target.value="";pick(f);}}),
    has
      ? ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",padding:"10px 12px",
          background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:11}},
          ce("span",{style:{fontSize:20}},/^image\//.test((p.pending&&p.pending.type)||(p.saved&&p.saved.type)||"")?"🖼️":"📄"),
          ce("div",{style:{flex:1,minWidth:160}},
            ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},name),
            ce("div",{style:{fontSize:11,color:"var(--t2)"}},
              fmtSize(size)+(p.pending?" — zostanie wgrany po zapisaniu faktury":" — zapisany"))),
          ce(Btn,{size:"sm",variant:"secondary",icon:"👁",disabled:busy,onClick:view},busy?"Otwieram…":"Podgląd"),
          ce(Btn,{size:"sm",variant:"secondary",onClick:function(){inputRef.current&&inputRef.current.click();}},"Zamień"),
          ce(Btn,{size:"sm",variant:"danger",onClick:function(){setErr(null);p.onRemove();}},"Usuń"))
      : ce("div",{
          onClick:function(){inputRef.current&&inputRef.current.click();},
          onDragOver:function(e){e.preventDefault();setDrag(true);},
          onDragLeave:function(){setDrag(false);},
          onDrop:function(e){e.preventDefault();setDrag(false);var f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];pick(f);},
          style:{border:"1.5px dashed "+(drag?"var(--violet)":"var(--bd2)"),borderRadius:11,padding:"20px 14px",textAlign:"center",
            cursor:"pointer",background:drag?"var(--violet-l)":"var(--bg)",color:"var(--t2)",fontSize:13}},
          ce("div",{style:{fontSize:22,marginBottom:4}},"⬆️"),
          ce("div",{style:{fontWeight:600,color:"var(--t1)"}},"Przeciągnij fakturę lub kliknij, aby wybrać plik"),
          ce("div",{style:{fontSize:11,marginTop:4}},"PDF, JPG, PNG, WEBP lub HEIC, do 10 MB — np. faktura zagraniczna albo od firmy spoza KSeF")),
    has&&p.onExtract&&ce("div",{style:{marginTop:10}},
      ce(Btn,{variant:"outline",icon:"\u2728",disabled:aiBusy,onClick:extract},
        aiBusy?"Czytam dokument\u2026":"Odczytaj dane z dokumentu (AI)"),
      ce("span",{style:{fontSize:11,color:"var(--t2)",marginLeft:10}},"Uzupełni numer, daty, dostawcę, walutę i pozycje \u2014 sprawdź przed zapisem.")),
    aiMsg&&ce("div",{style:{marginTop:8,fontSize:12,lineHeight:1.5,whiteSpace:"pre-line",color:aiMsg.ok?"var(--grd)":"var(--red)"}},(aiMsg.ok?"\u2705 ":"\u26A0\uFE0F ")+aiMsg.text),
    err&&ce("div",{style:{marginTop:8,fontSize:12,color:"var(--red)"}},"⚠️ "+err),
    p.hint&&ce("div",{style:{marginTop:8,fontSize:11,color:"var(--t2)",lineHeight:1.5}},p.hint)
  );
}

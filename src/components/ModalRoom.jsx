import React, { useState, useRef, useEffect, Fragment } from 'react';
import { sbApi } from '../lib/supabase.js';
import {
  FABRICS, IMG_FALDA_PLASKA, IMG_FALDA_PODWOJNA, IMG_FALDA_POJEDYNCZA,
  IMG_FALDA_POTROJNA, IMG_FALDA_STUDIO, IMG_JZ_ALUMINIUM, IMG_JZ_BAMBOO,
  IMG_JZ_BASSWOOD, IMG_MODEL_FALDA, IMG_MODEL_TASMA, IMG_MODEL_WAVE,
  IMG_OKNO, IMG_ROLETA_BACK, IMG_ROLETA_CASCADE, IMG_ROLETA_DUO,
  IMG_ROLETA_FRONT, IMG_ROLETA_LANCUSZEK_BIALY, IMG_ROLETA_LANCUSZEK_METALOWY, IMG_ROLETA_PODSZEWKA,
  IMG_ROLETA_PRINT, IMG_ROLETA_RELAX, IMG_ROOM_GABINET, IMG_ROOM_KUCHNIA,
  IMG_ROOM_POKÓJ, IMG_ROOM_SALON, IMG_ROOM_SYPIALNIA, JZ,
  JZALUZJA_MOTORS, JZALUZJA_REMOTES, JZ_LABELS, JZ_ZONES,
  KN, KP, KSLIM, KUNIV,
  LOGO_SRC, PROD_TYPES, RCITY, RDUO,
  REL, ROOM_PRESETS, RS_BASE, RS_C,
  RS_D, RS_E, RS_HEIGHTS, RS_OB_B,
  RS_OB_C, RS_OB_D, RS_PROFIL, RS_SUPP_WIDTHS,
  RS_WIDTHS, SB_STORAGE, WIN_PRESETS, calc,
  getAllFabrics, jzLookup, mg, roundTo10,
  JZ_AL25_COLORS, JZ_AL50_COLORS, JZ_AB35_COLORS, JZ_AB50_COLORS,
  JZ_PW35_COLORS, JZ_PW50_COLORS, JZ_BA27_COLORS, JZ_BA35_COLORS,
  JZ_BA50_COLORS, JZ_BA65_COLORS, JZ_BS50_COLORS,
  PRESTIGE_KOLORY, KD_KOLORY
} from '../constants/data.js';

// Lista kolorów lameli dla danego systemu żaluzji (jt) — ta sama logika co w
// calc()/productDetailText (constants/data.js), zduplikowana tu celowo: to
// tylko wybór listy do selecta w Doradcy wariantów, nie cennik.
function jzColorListForJt(jt){
  if(jt==="al25")return JZ_AL25_COLORS;
  if(jt.indexOf("al")===0)return JZ_AL50_COLORS;
  if(jt==="ab35")return JZ_AB35_COLORS;
  if(jt==="ab50"||jt==="ab65")return JZ_AB50_COLORS;
  if(jt==="pw35")return JZ_PW35_COLORS;
  if(jt==="pw50")return JZ_PW50_COLORS;
  if(jt==="ba27")return JZ_BA27_COLORS;
  if(jt==="ba35")return JZ_BA35_COLORS;
  if(jt==="ba65")return JZ_BA65_COLORS;
  if(jt.indexOf("ba")===0)return JZ_BA50_COLORS;
  if(jt.indexOf("bs")===0)return JZ_BS50_COLORS;
  return null;
}
const ce = React.createElement;

export function ModalRoom(p){
  var ss=useState(null),sel=ss[0],setSel=ss[1];
  var suf=useState(""),suffix=suf[0],setSuffix=suf[1];
  var sn=useState(""),customName=sn[0],setCustomName=sn[1];

  function submit(){
    if(!sel)return;
    var preset=ROOM_PRESETS.find(function(r){return r.key===sel;});
    if(!preset)return;
    var name,img;
    if(sel==="inne"){
      if(!customName.trim())return;
      name=customName.trim();
      img=null;
    } else if(preset.needsSuffix){
      name="Pok\xf3j"+(suffix.trim()?" "+suffix.trim():"");
      img=preset.img||null;
    } else {
      name=preset.label;
      img=preset.img||null;
    }
    p.onOk(name,img);
    p.onClose();
  }

  var canSubmit=sel&&(sel==="inne"?!!customName.trim():true);

  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"1.6rem",width:360,maxWidth:"100%",border:"1px solid var(--bd2)",boxShadow:"0 16px 48px rgba(0,0,0,0.18)"}},
      ce("div",{style:{fontSize:13,fontWeight:600,marginBottom:16,color:"var(--t1)",letterSpacing:"0.02em"}},"Wybierz pomieszczenie"),
      ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:14}},
        ROOM_PRESETS.map(function(preset){
          var isActive=sel===preset.key;
          return ce("div",{
            key:preset.key,
            onClick:function(){setSel(preset.key);setSuffix("");setCustomName("");},
            style:{
              display:"flex",flexDirection:"column",alignItems:"center",gap:6,
              padding:"12px 8px 10px",borderRadius:12,cursor:"pointer",
              border:isActive?"2px solid var(--t1)":"2px solid var(--bd2)",
              background:isActive?"var(--grl)":"var(--bg)",
              transition:"all .15s"
            }},
            preset.img
              ?ce("img",{src:preset.img,style:{width:80,height:80,objectFit:"cover",borderRadius:10}})
              :ce("div",{style:{width:80,height:80,borderRadius:10,background:"var(--bg2)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:26,color:"var(--t2)"}},"+"),
            ce("div",{style:{fontSize:11,fontWeight:600,color:isActive?"var(--t1)":"var(--t2)",textAlign:"center",lineHeight:1.2}},preset.label)
          );
        })
      ),
      sel==="pokoj"?ce("input",{
        autoFocus:true,
        value:suffix,
        onChange:function(ev){setSuffix(ev.target.value);},
        onKeyDown:function(ev){if(ev.key==="Enter")submit();},
        placeholder:"np. Kasi, Piotrusia...",
        style:{width:"100%",padding:"8px 10px",fontSize:13,border:"0.5px solid var(--bd2)",borderRadius:7,marginBottom:12,background:"var(--bg)",color:"var(--t1)",boxSizing:"border-box",display:"block"}
      }):null,
      sel==="inne"?ce("input",{
        autoFocus:true,
        value:customName,
        onChange:function(ev){setCustomName(ev.target.value);},
        onKeyDown:function(ev){if(ev.key==="Enter")submit();},
        placeholder:"Nazwa pomieszczenia...",
        style:{width:"100%",padding:"8px 10px",fontSize:13,border:"0.5px solid var(--bd2)",borderRadius:7,marginBottom:12,background:"var(--bg)",color:"var(--t1)",boxSizing:"border-box",display:"block"}
      }):null,
      ce("div",{style:{display:"flex",gap:8,marginTop:4}},
        ce("button",{
          onClick:submit,
          disabled:!canSubmit,
          style:{flex:1,padding:"9px",borderRadius:7,border:"none",background:canSubmit?"var(--t1)":"var(--bd1)",color:"var(--bg)",fontSize:12,fontWeight:600,cursor:canSubmit?"pointer":"default",letterSpacing:"0.04em"}
        },"DODAJ"),
        ce("button",{onClick:p.onClose,style:{padding:"9px 16px",borderRadius:7,border:"0.5px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:12,cursor:"pointer"}},"Anuluj")
      )
    )
  );
}

// ── MODAL DORADCA WARIANTÓW ─────────────────────────────────────────
// Tworzy kolejny wariant (B/C/...) dla zaznaczonych pomieszczeń CAŁEJ wyceny
// naraz i od razu podmienia w nim jedną konkretną tkaninę zasłon/firan i/lub
// rolet rzymskich — to samo co ręczne "Wariant" + FabPicker w każdym
// pomieszczeniu, tylko zrobione hurtowo w jednym oknie.
export function ModalVariantAdvisor(p){
  var SEL_STYLE={width:"100%",padding:"9px 10px",fontSize:13,border:"1px solid var(--bd2)",borderRadius:7,background:"var(--bg)",color:"var(--t1)",boxSizing:"border-box"};
  var rooms=(p.client&&p.client.rooms)||[];
  var sSel=useState({}),selRooms=sSel[0],setSelRooms=sSel[1];

  var sCurtOn=useState(false),curtOn=sCurtOn[0],setCurtOn=sCurtOn[1];
  var sCurtFrom=useState(""),curtFrom=sCurtFrom[0],setCurtFrom=sCurtFrom[1];
  var sCurtTo=useState(""),curtTo=sCurtTo[0],setCurtTo=sCurtTo[1];

  var sCurtColOn=useState(false),curtColOn=sCurtColOn[0],setCurtColOn=sCurtColOn[1];
  var sCurtColFrom=useState(""),curtColFrom=sCurtColFrom[0],setCurtColFrom=sCurtColFrom[1];
  var sCurtColTo=useState(""),curtColTo=sCurtColTo[0],setCurtColTo=sCurtColTo[1];

  var sModelOn=useState(false),modelOn=sModelOn[0],setModelOn=sModelOn[1];
  var sModelTo=useState("falda"),modelTo=sModelTo[0],setModelTo=sModelTo[1];

  var sMarsOn=useState(false),marsOn=sMarsOn[0],setMarsOn=sMarsOn[1];
  var sMarsTo=useState("150"),marsTo=sMarsTo[0],setMarsTo=sMarsTo[1];

  var sRolOn=useState(false),rolOn=sRolOn[0],setRolOn=sRolOn[1];
  var sRolFrom=useState(""),rolFrom=sRolFrom[0],setRolFrom=sRolFrom[1];
  var sRolTo=useState(""),rolTo=sRolTo[0],setRolTo=sRolTo[1];

  var sRolColOn=useState(false),rolColOn=sRolColOn[0],setRolColOn=sRolColOn[1];
  var sRolColFrom=useState(""),rolColFrom=sRolColFrom[0],setRolColFrom=sRolColFrom[1];
  var sRolColTo=useState(""),rolColTo=sRolColTo[0],setRolColTo=sRolColTo[1];

  var sRolModelOn=useState(false),rolModelOn=sRolModelOn[0],setRolModelOn=sRolModelOn[1];
  var sRolModelTo=useState("relax"),rolModelTo=sRolModelTo[0],setRolModelTo=sRolModelTo[1];

  var sJzOn=useState(false),jzOn=sJzOn[0],setJzOn=sJzOn[1];
  var sJzFromKey=useState(""),jzFromKey=sJzFromKey[0],setJzFromKey=sJzFromKey[1];
  var sJzTo=useState(""),jzTo=sJzTo[0],setJzTo=sJzTo[1];

  var sPrestOn=useState(false),prestOn=sPrestOn[0],setPrestOn=sPrestOn[1];
  var sPrestTo=useState(PRESTIGE_KOLORY[0].v),prestTo=sPrestTo[0],setPrestTo=sPrestTo[1];

  var sKdOn=useState(false),kdOn=sKdOn[0],setKdOn=sKdOn[1];
  var sKdTo=useState(KD_KOLORY[0].id),kdTo=sKdTo[0],setKdTo=sKdTo[1];

  var sBrandOn=useState(false),brandOn=sBrandOn[0],setBrandOn=sBrandOn[1];
  var sBrandTo=useState(""),brandTo=sBrandTo[0],setBrandTo=sBrandTo[1];

  var sKelOn=useState(false),kelOn=sKelOn[0],setKelOn=sKelOn[1];
  var sKelTo=useState("somfy"),kelTo=sKelTo[0],setKelTo=sKelTo[1];

  var sClearMpOn=useState(false),clearMpOn=sClearMpOn[0],setClearMpOn=sClearMpOn[1];

  var allFabrics=getAllFabrics();
  var curtainFabricNames={},roletaFabricNames={},curtainColors={},roletaColors={},jzCombos={};
  rooms.forEach(function(r){
    (r.windows||[]).forEach(function(w){
      (w.products||[]).forEach(function(pr){
        var fn=pr.fabName||pr.fabManName;
        var kol=pr.c&&pr.c.kolor;
        if(pr.type==="zaslona"||pr.type==="firana"){
          if(fn)curtainFabricNames[fn]=true;
          if(kol)curtainColors[kol]=true;
        }else if(pr.type==="roleta"){
          if(fn)roletaFabricNames[fn]=true;
          if(kol)roletaColors[kol]=true;
        }else if(pr.type==="zaluzja"){
          var jt=(pr.c&&pr.c.jt)||"al25";
          var code=pr.c&&pr.c.jzColor;
          if(code){
            var list=jzColorListForJt(jt);
            var colObj=list?list.find(function(x){return x.v===code;}):null;
            var key=jt+"::"+code;
            if(!jzCombos[key])jzCombos[key]={key:key,jt:jt,code:code,label:(JZ_LABELS[jt]||jt)+" — "+(colObj?colObj.l:code)};
          }
        }
      });
    });
  });
  var curtainFromOptions=Object.keys(curtainFabricNames).sort();
  var roletaFromOptions=Object.keys(roletaFabricNames).sort();
  var curtainColorOptions=Object.keys(curtainColors).sort();
  var roletaColorOptions=Object.keys(roletaColors).sort();
  var allFabricNames=allFabrics.map(function(f){return f.name;});
  var jzComboList=Object.keys(jzCombos).map(function(k){return jzCombos[k];}).sort(function(a,b){return a.label.localeCompare(b.label);});
  var jzFromJt=jzFromKey?jzFromKey.split("::")[0]:null;
  var jzToOptions=jzFromJt?(jzColorListForJt(jzFromJt)||[]):[];

  function toggleRoom(id){
    setSelRooms(function(s){var n=Object.assign({},s);n[id]=!n[id];return n;});
  }
  var selectedIds=Object.keys(selRooms).filter(function(id){return selRooms[id];});
  var canSubmit=selectedIds.length>0&&(
    (curtOn&&curtFrom&&curtTo)||
    (curtColOn&&curtColFrom&&curtColTo)||
    (modelOn&&modelTo)||
    (marsOn&&+marsTo>0)||
    (rolOn&&rolFrom&&rolTo)||
    (rolColOn&&rolColFrom&&rolColTo)||
    (rolModelOn&&rolModelTo)||
    (jzOn&&jzFromKey&&jzTo)||
    (prestOn&&prestTo)||
    (kdOn&&kdTo)||
    brandOn||
    (kelOn&&kelTo)||
    clearMpOn
  );

  function submit(){
    if(!canSubmit)return;
    var ops={};
    if(curtOn&&curtFrom&&curtTo){
      var tf=allFabrics.find(function(f){return f.name===curtTo;});
      if(tf)ops.curtainFabric={from:curtFrom,to:tf};
    }
    if(curtColOn&&curtColFrom&&curtColTo)ops.curtainColor={from:curtColFrom,to:curtColTo};
    if(modelOn&&modelTo)ops.curtainModel=modelTo;
    if(marsOn&&+marsTo>0)ops.curtainMars=(+marsTo/100).toFixed(2);
    if(rolOn&&rolFrom&&rolTo){
      var tf2=allFabrics.find(function(f){return f.name===rolTo;});
      if(tf2)ops.roletaFabric={from:rolFrom,to:tf2};
    }
    if(rolColOn&&rolColFrom&&rolColTo)ops.roletaColor={from:rolColFrom,to:rolColTo};
    if(rolModelOn&&rolModelTo)ops.roletaModel=rolModelTo;
    if(jzOn&&jzFromKey&&jzTo)ops.jzColor={jt:jzFromJt,from:jzFromKey.split("::")[1],to:jzTo};
    if(prestOn&&prestTo)ops.prestigeColor=prestTo;
    if(kdOn&&kdTo)ops.kdColor=kdTo;
    if(brandOn)ops.szynaBrand=brandTo;
    if(kelOn&&kelTo)ops.karnElBrand=kelTo;
    if(clearMpOn)ops.clearMp=true;
    p.onApply(selectedIds,ops);
    p.onClose();
  }

  function selInput(value,onChange,options,placeholder){
    return ce("select",{value:value,onChange:function(ev){onChange(ev.target.value);},style:SEL_STYLE},
      ce("option",{value:""},placeholder),
      options.map(function(n){return ce("option",{key:n,value:n},n);})
    );
  }
  function fixedSelect(value,onChange,pairs){
    return ce("select",{value:value,onChange:function(ev){onChange(ev.target.value);},style:SEL_STYLE},
      pairs.map(function(o){return ce("option",{key:o.v,value:o.v},o.l);})
    );
  }
  function txtInput(value,onChange,placeholder){
    return ce("input",{type:"text",value:value,onChange:function(ev){onChange(ev.target.value);},placeholder:placeholder,style:SEL_STYLE});
  }
  function section(title,on,setOn,body){
    return ce("div",{style:{border:"1px solid var(--bd3)",borderRadius:10,padding:"10px 12px",marginBottom:10}},
      ce("label",{style:{display:"flex",alignItems:"center",gap:10,cursor:"pointer",marginBottom:on?10:0}},
        ce("input",{type:"checkbox",checked:on,onChange:function(ev){setOn(ev.target.checked);}}),
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t1)"}},title)
      ),
      on?body:null
    );
  }
  function twoCol(labelA,fieldA,labelB,fieldB){
    return ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}},
      ce("div",null,ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:4}},labelA),fieldA),
      ce("div",null,ce("div",{style:{fontSize:10,color:"var(--t3)",marginBottom:4}},labelB),fieldB)
    );
  }
  function groupTitle(t){
    return ce("div",{style:{fontSize:11,fontWeight:600,color:"var(--t2)",letterSpacing:"0.06em",textTransform:"uppercase",marginBottom:8,marginTop:6}},t);
  }

  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"1.6rem",width:480,maxWidth:"100%",maxHeight:"88vh",overflowY:"auto",border:"1px solid var(--bd2)",boxShadow:"0 16px 48px rgba(0,0,0,0.18)"}},
      ce("div",{style:{fontSize:15,fontWeight:700,marginBottom:4,color:"var(--t1)"}},"🪄 Doradca wariantów"),
      ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:16,lineHeight:1.5}},"Tworzy kolejny wariant dla zaznaczonych pomieszczeń i od razu wprowadza wybrane zmiany."),

      groupTitle("Pomieszczenia"),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:4,marginBottom:18,maxHeight:140,overflowY:"auto",border:"1px solid var(--bd3)",borderRadius:10,padding:8}},
        rooms.map(function(r){
          var lbl=r.name+(r.variantLabel?" — Wariant "+r.variantLabel:"");
          return ce("label",{key:r.id,style:{display:"flex",alignItems:"center",gap:10,padding:"6px 4px",cursor:"pointer",fontSize:13,color:"var(--t1)"}},
            ce("input",{type:"checkbox",checked:!!selRooms[r.id],onChange:function(){toggleRoom(r.id);}}),
            lbl
          );
        })
      ),

      groupTitle("Zasłony / firany"),
      section("Zmień tkaninę",curtOn,setCurtOn,
        twoCol("Z tkaniny",selInput(curtFrom,setCurtFrom,curtainFromOptions,"wybierz"),"Na tkaninę",selInput(curtTo,setCurtTo,allFabricNames,"wybierz"))
      ),
      section("Zmień kolor",curtColOn,setCurtColOn,
        twoCol("Z koloru",selInput(curtColFrom,setCurtColFrom,curtainColorOptions,"wybierz"),"Na kolor",txtInput(curtColTo,setCurtColTo,"np. Ivory White"))
      ),
      section("Zmień model szycia (wszystkie zasłony/firany)",modelOn,setModelOn,
        fixedSelect(modelTo,setModelTo,[{v:"falda",l:"Fałda"},{v:"wave",l:"Zasłona Wave"},{v:"tasma",l:"Taśma marszcząca"}])
      ),
      section("Zmień % marszczenia (wszystkie zasłony/firany)",marsOn,setMarsOn,
        ce("div",{style:{display:"flex",alignItems:"center",gap:8}},
          ce("div",{style:{flex:1}},txtInput(marsTo,setMarsTo,"np. 150")),
          ce("span",{style:{fontSize:13,color:"var(--t2)"}},"%")
        )
      ),

      groupTitle("Rolety rzymskie"),
      section("Zmień tkaninę",rolOn,setRolOn,
        twoCol("Z tkaniny",selInput(rolFrom,setRolFrom,roletaFromOptions,"wybierz"),"Na tkaninę",selInput(rolTo,setRolTo,allFabricNames,"wybierz"))
      ),
      section("Zmień kolor",rolColOn,setRolColOn,
        twoCol("Z koloru",selInput(rolColFrom,setRolColFrom,roletaColorOptions,"wybierz"),"Na kolor",txtInput(rolColTo,setRolColTo,"np. Ecru"))
      ),
      section("Zmień model rolety (wszystkie rolety)",rolModelOn,setRolModelOn,
        fixedSelect(rolModelTo,setRolModelTo,[{v:"relax",l:"Relax"},{v:"print",l:"Print"},{v:"back",l:"Back"},{v:"front",l:"Front"},{v:"cascade",l:"Cascade"},{v:"duo",l:"Duo"}])
      ),

      jzComboList.length?groupTitle("Żaluzje"):null,
      jzComboList.length?section("Zmień kolor lameli",jzOn,setJzOn,
        ce(Fragment,null,
          twoCol(
            "Z koloru",selInput(jzFromKey,function(v){setJzFromKey(v);setJzTo("");},jzComboList.map(function(x){return x.key;}),"wybierz"),
            "Na kolor",jzFromJt?fixedSelect(jzTo,setJzTo,jzToOptions.map(function(x){return {v:x.v,l:x.l};})):ce("div",{style:{fontSize:12,color:"var(--t3)",padding:"9px 0"}},"najpierw wybierz „Z koloru”")
          ),
          ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:4}},"Lista „Z koloru” pokazuje etykietę jako system żaluzji + kolor.")
        )
      ):null,

      groupTitle("Karnisze"),
      section("Zmień kolor systemu Prestige (wszystkie Prestige Round/Square)",prestOn,setPrestOn,
        fixedSelect(prestTo,setPrestTo,PRESTIGE_KOLORY.map(function(k){return {v:k.v,l:k.l};}))
      ),
      section("Zmień kolor karnisza dekoracyjnego (wszystkie)",kdOn,setKdOn,
        fixedSelect(kdTo,setKdTo,KD_KOLORY.map(function(k){return {v:k.id,l:k.label};}))
      ),
      section("Zmień markę Szyny KS (wszystkie Szyny KS)",brandOn,setBrandOn,
        fixedSelect(brandTo,setBrandTo,[{v:"",l:"KS (standard)"},{v:"msigma",l:"mSigma"}])
      ),
      section("Zmień markę karnisza elektrycznego (Premium Line / MD Line / Prestige)",kelOn,setKelOn,
        ce(Fragment,null,
          fixedSelect(kelTo,setKelTo,[{v:"premium",l:"Premium Line (A-OK)"},{v:"somfy",l:"Somfy (MD Line / Prestige Somfy)"}]),
          ce("div",{style:{fontSize:10,color:"var(--t3)",marginTop:6,lineHeight:1.5}},
            "Dotyczy Premium Line / MD Line oraz Prestige Round/Square. Długość, ilość, gięcia, kolor i WAVE zostają. Napęd, piloty, centralka i inne akcesoria wracają do domyślnych dla nowej marki — sprawdź je w karcie produktu. Forest Shuttle bez zmian. Prestige Somfy ma cennik do 10 m.")
        )
      ),

      groupTitle("Inne"),
      section("Wyczyść ręczne nadpisania cen (wszystkie produkty)",clearMpOn,setClearMpOn,
        ce("div",{style:{fontSize:12,color:"var(--t3)"}},"Produkty z ręcznie wpisaną „Własną ceną końcową” wrócą do ceny wyliczonej automatycznie.")
      ),

      ce("div",{style:{display:"flex",gap:8,marginTop:8}},
        ce("button",{onClick:submit,disabled:!canSubmit,
          style:{flex:1,padding:"11px",borderRadius:9,border:"none",background:canSubmit?"var(--t1)":"var(--bd1)",color:"var(--bg)",fontSize:13,fontWeight:600,cursor:canSubmit?"pointer":"default"}
        },"Utwórz wariant"),
        ce("button",{onClick:p.onClose,style:{padding:"11px 18px",borderRadius:9,border:"1px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:13,cursor:"pointer"}},"Anuluj")
      )
    )
  );
}

// ── MODAL WYBORU OKNA ────────────────────────────────────────────────


export function ModalWindow(p){
  var ss=useState(null),sel=ss[0],setSel=ss[1];
  var sn=useState(""),customName=sn[0],setCustomName=sn[1];

  function submit(){
    if(!sel)return;
    var name;
    if(sel==="inne"){
      if(!customName.trim())return;
      name="Okno "+customName.trim();
    } else {
      var preset=WIN_PRESETS.find(function(r){return r.key===sel;});
      name=preset?("Okno "+preset.label):"Okno";
    }
    p.onOk(name);
    p.onClose();
  }

  var canSubmit=sel&&(sel==="inne"?!!customName.trim():true);

  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"1.6rem",width:340,maxWidth:"100%",border:"1px solid var(--bd2)",boxShadow:"0 16px 48px rgba(0,0,0,0.18)"}},
      ce("div",{style:{fontSize:13,fontWeight:600,marginBottom:16,color:"var(--t1)",letterSpacing:"0.02em"}},"Wybierz rodzaj okna"),
      ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:14}},
        WIN_PRESETS.map(function(preset){
          var isActive=sel===preset.key;
          return ce("div",{
            key:preset.key,
            onClick:function(){setSel(preset.key);setCustomName("");},
            style:{
              display:"flex",flexDirection:"column",alignItems:"center",gap:8,
              padding:"16px 8px 12px",borderRadius:12,cursor:"pointer",
              border:isActive?"2px solid var(--t1)":"2px solid var(--bd2)",
              background:isActive?"var(--grl)":"var(--bg)",
              transition:"all .15s"
            }},
            preset.img
              ?ce("img",{src:preset.img,style:{width:72,height:72,objectFit:"cover",borderRadius:8}})
              :null,
            ce("div",{style:{fontSize:12,fontWeight:600,color:isActive?"var(--t1)":"var(--t2)",textAlign:"center"}},
              preset.key==="inne"?"Inne...":preset.label
            )
          );
        })
      ),
      sel==="inne"?ce("input",{
        autoFocus:true,
        value:customName,
        onChange:function(ev){setCustomName(ev.target.value);},
        onKeyDown:function(ev){if(ev.key==="Enter")submit();},
        placeholder:"np. balkonowe, narożne...",
        style:{width:"100%",padding:"8px 10px",fontSize:13,border:"0.5px solid var(--bd2)",borderRadius:7,marginBottom:12,background:"var(--bg)",color:"var(--t1)",boxSizing:"border-box",display:"block"}
      }):null,
      ce("div",{style:{display:"flex",gap:8,marginTop:4}},
        ce("button",{
          onClick:submit,
          disabled:!canSubmit,
          style:{flex:1,padding:"9px",borderRadius:7,border:"none",background:canSubmit?"var(--t1)":"var(--bd1)",color:"var(--bg)",fontSize:12,fontWeight:600,cursor:canSubmit?"pointer":"default",letterSpacing:"0.04em"}
        },"DODAJ"),
        ce("button",{onClick:p.onClose,style:{padding:"9px 16px",borderRadius:7,border:"0.5px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:12,cursor:"pointer"}},"Anuluj")
      )
    )
  );
}

export function ModalConfirmDelete(p){
  // p.itemType: "client"|"room"|"window", p.label, p.onConfirm, p.onClose
  var titles={client:"Usuń klienta",room:"Usuń pomieszczenie",window:"Usuń okno"};
  var subtitles={
    client:"Usunięcie klienta spowoduje trwałe usunięcie wszystkich jego pomieszczeń, okien i produktów.",
    room:"Usunięcie pomieszczenia spowoduje trwałe usunięcie wszystkich jego okien i produktów.",
    window:"Usunięcie okna spowoduje trwałe usunięcie wszystkich przypisanych do niego produktów."
  };
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1200,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"2rem",width:340,maxWidth:"100%",border:"1px solid var(--bd2)",boxShadow:"0 20px 60px rgba(0,0,0,0.22)"}},
      ce("div",{style:{fontSize:28,textAlign:"center",marginBottom:12}},"⚠️"),
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",textAlign:"center",marginBottom:10,lineHeight:1.3}},
        titles[p.itemType]||"Usuń"
      ),
      ce("div",{style:{fontSize:13,color:"var(--t2)",textAlign:"center",lineHeight:1.6,marginBottom:20}},
        "Czy na pewno chcesz usunąć ",
        ce("strong",{style:{color:"var(--t1)"}},"\u201e"+p.label+"\u201d"),
        "?",
        ce("br",null),
        ce("span",{style:{color:"var(--red)",fontWeight:600}},subtitles[p.itemType]),
        ce("br",null),
        ce("span",{style:{color:"var(--red)",fontWeight:600}},"Tej operacji nie można cofnąć.")
      ),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
        ce("button",{
          onClick:p.onConfirm,
          style:{width:"100%",padding:"12px",borderRadius:10,border:"none",background:"var(--red)",color:"var(--bg)",fontSize:13,fontWeight:700,cursor:"pointer",letterSpacing:"0.03em"}
        },"Tak, usuń bezpowrotnie"),
        ce("button",{
          onClick:p.onClose,
          style:{width:"100%",padding:"12px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:13,fontWeight:600,cursor:"pointer"}
        },"Anuluj — zostaw jak jest")
      )
    )
  );
}

export function ModalConfirmRemove(p){
  // p.prodLabel, p.onConfirm, p.onClose
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1200,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"2rem",width:340,maxWidth:"100%",border:"1px solid var(--bd2)",boxShadow:"0 20px 60px rgba(0,0,0,0.22)"}},
      ce("div",{style:{fontSize:28,textAlign:"center",marginBottom:12}},"🗑️"),
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",textAlign:"center",marginBottom:10,lineHeight:1.3}},
        "Usuń produkt"
      ),
      ce("div",{style:{fontSize:13,color:"var(--t2)",textAlign:"center",lineHeight:1.6,marginBottom:20}},
        "Czy na pewno chcesz usunąć produkt ",
        ce("strong",{style:{color:"var(--t1)"}},"\u201e"+p.prodLabel+"\u201d"),
        "?",
        ce("br",null),
        ce("span",{style:{color:"var(--red)",fontWeight:600}},"Wszystkie wpisane dane zostaną bezpowrotnie usunięte.")
      ),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
        ce("button",{
          onClick:function(){p.onConfirm();p.onClose();},
          style:{width:"100%",padding:"12px",borderRadius:10,border:"none",background:"var(--red)",color:"var(--bg)",fontSize:13,fontWeight:700,cursor:"pointer",letterSpacing:"0.03em"}
        },"Tak, usuń produkt"),
        ce("button",{
          onClick:p.onClose,
          style:{width:"100%",padding:"12px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:13,fontWeight:600,cursor:"pointer"}
        },"Anuluj — zostaw jak jest")
      )
    )
  );
}

export function ModalConfirmTypeChange(p){
  // p.fromLabel, p.toLabel, p.onConfirm, p.onClose, [p.onKeepDims, p.keepDimsInfo]
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1200,padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"2rem",width:340,maxWidth:"100%",border:"1px solid var(--bd2)",boxShadow:"0 20px 60px rgba(0,0,0,0.22)"}},
      ce("div",{style:{fontSize:28,textAlign:"center",marginBottom:12}},"⚠️"),
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",textAlign:"center",marginBottom:10,lineHeight:1.3}},
        "Zmiana typu produktu"
      ),
      ce("div",{style:{fontSize:13,color:"var(--t2)",textAlign:"center",lineHeight:1.6,marginBottom:20}},
        "Czy na pewno chcesz zmienić typ z ",
        ce("strong",{style:{color:"var(--t1)"}},"\u201e"+p.fromLabel+"\u201d"),
        " na ",
        ce("strong",{style:{color:"var(--t1)"}},"\u201e"+p.toLabel+"\u201d"),
        "?",
        ce("br",null),
        ce("span",{style:{color:"var(--red)",fontWeight:600}},p.onKeepDims?"Pozostałe wpisane dane (tkanina, model, opcje) zostaną usunięte.":"Wszystkie wpisane dane zostaną bezpowrotnie usunięte.")
      ),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
        p.onKeepDims?ce("button",{
          onClick:function(){p.onKeepDims();p.onClose();},
          style:{width:"100%",padding:"12px",borderRadius:10,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:13,fontWeight:700,cursor:"pointer",letterSpacing:"0.03em"}
        },
          ce("span",null,"Zmień, zachowując wymiary"),
          p.keepDimsInfo?ce("span",{style:{display:"block",fontSize:11,fontWeight:400,opacity:0.8,marginTop:2}},p.keepDimsInfo):null
        ):null,
        ce("button",{
          onClick:function(){p.onConfirm();p.onClose();},
          style:{width:"100%",padding:"12px",borderRadius:10,border:"none",background:"var(--red)",color:"var(--bg)",fontSize:13,fontWeight:700,cursor:"pointer",letterSpacing:"0.03em"}
        },"Tak, zmień i wyczyść dane"),
        ce("button",{
          onClick:p.onClose,
          style:{width:"100%",padding:"12px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:13,fontWeight:600,cursor:"pointer"}
        },"Anuluj — zostaw jak jest")
      )
    )
  );
}

export function ModalSimple(p){
  var ns=useState(""),name=ns[0],setName=ns[1];
  function submit(){if(!name.trim())return;p.onOk(name.trim());p.onClose();}
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.4)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:999}},
    ce("div",{style:{background:"var(--bg)",borderRadius:16,padding:"1.8rem",width:320,border:"1px solid var(--bd2)",boxShadow:"0 12px 40px rgba(0,0,0,0.15)"}},
      ce("div",{style:{fontSize:13,fontWeight:600,marginBottom:12,color:"var(--t1)",letterSpacing:"0.02em"}},p.title),
      ce("input",{autoFocus:true,value:name,onChange:function(ev){setName(ev.target.value);},onKeyDown:function(ev){if(ev.key==="Enter")submit();},placeholder:p.placeholder,style:{width:"100%",padding:"7px 10px",fontSize:13,border:"0.5px solid var(--bd2)",borderRadius:7,marginBottom:12,background:"var(--bg)",color:"var(--t1)",boxSizing:"border-box",display:"block"}}),
      ce("div",{style:{display:"flex",gap:8}},
        ce("button",{onClick:submit,style:{flex:1,padding:"8px",borderRadius:7,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:12,fontWeight:600,cursor:"pointer",letterSpacing:"0.04em"}},"DODAJ"),
        ce("button",{onClick:p.onClose,style:{padding:"8px 14px",borderRadius:7,border:"0.5px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:12,cursor:"pointer"}},"Anuluj")
      )
    )
  );
}



// ── ROLLER BLIND IMAGES (base64) ──────────────────────────────
// ── CURTAIN MODEL & FOLD TYPE IMAGES (base64) ──────────────────────
// ── PRODUCT CARD ───────────────────────────────────────────────────────────


// Kopiowanie produktu do innego pomieszczenia (lub okna) tego samego klienta.
// p.rooms: pokoje klienta, p.curRoomId, p.curWinId, p.onPick(roomId,winId|null), p.onClose
export function ModalCopyProduct(p){
  var rooms=p.rooms||[];
  var btn={width:"100%",textAlign:"left",padding:"12px 14px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"var(--bg2)",color:"var(--t1)",fontSize:14,fontWeight:600,cursor:"pointer"};
  return ce("div",{onClick:p.onClose,style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.55)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1200,padding:"16px"}},
    ce("div",{onClick:function(ev){ev.stopPropagation();},style:{background:"var(--bg)",borderRadius:18,padding:"1.5rem",width:380,maxWidth:"100%",maxHeight:"85vh",overflowY:"auto",border:"1px solid var(--bd2)",boxShadow:"0 20px 60px rgba(0,0,0,0.22)"}},
      ce("div",{style:{fontSize:16,fontWeight:700,color:"var(--t1)",marginBottom:4}},"Kopiuj do pomieszczenia"),
      ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:14,lineHeight:1.4}},"Produkt trafi na koniec wybranego pomieszczenia wraz z wymiarami, tkaniną i ustawieniami."),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
        rooms.map(function(r){
          var wins=r.windows||[];
          var multi=wins.length>1;
          return ce("div",{key:r.id,style:{display:"flex",flexDirection:"column",gap:6}},
            multi?ce("div",{style:{fontSize:11,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)",marginTop:4}},r.name):null,
            multi?wins.map(function(w,i){
              return ce("button",{key:w.id,onClick:function(){p.onPick(r.id,w.id);},style:btn},(w.name||("Okno "+(i+1)))+((r.id===p.curRoomId&&w.id===p.curWinId)?" (to samo)":""));
            }):ce("button",{onClick:function(){p.onPick(r.id,wins[0]?wins[0].id:null);},style:btn},r.name+(r.id===p.curRoomId?" (to samo)":""))
          );
        })
      ),
      ce("button",{onClick:p.onClose,style:{width:"100%",marginTop:14,padding:"12px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:13,fontWeight:600,cursor:"pointer"}},"Anuluj")
    )
  );
}

import React, { useState, useEffect } from 'react';
import { sbApi } from '../lib/supabase.js';
import { S, Btn, Pill, Panel, Group, PageHeader, FilterMenu, FilterTag } from './ui.jsx';
import SenderSignature from './SenderSignature.jsx';
import { auditContacts } from '../lib/contactAudit.js';
import { findDuplicateGroups, suggestKeeper, buildMergedContact } from '../lib/contactMerge.js';
import { CONTACT_KINDS, CONTACT_TYPES, PERSON_ROLES, normType, typeInfo, personRoleLabel, contactPersons } from '../lib/contactTypes.js';
const ce = React.createElement;

// ── Helpers ──────────────────────────────────────────────────────────────────
function todayISO(){ return new Date().toISOString().slice(0,10); }
function fmtPLN(n){ return (Number(n)||0).toLocaleString("pl-PL",{minimumFractionDigits:2,maximumFractionDigits:2})+" zł"; }
function vatLabel(v){ return Number(v)===-1?"zw":(String(v)+"%"); }
// Wyszukiwanie bez wielkości liter i polskich znaków ("lodz" znajdzie "Łódź")
function fold(t){
  return String(t||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/ł/g,"l");
}
function digits(t){ return String(t||"").replace(/\D/g,""); }
function kindLabel(k){ return k==="osoba"?"Osoba prywatna":"Firma"; }
function fullAddr(c){
  return [c.street, [c.postal,c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

var inp = Object.assign({}, S.input, S.inputSm);

function field(label, node, style){
  return ce("div",{style:style||null}, ce("label",{style:S.label},label), node);
}
function TypeBadge(p){
  var t=typeInfo(p.role);
  return ce("span",{style:{display:"inline-block",fontSize:11,fontWeight:700,padding:"2px 9px",borderRadius:20,background:t.bg,color:t.color,whiteSpace:"nowrap"}}, t.label);
}
function Overlay(p){
  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.38)",zIndex:p.z||1000,display:"flex",alignItems:"center",justifyContent:"center",padding:16},onClick:p.onClose},
    ce("div",{onClick:function(e){e.stopPropagation();},style:{background:"var(--bg)",borderRadius:18,padding:"22px 22px 20px",width:"100%",maxWidth:p.maxWidth||600,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 20px 60px rgba(0,0,0,0.20)"}},
      React.Children.toArray(p.children)));
}
function ModalHead(p){
  return ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,marginBottom:16}},
    ce("div",{style:{minWidth:0}}, p.children),
    ce("button",{type:"button",onClick:p.onClose,"aria-label":"Zamknij",style:{border:"none",background:"none",cursor:"pointer",fontSize:22,lineHeight:1,color:"var(--t2)"}},"×"));
}
function ErrBox(p){
  return p.text?ce("div",{style:{background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:11,padding:"10px 12px",fontSize:12,color:"var(--red)",marginBottom:12}}, p.text):null;
}

// ── Modal dodaj/edytuj kontakt ───────────────────────────────────────────────
function ModalContact(p){
  var isNew = !p.contact || !p.contact.id;
  var d = p.contact || {};
  var s;
  s=useState(d.kind||"firma");                    var kind=s[0], setKind=s[1];
  s=useState(d.id?normType(d.role):"klient");     var role=s[0], setRole=s[1];
  s=useState(d.name||"");                          var name=s[0], setName=s[1];
  s=useState(contactPersons(d).map(function(x){return Object.assign({name:"",role:"przedstawiciel",email:"",phone:""},x);})); var persons=s[0], setPersons=s[1];
  s=useState(d.nip||"");                           var nip=s[0], setNip=s[1];
  s=useState(d.regon||"");                         var regon=s[0], setRegon=s[1];
  s=useState(d.street||"");                        var street=s[0], setStreet=s[1];
  s=useState(d.postal||"");                        var postal=s[0], setPostal=s[1];
  s=useState(d.city||"");                          var city=s[0], setCity=s[1];
  s=useState(d.email||"");                         var email=s[0], setEmail=s[1];
  s=useState(d.phone||"");                         var phone=s[0], setPhone=s[1];
  s=useState(d.bank||"");                          var bank=s[0], setBank=s[1];
  s=useState(d.default_vat!=null?String(d.default_vat):"23"); var dvat=s[0], setDvat=s[1];
  s=useState(d.default_payment_days!=null?String(d.default_payment_days):"14"); var ddays=s[0], setDdays=s[1];
  s=useState((d.tags||[]).join(", "));            var tags=s[0], setTags=s[1];
  s=useState(d.notes||"");                         var notes=s[0], setNotes=s[1];
  s=useState(false);                               var busy=s[0], setBusy=s[1];
  s=useState(null);                                var err=s[0], setErr=s[1];
  s=useState(false);                               var nipLoading=s[0], setNipLoading=s[1];

  function applyAddr(str){
    // Adres może nie mieć przecinka między ulicą a kodem — miejscowości bez nazwy
    // ulicy Biała Lista zwraca jako samo "00-000 Miasto". Szukamy kodu pocztowego
    // w dowolnym miejscu ciągu zamiast zakładać przecinek.
    var adr=str||"";
    var pm=adr.match(/(\d{2}-\d{3})\s*,?\s*(.*)$/);
    if(pm){
      setStreet(adr.slice(0,pm.index).replace(/,\s*$/,"").trim());
      setPostal(pm[1]);
      setCity(pm[2].trim());
    } else if(adr){ setStreet(adr); }
  }
  // NIP lookup: GUS (/api/gus) → fallback Biała Lista VAT
  function lookupNip(){
    var n=(nip||"").replace(/[\s\-]/g,"");
    if(n.length<10){ setErr("NIP musi mieć 10 cyfr"); return; }
    setNipLoading(true); setErr(null);
    fetch("/api/gus?nip="+n)
      .then(function(r){return r.json().then(function(j){return {ok:r.ok,d:j};});})
      .then(function(res){
        var g=res.d||{};
        if(res.ok&&g.name){
          setName(g.name);
          if(g.street)setStreet(g.street);
          if(g.postal)setPostal(g.postal);
          if(g.city)setCity(g.city);
          setNipLoading(false); return;
        }
        lookupNipWL(n);
      })
      .catch(function(){ lookupNipWL(n); });
  }
  function lookupNipWL(n){
    fetch("https://wl-api.mf.gov.pl/api/search/nip/"+n+"?date="+todayISO())
      .then(function(r){return r.json();})
      .then(function(j){
        var sub=j&&j.result&&j.result.subject;
        if(!sub){ setErr("Nie znaleziono podmiotu dla NIP: "+n); return; }
        setName(sub.name||name);
        if(sub.regon)setRegon(sub.regon);
        applyAddr(sub.workingAddress||sub.residenceAddress||"");
        var accs=sub.accountNumbers||[];
        if(accs.length&&!bank)setBank(accs[0]);
      })
      .catch(function(){ setErr("Błąd połączenia z GUS i Białą Listą"); })
      .finally(function(){ setNipLoading(false); });
  }

  function setPerson(i,key,val){
    setPersons(persons.map(function(x,j){ if(j!==i)return x; var o=Object.assign({},x); o[key]=val; return o; }));
  }
  function addPerson(){ setPersons(persons.concat([{name:"",role:"przedstawiciel",email:"",phone:""}])); }
  function removePerson(i){ setPersons(persons.filter(function(x,j){return j!==i;})); }

  function save(){
    if(!name.trim()){ setErr(kind==="osoba"?"Podaj imię i nazwisko":"Podaj nazwę firmy"); return; }
    setBusy(true); setErr(null);
    var cleanPersons=persons.map(function(x){
      return {name:(x.name||"").trim(), role:x.role||"przedstawiciel", email:(x.email||"").trim(), phone:(x.phone||"").trim()};
    }).filter(function(x){ return x.name||x.email||x.phone; });
    var payload={
      kind:kind, role:role, name:name.trim(), persons:cleanPersons,
      nip:(nip||"").trim(), regon:(regon||"").trim(),
      street:street.trim(), postal:postal.trim(), city:city.trim(),
      email:email.trim(), phone:phone.trim(), bank:bank.trim(),
      default_vat: dvat==="zw"?-1:(parseFloat(dvat)||0),
      default_payment_days: parseInt(ddays,10)||0,
      tags: tags.split(",").map(function(t){return t.trim();}).filter(Boolean),
      notes: notes.trim()
    };
    var prom=isNew?sbApi.addContact(payload):sbApi.updateContact(p.contact.id,payload);
    prom.then(function(){
        // Nowy kontakt nie ma jeszcze powiązanych wycen — synchronizacja
        // dotyczy tylko edycji istniejącego.
        if(!isNew){
          return sbApi.syncContactToQuotes(p.contact.id,{
            name:payload.name, addr:payload.street, postal:payload.postal,
            city:payload.city, phone:payload.phone, email:payload.email
          });
        }
      })
      .then(function(){ p.onSave(); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd zapisu"); setBusy(false); });
  }

  function pills(val,setter,opts){
    return ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap"}},
      opts.map(function(o){
        return ce(Pill,{key:o.id,small:true,label:o.label,active:val===o.id,onClick:function(){setter(o.id);}});
      }));
  }

  return ce(Overlay,{onClose:p.onClose,maxWidth:620},
    ce(ModalHead,{onClose:p.onClose},
      ce("div",{style:{fontSize:16,fontWeight:700}}, isNew?"Nowy kontakt":"Edytuj kontakt")),
    ce(ErrBox,{text:err}),

    ce(Group,{title:"Rodzaj i typ",flat:true},
      field("Rodzaj", pills(kind,setKind,CONTACT_KINDS)),
      field("Typ", pills(role,setRole,CONTACT_TYPES))
    ),

    ce(Group,{title:kind==="osoba"?"Osoba":"Firma",flat:true},
      field("NIP",
        ce("div",{style:{display:"flex",gap:8}},
          ce("input",{value:nip,onChange:function(e){setNip(e.target.value);},placeholder:"0000000000",style:Object.assign({},inp,{flex:1}),
            onKeyDown:function(e){if(e.key==="Enter")lookupNip();}}),
          ce(Btn,{variant:"outline",size:"sm",onClick:lookupNip,disabled:nipLoading}, nipLoading?"Pobieram…":"Pobierz z GUS"))),
      field(kind==="osoba"?"Imię i nazwisko":"Nazwa firmy",
        ce("input",{value:name,onChange:function(e){setName(e.target.value);},placeholder:kind==="osoba"?"Imię i nazwisko":"Nazwa firmy",style:inp})),
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12}},
        field("E-mail", ce("input",{value:email,onChange:function(e){setEmail(e.target.value);},style:inp})),
        field("Telefon", ce("input",{value:phone,onChange:function(e){setPhone(e.target.value);},style:inp}))),
      field("Ulica i numer", ce("input",{value:street,onChange:function(e){setStreet(e.target.value);},style:inp})),
      ce("div",{style:{display:"grid",gridTemplateColumns:"130px 1fr",gap:12}},
        field("Kod pocztowy", ce("input",{value:postal,onChange:function(e){setPostal(e.target.value);},placeholder:"00-000",style:inp})),
        field("Miasto", ce("input",{value:city,onChange:function(e){setCity(e.target.value);},style:inp}))),
      field("Notatka", ce("textarea",{value:notes,onChange:function(e){setNotes(e.target.value);},rows:3,style:Object.assign({},inp,{resize:"vertical"})}))
    ),

    ce(Group,{title:"Osoby kontaktowe",flat:true},
      persons.length===0?ce("div",{style:{fontSize:12,color:"var(--t2)"}},"Brak osób kontaktowych. Dodaj przedstawiciela, biuro lub dział zamówień."):null,
      persons.map(function(x,i){
        return ce("div",{key:i,style:{background:"var(--bg)",border:"1px solid var(--bd3)",borderRadius:11,padding:"10px 12px",display:"flex",flexDirection:"column",gap:8}},
          ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 150px",gap:8}},
            ce("input",{value:x.name,onChange:function(e){setPerson(i,"name",e.target.value);},placeholder:"Imię i nazwisko",style:inp,"aria-label":"Osoba kontaktowa"}),
            ce("select",{value:x.role,onChange:function(e){setPerson(i,"role",e.target.value);},style:inp,"aria-label":"Rola"},
              PERSON_ROLES.map(function(r){return ce("option",{key:r.id,value:r.id},r.label);}))),
          ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr auto",gap:8,alignItems:"center"}},
            ce("input",{value:x.email,onChange:function(e){setPerson(i,"email",e.target.value);},placeholder:"E-mail",style:inp,"aria-label":"E-mail osoby"}),
            ce("input",{value:x.phone,onChange:function(e){setPerson(i,"phone",e.target.value);},placeholder:"Telefon",style:inp,"aria-label":"Telefon osoby"}),
            ce(Btn,{variant:"ghost",size:"sm",onClick:function(){removePerson(i);},title:"Usuń osobę"},"×")));
      }),
      ce("div",null, ce(Btn,{variant:"outline",size:"sm",onClick:addPerson},"+ Dodaj osobę"))
    ),

    ce(Group,{title:"Faktury i rozliczenia",flat:true},
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12}},
        field("REGON", ce("input",{value:regon,onChange:function(e){setRegon(e.target.value);},style:inp})),
        field("Numer konta (IBAN)", ce("input",{value:bank,onChange:function(e){setBank(e.target.value);},style:inp}))),
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:12}},
        field("Domyślny VAT",
          ce("select",{value:dvat,onChange:function(e){setDvat(e.target.value);},style:inp},
            ["23","8","5","0","zw"].map(function(v){return ce("option",{key:v,value:v},v==="zw"?"zw":v+"%");}))),
        field("Termin płatności (dni)", ce("input",{type:"number",value:ddays,onChange:function(e){setDdays(e.target.value);},style:inp}))),
      field("Tagi (po przecinku)", ce("input",{value:tags,onChange:function(e){setTags(e.target.value);},placeholder:"np. VIP, hurt, montaż",style:inp}))
    ),

    ce("div",{style:{display:"flex",gap:10,marginTop:4}},
      ce(Btn,{variant:"secondary",style:{flex:1},onClick:p.onClose},"Anuluj"),
      ce(Btn,{variant:"primary",style:{flex:1},onClick:save,disabled:busy}, busy?"Zapisuję…":"Zapisz"))
  );
}

// ── Karta kontaktu (dane + osoby + historia wycen/faktur + saldo) ────────────
function ContactDetail(p){
  var c=p.contact;
  var s;
  s=useState([]); var quotes=s[0], setQuotes=s[1];
  s=useState([]); var invoices=s[0], setInvoices=s[1];
  s=useState(true); var loading=s[0], setLoading=s[1];

  useEffect(function(){
    setLoading(true);
    Promise.all([
      sbApi.getContactQuotes(c.id).catch(function(){return [];}),
      sbApi.getContactInvoices(c.id).catch(function(){return [];})
    ]).then(function(res){
      setQuotes(res[0]||[]); setInvoices(res[1]||[]); setLoading(false);
    });
  },[c.id]);

  // Obrót = suma brutto faktur sprzedażowych; Saldo = suma brutto niezapłaconych sprzedażowych
  var sales=invoices.filter(function(i){ return (i.direction||"sprzedaz")!=="zakup"; });
  var turnover=sales.reduce(function(a,i){return a+(Number(i.total_gross)||0);},0);
  var saldo=sales.filter(function(i){return i.payment_status!=="paid";})
    .reduce(function(a,i){return a+((Number(i.total_gross)||0)-(Number(i.paid_amount)||0));},0);

  var persons=contactPersons(c);
  var linkSt={color:"var(--violet-dark)",textDecoration:"none"};
  // Adresy, od których szukamy stopki w skrzynce: e-mail kontaktu + e-maile osób kontaktowych (maks. 3)
  var sigEmails=[];
  [c.email].concat(persons.map(function(x){return x.email;})).forEach(function(e){
    e=String(e||"").trim().toLowerCase();
    if(e&&sigEmails.indexOf(e)===-1&&sigEmails.length<3)sigEmails.push(e);
  });

  function row(label,val){ return val?ce("div",{style:{display:"flex",gap:8,fontSize:13,marginBottom:4}},
    ce("span",{style:{color:"var(--t2)",minWidth:110,flexShrink:0}},label), ce("span",{style:{color:"var(--t1)",overflowWrap:"anywhere"}},val)):null; }
  function sumBox(label,val,color,bg){
    return ce("div",{style:{background:bg,borderRadius:12,padding:"12px 14px"}},
      ce("div",{style:Object.assign({},S.label,{marginBottom:3})},label),
      ce("div",{style:{fontSize:18,fontWeight:800,color:color}}, val));
  }

  return ce(Overlay,{onClose:p.onClose,maxWidth:660},
    ce(ModalHead,{onClose:p.onClose},
      ce("div",{style:{fontSize:18,fontWeight:700,marginBottom:6}}, c.name||"—"),
      ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
        ce(TypeBadge,{role:c.role}),
        ce("span",{style:{fontSize:11,fontWeight:700,padding:"2px 9px",borderRadius:20,background:"var(--bg2)",color:"var(--t2)"}}, kindLabel(c.kind)))),

    ce("div",{style:Object.assign({},S.card,{marginBottom:14})},
      row("NIP", c.nip),
      row("REGON", c.regon),
      row("Adres", fullAddr(c)),
      c.email?row("E-mail", ce("a",{href:"mailto:"+c.email,style:linkSt},c.email)):null,
      c.phone?row("Telefon", ce("a",{href:"tel:"+c.phone.replace(/\s/g,""),style:linkSt},c.phone)):null,
      row("Konto", c.bank),
      row("Domyślny VAT", vatLabel(c.default_vat)),
      row("Termin płatności", (c.default_payment_days||0)+" dni"),
      (c.tags&&c.tags.length)?row("Tagi", c.tags.join(", ")):null,
      c.notes?row("Notatka", c.notes):null
    ),

    persons.length?ce("div",{style:{marginBottom:14}},
      ce("div",{style:S.label},"Osoby kontaktowe ("+persons.length+")"),
      persons.map(function(x,i){
        return ce("div",{key:i,style:{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap",fontSize:13,padding:"7px 0",borderBottom:"1px solid var(--bd2)"}},
          ce("span",null, ce("b",null,x.name||"—"), personRoleLabel(x.role)?ce("span",{style:{color:"var(--t2)"}}," · "+personRoleLabel(x.role)):null),
          ce("span",{style:{color:"var(--t2)"}},
            x.email?ce("a",{href:"mailto:"+x.email,style:linkSt},x.email):null,
            x.email&&x.phone?"  ·  ":null,
            x.phone?ce("a",{href:"tel:"+x.phone.replace(/\s/g,""),style:linkSt},x.phone):null));
      })):null,

    sigEmails.map(function(e,i){
      return ce(SenderSignature,{key:e,email:e,who:sigEmails.length>1?(i===0&&c.email?c.name||e:e):null,
        contact:(i===0&&c.email)?c:null,
        onApply:(i===0&&c.email)?function(patch){
          return sbApi.updateContact(c.id,patch).then(function(rows){ p.onChanged&&p.onChanged((Array.isArray(rows)?rows[0]:rows)||Object.assign({},c,patch)); });
        }:null});
    }),

    ce("div",{style:{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:16}},
      sumBox("Obrót (faktury sprzedaż)", fmtPLN(turnover), "var(--violet-dark)", "var(--violet-l)"),
      sumBox("Do zapłaty (saldo)", fmtPLN(saldo), saldo>0?"var(--red)":"var(--gr)", saldo>0?"var(--red-l)":"rgba(5,150,105,0.10)")),

    loading?ce("div",{style:{fontSize:13,color:"var(--t2)",padding:"8px 0"}},"Ładuję historię…"):
    ce("div",null,
      ce("div",{style:S.label}, "Wyceny ("+quotes.length+")"),
      quotes.length?ce("div",{style:{marginBottom:14}}, quotes.slice(0,15).map(function(q){
        return ce("div",{key:q.id,style:{display:"flex",justifyContent:"space-between",fontSize:13,padding:"6px 0",borderBottom:"1px solid var(--bd2)"}},
          ce("span",null,q.name||"Wycena #"+q.id),
          ce("span",{style:{color:"var(--t2)"}}, (q.status||"")+(q.created_at?" · "+String(q.created_at).slice(0,10):"")));
      })):ce("div",{style:{fontSize:12,color:"var(--t2)",marginBottom:14}},"Brak powiązanych wycen."),

      ce("div",{style:S.label}, "Faktury ("+invoices.length+")"),
      invoices.length?ce("div",null, invoices.slice(0,20).map(function(i){
        var paid=i.payment_status==="paid";
        return ce("div",{key:i.id,style:{display:"flex",justifyContent:"space-between",fontSize:13,padding:"6px 0",borderBottom:"1px solid var(--bd2)"}},
          ce("span",null, (i.number||"(bez numeru)")+" · "+(i.issue_date||"")),
          ce("span",{style:{color:paid?"var(--gr)":"var(--t1)",fontWeight:600}}, fmtPLN(i.total_gross)+(paid?" ✓":"")));
      })):ce("div",{style:{fontSize:12,color:"var(--t2)"}},"Brak powiązanych faktur.")
    ),

    ce("div",{style:{display:"flex",gap:10,marginTop:18}},
      ce(Btn,{variant:"primary",style:{flex:1},onClick:function(){p.onEdit(c);}},"Edytuj"),
      ce(Btn,{variant:"danger",onClick:function(){p.onDelete(c);}},"Usuń"))
  );
}

// ── Wiersz listy ─────────────────────────────────────────────────────────────
function stop(e){ e.stopPropagation(); }
function ContactRow(p){
  var c=p.contact;
  var persons=contactPersons(c);
  var linkSt={color:"var(--t1)",textDecoration:"none"};
  var dim={color:"var(--t2)"};
  return ce("div",{className:"pd-crow",onClick:p.onOpen,role:"button",tabIndex:0,
    onKeyDown:function(e){ if(e.key==="Enter")p.onOpen(); }},
    // Nazwa firmy + rodzaj/typ
    ce("div",{"data-l":"Nazwa"},
      ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",overflowWrap:"anywhere"}}, c.name||"—"),
      ce("div",{style:{display:"flex",gap:5,flexWrap:"wrap",marginTop:4}},
        ce(TypeBadge,{role:c.role}),
        c.kind==="osoba"?ce("span",{style:{fontSize:11,fontWeight:700,padding:"2px 9px",borderRadius:20,background:"var(--bg2)",color:"var(--t2)"}},"Osoba prywatna"):null)),
    // Osoba kontaktowa : rola
    ce("div",{"data-l":"Osoba kontaktowa",style:{fontSize:13}},
      persons.length?persons.map(function(x,i){
        return ce("div",{key:i,style:{marginBottom:2}},
          ce("span",{style:{fontWeight:600,color:"var(--t1)"}},x.name||"—"),
          personRoleLabel(x.role)?ce("span",{style:dim}," : "+personRoleLabel(x.role).toLowerCase()):null);
      }):ce("span",{style:dim},"—")),
    // Mail, telefon (firmowy + osób kontaktowych)
    ce("div",{"data-l":"Mail, telefon",style:{fontSize:13,overflowWrap:"anywhere"}},
      c.email?ce("div",null,ce("a",{href:"mailto:"+c.email,onClick:stop,style:linkSt},c.email)):null,
      c.phone?ce("div",null,ce("a",{href:"tel:"+c.phone.replace(/\s/g,""),onClick:stop,style:linkSt},c.phone)):null,
      persons.filter(function(x){return x.email||x.phone;}).map(function(x,i){
        var first=String(x.name||"").split(/\s+/)[0];
        return ce("div",{key:i,style:{fontSize:12,color:"var(--t2)",marginTop:2}},
          first?first+": ":null,
          x.email?ce("a",{href:"mailto:"+x.email,onClick:stop,style:{color:"inherit",textDecoration:"none"}},x.email):null,
          x.email&&x.phone?" · ":null,
          x.phone?ce("a",{href:"tel:"+x.phone.replace(/\s/g,""),onClick:stop,style:{color:"inherit",textDecoration:"none"}},x.phone):null);
      }),
      (!c.email&&!c.phone&&!persons.some(function(x){return x.email||x.phone;}))?ce("span",{style:dim},"—"):null),
    // Adres
    ce("div",{"data-l":"Adres",style:{fontSize:13,color:fullAddr(c)?"var(--t1)":"var(--t2)"}},
      c.street?ce("div",null,c.street):null,
      (c.postal||c.city)?ce("div",null,[c.postal,c.city].filter(Boolean).join(" ")):null,
      !fullAddr(c)?"—":null),
    // NIP
    ce("div",{"data-l":"NIP",style:{fontSize:13,color:c.nip?"var(--t1)":"var(--t2)",whiteSpace:"nowrap"}}, c.nip||"—"),
    // Notatka
    ce("div",{"data-l":"Notatka",style:{fontSize:12,color:"var(--t2)",overflowWrap:"anywhere",display:"-webkit-box",WebkitLineClamp:3,WebkitBoxOrient:"vertical",overflow:"hidden"}}, c.notes||"—"),
    // Akcje
    ce("div",{className:"pd-crow-act",onClick:stop},
      ce(Btn,{variant:"ghost",size:"sm",title:"Edytuj","aria-label":"Edytuj",onClick:p.onEdit},"✎"))
  );
}

// ── Uzupełnianie wybrakowanych kontaktów ─────────────────────────────────────
function ModalAudit(p){
  var s;
  s=useState(null);   var audit=s[0], setAudit=s[1];       // null = liczę
  s=useState({});     var off=s[0], setOff=s[1];           // id -> true (odznaczone)
  s=useState(false);  var busy=s[0], setBusy=s[1];
  s=useState(null);   var err=s[0], setErr=s[1];
  s=useState(null);   var done=s[0], setDone=s[1];

  useEffect(function(){
    sbApi.getLinkedClientsLite()
      .then(function(cl){ setAudit(auditContacts(p.contacts,cl||[])); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd odczytu wycen"); setAudit({proposals:[],incomplete:[]}); });
  // eslint-disable-next-line
  },[]);

  var chosen=audit?audit.proposals.filter(function(x){return !off[x.contact.id];}):[];

  function apply(){
    setBusy(true); setErr(null);
    var ok=0;
    // po kolei — przy błędzie wiemy, ile już zapisano
    chosen.reduce(function(prev,x){
      return prev.then(function(){ return sbApi.updateContact(x.contact.id,x.patch).then(function(){ok++;}); });
    },Promise.resolve())
      .then(function(){ setDone(ok); setBusy(false); p.onChanged(); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd zapisu (zapisano "+ok+")"); setBusy(false); p.onChanged(); });
  }

  return ce(Overlay,{onClose:p.onClose,maxWidth:700},
    ce(ModalHead,{onClose:p.onClose},
      ce("div",{style:{fontSize:16,fontWeight:700}},"Uzupełnij braki w kontaktach"),
      ce("div",{style:{fontSize:12,color:"var(--t2)",marginTop:4}},
        "Dane biorę z powiązanych wycen tego samego kontaktu. Uzupełniam tylko puste pola i dopełniam samo imię do imienia i nazwiska — niczego wypełnionego nie nadpisuję.")),
    ce(ErrBox,{text:err}),
    done!==null?ce("div",{style:{fontSize:13,color:"var(--gr)",fontWeight:600,marginBottom:12}},"✓ Uzupełniono kontaktów: "+done):null,
    !audit?ce("div",{style:{fontSize:14,color:"var(--t2)",padding:"24px 0",textAlign:"center"}},"Sprawdzam…"):
    ce("div",null,
      audit.proposals.length===0?ce("div",{style:{fontSize:14,color:"var(--t2)",padding:"16px 0"}},"Nie ma nic do uzupełnienia z wycen."):
      ce("div",null,
        ce("div",{style:S.label},"Do uzupełnienia z wycen ("+audit.proposals.length+")"),
        audit.proposals.map(function(x){
          var c=x.contact;
          return ce("div",{key:c.id,style:{display:"flex",gap:10,alignItems:"flex-start",padding:"9px 0",borderTop:"1px solid var(--bd3)",opacity:off[c.id]?0.45:1}},
            ce("input",{type:"checkbox",checked:!off[c.id],onChange:function(e){var n=Object.assign({},off);n[c.id]=!e.target.checked;setOff(n);},"aria-label":"Uzupełnij "+c.name,style:{marginTop:3}}),
            ce("div",{style:{flex:1,minWidth:0}},
              ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",overflowWrap:"anywhere"}},c.name||"—"),
              ce("div",{style:{fontSize:12,color:"var(--t2)",overflowWrap:"anywhere"}},x.changes.join(" · "))));
        }),
        ce("div",{style:{display:"flex",justifyContent:"flex-end",marginTop:12}},
          ce(Btn,{variant:"primary",disabled:busy||!chosen.length,onClick:apply},busy?"Zapisuję…":"Uzupełnij zaznaczone ("+chosen.length+")"))),
      audit.incomplete.length?ce("div",{style:{marginTop:20}},
        ce("div",{style:S.label},"Nadal wybrakowane — brak danych w wycenach ("+audit.incomplete.length+")"),
        ce("div",{style:{fontSize:12,color:"var(--t2)",marginBottom:6}},"Kliknij, aby otworzyć kartę — dane można pobrać ze stopki maila."),
        audit.incomplete.map(function(x){
          return ce("div",{key:x.contact.id,onClick:function(){p.onOpen(x.contact);},role:"button",tabIndex:0,
            style:{display:"flex",justifyContent:"space-between",gap:10,padding:"7px 0",borderTop:"1px solid var(--bd3)",cursor:"pointer",fontSize:13}},
            ce("span",{style:{fontWeight:600,color:"var(--t1)",overflowWrap:"anywhere"}},x.contact.name||"—"),
            ce("span",{style:{color:"var(--t2)",whiteSpace:"nowrap"}},x.why));
        })):null));
}

// ── Scalanie duplikatów ──────────────────────────────────────────────────────
function MergeGroup(p){
  var g=p.group;
  var s;
  s=useState(suggestKeeper(g.contacts).id); var keepId=s[0], setKeepId=s[1];
  s=useState({});                            var skipped=s[0], setSkipped=s[1];   // id -> true (wyłączone ze scalania)
  s=useState(false);                         var busy=s[0], setBusy=s[1];
  s=useState(null);                          var err=s[0], setErr=s[1];

  var chosen=g.contacts.filter(function(c){return c.id===keepId||!skipped[c.id];});
  var dups=chosen.filter(function(c){return c.id!==keepId;});
  var keeper=g.contacts.filter(function(c){return c.id===keepId;})[0];

  function doMerge(){
    if(!dups.length)return;
    setBusy(true); setErr(null);
    sbApi.mergeContacts(keepId,dups.map(function(c){return c.id;}),buildMergedContact(keeper,dups))
      .then(function(){ p.onMerged(); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd scalania"); setBusy(false); });
  }

  return ce("div",{style:Object.assign({},S.card,{padding:"12px 14px"})},
    ce("div",{style:{fontSize:12,color:"var(--t2)",marginBottom:8}},
      "Powód: "+(g.reasons.join(", ")||"podobne dane")),
    g.contacts.map(function(c){
      var isKeep=c.id===keepId;
      var detail=[c.email,c.phone,c.nip?"NIP "+c.nip:"",[c.postal,c.city].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
      return ce("div",{key:c.id,style:{display:"flex",alignItems:"center",gap:10,padding:"8px 0",borderTop:"1px solid var(--bd3)",opacity:(!isKeep&&skipped[c.id])?0.45:1}},
        ce("input",{type:"radio",name:"keep-"+g.ids[0],checked:isKeep,onChange:function(){setKeepId(c.id);},"aria-label":"Kontakt główny",title:"Zostaw jako główny"}),
        ce("div",{style:{flex:1,minWidth:0}},
          ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--t1)",overflowWrap:"anywhere"}},c.name||"—",
            isKeep?ce("span",{style:{marginLeft:8,fontSize:11,fontWeight:700,color:"var(--gr)"}},"zostaje"):null),
          ce("div",{style:{fontSize:12,color:"var(--t2)",overflowWrap:"anywhere"}},detail||"brak danych")),
        isKeep?null:ce("label",{style:{display:"flex",alignItems:"center",gap:6,fontSize:12,color:"var(--t2)",cursor:"pointer",whiteSpace:"nowrap"}},
          ce("input",{type:"checkbox",checked:!skipped[c.id],onChange:function(e){
            var n=Object.assign({},skipped); n[c.id]=!e.target.checked; setSkipped(n);}}),
          "scal"));
    }),
    ce(ErrBox,{text:err}),
    ce("div",{style:{display:"flex",justifyContent:"flex-end",marginTop:10}},
      ce(Btn,{variant:"primary",size:"sm",disabled:busy||!dups.length,onClick:doMerge},
        busy?"Scalam…":"Scal "+chosen.length+" w jeden")));
}

function ModalMerge(p){
  var groups=findDuplicateGroups(p.contacts);
  return ce(Overlay,{onClose:p.onClose,maxWidth:680},
    ce(ModalHead,{onClose:p.onClose},
      ce("div",{style:{fontSize:16,fontWeight:700}},"Powtarzające się kontakty"),
      ce("div",{style:{fontSize:12,color:"var(--t2)",marginTop:4}},
        "Zaznacz kontakt, który ma zostać. Wyceny, deale i faktury z pozostałych zostaną do niego przepięte, brakujące dane uzupełnione, a duplikaty usunięte.")),
    groups.length===0
      ?ce("div",{style:{fontSize:14,color:"var(--t2)",padding:"24px 0",textAlign:"center"}},"Nie znaleziono powtórzeń. 🎉")
      :groups.map(function(g){ return ce(MergeGroup,{key:g.ids.join("|"),group:g,onMerged:p.onMerged}); }));
}

// ── Ekran KONTAKTY ───────────────────────────────────────────────────────────
export function ScreenContacts(p){
  var s;
  s=useState([]);    var contacts=s[0], setContacts=s[1];
  s=useState(true);  var loading=s[0], setLoading=s[1];
  s=useState(null);  var err=s[0], setErr=s[1];
  s=useState("");    var search=s[0], setSearch=s[1];
  s=useState("all"); var kindFilter=s[0], setKindFilter=s[1];
  s=useState("all"); var typeFilter=s[0], setTypeFilter=s[1];
  s=useState(null);  var tagFilter=s[0], setTagFilter=s[1];
  s=useState(null);  var editing=s[0], setEditing=s[1];   // contact | {} (new) | null
  s=useState(null);  var detail=s[0], setDetail=s[1];     // contact | null
  s=useState(null);  var confirmDel=s[0], setConfirmDel=s[1];
  s=useState(false); var merging=s[0], setMerging=s[1];
  s=useState(false); var auditing=s[0], setAuditing=s[1];

  function load(){
    setLoading(true);
    sbApi.getContacts()
      .then(function(rows){ setContacts(rows||[]); setLoading(false); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd ładowania"); setLoading(false); });
  }
  useEffect(load,[]);

  var allTags=[];
  contacts.forEach(function(c){ (c.tags||[]).forEach(function(t){ if(allTags.indexOf(t)===-1)allTags.push(t); }); });
  allTags.sort();

  function countType(id){ return contacts.filter(function(c){return normType(c.role)===id;}).length; }
  function countKind(id){ return contacts.filter(function(c){return (c.kind||"firma")===id;}).length; }

  var q=fold(search.trim());
  var qd=digits(search);
  var filtered=contacts.filter(function(c){
    if(kindFilter!=="all"&&(c.kind||"firma")!==kindFilter)return false;
    if(typeFilter!=="all"&&normType(c.role)!==typeFilter)return false;
    if(tagFilter&&(c.tags||[]).indexOf(tagFilter)===-1)return false;
    if(!q)return true;
    var persons=contactPersons(c);
    var hay=fold([c.name,c.nip,c.email,c.phone,c.street,c.postal,c.city,c.notes,(c.tags||[]).join(" ")]
      .concat(persons.map(function(x){return [x.name,x.email,x.phone,personRoleLabel(x.role)].join(" ");})).join(" "));
    if(hay.indexOf(q)>=0)return true;
    // numer telefonu / NIP bez spacji i myślników
    if(qd.length>=3){
      return digits(c.nip).indexOf(qd)>=0||digits(c.phone).indexOf(qd)>=0
        ||persons.some(function(x){return digits(x.phone).indexOf(qd)>=0;});
    }
    return false;
  });

  var dupCount=findDuplicateGroups(contacts).length;
  function afterSave(){ setEditing(null); load(); }
  function doDelete(c){
    sbApi.deleteContact(c.id).then(function(){ setConfirmDel(null); setDetail(null); load(); })
      .catch(function(e){ setErr((e&&e.message)||"Błąd usuwania"); setConfirmDel(null); });
  }
  var anyFilter=kindFilter!=="all"||typeFilter!=="all"||!!tagFilter||!!search.trim();
  function clearAll(){ setSearch(""); setKindFilter("all"); setTypeFilter("all"); setTagFilter(null); }

  var kindItems=[{key:"all",label:"Wszystkie",count:contacts.length,active:kindFilter==="all"}]
    .concat(CONTACT_KINDS.map(function(k){return {key:k.id,label:k.label,count:countKind(k.id),active:kindFilter===k.id};}));
  var typeItems=[{key:"all",label:"Wszystkie",count:contacts.length,active:typeFilter==="all"}]
    .concat(CONTACT_TYPES.map(function(t){return {key:t.id,label:t.label,count:countType(t.id),active:typeFilter===t.id};}));
  var tagItems=[{key:"",label:"Wszystkie",active:!tagFilter}]
    .concat(allTags.map(function(t){return {key:t,label:"#"+t,active:tagFilter===t};}));
  function labelOf(items,key){ var it=items.filter(function(x){return x.key===key;})[0]; return it?it.label:"Wszystkie"; }

  return ce("div",{style:{maxWidth:1280,margin:"0 auto"}},
    ce(PageHeader,{title:"Kontakty",subtitle:contacts.length+" w bazie"+(anyFilter?" · pokazano "+filtered.length:""),
      actions:ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap"}},
        ce(Btn,{variant:"outline",icon:"\u270E",onClick:function(){setAuditing(true);}},"Uzupełnij braki"),
        dupCount?ce(Btn,{variant:"outline",icon:"\u21C4",onClick:function(){setMerging(true);}},"Scal duplikaty ("+dupCount+")"):null,
        ce(Btn,{variant:"primary",onClick:function(){setEditing({});}},"+ Nowy kontakt"))}),

    ce(ErrBox,{text:err}),

    // Szukaj + filtry
    ce(Panel,null,
      ce("input",{type:"search",value:search,onChange:function(e){setSearch(e.target.value);},"aria-label":"Szukaj",
        placeholder:"Szukaj: nazwa, osoba kontaktowa, NIP, telefon, e-mail, adres, notatka…",style:S.input}),
      ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}},
        ce(FilterMenu,{label:"Rodzaj",valueLabel:labelOf(kindItems,kindFilter),active:kindFilter!=="all",items:kindItems,onPick:function(it){setKindFilter(it.key);}}),
        ce(FilterMenu,{label:"Typ",valueLabel:labelOf(typeItems,typeFilter),active:typeFilter!=="all",items:typeItems,onPick:function(it){setTypeFilter(it.key);}}),
        allTags.length?ce(FilterMenu,{label:"Tag",valueLabel:tagFilter?"#"+tagFilter:"Wszystkie",active:!!tagFilter,items:tagItems,onPick:function(it){setTagFilter(it.key||null);}}):null),
      anyFilter?ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}},
        search.trim()?ce(FilterTag,{label:"„"+search.trim()+"”",onClear:function(){setSearch("");}}):null,
        kindFilter!=="all"?ce(FilterTag,{label:labelOf(kindItems,kindFilter),onClear:function(){setKindFilter("all");}}):null,
        typeFilter!=="all"?ce(FilterTag,{label:labelOf(typeItems,typeFilter),onClear:function(){setTypeFilter("all");}}):null,
        tagFilter?ce(FilterTag,{label:"#"+tagFilter,onClear:function(){setTagFilter(null);}}):null,
        ce(Btn,{variant:"ghost",size:"sm",onClick:clearAll},"Wyczyść wszystko")):null
    ),

    // Lista
    loading?ce("div",{style:{fontSize:14,color:"var(--t2)",padding:"30px 0",textAlign:"center"}},"Ładuję…"):
    filtered.length===0?ce("div",{style:{fontSize:14,color:"var(--t2)",padding:"40px 0",textAlign:"center"}},
      contacts.length===0?"Brak kontaktów. Dodaj pierwszy przyciskiem „+ Nowy kontakt”.":"Brak wyników dla podanych filtrów."):
    ce("div",null,
      ce("div",{className:"pd-crow pd-crow-head","aria-hidden":"true"},
        ["Nazwa","Osoba kontaktowa","Mail, telefon","Adres","NIP","Notatka",""].map(function(h,i){
          return ce("div",{key:i,style:S.label},h);
        })),
      ce("div",{style:{display:"grid",gap:8}},
        filtered.map(function(c){
          return ce(ContactRow,{key:c.id,contact:c,
            onOpen:function(){setDetail(c);},
            onEdit:function(){setEditing(c);}});
        }))
    ),

    auditing&&ce(ModalAudit,{contacts:contacts,onClose:function(){setAuditing(false);},onChanged:load,onOpen:function(c){setAuditing(false);setDetail(c);}}),
    merging&&ce(ModalMerge,{contacts:contacts,onClose:function(){setMerging(false);},onMerged:load}),
    editing!==null&&ce(ModalContact,{contact:editing,onClose:function(){setEditing(null);},onSave:afterSave}),
    detail!==null&&ce(ContactDetail,{contact:detail,onClose:function(){setDetail(null);},
      onChanged:function(row){setDetail(row);load();},
      onEdit:function(c){setDetail(null);setEditing(c);},
      onDelete:function(c){setConfirmDel(c);}}),
    confirmDel!==null&&ce(Overlay,{z:1100,maxWidth:400,onClose:function(){setConfirmDel(null);}},
      ce("div",{style:{fontSize:15,fontWeight:700,marginBottom:8}},"Usunąć kontakt?"),
      ce("div",{style:{fontSize:13,color:"var(--t2)",marginBottom:16}}, "„"+(confirmDel.name||"")+"” zostanie usunięty. Powiązane wyceny i faktury pozostaną (odłączone od kontaktu)."),
      ce("div",{style:{display:"flex",gap:10}},
        ce(Btn,{variant:"secondary",style:{flex:1},onClick:function(){setConfirmDel(null);}},"Anuluj"),
        ce(Btn,{variant:"danger",style:{flex:1},onClick:function(){doDelete(confirmDel);}},"Usuń")))
  );
}

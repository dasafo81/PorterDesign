// src/lib/inquiryMail.js
// Zapytanie klienta (mail) dołączane jako cytat do maila z wyceną.
// Część klientów trafia do nas przez polecających, więc w skrzynce jest mail PRZEKAZANY dalej:
// na górze nagłówek forwardu ("Piotr napisał(a):", "---------- Forwarded message ----------",
// Od:/Data:/Temat:/Do: itd.). stripForwardHeader() wycina te linijki i zostawia treść klienta.

// Linia-znacznik przekazania wiadomości (PL/EN, Apple Mail, Gmail, Outlook)
var MARKER_RE=/^[\s\-_=*#>]*(?:begin\s+forwarded\s+message|forwarded\s+message|original\s+message|wiadomo[śs][ćc]\s+przekazana|przekazana\s+wiadomo[śs][ćc]|przekazywana\s+wiadomo[śs][ćc]|pocz[aą]tek\s+przekazywanej\s+wiadomo[śs]ci|oryginalna\s+wiadomo[śs][ćc]|wiadomo[śs][ćc]\s+oryginalna|wiadomo[śs][ćc]\s+przes[łl]ana)[\s:\-_=*#]*$/i;
// Linia nagłówka maila: "Od: ...", "From: ...", "Received from: ...", "Sent to: ..." (także z gwiazdkami z Apple Mail / znakiem cytatu)
var HEADER_RE=/^[\s>*_]*(from|to|cc|bcc|date|sent|subject|reply-to|received(?:\s+from)?|sent\s+to|importance|od|do|dw|udw|data|wys[łl]ano|wys[łl]ana|temat|odpowied[źz]\s+do|nadawca|odbiorca|kopia|priorytet)\s*[*_]*\s*:\s*[*_]*\s*(.*)$/i;
// "Piotr Kowalski <p@x.pl> napisał(a):", "On Mon, 5 Dec 2026, X wrote:", "W dniu pon., 5 gru 2026 użytkownik X napisał:"
var WROTE_RE=/(napisa[łl](?:a|\(a\)|\/a|a\/a)?|wrote|schrieb|a\s+[ée]crit)\s*:?\s*$/i;

function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}

// HTML (np. treść maila z Graph) → zwykły tekst z zachowaniem akapitów
export function htmlToPlain(html){
  try{
    var doc=new DOMParser().parseFromString(String(html||""),"text/html");
    doc.querySelectorAll("style,script,head,title").forEach(function(n){n.remove();});
    doc.querySelectorAll("br").forEach(function(n){n.replaceWith("\n");});
    doc.querySelectorAll("p,div,li,tr,h1,h2,h3,h4,h5,h6,blockquote").forEach(function(n){n.append("\n");});
    return (doc.body.textContent||"").replace(/\u00a0/g," ").replace(/[ \t]+\n/g,"\n").replace(/\n{3,}/g,"\n\n").trim();
  }catch(e){return String(html||"").replace(/<[^>]+>/g,"");}
}

// "Jan Kowalski <jan@x.pl>" → {name,email}
export function parseAddress(s){
  s=String(s||"").trim();
  var m=s.match(/^"?([^"<]*?)"?\s*<([^>]+@[^>]+)>/);
  if(m)return {name:m[1].trim(),email:m[2].trim()};
  var e=s.match(/[^\s<>,;]+@[^\s<>,;]+/);
  return e?{name:"",email:e[0]}:{name:s.replace(/[<>"]/g,"").trim(),email:""};
}

function cleanBlank(lines){
  var out=[],blank=0;
  lines.forEach(function(l){
    l=l.replace(/\s+$/,"");
    if(!l.trim()){blank++;if(blank<=1&&out.length)out.push("");}
    else{blank=0;out.push(l);}
  });
  while(out.length&&!out[out.length-1].trim())out.pop();
  return out;
}

// Zwraca {text,from,fromEmail,date,subject,removed} — removed = liczba wyciętych linii na górze.
export function stripForwardHeader(raw){
  var lines=String(raw||"").replace(/\r\n?/g,"\n").split("\n");
  var meta={from:"",fromEmail:"",date:"",subject:""};
  function takeHeader(key,val){
    key=key.toLowerCase();val=val.trim();
    if(/^(from|od|nadawca)$/.test(key)&&!meta.from&&!meta.fromEmail){var a=parseAddress(val);meta.from=a.name||a.email;meta.fromEmail=a.email;}
    else if(/^(date|sent|data|wys[łl]ano|wys[łl]ana)$/.test(key)&&!meta.date)meta.date=val;
    else if(/^(subject|temat)$/.test(key)&&!meta.subject)meta.subject=val;
  }
  // Pochłania blok nagłówków od indeksu i; zwraca indeks pierwszej linii treści
  function consumeHeaders(i,minHeaders){
    var j=i,count=0,prevHeader=false;
    while(j<lines.length&&!lines[j].trim())j++;      // puste linie przed blokiem
    var k=j;
    while(k<lines.length){
      var m=lines[k].match(HEADER_RE);
      if(m){takeHeader(m[1],m[2]);count++;prevHeader=true;k++;continue;}
      // ciąg dalszy długiej listy adresatów (wcięty lub sam adres e-mail)
      if(prevHeader&&lines[k].trim()&&(/^\s{2,}\S/.test(lines[k])||(/@/.test(lines[k])&&!/:\s/.test(lines[k])&&lines[k].length<200))){k++;continue;}
      break;
    }
    if(count<minHeaders)return i;
    while(k<lines.length&&!lines[k].trim())k++;
    return k;
  }

  var start=0;
  // 1) znacznik przekazania — wszystko nad nim to dopisek polecającego
  var mi=-1;
  for(var i=0;i<lines.length;i++){if(MARKER_RE.test(lines[i])){mi=i;break;}}
  if(mi>=0){
    start=consumeHeaders(mi+1,0);
    if(start===mi+1)while(start<lines.length&&!lines[start].trim())start++;
  } else {
    // 2) linia "X napisał(a):" w pierwszych kilku liniach
    var wi=-1;
    for(var w=0;w<Math.min(lines.length,6);w++){
      var t=lines[w].trim();
      if(t&&t.length<260&&WROTE_RE.test(t)){wi=w;break;}
    }
    if(wi>=0){
      var wl=lines[wi].trim().replace(WROTE_RE,"").trim();
      var ad=parseAddress(wl.replace(/^.*?(?:u[żz]ytkownik|wrote|from)\s+/i,""));
      if(ad.name||ad.email){meta.from=ad.name||ad.email;meta.fromEmail=ad.email;}
      start=wi+1;
      start=consumeHeaders(start,2);
    } else {
      // 3) sam blok nagłówków na początku (min. 2 linie, np. Od: + Temat:)
      start=consumeHeaders(0,2);
    }
  }
  var body=lines.slice(start);
  // Treść cytowana znakami ">" (odpowiedź/forward tekstowy) — zdejmij prefiksy
  var nb=body.filter(function(l){return l.trim();});
  if(nb.length&&nb.filter(function(l){return /^\s*>/.test(l);}).length>=nb.length*0.8){
    body=body.map(function(l){return l.replace(/^\s*(?:>\s?)+/,"");});
  }
  body=cleanBlank(body);
  return {
    text:body.join("\n"),
    from:meta.from,fromEmail:meta.fromEmail,date:meta.date,subject:meta.subject,
    removed:start
  };
}

function linkify(escaped){
  return escaped.replace(/(https?:\/\/[^\s<]+)/gi,function(u){
    var tail="";
    while(/[.,;:!?)]$/.test(u)){tail=u.slice(-1)+tail;u=u.slice(0,-1);}
    return '<a href="'+u+'" target="_blank">'+u+'</a>'+tail;
  });
}

// Zapytanie klienta {text,from,fromEmail,date,subject} → HTML cytatu doklejany pod odpowiedzią.
export function inquiryQuoteHtml(inq){
  if(!inq||!String(inq.text||"").trim())return "";
  var who=inq.from?esc(inq.from)+(inq.fromEmail&&inq.fromEmail!==inq.from?" &lt;"+esc(inq.fromEmail)+"&gt;":""):(inq.fromEmail?esc(inq.fromEmail):"");
  var head=(inq.date?esc(inq.date)+", ":"")+(who?who+" napisał(a):":"Wiadomość od klienta:");
  var bodyHtml=linkify(esc(inq.text)).split("\n").join("<br>");
  return '<div style="font-size:12px;color:#777;margin:18px 0 6px;">'+head+'</div>'
    +'<blockquote style="margin:0;padding:2px 0 2px 12px;border-left:3px solid #ccc;color:#555;font-size:13px;">'
    +bodyHtml+'</blockquote>';
}

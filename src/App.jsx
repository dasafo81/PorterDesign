import React, { useState, useRef, useEffect, Fragment } from 'react';
import { sbApi, stripeApi } from './lib/supabase.js';
import { signOut, getAccessToken } from './lib/auth.js';
import {
  FABRICS, getAllFabrics, getFabricEffective, IMG_OKNO, IMG_ROOM_GABINET, IMG_ROOM_KUCHNIA,
  IMG_ROOM_POKÓJ, IMG_ROOM_SALON, IMG_ROOM_SYPIALNIA, InlineEdit, JZ_LABELS,
  KARNISZ_SUPPLIERS, HARDWARE_CATEGORIES, LOGO_SRC, PROD_TYPES, RAIL_SLIM_KOLORY, primeFabricOverrides, setBuiltinCatalog, hasBuiltinCatalog, applySellerConfig, SELLER,
  SEWING_HOUSES, buildFabricRows, buildHardwareRows, buildOfferDetailRows, buildSewingRows, calc,
  buildHardwarePDFHtmlFromRows, buildOfferPDFHtmlFromRows, HW_ROLETY_NOTES_DEFAULT, hardwareRoomLabel,
  formatPLN, generateHardwareOrderPDFFromRows, generateOfferPDF, generateOfferPDFFromRows,
  getPanelsForProd, mg, openPDFWindow, roundTo10, persistOfferFromRows, offerExtraFields, rowsTotal, getPDFOfferNumber
} from './constants/data.js';
import {
  buildFabricOrderHtmlFromRows, buildSimplifiedPDFHtmlFromRows, buildSimplifiedRows, spreadDiscountOnRows, generateClientEmail, generateFabricOrderPDFFromRows, generateSewingOrderPDF, generateSimplifiedPDFFromRows, htmlToPdfBase64,
  buildSimplifiedVariantsPDFHtml, mergeEditedRows, simplifiedVariantSelections
} from './lib/pdf.js';
import { RichTextEditor } from './components/MailShared.jsx';
import { RecipientInput } from './components/RecipientInput.jsx';
import { ModalClient, ModalNewQuoteFromClient } from './components/ModalClient.jsx';
import { ModalSewing, ModalFabricOrder } from './components/ModalSewing.jsx';
import { ModalRoom, ModalWindow, ModalConfirmDelete, ModalConfirmRemove, ModalCopyProduct, ModalConfirmTypeChange, ModalSimple, ModalVariantAdvisor } from './components/ModalRoom.jsx';
import { ModalClientHistory } from './components/ModalClientHistory.jsx';
import { ProdCard, Chip, Chips, Fld, Section, FabPicker, MAIL_TEMPLATES, fillTemplate } from './components/ProdCard.jsx';
import { ScreenCRM, CRMKalendarz, CRM_STAGES, ORDER_STEPS, dealTotal, OWU_URL, OWU_NAME } from './components/ScreenCRM.jsx';
import { gcalWaitReady, gcalGetToken, gcalHasValidToken } from './lib/gcal.js';
import { loadSystemTemplate, HIDDEN_IN_COMPOSE, stripClosingGreeting, SYSTEM_TEMPLATES, filterOfferFiles } from './lib/mailTemplates.js';
import { S, Btn as UiBtn } from './components/ui.jsx';
import { isSupplierType } from './lib/contactTypes.js';
import { InquiryMailPanel, InquiryCard } from './components/InquiryMailPanel.jsx';
import { inquiryQuoteHtml, htmlToPlain, stripForwardHeader } from './lib/inquiryMail.js';
const ce = React.createElement;

// \u2500\u2500 Leniwe ekrany \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
// Kazdy z tych ekranow trafia do osobnego chunku i sciaga sie dopiero przy
// pierwszym wejsciu w zakladke. W terenie Paulina korzysta glownie z CRM +
// wyceny, wiec Mail (MSAL), Faktury (KSeF), Magazyn, Zadania, Kontakty
// i Admin nie musza byc czescia pierwszego pobrania.
// ScreenCRM zostaje ladowany statycznie \u2014 to domyslna zakladka.
function lazyNamed(loader,name){
  return React.lazy(function(){
    return loader().then(function(m){return {default:m[name]};});
  });
}
const ScreenMail      = lazyNamed(function(){return import('./components/ScreenMail.jsx');},'ScreenMail');
const ScreenTasks     = lazyNamed(function(){return import('./components/ScreenTasks.jsx');},'ScreenTasks');
const ScreenAdmin     = lazyNamed(function(){return import('./components/ScreenAdmin.jsx');},'ScreenAdmin');
const ScreenInvoices  = lazyNamed(function(){return import('./components/ScreenInvoices.jsx');},'ScreenInvoices');
const ScreenWarehouse = lazyNamed(function(){return import('./components/ScreenWarehouse.jsx');},'ScreenWarehouse');
const ScreenPricing   = lazyNamed(function(){return import('./components/ScreenPricing.jsx');},'ScreenPricing');
const ScreenFabricBulk = lazyNamed(function(){return import('./components/ScreenFabricBulk.jsx');},'ScreenFabricBulk');
const ScreenContacts  = lazyNamed(function(){return import('./components/ScreenContacts.jsx');},'ScreenContacts');

// Fallback pokazywany na czas pobierania chunku ekranu.
const LazyScreenFallback = ce("div",{style:{
  display:"flex",alignItems:"center",justifyContent:"center",
  minHeight:"40vh",fontSize:12,color:"var(--t3)",letterSpacing:"0.04em"
}},"Wczytywanie\u2026");



export function App(p){
  var onLogout=p&&p.onLogout?p.onLogout:function(){};
  // Po powrocie z połączenia OAuth wróć na właściwą zakładkę. Sygnał trzymamy
  // w sessionStorage (markBrokerCallback), bo query string jest już wyczyszczony.
  // Wcześniej Google zawsze lądował na ekranie startowym i kalendarz zostawał
  // "niezalogowany" mimo udanego połączenia.
  var sMode=useState(function(){
    try {
      var landing = sessionStorage.getItem("pd_oauth_landing");
      if (landing) {
        sessionStorage.removeItem("pd_oauth_landing");
        if (landing === "google") return "kalendarz";
        if (landing === "microsoft" || landing === "gmail") return "mail";
      }
    } catch (e) {}
    return "crm";
  }),appMode=sMode[0],setAppMode=sMode[1];
  // Super-admin flaga z JWT — pokazuje zakladke Admin tylko gdy is_super_admin: true
  var sIsSuper=useState(false),isSuperAdmin=sIsSuper[0],setIsSuperAdmin=sIsSuper[1];
  // Faktura przygotowana w karcie deala (np. "Wystaw drugie 50%") — ScreenInvoices otwiera ją w edytorze
  var sPendInv=useState(null),pendingInvoice=sPendInv[0],setPendingInvoice=sPendInv[1];
  React.useEffect(function(){
    try{
      var raw=localStorage.getItem("sb_session");
      if(!raw)return;
      var s=JSON.parse(raw);
      if(!s||!s.access_token)return;
      var payload=JSON.parse(atob(s.access_token.split(".")[1]));
      setIsSuperAdmin(!!(payload&&payload.app_metadata&&payload.app_metadata.is_super_admin));
    }catch(e){}
  },[]);
  // Branding tenanta - wczytany raz po starcie, fallback Porter Design jesli config pusty
  var sTenantCfg=useState(null),tenantConfig=sTenantCfg[0],setTenantConfig=sTenantCfg[1];
  var sIsDemo=useState(false),isDemo=sIsDemo[0],setIsDemo=sIsDemo[1];
  // Status subskrypcji tenanta (billing gate) — null dopoki nie wczytany z API (nie blokujemy przed pierwszym fetchem)
  var sBilling=useState(null),billing=sBilling[0],setBilling=sBilling[1];
  React.useEffect(function(){
    sbApi.getMyTenant().then(function(t){
      if(t&&t.config)setTenantConfig(t.config);
      if(t&&t.name)setTenantName(t.name);
      // Wbudowana baza Porter tylko dla tenanta z config.builtin_catalog; po zmianie flagi przeladuj nadpisania
      if(t){
        setBuiltinCatalog(!!(t.config&&t.config.builtin_catalog));
        applySellerConfig(t.config,t.name,!!(t.config&&t.config.builtin_catalog));
        setSellerVer(function(v){return v+1;});
        sbApi.getCatalogItems().then(primeFabricOverrides).catch(function(){});
      }
      if(t&&t.is_demo){setIsDemo(true);setGcalToken("demo-token");}
      if(t)setBilling({status:t.subscription_status||"trialing",trialEndsAt:t.trial_ends_at||null});
    }).catch(function(){});
  },[]);
  // Fallback "Porter Design" i jego logo tylko dla tenanta z wbudowana baza; inni: nazwa tenanta z bazy, bez cudzego logo.
  var sSellerVer=useState(0),setSellerVer=sSellerVer[1]; // wymusza render po wczytaniu danych sprzedawcy
  var sTenantName=useState(""),tenantName=sTenantName[0],setTenantName=sTenantName[1];
  var brandName=(tenantConfig&&tenantConfig.brand_name)||tenantName||(hasBuiltinCatalog()?"Porter Design":"");
  var brandLogo=(tenantConfig&&tenantConfig.logo_url)||(hasBuiltinCatalog()?LOGO_SRC:null);
  // Motyw: jasny (domyslny) / ciemny / bezowy — zapisywany w localStorage, stosowany jako data-theme na <html>.
  // Inicjalizacja "bez mrugniecia" dzieje sie juz w index.html (inline script przed pierwszym malowaniem).
  var sTheme=useState(function(){
    try{var t=localStorage.getItem("pd_theme");if(t==="dark"||t==="beige")return t;}catch(e){}
    return "light";
  }),theme=sTheme[0],setThemeRaw=sTheme[1];
  function setTheme(t){
    setThemeRaw(t);
    try{
      if(t==="light"){localStorage.removeItem("pd_theme");document.documentElement.removeAttribute("data-theme");}
      else{localStorage.setItem("pd_theme",t);document.documentElement.setAttribute("data-theme",t);}
    }catch(e){}
  }
  // Niektore miejsca w kodzie doklejaja alpha jako sufiks hex (np. kolor+"22") do gradientow/cieni —
  // takich stringow nie da sie zbudowac z var(--x), wiec dla tych miejsc trzymamy realny hex zalezny od `theme`.
  var THEME_HEX=(theme==="dark")
    ?{violet:"#9d8cd6",gr:"#7fc4a1",red:"#e29a9a",teal:"#4a9691"}
    :(theme==="beige")
      ?{violet:"#8a5a34",gr:"#6b4a30",red:"#8a4a34",teal:"#7c6a52"}
      :{violet:"#7c3aed",gr:"#059669",red:"#dc2626",teal:"#0d9488"};
  // Blokada dostepu: trial wygasl bez konwersji na plan platny, albo subskrypcja anulowana.
  // Demo, super-admin oraz stan przed pierwszym fetchem (billing===null) nigdy nie sa blokowane.
  var trialExpired=!!(billing&&billing.status==="trialing"&&billing.trialEndsAt&&new Date(billing.trialEndsAt).getTime()<Date.now());
  var billingBlocked=!isDemo&&!isSuperAdmin&&!!billing&&(billing.status==="canceled"||trialExpired);
  // Zwiniecie paska bocznego do samych ikon — wybor uzytkownika, wiec zapisywany
  // w localStorage (przezywa przeladowanie i zmiane zakladki). Dziala tylko przy
  // ukladzie z paskiem po lewej; ponizej 1050px pasek i tak jest na gorze.
  var sRailCol=useState(function(){
    try{return localStorage.getItem("pd_rail_collapsed")==="1";}catch(x){return false;}
  }),railCollapsed=sRailCol[0],setRailCollapsed=sRailCol[1];
  function toggleRail(){
    setRailCollapsed(function(prev){
      var next=!prev;
      try{localStorage.setItem("pd_rail_collapsed",next?"1":"0");}catch(x){}
      return next;
    });
  }
  // GCal token – żyje na poziomie App żeby przeżywać przełączanie zakładek
  var sGcalTok=useState(function(){
    try{var t=localStorage.getItem("pd_gcal_token");var e=localStorage.getItem("pd_gcal_token_exp");if(t&&e&&Date.now()<Number(e))return t;}catch(x){}return null;
  }),gcalToken=sGcalTok[0],setGcalToken=sGcalTok[1];
  var sGsiRdy=useState(false),gsiReady=sGsiRdy[0],setGsiReady=sGsiRdy[1];
  React.useEffect(function(){
    // Ładujemy GIS i — jeśli użytkownik wcześniej połączył konto — próbujemy
    // cichego odświeżenia. Nie pokazujemy UI ani account pickera; przy braku
    // aktywnej sesji Google pozostawiamy użytkownikowi zwykły przycisk logowania.
    gcalWaitReady().then(function(){
      setGsiReady(true);
      if(gcalHasValidToken())return null;
      // Hydratuj token gdy istnieje połączenie brokerowe (pd_oauth_google) —
      // gcalGetToken() odświeży go po stronie serwera z zapisanego refresh_tokena,
      // bez ekranu zgód. Wcześniej gate na samym pd_gcal_hint sprawiał, że po
      // świeżym połączeniu kalendarz zostawał niezalogowany aż do kolejnego
      // pełnego logowania z 3 ekranami zgód.
      try { return (localStorage.getItem("pd_oauth_google")==="1" || localStorage.getItem("pd_gcal_hint")) ? gcalGetToken() : null; }
      catch(e){ return null; }
    }).then(function(tok){
      if(tok)setGcalToken(tok);
    }).catch(function(){});
  },[]);
  var s1=useState("home"),screen=s1[0],setScreen=s1[1];
  var s2=useState([]),clients=s2[0],setClients=s2[1];
  var sDeals=useState([]),deals=sDeals[0],setDeals=sDeals[1];
  // Zapamiętuje skąd przyszliśmy do wyceniarki (np. z karty deala w CRM), żeby
  // "Wstecz" wracało tam, a nie do listy wycen. Patrz pushModeReturn/popModeReturn niżej.
  var sModeReturn=useState(null),modeReturn=sModeReturn[0],setModeReturn=sModeReturn[1];
  var sOpenDealId=useState(null),openDealId=sOpenDealId[0],setOpenDealId=sOpenDealId[1];
  // Wiadomość do otwarcia w module Poczta (z korespondencji w karcie deala): {id,out,convId,dealId}
  var sOpenMail=useState(null),openMail=sOpenMail[0],setOpenMail=sOpenMail[1];
  var s3=useState(null),curClientId=s3[0],setCurClientId=s3[1];
  var s4=useState(null),curRoomId=s4[0],setCurRoomId=s4[1];
  var s5=useState(null),curWin=s5[0],setCurWin=s5[1];
  var s6=useState(false),showClientModal=s6[0],setShowClientModal=s6[1];
  var s6b=useState(false),showNewQuoteModal=s6b[0],setShowNewQuoteModal=s6b[1];
  var s7=useState(false),showRoomModal=s7[0],setShowRoomModal=s7[1];
  var s8=useState(false),showWinModal=s8[0],setShowWinModal=s8[1];
  var sVarAdv=useState(false),showVariantAdvisor=sVarAdv[0],setShowVariantAdvisor=sVarAdv[1];
  var s11b=useState(false),showFabricModal=s11b[0],setShowFabricModal=s11b[1];
  var s12=useState(false),showAIModal=s12[0],setShowAIModal=s12[1];
  var s13=useState(""),commissionInput=s13[0],setCommissionInput=s13[1];
  var s14b=useState(false),showEmailModal=s14b[0],setShowEmailModal=s14b[1];
  var s14c=useState(null),emailPdf=s14c[0],setEmailPdf=s14c[1]; // {html,name} wyceny do maila z Podsumowania
  var s14m=useState(""),montazInput=s14m[0],setMontazInput=s14m[1];
  var s14mm=useState("percent"),montazMode=s14mm[0],setMontazMode=s14mm[1];
  var sDiscEn=useState(false),discountEnabled=sDiscEn[0],setDiscountEnabled=sDiscEn[1];
  var sDiscAmt=useState(""),discountInput=sDiscAmt[0],setDiscountInput=sDiscAmt[1];
  var sDiscMode=useState("amount"),discountMode=sDiscMode[0],setDiscountMode=sDiscMode[1];
  var sVisitFee=useState(false),visitFeeEnabled=sVisitFee[0],setVisitFeeEnabled=sVisitFee[1];
  // Koszt wizyty pomiarowej — stawka standardowa 250 zł wpisana z góry, pole pozostaje
  // edytowalne; samo odliczenie jest opcjonalne (steruje nim visitFeeEnabled).
  var sVisitFeeAmt=useState("250"),visitFeeInput=sVisitFeeAmt[0],setVisitFeeInput=sVisitFeeAmt[1];
  var sOfferRows=useState([]),offerPreviewRows=sOfferRows[0],setOfferPreviewRows=sOfferRows[1];
  var sOfferBase=useState([]),offerBaseRows=sOfferBase[0],setOfferBaseRows=sOfferBase[1];
  var sOfferNotes=useState(""),offerNotes=sOfferNotes[0],setOfferNotes=sOfferNotes[1];
  var sOfferValid=useState(""),offerValidUntil=sOfferValid[0],setOfferValidUntil=sOfferValid[1];
  // Ref na aktualny stan podglądu oferty — do odczytu przez flush (beforeunload/hide)
  // bez stale closure, tym samym wzorcem co curWinRef.
  var offerDraftRef=React.useRef(null);
  offerDraftRef.current={baseRows:offerBaseRows,rows:offerPreviewRows,notes:offerNotes,validUntil:offerValidUntil};
  var offerDraftDirtyRef=React.useRef(false);
  var sKarniszRows=useState([]),karniszPreviewRows=sKarniszRows[0],setKarniszPreviewRows=sKarniszRows[1];
  var sKarniszBase=useState([]),karniszBaseRows=sKarniszBase[0],setKarniszBaseRows=sKarniszBase[1];
  var sKarniszNotes=useState(HW_ROLETY_NOTES_DEFAULT),karniszNotes=sKarniszNotes[0],setKarniszNotes=sKarniszNotes[1];
  var sKarniszNotesKs=useState(""),karniszNotesKs=sKarniszNotesKs[0],setKarniszNotesKs=sKarniszNotesKs[1];
  var sKarniszNotesKr=useState(""),karniszNotesKr=sKarniszNotesKr[0],setKarniszNotesKr=sKarniszNotesKr[1];
  var karniszDraftRef=React.useRef(null);
  karniszDraftRef.current={baseRows:karniszBaseRows,rows:karniszPreviewRows,notes:karniszNotes,notesKs:karniszNotesKs,notesKr:karniszNotesKr};
  var karniszDraftDirtyRef=React.useRef(false);
  var sFabricRows=useState([]),fabricPreviewRows=sFabricRows[0],setFabricPreviewRows=sFabricRows[1];
  var sFabricBase=useState([]),fabricBaseRows=sFabricBase[0],setFabricBaseRows=sFabricBase[1];
  var sFabricHouse=useState("TRINITAS — ul. Składowa 9, 86-300 Grudziądz"),fabricSewingHouse=sFabricHouse[0],setFabricSewingHouse=sFabricHouse[1];
  var sFabricHouseC=useState(""),fabricSewingHouseCustom=sFabricHouseC[0],setFabricSewingHouseCustom=sFabricHouseC[1];
  var sFabricNotes=useState(""),fabricNotes=sFabricNotes[0],setFabricNotes=sFabricNotes[1];
  var fabricDraftRef=React.useRef(null);
  fabricDraftRef.current={baseRows:fabricBaseRows,rows:fabricPreviewRows,notes:fabricNotes,sewingHouse:fabricSewingHouse,sewingHouseCustom:fabricSewingHouseCustom};
  var fabricDraftDirtyRef=React.useRef(false);
  var sSimplGroups=useState([]),simplRoomGroups=sSimplGroups[0],setSimplRoomGroups=sSimplGroups[1];
  var sSimplSel=useState({}),simplSel=sSimplSel[0],setSimplSel=sSimplSel[1];
  var sSimplValid=useState(""),simplValidUntil=sSimplValid[0],setSimplValidUntil=sSimplValid[1];
  var sSimplRows=useState([]),simplEditableRows=sSimplRows[0],setSimplEditableRows=sSimplRows[1];
  // Rabat per ekran wyceny uproszczonej — pozwala dać rabat tylko na jeden wariant
  // (osobno od rabatu z Podsumowania, który dotyczy wyceny szczegolowej).
  var sSimplDisc=useState({en:false,mode:"amount",val:"",hide:false}),simplDisc=sSimplDisc[0],setSimplDisc=sSimplDisc[1];
  var simplDraftRef=React.useRef(null);
  simplDraftRef.current={groups:simplRoomGroups,sel:simplSel,validUntil:simplValidUntil,rows:simplEditableRows,disc:simplDisc};
  var simplDraftDirtyRef=React.useRef(false);
  // Ustawiany na true tuz przed przywroceniem draftu z bazy — jednorazowo gasi
  // ponizszy efekt przeliczajacy simplEditableRows z wyboru wariantow, zeby nie
  // nadpisal wlasnie przywroconych recznych edycji wierszy.
  var simplSkipRebuildRef=React.useRef(false);
  var s9=useState(true),loading=s9[0],setLoading=s9[1];
  var s10=useState(null),saveStatus=s10[0],setSaveStatus=s10[1];
  var scd=useState(null),confirmDelete=scd[0],setConfirmDelete=scd[1];
  var shh=useState(false),showHistoryModal=shh[0],setShowHistoryModal=shh[1];
  // confirmDelete: {type:"client"|"room"|"window", label:str, onConfirm:fn}
  var sBF=useState("home"),bulkFrom=sBF[0],setBulkFrom=sBF[1];
  var sHS=useState(""),homeSearch=sHS[0],setHomeSearch=sHS[1];
  // Kosz klientow (soft delete, migracja 0041)
  var sTR=useState(false),trashOpen=sTR[0],setTrashOpen=sTR[1];
  var sTL=useState([]),trashList=sTL[0],setTrashList=sTL[1];
  var sHT=useState("nowe"),homeTab=sHT[0],setHomeTab=sHT[1];
  var sOffline=useState(false),offlineMode=sOffline[0],setOfflineMode=sOffline[1];
  var sShowOfflineModal=useState(false),showOfflineModal=sShowOfflineModal[0],setShowOfflineModal=sShowOfflineModal[1];

  var curClient=clients.find(function(cl){return cl.id===curClientId;})||null;
  var curRoom=curClient?(curClient.rooms||[]).find(function(r){return r.id===curRoomId;}):null;
  var curDeal=curClient?(deals||[]).find(function(d){return String(d.client_id)===String(curClient.id);})||null:null;

  // Zapisuje, gdzie byliśmy przed wejściem do wyceniarki (np. z karty deala w CRM),
  // żeby "Wstecz" wracało tam zamiast do listy wycen.
  function pushModeReturn(dealId){
    setModeReturn({appMode:appMode,screen:screen,dealId:dealId||null});
  }
  function popModeReturn(){
    if(modeReturn){
      setAppMode(modeReturn.appMode);
      setScreen(modeReturn.screen);
      if(modeReturn.dealId)setOpenDealId(modeReturn.dealId);
      setModeReturn(null);
    } else {
      setScreen("home");
    }
  }
  // Skrót z wyceniarki prosto do karty deala danego klienta w CRM.
  function goToDealCard(){
    if(!curDeal)return;
    setAppMode("crm");
    setOpenDealId(curDeal.id);
  }

  // Roleta: PROD_TYPES ma tylko ogólną etykietę "Roleta rzymska" — realny model
  // (Relax/Print/Back/Front/Cascade/Duo) jest w p.c.rModel. Ta sama zasada nazewnictwa
  // co w buildOfferDetailRows/buildSimplifiedRows, żeby Podsumowanie pokazywało
  // ten sam produkt co Zamówienie/Wycena uproszczona i PDF-y wysyłane do klienta.
  function prodTypeLabel(p){
    if(p.type==="inny")return p.innyNazwa||"Dodatki dekoracyjne";
    if(p.type==="roleta"){
      var rLblMap={relax:"Relax",print:"Print",back:"Back",front:"Front",cascade:"Cascade",duo:"Duo"};
      var m=(p.c||{}).rModel;
      return "Roleta Rzymska - model "+(rLblMap[m]||m||"Relax");
    }
    return (PROD_TYPES.find(function(pt){return pt.id===p.type;})||{label:p.type}).label;
  }
  function wt(w){return(w.products||[]).reduce(function(a,p){var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;return a+(p.mp!=null?p.mp:(calc(pfc).total||0));},0);}
  function rt(r){return(r.windows||[]).reduce(function(a,w){return a+wt(w);},0);}
  function clientTotal(cl){return(cl.rooms||[]).reduce(function(a,r){return a+rt(r);},0);}
  function stripHtml(s){return String(s||"").replace(/<br\s*\/?>/gi," ").replace(/<[^>]+>/g,"").replace(/\s+/g," ").trim();}
  function applyOfferComm(baseRows,commVal){
    return baseRows.map(function(r){
      var t=commVal>0?roundTo10(r.total*(1+commVal)):r.total;
      return mg(r,{total:t,cenaJedn:t/(+r.qty||1),qtyUnit:r.qty+" "+r.unit,name:stripHtml(r.name)});
    });
  }
  function buildSimplifiedGroups(client){
    var result=[];
    var roomVariantMap={};var roomVariantOrder=[];var plainRooms=[];
    (client.rooms||[]).forEach(function(room){
      if(room.variantGroup){
        if(!roomVariantMap[room.variantGroup]){roomVariantMap[room.variantGroup]=[];roomVariantOrder.push(room.variantGroup);}
        roomVariantMap[room.variantGroup].push(room);
      } else {plainRooms.push(room);}
    });
    roomVariantOrder.forEach(function(grpId){
      var rooms=roomVariantMap[grpId].slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
      result.push({type:"roomVariant",grpId:grpId,rooms:rooms,baseName:rooms[0].variantBaseName||rooms[0].name});
    });
    plainRooms.forEach(function(room){
      var wins=room.windows||[];var groups={};var order=[];
      wins.forEach(function(w){var key=w.variantGroup||("solo_"+w.id);if(!groups[key]){groups[key]={isVariant:!!w.variantGroup,wins:[],baseName:w.variantBaseName||w.name};order.push(key);}groups[key].wins.push(w);});
      if(order.length)result.push({type:"room",room:room,groups:groups,order:order});
    });
    return result;
  }
  function makeSimplInitSel(rgs){
    var init={};
    rgs.forEach(function(item){
      if(item.type==="roomVariant"){init["rv__"+item.grpId]=item.rooms[0].id;}
      else{var room=item.room;item.order.forEach(function(key){var g=item.groups[key];if(!g.isVariant){init[room.id+"__"+key]=true;}else{var sorted=g.wins.slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});init[room.id+"__"+key]=sorted[0].id;}});}
    });
    return init;
  }
  function computeSimplSelection(rgs,sel){
    var selection=[];
    rgs.forEach(function(item){
      if(item.type==="roomVariant"){
        var selRoomId=sel["rv__"+item.grpId];if(!selRoomId)return;
        var chosenRoom=item.rooms.find(function(r){return r.id===selRoomId;});
        if(chosenRoom&&(chosenRoom.windows||[]).length){selection.push({room:chosenRoom,windows:chosenRoom.windows});}
      } else {
        var room=item.room;var chosenWins=[];
        item.order.forEach(function(key){
          var selKey=room.id+"__"+key;var selVal=sel[selKey];if(!selVal&&selVal!==true)return;
          var gWins=item.groups[key].wins;
          var chosen=!item.groups[key].isVariant?(selVal===true?gWins[0]:null):gWins.find(function(w){return w.id===selVal;});
          if(chosen)chosenWins.push(chosen);
        });
        if(chosenWins.length)selection.push({room:room,windows:chosenWins});
      }
    });
    return selection;
  }
  function hasWinData(w){return !!(w.products&&w.products.length>0);}
  function hasRoomData(r){return !!(r.windows&&r.windows.some(function(w){return hasWinData(w);}));}
  function hasClientData(cl){return !!(cl.rooms&&cl.rooms.some(function(r){return hasRoomData(r)||r.windows&&r.windows.length>0;}));}

  // Usuwa osierocone variantGroup z pokoi (pokój sam w grupie bez wariantu B)
  function migrateClients(cls){
    return (cls||[]).map(function(cl){
      var rooms=cl.rooms||[];
      var grpCount={};
      rooms.forEach(function(r){if(r.variantGroup)grpCount[r.variantGroup]=(grpCount[r.variantGroup]||0)+1;});
      var cleaned=rooms.map(function(r){
        if(r.variantGroup&&grpCount[r.variantGroup]<2){
          var c=Object.assign({},r);
          delete c.variantGroup;delete c.variantLabel;delete c.variantBaseName;
          return c;
        }
        return r;
      });
      var changed=cleaned.some(function(r,i){return r!==rooms[i];});
      return changed?Object.assign({},cl,{rooms:cleaned}):cl;
    });
  }

  // Załaduj klientów z Supabase przy starcie
  React.useEffect(function(){
    Promise.all([sbApi.getClients(),sbApi.getDeals()]).then(function(results){
      setClients(migrateClients(results[0]||[]));
      setDeals(results[1]||[]);
      setLoading(false);
    }).catch(function(e){
      console.error("Błąd ładowania:",e);
      setLoading(false);
    });
  },[]);

  // ── ODSWIEZANIE LISTY KLIENTOW PO POWROCIE DO KARTY ────────────────
  // Lista ladowala sie RAZ, przy starcie. Gdy Paulina zakladala nowa wycene u
  // klienta, druga osoba nie widziala jej bez F5. Dociaganie z efektu
  // `staleClient` obejmuje wylacznie klienta AKTUALNIE otwartego, wiec nowych
  // pozycji na liscie nie pokazywalo.
  // Klient otwarty w tej karcie jest tu SWIADOMIE pomijany — ma wlasna, ostrozna
  // sciezke odswiezania (domkniecie niezapisanej pracy przed podmiana danych).
  // Nadpisanie go tutaj skasowaloby edycje sprzed sekundy.
  var curClientIdRef=React.useRef(curClientId);curClientIdRef.current=curClientId;
  var lastListReloadRef=React.useRef(0);
  React.useEffect(function(){
    if(offlineMode)return;
    var stopped=false;
    function reload(){
      if(stopped||document.hidden)return;
      // focus + visibilitychange potrafia wpasc razem — dlawimy do 1 na 5 s.
      var now=Date.now();
      // Do 2026-10 limit wynosil 5 s i kazde odswiezenie ciagnelo CALA tabele
      // clients (ciezkie `rooms`) — Supabase ostrzegal o wyczerpaniu Disk IO.
      // Teraz: 60 s i pobieramy pelne wiersze tylko tych klientow, ktorych
      // updated_at sie zmienil (lub ktorych jeszcze nie mamy).
      if(now-lastListReloadRef.current<60000)return;
      lastListReloadRef.current=now;
      sbApi.getClientsMeta().then(function(metas){
        var have={};
        (clientsRef.current||[]).forEach(function(cl){have[cl.id]=cl.updated_at;});
        var changed=(metas||[]).filter(function(m){return !(m.id in have)||have[m.id]!==m.updated_at;}).map(function(m){return m.id;});
        return Promise.all([sbApi.getClientsByIds(changed),sbApi.getDeals()]).then(function(r){
          return [r[0],r[1],metas||[]];
        });
      }).then(function(res){
        if(stopped)return;
        var changedRows=migrateClients(res[0]||[]);
        var changedById={};
        changedRows.forEach(function(cl){changedById[cl.id]=cl;});
        setClients(function(cs){
          var openId=curClientIdRef.current;
          var local=(cs||[]).find(function(cl){return cl.id===openId;});
          var byId={};
          (cs||[]).forEach(function(cl){byId[cl.id]=cl;});
          // Kolejnosc jak w getClients (id malejaco); usunieci z serwera znikaja.
          var fresh=res[2].map(function(m){return changedById[m.id]||byId[m.id];}).filter(Boolean)
            .sort(function(a,b){return b.id-a.id;});
          var merged=fresh.map(function(cl){return (local&&cl.id===openId)?local:cl;});
          // Klienci zalozeni offline nie istnieja jeszcze na serwerze \u2014 bez tego
          // odswiezenie listy skasowaloby ich razem z pomiarami.
          var tmp=(cs||[]).filter(function(cl){return typeof cl.id==="string"&&cl.id.indexOf("tmp_")===0;});
          // Klient zapisany w ciagu ostatnich ~20s moze jeszcze nie byc widoczny w tym
          // GET (wyscig timingiem miedzy zapisem a tym odswiezeniem w tle) \u2014 bez tego
          // np. klient dopiero co utworzony przez Asystenta AI znikal z listy tuz przed
          // przejsciem do jego karty (ekran "rooms" renderuje sie tylko gdy curClient!=null).
          var justAdded=(cs||[]).filter(function(cl){
            if(typeof cl.id==="string"&&cl.id.indexOf("tmp_")===0)return false;
            if(fresh.some(function(f){return f.id===cl.id;}))return false;
            var ts=cl.created_at?new Date(cl.created_at).getTime():0;
            return ts&&(Date.now()-ts)<20000;
          });
          return tmp.concat(justAdded).concat(merged);
        });
        setDeals(res[1]||[]);
      }).catch(function(){});
    }
    document.addEventListener("visibilitychange",reload);
    window.addEventListener("focus",reload);
    return function(){
      stopped=true;
      document.removeEventListener("visibilitychange",reload);
      window.removeEventListener("focus",reload);
    };
  },[offlineMode]);

  // Załaduj nadpisania tkanin z Cenników (Cenniki → Produkty) przy starcie.
  // Cicho pomijamy błąd — brak nadpisań = ceny bazowe z FABRICS, jak dotychczas.
  React.useEffect(function(){
    sbApi.getCatalogItems().then(primeFabricOverrides).catch(function(){});
  },[]);

  // Rabat, koszt wizyty i montaż z Podsumowania żyły tylko w stanie ekranu, więc
  // mail (ScreenMail) budował PDF bez nich. Zapisujemy je per klient w localStorage
  // (synchronicznie, bez wyścigów zapisów do bazy) — mail czyta stąd te same wartości.
  // Efekt zapisu MUSI stać przed efektem hydratacji poniżej: przy zmianie klienta
  // stan zawiera jeszcze wartości poprzedniego klienta i nie wolno ich zapisać pod nowym id.
  var adjOwnerRef=React.useRef(null);
  React.useEffect(function(){
    if(!curClientId||adjOwnerRef.current!==curClientId)return;
    try{localStorage.setItem("pd_adj_"+curClientId,JSON.stringify({mi:montazInput,mm:montazMode,de:discountEnabled,dm:discountMode,di:discountInput,ve:visitFeeEnabled,vi:visitFeeInput}));}catch(e){}
  },[curClientId,montazInput,montazMode,discountEnabled,discountMode,discountInput,visitFeeEnabled,visitFeeInput]);

  // Hydratuj lokalne pola Polecenie/Montaż z aktualnego klienta przy każdej zmianie klienta
  React.useEffect(function(){
    var cl=clients.find(function(c){return c.id===curClientId;});
    var adj=null;
    try{adj=JSON.parse(localStorage.getItem("pd_adj_"+curClientId)||"null");}catch(e){}
    setDiscountEnabled(!!(adj&&adj.de));
    setDiscountMode(adj&&adj.dm==="percent"?"percent":"amount");
    setDiscountInput(adj&&adj.di!=null?String(adj.di):"");
    // Koszt wizyty: baza (kolumny z migracji 0072) ma pierwszeństwo, localStorage to zapas
    if(cl&&cl.visit_fee_enabled!==undefined){
      setVisitFeeEnabled(!!cl.visit_fee_enabled);
      setVisitFeeInput(cl.visit_fee!=null&&cl.visit_fee!==""?String(cl.visit_fee):"250");
    }else{
      setVisitFeeEnabled(!!(adj&&adj.ve));
      setVisitFeeInput(adj&&adj.vi!=null?String(adj.vi):"250");
    }
    adjOwnerRef.current=curClientId;
    setCommissionInput(cl&&cl.commission!=null?String(cl.commission):"");
    setMontazInput(cl&&cl.install_fee!=null?String(cl.install_fee):"");
    setMontazMode(cl&&cl.install_fee_mode==="amount"?"amount":"percent");
  },[curClientId,clients.length]);

  // Przewiń na górę przy każdym otwarciu widoku okna
  React.useEffect(function(){
    if(screen==="detail")window.scrollTo({top:0,behavior:"instant"});
  },[screen,curWin&&curWin.id]);

  // Sync curWin do aktualnego okna w single-window mode (przez useEffect, nie podczas renderowania)
  React.useEffect(function(){
    if(screen==="windows"&&curClientId&&curRoomId){
      var cl=(clients||[]).find(function(c){return c.id===curClientId;});
      var room=cl?(cl.rooms||[]).find(function(r){return r.id===curRoomId;}):null;
      if(!room)return;
      var wins=room.windows||[];
      var isSingle=wins.length<=1;
      if(!isSingle)return;
      var sw=wins[0]||{id:"default_"+curRoomId,name:"",isDefault:true,products:[]};
      // Warunek na kontekst jest kluczowy: przy kolizji id ("default_1" u wielu
      // klientow) samo porownanie id NIE wykrywalo, ze curWin nalezy do kogos innego.
      if(!curWin||curWin.id!==sw.id||curWinCtxRef.current.c!==curClientId||curWinCtxRef.current.r!==curRoomId){
        curWinCtxRef.current={c:curClientId,r:curRoomId};
        setCurWin(JSON.parse(JSON.stringify(sw)));
      }
    }
  },[screen,curRoomId,curClientId]);

  // Przelicz edytowalne wiersze Wyceny Uproszczonej przy zmianie selekcji wariantów/prowizji
  React.useEffect(function(){
    if(!curClient)return;
    if(!simplRoomGroups.length)return;
    // Zaraz po przywroceniu draftu (openSimplifiedPreview) ten efekt i tak by
    // odpalil przez zmiane simplRoomGroups/simplSel — i nadpisal recznie
    // wpisane etykiety/ceny swiezym przeliczeniem. Gasimy go jednorazowo.
    if(simplSkipRebuildRef.current){simplSkipRebuildRef.current=false;return;}
    var c=(+commissionInput||0)/100;
    setSimplEditableRows(buildSimplifiedRows(curClient,computeSimplSelection(simplRoomGroups,simplSel),c));
  },[simplSel,simplRoomGroups,commissionInput,curClient]);

  // \u2500\u2500 Wykrywanie nieaktualnej karty \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  // Guard updated_at blokuje nadpisanie dopiero PRZY zapisie. Tutaj wykrywamy
  // rozjazd wczesniej: cyklicznie co 30 s i po powrocie do karty. Ref zamiast
  // zaleznosci od `clients` \u2014 inaczej interval restartowalby sie po kazdym zapisie.
  var [staleClient,setStaleClient]=React.useState(false);
  var clientsRef=React.useRef(clients);
  clientsRef.current=clients;

  React.useEffect(function(){
    if(!curClientId||offlineMode){setStaleClient(false);return;}
    var stopped=false;
    function check(){
      if(stopped||document.hidden)return;
      sbApi.getClientMeta(curClientId).then(function(meta){
        if(stopped||!meta||!meta.updated_at)return;
        var local=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
        if(!local||!local.updated_at||local.updated_at===meta.updated_at)return;
        // ROZJAZD. Do 2026-09-09 zapalalismy tylko ostrzezenie, a karta dalej
        // trzymala stary stan i przy pierwszym kliknieciu wysylala go jako
        // CALY `rooms` — cofajac prace zrobiona gdzie indziej (incydent Szostak:
        // 14 -> 11 produktow, Sypialnia znikala w calosci). Tablet Pauliny jest
        // na to najbardziej narazony: ikona na pulpicie otwiera KOLEJNA karte,
        // a system wznawia uspione karty z pamieci, bez przeladowania.
        // Teraz zamiast ostrzegac — dociagamy swiezy wiersz.
        if(winDirtyRef.current&&curWinRef.current&&curWinCtxRef.current.c){
          // Najpierw domykamy wlasna niezapisana prace u jej wlasciciela.
          // Po tym zapisie updated_at i tak sie zmieni, a kolejny check
          // (za 30 s / przy powrocie do karty) dociagnie polaczony stan.
          persistWin(curWinRef.current,curWinCtxRef.current.c,curWinCtxRef.current.r);
          winDirtyRef.current=false;
          return;
        }
        setStaleClient(true);
        sbApi.getClient(curClientId).then(function(fresh){
          if(stopped||!fresh)return;
          setClients(function(cs){
            return cs.map(function(cl){return cl.id===fresh.id?migrateClients([fresh])[0]:cl;});
          });
          // Okno trzymane w pamieci pochodzi ze starego stanu — czyscimy,
          // zeby autosave nie nadpisal wlasnie dociagnietych danych.
          setCurWin(null);
          curWinCtxRef.current={c:null,r:null};
          winDirtyRef.current=false;
          setStaleClient(false);
        }).catch(function(){});
      }).catch(function(){});
    }
    var t=setInterval(check,30000);
    document.addEventListener("visibilitychange",check);
    window.addEventListener("focus",check);
    check();
    return function(){
      stopped=true;clearInterval(t);
      document.removeEventListener("visibilitychange",check);
      window.removeEventListener("focus",check);
    };
  },[curClientId,offlineMode]);

  // Zapisz zmiany w Supabase z debounce.
  // Zapis jest BEZWARUNKOWY. Optymistyczna blokada (updated_at=eq.) zostala
  // wycofana 2026-08-25: generowala falszywe konflikty (wlasny debounce, karta
  // w tle, trigger snapshotow) i blokowala edycje wlascicielce danych, kasujac
  // jej wprowadzone zmiany. Przed cicha utrata wyceny chroni teraz guard
  // liczby produktow w updateClient() + historia wersji w client_snapshots.
  function saveClientToSb(id, data){
    if(offlineMode){
      var offlineQuotes=[];
      try{
        var stored=localStorage.getItem("pd_offline_quotes");
        if(stored)offlineQuotes=JSON.parse(stored);
      }catch(e){}
      var existing=offlineQuotes.findIndex(function(q){return q.id===id;});
      var quote={id:id,data:data,timestamp:Date.now()};
      if(existing>=0){offlineQuotes[existing]=quote;}else{offlineQuotes.push(quote);}
      try{
        localStorage.setItem("pd_offline_quotes",JSON.stringify(offlineQuotes));
        setSaveStatus("ok");
        setTimeout(function(){setSaveStatus(null);},1500);
      }catch(e){
        console.error("Błąd zapisu offline:",e);
        setSaveStatus("error");
      }
      return;
    }
    setSaveStatus("saving");
    sbApi.updateClient(id, data).then(function(rows){
      var fresh=Array.isArray(rows)?rows[0]:rows;
      if(fresh&&fresh.updated_at){
        setClients(function(cs){return cs.map(function(cl){return cl.id===id?mg(cl,{updated_at:fresh.updated_at}):cl;});});
      }
      setSaveStatus("ok");
      setTimeout(function(){setSaveStatus(null);},1500);
    }).catch(function(e){
      console.error("Błąd zapisu:",e);
      setSaveStatus("error");
    });
  }

  // Liczy produkty w rooms \u2014 do wykrywania podejrzanie duzej utraty danych.
  function countProducts(rooms){
    return (rooms||[]).reduce(function(a,r){
      return a+(r.windows||[]).reduce(function(b,w){return b+((w.products||[]).length);},0);
    },0);
  }

  function updateClient(id,fn){
    setClients(function(cs){
      var prev=cs.find(function(cl){return cl.id===id;});
      var updated=cs.map(function(cl){return cl.id===id?fn(cl):cl;});
      var newCl=updated.find(function(cl){return cl.id===id;});
      if(newCl){
        // Guard: nagly spadek liczby produktow o >50% (przy min. 3) prawie zawsze
        // oznacza zapis ze starej karty albo blad, a nie swiadome usuwanie.
        var before=countProducts(prev&&prev.rooms), after=countProducts(newCl.rooms);
        // Prog ostrzejszy, gdy karta jest nieaktualna (ktos zapisal z innego
        // urzadzenia) \u2014 wtedy KAZDY ubytek produktow jest podejrzany.
        if((before>=3&&after<Math.ceil(before/2))||(staleClient&&after<before)){
          var ok=window.confirm("UWAGA \u2014 ta zmiana usuwa "+(before-after)+" z "+before+" produkt\u00f3w tego klienta.\n\nJe\u015bli to nie by\u0142o zamierzone, kliknij Anuluj i od\u015bwie\u017c stron\u0119 (F5).\n\nZapisa\u0107 mimo to?");
          if(!ok)return cs;
        }
        saveClientToSb(id,Object.assign({name:newCl.name,addr:newCl.addr,phone:newCl.phone||'',email:newCl.email||'',rooms:newCl.rooms,commission:newCl.commission||'',install_fee:newCl.install_fee||'',install_fee_mode:newCl.install_fee_mode||'percent',offer_draft:newCl.offer_draft||null,karnisz_draft:newCl.karnisz_draft||null,fabric_draft:newCl.fabric_draft||null,simpl_draft:newCl.simpl_draft||null,sewing_draft:newCl.sewing_draft||null},newCl.quote_label!==undefined?{quote_label:newCl.quote_label||null}:{},newCl.visit_fee_enabled!==undefined?{visit_fee_enabled:!!newCl.visit_fee_enabled,visit_fee:newCl.visit_fee!=null?String(newCl.visit_fee):null}:{}));
      }
      return updated;
    });
  }

  // Koszt wizyty pomiarowej zapamiętywany na kliencie (clients.visit_fee_enabled / visit_fee,
  // migracja 0072) — tak samo jak Polecenie i Montaż. Pola trafiają do zapisu tylko gdy
  // kolumny istnieją (klient załadowany z bazy po migracji ma visit_fee_enabled !== undefined),
  // żeby brak migracji nie zablokował zapisu całej karty klienta; wtedy zostaje localStorage.
  function persistVisitFee(patch){
    if(!curClientId)return;
    updateClient(curClientId,function(cl){
      return cl.visit_fee_enabled===undefined?cl:mg(cl,patch);
    });
  }

  function addClient(name,addr,phone,email,postal,city,contactId,quoteLabel){
    // TRYB OFFLINE: do 2026-09-09 ta funkcja i tak strzelala do Supabase, a blad
    // ladowal wylacznie w console.error. Paulina na pomiarze wpisywala klienta,
    // dostawala ekran pomieszczen i pracowala dalej \u2014 a klient nigdy nie powstal
    // i po powrocie do listy go nie bylo. Teraz nowy klient czeka lokalnie
    // (pd_offline_new_clients) i jest zakladany przy synchronizacji.
    if(offlineMode){
      var tmpId="tmp_"+Date.now()+"_"+Math.random().toString(36).slice(2,7);
      var payload={name:name,addr:addr,phone:phone||"",email:email||"",postal:postal||"",city:city||"",
        rooms:[{id:Date.now(),name:"Salon",img:IMG_ROOM_SALON,windows:[]}]};
      if(contactId)payload.contact_id=contactId;
      if(quoteLabel)payload.quote_label=quoteLabel;
      var pend=[];
      try{var raw=localStorage.getItem("pd_offline_new_clients");if(raw)pend=JSON.parse(raw);}catch(e){}
      pend.push({id:tmpId,payload:payload,timestamp:Date.now()});
      try{localStorage.setItem("pd_offline_new_clients",JSON.stringify(pend));}
      catch(e){alert("Nie uda\u0142o si\u0119 zapisa\u0107 klienta w pami\u0119ci urz\u0105dzenia: "+e.message);return;}
      setClients(function(cs){return [mg(payload,{id:tmpId,status:"nowe"})].concat(cs);});
      setCurClientId(tmpId);
      setScreen("rooms");
      return;
    }
    sbApi.addClient(name,addr,phone,email,postal,city,contactId,quoteLabel).then(function(data){
      var newCl=data&&data[0]?data[0]:null;
      // Wczesniej podstawialismy tu atrape z id:Date.now() \u2014 klient wygladal na
      // zapisanego, a kazdy pozniejszy PATCH szedl na nieistniejacy wiersz.
      if(!newCl||!newCl.id){
        alert("Klient NIE zosta\u0142 zapisany \u2014 serwer nie zwr\u00f3ci\u0142 nowego wiersza.\n\nSpr\u00f3buj ponownie.");
        return;
      }
      setClients(function(cs){return [newCl].concat(cs);});
      setCurClientId(newCl.id);
      setScreen("rooms");
    }).catch(function(e){
      console.error("Błąd dodawania klienta:",e);
      alert("Klient NIE zosta\u0142 zapisany.\n\n"+(e.message||"")+"\n\nSprawd\u017a po\u0142\u0105czenie i spr\u00f3buj ponownie. Je\u015bli jeste\u015b bez zasi\u0119gu \u2014 w\u0142\u0105cz tryb OFFLINE, wtedy klient poczeka na synchronizacj\u0119.");
    });
  }

  function duplicateClient(cl){
    var copiedRooms=JSON.parse(JSON.stringify(cl.rooms||[]));
    copiedRooms=copiedRooms.map(function(r){
      return mg(r,{
        windows:(r.windows||[]).map(function(w){
          return mg(w,{
            id:"w_"+Date.now()+"_"+Math.floor(Math.random()*1e6),
            products:(w.products||[]).map(function(pr){
              return mg(pr,{id:"p_"+Date.now()+"_"+Math.floor(Math.random()*1e6)});
            })
          });
        })
      });
    });
    var payload={
      name:(cl.name||"")+" (kopia)",
      addr:cl.addr||"",
      postal:cl.postal||"",
      city:cl.city||"",
      phone:cl.phone||"",
      email:cl.email||"",
      rooms:copiedRooms,
      status:"nowe",
      commission:cl.commission||null,
      install_fee:cl.install_fee||null,
      install_fee_mode:cl.install_fee_mode||"percent"
    };
    if(cl.visit_fee_enabled!==undefined){payload.visit_fee_enabled=!!cl.visit_fee_enabled;payload.visit_fee=cl.visit_fee!=null?String(cl.visit_fee):null;}
    if(cl.quote_label)payload.quote_label=cl.quote_label;
    sbApi.addClientFull(payload).then(function(data){
      var newCl=data&&data[0]?data[0]:mg(payload,{id:Date.now()});
      setClients(function(cs){return [newCl].concat(cs);});
      setCurClientId(newCl.id);
      setScreen("rooms");
    }).catch(function(e){alert("B\u0142\u0105d kopiowania: "+e.message);});
  }

  function openClient(id){
    // Zalegly autosave leci do WLASCIWEGO klienta, a curWin/curRoomId czyscimy,
    // zeby okno nie wedrowalo miedzy kartami klientow.
    if(winDirtyRef.current&&curWinRef.current){
      persistWin(curWinRef.current,curWinCtxRef.current.c,curWinCtxRef.current.r);
      winDirtyRef.current=false;
    }
    if(id!==curClientId){
      setCurWin(null);setCurRoomId(null);
      curWinCtxRef.current={c:null,r:null};
    }
    setCurClientId(id);setScreen("rooms");
  }
  function openRoom(id){
    // Ensure the room has at least a default window
    updateClient(curClientId,function(cl){
      var newRooms=(cl.rooms||[]).map(function(r){
        if(r.id!==id)return r;
        if((r.windows||[]).length===0){
          return mg(r,{windows:[{id:"default_"+r.id,name:"",isDefault:true,products:[]}]});
        }
        return r;
      });
      return mg(cl,{rooms:newRooms});
    });
    setCurRoomId(id);setScreen("windows");
  }
  function openWin(w){
    curWinCtxRef.current={c:curClientId,r:curRoomId};
    setCurWin(JSON.parse(JSON.stringify(w)));setScreen("detail");
  }
  // Podpis pod pomieszczeniem: okna liczone osobno od pozycji "Inny" (outside:true).
  function roomCountLabel(r){
    var wins=r.windows||[];
    var nOut=wins.filter(function(w){return w.outside;}).length;
    var n=wins.length-nOut;
    var m10=n%10,m100=n%100;
    var oknaWord=n===1?"okno":(m10>=2&&m10<=4&&!(m100>=12&&m100<=14))?"okna":"okien";
    var parts=[];
    if(n>0||nOut===0)parts.push(n+" "+oknaWord);
    if(nOut>0)parts.push(nOut+" inny");
    return parts.join(" + ");
  }
  function newWin(name){
    curWinCtxRef.current={c:curClientId,r:curRoomId};
    // Gole Date.now() potrafilo dac to samo id na dwoch urzadzeniach naraz.
    setCurWin({id:Date.now()+"_"+Math.random().toString(36).slice(2,7),name:name,products:[]});setScreen("detail");
  }

  // ── VARIANT LOGIC ──
  function duplicateWinAsVariant(win){
    updateClient(curClientId,function(cl){
      var newRooms=(cl.rooms||[]).map(function(r){
        if(r.id!==curRoomId)return r;
        var wins=r.windows||[];
        // check if this window already has a variantGroup
        var grpId=win.variantGroup||("vg_"+win.id);
        var letters="ABCDEFGHIJ";
        var isFirstVariant=!win.variantGroup;
        // rename original to Wariant A if not yet in a group
        var newWins=wins.map(function(w){
          if(w.id!==win.id)return w;
          if(!w.variantGroup){
            var baseName=w.name;
            return mg(w,{variantGroup:grpId,variantLabel:"A",variantBaseName:baseName,name:baseName+" \u2014 Wariant A"});
          }
          return w;
        });
        // count how many are now in the group (after renaming original) → next letter index
        var countInGroup=newWins.filter(function(w){return w.variantGroup===grpId;}).length;
        var nextLetter=letters[countInGroup]||"?"; // countInGroup=1 after first rename → index 1 = "B"
        // build new variant window (deep copy of source window, which is the one clicked)
        var srcWin=newWins.find(function(w){return w.id===win.id;})||win;
        var baseName=srcWin.variantBaseName||win.name;
        var newVariant=JSON.parse(JSON.stringify(srcWin));
        newVariant.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
        newVariant.variantGroup=grpId;
        newVariant.variantLabel=nextLetter;
        newVariant.variantBaseName=baseName;
        newVariant.name=baseName+" \u2014 Wariant "+nextLetter;
        newWins=newWins.concat([newVariant]);
        return mg(r,{windows:newWins});
      });
      return mg(cl,{rooms:newRooms});
    });
  }

  // Wariant Marszczenie: kopiuje okno, zmienia mars zasłon/firan na nextMars
  function duplicateWinAsVariantMarszczenie(win){
    // detect current mars of first zaslona/firana to suggest next value
    var firstCurtain=(win.products||[]).find(function(p){return p.type==="zaslona"||p.type==="firana";});
    if(!firstCurtain){alert("Brak zas\u0142ony/firany w tym oknie \u2014 Wariant Marszczenie nie ma zastosowania.");return;}
    var curMars=+(firstCurtain.c&&firstCurtain.c.mars!=null?firstCurtain.c.mars:1.5);
    // toggle: 150% → 200%, 200% → 150%
    var nextMars=(+curMars.toFixed(2)===1.5)?2.0:1.5;
    var nextMarsPct=Math.round(nextMars*100)+"%";

    updateClient(curClientId,function(cl){
      var newRooms=(cl.rooms||[]).map(function(r){
        if(r.id!==curRoomId)return r;
        var wins=r.windows||[];
        var grpId=win.variantGroup||("vg_"+win.id);
        // rename original to Wariant A if first time
        var newWins=wins.map(function(w){
          if(w.id!==win.id)return w;
          if(!w.variantGroup){
            var baseName=w.name;
            return mg(w,{variantGroup:grpId,variantLabel:"A",variantBaseName:baseName,name:baseName+" \u2014 Wariant A"});
          }
          return w;
        });
        var countInGroup=newWins.filter(function(w){return w.variantGroup===grpId;}).length;
        var letters="ABCDEFGHIJ";
        var nextLetter=letters[countInGroup]||"?";
        var srcWin=newWins.find(function(w){return w.id===win.id;})||win;
        var baseName=srcWin.variantBaseName||win.name;
        var newVariant=JSON.parse(JSON.stringify(srcWin));
        newVariant.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
        newVariant.variantGroup=grpId;
        newVariant.variantLabel=nextLetter;
        newVariant.variantBaseName=baseName;
        newVariant.name=baseName+" \u2014 Wariant "+nextLetter+" ("+nextMarsPct+")";
        // change mars on all zaslona/firana products
        newVariant.products=(newVariant.products||[]).map(function(p){
          if(p.type==="zaslona"||p.type==="firana"){
            return mg(p,{c:mg(p.c||{},{mars:nextMars.toFixed(2)})});
          }
          return p;
        });
        newWins=newWins.concat([newVariant]);
        return mg(r,{windows:newWins});
      });
      return mg(cl,{rooms:newRooms});
    });
  }

  // ── VARIANT ROOM LOGIC ──
  function duplicateRoomAsVariant(room){
    updateClient(curClientId,function(cl){
      var rooms=cl.rooms||[];
      var grpId=room.variantGroup||("rvg_"+room.id);
      var letters="ABCDEFGHIJ";
      var newRooms=rooms.map(function(r){
        if(r.id!==room.id)return r;
        if(!r.variantGroup){
          var baseName=r.name;
          return mg(r,{variantGroup:grpId,variantLabel:"A",variantBaseName:baseName,name:baseName});
        }
        return r;
      });
      var countInGroup=newRooms.filter(function(r){return r.variantGroup===grpId;}).length;
      var nextLetter=letters[countInGroup]||"?";
      var srcRoom=newRooms.find(function(r){return r.id===room.id;})||room;
      var baseName=srcRoom.variantBaseName||room.name;
      var newVariant=JSON.parse(JSON.stringify(srcRoom));
      newVariant.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
      newVariant.windows=(newVariant.windows||[]).map(function(w){
        return mg(w,{id:Date.now()+"_"+Math.random().toString(36).slice(2,7)});
      });
      newVariant.variantGroup=grpId;
      newVariant.variantLabel=nextLetter;
      newVariant.variantBaseName=baseName;
      newVariant.name=baseName;
      return mg(cl,{rooms:newRooms.concat([newVariant])});
    });
  }

  // Wsadowy wariant: dla listy pomieszczeń robi to co duplicateRoomAsVariant,
  // dodatkowo wprowadzając wybrane zmiany (ops) w produktach — patrz
  // ModalVariantAdvisor. ops (wszystkie pola opcjonalne):
  //   curtainFabric:{from,to}, curtainColor:{from,to}, curtainModel:"falda"|"wave"|"tasma",
  //   curtainMars:"1.50", roletaFabric:{from,to}, roletaColor:{from,to},
  //   roletaModel:"relax"|"print"|"back"|"front"|"cascade"|"duo",
  //   jzColor:{jt,from,to}, prestigeColor:<v z PRESTIGE_KOLORY>,
  //   kdColor:<id z KD_KOLORY>, szynaBrand:""|"msigma",
  //   karnElBrand:"premium"|"somfy" (karnisz / prestige_round / prestige_square), clearMp:true
  // Kolejna "rzecz do wariowania" = nowe pole w ops + nowy warunek tutaj, bez
  // ruszania reszty (patrz też ModalVariantAdvisor w ModalRoom.jsx).
  function applyVariantAdvisor(roomIds,ops){
    if(!curClientId||!roomIds||!roomIds.length)return;
    ops=ops||{};
    updateClient(curClientId,function(cl){
      var rooms=(cl.rooms||[]).slice();
      var letters="ABCDEFGHIJ";
      roomIds.forEach(function(roomId){
        var idx=rooms.findIndex(function(r){return String(r.id)===String(roomId);});
        if(idx<0)return;
        var room=rooms[idx];
        var grpId=room.variantGroup||("rvg_"+room.id);
        if(!room.variantGroup){
          var baseName0=room.name;
          room=mg(room,{variantGroup:grpId,variantLabel:"A",variantBaseName:baseName0,name:baseName0});
          rooms[idx]=room;
        }
        var countInGroup=rooms.filter(function(r){return r.variantGroup===grpId;}).length;
        var nextLetter=letters[countInGroup]||"?";
        var baseName=room.variantBaseName||room.name;
        var newVariant=JSON.parse(JSON.stringify(room));
        newVariant.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
        newVariant.windows=(newVariant.windows||[]).map(function(w){
          var nw=mg(w,{id:Date.now()+"_"+Math.random().toString(36).slice(2,7)});
          nw.products=(nw.products||[]).map(function(pr){
            var isCurtain=pr.type==="zaslona"||pr.type==="firana";
            var isRoleta=pr.type==="roleta";
            var next=pr;
            if(isCurtain&&ops.curtainFabric&&(next.fabName||next.fabManName)===ops.curtainFabric.from){
              next=mg(next,{fabName:ops.curtainFabric.to.name,fabP:ops.curtainFabric.to.brutto,fabW:ops.curtainFabric.to.width,fabMan:null,fabManName:null});
            }
            if(isCurtain&&ops.curtainColor&&(next.c&&next.c.kolor)===ops.curtainColor.from){
              next=mg(next,{c:mg(next.c||{},{kolor:ops.curtainColor.to})});
            }
            if(isCurtain&&ops.curtainModel){
              next=mg(next,{c:mg(next.c||{},{model:ops.curtainModel})});
            }
            if(isCurtain&&ops.curtainMars){
              next=mg(next,{c:mg(next.c||{},{mars:ops.curtainMars})});
            }
            if(isRoleta&&ops.roletaFabric&&(next.fabName||next.fabManName)===ops.roletaFabric.from){
              next=mg(next,{fabName:ops.roletaFabric.to.name,fabP:ops.roletaFabric.to.brutto,fabW:ops.roletaFabric.to.width,fabMan:null,fabManName:null});
            }
            if(isRoleta&&ops.roletaColor&&(next.c&&next.c.kolor)===ops.roletaColor.from){
              next=mg(next,{c:mg(next.c||{},{kolor:ops.roletaColor.to})});
            }
            if(isRoleta&&ops.roletaModel){
              next=mg(next,{c:mg(next.c||{},{rModel:ops.roletaModel})});
            }
            if(pr.type==="zaluzja"&&ops.jzColor&&((next.c&&next.c.jt)||"al25")===ops.jzColor.jt&&(next.c&&next.c.jzColor)===ops.jzColor.from){
              next=mg(next,{c:mg(next.c||{},{jzColor:ops.jzColor.to})});
            }
            if((pr.type==="prestige_round"||pr.type==="prestige_square")&&ops.prestigeColor){
              next=mg(next,{c:mg(next.c||{},{pKolor:ops.prestigeColor})});
            }
            if(pr.type==="karnisz_dek"&&ops.kdColor){
              next=mg(next,{kdKolor:ops.kdColor});
            }
            if(pr.type==="szyna"&&ops.szynaBrand!=null){
              next=mg(next,{c:mg(next.c||{},{ksBrand:ops.szynaBrand})});
            }
            if(ops.karnElBrand&&(pr.type==="karnisz"||pr.type==="prestige_round"||pr.type==="prestige_square")){
              // Marka karnisza elektrycznego (c.kBrand). Pozycje bez kBrand to stare "premium"
              // (jak w ProdCard.curBrand) — przy celu "premium" nic nie zmieniamy.
              var curKB=(next.c&&next.c.kBrand)==="somfy"?"somfy":"premium";
              if(curKB!==ops.karnElBrand){
                var oldC=next.c||{};
                var nc=Object.assign({},oldC);
                // Pola zależne od marki (napęd, piloty, centralka, ładowarka...) mają inne
                // listy wartości w Premium i Somfy — nieprzeniesione po cichu wypadałyby z ceny.
                ["plNap","plKolor","plPilot","plPilotKolor","plPrzel","plCentralka",
                 "mdNap","mdSlim","mdKolor","mdPodtynk","mdPilot","mdScienny","mdPrzel","mdCentralka",
                 "pn","pp","pcn","lad"].forEach(function(k){delete nc[k];});
                nc.kBrand=ops.karnElBrand;
                if(pr.type==="karnisz"){
                  // Premium Line ma szynę SLIM w cenie bazowej — w MD Line to dopłata, więc ją włączamy.
                  if(ops.karnElBrand==="somfy"){nc.mdSlim=true;nc.mdKolor=oldC.plKolor||"bialy";}
                  else{nc.plKolor=(oldC.mdSlim&&oldC.mdKolor)||"bialy";}
                }
                var np=Object.assign({},next.par||{});
                ["plPilotQty","plPrzelQty","mdPilotQty","mdScQty","mdPrzelQty","mdWspQty"].forEach(function(k){delete np[k];});
                next=mg(next,{c:nc,par:np});
              }
            }
            if(ops.clearMp){
              next=mg(next,{mp:null});
            }
            return next;
          });
          return nw;
        });
        newVariant.variantGroup=grpId;
        newVariant.variantLabel=nextLetter;
        newVariant.variantBaseName=baseName;
        newVariant.name=baseName;
        rooms.push(newVariant);
      });
      return mg(cl,{rooms:rooms});
    });
  }

  function addRoom(name,img){
    var newRoom={id:Date.now(),name:name,img:img||null,windows:[]};
    updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).concat([newRoom])});});
  }

  function moveRoom(roomId,dir){
    updateClient(curClientId,function(cl){
      var rooms=(cl.rooms||[]).slice();
      var idx=rooms.findIndex(function(r){return r.id===roomId;});
      if(idx<0)return cl;
      var grp=rooms[idx].variantGroup;
      var blockIdxs=grp
        ?rooms.map(function(_,i){return i;}).filter(function(i){return rooms[i].variantGroup===grp;})
        :[idx];
      var blockStart=blockIdxs[0];var blockEnd=blockIdxs[blockIdxs.length-1];
      if(dir===-1&&blockStart===0)return cl;
      if(dir===1&&blockEnd===rooms.length-1)return cl;
      var before=rooms.slice(0,blockStart);
      var block=rooms.slice(blockStart,blockEnd+1);
      var after=rooms.slice(blockEnd+1);
      var pivot;
      if(dir===-1){pivot=before.pop();return mg(cl,{rooms:before.concat(block).concat([pivot]).concat(after)});}
      else{pivot=after.shift();return mg(cl,{rooms:before.concat([pivot]).concat(block).concat(after)});}
    });
  }

  // \u2500\u2500 AUTOSAVE OKNA \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  // Do 2026-08-25 edycje produktow zyly wylacznie w stanie `curWin` i trafialy do
  // kolumny `rooms` dopiero po kliknieciu "Zapisz" / "Zapisz okno". Wyjscie z ekranu
  // bez klikniecia = cicha utrata pracy, ktorej NIE ratuje historia wersji —
  // client_snapshots odklada tylko to, co doszlo do bazy.
  // Teraz: zapis z debounce 1.5 s + flush przy ukryciu karty + ostrzezenie
  // beforeunload, gdyby debounce nie zdazyl polecec przed zamknieciem.

  // Zapisuje podane okno do rooms wlasciwego pomieszczenia.
  // Kontekst (klient + pomieszczenie) pochodzi Z MOMENTU OTWARCIA OKNA, a nie
  // z biezacych curClientId/curRoomId. Bez tego zalegly autosave po przejsciu
  // do innego klienta zapisywal okno U NIEGO (incydent 2026-09: wymiary z
  // pomieszczenia klienta A ladowaly pod klientem B). Dodatkowo pierwszy pokoj
  // kazdego klienta mial id=1, wiec domyslne okno mialo id "default_1" u
  // wszystkich — kolizja id zamieniala doklejenie w ciche NADPISANIE.
  function persistWin(w,cid,rid){
    var c=(cid!=null?cid:curWinCtxRef.current.c);
    var r=(rid!=null?rid:curWinCtxRef.current.r);
    if(!w||!c||!r)return;
    updateClient(c,function(cl){
      var newRooms=(cl.rooms||[]).map(function(rr){
        if(rr.id!==r)return rr;
        var found=(rr.windows||[]).find(function(x){return x.id===w.id;});
        var newWins=found?(rr.windows||[]).map(function(x){return x.id===w.id?w:x;}):(rr.windows||[]).concat([w]);
        return mg(rr,{windows:newWins});
      });
      return mg(cl,{rooms:newRooms});
    });
  }

  var curWinRef=React.useRef(curWin);curWinRef.current=curWin;
  // Do kogo nalezy okno trzymane w `curWin`. Ustawiane ZAWSZE razem z setCurWin.
  var curWinCtxRef=React.useRef({c:null,r:null});
  var winDirtyRef=React.useRef(false);
  var flushWinRef=React.useRef(function(){});
  // Nadpisywane przy kazdym renderze — dzieki temu efekt z pusta lista zaleznosci
  // wola zawsze aktualna wersje, bez stale closure na curClientId/curRoomId.
  flushWinRef.current=function(){
    if(!winDirtyRef.current)return;
    persistWin(curWinRef.current);
    winDirtyRef.current=false;
  };

  React.useEffect(function(){
    if(screen!=="detail"&&screen!=="windows")return;
    if(!curWin||!curClientId||!curRoomId)return;
    var ctx=curWinCtxRef.current;
    // curWin pochodzi z innego klienta/pomieszczenia (przelaczenie karty przed
    // uplywem debounce). Domykamy zapis U WLASCICIELA i wychodzimy — nigdy nie
    // przepisujemy tego okna pod biezacego klienta.
    if(ctx.c!==curClientId||ctx.r!==curRoomId){
      if(winDirtyRef.current&&ctx.c&&ctx.r)persistWin(curWin,ctx.c,ctx.r);
      winDirtyRef.current=false;
      return;
    }
    // Porownanie z wersja juz w bazie — chroni przed zbednym PATCH-em tuz po
    // otwarciu okna (openWin robi kopie identyczna z zapisana).
    var cl=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
    var room=cl?(cl.rooms||[]).find(function(r){return r.id===curRoomId;}):null;
    var saved=room?(room.windows||[]).find(function(w){return w.id===curWin.id;}):null;
    if(saved&&JSON.stringify(saved)===JSON.stringify(curWin)){
      winDirtyRef.current=false;
      return;
    }
    winDirtyRef.current=true;
    var t=setTimeout(function(){
      persistWin(curWin,ctx.c,ctx.r);
      winDirtyRef.current=false;
    },1500);
    return function(){clearTimeout(t);};
  },[curWin,curClientId,curRoomId,screen]);

  // Flush przy ukryciu karty (przelaczenie zakladki, minimalizacja, zamkniecie
  // aplikacji na telefonie) + ostrzezenie przy zamykaniu okna przegladarki.
  React.useEffect(function(){
    function onHide(){if(document.hidden)flushWinRef.current();}
    function onBeforeUnload(e){
      if(!winDirtyRef.current)return;
      flushWinRef.current();
      e.preventDefault();e.returnValue="";return "";
    }
    document.addEventListener("visibilitychange",onHide);
    window.addEventListener("pagehide",function(){flushWinRef.current();});
    window.addEventListener("beforeunload",onBeforeUnload);
    return function(){
      document.removeEventListener("visibilitychange",onHide);
      window.removeEventListener("beforeunload",onBeforeUnload);
    };
  },[]);

  // ── AUTOSAVE PODGLĄDU WYCENY SZCZEGÓŁOWEJ (offerPreview) ───────────
  // Do 2026-09-16 wiersze/uwagi/ważność oferty na ekranie "Zamówienie —
  // podgląd" żyły wyłącznie w lokalnym stanie: powrót do "sum" i ponowne wejście
  // w podgląd (albo odświeżenie strony / zawieszona karta na tablecie) kasowało
  // wszystkie ręczne poprawki bez ostrzeżenia. Zapisujemy teraz draft do
  // offer_draft klienta, tym samym wzorcem debounce co edycja okna (curWin).
  var offerDraftFlushRef=React.useRef(function(){});
  offerDraftFlushRef.current=function(){
    if(!offerDraftDirtyRef.current||!curClientId)return;
    updateClient(curClientId,function(cl){return mg(cl,{offer_draft:offerDraftRef.current});});
    offerDraftDirtyRef.current=false;
  };
  React.useEffect(function(){
    if(screen!=="offerPreview"||!curClientId)return;
    // Porownanie z wersja juz zapisana — chroni przed zbednym PATCH-em tuz po
    // otwarciu ekranu (openOfferPreview odtwarza draft identyczny z zapisanym).
    var cl=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
    var saved=cl?cl.offer_draft:null;
    var current=offerDraftRef.current;
    if(saved&&JSON.stringify(saved)===JSON.stringify(current)){
      offerDraftDirtyRef.current=false;
      return;
    }
    offerDraftDirtyRef.current=true;
    var t=setTimeout(function(){offerDraftFlushRef.current();},1500);
    return function(){clearTimeout(t);};
  },[offerPreviewRows,offerNotes,offerValidUntil,screen,curClientId]);

  // Flush przy ukryciu karty / zamknieciu, tak samo jak przy oknie.
  React.useEffect(function(){
    function onHide(){if(document.hidden)offerDraftFlushRef.current();}
    function onBeforeUnloadOfferDraft(e){
      if(!offerDraftDirtyRef.current)return;
      offerDraftFlushRef.current();
      e.preventDefault();e.returnValue="";return "";
    }
    document.addEventListener("visibilitychange",onHide);
    window.addEventListener("pagehide",function(){offerDraftFlushRef.current();});
    window.addEventListener("beforeunload",onBeforeUnloadOfferDraft);
    return function(){
      document.removeEventListener("visibilitychange",onHide);
      window.removeEventListener("beforeunload",onBeforeUnloadOfferDraft);
    };
  },[]);

  // ── AUTOSAVE PODGLĄDÓW: karnisze / szyny / tkanina / Wycena Uproszczona ──
  // Ten sam mechanizm i to samo uzasadnienie co przy offer_draft powyżej —
  // powielone na pozostałe ekrany "podgląd przed wygenerowaniem".

  var karniszDraftFlushRef=React.useRef(function(){});
  karniszDraftFlushRef.current=function(){
    if(!karniszDraftDirtyRef.current||!curClientId)return;
    updateClient(curClientId,function(cl){return mg(cl,{karnisz_draft:karniszDraftRef.current});});
    karniszDraftDirtyRef.current=false;
  };
  React.useEffect(function(){
    if(screen!=="karniszPreview"||!curClientId)return;
    var cl=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
    var saved=cl?cl.karnisz_draft:null;
    var current=karniszDraftRef.current;
    if(saved&&JSON.stringify(saved)===JSON.stringify(current)){karniszDraftDirtyRef.current=false;return;}
    karniszDraftDirtyRef.current=true;
    var t=setTimeout(function(){karniszDraftFlushRef.current();},1500);
    return function(){clearTimeout(t);};
  },[karniszPreviewRows,karniszNotes,karniszNotesKs,karniszNotesKr,screen,curClientId]);

  var fabricDraftFlushRef=React.useRef(function(){});
  fabricDraftFlushRef.current=function(){
    if(!fabricDraftDirtyRef.current||!curClientId)return;
    updateClient(curClientId,function(cl){return mg(cl,{fabric_draft:fabricDraftRef.current});});
    fabricDraftDirtyRef.current=false;
  };
  React.useEffect(function(){
    if(screen!=="fabricPreview"||!curClientId)return;
    var cl=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
    var saved=cl?cl.fabric_draft:null;
    var current=fabricDraftRef.current;
    if(saved&&JSON.stringify(saved)===JSON.stringify(current)){fabricDraftDirtyRef.current=false;return;}
    fabricDraftDirtyRef.current=true;
    var t=setTimeout(function(){fabricDraftFlushRef.current();},1500);
    return function(){clearTimeout(t);};
  },[fabricPreviewRows,fabricNotes,fabricSewingHouse,fabricSewingHouseCustom,screen,curClientId]);

  var simplDraftFlushRef=React.useRef(function(){});
  simplDraftFlushRef.current=function(){
    if(!simplDraftDirtyRef.current||!curClientId)return;
    updateClient(curClientId,function(cl){return mg(cl,{simpl_draft:simplDraftRef.current});});
    simplDraftDirtyRef.current=false;
  };
  React.useEffect(function(){
    if(screen!=="simplifiedPreview"||!curClientId)return;
    var cl=(clientsRef.current||[]).find(function(c){return c.id===curClientId;});
    var saved=cl?cl.simpl_draft:null;
    var current=simplDraftRef.current;
    if(saved&&JSON.stringify(saved)===JSON.stringify(current)){simplDraftDirtyRef.current=false;return;}
    simplDraftDirtyRef.current=true;
    var t=setTimeout(function(){simplDraftFlushRef.current();},1500);
    return function(){clearTimeout(t);};
  },[simplEditableRows,simplSel,simplValidUntil,simplDisc,screen,curClientId]);

  // Flush przy ukryciu karty / zamknieciu dla wszystkich czterech powyzej —
  // tak samo jak przy oknie i offer_draft.
  React.useEffect(function(){
    function onHide(){
      if(!document.hidden)return;
      karniszDraftFlushRef.current();
      fabricDraftFlushRef.current();
      simplDraftFlushRef.current();
    }
    function onPageHide(){
      karniszDraftFlushRef.current();
      fabricDraftFlushRef.current();
      simplDraftFlushRef.current();
    }
    function onBeforeUnloadPreviewDrafts(e){
      var dirty=karniszDraftDirtyRef.current||fabricDraftDirtyRef.current||simplDraftDirtyRef.current;
      if(!dirty)return;
      onPageHide();
      e.preventDefault();e.returnValue="";return "";
    }
    document.addEventListener("visibilitychange",onHide);
    window.addEventListener("pagehide",onPageHide);
    window.addEventListener("beforeunload",onBeforeUnloadPreviewDrafts);
    return function(){
      document.removeEventListener("visibilitychange",onHide);
      window.removeEventListener("pagehide",onPageHide);
      window.removeEventListener("beforeunload",onBeforeUnloadPreviewDrafts);
    };
  },[]);

  // ── TWARDY RESET OKNA PRZY ZMIANIE KLIENTA ────────────────────────
  // openClient() to NIE jedyna droga zmiany klienta — robia to takze CRM, Poczta,
  // modal AI i wyceny offline (setCurClientId przekazywany w dol jako prop).
  // Tamte sciezki omijaly czyszczenie stanu, wiec `curWin` z poprzedniego klienta
  // zostawal w pamieci. Ten efekt lapie KAZDA zmiane curClientId, niezaleznie od
  // sciezki: zalegly zapis domyka u wlasciciela, reszte czysci.
  var prevClientIdRef=React.useRef(curClientId);
  React.useEffect(function(){
    if(prevClientIdRef.current===curClientId)return;
    var prev=prevClientIdRef.current;
    prevClientIdRef.current=curClientId;
    var ctx=curWinCtxRef.current;
    if(winDirtyRef.current&&curWinRef.current&&ctx.c===prev&&ctx.r){
      persistWin(curWinRef.current,ctx.c,ctx.r);
    }
    winDirtyRef.current=false;
    curWinCtxRef.current={c:null,r:null};
    setCurWin(null);
  },[curClientId]);

  function saveWin(){
    persistWin(curWin);
    winDirtyRef.current=false;
    setScreen("windows");
  }

  // Wysyłka dowolnego dokumentu (oferta, zamówienie, zlecenie) mailem prosto
  // z ekranu podglądu — ten sam modal co "Mail do klienta" (Microsoft Graph +
  // htmlToPdfBase64), tylko z innym tematem, treścią i adresatem. Dzięki temu
  // zamówienia do dostawców i szwalni nie wymagają przechodzenia do modułu Mail.
  // E-mail producenta/podwykonawcy z Kontaktów po nazwie.
  // Nazwa szwalni/dostawcy bywa opisowa ("TRINITAS — ul. Składowa 9, ..."), więc
  // porównujemy tylko człon przed " — " / przecinkiem, bez polskich znaków i wielkości liter.
  function normSupName(t){
    return String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\u0142/g,"l")
      .split(/\s[\u2014\u2013-]\s|,/)[0].replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
  }
  // Adresy zamówień narzucone na stałe (mają pierwszeństwo przed e-mailem z Kontaktów).
  var SUPPLIER_ORDER_EMAILS={dekoma:"orders@dekoma.eu","ala pawlak":"ala.pawlak1974@gmail.com"};
  // nameOnly (zamówienie osprzętu): dopasowanie wyłącznie po nazwie kontrahenta, na całych słowach,
  // bez heurystyk szwalni (ulica/notatki/tagi/fragment tekstu) — inaczej do dostawcy osprzętu
  // podstawia się e-mail szwalni.
  function findSupplierEmail(contacts,supplier,nameOnly){
    var key=normSupName(supplier);
    if(!key||key.length<3)return "";
    if(SUPPLIER_ORDER_EMAILS[key])return SUPPLIER_ORDER_EMAILS[key];
    if(nameOnly){
      var kw=key.split(" ");
      var named=(contacts||[]).filter(function(c){
        if(!c.email)return false;
        var n=normSupName(c.name);
        if(!n)return false;
        if(n===key)return true;
        var nw=n.split(" ");
        return kw.every(function(w){return nw.indexOf(w)>=0;})||nw.every(function(w){return kw.indexOf(w)>=0;});
      });
      named.sort(function(a,b){
        var ea=normSupName(a.name)===key?1:0,eb=normSupName(b.name)===key?1:0;
        if(ea!==eb)return eb-ea;
        return (isSupplierType(b.role)?1:0)-(isSupplierType(a.role)?1:0);
      });
      return named.length?named[0].email:"";
    }
    var cands=(contacts||[]).filter(function(c){
      if(!c.email)return false;
      var n=normSupName(c.name);
      // Szwalnia bywa zapisana w Kontaktach pod nazwą właściciela/firmy — wtedy łączy ją
      // adres (ulica z listy szwalni) albo nazwa szwalni w notatkach/tagach kontrahenta.
      var flat=function(t){return String(t||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/ł/g,"l").replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();};
      var street=flat(c.street),addrPart=flat(String(supplier||"").split(/\s[—–-]\s/).slice(1).join(" "));
      if(street.length>=5&&addrPart.indexOf(street)>=0)return true;
      if(flat((c.notes||"")+" "+(c.tags||[]).join(" ")).indexOf(key)>=0)return true;
      if(!n)return false;
      if(n===key||n.indexOf(key)>=0||key.indexOf(n)>=0)return true;
      // Kolejność/dodatki w nazwie kontrahenta bywają inne ("Dekor Marcin", "Marcin Dekor Szwalnia"):
      // wystarczy, że wszystkie słowa nazwy szwalni występują w nazwie kontrahenta lub odwrotnie.
      var kt=key.split(" "),nt=n.split(" ");
      return kt.every(function(w){return nt.indexOf(w)>=0;})||nt.every(function(w){return kt.indexOf(w)>=0;});
    });
    cands.sort(function(a,b){return (isSupplierType(b.role)?1:0)-(isSupplierType(a.role)?1:0);});
    return cands.length?cands[0].email:"";
  }
  // Znacznik wysłania wyceny klientowi (deals.quote_sent_at, migracja 0069) — widoczny w karcie deala.
  // Zapytanie klienta (mail, bez nagłówków forwardu) zapisane na karcie — clients.inquiry_mail (migracja 0081).
  // Osobny PATCH (nie przez updateClient/autosave), a świeży updated_at wraca do stanu, żeby karta nie uznała się za nieaktualną.
  function saveInquiryMail(inq){
    var cid=curClient&&curClient.id;
    if(!cid)return Promise.resolve();
    var val=inq?Object.assign({},inq,{saved_at:new Date().toISOString()}):null;
    return sbApi.updateClient(cid,{inquiry_mail:val}).then(function(rows){
      var fresh=Array.isArray(rows)?rows[0]:rows;
      setClients(function(cs){return cs.map(function(cl){return cl.id===cid?mg(cl,{inquiry_mail:val,updated_at:(fresh&&fresh.updated_at)||cl.updated_at}):cl;});});
    }).catch(function(e){
      alert("Nie uda\u0142o si\u0119 zapisa\u0107 zapytania na karcie klienta (czy uruchomiona migracja 0081 w Supabase?): "+((e&&e.message)||""));
    });
  }
  // Wołane dopiero po udanej wysyłce (ModalClientEmail → onSent).
  function markQuoteSent(kind){
    if(!curDeal)return;
    var now=new Date().toISOString();
    var patch={quote_sent_at:now,quote_sent_kind:kind,updated_at:now};
    sbApi.updateDeal(curDeal.id,patch).then(function(){
      setDeals(function(prev){return (prev||[]).map(function(d){return d.id===curDeal.id?Object.assign({},d,patch):d;});});
    }).catch(function(e){
      alert("Mail został wysłany, ale nie udało się zapisać znacznika wysyłki wyceny (czy uruchomiona migracja 0069 w Supabase?): "+((e&&e.message)||""));
    });
  }
  function mailDoc(html,name,opts){
    if(!html){alert("Brak tre\u015bci dokumentu do wys\u0142ania.");return;}
    opts=opts||{};
    // Treść z szablonu w bazie (Poczta → Szablony): opts.templateId albo, gdy nie podano treści,
    // "wstepna" (wycena uproszczona) / "wycena_po_spotkaniu" (pozostałe wyceny dla klienta).
    var tplId=opts.templateId||(opts.body?null:(opts.template==="wstepna"?"wstepna":"wycena_po_spotkaniu"));
    function open(to){
      // opts.ekoOwu (zamówienie): gdy klientowi wystawiono fakturę EKO, do maila dołączamy OWU
      // (samej faktury EKO nie wysyłamy) i bierzemy treść z szablonu "eko_start".
      var ekoP=(opts.ekoOwu&&curClient)?sbApi.hasEkoInvoice(curClient.id).catch(function(){
        alert("Nie udało się sprawdzić, czy klient ma fakturę EKO. OWU NIE zostało dołączone do maila — jeśli klient ma fakturę EKO, dołącz je ręcznie.");
        return false;
      }):Promise.resolve(false);
      ekoP.then(function(eko){
        var useOwu=eko&&opts.body==null;
        var id=useOwu?"eko_start":tplId;
        return (id?loadSystemTemplate(id):Promise.resolve(null)).then(function(tpl){
          var filled=tpl?fillTemplate({subject:tpl.subject,body:tpl.body},curClient):null;
          setEmailPdf({html:html,name:useOwu?"Zamówienie - "+(curClient.name||"klient")+".pdf":name,
            subject:opts.subject!=null?opts.subject:(filled?filled.subject:undefined),
            body:opts.body!=null?opts.body:(filled?filled.body:undefined),
            tplFiles:tpl&&opts.template==="wstepna"?tpl.files:null,
            attachFiles:useOwu?[{name:OWU_NAME,url:OWU_URL}]:null,
            to:to,title:opts.title,template:opts.template,noTemplates:opts.noTemplates,onSent:opts.onSent});
          setShowEmailModal(true);
        });
      });
    }
    // opts.supplier: gdy pole "Do" nie jest podane, podstawiamy e-mail dostawcy z Kontaktów.
    if(opts.supplier&&!opts.to){
      sbApi.getContacts().then(function(rows){return findSupplierEmail(rows,opts.supplier,!!opts.supplierNameOnly);})
        .catch(function(){return "";}).then(open);
    }else open(opts.to);
  }

  function addProd(){setCurWin(function(w){return mg(w,{products:(w.products||[]).concat([w.outside?{id:Date.now(),type:"inny",c:{},par:{},mp:null,fabName:null,fabP:null,fabW:null,fabMan:null}:{id:Date.now(),type:"zaslona",c:{},par:{},panels:[{side:"Zasłona lewa",w:""}],mp:null,fabName:null,fabP:null,fabW:null,fabMan:null}])});});}
  function updProd(i,p){setCurWin(function(w){return mg(w,{products:(w.products||[]).map(function(x,j){return j===i?p:x;})});});}
  function remProd(i){setCurWin(function(w){return mg(w,{products:(w.products||[]).filter(function(_,j){return j!==i;})});});}
  var scp=useState(null),copyProd=scp[0],setCopyProd=scp[1];
  // Kopia produktu do innego pomieszczenia/okna tego samego klienta (z wymiarami, tkanina itd.).
  function copyProdTo(roomId,winId){
    var src=copyProd;setCopyProd(null);
    if(!src||!curClientId)return;
    var copy=mg(JSON.parse(JSON.stringify(src)),{id:Date.now()});
    if(roomId===curRoomId&&curWin&&(winId==null||winId===curWin.id)){
      setCurWin(function(w){return mg(w,{products:(w.products||[]).concat([copy])});});
      return;
    }
    updateClient(curClientId,function(cl){
      return mg(cl,{rooms:(cl.rooms||[]).map(function(rr){
        if(rr.id!==roomId)return rr;
        var wins=rr.windows||[];
        if(!wins.length)return mg(rr,{windows:[{id:"default_"+rr.id,name:"",isDefault:true,products:[copy]}]});
        var ti=winId!=null?wins.findIndex(function(w){return w.id===winId;}):0;
        if(ti<0)ti=0;
        return mg(rr,{windows:wins.map(function(w,j){return j===ti?mg(w,{products:(w.products||[]).concat([copy])}):w;})});
      })});
    });
  }
  function dupProd(i){setCurWin(function(w){var prods=w.products||[];var src=prods[i];var copy=mg(src,{id:Date.now()});var next=prods.slice(0,i+1).concat([copy]).concat(prods.slice(i+1));return mg(w,{products:next});});}

  function Btn(label,onClick,primary){
    return ce("button",{onClick:onClick,style:{padding:"15px 24px",borderRadius:12,border:primary?"none":"1.5px solid var(--bd2)",background:primary?"var(--t1)":"transparent",color:primary?"var(--bg)":"var(--t1)",fontSize:15,fontWeight:primary?600:500,cursor:"pointer",letterSpacing:primary?"0.03em":"0",minHeight:52,transition:"all .15s"}},label);
  }

  function BC(){
    var parts=[];
    function cr(label,oc){return ce("span",{key:label,onClick:oc,style:{cursor:oc?"pointer":"default",color:oc?"var(--t3)":"var(--t1)",fontWeight:oc?400:600,fontSize:13}},label);}
    function sep(i){return ce("span",{key:"s"+i,style:{color:"var(--bd2)",margin:"0 6px",fontSize:13}},"/");}
    parts.push(cr("Klienci",screen!=="home"?function(){setScreen("home");}:null));
    if(screen!=="home"&&curClient){parts.push(sep(1));parts.push(cr(curClient.name,screen!=="rooms"?function(){setScreen("rooms");}:null));}
    if((screen==="windows"||screen==="detail")&&curRoom){parts.push(sep(2));parts.push(cr(curRoom.name,screen==="detail"?function(){setScreen("windows");}:null));}
    if(screen==="detail"&&curWin){parts.push(sep(3));parts.push(cr(curWin.name,null));}
    if(screen==="sum"){parts.push(sep(4));parts.push(cr("Podsumowanie",null));}
    // Szybki skrót do podsumowania z dowolnego ekranu klienta (rooms/windows/detail),
    // zeby nie trzeba bylo wracac przez "rooms" zeby tam kliknac "Podsumowanie".
    // Na "detail" najpierw zapisujemy biezace okno (jak przycisk "Zapisz okno"),
    // zeby nie zgubic niezapisanych zmian w produktach.
    var quickSum=(curClient&&screen!=="home"&&screen!=="sum")
      ?ce("button",{key:"quicksum",onClick:function(){if(screen==="detail"&&curWin)saveWin();setScreen("sum");},
          style:{marginLeft:"auto",padding:"7px 16px",borderRadius:20,border:"none",background:"var(--violet)",color:"#fff",fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",boxShadow:"0 2px 8px var(--violet-l)"}
        },"\uD83D\uDCCB Podsumowanie \u2197")
      :null;
    return ce("div",{style:{display:"flex",flexWrap:"wrap",alignItems:"center",marginBottom:quickSum?12:0,paddingBottom:0,borderBottom:"none"}},parts.concat([quickSum]));
  }

  // Wartość montażu (kwota lub % od bazy) — używana w kilku ekranach
  // (sum, offerPreview), więc musi być zdefiniowana poza blokami if/else if,
  // bo function declaration wewnątrz bloku jest block-scoped w strict mode
  // i nie jest widoczna w sąsiednich gałęziach.
  function installValue(base){
    var v=+montazInput||0;
    return montazMode==="amount"?roundTo10(v):(v>0?roundTo10(base*v/100):0);
  }

  var content=null;

  // ── HOME ──
  if(screen==="home"){
    if(loading){
      content=ce("div",{style:{textAlign:"center",padding:"4rem 0",color:"var(--t3)"}},
        ce("img",{src:LOGO_SRC,className:"pd-logo-def",alt:"Porter Design",style:{width:35,opacity:0.4,marginBottom:12,display:"block",margin:"0 auto 12px"}}),
        ce("div",{style:{fontSize:12,letterSpacing:"0.08em"}},"\u0141adowanie...")
      );
    } else {

    var STATUS_CFG={
      nowe:        {label:"Aktywne",     color:THEME_HEX.violet, bg:THEME_HEX.violet+"1F",  dot:THEME_HEX.violet},
      zrealizowane:{label:"Zrealizowane",color:THEME_HEX.gr,     bg:THEME_HEX.gr+"1F",      dot:THEME_HEX.gr},
      odrzucone:   {label:"Odrzucone",   color:THEME_HEX.red,    bg:THEME_HEX.red+"1A",     dot:THEME_HEX.red}
    };

    // ── Pipeline CRM w nagłówku: Zamówienie / Realizacja / Montaż ──
    // Liczba + wartość + najbliższy termin per etap, liczone z faktycznych
    // deali w CRM (nie z całej listy wycen, jak wcześniej).
    var clientsById={};
    clients.forEach(function(cl){clientsById[cl.id]=cl;});
    var PIPELINE_IDS=["zamowienie","realizacja","montaz"];
    var PIPELINE_STAGES=CRM_STAGES.filter(function(s){return PIPELINE_IDS.indexOf(s.id)>=0;});
    // Najbliższy NADCHODZĄCY termin dealu — te same pola, które pokazuje karta w Kanbanie:
    // Zamówienie/Realizacja → deadline; Montaż → deadline + terminy montażu.
    function nearestFutureDate(d){
      var sod=new Date();sod.setHours(0,0,0,0); // deadline to sama data (bez godziny) — porównujemy od początku dnia
      var raw=[];
      if(d.stage==="zamowienie"||d.stage==="realizacja")raw=[d.deadline];
      else if(d.stage==="montaz")raw=[d.deadline,d.delivery_date,d.delivery_date2];
      var cands=raw.filter(Boolean).map(function(v){return new Date(v).getTime();})
        .filter(function(t){return !isNaN(t)&&t>=sod.getTime();});
      return cands.length?Math.min.apply(null,cands):null;
    }
    function fmtHeroDate(ts){
      var d=new Date(ts);
      return String(d.getDate()).padStart(2,"0")+"."+String(d.getMonth()+1).padStart(2,"0");
    }
    var stageStats=PIPELINE_STAGES.map(function(st){
      var stDeals=(deals||[]).filter(function(d){return d.stage===st.id;});
      var value=stDeals.reduce(function(a,d){var cl=clientsById[d.client_id];return a+(cl?dealTotal(cl):0);},0);
      var dates=stDeals.map(nearestFutureDate).filter(function(t){return t!=null;});
      return {id:st.id,label:st.label,color:st.color,count:stDeals.length,value:value,nearest:dates.length?Math.min.apply(null,dates):null};
    });

    function StatCard(sp){
      return ce("div",{className:"stat-card glass",style:{
        borderRadius:18,padding:"18px 20px",flex:1,minWidth:0,
        background:"var(--bg2)",
        border:"1.5px solid var(--panel-border)",
        position:"relative",overflow:"hidden"
      }},
        ce("div",{style:{
          position:"absolute",top:-18,right:-18,width:60,height:60,
          borderRadius:"50%",background:sp.color,opacity:0.13,filter:"blur(8px)"
        }}),
        ce("div",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.12em",textTransform:"uppercase",color:"var(--t3)",marginBottom:8}}),
        ce("div",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.12em",textTransform:"uppercase",color:"var(--t3)",marginBottom:8}},sp.label),
        ce("div",{style:{fontSize:24,fontWeight:800,color:sp.color,lineHeight:1.1,marginBottom:4}},sp.value),
        sp.sub?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2}},sp.sub):null
      );
    }

    function ClientTile(tcp){
      var cl=tcp.cl;
      var total=clientTotal(cl);
      var st=cl.status||"nowe";
      var scfg=STATUS_CFG[st]||STATUS_CFG.nowe;
      // Initials
      var parts=(cl.name||"?").trim().split(/\s+/);
      var initials=(parts[0][0]+(parts[1]?parts[1][0]:"")).toUpperCase();
      return ce("div",{
        className:"client-tile glass",
        style:{
          borderRadius:16,padding:"14px 16px",position:"relative",
          display:"flex",alignItems:"center",gap:14,
          background:"var(--bg2)",
          border:"1.5px solid var(--panel-border)"
        }},
        // Avatar
        ce("div",{
          onClick:function(){openClient(cl.id);},
          style:{
            width:44,height:44,borderRadius:14,flexShrink:0,
            background:"linear-gradient(135deg,"+scfg.color+"22,"+scfg.color+"44)",
            border:"1.5px solid "+scfg.color+"44",
            display:"flex",alignItems:"center",justifyContent:"center",
            fontSize:14,fontWeight:800,color:scfg.color,cursor:"pointer",letterSpacing:"0.02em"
          }
        },initials),
        // Info
        ce("div",{onClick:function(){openClient(cl.id);},style:{flex:1,cursor:"pointer",minWidth:0}},
          cl.quote_no?ce("div",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.06em",color:"var(--t3)",marginBottom:2,fontVariantNumeric:"tabular-nums"}},cl.quote_no):null,
          ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:2,lineHeight:1.2}},cl.name),
          cl.quote_label?ce("div",{style:{fontSize:12,fontWeight:600,color:"var(--violet)",marginBottom:2}},cl.quote_label):null,
          cl.addr?ce("div",{style:{fontSize:12,color:"var(--t3)",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}},(cl.addr||"").slice(0,40)):null
        ),
        // Right side
        ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:4,flexShrink:0}},
          ce("span",{style:{
            fontSize:9,fontWeight:700,letterSpacing:"0.10em",
            color:scfg.color,background:scfg.bg,
            borderRadius:20,padding:"3px 9px",
            border:"1px solid "+scfg.color+"30"
          }},scfg.label.toUpperCase()),
          total?ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t2)"}},roundTo10(total)+" z\u0142"):null
        ),
        // Actions
        ce("div",{style:{display:"flex",gap:2,flexShrink:0}},
          ce("button",{
            onClick:function(ev){ev.stopPropagation();duplicateClient(cl);},
            title:"Kopiuj klienta",
            style:{border:"none",background:"var(--bd3)",cursor:"pointer",fontSize:12,color:"var(--t3)",padding:"4px 6px",lineHeight:1,borderRadius:8,transition:"background 0.15s"}
          },"\uD83D\uDCCB"),
          ce("button",{
            onClick:function(ev){
              ev.stopPropagation();
              // Miekkie usuniecie \u2014 klient laduje w Koszu (deleted_at), nie znika z bazy.
              var doDelete=function(){sbApi.deleteClient(cl.id).then(function(){setClients(function(cs){return cs.filter(function(c){return c.id!==cl.id;});});}).catch(function(e){alert("B\u0142\u0105d usuwania: "+e.message);});};
              if(hasClientData(cl)){setConfirmDelete({type:"client",label:cl.name,onConfirm:doDelete});}else{doDelete();}
            },
            title:"Usu\u0144 klienta",
            style:{border:"none",background:"var(--red-l)",cursor:"pointer",fontSize:14,color:"var(--t3)",padding:"4px 6px",lineHeight:1,borderRadius:8,fontWeight:300,transition:"background 0.15s"}
          },"\u00d7")
        )
      );
    }

    var q=(homeSearch||"").toLowerCase().trim();
    var filtered=q
      ? clients.filter(function(cl){
          return (cl.name||"").toLowerCase().includes(q)||(cl.addr||"").toLowerCase().includes(q)||(cl.phone||"").toLowerCase().includes(q)||(cl.quote_no||"").toLowerCase().includes(q)||(cl.quote_label||"").toLowerCase().includes(q);
        })
      : clients;

    var cl_nowe=filtered.filter(function(cl){return (cl.status||"nowe")==="nowe";});
    var cl_zreal=filtered.filter(function(cl){return cl.status==="zrealizowane";});
    var cl_odrz=filtered.filter(function(cl){return cl.status==="odrzucone";});

    var TAB_LIST=[
      {sid:"nowe",       list:cl_nowe,  label:"Aktywne",      icon:"\u26A1",color:THEME_HEX.violet},
      {sid:"zrealizowane",list:cl_zreal,label:"Zrealizowane",  icon:"\u2714",color:THEME_HEX.gr},
      {sid:"odrzucone",  list:cl_odrz,  label:"Odrzucone",     icon:"\u2715",color:THEME_HEX.red}
    ];
    var activeTab=q?"nowe":homeTab;
    var activeList=q?filtered:(TAB_LIST.find(function(t){return t.sid===activeTab;})||TAB_LIST[0]).list;

    // Today's date
    var now=new Date();
    var dateStr=now.toLocaleDateString("pl-PL",{weekday:"long",day:"numeric",month:"long",year:"numeric"});

    content=ce(Fragment,null,
      // ── Hero Banner ──
      ce("div",{style:{marginBottom:20,padding:"24px 24px 20px",borderRadius:22,background:"var(--bg)",boxShadow:"var(--nm-out)"}},
        ce("div",null,
          ce("div",{style:{fontSize:11,color:"var(--t3)",letterSpacing:"0.12em",textTransform:"uppercase",marginBottom:6,fontWeight:600}},dateStr),
          ce("div",{style:{fontSize:28,fontWeight:900,color:"var(--t1)",lineHeight:1.15,marginBottom:4}},
            brandName
          ),
          ce("div",{style:{fontSize:13,color:"var(--t2)",marginBottom:20}},"Panel sprzeda\u017cy i wycen"),
          // Stat row — pipeline CRM: Zamówienie / Realizacja / Montaż
          ce("div",{style:{display:"flex",gap:12,flexWrap:"wrap"}},
            stageStats.map(function(st){
              return ce("div",{key:st.id,style:{
                background:"var(--bg)",boxShadow:"var(--nm-in)",position:"relative",overflow:"hidden",
                borderRadius:14,
                padding:"12px 18px",minWidth:130,flex:"1 1 130px"
              }},
                ce("div",{style:{position:"absolute",top:0,left:0,right:0,height:3,background:st.color,opacity:0.65}}),
                ce("div",{style:{fontSize:10,color:"var(--t3)",letterSpacing:"0.1em",textTransform:"uppercase",marginBottom:4,fontWeight:600}},st.label),
                ce("div",{style:{fontSize:20,fontWeight:800,color:"var(--t1)"}},st.count+" \u2022 "+formatPLN(st.value)),
                ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:2}},st.nearest?("\uD83D\uDCC5 "+fmtHeroDate(st.nearest)):"Brak termin\xf3w")
              );
            })
          )
        )
      ),

      // ── Search + New client ──
      ce("div",{style:{display:"flex",gap:10,marginBottom:16,alignItems:"center"}},
        ce("div",{style:{position:"relative",flex:1}},
          ce("span",{style:{position:"absolute",left:14,top:"50%",transform:"translateY(-50%)",fontSize:14,color:"var(--t3)",pointerEvents:"none"}},"\uD83D\uDD0D"),
          ce("input",{
            type:"text",
            className:"input-glass",
            value:homeSearch||"",
            onChange:function(e){setHomeSearch(e.target.value);},
            placeholder:"Szukaj klienta \u2014 imi\u0119, adres, telefon...",
            style:{width:"100%",padding:"11px 14px 11px 40px",fontSize:13,color:"var(--t1)",boxSizing:"border-box"}
          }),
          (homeSearch||"").length>0?ce("button",{
            onClick:function(){setHomeSearch("");},
            style:{position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",border:"none",background:"none",cursor:"pointer",fontSize:16,color:"var(--t3)",padding:"2px 4px",lineHeight:1}
          },"\u00d7"):null
        ),
        ce("div",{
          onClick:function(){setShowClientModal(true);},
          className:"btn-primary",
          style:{padding:"11px 20px",borderRadius:14,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:7}
        },
          ce("span",{style:{fontSize:16,lineHeight:1}},"+"),
          ce("span",null,"Nowy klient")
        ),
        ce("div",{
          onClick:function(){setShowNewQuoteModal(true);},
          style:{padding:"11px 20px",borderRadius:14,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:7,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)"}
        },
          ce("span",{style:{fontSize:16,lineHeight:1}},"+"),
          ce("span",null,"Nowa wycena")
        ),
        ce("div",{
          onClick:function(){
            setTrashOpen(true);
            sbApi.getDeletedClients().then(function(rows){setTrashList(rows||[]);}).catch(function(){setTrashList([]);});
          },
          title:"Kosz \u2014 usuni\u0119ci klienci",
          style:{padding:"11px 16px",borderRadius:14,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:7,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t2)"}
        },
          ce("span",{style:{fontSize:15,lineHeight:1}},"\uD83D\uDDD1"),
          ce("span",null,"Kosz")
        ),
        ce("div",{
          onClick:function(){setBulkFrom("home");setScreen("fabricBulk");},
          title:"Zbiorcze zam\u00f3wienie tkanin dla kilku klient\u00f3w",
          style:{padding:"11px 16px",borderRadius:14,fontSize:13,fontWeight:700,cursor:"pointer",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:7,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)"}
        },
          ce("span",{style:{fontSize:15,lineHeight:1}},"\uD83E\uDDF5"),
          ce("span",null,"Zam\u00f3wienie zbiorcze")
        )

      ),

      trashOpen?ce(ModalTrash,{
        items:trashList,
        onClose:function(){setTrashOpen(false);},
        onRestore:function(id){
          sbApi.restoreClient(id).then(function(){
            setTrashList(function(ts){return ts.filter(function(t){return t.id!==id;});});
            return sbApi.getClients();
          }).then(function(rows){
            if(rows)setClients(migrateClients(rows));
          }).catch(function(e){alert("B\u0142\u0105d przywracania: "+e.message);});
        },
        onPurge:function(id){
          sbApi.hardDeleteClient(id).then(function(){
            setTrashList(function(ts){return ts.filter(function(t){return t.id!==id;});});
          }).catch(function(e){alert("B\u0142\u0105d usuwania: "+e.message);});
        }
      }):null,

      // ── Demo banner ──
      isDemo?ce("div",{style:{border:"1.5px solid var(--violet)",background:"var(--violet-l)",backdropFilter:"blur(10px)",borderRadius:14,padding:"12px 18px",display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,color:"var(--violet)",marginBottom:14}},
        ce("div",{style:{display:"flex",alignItems:"center",gap:10}},
          ce("span",{style:{fontSize:20}},"\uD83E\uDDEA"),
          ce("span",{style:{fontSize:13,fontWeight:600}},"Tryb demo \u2014 dane przyk\u0142adowe. Wysy\u0142ka do KSeF i maile s\u0105 symulowane.")
        ),
        ce("a",{href:"/register",style:{fontSize:13,fontWeight:700,color:"var(--violet)",textDecoration:"underline",whiteSpace:"nowrap"}},"Popro\u015b o darmowy test")
      ):null,

      // ── Offline banner ──
      (function(){
        var count=0;
        try{var stored=localStorage.getItem("pd_offline_quotes");if(stored)count=JSON.parse(stored).length;}catch(e){}
        if(count===0)return null;
        return ce("div",{onClick:function(){setShowOfflineModal(true);},
          style:{border:"1.5px solid var(--amber)",background:"var(--amber-l)",backdropFilter:"blur(10px)",borderRadius:14,padding:"14px 18px",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"space-between",gap:12,color:"var(--amber)",marginBottom:14}},
          ce("div",{style:{display:"flex",alignItems:"center",gap:10}},
            ce("span",{style:{fontSize:20}},"\uD83D\uDCBE"),
            ce("span",{style:{fontSize:13,fontWeight:600}},"Wyceny offline do synchronizacji")
          ),
          ce("span",{style:{background:"var(--amber)",color:"var(--bg)",borderRadius:20,padding:"3px 11px",fontSize:12,fontWeight:700}},count)
        );
      })(),

      // ── Tabs ──
      !q?ce("div",{style:{display:"flex",gap:6,marginBottom:16,background:"var(--panel-bg)",backdropFilter:"blur(12px)",borderRadius:16,padding:"5px",border:"1.5px solid var(--panel-border)"}},
        TAB_LIST.map(function(t){
          var act=homeTab===t.sid;
          return ce("button",{key:t.sid,onClick:function(){setHomeTab(t.sid);},style:{
            flex:1,padding:"9px 4px",borderRadius:12,border:"none",
            background:act?"linear-gradient(135deg,"+t.color+"22,"+t.color+"14)":"transparent",
            color:act?t.color:"var(--t3)",
            fontSize:11,fontWeight:act?700:500,cursor:"pointer",
            boxShadow:act?"0 2px 10px "+t.color+"25":"none",
            transition:"all 0.2s",letterSpacing:"0.04em",
            display:"flex",flexDirection:"column",alignItems:"center",gap:3,
            borderLeft:act?"2px solid "+t.color+"55":"2px solid transparent"
          }},
            ce("span",{style:{fontSize:16,lineHeight:1}},t.icon),
            ce("span",null,t.label),
            ce("span",{style:{
              fontSize:11,fontWeight:800,
              color:act?t.color:"var(--t3)",
              background:act?t.color+"18":"transparent",
              borderRadius:10,padding:"0 6px"
            }},t.list.length)
          );
        })
      ):null,

      // ── Section label ──
      ce("div",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.14em",textTransform:"uppercase",color:"var(--t3)",marginBottom:10}},
        q?"Wyniki wyszukiwania":"Klienci"
      ),

      // ── Client list ──
      q&&filtered.length===0
        ?ce("div",{style:{textAlign:"center",padding:"3rem 0",color:"var(--t3)"}},
            ce("div",{style:{fontSize:32,marginBottom:10,opacity:0.3}},"\uD83D\uDD0D"),
            ce("div",{style:{fontSize:14}},"Brak wynik\xf3w dla \u201e"+q+"\u201d")
          )
        :ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
            activeList.map(function(cl){return ce(ClientTile,{key:cl.id,cl:cl});})
          )
    );
    } // end else
  }

  // ── ROOMS ──
  else if(screen==="rooms"&&curClient){
    var rooms=curClient.rooms||[];
    var roomGroupSizes={};rooms.forEach(function(r){if(r.variantGroup){roomGroupSizes[r.variantGroup]=(roomGroupSizes[r.variantGroup]||0)+1;}});
    var roomTiles=rooms.map(function(r,roomIdx){
      var rTotal=rt(r);
      var roomsLen=rooms.length;
      return ce("div",{key:r.id,
        style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:14,padding:"18px 16px",display:"flex",alignItems:"center",gap:16,boxShadow:"0 1px 6px rgba(0,0,0,0.04)",position:"relative"}},
        ce("div",{style:{display:"flex",flexDirection:"column",gap:3,alignSelf:"center",flexShrink:0}},
          ce("button",{
            onClick:function(ev){ev.stopPropagation();moveRoom(r.id,-1);},
            disabled:roomIdx===0,
            title:"Przesuń w górę",
            style:{border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:roomIdx===0?"not-allowed":"pointer",fontSize:11,color:roomIdx===0?"var(--t3)":"var(--t1)",width:24,height:24,borderRadius:5,display:"flex",alignItems:"center",justifyContent:"center",padding:0,lineHeight:1,opacity:roomIdx===0?0.35:0.7}
          },"▲"),
          ce("button",{
            onClick:function(ev){ev.stopPropagation();moveRoom(r.id,1);},
            disabled:roomIdx===roomsLen-1,
            title:"Przesuń w dół",
            style:{border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:roomIdx===roomsLen-1?"not-allowed":"pointer",fontSize:11,color:roomIdx===roomsLen-1?"var(--t3)":"var(--t1)",width:24,height:24,borderRadius:5,display:"flex",alignItems:"center",justifyContent:"center",padding:0,lineHeight:1,opacity:roomIdx===roomsLen-1?0.35:0.7}
          },"▼")
        ),
        (function(){
          var _img=r.img||(r.name&&r.name.toLowerCase().includes("salon")?IMG_ROOM_SALON:r.name&&r.name.toLowerCase().includes("kuchnia")?IMG_ROOM_KUCHNIA:r.name&&r.name.toLowerCase().includes("sypialnia")?IMG_ROOM_SYPIALNIA:r.name&&r.name.toLowerCase().includes("gabinet")?IMG_ROOM_GABINET:r.name&&r.name.toLowerCase().includes("pok")?IMG_ROOM_POKÓJ:null);
          return _img
            ?ce("img",{onClick:function(ev){ev.stopPropagation();openRoom(r.id);},src:_img,style:{width:120,height:120,objectFit:"cover",borderRadius:12,cursor:"pointer",flexShrink:0}})
            :ce("div",{onClick:function(ev){ev.stopPropagation();openRoom(r.id);},style:{width:120,height:120,display:"flex",alignItems:"center",justifyContent:"center",background:"var(--bg2)",borderRadius:12,cursor:"pointer",flexShrink:0,fontSize:36,color:"var(--t2)"}},r.name&&r.name[0]||"\u25a1");
        })(),
        ce("div",{onClick:function(){openRoom(r.id);},style:{flex:1,cursor:"pointer"}},
          ce("div",{style:{fontSize:15,fontWeight:500,color:"var(--t1)",display:"flex",alignItems:"center",gap:6}},
            ce(InlineEdit,{value:r.name,
              onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).map(function(x){return x.id===r.id?mg(x,{name:v,variantBaseName:x.variantGroup?v:x.variantBaseName}):x;})});});},
              inputStyle:{fontSize:13,fontWeight:500}}),
            (r.variantGroup&&roomGroupSizes[r.variantGroup]>1)?ce("span",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.06em",background:"var(--grl)",color:"var(--gr)",borderRadius:6,padding:"2px 4px 2px 7px",verticalAlign:"middle",display:"inline-flex",alignItems:"center",gap:2}},"Wariant ",ce("input",{value:r.variantLabel||"",onClick:function(ev){ev.stopPropagation();},onChange:function(ev){ev.stopPropagation();var v=(ev.target.value||"").toUpperCase().slice(0,1);if(!v)return;updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).map(function(x){return x.id===r.id?mg(x,{variantLabel:v,name:roomBaseName(x)}):x;})});});},style:{width:14,padding:0,border:"none",background:"transparent",color:"var(--gr)",fontWeight:700,fontSize:10,letterSpacing:"0.06em",outline:"none",textTransform:"uppercase"}})):null
          ),
          ce("div",{onClick:function(){openRoom(r.id);},style:{fontSize:11,color:"var(--t3)",cursor:"pointer"}},roomCountLabel(r))
        ),
        rTotal?ce("span",{onClick:function(){openRoom(r.id);},style:{fontSize:12,fontWeight:600,color:"var(--gr)",cursor:"pointer"}},roundTo10(rTotal)+" z\u0142"):null,
        ce("span",{onClick:function(){openRoom(r.id);},style:{color:"var(--t3)",fontSize:13,cursor:"pointer"}},"\u203a"),
        ce("div",{style:{position:"absolute",top:8,right:8,display:"flex",flexDirection:"row",alignItems:"center",gap:6}},
          ce("button",{
            onClick:function(ev){ev.stopPropagation();duplicateRoomAsVariant(r);},
            title:"Utw\u00f3rz wariant tego pomieszczenia",
            style:{border:"1px solid var(--gr)",background:"var(--grl)",cursor:"pointer",fontSize:11,color:"var(--gr)",padding:"4px 8px",borderRadius:6,fontWeight:600,whiteSpace:"nowrap"}
          },"Wariant"),
          ce("button",{
            onClick:function(ev){
              ev.stopPropagation();
              (function(srcRoom){
                updateClient(curClientId,function(cl){
                  var copy=JSON.parse(JSON.stringify(srcRoom));
                  copy.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
                  copy.variantGroup=undefined;copy.variantLabel=undefined;copy.variantBaseName=undefined;
                  copy.name=(srcRoom.name||"Pomieszczenie")+" (kopia)";
                  copy.windows=(copy.windows||[]).map(function(w){
                    return mg(w,{
                      id:Date.now()+"_"+Math.random().toString(36).slice(2,7),
                      products:(w.products||[]).map(function(p){return mg(p,{id:Date.now()+"_"+Math.random().toString(36).slice(2,6)});})
                    });
                  });
                  return mg(cl,{rooms:(cl.rooms||[]).concat([copy])});
                });
              }(r));
            },
            title:"Kopiuj pomieszczenie",
            style:{border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:"pointer",fontSize:11,color:"var(--t2)",padding:"4px 8px",borderRadius:6,fontWeight:500,whiteSpace:"nowrap"}
          },"Kopiuj"),
          ce("button",{
            onClick:function(ev){
              ev.stopPropagation();
              var doDelete=function(){updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).filter(function(x){return x.id!==r.id;})});});};
              if(hasRoomData(r)){setConfirmDelete({type:"room",label:r.name,onConfirm:doDelete});}else{doDelete();}
            },
            title:"Usu\u0144 pomieszczenie",
            style:{border:"none",background:"none",cursor:"pointer",fontSize:18,color:"var(--t3)",padding:"4px 6px",lineHeight:1,opacity:0.5}
          },"\u00d7")
        )
      );
    });
    content=ce(Fragment,null,
      staleClient?ce("div",{style:{background:"#FEF3C7",border:"1px solid #F59E0B",borderRadius:12,padding:"14px 16px",marginBottom:16,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:20}},"\u26A0\uFE0F"),
        ce("div",{style:{flex:1,fontSize:13,color:"#78350F",lineHeight:1.5,fontWeight:600}},
          "Ten klient zosta\u0142 zmieniony na innym urz\u0105dzeniu. Ta karta mo\u017ce pokazywa\u0107 nieaktualne dane \u2014 Twoje zmiany si\u0119 zapisz\u0105, ale mog\u0105 nadpisa\u0107 tamte. Je\u015bli to nie Ty edytowa\u0142a\u015b gdzie indziej, od\u015bwie\u017c stron\u0119 (F5)."),
        ce("button",{onClick:function(){window.location.reload();},
          style:{border:"none",background:"#B45309",color:"#fff",cursor:"pointer",fontSize:13,fontWeight:700,padding:"9px 16px",borderRadius:8,whiteSpace:"nowrap"}},"Od\u015bwie\u017c")
      ):null,
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:14,padding:"22px 20px",marginBottom:20}},
        ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",letterSpacing:"0.12em",textTransform:"uppercase",marginBottom:12}},"Klient"),
        ce("div",{style:{fontSize:20,fontWeight:700,color:"var(--t1)",marginBottom:8,lineHeight:1.3}},
          ce(InlineEdit,{value:curClient.name,
            onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{name:v});});},
            inputStyle:{fontSize:20,fontWeight:700}})
        ),
        ce("input",{key:"ql_"+curClientId+"_"+(curClient.quote_label||""),type:"text",defaultValue:curClient.quote_label||"",
          placeholder:"Nazwa wyceny (tylko dla Ciebie)",
          onKeyDown:function(ev){if(ev.key==="Enter")ev.target.blur();},
          onBlur:function(ev){var t=ev.target.value.trim();if(t===(curClient.quote_label||""))return;updateClient(curClientId,function(cl){return mg(cl,{quote_label:t});});},
          style:{display:"block",width:"100%",boxSizing:"border-box",fontSize:14,color:"var(--violet)",border:"none",borderBottom:"1px dashed var(--bd2)",outline:"none",background:"transparent",padding:"2px 0",marginBottom:8,fontFamily:"inherit"}}),
        ce("div",{style:{fontSize:16,color:"var(--t2)",lineHeight:1.4}},
          ce(InlineEdit,{value:curClient.addr||"(brak adresu)",
            onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{addr:v});});},
            inputStyle:{fontSize:16}})
        ),
        ce("div",{style:{fontSize:14,color:"var(--t2)",lineHeight:1.6,marginTop:4}},
          ce(InlineEdit,{value:curClient.phone||"(brak telefonu)",
            onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{phone:v});});},
            inputStyle:{fontSize:14}})
        ),
        ce("div",{style:{fontSize:14,color:"var(--t2)",lineHeight:1.6}},
          ce(InlineEdit,{value:curClient.email||"(brak e-mail)",
            onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{email:v});});},
            inputStyle:{fontSize:14}})
        ),
        !offlineMode?ce(InquiryCard,{key:"inq_"+curClientId,inquiry:curClient.inquiry_mail,onSave:saveInquiryMail}):null,
        ce("button",{
          onClick:function(){setShowHistoryModal(true);},
          title:"Podgl\u0105d i przywracanie wcze\u015bniejszych wersji wyceny",
          style:{marginTop:14,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t3)",cursor:"pointer",fontSize:12,fontWeight:500,padding:"7px 12px",borderRadius:8}
        },"\u21ba Historia wersji")
      ),
      ce("div",{style:{fontSize:12,fontWeight:600,color:"var(--t2)",letterSpacing:"0.08em",textTransform:"uppercase",marginBottom:12}},"Pomieszczenia"),
      ce("div",{style:{display:"flex",flexDirection:"column",gap:6,marginBottom:12}},
        roomTiles,
        ce("div",{key:"add",onClick:function(){setShowRoomModal(true);},
          style:{border:"2px dashed var(--bd2)",borderRadius:12,padding:"18px 16px",cursor:"pointer",display:"flex",alignItems:"center",gap:10,color:"var(--t3)"}},
          ce("span",{style:{fontSize:22,lineHeight:1,fontWeight:300}},"+"),ce("span",{style:{fontSize:14,fontWeight:500}},"Dodaj pomieszczenie")
        )
      ),
      ce("div",{style:{display:"flex",gap:10,marginTop:4}},
        rooms.length?Btn("\uD83E\uDE84 Doradca wariant\u00f3w",function(){setShowVariantAdvisor(true);},false):null,
        Btn("Podsumowanie \u2197",function(){setScreen("sum");},true)
      )
    );
  }

  // ── WINDOWS (room view) ──
  else if(screen==="windows"&&curRoom){
    var roomWins=curRoom.windows||[];
    // "single-window mode": exactly 1 window (default or named) → show products directly
    var isSingleMode=roomWins.length<=1||(roomWins.length===1&&roomWins[0].isDefault);
    var singleWin=isSingleMode?(roomWins[0]||null):null;

    // helper: add new window by splitting default into "Okno 1" + new "Okno 2"
    function addAnotherWindow(){
      updateClient(curClientId,function(cl){
        var newRooms=(cl.rooms||[]).map(function(r){
          if(r.id!==curRoomId)return r;
          var wins=r.windows||[];
          var renamedWins=wins.map(function(w,idx){
            if(w.isDefault||!w.name){return mg(w,{name:"Okno "+(idx+1),isDefault:false});}
            return w;
          });
          var newId=Date.now()+"_w";
          var nextNum=renamedWins.length+1;
          return mg(r,{windows:renamedWins.concat([{id:newId,name:"Okno "+nextNum,isDefault:false,products:[]}])});
        });
        return mg(cl,{rooms:newRooms});
      });
      // Open the newly created window after state settles
      setTimeout(function(){
        var updRoom=(clients.find(function(c){return c.id===curClientId;})||{rooms:[]}).rooms.find(function(r){return r.id===curRoomId;});
        if(updRoom&&(updRoom.windows||[]).length>0){
          var lastWin=updRoom.windows[updRoom.windows.length-1];
          openWin(lastWin);
        }
      },50);
    }

    // Pozycja "Inny" (poduszki, narzuty, tapety itp.) — to pseudo-okno z flagą
    // outside:true, więc wszystkie sumy, podsumowanie i PDF liczą je jak zwykłe okno.
    function addOutsideItem(){
      var wins0=curRoom.windows||[];
      var nOutside=wins0.filter(function(w){return w.outside;}).length;
      var newId=Date.now()+"_"+Math.random().toString(36).slice(2,7);
      var newName="Dodatki dekoracyjne"+(nOutside?" "+(nOutside+1):"");
      var newW={id:newId,name:newName,outside:true,isDefault:false,products:[{id:Date.now(),type:"inny",c:{},par:{},mp:null,fabName:null,fabP:null,fabW:null,fabMan:null}]};
      updateClient(curClientId,function(cl){
        return mg(cl,{rooms:(cl.rooms||[]).map(function(r){
          if(r.id!==curRoomId)return r;
          var renamed=(r.windows||[]).map(function(w,idx){
            if(!w.outside&&(w.isDefault||!w.name)){return mg(w,{name:"Okno "+(idx+1),isDefault:false});}
            return w;
          });
          return mg(r,{windows:renamed.concat([newW])});
        })});
      });
      openWin(newW);
    }

    if(isSingleMode){
      // ── Single-window mode: show products directly ──
      var sw=singleWin||{id:"default_"+curRoomId,name:"",isDefault:true,products:[]};
      // sync sw into curWin handled by useEffect below (not during render)
      var swProducts=curWin&&curWin.id===sw.id?(curWin.products||[]):(sw.products||[]);
      var swTotal=swProducts.reduce(function(a,p){var pfc=(p.type==="zaslona"||p.type==="firana")?mg(p,{panels:getPanelsForProd(p)}):p;return a+(p.mp!=null?p.mp:(calc(pfc).total||0));},0);

      // Zmiana kolejności produktów w oknie (↑/↓ w ProdCard) — swap i,i+dir.
      function moveProd(i,dir){
        setCurWin(function(w){
          var prods=(w.products||[]).slice();
          var j=i+dir;
          if(j<0||j>=prods.length)return w;
          var tmp=prods[i];prods[i]=prods[j];prods[j]=tmp;
          return mg(w,{products:prods});
        });
      }

      // Zapis reczny przyciskiem "Zapisz". Autosave (debounce 1.5 s) robi to samo
      // w tle — przycisk zostaje jako natychmiastowe potwierdzenie dla uzytkownika.
      function saveSingleWin(){
        if(!curWin)return;
        persistWin(curWin);
        winDirtyRef.current=false;
      }

      content=ce(Fragment,null,
        ce("div",{style:{fontSize:10,fontWeight:600,color:"var(--t3)",letterSpacing:"0.12em",textTransform:"uppercase",marginBottom:14}},
          ce(InlineEdit,{value:curRoom.name,onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).map(function(r){return r.id===curRoomId?mg(r,{name:v,variantBaseName:r.variantGroup?v:r.variantBaseName}):r;})});});},inputStyle:{fontSize:10,fontWeight:600,letterSpacing:"0.12em",textTransform:"uppercase",color:"var(--t3)"}})
        ),
        swProducts.length>=2?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6,marginBottom:14,padding:"10px 14px",background:"var(--bg2)",borderRadius:10,border:"1px solid var(--bd3)"}},
          swProducts.map(function(p,i){
            var label=(PROD_TYPES.find(function(pt){return pt.id===p.type;})||{label:p.type}).label;if(p.type==="inny"&&p.innyNazwa)label=p.innyNazwa;
            var sameTypeBefore=swProducts.slice(0,i).filter(function(x){return x.type===p.type;}).length;
            var totalOfType=swProducts.filter(function(x){return x.type===p.type;}).length;
            var chipLabel=totalOfType>1?label+" "+(sameTypeBefore+1):label;
            return ce("button",{key:p.id,onClick:function(){var el=document.getElementById("sw-anchor-"+p.id);if(el)el.scrollIntoView({behavior:"smooth",block:"start"});},style:{padding:"5px 12px",borderRadius:20,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t2)",fontSize:12,fontWeight:500,cursor:"pointer",transition:"all .15s",whiteSpace:"nowrap"}},chipLabel);
          })
        ):null,
        swProducts.map(function(p,i){
          return ce("div",{key:p.id,id:"sw-anchor-"+p.id},
            ce(ProdCard,{prod:p,
              onChange:function(np){setCurWin(function(w){return mg(w,{products:(w.products||[]).map(function(x,j){return j===i?np:x;})});});},
              onRemove:function(){setCurWin(function(w){return mg(w,{products:(w.products||[]).filter(function(_,j){return j!==i;})});});},
              onDuplicate:function(){setCurWin(function(w){var prods=w.products||[];var src=prods[i];var copy=mg(src,{id:Date.now()});var next=prods.slice(0,i+1).concat([copy]).concat(prods.slice(i+1));return mg(w,{products:next});});},
              onCopyTo:function(){setCopyProd(swProducts[i]);},
              onMoveUp:i>0?function(){moveProd(i,-1);}:undefined,
              onMoveDown:i<swProducts.length-1?function(){moveProd(i,1);}:undefined
            })
          );
        }),
        ce("button",{
          onClick:addProd,
          style:{padding:"20px 18px",borderRadius:12,border:"2px dashed var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:16,cursor:"pointer",marginBottom:16,width:"100%",minHeight:62,transition:"all .15s"}
        },"+ Dodaj produkt"),
        swProducts.length>0?ce("div",{style:{background:"var(--grl)",border:"1px solid var(--grm)",borderRadius:12,padding:"16px 18px",display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:12}},
          ce("span",{style:{fontSize:14,color:"var(--grd)"}},"\u0141\u0105cznie pomieszczenie"),
          ce("span",{style:{fontSize:20,fontWeight:700,color:"var(--grd)"}},roundTo10(swTotal)+" z\u0142")
        ):null,
        ce("button",{
          onClick:function(){saveSingleWin();},
          style:{padding:"12px 18px",borderRadius:10,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:14,fontWeight:600,cursor:"pointer",marginBottom:8,width:"100%"}
        },"Zapisz"),
        ce("div",{style:{borderTop:"1px solid var(--bd3)",marginTop:16,paddingTop:16}},
          ce("button",{
            onClick:addAnotherWindow,
            style:{padding:"14px 18px",borderRadius:10,border:"1.5px dashed var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:13,cursor:"pointer",width:"100%",textAlign:"left"}
          },"+ Dodaj kolejne okno (wielookienny widok)"),
          ce("button",{
            onClick:addOutsideItem,
            style:{padding:"14px 18px",borderRadius:10,border:"1.5px dashed var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:13,cursor:"pointer",width:"100%",textAlign:"left",marginTop:8}
          },"+ Dodaj dodatki dekoracyjne (poduszki, narzuty, tapety\u2026)")
        )
      );
    } else {
      // ── Multi-window mode: list all windows ──
      var winRows=roomWins.map(function(w){
        var t=wt(w);
        var labels=(w.products||[]).map(function(p){return p.type==="inny"&&p.innyNazwa?p.innyNazwa:(PROD_TYPES.find(function(pt){return pt.id===p.type;})||{label:p.type}).label;}).join(", ");
        var isVariant=!!w.variantGroup;
        var hasCurtain=(w.products||[]).some(function(p){return p.type==="zaslona"||p.type==="firana";});
        var variantBadge=isVariant?ce("span",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.06em",background:"var(--violet-l)",color:THEME_HEX.violet,borderRadius:6,padding:"2px 7px",marginLeft:6,verticalAlign:"middle"}},"Wariant "+w.variantLabel):null;
        return ce("div",{key:w.id,
          style:{display:"flex",alignItems:"center",gap:14,padding:"16px 14px",borderBottom:"1px solid var(--bd3)",borderRadius:0,position:"relative",background:isVariant?"var(--bd3)":"transparent"}},
          ce("div",{onClick:function(){openWin(w);},style:{display:"flex",alignItems:"center",gap:14,flex:1,cursor:"pointer",minWidth:0}},
            w.outside?ce("div",{style:{width:80,height:80,borderRadius:10,flexShrink:0,background:"var(--bg2)",border:"1px solid var(--bd3)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:34}},"\uD83D\uDECB\uFE0F"):ce("img",{src:IMG_OKNO,style:{width:80,height:80,objectFit:"cover",borderRadius:10,flexShrink:0}}),
            ce("div",{style:{flex:1,minWidth:0}},
              ce("div",{style:{fontSize:15,fontWeight:600,color:"var(--t1)",marginBottom:3,display:"flex",alignItems:"center",flexWrap:"wrap"}},
                ce(InlineEdit,{
                  value:w.name||"Okno",
                  inputStyle:{fontSize:15,fontWeight:600},
                  onSave:function(v){
                    updateClient(curClientId,function(cl){
                      return mg(cl,{rooms:(cl.rooms||[]).map(function(r){
                        if(r.id!==curRoomId)return r;
                        return mg(r,{windows:(r.windows||[]).map(function(x){
                          return x.id===w.id?mg(x,{name:v,variantBaseName:x.variantGroup?v:x.variantBaseName}):x;
                        })});
                      })});
                    });
                  }
                }),
                variantBadge
              ),
              ce("div",{style:{fontSize:12,color:"var(--t3)"}},labels||"\u2014"),
              t?ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--gr)",marginTop:4}},roundTo10(t)+" z\u0142"):null
            ),
            ce("span",{style:{color:"var(--t3)",fontSize:13}},"\u203a")
          ),
          ce("div",{style:{display:"flex",flexDirection:"column",gap:6,flexShrink:0}},
            ce("button",{
              onClick:function(ev){ev.stopPropagation();duplicateWinAsVariant(w);},
              title:"Utw\u00f3rz wariant tego okna",
              style:{border:"1px solid "+THEME_HEX.violet,background:"var(--violet-l)",cursor:"pointer",fontSize:11,color:THEME_HEX.violet,padding:"5px 9px",borderRadius:7,fontWeight:600,whiteSpace:"nowrap"}
            },"\u2B6F Wariant"),
            hasCurtain?ce("button",{
              onClick:function(ev){ev.stopPropagation();duplicateWinAsVariantMarszczenie(w);},
              title:"Wariant z innym procentem marszczenia",
              style:{border:"1px solid "+THEME_HEX.teal,background:"var(--teal-l)",cursor:"pointer",fontSize:11,color:THEME_HEX.teal,padding:"5px 9px",borderRadius:7,fontWeight:600,whiteSpace:"nowrap"}
            },"\uD83E\uDDF5 Marszczenie"):null,
            ce("button",{
              onClick:function(ev){
                ev.stopPropagation();
                (function(srcWin){
                  updateClient(curClientId,function(cl){
                    var newRooms=(cl.rooms||[]).map(function(r){
                      if(r.id!==curRoomId)return r;
                      var copy=JSON.parse(JSON.stringify(srcWin));
                      copy.id=Date.now()+"_"+Math.random().toString(36).slice(2,7);
                      copy.variantGroup=undefined;copy.variantLabel=undefined;copy.variantBaseName=undefined;
                      copy.name=(srcWin.name||"Okno")+" (kopia)";
                      copy.products=(copy.products||[]).map(function(p){return mg(p,{id:Date.now()+"_"+Math.random().toString(36).slice(2,6)});});
                      return mg(r,{windows:(r.windows||[]).concat([copy])});
                    });
                    return mg(cl,{rooms:newRooms});
                  });
                }(w));
              },
              title:"Kopiuj okno",
              style:{border:"1px solid var(--bd2)",background:"var(--bg2)",cursor:"pointer",fontSize:11,color:"var(--t2)",padding:"5px 9px",borderRadius:7,fontWeight:500,whiteSpace:"nowrap",marginTop:8}
            },"\uD83D\uDCC4 Kopiuj"),
            ce("button",{
              onClick:function(ev){
                ev.stopPropagation();
                var doDelete=function(){updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).map(function(r){if(r.id!==curRoomId)return r;var afterDel=(r.windows||[]).filter(function(x){return x.id!==w.id;});var grp=w.variantGroup;if(grp){var remaining=afterDel.filter(function(x){return x.variantGroup===grp;});if(remaining.length===1){afterDel=afterDel.map(function(x){return x.variantGroup===grp?mg(x,{variantGroup:undefined,variantLabel:undefined,variantBaseName:undefined,name:x.variantBaseName||x.name}):x;});}}return mg(r,{windows:afterDel});})});});};
                if(hasWinData(w)){setConfirmDelete({type:"window",label:w.name,onConfirm:doDelete});}else{doDelete();}
              },
              title:"Usu\u0144 okno",
              style:{border:"none",background:"none",cursor:"pointer",fontSize:18,color:"var(--t3)",padding:"4px 8px",lineHeight:1,opacity:0.5}
            },"\u00d7")
          )
        );
      });
      content=ce(Fragment,null,
        ce("div",{style:{fontSize:10,fontWeight:600,color:"var(--t3)",letterSpacing:"0.12em",textTransform:"uppercase",marginBottom:10}},
          ce(InlineEdit,{value:curRoom.name,onSave:function(v){updateClient(curClientId,function(cl){return mg(cl,{rooms:(cl.rooms||[]).map(function(r){return r.id===curRoomId?mg(r,{name:v,variantBaseName:r.variantGroup?v:r.variantBaseName}):r;})});});},inputStyle:{fontSize:10,fontWeight:600,letterSpacing:"0.12em",textTransform:"uppercase",color:"var(--t3)"}})
        ),
        winRows.length?ce("div",{style:{marginBottom:16,border:"1px solid var(--bd2)",borderRadius:14,overflow:"hidden",boxShadow:"0 1px 4px rgba(0,0,0,0.04)"}},winRows):null,
        ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap"}},
          Btn("+ Dodaj okno",function(){setShowWinModal(true);},false),
          Btn("+ Dodaj dodatki dekoracyjne",addOutsideItem,false)
        )
      );
    }
  }

  // ── DETAIL ──
  else if(screen==="detail"&&curWin){
    var wtv=wt(curWin);
    content=ce(Fragment,null,
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20,paddingBottom:16,borderBottom:"1px solid var(--bd3)"}},
        ce("div",{style:{fontSize:18,fontWeight:600,color:"var(--t1)"}},
          ce(InlineEdit,{value:curWin.name,onSave:function(v){setCurWin(function(w){return mg(w,{name:v});});},inputStyle:{fontSize:14,fontWeight:500}})
        ),
        (curWin.products||[]).length?ce("div",{style:{fontSize:17,fontWeight:700,color:"var(--gr)",background:"var(--grl)",padding:"6px 14px",borderRadius:8}},roundTo10(wtv)+" z\u0142"):null
      ),
      (curWin.products||[]).length>=2?ce("div",{style:{display:"flex",flexWrap:"wrap",gap:6,marginBottom:14,padding:"10px 14px",background:"var(--bg2)",borderRadius:10,border:"1px solid var(--bd3)"}},
        (curWin.products||[]).map(function(p,i){
          var label=(PROD_TYPES.find(function(pt){return pt.id===p.type;})||{label:p.type}).label;if(p.type==="inny"&&p.innyNazwa)label=p.innyNazwa;
          // count duplicates before this index for numbering
          var sameTypeBefore=(curWin.products||[]).slice(0,i).filter(function(x){return x.type===p.type;}).length;
          var totalOfType=(curWin.products||[]).filter(function(x){return x.type===p.type;}).length;
          var chipLabel=totalOfType>1?label+" "+(sameTypeBefore+1):label;
          return ce("button",{
            key:p.id,
            onClick:function(){
              var el=document.getElementById("prod-anchor-"+p.id);
              if(el)el.scrollIntoView({behavior:"smooth",block:"start"});
            },
            style:{padding:"5px 12px",borderRadius:20,border:"1px solid var(--bd2)",background:"var(--bg)",color:"var(--t2)",fontSize:12,fontWeight:500,cursor:"pointer",transition:"all .15s",whiteSpace:"nowrap"}
          },chipLabel);
        })
      ):null,
      (curWin.products||[]).map(function(p,i){return ce("div",{key:p.id,id:"prod-anchor-"+p.id},ce(ProdCard,{prod:p,onChange:function(np){updProd(i,np);},onRemove:function(){remProd(i);},onDuplicate:function(){dupProd(i);},onCopyTo:function(){setCopyProd((curWin.products||[])[i]);}}));}),
      ce("button",{onClick:addProd,style:{padding:"20px 18px",borderRadius:12,border:"2px dashed var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:16,cursor:"pointer",marginBottom:16,width:"100%",minHeight:62,transition:"all .15s"}},"+ Dodaj produkt"),
      (curWin.products||[]).length>0?ce("div",{style:{background:"var(--grl)",border:"1px solid var(--grm)",borderRadius:12,padding:"16px 18px",display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:16}},
        ce("span",{style:{fontSize:14,color:"var(--grd)"}},curWin.outside?"Łącznie":"Łącznie okno"),
        ce("span",{style:{fontSize:20,fontWeight:700,color:"var(--grd)"}},roundTo10(wtv)+" z\u0142")
      ):null,
      ce("div",{style:{display:"flex",gap:8}},Btn(curWin.outside?"Zapisz":"Zapisz okno",saveWin,true),Btn("Anuluj",function(){setScreen("windows");},false))
    );
  }

  // ── SUMMARY ──
  else if(screen==="sum"&&curClient){
    var comm=(+commissionInput||0)/100;
    function withComm(price){return comm>0?roundTo10(price*(1+comm)):roundTo10(price);}
    function openOfferPreview(){
      var baseRows=buildOfferDetailRows(curClient);
      if(!baseRows.length){alert("Brak wycenionych produktów.");return;}
      var draft=curClient.offer_draft;
      var defaultValidUntil=new Date(Date.now()+30*24*3600*1000).toISOString().slice(0,10);
      // Jeśli nic się nie zmieniło w wycenie od ostatniego zapisu draftu (wszedłeś
      // tylko sprawdzić coś w pomieszczeniach i wróciłeś) — odtwarzamy 1:1 to, co
      // było: wiersze, ceny, uwagi, ważność oferty. Jeśli dane źródłowe faktycznie
      // się zmieniły (dodałeś/usunąłeś produkt, zmieniłeś wymiar), wiersze liczymy
      // na nowo z aktualnej wyceny — ale uwagi i ważność oferty to niezależny
      // tekst i mimo to zostają.
      var baseUnchanged=draft&&JSON.stringify(draft.baseRows)===JSON.stringify(baseRows);
      setOfferBaseRows(baseRows);
      setOfferPreviewRows(baseUnchanged&&draft.rows?draft.rows:applyOfferComm(baseRows,comm));
      setOfferNotes(draft?(draft.notes||""):"");
      setOfferValidUntil(draft&&draft.validUntil?draft.validUntil:defaultValidUntil);
      // Koszt wizyty ustawiany jest w Podsumowaniu — przenosimy go do oferty/PDF
      // bez zerowania, żeby nie trzeba było zaznaczać go drugi raz.
      setScreen("offerPreview");
    }
    function defaultHardwareSupplier(category){
      var cat=HARDWARE_CATEGORIES[category];
      return (cat&&cat.suppliers[0])||"marcin_dekor";
    }
    function openKarniszPreview(){
      var rows=buildHardwareRows(curClient);
      if(!rows.length){alert("Brak osprzętu do zamówienia.");return;}
      var baseRows=rows.map(function(r){return mg(r,{roomWin:hardwareRoomLabel(r),supplier:r.supplier||defaultHardwareSupplier(r.category)});});
      var draft=curClient.karnisz_draft;
      var baseUnchanged=draft&&JSON.stringify(draft.baseRows)===JSON.stringify(baseRows);
      setKarniszBaseRows(baseRows);
      setKarniszPreviewRows(baseUnchanged&&draft.rows?draft.rows:baseRows);
      setKarniszNotes(draft&&draft.notes!=null?draft.notes:HW_ROLETY_NOTES_DEFAULT);
      setKarniszNotesKs(draft&&draft.notesKs!=null?draft.notesKs:"");
      setKarniszNotesKr(draft&&draft.notesKr!=null?draft.notesKr:"");
      setScreen("karniszPreview");
    }
    function openFabricPreview(){
      var rows=buildFabricRows(curClient).filter(function(r){return r.metry&&r.metry>0;});
      if(!rows.length){alert("Brak tkanin do zamówienia (brak metrażu lub producenta).");return;}
      var prepped=rows.map(function(r){
        var prod=r.prod||"Inny";
        if(prod==="-")prod="Bez producenta";
        return mg(r,{prod:prod,roomWin:hardwareRoomLabel(r)});
      });
      var draft=curClient.fabric_draft;
      var baseUnchanged=draft&&JSON.stringify(draft.baseRows)===JSON.stringify(prepped);
      setFabricBaseRows(prepped);
      setFabricPreviewRows(baseUnchanged&&draft.rows?draft.rows:prepped);
      setFabricNotes(draft?(draft.notes||""):"");
      setFabricSewingHouse(draft&&draft.sewingHouse?draft.sewingHouse:"TRINITAS — ul. Składowa 9, 86-300 Grudziądz");
      setFabricSewingHouseCustom(draft?(draft.sewingHouseCustom||""):"");
      setScreen("fabricPreview");
    }
    function openSimplifiedPreview(){
      var groups=buildSimplifiedGroups(curClient);
      if(!groups.length){alert("Brak pomieszczeń z produktami.");return;}
      var draft=curClient.simpl_draft;
      var baseUnchanged=draft&&JSON.stringify(draft.groups)===JSON.stringify(groups);
      if(baseUnchanged){
        var sel=draft.sel||makeSimplInitSel(groups);
        // Gasimy jednorazowo efekt przeliczajacy wiersze z selekcji — inaczej
        // natychmiast nadpisalby przywrocone recznie wpisane etykiety/ceny.
        simplSkipRebuildRef.current=true;
        setSimplRoomGroups(groups);
        setSimplSel(sel);
        setSimplValidUntil(draft.validUntil||"");
        setSimplDisc(draft.disc||{en:discountEnabled,mode:discountMode,val:discountInput});
        setSimplEditableRows(draft.rows||buildSimplifiedRows(curClient,computeSimplSelection(groups,sel),comm));
      } else {
        var initSel=makeSimplInitSel(groups);
        setSimplRoomGroups(groups);
        setSimplSel(initSel);
        setSimplValidUntil(draft?(draft.validUntil||""):"");
        setSimplDisc((draft&&draft.disc)||{en:discountEnabled,mode:discountMode,val:discountInput});
        setSimplEditableRows(buildSimplifiedRows(curClient,computeSimplSelection(groups,initSel),comm));
      }
      setScreen("simplifiedPreview");
    }
    // Mail do klienta: pop-up z wysyłką maila "po spotkaniu" + wycena uproszczona
    // jako prawdziwy PDF. Warianty: jeśli w podglądzie "Wycena uproszczona" zapisany
    // jest wybór (simpl_draft.sel) i baza się nie zmieniła — używamy go, żeby mail
    // pokazywał dokładnie to, co realnie wybrano w podglądzie, a nie zawsze pierwszy
    // wariant alfabetycznie (wcześniej to rozjeżdżało się z podglądem/Podsumowaniem).
    function startClientMail(){
      var groups=buildSimplifiedGroups(curClient);
      if(!groups.length){alert("Brak pomieszcze\u0144 z produktami.");return;}
      var draft=curClient.simpl_draft;
      var baseUnchanged=draft&&JSON.stringify(draft.groups)===JSON.stringify(groups);
      var sel=baseUnchanged&&draft.sel?draft.sel:makeSimplInitSel(groups);
      var rows=buildSimplifiedRows(curClient,computeSimplSelection(groups,sel),comm);
      var montazP=montazMode==="amount"?{mode:"amount",value:+montazInput||0}:{mode:"percent",value:(+montazInput||0)/100};
      var mailBase0=rows.reduce(function(a,rd){return a+(rd.windows||[]).reduce(function(b,wd){return b+(wd.items||[]).reduce(function(cc,it){return cc+(+it.total||0);},0);},0);},0);
      var mailMontazVal=montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(mailBase0*((+montazInput||0)/100));
      var mailBase=mailBase0+mailMontazVal;
      var mailDisc=baseUnchanged&&draft.disc?draft.disc:{en:discountEnabled,mode:discountMode,val:discountInput};
      var mailDiscountVal=(mailDisc.en&&(+mailDisc.val)>0)?(mailDisc.mode==="amount"?roundTo10(+mailDisc.val):roundTo10(mailBase*(+mailDisc.val)/100)):0;
      var mailVisitFeeVal=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
      if(mailDisc.hide&&mailDiscountVal>0){
        rows=spreadDiscountOnRows(rows,mailDiscountVal);
        montazP={mode:"amount",value:mailMontazVal};
        mailDiscountVal=0;
      }
      var html=buildSimplifiedPDFHtmlFromRows(curClient,rows,montazP,null,"",mailDiscountVal,mailVisitFeeVal);
      if(!html){alert("Brak pozycji do wyceny.");return;}
      mailDoc(html,"Oferta - "+(curClient.name||"klient")+".pdf",{onSent:function(){
        persistOfferFromRows(curClient,"uproszczona",rows,montazP,null,"",mailDiscountVal,mailVisitFeeVal);
        markQuoteSent("uproszczona");
      }});
    }
    var sRooms=sortRoomsWithVariants((curClient.rooms||[]).filter(function(r){return(r.windows||[]).length>0;}));

    // ── variant-aware room rendering ──
    function renderRoomSummary(r){
      var wins=r.windows||[];
      // separate variant groups from plain windows
      var variantGroups={};
      var plainWins=[];
      wins.forEach(function(w){
        if(w.variantGroup){
          if(!variantGroups[w.variantGroup])variantGroups[w.variantGroup]=[];
          variantGroups[w.variantGroup].push(w);
        } else {
          plainWins.push(w);
        }
      });
      var hasVariants=Object.keys(variantGroups).length>0;

      // For room total: use Variant A from each group (the "base" scenario) + plain windows
      var roomBaseTotal=plainWins.reduce(function(a,w){return a+wt(w);},0);
      Object.keys(variantGroups).forEach(function(gid){
        var sorted=variantGroups[gid].slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
        roomBaseTotal+=wt(sorted[0]);
      });

      // hideName: gdy w pomieszczeniu jest realnie jedno okno (single-window
      // mode w edycji), nazwa okna jest tam ukryta i nieedytowalna — więc
      // pokazywanie jej tutaj potrafiło ujawniać "osierocone" nazwy sprzed
      // zejścia z 2+ okien do 1 (np. po usunięciu sąsiedniego okna), mimo że
      // nigdzie w UI nie dało się ich już zobaczyć ani wyczyścić.
      function winCard(w,extraStyle,hideName){
        var t=wt(w);
        var desc=(w.products||[]).map(function(p){var l=prodTypeLabel(p);return p.fabName?l+" ("+p.fabName+")":l;}).join(", ");
        return ce("div",{key:w.id,style:mg({padding:"14px 16px",background:"var(--bg2)",borderRadius:12,marginBottom:6,display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12,border:"1px solid var(--bd3)"},extraStyle||{})},
          ce("div",{style:{flex:1,minWidth:0}},
            hideName?null:ce("div",{style:{fontSize:14,fontWeight:600,color:"var(--t1)",marginBottom:3}},"\uD83E\uDE9F "+w.name),
            ce("div",{style:{fontSize:hideName?14:11,fontWeight:hideName?600:400,color:hideName?"var(--t1)":"var(--t3)",marginTop:2}},desc||"\u2014")
          ),
          ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--gr)",whiteSpace:"nowrap"}},withComm(t)+" z\u0142")
        );
      }

      var rows=[];
      // plain windows first — nazwę okna pokazujemy tylko, gdy w pomieszczeniu
      // jest ich więcej niż jedno (inaczej nie ma czego rozróżniać, a stara
      // nazwa mogłaby wprowadzać w błąd — patrz komentarz przy winCard)
      var singleWindowRoom=plainWins.length===1&&!hasVariants;
      plainWins.forEach(function(w){rows.push(winCard(w,null,singleWindowRoom));});
      // then each variant group
      Object.keys(variantGroups).forEach(function(gid){
        var group=variantGroups[gid].slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
        var baseName=group[0].variantBaseName||group[0].name;
        rows.push(
          ce("div",{key:"vg_"+gid,style:{border:"2px solid "+THEME_HEX.violet,borderRadius:14,marginBottom:8,overflow:"hidden"}},
            ce("div",{style:{background:"var(--violet-l)",padding:"8px 14px",fontSize:11,fontWeight:700,color:THEME_HEX.violet,letterSpacing:"0.07em",textTransform:"uppercase"}},
              "\uD83D\uDD00 Warianty \u2014 "+baseName
            ),
            group.map(function(w,gi){
              var t=wt(w);
              var desc=(w.products||[]).map(function(p){var l=prodTypeLabel(p);return p.fabName?l+" ("+p.fabName+")":l;}).join(", ");
              return ce("div",{key:w.id,style:{padding:"12px 14px",borderBottom:gi<group.length-1?"1px solid var(--bd2)":"none",display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:12,background:gi%2===0?"var(--bg2)":"var(--bg3)"}},
                ce("div",{style:{flex:1}},
                  ce("div",{style:{fontSize:13,fontWeight:700,color:THEME_HEX.violet,marginBottom:2}},"Wariant "+w.variantLabel),
                  ce("div",{style:{fontSize:11,color:"var(--t3)"}},desc||"\u2014")
                ),
                ce("div",{style:{fontSize:15,fontWeight:700,color:THEME_HEX.violet,whiteSpace:"nowrap"}},withComm(t)+" z\u0142")
              );
            })
          )
        );
      });

      var _roomLabel=(function(){var _gs={};(curClient.rooms||[]).forEach(function(x){if(x.variantGroup){_gs[x.variantGroup]=(_gs[x.variantGroup]||0)+1;}});return roomBaseName(r)+((r.variantGroup&&_gs[r.variantGroup]>1)?" \u2014 Wariant "+r.variantLabel:"")+(hasVariants?" \u2014 od "+withComm(roomBaseTotal)+" z\u0142":" \u2014 "+withComm(roomBaseTotal)+" z\u0142");}());
      var _roomHeader=ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",letterSpacing:"0.04em",textTransform:"uppercase",marginBottom:10}},_roomLabel);
      return ce.apply(null,["div",{key:r.id,style:{marginBottom:20}},_roomHeader].concat(rows));
    }

    // Compute client total (Variant A for each group)
    function clientTotalWithVariants(cl){
      var sum=0;
      (cl.rooms||[]).forEach(function(r){
        var wins=r.windows||[];
        var groups={};
        wins.forEach(function(w){
          if(w.variantGroup){if(!groups[w.variantGroup])groups[w.variantGroup]=[];groups[w.variantGroup].push(w);}
          else{sum+=wt(w);}
        });
        Object.keys(groups).forEach(function(gid){
          var sorted=groups[gid].slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
          sum+=wt(sorted[0]);
        });
      });
      return sum;
    }
    var hasAnyVariants=(curClient.rooms||[]).some(function(r){return(r.windows||[]).some(function(w){return!!w.variantGroup;});});
    // Rozbicie kwoty na pasku: produkty / polecenie / montaz. Kazdy skladnik
    // zaokraglony do 10 zl, polecenie liczone jako roznica — skladniki sumuja
    // sie dokladnie do "Razem" (ta sama wartosc co wczesniej).
    var sumProductsRaw=clientTotalWithVariants(curClient);
    var sumProductsVal=roundTo10(sumProductsRaw);
    var sumWithCommVal=withComm(sumProductsRaw);
    var sumCommVal=sumWithCommVal-sumProductsVal;
    var sumMontazVal=installValue(sumWithCommVal);
    var sumBaseTotal=roundTo10(sumWithCommVal+sumMontazVal);
    var sumBarRow=function(label,val,minus){
      return ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--t2)"}},
        ce("span",null,label),
        ce("span",{style:{fontVariantNumeric:"tabular-nums"}},(minus?"\u2212":"")+val+" z\u0142"));
    };
    // Przyciski akcji pod podsumowaniem. Wczesniej kazdy miał wlasny kolor (7 roznych),
    // przez co nic sie nie wyroznialo. Teraz kolor niesie hierarchie: akcent = oferta
    // dla klienta, reszta jednolicie soft-UI.
    var sumActBtn=function(primary){
      return {
        padding:"14px 12px",borderRadius:12,border:"none",minHeight:52,width:"100%",
        fontSize:14,fontWeight:primary?700:600,cursor:"pointer",letterSpacing:"0.02em",
        background:primary?"var(--violet)":"var(--bg)",
        color:primary?"#fff":"var(--t1)",
        boxShadow:primary?"var(--nm-out)":"var(--nm-out-sm)"
      };
    };
    var sumDiscountVal=(discountEnabled&&(+discountInput)>0)?(discountMode==="amount"?roundTo10(+discountInput):roundTo10(sumBaseTotal*(+discountInput)/100)):0;
    // Koszt wizyty pomiarowej — kwota zł odejmowana od całości (ta sama logika co
    // previewVisitFeeVal na ekranie offerPreview, żeby podsumowanie i PDF się zgadzały).
    var sumVisitFeeVal=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
    var sumFinalTotal=Math.max(0,roundTo10(sumBaseTotal-sumDiscountVal-sumVisitFeeVal));

    content=ce(Fragment,null,
      sRooms.map(function(r){return renderRoomSummary(r);}),
      sRooms.length===0?ce("div",{style:{color:"var(--t3)",fontSize:12,padding:"12px 0"}},"Brak okien do podsumowania."):null,
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,marginTop:12,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",flex:1}},"Polecenie (%)"),
        ce("input",{type:"text",inputMode:"numeric",min:0,max:100,step:1,value:commissionInput,onChange:function(ev){var v=ev.target.value;setCommissionInput(v);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{commission:v});});},placeholder:"np. 7",style:{width:80,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}),
        commissionInput?ce("span",{style:{fontSize:13,color:"var(--gr)",fontWeight:600}},"+"+commissionInput+"%"):null,
        commissionInput?ce("button",{onClick:function(){setCommissionInput("");if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{commission:""});});},style:{border:"none",background:"none",cursor:"pointer",fontSize:13,color:"var(--t3)"},title:"Wyczy\u015b\u0107"},"\u2715"):null
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,marginTop:0,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",flex:1}},"\uD83D\uDD28 Montaż ("+(montazMode==="amount"?"kwota":"%")+")"),
        ce("select",{value:montazMode,onChange:function(ev){var m=ev.target.value;setMontazMode(m);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{install_fee_mode:m});});},style:{padding:"8px 10px",border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},ce("option",{value:"percent"},"%"),ce("option",{value:"amount"},"zł")),
        ce("input",{type:"text",inputMode:"decimal",value:montazInput,onChange:function(ev){var v=ev.target.value;setMontazInput(v);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{install_fee:v,install_fee_mode:montazMode});});},placeholder:montazMode==="amount"?"np. 1200":"np. 10",style:{width:90,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}),
        montazInput?ce("span",{style:{fontSize:13,color:"var(--gr)",fontWeight:600}},"+"+montazInput+(montazMode==="amount"?" zł":"%")):null,
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,marginTop:0,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}},
        ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer",flex:1}},
          ce("input",{type:"checkbox",checked:discountEnabled,onChange:function(ev){setDiscountEnabled(ev.target.checked);},style:{width:16,height:16,cursor:"pointer"}}),
          ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)"}},"\uD83C\uDFF7\uFE0F Rabat")
        ),
        discountEnabled?ce("select",{value:discountMode,onChange:function(ev){setDiscountMode(ev.target.value);},style:{padding:"8px 10px",border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},ce("option",{value:"amount"},"zł"),ce("option",{value:"percent"},"%")):null,
        discountEnabled?ce("input",{type:"text",inputMode:"decimal",value:discountInput,onChange:function(ev){setDiscountInput(ev.target.value);},placeholder:discountMode==="amount"?"np. 300":"np. 10",style:{width:90,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}):null,
        discountEnabled&&discountInput?ce("span",{style:{fontSize:13,color:"var(--gr)",fontWeight:600}},"\u2212"+discountInput+(discountMode==="amount"?" zł":"%")):null
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,marginTop:0,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}},
        ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer",flex:1}},
          ce("input",{type:"checkbox",checked:visitFeeEnabled,onChange:function(ev){var on=ev.target.checked;setVisitFeeEnabled(on);persistVisitFee({visit_fee_enabled:on,visit_fee:visitFeeInput});},style:{width:16,height:16,cursor:"pointer"}}),
          ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)"}},"Koszt wizyty pomiarowej")
        ),
        visitFeeEnabled?ce("input",{type:"text",inputMode:"decimal",value:visitFeeInput,onChange:function(ev){var v=ev.target.value;setVisitFeeInput(v);persistVisitFee({visit_fee:v});},placeholder:"np. 250",style:{width:100,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}):null,
        visitFeeEnabled?ce("span",{style:{fontSize:12,color:"var(--t3)"}},"zł"):null,
        visitFeeEnabled&&visitFeeInput?ce("span",{style:{fontSize:13,color:"var(--gr)",fontWeight:600}},"\u2212"+visitFeeInput+" zł"):null,
        visitFeeEnabled?ce("span",{style:{fontSize:12,color:"var(--t3)",flexBasis:"100%"}},"zostanie odliczony od kosztu ca\u0142kowitego"):null
      ),
      ce("div",{style:{background:"var(--bg)",boxShadow:"var(--nm-out)",borderRadius:16,padding:"20px 22px",display:"flex",flexDirection:"column",gap:6,marginBottom:16,marginTop:0}},
        sumBarRow(hasAnyVariants?"\u0141\u0105cznie (Wariant A)":"\u0141\u0105cznie",sumProductsVal),
        sumBarRow("Polecenie"+((+commissionInput)>0?" ("+commissionInput+"%)":""),sumCommVal),
        sumBarRow("Monta\u017c"+(montazInput?" ("+(montazMode==="amount"?"kwota":montazInput+"%")+")":""),sumMontazVal),
        sumDiscountVal>0?sumBarRow("Rabat",sumDiscountVal,true):null,
        sumVisitFeeVal>0?sumBarRow("Koszt wizyty (odliczony)",sumVisitFeeVal,true):null,
        ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",borderTop:"1px solid var(--bd2)",paddingTop:10,marginTop:4}},
          ce("span",{style:{fontSize:14,color:"var(--t2)",letterSpacing:"0.04em"}},hasAnyVariants?"Razem od (Wariant A)":"Razem"),
          ce("span",{style:{fontSize:22,fontWeight:800,color:"var(--t1)"}},sumFinalTotal+" z\u0142")
        )
      ),
      // Siatka: wszystkie przyciski tej samej szerokosci w jednym rzedzie; na waskim
      // ekranie zawijaja sie do kolejnych rzedow (auto-fit).
      ce("div",{style:{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}},
        ce("button",{onClick:function(){setScreen("rooms");},style:Object.assign(sumActBtn(false),{background:"transparent",boxShadow:"none",border:"1.5px solid var(--bd2)",fontWeight:500})},"\u2190 Edytuj"),
        ce("button",{onClick:function(){openOfferPreview();},style:sumActBtn(true)},"Zamówienie"),
        ce("button",{onClick:function(){openSimplifiedPreview();},style:sumActBtn(false)},"Wycena uproszczona"),
        ce("button",{onClick:function(){startClientMail();},style:sumActBtn(false)},"Mail do klienta"),
        ce("button",{onClick:function(){openFabricPreview();},style:sumActBtn(false)},"Zamówienie tkaniny"),
        ce("button",{onClick:function(){setBulkFrom("sum");setScreen("fabricBulk");},style:sumActBtn(false)},"Zamówienie zbiorcze tkanin"),
        ce("button",{onClick:function(){openKarniszPreview();},style:sumActBtn(false)},"Zamówienie osprzętu"),
        ce("button",{onClick:function(){setScreen("sewingPreview");},style:sumActBtn(false)},"Zlecenie szycia")
      )
    );
  }
  else if(screen==="offerPreview"&&curClient){
    var previewTotal=offerPreviewRows.reduce(function(a,r){return a+(+r.total||0);},0);
    var previewMontazPct=(+montazInput||0)/100;
    var previewMontazVal=installValue(previewTotal);
    var previewMontazParam=montazMode==="amount"?{mode:"amount",value:previewMontazVal}:{mode:"percent",value:previewMontazPct};
    var previewDiscountVal=(discountEnabled&&(+discountInput)>0)?(discountMode==="amount"?roundTo10(+discountInput):roundTo10(previewTotal*(+discountInput)/100)):0;
    var previewVisitFeeVal=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
    var previewFinalTotal=Math.max(0,roundTo10(previewTotal+previewMontazVal-previewDiscountVal-previewVisitFeeVal));
    function recalcOfferPricesFromCommission(){
      var c=(+commissionInput||0)/100;
      setOfferPreviewRows(applyOfferComm(offerBaseRows,c));
    }
    function resetOfferPreviewFromSource(){
      if(!window.confirm("Wypełnić wiersze od nowa z aktualnej wyceny?\n\nNadpisze to zmiany cen i etykiet wprowadzone na tym ekranie. Uwagi i ważność oferty zostaną bez zmian."))return;
      var freshBase=buildOfferDetailRows(curClient);
      var c=(+commissionInput||0)/100;
      setOfferBaseRows(freshBase);
      setOfferPreviewRows(applyOfferComm(freshBase,c));
    }
    function setRowField(i,key,v){
      setOfferPreviewRows(function(prev){return prev.map(function(x,xi){
        if(xi!==i)return x;
        var patch={};patch[key]=v;
        return mg(x,patch);
      });});
    }
    function rowFieldInput(i,key,placeholder,width){
      return ce("input",{type:"text",value:offerPreviewRows[i][key]||"",onChange:function(ev){setRowField(i,key,ev.target.value);},placeholder:placeholder,style:{width:width,padding:"7px 9px",fontSize:12,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}});
    }

    content=ce(Fragment,null,
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:14}},"\uD83D\uDCC4 Zamówienie \u2014 podgląd przed wygenerowaniem"),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"12px 16px",marginBottom:12,fontSize:12,color:"var(--t3)",lineHeight:1.5}},
        "Każde pole poniżej jest edytowalne \u2014 ilość, produkt, model szycia, tkanina/kolor, producent, szeroko\u015b\u0107, wysoko\u015b\u0107, podzia\u0142, cena, uwagi, ważność oferty i monta\u017c. Dopiero st\u0105d otwierasz podgl\u0105d dokumentu."
      ),
      offerPreviewRows.length===0
        ?ce("div",{style:{color:"var(--t3)",fontSize:12,padding:"12px 0"}},"Brak pozycji do wyceny.")
        :offerPreviewRows.map(function(r,i){
          var prevRoom=i>0?offerPreviewRows[i-1].room:null;
          var isNewRoom=r.room!==prevRoom;
          var roomTotal=isNewRoom?offerPreviewRows.reduce(function(a,x){return x.room===r.room?a+(+x.total||0):a;},0):0;
          return ce(Fragment,{key:i},
            isNewRoom?ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"baseline",fontSize:13,fontWeight:700,color:"var(--t1)",margin:i===0?"0 0 6px":"18px 0 6px",paddingBottom:4,borderBottom:"1.5px solid var(--bd2)"}},
              ce("span",null,"\uD83C\uDFE0 "+(r.room||"Inne")),
              ce("span",{style:{fontSize:12,fontWeight:600,color:"var(--t3)"}},roundTo10(roomTotal)+" zł")
            ):null,
          ce("div",{style:{padding:"12px 14px",background:"var(--bg2)",borderRadius:12,marginBottom:8,border:"1px solid var(--bd3)"}},
            ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:8}},
              ce("input",{type:"text",value:r.qtyUnit,onChange:function(ev){
                var v=ev.target.value;
                setOfferPreviewRows(function(prev){return prev.map(function(x,xi){return xi===i?mg(x,{qtyUnit:v}):x;});});
              },placeholder:"Ilość",style:{width:76,padding:"8px 10px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}}),
              ce("input",{type:"text",value:r.name,onChange:function(ev){
                var v=ev.target.value;
                setOfferPreviewRows(function(prev){return prev.map(function(x,xi){return xi===i?mg(x,{name:v}):x;});});
              },placeholder:"Produkt",style:{flex:1,minWidth:180,padding:"8px 10px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}}),
              ce("div",{style:{display:"flex",alignItems:"center",gap:6,flexShrink:0}},
                ce("input",{type:"text",inputMode:"decimal",value:r.total,onChange:function(ev){
                  var v=ev.target.value;
                  setOfferPreviewRows(function(prev){return prev.map(function(x,xi){return xi===i?mg(x,{total:v,cenaJedn:v/(+x.qty||1)}):x;});});
                },style:{width:110,padding:"8px 10px",fontSize:14,fontWeight:600,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--gr)",textAlign:"right"}}),
                ce("span",{style:{fontSize:12,color:"var(--t3)"}},"zł")
              )
            ),
            ce("div",{style:{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}},
              rowFieldInput(i,"modelSzycia","Model szycia",120),
              rowFieldInput(i,"tkaninaKolor","Tkanina / Kolor / Osprzęt",190),
              rowFieldInput(i,"producent","Producent",110),
              rowFieldInput(i,"szerokosc","Szerokość",90),
              rowFieldInput(i,"wysokosc","Wysokość",90),
              rowFieldInput(i,"podzial","Podział / Sterowanie",140)
            ),
            offerExtraFields(r.cat).length?ce("div",{style:{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginTop:8}},
              offerExtraFields(r.cat).map(function(f){return ce(Fragment,{key:f.key},rowFieldInput(i,f.key,f.label,f.key==="dodatki"||f.key==="akcesoria"||f.key==="typUchwytu"?200:120));})
            ):null
          )
          );
        }),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,marginTop:16}},
        ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"\uD83D\uDCDD Uwagi do wyceny"),
        ce("textarea",{value:offerNotes,onChange:function(ev){setOfferNotes(ev.target.value);},placeholder:"np. cena obejmuje montaż w ciągu 4 tygodni od wpłaty zaliczki...",rows:3,style:{width:"100%",padding:"10px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}})
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",flex:1}},"\uD83D\uDCC5 Termin realizacji"),
        ce("input",{type:"date",value:offerValidUntil,onChange:function(ev){setOfferValidUntil(ev.target.value);},style:{padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}})
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}},
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",flex:1}},"\uD83E\uDD1D Prowizja / polecenie (%)"),
        ce("input",{type:"text",inputMode:"numeric",min:0,max:100,step:1,value:commissionInput,onChange:function(ev){var v=ev.target.value;setCommissionInput(v);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{commission:v});});},placeholder:"np. 7",style:{width:80,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}),
        ce("button",{onClick:recalcOfferPricesFromCommission,style:{padding:"8px 14px",borderRadius:8,border:"1.5px solid var(--bd2)",background:"var(--bg)",color:"var(--t1)",fontSize:12,fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}},"\uD83D\uDD04 Przelicz ceny")
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,display:"flex",alignItems:"center",gap:12}},
        ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",flex:1}},"\uD83D\uDD28 Montaż ("+(montazMode==="amount"?"kwota":"%")+")"),
        ce("select",{value:montazMode,onChange:function(ev){var m=ev.target.value;setMontazMode(m);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{install_fee_mode:m});});},style:{padding:"8px 10px",border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},ce("option",{value:"percent"},"%"),ce("option",{value:"amount"},"zł")),
        ce("input",{type:"text",inputMode:"decimal",value:montazInput,onChange:function(ev){var v=ev.target.value;setMontazInput(v);if(curClientId)updateClient(curClientId,function(cl){return mg(cl,{install_fee:v,install_fee_mode:montazMode});});},placeholder:montazMode==="amount"?"np. 1200":"np. 10",style:{width:90,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}),
        montazInput?ce("span",{style:{fontSize:13,color:"var(--gr)",fontWeight:600}},"+"+montazInput+(montazMode==="amount"?" zł":"%")):null,
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12,display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}},
        ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer",flex:1}},
          ce("input",{type:"checkbox",checked:visitFeeEnabled,onChange:function(ev){var on=ev.target.checked;setVisitFeeEnabled(on);persistVisitFee({visit_fee_enabled:on,visit_fee:visitFeeInput});},style:{width:16,height:16,cursor:"pointer"}}),
          ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)"}},"\uD83D\uDE97 Koszt wizyty")
        ),
        visitFeeEnabled?ce("input",{type:"text",inputMode:"decimal",value:visitFeeInput,onChange:function(ev){var v=ev.target.value;setVisitFeeInput(v);persistVisitFee({visit_fee:v});},placeholder:"kwota",style:{width:100,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}):null,
        visitFeeEnabled?ce("span",{style:{fontSize:12,color:"var(--t3)"}},"zł"):null,
        visitFeeEnabled?ce("span",{style:{fontSize:12,color:"var(--t3)",flexBasis:"100%"}},"zostanie odliczony od kosztu całkowitego"):null
      ),
      ce("div",{style:{background:"var(--t1)",borderRadius:14,padding:"20px 22px",display:"flex",flexDirection:"column",gap:6,marginBottom:16}},
        previewMontazVal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--bg)",opacity:0.7}},ce("span",null,"Bez montażu"),ce("span",null,roundTo10(previewTotal)+" zł")):null,
        previewDiscountVal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--bg)",opacity:0.7}},ce("span",null,"Przyznany rabat"),ce("span",null,"\u2212"+previewDiscountVal+" zł")):null,
        previewVisitFeeVal>0?ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:12,color:"var(--bg)",opacity:0.7}},ce("span",null,"Koszt wizyty (odliczony)"),ce("span",null,"\u2212"+previewVisitFeeVal+" zł")):null,
        ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center"}},
          ce("span",{style:{fontSize:14,color:"var(--bg)",opacity:0.75,letterSpacing:"0.04em"}},previewMontazVal>0?"\u0141\u0105cznie z montażem":"\u0141\u0105cznie"),
          ce("span",{style:{fontSize:20,fontWeight:700,color:"var(--bg)"}},previewFinalTotal+" zł")
        )
      ),
      ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap"}},
        Btn("\u2190 Wstecz",function(){setScreen("sum");},false),
        ce("button",{onClick:resetOfferPreviewFromSource,style:{padding:"14px 16px",borderRadius:12,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:13,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52}},"\uD83D\uDD04 Wype\u0142nij od nowa"),
        ce("button",{onClick:function(){
          var vu=offerValidUntil?new Date(offerValidUntil):null;
          generateOfferPDFFromRows(curClient,offerPreviewRows,previewMontazParam,offerNotes,vu,previewDiscountVal,previewVisitFeeVal);
          setScreen("sum");
        },style:{padding:"14px 20px",borderRadius:12,border:"none",background:"var(--gr)",color:"var(--bg)",fontSize:14,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52}},"\uD83D\uDC41\uFE0F Podgl\u0105d PDF"),
        ce("button",{onClick:function(){
          var vu2=offerValidUntil?new Date(offerValidUntil):null;
          mailDoc(buildOfferPDFHtmlFromRows(curClient,offerPreviewRows,previewMontazParam,offerNotes,vu2,previewDiscountVal,previewVisitFeeVal),
            "Wycena - "+(curClient.name||"klient")+".pdf",{ekoOwu:true,onSent:function(){
              persistOfferFromRows(curClient,"szczegolowa",offerPreviewRows,previewMontazParam,vu2,offerNotes,previewDiscountVal,previewVisitFeeVal);
              markQuoteSent("szczegolowa");
            }});
        },style:{padding:"14px 20px",borderRadius:12,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:14,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52}},"\u2709\uFE0F Wy\u015blij mailem")
      )
    );
  }
  else if(screen==="karniszPreview"&&curClient){
    function setKarniszField(i,key,v){
      setKarniszPreviewRows(function(prev){return prev.map(function(x,xi){
        if(xi!==i)return x;
        var patch={};patch[key]=v;
        return mg(x,patch);
      });});
    }
    function karniszFieldInput(i,key,placeholder,width){
      return ce("input",{type:"text",value:karniszPreviewRows[i][key]||"",onChange:function(ev){setKarniszField(i,key,ev.target.value);},placeholder:placeholder,style:{width:width,padding:"7px 9px",fontSize:12,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}});
    }
    function resetKarniszPreviewFromSource(){
      if(!window.confirm("Wypełnić wiersze od nowa z aktualnej wyceny?\n\nNadpisze to zmiany wprowadzone na tym ekranie."))return;
      var freshRows=buildHardwareRows(curClient).map(function(r){return mg(r,{roomWin:hardwareRoomLabel(r),supplier:r.supplier||((HARDWARE_CATEGORIES[r.category]&&HARDWARE_CATEGORIES[r.category].suppliers[0])||"marcin_dekor")});});
      setKarniszBaseRows(freshRows);
      setKarniszPreviewRows(freshRows);
      setKarniszNotes(HW_ROLETY_NOTES_DEFAULT);
      setKarniszNotesKs("");
      setKarniszNotesKr("");
    }

    // Dostawca wiersza (z fallbackiem do domyślnego dla kategorii) — jak w buildHardwarePDFHtmlFromRows.
    function effHwSupplier(r){
      var cat=HARDWARE_CATEGORIES[r.category];
      var fb=(cat&&cat.suppliers[0])||"marcin_dekor";
      return (r.supplier&&KARNISZ_SUPPLIERS.some(function(s){return s.key===r.supplier;}))?r.supplier:fb;
    }
    // Do zamówienia trafiają tylko zaznaczone wiersze (r.skip = odznaczony).
    function hwRowsForSupplier(key){
      return karniszPreviewRows.filter(function(r){return !r.skip&&effHwSupplier(r)===key;});
    }
    function setHwSupplierSelected(key,on){
      setKarniszPreviewRows(function(prev){return prev.map(function(x){return effHwSupplier(x)===key?mg(x,{skip:!on}):x;});});
    }
    function previewHwForSupplier(key){
      var rows=hwRowsForSupplier(key);
      if(!rows.length){alert("Brak zaznaczonych pozycji dla tego dostawcy.");return;}
      generateHardwareOrderPDFFromRows(curClient,rows,{rolNotes:karniszNotes,ksNotes:karniszNotesKs,krNotes:karniszNotesKr});
    }
    // Ten sam dokument co podgląd, ale tylko dla jednego dostawcy i na jego adres z Kontaktów.
    function mailHwForSupplier(key){
      var rows=hwRowsForSupplier(key);
      if(!rows.length){alert("Brak zaznaczonych pozycji dla tego dostawcy.");return;}
      var sup=KARNISZ_SUPPLIERS.find(function(s){return s.key===key;});
      var supName=sup?sup.label:key;
      mailDoc(buildHardwarePDFHtmlFromRows(curClient,rows,{rolNotes:karniszNotes,ksNotes:karniszNotesKs,krNotes:karniszNotesKr}),
        "Zamowienie osprzetu - "+supName.split(",")[0]+".pdf",
        {to:"",supplier:supName,supplierNameOnly:true,templateId:"zamowienie_tkaniny",noTemplates:true});
    }
    var hwSelCount=karniszPreviewRows.filter(function(r){return !r.skip;}).length;

    content=ce(Fragment,null,
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:14}},"🪝 Zamówienie osprzętu — podgląd przed wygenerowaniem"),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"12px 16px",marginBottom:12,fontSize:12,color:"var(--t3)",lineHeight:1.5}},
        "Zaznacz, co zamawiasz, i popraw pola w razie potrzeby (w tym dostawcę). Pozycje są pogrupowane wg dostawców — każdy ma własny podgląd i własny mail na adres z Kontaktów. Przeglądarka blokuje kilka okien naraz, więc dostawców obsługuj kolejno."
      ),
      karniszPreviewRows.length===0
        ?ce("div",{style:{color:"var(--t3)",fontSize:12,padding:"12px 0"}},"Brak pozycji do zamówienia.")
        :KARNISZ_SUPPLIERS.map(function(sup){
          var idxs=[];
          karniszPreviewRows.forEach(function(r,i){if(effHwSupplier(r)===sup.key)idxs.push(i);});
          if(!idxs.length)return null;
          var selN=idxs.filter(function(i){return !karniszPreviewRows[i].skip;}).length;
          return ce("div",{key:sup.key,style:{marginBottom:20}},
            ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8,marginBottom:8}},
              ce("div",null,
                ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)"}},"🪝 "+sup.label),
                ce("div",{style:{fontSize:11,color:"var(--t3)"}},
                  "Zaznaczone: "+selN+" z "+idxs.length+" · ",
                  ce("a",{href:"#",onClick:function(ev){ev.preventDefault();setHwSupplierSelected(sup.key,selN<idxs.length);},style:{color:"var(--t2)"}},selN<idxs.length?"zaznacz wszystko":"odznacz wszystko")
                )
              ),
              ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap"}},
                ce("button",{disabled:!selN,onClick:function(){previewHwForSupplier(sup.key);},style:{padding:"10px 16px",borderRadius:10,border:"none",background:"var(--t2)",color:"#fff",fontSize:12,fontWeight:600,cursor:selN?"pointer":"not-allowed",opacity:selN?1:0.5}},"👁️ Podgląd — "+sup.label.split(",")[0]),
                ce("button",{disabled:!selN,onClick:function(){mailHwForSupplier(sup.key);},style:{padding:"10px 16px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:12,fontWeight:600,cursor:selN?"pointer":"not-allowed",opacity:selN?1:0.5}},"✉️ Wyślij mailem")
              )
            ),
            idxs.map(function(i){
              var r=karniszPreviewRows[i];
          var cat=HARDWARE_CATEGORIES[r.category];
              var catSuppliers=(cat?cat.suppliers:KARNISZ_SUPPLIERS.map(function(s){return s.key;}))
                .map(function(key){return KARNISZ_SUPPLIERS.find(function(s){return s.key===key;});})
                .filter(Boolean);
              // Mechanizm rolety rzymskiej nie ma łuku, gięcia ani silnika (to pola
              // karniszy/szyn) — całą specyfikę (model, system, łańcuszek, strona)
              // niesie już edytowalne pole "Typ", więc te pola tu tylko myliłyby.
              var isRolety=r.category==="rolety";
              var isKr=r.category==="karnisz_elektryczny"||r.category==="karnisz_dekoracyjny";
              return ce("div",{key:i,style:{padding:"12px 14px",background:"var(--bg2)",borderRadius:12,marginBottom:8,border:"1px solid var(--bd3)",opacity:r.skip?0.5:1}},
                ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer",marginBottom:6}},
                  ce("input",{type:"checkbox",checked:!r.skip,onChange:function(ev){setKarniszField(i,"skip",!ev.target.checked);},style:{width:16,height:16,cursor:"pointer",flexShrink:0}}),
                  cat?ce("span",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.06em",textTransform:"uppercase",color:"var(--t3)"}},cat.label):null
                ),
                ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:8}},
                  karniszFieldInput(i,"roomWin","Pomieszczenie",200),
                  karniszFieldInput(i,"type","Typ",isRolety?230:180)
                ),
                ce("div",{style:{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:8}},
                  isKr?karniszFieldInput(i,"roomW","Szerokość pomieszczenia (cm)",190):karniszFieldInput(i,"len",isRolety?"Szerokość (cm)":"Długość (cm)",100),
                  karniszFieldInput(i,"qty","Ilość",70),
                  isRolety?karniszFieldInput(i,"model","Model",110):null,
                  isRolety?karniszFieldInput(i,"hCm","Wysokość (cm)",100):null,
                  isRolety?karniszFieldInput(i,"nadproze","Wys. nadproża (cm)",130):null,
                  isRolety?karniszFieldInput(i,"system","Sterowanie",120):null,
                  isRolety?karniszFieldInput(i,"strona","Strona",100):null,
                  isRolety?karniszFieldInput(i,"lancuszek","Łańcuszek",140):null,
                  r.category==="szyna_ks"?karniszFieldInput(i,"arc","Gięcie po łuku (mb)",140):null,
                  r.category==="szyna_ks"?karniszFieldInput(i,"arcDepth","Głęb. łuku (cm)",110):null,
                  r.category==="szyna_ks"?karniszFieldInput(i,"arcChord","Cięciwa łuku (cm)",120):null,
                  isRolety?null:karniszFieldInput(i,"pts","Gięcie punktowe (szt.)",150),
                  isKr?karniszFieldInput(i,"motorName","Silnik",130):null,
                  isKr?karniszFieldInput(i,"motorSide","Strona silnika",110):null,
                  isKr?karniszFieldInput(i,"motorType","Typ silnika",110):null,
                  r.category==="karnisz_dekoracyjny"?karniszFieldInput(i,"kolorTxt","Kolor",130):null
                ),
                ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}},
                  ce("span",{style:{fontSize:12,fontWeight:600,color:"var(--t2)"}},"Dostawca:"),
                  ce("select",{value:r.supplier,onChange:function(ev){setKarniszField(i,"supplier",ev.target.value);},style:{padding:"7px 10px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},
                    catSuppliers.map(function(s){return ce("option",{key:s.key,value:s.key},s.label);})
                  ),
                  (r.category==="szyna_ks"||r.category==="karnisz_elektryczny")?ce(Fragment,null,
                    ce("span",{style:{fontSize:12,fontWeight:600,color:"var(--t2)",marginLeft:6}},"Kolor:"),
                    ce("select",{value:r.kolor||"bialy",onChange:function(ev){setKarniszField(i,"kolor",ev.target.value);},style:{padding:"7px 10px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},
                      RAIL_SLIM_KOLORY.map(function(k){return ce("option",{key:k.v,value:k.v},k.l);})
                    )
                  ):null
                )
              );
    
            })
          );
        }),
      karniszPreviewRows.some(function(r){return r.category==="rolety";})
        ?ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12}},
          ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"\uD83D\uDCDD Uwagi do zamówienia rolet"),
          ce("textarea",{value:karniszNotes,onChange:function(ev){setKarniszNotes(ev.target.value);},rows:2,style:{width:"100%",padding:"10px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}})
        ):null,
      karniszPreviewRows.some(function(r){return r.category==="karnisz_elektryczny"||r.category==="karnisz_dekoracyjny";})
        ?ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12}},
          ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"\uD83D\uDCDD Uwagi do zamówienia karniszy"),
          ce("textarea",{value:karniszNotesKr,onChange:function(ev){setKarniszNotesKr(ev.target.value);},rows:2,style:{width:"100%",padding:"10px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}})
        ):null,
      karniszPreviewRows.some(function(r){return r.category==="szyna_ks";})
        ?ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12}},
          ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"\uD83D\uDCDD Uwagi do zamówienia szyn KS"),
          ce("textarea",{value:karniszNotesKs,onChange:function(ev){setKarniszNotesKs(ev.target.value);},rows:2,style:{width:"100%",padding:"10px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}})
        ):null,
      ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap"}},
        Btn("← Wstecz",function(){setScreen("sum");},false),
        ce("button",{onClick:resetKarniszPreviewFromSource,style:{padding:"14px 16px",borderRadius:12,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:13,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52}},"🔄 Wypełnij od nowa"),
        ce("button",{disabled:!hwSelCount,onClick:function(){
          generateHardwareOrderPDFFromRows(curClient,karniszPreviewRows.filter(function(r){return !r.skip;}),{rolNotes:karniszNotes,ksNotes:karniszNotesKs,krNotes:karniszNotesKr});
          setScreen("sum");
        },style:{padding:"14px 20px",borderRadius:12,border:"none",background:"var(--gr)",color:"var(--bg)",fontSize:14,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52,opacity:hwSelCount?1:0.5}},"👁️ Podgląd PDF (wszyscy dostawcy)")
      )
    );
  }
  else if(screen==="fabricBulk"){
    content=ce(Fragment,null,
      ce(React.Suspense,{fallback:LazyScreenFallback},ce(ScreenFabricBulk,{clients:clients,onMailDoc:mailDoc,initialIds:bulkFrom==="sum"&&curClientId?[curClientId]:[]})),
      ce("div",{style:{display:"flex",gap:10,marginTop:16}},Btn("\u2190 Wstecz",function(){setScreen(bulkFrom==="sum"&&curClientId?"sum":"home");},false))
    );
  }
  else if(screen==="fabricPreview"&&curClient){
    var SEWING_HOUSES_LIST=SEWING_HOUSES;
    function setFabricRowField(i,key,v){
      setFabricPreviewRows(function(prev){return prev.map(function(x,xi){
        if(xi!==i)return x;
        var patch={};patch[key]=v;
        return mg(x,patch);
      });});
    }
    function setFabricGroupExcluded(prod,fab,kol,v){
      setFabricPreviewRows(function(prev){return prev.map(function(x){
        if(x.prod!==prod||(x.fabName||"-")!==fab||(x.kolor||"-")!==kol)return x;
        return mg(x,{excluded:v});
      });});
    }
    function fabricFieldInput(i,key,placeholder,width){
      return ce("input",{type:"text",value:fabricPreviewRows[i][key]||"",onChange:function(ev){setFabricRowField(i,key,ev.target.value);},placeholder:placeholder,style:{width:width,padding:"7px 9px",fontSize:12,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}});
    }
    function resetFabricPreviewFromSource(){
      if(!window.confirm("Wypełnić wiersze od nowa z aktualnej wyceny?\n\nNadpisze to zmiany wprowadzone na tym ekranie (szwalnia i uwagi zostaną)."))return;
      var freshRows=buildFabricRows(curClient).filter(function(r){return r.metry&&r.metry>0;}).map(function(r){
        var prod=r.prod||"Inny";
        if(prod==="-")prod="Bez producenta";
        return mg(r,{prod:prod,roomWin:hardwareRoomLabel(r)});
      });
      setFabricBaseRows(freshRows);
      setFabricPreviewRows(freshRows);
    }
    // Szwalnia per pozycja: puste pole = szwalnia domyślna z góry ekranu.
    function fabricSupplierRows(sup){
      var def=fabricSewingHouse==="__custom__"?fabricSewingHouseCustom:fabricSewingHouse;
      return fabricPreviewRows.filter(function(r){return r.prod===sup&&!r.excluded;}).map(function(r){return mg(r,{house:r.house||def||""});});
    }
    function generateFabricForSupplier(sup){
      generateFabricOrderPDFFromRows(curClient,sup,fabricSupplierRows(sup),{notes:fabricNotes});
    }
    // Ten sam dokument co podgląd, tylko wysyłany mailem do dostawcy tkaniny.
    function mailFabricForSupplier(sup){
      mailDoc(buildFabricOrderHtmlFromRows(curClient,sup,fabricSupplierRows(sup),{notes:fabricNotes}),
        "Zamowienie tkaniny - "+sup+".pdf",
        {to:"",supplier:sup,templateId:"zamowienie_tkaniny",noTemplates:true});
    }

    content=ce(Fragment,null,
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:14}},"\uD83E\uDDF5 Zamówienie tkaniny \u2014 podgląd przed wygenerowaniem"),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"12px 16px",marginBottom:12,fontSize:12,color:"var(--t3)",lineHeight:1.5}},
        "Każde pole poniżej jest edytowalne. Przeglądarka blokuje kilka okien naraz \u2014 generuj kolejno każdego dostawcę osobnym przyciskiem przy jego sekcji."
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12}},
        ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"Szwalnia domyślna (opcjonalnie) \u2014 każdą pozycję możesz przypisać do innej szwalni poniżej"),
        ce("select",{value:fabricSewingHouse,onChange:function(ev){setFabricSewingHouse(ev.target.value);},style:{width:"100%",padding:"8px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},
          SEWING_HOUSES_LIST.map(function(h,hi){return ce("option",{key:hi,value:h},h);}),
          ce("option",{value:"__custom__"},"— Wpisz własne dane —")
        ),
        fabricSewingHouse==="__custom__"?ce("textarea",{value:fabricSewingHouseCustom,onChange:function(ev){setFabricSewingHouseCustom(ev.target.value);},placeholder:"Nazwa szwalni, kontakt, telefon...",rows:2,style:{width:"100%",marginTop:8,padding:"8px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}}):null
      ),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"14px 16px",marginBottom:12}},
        ce("div",{style:{fontSize:13,fontWeight:600,color:"var(--t2)",marginBottom:8}},"Uwagi do zlecenia"),
        ce("textarea",{value:fabricNotes,onChange:function(ev){setFabricNotes(ev.target.value);},placeholder:"Wpisz uwagi do zamówienia tkaniny...",rows:3,style:{width:"100%",padding:"10px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",resize:"vertical",fontFamily:"inherit"}})
      ),
      fabricPreviewRows.length===0
        ?ce("div",{style:{color:"var(--t3)",fontSize:12,padding:"12px 0"}},"Brak tkanin do zamówienia.")
        :fabricPreviewRows.map(function(r,i){
          var prevProd=i>0?fabricPreviewRows[i-1].prod:null;
          var isNewSup=r.prod!==prevProd;
          var supTotal=isNewSup?fabricPreviewRows.reduce(function(a,x){return x.prod===r.prod&&!x.excluded?a+(parseFloat(String(x.metry).replace(",","."))||0):a;},0):0;
          var supActive=isNewSup?fabricPreviewRows.filter(function(x){return x.prod===r.prod&&!x.excluded;}).length:0;
          return ce(Fragment,{key:i},
            isNewSup?ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8,margin:i===0?"0 0 8px":"20px 0 8px"}},
              ce("div",null,
                ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)"}},"\uD83E\uDDF5 "+r.prod),
                ce("div",{style:{fontSize:11,color:"var(--t3)"}},supTotal.toFixed(2).replace(".",",")+" mb")
              ),
              ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap"}},
                ce("button",{disabled:!supActive,onClick:function(){generateFabricForSupplier(r.prod);},style:{padding:"10px 16px",borderRadius:10,border:"none",background:"var(--t2)",color:"#fff",fontSize:12,fontWeight:600,cursor:supActive?"pointer":"not-allowed",opacity:supActive?1:0.45}},"\uD83D\uDC41\uFE0F Podgl\u0105d \u2014 "+r.prod),
                ce("button",{disabled:!supActive,onClick:function(){mailFabricForSupplier(r.prod);},style:{padding:"10px 16px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t1)",fontSize:12,fontWeight:600,cursor:supActive?"pointer":"not-allowed",opacity:supActive?1:0.45}},"\u2709\uFE0F Wy\u015blij mailem")
              )
            ):null,
            // Suma mb osobno dla każdej tkaniny + koloru (to inna tkanina — zamawiamy je osobno).
            isNewSup?(function(){
              var agg={},keys=[];
              fabricPreviewRows.forEach(function(x){
                if(x.prod!==r.prod)return;
                var fn=x.fabName||"-",kl=x.kolor||"-";
                var k=fn+" \u2014 "+kl;
                if(!agg[k]){agg[k]={fn:fn,kl:kl,m:0,n:0,ex:0};keys.push(k);}
                agg[k].m+=parseFloat(String(x.metry).replace(",","."))||0;
                agg[k].n++;
                if(x.excluded)agg[k].ex++;
              });
              keys.sort(function(a,b){return a.localeCompare(b,"pl");});
              return ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd3)",borderRadius:12,padding:"10px 14px",marginBottom:8}},
                ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t3)",textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:6}},"Do zam\u00f3wienia \u2014 tkanina / kolor"),
                keys.map(function(k){
                  var a=agg[k],off=a.ex===a.n;
                  return ce("div",{key:k,style:{display:"flex",alignItems:"center",gap:10,fontSize:13,color:"var(--t1)",padding:"3px 0",opacity:off?0.5:1}},
                    ce("label",{title:"Wyklucz tę tkaninę z zamówienia (np. jest na magazynie)",style:{display:"flex",alignItems:"center",gap:6,cursor:"pointer",fontSize:12,fontWeight:600,color:off?"var(--violet-dark)":"var(--t2)",whiteSpace:"nowrap"}},
                      ce("input",{type:"checkbox",checked:off,ref:function(el){if(el)el.indeterminate=!off&&a.ex>0;},onChange:function(ev){setFabricGroupExcluded(r.prod,a.fn,a.kl,ev.target.checked);},style:{width:18,height:18,cursor:"pointer"}}),
                      "Wyklucz"),
                    ce("span",{style:{flex:1,textDecoration:off?"line-through":"none"}},k),
                    ce("strong",{style:{textDecoration:off?"line-through":"none"}},a.m.toFixed(2).replace(".",",")+" mb"));
                })
              );
            })():null,
            ce("div",{style:{padding:"12px 14px",background:"var(--bg2)",borderRadius:12,marginBottom:8,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",border:"1px solid var(--bd3)",opacity:r.excluded?0.5:1}},
              ce("label",{title:"Wyklucz z zamówienia (np. tkanina jest na magazynie) — pozycja nie trafi do PDF, maila ani sum",style:{display:"flex",alignItems:"center",gap:6,cursor:"pointer",fontSize:12,fontWeight:600,color:r.excluded?"var(--violet-dark)":"var(--t2)",whiteSpace:"nowrap"}},
                ce("input",{type:"checkbox",checked:!!r.excluded,onChange:function(ev){setFabricRowField(i,"excluded",ev.target.checked);},style:{width:18,height:18,cursor:"pointer"}}),
                "Wyklucz"),
              fabricFieldInput(i,"fabName","Tkanina",160),
              fabricFieldInput(i,"kolor","Kolor",110),
              fabricFieldInput(i,"metry","Ilość (mb)",90),
              fabricFieldInput(i,"roomWin","Przeznaczenie",180),
              fabricFieldInput(i,"prod","Producent",150),
              ce("select",{value:r.house||"",onChange:function(ev){setFabricRowField(i,"house",ev.target.value);},title:"Do której szwalni idzie ta pozycja",style:{width:210,padding:"7px 9px",fontSize:12,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},
                ce("option",{value:""},"Szwalnia: domyślna"),
                SEWING_HOUSES_LIST.map(function(h,hi){return ce("option",{key:hi,value:h},h.split(" \u2014 ")[0]);})
              )
            )
          );
        }),
      ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap",marginTop:16}},
        Btn("\u2190 Wstecz",function(){setScreen("sum");},false),
        ce("button",{onClick:resetFabricPreviewFromSource,style:{padding:"14px 16px",borderRadius:12,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t3)",fontSize:13,fontWeight:600,cursor:"pointer",letterSpacing:"0.03em",minHeight:52}},"\uD83D\uDD04 Wype\u0142nij od nowa")
      )
    );
  }
  else if(screen==="simplifiedPreview"&&curClient){
    function setSimplKey(key,val){setSimplSel(function(s){var ns=Object.assign({},s);ns[key]=val;return ns;});}
    function setSimplItemField(ri,wi,ii,key,v){
      setSimplEditableRows(function(prev){
        return prev.map(function(rd,rri){
          if(rri!==ri)return rd;
          return mg(rd,{windows:rd.windows.map(function(wd,wwi){
            if(wwi!==wi)return wd;
            return mg(wd,{items:wd.items.map(function(it,iii){
              if(iii!==ii)return it;
              var patch={};patch[key]=v;
              return mg(it,patch);
            })});
          })});
        });
      });
    }
    function setSimplWinLabel(ri,wi,v){
      setSimplEditableRows(function(prev){
        return prev.map(function(rd,rri){
          if(rri!==ri)return rd;
          return mg(rd,{windows:rd.windows.map(function(wd,wwi){return wwi!==wi?wd:mg(wd,{label:v});})});
        });
      });
    }
    function simplPillStyle(active,color){
      var c=color||"var(--gr)";
      return {display:"flex",alignItems:"center",gap:5,cursor:"pointer",padding:"5px 12px",borderRadius:20,border:"1.5px solid "+(active?c:"var(--bd2)"),background:active?"color-mix(in srgb, "+c+" 18%, transparent)":"transparent",fontSize:13,color:active?c:"var(--t2)",fontWeight:active?600:400};
    }
    function calcSimplDiscount(base){
      return (simplDisc.en&&(+simplDisc.val)>0)?(simplDisc.mode==="amount"?roundTo10(+simplDisc.val):roundTo10(base*(+simplDisc.val)/100)):0;
    }
    function setSimplDiscField(k,v){setSimplDisc(function(d){var n=Object.assign({},d);n[k]=v;return n;});}
    function doSimplGenerate(){
      var vu=null;
      if(simplValidUntil){var d=new Date(simplValidUntil+"T00:00:00");if(!isNaN(d))vu=d;}
      var simplMontazP=montazMode==="amount"?{mode:"amount",value:+montazInput||0}:{mode:"percent",value:(+montazInput||0)/100};
      // Rabat i koszt wizyty ustawione w Podsumowaniu musza zejsc rowniez z wyceny
      // uproszczonej — wczesniej trafialy tylko do wyceny szczegolowej.
      var simplMontazVal=montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(simplGrandTotal*((+montazInput||0)/100));
      var simplBase=simplGrandTotal+simplMontazVal;
      var simplDiscountVal=calcSimplDiscount(simplBase);
      var simplVisitFeeVal=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
      var simplRowsOut=simplEditableRows;
      if(simplDisc.hide&&simplDiscountVal>0){
        simplRowsOut=spreadDiscountOnRows(simplEditableRows,simplDiscountVal);
        simplMontazP={mode:"amount",value:simplMontazVal};
        simplDiscountVal=0;
      }
      generateSimplifiedPDFFromRows(curClient,simplRowsOut,simplMontazP,vu,"",simplDiscountVal,simplVisitFeeVal);
      setScreen("sum");
    }
    // Ta sama wycena uproszczona co w podglądzie, wysyłana mailem do klienta.
    function doSimplMail(){
      var vu=null;
      if(simplValidUntil){var d=new Date(simplValidUntil+"T00:00:00");if(!isNaN(d))vu=d;}
      var simplMontazP=montazMode==="amount"?{mode:"amount",value:+montazInput||0}:{mode:"percent",value:(+montazInput||0)/100};
      var simplMontazVal=montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(simplGrandTotal*((+montazInput||0)/100));
      var simplBase=simplGrandTotal+simplMontazVal;
      var simplDiscountVal=calcSimplDiscount(simplBase);
      var simplVisitFeeVal=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
      var simplRowsOut=simplEditableRows;
      if(simplDisc.hide&&simplDiscountVal>0){
        simplRowsOut=spreadDiscountOnRows(simplEditableRows,simplDiscountVal);
        simplMontazP={mode:"amount",value:simplMontazVal};
        simplDiscountVal=0;
      }
      mailDoc(buildSimplifiedPDFHtmlFromRows(curClient,simplRowsOut,simplMontazP,vu,"",simplDiscountVal,simplVisitFeeVal),
        "Oferta - "+(curClient.name||"klient")+".pdf",{template:"wstepna",onSent:function(){
          persistOfferFromRows(curClient,"uproszczona",simplRowsOut,simplMontazP,vu,"",simplDiscountVal,simplVisitFeeVal);
          markQuoteSent("uproszczona");
        }});
    }
    var simplGrandTotal=simplEditableRows.reduce(function(a,rd){return a+rd.windows.reduce(function(b,wd){return b+wd.items.reduce(function(c,it){return c+(+it.total||0);},0);},0);},0);
    var simplShownDiscount=calcSimplDiscount(roundTo10(simplGrandTotal)+(montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(simplGrandTotal*((+montazInput||0)/100))));
    // Pasek podsumowania kosztow — te same skladniki co w Podsumowaniu / wycenie szczegolowej.
    // Polecenie jest juz wliczone w ceny pozycji, wiec wydzielamy je z sumy (produkty = suma/(1+polecenie)).
    var simplCommPct=(+commissionInput||0)/100;
    var simplGrandRounded=roundTo10(simplGrandTotal);
    var simplProductsVal=simplCommPct>0?roundTo10(simplGrandTotal/(1+simplCommPct)):simplGrandRounded;
    var simplCommVal=simplGrandRounded-simplProductsVal;
    var simplBarMontazVal=montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(simplGrandTotal*((+montazInput||0)/100));
    var simplBarVisitFee=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
    var simplFinalTotal=Math.max(0,roundTo10(simplGrandRounded+simplBarMontazVal-simplShownDiscount-simplBarVisitFee));
    var simplBarRow=function(label,val,minus){
      return ce("div",{style:{display:"flex",justifyContent:"space-between",fontSize:13,color:"var(--t2)"}},
        ce("span",null,label),
        ce("span",{style:{fontVariantNumeric:"tabular-nums"}},(minus?"\u2212":"")+val+" z\u0142"));
    };
    // ── Oba (wszystkie) warianty w jednym PDF ──
    var simplVariantSels=simplifiedVariantSelections(simplRoomGroups,simplSel);
    var simplVariantNames=simplVariantSels.map(function(v){return v.label;});
    var simplBothLabel=simplVariantSels.length>2?"wszystkie warianty":"oba warianty";
    // Rabat z tego ekranu: domyślnie w każdym wariancie, można zawęzić do jednego.
    var simplDiscScope=simplVariantNames.indexOf(simplDisc.scope)>=0?simplDisc.scope:"all";
    function buildSimplVariants(){
      var comm=(+commissionInput||0)/100;
      return simplVariantSels.map(function(v){
        var rows=mergeEditedRows(buildSimplifiedRows(curClient,computeSimplSelection(simplRoomGroups,v.sel),comm),simplEditableRows);
        var sum=rowsTotal(rows);
        var montazVal=montazMode==="amount"?roundTo10(+montazInput||0):roundTo10(sum*((+montazInput||0)/100));
        var montazP=montazMode==="amount"?{mode:"amount",value:+montazInput||0}:{mode:"percent",value:(+montazInput||0)/100};
        var discount=(simplDiscScope==="all"||simplDiscScope===v.label)?calcSimplDiscount(sum+montazVal):0;
        if(simplDisc.hide&&discount>0){
          rows=spreadDiscountOnRows(rows,discount);
          montazP={mode:"amount",value:montazVal};
          discount=0;
        }
        var visitFee=(visitFeeEnabled&&(+visitFeeInput)>0)?roundTo10(+visitFeeInput):0;
        return {label:v.label,rows:rows,montaz:montazP,discount:discount,visitFee:visitFee};
      }).filter(function(v){return rowsTotal(v.rows)>0;});
    }
    function buildSimplVariantsDoc(){
      var variants=buildSimplVariants();
      if(variants.length<2){alert("Tylko jeden wariant ma wycenione pozycje — nie ma czego łączyć.");return null;}
      var vu=null;
      if(simplValidUntil){var d=new Date(simplValidUntil+"T00:00:00");if(!isNaN(d))vu=d;}
      return {variants:variants,validUntil:vu,html:buildSimplifiedVariantsPDFHtml(curClient,variants,vu)};
    }
    function doSimplPreviewBoth(){
      var doc=buildSimplVariantsDoc();
      if(doc)openPDFWindow(doc.html,(curClient.name||"")+" - Oferta "+getPDFOfferNumber(curClient));
    }
    function doSimplMailBoth(){
      var doc=buildSimplVariantsDoc();
      if(!doc)return;
      mailDoc(doc.html,"Oferta - "+(curClient.name||"klient")+".pdf",{template:"wstepna",onSent:function(){
        // Każdy wariant to osobny wpis w historii ofert — przy fakturze wybiera się właściwy.
        doc.variants.forEach(function(v){
          persistOfferFromRows(curClient,"uproszczona",v.rows,v.montaz,doc.validUntil,"Wariant "+v.label,v.discount,v.visitFee);
        });
        markQuoteSent("uproszczona");
      }});
    }

    function resetSimplPreviewFromSource(){
      if(!window.confirm("Wypełnić wiersze od nowa z aktualnej wyceny (wg bieżących wariantów)?\n\nNadpisze to zmiany etykiet i cen wprowadzone na tym ekranie."))return;
      var freshGroups=buildSimplifiedGroups(curClient);
      var c=(+commissionInput||0)/100;
      setSimplRoomGroups(freshGroups);
      setSimplEditableRows(buildSimplifiedRows(curClient,computeSimplSelection(freshGroups,simplSel),c));
    }

    content=ce(Fragment,null,
      ce("div",{style:{fontSize:15,fontWeight:700,color:"var(--t1)",marginBottom:14}},"\uD83D\uDCCB Wycena Uproszczona \u2014 podgląd przed wygenerowaniem"),
      ce("div",{style:{background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:"12px 16px",marginBottom:12,fontSize:12,color:"var(--t3)",lineHeight:1.5}},
        "Wybierz warianty pomieszczeń/okien poniżej, a dalej edytuj etykiety i ceny zagregowanych pozycji przed wygenerowaniem."
      ),
      simplRoomGroups.map(function(item){
        if(item.type==="roomVariant"){
          var selRoomId=simplSel["rv__"+item.grpId];
          return ce("div",{key:"rv_"+item.grpId,style:{marginBottom:10,border:"1px solid var(--bd2)",borderRadius:10,overflow:"hidden"}},
            ce("div",{style:{padding:"7px 12px",background:"var(--bg2)",fontSize:11,fontWeight:700,color:"var(--t1)",letterSpacing:"0.04em",textTransform:"uppercase"}},item.baseName),
            ce("div",{style:{padding:"10px 12px"}},
              ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:7,fontWeight:600}},"Wariant pomieszczenia:"),
              ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
                item.rooms.map(function(room){
                  var isC=selRoomId===room.id;
                  return ce("label",{key:room.id,style:simplPillStyle(isC,"var(--gr)")},
                    ce("input",{type:"radio",name:"rv__"+item.grpId,checked:isC,onChange:function(){setSimplKey("rv__"+item.grpId,room.id);},style:{display:"none"}}),
                    "Wariant "+(room.variantLabel||room.name)
                  );
                }),
                ce("label",{style:simplPillStyle(selRoomId===false,"#c8956c")},
                  ce("input",{type:"radio",name:"rv__"+item.grpId,checked:selRoomId===false,onChange:function(){setSimplKey("rv__"+item.grpId,false);},style:{display:"none"}}),
                  "Wyklucz"
                )
              )
            )
          );
        } else {
          var room=item.room;
          return ce("div",{key:room.id,style:{marginBottom:10,border:"1px solid var(--bd2)",borderRadius:10,overflow:"hidden"}},
            ce("div",{style:{padding:"7px 12px",background:"var(--bg2)",fontSize:11,fontWeight:700,color:"var(--t1)",letterSpacing:"0.04em",textTransform:"uppercase"}},room.name),
            item.order.map(function(key,ki){
              var g=item.groups[key];var selKey=room.id+"__"+key;var selVal=simplSel[selKey];
              if(g.isVariant){
                var sortedWins=g.wins.slice().sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
                return ce("div",{key:key,style:{padding:"10px 12px",borderTop:"1px solid var(--bd3)"}},
                  ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:7,fontWeight:600}},g.baseName+" \u2014 wariant:"),
                  ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap"}},
                    sortedWins.map(function(w){var isC=selVal===w.id;
                      return ce("label",{key:w.id,style:simplPillStyle(isC,"var(--gr)")},
                        ce("input",{type:"radio",name:selKey,checked:isC,onChange:function(){setSimplKey(selKey,w.id);},style:{display:"none"}}),
                        "Wariant "+w.variantLabel
                      );
                    }),
                    ce("label",{style:simplPillStyle(selVal===false,"#c8956c")},
                      ce("input",{type:"radio",name:selKey,checked:selVal===false,onChange:function(){setSimplKey(selKey,false);},style:{display:"none"}}),
                      "Wyklucz"
                    )
                  )
                );
              } else {
                var soloWin=g.wins[0];var isChecked=selVal===true;
                return ce("label",{key:key,style:{display:"flex",alignItems:"center",gap:8,padding:"10px 12px",borderTop:ki===0?"none":"1px solid var(--bd3)",cursor:"pointer",userSelect:"none"}},
                  ce("input",{type:"checkbox",checked:!!isChecked,onChange:function(ev){setSimplKey(selKey,ev.target.checked);},style:{width:15,height:15,cursor:"pointer",flexShrink:0}}),
                  ce("span",{style:{fontSize:13,color:isChecked?"var(--t1)":"var(--t3)",fontWeight:isChecked?500:400}},soloWin.name||"Okno")
                );
              }
            })
          );
        }
      }),
      ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",margin:"20px 0 10px"}},"Pozycje do wyceny"),
      simplEditableRows.length===0
        ?ce("div",{style:{color:"var(--t3)",fontSize:12,padding:"12px 0"}},"Brak zaznaczonych pozycji.")
        :simplEditableRows.map(function(rd,ri){
          return ce("div",{key:rd.roomId||ri,style:{marginBottom:14}},
            ce("div",{style:{fontSize:12,fontWeight:700,color:"var(--t1)",marginBottom:6,textTransform:"uppercase",letterSpacing:"0.04em"}},"\uD83C\uDFE0 "+rd.name),
            rd.windows.map(function(wd,wi){
              var wdTotal=wd.items.reduce(function(a,it){return a+(+it.total||0);},0);
              return ce("div",{key:wd.winId||wi,style:{padding:"10px 12px",background:"var(--bg2)",borderRadius:10,marginBottom:6,border:"1px solid var(--bd3)"}},
                wd.items.map(function(it,ii){
                  return ce("div",{key:ii,style:{display:"flex",alignItems:"center",gap:8,marginBottom:4}},
                    ce("input",{type:"text",value:it.label,onChange:function(ev){setSimplItemField(ri,wi,ii,"label",ev.target.value);},style:{flex:1,padding:"6px 8px",fontSize:12,border:"1.5px solid var(--bd2)",borderRadius:6,background:"var(--bg)",color:"var(--t1)"}}),
                    ce("input",{type:"text",inputMode:"decimal",value:it.total,onChange:function(ev){setSimplItemField(ri,wi,ii,"total",ev.target.value);},style:{width:90,padding:"6px 8px",fontSize:12,fontWeight:600,border:"1.5px solid var(--bd2)",borderRadius:6,background:"var(--bg)",color:"var(--gr)",textAlign:"right"}}),
                    ce("span",{style:{fontSize:11,color:"var(--t3)"}},"zł")
                  );
                }),
                ce("div",{style:{display:"flex",alignItems:"center",gap:8,marginTop:8,paddingTop:8,borderTop:"1px dashed var(--bd2)"}},
                  ce("input",{type:"text",value:wd.label,onChange:function(ev){setSimplWinLabel(ri,wi,ev.target.value);},style:{flex:1,padding:"6px 8px",fontSize:12,fontWeight:600,border:"1.5px solid var(--bd2)",borderRadius:6,background:"var(--bg)",color:"var(--t1)"}}),
                  ce("span",{style:{fontSize:13,fontWeight:700,color:"var(--gr)",whiteSpace:"nowrap"}},roundTo10(wdTotal)+" zł")
                )
              );
            })
          );
        }),
      ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginTop:16,padding:"12px 14px",background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12}},
        ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer"}},
          ce("input",{type:"checkbox",checked:simplDisc.en,onChange:function(ev){setSimplDiscField("en",ev.target.checked);},style:{width:16,height:16,cursor:"pointer"}}),
          ce("span",{style:{fontSize:13,fontWeight:600,color:"var(--t2)"}},"\uD83C\uDFF7\uFE0F Rabat (tylko dla tego wariantu)")
        ),
        simplDisc.en?ce("select",{value:simplDisc.mode,onChange:function(ev){setSimplDiscField("mode",ev.target.value);},style:{padding:"8px 10px",border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)"}},ce("option",{value:"amount"},"zł"),ce("option",{value:"percent"},"%")):null,
        simplDisc.en?ce("input",{type:"text",inputMode:"decimal",value:simplDisc.val,onChange:function(ev){setSimplDiscField("val",ev.target.value);},placeholder:simplDisc.mode==="amount"?"np. 300":"np. 10",style:{width:90,padding:"8px 12px",fontSize:14,border:"1.5px solid var(--bd2)",borderRadius:8,background:"var(--bg)",color:"var(--t1)",textAlign:"right"}}):null,
        simplDisc.en?ce("label",{style:{display:"flex",alignItems:"center",gap:8,cursor:"pointer",width:"100%"},title:"Rabat zostanie odjęty od cen pozycji w PDF, bez osobnej linii „Przyznany rabat”"},
          ce("input",{type:"checkbox",checked:!!simplDisc.hide,onChange:function(ev){setSimplDiscField("hide",ev.target.checked);},style:{width:16,height:16,cursor:"pointer"}}),
          ce("span",{style:{fontSize:13,color:"var(--t2)"}},"Rabat ukryty (naliczony w cenach, bez osobnej linii na wycenie)")
        ):null
      ),
      ce("div",{style:{background:"var(--bg)",boxShadow:"var(--nm-out)",borderRadius:16,padding:"20px 22px",display:"flex",flexDirection:"column",gap:6,marginBottom:16,marginTop:16}},
        simplBarRow("\u0141\u0105cznie",simplProductsVal),
        simplBarRow("Polecenie"+(simplCommPct>0?" ("+commissionInput+"%)":""),simplCommVal),
        simplBarRow("Monta\u017c"+(montazInput?" ("+(montazMode==="amount"?"kwota":montazInput+"%")+")":""),simplBarMontazVal),
        simplShownDiscount>0?simplBarRow("Rabat",simplShownDiscount,true):null,
        simplBarVisitFee>0?simplBarRow("Koszt wizyty (odliczony)",simplBarVisitFee,true):null,
        ce("div",{style:{display:"flex",justifyContent:"space-between",alignItems:"center",borderTop:"1px solid var(--bd2)",paddingTop:10,marginTop:4}},
          ce("span",{style:{fontSize:14,color:"var(--t2)",letterSpacing:"0.04em"}},"Razem"),
          ce("span",{style:{fontSize:22,fontWeight:800,color:"var(--t1)"}},simplFinalTotal+" z\u0142")
        )
      ),
      ce("div",{style:{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",marginBottom:16}},
        ce("label",{style:{fontSize:13,color:"var(--t2)"}},"Oferta ważna do:"),
        ce("input",{type:"date",value:simplValidUntil,onChange:function(ev){setSimplValidUntil(ev.target.value);},title:"Puste = 30 dni od dziś",style:{padding:"8px 12px",borderRadius:8,border:"1px solid var(--bd2)",fontSize:13,color:"var(--t1)",background:"var(--bg)",fontFamily:"inherit"}})
      ),
      ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap"}},
        ce(UiBtn,{variant:"secondary",onClick:function(){setScreen("sum");},style:{minHeight:52}},"\u2190 Wstecz"),
        ce(UiBtn,{variant:"ghost",onClick:resetSimplPreviewFromSource,icon:"\uD83D\uDD04",style:{minHeight:52}},"Wype\u0142nij od nowa"),
        ce(UiBtn,{variant:"primary",onClick:doSimplGenerate,icon:"\uD83D\uDC41\uFE0F",style:{minHeight:52}},"Podgl\u0105d PDF"),
        ce(UiBtn,{variant:"secondary",onClick:doSimplMail,icon:"\u2709\uFE0F",style:{minHeight:52}},"Wy\u015blij mailem")
      ),
      simplVariantSels.length?ce("div",{style:Object.assign({},S.card,{marginTop:16})},
        ce("div",{style:S.label},"Warianty "+simplVariantNames.join(" + ")+" w jednym PDF"),
        ce("div",{style:{fontSize:12,color:"var(--t2)",lineHeight:1.5,marginBottom:10}},"Ka\u017cdy wariant ma w\u0142asn\u0105 sum\u0119 z monta\u017cem. Pozycje widoczne wy\u017cej id\u0105 z Twoimi poprawkami, pozosta\u0142e wprost z wyceny. Wykluczone nie trafiaj\u0105 do PDF."),
        simplDisc.en&&(+simplDisc.val)>0?ce("div",{style:{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:10}},
          ce("span",{style:{fontSize:13,color:"var(--t2)"}},"Rabat w:"),
          ce("select",{value:simplDiscScope,onChange:function(ev){setSimplDiscField("scope",ev.target.value);},style:Object.assign({},S.input,S.inputSm,{width:"auto"})},
            ce("option",{value:"all"},"ka\u017cdym wariancie"),
            simplVariantNames.map(function(l){return ce("option",{key:l,value:l},"tylko Wariant "+l);})
          )
        ):null,
        ce("div",{style:{display:"flex",gap:10,flexWrap:"wrap"}},
          ce(UiBtn,{variant:"outline",onClick:doSimplPreviewBoth,icon:"\uD83D\uDC41\uFE0F",style:{minHeight:52}},"Podgl\u0105d \u2014 "+simplBothLabel),
          ce(UiBtn,{variant:"primary",onClick:doSimplMailBoth,icon:"\u2709\uFE0F",style:{minHeight:52}},"Wy\u015blij "+simplBothLabel)
        )
      ):null
    );
  }
  else if(screen==="sewingPreview"&&curClient){
    content=ce(ModalSewing,{client:curClient,onClose:function(){setScreen("sum");},onMailDoc:mailDoc,updateClient:updateClient,
      // Po faktycznej wysyłce zlecenia mailem zapisujemy na dealu, do której szwalni i kiedy poszło.
      onSewingSent:function(house,term){
        if(!curDeal||!house)return;
        var now=new Date();
        var today=now.getFullYear()+"-"+String(now.getMonth()+1).padStart(2,"0")+"-"+String(now.getDate()).padStart(2,"0");
        var key=normSupName(house);
        var known=["TRINITAS — ul. Składowa 9, 86-300 Grudziądz","LaurAles — ul. Kolegialna 35 lok.1, 09-402 Płock",
          "Marcin Dekor — ul. Terespolska 75, 05-074 Halinów","Szwalnia Niteczkami — Barbara Jasińska, Troszyn Polski 38B",
          "Ala Pawlak — ul. Podleśna 13, 05-205 Sitki"]
          .find(function(o){var k=normSupName(o);return k===key||(key&&(k.indexOf(key)>=0||key.indexOf(k)>=0))||(key.split(" ")[0]===k.split(" ")[0]);});
        var houseName=known||String(house).trim();
        var latest=(deals||[]).find(function(d){return d.id===curDeal.id;})||curDeal;
        var prevOrders=Array.isArray(latest.sewing_orders)?latest.sewing_orders:[];
        // Deal sprzed historii: dotychczasowe pojedyncze zlecenie wchodzi na początek listy.
        if(!prevOrders.length&&latest.sewing_house)prevOrders=[{house:latest.sewing_house,sent_date:latest.sewing_sent_date?String(latest.sewing_sent_date).slice(0,10):null,term:latest.sewing_term||null}];
        var patch={sewing_house:houseName,sewing_sent_date:today,sewing_term:term||null,
          sewing_orders:prevOrders.concat([{house:houseName,sent_date:today,term:term||null}]),updated_at:now.toISOString()};
        // Wysłane zlecenie = krok "Szycie zlecone" w Etapach zamówienia odhaczony automatycznie.
        // Gdy to ostatni brakujący krok, a deal jest w Zamówieniu — przejście do Realizacji
        // (tak samo jak przy ręcznym odhaczeniu w CRM: moveStage w ScreenCRM).
        patch.order_sewing=true;
        var movedToRealizacja=false;
        if(latest.stage==="zamowienie"&&ORDER_STEPS.every(function(st){return st.field==="order_sewing"||!!latest[st.field];})){
          patch.stage="realizacja";patch.realizacja_since=now.toISOString();movedToRealizacja=true;
        }
        sbApi.updateDeal(curDeal.id,patch).then(function(){
          setDeals(function(prev){return (prev||[]).map(function(d){return d.id===curDeal.id?Object.assign({},d,patch):d;});});
          if(movedToRealizacja&&curDeal.client_id){
            sbApi.updateClientStatus(curDeal.client_id,"nowe");
            setClients(function(cs){return cs.map(function(c){return String(c.id)===String(curDeal.client_id)?Object.assign({},c,{status:"nowe"}):c;});});
          }
        }).catch(function(e){console.warn("[deal] szwalnia nie zapisana",e&&e.message);});
      }});
  }

  if(billingBlocked){
    return ce(ScreenBillingGate,{
      status:billing.status,
      trialEndsAt:billing.trialEndsAt,
      brandName:brandName,
      brandLogo:brandLogo,
      onLogout:function(){signOut().finally(function(){onLogout();});}
    });
  }

  return ce("div",{className:"pd-app-pad",style:{padding:"1.2rem",maxWidth:"100%",margin:"0 auto",background:"transparent",position:"relative",transition:"background 0.3s"}},
    offlineMode?ce("div",{style:{position:"fixed",bottom:20,right:20,fontSize:10,fontWeight:700,letterSpacing:"0.10em",color:"rgba(245,158,11,0.28)",pointerEvents:"none",zIndex:1,textTransform:"uppercase"}},"Tryb offline"):null,
    // Save status
    saveStatus?ce("div",{style:{position:"fixed",top:0,left:"50%",transform:"translateX(-50%)",background:saveStatus==="ok"?"var(--gr)":saveStatus==="error"?"var(--red)":"var(--t2)",color:"var(--bg)",fontSize:12,padding:"6px 20px",borderRadius:"0 0 12px 12px",zIndex:9999,letterSpacing:"0.04em",boxShadow:"0 4px 16px rgba(0,0,0,0.15)"}},saveStatus==="saving"?"Zapisuj\u0119...":saveStatus==="ok"?"\u2713 Zapisano":"\u26a0 B\u0142\u0105d zapisu"):null,
    // Powloka: pasek (logo + nawigacja + kontrolki) obok tresci.
    // Od 1050px pasek stoi pionowo po lewej, ponizej wraca na gore — patrz .pd-shell w index.css.
    ce("div",{className:"pd-shell"},
    ce("div",{className:"pd-rail"+(railCollapsed?" pd-rail--collapsed":""),style:{"--pd-navcols":isSuperAdmin?9:8}},
      ce("div",{className:"pd-brand"},
        ce("div",{className:"pd-brandbox"},
          brandLogo?ce("img",{src:brandLogo,alt:brandName,title:brandName,className:brandLogo===LOGO_SRC?"pd-logo-def":undefined}):null
        ),
        ce("div",{className:"pd-brandname"},brandName)
      ),
      ce("button",{className:"pd-railtoggle",onClick:toggleRail,
        title:railCollapsed?"Rozwiń menu":"Zwiń menu do ikon",
        "aria-label":railCollapsed?"Rozwiń menu":"Zwiń menu do ikon"},
        railCollapsed?"\u00bb":"\u00ab"
      ),
      ce("div",{className:"pd-rail-foot"},
        // Motyw: jasny / ciemny / bezowy
        ce("div",{style:{display:"flex",alignItems:"center",gap:2,background:"var(--bd3)",borderRadius:10,padding:2,flexShrink:0}},
          [{id:"light",icon:"\u2600\uFE0F",title:"Jasny"},{id:"dark",icon:"\uD83C\uDF19",title:"Ciemny (w trakcie dopracowywania — nie wszystkie ekrany gotowe)"},{id:"beige",icon:"\u2615",title:"Kawowy (w trakcie dopracowywania — nie wszystkie ekrany gotowe)"}].map(function(th){
            var thActive=theme===th.id;
            return ce("button",{key:th.id,onClick:function(){setTheme(th.id);},title:th.title,
              style:{border:"none",cursor:"pointer",padding:"4px 7px",borderRadius:8,fontSize:13,lineHeight:1,
                background:thActive?"var(--panel-active-bg)":"transparent",
                boxShadow:thActive?"0 1px 4px var(--violet-l)":"none",
                opacity:thActive?1:0.55,transition:"all .15s"}
            },th.icon);
          })
        ),
        // Offline toggle
        ce("div",{onClick:function(){setOfflineMode(function(prev){return !prev;});},style:{
          display:"flex",alignItems:"center",gap:7,cursor:"pointer",
          border:"1.5px solid "+(offlineMode?"var(--amber)":"var(--gr)"),
          background:offlineMode?"var(--amber-l)":"var(--grl)",
          padding:"5px 10px",borderRadius:10,transition:"all .2s",userSelect:"none"
        }},
          ce("div",{style:{width:30,height:15,borderRadius:10,background:offlineMode?"var(--amber)":"var(--gr)",position:"relative",transition:"all .2s"}},
            ce("div",{style:{width:11,height:11,borderRadius:"50%",background:"#fff",position:"absolute",top:2,left:offlineMode?17:2,transition:"left .2s",boxShadow:"0 1px 3px rgba(0,0,0,0.18)"}})
          ),
          ce("span",{style:{fontSize:10,fontWeight:700,letterSpacing:"0.08em",color:offlineMode?"var(--amber)":"var(--gr)"}},offlineMode?"OFFLINE":"ONLINE")
        ),
        // AI
        appMode==="wyceniarka"?ce("button",{
          onClick:function(){setShowAIModal(true);},
          disabled:offlineMode,
          style:{border:"1.5px solid var(--violet-border)",background:offlineMode?"var(--bd3)":"var(--bd3)",cursor:offlineMode?"not-allowed":"pointer",padding:"6px 11px",borderRadius:10,color:offlineMode?"var(--t3)":"var(--violet)",fontSize:12,fontWeight:700,display:"flex",alignItems:"center",gap:5,flexShrink:0,opacity:offlineMode?0.4:1}
        },"\uD83E\uDD16",ce("span",null,"AI")):null,
        // Logout
        ce("button",{
          onClick:function(){signOut().finally(function(){onLogout();});},
          title:"Wyloguj",
          style:{border:"1.5px solid var(--bd2)",background:"var(--bg2)",cursor:"pointer",padding:"6px 10px",borderRadius:10,color:"var(--t3)",fontSize:12,fontWeight:500,display:"flex",alignItems:"center",gap:4,flexShrink:0}
        },"\u23FB",ce("span",null,"Wyloguj"))
      ),
      // Main nav tabs
      ce("div",{className:"pd-nav"},
      [
        {id:"crm",       label:"CRM",   icon:"\uD83D\uDCC8"},
        {id:"wyceniarka",label:"Wyceny",icon:"\uD83D\uDCD0"},
        {id:"kontrahenci",label:"Kontakty",icon:"\uD83D\uDC65"},
        {id:"kalendarz", label:"Kalendarz",icon:"\uD83D\uDCC5"},
        {id:"mail",      label:"Mail",  icon:"\uD83D\uDCE8"},
        {id:"zadania",   label:"Zadania",icon:"\u2705"},
        {id:"faktury",   label:"Faktury", icon:"\uD83D\uDCB0"},
        {id:"magazyn",   label:"Magazyn", icon:"\uD83D\uDCE6"},
        {id:"cenniki",   label:"Cenniki", icon:"\uD83C\uDFF7\uFE0F"}
      ].concat(isSuperAdmin?[{id:"admin",label:"Admin",icon:"\u2699"}]:[]).map(function(tab){
        var active=appMode===tab.id;
        return ce("button",{key:tab.id,
          onClick:function(){if(!tab.soon){setOpenMail(null);setAppMode(tab.id);}},
          title:tab.label,
          className:"nav-tab pd-navbtn"+(active?" active":""),
          style:{
            color:active?"var(--violet-dark)":tab.soon?"var(--t3)":"var(--t1)",
            fontWeight:active?700:500,cursor:tab.soon?"default":"pointer",
            boxShadow:active?"inset 2px 2px 5px rgba(158,168,186,0.45), inset -2px -2px 5px rgba(255,255,255,0.9)":"none"
          }
        },
          ce("span",{style:{fontSize:16,lineHeight:1,filter:"none",opacity:active?1:tab.soon?0.5:0.85,flexShrink:0}},tab.icon),
          ce("span",{className:"pd-navlabel"},tab.label),
          tab.soon?ce("span",{style:{fontSize:8,color:"var(--t3)",letterSpacing:"0.05em",opacity:0.6}},"wkr\u00f3tce"):null
        );
      })
      )
    ),
    // Tresc glowna
    ce("div",{className:"pd-main"},
    appMode==="wyceniarka"&&screen!=="home"
      ?ce("div",{style:{display:"flex",gap:8,marginBottom:12}},
          ce("button",{onClick:popModeReturn,style:{border:"none",background:"var(--bd3)",cursor:"pointer",padding:"7px 13px",color:"var(--violet)",fontSize:13,letterSpacing:"0.04em",display:"flex",alignItems:"center",gap:5,borderRadius:10,fontWeight:600,transition:"background 0.15s"}},"\u2190","Wstecz"),
          curDeal?ce("button",{onClick:goToDealCard,title:"Przejd\u017a do karty deala w CRM",style:{border:"none",background:"var(--bd3)",cursor:"pointer",padding:"7px 13px",color:"var(--violet)",fontSize:13,letterSpacing:"0.04em",display:"flex",alignItems:"center",gap:5,borderRadius:10,fontWeight:600,transition:"background 0.15s"}},"Karta deala","\u2192"):null
        )
      :null,
    ce(React.Suspense,{fallback:LazyScreenFallback},
    appMode==="crm"
      ? ce(ScreenCRM,{clients:clients,setScreen:setScreen,setAppMode:setAppMode,setCurClientId:setCurClientId,
          gcalToken:gcalToken,setGcalToken:setGcalToken,gsiReady:gsiReady,
          onDealsSync:setDeals,
          pushModeReturn:pushModeReturn,
          openDealId:openDealId,
          onOpenMail:function(m,dealId){
            setOpenMail({id:m.id,out:!!m.out,convId:m.convId||null,dealId:dealId});
            setAppMode("mail");
          },
          onOpenDealConsumed:function(){setOpenDealId(null);},
          onIssueInvoice:function(prefill){setPendingInvoice(prefill);setAppMode("faktury");},
          onClientStatusChange:function(clientId,status){
            setClients(function(cs){return cs.map(function(c){return String(c.id)===String(clientId)?Object.assign({},c,{status:status}):c;});});
          }
        })
      : appMode==="mail"
        ? ce(Fragment,null,
            openMail&&openMail.dealId
              ?ce("div",{style:{display:"flex",gap:8,marginBottom:12}},
                  ce("button",{onClick:function(){var did=openMail.dealId;setOpenMail(null);setAppMode("crm");setOpenDealId(did);},title:"Wr\u00f3\u0107 do karty deala w CRM",style:{border:"none",background:"var(--bd3)",cursor:"pointer",padding:"7px 13px",color:"var(--violet)",fontSize:13,letterSpacing:"0.04em",display:"flex",alignItems:"center",gap:5,borderRadius:10,fontWeight:600}},"\u2190","Karta deala")
                )
              :null,
            ce("div",{className:"pd-mail-h",style:{overflow:"hidden","--pd-mail-extra":(openMail&&openMail.dealId)?"48px":"0px"}},
              ce(ScreenMail,{clients:clients,setScreen:setScreen,setCurClientId:setCurClientId,openMail:openMail,onOpenMailConsumed:function(){setOpenMail(function(o){return o?Object.assign({},o,{handled:true}):o;});}})
            )
          )
      : appMode==="kalendarz"
        ? ce(CRMKalendarz,{deals:deals,clients:clients,onDealClick:function(){},onDealsSync:setDeals,gcalToken:gcalToken,setGcalToken:setGcalToken,gsiReady:gsiReady})
      : appMode==="zadania"
        ? ce(ScreenTasks,{})
      : appMode==="faktury"
        ? ce(ScreenInvoices,{prefill:pendingInvoice,onPrefillUsed:function(){setPendingInvoice(null);}})
      : appMode==="magazyn"
        ? ce(ScreenWarehouse,{})
      : appMode==="cenniki"
        ? ce(ScreenPricing,{})
      : appMode==="kontrahenci"
        ? ce(ScreenContacts,{})
      : appMode==="admin"
        ? ce(ScreenAdmin,null)
        : ce(Fragment,null,
            screen!=="home"?ce(BC,{}):null,
            content
          )
    )
    )
    ),
    showClientModal?ce(ModalClient,{onOk:addClient,onClose:function(){setShowClientModal(false);}}):null,
    showNewQuoteModal?ce(ModalNewQuoteFromClient,{clients:clients,onOk:addClient,onClose:function(){setShowNewQuoteModal(false);}}):null,
    copyProd&&curClient?ce(ModalCopyProduct,{rooms:curClient.rooms||[],curRoomId:curRoomId,curWinId:curWin?curWin.id:null,onPick:copyProdTo,onClose:function(){setCopyProd(null);}}):null,
    showRoomModal?ce(ModalRoom,{onOk:addRoom,onClose:function(){setShowRoomModal(false);}}):null,
    showWinModal?ce(ModalWindow,{onOk:newWin,onClose:function(){setShowWinModal(false);}}):null,
    showVariantAdvisor&&curClient?ce(ModalVariantAdvisor,{client:curClient,onApply:applyVariantAdvisor,onClose:function(){setShowVariantAdvisor(false);}}):null,
    showFabricModal?ce(ModalFabricOrder,{client:curClient,onClose:function(){setShowFabricModal(false);}}):null,
    showEmailModal?ce(ModalClientEmail,{client:curClient,pdfHtml:emailPdf&&emailPdf.html,pdfName:emailPdf&&emailPdf.name,subject:emailPdf&&emailPdf.subject,body:emailPdf&&emailPdf.body,to:emailPdf&&emailPdf.to,title:emailPdf&&emailPdf.title,template:emailPdf&&emailPdf.template,noTemplates:emailPdf&&emailPdf.noTemplates,tplFiles:emailPdf&&emailPdf.tplFiles,attachFiles:emailPdf&&emailPdf.attachFiles,onSent:emailPdf&&emailPdf.onSent,onInquirySave:saveInquiryMail,onClose:function(){setShowEmailModal(false);setEmailPdf(null);}}):null,
    showAIModal?ce(ModalAIValuation,{brandName:brandName,onClose:function(){setShowAIModal(false);},addClient:addClient,setClients:setClients,setCurClientId:setCurClientId,setScreen:setScreen}):null,
    showOfflineModal?ce(ModalOfflineQuotes,{show:showOfflineModal,onClose:function(){setShowOfflineModal(false);},setClients:setClients}):null,
    showHistoryModal&&curClient?ce(ModalClientHistory,{
      clientId:curClient.id,
      clientName:curClient.name||"",
      currentCount:countProducts(curClient.rooms),
      onRestore:function(full){
        // Przywrocenie idzie przez updateClient, wiec: (a) obowiazuje guard
        // updated_at, (b) obecny stan trafia do client_snapshots jako nowa
        // wersja — cofniecie przywrocenia jest mozliwe.
        var snap=full.snapshot||{};
        updateClient(curClient.id,function(cl){
          return mg(cl,{
            rooms:snap.rooms||cl.rooms,
            name:snap.name||cl.name,
            commission:snap.commission!=null?snap.commission:cl.commission,
            install_fee:snap.install_fee!=null?snap.install_fee:cl.install_fee,
            install_fee_mode:snap.install_fee_mode||cl.install_fee_mode||"percent"
          });
        });
        // Okno trzymane w pamieci pochodzi ze starego stanu — czyscimy, zeby
        // autosave nie nadpisal wlasnie przywroconej wersji.
        setCurWin(null);
        curWinCtxRef.current={c:null,r:null};
        winDirtyRef.current=false;
      },
      onClose:function(){setShowHistoryModal(false);}
    }):null,
    confirmDelete?ce(ModalConfirmDelete,{
      itemType:confirmDelete.type,
      label:confirmDelete.label,
      onConfirm:function(){confirmDelete.onConfirm();setConfirmDelete(null);},
      onClose:function(){setConfirmDelete(null);}
    }):null
  );
}

// ── Ekran blokady dostepu (trial wygasl / subskrypcja anulowana) ───────────
// Zastepuje caly render App gdy billingBlocked===true. Demo i super-admin
// omijaja ten ekran (patrz warunek billingBlocked w App).
function ScreenBillingGate(p){
  var status=p.status,trialEndsAt=p.trialEndsAt,brandName=p.brandName,brandLogo=p.brandLogo,onLogout=p.onLogout;
  var sBusy=useState(null),busyPlan=sBusy[0],setBusyPlan=sBusy[1];
  var sErr=useState(""),err=sErr[0],setErr=sErr[1];
  var isCanceled=status==="canceled";
  var title=isCanceled?"Subskrypcja zosta\u0142a anulowana":"Tw\u00f3j okres pr\u00f3bny si\u0119 sko\u0144czy\u0142";
  var sub=isCanceled
    ?"Aby dalej korzysta\u0107 z aplikacji, wybierz plan poni\u017cej."
    :"Okres pr\u00f3bny zako\u0144czy\u0142 si\u0119"+(trialEndsAt?" "+new Date(trialEndsAt).toLocaleDateString("pl-PL"):"")+". Wybierz plan, aby zachowa\u0107 dost\u0119p do wszystkich danych.";
  var plans=[
    {id:"start",label:"Start",price:"149 z\u0142/mc"},
    {id:"studio",label:"Studio",price:"279 z\u0142/mc"},
    {id:"pro",label:"Pro",price:"449 z\u0142/mc"}
  ];
  function pick(planId){
    if(busyPlan)return;
    setErr("");setBusyPlan(planId);
    stripeApi.createCheckoutSession(planId).then(function(url){
      window.location.href=url;
    }).catch(function(e){
      setErr(e.message||"B\u0142\u0105d tworzenia sesji p\u0142atno\u015bci.");
      setBusyPlan(null);
    });
  }
  return ce("div",{style:{minHeight:"100vh",display:"flex",alignItems:"center",justifyContent:"center",padding:"24px"}},
    ce("div",{style:{maxWidth:520,width:"100%",background:"var(--glass-bg)",backdropFilter:"blur(20px)",WebkitBackdropFilter:"blur(20px)",borderRadius:20,border:"1.5px solid var(--glass-border)",boxShadow:"var(--glass-shadow)",padding:"32px 28px",textAlign:"center"}},
      ce("img",{src:brandLogo,alt:"logo",className:brandLogo===LOGO_SRC?"pd-logo-def":undefined,style:{height:26,opacity:0.9,marginBottom:14}}),
      ce("h2",{style:{fontSize:20,fontWeight:700,color:"var(--t1)",margin:"0 0 8px"}},title),
      ce("p",{style:{fontSize:13.5,color:"var(--t3)",lineHeight:1.6,margin:"0 0 22px"}},sub),
      err?ce("div",{style:{fontSize:12,color:"var(--red)",marginBottom:14}},err):null,
      ce("div",{style:{display:"flex",flexDirection:"column",gap:8,marginBottom:18}},
        plans.map(function(pl){
          var busy=busyPlan===pl.id;
          return ce("button",{key:pl.id,disabled:!!busyPlan,onClick:function(){pick(pl.id);},
            style:{padding:"13px 16px",borderRadius:12,border:"1.5px solid var(--bd2)",background:busy?"var(--bg2)":"var(--bg)",cursor:busyPlan?"not-allowed":"pointer",display:"flex",justifyContent:"space-between",alignItems:"center",fontSize:14,fontWeight:600,color:"var(--t1)",opacity:busyPlan&&!busy?0.5:1,transition:"all .15s"}
          },ce("span",null,pl.label),ce("span",{style:{color:"var(--violet)"}},busy?"\u2026":pl.price));
        })
      ),
      ce("button",{onClick:onLogout,style:{border:"none",background:"none",cursor:"pointer",color:"var(--t3)",fontSize:12,textDecoration:"underline"}},"Wyloguj si\u0119")
    )
  );
}

// ── KOSZ KLIENTOW ─────────────────────────────────────────
// Klient usuniety trafia tutaj (deleted_at), zamiast znikac z bazy. Do 2026-09-09
// deleteClient robil twardy DELETE — razem z klientem szedl kaskada deal z CRM,
// nie do odzyskania nawet z historii wersji.
function ModalTrash(p){
  var items=p.items||[];
  function dni(t){
    if(!t)return "";
    var d=Math.floor((Date.now()-new Date(t).getTime())/86400000);
    return d<=0?"dzisiaj":(d===1?"wczoraj":d+" dni temu");
  }
  return ce("div",{
    onClick:p.onClose,
    style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.40)",zIndex:999,display:"flex",alignItems:"center",justifyContent:"center",padding:16}
  },
    ce("div",{
      onClick:function(e){e.stopPropagation();},
      // var(--bg) — ten sam token co pozostale modale. Bylo tu var(--bg1),
      // ktore w projekcie nie istnieje: niezdefiniowana zmienna = brak tla.
      style:{background:"var(--bg)",border:"1px solid var(--bd2)",borderRadius:16,padding:24,width:"100%",maxWidth:560,maxHeight:"80vh",overflowY:"auto",boxSizing:"border-box",boxShadow:"0 12px 40px rgba(0,0,0,0.30)"}
    },
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:6}},
        ce("div",{style:{fontSize:16,fontWeight:800,color:"var(--t1)"}},"\uD83D\uDDD1  Kosz"),
        ce("button",{onClick:p.onClose,style:{border:"none",background:"none",cursor:"pointer",fontSize:20,color:"var(--t3)",lineHeight:1}},"\u00d7")
      ),
      ce("div",{style:{fontSize:12,color:"var(--t3)",marginBottom:16}},
        "Usuni\u0119ci klienci wraz z wycenami. Przywr\u00f3cenie odtwarza r\u00f3wnie\u017c powi\u0105zania z CRM i fakturami."),
      items.length===0
        ? ce("div",{style:{fontSize:13,color:"var(--t3)",padding:"24px 0",textAlign:"center"}},"Kosz jest pusty.")
        : ce("div",{style:{display:"flex",flexDirection:"column",gap:8}},
            items.map(function(cl){
              return ce("div",{key:cl.id,style:{display:"flex",alignItems:"center",gap:10,border:"1.5px solid var(--bd3)",borderRadius:12,padding:"10px 12px"}},
                ce("div",{style:{flex:1,minWidth:0}},
                  ce("div",{style:{fontSize:13,fontWeight:700,color:"var(--t1)",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}},cl.name||"(bez nazwy)"),
                  ce("div",{style:{fontSize:11,color:"var(--t3)"}},"usuni\u0119ty "+dni(cl.deleted_at))
                ),
                ce("button",{
                  onClick:function(){p.onRestore(cl.id);},
                  className:"btn-primary",
                  style:{padding:"7px 14px",borderRadius:10,fontSize:12,fontWeight:700,cursor:"pointer",border:"none"}
                },"Przywr\u00f3\u0107"),
                ce("button",{
                  onClick:function(){
                    if(window.confirm("Usun\u0105\u0107 TRWALE klienta \""+(cl.name||"")+"\"?\n\nTej operacji nie da si\u0119 cofn\u0105\u0107 \u2014 znikn\u0105 te\u017c powi\u0105zane deale i historia wersji."))p.onPurge(cl.id);
                  },
                  title:"Usu\u0144 trwale",
                  style:{border:"1.5px solid var(--bd2)",background:"transparent",cursor:"pointer",fontSize:12,color:"var(--t3)",padding:"7px 10px",borderRadius:10}
                },"Trwale")
              );
            })
          )
    )
  );
}

function ModalOfflineQuotes(p){
  var useState=React.useState;
  var sMOQ=useState([]),offlineQuotes=sMOQ[0],setOfflineQuotes=sMOQ[1];
  var sSyncing=useState(null),syncing=sSyncing[0],setSyncing=sSyncing[1];
  
  React.useEffect(function(){
    if(!p.show)return;
    var stored=[];
    try{
      var raw=localStorage.getItem("pd_offline_quotes");
      if(raw)stored=JSON.parse(raw);
    }catch(e){}
    // Klient zalozony offline i jeszcze nieedytowany nie ma wpisu w
    // pd_offline_quotes — bez tego nigdy by sie nie zsynchronizowal.
    pendingNew().forEach(function(np){
      var has=stored.some(function(q){return q.id===np.id;});
      if(!has)stored.push({id:np.id,data:{},timestamp:np.timestamp});
    });
    setOfflineQuotes(stored);
  },[p.show]);
  
  // Klienci ZALOZENI offline czekaja osobno — na serwerze jeszcze nie istnieja,
  // wiec updateClient nie ma czego zaktualizowac. Trzeba je najpierw utworzyc.
  function pendingNew(){
    try{var r=localStorage.getItem("pd_offline_new_clients");return r?JSON.parse(r):[];}catch(e){return [];}
  }
  function removePendingNew(id){
    var l=pendingNew().filter(function(x){return x.id!==id;});
    try{localStorage.setItem("pd_offline_new_clients",JSON.stringify(l));}catch(e){}
  }
  // Jedna sciezka dla obu przypadkow: nowy klient -> INSERT, istniejacy -> PATCH.
  function pushQuote(q){
    var np=pendingNew().filter(function(x){return x.id===q.id;})[0];
    if(np){
      var payload=mg(np.payload,q.data||{});
      delete payload.id;
      return sbApi.addClientFull(payload).then(function(rows){
        removePendingNew(q.id);
        return rows;
      });
    }
    return sbApi.updateClient(q.id,q.data);
  }

  function deleteQuote(id){
    var filtered=offlineQuotes.filter(function(q){return q.id!==id;});
    setOfflineQuotes(filtered);
    try{
      localStorage.setItem("pd_offline_quotes",JSON.stringify(filtered));
    }catch(e){}
  }
  
  function syncQuote(quote){
    setSyncing(quote.id);
    pushQuote(quote).then(function(){
      deleteQuote(quote.id);
      setSyncing(null);
      sbApi.getClients().then(function(data){
        p.setClients(data||[]);
      }).catch(function(e){});
    }).catch(function(e){
      alert("B\u0142\u0105d synchronizacji: "+e.message);
      setSyncing(null);
    });
  }
  
  function syncAll(){
    if(offlineQuotes.length===0)return;
    setSyncing("all");
    var promises=offlineQuotes.map(function(q){
      return pushQuote(q);
    });
    Promise.all(promises).then(function(){
      try{
        localStorage.removeItem("pd_offline_quotes");
      }catch(e){}
      setOfflineQuotes([]);
      setSyncing(null);
      sbApi.getClients().then(function(data){
        p.setClients(data||[]);
      }).catch(function(e){});
      p.onClose();
    }).catch(function(e){
      alert("B\u0142\u0105d synchronizacji: "+e.message);
      setSyncing(null);
    });
  }
  
  if(!p.show)return null;
  
  return ce("div",{
    style:{position:"fixed",top:0,left:0,right:0,bottom:0,background:"rgba(0,0,0,0.6)",zIndex:9998,display:"flex",alignItems:"center",justifyContent:"center",padding:20},
    onClick:function(e){if(e.target===e.currentTarget)p.onClose();}
  },
    ce("div",{style:{background:"var(--bg)",borderRadius:16,padding:24,maxWidth:600,width:"100%",maxHeight:"80vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 32px rgba(0,0,0,0.3)"}},
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:20,paddingBottom:16,borderBottom:"1px solid var(--bd2)"}},
        ce("div",{style:{display:"flex",alignItems:"center",gap:10}},
          ce("span",{style:{fontSize:20}},"\uD83D\uDCBE"),
          ce("h2",{style:{margin:0,fontSize:18,fontWeight:700,color:"var(--t1)"}},"Wyceny offline")
        ),
        ce("button",{onClick:p.onClose,style:{border:"none",background:"none",cursor:"pointer",fontSize:22,color:"var(--t3)",padding:"4px"}},"\u00D7")
      ),
      ce("div",{style:{flex:1,overflowY:"auto",marginBottom:16}},
        offlineQuotes.length===0
          ?ce("div",{style:{textAlign:"center",padding:"3rem 0",color:"var(--t3)",fontSize:13}},
              ce("div",{style:{fontSize:32,marginBottom:12,opacity:0.3}},"\uD83D\uDCED"),
              "Brak zapisanych wycen offline"
            )
          :offlineQuotes.map(function(q){
              var cl=q.data;
              var date=new Date(q.timestamp);
              var dateStr=date.toLocaleDateString("pl-PL")+" "+date.toLocaleTimeString("pl-PL",{hour:"2-digit",minute:"2-digit"});
              return ce("div",{key:q.id,style:{
                background:"var(--bg2)",border:"1px solid var(--bd2)",borderRadius:12,padding:14,marginBottom:10,
                display:"flex",alignItems:"center",justifyContent:"space-between",gap:10
              }},
                ce("div",{style:{flex:1}},
                  ce("div",{style:{fontSize:14,fontWeight:600,color:"var(--t1)",marginBottom:4}},cl.name||"Bez nazwy"),
                  ce("div",{style:{fontSize:11,color:"var(--t3)"}},"Zapisano: "+dateStr)
                ),
                ce("div",{style:{display:"flex",gap:6}},
                  ce("button",{
                    onClick:function(){syncQuote(q);},
                    disabled:syncing===q.id||syncing==="all",
                    style:{
                      padding:"6px 12px",borderRadius:8,border:"none",
                      background:syncing===q.id?"var(--bd2)":"var(--gr)",
                      color:"var(--bg)",fontSize:11,fontWeight:600,
                      cursor:syncing?"wait":"pointer",
                      whiteSpace:"nowrap"
                    }
                  },syncing===q.id?"\u23F3":"\u2601\uFE0F Przenie\u015B"),
                  ce("button",{
                    onClick:function(){
                      if(confirm("Usun\u0105\u0107 wycen\u0119 offline dla \""+cl.name+"\"?"))deleteQuote(q.id);
                    },
                    disabled:syncing===q.id||syncing==="all",
                    style:{
                      padding:"6px 10px",borderRadius:8,border:"1px solid var(--bd2)",
                      background:"transparent",color:"var(--t3)",fontSize:11,
                      cursor:syncing?"not-allowed":"pointer"
                    }
                  },"\uD83D\uDDD1")
                )
              );
            })
      ),
      offlineQuotes.length>0?ce("div",{style:{display:"flex",gap:10,paddingTop:16,borderTop:"1px solid var(--bd2)"}},
        ce("button",{
          onClick:syncAll,
          disabled:syncing==="all",
          style:{
            flex:1,padding:"10px 16px",borderRadius:10,border:"none",
            background:syncing==="all"?"var(--bd2)":"var(--t1)",
            color:"var(--bg)",fontSize:13,fontWeight:600,
            cursor:syncing?"wait":"pointer"
          }
        },syncing==="all"?"\u23F3 Synchronizuj\u0119...":"\u2601\uFE0F Przenie\u015B wszystko do bazy ("+offlineQuotes.length+")"),
        ce("button",{
          onClick:p.onClose,
          style:{
            padding:"10px 16px",borderRadius:10,border:"1.5px solid var(--bd2)",
            background:"transparent",color:"var(--t2)",fontSize:13,fontWeight:500,
            cursor:"pointer"
          }
        },"Zamknij")
      ):null
    )
  );
}

export function ModalClientEmail(p){
  // Wysyłka maila "po spotkaniu" prosto z karty Podsumowanie (Microsoft Graph),
  // z wyceną uproszczoną jako prawdziwym PDF-em. Treść/temat/adresat edytowalne.
  // Props to/subject/body/title pozwalają użyć tego samego modala dla dokumentów
  // roboczych (zamówienia tkanin, karniszy, szyn, zlecenia szycia) — bez nich
  // zachowuje się dokładnie jak wcześniej, czyli jako mail ofertowy do klienta.
  var useState=React.useState,useEffect=React.useEffect;
  var client=p.client||{};
  // Treść „po spotkaniu” i „wstępnej wyceny” to domyślne szablony z mailTemplates.js (jedno źródło prawdy,
  // żeby okno maila i Poczta → Szablony nie rozjeżdżały się z tym, co faktycznie wysyłamy).
  var DEFAULT_BODY=SYSTEM_TEMPLATES.wycena_po_spotkaniu.body;
  // Szablon "Wstępna wycena" — odpowiedź na zapytanie klienta; domyślny w wycenie uproszczonej.
  // Pliki (rodzaje szycia) leżą w public/mail-att/ i są dołączane automatycznie jako dodatkowe załączniki
  // (PDF rolet rzymskich tylko wtedy, gdy w wycenie są rolety rzymskie).
  var TPL_WSTEPNA={
    id:"wstepna",label:SYSTEM_TEMPLATES.wstepna.label,icon:SYSTEM_TEMPLATES.wstepna.icon,
    subject:SYSTEM_TEMPLATES.wstepna.subject,
    html:SYSTEM_TEMPLATES.wstepna.body,
    files:SYSTEM_TEMPLATES.wstepna.files
  };
  var isWstepna=p.template==="wstepna";
  // Szablony z bazy (Poczta → Szablony, sbApi.getMailTemplates) — ten sam mechanizm
  // co w module Poczta (ScreenMail.jsx), żeby tu również pokazywały się WSZYSTKIE
  // zapisane przez Paulinę szablony, a nie tylko cztery wbudowane (MAIL_TEMPLATES).
  var sDbTpl=useState(null),dbTemplates=sDbTpl[0],setDbTemplates=sDbTpl[1];
  useEffect(function(){
    sbApi.getMailTemplates().then(function(rows){
      var mapped=(rows||[]).map(function(r){return {
        id:r.template_id,dbId:r.id,label:r.label||"",icon:r.icon||"📋",
        subject:r.subject||"",body:r.body||"",
        suggestAttachments:r.suggest_attachments||[],
        templateFiles:r.template_files||[],
        isSystem:r.is_system||false,sortOrder:r.sort_order||0
      };});
      setDbTemplates(mapped);
    }).catch(function(e){console.error("getMailTemplates error",e);setDbTemplates([]);});
  },[]);
  var activeTemplates=(dbTemplates!==null?dbTemplates:MAIL_TEMPLATES).filter(function(t){return !HIDDEN_IN_COMPOSE[t.id];});
  var hasWstepnaInList=activeTemplates.some(function(t){return t.id==="wstepna";});
  var templateButtons=hasWstepnaInList?activeTemplates:[TPL_WSTEPNA].concat(activeTemplates);
  var s1=useState(p.to!=null?p.to:(client.email||"")),toEmail=s1[0],setToEmail=s1[1];
  var s2=useState(p.subject||(isWstepna?TPL_WSTEPNA.subject:"Oferta aran\u017cacji okiennych")),subject=s2[0],setSubject=s2[1];
  var s3=useState(p.body||(isWstepna?TPL_WSTEPNA.html:DEFAULT_BODY)),body=s3[0],setBody=s3[1];
  var s4=useState(null),pdfB64=s4[0],setPdfB64=s4[1];
  var s5=useState(null),pdfErr=s5[0],setPdfErr=s5[1];
  var s6=useState(false),sending=s6[0],setSending=s6[1];
  var s7=useState(false),sent=s7[0],setSent=s7[1];
  var s8=useState(null),sendErr=s8[0],setSendErr=s8[1];
  var s9=useState(null),settings=s9[0],setSettings=s9[1];
  var s12=useState([]),extraAtts=s12[0],setExtraAtts=s12[1];
  // Zapytanie klienta (mail) doklejane jako cytat pod odpowiedzią — patrz InquiryMailPanel
  var sQ=useState(null),quote=sQ[0],setQuote=sQ[1];
  var extraAttInputRef=React.useRef(null);
  var pdfName=p.pdfName||"Oferta.pdf";
  var sigRef=React.useRef(null);
  // Domyślne załączniki szablonu "Wstępna wycena" (PDF-y z public/mail-att/) — użytkownik może je usunąć
  useEffect(function(){ if(isWstepna)addTemplateFiles(p.tplFiles?{id:"wstepna",files:p.tplFiles}:TPL_WSTEPNA); },[]);
  // Pliki dołączane z góry przez wywołującego (np. OWU przy wycenie szczegółowej dla klienta z fakturą EKO)
  useEffect(function(){ if(p.attachFiles&&p.attachFiles.length)addTemplateFiles({files:p.attachFiles}); },[]);
  // Odpowiedź w wątku klienta: ostatni mail od klienta w Odebranych (Graph createReply)
  var sRM=useState(null),replyMsg=sRM[0],setReplyMsg=sRM[1];   // {id,subject,date}
  var sAR=useState(true),asReply=sAR[0],setAsReply=sAR[1];
  useEffect(function(){
    var addr=String(client.email||"").trim();
    if(p.to!=null||!addr)return;   // dokumenty dla dostawc\u00f3w \u2014 bez w\u0105tku
    var dead=false;
    import('./msal.js').then(function(m){return m.msalGetToken();}).then(function(tok){
      if(!tok)return null;
      return fetch("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$search="+encodeURIComponent('"from:'+addr+'"')+"&$top=10&$select=id,subject,receivedDateTime,from",
        {headers:{"Authorization":"Bearer "+tok}}).then(function(r){return r.ok?r.json():null;});
    }).then(function(data){
      if(dead||!data)return;
      var list=(data.value||[]).filter(function(m){
        return m.from&&m.from.emailAddress&&String(m.from.emailAddress.address||"").toLowerCase()===addr.toLowerCase();
      });
      list.sort(function(a,b){return String(b.receivedDateTime).localeCompare(String(a.receivedDateTime));});   // $search nie \u0142\u0105czy si\u0119 z $orderby
      if(list[0])setReplyMsg({id:list[0].id,subject:list[0].subject||"",date:list[0].receivedDateTime});
    }).catch(function(){});
    return function(){dead=true;};
  },[]);

  // Treść ostatniego maila od klienta (ten sam, na który odpowiada wątek) jako zapytanie do zacytowania
  function loadInboxInquiry(){
    if(!replyMsg)return Promise.resolve(null);
    return import('./msal.js').then(function(m){return m.msalGetToken();}).then(function(tok){
      if(!tok)throw new Error("Brak po\u0142\u0105czenia z poczt\u0105 Microsoft \u2014 zaloguj si\u0119 w module Mail.");
      return gJson(tok,"GET","/me/messages/"+replyMsg.id+"?$select=body,from,receivedDateTime,subject");
    }).then(function(d){
      if(!d)return null;
      var b=d.body||{};
      var txt=String(b.contentType).toLowerCase()==="html"?htmlToPlain(b.content):String(b.content||"");
      var r=stripForwardHeader(txt);
      var fr=(d.from&&d.from.emailAddress)||{};
      var dt="";
      try{dt=new Date(d.receivedDateTime).toLocaleString("pl-PL",{day:"numeric",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"});}catch(e){}
      return {text:r.text,from:r.from||fr.name||"",fromEmail:r.fromEmail||fr.address||"",date:r.date||dt,subject:r.subject||d.subject||"",source:"inbox"};
    });
  }

  // PDF wyceny + podpis z Ustawień poczty (ten sam co w module Mail); msal.js ładowany leniwie
  useEffect(function(){
    if(!p.pdfHtml){setPdfErr("Brak tre\u015bci dokumentu.");return;}
    htmlToPdfBase64(p.pdfHtml).then(setPdfB64).catch(function(e){console.error("htmlToPdfBase64",e);setPdfErr("Nie uda\u0142o si\u0119 wygenerowa\u0107 PDF.");});
    sigRef.current=loadSignature();
    sigRef.current.then(function(row){setSettings(row||{});});
  },[]);

  // Podpis: user_settings z Supabase (ten sam co w module Mail → Ustawienia).
  // Adres konta bywa niedostępny/zastępczy w obiekcie brokera ("Połączone konto Microsoft"),
  // więc sprawdzamy kolejno: konto brokera/MSAL + /me z Graph (mail, UPN).
  function loadSignature(){
    return import('./msal.js').then(function(m){
      return Promise.all([
        m.msalGetActiveAccount().catch(function(){return null;}),
        m.msalGetToken().then(function(tok){
          return tok?fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName",{headers:{"Authorization":"Bearer "+tok}})
            .then(function(r){return r.ok?r.json():null;}):null;
        }).catch(function(){return null;})
      ]);
    }).then(function(r){
      var acc=r[0]||{},me=r[1]||{},seen={},list=[];
      [acc.email,acc.username,me.mail,me.userPrincipalName].forEach(function(e){
        e=String(e||"").trim();
        [e,e.toLowerCase()].forEach(function(x){if(x.indexOf("@")>0&&!seen[x]){seen[x]=1;list.push(x);}});
      });
      function next(i){
        if(i>=list.length)return null;
        return sbApi.getUserSettings(list[i]).then(function(row){
          return row&&(row.signature_html||row.signature_image_url)?row:next(i+1);
        }).catch(function(){return next(i+1);});
      }
      return next(0);
    }).catch(function(e){console.error("loadSignature",e);return null;});
  }

  function previewPdf(){
    if(!pdfB64)return;
    var bin=atob(pdfB64),arr=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);
    var url=URL.createObjectURL(new Blob([arr],{type:"application/pdf"}));
    window.open(url,"_blank");
    setTimeout(function(){URL.revokeObjectURL(url);},60000);
  }

  // Podgląd dodatkowego załącznika (PDF z szablonu / dodany ręcznie) w nowej karcie
  function previewExtraAtt(a){
    if(!a||!a.file)return;
    var url=URL.createObjectURL(a.file);
    window.open(url,"_blank");
    setTimeout(function(){URL.revokeObjectURL(url);},60000);
  }

  function imgToB64(url){
    return fetch(url).then(function(r){
      if(!r.ok)throw new Error("podpis");
      var ct=r.headers.get("content-type")||"image/png";
      return r.blob().then(function(b){return new Promise(function(res,rej){
        var fr=new FileReader();fr.onloadend=function(){res({b64:String(fr.result).split(",")[1]||"",ct:ct});};fr.onerror=rej;fr.readAsDataURL(b);
      });});
    });
  }

  // Zamienia plain-textowy szablon (MAIL_TEMPLATES, \n\n między akapitami) na HTML
  // w tym samym formacie co DEFAULT_BODY, żeby RichTextEditor renderował go poprawnie.
  function plainToHtmlSimple(txt){
    return String(txt||"").split(/\n\n+/).map(function(para){
      return "<div>"+para.split("\n").join("<br>")+"</div>";
    }).join("<div><br></div>");
  }
  // Wybór gotowego szablonu treści (Oferta / Potwierdzenie / Przypomnienie).
  // "Własny" nic nie nadpisuje — zostawia to, co Paulina już napisała.
  function addTemplateFiles(tpl){
    // Szablon wstępnej wyceny: PDF rolet rzymskich tylko, gdy w wycenie są rolety rzymskie.
    var tplFilesAll=tpl.files||tpl.templateFiles||[];
    if(tpl.id==="wstepna")tplFilesAll=filterOfferFiles(tplFilesAll,client);
    tplFilesAll.forEach(function(f){
      fetch(f.url).then(function(r){
        // SPA-rewrite oddaje index.html (200) dla brakującego pliku — sprawdzamy typ
        if(!r.ok||String(r.headers.get("content-type")||"").indexOf("pdf")<0)throw new Error("HTTP "+r.status);
        return r.blob();
      }).then(function(b){
        var file=new File([b],f.name,{type:"application/pdf"});
        setExtraAtts(function(prev){
          if(prev.some(function(a){return a.name===f.name;}))return prev;
          return prev.concat([{id:"tf_"+f.name,name:f.name,size:file.size,file:file}]);
        });
      }).catch(function(e){console.error("template file",f.name,e);setSendErr("Nie uda\u0142o si\u0119 do\u0142\u0105czy\u0107 pliku: "+f.name);});
    });
  }
  function applyMailTemplate(tpl){
    if(!tpl||tpl.id==="wlasny")return;
    if(tpl.html){setSubject(tpl.subject);setBody(tpl.html);addTemplateFiles(tpl);return;}
    var filled=fillTemplate(tpl,client);
    setSubject(filled.subject);
    setBody(plainToHtmlSimple(filled.body));
    addTemplateFiles(tpl);
  }
  // Dodatkowe załączniki — obok automatycznego PDF-u wyceny. Czytane bezpośrednio
  // z obiektu File przy wysyłce (jak w Kompozytorze modułu Mail).
  function addExtraAtt(file){
    if(!file)return;
    setExtraAtts(function(prev){return prev.concat([{id:"ea_"+Date.now()+"_"+file.name,name:file.name,size:file.size,file:file}]);});
  }
  function removeExtraAtt(id){
    setExtraAtts(function(prev){return prev.filter(function(a){return a.id!==id;});});
  }

  // Wysy\u0142ka jako odpowied\u017a w w\u0105tku klienta: createReply \u2192 PATCH (tre\u015b\u0107 nad cytatem) \u2192 za\u0142\u0105czniki \u2192 send
  function gJson(tok,method,url,body){
    return fetch("https://graph.microsoft.com/v1.0"+url,{
      method:method,headers:{"Authorization":"Bearer "+tok,"Content-Type":"application/json"},
      body:body?JSON.stringify(body):undefined
    }).then(function(r){
      if(!r.ok)return r.json().catch(function(){return {};}).then(function(e){throw new Error(e.error&&e.error.message?e.error.message:"B\u0142\u0105d Graph ("+r.status+")");});
      return r.status===202||r.status===204?null:r.json().catch(function(){return null;});
    });
  }
  function sendViaDraft(tok,origId,subj,html,recips,atts,ownQuote){
    var draftId=null;
    var start=origId
      ? gJson(tok,"POST","/me/messages/"+origId+"/createReply").then(function(d){
          draftId=d.id;
          var qc=(d.body&&d.body.content)||"";
          if(d.body&&String(d.body.contentType).toLowerCase()==="text")
            qc="<pre style=\"font-family:inherit;white-space:pre-wrap;margin:0\">"+qc.replace(/&/g,"&amp;").replace(/</g,"&lt;")+"</pre>";
          // ownQuote: html ma już własny cytat zapytania klienta — bez natywnego cytatu wątku (nie dublujemy)
          var full=ownQuote?html:/<body[^>]*>/i.test(qc)?qc.replace(/<body[^>]*>/i,function(m){return m+html+"<br>";}):html+"<br>"+qc;
          return gJson(tok,"PATCH","/me/messages/"+draftId,{body:{contentType:"HTML",content:full},toRecipients:recips});
        })
      : gJson(tok,"POST","/me/messages",{subject:subj,body:{contentType:"HTML",content:html},toRecipients:recips}).then(function(d){draftId=d.id;});
    return start.then(function(){
      return atts.reduce(function(chain,a){
        return chain.then(function(){return gJson(tok,"POST","/me/messages/"+draftId+"/attachments",a);});
      },Promise.resolve());
    }).then(function(){
      return gJson(tok,"POST","/me/messages/"+draftId+"/send");
    }).then(function(){return {ok:true};}).catch(function(e){
      if(draftId)fetch("https://graph.microsoft.com/v1.0/me/messages/"+draftId,{method:"DELETE",headers:{"Authorization":"Bearer "+tok}}).catch(function(){});
      throw e;
    });
  }

  function send(){
    var to=toEmail.trim();
    if(!to||!subject.trim()||!pdfB64||sending)return;
    // Ostrzeżenie przed wysłaniem klientowi oferty z produktem, który ma wymiary, ale cenę 0 zł
    var clientMailChk=String(client.email||"").trim().toLowerCase();
    if(clientMailChk&&to.toLowerCase()===clientMailChk){
      var zeroList=[];
      (client.rooms||[]).forEach(function(r){(r.windows||[]).forEach(function(w){(w.products||[]).forEach(function(pr){
        var par=pr.par||{};
        if(!(par.wCm>0||par.hCm>0))return;
        var pfc=(pr.type==="zaslona"||pr.type==="firana")?mg(pr,{panels:getPanelsForProd(pr)}):pr;
        var price=pr.mp!=null?pr.mp:(calc(pfc).total||0);
        if(!(price>0))zeroList.push((r.name||"")+" / "+(w.name||"")+" — "+(pr.type||"produkt")+" ("+(par.wCm||"?")+"\xd7"+(par.hCm||"?")+" cm)");
      });});});
      if(zeroList.length&&!window.confirm("UWAGA — w tej ofercie "+(zeroList.length===1?"jest produkt z wymiarami wyceniony":"są produkty z wymiarami wycenione")+" na 0 zł:\n\n"+zeroList.join("\n")+"\n\nKlient zobaczy cenę 0 zł. Wysłać mimo to?"))return;
    }
    setSending(true);setSendErr(null);
    var font="font-family:Montserrat,Arial,Helvetica,sans-serif;";
    var sigHtml="",sigImg="";
    var imgP=(settings?Promise.resolve(settings):(sigRef.current||Promise.resolve(null))).then(function(st){
      st=st||{};sigHtml=st.signature_html||"";sigImg=st.signature_image_url||"";
      return sigImg?imgToB64(sigImg).catch(function(){return null;}):null;
    });
    // Dodatkowe załączniki (extraAtts) — czytane z File → base64, równolegle z tokenem/podpisem
    var extraAttsP=Promise.all(extraAtts.map(function(a){
      return a.file.arrayBuffer().then(function(ab){
        var bytes=new Uint8Array(ab),binary="";
        for(var i=0;i<bytes.byteLength;i++)binary+=String.fromCharCode(bytes[i]);
        return {"@odata.type":"#microsoft.graph.fileAttachment",name:a.name,contentType:a.file.type||"application/octet-stream",contentBytes:btoa(binary)};
      });
    }));
    Promise.all([import('./msal.js').then(function(m){return m.msalGetToken();}),imgP,extraAttsP]).then(function(r){
      var tok=r[0],img=r[1],extraGraphAtts=r[2];
      if(!tok)throw new Error("MS_NO_TOKEN");
      var sig="";
      if(sigHtml||img){
        sig="<br><br><div style=\""+font+"font-size:13px;color:#444;\">"+sigHtml
          +(img?(sigHtml?"<br>":"")+"<img src=\"cid:signature-image\" alt=\"\" style=\"max-width:250px;height:auto;display:block;margin-top:8px;\">":"")+"</div>";
      }
      var quoteHtml=quote?inquiryQuoteHtml(quote):"";
      var html="<div style=\""+font+"font-size:14px;color:#222;\">"+(sig?stripClosingGreeting(body):body)+"</div>"+sig
        +(quoteHtml?"<div style=\""+font+"\">"+quoteHtml+"</div>":"");
      var atts=[{"@odata.type":"#microsoft.graph.fileAttachment",name:pdfName,contentType:"application/pdf",contentBytes:pdfB64}].concat(extraGraphAtts);
      if(img)atts.push({"@odata.type":"#microsoft.graph.fileAttachment",name:"signature.png",contentType:img.ct,contentBytes:img.b64,isInline:true,contentId:"signature-image"});
      var recips=to.split(/[,;]/).map(function(s){return s.trim();}).filter(Boolean).map(function(a){return {emailAddress:{address:a}};});
      // Nazwa klienta tylko gdy mail idzie na jego adres — zlecenia do szwalni/dostawców nie mogą dostać etykiety klienta
      var clientMailLc=String(client.email||"").trim().toLowerCase();
      var isClientAddr=recips.length===1&&!!clientMailLc&&recips[0].emailAddress.address.toLowerCase()===clientMailLc;
      if(isClientAddr&&client.name)recips[0].emailAddress.name=client.name;
      var attBytes=atts.reduce(function(a,x){return a+Math.round(String(x.contentBytes||"").length*0.75);},0);
      var inThread=!!(asReply&&replyMsg);
      // Wątek klienta albo duże załączniki (pojedyncze żądanie sendMail bywa ograniczone do ~4 MB) → szkic + załączniki osobno
      var sendReq=(inThread||attBytes>2500000)
        ? sendViaDraft(tok,inThread?replyMsg.id:null,subject,html,recips,atts,!!quoteHtml)
        : fetch("https://graph.microsoft.com/v1.0/me/sendMail",{
            method:"POST",headers:{"Authorization":"Bearer "+tok,"Content-Type":"application/json"},
            body:JSON.stringify({message:{subject:subject,body:{contentType:"HTML",content:html},toRecipients:recips,attachments:atts},saveToSentItems:true})
          });
      return sendReq.then(function(res){
        if(!res.ok)return res.json().catch(function(){return {};}).then(function(e){throw new Error(e.error&&e.error.message?e.error.message:"B\u0142\u0105d wysy\u0142ania ("+res.status+")");});
        recips.forEach(function(r){
          sbApi.upsertMailRecipient(r.emailAddress.address,isClientAddr?(client.name||""):"").catch(function(){});
        });
        setSending(false);setSent(true);
        if(p.onSent){try{p.onSent();}catch(e){console.warn("[mail] onSent",e);}}
        setTimeout(function(){p.onClose();},1600);
      });
    }).catch(function(e){
      setSending(false);
      var m=(e&&e.message)||"";
      setSendErr(m==="MS_NO_TOKEN"||m.indexOf("MS_INTERACTION_REQUIRED")!==-1||m.indexOf("Brak zalogowanego")!==-1||(e&&e.code)
        ?"Brak po\u0142\u0105czenia z poczt\u0105 Microsoft \u2014 zaloguj si\u0119 w module Mail i spr\u00f3buj ponownie."
        :m||"Nieznany b\u0142\u0105d");
    });
  }

  // Podpowiedzi w polu "Do" — historia odbiorców z Supabase (ten sam mechanizm co
  // w module Poczta) + Kontakty z bazy PD. Bez Graph People API — nie wymaga
  // dodatkowego scope'u/zgody na koncie Microsoft, bo nie dotyka Outlooka.
  function fetchToSuggestions(q,cb){
    var ql=String(q||"").toLowerCase();
    Promise.all([
      sbApi.searchMailRecipients(ql).catch(function(){return [];}),
      sbApi.getContacts().then(function(rows){
        return (rows||[]).filter(function(c){
          return c.email&&((c.name||"").toLowerCase().indexOf(ql)>=0||c.email.toLowerCase().indexOf(ql)>=0);
        }).slice(0,8).map(function(c){return {name:c.name||c.email,email:c.email};});
      }).catch(function(){return [];})
    ]).then(function(results){
      var hist=(results[0]||[]).filter(function(r){return r.email&&!/[,;]/.test(r.email);}).map(function(r){return {name:r.name||r.email,email:r.email};});
      var seen={},merged=[];
      hist.concat(results[1]).forEach(function(s){
        var key=s.email.toLowerCase();
        if(!seen[key]){seen[key]=1;merged.push(s);}
      });
      cb(merged.slice(0,8));
    });
  }

  var canSend=!!toEmail.trim()&&!!subject.trim()&&!!pdfB64&&!sending&&!sent;
  var lbl=S.label;
  var inp=S.input;

  return ce("div",{style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.45)",zIndex:9000,display:"flex",alignItems:"center",justifyContent:"center",padding:"16px"}},
    ce("div",{style:{background:"var(--bg)",borderRadius:18,padding:"24px",width:"100%",maxWidth:640,maxHeight:"92vh",overflowY:"auto",boxShadow:"0 8px 40px rgba(0,0,0,0.22)"}},
      ce("div",{style:{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:18}},
        ce("div",{style:{fontSize:16,fontWeight:700,color:"var(--t1)"}},p.title||"\u2709\uFE0F Mail do klienta"),
        ce("button",{onClick:p.onClose,style:{border:"none",background:"none",cursor:"pointer",fontSize:22,color:"var(--t3)",lineHeight:1,padding:"0 4px"}},"\u00d7")
      ),
      ce("div",{style:{marginBottom:12,position:"relative"}},ce("div",{style:lbl},"Do"),
        ce(RecipientInput,{value:toEmail,onChange:setToEmail,suggest:fetchToSuggestions,
          placeholder:p.to!=null?"adres e-mail odbiorcy (kilka po przecinku)":"adres e-mail klienta (kilka po przecinku)",style:inp})),
      replyMsg?ce("div",{style:{marginBottom:12,padding:"10px 12px",borderRadius:10,border:"1.5px solid var(--bd2)"}},
        ce("label",{style:{display:"flex",gap:8,alignItems:"center",cursor:"pointer",fontSize:13,color:"var(--t1)"}},
          ce("input",{type:"checkbox",checked:asReply,onChange:function(ev){setAsReply(ev.target.checked);}}),
          "Odpowiedz w w\u0105tku klienta"),
        ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:4}},
          "\u201E"+replyMsg.subject+"\u201D \u00b7 "+new Date(replyMsg.date).toLocaleDateString("pl-PL")
          +(asReply?" \u2014 temat zostanie z w\u0105tku (pole Temat pomini\u0119te)":""))
      ):null,
      p.noTemplates?null:ce("div",{style:{marginBottom:12,display:"flex",gap:6,flexWrap:"wrap"}},
        templateButtons.map(function(tpl){
          return ce("button",{key:tpl.id,type:"button",onClick:function(){applyMailTemplate(tpl);},
            style:{padding:"5px 11px",borderRadius:20,border:"1.5px solid var(--bd2)",background:"transparent",
              color:"var(--t2)",fontSize:11,fontWeight:600,cursor:"pointer",display:"inline-flex",alignItems:"center",gap:5}},
            tpl.icon+" "+tpl.label);
        })
      ),
      ce("div",{style:{marginBottom:12}},ce("div",{style:lbl},"Temat"),
        ce("input",{type:"text",value:subject,onChange:function(ev){setSubject(ev.target.value);},style:inp})),
      ce("div",{style:{marginBottom:12}},ce("div",{style:lbl},"Tre\u015b\u0107"),
        ce(RichTextEditor,{value:body,onChange:setBody,minHeight:220,bg:"var(--bg)"}),
        settings===null
          ?ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:6}},"\u0141aduj\u0119 podpis\u2026")
          :(settings.signature_html||settings.signature_image_url)
            ?ce("div",{style:{marginTop:8,padding:"10px 12px",borderTop:"1px dashed var(--bd2)",fontFamily:"Montserrat, Arial, sans-serif",fontSize:13,color:"var(--t2)"}},
                settings.signature_html?ce("div",{dangerouslySetInnerHTML:{__html:settings.signature_html}}):null,
                settings.signature_image_url?ce("img",{src:settings.signature_image_url,alt:"",style:{maxWidth:250,height:"auto",display:"block",marginTop:8}}):null)
            :ce("div",{style:{fontSize:11,color:"#b4123a",marginTop:6}},"Nie znaleziono podpisu \u2014 ustaw go w Mail \u2192 Ustawienia.")),
      p.to==null?ce(InquiryMailPanel,{client:client,quote:quote,onQuote:setQuote,onSave:p.onInquirySave,loadInbox:replyMsg?loadInboxInquiry:null}):null,
      ce("div",{style:{marginBottom:14}},ce("div",{style:lbl},"Za\u0142\u0105czniki"),
        ce("div",{style:{display:"flex",flexWrap:"wrap",gap:8,alignItems:"center"}},
          ce("div",{style:{display:"inline-flex",alignItems:"center",gap:8,padding:"6px 12px",borderRadius:20,background:"var(--bg3)",border:"1px solid var(--bd2)",fontSize:12}},
            ce("span",null,"\uD83D\uDCC4"),
            ce("span",{style:{color:"var(--t1)"}},pdfName),
            pdfErr?ce("span",{style:{color:"#e11d48",fontWeight:600}},pdfErr)
              :!pdfB64?ce("span",{style:{color:"var(--t3)",fontWeight:600}},"generuj\u0119 PDF\u2026")
              :ce("button",{onClick:previewPdf,style:{border:"none",background:"none",color:"var(--gr)",fontWeight:600,cursor:"pointer",fontSize:12,padding:0}},"podgl\u0105d")
          ),
          extraAtts.map(function(a){
            return ce("div",{key:a.id,style:{display:"inline-flex",alignItems:"center",gap:6,padding:"6px 10px",borderRadius:20,background:"var(--bg3)",border:"1px solid var(--bd2)",fontSize:12}},
              ce("span",null,"\uD83D\uDCCE"),
              ce("span",{style:{color:"var(--t1)"}},a.name),
              ce("button",{onClick:function(){previewExtraAtt(a);},style:{border:"none",background:"none",color:"var(--gr)",fontWeight:600,cursor:"pointer",fontSize:12,padding:0}},"podgl\u0105d"),
              ce("button",{onClick:function(){removeExtraAtt(a.id);},style:{border:"none",background:"none",color:"var(--t3)",cursor:"pointer",fontSize:14,padding:0,lineHeight:1}},"\u00d7")
            );
          }),
          ce("button",{type:"button",onClick:function(){extraAttInputRef.current&&extraAttInputRef.current.click();},
            style:{padding:"6px 12px",borderRadius:20,border:"1.5px dashed var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:12,fontWeight:600,cursor:"pointer"}},
            "+ Dodaj za\u0142\u0105cznik"),
          ce("input",{ref:extraAttInputRef,type:"file",multiple:true,style:{display:"none"},
            onChange:function(ev){
              Array.prototype.slice.call(ev.target.files||[]).forEach(addExtraAtt);
              ev.target.value="";
            }})
        )),
      sendErr?ce("div",{style:{marginBottom:12,padding:"10px 14px",background:"#fde8ec",color:"#b4123a",borderRadius:10,fontSize:12}},sendErr):null,
      ce("div",{style:{display:"flex",gap:10}},
        ce("button",{onClick:send,disabled:!canSend,style:{flex:1,padding:"14px",borderRadius:12,border:"none",background:sent?"#059669":"var(--gr)",color:"var(--bg)",fontSize:14,fontWeight:600,cursor:canSend?"pointer":"default",opacity:(canSend||sent)?1:0.6}},
          sent?"\u2713 Wys\u0142ano":sending?"\u2026 Wysy\u0142anie":"\uD83D\uDCEC Wy\u015blij"),
        ce("button",{onClick:p.onClose,style:{padding:"14px 20px",borderRadius:12,border:"1.5px solid var(--bd2)",background:"transparent",color:"var(--t2)",fontSize:14,cursor:"pointer"}},"Anuluj")
      )
    )
  );
}

export function ModalAIValuation(p){
  var useState=React.useState,useRef=React.useRef,useEffect=React.useEffect;
  var brandName=p.brandName||"";
  var sq1=useState({}),quizAnswers=sq1[0],setQuizAnswers=sq1[1];
  var DOTS=ce("span",null,
    ce("span",{style:{animation:"pulse 1.2s ease-in-out infinite",animationDelay:"0s",display:"inline-block",marginRight:3}},"•"),
    ce("span",{style:{animation:"pulse 1.2s ease-in-out infinite",animationDelay:"0.2s",display:"inline-block",marginRight:3}},"•"),
    ce("span",{style:{animation:"pulse 1.2s ease-in-out infinite",animationDelay:"0.4s",display:"inline-block"}},"•")
  );

  // \u2500\u2500 STATE \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  var sc1=useState([]),messages=sc1[0],setMessages=sc1[1];
  var sc2=useState(""),inputText=sc2[0],setInputText=sc2[1];
  var sc3=useState([]),attachments=sc3[0],setAttachments=sc3[1];
  var sc4=useState(false),loading=sc4[0],setLoading=sc4[1];
  var sc5=useState(null),error=sc5[0],setError=sc5[1];
  var sc6=useState(null),lastCalc=sc6[0],setLastCalc=sc6[1];
  var sc7=useState(null),lastParsed=sc7[0],setLastParsed=sc7[1];
  var sc8=useState(false),saved=sc8[0],setSaved=sc8[1];
  var sc9=useState(null),savedClient=sc9[0],setSavedClient=sc9[1];
  var sc10=useState(false),saveLoading=sc10[0],setSaveLoading=sc10[1];
  var fileRef=useRef(null);
  var bottomRef=useRef(null);

  useEffect(function(){
    if(bottomRef.current)bottomRef.current.scrollIntoView({behavior:"smooth"});
  },[messages,loading]);

  // \u2500\u2500 SYSTEM PROMPT \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function buildSystemPrompt(){
    var fabList=getAllFabrics().map(function(f){
      return "- "+f.name+" ("+f.brutto+" zł/mb, szer. "+(f.width||"?")+"cm)";
    }).join("\n");
    var jzList=Object.keys(JZ_LABELS).map(function(k){
      return "  "+k+": "+JZ_LABELS[k];
    }).join("\n");
    var lines=[
      "Jesteś asystentem właściciela pracowni "+(brandName||"")+" ("+(SELLER.signature||"").replace(/\n/g,", ")+").",
      "Pracujesz z PAULINĄ — właścicielką firmy. Ona wkleja Ci maile lub opisuje zapytania klientów.",
      "ZAWSZE piszesz DO PAULINY, nigdy do klienta. Nawet jeśli mail jest od klientki w 1. osobie — Ty odpowiadasz Paulinie.",
      "Styl: roboczy, rzeczowy. Żadnych 'Dzień dobry Pani Kasiu', 'Dziękujemy za zapytanie' itp.",
      "ZŁA odpowiedź: 'Dziękuję za zapytanie, potrzebuję kilku szczegółów...'",
      "DOBRA odpowiedź: 'Brakuje wymiarów okien. Salon: ile okien? Sypialnia: szerokość 145cm — to wnęka czy całe okno?'",
      "",
      "TWOJE ZADANIE:",
      "Na podstawie informacji od Pauliny stworzysz strukturę JSON dla aplikacji:",
      "Klient > Pomieszczenia > Okna > Produkty",
      "Aplikacja sama wyliczy ceny — TY NIGDY nie podajesz żadnych kwot.",
      "",
      "CO ZBIERASZ (tylko to, nic więcej):",
      "- Imię i nazwisko klienta",
      "- Pomieszczenia (np. Salon, Sypialnia)",
      "- Liczba okien w pomieszczeniu — jeśli bez nazwy, numeruj: Okno 1, Okno 2 itd.",
      "- Dla każdego okna: typ produktu i dane poniżej",
      "",
      "TYPY PRODUKTÓW:",
      "",
      "ZASŁONA / FIRANA:",
      "  wCm = szerokość okna (cm) | hCm = wysokość (cm)",
      "  fabName = nazwa tkaniny (jeśli podana) lub pomiń pole jeśli nie podano",
      "  mars: 1.5 = wave 150% (domyślnie) | 2.3 = fałda standardowa | 2.0 = minimalna",
      "  sz: wave (domyślnie) | flex | split: equal (domyślnie) | left | right",
      '  JSON: {"type":"zaslona","par":{"wCm":200,"hCm":270},"c":{"mars":"1.5","sz":"wave","split":"equal"},"fabName":"NAZWA"}',
      "  Bez tkaniny: pomiń pole fabName (nie dodawaj null ani pustego stringa)",
      "",
      "ŻALUZJA:",
      "  wCm = szerokość (cm) | lCm = wysokość (cm) | jt = typ",
      '  JSON: {"type":"zaluzja","par":{"wCm":100,"lCm":150},"c":{"jt":"ba50"}}',
      "",
      "ROLETA RZYMSKA:",
      "  wCm, hCm, fabName (opcjonalne), rModel: relax|print|back|front|cascade|duo",
      '  JSON: {"type":"roleta","par":{"wCm":120,"hCm":180},"c":{"rModel":"relax"}}',
      "",
      "SZYNA KS:",
      "  len = długość (cm) | ks: flex | wave",
      '  JSON: {"type":"szyna","par":{"len":200},"c":{"ks":"flex"}}',
      "",
      "KIEDY PYTASZ O BRAKUJĄCE DANE — użyj formatu quizu:",
      "PORTER_QUESTIONS_START",
      "[{\"label\":\"Szerokość okna w Salonie\",\"placeholder\":\"np. 180\"},{\"label\":\"Wysokość od szyny do podłogi\",\"placeholder\":\"np. 260\"}]",
      "PORTER_QUESTIONS_END",
      "Max 4 pytania naraz. Użyj tego formatu ZAMIAST pisania pytań w tekście.",
      "Jeśli masz wystarczająco danych — nie używaj quizu, od razu generuj JSON.",
      "",
      "ZASADY:",
      "- NIE pytaj o nazwy okien — użyj Okno 1, Okno 2 jeśli brak nazwy.",
      "- NIE proponuj tkanin — użyj tylko jeśli klient poda nazwę z listy poniżej.",
      "- Jeśli brak tkaniny — dodaj produkt bez fabName, Paulina wybierze później.",
      "- NIE pytaj o styl, materiały, kolory ścian, sufit ani nic spoza listy danych.",
      "- Jeśli brakuje wymiarów — zapytaj o nie krótko.",
      "- Gdy masz dane — generuj JSON. Każdy JSON musi być kompletny.",
      "- NIGDY nie podawaj cen.",
      "- Odpowiadaj po polsku, krótko, bez zbytecznych uprzejmości.",
      "",
      "FORMAT JSON (dołączaj na końcu wiadomości):",
      "PORTER_JSON_START",
      '{"clientName":"Anna Kowalska","addr":"","rooms":[{"name":"Salon","windows":[{"name":"Okno 1","products":[]}]}]}',
      "PORTER_JSON_END",
      "",
      "DOSTĘPNE TKANINY (użyj tylko jeśli klient poda nazwę):"
    ];
    return lines.join("\n")+"\n"+fabList+"\n\nTYPY ŻALUZJI:\n"+jzList;
  }

  // \u2500\u2500 PARSOWANIE ODPOWIEDZI \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function parseAIResponse(text){
    var jsonMatch=text.match(/PORTER_JSON_START\s*([\s\S]*?)\s*PORTER_JSON_END/);
    var qMatch=text.match(/PORTER_QUESTIONS_START\s*([\s\S]*?)\s*PORTER_QUESTIONS_END/);
    var chatText=text
      .replace(/PORTER_JSON_START[\s\S]*?PORTER_JSON_END/g,"")
      .replace(/PORTER_QUESTIONS_START[\s\S]*?PORTER_QUESTIONS_END/g,"")
      .replace(/PORTER_(JSON|QUESTIONS)_START[\s\S]*$/,"") // odpowiedz uciety w polowie bloku
      .trim();
    var parsed=null,calcResult=null,questions=null,jsonFailed=false;
    if(jsonMatch){
      try{
        var clean=jsonMatch[1].replace(/```json|```/g,"").trim();
        parsed=JSON.parse(clean);
        calcResult=enrichWithPrices(parsed);
      }catch(e){jsonFailed=true;}
    }
    if(qMatch){
      try{
        var qclean=qMatch[1].replace(/```json|```/g,"").trim();
        questions=JSON.parse(qclean);
      }catch(e){}
    }
    return{chatText:chatText,parsed:parsed,calcResult:calcResult,questions:questions,jsonFailed:jsonFailed};
  }

  // \u2500\u2500 PRZELICZ CENY \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function enrichWithPrices(data){
    var total=0,roomSummary=[];
    (data.rooms||[]).forEach(function(room){
      var roomTotal=0,winSummary=[];
      (room.windows||[]).forEach(function(win){
        var winTotal=0,prodSummary=[];
        (win.products||[]).forEach(function(prod){
          if(prod.fabName){
            var fabEff=getFabricEffective(prod.fabName);
            if(fabEff){prod.fabP=fabEff.brutto;prod.fabW=fabEff.width||300;}
          }
          var prodForCalc=prod;
          if(prod.type==="zaslona"||prod.type==="firana"){
            prodForCalc=Object.assign({},prod,{panels:getPanelsForProd(prod)});
          }
          var res=calc(prodForCalc);
          prod.mp=res.total||0;
          winTotal+=prod.mp;
          var typeLabel={zaslona:"Zas\u0142ony",firana:"Firany",zaluzja:"\u017caluzje",roleta:"Roleta rzymska",szyna:"Szyna",karnisz:"Karnisz elektryczny"}[prod.type]||prod.type;
          prodSummary.push({label:typeLabel+(prod.fabName?" ("+prod.fabName+")":""),price:prod.mp,lines:(res.lines||[]),warn:res.warn||null});
        });
        roomTotal+=winTotal;
        winSummary.push({name:win.name,total:winTotal,products:prodSummary});
      });
      total+=roomTotal;
      roomSummary.push({name:room.name,total:roomTotal,windows:winSummary});
    });
    return{rooms:roomSummary,total:total,data:data};
  }

  // \u2500\u2500 WYSLIJ WIADOMOSC \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function sendMessage(){
    var text=inputText.trim();
    if(!text&&!attachments.length)return;
    if(loading)return;

    var userContent;
    if(attachments.length){
      var parts=[];
      attachments.forEach(function(att){
        if(att.fileType==="pdf"){
          parts.push({type:"document",source:{type:"base64",media_type:"application/pdf",data:att.data}});
        }else{
          parts.push({type:"image",source:{type:"base64",media_type:att.mediaType,data:att.data}});
        }
      });
      parts.push({type:"text",text:text||"Przeanalizuj za\u0142\u0105czone pliki i wycen."});
      userContent=parts;
    }else{
      userContent=text;
    }

    var userMsg={role:"user",text:text,attachments:attachments.slice()};
    var newMessages=messages.concat([userMsg]);
    setMessages(newMessages);
    setInputText("");
    setAttachments([]);
    setError(null);
    setLoading(true);

    // Pelna historia dla API
    // Do API trafiaja zalaczniki tylko z ostatniej wiadomosci z plikami (limit rozmiaru zapytania);
    // starsze zastepuje notatka tekstowa — ich tresc AI zna z wlasnych wczesniejszych odpowiedzi.
    var lastAttIdx=-1;
    newMessages.forEach(function(m,mi){if(m.role==="user"&&m.attachments&&m.attachments.length)lastAttIdx=mi;});
    var apiMessages=newMessages.map(function(m,mi){
      if(m.role==="user"){
        if(m.attachments&&m.attachments.length&&mi!==lastAttIdx){
          return{role:"user",content:(m.text||"")+"\n[wcze\u015bniej za\u0142\u0105czono: "+m.attachments.map(function(a){return a.name;}).join(", ")+"]"};
        }
        if(m.attachments&&m.attachments.length){
          var pts=[];
          m.attachments.forEach(function(att){
            if(att.fileType==="pdf"){
              pts.push({type:"document",source:{type:"base64",media_type:"application/pdf",data:att.data}});
            }else{
              pts.push({type:"image",source:{type:"base64",media_type:att.mediaType,data:att.data}});
            }
          });
          pts.push({type:"text",text:m.text||"Przeanalizuj za\u0142\u0105czone pliki."});
          return{role:"user",content:pts};
        }
        return{role:"user",content:m.text};
      }
      return{role:"assistant",content:m.rawText||m.text};
    });

    var reqBody=JSON.stringify({
      model:"claude-sonnet-5",
      max_tokens:4000,
      system:buildSystemPrompt(),
      messages:apiMessages
    });
    if(reqBody.length>250*1024){setError("Wiadomo\u015b\u0107 z za\u0142\u0105cznikami jest zbyt du\u017ca (limit ok. 250 KB). Skr\u00f3\u0107 tre\u015b\u0107 lub wy\u015blij mniejsze pliki.");setLoading(false);return;}
    fetch("/api/claude",{
      method:"POST",
      headers:{"Content-Type":"application/json","Authorization":"Bearer "+(getAccessToken()||"")},
      body:reqBody
    }).then(function(r){return r.text().then(function(t){try{return JSON.parse(t);}catch(e){return{error:{message:r.status===504?"Asystent odpowiada zbyt d\u0142ugo \u2014 spr\u00f3buj ponownie lub skr\u00f3\u0107 wiadomo\u015b\u0107.":"B\u0142\u0105d serwera AI ("+r.status+"). Spr\u00f3buj ponownie."}};}});}).then(function(d){
      if(d.error){setError(d.error.message||"B\u0142\u0105d API");setLoading(false);return;}
      var textBlock=d.content&&d.content.filter(function(b){return b.type==="text";})[0];var raw=textBlock?textBlock.text:"";
      var parsed=parseAIResponse(raw);
      // Odpowiedz, z ktorej nic nie da sie pokazac, nie moze znikac bez sladu
      if(!parsed.chatText&&!parsed.calcResult&&!parsed.questions){
        setError(d.stop_reason==="max_tokens"
          ?"Odpowied\u017a asystenta zosta\u0142a uci\u0119ta (zbyt d\u0142uga). Spr\u00f3buj ponownie lub podziel wycen\u0119 na mniejsze cz\u0119\u015bci (np. osobno salon i sypialnia)."
          :parsed.jsonFailed
            ?"Asystent zwr\u00f3ci\u0142 wycen\u0119 w niepoprawnym formacie. Wy\u015blij wiadomo\u015b\u0107 ponownie."
            :"Asystent nie zwr\u00f3ci\u0142 odpowiedzi. Spr\u00f3buj ponownie.");
        setLoading(false);return;
      }
      var assistantMsg={role:"assistant",text:parsed.chatText,rawText:raw,calcResult:parsed.calcResult,questions:parsed.questions||null};
      setMessages(function(prev){return prev.concat([assistantMsg]);});
      if(parsed.parsed){setLastParsed(parsed.parsed);setLastCalc(parsed.calcResult);setSaved(false);}
      setLoading(false);
    }).catch(function(e){setError(e.message||"B\u0142\u0105d po\u0142\u0105czenia");setLoading(false);});
  }

  // \u2500\u2500 PLIKI \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  // Limit zapytania do /api/claude to 256 KB (base64 powieksza plik o ~33%), wiec obrazy
  // zmniejszamy w przegladarce (max 1600 px, JPEG), a PDF-y tylko sprawdzamy.
  var AI_IMG_BUDGET=170000; // znaki base64 na wszystkie zalaczniki w wiadomosci
  function compressImage(file,budget,cb){
    var url=URL.createObjectURL(file);
    var img=new Image();
    img.onload=function(){
      var dim=1600,q=0.82,out="";
      for(var i=0;i<12;i++){
        var sc=Math.min(1,dim/Math.max(img.width,img.height));
        var c=document.createElement("canvas");
        c.width=Math.max(1,Math.round(img.width*sc));c.height=Math.max(1,Math.round(img.height*sc));
        var cx=c.getContext("2d");cx.fillStyle="#fff";cx.fillRect(0,0,c.width,c.height);cx.drawImage(img,0,0,c.width,c.height);
        out=c.toDataURL("image/jpeg",q).split(",")[1]||"";
        if(out.length<=budget||dim<500)break;
        if(q>0.6)q-=0.1;else dim=Math.round(dim*0.8);
      }
      URL.revokeObjectURL(url);
      cb(out.length<=budget?out:null);
    };
    img.onerror=function(){URL.revokeObjectURL(url);cb(null);};
    img.src=url;
  }
  function handleFiles(files){
    var room=3-attachments.length;
    var arr=Array.prototype.slice.call(files).slice(0,Math.max(room,0));
    var budget=Math.floor(AI_IMG_BUDGET/Math.max(1,attachments.length+arr.length));
    function add(att){setAttachments(function(prev){return prev.length>=3?prev:prev.concat([att]);});}
    arr.forEach(function(file){
      var isPdf=file.type==="application/pdf"||file.name.toLowerCase().endsWith(".pdf");
      if(isPdf){
        var reader=new FileReader();
        reader.onload=function(ev){
          var data=ev.target.result.split(",")[1]||"";
          if(data.length>budget){setError("Plik \u201e"+file.name+"\u201d jest za du\u017cy dla asystenta (max ok. "+Math.round(budget*0.75/1024)+" KB). Wy\u015blij go jako zdj\u0119cie/zrzut ekranu lub zmniejsz PDF.");return;}
          add({name:file.name,mediaType:"application/pdf",fileType:"pdf",data:data});
        };
        reader.readAsDataURL(file);
      }else{
        compressImage(file,budget,function(data){
          if(!data){setError("Nie uda\u0142o si\u0119 przetworzy\u0107 pliku \u201e"+file.name+"\u201d lub jest za du\u017cy. Spr\u00f3buj mniejszy obraz.");return;}
          add({name:file.name,mediaType:"image/jpeg",fileType:"image",data:data});
        });
      }
    });
  }
  function onDrop(e){e.preventDefault();handleFiles(e.dataTransfer.files);}
  function removeAtt(i){setAttachments(function(prev){return prev.filter(function(_,idx){return idx!==i;});});}

  // \u2500\u2500 ZAPIS KLIENTA \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function doSave(){
    if(!lastParsed)return;
    setSaveLoading(true);setError(null);
    var name=(lastParsed.clientName&&lastParsed.clientName!=="Nowy klient"&&lastParsed.clientName!=="Klient")?lastParsed.clientName:window.prompt("Imię i nazwisko klienta:","") ||"Nowy klient AI";
    var now=Date.now();
    var rooms=(lastParsed.rooms||[]).map(function(r,ri){
      var roomName=r.name||"Pokój "+(ri+1);
      var roomLow=roomName.toLowerCase();
      var roomImg=roomLow.indexOf("salon")>=0?IMG_ROOM_SALON
        :roomLow.indexOf("sypial")>=0?IMG_ROOM_SYPIALNIA
        :roomLow.indexOf("kuchn")>=0?IMG_ROOM_KUCHNIA
        :roomLow.indexOf("gabinet")>=0?IMG_ROOM_GABINET
        :IMG_ROOM_SALON;
      return{
        id:now+ri,
        name:roomName,
        img:roomImg,
        windows:(r.windows||[]).map(function(w,wi){
          // Wyczysc produkty - tylko pola ktore aplikacja rozumie
          var prods=(w.products||[]).map(function(prod,pi){
            var clean={id:now+ri*1000+wi*100+pi,type:prod.type};
            if(prod.par)clean.par=prod.par;
            if(prod.c)clean.c=prod.c;
            if(prod.fabName){
              clean.fabName=prod.fabName;
              var fabObjEff=getFabricEffective(prod.fabName);
              if(fabObjEff){clean.fabP=fabObjEff.brutto;clean.fabW=fabObjEff.width||0;}
            }
            if(prod.variant)clean.variant=prod.variant;
            return clean;
          });
          return{id:now+ri*100+wi,name:w.name||"Okno "+(wi+1),products:prods};
        })
      };
    });
    sbApi.addClientFull({name:name,addr:lastParsed.addr||"",phone:"",email:"",rooms:rooms})
    .then(function(res){
      var cl=res&&res[0]?res[0]:null;
      if(cl){
        setSaved(true);setSavedClient(cl);
        p.setClients&&p.setClients(function(prev){return[cl].concat(prev);});
        setSaveLoading(false);
        setMessages(function(prev){return prev.concat([{role:"assistant",text:"\u2713 Klient \u201e"+cl.name+"\u201d zosta\u0142 zapisany w aplikacji. Mo\u017cesz przej\u015b\u0107 do jego karty lub kontynuowa\u0107 rozmow\u0119."}]);});
      }else{
        setError("B\u0142\u0105d zapisu do bazy");setSaveLoading(false);
      }
    }).catch(function(e){setError(e.message);setSaveLoading(false);});
  }

  function goToClient(){
    if(!savedClient)return;
    p.setCurClientId&&p.setCurClientId(savedClient.id);
    p.setScreen&&p.setScreen("rooms");
    p.onClose();
  }

  // \u2500\u2500 RENDER BABELKI WYCENY \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function renderCalcResult(cr){
    if(!cr)return null;
    return ce("div",{style:{marginTop:8,background:"var(--bg)",borderRadius:10,border:"1px solid var(--bd2)",overflow:"hidden",fontSize:12}},
      cr.rooms.map(function(room,ri){
        return ce("div",{key:ri},
          cr.rooms.length>1?ce("div",{style:{padding:"6px 12px 2px",fontSize:11,fontWeight:700,color:"var(--t2)",textTransform:"uppercase",letterSpacing:"0.06em",borderTop:ri>0?"1px solid var(--bd3)":"none"}},room.name):null,
          room.windows.map(function(win,wi){
            return ce("div",{key:wi,style:{padding:"4px 12px 8px"}},
              (cr.rooms.length>1||room.windows.length>1)?ce("div",{style:{fontSize:11,color:"var(--t3)",marginBottom:3}},win.name):null,
              win.products.map(function(prod,pi){
                return ce("div",{key:pi,style:{display:"flex",justifyContent:"space-between",gap:8,padding:"4px 0",borderBottom:"0.5px solid var(--bd3)"}},
                  ce("div",{style:{flex:1,color:"var(--t1)"}},
                    (pi+1)+". "+prod.label,
                    prod.warn?ce("span",{style:{color:"var(--amber)",marginLeft:4}},"\u26a0\ufe0f "+prod.warn):null
                  ),
                  ce("div",{style:{fontWeight:700,color:"var(--t1)",flexShrink:0}},prod.price>0?roundTo10(prod.price)+" z\u0142":"\u2013")
                );
              })
            );
          })
        );
      }),
    );
  }

  // RENDER QUIZU
  function renderQuiz(questions,msgIdx){
    if(!questions||!questions.length)return null;
    var isLast=msgIdx===messages.length-1;
    var prefix="q"+msgIdx+"_";
    function handleSend(){
      var parts=questions.map(function(q,qi){
        var key=prefix+qi;
        var val=(quizAnswers[key]||"").trim();
        return q.label+": "+(val||"(brak)");
      });
      var combined=parts.join("\n");
      setInputText("");
      var next=Object.assign({},quizAnswers);
      questions.forEach(function(_,qi){delete next[prefix+qi];});
      setQuizAnswers(next);
      var userMsg={role:"user",text:combined};
      var newMessages=messages.concat([userMsg]);
      setMessages(newMessages);
      setLoading(true);setError(null);
      var apiMessages=newMessages.filter(function(m){return !m._greeting;}).map(function(m){
        if(m.role==="user")return{role:"user",content:m.text||" "};
        return{role:"assistant",content:m.rawText||m.text||" "};
      });
      fetch("/api/claude",{
        method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+(getAccessToken()||"")},
        body:JSON.stringify({model:"claude-sonnet-5",system:buildSystemPrompt(),messages:apiMessages,max_tokens:3000})
      }).then(function(r){return r.text().then(function(t){try{return JSON.parse(t);}catch(e){return{error:{message:r.status===504?"Asystent odpowiada zbyt d\u0142ugo \u2014 spr\u00f3buj ponownie lub skr\u00f3\u0107 wiadomo\u015b\u0107.":"B\u0142\u0105d serwera AI ("+r.status+"). Spr\u00f3buj ponownie."}};}});}).then(function(d){
        if(d.error){setError(d.error.message||"B\u0142\u0105d API");setLoading(false);return;}
        var textBlock=d.content&&d.content.filter(function(b){return b.type==="text";})[0];var raw=textBlock?textBlock.text:"";
        var resp=parseAIResponse(raw);
        var aMsg={role:"assistant",text:resp.chatText,rawText:raw,calcResult:resp.calcResult,questions:resp.questions||null};
        setMessages(function(prev){return prev.concat([aMsg]);});
        if(resp.parsed){setLastParsed(resp.parsed);setLastCalc(resp.calcResult);setSaved(false);}
        setLoading(false);
      }).catch(function(e){setError(e.message||"B\u0142\u0105d po\u0142\u0105czenia");setLoading(false);});
    }
    return ce("div",{style:{marginTop:8,background:"var(--bg)",border:"1.5px solid var(--bd2)",borderRadius:12,overflow:"hidden",maxWidth:"85%"}},
      questions.map(function(q,qi){
        var key=prefix+qi;
        return ce("div",{key:qi,style:{padding:"10px 14px",borderBottom:qi<questions.length-1?"1px solid var(--bd3)":"none"}},
          ce("div",{style:{fontSize:11,fontWeight:700,color:"var(--t2)",marginBottom:5,textTransform:"uppercase",letterSpacing:"0.04em"}},q.label),
          ce("input",{
            type:"text",
            placeholder:q.placeholder||"",
            value:quizAnswers[key]||"",
            disabled:!isLast||loading,
            onChange:function(ev){
              var v=ev.target.value;
              var ki=key;
              setQuizAnswers(function(prev){var n=Object.assign({},prev);n[ki]=v;return n;});
            },
            onKeyDown:function(ev){if(ev.key==="Enter"){ev.preventDefault();handleSend();}},
            style:{
              width:"100%",boxSizing:"border-box",
              padding:"7px 10px",borderRadius:7,
              border:"1.5px solid var(--bd2)",
              background:"var(--bg2)",color:"var(--t1)",
              fontSize:13,outline:"none",
              opacity:(!isLast||loading)?0.5:1
            }
          })
        );
      }),
      isLast&&!loading?ce("div",{style:{padding:"8px 14px",background:"var(--bg2)",borderTop:"1px solid var(--bd3)"}},
        ce("button",{
          onClick:handleSend,
          style:{width:"100%",padding:"9px",borderRadius:8,border:"none",
            background:"var(--t1)",color:"var(--bg)",fontWeight:700,fontSize:13,cursor:"pointer"}
        },"Wy\u015blij \u2192")
      ):null
    );
  }

  // \u2500\u2500 RENDER POJEDYNCZEJ WIADOMOSCI \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  function renderMessage(msg,idx){
    var isUser=msg.role==="user";
    return ce("div",{key:idx,style:{display:"flex",flexDirection:"column",alignItems:isUser?"flex-end":"flex-start",gap:4,marginBottom:14}},
      msg.attachments&&msg.attachments.length>0
        ?ce("div",{style:{display:"flex",gap:6,flexWrap:"wrap",justifyContent:"flex-end",marginBottom:4}},
            msg.attachments.map(function(att,ai){
              if(att.fileType==="pdf"){
                return ce("div",{key:ai,style:{width:60,height:60,borderRadius:8,border:"1px solid var(--bd2)",background:"var(--bg2)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2}},
                  ce("span",{style:{fontSize:22}},"\uD83D\uDCC4"),
                  ce("span",{style:{fontSize:9,color:"var(--t3)",textAlign:"center",overflow:"hidden",maxWidth:52,textOverflow:"ellipsis",whiteSpace:"nowrap"}},"PDF")
                );
              }
              return ce("img",{key:ai,src:"data:"+att.mediaType+";base64,"+att.data,style:{width:60,height:60,objectFit:"cover",borderRadius:8,border:"1px solid var(--bd2)"}});
            })
          )
        :null,
      msg.text?ce("div",{style:{
        maxWidth:"85%",padding:"10px 14px",
        borderRadius:isUser?"16px 16px 4px 16px":"16px 16px 16px 4px",
        background:isUser?"var(--t1)":"var(--bg2)",
        color:isUser?"var(--bg)":"var(--t1)",
        fontSize:13,lineHeight:1.6,whiteSpace:"pre-wrap",
        border:isUser?"none":"1px solid var(--bd2)"
      }},msg.text):null,
      msg.calcResult?renderCalcResult(msg.calcResult):null,
      msg.questions?renderQuiz(msg.questions,idx):null
    );
  }

  var canSend=!loading&&(inputText.trim().length>0||attachments.length>0);

  // \u2500\u2500 RENDER \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
  return ce("div",{
    style:{position:"fixed",inset:0,background:"rgba(0,0,0,0.6)",zIndex:1000,display:"flex",alignItems:"flex-start",justifyContent:"flex-end"},
    onClick:function(e){if(e.target===e.currentTarget)p.onClose();}
  },
  ce("div",{style:{background:"var(--bg)",width:"100%",maxWidth:620,height:"100vh",display:"flex",flexDirection:"column",boxShadow:"-4px 0 40px rgba(0,0,0,0.25)"}},

    // HEADER
    ce("div",{style:{padding:"14px 18px",borderBottom:"1px solid var(--bd2)",display:"flex",alignItems:"center",gap:10,background:"var(--bg2)",flexShrink:0}},
      ce("div",{style:{width:34,height:34,borderRadius:"50%",background:"linear-gradient(135deg,#1a1a18,#3a3a38)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16}},"\uD83E\uDD16"),
      ce("div",{style:{flex:1}},
        ce("div",{style:{fontSize:14,fontWeight:700,color:"var(--t1)"}},"Asystent Wyceny AI"),
        ce("div",{style:{fontSize:11,color:"var(--t3)",marginTop:1}},"Opisz zapytanie \u2013 zapytam o brakuj\u0105ce dane i wylicz\u0119 wycen\u0119")
      ),
      lastCalc&&!saved
        ?ce("button",{onClick:doSave,disabled:saveLoading,
            style:{padding:"6px 12px",borderRadius:8,border:"none",background:"var(--t1)",color:"var(--bg)",fontSize:12,fontWeight:600,cursor:saveLoading?"wait":"pointer",flexShrink:0,whiteSpace:"nowrap"}
          },saveLoading?"\u23F3 Zapisuj\u0119...":"\uD83D\uDCBE Zapisz klienta")
        :null,
      saved&&savedClient
        ?ce("button",{onClick:goToClient,
            style:{padding:"6px 12px",borderRadius:8,border:"none",background:"#15803d",color:"#fff",fontSize:12,fontWeight:600,cursor:"pointer",flexShrink:0,whiteSpace:"nowrap"}
          },"\u2192 Przejd\u017A do wyceny")
        :null,
      ce("button",{onClick:p.onClose,style:{border:"none",background:"none",cursor:"pointer",fontSize:22,color:"var(--t3)",padding:"4px 6px",flexShrink:0}},"\u00D7")
    ),

    // OBSZAR CZATU
    ce("div",{style:{flex:1,overflowY:"auto",padding:"16px 18px",display:"flex",flexDirection:"column"}},
      messages.length===0
        ?ce("div",{style:{display:"flex",flexDirection:"column",alignItems:"flex-start",marginBottom:14}},
            ce("div",{style:{maxWidth:"85%",padding:"10px 14px",borderRadius:"16px 16px 16px 4px",background:"var(--bg2)",color:"var(--t1)",fontSize:13,lineHeight:1.6,border:"1px solid var(--bd2)"}},
              "Jestem Twoim Asystentem AI \u2014 wklej mail od klienta, opisz zapytanie b\u0105d\u017a wklej rzut, ja przygotuję klienta w aplikacji. Zadam pytania o brakuj\u0105ce dane, je\u015bli b\u0119dzie taka potrzeba."
            )
          )
        :null,
      messages.map(renderMessage),
      loading?ce("div",{style:{display:"flex",alignItems:"flex-start",marginBottom:12}},
          ce("div",{style:{padding:"10px 14px",borderRadius:"16px 16px 16px 4px",background:"var(--bg2)",border:"1px solid var(--bd2)"}},DOTS)
        ):null,
      error?ce("div",{style:{padding:"10px 14px",background:"var(--red-l)",border:"1px solid var(--red-border)",borderRadius:10,fontSize:12,color:"var(--red)",margin:"0 0 12px",whiteSpace:"pre-wrap"}},"\u26A0\uFE0F "+error):null,
      ce("div",{ref:bottomRef})
    ),

    // STOPKA: INPUT
    ce("div",{style:{flexShrink:0,borderTop:"1px solid var(--bd2)",background:"var(--bg2)",padding:"10px 14px",display:"flex",flexDirection:"column",gap:8}},
      attachments.length>0
        ?ce("div",{style:{display:"flex",gap:8,flexWrap:"wrap"}},
            attachments.map(function(att,i){
              return ce("div",{key:i,style:{position:"relative"}},
                att.fileType==="pdf"
                  ?ce("div",{style:{width:48,height:48,borderRadius:8,border:"1px solid var(--bd2)",background:"var(--bg2)",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2}},
                      ce("span",{style:{fontSize:20}},"\uD83D\uDCC4"),
                      ce("span",{style:{fontSize:8,color:"var(--t3)",maxWidth:44,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",textAlign:"center"}},att.name)
                    )
                  :ce("img",{src:"data:"+att.mediaType+";base64,"+att.data,style:{width:48,height:48,objectFit:"cover",borderRadius:8,border:"1px solid var(--bd2)"}}),
                ce("button",{onClick:function(){removeAtt(i);},
                  style:{position:"absolute",top:-6,right:-6,width:18,height:18,borderRadius:"50%",border:"none",background:"var(--t1)",color:"var(--bg)",cursor:"pointer",fontSize:11,lineHeight:"18px",textAlign:"center",padding:0}
                },"\u00D7")
              );
            })
          )
        :null,
      ce("div",{style:{display:"flex",gap:8,alignItems:"flex-end"}},
        ce("button",{
          onClick:function(){fileRef.current&&fileRef.current.click();},
          disabled:attachments.length>=3,
          title:"Do\u0142\u0105cz zdj\u0119cie lub PDF",
          style:{padding:"9px 10px",borderRadius:10,border:"1.5px solid var(--bd2)",background:"var(--bg)",color:attachments.length>=3?"var(--t3)":"var(--t2)",cursor:attachments.length>=3?"not-allowed":"pointer",fontSize:16,flexShrink:0,alignSelf:"flex-end"}
        },"\uD83D\uDDBC\uFE0F"),
        ce("input",{ref:fileRef,type:"file",accept:"image/*,application/pdf,.pdf",multiple:true,style:{display:"none"},onChange:function(ev){handleFiles(ev.target.files);ev.target.value="";}}),
        ce("textarea",{
          value:inputText,
          onChange:function(ev){setInputText(ev.target.value);},
          onKeyDown:function(ev){if(ev.key==="Enter"&&!ev.shiftKey){ev.preventDefault();sendMessage();}},
          placeholder:"Napisz wiadomo\u015b\u0107... (Enter = wy\u015blij, Shift+Enter = nowa linia)",
          rows:2,
          style:{flex:1,padding:"9px 12px",fontSize:13,border:"1.5px solid var(--bd2)",borderRadius:10,background:"var(--bg)",color:"var(--t1)",fontFamily:"inherit",lineHeight:1.5,outline:"none",resize:"none",boxSizing:"border-box"}
        }),
        ce("button",{
          onClick:sendMessage,disabled:!canSend,
          style:{padding:"9px 14px",borderRadius:10,border:"none",background:canSend?"var(--t1)":"var(--bd2)",color:canSend?"var(--bg)":"var(--t3)",fontSize:16,cursor:canSend?"pointer":"not-allowed",flexShrink:0,alignSelf:"flex-end"}
        },loading?"\u23F3":"\u2191")
      )
    )
  ));
}

function roomBaseName(room){
  var n=room.variantBaseName||room.name||'';
  return n.replace(/ — Wariant [A-Z\.]+$/,'').replace(/ — Wariant [A-Z\.]+$/,'');
}

function sortRoomsWithVariants(rooms){
  var seen={};var sorted=[];
  (rooms||[]).forEach(function(room){
    if(room.variantGroup){
      if(!seen[room.variantGroup]){
        seen[room.variantGroup]=true;
        var grp=(rooms||[]).filter(function(r){return r.variantGroup===room.variantGroup;});
        grp.sort(function(a,b){return(a.variantLabel||"").localeCompare(b.variantLabel||"");});
        grp.forEach(function(r){sorted.push(r);});
      }
    } else {
      sorted.push(room);
    }
  });
  return sorted;
}

// -- MODAL WYCENA UPROSZCZONA -- WYBOR OKIEN

export const CHANGELOG = [
    {
      version:"v1.2.0",
      date:"2026-04-23",
      notes:[
        "Roleta Shadow: opcja strona silnika (lewo/prawo) przy napędzie elektrycznym",
        "Roleta Shadow: opcja strona obsługi (lewo/prawo) przy wersji manualnej",
        "Poprawka: etykieta „TYP PRODUKTU” nie jest już przycinana przez zaokrąglenie ramki"
      ]
    },
    {
      version:"v1.1.0",
      date:"2026-04-22",
      notes:[
        "Nowy typ produktu: Roleta Shadow (grupy cenowe C/D/E, obciążniki, maskownice, napędy Somfy)",
        "Warianty wyceny — możliwość tworzenia wariantów okna (A/B/C…) do porównania opcji",
        "Wycena uproszczona: osobne PDF dla każdego wariantu",
        "Wycena uproszczona: liczba mnoga nazw produktów + info o marszczeniu i Flex/Wave",
        "Nagłówek karty produktu: kolor tła wyróżniający sekcje przy przewijaniu",
        "Roleta rzymska: napęd elektryczny — wybor producenta (Somfy / Premium Line) z cennikiem",
        "Szyna KS i Karnisz elektryczny: pole ilości sztuk (mnożnik ceny)",
        "Szyna KS i Karnisz elektryczny: pole głębokości łuku (widoczne w zamówieniu)",
        "Karnisz elektryczny: strona silnika (lewo/prawo) i typ (kurtyna/lewostronny/prawostronny)",
        "Roleta → przemianowana na Roleta rzymska",
        "Wykończenie: taśma obciążająca → Ołowianka",
        "Zamówienie tkanin: osobny PDF na każdego producenta, kolumna Kolor"
      ]
    },
    {
      version:"v1.0.0",
      date:"2026-04-16",
      notes:[
        "Pierwsza stabilna wersja produkcyjna",
        "Zarządzanie klientami, pokojami i oknami z zapisem w Supabase",
        "Cztery typy PDF: Wycena, Wycena uproszczona, Zamówienie tkaniny, Zlecenie do szwalni",
        "System prowizji (Polecenie %) skalujący ceny jednostkowe",
        "Obsługa żaluzji (aluminium, bamboo, basswood), rolet i zasłon",
        "Asystent AI do generowania wycen z opisu słownego",
        "Potwierdzenia przed usunięciem danych (klient, pokój, okno, produkt)",
        "Kategoria produktu „Inny” z polem nazwy i ceny ręcznej",
        "Cennik automatyki (Somfy / Premium Line) dla rolet"
      ]
    }
  ];

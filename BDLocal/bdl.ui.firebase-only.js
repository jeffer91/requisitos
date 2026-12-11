/* =========================================================
Nombre completo: bdl.ui.firebase-only.js
Ruta: /BDLocal/bdl.ui.firebase-only.js
Función:
- La institución usa SOLO Firebase como base externa.
- Ocultar de la interfaz todo lo de Google Sheets y Supabase
  (menú, secciones, tarjetas, columnas, opciones y textos).
- No borra ni desactiva el código de esas integraciones: si algún día se
  necesitan, basta con quitar este archivo de bl2.html.
========================================================= */
(function(window,document){
  "use strict";

  var HIDDEN=["google","supabase","sheets"];
  var HIDE_ATTR="data-firebase-only-hidden";
  var LABEL=/^(pendientes\s+)?(google( sheets)?|sheets|supabase|apps\s*script)$/i;
  var PHRASES=[
    [/Firebase,\s*Supabase y Google Sheets/g,"Firebase"],
    [/Google Sheets,\s*Firebase y Supabase/g,"Firebase"],
    [/Firebase,\s*Supabase y Google/g,"Firebase"],
    [/Google Sheets,\s*Firebase/g,"Firebase"],
    [/Firebase y Supabase/g,"Firebase"]
  ];

  function text(node){return String(node&&node.textContent||"").replace(/\s+/g," ").trim();}
  function hide(node){if(node&&node.getAttribute&&node.getAttribute(HIDE_ATTR)!=="1"){node.setAttribute(HIDE_ATTR,"1");node.style.setProperty("display","none","important");}}

  function css(){
    if(document.getElementById("bdl-firebase-only-style"))return;
    var selectors=[];
    HIDDEN.forEach(function(key){
      selectors.push('[data-bl2-section-target="'+key+'"]','[data-bl2-section="'+key+'"]','[data-connection-key="'+key+'"]',
        '[data-target="'+key+'"]','[data-provider="'+key+'"]','.bdlc-connection-'+key);
    });
    selectors.push("#bl2-btn-sync-google","#bl2-btn-push-google","#bl2-btn-push-supabase","#bl2-btn-pull-sheets","#bl2-btn-pull-sheets-all","#bl2-btn-clean-sheets-duplicates");
    var style=document.createElement("style");
    style.id="bdl-firebase-only-style";
    style.textContent=selectors.join(",")+"{display:none!important}";
    (document.head||document.documentElement).appendChild(style);
  }

  // Tarjetas cuyo título o etiqueta principal es Google/Sheets/Supabase.
  function hideCards(root){
    Array.prototype.forEach.call(root.querySelectorAll("article, .bdlc-card, .cde-provider-row, .cde-usage-card"),function(card){
      var head=card.querySelector(":scope > span, :scope > h3, :scope > strong, :scope > div > h3, :scope > div > strong, :scope > header h3");
      if(head&&LABEL.test(text(head))){hide(card);return;}
      // Primer título de la tarjeta, aunque esté más adentro (p. ej. tarjetas de Consumo).
      var title=card.querySelector("h2, h3, h4");
      if(title&&LABEL.test(text(title))&&!card.querySelector("article")){hide(card);return;}
      var strong=card.querySelector(":scope > strong");
      if(strong&&/^sheets y supabase$/i.test(text(strong)))hide(card);
    });
  }

  // Columnas de tablas con encabezado Google/Supabase.
  function hideColumns(root){
    Array.prototype.forEach.call(root.querySelectorAll("table"),function(table){
      var heads=table.querySelectorAll("thead th, tr:first-child th");
      Array.prototype.forEach.call(heads,function(th,index){
        if(!LABEL.test(text(th)))return;
        hide(th);
        Array.prototype.forEach.call(table.querySelectorAll("tbody tr"),function(row){hide(row.children[index]);});
      });
    });
  }

  function hideOptions(root){
    Array.prototype.forEach.call(root.querySelectorAll("option"),function(option){
      if(HIDDEN.indexOf(String(option.value).toLowerCase())>=0||LABEL.test(text(option))){option.hidden=true;option.disabled=true;}
    });
  }

  function fixTexts(root){
    var walker=document.createTreeWalker(root,window.NodeFilter.SHOW_TEXT,null);
    var node;
    while((node=walker.nextNode())){
      var value=node.nodeValue;
      if(!/supabase|sheets/i.test(value))continue;
      if(node.parentNode&&/^(SCRIPT|STYLE)$/.test(node.parentNode.nodeName))continue;
      var next=value;
      PHRASES.forEach(function(pair){next=next.replace(pair[0],pair[1]);});
      if(next!==value)node.nodeValue=next;
    }
  }

  // Si la última sección abierta era Google o Supabase, volver al resumen.
  function leaveHiddenSection(){
    var active=document.querySelector("[data-bl2-section].is-active");
    var key=active&&active.getAttribute("data-bl2-section");
    if(HIDDEN.indexOf(key)<0)return;
    var home=document.querySelector('[data-bl2-section-target="resumen"]');
    if(home)home.click();
  }

  var scheduled=false;
  function sweep(){
    scheduled=false;
    var root=document.body;if(!root)return;
    css();hideCards(root);hideColumns(root);hideOptions(root);fixTexts(root);leaveHiddenSection();
  }
  function schedule(){if(!scheduled){scheduled=true;window.setTimeout(sweep,60);}}

  css();
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",sweep);else sweep();
  try{
    new window.MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true,characterData:true});
  }catch(error){}
  window.BDLFirebaseOnlyUI={version:"1.0.0",hidden:HIDDEN.slice(),sweep:sweep};
})(window,document);

/* =========================================================
Nombre completo: carga.firebase-download.js
Ruta: /Carga/carga.firebase-download.js
Función:
- Botón "Bajar de Firebase": un clic, todo automático. Lee toda la base,
  la reparte en BDLocal y refresca las pantallas.
- Botón "Cargar TXT de base-scan": importa el respaldo descargado con la
  otra aplicación, con el mismo reparto y sin conexión.
Se apoya en /BDLocal/firebase/bdl.firebase.full-download.js.
========================================================= */
(function(window,document){
  "use strict";

  function byId(id){return document.getElementById(id);}
  function api(){return window.RequisitosFirebaseFullDownload||null;}
  function text(value){return String(value==null?"":value).trim();}

  function setState(label,kind){
    var chip=byId("cargaBajarEstado");
    if(!chip)return;
    chip.textContent=label;
    chip.className="carga-chip"+(kind?" is-"+kind:"");
  }
  function setMessage(message,kind){
    var box=byId("cargaBajarMensaje");
    if(!box)return;
    box.textContent=message;
    box.className="carga-firebase-message carga-download-message"+(kind?" is-"+kind:"");
  }
  function setBusy(busy){
    ["cargaBtnBajarFirebase","cargaBtnSubirRespaldo"].forEach(function(id){var b=byId(id);if(b)b.disabled=!!busy;});
    var bar=byId("cargaBajarProgreso");
    if(bar){bar.hidden=!busy;if(busy)bar.value=0;}
  }
  function onProgress(info){
    var bar=byId("cargaBajarProgreso");
    if(bar)bar.value=Number(info&&info.percent||0);
    setMessage(text(info&&info.message),"");
    setState((info&&info.percent||0)+"%","warn");
  }
  function finish(summary,title){
    var detail=api()&&typeof api().describe==="function"?api().describe(summary):"";
    var r=summary&&summary.import||{};
    var warn=summary&&summary.partial||Number(r.skippedCount||0)>0||Number(r.conflicts||0)>0;
    setState(warn?"Terminado con avisos":"Terminado",warn?"warn":"ok");
    setMessage(title+"\n"+detail,warn?"warn":"ok");
  }
  function fail(error){
    setState("Error","danger");
    setMessage("No se completó: "+text(error&&error.message||error)+"\nNo se modificó Firebase. Puedes volver a intentarlo; no se duplica información.","danger");
  }
  function run(work,title){
    if(!api()){fail(new Error("El módulo de descarga no está disponible. Recarga la pantalla."));return Promise.resolve();}
    setBusy(true);setState("0%","warn");
    return work().then(function(summary){finish(summary,title);return summary;})
      .catch(fail)
      .finally(function(){setBusy(false);});
  }

  function bind(){
    var download=byId("cargaBtnBajarFirebase");
    var upload=byId("cargaBtnSubirRespaldo");
    var input=byId("cargaInputRespaldo");
    if(download&&!download.__bound){
      download.__bound=true;
      download.addEventListener("click",function(){
        run(function(){return api().downloadAll({onProgress:onProgress});},"Información de Firebase cargada en el sistema.");
      });
    }
    if(upload&&input&&!upload.__bound){
      upload.__bound=true;
      upload.addEventListener("click",function(){input.value="";input.click();});
      input.addEventListener("change",function(){
        var file=input.files&&input.files[0];
        if(!file)return;
        run(function(){return api().importFile(file,{onProgress:onProgress});},"Respaldo "+text(file.name)+" cargado en el sistema.");
      });
    }
  }

  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",bind);else bind();
  window.CargaFirebaseDownload={bind:bind,version:"1.0.0"};
})(window,document);

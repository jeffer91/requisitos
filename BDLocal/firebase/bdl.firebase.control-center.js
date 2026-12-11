/* =========================================================
Nombre completo: bdl.firebase.control-center.js
Ruta: /BDLocal/firebase/bdl.firebase.control-center.js
Función:
- Conectar los controles Firebase del Centro BDLocal con el motor V2.
- Descargar manualmente el período activo con un presupuesto máximo de lectura.
- Limitar la descarga de todos los períodos para proteger la cuota gratuita.
- Mostrar estado, lecturas, escrituras, cursores y conflictos abiertos.
- No iniciar consultas o escrituras automáticamente.
========================================================= */
(function(window,document){
  "use strict";

  var VERSION="1.4.0-full-download";
  var FLAG="__firebaseV2ControlCenterBound";
  var PERIOD_PAGE_SIZE=150;
  var PERIOD_MAX_PAGES=50;
  var PERIOD_READ_BUDGET=4500;
  var ALL_PERIODS_READ_BUDGET=9000;
  var running=false;
  var refreshTimer=null;

  function text(value){return String(value==null?"":value).trim();}
  function byId(id){return document.getElementById(id);}
  function now(){return new Date().toISOString();}
  function clone(value){try{return JSON.parse(JSON.stringify(value));}catch(error){return value;}}
  function esc(value){return text(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;").replace(/'/g,"&#039;");}
  function engine(){return window.RequisitosFirebaseSyncEngine||null;}
  function repository(){return window.RequisitosFirebaseRepository||null;}
  function conflicts(){return window.BDLRepoConflictos||null;}
  function core(){return window.BL2Core||null;}

  function selectedPeriod(){
    try{
      if(window.RequisitosPeriodoGlobal&&typeof window.RequisitosPeriodoGlobal.get==="function"){
        var globalPeriod=window.RequisitosPeriodoGlobal.get();
        if(globalPeriod&&text(globalPeriod.id)){return {id:text(globalPeriod.id),label:text(globalPeriod.label||globalPeriod.id)};}
      }
    }catch(error){}
    try{
      if(window.BL2App&&typeof window.BL2App.getSelectedPeriod==="function"){
        var selected=window.BL2App.getSelectedPeriod();
        if(selected&&text(selected.id)){return {id:text(selected.id),label:text(selected.label||selected.id)};}
      }
    }catch(error2){}
    var select=byId("bl2-period-select");
    var id=text(select&&select.value);
    var option=select&&select.selectedOptions&&select.selectedOptions[0];
    return id?{id:id,label:text(option&&option.textContent||id)}:null;
  }

  function waitReady(timeoutMs){
    timeoutMs=Math.max(1000,Number(timeoutMs||10000));
    var started=Date.now();
    return new Promise(function(resolve,reject){
      (function check(){
        if(engine()&&repository()&&conflicts()){resolve(true);return;}
        if(window.BDLOutboxBridge&&typeof window.BDLOutboxBridge.loadSharedArchitecture==="function"){
          window.BDLOutboxBridge.loadSharedArchitecture().catch(function(){});
        }
        if(Date.now()-started>=timeoutMs){reject(new Error("La arquitectura Firebase V2 no terminó de cargar."));return;}
        window.setTimeout(check,80);
      })();
    });
  }

  function log(message,level){
    var box=byId("bl2-log");
    if(box){
      var item=document.createElement("div");
      item.className="bl2-log-item "+(level?"is-"+level:"");
      item.innerHTML="<strong>Firebase V2</strong><span>"+esc(message)+"</span>";
      box.insertBefore(item,box.firstChild);
    }
    try{
      if(core()&&typeof core().log==="function"){
        core().log(level==="error"?"ERROR":level==="warn"?"WARN":"INFO",message,{source:"firebase_control_center"}).catch(function(){});
      }
    }catch(error){}
  }

  function progress(percent,detail){
    try{
      window.dispatchEvent(new CustomEvent("bl2:sync-progress",{detail:{
        target:"Firebase",percent:Math.max(0,Math.min(100,Number(percent||0))),detail:text(detail),at:now()
      }}));
    }catch(error){}
  }

  function ensurePanel(){
    var status=byId("bl2-firebase-status");
    var card=status&&status.closest?status.closest(".bdlc-connection-card"):null;
    if(!card){return null;}

    var title=card.querySelector("h3");
    var copy=card.querySelector(".bdlc-connection-head p");
    if(title){title.textContent="Firebase · base oficial";}
    if(copy){copy.textContent="Fuente oficial; BDLocal conserva una copia rápida y sin conexión.";}

    if(!byId("bl2-firebase-v2-detail")){
      var detail=document.createElement("div");
      detail.id="bl2-firebase-v2-detail";
      detail.className="bdlc-card-grid two";
      detail.innerHTML=
        '<article class="bdlc-card bdlc-kpi-card"><span>Última operación</span><strong id="bl2-firebase-last-sync">Sin ejecutar</strong><small id="bl2-firebase-last-mode">Solo manual</small></article>'+ 
        '<article class="bdlc-card bdlc-kpi-card"><span>Conflictos abiertos</span><strong id="bl2-firebase-conflict-count">0</strong><small>No se sobrescriben automáticamente</small></article>'+ 
        '<article class="bdlc-card bdlc-kpi-card"><span>Documentos leídos</span><strong id="bl2-firebase-read-count">0</strong><small id="bl2-firebase-query-count">0 consultas</small></article>'+ 
        '<article class="bdlc-card bdlc-kpi-card"><span>Documentos escritos</span><strong id="bl2-firebase-write-count">0</strong><small id="bl2-firebase-engine-version">Motor V2</small></article>';
      var actions=card.querySelector(".bdlc-actions");
      if(actions){card.insertBefore(detail,actions);}else{card.appendChild(detail);}
    }

    if(!byId("bl2-firebase-conflicts-list")){
      var conflictsBox=document.createElement("div");
      conflictsBox.id="bl2-firebase-conflicts-list";
      conflictsBox.className="bdlc-placeholder";
      conflictsBox.innerHTML="<strong>Conflictos</strong><span>No existen conflictos abiertos.</span>";
      card.appendChild(conflictsBox);
    }

    var actionsBox=card.querySelector(".bdlc-actions");
    if(actionsBox&&!byId("bl2-btn-pull-firebase-full-period")){
      var full=document.createElement("button");
      full.id="bl2-btn-pull-firebase-full-period";
      full.className="bdlc-button subtle";
      full.type="button";
      full.textContent="Descargar período completo";
      actionsBox.appendChild(full);
    }

    var configButton=byId("bl2-btn-fetch-firebase-config");
    if(configButton){configButton.textContent="Actualizar estado";}
    var footer=document.querySelector(".bdlc-sidebar-footer");
    if(footer){footer.innerHTML="<span></span>Firebase oficial · BDLocal caché";}
    return card;
  }

  function replaceControl(id,handler){
    var current=byId(id);
    if(!current){return null;}
    var button=current.cloneNode(true);
    current.parentNode.replaceChild(button,current);
    button.__singleSafePullBound=true;
    button.__firebaseV2ControlBound=true;
    button.setAttribute("data-cloud-pull-owner","firebase-v2");
    button.addEventListener("click",function(event){
      event.preventDefault();
      event.stopPropagation();
      Promise.resolve().then(handler).catch(function(error){
        log(error&&error.message?error.message:String(error),"error");
        window.alert(error&&error.message?error.message:String(error));
      });
    },true);
    return button;
  }

  function setBusy(value,label){
    running=!!value;
    ["bl2-btn-pull-firebase","bl2-btn-pull-firebase-all","bl2-btn-pull-firebase-full-period","bl2-btn-fetch-firebase-config","bl2-btn-push-firebase","bl2-simple-recover","bl2-import-firebase-backup","bl2-import-firebase-file"].forEach(function(id){
      var button=byId(id);if(button){button.disabled=running;}
    });
    var status=byId("bl2-firebase-status");
    if(status&&label){status.textContent=label;}
  }

  function totalsOf(result){
    var totals={downloaded:0,written:0,removed:0,conflicts:0,rejected:0,pages:0,periods:0};
    function add(item){
      if(!item){return;}
      if(Array.isArray(item)){item.forEach(add);return;}
      if(item.global){add(item.global);}
      if(item.periods){add(item.periods);}
      if(item.results&&Array.isArray(item.results)){item.results.forEach(add);}
      totals.downloaded+=Number(item.downloaded||0);
      totals.written+=Number(item.written||0);
      totals.removed+=Number(item.removed||0);
      totals.conflicts+=Number(item.conflicts||0);
      totals.rejected+=Number(item.rejected||0);
      totals.pages+=Number(item.pages||0);
      if(item.periodoId&&item.operation==="pull:all"){totals.periods+=1;}
    }
    add(result);
    return totals;
  }

  function notifyResult(title,result){
    var totals=totalsOf(result);
    var message=title+"\n\nDescargados: "+totals.downloaded+
      "\nGuardados: "+totals.written+
      "\nEliminados localmente: "+totals.removed+
      "\nConflictos: "+totals.conflicts+
      "\nRechazados: "+totals.rejected+
      "\nPresupuesto máximo de esta operación: "+(result&&result.readBudget||PERIOD_READ_BUDGET)+" lecturas.";
    window.alert(message);
    log(title+": "+totals.downloaded+" descargados, "+totals.written+" guardados y "+totals.conflicts+" conflictos.",totals.conflicts?"warn":"ok");
  }

  function afterOperation(result,label){
    try{
      window.dispatchEvent(new CustomEvent("bl2:external-pull-finished",{detail:{target:"firebase",summary:clone(result),at:now()}}));
      window.dispatchEvent(new CustomEvent("bdlocal:connections-cache-updated",{detail:{target:"firebase",at:now()}}));
    }catch(error){}
    if(window.BL2App&&typeof window.BL2App.refresh==="function"){
      window.BL2App.refresh({force:true,reason:"firebase-v2-pull"}).catch(function(){});
    }
    return refreshStatus().then(function(){
      if(label){notifyResult(label,result);}
      return result;
    });
  }

  function runPeriod(full){
    if(running){return Promise.reject(new Error("Ya existe una operación Firebase en curso."));}
    var period=selectedPeriod();
    if(!period||!period.id){return Promise.reject(new Error("Seleccione un período."));}
    var action=full?"descargar completamente":"descargar cambios de";
    if(!window.confirm("Firebase V2\n\nSe va a "+action+" "+period.label+".\nPresupuesto máximo: "+PERIOD_READ_BUDGET+" lecturas.\nLos conflictos no se sobrescribirán.\n\n¿Continuar?")){
      return Promise.resolve({ok:true,cancelled:true});
    }
    setBusy(true,full?"Descargando período completo...":"Descargando cambios con límite...");
    progress(10,"Preparando "+period.label+"...");
    return waitReady().then(function(){
      progress(25,"Consultando datos V2 dentro del presupuesto...");
      return engine().pullAll({
        manual:true,
        periodoId:period.id,
        full:full===true,
        limit:PERIOD_PAGE_SIZE,
        maxPages:PERIOD_MAX_PAGES,
        readBudget:{remaining:PERIOD_READ_BUDGET}
      });
    }).then(function(result){
      if(!result||result.ok===false){throw new Error(text(result&&result.message)||"Firebase no completó la descarga.");}
      result.readBudget=PERIOD_READ_BUDGET;
      result.pageSize=PERIOD_PAGE_SIZE;
      result.maxPages=PERIOD_MAX_PAGES;
      if(result.hasMore===true){
        progress(100,"Descarga parcial; hay más registros pendientes.");
        return afterOperation(result,"Descarga parcial: ejecute Traer cambios V2 nuevamente");
      }
      var totals=totalsOf(result);
      progress(100,"Lectura Firebase terminada.");
      return afterOperation(result,totals.conflicts?"Descarga con conflictos locales pendientes":(full?"Descarga del período finalizada":"Descarga incremental finalizada"));
    }).finally(function(){setBusy(false,"Actualizando estado...");});
  }

  function listPeriods(){
    var current=core();
    if(current&&typeof current.getPeriods==="function"){
      return Promise.resolve(current.getPeriods()).then(function(rows){return Array.isArray(rows)?rows:[];});
    }
    if(window.BL2DB&&typeof window.BL2DB.getAll==="function"){
      return window.BL2DB.getAll("periodos");
    }
    return Promise.resolve([]);
  }

  // "Recuperar toda la información": descarga completa y tolerante (igual que base-scan).
  function fullDownload(){return window.RequisitosFirebaseFullDownload&&typeof window.RequisitosFirebaseFullDownload.downloadAll==="function"?window.RequisitosFirebaseFullDownload:null;}
  function runFullDownload(api){
    if(running){return Promise.reject(new Error("Ya existe una operación Firebase en curso."));}
    var hint=byId("bl2-simple-recover-hint");
    setBusy(true,"Bajando toda la información de Firebase...");
    return api.downloadAll({onProgress:function(info){if(hint&&info&&info.message){hint.textContent=info.message;}}}).then(function(summary){
      var message=typeof api.describe==="function"?api.describe(summary):"";
      if(hint){hint.textContent="Descarga terminada. "+message.replace(/\n/g," · ");}
      log("Descarga completa de Firebase terminada. "+message.replace(/\n/g," "),summary&&summary.partial?"warn":"ok");
      return refreshStatus().catch(function(){}).then(function(){
        window.alert("Información de Firebase cargada en el sistema\n\n"+message);
        return summary;
      });
    }).catch(function(error){
      if(hint){hint.textContent="No se completó: "+text(error&&error.message||error)+". No se modificó Firebase; puedes reintentar.";}
      throw error;
    }).finally(function(){setBusy(false,"Actualizando estado...");});
  }
  function runAllPeriods(){
    var api=fullDownload();
    if(api){return runFullDownload(api);}
    return runAllPeriodsLimited();
  }

  // Modo anterior con presupuesto de lecturas; solo se usa si el módulo completo no cargó.
  function runAllPeriodsLimited(){
    if(running){return Promise.reject(new Error("Ya existe una operación Firebase en curso."));}
    if(!window.confirm("Firebase V2\n\nSe recuperarán el catálogo remoto, historial, importaciones y todos los períodos encontrados. No se escribirá en Firebase. Los cambios locales pendientes se conservan. Límite de seguridad: "+ALL_PERIODS_READ_BUDGET+" lecturas de documentos por operación.\n\n¿Continuar?")){
      return Promise.resolve({ok:true,cancelled:true});
    }
    setBusy(true,"Recuperando catálogo de Firebase...");
    progress(5,"Descargando catálogo remoto antes de seleccionar períodos...");
    var summary={ok:true,operation:"pull:all-periods",global:null,periods:[],startedAt:now(),readBudget:ALL_PERIODS_READ_BUDGET};
    var budget={remaining:ALL_PERIODS_READ_BUDGET};
    return waitReady().then(function(){
      return engine().pullAll({manual:true,full:true,entities:["periodos","carreras","estudiantes","historial","importaciones"],limit:PERIOD_PAGE_SIZE,maxPages:PERIOD_MAX_PAGES,readBudget:budget});
    }).then(function(globalResult){
      if(!globalResult||globalResult.ok===false||globalResult.hasMore===true){throw new Error(text(globalResult&&globalResult.message)||"No se pudo descargar el catálogo de Firebase.");}
      summary.global=globalResult;
      return listPeriods();
    }).then(function(periods){
      var seen=Object.create(null);
      periods=(periods||[]).filter(function(row){
        var id=text(row&&(row.id||row.periodoId));
        if(!id||seen[id])return false;
        seen[id]=true;return true;
      });
      if(!periods.length)throw new Error("Firebase no proporcionó períodos recuperables. No se declara completada la restauración.");
      summary.periodsDetected=periods.length;
      var chain=Promise.resolve();
      periods.forEach(function(row,index){
        chain=chain.then(function(){
          var periodoId=text(row.id||row.periodoId);
          progress(10+Math.round(((index+1)/periods.length)*85),"Recuperando "+text(row.label||row.periodoLabel||periodoId)+"...");
          return engine().pullAll({manual:true,full:true,periodoId:periodoId,entities:["matriculas","requisitos","notas"],limit:PERIOD_PAGE_SIZE,maxPages:PERIOD_MAX_PAGES,readBudget:budget}).then(function(result){
            if(!result||result.ok===false||result.hasMore===true)throw new Error("Recuperación incompleta del período "+periodoId+": "+text(result&&result.message));
            summary.periods.push(result);
          });
        });
      });
      return chain;
    }).then(function(){
      summary.finishedAt=now();
      var totals=totalsOf(summary);
      summary.readsUsed=ALL_PERIODS_READ_BUDGET-budget.remaining;
      summary.complete=totals.conflicts===0&&totals.rejected===0;
      progress(100,"Lectura de "+summary.periods.length+" períodos terminada.");
      return afterOperation(summary,summary.complete?"Descarga global finalizada":"Descarga global con conflictos locales pendientes");
    }).finally(function(){setBusy(false,"Actualizando estado...");});
  }

  function backupHint(message){
    var node=byId("bl2-import-firebase-hint");if(node)node.textContent=message;
  }
  function runBackup(file){
    if(running)return Promise.reject(new Error("Ya existe una operación Firebase en curso."));
    if(!file)return Promise.resolve({ok:false,cancelled:true});
    setBusy(true,"Validando respaldo local...");
    backupHint("Leyendo "+text(file.name||"respaldo")+"...");
    progress(5,"Validando el archivo TXT / JSON sin conexión remota...");
    var payload;
    return waitReady().then(function(){
      if(typeof file.text==="function")return file.text();
      return new Promise(function(resolve,reject){
        var reader=new window.FileReader();reader.onload=function(){resolve(reader.result);};reader.onerror=function(){reject(new Error("No se pudo leer el archivo."));};reader.readAsText(file,"UTF-8");
      });
    }).then(function(source){
      try{payload=JSON.parse(String(source).replace(/^\uFEFF/,"").trim());}
      catch(error){throw new Error("El archivo seleccionado no es un JSON válido. Selecciona la exportación TXT/JSON de Firebase.");}
      var preview=engine().previewBackup(payload,{tolerant:true});
      var details=Object.keys(preview.counts).map(function(name){return name+": "+preview.counts[name];}).join("\n");
      var notes=(preview.repaired?"\nSe repararán automáticamente "+preview.repaired+" documentos (fechas o ID antiguos).":"")+
        (preview.skippedCount?"\nSe omitirán "+preview.skippedCount+" documentos incompletos (se informarán al final).":"");
      if(!window.confirm("IMPORTAR RESPALDO A BDLOCAL\n\n"+details+"\n\nTotal útil: "+preview.total+" documentos.\nBajas lógicas: "+preview.deleted+"."+notes+"\n\nNo se escribirá en Firebase ni se borrarán colecciones locales completas. Los cambios pendientes y registros locales más recientes se protegen.\n\n¿Importar?")){
        backupHint("Importación cancelada. No se guardaron documentos.");return {ok:true,cancelled:true};
      }
      backupHint("Importando "+preview.total+" documentos...");
      return engine().importBackup(payload,{manual:true,tolerant:true,onProgress:function(done,total,entity){
        backupHint("Importando "+entity+": "+done+" de "+total+" documentos.");
        progress(10+Math.round(done/total*88),"Importación local: "+done+" de "+total+" documentos.");
      }});
    }).then(function(result){
      if(result&&result.cancelled)return result;
      if(!result||result.ok===false)throw new Error(text(result&&result.message)||"La importación no se completó.");
      var message="Documentos procesados: "+result.downloaded+" / "+result.total+
        "\nFilas locales guardadas: "+result.written+
        "\nFilas locales retiradas por bajas: "+result.removed+
        "\nConflictos: "+result.conflicts+
        "\nProtegidos por cambios pendientes: "+result.protectedPending+
        "\nProtegidos por fecha más reciente: "+result.skippedNewer+
        "\nReparados automáticamente: "+Number(result.repaired||0)+
        "\nOmitidos por datos incompletos: "+Number(result.skippedCount||0)+(result.skipped&&result.skipped[0]?" (ej.: "+result.skipped[0].coleccion+" "+result.skipped[0].id+" — "+result.skipped[0].motivo+")":"")+
        "\nLecturas y escrituras en Firebase: 0.";
      var label=result.complete?"Respaldo importado correctamente":"Respaldo procesado con registros locales protegidos";
      backupHint(label+". "+message.replace(/\n/g," · "));
      progress(100,label);
      try{
        window.dispatchEvent(new CustomEvent("bl2:external-pull-finished",{detail:{target:"firebase",source:"backup-file",summary:clone(result),at:now()}}));
        window.dispatchEvent(new CustomEvent("bdlocal:connections-cache-updated",{detail:{target:"firebase",source:"backup-file",at:now()}}));
      }catch(error){}
      var refresh=window.BL2App&&typeof window.BL2App.refresh==="function"?window.BL2App.refresh({force:true,reason:"firebase-backup-import"}):Promise.resolve();
      var hub=window.BDLocalConexiones;
      if(hub&&typeof hub.refreshCache==="function"){refresh=Promise.resolve(refresh).catch(function(){}).then(function(){return hub.refreshCache({full:true,force:true,mode:"full",source:"firebase-backup-import",cooldown:0});});}
      return Promise.resolve(refresh).catch(function(){}).then(function(){
        window.alert(label+"\n\n"+message);return result;
      });
    }).catch(function(error){
      backupHint("Importación no completada: "+text(error&&error.message)+". Si comenzó la escritura local, puedes repetir el archivo sin duplicar IDs.");
      throw error;
    }).finally(function(){
      setBusy(false,"Actualizando estado...");
      scheduleRefresh(150);
    });
  }
  function bindBackup(){
    var button=byId("bl2-import-firebase-backup"),input=byId("bl2-import-firebase-file");
    if(!button||!input||button.__backupBound)return;
    button.__backupBound=true;
    button.addEventListener("click",function(){if(!running){input.value="";input.click();}});
    input.addEventListener("change",function(){
      var file=input.files&&input.files[0];if(!file)return;
      runBackup(file).catch(function(error){window.alert(text(error&&error.message)||"No se pudo importar el respaldo.");});
    });
  }

  function renderConflicts(rows){
    var box=byId("bl2-firebase-conflicts-list");
    rows=Array.isArray(rows)?rows:[];
    if(!box){return;}
    if(!rows.length){
      box.className="bdlc-placeholder";
      box.innerHTML="<strong>Conflictos</strong><span>No existen conflictos abiertos.</span>";
      return;
    }
    box.className="bdlc-table-wrap";
    box.innerHTML='<table class="bdlc-table"><thead><tr><th>Entidad</th><th>Cédula / documento</th><th>Motivo</th><th>Fecha</th></tr></thead><tbody>'+ 
      rows.slice(0,8).map(function(row){return "<tr><td>"+esc(row.entidad)+"</td><td>"+esc(row.cedula||row.documentoId)+"</td><td>"+esc(row.motivo)+"</td><td>"+esc(row.updatedAt?new Date(row.updatedAt).toLocaleString("es-EC"):"—")+"</td></tr>";}).join("")+"</tbody></table>";
  }

  function refreshStatus(){
    ensurePanel();
    return waitReady().then(function(){
      return Promise.all([
        engine().status(),
        Promise.resolve(repository().status()),
        conflicts().list({estado:"ABIERTO"})
      ]);
    }).then(function(values){
      var sync=values[0]||{};
      var repo=values[1]||{};
      var open=values[2]||[];
      var states=Array.isArray(sync.syncStates)?sync.syncStates:[];
      var latest=states.slice().sort(function(a,b){return text(b.updatedAt).localeCompare(text(a.updatedAt));})[0];
      var last=text(latest&&(latest.lastPullAt||latest.lastPushAt||latest.updatedAt));
      var status=byId("bl2-firebase-status");
      if(status){
        status.textContent=sync.running
          ? "Operación manual en curso: "+text(sync.operation)
          : "Manual · "+open.length+" conflicto(s) · presupuesto por período "+PERIOD_READ_BUDGET+" lecturas.";
      }
      var dot=byId("bl2-dot-firebase");
      if(dot){dot.className="bl2-dot "+(sync.lastError||open.length?"bl2-dot-warn":"bl2-dot-ok");}
      var lastNode=byId("bl2-firebase-last-sync");if(lastNode){lastNode.textContent=last?new Date(last).toLocaleString("es-EC"):"Sin ejecutar";}
      var modeNode=byId("bl2-firebase-last-mode");if(modeNode){modeNode.textContent=latest?text(latest.mode||latest.operation||"Manual"):"Solo manual";}
      var conflictNode=byId("bl2-firebase-conflict-count");if(conflictNode){conflictNode.textContent=String(open.length);}
      var reads=byId("bl2-firebase-read-count");if(reads){reads.textContent=String(Number(repo.readDocuments||repo.reads||0));}
      var queries=byId("bl2-firebase-query-count");if(queries){queries.textContent=String(Number(repo.queries||0))+" consultas";}
      var writes=byId("bl2-firebase-write-count");if(writes){writes.textContent=String(Number(repo.writes||0));}
      var version=byId("bl2-firebase-engine-version");if(version){version.textContent="Motor "+text(sync.version||VERSION);}
      renderConflicts(open);
      return {sync:sync,repository:repo,conflicts:open,budgets:{period:PERIOD_READ_BUDGET,allPeriods:ALL_PERIODS_READ_BUDGET}};
    }).catch(function(error){
      var status=byId("bl2-firebase-status");if(status){status.textContent="No disponible: "+error.message;}
      throw error;
    });
  }

  function scheduleRefresh(delay){
    window.clearTimeout(refreshTimer);
    refreshTimer=window.setTimeout(function(){refreshStatus().catch(function(){});},Math.max(50,Number(delay||180)));
  }

  function bind(){
    if(window[FLAG]){scheduleRefresh(20);return window.RequisitosFirebaseControlCenter;}
    window[FLAG]=true;
    ensurePanel();
    bindBackup();
    replaceControl("bl2-btn-pull-firebase",function(){return runPeriod(false);});
    replaceControl("bl2-btn-pull-firebase-all",runAllPeriods);
    replaceControl("bl2-btn-pull-firebase-full-period",function(){return runPeriod(true);});
    replaceControl("bl2-btn-fetch-firebase-config",function(){return refreshStatus().then(function(){window.alert("Estado Firebase V2 actualizado sin recorrer colecciones remotas.");});});

    ["requisitos:firebase-sync-finished","requisitos:firebase-sync-error","bdlocal:sync-conflict","bdlocal:sync-v2-finished","bl2:period-changed","requisitos:periodo-global-cambiado"].forEach(function(name){
      window.addEventListener(name,function(){scheduleRefresh(150);});
    });
    scheduleRefresh(20);
    return window.RequisitosFirebaseControlCenter;
  }

  window.RequisitosFirebaseControlCenter={
    version:VERSION,
    manualOnly:true,
    automatic:false,
    budgets:{period:PERIOD_READ_BUDGET,allPeriods:ALL_PERIODS_READ_BUDGET},
    bind:bind,
    refreshStatus:refreshStatus,
    pullPeriod:function(options){return runPeriod(options&&options.full===true);},
    pullAllPeriods:runAllPeriods,
    importBackup:runBackup,
    status:function(){return {version:VERSION,bound:!!window[FLAG],running:running,period:selectedPeriod(),manualOnly:true,automatic:false,budgets:{period:PERIOD_READ_BUDGET,allPeriods:ALL_PERIODS_READ_BUDGET}};}
  };

  bind();
})(window,document);

/* =========================================================
Nombre completo: bdl.firebase.full-download.js
Ruta: /BDLocal/firebase/bdl.firebase.full-download.js
Función:
- "Bajar de Firebase": leer TODAS las colecciones que usa Requisitos,
  completas, igual que base-scan (sin topes de lectura que corten la descarga).
- Guardar en BDLocal con el mismo reparto del sistema (personas,
  matrículas, requisitos, notas, períodos, carreras, historial, importaciones).
- Modo tolerante: repara fechas/IDs y salta solo los documentos que no se
  pueden convertir, informando cuáles fueron. Nunca escribe en Firebase.
- Proteger cambios locales pendientes (no se sobrescriben).
- Refrescar todas las pantallas al terminar.
Se usa desde Carga (botón "Bajar de Firebase") y desde el Centro de datos.
========================================================= */
(function(window,document){
  "use strict";

  var VERSION="1.0.0-full-download";
  var PAGE_SIZE=1000;
  var ORDER=["periodos","carreras","estudiantes","matriculas","requisitos","notas","importaciones","historial"];
  var running=null;
  var currentScript=document&&document.currentScript;
  var base=currentScript&&currentScript.src?currentScript.src:(window.location&&window.location.href)||"";

  function text(value){return String(value==null?"":value).trim();}
  function now(){return new Date().toISOString();}
  function engine(){return window.RequisitosFirebaseSyncEngine||null;}
  function repository(){return window.RequisitosFirebaseRepository||null;}
  function schema(){return window.RequisitosFirebaseSchema||null;}
  function emit(name,detail){try{window.dispatchEvent(new CustomEvent(name,{detail:detail}));}catch(error){}}
  function report(onProgress,percent,message,extra){
    percent=Math.max(0,Math.min(100,Math.round(Number(percent)||0)));
    if(typeof onProgress==="function"){try{onProgress(Object.assign({percent:percent,message:message},extra||{}));}catch(error){}}
    emit("bl2:sync-progress",{target:"Firebase",percent:percent,detail:message,at:now()});
  }

  function ready(){
    return !!(engine()&&repository()&&schema()&&window.RequisitosFirebaseValidator&&
      window.RequisitosFirebaseReverseMapper&&window.BL2DB&&window.BDLRepoSyncEstado);
  }
  function resolve(relative){try{return new URL(relative,base).href;}catch(error){return relative;}}
  function loadScript(relative){
    var src=resolve(relative);
    if(Array.prototype.slice.call(document.scripts||[]).some(function(s){return s.src===src;}))return Promise.resolve(src);
    return new Promise(function(ok,fail){
      var script=document.createElement("script");script.src=src;script.async=false;
      script.onload=function(){ok(src);};script.onerror=function(){fail(new Error("No se pudo cargar "+relative+"."));};
      (document.head||document.documentElement).appendChild(script);
    });
  }
  function wait(test,timeoutMs){
    var started=Date.now();
    return new Promise(function(ok,fail){
      (function check(){
        if(test()){ok(true);return;}
        if(Date.now()-started>timeoutMs){fail(new Error("BDLocal no terminó de preparar el motor de Firebase. Cierra y vuelve a abrir la pantalla."));return;}
        window.setTimeout(check,100);
      })();
    });
  }

  // Prepara BDLocal completo (núcleo + motor Firebase) en la pantalla actual.
  function ensureReady(){
    if(ready())return Promise.resolve(true);
    var hub=window.BDLocalConexiones;
    var step=Promise.resolve();
    if(hub&&typeof hub.ensureCoreReady==="function"){
      step=step.then(function(){return hub.ensureCoreReady();});
    }else if(!window.BDLOutboxBridge){
      step=step.then(function(){return loadScript("../conexiones/cone.index.js");}).then(function(){
        var full=window.BDLocalConexiones;return full&&typeof full.ensureCoreReady==="function"?full.ensureCoreReady():null;
      });
    }
    return step.then(function(){
      var bridge=window.BDLOutboxBridge;
      if(bridge&&typeof bridge.loadSharedArchitecture==="function")return bridge.loadSharedArchitecture();
      return window.BDLSharedArchitectureReady||null;
    }).then(function(){return wait(ready,20000);});
  }

  // Convierte tipos especiales de Firestore a valores simples (igual que base-scan).
  function clean(value){
    if(value===null||value===undefined)return value;
    if(Array.isArray(value))return value.map(clean);
    if(typeof value==="object"){
      if(typeof value.toDate==="function"){try{return value.toDate().toISOString();}catch(error){}}
      if(typeof value.latitude==="number"&&typeof value.longitude==="number"&&Object.keys(value).length<=2)return {latitude:value.latitude,longitude:value.longitude};
      if(typeof value.path==="string"&&value.firestore)return value.path;
      var out={};Object.keys(value).forEach(function(key){out[key]=clean(value[key]);});return out;
    }
    return value;
  }

  function documentIdField(){
    try{var fs=window.firebase&&window.firebase.firestore;if(fs&&fs.FieldPath&&typeof fs.FieldPath.documentId==="function")return fs.FieldPath.documentId();}catch(error){}
    return "__name__";
  }

  // Lee una colección entera, por páginas de 1000 ordenadas por ID (no requiere índices).
  function readCollection(firestore,name,onPage){
    var rows=[],last=null;
    function next(){
      var query=firestore.collection(name);
      if(typeof query.orderBy==="function")query=query.orderBy(documentIdField(),"asc");
      if(typeof query.limit==="function")query=query.limit(PAGE_SIZE);
      if(last&&typeof query.startAfter==="function")query=query.startAfter(last);
      return query.get().then(function(snapshot){
        var docs=snapshot&&Array.isArray(snapshot.docs)?snapshot.docs:[];
        if(!docs.length&&snapshot&&typeof snapshot.forEach==="function"&&!Array.isArray(snapshot.docs)){snapshot.forEach(function(doc){docs.push(doc);});}
        docs.forEach(function(doc){
          var data=typeof doc.data==="function"?doc.data():doc.data||{};
          rows.push(Object.assign({},clean(data||{}),{id:text(doc.id),firebaseDocumentId:text(data&&data.firebaseDocumentId)||text(doc.id)}));
        });
        if(typeof onPage==="function")onPage(rows.length);
        if(docs.length<PAGE_SIZE)return rows;
        var tail=docs[docs.length-1];
        if(!tail||(last&&last.id===tail.id))return rows;
        last=tail;return next();
      });
    }
    return next();
  }

  var SDK=[
    "https://www.gstatic.com/firebasejs/10.12.5/firebase-app-compat.js",
    "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore-compat.js"
  ];
  function firebaseConfig(){
    var cfg=window.BL2Config&&window.BL2Config.firebase&&window.BL2Config.firebase.config;
    return cfg&&cfg.projectId?cfg:(window.FIREBASE_CONFIG||window.firebaseConfig||null);
  }
  // Usa la conexión del repositorio; si no existe, carga el SDK y la inicia aquí mismo.
  function ensureFirestore(){
    return Promise.resolve().then(function(){return repository().ensureFirestore();}).catch(function(firstError){
      var step=Promise.resolve();
      if(!(window.firebase&&window.firebase.firestore)){
        SDK.forEach(function(src){step=step.then(function(){return loadScript(src);});});
      }
      return step.then(function(){
        var fb=window.firebase;
        if(!fb||!fb.firestore)throw firstError;
        if(!fb.apps||!fb.apps.length){
          var cfg=firebaseConfig();
          if(!cfg)throw new Error("Falta la configuración de Firebase (projectId).");
          fb.initializeApp(cfg);
        }
        return fb.firestore();
      });
    }).catch(function(error){
      throw new Error("No se pudo conectar con Firebase. Revisa tu conexión a internet. Detalle: "+(error&&error.message?error.message:String(error)));
    });
  }

  // Deja constancia de la conexión para el indicador del Centro de datos.
  function markConnection(connected,error){
    try{
      var store=window.BDLocalConfigStore;
      if(store&&typeof store.updateConnectionStatus==="function"){
        store.updateConnectionStatus("firebase",{connected:!!connected,status:connected?"ok":"error",lastError:connected?"":text(error)});
      }
    }catch(ignore){}
  }

  function readAll(onProgress){
    var collections=schema().collections||{};
    var payload={},counts={},errors={};
    return ensureFirestore().then(function(firestore){
      var chain=Promise.resolve();
      ORDER.forEach(function(entity,index){
        var name=text(collections[entity]||entity);
        chain=chain.then(function(){
          var startPct=8+Math.round(index/ORDER.length*42);
          report(onProgress,startPct,"Leyendo "+name+" de Firebase...",{phase:"read",collection:name});
          return readCollection(firestore,name,function(total){
            report(onProgress,startPct,"Leyendo "+name+": "+total+" documentos...",{phase:"read",collection:name});
          }).then(function(rows){payload[name]=rows;counts[name]=rows.length;})
            .catch(function(error){errors[name]=error&&error.message?error.message:String(error);});
        });
      });
      return chain;
    }).then(function(){return {payload:payload,counts:counts,errors:errors};});
  }

  function refreshScreens(source){
    var steps=[];
    var carga=window.ConCarga;
    var hub=window.BDLocalConexiones;
    if(carga&&typeof carga.manualRefresh==="function"){
      steps.push(Promise.resolve().then(function(){return carga.manualRefresh({source:source,full:true,force:true});}).catch(function(){}));
    }else if(hub&&typeof hub.refreshCache==="function"){
      steps.push(Promise.resolve().then(function(){return hub.refreshCache({full:true,force:true,mode:"full",source:source,cooldown:0});}).catch(function(){}));
    }
    if(window.BL2App&&typeof window.BL2App.refresh==="function"){
      steps.push(Promise.resolve().then(function(){return window.BL2App.refresh({force:true,reason:source});}).catch(function(){}));
    }
    return Promise.all(steps).then(function(){
      emit("bl2:external-pull-finished",{target:"firebase",source:source,at:now()});
      emit("bdlocal:connections-cache-updated",{target:"firebase",source:source,at:now()});
      emit("requisitos:bdlocal-cambio-disponible",{source:source,at:now()});
    });
  }

  function importPayload(payload,options){
    options=options||{};
    var onProgress=options.onProgress,from=Number(options.from||50),span=Number(options.span||45);
    return engine().importBackup(payload,{manual:true,tolerant:true,preferRemote:options.preferRemote===true,onProgress:function(done,total,entity){
      report(onProgress,from+Math.round(done/Math.max(1,total)*span),"Guardando en el sistema: "+done+" de "+total+" ("+entity+")",{phase:"import",done:done,total:total});
    }}).then(function(result){
      if(!result||result.ok===false)throw new Error(text(result&&result.message)||"No se pudo guardar la información en BDLocal.");
      return result;
    });
  }

  // Botón "Bajar de Firebase": todo automático, un solo clic.
  function downloadAll(options){
    options=options||{};
    if(running)return running;
    var onProgress=options.onProgress;
    var started=Date.now();
    var summary={ok:true,version:VERSION,source:"firebase",startedAt:now()};
    report(onProgress,2,"Preparando el sistema...",{phase:"prepare"});
    running=ensureReady().then(function(){
      report(onProgress,6,"Conectando con Firebase...",{phase:"connect"});
      return readAll(onProgress);
    }).then(function(read){
      summary.read=read.counts;summary.readErrors=read.errors;
      var totalRead=Object.keys(read.counts).reduce(function(n,k){return n+read.counts[k];},0);
      var failed=Object.keys(read.errors);
      markConnection(totalRead>0,failed.length?read.errors[failed[0]]:"");
      if(!totalRead){
        throw new Error(failed.length?"No se pudo leer Firebase: "+read.errors[failed[0]]:"Firebase no devolvió documentos.");
      }
      summary.partial=failed.length>0;
      report(onProgress,50,"Leídos "+totalRead+" documentos. Guardando en el sistema...",{phase:"import"});
      // Descarga en vivo: Firebase es la fuente oficial; los cambios pendientes siguen protegidos.
      return importPayload(read.payload,{onProgress:onProgress,from:50,span:45,preferRemote:true});
    }).then(function(result){
      summary.import=result;
      report(onProgress,96,"Actualizando pantallas...",{phase:"refresh"});
      return refreshScreens("firebase-full-download");
    }).then(function(){
      summary.finishedAt=now();summary.durationMs=Date.now()-started;
      report(onProgress,100,"Descarga terminada.",{phase:"done"});
      emit("requisitos:firebase-full-download-finished",summary);
      return summary;
    }).catch(function(error){
      emit("requisitos:firebase-full-download-error",{message:error&&error.message?error.message:String(error),at:now()});
      throw error;
    }).finally(function(){running=null;});
    return running;
  }

  // TXT/JSON de base-scan (u otro respaldo): mismo reparto, sin conexión.
  function importFile(file,options){
    options=options||{};
    if(running)return running;
    var onProgress=options.onProgress;
    report(onProgress,2,"Leyendo "+text(file&&file.name||"archivo")+"...",{phase:"read"});
    running=Promise.resolve().then(function(){
      if(!file)throw new Error("Selecciona un archivo.");
      if(typeof file.text==="function")return file.text();
      return new Promise(function(ok,fail){var reader=new window.FileReader();reader.onload=function(){ok(reader.result);};reader.onerror=function(){fail(new Error("No se pudo leer el archivo."));};reader.readAsText(file,"UTF-8");});
    }).then(function(source){
      var payload;
      try{payload=JSON.parse(String(source).replace(/^﻿/,"").trim());}
      catch(error){throw new Error("El archivo no tiene el formato de respaldo (JSON). Usa el TXT descargado de base-scan.");}
      report(onProgress,10,"Preparando el sistema...",{phase:"prepare"});
      return ensureReady().then(function(){return importPayload(payload,{onProgress:onProgress,from:15,span:80});});
    }).then(function(result){
      report(onProgress,96,"Actualizando pantallas...",{phase:"refresh"});
      return refreshScreens("firebase-backup-file").then(function(){
        report(onProgress,100,"Importación terminada.",{phase:"done"});
        return {ok:true,version:VERSION,source:"file",import:result};
      });
    }).finally(function(){running=null;});
    return running;
  }

  // Texto corto para mostrar al usuario.
  function describe(summary){
    var r=summary&&summary.import||{};
    var lines=[];
    lines.push("Documentos guardados en el sistema: "+Number(r.downloaded||0)+" de "+Number(r.total||0)+".");
    if(Number(r.repaired))lines.push("Reparados automáticamente (fechas o ID antiguos): "+r.repaired+".");
    if(Number(r.protectedPending))lines.push("Protegidos por cambios locales sin subir: "+r.protectedPending+".");
    if(Number(r.skippedNewer))lines.push("Ya estaban más actualizados en este equipo: "+r.skippedNewer+".");
    if(Number(r.conflicts))lines.push("Conflictos para revisar: "+r.conflicts+".");
    if(Number(r.skippedCount))lines.push("Omitidos por datos incompletos: "+r.skippedCount+(r.skipped&&r.skipped[0]?" (ej.: "+r.skipped[0].coleccion+" "+r.skipped[0].id+" — "+r.skipped[0].motivo+")":"")+".");
    var errors=summary&&summary.readErrors||{};
    Object.keys(errors).forEach(function(name){lines.push("No se pudo leer "+name+": "+errors[name]);});
    return lines.join("\n");
  }

  window.RequisitosFirebaseFullDownload={
    version:VERSION,
    downloadAll:downloadAll,
    importFile:importFile,
    importPayload:importPayload,
    ensureReady:ensureReady,
    describe:describe,
    isRunning:function(){return !!running;},
    _clean:clean
  };
  emit("requisitos:firebase-full-download-ready",{version:VERSION,at:now()});
})(window,document);

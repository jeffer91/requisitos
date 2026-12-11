/* =========================================================
Nombre completo: bdl.firebase.sync-engine.v2.js
Ruta: /BDLocal/firebase/bdl.firebase.sync-engine.v2.js
Función:
- Descargar manualmente con cursor compuesto.
- Filtrar colecciones académicas por período.
- Proteger cambios locales pendientes antes de aplicar descargas.
- Registrar conflictos y reconciliar borrados/requisitos retirados.
- No iniciar procesos automáticamente.
========================================================= */
(function(window){
  "use strict";

  var VERSION="1.4.0-tolerant-import";
  var ALL_ENTITIES=[
    "periodos","carreras","estudiantes","matriculas",
    "requisitos","notas","historial","importaciones"
  ];
  var DEFAULT_ENTITIES_GLOBAL=["periodos","carreras","estudiantes"];
  var DEFAULT_ENTITIES_PERIOD=["matriculas","requisitos","notas"];
  var PERIOD_SCOPED={matriculas:true,requisitos:true,notas:true};
  var DEFAULT_LIMIT=500;
  var MAX_PAGES=50;
  var state={
    running:false,operation:"",startedAt:"",
    lastResult:null,lastError:""
  };

  function text(value){ return String(value==null?"":value).trim(); }
  function now(){ return new Date().toISOString(); }
  function clone(value){ try{return JSON.parse(JSON.stringify(value));}catch(error){return value;} }
  function repository(){ return window.RequisitosFirebaseRepository||null; }
  function reverseMapper(){ return window.RequisitosFirebaseReverseMapper||null; }
  function syncState(){ return window.BDLRepoSyncEstado||null; }
  function conflicts(){ return window.BDLRepoConflictos||null; }
  function repositories(){ return window.BDLRepositories||null; }
  function outboxRepo(){
    return window.BDLRepoCambios||
      (window.BDLRepositories&&window.BDLRepositories.get&&
        window.BDLRepositories.get("cambios_pendientes"))||
      null;
  }
  function db(){ return window.BL2DB||null; }
  function identity(){ return window.RequisitosFirebaseIdentity||null; }
  function emit(name,detail){
    try{ window.dispatchEvent(new CustomEvent(name,{detail:detail||{}})); }catch(error){}
  }
  function ensureManual(options){
    if(!options||options.manual!==true){
      throw new Error("La sincronización Firebase V2 solo puede iniciarse manualmente.");
    }
    if(state.running){
      throw new Error("Ya existe una sincronización Firebase V2 en curso.");
    }
  }
  function periodScoped(entity){
    return PERIOD_SCOPED[text(entity).toLowerCase()]===true;
  }
  function statePeriod(entity,options){
    return periodScoped(entity)?text(options&&options.periodoId):"";
  }
  function normalizeCursor(value){
    if(value&&typeof value==="object"){
      return {
        updatedAt:text(value.updatedAt),
        documentId:text(value.documentId)
      };
    }
    return {updatedAt:text(value),documentId:""};
  }

  function entityForChange(row){
    var table=text(row&&(row.tabla||row.table||row.tipo||row.type)).toLowerCase();
    if(/requisit/.test(table)){ return "requisitos"; }
    if(/nota|evaluacion|defensa|complex/.test(table)){ return "notas"; }
    if(/persona|contact/.test(table)){ return "estudiantes"; }
    if(/matricula|division/.test(table)){ return "matriculas"; }
    if(/periodo/.test(table)){ return "periodos"; }
    if(/carrera/.test(table)){ return "carreras"; }
    if(/historial|log/.test(table)){ return "historial"; }
    if(/importacion/.test(table)){ return "importaciones"; }
    return "academico_completo";
  }

  function documentIdentity(entity,data){
    data=data||{};
    var helper=identity();
    var cedula=helper&&typeof helper.cedulaOf==="function"
      ? helper.cedulaOf(data)
      : text(data.cedula);
    var periodoId=helper&&typeof helper.periodOf==="function"
      ? helper.periodOf(data)
      : text(data.periodoId);
    var localId=helper&&typeof helper.makeLocalStudentPeriodId==="function"
      ? helper.makeLocalStudentPeriodId(cedula,periodoId)
      : (cedula&&periodoId?cedula+"__"+periodoId:"");
    return {
      entity:entity,
      cedula:cedula,
      periodoId:periodoId,
      localId:localId
    };
  }

  // Contexto precargado durante una importación masiva: evita leer la tabla
  // completa de cambios y de requisitos por cada documento (O(n²) en bases grandes).
  var importContext=null;
  function reqKey(cedula,periodoId){return text(cedula)+"|"+text(periodoId);}
  function buildImportContext(){
    var current=outboxRepo(),registry=repositories();
    var requirementsRepo=registry&&registry.get&&registry.get("requisitos");
    if(!current||typeof current.pending!=="function"||!requirementsRepo||typeof requirementsRepo.list!=="function"){
      return Promise.resolve(null);
    }
    return Promise.all([
      current.pending("firebase",{includeLegacy:false}),
      requirementsRepo.list({})
    ]).then(function(values){
      var context={pending:values[0]||[],requirements:Object.create(null)};
      (values[1]||[]).forEach(function(row){
        var key=reqKey(row.cedula,row.periodoId);
        (context.requirements[key]=context.requirements[key]||[]).push(row);
      });
      return context;
    }).catch(function(){return null;});
  }
  function contextPending(entity,id){
    return importContext.pending.filter(function(row){
      if(id.periodoId&&text(row.periodoId)!==id.periodoId)return false;
      if(id.cedula&&text(row.cedula)!==id.cedula)return false;
      var currentEntity=entityForChange(row);
      return currentEntity===entity||currentEntity==="academico_completo";
    });
  }

  function pendingRows(entity,data){
    if(importContext){return Promise.resolve(contextPending(entity,documentIdentity(entity,data)));}
    var current=outboxRepo();
    if(!current||typeof current.pending!=="function"){
      return Promise.reject(new Error("Repositorio cambios_pendientes no disponible."));
    }
    var id=documentIdentity(entity,data);
    var options={includeLegacy:false};
    if(id.cedula){ options.cedula=id.cedula; }
    if(id.periodoId){ options.periodoId=id.periodoId; }

    return current.pending("firebase",options).then(function(rows){
      return (rows||[]).filter(function(row){
        var currentEntity=entityForChange(row);
        return currentEntity===entity||currentEntity==="academico_completo";
      });
    });
  }

  function directGet(store,key){
    var current=db();
    if(!current||typeof current.get!=="function"||!text(key)){
      return Promise.resolve(null);
    }
    return current.get(store,key);
  }

  function localExisting(entity,data){
    var id=documentIdentity(entity,data);
    var registry=repositories();

    if(entity==="estudiantes"){
      return directGet("personas",id.cedula);
    }
    if(entity==="matriculas"){
      return directGet("matriculas_periodo",id.localId);
    }
    if(entity==="notas"){
      return directGet("notas_titulacion",id.localId);
    }
    if(entity==="requisitos"&&importContext){
      var known=importContext.requirements[reqKey(id.cedula,id.periodoId)];
      if(known&&known.length)return Promise.resolve(known[0]);
      // Sin fila nueva: solo si hay cambios pendientes se consulta también la tabla antigua.
      if(!contextPending(entity,id).length)return Promise.resolve(null);
    }
    if(entity==="requisitos"){
      var requirementsRepo=registry&&registry.get&&registry.get("requisitos");
      return requirementsRepo&&typeof requirementsRepo.list==="function"
        ? requirementsRepo.list({
            periodoId:id.periodoId,
            cedula:id.cedula
          }).then(function(rows){
            return rows&&rows[0]||null;
          })
        : Promise.resolve(null);
    }
    if(entity==="periodos"){
      return directGet("periodos",text(data.periodoId||data.id));
    }
    if(entity==="carreras"){
      return directGet(
        "cache_views",
        "catalogo_carrera__"+text(data.codigoCarrera||data.id)
      );
    }
    if(entity==="historial"){
      return directGet("logs",text(data.id));
    }
    if(entity==="importaciones"){
      return directGet("importaciones",text(data.id));
    }
    return Promise.resolve(null);
  }

  function baseMatchesRemote(base,remote){
    if(!base){ return false; }
    var hash=text(base._firebaseDataHash);
    var version=Number(base._firebaseVersion||0);
    var updatedAt=text(base._firebaseUpdatedAt);

    if(hash&&hash!==text(remote.dataHash)){ return false; }
    if(version>0&&version!==Number(remote.version||0)){ return false; }
    if(updatedAt&&updatedAt!==text(remote.updatedAt)){ return false; }
    return !!(hash||version||updatedAt);
  }

  function saveConflict(entity,item,pending,base,reason){
    var current=conflicts();
    if(!current||typeof current.save!=="function"){
      return Promise.reject(new Error("Repositorio de conflictos no disponible."));
    }
    var data=item.data||{};
    var id=documentIdentity(entity,data);
    return current.save({
      entidad:entity,
      documentoId:text(item.documentId),
      periodoId:id.periodoId,
      cedula:id.cedula,
      motivo:reason||"REMOTE_CHANGED_WITH_LOCAL_PENDING",
      local:clone(base),
      remote:clone(data),
      expected:base ? {
        hash:text(base._firebaseDataHash),
        version:Number(base._firebaseVersion||0),
        updatedAt:text(base._firebaseUpdatedAt)
      } : null,
      changeIds:(pending||[]).map(function(row){
        return text(row.id||row.cambioId);
      }).filter(Boolean)
    });
  }

  function removeOne(store,key){
    var current=db();
    if(!current||typeof current.remove!=="function"){
      return Promise.reject(new Error("BL2DB.remove no está disponible."));
    }
    if(!text(key)){ return Promise.resolve(false); }
    return current.remove(store,key);
  }

  function removeRequirements(periodoId,cedula,keepKeys){
    if(importContext){
      keepKeys=keepKeys||Object.create(null);
      var key=reqKey(cedula,periodoId);
      var rows=importContext.requirements[key]||[];
      var drop=rows.filter(function(row){return !keepKeys[text(row.requisitoKey)];});
      importContext.requirements[key]=rows.filter(function(row){return keepKeys[text(row.requisitoKey)];});
      return Promise.all(drop.map(function(row){return removeOne("requisitos_estudiante",row.id);})).then(function(values){
        return values.filter(Boolean).length;
      });
    }
    var registry=repositories();
    var requirementsRepo=registry&&registry.get&&registry.get("requisitos");
    if(!requirementsRepo||typeof requirementsRepo.list!=="function"){
      return Promise.reject(new Error("Repositorio de requisitos no disponible."));
    }

    keepKeys=keepKeys||Object.create(null);
    return requirementsRepo.list({
      periodoId:periodoId,
      cedula:cedula
    }).then(function(rows){
      var tasks=(rows||[]).filter(function(row){
        return !keepKeys[text(row.requisitoKey)];
      }).map(function(row){
        return removeOne("requisitos_estudiante",row.id);
      });
      return Promise.all(tasks).then(function(values){
        return values.filter(Boolean).length;
      });
    });
  }

  function isEmptyRequirementsDocument(entity,data){
    return entity==="requisitos"&&
      data&&data.valores&&
      typeof data.valores==="object"&&
      !Array.isArray(data.valores)&&
      Object.keys(data.valores).length===0;
  }

  function applyDeleted(entity,item){
    var data=item.data||{};
    var id=documentIdentity(entity,data);

    if(entity==="estudiantes"){
      return removeOne("personas",id.cedula);
    }
    if(entity==="matriculas"){
      return removeOne("matriculas_periodo",id.localId);
    }
    if(entity==="notas"){
      return removeOne("notas_titulacion",id.localId);
    }
    if(entity==="requisitos"){
      return removeRequirements(id.periodoId,id.cedula,{});
    }
    if(entity==="periodos"){
      return removeOne("periodos",text(data.periodoId||data.id));
    }
    if(entity==="carreras"){
      return removeOne(
        "cache_views",
        "catalogo_carrera__"+text(data.codigoCarrera||data.id)
      );
    }
    if(entity==="historial"){
      return removeOne("logs",text(item.documentId||data.id));
    }
    if(entity==="importaciones"){
      return removeOne("importaciones",text(item.documentId||data.id));
    }
    return Promise.resolve(false);
  }

  function applyConverted(entity,item,converted){
    var data=item.data||{};
    var id=documentIdentity(entity,data);
    var current=db();
    if(!current||typeof current.bulkPut!=="function"){
      return Promise.reject(new Error("BL2DB no está disponible."));
    }

    if(data.eliminado===true){
      return applyDeleted(entity,item).then(function(result){
        return {
          removed:typeof result==="number"?result:(result?1:0),
          written:0
        };
      });
    }

    var stores=converted&&converted.stores||{};
    var storeNames=Object.keys(stores);
    var written=0;
    var removed=0;
    var chain=Promise.resolve();

    if(entity==="requisitos"){
      var keep=Object.create(null);
      (stores.requisitos_estudiante||[]).forEach(function(row){
        keep[text(row.requisitoKey)]=true;
      });
      chain=chain.then(function(){
        return removeRequirements(id.periodoId,id.cedula,keep).then(function(count){
          removed+=count;
        });
      });
    }

    storeNames.forEach(function(storeName){
      var rows=Array.isArray(stores[storeName])?stores[storeName]:[];
      chain=chain.then(function(){
        if(!rows.length){ return null; }
        return current.bulkPut(storeName,rows).then(function(saved){
          written+=Array.isArray(saved)?saved.length:rows.length;
          if(importContext&&storeName==="requisitos_estudiante"){
            var key=reqKey(id.cedula,id.periodoId),byKey=Object.create(null);
            (importContext.requirements[key]||[]).concat(rows).forEach(function(row){byKey[text(row.requisitoKey)||text(row.id)]=row;});
            importContext.requirements[key]=Object.keys(byKey).map(function(k){return byKey[k];});
          }
        });
      });
    });

    return chain.then(function(){
      return {written:written,removed:removed};
    });
  }

  function processDocument(entity,item,options){
    var data=item&&item.data||{};
    var reverse=reverseMapper();
    if(!reverse||typeof reverse.toLocal!=="function"){
      return Promise.reject(new Error("Mapeador Firebase → local no disponible."));
    }

    return Promise.all([
      pendingRows(entity,data),
      localExisting(entity,data)
    ]).then(function(values){
      var pending=values[0]||[];
      var base=values[1]||null;

      if(pending.length){
        if(baseMatchesRemote(base,data)){
          return {
            ok:true,
            protectedPending:true,
            conflict:false,
            written:0,
            removed:0
          };
        }
        return saveConflict(
          entity,item,pending,base,
          "REMOTE_CHANGED_WITH_LOCAL_PENDING"
        ).then(function(){
          return {
            ok:false,
            protectedPending:true,
            conflict:true,
            written:0,
            removed:0
          };
        });
      }

      // An offline snapshot can be older than the current local cache. Never
      // replace newer local rows (including with a historical logical deletion).
      if(options&&options.fromBackup===true&&options.preferRemote!==true&&base&&item.assumedStamp!==true){
        var localStamp=Date.parse(base._firebaseUpdatedAt||base.updatedAt||"");
        var incomingStamp=Date.parse(data.updatedAt||"");
        if(Number.isFinite(localStamp)&&Number.isFinite(incomingStamp)&&localStamp>incomingStamp){
          return {ok:true,skippedNewer:true,written:0,removed:0};
        }
      }
      if(data.eliminado===true){
        return applyConverted(entity,item,{
          ok:true,records:[],stores:{}
        }).then(function(result){
          return {
            ok:true,
            written:result.written||0,
            removed:result.removed||0,
            converted:0
          };
        });
      }

      var emptyRequirements=isEmptyRequirementsDocument(entity,data);
      var converted=emptyRequirements ? {
        ok:true,records:[],stores:{requisitos_estudiante:[]},errors:[]
      } : reverse.toLocal(entity,data,{
        documentId:item.documentId,
        allowInvalid:options.allowInvalid===true
      });

      if(!converted.ok&&options.allowInvalid!==true){
        return {
          ok:false,
          rejected:true,
          errors:converted.errors||[],
          written:0,
          removed:0
        };
      }

      return applyConverted(entity,item,converted).then(function(result){
        return {
          ok:true,
          written:result.written||0,
          removed:result.removed||0,
          converted:converted.records&&converted.records.length||0
        };
      });
    });
  }

  function cursorFor(entity,periodoId,full){
    var store=syncState();
    if(!store||typeof store.cursor!=="function"){
      return Promise.reject(new Error("Repositorio sync_estado no disponible."));
    }
    if(full){
      return Promise.resolve({updatedAt:"",documentId:""});
    }
    return store.cursor(entity,periodoId).then(normalizeCursor);
  }

  function beginState(entity,periodoId,mode){
    var store=syncState();
    if(!store||typeof store.begin!=="function"){
      return Promise.reject(new Error("Repositorio sync_estado no disponible."));
    }
    return store.begin("firebase",entity,periodoId,mode);
  }

  function successState(entity,periodoId,detail){
    var store=syncState();
    if(!store||typeof store.pullSuccess!=="function"){
      return Promise.reject(new Error("Repositorio sync_estado no disponible."));
    }
    return store.pullSuccess(entity,periodoId,detail);
  }

  function errorState(entity,periodoId,error,mode){
    var store=syncState();
    if(!store||typeof store.fail!=="function"){
      return Promise.resolve(null);
    }
    return store.fail("firebase",entity,periodoId,error,{mode:mode});
  }

  function pullPage(entity,options,cursor,page){
    var central=repository();
    if(!central||typeof central.list!=="function"){
      return Promise.reject(new Error("Repositorio Firebase V2 no disponible."));
    }

    var limit=Math.max(
      1,
      Math.min(1000,Number(options.limit||DEFAULT_LIMIT))
    );
    var queryOptions={
      cursor:cursor,
      includeDeleted:true,
      limit:limit,
      fullScan:options.full===true,
      readSession:options.readSession,
      readBudget:options.readBudget
    };
    if(periodScoped(entity)){
      queryOptions.periodoId=text(options.periodoId);
    }

    return central.list(entity,queryOptions).then(function(result){
      var totals={
        downloaded:Number(result.total||0),
        written:0,
        removed:0,
        conflicts:0,
        protectedPending:0,
        rejected:0
      };
      var chain=Promise.resolve();

      (result.documents||[]).forEach(function(item){
        chain=chain.then(function(){
          return processDocument(entity,item,options).then(function(processed){
            totals.written+=Number(processed.written||0);
            totals.removed+=Number(processed.removed||0);
            if(processed.conflict){ totals.conflicts+=1; }
            if(processed.protectedPending){ totals.protectedPending+=1; }
            if(processed.rejected){ totals.rejected+=1; }
          });
        });
      });

      return chain.then(function(){
        return {
          ok:true,
          entity:entity,
          page:page,
          mode:cursor.updatedAt?"incremental":"full",
          cursorBefore:clone(cursor),
          cursorAfter:normalizeCursor(result.cursorAfter),
          downloaded:totals.downloaded,
          written:totals.written,
          removed:totals.removed,
          conflicts:totals.conflicts,
          protectedPending:totals.protectedPending,
          rejected:totals.rejected,
          hasMore:result.hasMore===true,
          readAt:result.readAt||now()
        };
      });
    });
  }

  function pullEntityInternal(entity,options){
    options=Object.assign({},options||{});
    options.readSession={};
    entity=text(entity).toLowerCase();

    if(ALL_ENTITIES.indexOf(entity)<0){
      return Promise.reject(
        new Error("Entidad Firebase no soportada: "+entity+".")
      );
    }
    if(periodScoped(entity)&&!text(options.periodoId)){
      return Promise.reject(
        new Error("La entidad "+entity+" requiere período.")
      );
    }

    var periodoId=statePeriod(entity,options);
    var mode=options.full===true?"full":"incremental";
    var maxPages=Math.max(
      1,
      Math.min(MAX_PAGES,Number(options.maxPages||MAX_PAGES))
    );

    return cursorFor(
      entity,periodoId,options.full===true
    ).then(function(initial){
      return beginState(entity,periodoId,mode).then(function(){
        return initial;
      });
    }).then(function(initialCursor){
      var cursor=normalizeCursor(initialCursor);
      var pages=[];
      var total={
        downloaded:0,written:0,removed:0,
        conflicts:0,protectedPending:0,rejected:0
      };

      function next(page){
        return pullPage(entity,options,cursor,page).then(function(result){
          pages.push(result);
          Object.keys(total).forEach(function(key){
            total[key]+=Number(result[key]||0);
          });

          var previous=cursor;
          cursor=normalizeCursor(result.cursorAfter);
          var advanced=
            cursor.updatedAt!==previous.updatedAt||
            cursor.documentId!==previous.documentId;

          if(result.hasMore&&(options.full===true||page<maxPages)&&advanced){
            return next(page+1);
          }
          if(result.hasMore&&!advanced){
            throw new Error(
              "La paginación no avanzó; se detuvo para evitar un ciclo."
            );
          }
          return result;
        });
      }

      return next(1).then(function(last){
        if(options.full===true&&last.hasMore)throw new Error("Recuperación incompleta de "+entity+".");
        if(total.rejected>0)throw new Error("Se rechazaron "+total.rejected+" documentos de "+entity+". No se confirma el cursor para permitir reintentos.");
        var detail={
          ok:true,
          entity:entity,
          mode:mode,
          periodoId:periodoId,
          cursorBefore:initialCursor,
          cursorAfter:cursor,
          downloaded:total.downloaded,
          written:total.written,
          removed:total.removed,
          conflicts:total.conflicts,
          protectedPending:total.protectedPending,
          rejected:total.rejected,
          pages:pages.length,
          hasMore:last.hasMore===true,
          finishedAt:now()
        };

        return successState(entity,periodoId,{
          mode:mode,
          cursor:cursor,
          readCount:total.downloaded,
          queryCount:pages.length,
          batchCount:pages.length,
          conflictCount:total.conflicts,
          at:detail.finishedAt
        }).then(function(){
          return detail;
        });
      });
    }).catch(function(error){
      return errorState(entity,periodoId,error,mode).then(function(){
        throw error;
      });
    });
  }

  function withLock(operation,options,work){
    try{
      ensureManual(options);
    }catch(error){
      return Promise.resolve({
        ok:false,blocked:true,
        message:error.message,
        operation:operation
      });
    }

    state.running=true;
    state.operation=operation;
    state.startedAt=now();
    state.lastError="";
    emit("requisitos:firebase-sync-started",{
      operation:operation,
      manual:true,
      at:state.startedAt
    });

    return Promise.resolve().then(work).then(function(result){
      state.lastResult=result;
      emit("requisitos:firebase-sync-finished",{
        operation:operation,
        result:clone(result),
        at:now()
      });
      return result;
    }).catch(function(error){
      state.lastError=error&&error.message?error.message:String(error);
      state.lastResult={
        ok:false,
        operation:operation,
        message:state.lastError,
        at:now()
      };
      emit("requisitos:firebase-sync-error",state.lastResult);
      return state.lastResult;
    }).finally(function(){
      state.running=false;
      state.operation="";
      state.startedAt="";
    });
  }

  function pullEntity(entity,options){
    options=Object.assign({},options||{});
    return withLock(
      "pull:"+text(entity).toLowerCase(),
      options,
      function(){
        return pullEntityInternal(entity,options);
      }
    );
  }

  function defaultEntities(options){
    if(Array.isArray(options.entities)&&options.entities.length){
      return options.entities.slice();
    }
    var selected=DEFAULT_ENTITIES_GLOBAL.slice();
    if(text(options.periodoId)){
      selected=selected.concat(DEFAULT_ENTITIES_PERIOD);
    }
    return selected;
  }

  function pullAll(options){
    options=Object.assign({},options||{});
    return withLock("pull:all",options,function(){
      var selected=defaultEntities(options).filter(function(entity,index,list){
        return ALL_ENTITIES.indexOf(entity)>=0&&list.indexOf(entity)===index;
      });
      var results=[];
      var chain=Promise.resolve();

      selected.forEach(function(entity){
        chain=chain.then(function(){
          return pullEntityInternal(entity,options).then(function(result){
            results.push(result);
          });
        });
      });

      return chain.then(function(){
        return {
          ok:results.every(function(item){
            return item&&item.ok!==false;
          }),
          operation:"pull:all",
          hasMore:results.some(function(item){return item.hasMore===true;}),
          entities:selected,
          results:results,
          finishedAt:now()
        };
      });
    });
  }

  // ---------------------------------------------------------------
  // Modo tolerante: usado por "Bajar de Firebase" y por el TXT de base-scan.
  // Repara lo reparable (fechas, ID, booleanos, versión), salta solo los
  // documentos que no se pueden convertir y los reporta, sin cancelar todo.
  // ---------------------------------------------------------------
  var FALLBACK_STAMP="2000-01-01T00:00:00.000Z";
  var MAX_SKIPPED_DETAIL=300;
  function validDate(value){return !!text(value)&&Number.isFinite(Date.parse(value));}
  function coerceBool(value){
    if(typeof value==="boolean")return value;
    var t=text(value).toUpperCase();
    return ["TRUE","SI","SÍ","1","ACTIVO","YES","S"].indexOf(t)>=0;
  }
  function collectionPayload(payload){
    // Acepta {coleccion:[...]} (base-scan web) y el respaldo administrativo {colecciones:{...}}.
    return payload&&payload.colecciones&&typeof payload.colecciones==="object"&&!Array.isArray(payload.colecciones)?payload.colecciones:payload;
  }
  function documentsOf(value){
    if(Array.isArray(value))return value.map(function(item){
      if(item&&typeof item==="object"&&item.data&&typeof item.data==="object"&&!Array.isArray(item.data)&&(item.path||item.exists!==undefined)){
        return Object.assign({id:item.id},item.data);
      }
      return item;
    });
    if(value&&typeof value==="object")return Object.keys(value).map(function(key){
      var row=value[key];return row&&typeof row==="object"&&!Array.isArray(row)?Object.assign({id:key},row):row;
    });
    return null;
  }
  function repairDocument(entity,data){
    data=clone(data);var fixes=[];
    var id=text(data.firebaseDocumentId||data.id);
    if(id){if(text(data.id)!==id){data.id=id;}data.firebaseDocumentId=id;}
    if(!validDate(data.updatedAt)){
      var alt=[data.createdAt,data.fechaActualizacion,data.ultimaSincronizacion,data.fecha].find(validDate);
      data.updatedAt=alt?text(alt):FALLBACK_STAMP;fixes.push("updatedAt");
    }
    if(data.createdAt!==undefined&&text(data.createdAt)&&!validDate(data.createdAt)){data.createdAt=data.updatedAt;fixes.push("createdAt");}
    if((entity==="historial"||entity==="importaciones")&&!validDate(data.createdAt)){data.createdAt=data.updatedAt;fixes.push("createdAt");}
    if(data.eliminado!==undefined&&typeof data.eliminado!=="boolean"){data.eliminado=coerceBool(data.eliminado);fixes.push("eliminado");}
    if(data.eliminado===true&&!validDate(data.eliminadoEn)){data.eliminadoEn=data.updatedAt;fixes.push("eliminadoEn");}
    if(data.version!==undefined){var v=Number(data.version);if(!Number.isInteger(v)||v<1){data.version=Math.max(1,Math.round(v)||1);fixes.push("version");}}
    if((entity==="periodos"||entity==="carreras")&&data.activo!==undefined&&typeof data.activo!=="boolean"){data.activo=coerceBool(data.activo);fixes.push("activo");}
    return {data:data,id:id,fixes:fixes};
  }
  function inspectTolerant(payload,reverse,validator,schema){
    var physical=schema.collections||{};
    var source=collectionPayload(payload);
    var byEntity=Object.create(null),indexByEntity=Object.create(null),counts={},total=0,deleted=0,repaired=0,duplicates=0;
    var skipped=[],skippedCount=0,ignored=[];
    function skip(name,id,reason){skippedCount++;if(skipped.length<MAX_SKIPPED_DETAIL)skipped.push({coleccion:name,id:text(id),motivo:text(reason)});}
    Object.keys(source||{}).forEach(function(name){
      if(name.charAt(0)==="_"){ignored.push({coleccion:name,motivo:"Sección informativa del archivo; no contiene datos."});return;}
      var entity=ALL_ENTITIES.find(function(key){return physical[key]===name||key===name||text(physical[key]).toLowerCase()===text(name).toLowerCase();});
      if(!entity){ignored.push({coleccion:name,motivo:"Colección que BDLocal no guarda localmente."});return;}
      var list=documentsOf(source[name]);
      if(!list){ignored.push({coleccion:name,motivo:"Formato no reconocido."});return;}
      if(!byEntity[entity]){byEntity[entity]=[];indexByEntity[entity]=Object.create(null);}
      var target=byEntity[entity],index=indexByEntity[entity];
      list.forEach(function(raw,position){
        var label=name+" (fila "+(position+1)+")";
        if(!raw||typeof raw!=="object"||Array.isArray(raw)){skip(name,"",label+": documento inválido.");return;}
        var fixed=repairDocument(entity,raw);
        var data=fixed.data,id=fixed.id;
        if(!id){skip(name,"",label+": documento sin ID.");return;}
        var check=validator.validate(entity,data,{documentId:id});
        // El ID físico puede tener un formato antiguo; BDLocal arma su ID local por contenido.
        var errors=(check.errors||[]).filter(function(message){return !/ID remoto no coincide/i.test(message);});
        if(errors.length){skip(name,id,errors.join(" "));return;}
        if(data.eliminado!==true&&!isEmptyRequirementsDocument(entity,data)){
          var converted=reverse.toLocal(entity,data,{documentId:id,allowInvalid:true});
          if(!converted.ok){skip(name,id,(converted.errors||[]).join(" ")||"No se pudo convertir.");return;}
        }
        if(fixed.fixes.length)repaired++;
        var item={documentId:id,data:data,assumedStamp:fixed.fixes.indexOf("updatedAt")>=0};
        if(index[id]!==undefined){
          duplicates++;
          var previous=target[index[id]];
          if(text(previous.data.updatedAt)<=text(data.updatedAt)){
            if(previous.data.eliminado===true)deleted--;
            if(data.eliminado===true)deleted++;
            target[index[id]]=item;
          }
          return;
        }
        index[id]=target.length;target.push(item);total++;
        if(data.eliminado===true)deleted++;
      });
      counts[name]=(counts[name]||0)+list.length;
    });
    if(!total)throw new Error(skippedCount?"Ningún documento se pudo usar. Primer problema: "+(skipped[0]&&skipped[0].motivo):"El archivo no contiene colecciones de Requisitos para importar.");
    return {byEntity:byEntity,counts:counts,total:total,deleted:deleted,repaired:repaired,duplicates:duplicates,skipped:skipped,skippedCount:skippedCount,ignored:ignored,tolerant:true};
  }

  // Native Firebase TXT/JSON export: physical collection names, arrays of documents.
  // Preflight every record before writing anything. Do not modify remote cursors.
  function inspectBackup(payload,options){
    options=options||{};
    if(typeof payload==="string")payload=JSON.parse(payload.replace(/^\uFEFF/,"").trim());
    if(!payload||typeof payload!=="object"||Array.isArray(payload))throw new Error("El respaldo debe ser un objeto JSON con colecciones de Firebase.");
    var reverse=reverseMapper(),validator=window.RequisitosFirebaseValidator,schema=window.RequisitosFirebaseSchema;
    if(!reverse||!validator||!schema)throw new Error("Los validadores de BDLocal no están disponibles.");
    if(options.tolerant===true)return inspectTolerant(payload,reverse,validator,schema);
    var byEntity=Object.create(null),counts={},total=0,deleted=0;
    var physical=schema.collections||{};
    Object.keys(payload).forEach(function(name){
      var entity=ALL_ENTITIES.find(function(key){return physical[key]===name||key===name;});
      if(!entity)throw new Error("Colección no soportada por este importador: "+name+". No se omitirá información.");
      if(byEntity[entity])throw new Error("Colección duplicada: "+name+".");
      if(!Array.isArray(payload[name]))throw new Error("La colección "+name+" debe contener una lista de documentos.");
      var seen=Object.create(null);
      byEntity[entity]=payload[name].map(function(data,index){
        var label=name+" (fila "+(index+1)+")";
        if(!data||typeof data!=="object"||Array.isArray(data))throw new Error("Documento inválido en "+label+".");
        var id=text(data.firebaseDocumentId||data.id);
        if(!id||seen[id]||(data.id&&data.firebaseDocumentId&&text(data.id)!==text(data.firebaseDocumentId)))throw new Error("ID ausente, repetido o inconsistente en "+label+".");
        seen[id]=true;
        if(!text(data.updatedAt)||!Number.isFinite(Date.parse(data.updatedAt)))throw new Error("Fecha updatedAt inválida en "+label+".");
        var check=validator.validate(entity,data,{documentId:id});
        if(!check.ok)throw new Error("Validación fallida en "+label+": "+check.errors.join(" "));
        if(data.eliminado===true){deleted++;}
        else if(!isEmptyRequirementsDocument(entity,data)){
          var converted=reverse.toLocal(entity,data,{documentId:id});
          if(!converted.ok)throw new Error("No se pudo convertir "+label+": "+(converted.errors||[]).join(" "));
        }
        total++;
        return {documentId:id,data:clone(data)};
      });
      counts[name]=byEntity[entity].length;
    });
    if(!total)throw new Error("El archivo no contiene documentos para importar.");
    return {byEntity:byEntity,counts:counts,total:total,deleted:deleted};
  }
  function previewBackup(payload,options){
    var plan=inspectBackup(payload,options);
    return {counts:plan.counts,total:plan.total,deleted:plan.deleted,repaired:plan.repaired||0,duplicates:plan.duplicates||0,skippedCount:plan.skippedCount||0,skipped:plan.skipped||[],ignored:plan.ignored||[]};
  }
  function importBackup(payload,options){
    options=Object.assign({},options||{});
    var tolerant=options.tolerant===true;
    return withLock("import:backup",options,function(){
      var plan=inspectBackup(payload,{tolerant:tolerant}),processed=0;
      var summary={ok:true,operation:"import:backup",tolerant:tolerant,total:plan.total,counts:plan.counts,deleted:plan.deleted,downloaded:0,written:0,removed:0,conflicts:0,protectedPending:0,skippedNewer:0,rejected:0,externalReads:0,externalWrites:0,
        repaired:plan.repaired||0,duplicates:plan.duplicates||0,skippedCount:plan.skippedCount||0,skipped:(plan.skipped||[]).slice(),ignored:plan.ignored||[]};
      var chain=buildImportContext().then(function(context){importContext=context;});
      ALL_ENTITIES.forEach(function(entity){
        (plan.byEntity[entity]||[]).forEach(function(item){
          chain=chain.then(function(){
            return processDocument(entity,item,{fromBackup:true,allowInvalid:tolerant,preferRemote:options.preferRemote===true}).catch(function(error){
              if(!tolerant)throw error;
              return {ok:false,rejected:true,errors:[error&&error.message?error.message:String(error)]};
            }).then(function(result){
              if(result.rejected){
                if(!tolerant)throw new Error("Documento rechazado en "+entity+". La importación no se completó.");
                summary.rejected++;summary.skippedCount++;
                if(summary.skipped.length<MAX_SKIPPED_DETAIL)summary.skipped.push({coleccion:entity,id:item.documentId,motivo:(result.errors||[]).join(" ")||"No se pudo guardar."});
                processed++;
                if(typeof options.onProgress==="function"&&(processed%25===0||processed===plan.total))options.onProgress(processed,plan.total,entity);
                return;
              }
              summary.downloaded++;summary.written+=Number(result.written||0);summary.removed+=Number(result.removed||0);
              if(result.conflict)summary.conflicts++;
              if(result.protectedPending)summary.protectedPending++;
              if(result.skippedNewer)summary.skippedNewer++;
              processed++;
              if(typeof options.onProgress==="function"&&(processed%25===0||processed===plan.total))options.onProgress(processed,plan.total,entity);
            });
          });
        });
      });
      return chain.then(function(){
        summary.complete=processed===plan.total&&summary.conflicts===0&&summary.protectedPending===0&&summary.skippedNewer===0&&summary.rejected===0;
        summary.finishedAt=now();return summary;
      }).finally(function(){importContext=null;});
    });
  }

  function pushPending(options){
    options=Object.assign({},options||{});
    return withLock("push:pending",options,function(){
      var sync=window.BDLSyncV2;
      if(!sync||typeof sync.request!=="function"){
        throw new Error("BDLSyncV2 no está disponible.");
      }
      return sync.request(Object.assign({},options,{
        manual:true,
        targets:["firebase"],
        target:"firebase"
      }));
    });
  }

  function status(){
    var store=syncState();
    var detail=store&&typeof store.list==="function"
      ? store.list({target:"firebase"})
      : Promise.resolve([]);
    var conflictRepo=conflicts();
    var conflictList=conflictRepo&&typeof conflictRepo.list==="function"
      ? conflictRepo.list({estado:"ABIERTO"})
      : Promise.resolve([]);

    return Promise.all([detail,conflictList]).then(function(values){
      return {
        ok:!state.lastError,
        version:VERSION,
        manualOnly:true,
        automatic:false,
        running:state.running,
        operation:state.operation,
        startedAt:state.startedAt,
        lastResult:clone(state.lastResult),
        lastError:state.lastError,
        entities:ALL_ENTITIES.slice(),
        syncStates:values[0],
        openConflicts:values[1].length
      };
    });
  }

  window.RequisitosFirebaseSyncEngine={
    version:VERSION,
    manualOnly:true,
    automatic:false,
    entities:ALL_ENTITIES.slice(),
    periodScoped:periodScoped,
    pullEntity:pullEntity,
    pullAll:pullAll,
    previewBackup:previewBackup,
    importBackup:importBackup,
    pushPending:pushPending,
    status:status,
    isRunning:function(){ return state.running; },
    processDocument:processDocument,
    entityForChange:entityForChange,
    defaultEntities:defaultEntities
  };
})(window);

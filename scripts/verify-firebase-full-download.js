"use strict";
/* Verifica "Bajar de Firebase" y la carga del TXT de base-scan con datos reales imperfectos:
   - más de 1000 documentos (paginación),
   - documentos sin updatedAt o con fechas Timestamp,
   - IDs con formato antiguo,
   - una colección sin permiso de lectura,
   - documentos incompletos que se deben omitir sin cancelar el resto. */
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");

const P="2026-04__2026-09";
const STUDENTS=2500;
const stamp="2026-09-01T10:00:00.000Z";
const ts=(iso)=>({toDate(){return new Date(iso);}});
const ced=(i)=>String(1000000000+i);

function buildRemote(){
  const remote={periodos:[],carreras:[],Estudiante:[],matriculas:[],requisitos:[],notas:[],importaciones:[],historial:null};
  remote.periodos.push({id:P,data:{periodoId:P,label:"Abril a septiembre 2026",activo:"SI",updatedAt:ts(stamp)}});
  remote.carreras.push({id:"C1",data:{codigoCarrera:"C1",nombreCarrera:"ADMINISTRACION",activo:true}});
  for(let i=0;i<STUDENTS;i++){
    const c=ced(i);
    const data={cedula:c,nombres:"ESTUDIANTE "+i,codigoCarreraActual:"C1"};
    if(i%3!==0)data.updatedAt=stamp; // un tercio sin updatedAt
    remote.Estudiante.push({id:c,data});
    // ID antiguo (cedula__periodo) en la mitad de las matrículas
    const enrollId=i%2?P+"__"+c:c+"__"+P;
    remote.matriculas.push({id:enrollId,data:{cedula:c,periodoId:P,nombreCarrera:"ADMINISTRACION",codigoCarrera:"C1",estadoMatricula:"ACTIVO",retirado:false,updatedAt:stamp}});
  }
  remote.requisitos.push({id:P+"__"+ced(0),data:{cedula:ced(0),periodoId:P,valores:{Academico:"CUMPLE"},updatedAt:stamp}});
  remote.requisitos.push({id:P+"__"+ced(1),data:{cedula:ced(1),periodoId:P,updatedAt:stamp}}); // sin valores -> omitido
  remote.importaciones.push({id:"imp1",data:{periodoId:P,archivoNombre:"lista.xlsx",createdAt:stamp,updatedAt:stamp}});
  return remote;
}

function fakeFirestore(remote,counter){
  function query(name,state){
    return {
      orderBy(){return query(name,state);},
      limit(n){return query(name,Object.assign({},state,{limit:n}));},
      startAfter(doc){return query(name,Object.assign({},state,{after:doc.id}));},
      get(){
        counter.queries++;
        const rows=remote[name];
        if(rows===null)return Promise.reject(new Error("Missing or insufficient permissions."));
        const sorted=(rows||[]).slice().sort((a,b)=>a.id.localeCompare(b.id));
        const start=state.after?sorted.findIndex(r=>r.id===state.after)+1:0;
        const page=sorted.slice(start,start+(state.limit||1e9));
        counter.reads+=page.length;
        return Promise.resolve({docs:page.map(r=>({id:r.id,data:()=>Object.assign({},r.data)}))});
      }
    };
  }
  return {collection(name){return query(name,{});}};
}

function makeSandbox(remote,counter,calls){
  const stores=new Map();
  const table=(name)=>{if(!stores.has(name))stores.set(name,new Map());return stores.get(name);};
  const sandbox={console,Date,Math,JSON,Number,Object,Array,String,Boolean,RegExp,Promise,Set,Map,URL,setTimeout,clearTimeout,
    CustomEvent:function(name,options){this.type=name;this.detail=options&&options.detail;},
    dispatchEvent(event){calls.events.push(event.type);return true;},
    location:{href:"file:///app/Carga/carga.html"},
    document:{currentScript:null,scripts:[],readyState:"complete",addEventListener(){}},
    RequisitosFirebaseRepository:{ensureFirestore(){return Promise.resolve(fakeFirestore(remote,counter));},writeChecked(){throw Error("No debe escribir en Firebase");}},
    BDLRepoCambios:{pending(){return Promise.resolve([]);}},
    BDLRepoConflictos:{save(row){return Promise.resolve(row);}},
    BDLRepoSyncEstado:{},
    BDLRepositories:{get(name){if(name==="requisitos")return {list(o){calls.reqList.push(o);return Promise.resolve([...table("requisitos_estudiante").values()].filter(r=>(!o.cedula||r.cedula===o.cedula)&&(!o.periodoId||r.periodoId===o.periodoId)));}};}},
    BL2DB:{get(name,id){return Promise.resolve(table(name).get(id)||null);},bulkPut(name,rows){rows.forEach(r=>table(name).set(r.id||r.idEstudiantePeriodo||r.cedula,r));return Promise.resolve(rows);},remove(name,id){return Promise.resolve(table(name).delete(id));}},
    ConCarga:{manualRefresh(o){calls.refresh.push(o);return Promise.resolve({});}}
  };
  sandbox.window=sandbox;
  const ctx=vm.createContext(sandbox);
  ["schema.v2","identity","validator.v2","reverse-mapper.v2","sync-engine.v2","full-download"].forEach(name=>{
    const file="BDLocal/firebase/bdl.firebase."+name+".js";
    new vm.Script(fs.readFileSync(path.join(root,file),"utf8"),{filename:file}).runInContext(ctx);
  });
  return {sandbox,table};
}

(async()=>{
  // 1) Bajar de Firebase
  const counter={queries:0,reads:0},calls={events:[],refresh:[],reqList:[]},progress=[];
  const remote=buildRemote();
  const {sandbox,table}=makeSandbox(remote,counter,calls);
  const api=sandbox.RequisitosFirebaseFullDownload;
  assert.ok(api,"Debe exponerse RequisitosFirebaseFullDownload");
  const summary=await api.downloadAll({onProgress:(p)=>progress.push(p.percent)});
  const r=summary.import;

  assert.equal(summary.ok,true);
  assert.equal(summary.read.Estudiante,STUDENTS,"Debe leer todos los estudiantes, pasando de 1000 por página");
  assert.ok(counter.queries>=3+7,"Debe paginar Estudiante y matriculas");
  assert.equal(summary.partial,true,"Una colección sin permiso marca la descarga como parcial");
  assert.ok(summary.readErrors.historial,"El error de historial debe informarse");
  assert.equal(table("personas").size,STUDENTS,"Todos los estudiantes, con o sin updatedAt, deben quedar en personas");
  assert.equal(table("matriculas_periodo").size,STUDENTS,"Las matrículas con ID antiguo también deben guardarse");
  assert.ok(table("periodos").size>=1,"El período debe guardarse");
  assert.equal(table("requisitos_estudiante").size,1,"El requisito válido se guarda");
  assert.equal(r.skippedCount,1,"Solo el requisito sin valores se omite");
  assert.match(r.skipped[0].motivo,/valores/);
  assert.ok(r.repaired>=Math.floor(STUDENTS/3),"Los documentos sin fecha se reparan");
  assert.equal(r.rejected,0);
  assert.equal(calls.refresh.length,1,"Debe refrescar las pantallas al terminar");
  assert.equal(progress[progress.length-1],100);
  assert.ok(api.describe(summary).includes("Omitidos por datos incompletos: 1"));

  // Rendimiento: la tabla de requisitos se lee una sola vez por importación, no por documento
  assert.equal(calls.reqList.length,1,"Requisitos debe precargarse una vez (se leyó "+calls.reqList.length+" veces)");

  // Repetir no duplica
  const again=await api.downloadAll({});
  assert.equal(table("personas").size,STUDENTS,"Repetir la descarga no duplica");
  assert.equal(again.import.rejected,0);

  // Reimportar con un requisito menos lo elimina localmente (reemplazo completo del documento)
  remote.requisitos[0].data.valores={Academico:"CUMPLE",Ingles:"CUMPLE"};
  await api.downloadAll({});
  assert.equal(table("requisitos_estudiante").size,2,"Se agregan los requisitos nuevos del documento");
  remote.requisitos[0].data.valores={Ingles:"CUMPLE"};
  remote.requisitos[0].data.updatedAt="2026-10-01T10:00:00.000Z";
  await api.downloadAll({});
  assert.equal(table("requisitos_estudiante").size,1,"El requisito retirado en Firebase se elimina localmente");

  // Un documento sin fecha en Firebase actualiza la copia local aunque esta tenga fecha
  const c3=ced(3);
  table("personas").get(c3)._firebaseUpdatedAt="2026-11-30T00:00:00.000Z";
  remote.Estudiante.find(r=>r.id===c3).data.nombres="NOMBRE CORREGIDO";
  await api.downloadAll({});
  const person=table("personas").get(c3);
  assert.match(JSON.stringify(person),/NOMBRE CORREGIDO/,"Sin fecha en Firebase, gana Firebase");

  // En vivo gana Firebase aunque la copia local tenga fecha más nueva (sin cambios pendientes)
  const c4=ced(4);
  table("personas").get(c4)._firebaseUpdatedAt="2027-01-01T00:00:00.000Z";
  remote.Estudiante.find(r=>r.id===c4).data.nombres="DESDE FIREBASE";
  const live=await api.downloadAll({});
  assert.match(JSON.stringify(table("personas").get(c4)),/DESDE FIREBASE/,"En la descarga en vivo gana Firebase");
  assert.equal(live.import.skippedNewer,0);

  // 2) TXT de base-scan (BOM, _errores, Timestamp ya convertido, objeto con id)
  const counter2={queries:0,reads:0},calls2={events:[],refresh:[],reqList:[]};
  const fresh=makeSandbox(buildRemote(),counter2,calls2);
  const txt={
    Estudiante:[{id:ced(7),cedula:ced(7),nombres:"DEL TXT"},{id:ced(8),cedula:ced(8),nombres:"OTRO",updatedAt:stamp}],
    periodos:[{id:P,periodoId:P,label:"Abril a septiembre 2026",activo:true}],
    matriculas:[{id:ced(7)+"__"+P,cedula:ced(7),periodoId:P,estadoMatricula:"ACTIVO",updatedAt:stamp}],
    requisitos:[{id:P+"__"+ced(7),cedula:ced(7),periodoId:P,valores:{Ingles:"CUMPLE"}}],
    _errores:{historial:"Missing or insufficient permissions."}
  };
  const file={name:"utet-4387a_20261211_0800.txt",text:()=>Promise.resolve("﻿"+JSON.stringify(txt,null,2))};
  const fromFile=await fresh.sandbox.RequisitosFirebaseFullDownload.importFile(file,{});
  assert.equal(fromFile.ok,true);
  assert.equal(counter2.queries,0,"El TXT no consulta Firebase");
  assert.equal(fresh.table("personas").size,2);
  assert.equal(fresh.table("matriculas_periodo").size,1);
  assert.equal(fresh.table("requisitos_estudiante").size,1);
  assert.ok(fromFile.import.ignored.some(x=>x.coleccion==="_errores"),"_errores se ignora sin fallar");
  assert.equal(calls2.refresh.length,1);

  // Un TXT antiguo NO pisa una copia local más nueva
  fresh.table("personas").get(ced(8))._firebaseUpdatedAt="2027-01-01T00:00:00.000Z";
  const oldFile=await fresh.sandbox.RequisitosFirebaseFullDownload.importFile(file,{});
  assert.equal(oldFile.import.skippedNewer,1,"El TXT antiguo respeta la copia local más nueva");

  // 3) Un archivo que no es JSON da un mensaje claro
  await assert.rejects(fresh.sandbox.RequisitosFirebaseFullDownload.importFile({name:"x.txt",text:()=>Promise.resolve("hola")},{}),/formato de respaldo/);

  console.log("VERIFICACIÓN BAJAR DE FIREBASE: OK ("+STUDENTS+" estudiantes, "+counter.reads+" lecturas simuladas)");
})().catch(error=>{console.error("VERIFICACIÓN BAJAR DE FIREBASE: ERROR",error);process.exit(1);});

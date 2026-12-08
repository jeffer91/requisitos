"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const stores=new Map(), pending=[], conflicts=[];
let writes=0,remoteCalls=0;
const table=name=>{if(!stores.has(name))stores.set(name,new Map());return stores.get(name);};
const stamp="2026-09-01T10:00:00.000Z",newer="2026-12-01T10:00:00.000Z";
const period="2026-04__2026-09",cedula="1000000001",id=period+"__"+cedula;
const meta=(id,extra)=>({id,firebaseDocumentId:id,createdAt:stamp,updatedAt:stamp,version:1,dataHash:"h123",eliminado:false,eliminadoEn:"",...extra});
const payload={
 Estudiante:[meta(cedula,{cedula,nombres:"PRUEBA",codigoCarreraActual:"C1"})],
 periodos:[meta(period,{periodoId:period,label:"Abril a septiembre 2026",activo:true})],
 carreras:[meta("C1",{codigoCarrera:"C1",nombreCarrera:"PRUEBA",activo:true})],
 matriculas:[meta(id,{cedula,periodoId:period,nombreCarrera:"PRUEBA",codigoCarrera:"C1",estadoMatricula:"ACTIVO",retirado:false})],
 requisitos:[meta(id,{cedula,periodoId:period,valores:{Academico:"SI"},observaciones:"prueba"})],
 historial:[meta("h1",{entidad:"estudiantes",entidadId:cedula,accion:"CREAR"})],
 importaciones:[meta("i1",{periodoId:period,archivoNombre:"prueba.xlsx"})]
};
const sandbox={console,Date,Math,JSON,Number,Object,Array,String,Boolean,RegExp,Promise,Set,Map,
 CustomEvent:function(name,options){this.type=name;this.detail=options.detail;},
 dispatchEvent(){},
 RequisitosFirebaseRepository:{list(){remoteCalls++;throw Error("No debe consultar Firebase");},writeChecked(){remoteCalls++;throw Error("No debe escribir en Firebase");}},
 BDLRepoCambios:{pending(target,opts){return Promise.resolve(pending.filter(x=>!opts.cedula||x.cedula===opts.cedula));}},
 BDLRepoConflictos:{save(row){conflicts.push(row);return Promise.resolve(row);}},
 BDLRepositories:{get(name){if(name==="requisitos")return {list(opts){return Promise.resolve([...table("requisitos_estudiante").values()].filter(r=>r.cedula===opts.cedula&&r.periodoId===opts.periodoId));}};}},
 BL2DB:{get(name,id){return Promise.resolve(table(name).get(id)||null);},bulkPut(name,rows){writes+=rows.length;rows.forEach(r=>table(name).set(r.id,r));return Promise.resolve(rows);},remove(name,id){return Promise.resolve(table(name).delete(id));}}
};sandbox.window=sandbox;
const ctx=vm.createContext(sandbox);
["schema.v2","identity","validator.v2","reverse-mapper.v2","sync-engine.v2"].forEach(name=>{
 const file="BDLocal/firebase/bdl.firebase."+name+".js";new vm.Script(fs.readFileSync(path.join(root,file),"utf8"),{filename:file}).runInContext(ctx);
});
(async()=>{
 const engine=sandbox.RequisitosFirebaseSyncEngine;
 const preview=engine.previewBackup("\uFEFF"+JSON.stringify(payload));
 assert.equal(preview.total,7);assert.equal(writes,0);
 const result=await engine.importBackup(payload,{manual:true});
 assert.equal(result.ok,true,result.message);assert.equal(result.downloaded,7);assert.equal(result.complete,true);assert.equal(remoteCalls,0);
 assert.equal(table("personas").size,1);assert.equal(table("matriculas_periodo").size,1);assert.equal(table("requisitos_estudiante").size,1);
 assert.equal(table("logs").size,1);assert.equal(table("importaciones").size,1);
 const retry=await engine.importBackup(payload,{manual:true});assert.equal(retry.complete,true);assert.equal(table("personas").size,1);
 const before=writes;
 const invalid=JSON.parse(JSON.stringify(payload));invalid.EstudiantesPeriodo=[];
 const rejected=await engine.importBackup(invalid,{manual:true});assert.equal(rejected.ok,false);assert.equal(writes,before);
 table("personas").get(cedula)._firebaseUpdatedAt=newer;
 const old=await engine.importBackup(payload,{manual:true});assert.equal(old.ok,true);assert.equal(old.skippedNewer,1);assert.equal(old.complete,false);
 pending.push({id:"local1",tabla:"personas",cedula});
 const changed=JSON.parse(JSON.stringify(payload));changed.Estudiante[0].dataHash="hdiferente";
 const protectedResult=await engine.importBackup(changed,{manual:true});assert.equal(protectedResult.ok,true);assert.equal(protectedResult.conflicts,1);assert.equal(conflicts.length,1);
 assert.equal(remoteCalls,0);
 console.log("VERIFICACIÓN IMPORTACIÓN RESPALDO FIREBASE: OK");
})().catch(error=>{console.error(error);process.exit(1);});

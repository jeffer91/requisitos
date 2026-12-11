"use strict";
/* =========================================================
Diagnóstico de la base externa (Firebase real), SOLO LECTURA.
- Lee todas las colecciones que usa Requisitos por la API REST pública.
- Pasa los datos por el MISMO motor que usa "Bajar de Firebase"
  (validador, mapeador inverso y motor V2) y simula el guardado en BDLocal.
- Informa solo totales y motivos agrupados: nunca cédulas, nombres ni IDs,
  porque los registros de GitHub Actions son públicos.
Uso: node scripts/diagnostico-firebase-real.js [salida.md]
========================================================= */
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");

const PROJECT=process.env.FIREBASE_PROJECT_ID||"utet-4387a";
const API_KEY=process.env.FIREBASE_WEB_API_KEY||"AIzaSyCaHf1C0BB0X_H3BDZ1o-UDAsPmLTjsZLA";
const BASE=`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const out=process.argv[2]||"";

function decode(value){
  if(!value||typeof value!=="object")return null;
  if("nullValue" in value)return null;
  if("stringValue" in value)return value.stringValue;
  if("booleanValue" in value)return value.booleanValue;
  if("integerValue" in value)return Number(value.integerValue);
  if("doubleValue" in value)return Number(value.doubleValue);
  if("timestampValue" in value)return value.timestampValue;
  if("referenceValue" in value)return value.referenceValue;
  if("geoPointValue" in value)return value.geoPointValue;
  if("bytesValue" in value)return value.bytesValue;
  if("arrayValue" in value)return (value.arrayValue.values||[]).map(decode);
  if("mapValue" in value){const o={};Object.entries(value.mapValue.fields||{}).forEach(([k,v])=>{o[k]=decode(v);});return o;}
  return null;
}

async function readCollection(name){
  const rows=[];let token="";let pages=0;
  do{
    const url=`${BASE}/${encodeURIComponent(name)}?pageSize=1000${token?"&pageToken="+encodeURIComponent(token):""}&key=${API_KEY}`;
    const res=await fetch(url);
    if(!res.ok){const body=await res.text();throw new Error(`HTTP ${res.status}: ${body.slice(0,200)}`);}
    const json=await res.json();pages++;
    (json.documents||[]).forEach(doc=>{
      const data={};Object.entries(doc.fields||{}).forEach(([k,v])=>{data[k]=decode(v);});
      const id=doc.name.split("/").pop();
      rows.push(Object.assign({},data,{id,firebaseDocumentId:data.firebaseDocumentId||id}));
    });
    token=json.nextPageToken||"";
  }while(token&&pages<500);
  return rows;
}

function sandboxWithEngine(){
  const stores=new Map();
  const table=n=>{if(!stores.has(n))stores.set(n,new Map());return stores.get(n);};
  const sb={console,Date,Math,JSON,Number,Object,Array,String,Boolean,RegExp,Promise,Set,Map,URL,setTimeout,clearTimeout,
    CustomEvent:function(n,o){this.type=n;this.detail=o&&o.detail;},dispatchEvent(){return true;},
    BDLRepoCambios:{pending(){return Promise.resolve([]);}},
    BDLRepoConflictos:{save(r){return Promise.resolve(r);}},
    BDLRepositories:{get(n){if(n==="requisitos")return {list(o){return Promise.resolve([...table("requisitos_estudiante").values()].filter(r=>(!o.cedula||r.cedula===o.cedula)&&(!o.periodoId||r.periodoId===o.periodoId)));}};}},
    BL2DB:{get(n,id){return Promise.resolve(table(n).get(id)||null);},bulkPut(n,rows){rows.forEach(r=>table(n).set(r.id||r.idEstudiantePeriodo||r.cedula,r));return Promise.resolve(rows);},remove(n,id){return Promise.resolve(table(n).delete(id));}}
  };
  sb.window=sb;const ctx=vm.createContext(sb);
  ["schema.v2","identity","validator.v2","reverse-mapper.v2","sync-engine.v2"].forEach(name=>{
    const file="BDLocal/firebase/bdl.firebase."+name+".js";
    new vm.Script(fs.readFileSync(path.join(root,file),"utf8"),{filename:file}).runInContext(ctx);
  });
  return {sb,table,stores};
}

// Quita datos personales de los mensajes antes de publicarlos.
function scrub(message){return String(message||"").replace(/\d{6,}/g,"#").replace(/\(fila \d+\)/g,"(fila n)").slice(0,180);}
function group(list){const m=new Map();list.forEach(x=>{const k=x.coleccion+" — "+scrub(x.motivo);m.set(k,(m.get(k)||0)+1);});return [...m.entries()].sort((a,b)=>b[1]-a[1]);}

(async()=>{
  const started=Date.now();
  const {sb,table,stores}=sandboxWithEngine();
  const collections=sb.RequisitosFirebaseSchema.collections;
  const order=["periodos","carreras","estudiantes","matriculas","requisitos","notas","importaciones","historial"];
  const payload={},stats=[],errors=[];
  for(const entity of order){
    const name=collections[entity];
    try{
      const rows=await readCollection(name);
      payload[name]=rows;
      stats.push({entity,name,total:rows.length,
        sinFecha:rows.filter(r=>!r.updatedAt||!Number.isFinite(Date.parse(r.updatedAt))).length,
        eliminados:rows.filter(r=>r.eliminado===true).length});
    }catch(error){errors.push({name,message:scrub(error.message)});stats.push({entity,name,total:"ERROR"});}
  }
  const engine=sb.RequisitosFirebaseSyncEngine;
  const L=[];
  L.push("# Diagnóstico de Firebase real ("+PROJECT+")","","Solo lectura. Fecha: "+new Date().toISOString(),"");
  L.push("## 1. Lectura de colecciones","","| Colección | Documentos | Sin fecha (updatedAt) | Bajas lógicas |","|---|---:|---:|---:|");
  stats.forEach(s=>L.push(`| ${s.name} | ${s.total} | ${s.sinFecha??"—"} | ${s.eliminados??"—"} |`));
  if(errors.length){L.push("","**Errores de lectura:**");errors.forEach(e=>L.push(`- ${e.name}: ${e.message}`));}

  // Sistema anterior (estricto): ¿habría aceptado los datos?
  let strict="aceptaba todo";
  try{engine.previewBackup(payload);}catch(error){strict="RECHAZABA la descarga completa: "+scrub(error.message);}
  L.push("","## 2. Sistema anterior (estricto)","",strict);

  // Sistema nuevo (tolerante) + guardado simulado en BDLocal
  L.push("","## 3. Botón \"Bajar de Firebase\" (sistema nuevo)","");
  let ok=false;
  try{
    const result=await engine.importBackup(payload,{manual:true,tolerant:true});
    if(result.ok===false)throw new Error(result.message);
    ok=true;
    L.push(`- Documentos utilizables: **${result.total}**; guardados: **${result.downloaded}**`);
    L.push(`- Reparados automáticamente: ${result.repaired}; duplicados resueltos: ${result.duplicates}`);
    L.push(`- Omitidos por datos incompletos: **${result.skippedCount}**`);
    L.push(`- Colecciones ignoradas: ${(result.ignored||[]).map(x=>x.coleccion).join(", ")||"ninguna"}`);
    if(result.skippedCount){
      L.push("","**Motivos de omisión (agrupados):**","","| Colección — motivo | Cantidad |","|---|---:|");
      group(result.skipped).slice(0,25).forEach(([k,n])=>L.push(`| ${k.replace(/\|/g,"/")} | ${n} |`));
      if(result.skippedCount>result.skipped.length)L.push("","(Se muestran los motivos de los primeros "+result.skipped.length+" omitidos.)");
    }
    L.push("","**Filas que quedarían en BDLocal (reparto del sistema):**","","| Tabla local | Filas |","|---|---:|");
    [...stores.entries()].sort().forEach(([n,m])=>L.push(`| ${n} | ${m.size} |`));
    // Coherencia: cada matrícula debe tener su persona
    const personas=table("personas"),mats=[...table("matriculas_periodo").values()];
    const huerfanas=mats.filter(m=>!personas.has(m.cedula)).length;
    const periodos=new Set([...table("periodos").keys()]);
    const sinPeriodo=mats.filter(m=>m.periodoId&&!periodos.has(m.periodoId)).length;
    L.push("","**Coherencia:**",`- Matrículas sin estudiante: ${huerfanas}`,`- Matrículas de un período inexistente: ${sinPeriodo}`);
  }catch(error){L.push("**La importación falló:** "+scrub(error.message));}
  L.push("","Duración: "+Math.round((Date.now()-started)/1000)+" s");
  const md=L.join("\n");
  console.log(md);
  if(out)fs.writeFileSync(out,md+"\n");
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md+"\n");
  process.exit(ok&&!errors.length?0:1);
})().catch(error=>{console.error("Diagnóstico fallido:",scrub(error.message));process.exit(1);});

"use strict";
// Solo Firebase: Google Sheets y Supabase quedan ocultos en la interfaz (el código se conserva).
const fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const root=path.resolve(__dirname,"..");
const read=f=>fs.readFileSync(path.join(root,f),"utf8");
const errors=[];const ok=(c,m)=>{if(!c)errors.push(m);};
const ui=read("BDLocal/bdl.ui.firebase-only.js");
try{new vm.Script(ui);}catch(e){errors.push("Sintaxis: "+e.message);}
ok(read("BDLocal/bl2.html").includes('src="./bdl.ui.firebase-only.js"'),"bl2.html debe cargar bdl.ui.firebase-only.js");
ok(/HIDDEN=\["google","supabase","sheets"\]/.test(ui),"Deben ocultarse google, supabase y sheets");
ok(ui.includes("MutationObserver"),"Debe ocultar también lo que se genera después");
ok(!/\.remove\(\)|innerHTML\s*=/.test(ui),"Solo oculta: no debe borrar nodos");
const center=read("BDLocal/centro-datos/centro-datos.ui.js");
ok(center.includes("BDLFirebaseOnlyUI")&&center.includes("Firebase conectado"),"El indicador debe contar solo Firebase");
ok(read("BDLocal/firebase/bdl.firebase.full-download.js").includes("updateConnectionStatus(\"firebase\""),"La descarga debe registrar la conexión verificada");
["ConexionesExternas/providers/google-sheets/conexiones.externas.google-sheets.js","ConexionesExternas/providers/supabase/conexiones.externas.supabase.js"].forEach(f=>ok(fs.existsSync(path.join(root,f)),"Se conserva el código de "+f));
if(errors.length){console.error("VERIFICACIÓN SOLO FIREBASE: ERROR\n"+errors.map((e,i)=>(i+1)+". "+e).join("\n"));process.exit(1);}
console.log("VERIFICACIÓN SOLO FIREBASE: OK");

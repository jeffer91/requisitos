// Prueba completa en navegador real: abre Carga, pulsa "Bajar de Firebase"
// (Firebase real + IndexedDB real) y verifica el reparto y la caché de pantallas.
// Solo lectura sobre Firebase. Publica totales, nunca datos personales.
import {chromium} from "playwright";
import fs from "node:fs";

const BASE=process.env.APP_URL||"http://localhost:8765";
const scrub=(s)=>String(s||"").replace(/\d{6,}/g,"#");
const L=[];
const browser=await chromium.launch();
const page=await browser.newPage();
const pageErrors=[];
page.on("pageerror",(e)=>pageErrors.push(scrub(e.message)));
let ok=false;
try{
  await page.goto(BASE+"/Carga/carga.html",{waitUntil:"load"});
  await page.waitForTimeout(2500);
  async function press(){
    const t=Date.now();
    await page.click("#cargaBtnBajarFirebase");
    let state="";
    while(Date.now()-t<600000){
      state=await page.textContent("#cargaBajarEstado");
      if(["Terminado","Terminado con avisos","Error"].includes(state))break;
      await page.waitForTimeout(1000);
    }
    return {state,seconds:Math.round((Date.now()-t)/1000),message:scrub(await page.textContent("#cargaBajarMensaje"))};
  }
  const first=await press();
  L.push("## Prueba real en navegador: botón \"Bajar de Firebase\"","",`- 1ª descarga: **${first.state}** en ${first.seconds} s`,"","```",first.message,"```");
  const counts=await page.evaluate(()=>Promise.all(["periodos","personas","matriculas_periodo","requisitos_estudiante","notas_titulacion"].map(n=>window.BL2DB.getAll(n).then(r=>[n,r.length]))));
  const cache=await page.evaluate(()=>{const c=window.BDLocalConUtils.readCache();return {periodos:c.periods.length,estudiantes:c.students.length,requisitos:c.requirements.length};});
  const second=await press();
  const counts2=await page.evaluate(()=>Promise.all(["personas","matriculas_periodo","requisitos_estudiante"].map(n=>window.BL2DB.getAll(n).then(r=>[n,r.length]))));
  L.push("","**Base interna (IndexedDB) después de bajar:**","","| Tabla | Filas |","|---|---:|");
  counts.forEach(([n,c])=>L.push(`| ${n} | ${c} |`));
  L.push("",`**Caché de pantallas:** ${cache.periodos} períodos, ${cache.estudiantes} estudiantes, ${cache.requisitos} requisitos`);
  L.push("",`- 2ª descarga (repetida): **${second.state}** en ${second.seconds} s; filas: ${counts2.map(([n,c])=>n+"="+c).join(", ")}`);
  const same=JSON.stringify(counts2)===JSON.stringify(counts.filter(([n])=>["personas","matriculas_periodo","requisitos_estudiante"].includes(n)));
  L.push(`- Repetir no duplica: **${same?"sí":"NO"}**`);
  L.push(`- Errores de JavaScript en la página: ${pageErrors.length?pageErrors.slice(0,5).join(" | "):"ninguno"}`);
  const personas=counts.find(([n])=>n==="personas")[1];
  const ignoredRemote=/más actualizados/.test(first.message);
  L.push(`- Firebase gana en la descarga en vivo: **${ignoredRemote?"NO":"sí"}**`);
  ok=!ignoredRemote&&first.state.startsWith("Terminado")&&second.state.startsWith("Terminado")&&personas>0&&cache.estudiantes>0&&same&&!pageErrors.length;
}catch(error){L.push("**Fallo de la prueba:** "+scrub(error.message));}
await browser.close();
const md=L.join("\n");
console.log(md);
if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,"\n"+md+"\n");
process.exit(ok?0:1);

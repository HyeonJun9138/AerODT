// Validate generated glTF against its untouched source, including inherited defects.
const fs=require('node:fs'),path=require('node:path');
const validator=require('../../environment/visual_assets/node_modules/gltf-validator');
const root=path.resolve(__dirname,'../../..'),library=path.join(root,'digital_twin/model_library/visual_assets/aircraft/civilian');
const sources={joby_s4:'cabin_section_fitted_model.glb',kp2a:'cabin_section_fitted_model.glb',amvlab_evtol:'cabin_section_fitted_model.glb',projectairsim_airtaxi:'turnaround_model.glb'};
const signatures=report=>report.issues.messages.filter(m=>m.severity<=1).map(m=>JSON.stringify([m.code,m.pointer,m.message])).sort();
(async()=>{
 const results=[];
 for(const [asset,source] of Object.entries(sources)){
  const folder=path.join(library,asset),meta=JSON.parse(fs.readFileSync(path.join(folder,'asset.json')));
  const check=file=>validator.validateBytes(new Uint8Array(fs.readFileSync(path.join(folder,file))),{maxIssues:10000});
  const before=await check(source),after=await check(meta.flight_visual.path);
  const inherited=new Set(signatures(before)),added=signatures(after).filter(m=>!inherited.has(m));
  const result={asset,source_errors:before.issues.numErrors,output_errors:after.issues.numErrors,source_warnings:before.issues.numWarnings,output_warnings:after.issues.numWarnings,new_issues:added};
  results.push(result);console.log(JSON.stringify(result));
  if(added.length||after.issues.truncated)process.exitCode=1;
 }
 if(process.argv[2])fs.writeFileSync(path.resolve(process.argv[2]),JSON.stringify(results,null,2)+'\n');
})().catch(error=>{console.error(error);process.exitCode=1});

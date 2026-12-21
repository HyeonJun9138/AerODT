// Generate the live camera meshes from the same authored vehicles used for RGB training.
const path=require('node:path');
const fs=require('node:fs');
const modules=path.resolve(__dirname,'../../environment/visual_assets/node_modules');
const {NodeIO,Logger}=require(path.join(modules,'@gltf-transform/core'));
const {ALL_EXTENSIONS}=require(path.join(modules,'@gltf-transform/extensions'));
const {weld,simplify,join,palette}=require(path.join(modules,'@gltf-transform/functions'));
const {MeshoptSimplifier}=require(path.join(modules,'meshoptimizer'));
const root=path.resolve(__dirname,'../../../digital_twin/model_library/visual_assets');
const models=['passenger_car','delivery_van','city_bus','drone_hex_pro','drone_utility','street_lamp','street_tree'];
const triangles=doc=>doc.getRoot().listNodes().reduce((n,node)=>n+(node.getMesh()?.listPrimitives()??[])
  .reduce((s,p)=>s+(p.getIndices()??p.getAttribute('POSITION')).getCount()/3,0),0);

async function build(){
  const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
  await MeshoptSimplifier.ready;
  const requested=process.argv.slice(2);
  if(requested.some(name=>!models.includes(name)))throw Error('Unknown traffic asset');
  for(const name of requested.length?requested:models){
    const air=name.startsWith('drone_');
    const file=air?path.join(root,'aircraft','civilian',name,'model.glb'):path.join(root,'environment','urban_photography',name+'.glb');
    const out=file.replace('.glb','_traffic_lod.glb');
    const doc=await io.read(file);doc.setLogger(new Logger(Logger.Verbosity.WARN));
    const articulated=()=>doc.getRoot().listNodes().map(n=>n.getName()).filter(n=>/^(wheel_(FL|FR|RL|RR)|DRONE_ROTOR_)/.test(n)).sort();
    const before=triangles(doc),joints=articulated();
    const small=name==='street_lamp'||name==='street_tree';
    await doc.transform(weld(),simplify({simplifier:MeshoptSimplifier,ratio:small?.07:.16,error:small?.014:.004}));
    // Passenger paint varies by car in flight; its original material must remain individually addressable.
    if(name!=='passenger_car')await doc.transform(palette({min:4}),join({keepMeshes:true}));
    if(joints.join()!==articulated().join())throw Error('Lost wheel or rotor in '+name);
    const tmp=out+'.tmp.glb';
    await io.write(tmp,doc);fs.renameSync(tmp,out);
    console.log(name,before,'->',triangles(doc),'triangles');
  }
}
build().catch(e=>{console.error(e);process.exitCode=1;});

// Derive a low-draw exterior from the published flight rig. Never alter the
// pilot/cockpit rig or the acquired library model.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const modules=path.resolve(__dirname,'../../environment/visual_assets/node_modules');
const {NodeIO,Logger}=require(path.join(modules,'@gltf-transform/core'));
const {KHRMaterialsClearcoat}=require(path.join(modules,'@gltf-transform/extensions'));
const {prune,simplify,flatten,join,dedup}=require(path.join(modules,'@gltf-transform/functions'));
const {MeshoptSimplifier}=require(path.join(modules,'meshoptimizer'));
const keep=new Set(['Flight_ground_datum','Ground_door_right','Ground_door_left']);
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function build(input,output,expected){
  if(path.resolve(input)===path.resolve(output))throw Error('source and output must differ');
  if(hash(input)!==expected)throw Error('source SHA mismatch');
  const io=new NodeIO().registerExtensions([KHRMaterialsClearcoat]).setLogger(new Logger(Logger.Verbosity.SILENT));
  const doc=await io.read(input),scene=doc.getRoot().getDefaultScene();
  if(!scene)throw Error('missing default scene');
  const found=new Set(scene.listChildren().map(node=>node.getName()));
  for(const name of keep)if(!found.has(name))throw Error(`missing exterior root: ${name}`);
  for(const child of scene.listChildren())if(!keep.has(child.getName()))scene.removeChild(child);
  await MeshoptSimplifier.ready;
  await doc.transform(prune({keepAttributes:false,keepLeaves:false}),flatten(),
    simplify({simplifier:MeshoptSimplifier,ratio:.35,error:.01,lockBorder:true}),
    join({keepNamed:false}),dedup(),prune({keepAttributes:false,keepLeaves:false}));
  const meshes=doc.getRoot().listMeshes();
  const primitives=meshes.flatMap(mesh=>mesh.listPrimitives());
  const triangles=primitives.reduce((sum,primitive)=>sum+(primitive.getIndices()?.getCount()??primitive.getAttribute('POSITION')?.getCount()??0)/3,0);
  if(primitives.length>50 || triangles>=200000)throw Error('LOD reduction budget exceeded');
  if(hash(input)!==expected)throw Error('source changed during build');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  const temp=output+'.tmp-'+process.pid+'.glb';
  try{
    await io.write(temp,doc);
    if(hash(input)!==expected)throw Error('source changed during write');
    fs.renameSync(temp,output);
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  return {output,bytes:fs.statSync(output).size,sha256:hash(output),primitives:primitives.length,triangles};
}

if(require.main===module){
  const [input,output,expected]=process.argv.slice(2);
  if(!input||!output||!expected){console.error('usage: node build_kp2a_exterior_lod.cjs SOURCE OUTPUT SOURCE_SHA256');process.exitCode=2;}
  else build(input,output,expected).then(report=>console.log(JSON.stringify(report))).catch(error=>{console.error(error);process.exitCode=1;});
}
module.exports={build};

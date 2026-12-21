// Derive a low-draw exterior from the published flight rig. Never alter the
// pilot/cockpit rig or the acquired library model.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const modules=path.resolve(__dirname,'../../data/workspace/environment/visual_assets/node_modules');
const {NodeIO,Logger}=require(path.join(modules,'@gltf-transform/core'));
const {KHRMaterialsClearcoat}=require(path.join(modules,'@gltf-transform/extensions'));
const {prune,simplify,clearNodeParent,join,dedup}=require(path.join(modules,'@gltf-transform/functions'));
const {Matrix4}=require(path.join(modules,'three/build/three.cjs'));
const {MeshoptSimplifier}=require(path.join(modules,'meshoptimizer'));
const keep=new Set(['Flight_ground_datum','Ground_door_right','Ground_door_left']);
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// At the distances for this exterior the camera can resolve blades, livery
// and glazing. Door lining, close-up fasteners and small metal fittings
// each cost an additional draw on every aircraft in the fleet.
// The front tilt joint (fork, horns, actuators, cables) is also fine metal: its actuators are posed only on the
// detailed rig, so at this distance the hinge turns without them rather than with a frozen one.
// The cabin's finishes (kp2a_interior_finish.py: lining, panels, seals, seats) are seen only through the glazing.
const fineMaterial=/^(Cabin_|Premium_|detailed_cabin_|KP2A_cabin_|KP2_control_surface_.*_hinge_section$|KP2A_(graphite_composite|brushed_steel|satin_titanium|chrome_rod|recess_shadow|stencils|beacon_lens|taxi_light_lens_on)$|KP2A_SKID_(rivet_heads|panel_seam)$)/;

function retainMotion(doc,scene,rig){
  const boundaries=new Set([...rig.nodes,...rig.tilt.nodes].map(node=>node.name));
  const nodes=[];
  scene.traverse(node=>nodes.push(node));
  if(boundaries.size!==6||[...boundaries].some(name=>nodes.filter(n=>n.getName()===name).length!==1)){
    throw Error('Expected two distinct tilt hinges and four propeller shafts in the exterior');
  }
  for(const rotor of rig.nodes) {
    for(const name of [rotor.blade_node,rotor.blur_node]){
      if(!nodes.some(n=>n.getName()===name))throw Error(`Missing exterior rotor surface: ${name}`);
      boundaries.add(name);
    }
  }
  for(const node of nodes){
    const name=node.getName();
    if(!node.getMesh()&&!boundaries.has(name))continue;
    // Bake static chains into the nearest moving parent. A front rotor's
    // spin remains relative to its nacelle even when their axes coincide
    // at hover. World pose is unchanged at the authored cruise position.
    let parent=node.getParentNode();
    while(parent&&!boundaries.has(parent.getName()))parent=parent.getParentNode();
    if(!parent){clearNodeParent(node);continue;}
    if(parent===node.getParentNode())continue;
    const local=new Matrix4().fromArray(parent.getWorldMatrix()).invert()
      .multiply(new Matrix4().fromArray(node.getWorldMatrix()));
    node.getParentNode().removeChild(node);
    parent.addChild(node);node.setMatrix(local.toArray());
  }
  for(const node of nodes){
    if(boundaries.has(node.getName())&&node.getMesh()){
      // Join primitives below the named transform while retaining its pivot.
      const geometry=doc.createNode().setMesh(node.getMesh());
      node.setMesh(null).addChild(geometry);
    }
  }
  for(const mesh of doc.getRoot().listMeshes()){
    for(const primitive of mesh.listPrimitives()){
      const material=primitive.getMaterial()?.getName()??'';
      // The red/blue 18 mm motor terminals are subpixel on this exterior.
      // The navigation lights have their own emissive materials.
      if(fineMaterial.test(material) || /^MI_Metal_Painted_(Red|Blue)$/.test(material))
        mesh.removePrimitive(primitive);
    }
  }
  return boundaries;
}

async function build(input,output,expected,metadata=path.join(path.dirname(input),'asset.json')){
  if(path.resolve(input)===path.resolve(output))throw Error('source and output must differ');
  if(hash(input)!==expected)throw Error('source SHA mismatch');
  const io=new NodeIO().registerExtensions([KHRMaterialsClearcoat]).setLogger(new Logger(Logger.Verbosity.SILENT));
  const doc=await io.read(input),scene=doc.getRoot().getDefaultScene();
  if(!scene)throw Error('missing default scene');
  const found=new Set(scene.listChildren().map(node=>node.getName()));
  for(const name of keep)if(!found.has(name))throw Error(`missing exterior root: ${name}`);
  for(const child of scene.listChildren())if(!keep.has(child.getName()))scene.removeChild(child);
  const rig=JSON.parse(fs.readFileSync(metadata,'utf8')).flight_visual.rotors;
  const boundaries=retainMotion(doc,scene,rig);
  await MeshoptSimplifier.ready;
  await doc.transform(prune({keepAttributes:true,keepLeaves:false}),
    simplify({simplifier:MeshoptSimplifier,ratio:.35,error:.01,lockBorder:true}),
    join({filter:node=>!boundaries.has(node.getName())}),dedup(),prune({keepAttributes:true,keepLeaves:false}));
  if([...boundaries].some(name=>!doc.getRoot().listNodes().some(n=>n.getName()===name&&n.listChildren().length))){
    throw Error('An exterior motion boundary lost its geometry');
  }
  const meshes=doc.getRoot().listMeshes();
  const primitives=meshes.flatMap(mesh=>mesh.listPrimitives());
  const triangles=primitives.reduce((sum,primitive)=>sum+(primitive.getIndices()?.getCount()??primitive.getAttribute('POSITION')?.getCount()??0)/3,0);
  if(primitives.length>50 || triangles>=200000)throw Error(`LOD reduction budget exceeded: ${primitives.length} primitives, ${triangles} triangles`);
  if(hash(input)!==expected)throw Error('source changed during build');
  fs.mkdirSync(path.dirname(output),{recursive:true});
  const temp=output+'.tmp-'+process.pid+'.glb';
  try{
    await io.write(temp,doc);
    if(hash(input)!==expected)throw Error('source changed during write');
    fs.renameSync(temp,output);
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  return {output,bytes:fs.statSync(output).size,sha256:hash(output),primitives:primitives.length,triangles,
    distant_articulated:true,distant_rotor_exposure:true};
}

if(require.main===module){
  const [input,output,expected,metadata]=process.argv.slice(2);
  if(!input||!output||!expected){console.error('usage: node build_kp2a_exterior_lod.cjs SOURCE OUTPUT SOURCE_SHA256 [ASSET_JSON]');process.exitCode=2;}
  else build(input,output,expected,metadata).then(report=>console.log(JSON.stringify(report))).catch(error=>{console.error(error);process.exitCode=1;});
}
module.exports={build};

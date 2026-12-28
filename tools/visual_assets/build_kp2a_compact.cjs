// Far fleet view only. Keep the published exterior, its mechanical pivots,
// rotor exposures, tinted glazing and both markings intact.
// The KP-2A's own and that of its skid variant, whose livery paints are plain
// colours apart from the parts it shares with the KP-2A (unscaledColors).
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const deps=path.resolve(__dirname,'../../data/workspace/environment/visual_assets/node_modules');
const {NodeIO,Logger,getBounds}=require(path.join(deps,'@gltf-transform/core'));
const {KHRMaterialsClearcoat,KHRMaterialsUnlit}=require(path.join(deps,'@gltf-transform/extensions'));
const {prune}=require(path.join(deps,'@gltf-transform/functions'));
const {Matrix4,Matrix3,Vector3}=require(path.join(deps,'three/build/three.cjs'));
const {MeshoptSimplifier}=require(path.join(deps,'meshoptimizer'));
const outputs=['flight_kp2a_compact_model.glb','flight_kp2a_skid_compact_model.glb'];
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const unscaledColors={
  MI_Metal_Steel:[.27,.29,.32], MI_Metal_Painted:[.14,.15,.17],
  MI_Plastic_Rough:[.048,.052,.06],MI_Plastic_Satin:[.035,.042,.054],
  MI_Plastic_Clean:[.064,.079,.10],MI_CarPaint_KP2_Black_Inst:[.013,.02,.028],
  KP2A_satin_carbon_blade:[.019,.026,.032],
  KP2A_SKID_skid_satin_metal:[.15,.16,.175],
};

// `crisp`: each corner keeps the source normal that fits its own face. One
// normal for every face that meets in a point drew dark streaks along the wing
// edges of the plain pearl livery. The KP-2A's published file is without it.
function reducePart(primitive,transform,group,crisp) {
  const material=primitive.getMaterial();
  const rgb=unscaledColors[material.getName()]??material.getBaseColorFactor();
  const pos=primitive.getAttribute('POSITION'),norm=primitive.getAttribute('NORMAL');
  const tint=primitive.getAttribute('COLOR_0'),exposure=primitive.getAttribute('TEXCOORD_1');
  const input=primitive.getIndices()?.getArray()??Array.from({length:pos.getCount()},(_,i)=>i);
  const raw=pos.getArray(),count=input.length/3;
  // Weld positions within each part before reduction. Preserve all disconnected
  // source draws, including tyre and blade tips. Keep original corner attributes
  // for each surviving vertex, in particular the rotor's exposure channel.
  const byPoint=new Map(),representative=[],coords=[],remap=[],alike=[];
  for(let i=0;i<pos.getCount();i++){
    const key=raw[3*i]+','+raw[3*i+1]+','+raw[3*i+2];
    let j=byPoint.get(key);
    if(j===undefined){
      j=representative.length;byPoint.set(key,j);
      representative.push(i);coords.push(raw[3*i],raw[3*i+1],raw[3*i+2]);alike.push([]);
    }
    remap.push(j);alike[j].push(i);
  }
  const indices=Uint32Array.from(input,i=>remap[i]);
  // Keep the wing edges and blade tips when viewed head-on.
  const ratio=/MI_CarPaint_(White|Blue)/.test(material.getName()) ? .16 : group.kind==='blade' ? .11 :
    material.getName()==='KP2A_SKID_skid_satin_metal' ? .4 : .078;   // tubes: thinner than a pixel, they break up first
  const target=Math.min(count,Math.max(40,Math.floor(count*ratio)));
  const [small]=MeshoptSimplifier.simplify(indices,new Float32Array(coords),3,target*3,.018);
  if(!small.length)throw Error('Empty component: '+material.getName());
  const vector=new Vector3(),normalMatrix=new Matrix3().getNormalMatrix(transform);
  const mapped=new Map(),point=j=>new Vector3().fromArray(coords,3*j),face=new Vector3(),around=norm.getArray();
  const fitting=at=>{
    const first=at-at%3,[a,b,c]=[small[first],small[first+1],small[first+2]].map(point);
    face.crossVectors(b.sub(a),c.sub(a));
    const fit=i=>face.x*around[3*i]+face.y*around[3*i+1]+face.z*around[3*i+2];
    return alike[small[at]].reduce((best,i)=>fit(i)>fit(best)?i:best);
  };
  for(let at=0;at<small.length;at++){
    const index=crisp?fitting(at):small[at];
    if(!mapped.has(index)){
      const i=crisp?index:representative[index];
      mapped.set(index,group.pos.length/3);
      vector.fromArray(raw,3*i).applyMatrix4(transform);
      group.pos.push(vector.x,vector.y,vector.z);
      vector.fromArray(norm.getArray(),3*i).applyMatrix3(normalMatrix).normalize();
      group.norm.push(vector.x,vector.y,vector.z);
      const factor=tint?tint.getElement(i,[]):[1,1,1];
      for(let j=0;j<3;j++)group.color.push(Math.round(Math.min(1,rgb[j]*factor[j])*255));
      if(group.kind==='blade'){
        if(!exposure)throw Error('Missing blade tag');
        group.tags.push(...exposure.getElement(i,[]));
      }
    }
    group.idx.push(mapped.get(index));
  }
}

async function build(metadata,output) {
  const rig=JSON.parse(fs.readFileSync(metadata,'utf8')).flight_visual;
  const input=path.resolve(path.dirname(metadata),rig.distant_path);
  if(!outputs.includes(path.basename(output))||path.resolve(output)===input)throw Error('Use the dedicated compact output');
  if(hash(input)!==rig.distant_sha256)throw Error('Stale exterior input');
  const io=new NodeIO().registerExtensions([KHRMaterialsClearcoat,KHRMaterialsUnlit]).setLogger(new Logger(Logger.Verbosity.SILENT));
  const doc=await io.read(input),root=doc.getRoot(),scene=root.getDefaultScene(),buffer=root.listBuffers()[0];
  const ground=getBounds(scene).min[1];   // where the wheels or skids of the exterior stand
  const groups=new Map(),rigs=new Set([...rig.rotors.nodes,...rig.rotors.tilt.nodes].map(n=>n.name));
  const blades=new Set(rig.rotors.nodes.map(r=>r.blade_node));
  await MeshoptSimplifier.ready;
  for(const node of root.listNodes()){
    const mesh=node.getMesh();if(!mesh)continue;
    let parent=node.getParentNode();
    while(parent && !rigs.has(parent.getName()) && !blades.has(parent.getName()))parent=parent.getParentNode();
    const matrix=parent?new Matrix4().fromArray(parent.getWorldMatrix()).invert():new Matrix4();
    matrix.multiply(new Matrix4().fromArray(node.getWorldMatrix()));
    for(const p of mesh.listPrimitives()){
      const name=p.getMaterial().getName();
      if(/_Logo_restored$|^MI_Glass_|^KP2A_rotor_motion_blur$/.test(name))continue;
      const kind=blades.has(parent?.getName())?'blade':name.startsWith('AircraftLight_')?'lamps':'body';
      const key=kind+'-'+(parent?.getName()??'static');
      if(!groups.has(key))groups.set(key,{parent,kind,pos:[],norm:[],color:[],idx:[],tags:[]});
      reducePart(p,matrix,groups.get(key),path.basename(output)!==outputs[0]);
      mesh.removePrimitive(p);
    }
    if(!mesh.listPrimitives().length)node.setMesh(null);
  }
  const attribute=(type,array)=>doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  const materials={
    body:doc.createMaterial('Compact exterior').setMetallicFactor(.12).setRoughnessFactor(.44),
    blade:doc.createMaterial('Compact blades').setAlphaMode('BLEND').setDoubleSided(true).setMetallicFactor(.1).setRoughnessFactor(.46),
    lamps:doc.createMaterial('Position lights').setExtension('KHR_materials_unlit',doc.createExtension(KHRMaterialsUnlit).createUnlit())
  };
  for(const [key,g] of groups){
    const p=doc.createPrimitive().setMaterial(materials[g.kind])
      .setAttribute('POSITION',attribute('VEC3',new Float32Array(g.pos)))
      .setAttribute('NORMAL',attribute('VEC3',new Float32Array(g.norm)))
      .setAttribute('COLOR_0',attribute('VEC3',new Uint8Array(g.color)).setNormalized(true))
      .setIndices(attribute('SCALAR',g.pos.length/3<=65535?new Uint16Array(g.idx):new Uint32Array(g.idx)));
    if(g.tags.length){
      p.setAttribute('TEXCOORD_0',attribute('VEC2',new Float32Array(g.tags.length)));
      p.setAttribute('TEXCOORD_1',attribute('VEC2',new Float32Array(g.tags)));
    }
    (g.parent??scene).addChild(doc.createNode(key).setMesh(doc.createMesh().addPrimitive(p)));
  }
  await doc.transform(prune({keepAttributes:true,keepLeaves:false}));
  const list=root.listMeshes().flatMap(m=>m.listPrimitives());
  const triangles=list.reduce((sum,p)=>sum+p.getIndices().getCount()/3,0);
  const bounds=getBounds(scene);
  const report={triangles,primitives:list.length,bounds};
  if(list.length>20||triangles>30000||Math.abs(bounds.min[1]-ground)>.002)throw Error(JSON.stringify(report));
  const bytes=await io.writeBinary(doc);
  if(hash(input)!==rig.distant_sha256)throw Error('Exterior changed');
  const temp=output+'.tmp-'+process.pid;
  try{
    fs.writeFileSync(temp,bytes,{flag:'wx'});
    fs.renameSync(temp,output);
  }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  return {...report,bytes:bytes.byteLength,sha256:hash(output)};
}
if(require.main===module)build(process.argv[2],process.argv[3]).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={build};

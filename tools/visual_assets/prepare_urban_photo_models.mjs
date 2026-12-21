// Build compact render meshes from the documented public source files in the import directory.
import {NodeIO} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/core/dist/index.modern.js';
import {ALL_EXTENSIONS} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/extensions/dist/index.modern.js';
import {prune,dedup,weld,simplify,join,flatten} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/functions/dist/functions.modern.js';
import {MeshoptSimplifier} from '../../data/workspace/environment/visual_assets/node_modules/meshoptimizer/index.module.js';
import path from 'node:path';

const [source,out,only]=process.argv.slice(2);
if(!source||!out)throw Error('Pass the source and output directories.');
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;
const models=[['street_lamp_01/source.gltf','street_lamp',.09],['car_concept.glb','passenger_car',.12],
  ['tree_small_02/source.gltf','street_tree',.02]];
for(const [file,name,ratio] of models){
  if(only&&name!==only)continue;
  const doc=await io.read(path.join(source,file));
  if(name==='street_tree'){
    for(const material of doc.getRoot().listMaterials()){
      if(material.getAlphaMode()==='BLEND')material.setAlphaMode('MASK').setAlphaCutoff(.4);
    }
  }
  // Car bodywork seen from outside uses the default livery. Remove unselected finishes and the enclosed cabin.
  if(name==='passenger_car'){
    for(const ext of doc.getRoot().listExtensionsUsed())if(ext.extensionName==='KHR_materials_variants')ext.dispose();
    for(const node of doc.getRoot().listNodes()){
      if(/^(Interior|Engine|Seats|Steering|Console|Dashboard)/i.test(node.getName()))node.setMesh(null);
    }
    for(const material of doc.getRoot().listMaterials()){
      const transmission=material.getExtension('KHR_materials_transmission');
      if(transmission){
        material.setExtension('KHR_materials_transmission',null);
        material.setAlphaMode('BLEND').setBaseColorFactor([.10,.15,.18,.78]).setRoughnessFactor(.14);
      }
    }
  }
  await doc.transform(prune(),dedup(),weld(),simplify({simplifier:MeshoptSimplifier,ratio,error:name==='street_tree'?.065:.015}),
    flatten(),join(),prune(),dedup());
  await io.write(path.join(out,name+'.glb'),doc);
  console.log(name,doc.getRoot().listMeshes().reduce((sum,m)=>sum+m.listPrimitives().reduce((n,p)=>n+(p.getIndices()?.getCount()??0)/3,0),0),'triangles');
}

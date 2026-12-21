// Generate distant triangle indices for the existing textured, animated pedestrians.
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {NodeIO} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/core/dist/index.modern.js';
import {ALL_EXTENSIONS} from '../../data/workspace/environment/visual_assets/node_modules/@gltf-transform/extensions/dist/index.modern.js';
import {MeshoptSimplifier} from '../../data/workspace/environment/visual_assets/node_modules/meshoptimizer/index.module.js';

const directory=path.resolve('models/visual_assets/environment/urban_photography');
const out={};
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
await MeshoptSimplifier.ready;
for(const name of ['ethan','mei','priya']){
  const doc=await io.read(path.join(directory,'pedestrian_'+name+'.glb'));
  const parts={};
  for(const node of doc.getRoot().listNodes()){
    if(!node.getMesh())continue;
    const [prim]=node.getMesh().listPrimitives();
    const xyz=prim.getAttribute('POSITION').getArray(),indices=Uint32Array.from(prim.getIndices().getArray());
    if(xyz.length/3>65536)throw Error('Distant mesh exceeds 16-bit indices: '+node.getName());
    const [reduced]=MeshoptSimplifier.simplify(indices,xyz,3,3*Math.floor(indices.length*.16/3),.04);
    const bytes=Buffer.from(Uint16Array.from(reduced).buffer);
    parts[node.getName()]={vertices:xyz.length/3,indices:bytes.toString('base64')};
  }
  out[name]=parts;
}
writeFileSync(path.join(directory,'pedestrian_distance_indices.json'),JSON.stringify(out)+'\n');

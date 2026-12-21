// Offline MikkTSpace from the existing Three.js asset environment. The stdin
// stream is a list of uint32 vertex counts and packed POSITION, NORMAL, UV arrays.
import {readFileSync} from 'node:fs';
import {generateTangents,ready} from '../../data/workspace/environment/visual_assets/node_modules/three/examples/jsm/libs/mikktspace.module.js';

await ready;
const input=readFileSync(0),output=[];
for(let cursor=0;cursor<input.length;){
  const n=input.readUInt32LE(cursor);
  cursor+=4;
  if(!n||n%3||cursor+32*n>input.length)throw new Error('Incomplete KP-2 triangle stream');
  function attribute(width){
    const a=new Float32Array(input.buffer,input.byteOffset+cursor,n*width);
    cursor+=4*n*width;
    return a;
  }
  const t=generateTangents(attribute(3),attribute(3),attribute(2));
  // glTF tangent-space normal maps use the opposite bitangent convention.
  for(let j=3;j<t.length;j+=4)t[j]=-t[j];
  output.push(Buffer.from(t.buffer,t.byteOffset,t.byteLength));
}
process.stdout.write(Buffer.concat(output));

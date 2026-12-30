// The provider's photo city was flown by district and in different years. Most of its pictures agree in colour to two or
// three steps of 255 (measured over 28 districts, 2026-12-30). Two do not: those of Gwangmyeong lie under a green veil, so
// that whole estates of white flats stood there in green, and those of Ulsan are a little yellow.
//
// The worker that fetches the tiles knows the district from the address. It writes the gain that takes the veil away
// into the tile: for a photo tile packed into the alpha of its materials' colour factor, which opaque walls have no use for
// (the shader unpacks it, building_streaming.js), for a stand-in straight into the averaged colours
// (far_block_faces.js). No tile more, no request more, and none of the others is touched.
export const DISTRICT_TINTS=Object.freeze({'Gwangmyeong-si':[1.060,.950,1.045],Ulsan:[.985,1,1.040]});
const MAGIC=0x6d643362,GLB=0x46546c67,JSON_CHUNK=0x4e4f534a;
// Gain of the displayed value, or null where the pictures are right as they are.
export function tintOf(url){
  const folder=/\/([^/?]+)\/[^/?]+\.b3dm/.exec(url)?.[1];
  if(!folder)return null;
  for(const [name,gain] of Object.entries(DISTRICT_TINTS))if(folder.startsWith(name))return gain;
  return null;
}
// Three gains between .75 and 1.25 in steps of 1/250 as one whole number a float holds exactly.
const LOW=.75,STEPS=250;
// The three seven-bit channels leave room for a bridge tag in the same
// exactly representable integer. Only the provider's bridge folders qualify.
const BRIDGE=1<<21;
export const isBridgePhoto=url=>/\/[^/?]+-bridge\/[^/?]+\.b3dm(?:\?|$)/i.test(url);
export function packTint(gain){
  const [r,g,b]=gain.map(v=>Math.max(1,Math.min(125,Math.round((v-LOW)*STEPS))));
  return 2+r+128*g+16384*b;
}
export const TINT_GLSL=`
vec3 cityTint = vec3(1.0);
bool cityBridge = false;
const float bridgeBit = ${BRIDGE}.0;
vec3 unpackTint(float code) {
    float word = floor(code - 1.5);
    vec3 step_ = vec3(mod(word, 128.0), mod(floor(word / 128.0), 128.0), floor(word / 16384.0));
    return ${LOW.toFixed(2)} + step_ / ${STEPS.toFixed(1)};
}`;
// The same photo tile with the gain in its materials. What is not one comes back untouched.
export function tintedTile(buffer,gain,bridge=false){
  if((!gain&&!bridge)||!(buffer instanceof ArrayBuffer)||buffer.byteLength<56)return buffer;
  const view=new DataView(buffer);
  if(view.getUint32(0,true)!==MAGIC)return buffer;
  const glb=28+view.getUint32(12,true)+view.getUint32(16,true)+view.getUint32(20,true)+view.getUint32(24,true);
  if(glb+28>buffer.byteLength||view.getUint32(glb,true)!==GLB||view.getUint32(glb+16,true)!==JSON_CHUNK)return buffer;
  const length=view.getUint32(glb+12,true),doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,glb+20,length)));
  let changed=false;
  for(const material of doc.materials??[]){
    const paint=material.pbrMetallicRoughness;
    if(!paint?.baseColorTexture||(material.alphaMode??'OPAQUE')!=='OPAQUE')continue;
    const rgb=paint.baseColorFactor?.slice(0,3)??[1,1,1];
    paint.baseColorFactor=[...rgb,(gain?packTint(gain):1)+(bridge?BRIDGE:0)];changed=true;
  }
  if(!changed)return buffer;
  const text=new TextEncoder().encode(JSON.stringify(doc)),rest=new Uint8Array(buffer,glb+20+length);
  // The inner parts begin on multiples of eight, as the relay writes them.
  const room=text.length+(8-(glb+20+text.length+8)%8)%8,shift=room-length;
  const out=new Uint8Array(buffer.byteLength+shift),head=new DataView(out.buffer);
  out.set(new Uint8Array(buffer,0,glb+20));out.fill(32,glb+20,glb+20+room);out.set(text,glb+20);out.set(rest,glb+20+room);
  head.setUint32(8,out.length,true);head.setUint32(glb+8,view.getUint32(glb+8,true)+shift,true);head.setUint32(glb+12,room,true);
  return out.buffer;
}

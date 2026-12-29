import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import {CLOUD_FIELDS,HEAP_BODY_GLSL,HEAP_VOLUME,dropField,fieldName,holdField,skinShift} from '../../../visualization/web/cloud_field.js';
import {lace,readField,readHead,unfold} from '../../../visualization/web/cloud_field_worker.js';

const file=name=>{
  const b=readFileSync(new URL(`../../../models/visual_assets/environment/sky/${name}.bin`,import.meta.url));
  return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
};
const names=Object.values(CLOUD_FIELDS).flat(),flush=()=>new Promise(done=>setImmediate(done));
test('every field is small to fetch, repeats sideways and holds as many clouds as it says',async()=>{
  for(const name of names){
    const url=new URL(`../../../models/visual_assets/environment/sky/${name}.bin`,import.meta.url);
    assert.ok(statSync(url).size<900e3,`${name}: ${statSync(url).size} bytes`);
    const {n,layers,rims,tops,bytes}=await readField(file(name)),at=(x,y,z)=>bytes[((z*n+y)*n+x)*2];
    assert.equal(bytes.length,n*n*layers*2);assert.ok(tops>300&&tops<HEAP_VOLUME.high-HEAP_VOLUME.low);
    let inside=0,seam=0,m=0;
    for(let z=0;z<layers;z+=5)for(let y=0;y<n;y+=3){
      for(let x=1;x<n;x+=9)inside+=Math.abs(at(x,y,z)-at(x-1,y,z))/Math.ceil((n-1)/9);
      seam+=Math.abs(at(0,y,z)-at(n-1,y,z));m++;
    }
    assert.ok(seam<inside*1.7+m,`${name}: ${seam/m} across the edge, ${inside/m} inside`);
    // Seen from below: the share of the ground with cloud above it.
    let covered=0;for(let y=0;y<n;y++)for(let x=0;x<n;x++){for(let z=0;z<layers;z++)if(at(x,y,z)>127.5){covered++;break;}}
    assert.ok(Math.abs(covered/n/n-skinShare(rims,0))<.02,`${name}: ${covered/n/n}`);
    for(let i=1;i<rims.length;i++)assert.ok(rims[i][0]>rims[i-1][0]&&rims[i][1]>=rims[i-1][1]);
  }
});
const skinShare=(rims,metres)=>rims.find(([m])=>m===metres)[1];
test('the skins move out for more cloud and in for less',()=>{
  for(const name of names){
    const {head:{rims}}=readHead(file(name));let last=-1e9;
    for(let share=.02;share<.5;share+=.02){const m=skinShift(rims,share);assert.ok(m>=last);last=m;}
  }
  assert.equal(skinShift([[-20,.1],[20,.3]],.2),0);assert.equal(skinShift([],.2),0);
  // What the skies of the program ask for needs no more than a third of what red can tell.
  for(const [kind,share] of [['fair',.115],['broken',.42]])for(const name of CLOUD_FIELDS[kind])
    assert.ok(Math.abs(skinShift(readHead(file(name)).head.rims,share))<HEAP_VOLUME.reach/3,`${name} ${share}`);
});
test('small heaps for little cloud, grown towers for more, others the next day',()=>{
  assert.ok(CLOUD_FIELDS.fair.includes(fieldName(.115)));assert.ok(CLOUD_FIELDS.broken.includes(fieldName(.42)));
  assert.notEqual(fieldName(.115,20000),fieldName(.115,20001));assert.equal(fieldName(.115,-1),CLOUD_FIELDS.fair[1]);
});
test('the unpacking undoes the packing',()=>{
  const n=8,layers=2,plain=Uint8Array.from({length:n*n*layers},(_,i)=>(i*37+(i>>3)*11)&255),packed=plain.slice();
  for(let k=layers-1;k>=0;k--)for(let j=n-1;j>=0;j--)for(let i=n-1;i>=0;i--){
    const o=(k*n+j)*n+i,w=i?plain[o-1]:0,s=j?plain[o-n]:0,sw=i&&j?plain[o-n-1]:0;
    packed[o]=plain[o]-(i&&j?Math.min(255,Math.max(0,w+s-sw)):i?w:s)&255;
  }
  unfold(packed,0,n,layers);assert.deepEqual(packed,plain);
  const both=lace(plain,new Uint8Array(4).fill(90),n,layers,4,2);
  for(let i=0;i<plain.length;i++){assert.equal(both[i*2],plain[i]);assert.equal(both[i*2+1],90);}
});
test('one volume a drawing context, given back by the last who held it, none when it cannot be had',async()=>{
  const held=new Set(),C={Texture3D:class{constructor(o){Object.assign(this,o);held.add(this);}generateMipmap(){this.small=true;}destroy(){held.delete(this);}},
    Sampler:class{},TextureWrap:{},TextureMinificationFilter:{},TextureMagnificationFilter:{},PixelFormat:{},PixelDatatype:{}};
  const scene={context:{},requestRender(){this.asked=true;}},made={n:2,layers:2,rims:[[0,.1]],tops:800,bytes:new Uint8Array(16)};
  let reads=0;const load=async()=>{reads++;return made;};
  const a=holdField(C,scene,'fair_a',load),b=holdField(C,scene,'fair_a',load);
  assert.equal(a,b);assert.equal(a.ready,false);await flush();
  assert.ok(a.ready&&a.texture.small&&scene.asked);assert.equal(reads,1);assert.equal(a.tops,800);
  dropField(scene.context,a);assert.equal(held.size,1);dropField(scene.context,b);assert.equal(held.size,0);
  const late=holdField(C,scene,'fair_a',load);dropField(scene.context,late);await flush();assert.equal(held.size,0,'left before it came');
  const lost=holdField(C,scene,'x',()=>Promise.reject(new Error('404')));await flush();assert.ok(!lost.ready&&lost.failed);
});
test('what draws from a field reads it by level and takes no derivative',()=>{
  assert.doesNotMatch(HEAP_BODY_GLSL,/(?:^|[^\w])(?:texture|dFdx|dFdy|fwidth)\(/);
  assert.match(HEAP_BODY_GLSL,/vec2 heapBody\(vec3 at,float z,float shift,float level\)/);
});

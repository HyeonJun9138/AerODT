// The flight scene and Cinema use the same VWorld tile index, texture decoder and WGS84 placement.
import * as T from 'three';
import {GroundFrame,wgs84EccentricitySquared} from './photo_ground_frame.js';

const relay='/api/visualization/vworld/3d/';
const rootTiles=relay+'vworld_3d_facility.json?v=7&lift=0';
const text=new TextDecoder();
const component={5120:Int8Array,5121:Uint8Array,5122:Int16Array,5123:Uint16Array,5125:Uint32Array,5126:Float32Array};
const width={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};

export class SiteFrame extends GroundFrame {
  constructor(site,launch){
    super(site,launch);
    const {orthometric_height_m}=site.origin,n=this.primeVertical;
    const s=Math.sin(this.lat),c=Math.cos(this.lat),sl=Math.sin(this.lon),cl=Math.cos(this.lon);
    // V-World encodes the providers' MSL building heights as ECEF. Use the site's MSL ground datum.
    this.center=new T.Vector3((n+orthometric_height_m)*c*cl,(n+orthometric_height_m)*c*sl,
      (n*(1-wgs84EccentricitySquared)+orthometric_height_m)*s);
    this.basis=new T.Matrix4().set(-sl,cl,0,0, c*cl,c*sl,s,0, s*cl,s*sl,-c,0, 0,0,0,1);
  }
  extent(region){
    const [s,w]=this.ne(region[0],region[1]),[n,e]=this.ne(region[2],region[3]);
    return {w,e,n,s};
  }
  placement(rtc){
    const offset=new T.Vector3(...rtc).sub(this.center).applyMatrix4(this.basis);
    offset.x-=this.launch[1];offset.z+=this.launch[0];
    return this.basis.clone().setPosition(offset).multiply(new T.Matrix4().makeRotationX(Math.PI/2));
  }
}
export function distance(b,n,e){return Math.hypot(Math.max(b.s-n,n-b.n,0),Math.max(b.w-e,e-b.e,0));}
export async function load(url,signal){
  const r=await fetch(url,{signal});if(!r.ok)throw Error('City imagery HTTP '+r.status);return r;
}
async function texture(blob){
  const bitmap=await createImageBitmap(blob,{imageOrientation:'none',colorSpaceConversion:'none'});
  return imageTexture(bitmap);
}
export function imageTexture(image){
  const map=new T.Texture(image);map.colorSpace=T.SRGBColorSpace;map.flipY=false;
  map.anisotropy=8;map.needsUpdate=true;return map;
}
export function disposeMeshes(group){
  const materials=new Set();
  group.traverse(o=>{if(o.isInstancedMesh)o.dispose();if(o.geometry)o.geometry.dispose();if(o.material)materials.add(o.material);});
  for(const m of materials){m.map?.image?.close?.();m.map?.dispose();m.dispose();}
  group.removeFromParent();
}

function attribute(doc,bin,index){
  const a=doc.accessors[index],v=doc.bufferViews[a.bufferView],Type=component[a.componentType],d=width[a.type];
  const stride=(v.byteStride??d*Type.BYTES_PER_ELEMENT)/Type.BYTES_PER_ELEMENT;
  const offset=bin.byteOffset+(v.byteOffset??0)+(a.byteOffset??0);
  const src=new Type(bin.buffer,offset,(a.count-1)*stride+d);
  const matrix=a.extensions?.WEB3D_quantized_attributes?.decodeMatrix;
  if(!matrix&&!a.normalized&&stride===d)return new T.BufferAttribute(src,d);
  const out=new Float32Array(a.count*d);
  const denominator=a.normalized?({5120:127,5121:255,5122:32767,5123:65535,5125:4294967295}[a.componentType]??1):1;
  for(let i=0;i<a.count;i++)for(let k=0;k<d;k++){
    if(!matrix){out[i*d+k]=src[i*stride+k]/denominator;continue;}
    let value=matrix[d*(d+1)+k];
    for(let j=0;j<d;j++)value+=matrix[j*(d+1)+k]*src[i*stride+j]/denominator;
    out[i*d+k]=value;
  }
  return new T.BufferAttribute(out,d);
}

// Some V-World tiles carry an embedded JPEG in the original glTF technique;
// converted CRN tiles expose the same facade through a PBR base-colour texture.
export function buildingPhoto(doc, material) {
  const diffuse = material.pbrMetallicRoughness?.baseColorTexture ??
    material.extensions?.KHR_techniques_webgl?.values?.u_diffuse;
  const tex = doc.textures?.[diffuse?.index];
  return doc.images?.[tex?.extensions?.EXT_texture_webp?.source ?? tex?.source];
}

export async function decodeBuilding(buffer,frame,levelGround,capture){
  const view=new DataView(buffer);
  if(view.getUint32(0)!==0x6233646d)throw Error('Invalid building tile');
  const batchStart=28+view.getUint32(12,true)+view.getUint32(16,true);
  const batchLength=view.getUint32(20,true);
  if(capture&&levelGround&&batchLength){
    const table=JSON.parse(text.decode(new Uint8Array(buffer,batchStart,batchLength)).replace(/[\s\u0000]+$/,''));
    capture.keys=Array.isArray(table.TD_ID)?table.TD_ID.map(k=>k==null?null:String(k)):null;
  }
  const start=28+[12,16,20,24].reduce((s,p)=>s+view.getUint32(p,true),0);
  const n=view.getUint32(start+12,true);
  const doc=JSON.parse(text.decode(new Uint8Array(buffer,start+20,n)));
  const bin=new Uint8Array(buffer,start+28+n,view.getUint32(start+20+n,true));
  const rtc=doc.extensions?.CESIUM_RTC?.center;
  if(!rtc)throw Error('Missing building coordinate frame');
  const group=new T.Group();
  const materials=await Promise.all((doc.materials??[]).map(async mat=>{
    const img=buildingPhoto(doc,mat);
    if(!img){
      const factor=mat.pbrMetallicRoughness?.baseColorFactor??mat.extensions?.KHR_techniques_webgl?.values?.u_diffuse;
      const color=Array.isArray(factor)?new T.Color().fromArray(factor):0xc1b9ae;
      return new T.MeshBasicMaterial({color,side:T.DoubleSide});
    }
    const data=doc.bufferViews[img.bufferView],offset=data.byteOffset??0;
    const map=await texture(new Blob([bin.subarray(offset,offset+data.byteLength)],{type:img.mimeType}));
    return new T.MeshBasicMaterial({map,side:T.DoubleSide});
  }));
  function node(id,parent){
    const src=doc.nodes[id],object=new T.Group();
    if(src.matrix){object.matrix.fromArray(src.matrix);object.matrixAutoUpdate=false;}
    else{
      if(src.translation)object.position.fromArray(src.translation);
      if(src.rotation)object.quaternion.fromArray(src.rotation);
      if(src.scale)object.scale.fromArray(src.scale);
    }
    parent.add(object);
    if(src.mesh!==undefined)for(const p of doc.meshes[src.mesh].primitives){
      const g=new T.BufferGeometry();g.setAttribute('position',attribute(doc,bin,p.attributes.POSITION));
      if(levelGround&&p.attributes._BATCHID!==undefined)g.setAttribute('buildingId',attribute(doc,bin,p.attributes._BATCHID));
      if(p.attributes.TEXCOORD_0!==undefined)g.setAttribute('uv',attribute(doc,bin,p.attributes.TEXCOORD_0));
      if(p.indices!==undefined)g.setIndex(attribute(doc,bin,p.indices));
      g.computeBoundingSphere();object.add(new T.Mesh(g,materials[p.material]));
    }
    for(const child of src.children??[])node(child,object);
  }
  for(const id of doc.scenes[doc.scene??0].nodes)node(id,group);
  group.matrix.copy(frame.placement(rtc));group.matrixAutoUpdate=false;
  if(levelGround){
    // Campus physics uses a level road datum. Move complete, ground-level building features vertically
    // as rigid objects, preserving the surveyed outline, facade UVs and roof height above their base.
    group.updateMatrixWorld(true);
    const bounds=new Map(),meshes=[];
    const surface=typeof levelGround==='function'?levelGround:null;
    group.traverse(m=>{
      const ids=m.geometry?.getAttribute('buildingId');
      if(!ids)return;
      const pos=m.geometry.getAttribute('position'),el=m.matrixWorld.elements;
      for(let i=0;i<pos.count;i++){
        const y=el[1]*pos.getX(i)+el[5]*pos.getY(i)+el[9]*pos.getZ(i)+el[13],id=ids.getX(i);
        const b=bounds.get(id)??[Infinity,-Infinity];
        // Keep a building rigid. Only its footing follows the local relief,
        // and all its primitives share the same offset.
        if(surface&&y<b[0]){
          const x=el[0]*pos.getX(i)+el[4]*pos.getY(i)+el[8]*pos.getZ(i)+el[12];
          const z=el[2]*pos.getX(i)+el[6]*pos.getY(i)+el[10]*pos.getZ(i)+el[14];
          b[2]=surface(x,z);
        }
        b[0]=Math.min(y,b[0]);b[1]=Math.max(y,b[1]);bounds.set(id,b);
      }
      meshes.push(m);
    });
    for(const m of meshes){
      const pos=m.geometry.getAttribute('position'),ids=m.geometry.getAttribute('buildingId');
      const axis=new T.Vector3(0,1,0).applyMatrix3(new T.Matrix3().setFromMatrix4(m.matrixWorld).invert());
      const xyz=new Float32Array(pos.count*3);
      for(let i=0;i<pos.count;i++){
        const [base,top,ground]=bounds.get(ids.getX(i));
        const onGround=levelGround==='level'||(base>=-22&&base<=4&&top-base>4);
        const dy=surface?(Number.isFinite(ground)?ground-base:0):onGround?-base:0;
        xyz[i*3]=pos.getX(i)+dy*axis.x;xyz[i*3+1]=pos.getY(i)+dy*axis.y;xyz[i*3+2]=pos.getZ(i)+dy*axis.z;
      }
      m.geometry.setAttribute('position',new T.BufferAttribute(xyz,3));
      if(!capture?.keepIds&&(!capture?.keys||capture.keys.length<=1))m.geometry.deleteAttribute('buildingId');
      m.geometry.computeBoundingSphere();
    }
  }
  return group;
}

const indexCache=new Map();
export async function buildingIndex(site,frame,signal,{refineWithin=0,middleWithin=0}={}){
  const key=[site.id,frame.launch.join(','),site.range_m,refineWithin,middleWithin].join(':');
  if(indexCache.has(key))return indexCache.get(key);
  const queue=[rootTiles],documents=new Set(),rows=new Map();
  const centerN=-frame.launch[0],centerE=-frame.launch[1],reach=site.range_m+1750;
  async function inspect(url){
    const doc=await (await load(url,signal)).json();
    function walk(t){
      if(!t)return;
      const r=t.boundingVolume?.region,b=r?frame.extent(r):null;
      if(b&&distance(b,centerN,centerE)>reach)return;
      const path=t.content?.uri??t.content?.url;
      if(path){
        const u=new URL(path,new URL(url,location.origin));
        if(u.origin===location.origin&&u.pathname.startsWith(relay)){
          if(u.pathname.endsWith('.json'))queue.push(u.pathname+u.search);
          else if(b&&u.pathname.endsWith('.b3dm')){
            const near=!t.children?.length&&distance(b,centerN,centerE)<=site.range_m+220;
            const background=t.geometricError>=19&&t.geometricError<=21;
            // A fixed film set takes one complete level per branch, using finer
            // photography near its centre. Street cameras choose their own LODs.
            const range=distance(b,centerN,centerE);
            const target=range<=refineWithin?5:range<=middleWithin?10:21;
            const chosen=refineWithin>0&&t.geometricError<=21&&
              (t.geometricError<=target||!t.children?.length);
            if(refineWithin>0?chosen:near||background){
              const detailed=chosen?range<Math.max(refineWithin,middleWithin):near;
              u.searchParams.set('texture',detailed?'full':'overview');u.searchParams.set('codec','webp');
              rows.set(u.pathname,{url:u.pathname+u.search,b,background:!detailed});
              if(chosen)return;
            }
          }
        }
      }
      for(const ch of t.children??[])walk(ch);
    }
    walk(doc.root);
  }
  while(queue.length){
    const batch=[];
    for(const u of queue.splice(0,5))if(!documents.has(u)){documents.add(u);batch.push(inspect(u));}
    await Promise.all(batch);
  }
  if(!rows.size)throw Error('Photo buildings unavailable');
  if(indexCache.size>=20)indexCache.delete(indexCache.keys().next().value);
  const result=[...rows.values()];indexCache.set(key,result);return result;
}

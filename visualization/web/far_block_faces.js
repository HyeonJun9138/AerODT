// What the plain blocks of the far city are told about themselves on their way to the graphics card.
//
// Beyond the photo meshes the relay draws every building as a prism with one averaged photo colour a wall
// (communication/external/vworld_far.py). A wall that knows where it begins, how long and how high it is and what kind
// of building it belongs to can carry floors, windows, balconies and roof equipment in the shader
// (block_faces_shader.js) without a triangle more. All of that follows from the prism itself, so it is worked out here,
// in the worker that fetches the tiles (tile_fetch_worker.js): the relay, its cache and the main thread are not
// involved. Positions go from floats to sixteen bits in the same pass, which pays for most of what is added.
//
// Pure functions over one tile's bytes: the same tile always gets the same faces. What is not a stand-in as the relay
// writes them comes back untouched. Presentation only.

// What a surface is. Four bits in the colour's alpha, the shader reads the same numbers.
export const FACE=Object.freeze({front:0,rear:1,end:2,tower:3,glass:4,office:5,low:6,hall:7,flatRoof:8,metalRoof:9,tiledRoof:10,plain:11,openRoof:12});
// Metres along a wall and above its foot, and the size of the surface in tenths of a metre above four bits of chance.
export const FACE_SPAN_M=655.35;
const MAGIC=0x6d643362,GLB=0x46546c67,JSON_CHUNK=0x4e4f534a,BIN_CHUNK=0x004e4942;
const align4=n=>(n+3)&~3;

export function readFarBlocks(buffer){
  if(!(buffer instanceof ArrayBuffer)||buffer.byteLength<56)return null;
  const view=new DataView(buffer);
  if(view.getUint32(0,true)!==MAGIC)return null;
  const glb=28+view.getUint32(12,true)+view.getUint32(16,true)+view.getUint32(20,true)+view.getUint32(24,true);
  if(glb+28>buffer.byteLength||view.getUint32(glb,true)!==GLB||view.getUint32(glb+16,true)!==JSON_CHUNK)return null;
  const jsonLength=view.getUint32(glb+12,true),bin=glb+20+jsonLength;
  if(bin+8>buffer.byteLength||view.getUint32(bin+4,true)!==BIN_CHUNK)return null;
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,glb+20,jsonLength)));
  const center=doc.extensions?.CESIUM_RTC?.center,primitive=doc.meshes?.[0]?.primitives?.[0],kinds=primitive?.attributes;
  if(!center||doc.meshes.length!==1||doc.meshes[0].primitives.length!==1||
      Object.keys(kinds??{}).sort().join()!=='COLOR_0,POSITION')return null;
  const read=(index,type,size)=>{
    const accessor=doc.accessors[index],part=doc.bufferViews[accessor.bufferView];
    const offset=bin+8+(part.byteOffset??0)+(accessor.byteOffset??0),count=accessor.count*size;
    // The file does not promise that a float starts on a multiple of four.
    return offset%type.BYTES_PER_ELEMENT?new type(buffer.slice(offset,offset+count*type.BYTES_PER_ELEMENT)):new type(buffer,offset,count);
  };
  const wide=doc.accessors[primitive.indices].componentType===5125;
  if(doc.accessors[kinds.POSITION].componentType!==5126||doc.accessors[kinds.COLOR_0].componentType!==5121)return null;
  return {doc,center,indices:read(primitive.indices,wide?Uint32Array:Uint16Array,1),
    positions:read(kinds.POSITION,Float32Array,3),colours:read(kinds.COLOR_0,Uint8Array,4),
    feature:new Uint8Array(buffer,28,view.getUint32(12,true)+view.getUint32(16,true))};
}

// East, north and up in the earth's axes where the tile stands.
export function frameAt([x,y,z]){
  const k=1.0067395,l=Math.hypot(x,y,z*k),up=[x/l,y/l,z*k/l],h=Math.hypot(up[0],up[1]);
  const east=[-up[1]/h,up[0]/h,0];
  return {east,up,north:[up[1]*east[2]-up[2]*east[1],up[2]*east[0]-up[0]*east[2],up[0]*east[1]-up[1]*east[0]]};
}

// The prisms of a tile, one after the other as the relay writes them: four corners for every wall (foot, next foot, next
// top, top), then the roof's ring. Null as soon as something else is found.
export function splitBlocks({positions,indices},{up}){
  const blocks=[],triangles=indices.length/3;
  const height=v=>positions[3*v]*up[0]+positions[3*v+1]*up[1]+positions[3*v+2]*up[2];
  let first=0,t=0;
  while(t<triangles){
    let walls=0;
    for(;;walls++){
      const at=first+4*walls,k=3*(t+2*walls);
      if(k+5>=indices.length||indices[k]!==at||indices[k+1]!==at+1||indices[k+2]!==at+2||
          indices[k+3]!==at||indices[k+4]!==at+2||indices[k+5]!==at+3)break;
      // The roof of a four-cornered block reads like one more wall, but lies flat.
      const rise=height(at+3)-height(at);
      const long=Math.hypot(positions[3*at+9]-positions[3*at],positions[3*at+10]-positions[3*at+1],positions[3*at+11]-positions[3*at+2]);
      if(rise<.9*long)break;
    }
    if(walls<3)return null;
    const roof=first+4*walls;
    for(let i=0;i<walls-2;i++){
      const k=3*(t+2*walls+i);
      if(indices[k]!==roof||indices[k+1]!==roof+i+1||indices[k+2]!==roof+i+2)return null;
    }
    blocks.push({first,walls,triangle:t,triangles:3*walls-2});
    first=roof+walls;t+=3*walls-2;
  }
  return first*3===positions.length?blocks:null;
}

const LUMA=[.2126,.7152,.0722];
const luma=c=>c[0]*LUMA[0]+c[1]*LUMA[1]+c[2]*LUMA[2];
const clamp=(v,lo,hi)=>v<lo?lo:v>hi?hi:v;
const smooth=(a,b,v)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
// The same number from the same place, 0..1.
export function chance(a,b,salt=0){
  let h=Math.imul(a|0,374761393)+Math.imul(b|0,668265263)+Math.imul(salt|0,1442695041)|0;
  h=Math.imul(h^h>>>13,1274126177);h^=h>>>16;
  return (h>>>0)/4294967296;
}

// The aerial pictures of a roof lie under the same green veil as the ground's, those of a wall are only a little blue in
// the shade (measured over 1.1 square kilometres of roofs and 6.4 of walls round Mokdong, 2026-12-29). Gain and lift of
// the displayed value. photo_tone.js does the ground; the photo tiles take these numbers in the shader.
export const ROOF_TONE=Object.freeze({gain:[1.035,1.03,1.084],lift:[.008,-.020,-.053]});
export const WALL_TONE=Object.freeze({gain:[1.02,1.03,1.05],lift:[-.004,-.012,-.030]});
// Colours here are linear, as the card takes them. The square root stands in for the display curve on both sides.
export function toned(c,{gain,lift},out=[0,0,0]){
  for(let k=0;k<3;k++){const v=Math.max(0,Math.sqrt(c[k])*gain[k]+lift[k]);out[k]=v*v;}
  return out;
}
// A wall without a picture is filled with this grey in the provider's atlas, a fifth of all wall. An average near it says
// nothing about the paint.
export const BLANK=[.224,.220,.228];

// Paint in the shares it has in Korean cities, as a tint of brightness one. Homes: white, ivory, light grey, beige, a
// little pink and brick. Offices: grey, blue-green and bronze.
const HOME=[[1.02,1,.93],[1.07,1,.85],[1,1.005,.96],[1.13,.985,.80],[.98,1.01,.985],[1.13,.975,.86],[1.05,1,.89],[1,1.01,.94]];
const OFFICE=[[1,1.005,.96],[.89,1.02,1.05],[.84,1.04,1.07],[1.12,.985,.82],[.95,1.01,1.02],[1.03,1,.91],[.92,1.02,1.01],[1.07,1,.85]];
const BRICK=[1.42,.90,.70];

export function kindOf({height,length,depth,area,sunny,blue}){
  const glass=(sunny<.115||blue>1.22&&sunny<.30)&&height>=17&&area>=220;
  if(glass)return 'glass';
  if(height>=26&&depth<=26&&length>=1.9*depth&&length>=26)return 'slab';
  if(height>=36&&area<1900)return 'tower';
  if(height<19&&area>=1300)return 'hall';
  if(height>=17&&area>=420)return 'office';
  if(height>=25)return 'tower';
  return 'low';
}

// Everything the shader is told about one block, written into the tile's new vertices. Answers whether its walls face
// outward.
// Twice the area over the way round: of a long strip, its width.
function breadth(ring){
  let area=0,round=0;
  ring.forEach((a,i)=>{const b=ring[(i+1)%ring.length];area+=(a[0]*b[1]-b[0]*a[1])/2;round+=Math.hypot(b[0]-a[0],b[1]-a[1]);});
  return 2*Math.abs(area)/(round||1);
}
const touches=(one,other)=>one.some(([x,y])=>other.some((a,i)=>{
  const b=other[(i+1)%other.length],dx=b[0]-a[0],dy=b[1]-a[1],t=clamp(((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy||1),0,1);
  return Math.hypot(a[0]+t*dx-x,a[1]+t*dy-y)<4;
}));
// A strip may be a limb of a real tower, cut off where the roof changes its height: then a broader body stands against it.
function leans(ring,height,block,blocks,{positions},{east,north,up}){
  const dot=(v,a)=>positions[3*v]*a[0]+positions[3*v+1]*a[1]+positions[3*v+2]*a[2];
  for(const other of blocks){
    if(other===block||dot(other.first+3,up)-dot(other.first,up)<.5*height)continue;
    if(Math.hypot(dot(other.first,east)-ring[0][0],dot(other.first,north)-ring[0][1])>160)continue;
    const body=Array.from({length:other.walls},(_,i)=>[dot(other.first+4*i,east),dot(other.first+4*i,north)]);
    if(breadth(body)>=8&&(touches(ring,body)||touches(body,ring)))return true;
  }
  return false;
}
// The colour and dimensions belong to a whole wall or roof. Only the position on it varies by corner.
const paintByte=value=>Math.round(clamp(value,0,1)*255);
const facePosition=value=>Math.round(clamp(value/FACE_SPAN_M,0,1)*65535);
function tellFace(told,first,count,width,height,paint,face,seeds){
  const rg=(paintByte(paint[0])<<8)|paintByte(paint[1]),kind=(paintByte(paint[2])<<8)|(face<<4)|seeds[2];
  const across=(Math.min(4095,Math.round(width*10))<<4)|seeds[0],rise=(Math.min(4095,Math.round(height*10))<<4)|seeds[1];
  for(let i=first*4,end=i+count*4;i<end;i+=4){
    told[i]=rg;told[i+1]=kind;told[i+2]=across;told[i+3]=rise;
  }
}
function blankDistance(colours,v){
  return Math.max(Math.abs(colours[v]/255-BLANK[0]),Math.abs(colours[v+1]/255-BLANK[1]),Math.abs(colours[v+2]/255-BLANK[2]));
}
function dressBlock(block,tile,frame,out,blocks,veil){
  const {positions,colours}=tile,{east,north,up}=frame,{first,walls}=block;
  const dot=(v,a)=>positions[3*v]*a[0]+positions[3*v+1]*a[1]+positions[3*v+2]*a[2];
  const e=[],n=[],wall=[];
  let area=0,base=0,top=0,longest=0,axis=[1,0],sunny=0,sum=0;
  const mean=[0,0,0];
  for(let i=0;i<walls;i++){e.push(dot(first+4*i,east));n.push(dot(first+4*i,north));base+=dot(first+4*i,up)/walls;top+=dot(first+4*i+3,up)/walls;}
  for(let i=0;i<walls;i++){
    const j=(i+1)%walls,dx=e[j]-e[i],dy=n[j]-n[i],length=Math.hypot(dx,dy);
    area+=(e[i]*n[j]-e[j]*n[i])/2;
    if(length>longest){longest=length;axis=[dx/length,dy/length];}
    const v=4*(first+4*i),paint=toned([colours[v]*veil[0],colours[v+1]*veil[1],colours[v+2]*veil[2]],WALL_TONE);
    const blank=1-smooth(.012,.035,blankDistance(colours,v));
    wall.push({length,paint,blank,east:dx,north:dy});
    sunny=Math.max(sunny,luma(paint)*(blank>.5?.7:1));sum+=length;
    for(let k=0;k<3;k++)mean[k]+=paint[k]*length;
  }
  for(let k=0;k<3;k++)mean[k]/=sum||1;
  // The ring may run either way round. Seen from outside, a wall that looks south runs east.
  const turn=Math.sign(area);area=Math.abs(area);
  let left=Infinity,right=-Infinity,near=Infinity,far=-Infinity;
  for(let i=0;i<walls;i++){
    const x=e[i]*axis[0]+n[i]*axis[1],y=n[i]*axis[0]-e[i]*axis[1];
    left=Math.min(left,x);right=Math.max(right,x);near=Math.min(near,y);far=Math.max(far,y);
  }
  const length=right-left,depth=far-near,height=Math.max(.1,top-base);
  // The old city wall climbs Bugaksan and a barrier against noise follows its road. As prisms from their lowest point to
  // their highest, strips a few metres wide stood on the ridges like screens up to a hundred metres high. No house is
  // that thin and stands alone: they are left to the photograph.
  const width=2*area/(sum||1),long=Math.max(length,depth);
  if((width<5&&long>26&&height>15||width<8&&long>4*width&&height>9*width)&&!leans(e.map((x,i)=>[x,n[i]]),height,block,blocks,tile,frame)){
    for(let v=3*first;v<3*(first+5*walls);v++)positions[v]=positions[3*first+v%3];
    return true;
  }
  const cx=(left+right)/2,cy=(near+far)/2,px=Math.round((cx*axis[0]-cy*axis[1])/4),py=Math.round((cx*axis[1]+cy*axis[0])/4);
  const own=salt=>chance(px,py,salt),estate=salt=>chance(px>>6,py>>6,salt);
  const kind=kindOf({height,length:Math.max(length,depth),depth:Math.min(length,depth),area,sunny,blue:(mean[2]+.01)/(mean[0]+.01)});
  // Paint: a grey average takes the tint of its kind, an estate mostly one and the same. A coloured one keeps its own.
  const strong=Math.max(...mean)-Math.min(...mean),grey=1-smooth(.09,.34,strong/(luma(mean)+.02));
  const table=kind==='glass'||kind==='office'?OFFICE:HOME,pick=kind==='slab'||kind==='tower'?.7*estate(1)+.3*own(1):own(1);
  const brick=kind==='low'&&own(5)<.24,tint=brick?BRICK:table[Math.min(7,Math.floor(pick*8))];
  const bright=(brick?.62:1)*(.74+.46*own(2)),light=luma(mean);
  const seeds=[Math.floor(own(3)*16),Math.floor(estate(4)*16),Math.floor(own(6)*16)];
  const {at,told}=out;
  for(let i=0;i<walls;i++){
    const w=wall[i],v=first+4*i,own_=luma(w.paint);
    // The pictures hold the shade of the hour they were taken in, the scene's own sun comes on top: keep a part of it and
    // go by the wall that had the light. The gain makes a painted wall as bright, taken over its pixels, as the photo mesh
    // it follows (1.28 over Mokdong, 2026-12-30): an average over an outline takes in the trees and cars before it.
    // A wall without a picture takes the rest of the building's brightness, or a plain pale one.
    const said=Math.min(.60,(w.blank>.5?Math.max(light,.30):own_*.60+sunny*.40)*(kind==='glass'?1.05:1.28));
    const paint=w.paint;
    for(let k=0;k<3;k++){
      const seen=w.blank>.5||own_<.004?said:paint[k]*said/own_;
      paint[k]=seen+(said*bright*tint[k]-seen)*grey;
    }
    let face=FACE[kind];
    if(kind==='slab')face=w.length<=19&&Math.abs(w.east*axis[0]+w.north*axis[1])<.6*w.length?FACE.end:w.east*turn>0?FACE.front:FACE.rear;
    if(w.length<2.4&&kind!=='glass')face=FACE.plain;
    // From left to right as seen from the street, or the number of the house would be in mirror writing.
    const a=turn<0?facePosition(w.length):0,b=turn<0?0:facePosition(w.length),h=facePosition(height);
    tellFace(told,v,4,w.length,height,paint,face,seeds);
    // The two lower corners already have a zero ordinate in the new Uint16Array.
    at[2*v]=a;at[2*v+2]=b;
    at[2*v+4]=b;at[2*v+5]=h;
    at[2*v+6]=a;at[2*v+7]=h;
  }
  const roof=first+4*walls,c=4*roof,paint=toned([colours[c]*veil[0],colours[c+1]*veil[1],colours[c+2]*veil[2]],ROOF_TONE);
  const blankRoof=blankDistance(colours,c)<.02;
  if(blankRoof){
    // Waterproofing green, grey and pale roofs in about the shares they have in Seoul.
    const r=own(7),kindly=r<.42?[.115,.235,.150]:r<.80?[.27,.275,.275]:[.42,.41,.385];
    for(let k=0;k<3;k++)paint[k]=kindly[k];
  }
  const face=kind==='hall'?FACE.metalRoof:FACE.flatRoof;
  tellFace(told,roof,walls,length,depth,paint,face,seeds);
  for(let i=0;i<walls;i++){
    const x=e[i]*axis[0]+n[i]*axis[1]-cx,y=n[i]*axis[0]-e[i]*axis[1]-cy;
    at[2*(roof+i)]=facePosition(x+FACE_SPAN_M/2);
    at[2*(roof+i)+1]=facePosition(y+FACE_SPAN_M/2);
  }
  return turn>0;
}

// `tint`: the gain of the displayed value that the pictures of the district need (photo_tints.js).
export function dressFarBlocks(buffer,tint=null){
  const tile=readFarBlocks(buffer);
  if(!tile)return buffer;
  const frame=frameAt(tile.center),blocks=splitBlocks(tile,frame),count=tile.positions.length/3;
  if(!blocks?.length)return buffer;
  // Paint, kind and size share one attribute: built-in graphics fetch the corners of a tile one attribute at a time, and
  // that, not the picture, is what most of a far tile costs there.
  const out={at:new Uint16Array(count*2),told:new Uint16Array(count*4)};
  // The far side of a closed block is always behind its near side: with every wall facing outward it need not be drawn.
  let outward=true;
  const linear=(tint??[1,1,1]).map(v=>v*v/255);
  for(const block of blocks)outward=dressBlock(block,tile,frame,out,blocks,linear)&&outward;
  return pack(tile,out,count,outward);
}

// One untextured and one photographic wall in a single in-memory tile.
// The three indices all address the first corner. Even a real first draw
// of the photo material cannot paint a pixel or write depth.
export function blockSample(){
  const doc={asset:{version:'2.0'},extensionsUsed:['KHR_materials_unlit','CESIUM_RTC'],
    scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{material:0,mode:4}]}],
    materials:[{pbrMetallicRoughness:{metallicFactor:0},extensions:{KHR_materials_unlit:{}}}]};
  const feature=new TextEncoder().encode('{"BATCH_LENGTH":1}  ');
  return pack({doc,feature,center:[0,0,0],positions:[0,0,0,1,0,0,0,1,0],indices:new Uint16Array(3)},
    {told:new Uint16Array(12),at:new Uint16Array(6)},3,true,gltf=>{
      // An embedded 1x1 pixel. The texture and the feature ID both take
      // part in Cesium's program key. ID zero reuses the empty colour bytes.
      gltf.images=[{uri:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}];
      gltf.textures=[{source:0}];
      gltf.materials.push({...gltf.materials[0],pbrMetallicRoughness:{metallicFactor:0,baseColorTexture:{index:0}}});
      gltf.accessors.push({bufferView:2,componentType:5123,count:3,type:'SCALAR'});
      gltf.meshes[0].primitives.unshift({indices:0,material:1,mode:4,attributes:{POSITION:1,TEXCOORD_0:3,_BATCHID:4}});
      return new TextEncoder().encode('{"id":[0]}'.padEnd(16));
    });
}

function pack({doc,center,indices,positions,feature},{at,told},count,outward,extra){
  const low=[Infinity,Infinity,Infinity],high=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<positions.length;i++){const k=i%3,v=positions[i];if(v<low[k])low[k]=v;if(v>high[k])high[k]=v;}
  const span=low.map((v,k)=>Math.max(1e-3,high[k]-v)),points=new Uint16Array(count*4);
  for(let v=0;v<count;v++)for(let k=0;k<3;k++)points[4*v+k]=Math.round((positions[3*v+k]-low[k])/span[k]*65535);
  const parts=[indices,points,told,at],views=[];
  let length=0;
  for(const part of parts){views.push({buffer:0,byteOffset:length,byteLength:part.byteLength,target:part===indices?34963:34962});length=align4(length+part.byteLength);}
  views[1].byteStride=8;
  const gltf={asset:doc.asset,extensionsUsed:[...doc.extensionsUsed,'WEB3D_quantized_attributes'],
    extensions:{CESIUM_RTC:{center}},scene:0,scenes:doc.scenes,nodes:doc.nodes,materials:doc.materials.map(m=>({...m,doubleSided:!outward})),
    meshes:[{primitives:[{...doc.meshes[0].primitives[0],attributes:{POSITION:1,COLOR_0:2,TEXCOORD_0:3},indices:0}]}],
    buffers:[{byteLength:length}],bufferViews:views,accessors:[
      {bufferView:0,componentType:indices.BYTES_PER_ELEMENT===4?5125:5123,count:indices.length,type:'SCALAR'},
      {bufferView:1,componentType:5123,normalized:true,count,type:'VEC3',min:[0,0,0],max:[65535,65535,65535],
        extensions:{WEB3D_quantized_attributes:{decodeMatrix:[span[0],0,0,0,0,span[1],0,0,0,0,span[2],0,low[0],low[1],low[2],1],
          decodedMin:low,decodedMax:high}}},
      {bufferView:2,componentType:5123,normalized:true,count,type:'VEC4'},{bufferView:3,componentType:5123,normalized:true,count,type:'VEC2'}]};
  const batch=extra?.(gltf),text=new TextEncoder().encode(JSON.stringify(gltf));
  // The engine wants the file's inner parts on multiples of eight, as the relay writes them.
  const head=28+feature.length+(batch?.length??0),json=(text.length+7)&~7,size_=head+20+json+8+length,bytes=new Uint8Array((size_+7)&~7),view=new DataView(bytes.buffer);
  const jsonLength=align4(json);
  view.setUint32(0,MAGIC,true);view.setUint32(4,1,true);view.setUint32(8,bytes.length,true);view.setUint32(12,feature.length,true);
  bytes.set(feature,28);
  if(batch){view.setUint32(20,batch.length,true);bytes.set(batch,28+feature.length);}
  view.setUint32(head,GLB,true);view.setUint32(head+4,2,true);view.setUint32(head+8,20+jsonLength+8+length,true);
  view.setUint32(head+12,jsonLength,true);view.setUint32(head+16,JSON_CHUNK,true);
  bytes.fill(32,head+20,head+20+jsonLength);bytes.set(text,head+20);
  const bin=head+20+jsonLength;
  view.setUint32(bin,length,true);view.setUint32(bin+4,BIN_CHUNK,true);
  parts.forEach((part,i)=>bytes.set(new Uint8Array(part.buffer,part.byteOffset,part.byteLength),bin+8+views[i].byteOffset));
  return bytes.buffer;
}

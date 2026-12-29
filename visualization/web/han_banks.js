// A display refinement of the surveyed water level. HBR1 holds one byte
// per texel on the GPU. Distances in metres are positive into the river.
// No new terrain requests, geocoder or measurements fed to the aircraft.
import {siteFrame} from './skyline_mesh.js';
import {claimMapCredit} from './night_roads.js';

// The still camera uploads the same signed distances in its own WebGL context.
export async function bankRaster(signal){
  return {pixels:decodeBanks(await fetchBanks(signal)),width:WIDTH,height:HEIGHT,step:STEP};
}

const WIDTH=3072,HEIGHT=1280,STEP=12.5,LON=127,LAT=37.56;
const frame=siteFrame(LON,LAT);
const checksumTable=Uint32Array.from({length:256},(_,i)=>{
  let x=i;for(let bit=0;bit<8;bit++)x=(x>>>1)^((x&1)?0xedb88320:0);
  return x;
});
export function decodeBanks(buffer){
  const raw=new Uint8Array(buffer),info=new DataView(buffer);
  if(raw.length<=32||raw.length>262144||info.getUint32(0)!==0x48425231||
      info.getUint16(4,true)!==WIDTH||info.getUint16(6,true)!==HEIGHT||info.getFloat32(8,true)!==STEP||
      info.getFloat64(12,true)!==LON||info.getFloat64(20,true)!==LAT)throw Error('Invalid Han shoreline header');
  let hash=0xffffffff;
  for(let i=32;i<raw.length;i++)hash=checksumTable[(raw[i]^hash)&255]^(hash>>>8);
  if(((~hash)>>>0)!==info.getUint32(28,true))throw Error('Invalid Han shoreline checksum');
  const pixels=new Uint8Array(WIDTH*HEIGHT);
  let p=0;
  for(let cursor=32;cursor<raw.length;){
    const code=info.getUint16(cursor,true),length=code&16383,kind=code>>>14;
    cursor+=2;
    if(!length||p+length>pixels.length||kind===3)throw Error('Invalid shoreline run');
    if(kind===0){
      if(cursor+length>raw.length)throw Error('Incomplete shoreline block');
      pixels.set(raw.subarray(cursor,cursor+length),p);cursor+=length;
    }else if(kind===2)pixels.fill(255,p,p+length);
    p+=length;
  }
  if(p!==pixels.length)throw Error('Incomplete shoreline');
  return pixels;
}
export function bankOffset(position,out){
  const {point,east,north}=frame;
  const x=position.x-point[0],y=position.y-point[1],z=position.z-point[2];
  out.x=x*east[0]+y*east[1]+z*east[2];
  out.y=x*north[0]+y*north[1]+z*north[2];
}
const vec=axis=>'vec3('+axis.map(v=>v.toFixed(9)).join(',')+')';
export const BANK_GLSL=`
uniform vec3 u_bankEye;
uniform sampler2D u_bankDistances;
// The river and the city lights share this pixel's one bank sample.
float flowingHan=0.;
float tancheonArm=0.;
vec2 riverMetres(vec3 delta){
    return u_bankEye.xy+vec2(dot(delta,${vec(frame.east)}),dot(delta,${vec(frame.north)}));
}
float bankCoverage(vec3 ec,float source,float aboveLevel,float footprint,out float shallows){
    shallows=0.;
    if(u_bankEye.z<=0.||aboveLevel>5.2)return source;
    vec2 coord=riverMetres(czm_inverseViewRotation*ec);
    vec2 size=vec2(${WIDTH*STEP}.,${HEIGHT*STEP}.);
    vec2 margin=size*.5-abs(coord);
    float edge=min(margin.x,margin.y);
    if(edge<=0.)return source;
    float bank=(textureLod(u_bankDistances,coord/size+.5,0.).r*255.-128.)*.5;
    // Blend away before the edge of the local asset. Channel mouths and
    // unrelated lakes keep their DEM water beyond the signed-distance band.
    float useBank=u_bankEye.z*smoothstep(0.,240.,edge)*smoothstep(-63.,-49.,bank);
    float aa=clamp(.63*footprint,.85,5.);
    // Tancheon enters from the south near x=5.9 km. In the narrower
    // channel a half-cell of registration error shows as a black fringe.
    // Blend that half cell only at low ground beside the mapped edge.
    tancheonArm=smoothstep(4300.,4510.,-coord.y)*smoothstep(5480.,5750.,coord.x);
    float fringe=tancheonArm*6.25*(1.-smoothstep(.1,1.1,aboveLevel));
    float shore=smoothstep(-aa-fringe,aa+1.2,bank);
    // A coarse bank triangle can rise a few metres inside the mapped
    // channel. Restore water there, still below the actual bridge deck.
    float inside=smoothstep(3.,17.,bank);
    flowingHan=useBank*shore*(.28+.72*inside);
    float depth=1.-smoothstep(.42+2.52*inside,2.35+2.71*inside,aboveLevel);
    shallows=useBank*shore*(1.-smoothstep(4.,62.,bank));
    return mix(source,shore*depth,useBank);
}`;
async function fetchBanks(signal){
  // Includes Tancheon. The native terrain keeps its original Han-only
  // profile and checksum, independent of the display shoreline.
  const response=await fetch('/visual-assets/environment/street_lights/seoul_banks.bin',{signal});
  if(!response.ok)throw Error('Shoreline unavailable');
  return response.arrayBuffer();
}

export class HanBanks{
  constructor(C,scene,{load=fetchBanks,create=pixels=>new C.Texture({
    context:scene.context,flipY:false,preMultiplyAlpha:false,pixelFormat:C.PixelFormat.RED,
    pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,source:{width:WIDTH,height:HEIGHT,arrayBufferView:pixels},
  })}={}){
    Object.assign(this,{C,scene,load,create});
    this.eye=new C.Cartesian3();
    // Loading runs in preUpdate, before tracking/glide. Reproject at draw
    // time so the shoreline and reflected lights use the rendered camera.
    this.uniforms={u_bankEye:()=>{
      if(scene.camera?.positionWC)bankOffset(scene.camera.positionWC,this.eye);
      return this.eye;
    },u_bankDistances:()=>this.texture??scene.context?.defaultTexture};
  }
  request(){
    const abort=this.pending=new AbortController();
    this.load(abort.signal).then(bytes=>{
      if(this.pending!==abort)return;
      this.texture=this.create(decodeBanks(bytes));
      this.pending=null;
      this.credit=claimMapCredit(this.C,this.scene);
      this.scene.requestRender();
    }).catch(()=>{
      if(this.pending===abort){this.pending=null;this.failed=true;}
    });
  }
  update(now,active){
    const p=this.scene.camera?.positionWC;
    if(p)bankOffset(p,this.eye);
    const reach=this.pending||this.texture?9100:7600;
    const wanted=active&&p&&Math.abs(this.eye.x)<WIDTH*STEP*.5+reach&&Math.abs(this.eye.y)<HEIGHT*STEP*.5+reach;
    if(!wanted){
      if(this.pending||this.texture||this.failed)this.clear();
      return;
    }
    if(!this.texture){
      if(!this.pending&&!this.failed)this.request();
      return;
    }
    this.ready??=now;
    const t=Math.max(0,Math.min(1,(now-this.ready)/650));
    this.eye.z=t*t*(3-2*t);
    if(t<1)this.scene.requestRender();
  }
  clear(){
    this.pending?.abort();this.pending=null;
    this.eye.z=0;this.failed=false;this.ready=null;
    this.credit?.();this.credit=null;
    this.texture?.destroy();this.texture=null;
  }
}

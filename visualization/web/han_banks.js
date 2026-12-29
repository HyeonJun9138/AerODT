// The Han's shoreline for the studio's still picture. HBR1 holds one byte per texel on the GPU,
// distances in metres, positive into the river. The live map has a map of all open water of its own
// (water_field.js), and the terrain keeps the Han-only file it was levelled with.
import {siteFrame} from './skyline_mesh.js';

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
async function fetchBanks(signal){
  // Includes Tancheon. The native terrain keeps its original Han-only
  // profile and checksum, independent of the display shoreline.
  const response=await fetch('/visual-assets/environment/street_lights/seoul_banks.bin',{signal});
  if(!response.ok)throw Error('Shoreline unavailable');
  return response.arrayBuffer();
}

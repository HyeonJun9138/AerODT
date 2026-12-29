import {eachRoad,readLightPaths} from './road_light_paths.js';

async function readPavement(){
  const r=await fetch('/visual-assets/environment/street_lights/capital_pavement.bin');
  if(!r.ok)throw Error('No pavement map');
  const map=readLightPaths(await r.arrayBuffer());
  if(map.longitude!==126.85||map.latitude!==37.55||map.cols!==20||map.rows!==10)
    throw Error('Unexpected pavement extent');
  return map;
}

// Merge roads with round end caps by maximum signed distance. Junctions
// have one continuous surface even across tile seams. Existing elevated
// bridge decks keep their own materials and cast no copy on the ground.
export function paintPavement(map,patch){
  const pixels=new Uint8Array(512*512);
  eachRoad(map,patch,1024,(x,y,ex,ey,distance,flags)=>{
    const width=(flags>>8&255)*.25;
    const vx=ex-x,vy=ey-y,square=vx*vx+vy*vy;
    if((flags&16)||width<2||width>42||!square||square>257*257)return;
    const radius=width*.5+4;
    const x0=Math.max(0,Math.floor((Math.min(x,ex)-radius)/2));
    const y0=Math.max(0,Math.floor((Math.min(y,ey)-radius)/2));
    const x1=Math.min(511,Math.floor((Math.max(x,ex)+radius)/2));
    const y1=Math.min(511,Math.floor((Math.max(y,ey)+radius)/2));
    for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
      const dx=i*2+1-x,dy=j*2+1-y;
      const t=Math.min(1,Math.max(0,(dx*vx+dy*vy)/square));
      const a=dx-t*vx,b=dy-t*vy;
      const value=(radius-Math.sqrt(a*a+b*b))*(255/8);
      const k=j*512+i;
      if(value>pixels[k])pixels[k]=Math.min(255,Math.round(value));
    }
  });
  return pixels;
}

let map;
if(typeof self!=='undefined')self.onmessage=async({data:patch})=>{
  try{
    map??=await readPavement();
    const pixels=paintPavement(map,patch);
    self.postMessage({id:patch.id,pixels},[pixels.buffer]);
  }catch{self.postMessage({error:true});}
};

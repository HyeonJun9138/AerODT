// Fetches the tiles of places, paints squares of ground from them and gathers what stands near the eye.
import {PLACES_WIDE,PLACES_ZOOM,bleed,decodePlaces,makeStamps,paintSquare} from './places_paint.js';
import {gather} from './places_parts.js';
import {CANOPY,matchPhotograph,openPhotograph} from './places_photo.js';
import {packPicture,upsideDown} from './block_pack.js';

const canvas=(width,height)=>new OffscreenCanvas(width,height);
let base='',known=new Set(),keep=48,season='summer',handheld=false,packed=false,turned=false,stamps=null,crowns=null,board=null,context=null;
const tiles=new Map();
const nameOf=(zoom,x,y)=>(zoom===PLACES_WIDE?'w':'')+x+'_'+y;

// A tile once fetched stays while it is of use; one that cannot be had counts as empty and is asked for again later.
function tile(name){
  let held=tiles.get(name);
  if(held){tiles.delete(name);tiles.set(name,held);return held.promise;}
  held={value:null};
  held.promise=fetch(base+name+'.bin').then(response=>{
    if(!response.ok)throw new Error('places '+response.status);
    return response.arrayBuffer();
  }).then(buffer=>held.value=decodePlaces(buffer)).catch(()=>{setTimeout(()=>tiles.delete(name),20000);return null;});
  tiles.set(name,held);
  while(tiles.size>keep){const [oldest,entry]=tiles.entries().next().value;if(!entry.value)break;tiles.delete(oldest);}
  return held.promise;
}
function covering(x,y,level){
  const zoom=level>=PLACES_ZOOM?PLACES_ZOOM:PLACES_WIDE,names=[];
  if(level>=zoom){const s=2**(level-zoom);names.push(nameOf(zoom,Math.floor(x/s),Math.floor(y/s)));}
  else{const s=2**(zoom-level);for(let j=0;j<s;j++)for(let i=0;i<s;i++)names.push(nameOf(zoom,x*s+i,y*s+j));}
  return names.filter(name=>known.has(name));
}
// What the photograph shows of a tile's shapes, read before the first square is painted from it: roughly for squares
// seen from afar, finely for near ones. Two tiles at a time, so that the globe's own requests are not held up, the rough
// ones and the latest asked for first; one that
// takes long lets the next begin, and is waited for: the globe shows the coarser square meanwhile, and never asks twice.
// What could not be compared with the photograph stays unpainted (paintSquare): the photograph itself shows it.
const SLOW_MS=9000,LATE_MS=20000;
let reading=null,free=2;
const queue=[];
const leave=()=>{const next=queue.shift();if(next)next();else free++;};
async function match(name,held,fine){
  const value=await held.promise;
  if(!value||name[0]==='w'||!value.shapes.length)return value;
  const [x,y]=name.split('_').map(Number);
  if(free>0)free--;else await new Promise(go=>fine?queue.push(go):queue.unshift(go));
  let timer,mine=true;
  const pass=()=>{if(mine){mine=false;leave();}},slow=setTimeout(pass,SLOW_MS);
  try{
    const photo=await Promise.race([openPhotograph(value,x,y,{fine,board:size=>{
      if(reading?.canvas.width!==size)reading=canvas(size,size).getContext('2d',{willReadFrequently:true});
      return reading;
    }}),new Promise((_,no)=>{timer=setTimeout(()=>no(new Error('late')),LATE_MS);})]);
    if(fine||!value.matched)matchPhotograph(value,photo,{fine});
  }catch{setTimeout(()=>{held.fine=held.coarse=null;},15000);}
  finally{clearTimeout(timer);clearTimeout(slow);pass();}
  return value;
}
function matched(name,fine){
  const held=tiles.get(name);
  return held.fine??(fine?held.fine=match(name,held,true):held.coarse??=match(name,held,false));
}
async function paint({id,x,y,level,size}){
  const fine=level>=(handheld?18:17),found=(await Promise.all(covering(x,y,level).map(name=>{tile(name);return matched(name,fine);}))).filter(Boolean);
  if(!board||board.width!==size){board=canvas(size,size);context=board.getContext('2d',{willReadFrequently:true});}
  stamps??=makeStamps(canvas);
  if(!crowns){const c=canvas(CANOPY,CANOPY).getContext('2d',{willReadFrequently:true});crowns={context:c,pixels:c.createImageData(CANOPY,CANOPY)};}
  if(!found.length||!paintSquare(context,found,{x,y,level,size},{stamps,season,crowns})){postMessage({type:'square',id,data:null});return;}
  const data=context.getImageData(0,0,size,size).data;
  bleed(data,size);
  // Ready for the card as it is handed over: from the south up, and in blocks where the card reads them.
  const pixels=new Uint8Array(data.buffer);if(turned)upsideDown(new Uint32Array(data.buffer),size);
  const levels=packed?packPicture(pixels,size):[pixels];
  postMessage({type:'square',id,size,levels,packed},levels.map(level=>level.buffer));
}
async function collect({id,eye,near,now,night}){
  const wanted=near.filter(name=>known.has(name)),ready=[],late=[];
  for(const name of wanted){
    const held=tiles.get(name);
    if(held?.value){held.value.birth??=now;ready.push(held.value);tile(name);}else late.push(name);
  }
  const {anchor,groups,transfer}=gather(ready,eye,{handheld,night});
  postMessage({type:'parts',id,anchor,groups,late:late.length},transfer);
  if(late.length){
    await Promise.all(late.map(name=>tile(name)));
    postMessage({type:'arrived'});
  }
}
onmessage=({data})=>{
  if(data.type==='begin'){base=data.base;known=new Set(data.names);keep=data.keep;season=data.season;handheld=data.handheld;turned=Boolean(data.turned);packed=turned&&Boolean(data.packed);}
  else if(data.type==='season')season=data.season;
  else if(data.type==='paint')paint(data).catch(()=>postMessage({type:'square',id:data.id,data:null}));
  else if(data.type==='gather')collect(data).catch(()=>postMessage({type:'parts',id:data.id,anchor:null,groups:{},late:0}));
};

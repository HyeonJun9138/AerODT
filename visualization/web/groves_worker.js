// Reads one tile of the aerial photograph and the ground under it, away from the display thread, and answers
// with the plants that stand there (grove_planting.js) and with what covers the ground (land_cover.js).
// The pictures are the ones the map shows itself, so most come from the browser's own store.
import {readCover,readFine,readRelief,readShore,coverPicture} from './land_cover.js';
import {plantTile,roadDepth,pixelPlace,placePixel,pixelMetres,toEarth} from './grove_planting.js';
import {roadsideBeds,rampClearance} from './roadside_planting.js';
import {eachRoad} from './road_light_paths.js';
import {PavementSource} from './road_pavement_source.js';
import {siteFrame} from './skyline_mesh.js';
import {DETAIL_MAP_SIZE,DETAIL_MAP_URL} from './detail_map.js';
import {standsAt} from './wood_stands.js';
import {GROUND_GRIDS} from './ground_grids.js';
import {readPlantCells} from './grove_atlas.js';

const SIZE=256,CELL=180/16384,GRID=65,BYTES=GRID*GRID*8;
let setup=null,canvas=null,brush=null,small=null,smallBrush=null;

function board(wide){
  canvas??=new OffscreenCanvas(2*SIZE,2*SIZE);
  brush??=canvas.getContext('2d',{willReadFrequently:true});
  small??=new OffscreenCanvas(SIZE,SIZE);
  smallBrush??=small.getContext('2d',{willReadFrequently:true});
  smallBrush.imageSmoothingEnabled=true;
  return wide===SIZE?smallBrush:brush;
}
async function photo(level,x,y,wish){
  const answer=await fetch(`/api/visualization/vworld/tiles/Satellite/${level}/${y}/${x}.jpeg?v=2`,wish);
  if(!answer.ok)throw Error('No photograph');
  return createImageBitmap(await answer.blob());
}
// The photograph of one level 16 tile, fine (four tiles of level 17) where that is wanted and there.
async function pictures(x,y,detail,wish){
  if(detail===2)try{
    const parts=await Promise.all([[0,0],[1,0],[0,1],[1,1]].map(([a,b])=>photo(17,2*x+a,2*y+b,wish)));
    const wide=board(2*SIZE);
    parts.forEach((part,k)=>{wide.drawImage(part,(k&1)*SIZE,(k>>1)*SIZE,SIZE,SIZE);part.close();});
    const half=board(SIZE);half.drawImage(canvas,0,0,SIZE,SIZE);
    return {detail:2,fine:wide.getImageData(0,0,2*SIZE,2*SIZE).data,half:half.getImageData(0,0,SIZE,SIZE).data};
  }catch(error){if(wish.signal.aborted)throw error;}
  const one=await photo(16,x,y,wish),half=board(SIZE);
  half.drawImage(one,0,0,SIZE,SIZE);one.close();
  const data=half.getImageData(0,0,SIZE,SIZE).data;
  return {detail:1,fine:data,half:data};
}

// The program's own ground, tile by tile, as its terrain provider reads it.
const grids=new Map();
function heightGrid(x,y,priority){
  const key=x+'/'+y;
  let grid=grids.get(key);
  if(!grid){
    grid=fetch(`/api/visualization/terrain/${setup.terrain.source}/14/${x}/${y}?v=${encodeURIComponent(setup.terrain.version)}`,
      {priority}).then(async answer=>{
      if(!answer.ok)throw Error('No ground');
      const bytes=await answer.arrayBuffer();
      if(bytes.byteLength!==BYTES)throw Error('Unknown ground');
      const wire=new DataView(bytes),heights=new Float32Array(GRID*GRID);
      // Where the packaged ground runs out into another one no height is certain: nothing is planted.
      for(let i=0;i<heights.length;i++)heights[i]=wire.getFloat32((GRID*GRID+i)*4,true)>.98?wire.getFloat32(i*4,true):NaN;
      return heights;
    });
    grids.set(key,grid);
    grid.catch(()=>grids.delete(key));
    while(grids.size>60)grids.delete(grids.keys().next().value);
  }
  return grid;
}
async function groundUnder(x,y,priority){
  const nw=pixelPlace(x*SIZE,y*SIZE),se=pixelPlace((x+1)*SIZE,(y+1)*SIZE);
  const x0=Math.floor((nw.lon+180)/CELL),x1=Math.floor((se.lon-1e-9+180)/CELL);
  const y0=Math.floor((90-nw.lat)/CELL),y1=Math.floor((90-se.lat-1e-9)/CELL),jobs=[];
  for(let b=y0;b<=y1;b++)for(let a=x0;a<=x1;a++)jobs.push(heightGrid(a,b,priority));
  const held=await Promise.all(jobs),columns=x1-x0+1;
  return (u,v)=>{
    const {lon,lat}=pixelPlace((x+u)*SIZE,(y+v)*SIZE),gx=(lon+180)/CELL,gy=(90-lat)/CELL;
    const a=Math.min(x1,Math.max(x0,Math.floor(gx))),b=Math.min(y1,Math.max(y0,Math.floor(gy)));
    const grid=held[(b-y0)*columns+a-x0],p=(gx-a)*64,q=(gy-b)*64;
    const i=Math.min(63,Math.max(0,Math.floor(p))),j=Math.min(63,Math.max(0,Math.floor(q))),k=j*GRID+i,s=p-i,t=q-j;
    return (grid[k]*(1-s)+grid[k+1]*s)*(1-t)+(grid[k+GRID]*(1-s)+grid[k+GRID+1]*s)*t;
  };
}

// The program's roads as segments in pixels of the tile. Bridges stay out: the river below them has no trees.
const frame=siteFrame(126.85,37.55),roadMap=new PavementSource(),LATE='late';
let roadless=0,roadQueue=Promise.resolve();
function onPlane(frame,lon,lat){
  const p=toEarth(lon,lat,0);let east=0,north=0;
  for(let k=0;k<3;k++){const d=p[k]-frame.point[k];east+=d*frame.east[k];north+=d*frame.north[k];}
  return [east,north];
}
// The tile's corners on the plane of a map: north-west, north-east, south-west, south-east.
const cornersOn=(frame,x,y)=>[[0,0],[1,0],[0,1],[1,1]].map(([i,j])=>{
  const p=pixelPlace((x+i)*SIZE,(y+j)*SIZE);
  return onPlane(frame,p.lon,p.lat);
});
async function roadsOf(x,y,metres){
  if(performance.now()<roadless)return null;
  const [o,a,b,c]=cornersOn(frame,x,y);
  const west=Math.min(o[0],a[0],b[0],c[0])-30,south=Math.min(o[1],a[1],b[1],c[1])-30;
  const extent=Math.max(a[0],c[0],o[0],b[0])-west+60;
  if(Math.abs(west)>40000||Math.abs(south)>20000)return null;
  const patch={west,south},segments=[];
  try{
    const turn=roadQueue.then(()=>roadMap.around(patch,extent));
    roadQueue=turn.catch(()=>{});
    const map=await turn;
    const ux=(a[0]-o[0])/SIZE,uy=(a[1]-o[1])/SIZE,vx=(b[0]-o[0])/SIZE,vy=(b[1]-o[1])/SIZE,det=ux*vy-uy*vx;
    const pixel=(e,n)=>{const p=e+west-o[0],q=n+south-o[1];return [(p*vy-q*vx)/det,(q*ux-p*uy)/det];};
    eachRoad(map,patch,extent,(e,n,e2,n2,_,flags)=>{
      const half=(flags>>8&255)*.125;
      if((flags&16)||half<1||half>21)return;
      const p=pixel(e,n),q=pixel(e2,n2);
      if(Math.max(p[0],q[0])<-20||Math.min(p[0],q[0])>SIZE+20||Math.max(p[1],q[1])<-20||Math.min(p[1],q[1])>SIZE+20)return;
      segments.push({x:p[0],y:p[1],ex:q[0],ey:q[1],half});
    });
  }catch{roadless=performance.now()+30000;return null;}
  return segments.length?roadDepth(segments,SIZE,metres):null;
}

// The shorelines the map draws its own water by (water_field.js): rivers, streams, lakes and the sea. Without them the
// photograph and the level ground tell the water.
const WATERS=[['capital',126.24,37.23,127.46,37.87],['ulsan',128.84,35.23,129.68,35.84]],waters=new Map(),SHORE_CELL=4,
  READER='./water_field_raster.js';      // asked for only where there is water to read; trees do without both
function waterMap(lon,lat){
  const name=WATERS.find(([,west,south,east,north])=>lon>west&&lon<east&&lat>south&&lat<north)?.[0];
  if(!name)return null;
  if(!waters.has(name))waters.set(name,(async()=>{
    const answer=await fetch(`/visual-assets/environment/water/water_${name}.bin`);
    if(!answer.ok)throw Error('No water map');
    const {readWaterMap,layWater}=await import(READER);
    // The banks alone matter here. No tree stands in the river below a bridge or a weir either, and how the water runs
    // and how high it stands is let go: four megabytes.
    const read=await readWaterMap(await answer.arrayBuffer()),none=new Float32Array(0);
    const map={...read,decks:[],weirs:[],known:new Uint8Array(read.known.length),level:none,east:none,north:none};
    return {map,layWater,frame:siteFrame(map.longitude,map.latitude)};
  })().catch(()=>null));
  return waters.get(name);
}
// How far every pixel of the tile lies in the water, in metres, below nothing on land. Null where all is dry.
async function shoreOf(x,y){
  const middle=pixelPlace((x+.5)*SIZE,(y+.5)*SIZE),held=await waterMap(middle.lon,middle.lat);
  if(!held)return null;
  const corners=cornersOn(held.frame,x,y),[o,a,b]=corners,cell=SHORE_CELL;
  const [west,south]=[0,1].map(k=>Math.min(...corners.map(p=>p[k]))-2*cell);
  const size=Math.ceil(Math.max(...corners.map(p=>Math.max(p[0]-west,p[1]-south)))/cell)+2;
  const pixels=held.layWater(held.map,{west,south,cell,size});
  if(!pixels)return null;
  const shore=new Float32Array(SIZE*SIZE),at=(i,j)=>pixels[4*(j*size+i)];
  for(let j=0,k=0;j<SIZE;j++)for(let i=0;i<SIZE;i++,k++){
    const u=(i+.5)/SIZE,v=(j+.5)/SIZE;
    const p=(o[0]+(a[0]-o[0])*u+(b[0]-o[0])*v-west)/cell-.5,q=(o[1]+(a[1]-o[1])*u+(b[1]-o[1])*v-south)/cell-.5;
    const c=Math.floor(p),r=Math.floor(q),s=p-c,t=q-r;
    shore[k]=((at(c,r)*(1-s)+at(c+1,r)*s)*(1-t)+(at(c,r+1)*(1-s)+at(c+1,r+1)*s)*t-128)*cell/8;
  }
  return shore;
}

// The pattern of stands the ground draws its woods by, at a share of the tile. Null while it cannot be had.
const grounds=GROUND_GRIDS.map(([lon,lat])=>({lon,lat,frame:siteFrame(lon,lat)}));let pattern=null;
async function standsOf(x,y){
  pattern??=fetch(DETAIL_MAP_URL).then(answer=>answer.ok?answer.arrayBuffer():null).then(bytes=>{
    if(bytes?.byteLength!==4*DETAIL_MAP_SIZE*DETAIL_MAP_SIZE)throw Error('No pattern');
    return new Uint8Array(bytes);
  }).catch(()=>null);
  const pixels=await pattern;
  if(!pixels)return null;
  const middle=pixelPlace((x+.5)*SIZE,(y+.5)*SIZE),apart=g=>Math.hypot((middle.lon-g.lon)*.8,middle.lat-g.lat);
  const {frame}=grounds.reduce((a,b)=>apart(b)<apart(a)?b:a),[o,a,b]=cornersOn(frame,x,y),out=[0,0,0,0];
  return (u,v)=>standsAt(pixels,o[0]+(a[0]-o[0])*u+(b[0]-o[0])*v,o[1]+(a[1]-o[1])*u+(b[1]-o[1])*v,out);
}

// Decks and the buildings they stand in for, as outlines in pixels of level 16; nothing grows there.
function keepOut(x,y,outlines=setup.rings){
  const w=x*SIZE-2,e=w+SIZE+4,n=y*SIZE-2,s=n+SIZE+4;
  const rings=outlines.filter(r=>r.x1>w&&r.x0<e&&r.y1>n&&r.y0<s);
  if(!rings.length)return ()=>false;
  return (px,py)=>rings.some(({points,x0,x1,y0,y1})=>{
    if(px<x0||px>x1||py<y0||py>y1)return false;
    let inside=false;
    for(let i=0,j=points.length-2;i<points.length;j=i,i+=2){
      if(points[i+1]>py!==points[j+1]>py&&px<(points[j]-points[i])*(py-points[i+1])/(points[j+1]-points[i+1])+points[i])inside=!inside;
    }
    return inside;
  });
}

// What is under way, so that a tile left behind can be given up.
const under=new Map();
async function plant({id,x,y,detail,soon,first}){
  const metres=pixelMetres(pixelPlace((x+.5)*SIZE,(y+.5)*SIZE).lat),stop=new AbortController();
  const limit=setTimeout(()=>stop.abort(),20000);
  under.set(id,stop);
  // The trees round the eye are missed first, before the map's own finer pictures; the rest waits behind these.
  const priority=first?'high':soon?'auto':'low';let found;
  try{
    found=await Promise.all([pictures(x,y,detail,{priority,signal:stop.signal}),groundUnder(x,y,priority),standsOf(x,y),
      Promise.race([Promise.all([roadsOf(x,y,metres),shoreOf(x,y)]),new Promise(late=>setTimeout(late,900,LATE))])]);
  }finally{clearTimeout(limit);under.delete(id);}
  // The first roads and shores take a while to load. Trees do not wait for them: the tile is planted once more later.
  const [seen,ground,stands,maps]=found,late=maps===LATE,[roads,shore]=late?[null,null]:maps;
  const cover=readShore(readRelief(readCover(seen.half,SIZE,SIZE,metres),ground),shore),fine=readFine(seen.fine,SIZE*seen.detail,SIZE*seen.detail);
  const beds=roads&&roadsideBeds(x,y);
  const {centre,plants,pieces,count,rows}=plantTile({x,y,cover,fine,detail:seen.detail,roads,ground,
    keepOut:keepOut(x,y),bedKeepOut:beds&&setup.bedRings?keepOut(x,y,setup.bedRings):undefined,
    kinds:setup.kinds,limit:setup.limit,stands,beds});
  const picture=coverPicture(cover,setup.coverCell);
  postMessage({id,late,detail:seen.detail,centre,plants,pieces,count,rows,picture},
    [centre.buffer,plants.buffer,pieces.buffer,picture.buffer]);
}
onmessage=({data})=>{
  if(data.readCells){
    const {ticket,kit,blob,limit}=data.readCells;
    // An unreadable margin costs only transparent fragments. Keep the
    // full original cell and let the worker continue planting.
    readPlantCells(kit,blob,limit).then(cells=>postMessage({cellTicket:ticket,cells})).catch(()=>{});
    return;
  }
  if(data.leave){under.get(data.leave)?.abort();return;}
  if(data.setup){
    const {setup:s}=data;
    const outlines=rings=>[...rings,rampClearance].map(ring=>{
      const points=new Float64Array(2*ring.length);let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
      ring.forEach((p,i)=>{
        const {x,y}=placePixel(p.longitude,p.latitude);points[2*i]=x;points[2*i+1]=y;
        x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      });
      return {points,x0,x1,y0,y1};
    });
    s.rings=outlines(s.rings??[]);
    if(s.bedRings)s.bedRings=outlines(s.bedRings);
    if(setup?.terrain.version!==s.terrain.version)grids.clear();
    setup=s;
    return;
  }
  plant(data).catch(error=>postMessage({id:data.id,error:String(error?.message??error)}));
};

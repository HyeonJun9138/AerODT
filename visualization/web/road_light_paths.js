// Road-aligned light streaks on the integrated map, never vehicle detections.
// RL01 stores WGS84 tangent-plane segments. The pavement worker reuses
// the same cell index to read a fuller set of streets.
// A 2x2 rolling field fits beside the street and river blocks without adding
// any GPU storage. Its nearest edge is always at least 1,524 metres away.
const TEXEL_M=6;
export const LIGHT_SPAN=508*TEXEL_M;
export function lightBlocks(east,north){
  const x=Math.round(east/LIGHT_SPAN),y=Math.round(north/LIGHT_SPAN),blocks=[];
  for(let j=y-1;j<=y;j++)for(let i=x-1;i<=x;i++){
    const slot=(i&1)+2*(j&1);
    blocks.push({id:'lights/'+i+'/'+j,level:'lights',slot,scale:TEXEL_M,
      sx:1536,sy:1536+slot*512,west:i*LIGHT_SPAN-2*TEXEL_M,south:j*LIGHT_SPAN-2*TEXEL_M});
  }
  return blocks;
}
export function readLightPaths(data,total=data.byteLength){
  const view=new DataView(data);
  if(data.byteLength<36||view.getUint32(0)!==0x524c3031)throw Error('Unknown road profile');
  const cols=view.getUint32(4,true),rows=view.getUint32(8,true),count=view.getUint32(12,true);
  const longitude=view.getFloat64(16,true),latitude=view.getFloat64(24,true);
  const start=32+4*(cols*rows+1);
  if(!(cols>0&&cols<=20&&rows>0&&rows<=10&&Math.abs(longitude)<=180&&Math.abs(latitude)<=90)
      ||start+count*12!==total||!(data.byteLength===total||data.byteLength===start))throw Error('Invalid road extent');
  const offsets=new Uint32Array(data,32,cols*rows+1);
  if(offsets[0]!==0||offsets[cols*rows]!==count||offsets.some((v,i)=>i&&v<offsets[i-1]))
    throw Error('Invalid road index');
  const index={cols,rows,count,longitude,latitude,offsets};
  return data.byteLength===total?{...index,segments:new Int16Array(data,start)}:{...index,start,cells:new Map()};
}

// RG holds the travel direction weighted by the lateral light footprint.
// BA holds distance along the road as a unit circle. Filtering across 256 m
// therefore advances through zero instead of jumping backwards by a block.
function draw(bytes,priority,x,y,ex,ey,distance,flags){
  const n=flags&15,one=(flags&32)!==0;
  const width=Math.min(4.6,2.9+.2*n);
  const offset=one?0:.81*n;
  const len=Math.hypot(ex-x,ey-y);
  if(len<.1||len>257||!n||n>10)return;
  const u=(ex-x)/len,v=(ey-y)/len;
  const radius=offset+width*2.9;
  const x0=Math.max(0,Math.floor((Math.min(x,ex)-radius)/TEXEL_M));
  const x1=Math.min(511,Math.floor((Math.max(x,ex)+radius)/TEXEL_M));
  const y0=Math.max(0,Math.floor((Math.min(y,ey)-radius)/TEXEL_M));
  const y1=Math.min(511,Math.floor((Math.max(y,ey)+radius)/TEXEL_M));
  for(let row=y0;row<=y1;row++){
    const dy=(row+.5)*TEXEL_M-y;
    for(let col=x0;col<=x1;col++){
      const dx=(col+.5)*TEXEL_M-x;
      const along=dx*u+dy*v,right=dx*v-dy*u;
      const end=Math.max(0,-along,along-len);
      const lateral=Math.abs(right)-offset;
      const q=(lateral*lateral+end*end)/(width*width);
      const i=row*512+col;
      if(q>8.)continue;
      const weight=Math.round(127*Math.exp(-.5*q));
      const score=weight+((flags&16)?110:0);
      if(score<=priority[i])continue;
      priority[i]=score;
      const sign=one||right>=0?1:-1;
      const angle=sign*(distance+along)*(Math.PI/128);
      bytes[4*i]=128+Math.round(weight*u*sign);
      bytes[4*i+1]=128+Math.round(weight*v*sign);
      bytes[4*i+2]=128+Math.round(weight*Math.cos(angle));
      bytes[4*i+3]=128+Math.round(weight*Math.sin(angle));
    }
  }
}

export function paintLightPaths(map,patch){
  const bytes=new Uint8Array(512*512*4).fill(128);
  if(!map)return bytes;
  const priority=new Uint8Array(512*512);
  eachRoad(map,patch,512*TEXEL_M,(x,y,ex,ey,distance,flags)=>draw(bytes,priority,x,y,ex,ey,distance,flags));
  return bytes;
}

export function eachRoadCell(map,patch,extent,visit){
  const {cols,rows}=map;
  const west=patch.west+cols*2048,south=patch.south+rows*2048;
  // Each segment's midpoint owns it; the longest half plus light spill
  // extends by less than 160 m. Read the gutter from both sides of a seam.
  for(let j=Math.max(0,Math.floor((south-160)/4096));j<rows&&j*4096<south+extent+160;j++){
    for(let i=Math.max(0,Math.floor((west-160)/4096));i<cols&&i*4096<west+extent+160;i++){
      visit(j*cols+i,i*4096-west,j*4096-south);
    }
  }
}

export function eachRoad(map,patch,extent,visit){
  const {segments,offsets}=map;
  eachRoadCell(map,patch,extent,(cell,dx,dy)=>{
    const s=segments??map.cells.get(cell);
    const end=segments?offsets[cell+1]*6:s.length;
    for(let k=segments?offsets[cell]*6:0;k<end;k+=6){
      const x=dx+s[k]*.25,y=dy+s[k+1]*.25;
      if(x< -284||x>extent+284||y< -284||y>extent+284)continue;
      visit(x,y,dx+s[k+2]*.25,dy+s[k+3]*.25,(s[k+4]&65535)/256,s[k+5]);
    }
  });
}

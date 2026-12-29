// A 2 m sample indexes two vectors, never the coverage of a 15 cm stripe.
// RG holds the nearest lane group, BA a crossing, a turn arrow or a pair. Each index
// addresses four texels below the index grid in the same GPU allocation.
// Coordinates stay local to a 1016 m patch, including its 4 m gutters.
import {eachRoad} from './road_light_paths.js';

export const INK_WIDTH=512, INK_HEIGHT=544;
const GRID_BYTES=INK_WIDTH*INK_WIDTH*4, MAX_RECORDS=4095;
const endpoint=(x,y)=>x*4+y*32768;
const ARROW=0x8000,PAIR=0x4000;
let score,runnerUp,second,overlaps;

function collect(source,patch,crossing){
  if(!source)return [];
  const rows=[];
  eachRoad(source,patch,1024,(x,y,ex,ey,distance,flags)=>{
    const length=Math.hypot(ex-x,ey-y);
    const width=(flags>>>8&255)*.25;
    const count=flags&15;
    if(!(length>.1&&length<=257&&width>=1.5&&width<=42))return;
    if(!crossing&&(!count||count>10||(flags>>4&15)>=count))return;
    const pad=width*.5+7;
    if(Math.max(x,ex)<-pad||Math.max(y,ey)<-pad||Math.min(x,ex)>1024+pad||Math.min(y,ey)>1024+pad)return;
    rows.push({x,y,ex,ey,length,width,flags:flags&65535,code:Math.round(distance*256),
      ux:(ex-x)/length,uy:(ey-y)/length,head:0,tail:0});
  });
  return rows;
}

function medianJoin(a,b,key){
  // A reversible centre lane can be an inbound turn pocket at opposite
  // ends of one block. Ease the double line over instead of jumping a lane.
  const count=a.flags&15;
  if(count!==(b.flags&15)||a.width!==b.width)return;
  const backA=(a.flags>>4)&15,backB=(b.flags>>4)&15;
  if(!backA||!backB)return;
  const startA=endpoint(a.x,a.y)===key,startB=endpoint(b.x,b.y)===key;
  const sign=startA===startB?-1:1;
  if(sign*(a.ux*b.ux+a.uy*b.uy)<.985)return;
  const difference=backA-(sign<0?count-backB:backB);
  if(Math.abs(difference)!==1)return;
  const outer=r=>r.width*.5-((r.code>>10&3)===3?.45:.29);
  const pos=(r,back)=>outer(r)*(1-2*back/count);
  const delta=16*(sign*pos(b,backB)-pos(a,backA));
  if(Math.abs(delta)>127)return;
  a[startA?'inset':'outset']=128+Math.round(delta);
  b[startB?'inset':'outset']=128-sign*Math.round(delta);
}

// A bend shared by two like profiles has one bisector. A third arm or
// a clipped junction is a real end. Neither side may extrapolate through it.
function joins(rows){
  const ends=new Map();
  for(const r of rows){
    for(const key of [endpoint(r.x,r.y),endpoint(r.ex,r.ey)]){
      if(!ends.has(key))ends.set(key,[]);
      ends.get(key).push(r);
    }
  }
  for(const [key,pair] of ends){
    if(pair.length!==2)continue;
    let [a,b]=pair;
    medianJoin(a,b,key);
    if(endpoint(a.x,a.y)===key)[a,b]=[b,a];
    if(endpoint(a.ex,a.ey)!==key||endpoint(b.x,b.y)!==key||a.flags!==b.flags)continue;
    const dot=a.ux*b.ux+a.uy*b.uy;
    if(dot<.4)continue;
    const slope=(a.ux*b.uy-a.uy*b.ux)/(1+dot);
    a.tail=b.head=128+Math.round(slope*127);
  }
}

function store(bytes,id,r){
  let i=GRID_BYTES+16*id;
  for(const n of [r.x,r.y,r.ex,r.ey]){
    const q=Math.round((n+512)*4);
    bytes[i++]=q;bytes[i++]=q>>8;
  }
  bytes[i++]=r.flags;bytes[i++]=r.flags>>>8;
  bytes[i++]=r.code;bytes[i++]=r.code>>>8;
  bytes[i++]=r.head;bytes[i++]=r.tail;
  bytes[i++]=r.inset??0;bytes[i]=r.outset??0;
}

function stamp(bytes,rows,start,crossing){
  score??=new Float32Array(INK_WIDTH*INK_WIDTH);
  score.fill(Infinity);
  let id=start,shared=0;
  if(crossing){
    runnerUp??=new Float32Array(score.length);
    second??=new Uint16Array(score.length);
    overlaps??=new Uint32Array(score.length);
    runnerUp.fill(Infinity);
  }
  for(const r of rows){
    if(id>=MAX_RECORDS)break;
    const {x,y,ex,ey,length,ux,uy,width,head,tail}=r;
    const half=width*.5, pad=half+(crossing&&!r.arrow?7:2);
    const left=Math.max(0,Math.floor((Math.min(x,ex)-pad)*.5));
    const bottom=Math.max(0,Math.floor((Math.min(y,ey)-pad)*.5));
    const right=Math.min(511,Math.floor((Math.max(x,ex)+pad)*.5));
    const top=Math.min(511,Math.floor((Math.max(y,ey)+pad)*.5));
    const a=head?(head-128)/127:0,b=tail?(tail-128)/127:0;
    let record=0;
    for(let j=bottom;j<=top;j++)for(let i=left;i<=right;i++){
      const dx=i*2+1-x,dy=j*2+1-y;
      const side=dy*ux-dx*uy,along=dx*ux+dy*uy;
      const outside=Math.max(side*a-along,along-length+side*b,0);
      if(outside>1.65||Math.abs(side)>pad)continue;
      const k=j*512+i;
      const cost=(Math.abs(side)+outside*3)/half;
      if(cost>=(crossing?runnerUp[k]:score[k]))continue;
      if(!record){
        store(bytes,++id,r);
        record=r.arrow?id|ARROW:id;
      }
      const offset=4*k+(crossing?2:0);
      if(crossing&&score[k]!==Infinity){
        // A diagonal pair shares the same cells at the intersection.
        // Adjacent turn arrows can also touch a common 2 m sample.
        if(runnerUp[k]===Infinity)overlaps[shared++]=k;
        if(cost>=score[k]){runnerUp[k]=cost;second[k]=record;continue;}
        runnerUp[k]=score[k];
        second[k]=bytes[offset]|bytes[offset+1]<<8;
      }
      score[k]=cost;
      bytes[offset]=record;bytes[offset+1]=record>>8;
    }
  }
  const pairs=new Map();
  for(let m=0;m<shared&&id<MAX_RECORDS;m++){
    const k=overlaps[m],i=4*k+2;
    const a=bytes[i]|bytes[i+1]<<8,b=second[k];
    const key=Math.min(a,b)*65536+Math.max(a,b);
    let pair=pairs.get(key);
    if(!pair){
      const at=GRID_BYTES+16*(++id);
      bytes[at]=a;bytes[at+1]=a>>8;
      bytes[at+2]=b;bytes[at+3]=b>>8;
      pair=id|PAIR;pairs.set(key,pair);
    }
    bytes[i]=pair;bytes[i+1]=pair>>8;
  }
  return id;
}

export function markingAtlas(lanes,crossings,patch,arrows){
  const bytes=new Uint8Array(INK_WIDTH*INK_HEIGHT*4);
  const walks=collect(crossings,patch,true),roads=collect(lanes,patch,false);
  for(const r of collect(arrows,patch,true)){
    if(r.length>=4&&r.length<7&&(r.flags&15))walks.push({...r,arrow:true});
  }
  joins(roads);
  // A pathological block cannot spill over into another block. Preserve
  // crossings and wide streets first if geometry exceeds the page.
  if(walks.length+roads.length>MAX_RECORDS)roads.sort((a,b)=>b.width-a.width);
  const first=stamp(bytes,walks,0,true);
  stamp(bytes,roads,first,false);
  return bytes;
}

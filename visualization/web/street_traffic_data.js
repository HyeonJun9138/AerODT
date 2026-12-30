// The ST01 header uses the pavement's 4096 m grid. A record is one
// carriageway, even on a two-way street with many lanes. Its endpoint IDs
// follow OSM connectivity, so collocated overpasses stay separate.
const URL='/visual-assets/environment/street_lights/capital_traffic.bin';
const COLS=20, ROWS=10, CELL=4096, STRIDE=24;
const TURNS=32+4*(COLS*ROWS+1), DECKS=TURNS+256*5, HEADER=DECKS+40;

function index(bytes,total=bytes.byteLength){
  const v=new DataView(bytes);
  if(bytes.byteLength<HEADER||v.getUint32(0)!==0x53543031||v.getUint32(4,true)!==COLS||
    v.getUint32(8,true)!==ROWS||v.getFloat64(16,true)!==126.85||v.getFloat64(24,true)!==37.55)
    throw Error('Unexpected traffic grid');
  const count=v.getUint32(12,true);
  if(total!==HEADER+count*STRIDE||!(bytes.byteLength===HEADER||bytes.byteLength===total))
    throw Error('Invalid traffic extent');
  const offsets=new Uint32Array(bytes,32,COLS*ROWS+1);
  if(offsets[0]||offsets.at(-1)!==count||offsets.some((n,i)=>i&&n<offsets[i-1]))
    throw Error('Invalid traffic cell offsets');
  const decks=[0,1].map(i=>{
    const o=DECKS+i*20;
    const joint=d=>({x:v.getFloat32(o+d,true),y:v.getFloat32(o+d+4,true)});
    return {before:joint(0),after:joint(8),height:v.getFloat32(o+16,true)};
  });
  return {offsets,decks,turns:new Uint8Array(bytes,TURNS,1280),codes:new Map(),total,
    full:bytes.byteLength===total?bytes:null,cells:new Map()};
}

function turnMasks(map,code,count){
  const key=code*16+count;
  if(!map.codes.has(key)){
    const values=Array.from({length:count},(_,i)=>(map.turns[5*code+(i>>1)]>>((i&1)*4))&15);
    map.codes.set(key,Object.freeze(values));
  }
  return map.codes.get(key);
}

function node(nodes,id,x,y,flags){
  let n=nodes.get(id);
  if(!n){
    n={id,x,y,signal:!!(flags&2),crossing:!!(flags&1),junction:!!(flags&4),stop:!!(flags&8),out:[]};
    nodes.set(id,n);
  }else if(n.x!==x||n.y!==y)throw Error('Inconsistent street node');
  return n;
}

function graph(map,cells,x,y,radius){
  const nodes=new Map(),edges=[];
  for(const cell of cells){
    const start=map.offsets[cell],end=map.offsets[cell+1];
    const v=map.full?new DataView(map.full,HEADER+start*STRIDE,(end-start)*STRIDE):new DataView(map.cells.get(cell));
    const west=(cell%COLS-COLS/2)*CELL,south=(Math.floor(cell/COLS)-ROWS/2)*CELL;
    for(let i=start,p=0;i<end;i++,p+=STRIDE){
      const ax=west+v.getInt16(p,true)*.25,ay=south+v.getInt16(p+2,true)*.25;
      const bx=west+v.getInt16(p+4,true)*.25,by=south+v.getInt16(p+6,true)*.25;
      if(Math.max(ax,bx)<x-radius||Math.min(ax,bx)>x+radius||
         Math.max(ay,by)<y-radius||Math.min(ay,by)>y+radius)continue;
      // Paint is indexed by the midpoint of the uncut road, while this
      // graph splits it at controls. Keep half a 256 m segment clear of
      // the exterior map boundary where the asphalt may be out of range.
      if(Math.max(Math.abs(ax),Math.abs(bx))>COLS*CELL/2-129||
         Math.max(Math.abs(ay),Math.abs(by))>ROWS*CELL/2-129)continue;
      const flags=v.getUint16(p+16,true),n=flags&15,back=(flags>>4)&15,width=(flags>>8)*.25;
      const tag=v.getUint8(p+18),rank=tag&3,speed=v.getUint8(p+19)/3.6;
      const fa=v.getUint8(p+20),fb=v.getUint8(p+21),structure=fa>>4;
      const length=Math.hypot(bx-ax,by-ay);
      if(!(n>back&&n<=10&&width>=2&&width<=42&&speed>0&&speed<=34&&
          length>=1&&length<257&&structure<=6))throw Error('Invalid street segment');
      const a=node(nodes,v.getUint32(p+8,true),ax,ay,fa);
      const b=node(nodes,v.getUint32(p+12,true),bx,by,fb);
      const bridge=structure===1||structure===2,ramp=structure>2;
      const deckInfo=map.decks[(structure-1)&1],deck=structure?deckInfo.height:0;
      const abutment=ramp?(structure<5?deckInfo.before:deckInfo.after):null;
      for(let side=0;side<=(back?1:0);side++){
        const from=side?b:a,to=side?a:b,lanes=side?back:n-back;
        const turns=turnMasks(map,v.getUint8(p+22+side),lanes);
        const edge={id:2*i+side+1,from,to,lanes,opposite:n-lanes,width,rank,speed,length,
          bus:(tag>>(2+2*side))&3,turns,bridge,ramp,deck,abutment};
        from.out.push(edge);
        edges.push(edge);
      }
    }
  }
  return {nodes,edges};
}

// Only the disposable neighbourhood in the display worker changes. Join
// exact, unique endpoints on the same 25 cm grid. Never move the parallel
// service roads, riverbank parking or expressways crossing underneath.
export function attachBridgeLanes(graph,bridges){
  const key=(x,y)=>x*4+y*4*524288;
  const byPoint=new Map();
  for(const node of graph.nodes.values()){
    const k=key(node.x,node.y);
    byPoint.set(k,byPoint.has(k)?null:node);
  }
  for(const {way,lanes,start,end,via,approach,deck} of bridges){
    const from=byPoint.get(key(...start)),to=byPoint.get(key(...end));
    if(!from||!to||from.out.some(e=>e.to===to))continue;
    const edge={id:-way,from,to,lanes,opposite:0,width:lanes===3?10.5:7.25,rank:2,
      speed:50/3.6,length:Math.hypot(to.x-from.x,to.y-from.y),bus:0,
      bridge:true,ramp:false,deck,via};
    // The south approaches of Seoul Bridge are present in the street
    // file. Match the surviving nodes after its short-segment clean-up.
    const continuation=approach.map(p=>byPoint.get(key(...p))).filter(Boolean);
    for(let i=1;i<continuation.length;i++){
      const road=continuation[i-1].out.find(e=>e.to===continuation[i]);
      if(road){road.deck=deck;road.bridge=true;}
    }
    from.out.push(edge);
    graph.edges.push(edge);
  }
}

// Height of the visible road surface at a point on a route. Ramps follow
// the smooth 105 m transitions in tools/ground_tiles/road_bridges.py.
export function trafficHeight(edge,x,y,ground){
  if(edge.deck?.heights){
    const {x:a,y:b,u,v,left,slope,heights}=edge.deck;
    const station=(x-a)*u+(y-b)*v;
    if(station<0||station>heights.length-1)return ground;
    const i=Math.min(heights.length-2,Math.floor(station));
    const offset=(x-a)*left[0]+(y-b)*left[1],t=station-i;
    return heights[i]+(heights[i+1]-heights[i])*t+offset*(slope[i]+(slope[i+1]-slope[i])*t);
  }
  if(edge.bridge)return edge.deck;
  if(!edge.ramp)return ground;
  const t=Math.max(0,1-Math.hypot(x-edge.abutment.x,y-edge.abutment.y)/105);
  return ground+.08+(edge.deck-ground-.08)*t*t*(3-2*t);
}

function localCells(x,y,radius){
  const cells=[];
  // The cell owns a segment by midpoint. Retain the nearest half segment
  // beyond the requested square, including the final rounding to 25 cm.
  const reach=radius+129;
  const j0=Math.max(0,Math.floor((y-reach)/CELL)+ROWS/2);
  const i0=Math.max(0,Math.floor((x-reach)/CELL)+COLS/2);
  for(let j=j0;j<ROWS&&j<=Math.floor((y+reach)/CELL)+ROWS/2;j++){
    for(let i=i0;i<COLS&&i<=Math.floor((x+reach)/CELL)+COLS/2;i++)cells.push(j*COLS+i);
  }
  return cells;
}

export class TrafficSource{
  constructor(request=globalThis.fetch.bind(globalThis),url=URL){
    this.request=request;
    this.url=url;
    this.queue=Promise.resolve();
  }
  around(east,north,radius=1400){
    if(![east,north,radius].every(Number.isFinite)||radius<=0||radius>4096)
      return Promise.reject(Error('Invalid traffic request'));
    const job=this.queue.then(()=>this.load(east,north,radius));
    this.queue=job.catch(()=>{});
    return job;
  }
  async range(first,end,map){
    if(first===end)return {bytes:new ArrayBuffer(0)};
    const headers={Range:'bytes='+first+'-'+(end-1)};
    if(map)headers['If-Range']=map.tag;
    const response=await this.request(this.url,{headers});
    if(response.status===200){
      const whole=index(await response.arrayBuffer());
      if(!whole.full)throw Error('Short traffic response');
      return {whole};
    }
    const match=response.headers?.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    const tag=response.headers?.get('etag');
    if(response.status!==206||!match||+match[1]!==first||+match[2]!==end-1||
       !tag||tag.startsWith('W/')||(map&&(tag!==map.tag||+match[3]!==map.total))){
      await response.body?.cancel();
      throw Error('Unversioned or mismatched traffic range');
    }
    const bytes=await response.arrayBuffer();
    if(bytes.byteLength!==end-first)throw Error('Short traffic range');
    return {bytes,total:+match[3],tag};
  }
  async load(x,y,radius){
    const cells=localCells(x,y,radius);
    if(!cells.length)return {nodes:new Map(),edges:[]};
    try{
      if(!this.map){
        const head=await this.range(0,HEADER);
        this.map=head.whole??{...index(head.bytes,head.total),tag:head.tag};
      }
      const map=this.map;
      if(!map.full){
        const missing=cells.filter(cell=>!map.cells.has(cell));
        const reads=await Promise.all(missing.map(cell=>this.range(
          HEADER+STRIDE*map.offsets[cell],HEADER+STRIDE*map.offsets[cell+1],map)));
        // Commit a complete set only. A changed If-Range validator may have
        // returned the new whole file while the other reads were in flight.
        const whole=reads.find(r=>r.whole)?.whole;
        if(whole)this.map=whole;
        else{
          missing.forEach((cell,i)=>map.cells.set(cell,reads[i].bytes));
          for(const cell of cells){
            const bytes=map.cells.get(cell);
            map.cells.delete(cell);map.cells.set(cell,bytes);
          }
          while(map.cells.size>Math.max(12,cells.length))map.cells.delete(map.cells.keys().next().value);
        }
      }
    }catch{
      // Servers without validated range support can still serve one snapshot.
      const response=await this.request(this.url);
      if(!response.ok)throw Error('Traffic map unavailable');
      const whole=index(await response.arrayBuffer());
      if(!whole.full)throw Error('Short traffic map');
      this.map=whole;
    }
    return graph(this.map,cells,x,y,radius);
  }
}

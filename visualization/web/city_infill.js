// Houses, blocks and halls where the photo city has none.
//
// The provider models Seoul and the middle of Ulsan. Round most Ulsan vertiports, and in many other towns, the map
// showed roofs and yards as a picture lying on the ground. The national building register knows every one of those
// buildings by outline, height and floors, and the relay hands it out by cells of a hundredth of a degree (the plain
// building layer and the outlines under a deck use the same). Cells round the camera are raised from it in a worker
// (city_infill_worker.js), with the roof colours of the aerial photograph, stood on the ground the map draws and
// painted by the same shader as the far city. One draw a cell.
//
// Where a quarter was rebuilt after the photo city's pictures were taken, or lies just beyond its edge, its tiles leave a
// hole in which the houses lay as a picture on the ground, some right under a way. Such holes are filled near the camera.
//
// Never where the photo city stands: a building inside a tile of it is left out, and so is one inside a part of its
// catalogue that has not arrived, and one under a deck. A cell comes in by dissolving, and when the ground under it gets
// finer or a deck is placed, the new one dissolves in over the old. Without an answer from the relay the place stays as
// it was. Presentation only: the conflict checks and the simulation never see these buildings.
import {residentHeight} from './resident_terrain.js';
import {DETAIL,HAND_DETAIL} from './detail_grades.js';
import {VERTEX_BYTES,STEP_M} from './city_infill_mesh.js';
import {DEPTH_PROMISE,PIXEL_DEPTH,canPromiseDepth,cornerDepth} from './depth_ahead.js';

export const CELL_DEGREES=.01,GROUND_SIDE=33;
// A building is assigned by its centre and may cross the cell edge. Include neighbouring photo bounds
// for the footprint test only. The 10 by 10 occupancy samples remain inside the original cell.
const FOOTPRINT_MARGIN=CELL_DEGREES*.1;
// How far cells are raised, how many are kept, how many are asked for at once (detail_grades.js).
export const INFILL={wide:DETAIL.auto.city.infill,plain:DETAIL.slow.city.infill,hand:HAND_DETAIL.auto.city.infill};
// Towns for which there is a file of buildings the register lacks (tools/visual_assets/build_city_outlines.py).
export const OUTLINES=[{box:[129.05,35.36,129.48,35.68],file:'/visual-assets/environment/city_outlines/ulsan.bin'}];
export const outlinesFor=([w,s,e,n])=>OUTLINES.find(({box})=>w<box[2]&&e>box[0]&&s<box[3]&&n>box[1])?.file;
// Landmarks the program models itself where the photo city has none or an old one (models/visual_assets/environment/
// ground_structures): longitude, latitude. The register knows the houses on the same ground, and a block of flats stood
// inside the gate of the palace.
export const OWN_LANDMARKS=[[126.976936,37.576036],[127.11552,37.518902],[127.116584,37.518102],[127.115991,37.517937],[126.980558,37.553876],
  [126.994921,37.511702],[126.995964,37.512428],[126.994851,37.512517],[126.933698,37.529579],[127.091402,37.517517],[127.091955,37.517677],[127.092375,37.517815]];
const ownGround=OWN_LANDMARKS.map(([lon,lat])=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>({longitude:lon+x*8e-5,latitude:lat+y*6e-5})));
const RAD=Math.PI/180,ARRIVAL_MS=900,LEAVE_MS=500,GROUND_SLICE=180,AGAIN_MS=60000,LOOK_MS=250,CATALOGUE_MS=900;
const SLICE_MS=2.5;           // of one picture, for looking through the photo city's catalogue and for laying it on the cells
// Up to where a cell mostly taken by the photo city is asked for the houses in its holes: farther off its catalogue is too coarse to tell.
export const HOLE_M=1600;
const MOSTLY=.55;
const smooth=t=>{t=Math.max(0,Math.min(1,t));return t*t*(3-2*t);};

const VERTEX=`
in vec4 place;   // metres east, north and up of the cell's middle, in fiftieths; how much building it is, in tenths (shares of 32767)
in vec2 along;
in vec2 extent;
in vec4 paint;
uniform vec4 u_infill;   // share of the cell, its reach in metres, focal length in pixels
out vec3 v_positionEC;
out vec2 v_along;
out vec2 v_extent;
out vec4 v_paint;
out float v_show;
// Within a band where a city thins out every building goes at a place of its own. All of them dissolving at once would
// stand there as a sieve for as long as the camera stays.
float inTurn(float share,float turn){return clamp((share-turn*.88)/.12,0.,1.);}
void main(){
  // Handed over as shares: Direct3D has no whole numbers for a shader that reads floats, and ANGLE would translate the
  // program again in its first draw, with the picture standing (2027-01-03).
  vec4 at=floor(place*32767.+.5);
  // From the cell's own frame straight to the camera's: the engine multiplies the two in doubles, so nothing trembles.
  v_positionEC=(czm_modelView*vec4(at.xyz*${STEP_M.toFixed(4)},1.)).xyz;
  float away=length(v_positionEC);
  // A shed of a pixel or two goes before it can sparkle, the whole city at its rim.
  float turn=fract(at.w*.618034);
  v_show=u_infill.x*inTurn(smoothstep(.95,1.7,at.w*.1*u_infill.z/max(1.,away)),turn)*inTurn(1.-smoothstep(.84*u_infill.y,.97*u_infill.y,away),turn);
  // Adjacent corners have different distances. Moving just one to a clip corner stretches a triangle over the
  // skyline. Cull complete groups with the index count, and finish the distance fade per fragment.
  v_along=along;v_extent=extent;v_paint=paint;
  gl_Position=czm_projection*vec4(v_positionEC,1.);
#if defined(DEPTH_AHEAD) && defined(LOG_DEPTH)
  // Hidden houses are left out before they are painted (depth_ahead.js).
${cornerDepth(`length(extent)*${(65535/160).toFixed(3)}`)}
#else
  czm_vertexLogDepth();
#endif
}`;
const FRAGMENT=`
in vec3 v_positionEC;
in vec2 v_along;
in vec2 v_extent;
in vec4 v_paint;
in float v_show;
void main(){
  if(v_show<buildingThreshold())discard;
  vec3 colour=toldSurface(v_paint,v_along,v_extent,v_positionEC,czm_viewerPositionWC+czm_inverseViewRotation*v_positionEC);
  out_FragColor=vec4(czm_linearToSrgb(colour),1.);
#ifndef DEPTH_AHEAD
  czm_writeLogDepth();
#else
${PIXEL_DEPTH}
#endif
}`;

export const cellOf=(longitude,latitude)=>[Math.floor(longitude/CELL_DEGREES+1e-9),Math.floor(latitude/CELL_DEGREES+1e-9)];
export const boundsOfCell=(column,row)=>[column*CELL_DEGREES,row*CELL_DEGREES,(column+1)*CELL_DEGREES,(row+1)*CELL_DEGREES];

// The cells round a place, nearest first, those ahead of the camera before those behind it.
export function cellsRound(longitude,latitude,reach,limit,heading=null){
  const east=111320*Math.cos(latitude*RAD),north=110950,[column,row]=cellOf(longitude,latitude),list=[];
  const x=Math.ceil(reach/(CELL_DEGREES*east)),y=Math.ceil(reach/(CELL_DEGREES*north));
  for(let r=row-y;r<=row+y;r++)for(let c=column-x;c<=column+x;c++){
    const [w,s,e,n]=boundsOfCell(c,r),dx=Math.max(w-longitude,0,longitude-e)*east,dy=Math.max(s-latitude,0,latitude-n)*north,near=Math.hypot(dx,dy);
    if(near>reach*.97)continue;
    let order=near;
    if(heading!==null&&near>0){
      const mx=((w+e)/2-longitude)*east,my=((s+n)/2-latitude)*north;
      order+=(1-(mx*Math.sin(heading)+my*Math.cos(heading))/Math.hypot(mx,my))*.35*near;
    }
    list.push({column:c,row:r,key:c+','+r,near,order});
  }
  return list.sort((a,b)=>a.order-b.order).slice(0,limit);
}

// Where the photo city has buildings, or may have some, inside a box in degrees: its finest tiles, which lie close round
// their buildings, and the parts of its catalogue that have not arrived. Those come when the camera gets near enough to
// look at them, and the cells are looked over again.
export function photoCityIn(tileset,box){
  const walk={open:[tileset?.root].filter(Boolean),out:[],box};
  walkCity(walk);
  return walk.out;
}
// Some of the way through the catalogue, tens of thousands of tiles over a city; true at its end.
function walkCity({open,out,box:[west,south,east,north]},until=Infinity){
  for(let n=1;open.length;n++){
    if(!(n&63)&&performance.now()>=until)return false;
    const tile=open.pop(),region=tile._header?.boundingVolume?.region;
    if(region&&(region[0]/RAD>=east||region[2]/RAD<=west||region[1]/RAD>=north||region[3]/RAD<=south))continue;
    if(tile.children?.length)open.push(...tile.children);
    else if(region&&!tile.hasEmptyContent&&!(tile.hasTilesetContent&&tile.contentFailed))out.push([region[0]/RAD,region[1]/RAD,region[2]/RAD,region[3]/RAD]);
  }
  return true;
}
// The boxes that reach into a cell, a number that changes when they do, the share of the cell they take, and the holes they
// leave in it: of its hundred squares those where four bare ones lie together (some four hectares), and the bare ones beside them.
function sumOf(boxes){
  let sum=boxes.length;
  for(let i=0;i<boxes.length;i++){
    const b=boxes[i];
    sum=(sum*31+Math.round((b[0]+2*b[1]+4*b[2]+8*b[3])*1e5))%2147483647;
  }
  return sum;
}
export function coverOf(boxes,[west,south,east,north]){
  const inside=[];
  for(let i=0;i<boxes.length;i++){
    const b=boxes[i];
    if(b[0]<east+FOOTPRINT_MARGIN&&b[2]>west-FOOTPRINT_MARGIN&&
      b[1]<north+FOOTPRINT_MARGIN&&b[3]>south-FOOTPRINT_MARGIN)inside.push(b);
  }
  const sum=sumOf(inside),bare=new Uint8Array(100);let taken=0,holes=null;
  for(let k=0;k<100;k++){
    const x=west+(east-west)*(k%10+.5)/10,y=south+(north-south)*(Math.floor(k/10)+.5)/10;
    // Avoid a capturing callback and a rectangle iterator at every sample.
    let hit=false;
    for(let j=0;j<inside.length;j++){
      const b=inside[j];
      if(x>=b[0]&&x<=b[2]&&y>=b[1]&&y<=b[3]){hit=true;break;}
    }
    if(hit)taken++;else bare[k]=1;
  }
  for(let r=0;r<9;r++)for(let q=0;q<9;q++){
    const k=r*10+q;
    if(!(bare[k]&&bare[k+1]&&bare[k+10]&&bare[k+11]))continue;
    holes??=new Uint8Array(100);
    for(let y=Math.max(0,r-1);y<Math.min(10,r+3);y++)for(let x=Math.max(0,q-1);x<Math.min(10,q+3);x++)if(bare[y*10+x])holes[y*10+x]=1;
  }
  return {inside,sum,share:taken/100,holes};
}

export class CityInfill{
  constructor(C,viewer,{shader,createWorker=()=>new Worker(new URL('./city_infill_worker.js',import.meta.url),{type:'module'}),
    size=INFILL.plain,address=(column,row)=>`/api/visualization/vworld/buildings/${column}/${row}`}={}){
    Object.assign(this,{C,viewer,scene:viewer.scene,shader,createWorker,size,address});
    this.cells=new Map();this.waiting=new Map();this.serial=0;this.show=false;this.sample=new C.Cartographic();this.lookAt=-Infinity;
    this.focal=800;this.boxes=null;this.version=0;
  }
  // Which decks stand where, from the map (globe.clippedGround). A cell a deck came to or left is raised again.
  setCleared(rings){
    const next=(rings??[]).map(ring=>ring.map(p=>({longitude:p.longitude,latitude:p.latitude})));
    const said=ring=>ring.map(p=>p.longitude.toFixed(6)+p.latitude.toFixed(6)).join();
    const before=new Map((this.cleared??[]).map(r=>[said(r),r])),after=new Map(next.map(r=>[said(r),r]));
    const changed=[...[...before].filter(([k])=>!after.has(k)),...[...after].filter(([k])=>!before.has(k))].map(([,r])=>r);
    this.cleared=next;
    if(changed.length)for(const cell of this.cells.values())if(changed.some(ring=>this.ringIn(ring,cell)))cell.stale=true;
  }
  ringIn(ring,cell){
    const [w,s,e,n]=cell.bounds,x=ring.map(p=>p.longitude),y=ring.map(p=>p.latitude);
    return Math.max(...x)>=w&&Math.min(...x)<=e&&Math.max(...y)>=s&&Math.min(...y)<=n;
  }
  sync(now,enabled,{focus,cleared,districts,size=this.size}={}){
    if(this.closed)return;
    const camera=this.viewer.camera,p=camera?.positionCartographic,high=p?.height;
    const on=Boolean(enabled&&this.shader?.()&&Number.isFinite(high)&&high<9000);
    this.now=now;this.show=on;
    if(!on)return;
    this.size=size;
    if(cleared!==this.clearedFrom){this.clearedFrom=cleared;this.setCleared([...cleared??[],...ownGround]);}
    this.gather(now);
    if(this.walk)this.read();
    if(now-this.lookAt>=LOOK_MS){this.lookAt=now;this.look(now,camera,p,high,focus);}
    if(this.age(now)||this.gathering)this.scene.requestRender();
    // The plain prisms of the districts give way to these cells as they do to the photo city.
    const mask=districts?.mask;
    if(mask?.region&&mask.stamp)for(const cell of this.cells.values())if(cell.sheets.some(sheet=>sheet.share>0)){
      if(cell.maskOf!==mask){cell.maskOf=mask;cell.region=mask.region(...cell.bounds);}
      if(now-cell.region.last>=110)mask.stamp(cell.region,now);
    }
  }
  // The newest sheet of a cell comes in, then those it replaces go.
  age(now){
    let moving=false;
    for(const cell of this.cells.values()){
      const newest=cell.sheets.at(-1);
      if(!newest)continue;
      if(newest.share<1&&newest.leaving===undefined){
        // Not before the picture really has it: its program may still be on its way (parallel_shader_compile.js).
        if(newest.drawn){newest.since??=now;newest.share=smooth((now-newest.since)/ARRIVAL_MS);}
        moving=true;
      }
      if(newest.share<1&&newest.leaving===undefined)continue;
      for(const sheet of [...cell.sheets])if(sheet!==newest||sheet.leaving!==undefined){
        // An updated photo catalogue can retire a block halfway through
        // arrival, or before it has drawn at all. Never flash it at 100%.
        sheet.leaving??=now;sheet.exitShare??=sheet.share;
        sheet.share=sheet.exitShare*(1-smooth((now-sheet.leaving)/LEAVE_MS));
        if(sheet.share<=0)this.drop(cell,sheet);
        moving=true;
      }
    }
    return moving;
  }
  look(now,camera,p,high,focus){
    const {reach,cells:limit,busy}=this.size,lon=p.longitude/RAD,lat=p.latitude/RAD;
    const wanted=cellsRound(lon,lat,reach,limit,camera.pitch>-1.2?camera.heading:null);
    this.reach=reach*(1-smooth((high-5000)/4000));
    this.catalogue(now,focus?.tileset,wanted);
    if(!this.boxes)return;
    // The photo city's own tiles go first: the browser has six lines to the server for everything.
    const allowed=focus?.tileset?.tilesLoaded===false?1:busy,until=performance.now()+SLICE_MS;
    for(const want of wanted){
      const cell=this.cells.get(want.key)??this.open(want);
      cell.near=want.near;cell.seen=now;
      if(cell.boxes!==this.boxes){
        // A new catalogue is laid on all cells over some pictures, the nearest first; the others wait with what they have.
        if(performance.now()>=until){this.lookAt=-Infinity;continue;}
        cell.boxes=this.boxes;cell.cover=coverOf(this.boxes,cell.bounds);
      }
      // Tiles of the photo city over most of a cell: what is left between them is its streets and gardens.
      if(this.taken(cell)){if(cell.sheets.length)this.leave(cell,now);cell.from=undefined;continue;}
      if(this.gathering||this.waiting.size>=allowed||cell.asked)continue;
      if(cell.failedAt!==undefined&&now-cell.failedAt<Math.min(AGAIN_MS,AGAIN_MS/8*2**(cell.failures??0)))continue;
      if(cell.from===cell.cover.sum&&!cell.stale&&!this.sunk(cell,now))continue;
      this.gathering={cell,cover:cell.cover,heights:new Float32Array(GROUND_SIDE**2),next:0};
    }
    if(this.cells.size>limit){
      const keep=new Set(wanted.map(c=>c.key));
      for(const [key,cell] of this.cells)if(!keep.has(key)&&now-cell.seen>4000){
        this.release(cell);
        if(cell.asked){this.worker?.postMessage({id:cell.asked,abort:true});this.waiting.delete(cell.asked);}
        if(this.gathering?.cell===cell)this.gathering=null;
        this.cells.delete(key);
        if(this.cells.size<=limit)break;
      }
    }
  }
  taken({cover,near,sheets}){return cover?.share>MOSTLY&&!(cover.holes&&(near<HOLE_M||sheets.length));}
  // The photo city's boxes round the wanted cells, read again when its catalogue has grown or the camera has moved on.
  catalogue(now,tileset,wanted){
    if(!tileset?.root){this.boxes??=null;this.walk=null;return;}
    if(this.walk||!wanted.length||now-(this.readAt??-Infinity)<CATALOGUE_MS)return;
    const box=[Math.min(...wanted.map(c=>c.column)),Math.min(...wanted.map(c=>c.row)),Math.max(...wanted.map(c=>c.column))+1,
      Math.max(...wanted.map(c=>c.row))+1].map((v,i)=>v*CELL_DEGREES+(i<2?-FOOTPRINT_MARGIN:FOOTPRINT_MARGIN));
    const grown=tileset._statistics?.numberOfTilesTotal,said=box.join()+'/'+grown;
    this.readAt=now;
    if(said===this.boxesOf&&this.boxesTileset===tileset)return;
    this.walk={open:[tileset.root],out:[],box,said,tileset};
    this.read();
  }
  read(){
    const {walk}=this;
    if(!walkCity(walk,performance.now()+SLICE_MS)){this.scene.requestRender();return;}
    this.walk=null;this.boxesOf=walk.said;this.boxesTileset=walk.tileset;
    const sum=sumOf(walk.out);
    if(sum!==this.boxesSum||!this.boxes){this.boxes=walk.out;this.boxesSum=sum;}
  }
  open({column,row,key}){
    const cell={column,row,key,bounds:boundsOfCell(column,row),sheets:[]};
    this.cells.set(key,cell);
    return cell;
  }
  height(lon,lat){
    this.C.Cartographic.fromDegrees(lon,lat,0,this.sample);
    return residentHeight(this.C,this.scene.globe,this.sample);
  }
  // The ground under a cell got finer or moved since its buildings were stood on it.
  sunk(cell,now){
    if(!cell.stood||cell.near>2600||now-(cell.checked??-Infinity)<2500)return false;
    cell.checked=now;
    let off=0;
    for(const [lon,lat,h] of cell.stood){const at=this.height(lon,lat);if(Number.isFinite(at))off=Math.max(off,Math.abs(at-h));}
    return off>1.4;
  }
  // A few ground heights a picture, read from the terrain on the screen.
  gather(){
    const job=this.gathering;
    if(!job)return;
    const {cell,heights}=job,[w,s,e,n]=cell.bounds,last=GROUND_SIDE-1,until=performance.now()+SLICE_MS;
    for(let k=0;k<GROUND_SLICE&&job.next<heights.length;k++,job.next++){
      // The makeshift ground under tiles still loading is asked triangle by triangle: a height there takes ten times as long.
      if(!(k&15)&&k&&performance.now()>=until)return;
      const h=this.height(w+(e-w)*(job.next%GROUND_SIDE)/last,s+(n-s)*Math.floor(job.next/GROUND_SIDE)/last);
      if(!Number.isFinite(h)){this.gathering=null;return;}
      heights[job.next]=h;
    }
    if(job.next<heights.length)return;
    this.gathering=null;
    this.ask(job);
  }
  ask({cell,cover,heights}){
    if(cover.sum!==cell.cover.sum||this.taken(cell))return;
    try{this.worker??=this.start();}catch{this.failed=true;}
    if(this.failed)return;
    const middle=(GROUND_SIDE**2-1)/2,ground0=heights[middle],id=++this.serial,side=GROUND_SIDE;
    const [w,s,e,n]=cell.bounds,spots=[[4,4],[28,4],[16,16],[4,28],[28,28]].map(([i,j])=>[w+(e-w)*i/(side-1),s+(n-s)*j/(side-1),heights[j*side+i]]);
    cell.asked=id;cell.from=cover.sum;cell.stale=false;this.waiting.set(id,{cell,ground0,spots,coverage:cover.sum});
    const here=globalThis.location?.href??'http://localhost/',town=outlinesFor(cell.bounds);
    this.worker.postMessage({id,url:new URL(this.address(cell.column,cell.row),here).href,column:cell.column,row:cell.row,outlines:town&&new URL(town,here).href,
      bounds:cell.bounds,heights,side,ground0,covered:cover.inside,holes:cover.share>MOSTLY?cover.holes:null,cleared:(this.cleared??[]).filter(ring=>this.ringIn(ring,cell)),photo:true},[heights.buffer]);
  }
  start(){
    const worker=this.createWorker();
    worker.onmessage=({data})=>{
      const job=this.waiting.get(data?.id);
      this.waiting.delete(data?.id);
      if(!job||this.closed||this.cells.get(job.cell.key)!==job.cell)return;
      const {cell}=job;cell.asked=null;
      // A partly updated catalogue can still have holes, just not the ones the worker filled. Keep the last
      // accepted sheet until the new one is ready. A deck edited during this request also changes the mask.
      if(this.taken(cell)||cell.cover.sum!==job.coverage||cell.stale){cell.from=undefined;return;}
      // Asked again soon after a first failure, ever more seldom after more.
      if(data.failed){cell.failures=cell.failedAt===undefined?0:(cell.failures??0)+1;cell.failedAt=this.now;cell.from=undefined;return;}
      cell.failedAt=undefined;cell.stood=job.spots;
      try{this.raise(cell,data,job.ground0);}catch(error){this.release(cell);cell.failedAt=this.now;console.warn('City fill-in unavailable',error);}
      this.scene.requestRender();
    };
    worker.onerror=()=>{this.failed=true;for(const {cell} of this.waiting.values())cell.asked=null;this.waiting.clear();};
    return worker;
  }
  program(){
    if(this.drawing)return this.drawing;
    const {C}=this,{context}=this.scene;
    // The second define tells the engine that the program sees to its depth itself.
    const ahead=canPromiseDepth(context),defines=ahead?['DEPTH_AHEAD','LOG_DEPTH_WRITE']:[];
    const program=C.ShaderProgram.fromCache({context,attributeLocations:{place:0,along:1,extent:2,paint:3},
      vertexShaderSource:new C.ShaderSource({defines,sources:[VERTEX]}),
      fragmentShaderSource:new C.ShaderSource({defines,sources:[(ahead?DEPTH_PROMISE:'')+this.shader().glsl+FRAGMENT]})});
    // Closed bodies seen from outside: the backs of the walls never reach the picture.
    const renderState=C.RenderState.fromCache({cull:{enabled:true,face:C.CullFace.BACK},depthTest:{enabled:true},depthMask:true});
    return this.drawing={program,renderState};
  }
  raise(cell,{vertices,indices,steps,blocks},ground0){
    const {C}=this,{context}=this.scene;
    if(!blocks||!indices.length){this.leave(cell,this.now);return;}
    const {program,renderState}=this.program(),buffer=C.Buffer.createVertexBuffer({context,typedArray:vertices,usage:C.BufferUsage.STATIC_DRAW});
    const wide=indices.BYTES_PER_ELEMENT===4;
    const index=C.Buffer.createIndexBuffer({context,typedArray:indices,usage:C.BufferUsage.STATIC_DRAW,
      indexDatatype:wide?C.IndexDatatype.UNSIGNED_INT:C.IndexDatatype.UNSIGNED_SHORT});
    const short=C.ComponentDatatype.UNSIGNED_SHORT,part=(at,count,type,offset,normalize)=>({index:at,vertexBuffer:buffer,componentsPerAttribute:count,
      componentDatatype:type,offsetInBytes:offset,strideInBytes:VERTEX_BYTES,normalize});
    const array=new C.VertexArray({context,indexBuffer:index,attributes:[part(0,4,C.ComponentDatatype.SHORT,0,true),
      part(1,2,short,8,true),part(2,2,short,12,true),part(3,4,C.ComponentDatatype.UNSIGNED_BYTE,16,true)]});
    const [w,s,e,n]=cell.bounds,origin=C.Cartesian3.fromDegrees((w+e)/2,(s+n)/2,ground0),frame=C.Transforms.eastNorthUpToFixedFrame(origin);
    const look=new C.Cartesian4();
    const sheet={array,steps,origin,blocks,share:0,drawn:false,
      aerodtPatient:true};   // its program is left to the driver for a while before the first draw (parallel_shader_compile.js)
    const own={u_infill:()=>{look.x=sheet.share;look.y=this.reach;look.z=this.focal;look.w=0;return look;}};
    // Drawn with the photo city: whatever tells buildings from aircraft by their place in the picture takes these for buildings.
    sheet.command=new C.DrawCommand({owner:sheet,vertexArray:array,shaderProgram:program,renderState,primitiveType:C.PrimitiveType.TRIANGLES,
      count:indices.length,pass:C.Pass.CESIUM_3D_TILE,modelMatrix:frame,boundingVolume:new C.BoundingSphere(origin,900),
      uniformMap:{...this.shader().uniforms,...own}});
    cell.sheets.push(sheet);this.version++;
  }
  // The engine asks every primitive of the scene for its draws, for each camera that looks. The order of the indices is by
  // size of the building, so a cell far away is drawn up to the smallest that still shows.
  update(frame){
    if(!this.show||!this.reach||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    const {camera}=frame,fov=camera.frustum.fovy??camera.frustum.fov??1;
    this.focal=.5*this.scene.drawingBufferHeight/Math.tan(.5*fov);
    const seen=[];
    for(const cell of this.cells.values())for(const sheet of cell.sheets){
      sheet.away=this.C.Cartesian3.distance(camera.positionWC,sheet.origin)-720;
      if(sheet.away<=this.reach)seen.push(sheet);
    }
    // The nearest first: what they hide need not be painted.
    for(const sheet of seen.sort((a,b)=>a.away-b.away)){
      const {command,steps,away}=sheet,least=.95*Math.max(1,away)/this.focal,last=steps.findIndex(([tall])=>tall<least),count=steps[last<0?steps.length-1:last][1];
      if(!count)continue;
      if(command.count!==count)command.count=count;
      frame.commandList.push(command);
      sheet.drawn=!this.held(sheet,frame);
    }
  }
  held(sheet,frame){
    if(!sheet.offered){sheet.offered=true;return true;}
    const compiler=this.C.DrawCommand?.prototype?.aerodtParallelCompile;
    return Boolean(compiler?.heldBack?.(sheet,frame.frameNumber));
  }
  // For a view from above (the light part's picture of heights): what stands here, as draws whose first attribute is the
  // place in steps of `step` metres in the command's own frame.
  standing(near=()=>true){
    const out=[],step=new this.C.Cartesian3(STEP_M,STEP_M,STEP_M);
    if(this.show)for(const {sheets} of this.cells.values()){
      const sheet=sheets.at(-1);
      if(sheet&&near(sheet.origin,900))out.push({command:sheet.command,from:null,step});
    }
    return out;
  }
  leave(cell,now){for(const sheet of cell.sheets)sheet.leaving??=now;}
  drop(cell,sheet){
    sheet.array.destroy();this.version++;
    cell.sheets.splice(cell.sheets.indexOf(sheet),1);
  }
  release(cell){while(cell.sheets.length)this.drop(cell,cell.sheets[0]);}
  stats(){
    let raised=0,triangles=0,blocks=0;
    for(const {sheets} of this.cells.values())for(const {command,blocks:n} of sheets){raised++;triangles+=command.count/3;blocks+=n;}
    return {cells:this.cells.size,raised,triangles,blocks,boxes:this.boxes?.length??null,waiting:this.waiting.size,failed:Boolean(this.failed),reach:this.reach??0};
  }
  isDestroyed(){return Boolean(this.closed);}
  destroy(){
    if(this.closed)return;
    this.closed=true;this.worker?.terminate();
    for(const cell of this.cells.values())this.release(cell);
    this.cells.clear();this.waiting.clear();this.drawing?.program.destroy();this.drawing=null;
  }
}

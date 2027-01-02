// Trees and shrubs over the whole map: every wood, street row, park and river bank that the aerial photograph
// shows stands on the ground as single plants, from the eye out to about three kilometres. A worker reads the
// photograph tile by tile (groves_worker.js); all plants of all tiles lie in one picture on the graphics card
// and are drawn with a handful of commands, pieces of 64, nearest first. Presentation only.
//
// Seasons come from season_palette.js, the same colours the ground uses for the woods behind the last tree.
import {CHUNKS,PIECE,ROW,pixelMetres,placePixel} from './grove_planting.js';
import {cellBounds as atlasBounds,readPlantCells} from './grove_atlas.js';
import {KINDS,plantReach,PICTURE_VERTEX,PICTURE_FRAGMENT,MESH_VERTEX,MESH_FRAGMENT,PATCH_VERTEX,PATCH_FRAGMENT,CAP_VERTEX,CAP_FRAGMENT} from './groves_shader.js';
import {LEAF_SHARE,SEASON_PALETTE} from './season_palette.js';
import {preparePacking,squeeze} from './texture_squeeze.js';
import {vegetationSeason} from './ground_trees.js';

const KIT='/visual-assets/environment/tree_kit/';
const TILE=256,WORLD=65536,PARTS=CHUNKS*CHUNKS;
const DISSOLVE_MS=750,SEASON_MS=1600,NEARBY=2048,NONE=Object.freeze([]);
// What each grade may draw and keep. `far`: the last tree, `thin`: where woods begin to thin out, `fine`: how far
// the photograph is read at its finer level, `rows`: lines of 1,024 plants held on the card (16 KiB each), the same in
// every grade of a computer, so that nothing is planted again when the grade changes in flight; `near`, `mid`: how far
// plants are drawn as meshes, and `meshes`: how many at once, or the distance shrinks; `haze`: the last bare crown;
// `plain`: up to how many pixels a tree is one picture alone, not two of neighbouring sides laid over each other.
export const GROVES=Object.freeze({
  high:Object.freeze({far:3300,haze:3300,thin:1150,fine:1050,rows:576,limit:12000,jobs:3,near:60,mid:260,meshes:1950,plain:30}),
  medium:Object.freeze({far:2900,haze:2700,thin:900,fine:820,rows:576,limit:12000,jobs:3,near:52,mid:205,meshes:1300,plain:36}),
  low:Object.freeze({far:2700,haze:1650,thin:640,fine:560,rows:576,limit:12000,jobs:3,near:38,mid:112,meshes:380,plain:64}),
  handheld:Object.freeze({far:1450,haze:1450,thin:480,fine:330,rows:128,limit:6000,jobs:2,near:16,mid:70,meshes:90,plain:30}),
});
export const grovesGrade=(quality,{handheld=false,lean=false}={})=>handheld?'handheld':lean||quality==='low'?'low':
  quality==='high'?'high':'medium';
const LOOKS=['leaf','bare','blossom'],REACHES=['far','haze','thin','near','mid'];
const OVER_M=900;               // how far off twigs are told from the road or the water behind them
const MESH_HEIGHT=480;           // metres over the ground from which the shapes of single trees are fetched
export const COVER_SIZE=1024,COVER_TILES=8,COVER_REACH_M=1560;

// Clipped evergreen hedges, which the palette does not name: leaves all year, dull in the cold.
const HEDGE={spring:[[84,104,50],[98,118,56]],summer:[[66,90,42],[80,102,48]],autumn:[[72,88,46],[84,98,50]],winter:[[76,82,52],[88,92,58]]};
const calm=(pair,strong,bright)=>pair.map(rgb=>{
  const grey=.3*rgb[0]+.59*rgb[1]+.11*rgb[2];
  return rgb.map(v=>bright*(grey+(v-grey)*strong));
});
const linear=v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;};
// What each kind of the kit looks like in a season: its colours from one tree to the next, the share that stands
// bare or in blossom instead, and how many keep their green when the others turn.
export function seasonLook(season,kinds){
  const palette=SEASON_PALETTE[season]??SEASON_PALETTE.summer,tints=new Float32Array(KINDS*8),others=new Float32Array(KINDS*3);
  kinds.forEach((kind,i)=>{
    const broad=kind.tint==='broadleaf'&&!kind.evergreen,hedge=kind.tint==='broadleaf'&&kind.evergreen;
    const colour=hedge?HEDGE[season]??HEDGE.summer:season==='autumn'&&broad&&kind.autumn||palette[kind.tint]||palette.broadleaf;
    let pair=Array.isArray(colour[0])?colour:[colour.map(v=>v*.94),colour.map(v=>Math.min(255,v*1.06))];
    // Pines are blue-green on one tree and worn to olive on the next, about the green the ground has for them.
    if(kind.tint==='pine')pair=[[.84,.92,.98],[1.24,1.07,.98]].map(part=>colour.map((v,k)=>v*part[k]));
    // Dry blades stand among grey ones and show the ground between them: duller than the straw itself.
    if(kind.tint==='reed'&&season!=='summer')pair=calm(pair,.55,.86);
    // The sun through turned leaves adds fire of its own.
    if(season==='autumn'&&broad)pair=calm(pair,/ginkgo/.test(kind.id)?.60:.70,.90);
    pair.forEach((rgb,end)=>rgb.forEach((v,k)=>{tints[8*i+4*end+k]=linear(v);}));
    tints[8*i+3]=season==='autumn'&&broad?(/ginkgo/.test(kind.id)?.04:.2):0;
    const {bare,blossom}=kind.looks,other=season==='spring'&&blossom?blossom:bare;
    // In spring and autumn a few crowns are bare already or still; in winter all of them.
    others.set([other?.row??-1,!other?0:other===blossom?.86:season==='winter'?1.01:(1-(LEAF_SHARE[season]??1))*.45,
      other?.tinted?1:other&&other===blossom?.5:0],3*i);
  });
  return {tints,others};
}

export const cellBounds=(image,kit)=>atlasBounds(image,kit,KINDS);
// How much snow the crowns carry for how hard it falls (precipitation.snow, 0 to 1): a dust in a flurry, one under the
// weather as it is, up to two in a heavy fall, when it lies on what leans as well.
const between=(a,b,x)=>{const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);};
export const crownSnow=fall=>fall>0?between(.02,.62,fall)**2+between(.72,.97,fall):0;

// The tiles worth having round a place, nearest first: [{key,x,y,detail,distance}].
export function wantedTiles({x,y},height,metres,grade,out=[]){
  out.length=0;
  if(!(height<grade.far))return out;
  const width=TILE*metres,reach=Math.sqrt(grade.far**2-height**2),n=Math.ceil(reach/width);
  const fx=x/TILE,fy=y/TILE,cx=Math.floor(fx),cy=Math.floor(fy);
  for(let j=cy-n;j<=cy+n;j++)for(let i=cx-n;i<=cx+n;i++){
    const dx=Math.max(0,i-fx,fx-i-1)*width,dy=Math.max(0,j-fy,fy-j-1)*width,distance=Math.hypot(dx,dy);
    if(distance>reach||j<0||j>=WORLD)continue;
    out.push({key:i+'/'+j,x:i,y:j,distance,detail:Math.hypot(distance,height)<grade.fine?2:1});
  }
  return out.sort((a,b)=>a.distance-b.distance);
}

// In which order missing tiles are asked for: what lies before the eye first, what is behind it last. x, y: the
// tile's middle from the eye, facing: where the eye looks, on the ground.
export function askingOrder({x,y,distance},facing){
  const far=Math.hypot(x,y);
  if(distance<350||!far)return distance;
  const ahead=(x*facing.x+y*facing.y)/far;
  return distance*(ahead>.62?1:ahead>.2?1.8:3.2);
}

// Lines of the plant picture, handed out in runs.
export class Lines{
  constructor(count){this.used=new Uint8Array(count);}
  take(n){
    for(let i=0,run=0;i<this.used.length;i++){
      run=this.used[i]?0:run+1;
      if(run===n){this.used.fill(1,i-n+1,i+1);return i-n+1;}
    }
    return -1;
  }
  give(first,n){this.used.fill(0,first,first+n);}
}

export const COVER_GLSL=`
uniform sampler2D u_cover;
uniform vec4 u_coverFrame;
vec4 coverAt(vec2 eyeM){
    vec4 cover=textureLod(u_cover,u_coverFrame.xy+eyeM*u_coverFrame.zw,0.);
    vec2 far=abs(eyeM);
    cover.a*=1.-smoothstep(${(COVER_REACH_M*.8).toFixed(1)},${COVER_REACH_M.toFixed(1)},max(far.x,far.y));
    return cover;
}`;

export class Groves{
  constructor(C,viewer,{handheld=false,enabled=()=>true,ground=()=>null,rings=()=>null,bedRings=()=>null,look=()=>null,
    createWorker=()=>new Worker(new URL('./groves_worker.js',import.meta.url),{type:'module'}),kit=KIT}={}){
    Object.assign(this,{C,viewer,handheld,enabled,ground,rings,bedRings,look,createWorker,kitRoot:kit});
    this.scene=viewer.scene;this.aerodtName='groves';
    this.cells=Array.from({length:3*KINDS},()=>new C.Cartesian3(1,-1,1));
    this.grade=grovesGrade('auto',{handheld});this.span={...this.settings};this.coverCell=handheld?COVER_SIZE/COVER_TILES/2:COVER_SIZE/COVER_TILES;
    this.tiles=new Map();this.leaving=new Set();this.jobs=new Map();this.failed=new Map();
    this.wanted=[];this.planned=-Infinity;this.arrived=[];this.shown=0;
    this.eye=new C.Cartesian3();this.east=new C.Cartesian3();this.north=new C.Cartesian3();this.up=new C.Cartesian3();
    this.year=new C.Cartesian4();this.reach=new C.Cartesian4();this.sheet=new C.Cartesian4();this.heights=new C.Cartesian3();
    this.patch=new C.Cartesian4();this.sunlight=new C.Cartesian3();this.skylight=new C.Cartesian3();this.floorlight=new C.Cartesian3();this.leaf=new C.Cartesian3(1,1,1);
    this.tints=Array.from({length:2*KINDS},()=>new C.Cartesian4());this.late=new C.Cartesian4(linear(112),linear(118),linear(58),0);
    this.stats={plants:0,pieces:0,tiles:0};
    this.scene.primitives.add(this);
    // The shade of the scene asks here for the crowns seen from above (sun_shade.js).
    this.cast=Object.assign(view=>this.caps(view),{version:0});
    (this.scene.aerodtHeightCasters??=new Set()).add(this.cast);
  }
  get settings(){return GROVES[this.grade];}
  // Whether this ground is planted from here, or left to the surveyed trees (ground_trees.js).
  serves(){return !this.off&&!this.closed&&Boolean(this.ground());}
  setDetail(quality,{lean=false}={}){
    const grade=grovesGrade(quality,{handheld:this.handheld,lean});
    if(grade===this.grade)return;
    this.grade=grade;this.planned=-Infinity;
  }
  // Whether the eye moves over the ground. What goes over from one level or side to the next does so softly then, and is
  // finished within half a second once the eye rests.
  watch(elapsed){
    const {C,year}=this,eye=this.scene.camera?.positionWC;
    if(!eye||!elapsed)return;
    const moved=this.stood?C.Cartesian3.distance(eye,this.stood)/elapsed*1000:0,goal=moved>.5?1:0;
    this.stood=C.Cartesian3.clone(eye,this.stood);
    if(year.z===goal)return;
    const next=year.z+(goal-year.z)*(1-Math.exp(-elapsed/(goal?120:190)));
    year.z=Math.abs(goal-next)<.01?goal:next;
    this.scene.requestRender();
  }
  // Another grade comes in over a few seconds: the woods reach out or draw nearer, and nothing jumps.
  ease(elapsed){
    const {span,settings}=this,step=1-Math.exp(-elapsed/900);
    for(const key of REACHES){
      const left=settings[key]-span[key];
      if(!left)continue;
      span[key]=Math.abs(left)<1?settings[key]:span[key]+left*step;
      this.scene.requestRender();
    }
  }

  // ---- the kit --------------------------------------------------------------------------------------------
  // Desktop prepares the packed sheets (~22 MiB). A roomy phone on a
  // fast connection can use its normal half-size sheets (~13.3 MiB
  // with mipmaps) without asking for the near meshes or desktop textures.
  preloadAtlas(network=globalThis.navigator?.connection,memory=globalThis.navigator?.deviceMemory){
    const {context,aerodtCovered}=this.scene;
    if(!aerodtCovered||this.kitAsked||this.closed||this.off||this.grade==='low'||
       !context.webgl2||network?.saveData||/2g|3g/.test(network?.effectiveType)||!this.ground())return;
    if(this.handheld){
      if(!(memory>=8)||network?.effectiveType!=='4g'||network.type==='cellular'||globalThis.aerodtSoftware)return;
    }else if(!context.s3tc)return;
    void this.loadKit({preload:true});
  }
  async loadKit({preload=false}={}){
    if(this.kitAsked)return;
    this.kitAsked=true;
    try{
      const {C}=this;
      const answer=await fetch(this.kitRoot+'kit.json',preload?{priority:'low'}:undefined);
      if(!answer.ok)throw Error('No plant kit');
      const kit=await answer.json();
      if(this.closed)return;
      // The kinds are enough to begin planting; their pictures follow.
      this.kinds=kit.plants.slice(0,KINDS);
      this.kindShape=Array.from({length:2*KINDS},()=>new C.Cartesian4());
      this.kindReach=this.kinds.map(k=>plantReach(k.span_m));
      this.kinds.forEach((k,i)=>{
        this.kindShape[2*i]=new C.Cartesian4(k.span_m,k.centre_m,k.crown_m/2,k.height_m);
        this.kindShape[2*i+1]=new C.Cartesian4(k.looks.leaf.row,-1,0,0);
      });
      const pictures=await this.sheets(kit,'color','normal','size',preload);
      if(!pictures)return;
      const [width,height]=kit.size,cell=kit.cell_px;
      this.sheet=new C.Cartesian4(cell/width,cell/height,Math.floor(height/cell),kit.elevations.length);
      this.heights=new C.Cartesian3(...kit.elevations);
      const ref=kit.leaf_ref??[128,128,118];
      this.leaf=new C.Cartesian3(...ref.map(linear));
      [this.color,this.normal]=pictures;
      this.kit=kit;
      if(preload&&!this.handheld&&this.scene.aerodtCovered)this.requestMeshes(true);
      this.scene.requestRender();
    }catch(error){
      if(preload){this.kitAsked=false;return;}
      this.off=true;                // as it was before there were trees
      console.warn('Trees unavailable',error);
    }
  }

  // A pair of the kit's pictures, colours and directions, on the card. A computer packs them there and has those of the
  // far plants in full: at half the size the light comes in clots larger than a bough. Leaves close by need no more. A phone, which may keep little, takes both smaller by half again
  // but for the colours of the far plants.
  async sheets(kit,colours,directions,size,preload=false){
    const {C}=this,context=this.scene.context,pack=!this.handheld&&Boolean(context.s3tc&&context.webgl2),half=kit.half??kit;
    const read=async(sheet,name,share)=>{
      const answer=await fetch(this.kitRoot+sheet[name],preload?{priority:'low'}:undefined);
      if(!answer.ok)throw Error('No '+sheet[name]);
      const blob=await answer.blob();
      if(size==='size'&&name===colours)this.measure(kit,blob).catch(()=>{});
      const [width,height=width]=[sheet[size]].flat(),plain={premultiplyAlpha:'none',colorSpaceConversion:'none'};
      return createImageBitmap(blob,share===1?plain:{...plain,resizeWidth:width*share,resizeHeight:height*share,resizeQuality:'medium'});
    };
    const small=this.handheld?.5:1,wrap=C.TextureWrap.CLAMP_TO_EDGE;
    let failed=false;
    const stopped=()=>failed||this.closed||context.isDestroyed?.()||context._gl?.isContextLost?.();
    const preparing=pack&&size==='size'&&!stopped()?preparePacking(C,this.scene,stopped).catch(()=>{}):null;
    const reads=[read(pack?kit:half,colours,size==='size'?1:small),read(pack&&size==='size'?kit:half,directions,small)];
    let sources;
    try{
      sources=await Promise.all(reads);
    }catch(error){
      // A failed pair never draws. Also close the other picture if it arrives later.
      failed=true;
      for(const job of reads)job.then(source=>source.close(),()=>{});
      throw error;
    }
    if(preparing)await preparing;
    const made=[];
    let complete=false;
    try{
      for(const [k,source] of sources.entries()){
        // Decode both in parallel, but don't upload two mip chains back to back
        // in a visible phone frame. No dependency on a running render loop.
        if(k&&!pack&&!this.scene.aerodtCovered&&source.width>=512&&!stopped())
          await new Promise(resolve=>setTimeout(resolve,34));
        if(stopped())return null;
        const plain=new C.Texture({context,source,flipY:false,preMultiplyAlpha:false,skipColorSpaceConversion:true,
          sampler:new C.Sampler({wrapS:wrap,wrapT:wrap,minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
            magnificationFilter:C.TextureMagnificationFilter.LINEAR,...size==='size'?{}:{maximumAnisotropy:Math.min(4,C.ContextLimits?.maximumTextureFilterAnisotropy??1)}})});
        made.push(plain);
        plain.generateMipmap();source.close();sources[k]=null;
        const packed=pack?await squeeze(C,context,plain,{covered:!k,closed:stopped}).catch(()=>null):null;
        if(packed){made[k]=packed;plain.destroy();}
      }
      if(stopped())return null;
      complete=true;
      return made;
    }finally{
      for(const source of sources)source?.close();
      if(!complete)for(const texture of made)texture.destroy();
    }
  }
  // Cards as wide and as high as their trees, from a small copy of the sheet; until then as wide as its cells.
  async measure(kit,blob){
    if(this.closed||this.off)return;
    const ticket=this.cellTicket=(this.cellTicket??0)+1;
    // During a live approach the planting workers already exist. Share
    // the immutable Blob and return just the bounds per species and elevation. Do not start a
    // pool on the overview for a single optional read behind the cover.
    const worker=this.workers?.[0];
    if(worker){
      try{worker.postMessage({readCells:{ticket,kit,blob,limit:KINDS}});return;}
      catch{/* Some WebViews cannot clone this image. Use the local path. */}
    }
    this.setCells(ticket,await readPlantCells(kit,blob,KINDS,this));
  }
  setCells(ticket,cells){
    if(this.closed||this.off||ticket!==this.cellTicket)return;
    cells.forEach((ends,i)=>this.C.Cartesian3.fromElements(...ends,this.cells[i]));
    this.scene.requestRender();
  }
  // Packing involves a GPU readback even after its fence is signalled. A
  // covered, capable watch can do this before the first aircraft selection.
  // Share the same request with a descent during startup.
  requestMeshes(preload=false){
    if(this.closed||this.meshesAsked||!this.kit?.meshes)return;
    this.meshesAsked=true;
    this.loadMeshes(this.kit,preload).catch(error=>{
      if(preload){this.meshesAsked=false;return;}
      console.warn('Tree meshes unavailable',error);
    });
  }
  nearGround(camera){
    if(this.meshesAsked||!this.kit?.meshes)return;
    const place=camera.positionCartographic,floor=this.scene.globe?.getHeight?.(place)??0;
    if(!(place.height-floor<MESH_HEIGHT))return;
    this.requestMeshes();
  }
  // The two mesh levels. Every plant's own index range starts at its first vertex: joined into one list.
  async loadMeshes(kit,preload=false){
    const read=async name=>{const r=await fetch(this.kitRoot+name,{priority:'low'});if(!r.ok)throw Error('No '+name);return r;};   // the city's photographs first
    // A phone draws all its near trees with the plainer shapes: the finer ones are three megabytes.
    const levels=await Promise.all((this.handheld?['mid']:['near','mid']).map(async name=>{
      const m=kit.meshes[name],bytes=await(await read(m.file)).arrayBuffer();
      if(this.closed)return;
      const vertices=new Uint8Array(bytes,0,m.vertices*m.stride),own=new Uint16Array(bytes,m.index_offset,m.indices),index=new Uint32Array(m.indices);
      const ranges=new Array(3*KINDS).fill(null);
      this.kinds.forEach((k,i)=>LOOKS.forEach((look,b)=>{
        const r=k[name]?.[look];
        if(!r)return;
        for(let q=r.first;q<r.first+r.count;q++)index[q]=own[q]+r.base;
        ranges[3*i+b]={first:r.first,count:r.count};
      }));
      return {vertices,index,ranges,stride:m.stride};
    }));
    if(this.closed)return;
    const textures=await this.sheets(kit,'foliage_color','foliage_normal','foliage_size',preload);
    if(!textures)return;
    if(levels.length<2)levels.unshift({ranges:levels[0].ranges.map(()=>null)});
    this.meshes={levels,textures,commands:new Map(),arrays:null};
    this.meshReach=this.settings.mid*.5;
    this.scene.requestRender();
  }

  // ---- what is asked for ----------------------------------------------------------------------------------
  start(ground){
    const rings=this.rings()??NONE;
    // Two of them where there are processors enough: a place just come to is planted in half the time.
    const some=!this.handheld&&(globalThis.navigator?.hardwareConcurrency??4)>7?2:1;
    this.workers=Array.from({length:some},()=>{
      const worker=this.createWorker();
      worker.onerror=event=>{event.preventDefault?.();this.off=true;this.dismiss();};
      worker.onmessage=({data})=>this.receive(data);
      return worker;
    });
    this.tell(ground,rings);
  }
  dismiss(){
    for(const worker of this.workers??NONE)worker.terminate();
    this.workers=null;
  }
  tell(ground,rings){
    this.groundKey=ground.source+'/'+ground.version;this.ringsHeld=rings;
    const outlines=list=>list.map(ring=>ring.map(p=>({longitude:p.longitude,latitude:p.latitude})));
    const beds=this.bedRings();
    const setup={terrain:{source:ground.source,version:ground.version},limit:this.settings.limit,coverCell:this.coverCell,
      rings:outlines(rings),bedRings:beds&&beds!==rings?outlines(beds):null,
      kinds:this.kinds.map((k,index)=>({index,kind:k.kind,where:k.where??['park'],weight:k.weight??1,crown_m:k.crown_m,
        height_m:k.height_m,evergreen:Boolean(k.evergreen)}))};
    for(const worker of this.workers)worker.postMessage({setup});
  }
  // Decks moved or arrived: the tiles they stand in are planted again.
  followRings(ground){
    const rings=this.rings()??NONE;
    if(rings===this.ringsHeld)return;
    const places=list=>list.map(ring=>ring.length?placePixel(ring[0].longitude,ring[0].latitude):null).filter(Boolean)
      .map(p=>Math.floor(p.x/TILE)+'/'+Math.floor(p.y/TILE));
    const touched=new Set([...places(rings),...places(this.ringsHeld??[])]);
    this.tell(ground,rings);
    // A reply from the earlier cut can already be queued when the host
    // buildings arrive. It needs the same refresh as a visible tile.
    for(const tile of [...this.tiles.values(),...this.arrived,...this.jobs.values()]){
      const near=[-1,0,1].some(j=>[-1,0,1].some(i=>touched.has((tile.x+i)+'/'+(tile.y+j))));
      if(near)tile.stale=true;
    }
  }
  plan(now,ground){
    const {C}=this,camera=this.viewer.camera,place=camera.positionCartographic;
    if(!place)return;
    const lon=C.Math.toDegrees(place.longitude),lat=C.Math.toDegrees(place.latitude);
    if(!(Math.abs(lat)<80))return;
    const eye=placePixel(lon,lat),metres=pixelMetres(lat),grade=this.settings;
    const step=this.last?Math.min(2,Math.max(.05,(now-this.last.now)/1000)):0,ahead={x:eye.x,y:eye.y};
    if(step&&Math.hypot(eye.x-this.last.x,eye.y-this.last.y)*metres/step<400){
      // In flight the ground ahead is read before it is near.
      ahead.x+=(eye.x-this.last.x)/step*4;ahead.y+=(eye.y-this.last.y)/step*4;
    }
    this.last={now,x:eye.x,y:eye.y};
    this.nearGround(camera);
    const height=Math.max(0,place.height-60);
    const wanted=wantedTiles(ahead,height,metres,grade,this.wanted),keys=new Set(wanted.map(t=>t.key));
    for(const [key,tile] of this.tiles){
      if(keys.has(key))continue;
      const dx=((tile.x+.5)*TILE-eye.x)*metres,dy=((tile.y+.5)*TILE-eye.y)*metres;
      if(Math.hypot(dx,dy,height)>Math.max(grade.far,this.span.far)*1.18+350)this.drop(key,tile);
    }
    // A jump to another place leaves tiles behind that nobody needs any more.
    for(const job of this.jobs.values())if(!keys.has(job.key)&&!job.left){job.left=true;job.worker.postMessage({leave:job.key});}
    const missing=[],again=[];
    for(const want of wanted){
      if(this.jobs.has(want.key)||(this.failed.get(want.key)??0)>now||this.arrived.some(tile=>tile.key===want.key))continue;
      const held=this.tiles.get(want.key);
      if(!held)missing.push(want);else if(held.asked<want.detail||held.stale&&now-held.from>3000)again.push(want);
    }
    // On arrival most of the ground is still bare: it is read from the coarser photograph first, a quarter of the
    // pictures, and closely once trees stand everywhere.
    const hurry=missing.length>4,slots=hurry?2*grade.jobs:grade.jobs;
    if(missing.length>1){
      const heading=camera.heading??0,facing={x:Math.sin(heading),y:-Math.cos(heading)};
      for(const want of missing)want.order=askingOrder({x:((want.x+.5)*TILE-eye.x)*metres,y:((want.y+.5)*TILE-eye.y)*metres,distance:want.distance},facing);
      missing.sort((a,b)=>a.order-b.order);
    }
    for(const want of missing.concat(again)){
      if(this.jobs.size>=slots)break;
      const detail=hurry&&want.distance>380?1:want.detail;
      const worker=this.workers[this.turn=((this.turn??0)+1)%this.workers.length];
      this.jobs.set(want.key,{...want,detail,at:now,again:this.tiles.has(want.key),worker});
      worker.postMessage({id:want.key,x:want.x,y:want.y,detail,first:want.distance<450,soon:(want.order??want.distance)<1700});
    }
    this.placeCover(eye);
  }
  receive(data){
    if(data.cellTicket!==undefined){this.setCells(data.cellTicket,data.cells);return;}
    const job=this.jobs.get(data.id);
    this.jobs.delete(data.id);
    if(!job||this.closed)return;
    if(data.error){if(!job.left)this.failed.set(data.id,performance.now()+12000);return;}
    this.arrived.push({...job,...data,asked:job.detail,stale:Boolean(job.stale||data.late&&!job.again)});
    this.planned=Math.min(this.planned,performance.now()-150);
    this.scene.requestRender();
  }

  // ---- what is held ---------------------------------------------------------------------------------------
  clear(){
    for(const tile of [...this.tiles.values(),...this.leaving])tile.gone=true;
    this.tiles.clear();this.leaving.clear();this.jobs.clear();this.arrived.length=0;
    this.plants?.destroy();this.plants=null;this.lines=null;
    if(this.cover)this.wipeCover();
  }
  drop(key,tile){
    this.tiles.delete(key);
    tile.leaving=true;
    if(tile.count)this.leaving.add(tile);
  }
  // Trees stand at the ground's true height. Where the map draws a coarser ground, just after a jump or from far away,
  // they would hang in the air: such a tile waits, and comes in once the ground under it is fine enough.
  settle(now){
    const queue=this.queue??=[],eye=this.scene.camera?.positionWC;
    if(!eye||!this.scene.globe?.getHeight)return;
    if(!queue.length){
      for(const tile of this.tiles.values())if(tile.count&&now-(tile.looked??-Infinity)>(tile.sits?2500:250))queue.push(tile);
      // What waits comes first, then what stands nearest.
      queue.sort((a,b)=>(b.sits?1:0)-(a.sits?1:0)||b.distance-a.distance);
    }
    for(let n=0;n<2&&queue.length;){
      const tile=queue.pop();
      if(tile.leaving||tile.gone)continue;
      n++;tile.looked=now;
      const sits=this.stands(tile,eye);
      if(sits===Boolean(tile.sits))continue;
      tile.sits=sits;this.cast.version++;
      this.scene.requestRender();
    }
  }
  stands(tile,eye){
    const {C}=this,{globe}=this.scene;
    if(!tile.probes){
      // One plant out of each of five parts of the tile.
      const a=tile.plants,m=tile.middle,firsts=[];
      for(let k=0;k<PARTS;k++)if(tile.pieces[6*k+1])firsts.push(4*tile.pieces[6*k]);
      const some=Math.min(5,firsts.length);
      tile.probes=Array.from({length:some},(_,i)=>firsts[Math.floor((i+.5)*firsts.length/some)])
        .map(o=>C.Cartographic.fromCartesian(new C.Cartesian3(m.x+a[o],m.y+a[o+1],m.z+a[o+2])));
    }
    const most=(3+.004*C.Cartesian3.distance(eye,tile.middle))*(tile.sits?1.6:1);let seen=0,off=0;
    for(const place of tile.probes){
      const height=globe.getHeight(place);
      if(height===undefined)continue;
      seen++;if(Math.abs(height-place.height)>most)off++;
    }
    return seen?2*off<seen:Boolean(tile.sits);
  }
  release(tile){
    this.leaving.delete(tile);
    if(tile.rows)this.lines?.give(tile.row,tile.rows);
  }
  take(tile,now){
    const {C}=this;
    if(!this.plants){
      const rows=this.settings.rows;
      this.plants=new C.Texture({context:this.scene.context,width:ROW,height:rows,pixelFormat:C.PixelFormat.RGBA,
        pixelDatatype:C.PixelDatatype.FLOAT,flipY:false,preMultiplyAlpha:false,sampler:C.Sampler.NEAREST});
      this.lines=new Lines(rows);
    }
    let row=tile.rows?this.lines.take(tile.rows):0;
    while(row<0){
      // Full: the farthest tile makes room, unless this one is the farthest itself.
      const last=[...this.tiles.values()].filter(t=>t.rows).sort((a,b)=>b.distance-a.distance)[0];
      const soon=[...this.leaving][0];
      if(soon)this.release(soon);
      else if(last&&last.distance>tile.distance){this.tiles.delete(last.key);this.release(last);}
      else return false;
      row=this.lines.take(tile.rows);
    }
    if(tile.rows)this.plants.copyFrom({xOffset:0,yOffset:row,source:{width:ROW,height:tile.rows,arrayBufferView:tile.plants}});
    const old=this.tiles.get(tile.key);
    if(old){old.leaving=true;if(old.count)this.leaving.add(old);else this.release(old);}
    const reach=pixelMetres(0)*TILE*.75;
    Object.assign(tile,{row,from:now,share:0,sits:old?.sits,middle:new C.Cartesian3(...tile.centre),radius:reach+400});
    this.tiles.set(tile.key,tile);
    if(tile.count&&!tile.sits)tile.sits=this.stands(tile,this.scene.camera.positionWC);
    if(tile.count||old?.count)this.cast.version++;
    this.layCover(tile);
    return true;
  }

  // ---- the ground's classes for the other layers ----------------------------------------------------------
  placeCover(eye){
    if(!this.cover)return;
    const cx=Math.floor(eye.x/TILE),cy=Math.floor(eye.y/TILE);
    for(let j=cy-4;j<cy+4;j++)for(let i=cx-4;i<cx+4;i++){
      const slot=(i&7)+8*(j&7),held=this.coverSlots[slot];
      if(held&&held.key!==i+'/'+j){this.coverSlots[slot]=null;this.paint(slot,this.blank??=new Uint8Array(this.coverCell**2*4));}
    }
  }
  paint(slot,pixels){
    const cell=this.coverCell;
    this.cover.copyFrom({xOffset:cell*(slot&7),yOffset:cell*(slot>>3),source:{width:cell,height:cell,arrayBufferView:pixels}});
    this.scene.aerodtCover.revision++;
  }
  wipeCover(){
    const size=this.coverCell*COVER_TILES;
    this.coverSlots.fill(null);
    this.cover.copyFrom({source:{width:size,height:size,arrayBufferView:new Uint8Array(size*size*4)}});
  }
  layCover(tile){
    const {C}=this;
    if(!tile.picture)return;
    if(!this.cover){
      const size=this.coverCell*COVER_TILES;
      this.cover=new C.Texture({context:this.scene.context,flipY:false,preMultiplyAlpha:false,
        source:{width:size,height:size,arrayBufferView:new Uint8Array(size*size*4)},
        pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
        sampler:new C.Sampler({wrapS:C.TextureWrap.REPEAT,wrapT:C.TextureWrap.REPEAT,
          minificationFilter:C.TextureMinificationFilter.LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      this.coverSlots=new Array(64).fill(null);this.coverFrame=new C.Cartesian4();
      // `reach`: where the woods begin to thin out and where the last tree stands, as they are now.
      this.scene.aerodtCover={texture:this.cover,revision:0,reach:this.span,glsl:COVER_GLSL,uniforms:{
        u_cover:()=>this.cover,
        u_coverFrame:()=>{
          const place=this.scene.camera.positionCartographic,lat=C.Math.toDegrees(place.latitude);
          const {x,y}=placePixel(C.Math.toDegrees(place.longitude),lat),step=1/(pixelMetres(lat)*TILE*COVER_TILES);
          const u=x/(TILE*COVER_TILES),v=y/(TILE*COVER_TILES);
          return C.Cartesian4.fromElements(u-Math.floor(u),v-Math.floor(v),step,-step,this.coverFrame);
        }}};
    }
    const slot=(tile.x&7)+8*(tile.y&7),held=this.coverSlots[slot];
    tile.coverSteps=held?.key===tile.key?4:1;
    this.coverSlots[slot]=tile;tile.coverAt=-Infinity;
  }
  // A tile's classes come in over most of a second: their share is written with them.
  stepCover(now){
    if(!this.cover)return;
    for(const tile of this.coverSlots){
      if(!tile?.picture||now-tile.coverAt<150)continue;
      const known=Math.min(255,Math.round(255*tile.coverSteps/4));
      for(let i=3;i<tile.picture.length;i+=4)tile.picture[i]=known;
      this.paint((tile.x&7)+8*(tile.y&7),tile.picture);
      tile.coverAt=now;tile.coverSteps++;
      if(known===255)tile.picture=null;
      this.scene.requestRender();
      break;
    }
  }

  // ---- season and light -----------------------------------------------------------------------------------
  follow(now){
    const {C}=this,season=vegetationSeason(C,this.viewer);
    if(season!==this.season){
      const {tints,others}=seasonLook(season,this.kinds),shares=new Float32Array(KINDS);
      // The other look changes at once from bare to blossom; how many wear it goes over in time.
      this.kinds.forEach((_,i)=>{const k=this.kindShape[2*i+1];k.y=others[3*i];k.w=others[3*i+2];shares[i]=others[3*i+1];});
      const held=this.season?{tints:this.tintNow,shares:this.kinds.map((_,i)=>this.kindShape[2*i+1].z)}:{tints,shares};
      this.change={from:held,to:{tints,shares},at:this.season?now:-Infinity};
      this.season=season;this.tintNow=new Float32Array(tints.length);
      this.scene.aerodtLeafShare=LEAF_SHARE[season];
    }
    if(this.change){
      const t=Math.min(1,(now-this.change.at)/SEASON_MS),{from,to}=this.change,at=(a,b)=>a+(b-a)*t;
      for(let i=0;i<to.tints.length;i++)this.tintNow[i]=at(from.tints[i],to.tints[i]);
      this.tints.forEach((v,i)=>C.Cartesian4.fromArray(this.tintNow,4*i,v));
      this.kinds.forEach((_,i)=>{this.kindShape[2*i+1].z=at(from.shares[i]??0,to.shares[i]);});
      if(t>=1){this.change=null;this.cast.version++;}else this.scene.requestRender();
    }
    const p=this.look();
    const direct=p?.light?.direct??1,day=p?.tones?.daylight??1,snow=crownSnow(p?.precipitation?.snow);
    if(Math.abs(snow-this.year.x)>.003){this.year.x+=(snow-this.year.x)*.06;this.scene.requestRender();}
    this.year.y=now*.0011%6283.18531;
    // A low sun shines into the crowns from the side and makes their near half glow.
    const low=p?.shade?.low??0;this.low??=low;
    if(Math.abs(low-this.low)>.003){this.low+=(low-this.low)*.06;this.scene.requestRender();}
    // In full sun a crown comes out as the palette names it: about a third of its light is the sky's. By night the
    // moon stands in for it, softly; the light's own colour darkens the finished picture (plantEncode).
    const sun=1.02*direct+.40*(1-day),sky=.36+.36*(1-direct)*day+.04*(1-day);
    C.Cartesian3.fromElements(1.03*sun*(1+1.2*this.low),.99*sun*(1+.75*this.low),.90*sun*(1+.3*this.low),this.sunlight);
    C.Cartesian3.fromElements(.90*sky,.98*sky,1.10*sky,this.skylight);
    C.Cartesian3.fromElements(.34*sky,.33*sky,.27*sky,this.floorlight);
    const toSun=this.scene.context.uniformState?.lightDirectionWC;
    if(toSun&&this.up.x*this.up.x+this.up.y*this.up.y>.1){
      const {dot}=C.Cartesian3,high=Math.max(.34,dot(toSun,this.up)),shift=-direct*day/high;
      C.Cartesian4.fromElements(dot(toSun,this.east)*shift,dot(toSun,this.north)*shift,.24+.34*direct*day,this.handheld?420:900,this.patch);
    }
  }

  // Once a frame, after the camera has settled.
  tick(now){
    if(this.off||this.closed)return;
    const ground=this.ground(),wanted=Boolean(ground&&this.enabled());
    if(wanted&&!this.kit)void this.loadKit();
    if(!this.kinds)return;
    this.on=wanted;
    const target=wanted&&this.kit?1:0,elapsed=Math.min(100,now-(this.ticked??now));this.ticked=now;
    if(this.shown!==target){
      this.shown=target?Math.min(1,this.shown+elapsed/DISSOLVE_MS):Math.max(0,this.shown-elapsed/DISSOLVE_MS);
      this.scene.requestRender();
    }
    if(!wanted)return;
    this.ease(elapsed);this.watch(elapsed);
    // Last among the solid things: whatever hides a tree is there first, and thin twigs lie over all behind them.
    const list=this.scene.primitives;
    if(list.get?.(list.length-1)!==this)list.raiseToTop?.(this);
    if(!this.workers)this.start(ground);
    else if(this.groundKey!==ground.source+'/'+ground.version){this.clear();this.tell(ground,this.rings()??NONE);}
    this.follow(now);
    if(now-this.planned>220){
      this.planned=now;
      this.followRings(ground);
      if(this.workers)this.plan(now,ground);
    }
    if(this.arrived.length){
      this.arrived.sort((a,b)=>a.distance-b.distance);
      const tile=this.arrived.shift();
      if(!this.take(tile,now))this.failed.set(tile.key,now+4000);
      this.scene.requestRender();
    }
    this.settle(now);
    let moving=false;const step=elapsed/DISSOLVE_MS;
    for(const tile of this.tiles.values()){
      if(tile.share===(tile.sits?1:0))continue;
      tile.share=Math.min(1,Math.max(0,tile.share+(tile.sits?step:-step)));moving=true;
    }
    for(const tile of this.leaving){
      tile.share=Math.max(0,tile.share-step);moving=true;
      if(!tile.share)this.release(tile);
    }
    this.stepCover(now);
    if(moving)this.scene.requestRender();
  }

  // ---- drawing --------------------------------------------------------------------------------------------
  // Windows can finish linking a shader and still spend a frame or more
  // on its first instanced draw. Exercise the same depth and blend variants
  // behind the opening map. The new instance buffer is all zeroes: part.x
  // is 0, so even the first quad exits PICTURE_VERTEX outside the clip volume.
  // No plants, texture downloads or workers are needed for the trial.
  prepareOverview(field){
    if(this.closed||this.off||this.array||this.plants||!this.scene.aerodtCovered||(!field&&!this.handheld))return;
    // The handheld sun has no city height field. Exercise the exact ONE_STEP
    // material it will use at street level, without the desktop edge passes.
    this.build(this.handheld?null:field);
    const {DrawCommand}=this.C,blank=()=>this.scene.context.defaultTexture;
    const map={...this.uniforms,u_plants:blank,u_color:blank,u_normal:blank,u_kind:()=>this.tints};
    if(this.handheld&&!this.patches)this.buildPatches();
    const sources=this.handheld?[this.pictures,this.patches]:[this.pictures,this.fringe,this.overs];
    const commands=sources.map(source=>{
      const copy=DrawCommand.shallowClone(source,new DrawCommand());
      copy.uniformMap=source===this.patches?{...map,u_ground:blank}:map;
      copy.boundingVolume=undefined;
      copy.instanceCount=1;
      copy.count=6;
      return copy;
    });
    this.trial={commands,left:32};
    // The height pass runs offscreen without a log-depth derivative.
    // Reuse the same zero-filled data as the picture, without allocating
    // either ring of real tree heights or any additional textures.
    const compiler=DrawCommand.prototype.aerodtParallelCompile;
    if(!this.handheld&&compiler?.warm){
      const cap=DrawCommand.shallowClone(commands[0],new DrawCommand());
      cap.shaderProgram=this.crownProgram();
      cap.uniformMap={...map,u_mapEast:()=>this.east,u_mapNorth:()=>this.north,u_mapUp:()=>this.up,u_mapHalf:()=>1};
      this.trial.cap=cap;
    }
    this.scene.requestRender();
  }
  prime(frame){
    const trial=this.trial;
    if(!this.scene.aerodtCovered||this.closed||this.plants||!trial.left){
      this.trial=null;
      return;
    }
    if(!frame.passes.render||frame.passes.pick||frame.mode!==this.C.SceneMode.SCENE3D)return;
    const before=frame.commandList.length;
    if(trial.cap){
      const compiler=this.C.DrawCommand.prototype.aerodtParallelCompile,{context}=this.scene;
      try{
        if(compiler?.warm(context._gl,trial.cap.shaderProgram,frame.frameNumber,2)){
          context.draw(trial.cap);
          trial.cap=null;
        }
      }catch{trial.cap=null;}
    }
    for(const command of trial.commands){
      const draw=frame.useLogDepth?command.derivedCommands?.logDepth?.command:command;
      if(!draw?.shaderProgram?._program)frame.commandList.push(command);
    }
    if(!trial.cap&&before===frame.commandList.length)this.trial=null;
    else{trial.left--;this.scene.requestRender();}
  }
  build(field=this.scene.aerodtShadeField??null){
    const {C}=this,context=this.scene.context;
    // Plain floats: Direct3D has no such whole numbers for a shader that reads floats, and ANGLE would translate each of
    // the plants' programs again in its first draw, 0.1 s each with the picture standing (2027-01-03).
    const corners=new Float32Array(PIECE*16),index=new Uint16Array(PIECE*6);
    for(let q=0;q<PIECE;q++){
      [[-1,-1],[1,-1],[1,1],[-1,1]].forEach(([x,y],k)=>corners.set([x,y,q,0],16*q+4*k));
      index.set([4*q,4*q+1,4*q+2,4*q,4*q+2,4*q+3],6*q);
    }
    this.capacity=this.handheld?700:2600;
    this.values=new Float32Array(this.capacity*8);
    const make=(typedArray,usage)=>C.Buffer.createVertexBuffer({context,typedArray,usage});
    this.cornerBuffer=make(corners,C.BufferUsage.STATIC_DRAW);
    this.instances=make(this.values,C.BufferUsage.DYNAMIC_DRAW);
    this.quads=C.Buffer.createIndexBuffer({context,typedArray:index,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    this.quads.vertexArrayDestroyable=this.cornerBuffer.vertexArrayDestroyable=false;     // shared with the caps
    const eight=(at,offsetInBytes)=>({index:at,vertexBuffer:this.instances,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,
      offsetInBytes,strideInBytes:32,instanceDivisor:1});
    this.array=new C.VertexArray({context,indexBuffer:this.quads,attributes:[
      {index:0,vertexBuffer:this.cornerBuffer,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT},eight(1,0),eight(2,16)]});
    this.uniforms={
      u_plants:()=>this.plants,u_kind:()=>this.kindShape,u_tint:()=>this.tints,u_east:()=>this.east,u_north:()=>this.north,u_up:()=>this.up,
      u_year:()=>this.year,u_reach:()=>this.reach,u_sheet:()=>this.sheet,u_heights:()=>this.heights,u_color:()=>this.color,u_normal:()=>this.normal,u_cells:()=>this.cells,
      u_sun:()=>context.uniformState.lightDirectionWC,u_sunlight:()=>this.sunlight,u_skylight:()=>this.skylight,u_floorlight:()=>this.floorlight,
      u_leaf:()=>this.leaf,u_late:()=>this.late,u_fine:()=>this.handheld?0:1,u_plain:()=>this.settings.plain,u_haze:()=>this.span.haze,u_over:()=>this.overGround()?OVER_M:0,u_patch:()=>this.patch,
    };
    this.city=field;
    this.program=this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,{corner:0,place:1,part:2},this.city);
    Object.assign(this.uniforms,this.city?.uniforms);
    this.bounds=new C.BoundingSphere(new C.Cartesian3(),this.span.far);
    this.pictures=new C.DrawCommand({owner:this,vertexArray:this.array,shaderProgram:this.program,primitiveType:C.PrimitiveType.TRIANGLES,
      count:PIECE*6,instanceCount:1,pass:C.Pass.OPAQUE,cull:false,boundingVolume:this.bounds,
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:true,cull:{enabled:false}}),uniformMap:this.uniforms});
    // Rims and twigs, laid over what is there by how much of the pixel they cover. They leave no depth, so what
    // stands behind them is still seen through.
    this.thin=C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,cull:{enabled:false},blending:C.BlendingState.ALPHA_BLEND});
    this.fringe=C.DrawCommand.shallowClone(this.pictures,new C.DrawCommand());
    this.fringe.shaderProgram=this.fringeProgram=this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,{corner:0,place:1,part:2},this.city,true);
    this.fringe.renderState=this.thin;
    // The same over ground, where they take their cover off the opacity of the scene (plantOver).
    this.laid=C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,cull:{enabled:false},blending:{...C.BlendingState.ALPHA_BLEND,
      functionSourceAlpha:C.BlendFunction?.ZERO,functionDestinationAlpha:C.BlendFunction?.ONE_MINUS_SOURCE_ALPHA}});
    this.overs=C.DrawCommand.shallowClone(this.pictures,new C.DrawCommand());
    this.overs.shaderProgram=this.overProgram=this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,{corner:0,place:1,part:2},this.city,true,true);
    this.overs.renderState=this.laid;
  }
  programFor(vertex,fragment,attributeLocations,city,fringe=false,over=false){
    const {C}=this,defines=[...city?['CITY_HEIGHT']:[],...fringe?['FRINGE']:[],...over?['OVER']:[],...this.handheld?['ONE_STEP']:[]];
    return C.ShaderProgram.fromCache({context:this.scene.context,attributeLocations,
      vertexShaderSource:new C.ShaderSource({defines,sources:city?[city.glsl,vertex]:[vertex]}),
      fragmentShaderSource:new C.ShaderSource({defines,sources:[fragment]})});
  }
  // The picture of the city's heights comes and goes with the light's own detail. Programs that read it are made
  // ready beside those in use.
  followCity(frame){
    const field=this.scene.aerodtShadeField??null,{meshes}=this,far={corner:0,place:1,part:2},near={position:0,normal:1,at:2};
    if(!this.next&&field!==this.city)this.next={field,made:{
      program:this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,far,field),
      fringeProgram:this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,far,field,true),
      overProgram:this.programFor(PICTURE_VERTEX,PICTURE_FRAGMENT,far,field,true,true),
      mesh:meshes?.program&&this.programFor(MESH_VERTEX,MESH_FRAGMENT,near,field),
      twigs:meshes?.twigs&&this.programFor(MESH_VERTEX,MESH_FRAGMENT,near,field,true),
      over:meshes?.over&&this.programFor(MESH_VERTEX,MESH_FRAGMENT,near,field,true,true)}};
    if(!this.next)return;
    const {made}=this.next,compiler=this.C.DrawCommand.prototype?.aerodtParallelCompile;
    for(const p of Object.values(made))if(p&&compiler?.warm&&!compiler.warm(this.scene.context._gl,p,frame.frameNumber,0,false,true)){this.scene.requestRender();return;}
    this.city=this.next.field;this.next=null;
    this.uniforms={...this.uniforms,...this.city?.uniforms};
    this.program.destroy();this.program=this.pictures.shaderProgram=made.program;this.pictures.uniformMap=this.uniforms;
    this.fringeProgram.destroy();this.fringeProgram=this.fringe.shaderProgram=made.fringeProgram;this.fringe.uniformMap=this.uniforms;
    this.overProgram.destroy();this.overProgram=this.overs.shaderProgram=made.overProgram;this.overs.uniformMap=this.uniforms;
    if(made.mesh){
      meshes.program.destroy();meshes.twigs?.destroy();meshes.over?.destroy();
      meshes.program=made.mesh;meshes.twigs=made.twigs;meshes.over=made.over;meshes.commands.clear();
    }
  }
  buildMeshes(){
    const {C,meshes}=this,context=this.scene.context;
    meshes.arrays=meshes.levels.map(({vertices,index,stride})=>{
      if(!vertices)return null;
      const buffer=C.Buffer.createVertexBuffer({context,typedArray:vertices,usage:C.BufferUsage.STATIC_DRAW});
      const list=C.Buffer.createIndexBuffer({context,typedArray:index,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_INT});
      const at=(slot,componentsPerAttribute,componentDatatype,offsetInBytes,normalize=false)=>
        ({index:slot,vertexBuffer:buffer,componentsPerAttribute,componentDatatype,offsetInBytes,strideInBytes:stride,normalize});
      return new C.VertexArray({context,indexBuffer:list,attributes:[at(0,3,C.ComponentDatatype.FLOAT,0),
        at(1,4,C.ComponentDatatype.BYTE,12,true),at(2,2,C.ComponentDatatype.UNSIGNED_SHORT,16,true)]});
    });
    for(const level of meshes.levels)level.vertices=level.index=null;
    meshes.program=this.programFor(MESH_VERTEX,MESH_FRAGMENT,{position:0,normal:1,at:2},this.city);
    meshes.twigs=this.handheld?null:this.programFor(MESH_VERTEX,MESH_FRAGMENT,{position:0,normal:1,at:2},this.city,true);
    meshes.over=this.handheld?null:this.programFor(MESH_VERTEX,MESH_FRAGMENT,{position:0,normal:1,at:2},this.city,true,true);
    meshes.values=new Float32Array(4*NEARBY);
    meshes.nearby=new C.Texture({context,width:256,height:NEARBY/256,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.FLOAT,flipY:false,
      preMultiplyAlpha:false,sampler:C.Sampler.NEAREST});
    meshes.spans=[new C.Cartesian4(),new C.Cartesian4()];
    meshes.state=C.RenderState.fromCache({depthTest:{enabled:true},depthMask:true,cull:{enabled:false}});
  }
  // What one kind in one look and at one level is drawn with; twigs, blades and needles in two steps, as the far ones.
  meshCommand(key){
    const {C,meshes}=this,held=meshes.commands.get(key);
    if(held)return held;
    const level=Math.floor(key/(3*KINDS)),range=meshes.levels[level].ranges[key%(3*KINDS)];
    const kind=this.kinds[Math.floor(key/3)%KINDS],fine=key%3===1||kind.tint==='pine'||/reed|grass/.test(kind.kind);
    const whole=!fine?.4:meshes.twigs?.6:.3;
    const own={first:0,middle:0};
    own.command=new C.DrawCommand({owner:this,vertexArray:meshes.arrays[level],shaderProgram:meshes.program,primitiveType:C.PrimitiveType.TRIANGLES,
      offset:range.first,count:range.count,instanceCount:1,pass:C.Pass.OPAQUE,cull:false,boundingVolume:this.bounds,renderState:meshes.state,
      uniformMap:{...this.uniforms,u_color:()=>meshes.textures[0],u_normal:()=>meshes.textures[1],u_nearby:()=>meshes.nearby,
        u_first:()=>own.first,u_whole:()=>whole,u_span:()=>meshes.spans[level]}});
    if(fine&&meshes.twigs){
      own.thin=C.DrawCommand.shallowClone(own.command,new C.DrawCommand());
      own.thin.shaderProgram=meshes.twigs;own.thin.renderState=this.thin;
      own.over=C.DrawCommand.shallowClone(own.command,new C.DrawCommand());
      own.over.shaderProgram=meshes.over;own.over.renderState=this.laid;own.over.uniformMap={...own.command.uniformMap,u_first:()=>own.middle};
    }
    meshes.commands.set(key,own);
    return own;
  }
  // Whether the opacity of the scene is the air's to read: only while its painted sky stands in for the engine's own
  // (atmosphere_pass.js, coverSky). Else it is the picture's, and twigs must not make holes in that.
  overGround(){return !this.handheld&&this.scene.backgroundColor?.alpha===0;}
  *nearTiles(){yield* this.tiles.values();yield* this.leaving;}
  // The plants close enough for a mesh, one draw for every kind and level among them.
  gatherNear(outside){
    const {C,meshes,span}=this,e=this.eye,most=this.settings.meshes;
    const reach=this.meshReach,near=meshes.arrays[0]?Math.min(span.near,reach*.5):0,reach2=reach*reach;
    C.Cartesian4.fromElements(-2,-1,near*.84,near,meshes.spans[0]);
    C.Cartesian4.fromElements(near*.84,near,reach*.86,reach,meshes.spans[1]);
    this.reach.x=reach*.86;this.reach.y=reach;
    const list=meshes.list??={key:new Uint8Array(NEARBY),place:new Float32Array(4*NEARBY),order:new Int32Array(12*KINDS+1)};
    const {key,place,order}=list,other=this.season==='spring'?2:1,split=this.overGround();let n=0,close=0;
    for(const tile of this.nearTiles()){
      const share=tile.share*this.shown;
      if(!tile.count||!share)continue;
      const part=share<1?Math.min(15,Math.max(1,Math.round(share*16)))/16:0,sign=tile.leaving?-1:1;
      const x=tile.middle.x-e.x,y=tile.middle.y-e.y,z=tile.middle.z-e.z,p=tile.pieces,a=tile.plants;
      if(x*x+y*y+z*z>(tile.radius+reach)**2)continue;
      for(let k=0;k<PARTS;k++){
        const o=6*k,count=p[o+1],r=p[o+5]+reach;
        if(!count||(x+p[o+2])**2+(y+p[o+3])**2+(z+p[o+4])**2>r*r)continue;
        for(let i=p[o];i<p[o]+count;i++){
          const px=x+a[4*i],py=y+a[4*i+1],pz=z+a[4*i+2],d2=px*px+py*py+pz*pz;
          if(d2>reach2)continue;
          const code=a[4*i+3],kind=code&15,far0=Math.sqrt(d2),far=far0/this.kindReach[kind];
          if(far>reach)continue;
          const size=.4+1.12*(code>>4&31)/31,shape=this.kindShape[2*kind],half=.5*shape.w*size;
          if(outside(px+e.x+this.up.x*half,py+e.y+this.up.y*half,pz+e.z+this.up.z*half,half+shape.z*size))continue;
          close++;
          // Over the ground or before the sky (plantOver): the twigs of each have a step of their own.
          const below=split&&far0<OVER_M&&-(px*this.up.x+py*this.up.y+pz*this.up.z)-shape.w*size>.03*far0?1:0;
          const own=Math.fround((code>>9&1023)*Math.fround(.6180339)),look=own-Math.floor(own)<this.kindShape[2*kind+1].z?other:0;
          for(let level=0;level<2;level++){
            if(level?far<near*.84:far>near)continue;
            if(!meshes.levels[level].ranges[3*kind+look]||n>=NEARBY)continue;
            key[n]=2*(3*(level*KINDS+kind)+look)+below;place[4*n]=x;place[4*n+1]=y;place[4*n+2]=z;place[4*n+3]=sign*(tile.row*ROW+i+part);n++;
          }
        }
      }
    }
    // Too many for the card: the meshes draw back towards the eye, slowly enough that nobody sees it.
    this.meshReach=Math.min(span.mid,Math.max(20,reach*(close>most?.985:close<.8*most&&reach<span.mid?1.008:1)));
    if(this.meshReach!==reach)this.scene.requestRender();
    order.fill(0);
    for(let i=0;i<n;i++)order[key[i]+1]++;
    for(let k=1;k<order.length;k++)order[k]+=order[k-1];
    const first=order.slice();
    for(let i=0;i<n;i++)meshes.values.set(place.subarray(4*i,4*i+4),4*first[key[i]]++);
    if(n)meshes.nearby.copyFrom({source:{width:256,height:NEARBY/256,arrayBufferView:meshes.values}});
    const commands=meshes.drawn??=[],thin=meshes.thinDrawn??=[],over=meshes.overDrawn??=[];commands.length=thin.length=over.length=0;
    for(let k=0;2*k+2<order.length;k++){
      const from=order[2*k],middle=order[2*k+1],count=order[2*k+2]-from;
      if(!count)continue;
      const own=this.meshCommand(k);
      own.first=from;own.middle=middle;own.command.instanceCount=count;commands.push(own.command);
      if(own.thin){
        own.thin.instanceCount=middle-from;own.over.instanceCount=from+count-middle;
        if(middle>from)thin.push(own.thin);
        if(from+count>middle)over.push(own.over);
      }
    }
    this.stats.meshes=n;
    return commands;
  }
  // The pieces in view, nearest first: [middle of the tile from the eye, first plant, plants, rank, step, share].
  gather(frame){
    const {C}=this,eye=frame.camera.positionWC,planes=frame.cullingVolume.planes,{far,thin}=this.span;
    const e=this.eye;C.Cartesian3.clone(eye,e);
    this.up=C.Ellipsoid.WGS84.geodeticSurfaceNormal(eye,this.up);
    C.Cartesian3.normalize(C.Cartesian3.fromElements(-this.up.y,this.up.x,0,this.east),this.east);
    C.Cartesian3.cross(this.up,this.east,this.north);
    C.Cartesian4.fromElements(0,1,thin,far,this.reach);
    const outside=(x,y,z,r)=>{
      for(let k=0;k<planes.length;k++){const p=planes[k];if(p.x*x+p.y*y+p.z*z+p.w<-r)return true;}
      return false;
    };
    this.outside=outside;
    // Sixty-four rings of distance are order enough.
    const found=this.found??=[],heads=this.heads??=new Int32Array(64),counts=this.counts??=new Int32Array(65);
    let n=0;counts.fill(0);
    const visit=(tile,share)=>{
      if(!tile.count||outside(tile.middle.x,tile.middle.y,tile.middle.z,tile.radius))return;
      const x=tile.middle.x-e.x,y=tile.middle.y-e.y,z=tile.middle.z-e.z,p=tile.pieces;
      for(let k=0;k<PARTS;k++){
        const o=k*6,count=p[o+1];
        if(!count)continue;
        const px=x+p[o+2],py=y+p[o+3],pz=z+p[o+4],r=p[o+5];
        const near=Math.max(0,Math.sqrt(px*px+py*py+pz*pz)-r);
        if(near>far||outside(px+e.x,py+e.y,pz+e.z,r))continue;
        const t=Math.min(1,Math.max(0,(near-thin)/(.65*(far-thin)))),kept=1-.64*t*t*(3-2*t)+.06;
        const ring=Math.min(63,Math.floor(64*Math.sqrt(near/far)));
        const slot=found[n]??={};n++;
        slot.x=x;slot.y=y;slot.z=z;slot.first=tile.row*ROW+p[o];slot.all=count;
        slot.count=Math.min(count,Math.ceil(count*kept));slot.share=share;slot.ring=ring;
        counts[ring+1]+=Math.ceil(slot.count/PIECE);
      }
    };
    for(const tile of this.tiles.values())visit(tile,tile.share*this.shown);
    for(const tile of this.leaving)visit(tile,-tile.share*this.shown);
    for(let k=1;k<=64;k++)counts[k]+=counts[k-1];
    const total=Math.min(this.capacity,counts[64]),a=this.values;let plants=0;
    heads.set(counts.subarray(0,64));
    for(let i=0;i<n;i++){
      const s=found[i];
      for(let done=0;done<s.count;done+=PIECE){
        const at=heads[s.ring]++;
        if(at>=this.capacity)break;
        const o=8*at,some=Math.min(PIECE,s.count-done);
        a[o]=s.x;a[o+1]=s.y;a[o+2]=s.z;a[o+3]=s.first+done;
        a[o+4]=some;a[o+5]=done/s.all;a[o+6]=1/s.all;a[o+7]=s.share;plants+=some;
      }
    }
    this.stats.plants=plants;this.stats.pieces=total;this.stats.tiles=this.tiles.size;
    return total;
  }
  crownProgram(){
    const {C}=this;
    return this.capProgram??=C.ShaderProgram.fromCache({context:this.scene.context,attributeLocations:{corner:0,place:1,part:2},
      vertexShaderSource:new C.ShaderSource({sources:[CAP_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[CAP_FRAGMENT]})});
  }
  // Every crown inside a square of ground, as one command that writes heights above the square's origin.
  caps(view){
    if(this.closed||!this.kit||!this.plants||!this.shown)return [];
    if(!this.array)this.build();
    const {C}=this,{context,origin,half}=view,key=Math.round(half),held=(this.capSets??=new Map());
    let set=held.get(key);
    if(!set){
      const values=new Float32Array(8*(half>1500?2600:1200));
      const buffer=C.Buffer.createVertexBuffer({context,typedArray:values,usage:C.BufferUsage.DYNAMIC_DRAW});
      const eight=(at,offsetInBytes)=>({index:at,vertexBuffer:buffer,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,
        offsetInBytes,strideInBytes:32,instanceDivisor:1});
      set={values,buffer,array:new C.VertexArray({context,indexBuffer:this.quads,attributes:[
        {index:0,vertexBuffer:this.cornerBuffer,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT},eight(1,0),eight(2,16)]})};
      this.crownProgram();
      held.set(key,set);
    }
    const a=set.values,most=a.length/8;let n=0;
    for(const tile of this.tiles.values()){
      if(!tile.count||!tile.sits)continue;
      const x=tile.middle.x-origin.x,y=tile.middle.y-origin.y,z=tile.middle.z-origin.z,p=tile.pieces;
      for(let k=0;k<PARTS;k++){
        const o=6*k,count=p[o+1],px=x+p[o+2],py=y+p[o+3],pz=z+p[o+4],r=p[o+5]+half;
        if(!count||Math.abs(px*view.east.x+py*view.east.y+pz*view.east.z)>r||Math.abs(px*view.north.x+py*view.north.y+pz*view.north.z)>r)continue;
        for(let done=0;done<count&&n<most;done+=PIECE,n++){
          const i=8*n;a[i]=x;a[i+1]=y;a[i+2]=z;a[i+3]=tile.row*ROW+p[o]+done;a[i+4]=Math.min(PIECE,count-done);a[i+5]=0;a[i+6]=0;a[i+7]=1;
        }
      }
    }
    if(!n)return [];
    set.buffer.copyFromArrayView(a.subarray(0,8*n));
    return [new C.DrawCommand({owner:this,vertexArray:set.array,shaderProgram:this.capProgram,primitiveType:C.PrimitiveType.TRIANGLES,
      count:PIECE*6,instanceCount:n,cull:false,renderState:view.renderState,framebuffer:view.framebuffer,pass:C.Pass.OPAQUE,
      uniformMap:{...this.uniforms,u_mapEast:()=>view.east,u_mapNorth:()=>view.north,u_mapUp:()=>view.up,u_mapHalf:()=>half}})];
  }
  // The scene asks for this with every picture, also for one from other eyes.
  update(frame){
    if(this.trial)this.prime(frame);
    if(this.closed||!this.kit||!this.plants||!this.shown||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    if(!this.array)this.build();
    this.followCity(frame);
    const n=this.gather(frame);
    if(!n)return;
    this.instances.copyFromArrayView(this.values.subarray(0,8*n));
    this.C.Cartesian3.clone(this.eye,this.bounds.center);this.bounds.radius=this.span.far;
    if(!this.scene.aerodtShadeField&&this.patch.z>.01){
      if(!this.patches)this.buildPatches();
      this.patches.instanceCount=this.upTo(this.patch.w);
      if(this.patches.instanceCount)frame.commandList.push(this.patches);
    }
    if(this.meshes){
      if(!this.meshes.arrays)this.buildMeshes();
      frame.commandList.push(...this.gatherNear(this.outside));
    }
    this.pictures.instanceCount=n;
    frame.commandList.push(this.pictures);
    // Bare crowns are drawn in this step alone; on a phone nothing else is.
    const bare=this.kindShape.some((k,i)=>i%2&&k.w<.25&&k.z>.5),far=bare?this.span.haze:this.handheld?0:1500;
    this.fringe.instanceCount=far?this.upTo(far):0;
    if(this.fringe.instanceCount)frame.commandList.push(this.fringe);
    if(this.meshes?.thinDrawn)frame.commandList.push(...this.meshes.thinDrawn,...this.meshes.overDrawn);
    this.overs.instanceCount=this.upTo(Math.min(far,OVER_M));
    if(far&&this.overGround()&&this.overs.instanceCount)frame.commandList.push(this.overs);
  }
  // The pieces lie by distance: how many of them are nearer than this.
  upTo(metres){return Math.min(this.stats.pieces,this.counts[Math.min(64,1+Math.floor(64*Math.sqrt(metres/this.span.far)))]);}
  buildPatches(){
    const {C}=this;
    this.patchProgram=C.ShaderProgram.fromCache({context:this.scene.context,attributeLocations:{corner:0,place:1,part:2},
      vertexShaderSource:new C.ShaderSource({sources:[PATCH_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[PATCH_FRAGMENT]})});
    // Straight after the ground, whose depth it reads: houses, trees and aircraft come over it.
    this.patches=C.DrawCommand.shallowClone(this.pictures,new C.DrawCommand());
    this.patches.shaderProgram=this.patchProgram;this.patches.pass=C.Pass.TERRAIN_CLASSIFICATION;
    this.patches.renderState=C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,cull:{enabled:false},blending:C.BlendingState.ALPHA_BLEND});
    const {context}=this.scene;
    this.patches.uniformMap={...this.uniforms,u_ground:()=>context.uniformState.globeDepthTexture??context.defaultTexture};
  }
  isDestroyed(){return Boolean(this.closed);}
  destroy(){
    this.trial=null;
    this.closed=true;
    this.dismiss();
    this.clear();
    delete this.scene.aerodtCover;
    this.scene.aerodtHeightCasters?.delete(this.cast);
    this.cover?.destroy();this.color?.destroy();this.normal?.destroy();
    for(const set of this.capSets?.values()??[])set.array.destroy();
    this.array?.destroy();this.program?.destroy();this.capProgram?.destroy();
    this.fringeProgram?.destroy();this.overProgram?.destroy();this.patchProgram?.destroy();
    for(const p of Object.values(this.next?.made??{}))p?.destroy();
    this.cornerBuffer?.destroy();this.quads?.destroy();
    const {meshes}=this;
    if(meshes){
      for(const part of [...meshes.textures,...meshes.arrays??[],meshes.program,meshes.twigs,meshes.over,meshes.nearby])part?.destroy();
      this.meshes=null;
    }
  }
}

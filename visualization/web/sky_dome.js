// The sky as one picture: volumetric clouds painted a tile at a time, the colour of the open sky, and
// the shadow the clouds throw. The air pass (atmosphere_pass.js) and whatever mirrors the sky only look
// it up (sky_dome_shader.js), so a pixel of sky costs three texture reads however good the clouds are.
//
// Two pictures lie side by side in one texture. While one is shown the other is painted from where the
// eye is by then, and when it is whole the first fades into it. In between the picture is not stuck to
// the screen: every pixel finds the place on the cloud layer it looks at and reads where the painting
// eye saw that place, so clouds near the camera move past faster than those far off.
//
//   [ sky A      | sky B      ]   disc x disc each: the whole sky, zenith in the middle
//   [ shade A, small A, table | shade B, small B ]   shadow map, a blurred little sky for reflections
//
// A sheet is carved from noise alone. Heaps are the clouds of a computed field (cloud_field.js), and have a table of
// their own: the light that reaches every part of the field, painted anew when the sun or the field changes.
//
// Presentation only: the clouds are not an observation and no flight is flown in them.
import {CLOUD_FIELD_M,CLOUD_NOISE,CLOUD_NOISE_SMALL} from './cloud_noise.js';
import {HEAPS_PAINT_GLSL,SHEET_PAINT_GLSL,discHeight} from './cloud_shader.js';
import {HEAP_TABLE,dropField,fieldName,holdField,skinShift} from './cloud_field.js';
import {SKY_COLUMNS,SKY_ROWS,SKY_HEIGHTS,plainTable,skyTableInTurns} from './sky_radiance.js';
import {yieldTerrainWork} from './terrain_work_yield.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {EARTH_RADIUS_M} from './scene_look.js';
import {handheld} from './memory_class.js';
import {HAND_DETAIL} from './detail_grades.js';
import {DISSOLVE_S} from './weather_change.js';
import {FOG_SEA,HEAPS_OVER_GLSL,HEAP_RELIEF,OVER_KEY,OVER_VEIL,SHEET_OVER_GLSL,SHEET_TOP,overPieces,overSide} from './clouds_above.js';

export const DOME_TILE=128;
export const DOME_SMALL=128;          // the sky for reflections
export const DOME_SHADE_M=24576;      // side of the square the shadow map covers
export const TABLE_ROWS=SKY_ROWS+1;   // the last one is the colour distance fades into
// The table is worked out on this side and laid into the picture by a draw: written into it from here, Direct3D
// would first have to fetch a copy of all of it.
const LAY_GLSL=`uniform sampler2D u_skyTable;
in vec2 v_textureCoordinates;
void main(){out_FragColor=texture(u_skyTable,v_textureCoordinates);}`;
// Clouds boil and dissolve: this often a sky that stands still is painted anew, this fast its noise creeps (m/s).
const AGE_S=24,CREEP=[.9,.6],CREEP_WRAP=[122880,43776];
// What a layer of the table of light costs beside a tile of the sky.
const LAYER_COST=.8;
// Rays through a field of heaps are longer on their way than through a sheet, the more so the more cloud there is.
const heapCost=share=>1.5+1.6*Math.min(.5,share);
const FADE_MS=2400,TABLE_FADE_MS=1000*DISSOLVE_S;

// Where everything lies in the texture, in texels.
export function domeLayout(disc,hand=false){
  const shade=hand?256:512;
  return {disc,shade,small:DOME_SMALL,width:disc*2,height:disc+shade,
    sky:slot=>[slot*disc,0],shadeAt:slot=>[slot*disc,disc],smallAt:slot=>[slot*disc+shade,disc],
    table:[shade+DOME_SMALL,disc]};
}
// The tiles of one sky picture that hold any sky at all: corner on the disc (-1..1), the way they lie, and
// what one costs. Near the rim a look runs through many clouds, so there the tiles are quartered: no
// picture has to wait for one of them.
export function domeTiles(disc,tile=DOME_TILE){
  const tiles=[],add=(x,y,size)=>{
    const step=size/disc*2,left=x/disc*2-1,low=y/disc*2-1;
    const nearX=Math.max(left,Math.min(0,left+step)),nearY=Math.max(low,Math.min(0,low+step));
    if(nearX*nearX+nearY*nearY>1.02)return;
    const mx=left+step/2,my=low+step/2,middle=Math.max(1e-6,Math.hypot(mx,my)),rho=Math.min(1,middle);
    if(size===tile&&rho>.42){for(const [i,j] of [[0,0],[1,0],[0,1],[1,1]])add(x+i*size/2,y+j*size/2,size/2);return;}
    const up=discHeight(rho),flat=Math.sqrt(Math.max(0,1-up*up))/middle;
    tiles.push({x,y,size,left,low,step,cost:(size/tile)**2*(rho<.42?1:2),way:[mx*flat,my*flat,up]});
  };
  for(let y=0;y<disc;y+=tile)for(let x=0;x<disc;x+=tile)add(x,y,tile);
  return tiles;
}
// Between two heights of the table the colours are mixed here, not in the shader.
export function tableSlice(height){
  const h=Math.max(0,Number.isFinite(height)?height:0);
  for(let i=1;i<SKY_HEIGHTS.length;i++)if(h<=SKY_HEIGHTS[i])
    return i-1+(h-SKY_HEIGHTS[i-1])/(SKY_HEIGHTS[i]-SKY_HEIGHTS[i-1]);
  return SKY_HEIGHTS.length-1;
}
// The map and the field of heaps both go on here as they began.
const PAINT_M=2*CLOUD_FIELD_M;
const wrap=value=>((value%PAINT_M)+PAINT_M)%PAINT_M;
const smooth=t=>{const x=Math.max(0,Math.min(1,t));return x*x*(3-2*x);};

// Keep a new lighting table independent of the much longer one-off noise
// calculation when the device has spare cores. Retire that worker on reply.
const lane=()=>({waiting:new Map(),worker:null,failed:false});
const lighting=lane(),noiseLane=lane();
let serial=0;
function ask(message){
  const nav=globalThis.navigator;
  const queue=message.noise&&nav?.hardwareConcurrency>=6&&(nav.deviceMemory??8)>=4?noiseLane:lighting;
  const {waiting}=queue;
  return new Promise((resolve,reject)=>{
    if(queue.failed||typeof Worker!=='function'){reject(new Error('no worker'));return;}
    const retire=()=>{queue.worker?.terminate();queue.worker=null;};
    if(!queue.worker){
      try{queue.worker=new Worker(new URL('./cloud_noise_worker.js',import.meta.url),{type:'module'});}
      catch(error){queue.failed=true;reject(error);return;}
      queue.worker.onmessage=({data})=>{
        waiting.get(data.id)?.resolve(data);waiting.delete(data.id);
        if(queue===noiseLane&&!waiting.size)retire();
      };
      queue.worker.onerror=queue.worker.onmessageerror=()=>{
        queue.failed=true;retire();
        for(const {reject:give} of waiting.values())give(new Error('worker failed'));
        waiting.clear();
      };
    }
    const id=++serial;waiting.set(id,{resolve,reject});
    try{queue.worker.postMessage({id,...message});}
    catch(error){waiting.delete(id);if(!waiting.size)retire();reject(error);}
  });
}
const noises=new Map();
const loadNoise=small=>{
  if(!noises.has(small))noises.set(small,ask({noise:small?CLOUD_NOISE_SMALL:CLOUD_NOISE}));
  return noises.get(small);
};
const tables=new Map();
export const tableKey=look=>[look.sunElevation,look.visibility,look.overcast,look.depth].map(v=>+(v??0).toFixed(4)).join('|');
function loadTable(look){
  const key=tableKey(look);
  if(!tables.has(key)){
    if(tables.size>24)tables.delete(tables.keys().next().value);
    // Without a worker the table costs this page some 50 ms, once a look. Clouds are left out then.
    tables.set(key,ask({table:look}).catch(()=>skyTableInTurns(look,yieldTerrainWork)));
  }
  return tables.get(key);
}

// ---- the grain, one set of textures for a drawing context ---------------------------------------
const grains=new WeakMap();
function grainOf(C,scene,small,read){
  const context=scene.context;let entry=grains.get(context);
  if(!entry){
    entry={users:0,ready:false,gone:false};grains.set(context,entry);
    read(small).then(made=>{
      if(entry.gone)return;
      const {REPEAT}=C.TextureWrap,{LINEAR,LINEAR_MIPMAP_LINEAR}=C.TextureMinificationFilter;
      const cube=(bytes,size,minificationFilter)=>new C.Texture3D({context,width:size,height:size,depth:size,flipY:false,
        pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
        source:{width:size,height:size,depth:size,arrayBufferView:bytes},
        sampler:new C.Sampler({wrapS:REPEAT,wrapT:REPEAT,wrapR:REPEAT,minificationFilter,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      entry.shape=cube(made.shape,made.size.shape,LINEAR_MIPMAP_LINEAR);entry.shape.generateMipmap();
      entry.detail=cube(made.detail,made.size.detail,LINEAR_MIPMAP_LINEAR);entry.detail.generateMipmap();
      entry.map=new C.Texture({context,width:made.size.map,height:made.size.map,flipY:false,
        pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
        source:{width:made.size.map,height:made.size.map,arrayBufferView:made.map},
        sampler:new C.Sampler({wrapS:REPEAT,wrapT:REPEAT,minificationFilter:LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      entry.map.generateMipmap();
      entry.ready=true;
      scene.requestRender?.();
    }).catch(()=>{});   // the open sky and the haze stand without clouds
  }
  entry.users++;
  return entry;
}
function dropGrain(context,entry){
  if(!entry||--entry.users>0)return;
  entry.gone=true;grains.delete(context);
  for(const name of ['shape','detail','map'])entry[name]?.destroy();
}

export class SkyDome{
  constructor(C,scene,{small=handheld(),noise=loadNoise,table=loadTable,field}={}){
    Object.assign(this,{C,scene,small,readNoise:noise,readTable:table,readField:field,aerodtName:'SkyDome'});
    const c3=()=>new C.Cartesian3(),c4=()=>new C.Cartesian4();
    this.values={wayA:c4(),wayB:c4(),shell:c4(),light:c4(),size:new C.Cartesian4(1,1,1,1),lit:c3(),shade:c3(),tint:new C.Cartesian4(1,1,1,1),
      over:new C.Cartesian4(0,0,1,0),overSpan:c4(),overDeck:c4(),overOpen:c4(),overSun:c4()};
    const v=this.values;
    this.uniforms={u_skyDome:()=>this.texture??scene.context?.defaultTexture,u_domeWayA:()=>v.wayA,u_domeWayB:()=>v.wayB,
      u_domeShell:()=>v.shell,u_domeLight:()=>v.light,u_domeSize:()=>v.size,u_skyLit:()=>v.lit,u_skyShade:()=>v.shade,u_airTint:()=>v.tint};
    // Read by a program that draws the map from far above (overview_air.js) and by no other.
    this.overUniforms={u_over:()=>v.over,u_overSpan:()=>v.overSpan,u_overDeck:()=>v.overDeck,u_overOpen:()=>v.overOpen,u_overSun:()=>v.overSun};
    this.slots=[{eye:null},{eye:null}];
    this.show=-1;this.fade=null;this.job=null;this.tableFade=null;this.wanted=null;this.commands={};
  }
  // The look the sky should have (scene_look.js lookParameters) and how many texels across a sky picture is.
  look(p,disc){
    const size=this.small?Math.min(disc,HAND_DETAIL.high.sky.picture):disc;
    if(this.layout?.disc!==size){
      this.clearPicture();
      const l=this.layout=domeLayout(size,this.small),s=this.values.size;this.tiles=domeTiles(size);
      s.x=1/l.width;s.y=1/l.height;s.z=l.disc;s.w=l.shade;
    }
    const c=p.cloud,light=p.tones.daylight>.01?p.sun:p.light;
    this.parameters=p;
    const turn=this.turn();
    this.fieldName=c.form==='heaps'&&c.share>0?fieldName(c.share,turn):null;this.shift=turn%16*7680;
    this.deckKey=[c.form,this.fieldName,c.share,c.near??0,c.base,c.thickness,c.droplets,c.knobs,c.rags,c.ice,light.azimuth,light.elevation].join('|');
    this.lightVector=light.vector;
    const asked={sunElevation:p.sun.elevation,visibility:p.haze.visibility,overcast:p.overcast,depth:p.cloud.depth},key=tableKey(asked);
    if(this.wanted===key)return;
    this.wanted=key;
    this.tableFade??={from:null,to:plainTable(p.tones),start:null};
    // A drag can produce many more lighting tables than the worker can paint. Keep only the latest request.
    if(this.reading){this.nextTable={asked,key};return;}
    this.paintTable(asked,key);
  }
  paintTable(asked,key){
    this.reading=true;
    this.readTable(asked).then(made=>{
      if(this.wanted!==key||this.gone)return;
      const from=this.tableNow();
      this.tableFade={from,to:made,start:null};
      this.scene.requestRender?.();
    }).catch(()=>{}).finally(()=>{
      this.reading=false;
      const next=this.nextTable;
      this.nextTable=null;
      if(next&&next.key===this.wanted&&next.key!==key&&!this.gone)this.paintTable(next.asked,next.key);
    });
  }
  // The same cloud field through the day. An hour changes only the light.
  turn(){return Math.floor(Date.now()/86400000)+1;}
  // The table as it stands at this moment of a change, or null before the first.
  tableNow(){
    const {tableFade:f}=this;
    if(!f)return null;
    if(!f.from||f.share>=1)return f.to;
    const t=f.share??0,blend=(a,b)=>a.map((v,i)=>v+(b[i]-v)*t);
    const pixels=new Uint8Array(f.to.pixels.length),a=f.from.pixels,b=f.to.pixels;
    for(let i=0;i<pixels.length;i++)pixels[i]=a[i]+(b[i]-a[i])*t+.5;
    return {pixels,lit:blend(f.from.lit,f.to.lit),shade:blend(f.from.shade,f.to.shade),tint:blend(f.from.tint,f.to.tint)};
  }
  get ready(){return Boolean(this.texture&&this.tableOf);}
  get painting(){return Boolean(this.job||this.fade);}
  prepare(){
    const {C,scene,layout}=this,{context}=scene;
    if(this.texture||!layout||!context||!C.Texture||!C.Framebuffer)return Boolean(this.texture);
    this.texture=new C.Texture({context,width:layout.width,height:layout.height,pixelFormat:C.PixelFormat.RGBA,
      pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false,
      sampler:new C.Sampler({wrapS:C.TextureWrap.CLAMP_TO_EDGE,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
        minificationFilter:C.TextureMinificationFilter.LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
    this.table=new C.Texture({context,width:SKY_COLUMNS,height:TABLE_ROWS,pixelFormat:C.PixelFormat.RGBA,
      pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false,
      sampler:new C.Sampler({wrapS:C.TextureWrap.CLAMP_TO_EDGE,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
        minificationFilter:C.TextureMinificationFilter.NEAREST,magnificationFilter:C.TextureMagnificationFilter.NEAREST})});
    this.board=new C.Framebuffer({context,colorTextures:[this.texture],destroyAttachments:false});this.bound=true;
    this.passes=this.passesFor(this.board);
    return true;
  }
  // Two, by turns: the engine sets a viewport anew only when it is handed another pass state.
  passesFor(framebuffer){
    return [0,1].map(()=>({context:this.scene.context,framebuffer,blendingEnabled:false,scissorTest:undefined,
      viewport:new this.C.BoundingRectangle()}));
  }
  // Where the light on the heaps is worked out. A sky without heaps has none.
  prepareSunlight(){
    if(this.sunlight)return;
    const {C}=this,{context}=this.scene,{tile,layers,columns}=HEAP_TABLE;
    this.sunlight=new C.Texture({context,width:tile*columns,height:tile*layers/columns,pixelFormat:C.PixelFormat.RGBA,
      pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false,
      sampler:new C.Sampler({wrapS:C.TextureWrap.CLAMP_TO_EDGE,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
        minificationFilter:C.TextureMinificationFilter.LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
    this.sunBoard=new C.Framebuffer({context,colorTextures:[this.sunlight],destroyAttachments:false});this.bound=true;
    this.sunPasses=this.passesFor(this.sunBoard);this.sunKey=null;
  }
  // The field the look asks for, held as long as it does. What was painted from another stays as it is.
  chooseField(){
    const name=this.fieldName;
    if((this.field?.name??null)===name)return;
    dropField(this.scene.context,this.field);this.sunKey=null;
    if(this.job)this.job=null;
    this.field=name?holdField(this.C,this.scene,name,this.readField):null;
  }
  // What draws onto the picture, linked beside the frame: null until it is.
  brushFor(name,source,uniformMap){
    const {C,scene}=this,held=this.commands[name]??={source:new C.ShaderSource({sources:[source]})};
    if(held.command)return held.command;
    if(held.link===undefined)held.link=prelinkViewport(C,scene,held.source);
    if(held.link&&!held.link.warm()){scene.requestRender?.();return null;}
    held.command=scene.context.createViewportQuadCommand(held.source,{owner:this,uniformMap,
      renderState:C.RenderState.fromCache({depthTest:{enabled:false},depthMask:false,blending:{enabled:false}})});
    held.link?.release();held.link=null;
    return held.command;
  }
  // Once a frame, before the scene is drawn. `eye`: metres east and north on the cloud field and height;
  // `ahead`: the way the camera looks, east, north and up; `under`: how much of the deck a camera that high gets;
  // `look`: the numbers on screen, which during a change are still on their way to those asked for; `age`: seconds
  // of weather so far, which stand still while the flight is paused; `over`: how much of the view from far above the deck a
  // camera that high gets, `opening`: where the clouds leave a gap then (clouds_above.js).
  update(now,eye,ahead,{under=1,budget=1,look=this.parameters,age=0,over=0,opening=null}={}){
    if(!this.parameters||!this.prepare())return;
    this.uploadTable(now,eye.h);
    if(C3D(this.C)){
      this.grain??=grainOf(this.C,this.scene,this.small,this.readNoise);
      this.chooseField();
    }
    this.schedule(eye,under,age,over);
    if(this.job)this.paint(this.job,ahead,this.job.urgent?budget*4:budget);
    this.advance(now);
    this.bind(eye,under,look,over,opening);
    this.letGo();
    if(this.job||this.fade||this.tableFade?.share<1)this.scene.requestRender?.();
  }
  // The engine binds a picture only when it believes that another one is bound, and making a framebuffer (the sun's
  // shadows do, some time after the page has opened) unbinds the one in place behind its back. With ours left bound, the
  // next pieces went nowhere: a wedge without clouds in front of the camera (2026-12-30).
  letGo(){
    if(this.bound)this.scene.context.endFrame?.();
    this.bound=false;
  }
  uploadTable(now,height){
    const f=this.tableFade;
    if(!f)return;
    f.start??=now;
    const share=f.from?smooth((now-f.start)/TABLE_FADE_MS):1,slice=Math.round(tableSlice(height)*400)/400;
    if(f.share===share&&this.slice===slice&&this.tableOf===f.to)return;
    const lay=this.brushFor('lay',LAY_GLSL,{u_skyTable:()=>this.table});
    if(!lay)return;
    f.share=share;this.slice=slice;this.tableOf=f.to;
    const made=this.tableNow();
    if(share>=1)f.from=null;
    const row=SKY_COLUMNS*4,size=row*SKY_ROWS,low=Math.min(SKY_HEIGHTS.length-1,Math.floor(slice)),high=Math.min(SKY_HEIGHTS.length-1,low+1),t=slice-low;
    const bytes=this.bytes??=new Uint8ClampedArray(row*TABLE_ROWS),{pixels}=made,last=pixels.length-row;
    for(let i=0;i<size;i++)bytes[i]=pixels[low*size+i]*(1-t)+pixels[high*size+i]*t;
    // Distance fades into the horizon as it is seen from this height, or far hills would stand off the sky.
    for(let i=0;i<row;i++)bytes[size+i]=bytes[row+i]+pixels[last+i]-pixels[row+i];
    this.table.copyFrom({source:{width:SKY_COLUMNS,height:TABLE_ROWS,arrayBufferView:new Uint8Array(bytes.buffer)}});
    this.draw(...this.layout.table,SKY_COLUMNS,TABLE_ROWS,lay);
    const v=this.values;
    for(const [target,from] of [[v.lit,made.lit],[v.shade,made.shade],[v.tint,made.tint]]){[target.x,target.y,target.z]=from;}
    // For those who want one colour of the horizon: across the sun and towards it.
    const at=column=>[0,1,2].map(n=>bytes[size+column*4+n]/255);
    this.horizon=at(Math.round(.707*(SKY_COLUMNS-1)));this.towardSun=at(3);
  }
  schedule(eye,under,age,over=0){
    over=over>0&&this.parameters.cloud.share>0&&this.parameters.cloud.droplets>OVER_VEIL[0];
    const key=over?this.deckKey+OVER_KEY:this.deckKey;
    // Undoing a choice needs no painting: reverse the blend between the same complete pictures.
    const fade=this.fade;
    if(fade&&this.slots[fade.from]?.key===key&&this.slots[this.show].key!==key){
      this.show=fade.from;
      [fade.from,fade.to]=[fade.to,fade.from];
      fade.elapsed=fade.length-fade.elapsed;
    }
    if(this.job){
      // A new look, or an eye that was put somewhere else: what is half painted is of no use.
      if(this.job.key===key&&(over||Math.hypot(eye.x-this.job.eye.x,eye.y-this.job.eye.y)<4000))return;
      this.job=null;
    }
    if(!this.grain?.ready||this.field&&!this.field.ready||!this.program(over))return;
    const shown=this.show<0?null:this.slots[this.show];
    const stale=!shown||shown.key!==key;
    if(!stale){
      if(this.fade||under<=0||over)return;
      const moved=Math.hypot(eye.x-shown.eye.x,eye.y-shown.eye.y)+2*Math.abs(eye.h-shown.eye.h);
      if(moved<(this.small?320:200)&&age-shown.age<(this.small?2:1)*AGE_S)return;
      if(moved>4000&&this.show>=0)this.urgentMove=true;
    }
    // While two pictures are fading, neither is free.
    if(this.fade)return;
    const slot=this.show===0?1:0;
    this.job={slot,key,eye:{...eye},urgent:stale||this.urgentMove===true,first:!shown,over,
      deck:this.deck(),left:over?overPieces(this.layout,slot,overSide(this.parameters.cloud.form)):[...this.tiles],extras:over?[]:['shade','small'],
      layers:[],age,weight:this.field?heapCost(this.parameters.cloud.share):1};
    this.urgentMove=false;
    if(this.field){
      this.prepareSunlight();
      const {deck}=this.job,key=[this.field.name,...deck.numbers,deck.grain[0],...deck.light].join('|');
      if(this.sunKey!==key)this.job.layers=Array.from({length:HEAP_TABLE.layers},(_,k)=>k);
      this.job.sunKey=key;
    }
  }
  deck(){
    const {cloud:c}=this.parameters,{field}=this;
    return {numbers:[field?skinShift(field.rims,c.share):c.share,c.base,field?.tops??c.thickness,field?c.near??0:0],
      grain:[c.share>0?c.droplets:0,c.knobs,c.rags,c.ice],light:this.lightVector,
      shell:c.base+(field?field.tops*.35:c.thickness*.12)};
  }
  // What the heaps about the eye are drawn from (low_clouds.js): the field, the light and the noise of the painted ones, so
  // that near and far are one sky. Null until all of it is there.
  get heaps(){
    const {field,grain,sunlight,shift,sunKey}=this;
    if(!field?.ready||!grain?.ready||!sunlight||!sunKey||!(this.parameters.cloud.near>0))return null;
    if(this.near?.key!==this.deckKey)this.near={key:this.deckKey,name:field.name,detail:grain.detail,sunlight,shift,deck:this.deck()};
    return this.near;
  }
  // Where an eye stands in a field moved by `shift`, and how far the noise on it has crept.
  heapPlace(eye,age,shift=this.shift){return {x:wrap(eye.x+shift),y:wrap(eye.y),creep:CREEP.map((speed,i)=>age*speed%CREEP_WRAP[i])};}
  // The program for the look, null until it is linked: a sky without clouds, or the one before.
  program(over=false){
    const {C}=this,u=this.brush??={part:new C.Cartesian4(),eye:new C.Cartesian4(),sun:new C.Cartesian4(),deck:new C.Cartesian4(),
      grain:new C.Cartesian4(),age:new C.Cartesian2()};
    const both={u_cloudDetail:()=>this.grain.detail,u_cloudMap:()=>this.grain.map,
      u_paintPart:()=>u.part,u_paintEye:()=>u.eye,u_paintSun:()=>u.sun,u_deck:()=>u.deck,u_grain:()=>u.grain,u_age:()=>u.age};
    // While the table itself is painted nothing may read it.
    return this.field?this.brushFor(over?'heapsOver':'heaps',over?HEAPS_OVER_GLSL:HEAPS_PAINT_GLSL,{...both,u_heapField:()=>this.field.texture,
        u_heapSun:()=>u.sun.w===2?this.scene.context.defaultTexture:this.sunlight})
      :this.brushFor(over?'sheetOver':'sheet',over?SHEET_OVER_GLSL:SHEET_PAINT_GLSL,{...both,u_cloudShape:()=>this.grain.shape});
  }
  paint(job,ahead,count){
    const {layout,brush:u}=this,{eye,deck}=job,set=(target,...n)=>{[target.x,target.y,target.z,target.w]=n;};
    set(u.deck,...deck.numbers);set(u.grain,...deck.grain);
    [u.age.x,u.age.y]=CREEP.map((speed,i)=>job.age*speed%CREEP_WRAP[i]);
    const [east,north,up]=deck.light;
    // Reckoned in double precision here: far from the origin the shader's own numbers are too coarse.
    const x=wrap(eye.x+this.shift),y=wrap(eye.y),brush=this.program(job.over),{side,tile:lap,columns}=HEAP_TABLE;
    for(let spent=0;spent<count;){
      if(job.layers.length){
        const k=job.layers.shift();
        set(u.sun,east,north,up,2);set(u.eye,x,y,eye.h,0);set(u.part,k,0,side,side);
        this.draw(k%columns*lap,Math.floor(k/columns)*lap,lap,lap,brush,this.sunPasses);
        if(!job.layers.length)this.sunKey=job.sunKey;
        spent+=LAYER_COST;
        continue;
      }
      if(job.over){
        const p=job.left.shift();
        if(!p)break;
        set(u.sun,east,north,up,3);set(u.eye,0,0,eye.h,p.grain);set(u.part,p.left,p.low,p.step,p.step);
        this.draw(p.x,p.y,p.size,p.size,brush);
        spent+=p.cost*job.weight;
        continue;
      }
      const extra=job.extras.shift();
      if(extra)spent++;
      if(extra==='shade'){
        const half=DOME_SHADE_M/2;
        set(u.sun,east,north,up,1);set(u.eye,x,y,eye.h,0);set(u.part,x-half,y-half,DOME_SHADE_M,DOME_SHADE_M);
        this.draw(...layout.shadeAt(job.slot),layout.shade,layout.shade,brush);
      }else if(extra==='small'){
        set(u.sun,east,north,up,0);set(u.eye,x,y,eye.h,1/(layout.small*.35));set(u.part,-1,-1,2,2);
        this.draw(...layout.smallAt(job.slot),layout.small,layout.small,brush);
      }else{
        // What the camera looks at comes first.
        let best=-1,most=-Infinity;
        for(let i=0;i<job.left.length;i++){
          const {way}=job.left[i],d=way[0]*ahead[0]+way[1]*ahead[1]+way[2]*ahead[2];
          if(d>most){most=d;best=i;}
        }
        if(best<0)break;
        const tile=job.left[best];
        job.left[best]=job.left[job.left.length-1];job.left.pop();
        const [ox,oy]=layout.sky(job.slot);
        set(u.sun,east,north,up,0);set(u.eye,x,y,eye.h,1/(layout.disc*.35));set(u.part,tile.left,tile.low,tile.step,tile.step);
        this.draw(ox+tile.x,oy+tile.y,tile.size,tile.size,brush);
        spent+=tile.cost*job.weight;
      }
    }
  }
  draw(x,y,width,height,command,passes=this.passes){
    const pass=passes.reverse()[0],{viewport}=pass;
    viewport.x=x;viewport.y=y;viewport.width=width;viewport.height=height;
    command.execute(this.scene.context,pass);this.bound=true;
  }
  advance(now){
    const {job}=this;
    if(job&&!job.left.length&&!job.extras.length&&!job.layers.length){
      this.slots[job.slot]={eye:job.eye,key:job.key,age:job.age,shell:job.deck.shell,light:job.deck.light,over:job.over,lie:job.over?this.overLie(this.parameters.cloud):null};
      this.fade={to:job.slot,from:this.show,at:now,elapsed:0,length:job.urgent?TABLE_FADE_MS:FADE_MS,share:0};
      this.show=job.slot;this.job=null;
    }
    if(this.fade){
      const f=this.fade;
      f.elapsed+=Math.min(90,Math.max(0,now-f.at));f.at=now;
      f.share=smooth(f.elapsed/f.length);
      if(f.share>=1)this.finishFade();
    }
  }
  finishFade(){this.fade=null;}
  // What depends on where the eye is: also called for the second picture of a scene (SceneAtmosphere.bindView).
  bind(eye,under,look=this.parameters,over=0,opening=null){
    const {values:v,slots,show,fade}=this,weight=slot=>slot===show?(fade?fade.share:1):fade&&fade.from===slot?1-fade.share:0;
    for(const [slot,way] of [[0,v.wayA],[1,v.wayB]]){
      const from=slots[slot],w=from.eye&&under>0&&!from.over?weight(slot):0;
      way.w=w;
      if(!w)continue;
      way.x=eye.x-from.eye.x;way.y=eye.y-from.eye.y;way.z=eye.h-from.eye.h;
      if(slot)v.shell.y=from.shell;else v.shell.x=from.shell;
    }
    // Let the last wisps and their shadows vanish together even while a new volume is being painted.
    const visible=smooth((look.cloud.coverage??1)/.12);
    v.shell.z=-Math.sqrt(2*Math.max(eye.h,0)/EARTH_RADIUS_M);v.shell.w=under*visible;v.tint.w=look.cloud.air??1;
    const target=slots[show]?.light??this.lightVector,old=slots[fade?.from]?.light;
    const s=old?old.map((value,i)=>value+(target[i]-value)*fade.share):target;
    if(s){
      const up=Math.max(s[2],.1),p=look,c=p.cloud;
      v.light.x=s[0]/up;v.light.y=s[1]/up;
      v.light.z=c.share>0&&p.tones.daylight>.01?c.shadow*under*visible*Math.min(1,s[2]/.12):0;
      v.light.w=c.form==='sheet'?Math.max(.12,1-c.share):1-c.share*.9;
    }
    this.bindOver(eye,look,over*visible,opening,weight,s);
  }
  // How a deck seen from above lies: side of its square, floor and height.
  overLie(c){
    const fog=c.low?.fog??0;
    return {side:overSide(c.form),floor:c.base+(FOG_SEA.floor-c.base)*fog,high:(this.field?this.field.tops*HEAP_RELIEF:c.thickness*SHEET_TOP)*(1-fog)+FOG_SEA.high*fog};
  }
  // The same for the deck seen from above.
  bindOver(eye,look,share,opening,weight,sun){
    const {over:o,overDeck:d,overOpen:gap,overSun:l}=this.values,c=look.cloud,fog=c.low?.fog??0;
    // A veil that hides nothing from below is not a deck from above.
    o.w=opening?share*smooth((c.droplets-OVER_VEIL[0])/(OVER_VEIL[1]-OVER_VEIL[0])):0;
    if(!(o.w>0))return;
    const part=slot=>this.slots[slot].over?weight(slot):0;
    const {slots,show,fade}=this,now=slots[show]?.lie??this.overLie(c),old=fade?slots[fade.from]?.lie:null,done=fade?.share??1;
    let {side,floor,high}=now;
    if(old){
      floor=old.floor+(floor-old.floor)*done;high=old.high+(high-old.high)*done;
      side=old.side+(side-old.side)*done;
    }
    // The volumes have different periods. Sample each in its own coordinates while
    // blending their vertical extents. Both fit in four sheet widths.
    this.values.overSpan.x=slots[0].lie?.side??side;
    this.values.overSpan.y=slots[1].lie?.side??side;
    this.values.overSpan.z=this.small||this.parameters.quality?.skyTiles===1?0:1;   // small far clouds without steps, where there is time for it
    const lap=8*4*CLOUD_FIELD_M;
    o.x=((eye.x+this.shift)%lap+lap)%lap;o.y=(eye.y%lap+lap)%lap;o.z=side;
    d.x=floor;d.y=high;d.z=part(0);d.w=part(1);
    gap.x=opening.x;gap.y=opening.y;gap.z=(1+.4*fog)/opening.east;gap.w=(1+.4*fog)/opening.north;
    l.x=1-.15*fog;l.w=Math.max(0,c.depth??0);l.y=Math.min(1,c.share);
    l.z=sun&&look.tones.daylight>.01?Math.min(1,1.35*c.shadow)*Math.min(1,Math.max(0,sun[2])/.12):0;
  }
  clearPicture(){
    for(const {command,link} of Object.values(this.commands)){command?.shaderProgram?.destroy?.();link?.release?.();}
    for(const held of [this.board,this.texture,this.table,this.sunBoard,this.sunlight])held?.destroy();
    this.commands={};this.board=this.texture=this.table=this.sunBoard=this.sunlight=this.sunKey=null;
    this.slots=[{eye:null},{eye:null}];this.show=-1;this.fade=this.job=null;this.tableOf=null;
  }
  clear(){
    this.clearPicture();this.near=null;
    dropGrain(this.scene.context,this.grain);dropField(this.scene.context,this.field);this.grain=this.field=null;
    this.layout=null;this.tableFade=null;this.wanted=null;this.nextTable=null;this.parameters=null;this.horizon=null;
  }
}
const C3D=C=>Boolean(C.Texture3D&&C.ShaderSource&&C.RenderState&&C.BoundingRectangle);

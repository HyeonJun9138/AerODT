// The UAM atmosphere reads the atlas at the depth of the visible surface,
// including raised bridge decks. Only a realistic UAM scene
// after dusk in a covered area owns a web worker and one 32 MiB texture.
import {LIGHT_SPAN,lightBlocks} from './road_light_paths.js';
import {RoadPavement} from './road_pavement.js';
import {StreetFixtures} from './street_fixtures.js';
import {patchesAround,STREET_INNER,STREET_LEVELS} from './night_road_raster.js';
import {DISTRICT_CEILING_M,FarLights} from './far_lights.js';
import {OVERVIEW_HEIGHTS} from './overview_share.js';

export function streetNight(parameters){
  const day=parameters?.tones?.daylight;
  if(parameters?.look?.style!=='realistic'||!Number.isFinite(day))return 0;
  // A little indoor light while the sun is low. No day-time points.
  const night=Math.max(0,Math.min(1,(1-day)*1.6));
  return night*(2-night);
}
// Up to here the lamps of a land are drawn (atmosphere_pass.js ATMOSPHERE_FADE_HEIGHTS).
const NIGHT_CEILING_M=900000;
export function regionAt(longitude,latitude,height=0){
  // From high above the land is seen as far as the eye goes, and each region has a map of all of it (far_lights.js).
  if(height>OVERVIEW_HEIGHTS[0])return longitude>128.2&&latitude<36.7?'ulsan':'capital';
  // A margin outside each asset for oblique views at the edge.
  if(longitude>=126.31&&longitude<=127.39&&latitude>=37.30&&latitude<=37.8)return 'capital';
  if(longitude>=128.91&&longitude<=129.61&&latitude>=35.29&&latitude<=35.78)return 'ulsan';
  return null;
}
function streetUniforms(C){
  return {streetEast:new C.Cartesian3(),streetNorth:new C.Cartesian3(),streetEye:new C.Cartesian3(),
    streetReady:new C.Cartesian3(),streetField:new C.Cartesian3(),streetLevels:new C.Cartesian3(),
    riverEast:new C.Cartesian3(),riverNorth:new C.Cartesian3()};
}
const creditHtml='<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap</a>';
// Daylight silhouettes and night roads can overlap. Cesium identifies a
// credit by its HTML and removeStaticCredit cannot count these owners.
const mapCredits=new WeakMap();
export function claimMapCredit(C,scene){
  const display=scene.frameState?.creditDisplay;
  if(!C.Credit||!display?.addStaticCredit)return;
  let entry=mapCredits.get(display);
  if(!entry){
    entry={credit:new C.Credit(creditHtml,true),owners:0};
    display.addStaticCredit(entry.credit);mapCredits.set(display,entry);
  }
  entry.owners++;
  let held=true;
  return ()=>{
    if(!held)return;
    held=false;
    if(!--entry.owners){
      display.removeStaticCredit?.(entry.credit);mapCredits.delete(display);
    }
  };
}
const span=level=>STREET_LEVELS[level].scale*STREET_INNER;
const nearSpan=span('near'),districtSpan=span('district');

export class NightRoads{
  constructor(C,viewer,{
    still=false,
    createWorker=()=>new Worker(new URL('./night_road_worker.js',import.meta.url),{type:'module'}),
    createDay=image=>new C.Texture({context:viewer.scene.context,source:image,flipY:false,preMultiplyAlpha:false}),
    createTexture=()=>new C.Texture({context:viewer.scene.context,width:2048,height:4096,flipY:false,preMultiplyAlpha:false}),
  }={}){
    Object.assign(this,{C,viewer,still,createWorker,createTexture,createDay});
    this.uniforms=streetUniforms(C);
    this.level=0;this.offset=new C.Cartesian3();
    this.loaded=new Set();
    this.far=new FarLights(viewer.scene);
    this.fixtures=new StreetFixtures(C,viewer.scene);
    this.pavement=new RoadPavement(C,viewer,()=>claimMapCredit(C,viewer.scene));
  }
  stageUniforms(){
    const u=this.uniforms;
    const none={x:0,y:0,z:0,w:0},middle={x:0,y:0,z:0},own=()=>this.ownField;
    return {u_ownFieldAlong:()=>own()?.along??none,u_ownFieldSide:()=>own()?.side??none,
      u_ownFieldMiddle:()=>{
        const at=own()?.middle,eye=this.viewer.camera.positionWC;
        if(at){middle.x=at.x-eye.x;middle.y=at.y-eye.y;middle.z=at.z-eye.z;}
        return middle;
      },...this.pavement.uniforms,u_carRange:()=>this.carRange??0,u_streetMotion:()=>this.still?0:1,u_streetEast:()=>u.streetEast,u_streetNorth:()=>u.streetNorth,u_streetEye:()=>u.streetEye,
      u_streetField:()=>u.streetField,u_streetLevels:()=>u.streetLevels,
      u_streetRiverEast:()=>u.riverEast,u_streetRiverNorth:()=>u.riverNorth,
      u_streetReady:()=>u.streetReady,u_streetAtlas:()=>this.texture??this.dayImage??this.viewer.scene.context.defaultTexture};
  }
  setLight(parameters){
    this.realistic=parameters?.look?.style==='realistic';
    if(!this.realistic)this.pavement.clear();
    const next=streetNight(parameters);
    if(!this.realistic||Boolean(this.level)!==Boolean(next))this.release();
    this.level=next;
    this.fixtures.air=parameters?.haze?.extinction??0;
  }
  request(region){
    const {viewer,C}=this;
    this.region=region;
    const worker=this.worker=this.createWorker();
    worker.onerror=event=>{
      event.preventDefault?.();
      if(this.worker===worker)this.fail();
    };
    worker.onmessage=({data})=>{
      if(this.worker!==worker)return;
      if(data.error){this.fail();return;}
      if(data.ready){
        const {longitude,latitude}=data;
        if(regionAt(longitude,latitude)!==this.region){this.fail();return;}
        this.origin=C.Cartesian3.fromDegrees(longitude,latitude,0);
        const frame=C.Transforms.eastNorthUpToFixedFrame(this.origin);
        this.east=new C.Cartesian3(frame[0],frame[1],frame[2]);
        this.north=new C.Cartesian3(frame[4],frame[5],frame[6]);
      }else if(this.pending?.id===data.id){
        this.result=data.pixels;
        this.heads=data.fixtures;
      }
      viewer.scene.requestRender();
    };
    worker.postMessage({region});
  }
  fail(){
    const failed=this.region;
    this.release();
    this.failed=failed;
  }
  release(){
    this.worker?.terminate();this.worker=null;
    const u=this.uniforms;
    u.streetEye.z=u.streetField.z=0;this.riverImage=null;
    u.streetReady.x=u.streetReady.y=u.streetReady.z=0;
    this.far.clear();
    // The stage only borrows this texture via a callback.
    this.texture?.destroy();
    this.texture=null;this.litAt=null;
    this.clearDay();
    this.releaseCredit?.();this.releaseCredit=null;
    this.origin=this.region=this.failed=this.pending=this.result=this.patches=null;
    this.loaded.clear();
    this.heads=this.blockedImage=null;
    this.fixtures.clear();
  }
  wanted(x,y,altitude){
    const near=altitude<2400,district=altitude<DISTRICT_CEILING_M,paths=altitude<1320;
    const wx=paths?Math.round(x/LIGHT_SPAN):null,wy=paths?Math.round(y/LIGHT_SPAN):null;
    const cellX=Math.floor(x/(near?nearSpan:districtSpan)),cellY=Math.floor(y/(near?nearSpan:districtSpan));
    if(this.patches&&this.wx===wx&&this.wy===wy&&this.x===cellX&&this.y===cellY&&this.near===near&&this.district===district)return;
    this.wx=wx;this.wy=wy;
    this.near=near;this.district=district;this.x=cellX;this.y=cellY;
    this.patches=patchesAround(x,y).filter(p=>p.level==='city'||(p.level==='near'?near:district));
    if(paths)this.patches.push(...lightBlocks(x,y));
    // The nearest block of each resolution first. No old section of Seoul
    // may be sampled again when its toroidal slot has a different address.
    const distance=p=>Math.max(Math.abs((x-p.west)/p.scale-256),Math.abs((y-p.south)/p.scale-256));
    this.patches.sort((a,b)=>distance(a)-distance(b));
    for(const id of this.loaded)if(!this.patches.some(p=>p.id===id))this.loaded.delete(id);
    this.fixtures.keep(this.loaded);
    this.flags();
  }
  flags(){
    const ready=this.uniforms.streetReady;
    ready.x=ready.y=ready.z=0;
    for(const p of this.patches)if(this.loaded.has(p.id)){
      // Eight regional blocks and four lane slots fit exactly in twelve
      // integer bits. A late message for a previous position has no bit.
      if(p.level==='lights'){ready.x+=1<<(8+p.slot);continue;}
      const row=(p.sy-STREET_LEVELS[p.level].base)/512;
      const bit=1<<(row*(p.level==='city'?4:3)+p.sx/512);
      if(p.level==='city')ready.x+=bit;
      else if(p.level==='district')ready.y+=bit;
      else ready.z+=bit;
    }
  }
  atlas(){
    if(!this.texture){
      this.texture=this.createTexture();
      this.releaseCredit=claimMapCredit(this.C,this.viewer.scene);
    }
    return this.texture;
  }
  upload(){
    const {pending}=this;
    this.atlas().copyFrom({source:{width:512,height:512,arrayBufferView:this.result},xOffset:pending.sx,yOffset:pending.sy});
    this.loaded.add(pending.id);
    if(pending.level==='near'||pending.level==='district')this.fixtures.set(pending.id,this.heads);
    this.flags();
  }
  // The unused fourth column beside the district grid holds the same
  // north-up, 256-cell field that shades the terrain. No new sampler,
  // second search for rivers or texture upload on a camera turn.
  clearDay(){
    this.dayImage?.destroy();
    this.dayImage=null;
    this.uniforms.streetField.z=0;
    this.riverImage=null;
  }
  waterField(water,day=false){
    const {streetField:f,streetLevels:l}=this.uniforms;
    f.z=0;
    const laid=water?.laid,image=laid?.image,material=water?.surface?.material?.uniforms;
    if(!image||!material?.fieldM?.z||!(image.width>0&&image.width<=512&&image.height===image.width)){
      if(day)this.clearDay();
      return;
    }
    if(!day&&!this.texture)return;
    if(this.riverImage!==image){
      if(day){
        // 256² for the daytime river. Never allocate a night atlas by day.
        if(this.dayImage&&this.riverImage?.width===image.width)this.dayImage.copyFrom({source:image});
        else{
          this.clearDay();
          this.dayImage=this.createDay(image);
        }
      }else this.texture.copyFrom({source:image,xOffset:1536,yOffset:1024});
      this.riverImage=image;
    }
    const {eastEC,northEC,eyeM,fieldM}=material;
    this.uniforms.riverEast=eastEC;
    this.uniforms.riverNorth=northEC;
    f.x=(eyeM.x-fieldM.x)*fieldM.z;f.y=(eyeM.y-fieldM.y)*fieldM.z;f.z=fieldM.z;
    l.x=laid.base;l.y=laid.span;l.z=image.width;
  }
  // The eye over the lamp field, and the field's axes as that eye's picture
  // has them.
  aim(camera){
    const {C,uniforms:u}=this;
    C.Cartesian3.subtract(camera.positionWC,this.origin,this.offset);
    u.streetEye.x=C.Cartesian3.dot(this.offset,this.east);
    u.streetEye.y=C.Cartesian3.dot(this.offset,this.north);
    C.Matrix4.multiplyByPointAsVector(camera.viewMatrix,this.east,u.streetEast);
    C.Matrix4.multiplyByPointAsVector(camera.viewMatrix,this.north,u.streetNorth);
    return u.streetEye;
  }
  // The placing alone, for the camera as it stands: no patch is asked for
  // and none laid. A second picture of the same scene from another eye
  // (the cockpit's camera view, shared_view_camera.js) asks for this before
  // it is drawn and again once the camera is back; drawn with the first
  // eye's numbers, its lamp pools lay turned and shifted off their lamps.
  // The water must have been bound for the same eye first.
  bind(water=null){
    if(this.closed)return;
    const camera=this.viewer.camera,f=this.uniforms.streetField;
    if(this.level&&this.origin&&camera?.positionWC)this.aim(camera);
    // The river picture stays where it was laid; its place under this eye moves.
    const material=water?.surface?.material?.uniforms;
    if(f.z>0&&material?.fieldM?.z&&material.eyeM){
      f.x=(material.eyeM.x-material.fieldM.x)*material.fieldM.z;
      f.y=(material.eyeM.y-material.fieldM.y)*material.fieldM.z;
    }
  }
  // Whether the lamps of a dark view are still on their way: what a map waits for before it is uncovered.
  get arriving(){
    return Boolean(this.level&&this.region&&this.failed!==this.region&&
      (!this.origin||this.patches?.length&&!this.loaded.size||this.far?.pending));
  }
  update(now,flat=false,water=null){
    if(this.closed)return;
    const {C,viewer,uniforms:u}=this,camera=viewer.camera,position=camera.positionCartographic;
    this.pavement.update(this.realistic&&!flat);
    if(!this.level){
      if(!this.realistic||flat||!(position?.height<5200)||!water?.laid){
        if(this.dayImage)this.clearDay();
        return;
      }
      if(this.blockedImage===water.laid.image)return;
      try{this.waterField(water,true);}
      catch{this.clearDay();this.blockedImage=water.laid.image;}
      return;
    }
    // The flat map shows no lamps. They are kept for the way back, which would stay dark until they were read again.
    if(flat&&this.region){this.fixtures.update(now,null,0,this);return;}
    const region=position&&!flat&&position.height<NIGHT_CEILING_M?
      regionAt(position.longitude*180/Math.PI,position.latitude*180/Math.PI,position.height):null;
    if(this.failed&&this.failed===region)return;
    try{
      if(this.region!==region){
        this.release();
        if(region)this.request(region);
      }
      if(!this.origin)return;
      const {x,y}=this.aim(camera);
      this.wanted(x,y,position.height);
      this.far.update(now,region,position.height,()=>this.atlas());
      if(this.result){
        if(this.patches.some(p=>p.id===this.pending.id))this.upload();
        this.result=this.pending=this.heads=null;
      }
      if(!this.pending&&this.loaded.size<this.patches.length){
        this.pending=this.patches.find(p=>!this.loaded.has(p.id));
        this.worker.postMessage({patch:this.pending});
      }
      this.waterField(water);
      if(this.loaded.size){
        this.litAt??=now;
        const fade=Math.min(1,Math.max(0,(now-this.litAt)/460));
        u.streetEye.z=this.level*fade*fade*(3-2*fade);
        this.fixtures.update(now,position.height<2400?water?.survey:null,u.streetEye.z,this);
        if(fade<1)viewer.scene.requestRender();
      }
    }catch{
      // Missing assets, worker restrictions or unsupported textures must
      // not stop the globe or the terrain/water material.
      this.fail();
    }
  }
  destroy(){
    if(!this.closed){this.pavement.clear();this.release();}
    this.closed=true;
  }
}

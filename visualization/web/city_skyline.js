// A bounded continuation of the VWorld city. No individual building
// requests or entities. Illumination and the hand-off follow the real
// camera, not the lower-frequency map streaming tick.
import {BUILDING_DISTANCES,COVERAGE_GLSL} from './building_streaming.js';
import {groundHazeReach} from './scene_look.js';
import {claimMapCredit,regionAt} from './night_roads.js';
import {LANDMARKS,towerFrame,skylineMesh,validCatalog} from './skyline_mesh.js';
import {DistrictSilhouettes} from './district_silhouettes.js';
import {SKY_VERTEX,SKY_FRAGMENT,SKY_MATERIAL} from './skyline_shader.js';
import {residentHeight} from './resident_terrain.js';
import {heldBack} from './parallel_shader_compile.js';
import {RING_KIND,ringKind} from './far_building_ring.js';
import {createBeacons} from './tower_beacons.js';

const rad=180/Math.PI;
const anchors=Object.fromEntries(Object.keys(LANDMARKS).map(k=>[k,towerFrame(k).point]));
function distance(p,q){return Math.hypot(p[0]-q.x,p[1]-q.y,p[2]-q.z);}
function ramp(lo,hi,v){
  const x=Math.min(1,Math.max(0,(v-lo)/(hi-lo)));
  return x*x*(3-2*x);
}
export function skylineReach(parameters,distanceSetting,height){
  const limit=BUILDING_DISTANCES[distanceSetting]??36000;
  return Math.min(limit,groundHazeReach(parameters?.haze?.visibility,height,.923));
}
// Without word of what the photo city has drawn there, a tower belongs to the silhouette from this far on.
const TOWER_FROM={namsan:2900,lotte:3500};
export function handover(key,d,limit,ready){
  if(!ready||!(limit>0)||!Number.isFinite(d)||d<TOWER_FROM[key])return 0;
  return 1-ramp(limit*.81,limit,d);
}
// Which of its two makers draws a tower. The photo mesh does wherever it is on the map. Its plain stand-in is no tower:
// of the Lotte tower it has two slivers a few metres wide, so there the silhouette takes over, and in the same picture,
// as nothing else is left. A mesh that comes back is dissolved in by building_arrival.js first; then the silhouette
// goes. Going by distance alone, a camera that stayed between the two saw a sieve of both for as long as it stayed.
export const TOWER_WORD_MS=320,TOWER_WAIT_MS=760,TOWER_FADE_MS=520;
export class TowerWatch{
  constructor(change=()=>{}){this.change=change;this.towers={};for(const key of Object.keys(LANDMARKS))this.towers[key]={photo:-Infinity,plain:-Infinity,since:null,share:null};}
  // What of the photo city is drawn in this picture, tile by tile and before anything is painted.
  seen(tile,now){
    let holds=tile.aerodtTowers;
    if(holds===undefined){
      const box=tile._header?.boundingVolume?.region,kind=ringKind(tile);
      holds=null;
      // Tall enough to be the tower itself and not a hall at its foot.
      if(kind!==RING_KIND.none&&box&&box[5]-box[4]>170)for(const [key,{lon,lat}] of Object.entries(LANDMARKS)){
        const x=lon/rad,y=lat/rad;
        if(box[0]<=x&&box[2]>=x&&box[1]<=y&&box[3]>=y)(holds??=[]).push(key);
      }
      tile.aerodtTowers=holds;
    }
    if(!holds||!tile.content?.trianglesLength)return;
    const plain=ringKind(tile)===RING_KIND.far;
    for(const key of holds){
      const t=this.towers[key];
      if(!plain){t.photo=now;continue;}
      t.plain=now;
      if(t.share!==1&&now-t.photo>TOWER_WORD_MS){t.share=1;t.since=null;this.change(key);}
    }
  }
  // The silhouette's share of a tower at `d` metres.
  share(key,now,d,limit){
    const t=this.towers[key],photo=now-t.photo<=TOWER_WORD_MS,plain=now-t.plain<=TOWER_WORD_MS;
    if(!photo)t.since=null;
    else t.since??=now;
    const known=photo||plain,own=known?(photo?0:1):t.share===null||Math.max(t.photo,t.plain)===-Infinity?Math.sign(handover(key,d,limit,true)):t.share>.5?1:0;
    if(t.share===null)t.share=own;
    else if(own===1)t.share=1;
    else if(!photo||now-t.since>=TOWER_WAIT_MS)t.share=Math.max(0,t.share-Math.min(80,now-this.at)/TOWER_FADE_MS);
    return t.share*(1-ramp(limit*.81,limit,d));
  }
  tick(now){this.at=now;}
  get moving(){return Object.values(this.towers).some(t=>t.share>0&&t.share<1);}
}
async function loadCatalog(region,signal){
  const res=await fetch('/visual-assets/environment/street_lights/'+region+'_skyline.json',{signal});
  if(!res.ok)throw Error('Skyline data unavailable');
  return res.json();
}
function skylineGeometry(C,mesh){
  const attr=(values,componentsPerAttribute,componentDatatype=C.ComponentDatatype.FLOAT)=>
    new C.GeometryAttribute({values,componentsPerAttribute,componentDatatype});
  return new C.Geometry({attributes:{
    position:attr(mesh.positions,3,C.ComponentDatatype.DOUBLE),towerProfile:attr(mesh.details,4),towerSide:attr(mesh.face,2)},
    indices:mesh.indices,primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(mesh.positions)});
}
function skylineAppearance(C){
  const uniforms={skyBlend:new C.Cartesian4(),skyClip:new C.Cartesian4(),skyStyle:new C.Cartesian3()};
  const material=new C.Material({translucent:false,fabric:{type:'AeroCitySkyline',uniforms,source:COVERAGE_GLSL+SKY_MATERIAL}});
  return new C.Appearance({translucent:false,closed:true,material,
    vertexShaderSource:SKY_VERTEX,fragmentShaderSource:SKY_FRAGMENT,
    renderState:C.Appearance.getDefaultRenderState(false,true,{depthMask:true,depthTest:{enabled:true}})});
}
// The skyline's program on one small face, for the warm-up behind the loading screen (shader_warmup.js).
export function skylineSample(C){
  return {name:'skyline',allowPicking:false,attributes:()=>undefined,appearance:()=>skylineAppearance(C),
    geometry:({edge})=>skylineGeometry(C,{positions:new Float64Array([0,0,0,edge,0,0,0,edge,0]),
      details:new Float32Array(12),face:new Float32Array(6),indices:new Uint16Array([0,1,2])})};
}
function drawCity(C,viewer,data){
  const scene=viewer.scene;
  const sample=new C.Cartographic();
  // Only read already visible terrain. No DEM queries are made for the
  // skyline and no height is ever written back to the simulation.
  const mesh=skylineMesh(data,(lon,lat)=>{
    C.Cartographic.fromDegrees(lon,lat,0,sample);
    return residentHeight(C,scene.globe,sample);
  });
  let beacons=null;
  try{
    beacons=createBeacons(C,scene,data,(lon,lat)=>residentHeight(C,scene.globe,C.Cartographic.fromDegrees(lon,lat,0,sample)));
  }catch(error){console.warn('Tower lamps unavailable',error);}
  const geometry=skylineGeometry(C,mesh),appearance=skylineAppearance(C),{material}=appearance;
  try{
    const primitive=scene.primitives.add(new C.Primitive({geometryInstances:new C.GeometryInstance({geometry}),appearance,
      allowPicking:false,shadows:C.ShadowMode.DISABLED,compressVertices:false,asynchronous:false}));
    const triangles=mesh.indices.length/3;
    return {
      triangles,
      // Its geometry is there and it is being drawn: the photographed towers fade out as this comes in.
      get ready(){return primitive.ready&&!heldBack(C,scene,primitive);},
      show(value){primitive.show=value;if(!value)beacons?.draw(0,0);},
      draw({eye,center,range,namsan,lotte,reach,level,share,parameters}){
        const {skyClip,skyBlend,skyStyle}=material.uniforms;
        skyClip.x=center.x-eye.x;skyClip.y=center.y-eye.y;skyClip.z=center.z-eye.z;skyClip.w=range;
        skyBlend.x=namsan;skyBlend.y=lotte;skyBlend.z=reach;skyBlend.w=level;
        skyStyle.x=parameters.light.direct;skyStyle.y=share;
        skyStyle.z=1-ramp(5,30,parameters.sun.elevation);
        beacons?.draw(performance.now(),level*share,parameters.haze?.extinction);
      },
      destroy(){
        beacons?.destroy();
        scene.primitives.remove(primitive);
        if(!material.isDestroyed())material.destroy();
      },
    };
  }catch(error){
    if(!material.isDestroyed())material.destroy();
    throw error;
  }
}

export class CitySkyline{
  constructor(C,viewer,{load=loadCatalog,create=(data)=>drawCity(C,viewer,data)}={}){
    this.C=C;this.viewer=viewer;this.load=load;this.create=create;this.frame={};
  }
  request(region){
    const controller=this.pending=new AbortController();
    this.region=region;
    this.load(region,controller.signal).then(data=>{
      if(this.pending!==controller)return;
      if(!validCatalog(data,region))throw Error('Invalid city skyline catalogue');
      this.pending=null;this.data=data;
      this.viewer.scene.requestRender();
    }).catch(()=>{
      if(this.pending===controller){this.pending=null;this.failed=region;}
    });
  }
  clear(){
    this.pending?.abort();this.pending=null;this.data=null;
    this.focus?.setSkyline(0,0);this.focus=null;
    this.unwatch?.();this.unwatch=this.towers=null;
    if(this.districts)this.viewer.scene.primitives.remove(this.districts);
    this.districts=null;
    this.mesh?.destroy();this.mesh=null;
    this.releaseCredit?.();this.releaseCredit=null;
    this.region=null;this.started=null;this.failed=null;this.suspended=false;
  }
  update(now,enabled,focus,parameters,ports){
    if(this.closed)return;
    const camera=this.viewer.camera,p=camera?.positionCartographic,eye=camera?.positionWC;
    const ok=enabled&&parameters?.look?.style==='realistic'&&focus?.solid&&!focus.hybridValues&&
      p?.height<24000&&eye&&focus.shownRange>0&&focus.ground?.origin;
    const reach=ok?skylineReach(parameters,focus.distance,p.height):0;
    const region=ok?regionAt(p.longitude*rad,p.latitude*rad):null;
    if(this.region&&(this.region!==region||this.focus!==focus))this.clear();
    if(!region||this.failed===region)return;
    // Weather can be changed repeatedly without leaving the city. Do not
    // create a skyline in low visibility. If we already have one, keep
    // that single GPU mesh hidden until the sky clears.
    if(reach<=2600){
      if(this.mesh&&!this.suspended){
        this.mesh.show(false);this.suspended=true;this.started=null;
        if(this.districts)this.districts.show=false;
        this.releaseCredit?.();this.releaseCredit=null;
        this.frame.namsan=this.frame.lotte=this.frame.reach=0;
        focus.setSkyline(0,0);
      }
      return;
    }
    if(this.suspended){
      this.suspended=false;this.mesh.show(true);
    }
    if(!this.region){
      this.focus=focus;
      this.request(region);
    }
    if(this.data){
      // Build only after the page's first map. A failed auxiliary asset
      // leaves every building (including both landmark photos) untouched.
      try{
        this.mesh=this.create(this.data);this.count=this.data.sites.length;
      }catch{this.failed=region;}
      this.data=null;
    }
    if(!this.mesh)return;
    const ready=this.mesh.ready;
    if(!ready)this.started=null;
    else if(this.started==null){
      this.started=now;
      this.releaseCredit??=claimMapCredit(this.C,this.viewer.scene);
    }
    const visible=ready?ramp(0,540,now-this.started)*(1-ramp(13000,24000,p.height)):0;
    if(!ready||now-this.started<550)this.viewer.scene.requestRender();
    const main=region==='capital'&&visible>0,frame=this.frame;
    if(main&&!this.towers)this.watch(focus);
    this.now=now;
    for(const key of ['namsan','lotte'])frame[key]=main?visible*this.towers.share(key,now,distance(anchors[key],eye),reach):0;
    this.towers?.tick(now);
    if(this.towers?.moving)this.viewer.scene.requestRender();
    frame.eye=eye;frame.center=focus.ground.origin;frame.range=focus.shownRange;
    frame.reach=reach;frame.level=focus.cityNight;frame.share=visible;frame.parameters=parameters;
    this.mesh.draw(frame);
    if(ready&&this.C.DrawCommand&&this.viewer.scene.context?.instancedArrays&&focus.tileset?.tileVisible&&focus.surface){
      this.districts??=this.viewer.scene.primitives.add(
        new DistrictSilhouettes(this.C,this.viewer,region,focus.tileset,focus.surface));
      this.districts.show=reach>2800;
      if(this.districts.show)this.districts.sync(now,frame,ports);
    }
    focus.setSkyline(frame.namsan,frame.lotte);
  }
  // The word of a stand-in comes while the picture is being put together, so the tower is there in the same one.
  watch(focus){
    this.towers=new TowerWatch(key=>{
      if(!(this.frame[key]>=0)||!this.mesh?.ready||this.suspended)return;
      this.frame[key]=1;this.mesh.draw(this.frame);focus.setSkyline(this.frame.namsan,this.frame.lotte);
    });
    const towers=this.towers;
    this.unwatch=focus.tileset?.tileVisible?.addEventListener?.(tile=>towers.seen(tile,this.now));
  }
  stats(){
    const f=this.frame;
    return {region:this.region,failed:this.failed??null,count:this.mesh?this.count:0,ready:!!this.mesh?.ready&&!this.suspended,
      districts:this.districts?.batch?this.districts.mask.cells.length:0,covered:this.districts?.mask?.covered??0,
      triangles:this.mesh?.triangles??0,reach:this.mesh?f.reach:0,namsan:this.mesh?f.namsan:0,lotte:this.mesh?f.lotte:0};
  }
  destroy(){if(!this.closed){this.closed=true;this.clear();}}
}

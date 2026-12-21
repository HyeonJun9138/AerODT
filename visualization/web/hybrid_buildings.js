// Public Cesium tileVisible/extras and application-owned uniform values only.
// A contentless root, a ready tileset, or a bounding sphere is not coverage.
// A downtown view at 1.5 km selects ~100 photo tiles; 64 slots overflowed in
// 98% of frames and the tiles left out changed with every small turn, so near
// photo buildings kept flipping to footprints. 128 slots, scanned in blocks of
// 16 guarded by the live count and branch-free inside: on Direct3D (ANGLE) the
// old one-if-per-slot chain took 0.3 s to compile at 64 slots and 1.3 s at
// 128; blocks take 0.2 s at 128 (measured, RTX 3080). 128 + 4 vectors stay
// inside WebGL2's guaranteed 224 fragment uniform vectors.
export const HYBRID_REGION_LIMIT=128;
const HYBRID_REGION_BLOCK=16;
// The photo circle leads the camera toward what it looks at by at most half
// its radius: the screen-centre ground point can be kilometres ahead, which
// left the ground under the camera outside the circle (all footprints).
export const HYBRID_LEAD=.5;
export const HYBRID_MAX_TILE_SPAN=2400;
export const hybridDistance=value=>Number.isFinite(value)?Math.max(500,Math.min(4000,value)):1500;
const names=Array.from({length:HYBRID_REGION_LIMIT},(_,i)=>`u_hybridRegion${i}`);
export function hybridUniformValues(C){
  const vector=(x=0,y=0,z=0,w=0)=>typeof C.Cartesian4==='function'?new C.Cartesian4(x,y,z,w):{x,y,z,w};
  const triple=(x=0,y=0,z=0)=>typeof C.Cartesian3==='function'?new C.Cartesian3(x,y,z):{x,y,z};
  return {u_hybridControl:vector(0,0,1500,0),u_hybridOrigin:triple(),u_hybridEast:triple(1,0,0),u_hybridNorth:triple(0,1,0),
    ...Object.fromEntries(names.map(name=>[name,vector()]))};
}
export function hybridShaderUniforms(C,values){return Object.fromEntries(Object.entries(values).map(([name,value])=>
  [name,{type:name==='u_hybridControl'||names.includes(name)?C.UniformType.VEC4:C.UniformType.VEC3,value}]));}
// Primitive accepts a vec4 array. Share the same mutable Cartesian4 slots
// as the photo shader, but upload one contiguous uniform and let the driver
// compile one bounded loop for the many untextured ground cells. CustomShader
// has typed individual uniform declarations, so it keeps the block version.
export function footprintMaskValues(C,values){
  const source=values??hybridUniformValues(C);
  const {u_hybridControl,u_hybridOrigin,u_hybridEast,u_hybridNorth}=source;
  return {u_hybridControl,u_hybridOrigin,u_hybridEast,u_hybridNorth,
    u_hybridRegions:names.map(name=>source[name])};
}
export const HYBRID_UNIFORM_GLSL=`uniform vec4 u_hybridControl;
uniform vec3 u_hybridOrigin; uniform vec3 u_hybridEast; uniform vec3 u_hybridNorth;
uniform vec4 u_hybridRegions[${HYBRID_REGION_LIMIT}];`;
// Every footprint and native fragment uses the same horizontal coordinates and
// ordered threshold. One representation owns each sample at the near boundary;
// feathering never draws two coincident surfaces or leaves an empty sample.
const blocks=Array.from({length:HYBRID_REGION_LIMIT/HYBRID_REGION_BLOCK},(_,b)=>{
  const first=b*HYBRID_REGION_BLOCK;
  return `if (u_hybridControl.y > ${first}.5) {\n        ${names.slice(first,first+HYBRID_REGION_BLOCK).map((name,j)=>
    `inside = max(inside, hybridInside(p, ${name}) * step(${first+j}.5, u_hybridControl.y));`).join('\n        ')}\n    }`;
});
const coverage=scan=>`
float hybridInside(vec2 p, vec4 r) { vec4 d = vec4(p - r.xy, r.zw - p); return step(0.0, min(min(d.x, d.y), min(d.z, d.w))); }
float hybridPhotoCoverage(vec3 world) {
    if (u_hybridControl.x < 0.5 || u_hybridControl.y < 0.5) return 0.0;
    vec3 delta = world - u_hybridOrigin;
    vec2 p = vec2(dot(delta, u_hybridEast), dot(delta, u_hybridNorth));
    float amount = 1.0 - smoothstep(u_hybridControl.z * 0.8, u_hybridControl.z, length(p));
    if (amount <= 0.0) return 0.0;
    float inside = 0.0;
    ${scan}
    return amount * inside;
}`;
export const HYBRID_MASK_GLSL=coverage(blocks.join('\n    '));
export const FOOTPRINT_MASK_GLSL=coverage(`int count = min(${HYBRID_REGION_LIMIT}, int(u_hybridControl.y));
    for (int i = 0; i < count; ++i) {
        inside = max(inside, hybridInside(p, u_hybridRegions[i]));
    }`);
// Where the photo circle stands: the camera's ground point moved toward the
// view's focus by at most HYBRID_LEAD x radius. A view without the camera's
// position (older callers) keeps its own focus.
export function hybridCenter(view,radius){
  const lon=view.cameraLongitude,lat=view.cameraLatitude;
  if(!Number.isFinite(lon)||!Number.isFinite(lat))return {longitude:view.longitude,latitude:view.latitude};
  const cos=Math.max(.2,Math.cos(lat*Math.PI/180));
  const offset=Math.hypot((view.longitude-lon)*111320*cos,(view.latitude-lat)*111320);
  const t=offset>0?Math.min(1,radius*HYBRID_LEAD/offset):0;
  return {longitude:lon+(view.longitude-lon)*t,latitude:lat+(view.latitude-lat)*t};
}
const validView=view=>view&&Number.isFinite(view.longitude)&&Number.isFinite(view.latitude)&&Math.abs(view.latitude)<=90;
export function validCoverageRegion(region){
  if(!Array.isArray(region)||region.length<4||!region.slice(0,4).every(Number.isFinite))return false;
  const [west,south,east,north]=region;
  if(west>=east||south>=north||Math.abs(west)>Math.PI||Math.abs(east)>Math.PI||Math.abs(south)>Math.PI/2||Math.abs(north)>Math.PI/2)return false;
  const width=(east-west)*6378137*Math.cos((south+north)/2),height=(north-south)*6378137;
  return width>0&&height>0&&width<=HYBRID_MAX_TILE_SPAN&&height<=HYBRID_MAX_TILE_SPAN;
}
function hasGeometry(content){
  if(!content)return false;
  if(Number.isFinite(content.geometryByteLength)&&content.geometryByteLength>0)return true;
  return Array.isArray(content.innerContents)&&content.innerContents.slice(0,16).some(hasGeometry);
}
export class HybridBuildingCoordinator{
  constructor({C,scene,footprints}){
    Object.assign(this,{C,scene,footprints});this.enabled=false;this.distance=1500;this.values=hybridUniformValues(C);
    this.cache=new WeakMap();this.removers=[];this.frameSeen=new Set();this.frameRejected=0;this.frameOverflow=0;this.revision=0;
    this.slotNear=new Float64Array(HYBRID_REGION_LIMIT);this.farthest=0;this.center=null;
    this.scratchPoint=typeof C.Cartesian3==='function'?new C.Cartesian3():{x:0,y:0,z:0};
    footprints.setHybridMask(this.values);
    this.removePreRender=scene.preRender.addEventListener(()=>this.beginFrame());
  }
  attach(focus){
    if(this.focus===focus)return;
    for(const remove of this.removers)remove();this.removers=[];
    if(this.focus){this.focus.rangeOverride=null;this.focus.centerOverride=null;this.focus.setHybridMask(null);}
    this.focus=focus;this.values.u_hybridControl.y=0;this.cache=new WeakMap();
    if(!focus)return;
    focus.setHybridMask(this.enabled?this.values:null);this.applyFocus();
    this.removers.push(focus.tileset.tileVisible.addEventListener(tile=>this.visibleTile(tile)));
  }
  setEnabled(enabled){
    this.enabled=Boolean(enabled);this.values.u_hybridControl.x=this.enabled?1:0;this.values.u_hybridControl.y=0;
    // The tiles' shader carries the mask only while it is on (one rebuild per
    // mode change, never per frame): its uniforms cost every draw.
    if(this.focus&&Boolean(this.focus.hybridValues)!==this.enabled)this.focus.setHybridMask(this.enabled?this.values:null);
    this.applyFocus();
    this.scene.requestRender?.();
  }
  // The photo tiles are loaded (clipped) around the same circle they are shown in.
  applyFocus(){
    if(!this.focus)return;
    const on=this.enabled&&validView(this.view)&&this.center;
    this.focus.rangeOverride=on?this.distance:null;this.focus.centerOverride=on?this.center:null;
  }
  update({view,distance=this.distance}={}){
    const radius=hybridDistance(distance);
    this.distance=radius;this.view=view;this.values.u_hybridControl.z=radius;
    if(!validView(view)){this.values.u_hybridControl.y=0;this.center=null;this.applyFocus();return;}
    const center=hybridCenter(view,radius);
    if(!this.center||this.center.longitude!==center.longitude||this.center.latitude!==center.latitude){
      this.center=center;
      const lon=center.longitude*Math.PI/180,lat=center.latitude*Math.PI/180;
      Object.assign(this.values.u_hybridOrigin,this.C.Cartesian3.fromDegrees(center.longitude,center.latitude,0));
      Object.assign(this.values.u_hybridEast,{x:-Math.sin(lon),y:Math.cos(lon),z:0});
      Object.assign(this.values.u_hybridNorth,{x:-Math.sin(lat)*Math.cos(lon),y:-Math.sin(lat)*Math.sin(lon),z:Math.cos(lat)});
      this.revision++;
    }
    this.applyFocus();
  }
  beginFrame(){
    // These vectors are application data bound to both shaders at construction.
    // Clear before traversal, then tileVisible only updates their components:
    // no primitive/entity mutation during a Cesium traversal event. Uniforms
    // are read at draw time, so unloaded/failed/offscreen tiles never leave a
    // stale mask, including the very first frame after a camera teleport.
    this.values.u_hybridControl.y=0;this.values.u_hybridControl.z=this.distance;this.farthest=0;
    this.frameSeen.clear();this.frameRejected=0;this.frameOverflow=0;
  }
  visibleTile(tile){
    if(!this.enabled||!validView(this.view)||!this.focus?.tileset.show||this.frameSeen.has(tile))return;
    this.frameSeen.add(tile);
    const region=tile.extras?.aerodtCoverageRegion;
    if(!hasGeometry(tile.content)||!validCoverageRegion(region)){this.frameRejected++;return;}
    let cached=this.cache.get(tile);
    if(!cached||cached.revision!==this.revision){
      const origin=this.values.u_hybridOrigin,eastAxis=this.values.u_hybridEast,northAxis=this.values.u_hybridNorth;
      let left=Infinity,bottom=Infinity,right=-Infinity,top=-Infinity;
      for(let corner=0;corner<4;corner++){
        const point=this.C.Cartesian3.fromRadians(region[corner&1?2:0],region[corner&2?3:1],0,undefined,this.scratchPoint);
        const x=point.x-origin.x,y=point.y-origin.y,z=point.z-origin.z;
        const east=x*eastAxis.x+y*eastAxis.y+z*eastAxis.z,north=x*northAxis.x+y*northAxis.y+z*northAxis.z;
        left=Math.min(left,east);right=Math.max(right,east);bottom=Math.min(bottom,north);top=Math.max(top,north);
      }
      cached??={};cached.revision=this.revision;cached.x=left;cached.y=bottom;cached.z=right;cached.w=top;
      // Ground distance from the circle's centre to the rectangle's nearest point.
      cached.near=Math.hypot(Math.max(left,-right,0),Math.max(bottom,-top,0));this.cache.set(tile,cached);
    }
    const near=cached.near;
    if(near>=this.distance)return;
    const control=this.values.u_hybridControl;let index=control.y,replaced=false;
    if(index>=HYBRID_REGION_LIMIT){
      // Full: the nearest regions keep the slots, whatever order Cesium visits
      // tiles in, and the circle shrinks to the nearest region left out. Every
      // photo inside the circle is then covered, and its edge stays a circle
      // instead of scattered footprint patches that change with each turn.
      this.frameOverflow++;
      const farNear=this.slotNear[this.farthest];
      if(near>=farNear){control.z=Math.max(1,Math.min(control.z,near));return;}
      control.z=Math.max(1,Math.min(control.z,farNear));index=this.farthest;replaced=true;
    }else control.y=index+1;
    const target=this.values[names[index]];target.x=cached.x;target.y=cached.y;target.z=cached.z;target.w=cached.w;
    this.slotNear[index]=near;
    if(replaced){let far=0;for(let i=1;i<HYBRID_REGION_LIMIT;i++)if(this.slotNear[i]>this.slotNear[far])far=i;this.farthest=far;}
    else if(index===0||near>this.slotNear[this.farthest])this.farthest=index;
  }
  get stats(){return {enabled:this.enabled,distance:this.distance,photoDistance:this.values.u_hybridControl.z,visibleRegions:this.values.u_hybridControl.y,
    visibleTiles:this.frameSeen.size,rejectedRegions:this.frameRejected,overflowRegions:this.frameOverflow,regionLimit:HYBRID_REGION_LIMIT};}
  destroy(){
    this.setEnabled(false);for(const remove of this.removers)remove();this.removers=[];this.removePreRender?.();
    if(this.focus){this.focus.rangeOverride=null;this.focus.centerOverride=null;this.focus.setHybridMask(null);}this.footprints.setHybridMask(null);
    this.frameSeen.clear();this.cache=new WeakMap();this.focus=null;
  }
}

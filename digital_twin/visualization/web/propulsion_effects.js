// What a jet's exhaust and a turning propeller look like, for the aircraft the FighterSim map draws as models.
//
// The library records where they are in the asset's `propulsion_effects` (written by the model's
// build tool from the model's own nozzle and propeller nodes, never typed in here):
//   flames: [{node, exit: [x, y, z], direction: [x, y, z], radius_m, kind}]  where a nozzle ends and
//           which way the gas leaves it; kind 'afterburner' also has a long hot plume, 'turbofan' a short one
//   discs:  [{node, center: [x, y, z], axis: [x, y, z], radius_m}]           the circle a propeller sweeps
// in the model's own metres (+X nose, +Y up, +Z starboard).
//
// A flame is a thin open cone along the exhaust with a hot core inside it, drawn glowing (added to
// what is behind it) and flickering, with bright rings along the core where the gas is pinched
// ("shock diamonds") and a small glow around the nozzle that stays a few pixels wide however far away
// the aircraft is. How big and how hot it is follows how hard the aircraft is working: speed, climb and
// how fast it is gaining speed. A propeller is a faint disc in the plane of its blades while the run
// plays, the way a fast blade blurs into one.
//
// Display only, in the same sense as moving_parts.js: the figures below make an aircraft look like it is
// working harder when it flies fast, climbs or speeds up. They are not an engine model, they are read
// by no calculation, and nothing here names an engine or a real aircraft's performance.
//
// Everything is drawn from the model's own matrix and the scale Cesium drew it at (`computedScale`,
// which grows when the model is held to its minimum pixel size), so the flame stays in proportion.

export const DISPLAY=Object.freeze({
  // How hard the aircraft looks to be working, 0..1.1: level flight at about 230 m/s lights the burner
  // half way, a climb or a gain in speed lights it fully, a slow aircraft shows only a faint plume.
  baseline:.6,levelSpeed:180,speedSpan:160,climbDeg:20,climbShare:.3,accelSpan:8,accelShare:.3,
  burnerFrom:.62,burnerSpan:.25,dryFrom:.3,drySpan:.7,dryFloor:.12,
  quietBelowMps:40,              // an aircraft slower than this is not under power
  spoolS:.4,accelSmoothS:1.2,    // how quickly the look follows the work
  // Plume length in metres at model scale 1: dry, then what the afterburner adds.
  dryLength:[1.4,2.6],burnerLength:6.4,burnerWiden:.15,
  flameNearM:9000,glowNearM:45000,glowPixels:[7,64],
  discAlpha:.38,discSpinS:.35,
});
export const FLAME_MESH=Object.freeze({around:24,along:14,core:Object.freeze({radius:.5,length:.72})});
const TYPE='AeroDTExhaustFlame',DISC_TYPE='AeroDTPropellerBlur';
const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const finite=v=>Number.isFinite(Number(v));

// ---- how hard it looks to be working ----------------------------------------------------------------
// The dry and burner shares (0..1) for an aircraft flying at `speed` (m/s) with `pitch` (degrees) and
// gaining `accel` (m/s^2).
export function exhaustLook({speed=0,pitch=0,accel=0}={}){
  const d=DISPLAY;
  if(!(speed>=d.quietBelowMps))return {dry:0,burner:0};
  const work=clamp(d.baseline+(speed-d.levelSpeed)/d.speedSpan+Math.max(0,pitch)/d.climbDeg*d.climbShare
    +Math.max(0,accel)/d.accelSpan*d.accelShare,d.dryFrom,1.1);
  // Under power at all, a faint plume stays however slowly it flies.
  return {dry:clamp((work-d.dryFrom)/d.drySpan,d.dryFloor,1),burner:clamp((work-d.burnerFrom)/d.burnerSpan,0,1)};
}
// The plume's length (m, model scale) and the width it opens to as a share of the nozzle's radius.
export function plumeSize(look,kind='afterburner'){
  const d=DISPLAY,burner=kind==='afterburner'?look.burner:0;
  const dry=kind==='afterburner'?1:.6;
  return {length:(d.dryLength[0]+(d.dryLength[1]-d.dryLength[0])*look.dry)*dry+d.burnerLength*burner,widen:1+d.burnerWiden*burner};
}

// ---- the shapes (pure data, so they can be checked without a browser) --------------------------------
// The plume's outline: radius (1 at the nozzle) at a share `s` of its length, tapering to a point.
export const plumeRadius=s=>(1+.25*s)*Math.pow(Math.max(0,1-s),.55);
// Two nested open cones along -X, each `along` rings of `around` points (the first point repeated to
// close the ring). Length 1 and nozzle radius 1; the ring's second texture coordinate is the shell
// (0 outer, 1 hot core) times two plus how far round the ring it is, and the first is how far along.
export function flameMesh({around=FLAME_MESH.around,along=FLAME_MESH.along}={}){
  const shells=[{shell:0,radius:1,length:1},{shell:1,radius:FLAME_MESH.core.radius,length:FLAME_MESH.core.length}];
  const columns=around+1,perShell=columns*(along+1);
  const positions=new Float64Array(shells.length*perShell*3),normals=new Float32Array(shells.length*perShell*3);
  const st=new Float32Array(shells.length*perShell*2),indices=new Uint16Array(shells.length*along*around*6);
  let v=0,t=0;
  shells.forEach(({shell,radius,length},index)=>{
    for(let i=0;i<=along;i++){
      const s=i/along,r=plumeRadius(s),dr=(plumeRadius(Math.min(1,s+.01))-plumeRadius(Math.max(0,s-.01)))/Math.max(.01,Math.min(1,s+.01)-Math.max(0,s-.01));
      for(let j=0;j<=around;j++){
        const a=2*Math.PI*j/around,c=Math.cos(a),n=Math.sin(a);
        positions.set([-s*length,r*radius*c,r*radius*n],v*3);
        // Outward normal of the cone's side, ahead of normalising: (r r', r cos, r sin) in the plume's own scale.
        const nx=r*dr*radius/Math.max(1e-6,length),ny=r*c,nz=r*n,len=Math.hypot(nx,ny,nz);
        // At the tip the cone closes to a point and its side has no direction of its own: it faces straight aft.
        if(len<1e-6)normals.set([-1,0,0],v*3);else normals.set([nx/len,ny/len,nz/len],v*3);
        st.set([s,shell*2+j/around*.999],t);v++;t+=2;
      }
    }
    const base=index*perShell;
    for(let i=0;i<along;i++)for(let j=0;j<around;j++){
      const a=base+i*columns+j,b=a+1,c=a+columns,d=c+1,at=(index*along*around+i*around+j)*6;
      indices.set([a,c,b,b,c,d],at);
    }
  });
  return {positions,normals,st,indices,vertexCount:v};
}
// The sweep of a propeller, radius 1 in the Y-Z plane: a ring from the hub (`hub` of the radius) out, `rings`
// bands of `around` quads each; the first texture coordinate is the share of the radius, the second how far
// round. No vertex sits at the centre: Cesium projects every vertex to 2D when it builds a primitive and
// cannot for the exact centre of the Earth, which is where a model's own origin is until it is placed.
export function discMesh({around=32,rings=3,hub=.16}={}){
  const columns=around+1,count=(rings+1)*columns;
  const positions=new Float64Array(count*3),normals=new Float32Array(count*3),st=new Float32Array(count*2),indices=new Uint16Array(rings*around*6);
  for(let i=0;i<=rings;i++){
    const r=hub+(1-hub)*i/rings;
    for(let j=0;j<=around;j++){
      const a=2*Math.PI*j/around,v=i*columns+j;
      positions.set([0,Math.cos(a)*r,Math.sin(a)*r],v*3);normals.set([1,0,0],v*3);st.set([r,j/around*.999],v*2);
    }
  }
  let k=0;
  for(let i=0;i<rings;i++)for(let j=0;j<around;j++){
    const a=i*columns+j,b=a+1,c=a+columns,d=c+1;
    indices[k++]=a;indices[k++]=c;indices[k++]=b;indices[k++]=b;indices[k++]=c;indices[k++]=d;
  }
  return {positions,normals,st,indices,vertexCount:count};
}

// ---- how the library says where they are -------------------------------------------------------------
const records=new Map();
export function propulsionRecord(modelUrl,fetch=(...args)=>globalThis.fetch(...args)){
  const url=String(modelUrl).replace(/model\.glb(\?.*)?$/,'asset.json');
  if(!records.has(url))records.set(url,Promise.resolve().then(()=>fetch(url,{cache:'force-cache'}))
    .then(response=>response?.ok?response.json():null).then(asset=>asset?.propulsion_effects??null).catch(()=>null));
  return records.get(url);
}
const vec=v=>Array.isArray(v)&&v.length===3&&v.every(finite)?v.map(Number):null;
// Only entries that name a place and a size are kept; what is wrong in one is dropped, not guessed at.
export function cleanRecord(record){
  const flames=(record?.flames??[]).map(f=>({node:f?.node,exit:vec(f?.exit),direction:vec(f?.direction)??[-1,0,0],radius:Number(f?.radius_m),
    kind:f?.kind==='turbofan'?'turbofan':'afterburner'})).filter(f=>f.exit&&f.radius>0);
  const discs=(record?.discs??[]).map(d=>({node:d?.node,center:vec(d?.center),axis:vec(d?.axis)??[-1,0,0],radius:Number(d?.radius_m)}))
    .filter(d=>d.center&&d.radius>0);
  return {flames,discs};
}

// ---- Cesium -------------------------------------------------------------------------------------------
const FLAME_SOURCE=`
czm_material czm_getMaterial(czm_materialInput materialInput)
{
  czm_material material = czm_getDefaultMaterial(materialInput);
  float s = clamp(materialInput.st.x, 0.0, 1.0);
  float shell = step(1.5, materialInput.st.y);
  float around = materialInput.st.y - shell * 2.0;
  float facing = abs(dot(normalize(materialInput.normalEC), normalize(materialInput.positionToEyeEC)));
  float tau = 6.2831853;
  float flicker = 0.62 + 0.24 * sin(phase * 47.0 - s * 15.0 + around * tau * 3.0 + seed)
                       + 0.14 * sin(phase * 83.0 - s * 27.0 - around * tau * 5.0 + seed * 2.0);
  float body = pow(facing, mix(1.15, 2.1, shell));
  float axial = pow(1.0 - s, mix(0.85, 1.35, shell));
  float tip = mix(1.0, smoothstep(0.0, 0.55, 1.0 - s + (flicker - 0.62) * 0.5), s);
  float diamonds = shell * burner * pow(max(0.0, sin(s * 24.0 + 0.9)), 5.0) * (1.0 - s) * pow(facing, 0.7);
  vec3 dryColor = mix(vec3(0.5, 0.68, 1.0), vec3(1.0, 0.58, 0.2), clamp(s * 1.6, 0.0, 1.0));
  vec3 burnOuter = mix(vec3(1.0, 0.6, 0.16), vec3(0.95, 0.2, 0.05), s);
  vec3 burnCore = mix(vec3(1.0, 0.97, 0.82), vec3(1.0, 0.58, 0.18), s);
  vec3 color = mix(dryColor, mix(burnOuter, burnCore, shell), burner);
  color += vec3(1.0, 0.9, 0.7) * diamonds * 0.9;
  float strength = mix(0.6, 1.0, shell) * (0.34 + 0.5 * dry + 0.75 * burner);
  float a = clamp(body * axial * tip * flicker * strength + diamonds * 0.5, 0.0, 1.0);
  material.diffuse = color * (1.0 + burner * 0.6);
  material.alpha = a;
  return material;
}`;
const DISC_SOURCE=`
czm_material czm_getMaterial(czm_materialInput materialInput)
{
  czm_material material = czm_getDefaultMaterial(materialInput);
  float r = clamp(materialInput.st.x, 0.0, 1.0);
  float around = materialInput.st.y;
  float tau = 6.2831853;
  float edge = smoothstep(0.16, 0.36, r) * (1.0 - smoothstep(0.86, 1.0, r));
  float sweep = 0.72 + 0.28 * sin(around * tau * 3.0 + phase * 9.0);
  material.diffuse = vec3(0.34, 0.36, 0.38) * (0.7 + 0.5 * r);
  material.alpha = clamp(edge * sweep * opacity * (0.55 + 0.9 * r), 0.0, 1.0);
  return material;
}`;

const meshes=new Map();
function sharedMesh(key,build){
  if(!meshes.has(key))meshes.set(key,build());
  return meshes.get(key);
}
// A primitive reorders the vertices and indices of the geometry it is given, in place, for the GPU's
// vertex cache: two primitives built from the same arrays would each find the other's order, and the
// second flame would come out torn. So every geometry gets copies of the arrays.
function geometryOf(C,mesh){
  return new C.Geometry({attributes:{
    position:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.DOUBLE,componentsPerAttribute:3,values:mesh.positions.slice()}),
    normal:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.FLOAT,componentsPerAttribute:3,values:mesh.normals.slice()}),
    st:new C.GeometryAttribute({componentDatatype:C.ComponentDatatype.FLOAT,componentsPerAttribute:2,values:mesh.st.slice()}),
  },indices:mesh.indices.slice(),primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(Array.from(mesh.positions))});
}
// One material per primitive (each has its own uniforms), all made from one shader: Cesium keeps the
// first material of a type and gives later ones of that type its shader. (Material.fromType is not used:
// the release build does not refuse a type it does not know, it quietly returns a black material.)
function materialOf(C,type,source,uniforms){
  return new C.Material({translucent:true,fabric:{type,uniforms,source}});
}
function primitiveOf(C,geometry,material,blending){
  return new C.Primitive({
    geometryInstances:new C.GeometryInstance({geometry}),
    appearance:new C.MaterialAppearance({material,translucent:true,closed:false,flat:true,faceForward:false,
      materialSupport:C.MaterialAppearance.MaterialSupport.ALL,
      renderState:{blending,depthTest:{enabled:true},depthMask:false,cull:{enabled:false}}}),
    // 3D only: the FighterSim map has no flat mode, and a primitive that may be drawn flat also projects its
    // bounds to 2D every time its matrix changes, which these do every frame.
    asynchronous:false,allowPicking:false,allow3DOnly:true,cull:false,show:false,compressVertices:false,
    modelMatrix:C.Matrix4.clone(C.Matrix4.IDENTITY),
  });
}
let glowImage=null;
function glow(){
  if(glowImage)return glowImage;
  const canvas=globalThis.document?.createElement?.('canvas');
  if(!canvas)return undefined;
  canvas.width=canvas.height=64;
  const g=canvas.getContext('2d');
  if(!g)return undefined;
  const ramp=g.createRadialGradient(32,32,0,32,32,32);
  ramp.addColorStop(0,'rgba(255,250,225,1)');ramp.addColorStop(.18,'rgba(255,196,110,.85)');
  ramp.addColorStop(.5,'rgba(255,110,30,.28)');ramp.addColorStop(1,'rgba(255,80,10,0)');
  g.fillStyle=ramp;g.fillRect(0,0,64,64);
  return glowImage=canvas;
}
// A column-major matrix that takes a unit plume (length 1, radius 1, along -X) to `length` metres
// along `direction` from `exit`, `radius` wide; for a disc, the same with the axis in X.
export function plumeMatrix(out,exit,direction,length,radius){
  const [dx,dy,dz]=direction,norm=Math.hypot(dx,dy,dz)||1,ax=dx/norm,ay=dy/norm,az=dz/norm;
  // Two directions square to the axis.
  let ux=0,uy=1,uz=0;
  if(Math.abs(ay)>.9){ux=0;uy=0;uz=1;}
  let vx=ay*uz-az*uy,vy=az*ux-ax*uz,vz=ax*uy-ay*ux;
  const vn=Math.hypot(vx,vy,vz)||1;vx/=vn;vy/=vn;vz/=vn;
  ux=vy*az-vz*ay;uy=vz*ax-vx*az;uz=vx*ay-vy*ax;
  // The unit plume's -X maps to the axis, so +X maps to minus the axis.
  out[0]=-ax*length;out[1]=-ay*length;out[2]=-az*length;out[3]=0;
  out[4]=ux*radius;out[5]=uy*radius;out[6]=uz*radius;out[7]=0;
  out[8]=vx*radius;out[9]=vy*radius;out[10]=vz*radius;out[11]=0;
  out[12]=exit[0];out[13]=exit[1];out[14]=exit[2];out[15]=1;
  return out;
}

export class PropulsionEffects{
  // `model` is the Cesium model of the aircraft; `record` the asset's propulsion_effects.
  // `collection` is where the primitives go (the layer's own, so they go with it); the scene's by default.
  constructor(C,scene,model,record,collection=scene.primitives){
    const clean=cleanRecord(record);
    Object.assign(this,{C,scene,model,collection,destroyed:false,phase:Math.random()*100,accel:0,lastSpeed:null,dry:0,burner:0,spin:0,
      scaled:new C.Matrix4(),base:new C.Matrix4(),local:new C.Matrix4(),point:new C.Cartesian3(),aft:new C.Cartesian3(),
      // The model is loaded with +X forward and +Y up (as the glTF has it); Cesium turns that into its own
      // vehicle frame (x forward, y to port, z up) inside the model, not in its modelMatrix. The record's
      // metres are in the glTF's axes, so this takes them into the frame the modelMatrix works in.
      axes:new C.Matrix4(1,0,0,0, 0,0,-1,0, 0,1,0,0, 0,0,0,1),
      sphere:new C.BoundingSphere(new C.Cartesian3(),1)});
    // Each primitive gets a geometry of its own (a primitive may rewrite what it is given); the numbers are shared.
    this.flames=clean.flames.map(f=>{
      const material=materialOf(C,TYPE,FLAME_SOURCE,{burner:0,dry:0,phase:0,seed:Math.random()*6.28});
      const primitive=collection.add(primitiveOf(C,geometryOf(C,sharedMesh('flame',flameMesh)),material,C.BlendingState.ADDITIVE_BLEND));
      return {...f,material,primitive};
    });
    this.discs=clean.discs.map(d=>{
      const material=materialOf(C,DISC_TYPE,DISC_SOURCE,{phase:0,opacity:0});
      const primitive=collection.add(primitiveOf(C,geometryOf(C,sharedMesh('disc',discMesh)),material,C.BlendingState.ALPHA_BLEND));
      return {...d,material,primitive};
    });
    this.glows=null;
    if(this.flames.length&&glow()){
      this.glows=collection.add(new C.BillboardCollection({scene}));
      for(const f of this.flames)f.glow=this.glows.add({image:glow(),show:false,color:new C.Color(1,.8,.55,.6),disableDepthTestDistance:0});
    }
  }
  get size(){return this.flames.length+this.discs.length;}
  // One frame. `dt` is seconds since the last; `work` the aircraft's {speed, pitch}; `state` says
  // whether it is flying whole (`alive`), the run is playing, and its model is drawn (`show`).
  update(dt,work,{alive=true,playing=false,show=true,rate=1}={}){
    if(this.destroyed)return;
    const C=this.C,d=DISPLAY,step=clamp(Number(dt)||0,0,.1);
    const speed=Number(work?.speed)||0;
    // Gaining speed is measured in the run's own seconds (a step of the frame times the playback rate), so
    // playing the run faster does not make everything look like it is accelerating.
    const run=playing?step*Math.max(0,Number(rate)||0):0;
    if(this.lastSpeed!==null&&run>0)this.accel+=((speed-this.lastSpeed)/run-this.accel)*(1-Math.exp(-run/d.accelSmoothS));
    this.lastSpeed=speed;
    const target=alive?exhaustLook({speed,pitch:Number(work?.pitch)||0,accel:this.accel}):{dry:0,burner:0};
    const follow=1-Math.exp(-step/d.spoolS);
    this.dry+=(target.dry-this.dry)*follow;this.burner+=(target.burner-this.burner)*follow;
    const turning=alive&&playing?1:0;
    this.spin+=(turning-this.spin)*(1-Math.exp(-step/d.discSpinS));
    if(playing)this.phase+=step;
    const model=this.model,scale=Number.isFinite(model?.computedScale)?model.computedScale:1;
    C.Matrix4.multiplyByUniformScale(model.modelMatrix,scale,this.scaled);
    C.Matrix4.multiply(this.scaled,this.axes,this.base);
    const centre=C.Matrix4.getTranslation(this.base,this.point),camera=this.scene.camera;
    const away=C.Cartesian3.distance(camera.positionWC,centre);
    const drawn=show&&model.show!==false;
    const lit=drawn&&(this.dry>.02||this.burner>.02);
    for(const f of this.flames){
      const size=plumeSize({dry:this.dry,burner:this.burner},f.kind);
      const flame=lit&&away<d.flameNearM;
      f.primitive.show=flame;
      if(flame){
        // From the nozzle's exit, along the gas, as wide as its lip (the widening is the burner's).
        plumeMatrix(this.local,f.exit,f.direction,size.length,f.radius*size.widen);
        C.Matrix4.multiply(this.base,this.local,f.primitive.modelMatrix);
        const u=f.material.uniforms;u.burner=f.kind==='afterburner'?this.burner:0;u.dry=this.dry;u.phase=this.phase;
      }
      if(f.glow)this.paintGlow(f,size,lit&&away<d.glowNearM,scale);
    }
    for(const disc of this.discs){
      const opacity=this.spin*d.discAlpha,visible=drawn&&opacity>.01&&away<d.flameNearM;
      disc.primitive.show=visible;
      if(visible){
        // The disc lies in the plane square to the axis; its length column (the axis) has nothing to stretch.
        plumeMatrix(this.local,disc.center,disc.axis,1,disc.radius);
        C.Matrix4.multiply(this.base,this.local,disc.primitive.modelMatrix);
        disc.material.uniforms.opacity=opacity;disc.material.uniforms.phase=this.phase;
      }
    }
  }
  // The glow at a nozzle, its width in pixels kept between a few and a few dozen.
  paintGlow(flame,size,visible,scale){
    const C=this.C,billboard=flame.glow;
    billboard.show=visible;
    if(!visible)return;
    const [x,y,z]=flame.exit,[dx,dy,dz]=flame.direction;
    C.Cartesian3.fromElements(x+dx*.25,y+dy*.25,z+dz*.25,this.aft);
    C.Matrix4.multiplyByPoint(this.base,this.aft,this.point);
    billboard.position=this.point;
    this.sphere.center=this.point;
    const perPixel=this.scene.camera.getPixelSize(this.sphere,this.scene.drawingBufferWidth,this.scene.drawingBufferHeight)||1;
    const metres=flame.radius*scale*(3.2+4.5*this.burner);
    const [lo,hi]=DISPLAY.glowPixels,px=clamp(metres/perPixel,lo*(.5+.5*this.burner),hi);
    billboard.width=billboard.height=px;
    const tint=flame.tint??=new C.Color();
    tint.red=1;tint.green=.78+.15*(1-this.burner);tint.blue=.5+.3*(1-this.burner);tint.alpha=clamp(.25+.55*(this.dry*.4+this.burner*.8),0,.9);
    billboard.color=tint;
  }
  isDestroyed(){return this.destroyed;}
  destroy(){
    if(this.destroyed)return;
    this.destroyed=true;
    const primitives=this.collection;
    for(const part of [...this.flames,...this.discs])if(!primitives.isDestroyed?.())primitives.remove(part.primitive);
    if(this.glows&&!primitives.isDestroyed?.())primitives.remove(this.glows);
    this.flames=[];this.discs=[];this.glows=null;
  }
}

// Attach the effects to a model once it is ready; `onReady(effects)` gets them if the asset records any.
export async function attachPropulsionEffects(C,scene,model,modelUrl,onReady,fetch,collection){
  const record=await propulsionRecord(modelUrl,fetch);
  if(!record)return;
  const attach=()=>{
    if(model.isDestroyed?.())return;
    const effects=new PropulsionEffects(C,scene,model,record,collection);
    if(effects.size)onReady(effects);else effects.destroy();
  };
  if(model.ready)attach();else model.readyEvent?.addEventListener(attach);
}

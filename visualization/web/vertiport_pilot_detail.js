// Close-range presentation only. Never changes stands, taxi paths or contact heights.
import {COVERAGE_GLSL} from './building_streaming.js';
import {ApronUpload,APRON_PIXELS} from './apron_upload.js';
import {heldBack} from './parallel_shader_compile.js';
import {skyVector} from './kp2_optics.js';
import {paintApron, rotateLayout} from './vertiport_paint.js';
import {pilotSigns, signsAwaited, signsOf} from './vertiport_signs.js';
import {shellMesh, rotatePoint, rotationOf, boundsOf, cornerRadius, roundedOutline} from './vertiport_shell.js';
import {SUN_SHADING} from './vertiport_materials.js';
import {displayOnly} from './display_only.js';

export {pilotSigns, signsOf};

function mesh(){return {positions:[],normals:[],st:[],indices:[]};}
function quad(m,points,uv=[[0,0],[1,0],[1,1],[0,1]]){
 const n=m.positions.length/3,a=points[0],b=points[1],c=points[2],u=b.map((v,i)=>v-a[i]),v=c.map((x,i)=>x-a[i]);
 const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]],d=Math.hypot(...normal)||1;
 points.forEach((p,i)=>{m.positions.push(...p);m.normals.push(...normal.map(x=>x/d));m.st.push(...uv[i]);});m.indices.push(n,n+1,n+2,n,n+2,n+3);
}
export function signMesh(signs,heading=0){
 const m=mesh(),columns=Math.max(1,Math.ceil(signs.length/16)),rows=Math.ceil(signs.length/columns);
 signs.forEach((s,index)=>{
  const normal=s.normal??rotatePoint([0,1],rotationOf(heading)),tangent=[-normal[1],normal[0]],radius=s.radius??.95;
  // The faces only: frame, lid and posts are the deck kit's (vertiport_deck_kit.js 'sign_frame').
  // One triangular prism shows the same ID from three approach directions.
  // Its front side faces the access lane; the position and safety envelope
  // come unchanged from pilotSigns().
  const point=(forward,side)=>[s.center[0]+normal[0]*forward+tangent[0]*side,
    s.center[1]+normal[1]*forward+tangent[1]*side];
  const vertices=[point(radius*.5,-radius*Math.sqrt(3)/2),
    point(radius*.5,radius*Math.sqrt(3)/2),point(-radius,0)];
  const row=Math.floor(index/columns),column=index%columns,u0=column/columns,u1=(column+1)/columns,v0=1-(row+1)/rows,v1=1-row/rows;
  vertices.forEach((p,i)=>{const q=vertices[(i+1)%3];quad(m,[[...p,.48],[...q,.48],[...q,1.28],[...p,1.28]],[[u0,v0],[u1,v0],[u1,v1],[u0,v1]]);});
 });return m;
}
export function signAtlas(signs,createCanvas){
 const columns=Math.max(1,Math.ceil(signs.length/16)),rows=Math.ceil(signs.length/columns);
 const canvas=createCanvas(256*columns,128*rows),ctx=canvas.getContext('2d');
 signs.forEach((s,i)=>{const x=i%columns*256,y=Math.floor(i/columns)*128;ctx.fillStyle='#121c21';ctx.fillRect(x,y,256,128);ctx.strokeStyle=s.kind==='GATE'?'#f4ce59':'#f4f6ed';ctx.lineWidth=3;ctx.strokeRect(x+3,y+3,250,122);
  ctx.fillStyle=ctx.strokeStyle;ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='600 17px sans-serif';ctx.fillText(s.kind,x+128,y+24);ctx.font='bold 72px sans-serif';ctx.fillText(s.id,x+128,y+78,234);
 });return canvas;
}
function primitive(C,scene,m,matrix,material,id){
 const attr=(values,size,type)=>new C.GeometryAttribute({componentDatatype:type,componentsPerAttribute:size,values});
 const made=new C.Primitive({geometryInstances:new C.GeometryInstance({id,geometry:new C.Geometry({attributes:{
  position:attr(new Float64Array(m.positions),3,C.ComponentDatatype.DOUBLE),normal:attr(new Float32Array(m.normals),3,C.ComponentDatatype.FLOAT),st:attr(new Float32Array(m.st),2,C.ComponentDatatype.FLOAT)},
  indices:new Uint16Array(m.indices),primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(m.positions)})}),
  modelMatrix:matrix,shadows:id.endsWith(':pilot-deck')?C.ShadowMode?.RECEIVE_ONLY:C.ShadowMode?.ENABLED,allowPicking:!id.endsWith(':pilot-deck'),appearance:pilotAppearance(C,material),asynchronous:false});
 // The deck a few millimetres under the pavement is what a press on it finds (VertiportLayer.pick).
 return scene.primitives.add(id.endsWith(':pilot-deck')?displayOnly(made):made);
}
// Filter both the markings and the aggregate in deck metres. A narrow
// stripe covers several texels even when a shallow view gives it one pixel.
export function apronCoverage(distance,ageSeconds){
 const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);
 return smooth((640-distance)/220)*smooth(ageSeconds/.32);
}
const PAVEMENT=`${COVERAGE_GLSL}
${SUN_SHADING}
float deckSeed(vec2 p){
 vec3 h=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
 h+=dot(h,h.yzx+33.33);
 return fract((h.x+h.y)*h.z);
}
float deckField(vec2 p){
 vec2 k=floor(p),t=fract(p);
 t=t*t*(3.-2.*t);
 return mix(mix(deckSeed(k),deckSeed(k+vec2(1,0)),t.x),
            mix(deckSeed(k+vec2(0,1)),deckSeed(k+vec2(1,1)),t.x),t.y);
}
vec3 apronPaint(vec2 uv){
 vec2 a=dFdx(uv),b=dFdy(uv);
 vec2 pixels=fwidth(uv)*vec2(imageDimensions);
 float span=max(pixels.x,pixels.y);
 vec3 base=texture(image,uv).rgb;
 if(span>1.12){
  vec2 u=.35*a+.17*b,v=.35*b-.17*a;
  vec3 total=texture(image,uv+u).rgb+texture(image,uv-u).rgb+
             texture(image,uv+v).rgb+texture(image,uv-v).rgb;
  base=mix(base,.25*total,smoothstep(1.12,2.45,span));
 }
 return base;
}
czm_material czm_getMaterial(czm_materialInput i){
 if(imageDimensions.x<=1||deckShare<buildingThreshold())discard;
 czm_material m=czm_getDefaultMaterial(i);
 vec3 base=apronPaint(i.st);
 vec2 q=i.st*metres;
 vec2 across=fwidth(q);
 float span=max(across.x,across.y);
 float concrete=deckField(q*.48);
 float finish=deckField(q*3.7+vec2(56.3,27.5));
 float gravel=deckField(q*34.4)*(1.-smoothstep(.019,.063,span));
 float grit=deckSeed(floor(q*133.));
 float closeGrain=1.-smoothstep(.003,.015,span);
 float fleck=(gravel-.5*(1.-smoothstep(.019,.063,span)))*.178;
 float paint=smoothstep(.61,.87,max(base.r,max(base.g,base.b)));
 float dust=mix(-.061,.056,concrete)+(.083*finish-.0415);
 float pores=.22*(grit-.5)-.16*step(.954,grit);
 // The marking and the underlying concrete share a rough surface. Thin
 // chips expose the darker substrate but never hide an operational mark.
 vec3 c=base*(1.+(dust+fleck+pores*closeGrain)*(1.-.43*paint));
 c-=vec3(.125)*paint*closeGrain*step(.927,grit);
 // A sealed joint and a lighter bevel on the same 7.5 m grid the painter
 // used. Filter in ground metres, keeping asphalt and route paint clean.
 vec2 seam=abs(fract(q/7.5+.5)-.5)*7.5;
 float d=min(seam.x,seam.y);
 float edgeWidth=max(.001,min(.08,span*.65));
 float slab=smoothstep(.37,.54,min(base.r,min(base.g,base.b)))*(1.-paint);
 slab*=1.-smoothstep(.038,.14,span);
 float groove=1.-smoothstep(.008,.012+edgeWidth,d);
 float bevel=1.-smoothstep(.009,.018+edgeWidth,abs(d-.033));
 float broom=sin(q.x*342.+concrete*8.)*(1.-smoothstep(.003,.011,across.x));
 c*=1.+slab*(.034*broom+.066*bevel-.27*groove);
 // Join the city's surface pass over the same 18–54 m interval.
 float distanceM=length(i.positionToEyeEC);
 float local=1.-smoothstep(18.,54.,distanceM);
 if(local*(deckWeather.y+deckWeather.z)>.001){
  vec3 up=normalize(czm_normal*vec3(0.,0.,1.));
  vec3 sun=normalize(czm_lightDirectionEC);
  vec3 view=i.positionToEyeEC/max(.001,distanceM);
  float film=smoothstep(.24,.76,concrete*.72+finish*.28+.04+.18*slab*groove);
  if(deckWeather.y>0.){
   float wet=deckWeather.y*local;
   float edge=pow(1.-clamp(dot(up,view),0.,1.),3.),heavy=smoothstep(.65,.97,deckWeather.y);
   film+=heavy*(.30+.35*(1.-film));
   vec2 uv=q*3.45,cell=floor(uv);
   float r=deckSeed(cell);
   vec2 p=fract(uv)-.2-.6*vec2(r,fract(r*37.76));
   float phase=fract(deckWeather.w*(1.45+.87*r)+r*81.);
   float swell=abs(length(p)-(.018+.154*phase));
   float ripple=(1.-smoothstep(.002,.011+span*2.2,swell))
     *(1.-phase)*(1.-smoothstep(.004,.023,span))*step(.46-.42*heavy,r);
   vec3 mirror=reflect(-view,up);
   vec3 sky=aerodtSky(mirror,up,sun);
   c*=1.-wet*(.16+.21*film)*(1.-.45*paint);
   c=mix(c,sky,wet*(.035+(.28+.25*film)*edge+.085*film)*(1.-.6*paint));
   // Broken, wet specular highlights, bound to low spots in the slab.
   float glint=pow(max(0.,dot(mirror,sun)),48.)*smoothstep(.03,.24,dot(sun,up));
   c+=wet*film*(1.-paint)*(.19*glint*czm_lightColor+.062*edge*vec3(.66,.77,.88));
   c+=vec3(.79,.89,1.)*ripple*film*wet*(.045+.22*deckWeather.x);
  }
  if(deckWeather.z>0.){
   float cover=smoothstep(.12,.88,concrete*.52+finish*.42+fleck+.13);
   // As much of it, and as white, as the city's snow (weather_surface_shader.js) that takes over further off.
   // The dark lanes are swept.
   float lane=1.-smoothstep(.25,.37,dot(base,vec3(.21,.72,.07)));
   float lying=smoothstep(.02,.62,deckWeather.z),deep=smoothstep(.72,.97,deckWeather.z);
   float layer=local*smoothstep(0.,.6,lying*1.6-1.+cover)*(.76+.22*cover+.16*deep*(1.-cover))*(1.-.18*paint)*(1.-lane*(.86-.34*cover)*(1.-.55*deep));
   vec3 snow=vec3(.855,.893,.925)*(.92+.08*finish+fleck*.31);
   c=mix(c,max(c,snow),layer);
  }
 }
 // Local contact occlusion follows the airframe, even without a shadow map.
 if(footprint.w>0.0){
  vec2 delta=q-footprint.xy;
  vec2 point=vec2(dot(delta,nose),dot(delta,vec2(-nose.y,nose.x)))/footprint.z;
  float hull=exp2(-dot(point*point,vec2(15.0,80.0)));
  float wing=exp2(-dot(point*point,vec2(126.0,10.0)));
  c*=1.-footprint.w*(.32*hull+.13*wing);
 }
 // The others standing on this deck, the same shade: (x, y, bearing of the nose, span in decimetres + strength).
 vec4 others[8]=vec4[8](parked0,parked1,parked2,parked3,parked4,parked5,parked6,parked7);
 for(int k=0;k<8;k++){
  vec4 other=others[k];
  if(other.w<=0.)break;
  float size=floor(other.w)*.1;
  vec2 delta=q-other.xy;
  if(dot(delta,delta)>size*size*.36)continue;
  vec2 ahead=vec2(cos(other.z),sin(other.z));
  vec2 point=vec2(dot(delta,ahead),dot(delta,vec2(-ahead.y,ahead.x)))/size;
  c*=1.-fract(other.w)/.9*(.32*exp2(-dot(point*point,vec2(15.,80.)))+.13*exp2(-dot(point*point,vec2(126.,10.))));
 }
 if(lit>0.5){vec3 up=normalize(czm_normal*vec3(0.0,0.0,1.0));c=aerodtSunLit(c,up,up,normalize(czm_lightDirectionEC));}
 m.diffuse=c;m.alpha=1.;return m;}`;

// Share the exact fabric and vertex layout with the loading-screen sample.
// No 4096 pixel apron, worker, canvas or sign atlas is needed for that draw.
const PARKED=Array.from({length:8},(_,i)=>`parked${i}`);
function pavement(C,width,depth){
 // Cesium merges the fabric of a second material into the kept one and loses the arrays doing so: that one is named only.
 if(C.Material._materialCache?.getMaterial?.('PilotPavementV8')){
  const again=new C.Material({translucent:false,fabric:{type:'PilotPavementV8'}});
  again.uniforms.metres=new C.Cartesian2(width,depth);
  return again;
 }
 return new C.Material({translucent:false,fabric:{type:'PilotPavementV8',uniforms:{deckShare:1,
   image:C.Material.DefaultImageId,metres:new C.Cartesian2(width,depth),lit:0,
   deckWeather:new C.Cartesian4(1,0,0,0),
   footprint:new C.Cartesian4(0,0,1,0),nose:new C.Cartesian2(1,0),
   // One vector each: a list or a matrix does not survive Cesium's copy of the fabric for the next deck.
   ...Object.fromEntries(PARKED.map(key=>[key,new C.Cartesian4(0,0,0,0)]))},source:PAVEMENT}});
}
function signFace(C){
 return new C.Material({translucent:false,fabric:{type:'PilotSignV2',uniforms:{image:C.Material.DefaultImageId},source:'czm_material czm_getMaterial(czm_materialInput i){if(imageDimensions.x<=1)discard;czm_material m=czm_getDefaultMaterial(i);m.diffuse=texture(image,i.st).rgb;m.alpha=1.0;return m;}'}});
}
export function pilotAppearance(C,material=pavement(C,1,1)){
 return new C.MaterialAppearance({materialSupport:C.MaterialAppearance.MaterialSupport.TEXTURED,
   material,flat:true,faceForward:true,translucent:false,closed:false});
}
export function pilotSignAppearance(C){return pilotAppearance(C,signFace(C));}

export class VertiportPilotDetail {
 constructor(C,scene,createCanvas){
  Object.assign(this,{C,scene,createCanvas});
  this.records=new Map();this.ready=new Map();this.uploads=new Map();this.failed=new Set();
  this.visible=true;this.lit=false;
  if(C.Texture&&scene.preUpdate?.addEventListener&&scene.context&&
     typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
   this.beginUpload=({record})=>new ApronUpload({record,request:()=>scene.requestRender(),
     allocate:(width,height)=>new C.Texture({context:scene.context,width,height,flipY:false,preMultiplyAlpha:false})});
   this.stopUpload=scene.preUpdate.addEventListener(()=>this.pump());
  }
 }
 // Whether the scene's light is a chosen sun: a uniform on the decks that are up.
 setLit(lit){const next=Boolean(lit);if(next===this.lit)return;this.lit=next;
  for(const r of this.ready.values()){const uniforms=r.deck?.appearance?.material?.uniforms;if(uniforms)uniforms.lit=next?1:0;}}
 set(id,record,shell,top){
  this.clear(id);if(!shell)return;
  const f=record.layout.frame;
  this.records.set(id,{record,shell,top,centre:this.C.Cartesian3.fromDegrees(f.longitude,f.latitude,top)});
 }
 // What a close deck needs besides its picture: where its signs stand, their boards and the deck's outline. Worked out
 // one piece a tick while the picture is on its way, so that the frame that puts the deck up only has to do that.
 prepare(entry,whole=false){
  const parts=entry.parts??={},{layout}=entry.record,{points,texture}=entry.shell;
  const pieces={signs:()=>signsOf(layout),
   cap:()=>shellMesh(points,texture,{rows:[[-1,0],[0,1]],capHeight:0}).cap,
   boards:()=>parts.signs.length?{mesh:signMesh(parts.signs,layout.frame.heading_deg),canvas:signAtlas(parts.signs,this.createCanvas)}:null};
  for(const [name,make] of Object.entries(pieces))if(!(name in parts)){parts[name]=make();if(!whole)break;}
  return parts;
 }
 build(id,entry,prepared){
  const {C,scene,createCanvas}=this,{record,top}=entry,f=record.layout.frame;
  // At most two close ports, 4096 px each. No high-resolution canvas for distant ports.
  const painted=prepared??paintApron(record.layout,record.name,createCanvas,{maxPixels:APRON_PIXELS,maxPixelsPerMetre:48});
  const matrix=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(f.longitude,f.latitude,top+.028));
  // Cesium caches the fabric template and clones it for the next port. A DOM
  // canvas cannot be cloned by that path: bind it after constructing the material.
  // Material updates imageDimensions after the actual texture upload. Until
  // then discard the overlay, retaining the existing apron instead of flashing white.
  const material=pavement(C,painted.width_m,painted.depth_m);
  material.uniforms.deckShare=0;material.uniforms.deckWeather=skyVector(C,scene);
  material.uniforms.image=painted.texture??painted.canvas;material.uniforms.lit=this.lit?1:0;
  let deck,sign,signMaterial;
  try {
   const {cap,signs,boards}=this.prepare(entry,true);
   entry.parts=null;
   deck=primitive(C,scene,cap,matrix,material,`vertiport:${id}:pilot-deck`);
   if(boards){
    signMaterial=signFace(C);
    signMaterial.uniforms.image=boards.canvas;sign=primitive(C,scene,boards.mesh,matrix,signMaterial,`vertiport:${id}:pilot-signs`);
   }
   return {deck,sign,painted,signs,centre:entry.centre,worldToDeck:C.Matrix4.inverseTransformation(matrix,new C.Matrix4()),
     turn:rotationOf(-(f.heading_deg??0)),local:new C.Cartesian3(),forward:new C.Cartesian3()};
  }catch(error){if(deck)scene.primitives.remove(deck);if(sign)scene.primitives.remove(sign);material.destroy();signMaterial?.destroy();throw error;}
 }
 // Keep the base resolution under the detail while textures arrive. Update
 // per draw on a flight (and also on the regular layer tick for other views).
 updateCoverage(){
  const p=this.scene.camera?.positionWC;
  if(!p||!this.ready.size)return;
  const now=performance.now();
  for(const r of this.ready.values()){
   if(!r.centre||!r.deck.ready||r.since===undefined&&heldBack(this.C,this.scene,r.deck))continue;
   r.since??=now;
   const age=(now-r.since)*.001;
   const share=apronCoverage(this.C.Cartesian3.distance(p,r.centre),age);
   const uniforms=r.deck.appearance.material.uniforms;
   if(uniforms.deckShare!==share)uniforms.deckShare=share;
   if(age<.32)this.scene.requestRender?.();
  }
 }
 // The drawing matrix already includes the flight attitude and its real-world
 // position. Work in this deck's design frame, including rotated/radial layouts.
 contact(model,span){
  this.updateCoverage();
  for(const record of this.ready.values()){
   const {footprint,nose}=record.deck.appearance.material.uniforms,at=this.footprintOn(record,model,span);
   if(!at){footprint.w=0;continue;}
   footprint.x=at.x;footprint.y=at.y;footprint.z=at.size;footprint.w=at.strength;
   nose.x=at.ahead;nose.y=at.aside;
  }
 }
 // The aircraft that are not the followed one, `others` as [{model,span}]: up to eight on each deck, part of the deck's
 // own drawing (no draw of their own).
 contacts(others){
  for(const record of this.ready.values()){
   const uniforms=record.deck.appearance.material.uniforms;
   let n=0;
   for(const {model,span} of others){
    const at=n<8?this.footprintOn(record,model,span):null;
    if(!at)continue;
    const into=uniforms[PARKED[n++]];
    into.x=at.x;into.y=at.y;into.z=Math.atan2(at.aside,at.ahead);into.w=Math.floor(at.size*10)+.9*at.strength;
   }
   for(;n<8;n++)uniforms[PARKED[n]].w=0;
  }
 }
 // Where an aircraft stands over a deck, in the deck's design frame, or nothing for one that is not over it.
 footprintOn({painted,turn,worldToDeck,local,forward},model,span){
  if(!model||model.isDestroyed?.()||!model.show||!model.ready||!(span>0))return null;
  const {C}=this,{cos,sin}=turn,pose=model.modelMatrix;
  C.Matrix4.getTranslation(pose,local);
  C.Matrix4.multiplyByPoint(worldToDeck,local,local);
  const lift=Math.max(0,local.z)/span;
  if(local.z<-.5||lift>=.55)return null;
  const at=this.standing??={};
  at.x=local.x*cos+local.y*sin-painted.origin_m[0];
  at.y=local.y*cos-local.x*sin-painted.origin_m[1];
  if(painted.width_m&&!(at.x>-span&&at.y>-span&&at.x<painted.width_m+span&&at.y<painted.depth_m+span))return null;
  at.size=span*(1+lift);
  at.strength=(1-lift/.55)**2;
  C.Matrix4.multiplyByPointAsVector(pose,C.Cartesian3.UNIT_X,forward);
  C.Matrix4.multiplyByPointAsVector(worldToDeck,forward,forward);
  const length=Math.hypot(forward.x,forward.y)||1;
  at.ahead=(forward.x*cos+forward.y*sin)/length;
  at.aside=(forward.y*cos-forward.x*sin)/length;
  return at;
 }
 // A high-speed pass can travel 700 m while a 4096² image arrives.
 // Only approaching decks get this lead. The visible 650/850 m hysteresis
 // and two-port limit apply independently of when the image was prepared.
 pump(){
  for(const job of this.uploads.values())if(job.advance())break;
 }
 tick(){
  this.updateCoverage();
  this.pendingVisible=false;
  const {C}=this,p=this.scene.camera?.positionWC;if(!p)return;
  const prev=this.lastEye??={x:p.x,y:p.y,z:p.z};
  const dx=p.x-prev.x,dy=p.y-prev.y,dz=p.z-prev.z;
  const step2=dx*dx+dy*dy+dz*dz;
  prev.x=p.x;prev.y=p.y;prev.z=p.z;
  let first,second;
  if(this.visible)for(const [id,e] of this.records){
   const d=C.Cartesian3.distance(p,e.centre);
   const closing=d<e.distance;
   e.distance=d;
   const staged=this.uploads.has(id);
   // A falling range alone includes tangential passes. Start an expensive
   // upload only when the projected track enters the 850 m retention zone.
   // Keep a staged image through a turn and always admit the actual close view.
   let approach=closing;
   if(closing&&!staged&&d>=850&&d<1350&&step2>1e-6){
    const along=(e.centre.x-p.x)*dx+(e.centre.y-p.y)*dy+(e.centre.z-p.z)*dz;
    approach=along>0 && d*d-along*along/step2<850*850;
   }
   const reach=this.ready.has(id)?850:this.beginUpload&&(approach||staged)?1350:650;
   if(d>=reach||this.failed.has(id))continue;
   if(!first||d<first.d){second=first;first={id,e,d};}
   else if(!second||d<second.d)second={id,e,d};
  }
  const outside=id=>id!==first?.id&&id!==second?.id;
  for(const candidate of [first,second]){
   if(!candidate||candidate.d>=650)continue;
   const drawn=this.ready.get(candidate.id);
   if(!drawn||drawn.deck?.ready===false||drawn.sign?.ready===false)this.pendingVisible=true;
  }
  for(const id of this.ready.keys())if(outside(id))this.release(id);
  for(const id of this.uploads.keys())if(outside(id))this.cancelUpload(id);
  for(const candidate of [first,second]){
   if(!candidate||this.ready.has(candidate.id))continue;
   const {id,e,d}=candidate;
   let job=this.uploads.get(id);
   if(this.beginUpload&&!job){
    job=this.beginUpload(e);
    this.uploads.set(id,job);
    if(!job.failed)return;
   }
   if(job?.failed){
    // No worker or no OffscreenCanvas. Keep the original painter available.
    this.cancelUpload(id);
    this.beginUpload=null;
    job=null;
   }
   // The deck's kit is on its way from the worker and brings the places of the signs with it.
   const waits=signsAwaited(e.record.layout);
   if(job&&!job.finished&&!waits){try{this.prepare(e);}catch{/* building it says what is wrong */}}
   if(d>=650||job&&!job.finished||waits)continue;
   const painted=job?.take();
   this.uploads.delete(id);
   try{this.ready.set(id,this.build(id,e,painted));}
   catch(error){
    this.freeImage(painted);
    this.failed.add(id);
    console.warn('Vertiport close detail unavailable; base apron retained',id,error);
   }
   return;
  }
 }
 cancelUpload(id){
  this.uploads.get(id)?.destroy();
  this.uploads.delete(id);
  // An approach that was given up: what `prepare` had ready for it (the picture of the signs) goes as well.
  const entry=this.records.get(id);
  if(entry)entry.parts=null;
 }
 freeImage(painted){
  // A material takes ownership on update. A deck removed before its first
  // draw still owns its completed texture here.
  if(painted?.texture&&!painted.texture.isDestroyed?.())painted.texture.destroy();
 }
 release(id){
  const r=this.ready.get(id);
  if(!r)return;
  for(const p of [r.deck,r.sign])if(p){
   const material=p.appearance?.material;
   this.scene.primitives.remove(p);
   if(material&&!material.isDestroyed?.())material.destroy?.();
  }
  this.freeImage(r.painted);
  this.ready.delete(id);
 }
 clear(id){
  this.cancelUpload(id);this.release(id);this.records.delete(id);this.failed.delete(id);
 }
 setVisible(v){
  this.visible=v;
  if(!v){
   this.pendingVisible=false;
   for(const id of this.ready.keys())this.release(id);
   for(const id of this.uploads.keys())this.cancelUpload(id);
  }
 }
 destroy(){
  this.stopUpload?.();this.stopUpload=null;
  for(const id of [...this.records.keys()])this.clear(id);
 }
}

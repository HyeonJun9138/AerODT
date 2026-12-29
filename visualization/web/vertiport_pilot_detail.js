// Close-range presentation only. Never changes stands, taxi paths or contact heights.
import {COVERAGE_GLSL} from './building_streaming.js';
import {ApronUpload,APRON_PIXELS} from './apron_upload.js';
import {heldBack} from './parallel_shader_compile.js';
import {skyVector} from './kp2_optics.js';
import {paintApron, rotateLayout} from './vertiport_paint.js';
import {shellMesh, rotatePoint, rotationOf, boundsOf, cornerRadius, roundedOutline} from './vertiport_shell.js';
import {SUN_SHADING} from './vertiport_materials.js';
import {displayOnly} from './display_only.js';

const segmentDistance=(p,a,b)=>{const x=b[0]-a[0],y=b[1]-a[1],n=x*x+y*y,t=n?Math.max(0,Math.min(1,((p[0]-a[0])*x+(p[1]-a[1])*y)/n)):0;return Math.hypot(p[0]-a[0]-t*x,p[1]-a[1]-t*y);};
function inside(p,ring){let yes=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])yes=!yes;}return yes;}

// Signs occupy only verified free strips outside every operational circle and lane.
// Dense custom layouts may have no free strip: omit the physical sign in that case.
export function pilotSigns(layout){
 const l=rotateLayout(layout,0),corners=l.platform?.corners_m??[],placed=[];
 if(corners.length<3)return placed;
 const bounds=boundsOf(corners),ring=l.platform?.outline_m?.length>=3?l.platform.outline_m:roundedOutline(corners,cornerRadius(bounds.max[0]-bounds.min[0],bounds.max[1]-bounds.min[1],l.platform?.corner_radius_m));
 const zones=[...(l.fatos??[]).map(f=>({...f,kind:'FATO',clearance:f.safety_radius_m??f.radius_m})),...(l.gates??[]).map(g=>({...g,kind:'GATE',clearance:g.radius_m}))];
 const obstacles=[...(l.chargers??[]),...(l.boarding_points??[])];
 for(const zone of zones){
  const radius=.95;
  const access=(l.edges??[]).find(e=>e.from===zone.id||e.to===zone.id);
  const other=access?.from===zone.id?access.points_m?.[1]:access?.points_m?.at(-2);
  const approach=other?Math.atan2(other[1]-zone.center_m[1],other[0]-zone.center_m[0]):Math.atan2(-zone.center_m[1],-zone.center_m[0]);
  let best=null;
  for(const extra of [1.55,2.5,3.5,5])for(let k=0;k<32;k++){
   const a=k*Math.PI/16,p=[zone.center_m[0]+(zone.clearance+extra)*Math.cos(a),zone.center_m[1]+(zone.clearance+extra)*Math.sin(a)];
   if(!inside(p,ring)||ring.some((v,i)=>segmentDistance(p,v,ring[(i+1)%ring.length])<radius+.5))continue;
   if(zones.some(z=>Math.hypot(p[0]-z.center_m[0],p[1]-z.center_m[1])<z.clearance+radius))continue;
   if((l.edges??[]).some(e=>e.points_m.some((v,i)=>i&&segmentDistance(p,e.points_m[i-1],v)<e.width_m/2+radius+.5)))continue;
   if((l.terminal?.deck_walkways_m??[]).some(path=>path.some((v,i)=>i&&segmentDistance(p,path[i-1],v)<radius+1.5)))continue;
   if(obstacles.some(b=>{
    const wall=b.lounge?.corners_m;
    if(wall?.length>=3)return inside(p,wall)||wall.some((v,i)=>segmentDistance(p,v,wall[(i+1)%wall.length])<radius+.5);
    const side=l.dimensions?.charger_size_m??3;
    return Math.hypot(p[0]-b.center_m[0],p[1]-b.center_m[1])<Math.hypot(...(b.size_m??[side,side]))/2+radius+.5;
   }))continue;
   if(placed.some(s=>Math.hypot(p[0]-s.design[0],p[1]-s.design[1])<radius*2+.5))continue;
   // The side of the access lane is legible to an arriving pilot; neither a
   // random compass bearing nor a nearby unrelated stand is an anchor.
   const delta=Math.atan2(Math.sin(a-approach),Math.cos(a-approach));
   const side=Math.abs(Math.abs(delta)-Math.PI/2);
   const score=side*8+extra*2+Math.hypot(...p)*.001;
   if(!best||score<best.score)best={p,score};
  }
  if(best){const toward=[zone.center_m[0]-best.p[0],zone.center_m[1]-best.p[1]],n=Math.hypot(...toward)||1;
   placed.push({id:String(zone.id??zone.marking),kind:zone.kind,role:zone.role,design:best.p,
    center:rotatePoint(best.p,rotationOf(Number(layout.frame?.heading_deg)||0)),
    normal:rotatePoint(toward.map(v=>v/n),rotationOf(Number(layout.frame?.heading_deg)||0)),radius});}
 }
 return placed;
}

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
  // One triangular prism shows the same ID from three approach directions.
  // Its front side faces the access lane; the position and safety envelope
  // come unchanged from pilotSigns().
  const point=(forward,side)=>[s.center[0]+normal[0]*forward+tangent[0]*side,
    s.center[1]+normal[1]*forward+tangent[1]*side];
  const vertices=[point(radius*.5,-radius*Math.sqrt(3)/2),
    point(radius*.5,radius*Math.sqrt(3)/2),point(-radius,0)];
  const row=Math.floor(index/columns),column=index%columns,u0=column/columns,u1=(column+1)/columns,v0=1-(row+1)/rows,v1=1-row/rows;
  vertices.forEach((p,i)=>{const q=vertices[(i+1)%3];quad(m,[[...p,.48],[...q,.48],[...q,1.28],[...p,1.28]],[[u0,v0],[u1,v0],[u1,v1],[u0,v1]]);});
  const solid=Array.from({length:4},()=>[u0+.002/columns,(v0+v1)/2]);
  const cap=m.positions.length/3;
  vertices.forEach(p=>{m.positions.push(...p,1.28);m.normals.push(0,0,1);m.st.push(...solid[0]);});
  m.indices.push(cap,cap+1,cap+2);
  for(const vertex of vertices){const inset=vertex.map((v,k)=>s.center[k]+(v-s.center[k])*.83);
   const foot=[[-.055,-.055],[.055,-.055],[.055,.055],[-.055,.055]]
    .map(([x,y])=>[inset[0]+x,inset[1]+y]);
   foot.forEach((v,i)=>quad(m,[[...v,0],[...foot[(i+1)%4],0],[...foot[(i+1)%4],.48],[...v,.48]],solid));}
 });return m;
}
function signAtlas(signs,createCanvas){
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
 if(lit>0.5){vec3 up=normalize(czm_normal*vec3(0.0,0.0,1.0));c=aerodtSunLit(c,up,up,normalize(czm_lightDirectionEC));}
 m.diffuse=c;m.alpha=1.;return m;}`;

// Share the exact fabric and vertex layout with the loading-screen sample.
// No 4096 pixel apron, worker, canvas or sign atlas is needed for that draw.
function pavement(C,width,depth){
 return new C.Material({translucent:false,fabric:{type:'PilotPavementV7',uniforms:{deckShare:1,
   image:C.Material.DefaultImageId,metres:new C.Cartesian2(width,depth),lit:0,
   deckWeather:new C.Cartesian4(1,0,0,0),
   footprint:new C.Cartesian4(0,0,1,0),nose:new C.Cartesian2(1,0)},source:PAVEMENT}});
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
  const pieces={signs:()=>pilotSigns(layout),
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
  if(!this.ready.size)return;
  const {C}=this;
  const active=model&&!model.isDestroyed?.()&&model.show&&model.ready&&span>0;
  for(const {deck,painted,turn,worldToDeck,local,forward} of this.ready.values()){
   const uniforms=deck.appearance.material.uniforms,{footprint,nose}=uniforms;
   if(!active){footprint.w=0;continue;}
   const pose=model.modelMatrix;
   C.Matrix4.getTranslation(pose,local);
   C.Matrix4.multiplyByPoint(worldToDeck,local,local);
   const lift=Math.max(0,local.z)/span;
   if(local.z<-.5||lift>=.55){footprint.w=0;continue;}
   const {cos,sin}=turn;
   footprint.x=local.x*cos+local.y*sin-painted.origin_m[0];
   footprint.y=local.y*cos-local.x*sin-painted.origin_m[1];
   footprint.z=span*(1+lift);
   footprint.w=(1-lift/.55)**2;
   C.Matrix4.multiplyByPointAsVector(pose,C.Cartesian3.UNIT_X,forward);
   C.Matrix4.multiplyByPointAsVector(worldToDeck,forward,forward);
   const length=Math.hypot(forward.x,forward.y)||1;
   nose.x=(forward.x*cos+forward.y*sin)/length;
   nose.y=(forward.y*cos-forward.x*sin)/length;
  }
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
   if(job&&!job.finished){try{this.prepare(e);}catch{/* building it says what is wrong */}}
   if(d>=650||job&&!job.finished)continue;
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

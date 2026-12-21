// The terminal floor in 3D, seen as a tycoon game sees a building: from above at a slant, the roof off, the walls
// glass, every facility a model, every passenger a person walking, queueing and sitting. Local axes x east, y north,
// z up, in metres, the floor's middle at the origin (terminal_design.py).
//
// Nothing here decides anything: the terminal and the passengers' tracks come from the server
// (POST /terminal/check, /terminal/analyze). This draws them, and answers what is under the pointer.
const RAD=Math.PI/180;
const MODEL_ROOT='/visual-assets/procedural/terminal_furniture/';
const PEOPLE_ROOT='/visual-assets/people/civilian/';
const CAST={passenger:['aerodt_person_01','aerodt_person_02','aerodt_person_03','aerodt_person_04','aerodt_person_05',
  'aerodt_person_06','aerodt_person_07','aerodt_person_08'],officer:['aerodt_officer_01'],staff:['aerodt_staff_01'],
  crew:['aerodt_ground_crew_01','aerodt_ground_crew_02']};
// Who works at a facility. Where they stand is the kind's own (`staff_m`, the model's anchor, from the server).
const STAFF={id_check:'officer',security_lane:'officer',cafe_counter:'staff',shop:'staff',gate:'staff'};
const FALLBACK_COLOUR={entrance:'#8f9aa2',exit:'#7fa58f',kiosk:'#d7dde2',id_check:'#5c7f99',security_lane:'#6c7f8c',cafe_counter:'#9b6d47',
  table_set:'#b48a62',shop:'#c9a15a',restroom:'#9fb6c7',lounge_seats:'#56707f',sofa:'#7c6a5c',gate:'#4f8f78',info_board:'#1f2a31',
  queue_post:'#b9c2c8',plant:'#4d7f45',bin:'#7d8b93'};
export const PEOPLE_BUDGET=90;
const STATE_CLIP=['walk','idle','idle','sit','idle',null,null];
export const TYCOON_CONTROLS='왼쪽 끌기 이동, 오른쪽 끌기 회전, 휠 확대, 클릭 선택';

/**
 * Where a track puts a person at time t: {x, y, state, heading, moving}, or null before it starts and after it ends.
 * A track is [t, x, y, state, heading] five at a time (terminal_flow.py); a heading of -1 is the way they walk.
 */
export const TRACK_STRIDE=5;
export function trackAt(track,t){
  const S=TRACK_STRIDE,n=track.length/S;
  if(!n||t<track[0])return null;
  let lo=0,hi=n-1;
  while(lo<hi){const mid=(lo+hi+1)>>1;if(track[mid*S]<=t)lo=mid;else hi=mid-1;}
  const i=lo,state=track[i*S+3],own=track[i*S+4];
  if(state===6&&t>=track[i*S])return null;
  const x0=track[i*S+1],y0=track[i*S+2];
  if(i+1>=n)return {x:x0,y:y0,state,moving:false,heading:own>=0?own:null};
  const t0=track[i*S],t1=track[(i+1)*S],x1=track[(i+1)*S+1],y1=track[(i+1)*S+2];
  const span=t1-t0,f=span>1e-6?Math.min(1,Math.max(0,(t-t0)/span)):1;
  const dx=x1-x0,dy=y1-y0,moving=(state===0||state===1)&&Math.hypot(dx,dy)>0.05&&f<1;
  return {x:x0+dx*f,y:y0+dy*f,state,moving,heading:moving?Math.atan2(dx,dy)/RAD:own>=0?own:null};
}

/** A facility's own frame on the floor (terminal_design.to_floor). */
export function toFloor(item,[lx,lz]){
  const h=(item.heading_deg??0)*RAD,c=Math.cos(h),s=Math.sin(h);
  return [item.x+lx*c+lz*s,item.y-lx*s+lz*c];
}

export class TerminalScene3d{
  constructor({host,document=globalThis.document,window:win=globalThis.window,kinds=[]}){
    Object.assign(this,{host,document,window:win});
    this.kinds=new Map(kinds.map(kind=>[kind.id,kind]));
    this.disposed=false;this.frame=null;
    this.items=new Map();this.people=[];this.staff=new Map();this.heat=[];this.statics=[];
    this.camera={target:[0,0,0],yaw:-35,pitch:-48,range:60};
    this.container=document.createElement('div');this.container.className='tt-3d';
    this.container.setAttribute('aria-label',`터미널 3D. ${TYCOON_CONTROLS}`);
    this.credits=document.createElement('div');this.credits.hidden=true;
    host.append(this.container,this.credits);
    this.ready=this.start();
  }
  async start(){
    const [engine,release,memory,pace]=await Promise.all([import('/static/startup_resources.js'),import('/visualization/webgl_release.js'),
      import('/visualization/memory_class.js').catch(()=>null),import('/visualization/frame_pace.js').catch(()=>null)]);
    await Promise.all([engine.loadStartupEngine({document:this.document}),engine.loadStartupStylesheet({document:this.document})]);
    const C=this.C=globalThis.Cesium;
    if(!C||this.disposed)throw new Error('3D 엔진 사용 불가');
    this.release=release.releaseWidgetContext;
    // A handheld page (memory_class.js): one sample a pixel with the edges smoothed after, a smaller shadow map.
    const hand=memory?.handheld?.()?memory.HANDHELD:null;
    const widget=this.widget=new C.CesiumWidget(this.container,{globe:false,skyBox:false,baseLayer:false,scene3DOnly:true,
      shouldAnimate:false,requestRenderMode:true,maximumRenderTimeChange:Infinity,showRenderLoopErrors:false,
      creditContainer:this.credits,msaaSamples:hand?1:4});
    pace?.paceWidget(widget);
    const scene=this.scene=widget.scene;
    this.enu=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(0,0,0));
    this.inverse=C.Matrix4.inverse(this.enu,new C.Matrix4());
    try{
      scene.skyAtmosphere=new C.SkyAtmosphere();scene.skyAtmosphere.show=true;
      widget.clock.currentTime=C.JulianDate.fromIso8601('2026-03-20T12:00:00Z');
    }catch{}
    scene.fog.enabled=false;scene.highDynamicRange=false;
    // A high sun from the south-east: the room is lit as by daylight through a glass roof, with soft shadows.
    scene.light=new C.DirectionalLight({direction:this.vector(-.32,.38,-.87),intensity:1.9});
    if(hand&&scene.postProcessStages?.fxaa)scene.postProcessStages.fxaa.enabled=true;
    try{scene.shadowMap.enabled=true;scene.shadowMap.softShadows=true;scene.shadowMap.size=hand?hand.shadowMap:2048;scene.shadowMap.maximumDistance=260;scene.shadowMap.darkness=.55;}catch{}
    scene.screenSpaceCameraController.enableInputs=false;
    this.heatLayer=scene.primitives.add(new C.PrimitiveCollection());
    this.facilityLayer=scene.primitives.add(new C.PrimitiveCollection());
    this.peopleLayer=scene.primitives.add(new C.PrimitiveCollection());
    this.marks=scene.primitives.add(new C.PolylineCollection());
    this.controls();
    this.visibility=()=>{
      if(this.disposed)return;
      const visible=Boolean(this.container.clientWidth&&this.container.clientHeight&&!this.document.hidden);
      widget.useDefaultRenderLoop=visible;
      // A box of another size keeps the floor's middle where the panels leave room for it (and the whole hall, if framed).
      if(visible){widget.resize();if(this.framed&&this.size)this.fit();else this.applyCamera();}
    };
    this.observer=new (this.window.ResizeObserver??class{observe(){}disconnect(){}})(this.visibility);
    this.observer.observe(this.container);
    this.document.addEventListener('visibilitychange',this.visibility);this.visibility();
    return this;
  }
  vector(x,y,z){const C=this.C;return C.Cartesian3.normalize(C.Matrix4.multiplyByPointAsVector(this.enu,new C.Cartesian3(x,y,z),new C.Cartesian3()),new C.Cartesian3());}
  world(x,y,z=0){const C=this.C;return C.Matrix4.multiplyByPoint(this.enu,new C.Cartesian3(x,y,z),new C.Cartesian3());}
  local(position){const C=this.C,p=C.Matrix4.multiplyByPoint(this.inverse,position,new C.Cartesian3());return [p.x,p.y,p.z];}
  matrix(x,y,z,headingDeg=0,scale){
    const C=this.C,local=C.Matrix4.fromTranslationQuaternionRotationScale(new C.Cartesian3(x,y,z),
      C.Quaternion.fromAxisAngle(C.Cartesian3.UNIT_Z,-headingDeg*RAD),scale??new C.Cartesian3(1,1,1));
    return C.Matrix4.multiply(this.enu,local,new C.Matrix4());
  }
  // A glTF that faces +Z, Y up (people and furniture alike), turned so its front faces `heading` (compass).
  modelMatrix(x,y,z,heading,out){
    const C=this.C;
    return C.Transforms.headingPitchRollToFixedFrame(this.world(x,y,z),new C.HeadingPitchRoll((heading-90)*RAD,0,0),undefined,undefined,out??new C.Matrix4());
  }
  request(){
    if(!this.scene||this.frame!=null||this.disposed)return;
    this.frame=this.window.requestAnimationFrame(()=>{this.frame=null;if(!this.disposed)this.scene.requestRender();});
  }

  // ---- the camera, as a tycoon game has it -------------------------------------------------------------------
  controls(){
    const canvas=this.scene.canvas;let drag=null;
    const down=event=>{
      if(event.button===2||event.button===1){event.preventDefault();drag={kind:event.button===2?'orbit':'pan',x:event.clientX,y:event.clientY,id:event.pointerId};canvas.setPointerCapture?.(event.pointerId);}
    };
    const move=event=>{
      if(!drag||drag.id!==event.pointerId)return;
      const dx=event.clientX-drag.x,dy=event.clientY-drag.y;drag.x=event.clientX;drag.y=event.clientY;
      if(drag.kind==='orbit'){this.framed=false;this.camera.yaw=(this.camera.yaw+dx*.35)%360;this.camera.pitch=Math.max(-88,Math.min(-12,this.camera.pitch-dy*.25));}
      else this.panBy(dx,dy);
      this.applyCamera();
    };
    const up=event=>{if(drag?.id===event.pointerId)drag=null;};
    const wheel=event=>{
      event.preventDefault();this.framed=false;
      const delta=Math.max(-300,Math.min(300,event.deltaY*(event.deltaMode===1?16:1)));
      // toward what is under the pointer, as a map zooms
      const r=canvas.getBoundingClientRect(),x=event.clientX-r.left,y=event.clientY-r.top,before=this.floorAt(x,y);
      this.camera.range=Math.max(5,Math.min(this.maxRange??220,this.camera.range*Math.exp(delta*.0009)));this.applyCamera();
      const after=this.floorAt(x,y);
      if(before&&after){this.camera.target[0]+=before[0]-after[0];this.camera.target[1]+=before[1]-after[1];this.clampTarget();this.applyCamera();}
    };
    const listeners={pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,contextmenu:event=>event.preventDefault(),wheel};
    for(const [name,fn] of Object.entries(listeners))canvas.addEventListener(name,fn,{passive:false});
    this.detach=()=>{for(const [name,fn] of Object.entries(listeners))canvas.removeEventListener(name,fn);};
  }
  panBy(dx,dy){
    this.framed=false;
    const yaw=this.camera.yaw*RAD,metres=this.camera.range/Math.max(300,this.container.clientHeight)*1.6;
    this.camera.target[0]+=metres*(-dx*Math.cos(yaw)-dy*Math.sin(yaw));
    this.camera.target[1]+=metres*(dx*Math.sin(yaw)-dy*Math.cos(yaw));
    this.clampTarget();
  }
  clampTarget(){
    const [w,d]=this.size??[60,40];
    this.camera.target[0]=Math.max(-w,Math.min(w,this.camera.target[0]));this.camera.target[1]=Math.max(-d,Math.min(d,this.camera.target[1]));
  }
  // Turned while the whole hall is framed, it is framed again from the new side.
  turn(degrees){this.camera.yaw=(this.camera.yaw+degrees)%360;if(this.framed)this.fit();else this.applyCamera();}
  // 전체: the whole hall, its floor and the top of its walls, in what the panels leave (until the operator moves the view,
  // it is framed again whenever that changes).
  fit(){
    const [w,d]=this.size??[48,30];
    this.maxRange=Math.hypot(w,d)*3;this.camera.target=[0,0,0];this.camera.range=this.wholeRange(w,d);this.framed=true;this.applyCamera();
  }
  applyCamera(){
    if(!this.scene)return;
    const C=this.C,c=this.camera;
    this.scene.camera.lookAt(this.world(...this.aim()),new C.HeadingPitchRange(c.yaw*RAD,c.pitch*RAD,c.range));
    this.scene.camera.lookAtTransform(C.Matrix4.IDENTITY);
    this.request();
  }
  // What of the box the studio's floating panels cover, in pixels from each edge: what the camera turns about is kept in
  // the middle of the rest (DESIGN.md "바깥과 안": the floor is not hidden behind the GUI).
  setCover(cover){
    this.cover={left:0,right:0,top:0,bottom:0,...(cover??{})};
    if(this.framed&&this.size)this.fit();else this.applyCamera();
  }
  // The part of the box the panels leave: the pixels given up at each edge (never more than half the box each way) and the
  // focal length in pixels (Cesium's field of view spans the longer side). Null before the box has a size.
  sight(){
    const width=this.container.clientWidth,height=this.container.clientHeight;if(!width||!height||!this.scene)return null;
    const cover=this.cover??{},give=(whole,a=0,b=0)=>{a=Math.max(0,a||0);b=Math.max(0,b||0);const k=a+b>whole*.5?whole*.5/(a+b):1;return [a*k,b*k];};
    const [left,right]=give(width,cover.left,cover.right),[top,bottom]=give(height,cover.top,cover.bottom);
    return {width,height,left,right,top,bottom,focal:Math.max(width,height)/2/Math.tan((this.scene.camera.frustum.fov??Math.PI/3)/2)};
  }
  // The point the camera looks at: the target, set off in the screen's plane so that the target stands in the middle of
  // what the panels leave.
  aim(){
    const c=this.camera,target=[c.target[0],c.target[1],c.target[2]??0],s=this.sight();
    if(!s||!(s.left||s.right||s.top||s.bottom))return target;
    const k=c.range/s.focal,a=(s.left-s.right)/2*k,b=(s.top-s.bottom)/2*k,yaw=c.yaw*RAD,down=-c.pitch*RAD;
    return [target[0]-a*Math.cos(yaw)+b*Math.sin(yaw)*Math.sin(down),target[1]+a*Math.sin(yaw)+b*Math.cos(yaw)*Math.sin(down),target[2]+b*Math.cos(down)];
  }
  // How far back the camera stands, from where it looks, for the hall to fill 90% of what the panels leave: its floor, the
  // top of its walls (4 m) and the door canopies (4 m out). Each corner is placed as seen from the camera set off towards
  // that part.
  wholeRange(w,d){
    const s=this.sight();if(!s)return Math.hypot(w,d)*.82;
    const wide=(s.width-s.left-s.right)/2/s.focal*.9,high=(s.height-s.top-s.bottom)/2/s.focal*.9;
    const ex=(s.left-s.right)/2/s.focal,ey=(s.top-s.bottom)/2/s.focal,yaw=this.camera.yaw*RAD,down=-this.camera.pitch*RAD;
    let range=5;
    for(const x of [-w/2-4,w/2+4])for(const y of [-d/2-4,d/2+4])for(const z of [0,4]){
      const rx=x*Math.cos(yaw)-y*Math.sin(yaw),ry=x*Math.sin(yaw)+y*Math.cos(yaw);
      const depth=ry*Math.cos(down)-z*Math.sin(down),up=ry*Math.sin(down)+z*Math.cos(down);
      range=Math.max(range,Math.max(Math.abs(rx-ex*depth)/wide,Math.abs(up+ey*depth)/high)-depth);
    }
    return Math.min(range,this.maxRange??Infinity);
  }
  /** The floor point under a canvas position, [x, y] in local metres, or null. */
  floorAt(x,y){
    const C=this.C;if(!C)return null;
    const ray=this.scene.camera.getPickRay(new C.Cartesian2(x,y));
    if(!ray)return null;
    const plane=C.Plane.fromPointNormal(this.world(0,0,0),this.vector(0,0,1));
    const hit=C.IntersectionTests.rayPlane(ray,plane);
    if(!hit)return null;
    const [lx,ly]=this.local(hit);return [lx,ly];
  }
  /** The facility id under a canvas position, or null. */
  facilityAt(x,y){
    const picked=this.scene?.pick(new this.C.Cartesian2(x,y));
    return picked?.id?.terminalFacility??picked?.primitive?.id?.terminalFacility??null;
  }

  // ---- the building -----------------------------------------------------------------------------------------
  // A one-storey terminal hall as one is built: a stone plinth the floor stands on, a curtain wall of tall clear glass
  // on slender aluminium mullions with a fritted band and transom above, stone corner piers, steel columns inside the
  // glass line, and a white roof edge that oversails the facade -- the roof itself left off, as a tycoon game leaves
  // it, so the hall is seen from above. Round it, granite paving out to the haze. What depends on what is placed
  // inside (floor finishes, canopies over the doors, planters, the drop-off road) is `dress()`.
  building(width,depth){
    const C=this.C,scene=this.scene;
    for(const primitive of this.statics)scene.primitives.remove(primitive);
    this.statics=[];this.size=[width,depth];this.dressed=null;
    const add=primitive=>{this.statics.push(scene.primitives.add(primitive));return primitive;};
    const solid=[],glass=[],frit=[],format=C.PerInstanceColorAppearance.VERTEX_FORMAT;
    const box=(list,x,y,z0,w,d,h,colour,heading=0)=>list.push(new C.GeometryInstance({
      geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(w,d,h),vertexFormat:format}),
      modelMatrix:this.matrix(x,y,z0+h/2,heading),attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(colour))}}));
    // The haze to the horizon, and the paved site round the building.
    add(new C.Primitive({asynchronous:false,geometryInstances:new C.GeometryInstance({
      geometry:new C.PlaneGeometry({vertexFormat:C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT}),modelMatrix:this.matrix(0,0,-.36,0,new C.Cartesian3(2400,2400,1)),
      attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#cbd5d2'))}}),
      appearance:new C.PerInstanceColorAppearance({flat:true,translucent:false})}));
    const site=Math.max(width,depth)+90;
    add(this.textured(this.texture('pavers'),0,0,-.3,site,site,site/7.2,C.ShadowMode.RECEIVE_ONLY));
    // The plinth and the floor.
    box(solid,0,0,-.3,width+1.2,depth+1.2,.3,'#b9b4ab');
    add(this.textured(this.texture('porcelain'),0,0,.004,width,depth,width/7.2,C.ShadowMode.RECEIVE_ONLY,depth/7.2));
    // The facade.
    const H=4.0,sill=.1,transom=3.15,pitch=1.5;
    const runs=[[0,-depth/2,width,0],[0,depth/2,width,0],[-width/2,0,depth,90],[width/2,0,depth,90]];
    for(const [x,y,length,heading] of runs){
      const along=heading?[0,1]:[1,0],across=(w,d)=>heading?[d,w]:[w,d];
      const [sw,sd]=across(length,.22);box(solid,x,y,0,sw,sd,sill,'#454c52');                 // the sill
      const [tw,td]=across(length,.12);box(solid,x,y,transom,tw,td,.07,'#9ea7ad');            // the transom
      const [gw,gd]=across(length,.03);
      box(glass,x,y,sill,gw,gd,transom-sill,'#bfd9e3');box(frit,x,y,transom+.07,gw,gd,H-transom-.07,'#7f97a3');
      const n=Math.max(1,Math.round(length/pitch));
      for(let k=0;k<=n;k++){
        const s=-length/2+k*length/n,[mw,md]=across(.07,.16);
        box(solid,x+along[0]*s,y+along[1]*s,sill,mw,md,H-sill,'#aab2b8');
      }
      // steel columns just inside the glass, every 9 m
      const m=Math.max(1,Math.round(length/9));
      for(let k=1;k<m;k++){
        const s=-length/2+k*length/m,inward=heading?[x>0?-.45:.45,0]:[0,y>0?-.45:.45];
        solid.push(new C.GeometryInstance({geometry:new C.CylinderGeometry({length:H,topRadius:.16,bottomRadius:.16,slices:18,vertexFormat:format}),
          modelMatrix:this.matrix(x+along[0]*s+inward[0],y+along[1]*s+inward[1],H/2),
          attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#eef0f1'))}}));
      }
      // the roof edge: a white fascia with a shadow line, oversailing the glass by 1.2 m and reaching 0.5 m in
      const [fw,fd]=across(length+3.0,1.7),shift=heading?[x>0?.6:-.6,0]:[0,y>0?.6:-.6];
      box(solid,x+shift[0],y+shift[1],H+.12,fw,fd,.42,'#eceeef');
      const [lw,ld]=across(length+2.6,1.5);box(solid,x+shift[0],y+shift[1],H,lw,ld,.12,'#8c959b');
    }
    for(const [cx,cy] of [[-1,-1],[1,-1],[1,1],[-1,1]])box(solid,cx*width/2,cy*depth/2,0,.8,.8,H+.12,'#d6d0c5');   // stone piers
    add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.ENABLED,geometryInstances:solid,
      appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false,closed:true})}));
    const tinted=(list,colour,alpha)=>list.map(g=>{g.attributes.color=C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(colour).withAlpha(alpha));return g;});
    add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.DISABLED,geometryInstances:[...tinted(glass,'#c4dde6',.13),...tinted(frit,'#71889a',.55)],
      appearance:new C.PerInstanceColorAppearance({flat:false,translucent:true,closed:true})}));
    this.dressLayer=add(new C.PrimitiveCollection());
  }

  // What the hall's own layout calls for: wood under the café, carpet under the lounge, a canopy and mats at every
  // door in the facade, planters along the front, and the kerb and drop-off road outside the busiest side.
  dress(terminal){
    const C=this.C;if(!this.dressLayer||!terminal)return;
    const [width,depth]=this.size,items=terminal.facilities;
    const key=JSON.stringify([width,depth,items.filter(f=>['entrance','exit','cafe_counter','table_set','lounge_seats','sofa'].includes(f.kind))
      .map(f=>[f.kind,f.x,f.y,f.heading_deg])]);
    if(key===this.dressed)return;
    this.dressed=key;this.dressLayer.removeAll();
    const add=primitive=>this.dressLayer.add(primitive);
    const span=(kinds,margin)=>{
      let box=null;
      for(const item of items.filter(f=>kinds.includes(f.kind))){
        const kind=this.kinds.get(item.kind),[w,d]=kind?.size_m??[1,1];
        for(const [sx,sz] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
          const [x,y]=toFloor(item,[sx*w/2,sz*d/2]);
          box=box?[Math.min(box[0],x),Math.min(box[1],y),Math.max(box[2],x),Math.max(box[3],y)]:[x,y,x,y];
        }
      }
      if(!box)return null;
      return [Math.max(-width/2+.3,box[0]-margin),Math.max(-depth/2+.3,box[1]-margin),Math.min(width/2-.3,box[2]+margin),Math.min(depth/2-.3,box[3]+margin)];
    };
    const patch=(box,name,z,tile)=>{
      if(!box)return;
      const w=box[2]-box[0],d=box[3]-box[1];
      add(this.textured(this.texture(name),(box[0]+box[2])/2,(box[1]+box[3])/2,z,w,d,w/tile,C.ShadowMode.RECEIVE_ONLY,d/tile));
    };
    patch(span(['cafe_counter','table_set'],1.2),'oak',.008,3.6);
    patch(span(['lounge_seats','sofa'],1.1),'carpet',.008,3.6);
    // Doors in the facade: a canopy over each, on two slim columns, with a mat on the paving.
    const solid=[],format=C.PerInstanceColorAppearance.VERTEX_FORMAT;
    const box=(x,y,z0,w,d,h,colour,heading=0)=>solid.push(new C.GeometryInstance({
      geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(w,d,h),vertexFormat:format}),
      modelMatrix:this.matrix(x,y,z0+h/2,heading),attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(colour))}}));
    const doors=[];
    for(const item of items.filter(f=>f.kind==='entrance'||f.kind==='exit')){
      const sides=[[item.y+depth/2,0,-1],[depth/2-item.y,0,1],[item.x+width/2,-1,0],[width/2-item.x,1,0]];
      const [gap,ox,oy]=sides.reduce((a,b)=>b[0]<a[0]?b:a);
      if(gap>1.5)continue;                                  // a door standing inside the hall has no canopy
      const along=ox?[0,1]:[1,0],wide=(this.kinds.get(item.kind)?.size_m?.[0]??4)+3,out=4.0;
      const [cx,cy]=[ox?Math.sign(ox)*(width/2+out/2):item.x,oy?Math.sign(oy)*(depth/2+out/2):item.y];
      box(cx,cy,3.55,ox?out:wide,ox?wide:out,.22,'#eef0f1');box(cx,cy,3.5,ox?out-.2:wide-.2,ox?wide-.2:out-.2,.05,'#6d7880');
      for(const s of [-1,1]){const px=cx+(ox?Math.sign(ox)*(out/2-.25):along[0]*s*(wide/2-.3)),py=cy+(oy?Math.sign(oy)*(out/2-.25):along[1]*s*(wide/2-.3));
        box(px,py,0,.14,.14,3.55,'#aab2b8');}
      box(ox?Math.sign(ox)*(width/2+1.1):item.x,oy?Math.sign(oy)*(depth/2+1.1):item.y,-.29,ox?1.6:wide-2.6,ox?wide-2.6:1.6,.3,'#3c4044');
      doors.push({side:[ox,oy],at:ox?item.y:item.x,wide});
    }
    // The front: the side with the most doors (south when there are none). Kerb and road beyond the paving.
    const count=side=>doors.filter(d=>d.side[0]===side[0]&&d.side[1]===side[1]).length;
    const front=[[0,-1],[0,1],[-1,0],[1,0]].reduce((a,b)=>count(b)>count(a)?b:a);
    const [fx,fy]=front,length=(fx?depth:width)+60,off=(fx?width:depth)/2+13;
    const road=this.texture('road');
    add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.RECEIVE_ONLY,geometryInstances:new C.GeometryInstance({
      geometry:new C.PlaneGeometry({vertexFormat:C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat}),
      modelMatrix:this.matrix(fx*(off+4.5),fy*(off+4.5),-.29,fx?90:0,new C.Cartesian3(length,9,1))}),
      appearance:new C.MaterialAppearance({translucent:false,closed:false,materialSupport:C.MaterialAppearance.MaterialSupport.TEXTURED,
        material:new C.Material({fabric:{type:'Image',uniforms:{image:road,repeat:new C.Cartesian2(length/24,1)}}})})}));
    box(fx*off,fy*off,-.3,fx?.3:length,fx?length:.3,.15,'#c8c4bb');                                   // the kerb
    // Planters along the front, clear of the doors.
    const planters=[];
    for(let s=-(fx?depth:width)/2+3;s<=(fx?depth:width)/2-3;s+=6.5){
      if(doors.some(d=>d.side[0]===fx&&d.side[1]===fy&&Math.abs(d.at-s)<d.wide/2+2.5))continue;
      const [px,py]=fx?[fx*(width/2+3.2),s]:[s,fy*(depth/2+3.2)];
      box(px,py,-.3,1.3,1.3,.75,'#9a958c');box(px,py,.38,1.12,1.12,.08,'#4b3b2c');
      planters.push([px,py]);
    }
    if(solid.length)add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.ENABLED,geometryInstances:solid,
      appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false,closed:true})}));
    planters.forEach(([px,py],k)=>{
      C.Model.fromGltfAsync({url:`${MODEL_ROOT}plant.glb`,forwardAxis:C.Axis.Z,upAxis:C.Axis.Y,scale:1.5,shadows:C.ShadowMode.CAST_ONLY,
        environmentMapOptions:{enabled:false},modelMatrix:this.modelMatrix(px,py,.46,k*47%360)}).then(model=>{
        if(this.disposed||this.dressed!==key){model.destroy();return;}
        this.dressLayer.add(model);model.readyEvent.addEventListener(()=>this.request());
      }).catch(()=>{});
    });
    this.request();
  }

  // ---- surfaces, painted once and reused ---------------------------------------------------------------------
  texture(name){
    this.textures??=new Map();
    if(!this.textures.has(name))this.textures.set(name,this[`paint_${name}`]());
    return this.textures.get(name);
  }
  canvas(w,h){const c=this.document.createElement('canvas');c.width=w;c.height=h;return [c,c.getContext('2d')];}
  random(seed){let s=seed;return ()=>((s=(s*16807)%2147483647)/2147483647);}
  // Large-format porcelain, 1200 x 600 mm in running bond, warm grey with a soft vein and fine joints. 7.2 m square.
  paint_porcelain(){
    const [canvas,g]=this.canvas(1024,1024),r=this.random(11),px=1024/7.2,tw=1.2*px,th=.6*px;
    for(let row=0;row<12;row++)for(let col=-1;col<7;col++){
      const x=col*tw+(row%2?tw/2:0),y=row*th,tone=196+Math.floor(r()*10)-5;
      g.fillStyle=`rgb(${tone},${tone-5},${tone-12})`;g.fillRect(x,y,tw,th);
      const vein=g.createLinearGradient(x,y,x+tw,y+th);vein.addColorStop(0,'rgba(255,255,255,0)');vein.addColorStop(.4+r()*.2,'rgba(255,255,255,.10)');vein.addColorStop(1,'rgba(255,255,255,0)');
      g.fillStyle=vein;g.fillRect(x,y,tw,th);
    }
    g.lineCap='round';
    for(let k=0;k<26;k++){                                   // a few faint grey veins wandering across the tiles
      let x=r()*1024,y=r()*1024;g.strokeStyle=`rgba(150,146,140,${.06+r()*.08})`;g.lineWidth=.6+r()*1.4;g.beginPath();g.moveTo(x,y);
      for(let s=0;s<6;s++){x+=(r()-.3)*120;y+=(r()-.5)*60;g.lineTo(x,y);}g.stroke();
    }
    for(let k=0;k<9000;k++){const v=180+Math.floor(r()*60);g.fillStyle=`rgba(${v},${v-4},${v-10},.25)`;g.fillRect(r()*1024,r()*1024,1.2,1.2);}
    g.strokeStyle='rgba(128,122,114,.85)';g.lineWidth=1.6;
    for(let row=0;row<=12;row++){g.beginPath();g.moveTo(0,row*th);g.lineTo(1024,row*th);g.stroke();}
    for(let row=0;row<12;row++)for(let col=-1;col<=7;col++){const x=col*tw+(row%2?tw/2:0);g.beginPath();g.moveTo(x,row*th);g.lineTo(x,(row+1)*th);g.stroke();}
    return canvas;
  }
  // Oiled oak boards, 180 mm wide, ends staggered. 3.6 m square.
  paint_oak(){
    const [canvas,g]=this.canvas(1024,1024),r=this.random(23),px=1024/3.6,bw=.18*px;
    for(let i=0;i*bw<1024;i++){
      let y=-r()*400;
      while(y<1024){
        const len=(1.2+r()*1.2)*px,shade=r(),base=[150+shade*28,124+shade*22,96+shade*16];
        g.fillStyle=`rgb(${base.map(Math.round).join(',')})`;g.fillRect(i*bw,y,bw,len);
        for(let k=0;k<7;k++){g.strokeStyle=`rgba(92,70,50,${.07+r()*.10})`;g.lineWidth=.6+r();const gx=i*bw+r()*bw;g.beginPath();g.moveTo(gx,y);
          g.bezierCurveTo(gx+(r()-.5)*8,y+len*.3,gx+(r()-.5)*8,y+len*.7,gx+(r()-.5)*6,y+len);g.stroke();}
        g.fillStyle='rgba(60,38,22,.55)';g.fillRect(i*bw,y,bw,1.5);y+=len;
      }
      g.fillStyle='rgba(60,38,22,.45)';g.fillRect(i*bw,0,1.2,1024);
    }
    return canvas;
  }
  // A dark loop-pile carpet with a quiet woven stripe. 3.6 m square.
  paint_carpet(){
    const [canvas,g]=this.canvas(512,512),r=this.random(37);
    g.fillStyle='#3b4651';g.fillRect(0,0,512,512);
    for(let k=0;k<26000;k++){const v=40+Math.floor(r()*40);g.fillStyle=`rgba(${v},${v+10},${v+20},.35)`;g.fillRect(r()*512,r()*512,1.5,1.5);}
    for(let y=0;y<512;y+=64){g.fillStyle='rgba(120,140,155,.10)';g.fillRect(0,y,512,6);g.fillStyle='rgba(20,26,32,.18)';g.fillRect(0,y+6,512,2);}
    return canvas;
  }
  // Granite pavers, 600 x 300 mm, stretcher bond, two greys. 7.2 m square.
  paint_pavers(){
    const [canvas,g]=this.canvas(1024,1024),r=this.random(53),px=1024/7.2,pw=.6*px,ph=.3*px;
    g.fillStyle='#8f8c86';g.fillRect(0,0,1024,1024);
    for(let row=0;row*ph<1024;row++)for(let col=-1;col*pw<1024;col++){
      const x=col*pw+(row%2?pw/2:0),tone=r()<.15?156+r()*8:166+r()*10;
      g.fillStyle=`rgb(${Math.round(tone)},${Math.round(tone-2)},${Math.round(tone-6)})`;g.fillRect(x+1,row*ph+1,pw-2,ph-2);
    }
    for(let k=0;k<14000;k++){const v=130+Math.floor(r()*70);g.fillStyle=`rgba(${v},${v},${v},.14)`;g.fillRect(r()*1024,r()*1024,1.3,1.3);}
    return canvas;
  }
  // Asphalt with a dashed centre line and a solid edge line: 24 m of road, 9 m wide.
  paint_road(){
    const [canvas,g]=this.canvas(1024,384),r=this.random(71);
    g.fillStyle='#4a4e52';g.fillRect(0,0,1024,384);
    for(let k=0;k<22000;k++){const v=50+Math.floor(r()*60);g.fillStyle=`rgba(${v},${v},${v},.4)`;g.fillRect(r()*1024,r()*384,1.5,1.5);}
    g.fillStyle='#e9e6dc';
    for(let x=0;x<1024;x+=1024/4)g.fillRect(x,188,1024/8,8);
    g.fillRect(0,14,1024,6);g.fillRect(0,364,1024,6);
    g.fillStyle='rgba(230,190,60,.85)';g.fillRect(0,60,1024,4);              // the drop-off lane line
    return canvas;
  }
  textured(canvas,x,y,z,w,d,repeat=1,shadows,repeatY=repeat){
    const C=this.C;
    return new C.Primitive({asynchronous:false,shadows,geometryInstances:new C.GeometryInstance({
      geometry:new C.PlaneGeometry({vertexFormat:C.MaterialAppearance.MaterialSupport.TEXTURED.vertexFormat}),modelMatrix:this.matrix(x,y,z,0,new C.Cartesian3(w,d,1))}),
      appearance:new C.MaterialAppearance({translucent:false,closed:false,materialSupport:C.MaterialAppearance.MaterialSupport.TEXTURED,
        material:new C.Material({fabric:{type:'Image',uniforms:{image:canvas,repeat:new C.Cartesian2(repeat,repeatY)}}})})});
  }

  // ---- facilities ---------------------------------------------------------------------------------------------
  /** Show this terminal: the building at its size, every facility at its place; `selected` is outlined. */
  setTerminal(terminal,{selected=null,flagged=new Set()}={}){
    if(!this.scene||!terminal)return;
    const {width_m:w,depth_m:d}=terminal.floor;
    if(!this.size||this.size[0]!==w||this.size[1]!==d){this.building(w,d);if(!this.fitted){this.fit();this.fitted=true;}}
    const keep=new Set();
    for(const item of terminal.facilities){
      keep.add(item.id);
      let entry=this.items.get(item.id);
      if(entry&&entry.kind!==item.kind){this.drop(item.id);entry=null;}
      if(!entry){entry={kind:item.kind,model:null,box:null};this.items.set(item.id,entry);this.load(item.id,entry);}
      entry.item=item;
      this.place(entry,selected===item.id,flagged.has(item.id));
    }
    for(const id of [...this.items.keys()])if(!keep.has(id))this.drop(id);
    this.terminal=terminal;this.dress(terminal);this.syncStaff();this.request();
  }
  load(id,entry){
    const C=this.C;
    // Facilities cast their shadows on the floor but take none themselves: their many small faces at a slant to a
    // low-resolution shadow map speckle (shadow acne) when they do.
    C.Model.fromGltfAsync({url:`${MODEL_ROOT}${entry.kind}.glb`,forwardAxis:C.Axis.Z,upAxis:C.Axis.Y,show:false,
      shadows:C.ShadowMode.CAST_ONLY,environmentMapOptions:{enabled:false},id:{terminalFacility:id}}).then(model=>{
      if(this.disposed||this.items.get(id)!==entry){model.destroy();return;}
      entry.model=this.facilityLayer.add(model);
      model.readyEvent.addEventListener(()=>{if(entry.box){this.facilityLayer.remove(entry.box);entry.box=null;}this.place(entry,entry.selected,entry.flagged);this.request();});
      model.errorEvent?.addEventListener(()=>{entry.failed=true;this.place(entry,entry.selected,entry.flagged);});
    }).catch(()=>{entry.failed=true;if(this.items.get(id)===entry)this.place(entry,entry.selected,entry.flagged);});
  }
  place(entry,selected,flagged){
    const C=this.C,item=entry.item;if(!item)return;
    entry.selected=selected;entry.flagged=flagged;
    const accent=C.Color.fromCssColorString(flagged?'#e2b23c':'#45bdf2');
    if(entry.model){
      entry.model.modelMatrix=this.modelMatrix(item.x,item.y,0,item.heading_deg);
      entry.model.show=entry.model.ready&&!entry.failed;
      entry.model.silhouetteColor=accent;entry.model.silhouetteSize=selected||flagged?2.5:0;
    }
    if(!entry.model?.ready||entry.failed){
      // Until (or unless) the model is in, the facility is a block of its size and colour.
      if(entry.box)this.facilityLayer.remove(entry.box);
      const kind=this.kinds.get(item.kind),[w,dd]=kind?.size_m??[1,1],h=kind?.height_m??1;
      entry.box=this.facilityLayer.add(new C.Primitive({asynchronous:false,shadows:C.ShadowMode.ENABLED,geometryInstances:new C.GeometryInstance({
        geometry:C.BoxGeometry.fromDimensions({dimensions:new C.Cartesian3(w,dd,h),vertexFormat:C.PerInstanceColorAppearance.VERTEX_FORMAT}),
        modelMatrix:this.matrix(item.x,item.y,h/2,item.heading_deg),id:{terminalFacility:item.id},
        attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(selected?accent:C.Color.fromCssColorString(FALLBACK_COLOUR[item.kind]??'#999'))}}),
        appearance:new C.PerInstanceColorAppearance({flat:false,translucent:false,closed:true})}));
    }
  }
  drop(id){
    const entry=this.items.get(id);if(!entry)return;
    if(entry.model)this.facilityLayer.remove(entry.model);
    if(entry.box)this.facilityLayer.remove(entry.box);
    this.items.delete(id);
  }
  /** Move one facility as it is dragged, without a round trip. */
  preview(item){const entry=this.items.get(item.id);if(entry){entry.item=item;this.place(entry,entry.selected,entry.flagged);this.syncStaff();this.request();}}

  // ---- people -------------------------------------------------------------------------------------------------
  person(role,index){
    const C=this.C,ids=CAST[role]??CAST.passenger,asset=ids[((index%ids.length)+ids.length)%ids.length];
    const slot={model:null,clip:null,role,asset,matrix:new C.Matrix4(),key:null,heading:0};
    C.Model.fromGltfAsync({url:`${PEOPLE_ROOT}${asset}/model.glb`,forwardAxis:C.Axis.Z,upAxis:C.Axis.Y,show:false,
      shadows:C.ShadowMode.ENABLED,environmentMapOptions:{enabled:false},minimumPixelSize:0}).then(model=>{
      if(this.disposed){model.destroy();return;}
      slot.model=this.peopleLayer.add(model);
      model.readyEvent.addEventListener(()=>this.request());
    }).catch(()=>{slot.failed=true;});
    return slot;
  }
  play(slot,clip,seconds){
    const C=this.C,model=slot.model;slot.seconds=seconds;
    if(!model?.ready||slot.clip===clip)return;
    slot.clip=clip;
    try{
      model.activeAnimations.animateWhilePaused=true;model.activeAnimations.removeAll();
      model.activeAnimations.add({name:clip,loop:C.ModelAnimationLoop.REPEAT,animationTime:duration=>duration>0?Math.max(0,slot.seconds??0)/duration:0});
    }catch{try{model.activeAnimations.add({name:'idle',loop:C.ModelAnimationLoop.REPEAT});}catch{}}
  }
  // The people who work here: one at every staffed facility, where its kind puts them.
  syncStaff(){
    if(!this.terminal||!this.C)return;
    const keep=new Set();let index=0;
    for(const item of this.terminal.facilities){
      const role=STAFF[item.kind],post=this.kinds.get(item.kind)?.staff_m;if(!role||!post)continue;
      keep.add(item.id);
      let slot=this.staff.get(item.id);
      if(!slot){slot=this.person(role,index);this.staff.set(item.id,slot);}
      index++;
      const [x,y]=toFloor(item,post);
      if(slot.model?.ready){
        slot.model.modelMatrix=this.modelMatrix(x,y,0,item.heading_deg);slot.model.show=true;
        this.play(slot,'idle',(this.window.performance?.now?.()??0)/1000+index*1.3);
      }else slot.pending=[x,y,item.heading_deg];
    }
    for(const [id,slot] of this.staff)if(!keep.has(id)){if(slot.model)this.peopleLayer.remove(slot.model);this.staff.delete(id);}
  }
  /**
   * Draw the passengers of a replay at time t. `passengers` are the replay's ({id, dir, cast, track}); a pool of
   * bodies follows them by id so nobody changes face between frames.
   */
  setPassengers(passengers,t){
    if(!this.scene)return 0;
    const visible=[];
    for(const person of passengers??[]){
      const at=trackAt(person.track,t);
      if(at&&STATE_CLIP[at.state])visible.push([person,at]);
      if(visible.length>=PEOPLE_BUDGET)break;
    }
    while(this.people.length<Math.min(PEOPLE_BUDGET,visible.length))this.people.push(this.person('passenger',this.people.length));
    const byKey=new Map(this.people.filter(slot=>slot.key).map(slot=>[slot.key,slot]));
    const free=this.people.filter(slot=>!slot.key||!visible.some(([p])=>p.id===slot.key));
    for(const slot of free)slot.key=null;
    let shown=0;
    for(const [person,at] of visible){
      let slot=byKey.get(person.id);
      if(!slot){slot=free.find(s=>!s.key&&s.model?.ready)??free.find(s=>!s.key);if(!slot)continue;slot.key=person.id;}
      if(!slot.model?.ready)continue;
      if(at.heading!=null)slot.heading=at.heading;
      slot.model.modelMatrix=this.modelMatrix(at.x,at.y,0,slot.heading,slot.matrix);
      slot.model.show=true;
      this.play(slot,at.moving?'walk':STATE_CLIP[at.state],at.moving?t*1.0:t*.25+shown);
      shown++;
    }
    for(const slot of this.people)if(!slot.key&&slot.model)slot.model.show=false;
    for(const [, slot] of this.staff)if(slot.pending&&slot.model?.ready){const [x,y,h]=slot.pending;slot.pending=null;slot.model.modelMatrix=this.modelMatrix(x,y,0,h);slot.model.show=true;this.play(slot,'idle',0);}
    this.request();
    return shown;
  }

  // ---- congestion on the floor --------------------------------------------------------------------------------
  /** Colour the floor of each area by its congestion now: `areas` = {area: {rings: [[x,y]...][], value 0..1}}. */
  setHeat(areas,threshold=0.7){
    const C=this.C;if(!C)return;
    this.heatLayer.removeAll();
    if(!areas)return this.request();
    const instances=[];
    for(const {rings,value} of Object.values(areas)){
      if(!(value>=0.08))continue;                       // a quiet floor is left its own colour
      const colour=value>=threshold?C.Color.fromCssColorString('#e25b4a'):value>=threshold*.6?C.Color.fromCssColorString('#e2b23c'):C.Color.fromCssColorString('#3fb37f');
      for(const ring of rings)instances.push(new C.GeometryInstance({geometry:new C.PolygonGeometry({
        polygonHierarchy:new C.PolygonHierarchy(ring.map(([x,y])=>this.world(x,y,.03))),perPositionHeight:true,
        vertexFormat:C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT}),
        attributes:{color:C.ColorGeometryInstanceAttribute.fromColor(colour.withAlpha(.06+.42*Math.min(1,value)))}}));
    }
    if(instances.length)this.heatLayer.add(new C.Primitive({asynchronous:false,geometryInstances:instances,
      appearance:new C.PerInstanceColorAppearance({flat:true,translucent:true})}));
    this.request();
  }

  destroy(){
    this.disposed=true;
    if(this.frame!=null)this.window.cancelAnimationFrame?.(this.frame);
    this.observer?.disconnect();this.detach?.();
    this.document.removeEventListener('visibilitychange',this.visibility);
    try{this.release?.(this.widget);}catch{}
    this.widget=null;this.scene=null;this.container.remove();this.credits.remove();
  }
}

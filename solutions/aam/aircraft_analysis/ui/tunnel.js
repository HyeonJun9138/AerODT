import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {flowMesh,streamlines,displaySpeed,relativeAir,aircraftBasis,rotorStep,selectTraces} from './airflow.js';
import {testSection} from './test_section.js';
import {chamberLighting} from './chamber_lighting.js';
import {chamber,diskPose} from './section_geometry.js';
import {groundBoard} from './ground_board.js';
import {SurfaceAnalysis} from './surface_analysis.js';
import {flightField,flightForces} from './flight_flow.js';
import {SpecimenRig} from './specimen_rig.js';
import {specimenWakePaths} from './tunnel_specimens.js';
import {receiverDisks} from './disk_inflow.js';
import {wakePlane} from './wake_sections.js';
import {TunnelVolume} from './tunnel_volume.js';
import {WakeSlice} from './wake_slice.js';
import {InspectionCamera} from './inspection_camera.js';

const DEG=Math.PI/180;
function release(group){
  const materials=new Set(),geometry=new Set(),images=new Set();
  group?.traverse(obj=>{
    if(obj.isInstancedMesh)obj.dispose();
    if(obj.geometry)geometry.add(obj.geometry);
    if(obj.material)for(const m of [obj.material].flat()){
      materials.add(m);
      for(const texture of Object.values(m))if(texture?.isTexture)images.add(texture);
    }
  });
  geometry.forEach(g=>g.dispose());
  materials.forEach(m=>m.dispose());
  images.forEach(m=>{m.image?.close?.();m.dispose();});
}

function contactShadow(){
  const el=document.createElement('canvas');el.width=128;el.height=128;
  const ctx=el.getContext('2d'),g=ctx.createRadialGradient(64,64,0,64,64,64);
  g.addColorStop(0,'rgba(0,5,10,.46)');g.addColorStop(.51,'rgba(1,5,12,.28)');g.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=g;ctx.fillRect(0,0,128,128);
  const quad=new T.Mesh(new T.PlaneGeometry(),new T.MeshBasicMaterial({
    map:new T.CanvasTexture(el),transparent:true,depthWrite:false}));
  quad.position.y=chamber.deck+.005;
  quad.rotation.x=-Math.PI*.5;quad.renderOrder=-1;
  return quad;
}

// Four shared draw calls, regardless of the number of powered disks.
// Local +Y is the thrust axis. Exhaust travels the opposite way.
function thrustVectors(count){
  const group=new T.Group();
  function batch(geometry,color,opacity=1){
    const part=new T.InstancedMesh(geometry,new T.MeshBasicMaterial({
      color,transparent:opacity<1,opacity,side:T.DoubleSide,toneMapped:false,depthWrite:opacity===1
    }),count);
    part.instanceMatrix.setUsage(T.DynamicDrawUsage);
    part.frustumCulled=false;
    group.add(part);
    return part;
  }
  const stem=batch(new T.CylinderGeometry(1,1,1,16),0x1bcde7);
  const arrow=batch(new T.ConeGeometry(1,1,24),0x89f5ff);
  const rim=batch(new T.RingGeometry(.991,1,96).rotateX(-Math.PI/2),0x63e6ff,.7);
  // The actuator model resolves an average jump over each disk, not a
  // chordwise blade pressure. Use a uniform translucent sheet per rotor.
  const disk=batch(new T.RingGeometry(.10,.985,96).rotateX(-Math.PI/2),0xffffff,.33);
  const low=new T.Color(0x28a4ff),mid=new T.Color(0x49efcc),high=new T.Color(0xff972f);
  const pose=new T.Object3D();
  const draw=(part,n,offset,scale,length)=>{
    pose.position.copy(origin);
    pose.translateY(offset);
    pose.scale.set(scale,length,scale);pose.updateMatrix();
    part.setMatrixAt(n,pose.matrix);
  };
  const origin=new T.Vector3();
  group.visible=false;
  function set(rotors,d,b,load,show,pressure){
    group.visible=!!(load?.thrust&&(show||pressure));
    if(!group.visible)return;
    stem.visible=arrow.visible=rim.visible=show;
    disk.visible=pressure;
    const t=load.speedRatio**2;
    disk.material.color.lerpColors(t<.5?low:mid,t<.5?mid:high,t<.5?2*t:2*t-1);
    let n=0;
    rotors.forEach((m,i)=>{
      if(!load.drives[i])return;
      const level=Math.min(1.6,load.ratios?.[i]??t);
      const length=b*(.058+.15*level),head=Math.min(.029*b,length*.35);
      const {x,y,z,angle}=diskPose(m,load.tilt);
      origin.set(x,y,z);
      pose.rotation.z=-angle;
      if(pressure)draw(disk,n,0,d.diameter_m*.5,1);
      draw(rim,n,0,d.diameter_m*.5,1);
      draw(stem,n,(length-head)*.5,.002*b,length-head);
      draw(arrow,n,length-head*.5,head*.29,head*.85);
      n++;
    });
    for(const part of group.children){part.count=n;part.instanceMatrix.needsUpdate=true;}
  }
  return {group,set};
}

// Capture reflections before the rig and aircraft enter the chamber. Use
// the same linear render target as PMREM when preparing the wall shaders.
export async function prepareChamber(signal){
  async function yieldTask(){
    if(globalThis.scheduler?.yield)await scheduler.yield();
    else await new Promise(resolve=>setTimeout(resolve,0));
    signal.throwIfAborted();
  }
  const room=await testSection(yieldTask);
  await yieldTask();
  const renderer=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  const scene=new T.Scene();
  scene.add(room.group);
  try{
    renderer.setClearColor(0x17222e);
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.07;
    renderer.outputColorSpace=T.SRGBColorSpace;
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate=false;
    const board=groundBoard(),updateLighting=chamberLighting(room.group,board);
    const sky=new T.HemisphereLight(0xf4fbff,0x8294ab,1.07);
    const key=new T.DirectionalLight(0xfff7eb,1.91);key.position.set(.75,3.85,-1.68);
    const rim=new T.DirectionalLight(0xd1e7ff,1.88);rim.position.set(-2,1,3);
    const fill=new T.DirectionalLight(0xe4eeff,.84);fill.position.set(3,.2,1);
    scene.add(sky,key,rim,fill);
    if(renderer.compileAsync&&renderer.extensions.has('KHR_parallel_shader_compile')){
      const target=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType});
      try{
        renderer.setRenderTarget(target);
        await renderer.compileAsync(scene,new T.PerspectiveCamera());
      }finally{
        renderer.setRenderTarget(null);
        target.dispose();
      }
    }
    await yieldTask();
    const gen=new T.PMREMGenerator(renderer);
    let environment;
    try{environment=gen.fromScene(scene,.025,.025,12);}
    finally{gen.dispose();}
    scene.environment=environment.texture;scene.environmentIntensity=.86;
    return {renderer,scene,room,board,updateLighting,key,environment};
  }catch(error){
    release(scene);renderer.dispose();renderer.forceContextLoss();throw error;
  }
}

export class Tunnel{
  constructor(prepared,root,onTick,onMode,onSurface,onProbe,onDrive,onWakeFailure){
    this.root=root;this.onTick=onTick;
    Object.assign(this,prepared);
    const {renderer,key}=prepared;
    key.castShadow=true;
    key.shadow.mapSize.setScalar(root.clientWidth<600?512:1024);
    Object.assign(key.shadow.camera,{left:-.88,right:.88,top:.88,bottom:-.88,near:2.5,far:6});
    key.shadow.camera.updateProjectionMatrix();key.shadow.normalBias=.0018;key.shadow.bias=-.00035;
    root.prepend(renderer.domElement);
    this.navigation=new InspectionCamera(renderer.domElement,()=>this.dirty=true,onMode);
    this.aircraft=new T.Group();this.scene.add(this.aircraft);
    this.pivot=new T.Vector3();
    this.scene.add(this.board);
    this.shadow=contactShadow();this.scene.add(this.shadow);
    this.volume=new TunnelVolume(renderer,this.aircraft,()=>this.dirty=true);
    this.wake=new WakeSlice(this.scene,()=>this.dirty=true,onWakeFailure);
    this.flow=flowMesh(T);this.scene.add(this.flow.mesh);
    this.surface=new SurfaceAnalysis(renderer.domElement,changed=>{
      if(changed)this.lastFlow=-100;
      this.dirty=true;
    },onSurface,onProbe);
    let down;
    // A pinch or a camera orbit ending near its start is not a motor selection.
    renderer.domElement.addEventListener('pointerdown',e=>{
      down=e.isPrimary&&e.button===0?[e.clientX,e.clientY,e.pointerId]:null;
    });
    renderer.domElement.addEventListener('pointercancel',()=>{down=null;});
    renderer.domElement.addEventListener('pointermove',e=>{
      if(down&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>=5)down=null;
    });
    renderer.domElement.addEventListener('pointerup',e=>{
      if(this.navigation.view==='section'){down=null;return;}
      if(down&&e.pointerId===down[2]&&Math.hypot(e.clientX-down[0],e.clientY-down[1])<5){
        if(this.rig){
          onProbe?.(this.rig.probe(renderer.domElement,e.clientX,e.clientY,this.navigation.lens));
        }else if(this.stand&&!this.navigation.walking){
          const motor=this.pickDrive(e.clientX,e.clientY);
          if(motor>=0)onDrive?.(motor);
        }else if(this.volume.painted&&this.surface.painted){
          this.volume.probe(this.surface,this.navigation.lens,e.clientX,e.clientY);
        }else if(this.drive&&this.surface.result?.impact&&!this.surface.busy){
          // Preserve wing pressure picking below an unmarked, invisible
          // disk. Only its visible mesh or an explicitly drawn rim counts.
          const motor=this.pickDrive(e.clientX,e.clientY,this.arrows);
          if(motor>=0){
            const box=renderer.domElement.getBoundingClientRect();
            onProbe?.({motor,x:e.clientX-box.left,y:e.clientY-box.top});
          }else this.surface.pick(e.clientX,e.clientY,this.navigation.lens);
        }else this.surface.pick(e.clientX,e.clientY,this.navigation.lens);
      }
      down=null;
    });
    this.navigation.controls.addEventListener('change',()=>onProbe?.(null));
    this.marks=new T.Group();this.aircraft.add(this.marks);
    this.last=0;this.t=0;this.fanAngle=0;this.running=true;this.showFlow=false;this.showMarks=false;
    this.resize=new ResizeObserver(()=>this.fit());this.resize.observe(root);
    this.fit();
    // The environment capture and an empty room are not an aircraft frame.
    this.firstFrame=new Promise(resolve=>{this.presented=resolve;});
    this.animate=this.animate.bind(this);this.frame=requestAnimationFrame(this.animate);
  }
  prepareTunnel(){
    // Start the first worker while the GPU is linking. Waiting for browser
    // idle here can lose the entire overlap on a cold GPU.
    const model=this.model;
    if(this.idle!=null||this.surface.root||!model||typeof Worker==='undefined'||
      !this.size||this.size[0]<600||navigator.deviceMemory<4||navigator.hardwareConcurrency<6)return;
    const prepare=()=>{
      this.idle=null;
      if(!this.running||this.model!==model||this.surface.root||this.stand||
        this.sample||this.proposal||!this.stats.tunnel.speed)return;
      this.surface.setup(model,this.d,this.stats.geometry,false);
      this.surface.request(this.stats,0,0,false,null,true);
      // Overlap the one-time hull raster and program link with the
      // aircraft preview. Large GPU buffers remain lazy until tunnel use.
      if(this.volume.enabled&&!this.volume.worker&&!this.volume.solver){
        try{this.volume.prepare(this);}catch(e){this.volume.fail(e);}
      }
    };
    if(this.linking)prepare();
    else if(window.requestIdleCallback)this.idle=window.requestIdleCallback(prepare);
  }
  // Warm the actual lit scene, including hidden tunnel variants and
  // pressure shading, while the first field runs off the render thread.
  async prepareScene(){
    const {renderer,scene,navigation}=this;
    if(!renderer.compileAsync||!renderer.extensions.has('KHR_parallel_shader_compile'))return;
    this.linking=true;
    const skin=new T.Mesh(this.flow.mesh.geometry,this.surface.material);
    scene.add(skin);
    try{
      const ready=renderer.compileAsync(scene,navigation.lens);
      skin.removeFromParent();
      this.prepareTunnel();
      await ready;
    }finally{
      skin.removeFromParent();
      this.linking=false;this.dirty=true;
    }
  }
  fit(){
    const {clientWidth:w,clientHeight:h}=this.root;
    if(!w||!h||this.disposed)return;
    this.size=[w,h];
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2,Math.sqrt(3200000/(w*h))));
    this.renderer.setSize(w,h,false);
    this.navigation.resize(w,h,this.rig?.mesh??this.model);
    this.lastFlow=-100;this.dirty=true;
  }
  look(id){
    this.navigation.look(id,this.rig?.mesh??this.model);
  }
  async prepareProposal(bytes){
    const {scene}=await new GLTFLoader().parseAsync(bytes,'');
    if(this.disposed){release(scene);return;}
    this.clearProposal();
    scene.traverse(o=>{if(o.isMesh)o.castShadow=o.receiveShadow=true;});
    this.proposal=scene;
    this.aircraft.add(scene);
    this.chooseProposal(true);
  }
  chooseProposal(after){
    if(!this.proposal)return;
    this.castDirty=true;
    this.proposal.visible=after;
    this.model.visible=!after;
    this.dirty=true;
  }
  clearProposal(){
    if(!this.proposal)return;
    this.aircraft.remove(this.proposal);
    release(this.proposal);
    this.castDirty=true;
    this.proposal=null;
    this.model.visible=true;
    this.dirty=true;
  }
  async load(bytes,d,stats,token){
    const {scene:model}=await new GLTFLoader().parseAsync(bytes,'');
    if(this.disposed||!token()){release(model);return;}
    this.volume.clear();this.clearProposal();this.surface.reset();this.traceSource=null;
    this.wakeSource=null;if(this.wake.key)this.wake.clear();
    const reset=this.d?.airframe!==d.airframe||!this.model;
    if(this.model){this.aircraft.remove(this.model);release(this.model);}
    this.model=model;this.d=d;this.stats=stats;this.stand=null;this.appliedField=null;
    model.traverse(item=>{
      if(!item.isMesh)return;
      item.castShadow=item.receiveShadow=true;
      // A previous generator exported mirrored U coordinates. Infer the
      // orientation from the vertices to keep already-issued GLBs legible.
      if(item.material?.name==='stencil'){
        const {position:p,uv}=item.geometry.attributes;
        let i=1;
        while(i<uv.count&&uv.getX(0)===uv.getX(i))i++;
        if(i<uv.count&&(uv.getX(i)-uv.getX(0))*(p.getX(i)-p.getX(0))*p.getZ(0)<0){
          for(let j=0;j<uv.count;j++)uv.setX(j,1-uv.getX(j));
          uv.needsUpdate=true;
        }
      }
    });
    this.aircraft.add(model);
    this.rotors=stats.geometry.motors.map((m,i)=>({...m,
      mount:model.getObjectByName('Tilt_'+i),fan:model.getObjectByName('Rotor_'+i)}));
    const g=stats.geometry,b=g.extent_m;
    this.aircraft.scale.setScalar(1/b);
    this.shadow.scale.set(Math.max(.61,d.length_m*1.53/b),Math.min(1.2,d.span_m*1.20/b),1);
    if(this.vectors){this.aircraft.remove(this.vectors.group);release(this.vectors.group);}
    this.vectors=thrustVectors(this.rotors.length);this.aircraft.add(this.vectors.group);
    if(this.influence){this.influence.mesh.removeFromParent();release(this.influence.mesh);}
    this.influence=receiverDisks(T,this.rotors.length);
    this.aircraft.add(this.influence.mesh);
    this.castDirty=true;
    this.buildMarkers();
    this.update(stats);
    const view=this.navigation.view;
    if(view!=='walk'&&(reset||view!=='free'))this.navigation.look(view==='free'?'orbit':view,model,false);
    if(this.presented){
      try{await this.prepareScene();}
      catch(error){console.warn('Flight Lab shader warm-up failed',error);}
    }
  }
  buildMarkers(){
    release(this.marks);this.marks.clear();
    const stats=this.stats,g=stats.geometry,b=g.extent_m;
    const marker=(point,radius,color)=>{
      const eye=new T.Mesh(new T.SphereGeometry(radius,20,12),new T.MeshBasicMaterial({color,depthTest:false,transparent:true}));
      eye.renderOrder=3;eye.position.set(...point);this.marks.add(eye);
    };
    marker([g.cg_m,0,0],b*.012,0xffb238);
    if(g.wing)marker([g.cg_m+g.arm_m,g.wing_z_m,0],b*.008,0x51eaff);
    g.motors.forEach((m,i)=>{
      const ring=new T.Mesh(new T.RingGeometry(this.d.diameter_m*.496,this.d.diameter_m*.5,64),
        new T.MeshBasicMaterial({color:0x6cefff,side:T.DoubleSide,transparent:true,opacity:.92,depthTest:false}));
      ring.position.set(m.x+(m.shaft_x_m??0),m.z+(m.disk_up_m??0),m.y);ring.rotation.x=-Math.PI/2;ring.renderOrder=2;
      this.rotors[i].ring=ring;this.marks.add(ring);
    });
    this.marks.visible=this.showMarks;
  }
  update(stats,design=this.d){
    this.d=design;this.stats=stats;this.lastFlow=-100;this.dirty=true;
  }
  pickDrive(x,y,includeDisk=true){
    const rect=this.renderer.domElement.getBoundingClientRect(),ray=new T.Raycaster();
    ray.setFromCamera({x:2*(x-rect.left)/rect.width-1,y:1-2*(y-rect.top)/rect.height},this.navigation.lens);
    // The visible prop and the swept disk are both selectable. Reject
    // disks hidden by the hull, and choose the closest in overlapping views.
    const hit=ray.intersectObject(this.model,true).find(h=>h.object.visible);
    const local=ray.ray.clone().applyMatrix4(this.aircraft.matrixWorld.clone().invert());
    const center=new T.Vector3(),normal=new T.Vector3(),point=new T.Vector3(),plane=new T.Plane();
    let best=-1,distance=hit?.distance??Infinity;
    for(let node=hit?.object;node;node=node.parent){
      const index=this.rotors.findIndex(m=>m.mount===node||m.fan===node);
      if(index>=0){best=index;break;}
    }
    if(!includeDisk)return best;
    this.rotors.forEach((m,i)=>{
      if(this.drive&&!this.surface.result?.propulsion?.disks[i].vi)return;
      const p=diskPose(m,this.tilt);
      center.set(p.x,p.y,p.z);normal.set(p.s,p.c,0);
      plane.setFromNormalAndCoplanarPoint(normal,center);
      if(!local.intersectPlane(plane,point)||point.distanceToSquared(center)>(this.d.diameter_m*.5)**2)return;
      const range=point.applyMatrix4(this.aircraft.matrixWorld).distanceTo(ray.ray.origin);
      if(range<distance){best=i;distance=range;}
    });
    return best;
  }
  setThrust(load,arrows,pressure){
    if(!this.model)return;
    // In still air the normalized streamtube does not change shape with
    // power. Advect at the current speed, only rebuild when the disk moves.
    const old=this.stand;
    if(old?.target!==load.target||old?.tilt!==load.tilt||!!load.thrust!==!!old?.thrust){
      if(load.thrust){
        this.surface.setup(this.model,this.d,this.stats.geometry,this.size[0]<600);
        this.surface.request({...this.stats,tunnel:{alpha:0,speed:0,cl:0}},load.tilt,0,false,
          {target:load.target,power:100,interact:false,ground:false,stand:true});
      }
      this.lastFlow=-100;
      if(!old?.thrust||!load.thrust||old.target!==load.target)this.jetFront=0;
      this.castDirty=true;
    }
    this.stand=load;this.spin=!!load.thrust;this.tilt=load.tilt;
    this.vectors.set(this.rotors,this.d,this.stats.geometry.extent_m,load,arrows,pressure);
    this.dirty=true;
  }
  // Keep the sampled pose and its pressure field together. During playback
  // the worker prepares future poses. A seek supersedes all queued samples.
  setReplay(frame,condition=flightField(this.stats,frame,this.d.area_m2)){
    this.sample=frame;
    const {stats,tilt,drive}=condition;
    this.surface.request(stats,tilt,0,this.pressure,drive);
    if(this.surface.busy)this.surface.paint(false);
    const forces=flightForces(this.stats.geometry,frame);
    const rating=this.stats.thrust_weight*this.stats.disk_loading*Math.PI*(this.d.diameter_m*.5)**2;
    const ratios=frame.rotor_thrust_n.map(t=>t/rating);
    this.vectors.set(this.rotors,this.d,this.stats.geometry.extent_m,
      {tilt,thrust:forces.total,drives:ratios,ratios,speedRatio:1},this.arrows,false);
    this.dirty=true;this.lastFlow=-100;
  }
  setSpecimen({kind,code,angle,speed},style,pressure){
    this.volume.clear();
    const changed=this.rig?.body.kind!==kind||this.rig.body.code!==code;
    if(changed){
      this.rig?.destroy();this.wakeSource=null;
      this.rig=new SpecimenRig(this.scene,kind,code);
      this.surface.hide();this.surface.locate(null);
      this.aircraft.visible=this.board.visible=false;
      this.spin=this.replay=this.testing=this.showFlow=this.usingField=false;
      this.sample=this.stand=this.drive=null;
    }
    this.surface.probe?.(null);
    const lines=speed>0&&(style==='line'||style==='smoke');
    const rig=this.rig;
    rig.speed=speed;this.smoke=style==='smoke';
    rig.adjust(angle,pressure&&speed>0,lines);
    const size=rig.body.length;
    this.shadow.scale.set(size*1.2,rig.body.span*size,1);
    this.shadow.position.y=chamber.deck+.005;
    this.room.support(this.pivot.set(0,kind==='wing'?0:-.07,0));
    this.room.read(speed,this.stats.rho,angle,null);
    if(changed&&!this.navigation.walking&&this.navigation.view!=='section')this.navigation.look('orbit',rig.mesh,false);
    if(lines)this.wake.show({loop:rig.solution.cut,z:0,theta:angle*DEG,role:kind+'-'+code},speed);
    else if(this.wake.key)this.wake.clear();
    this.flow.mesh.quaternion.identity();
    this.flow.mesh.visible=lines;
    if(rig.grid!==this.wake.grid){
      rig.grid=this.wake.grid;
      rig.wakePaths=lines?specimenWakePaths(rig.paths,rig.solution.cut,rig.grid):null;
      rig.lastStep=0;this.traceSource=null;
    }
    if(lines&&this.traceSource!==rig.paths){
      this.flow.set(rig.paths);this.traceSource=rig.paths;
    }
    this.dirty=this.castDirty=true;
  }
  drawSpecimen(dt){
    const {speed}=this.rig;
    this.heard={speed,air:[-speed,0,0],wake:0,tilt:0,spinning:false,moving:true};
    if(!this.dirty&&!speed)return;
    const advance=displaySpeed(speed,1/this.rig.body.length);
    this.fanAngle+=Math.min(dt*advance*2.42,Math.PI/18);
    this.room.drive(this.fanAngle);
    const {rig,wake}=this;
    if(rig.wakePaths&&wake.sheet.visible&&wake.placed===wake.key&&this.navigation.view!=='section'&&rig.lastStep!==wake.steps){
      this.flow.set(rig.wakePaths(wake.texture.image.data));
      rig.lastStep=wake.steps;
    }
    if(this.flow.mesh.visible)this.flow.advance(dt,advance,0,this.renderer.domElement.height,1,this.smoke,8,1);
    this.renderer.shadowMap.needsUpdate=this.castDirty;
    this.wake.draw(this.renderer,this.scene,this.navigation);
    this.castDirty=this.dirty=false;
  }
  clearSpecimen(){
    this.rig.destroy();this.rig=null;this.aircraft.visible=true;
    const b=this.stats.geometry.extent_m;
    this.shadow.scale.set(Math.max(.61,this.d.length_m*1.53/b),Math.min(1.2,this.d.span_m*1.20/b),1);
    if(!this.navigation.walking)this.navigation.look('orbit',this.model,false);
    this.traceSource=null;this.castDirty=true;
    this.wake.clear();
  }
  setFrame({frame=null,stand=null,drive=null,arrows=true,diskPressure=false,tilt=0,spin=false,flow=false,marks=false,testing=false,
      lightFlow=false,wind=0,gustStart=0,rate=1,smoke=true,pressure=false,rake='all'}={}){
    if(this.rig)this.clearSpecimen();
    const preview=!testing&&!this.testing&&!frame&&!stand;
    if(!preview&&(!testing||!flow||!this.volume.enabled||(!drive&&this.stats.tunnel.speed<=.04)))this.volume.clear();
    if(!testing||!flow||rake==='rotor'||rake==='front'||this.stats.tunnel.speed<=.04){
      this.wakeSource=null;
      if(this.wake.key)this.wake.clear();
    }
    this.sample=frame;this.tilt=tilt;this.spin=spin;this.drive=drive;
    this.surface.probe?.(null);
    this.arrows=frame?arrows:drive?.arrows;this.appliedField=null;
    if(stand)this.setThrust(stand,arrows,diskPressure);
    else{
      this.stand=null;
      if(this.vectors)this.vectors.group.visible=false;
    }
    this.testing=testing;this.smoke=smoke;this.lightFlow=lightFlow;this.wind=wind;this.gustStart=gustStart;this.rate=rate;
    this.showFlow=flow;this.marks.visible=this.showMarks=marks;this.rake=rake;
    const replay=!!(frame?.rotor_thrust_n&&this.model);
    if(!!this.replay!==replay){
      this.surface.hide();this.surface.key=null;this.surface.result=null;
      this.flow.mesh.quaternion.identity();
    }
    this.replay=replay;
    this.pressure=testing&&pressure&&(this.stats.tunnel.speed>.04||!!drive);
    this.usingField=!!(testing&&(flow||pressure||drive)&&this.model&&(this.stats.tunnel.speed>.04||drive));
    if(replay){
      this.pressure=pressure;this.usingField=true;
      this.surface.setup(this.model,this.d,this.stats.geometry,this.size[0]<600);
      this.surface.locate(null);
      this.setReplay(frame);
    }else if(this.usingField){
      this.surface.setup(this.model,this.d,this.stats.geometry,this.size[0]<600);
      this.surface.request(this.stats,tilt,0,this.pressure,drive);
    }else this.surface.hide();
    this.flow.mesh.visible=flow;this.lastFlow=-100;this.dirty=true;
  }
  animate(at){
    if(!this.running)return;
    this.frame=requestAnimationFrame(this.animate);
    const dt=Math.min(.08,Math.max(0,(at-this.last)/1000));this.last=at;this.t+=dt;
    this.onTick?.(dt);this.navigation.update(dt);
    if(this.linking||!this.model||!this.stats||!this.size)return;
    const inTest=!!(this.rig||this.testing||this.stand||this.sample);
    if(this.updateLighting(inTest,dt,this.navigation.motion.matches))this.dirty=true;
    this.wake.advance(dt,this.navigation.view==='section');
    if(!this.dirty&&this.navigation.view==='section'&&this.wake.sheet.visible)return;
    if(this.rig)return this.drawSpecimen(dt);
    const f=this.sample,tunnel=this.stats.tunnel,g=this.stats.geometry,b=g.extent_m;
    const stand=this.stand,active=!stand&&(this.testing||this.showFlow);
    // Switch the flow, pose, board, pressure and arrows on the same frame.
    // A tilt drag can get ahead of the worker by several animation frames.
    const result=this.usingField&&!(this.replay&&this.surface.busy)?this.surface.result:null;
    const field=this.drive||this.replay?result?.propulsion:null;
    const inlet=result?.inlet;
    const blower=active?(field?.setup.speed??tunnel.speed):0;
    const air=f?relativeAir(f,this.wind,this.gustStart):inlet?
      [-inlet.along*blower,inlet.vertical*blower,inlet.w*blower]:[-blower,0,0];
    const speed=Math.hypot(...air),tilt=f?.tilt_deg??result?.tilt??this.tilt;
    const wake=stand?.induced??field?.peak??f?.downwash_mps??(this.spin&&!this.testing?tunnel.induced_mps:0);
    const spinning=this.drive?!!field?.peak:this.spin;
    const moving=f?spinning:!this.navigation.motion.matches||this.testing||spinning;
    // What this frame shows moving is what the lab's sound plays (lab_sound.js).
    this.heard={air,speed,wake,tilt,spinning,moving,field,stand,frame:f};
    if(!this.dirty&&!spinning&&!(moving&&speed>.04))return;
    const alpha=f?.pitch_deg??(result?.alpha!=null?result.alpha/DEG:active?tunnel.alpha:0);
    const board=field?.setup.ground&&field.setup.floor< -chamber.deck-.001;
    this.board.visible=!!board;
    this.board.position.y=board?-field.setup.floor:chamber.deck;
    this.shadow.position.y=this.board.position.y+.005;
    if(field&&!f&&this.appliedField!==field){
      const rated=this.stats.disk_loading*this.stats.thrust_weight;
      const ratios=field.disks.map(m=>m.pressure/rated);
      this.vectors.set(this.rotors,this.d,b,{thrust:field.net,tilt,drives:ratios,
        ratios,speedRatio:Math.cbrt(field.setup.level)},this.arrows,false);
      this.appliedField=field;
    }
    this.influence.update(result,this.testing&&this.drive&&this.surface.painted&&this.surface.difference);
    const bank=f?.roll_deg??0,heading=f?.heading_deg??0;
    // glTF +X forward, +Y up and +Z starboard. Positive bank lowers the right wing.
    this.aircraft.rotation.set(bank*DEG,-heading*DEG,alpha*DEG,'YZX');
    if(this.replay)this.flow.mesh.quaternion.copy(this.aircraft.quaternion);
    this.surface.orient(this.aircraft);
    this.pivot.set(0,-.31*g.height_m/b,0).applyQuaternion(this.aircraft.quaternion);
    this.room.support(this.pivot);
    if(this.readAt===undefined||this.onStand!==!!stand||!stand&&this.dirty||
      (f||stand)&&(this.t-this.readAt>.16||!this.spin)){
      this.onStand=!!stand;
      this.room.read(speed,this.stats.rho,(active||g.wing)?(f?.alpha_deg??alpha):null,g.tilt_count?tilt:null,stand,field,f?null:inlet);
      this.readAt=this.t;
    }
    const tick=moving?dt:0;
    if(Math.abs(air[0])>.04){
      this.fanAngle+=Math.min(tick*displaySpeed(Math.abs(air[0]),b)*2.42,Math.PI/18)*Math.sign(-air[0]);
      this.room.drive(this.fanAngle);
    }
    this.shadow.rotation.z=-heading*DEG;
    this.rotors.forEach((r,i)=>{
      if(r.tilt&&r.mount)r.mount.rotation.z=-tilt*DEG;
      if(r.ring){
        const {x,y,z,angle}=diskPose(r,tilt);
        r.ring.position.set(x,y,z);
        r.ring.rotation.set(-Math.PI/2,0,-angle,'ZXY');
        r.ring.material.color.set(i===f?.failed_motor?0xff5151:0x6cefff);
      }
      if(spinning&&r.fan&&i!==f?.failed_motor&&(!stand||stand.drives[i])&&(!field||field.disks[i].vi)){
        const rpm=f?.rotors_rpm?.[i]??1400;
        r.fan.rotation.y+=rotorStep(rpm,this.d.seats?4:2,dt)*r.spin*(f?1:field?Math.cbrt(field.setup.level):stand?.speedRatio??1);
      }
    });
    // A completed powered solve may still report the old inlet for a
    // frame after blower shutdown. Never restart a stopped section with it.
    if(this.testing&&this.showFlow&&tunnel.speed>.04&&speed>.04&&this.rake!=='front'&&this.rake!=='rotor'){
      // The last completed flow remains the displayed aircraft pose
      // until the next pressure job commits. Keep its wake alive too.
      if(!result?.wakeCut){
        if(this.wake.key)this.wake.clear();
        this.wakeSource=null;
      }else if(this.wakeSource!==result||this.wakeSpeed!==speed||this.wakeRake!==this.rake){
        const cut=wakePlane(result,this.rake,speed);
        if(cut)this.wake.show(cut,cut.speed);
        else{
          this.wake.clear();
          if(this.navigation.view==='section')this.look('orbit');
        }
        this.wakeSource=result;this.wakeSpeed=speed;this.wakeRake=this.rake;
      }
    }
    const volume=this.volume.advance(this,dt,result,field);
    this.flow.mesh.visible=this.showFlow&&!volume;
    if(this.showFlow&&!volume){
      if(this.lastFlow<0||f&&(this.t-this.lastFlow>=.066||this.failure!==f.failed_motor||f.stage!==this.phase)){
        let paths;
        if(this.testing||this.replay){
          // The worker already integrated both the ambient rakes and
          // powered parcels against the skin. Do not add analytic jets.
          paths=result?.traces??[];
        }else if(stand){
          const still=this.surface.result;
          const match=still?.still&&still.tilt===tilt&&still.propulsion.setup.target===stand.target;
          paths=stand.thrust&&match?still.traces:[];
        }else{
          const basis=aircraftBasis(alpha,bank,heading);
          // Replay receives unsteady wind, bank and rotor RPM directly
          // from the flight integrator, separately from the tunnel.
          const project=axis=>air[0]*axis[0]+air[1]*axis[1]+air[2]*axis[2];
          const qS=.5*this.stats.rho*this.d.area_m2*(project(basis[0])**2+project(basis[1])**2);
          const cl=f?(qS>.01?(f.wing_lift_n||0)/qS:0):tunnel.cl;
          paths=streamlines(this.d,this.stats,{air,basis,tilt,cl,wake,
            failed:f?.failed_motor,rpm:f?.rotors_rpm},this.size[0]<600);
        }
        const view=this.testing&&(speed>.04||this.rake==='front')?this.rake:this.replay?'overview':'all';
        // A new request can start before the next render. Only upload
        // ribbons when the completed field or visible rake has changed.
        if(this.traceSource!==paths||this.traceView!==view||this.traceTest!==this.testing){
          this.flow.set(selectTraces(paths,view,this.testing||this.replay));
          this.traceSource=paths;this.traceView=view;this.traceTest=this.testing;
        }
        this.lastFlow=this.t;this.failure=f?.failed_motor;this.phase=f?.stage;
      }
      const advect=stand?stand.speedRatio*displaySpeed(stand.wake/(stand.speedRatio||1),b)*.78:
        displaySpeed(2*wake+speed,b);
      if(stand)this.jetFront=Math.min(3,this.jetFront+tick*advect);
      const opacity=stand?.thrust ? .46+.75*stand.speedRatio:
        this.testing?(this.rake==='overview'?.89:this.rake==='all'?.95:1.07):this.lightFlow?.52:1;
      this.flow.advance(tick*(f?Math.sqrt(this.rate):1),displaySpeed(speed,b),advect,
        this.renderer.domElement.height,opacity,this.smoke,8,
        this.replay ? .93 : f?Math.min(1,speed/(.48*wake+2)):.97,stand?this.jetFront:8);
    }
    // An orbit, a new legend or moving particles leave the airframe's
    // light-space silhouette unchanged. Rebuild for geometry and pose only.
    const poseChanged=alpha!==this.castPitch||tilt!==this.castTilt||bank!==this.castBank||heading!==this.castHeading;
    this.renderer.shadowMap.needsUpdate=spinning||this.castDirty||poseChanged;
    this.castPitch=alpha;this.castTilt=tilt;this.castBank=bank;this.castHeading=heading;this.castDirty=false;
    const livePressure=volume&&this.volume.pressure&&this.surface.painted;
    const sheet=this.wake.sheet;
    const visible=sheet.visible;
    if(volume)sheet.visible=false;
    if(livePressure){
      this.influence.mesh.visible=false;
      for(const r of this.surface.records)r.item.material=this.volume.solver.skin;
    }
    try{this.wake.draw(this.renderer,this.scene,this.navigation);}
    finally{
      sheet.visible=visible;
      if(livePressure)for(const r of this.surface.records)r.item.material=this.surface.material;
    }
    this.dirty=false;
    if(this.presented){this.presented();this.presented=null;}
  }
  pause(){
    if(this.idle!=null){window.cancelIdleCallback(this.idle);this.idle=null;}
    this.running=false;this.navigation.resetInput();cancelAnimationFrame(this.frame);
  }
  resume(){
    if(this.running||this.disposed)return;
    this.running=true;this.fit();this.frame=requestAnimationFrame(this.animate);
  }
  destroy(){
    this.presented?.();this.presented=null;
    this.pause();this.disposed=true;this.resize.disconnect();this.navigation.dispose();this.key.shadow.dispose();
    this.volume.clear();this.rig?.destroy();this.wake.destroy();
    this.surface.destroy();release(this.scene);this.environment.dispose();this.renderer.dispose();
    this.renderer.forceContextLoss();this.renderer.domElement.remove();
  }
}

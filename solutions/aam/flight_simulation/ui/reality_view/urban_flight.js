import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {UrbanWorld,UrbanCamera} from '/visualization/drone_urban_world.js';
import {CampusChaseCamera} from './campus_chase_camera.js';
import {CameraJpeg} from './camera_jpeg.js';
import {RecognitionReceiver} from '/communication/drone_perception_link.js';
import {ReconstructedActors} from './reconstructed_actors.js';

const liveWideSide=448;

// A scene's updateMatrixWorld (three.js Object3D's) without the children at its top that are hidden: what is
// hidden is not drawn, and once shown again it is brought up to date whole, the scene's own matrix passing `force`
// down to it as to every shown child.
export function shownMatrices(force){
  if(this.matrixAutoUpdate)this.updateMatrix();
  if(this.matrixWorldNeedsUpdate||force){
    if(this.matrixWorldAutoUpdate===true){
      if(this.parent===null)this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld,this.matrix);
    }
    this.matrixWorldNeedsUpdate=false;force=true;
  }
  for(const child of this.children)if(child.visible)child.updateMatrixWorld(force);
}

function nextPaint(win){
  return new Promise(resolve=>{
    const frame=win.requestAnimationFrame(()=>{win.clearTimeout(timer);resolve();});
    const timer=win.setTimeout(()=>{win.cancelAnimationFrame(frame);resolve();},65);
  });
}

export class UrbanFlight {
  static async open(host, model, condition, campus=null, text=ko=>ko) {
    const world=campus
      ?await (await import('/visualization/campus_optical_scene.js')).CampusOpticalScene.create(campus.site,campus.course,condition,
        {liveTraffic:campus.course.traffic_profile==='lakeside'})
      :await UrbanWorld.create(92061,condition);
    try {
      world.batchMovingTraffic?.();
      const aircraft=(await new GLTFLoader().loadAsync(model.model_url)).scene;
      const flight=new UrbanFlight(host,model,world,aircraft,campus?.course,text);
      await flight.prepareFirstPicture().catch(()=>{});
      return flight;
    } catch(error) {world.dispose();throw error;}
  }
  constructor(host,model,world,aircraft,course,text=ko=>ko) {
    this.world=world;
    this.course=course;
    // Tiles that come in during a live flight are shown once their shader programs are built (prepareTile), on every
    // campus course: on the campus loop, without it, the cameras stopped for 0.5 to 1.7 s whenever a tile came into
    // view (2026-12-12, 63 pictures more than 0.12 s apart in 45 s).
    if(world.photos)world.photos.prepare=object=>this.prepareTile(object);
    this.clearance=model.clearance_m;
    this.host=host;
    const lakeside=course?.traffic_profile==='lakeside';
    const rig=model.reality_cameras;
    const compactRig=lakeside&&Boolean(rig.vertical_mounts);
    this.liveRaster=compactRig;
    // Every campus course is flown beside the map (block_comparison.js), which takes the pictures on this page.
    this.sensor=new UrbanCamera(world,rig,compactRig?Math.min(liveWideSide,rig.width_px):rig.width_px,
      this.clearance,2,Boolean(course),true);
    const canShare=lakeside&&typeof OffscreenCanvas==='function'&&this.sensor.renderer.domElement instanceof OffscreenCanvas;
    const sharedCanvas=canShare?host.ownerDocument.createElement('canvas'):null;
    this.observerBitmap=typeof createImageBitmap==='function'?sharedCanvas?.getContext('bitmaprenderer',{alpha:false}):null;
    this.observerPixels=this.observerBitmap??sharedCanvas?.getContext('2d',{alpha:false})??null;
    this.observer=this.observerPixels?this.sensor.renderer:new T.WebGLRenderer({antialias:true});
    const canvas=this.observerCanvas=this.observerPixels?sharedCanvas:this.observer.domElement;
    if(!this.observerPixels)this.observer.setPixelRatio(Math.min(host.ownerDocument.defaultView.devicePixelRatio||1,2));
    canvas.style.cssText='width:100%;height:100%;display:block';
    host.append(canvas);
    const frameLandmark={campus_library_corner:'g52890045901000332183847500',campus_arts:'g52890045900900332184542100'}[course?.id];
    this.view=new T.PerspectiveCamera(frameLandmark?76:lakeside?65:58,1,.04,world.visibilityRangeM??400);
    this.craft=new T.Group();aircraft.rotation.y=Math.PI;this.craft.add(aircraft);world.scene.add(this.craft);
    // In the operator's picture the aircraft is drawn as large as the map draws it (drone_street_scene.js
    // loadAircraft, 2.35 m across): at its own size it is a few pixels from where the map looks.
    const across=new T.Box3().setFromObject(aircraft).getSize(new T.Vector3());
    this.symbolScale=Math.max(1,2.35/Math.max(across.x,across.z,.01));
    canvas.setAttribute('aria-label',text('비행 화면, 드래그로 회전, 휠 또는 두 손가락으로 확대','Flight view, drag to orbit, scroll or pinch to zoom'));
    canvas.title=canvas.getAttribute('aria-label');canvas.style.cursor='grab';
    this.orbit=new OrbitControls(this.view,canvas);this.orbit.enablePan=false;
    this.orbit.minDistance=.65;this.orbit.maxDistance=45;this.orbit.minPolarAngle=.015;
    this.orbit.maxPolarAngle=Math.PI-.03;
    const reset=this.resetView=host.ownerDocument.createElement('button');
    reset.type='button';reset.className='flight-recenter';reset.textContent=text('추적 시점 복귀','Resume chase view');
    reset.hidden=true;host.append(reset);
    reset.onclick=()=>{this.manual=false;reset.hidden=true;if(this.presentedState)this.render(this.presentedState,true);};
    this.orbit.addEventListener('start',()=>{
      if(this.manual||!this.presentedState)return;
      this.manual=true;reset.hidden=false;this.orbit.target.copy(this.craft.position);this.orbit.update();
    });
    this.orbit.addEventListener('change',()=>{
      if(this.manual&&this.presentedState&&!this.placing)this.render(this.presentedState,true);
    });
    this.jpeg=new CameraJpeg();
    this.rotors=[];
    for(const prop of model.propellers??[]) {
      const mesh=aircraft.getObjectByName(prop.node);
      if(mesh)this.rotors.push({mesh,axis:new T.Vector3(...prop.axis).normalize(),turn:prop.turn,rest:mesh.quaternion.clone()});
    }
    this.span=new T.Vector3();
    if(world.photos)this.chase=new CampusChaseCamera(frameLandmark,lakeside);
    // P2D: the operator's end of the recognition link (/communication/drone_perception_link.js). The flight picture
    // (render) is the simulated world itself, the drone's own footage of what is really there, and stays that. The
    // operator's picture is another one (operatorPicture): the site as the operator's side has it with only what
    // the aircraft's messages say stands on it, seen from where the operator's map looks (setOperatorView).
    this.operator=new RecognitionReceiver();this.rebuilt=new ReconstructedActors();
    // The kinds of road user and flier this site's scene has models of: the reconstruction draws those (a course
    // without traffic has none, and not every course has children, vans or buses).
    this.drawable=new Set(world.warmSamples&&world.airframes?world.warmSamples().map(actor=>actor.kind):[]);
    this.received=null;this.receivedBefore=null;
    this.operatorView=new T.PerspectiveCamera(46,1,.18,world.visibilityRangeM??400);
    this.operatorNews=0;this.operatorDrawn=-1;this.operatorWake=null;this.operatorTurn=0;this.operatorAspect=null;
    this.operatorTime=null;
    this.sight=new T.Raycaster();this.buildingParts=new WeakMap();this.sightEntry=new T.Vector3();
    // The campus scene keeps every road user and flier it has drawn (campus_optical_scene.js actors), each hidden while
    // the picture being drawn has it not: the cameras' world and the operator's reconstruction hide each other's,
    // and a track the aircraft lost leaves its figure behind. Their bones and parts were all brought up to date
    // before every picture all the same: by mid-flight three quarters of the scene, and more as the flight goes on
    // (2026-12-13, 28 s into the lakeside flight with the photograph on: 12,876 objects, 2,734 of them shown, 147
    // hidden figures holding 9,777). Only what is shown is brought up to date (shownMatrices), for the cameras, the
    // flight picture and the operator's picture alike.
    world.scene.updateMatrixWorld=shownMatrices;
  }
  // One recognition message as it arrives.
  receive(bytes){
    try{
      const read=this.operator.read(bytes);
      if(this.received&&read.pose.time_s>this.received.pose.time_s)this.receivedBefore=this.received.pose;
      else if(this.received&&read.pose.time_s<this.received.pose.time_s)this.receivedBefore=null;
      this.received=read;
      this.operatorNews++;this.operatorWake?.();
    }catch{/* A message that cannot be read leaves the last one standing. */}
  }
  // Where the operator looks from: the map's own camera (drone_street_scene.js viewpoint), as metres east, up and
  // south of the launch point, its vertical field of view, the shape (width over height) of the place the picture
  // fills, and the flight time the map is showing. The map's ground is level; this scene's lies at the launch
  // point's height, and rises and falls: the eye is kept above it.
  setOperatorView({position,target,fov_deg,aspect,time_s}){
    const photos=this.world.photos,lift=photos?.launchElevation??0,view=this.operatorView;
    if(!Array.isArray(position)||!Array.isArray(target)||position.length!==3||target.length!==3||
      ![...position,...target,fov_deg].every(Number.isFinite)||!(fov_deg>0&&fov_deg<170))return;
    const ground=photos?.groundHeight?.(-position[2],position[0]);
    view.position.set(position[0],Math.max(position[1]+lift,(Number.isFinite(ground)?ground:lift)+.4),position[2]);
    view.fov=fov_deg;
    view.lookAt(target[0],target[1]+lift,target[2]);
    this.operatorAspect=aspect>0&&Number.isFinite(aspect)?aspect:null;
    this.operatorTime=Number.isFinite(time_s)?time_s:null;
    // As told: the picture drawn from it says so, for the photograph to be moved on to where the map then looks.
    this.operatorTold={position:[...position],target:[...target],fov_deg,aspect:this.operatorAspect,time_s:this.operatorTime};
    this.operatorNews++;this.operatorWake?.();
  }
  // The operator's picture, width x height, as an ImageBitmap: the reconstruction of the last message from the
  // operator's viewpoint, drawn in a corner of the cameras' framebuffer when they are not exposing. It comes when
  // there is something new to show: another message, or another viewpoint. One is waited for at a time: asking
  // again gives the earlier wait up.
  async operatorPicture(width,height){
    const turn=++this.operatorTurn;
    this.operatorWake?.();
    for(;;){
      if(this.disposed)throw Error('Flight closed');
      if(turn!==this.operatorTurn)throw Error('Another picture was asked for');
      if(this.rigReady){await this.rigReady;continue;}
      if(this.received&&this.operatorDrawn!==this.operatorNews)break;
      await new Promise(resolve=>{this.operatorWake=resolve;});
    }
    this.operatorDrawn=this.operatorNews;
    const told=this.operatorTold??null;
    // At the moment the map is showing, where that is known: the map shows a little behind the last message. The
    // aircraft itself is left out: the map draws it over the photograph, where its marks are.
    const picture=await this.operatorScene(this.reconstructed({time_s:this.operatorTime??this.received.pose.time_s,
      rotors_rpm:this.presentedState?.rotors_rpm}),width,height,{craft:false});
    picture.view=told;
    return picture;
  }
  // The buildings that stand between the operator's eye and the aircraft: they are left out of the operator's
  // picture. The map draws its buildings as see-through blocks and looks from wherever it is turned to; flown beside
  // a wall, its eye would otherwise look at the wall's far side. A building beyond the aircraft stays: it is what
  // the aircraft is flying at.
  buildingsInTheWay(eye,points){
    const photos=this.world.photos,found=new Set();
    if(!photos?.loaded)return found;
    const ray=this.sight,hit=new T.Vector3(),entry=this.sightEntry;
    // Whether the line of sight comes into a box before it reaches the aircraft. A box it comes into only beyond
    // the aircraft holds nothing in the way: its triangles were tested one by one for no hit (most of the time
    // this took, 2026-12-13), and are not now. A box round the eye always counts.
    const reaches=box=>box.containsPoint(eye)||(ray.ray.intersectBox(box,entry)!==null&&entry.distanceTo(eye)<=ray.far);
    for(const point of points){
      const reach=eye.distanceTo(point);
      if(!(reach>1))continue;
      ray.set(eye,hit.subVectors(point,eye).divideScalar(reach).clone());ray.near=.2;ray.far=reach-.5;
      for(const [url,tile] of photos.loaded){
        if(!url.includes('/3d/'))continue;
        let held=this.buildingParts.get(tile);
        if(!held){
          tile.updateMatrixWorld(true);
          const parts=[],box=new T.Box3();
          tile.traverse(mesh=>{
            if(!mesh.isMesh||mesh.isInstancedMesh)return;
            if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox();
            parts.push({mesh,box:mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)});
            box.union(parts.at(-1).box);
          });
          // The tile's own box first: most tiles lie off the line of sight.
          held={parts,box};
          this.buildingParts.set(tile,held);
        }
        if(!reaches(held.box))continue;
        for(const {mesh,box} of held.parts){
          if(found.has(mesh)||!mesh.visible||!reaches(box))continue;
          if(ray.intersectObject(mesh,false).length)found.add(mesh);
        }
      }
    }
    return found;
  }
  // `state` as the operator's picture, width x height, as an ImageBitmap: seen from the operator's viewpoint, the
  // aircraft as large as the map draws it, without the sun's shadows (the shadow map is the cameras', of the world
  // as it is). It is drawn in a corner of the cameras' framebuffer and taken from it at once: the framebuffer is the
  // cameras' again at their next exposure. Only what `state` says stands on the site: the cars parked in the
  // simulated world are not the operator's to know (those the aircraft recognises come with its messages like any
  // other), unless `parked` (the pairs the student learns from, where they stand in for the recognised ones).
  // `draw(renderer, view)` draws in place of the usual way and what it gives is given back (the class of every
  // pixel, intelligence/training/drone_urban/generative_view_page.js). Without `craft` the aircraft is left out of the picture.
  operatorScene(state,width,height,{parked=false,draw=null,craft=true}={}){
    const renderer=this.sensor.renderer,atlas=renderer.domElement,world=this.world,view=this.operatorView;
    if(width>atlas.width||height>atlas.height)throw Error('Operator picture larger than the framebuffer');
    world.update(state.time_s,state);
    const rad=Math.PI/180;
    this.craft.position.set(state.east_m,state.altitude_m+this.clearance+(world.photos?.launchElevation??0),-state.north_m);
    this.craft.rotation.set(state.pitch_deg*rad,-state.heading_deg*rad,-state.roll_deg*rad,'YXZ');
    // The shape is the place's: a picture narrower than it (the framebuffer's width) is drawn squeezed and shown
    // stretched back, so what stands where on the map's own picture stands there on this one.
    view.aspect=this.operatorAspect??width/height;view.updateProjectionMatrix();
    const lot=world.parking?.group,lotShown=lot?.visible;
    const shadows=renderer.shadowMap,hadShadows=shadows.enabled,receiver=world.groundShadow,hadReceiver=receiver?.visible;
    const auto=world.scene.matrixWorldAutoUpdate,live=world.liveObserverRenderer,y=atlas.height-height;
    const inTheWay=this.buildingsInTheWay(view.position,[this.craft.position]),craftShown=this.craft.visible;
    try{
      for(const mesh of inTheWay)mesh.visible=false;
      if(!craft)this.craft.visible=false;
      if(lot&&!parked)lot.visible=false;
      this.craft.scale.setScalar(this.symbolScale);
      world.water?.prepare(renderer,world.scene,state.north_m,state.east_m,state.time_s);
      world.scene.updateMatrixWorld();view.updateMatrixWorld();
      world.liveObserverRenderer=renderer;shadows.enabled=false;if(receiver)receiver.visible=false;
      world.scene.matrixWorldAutoUpdate=false;
      renderer.setViewport(0,y,width,height);renderer.setScissor(0,y,width,height);renderer.setScissorTest(true);
      renderer.clear();
      if(draw)return draw(renderer,view);
      if(world.renderCameraFace)world.renderCameraFace(renderer,view);else renderer.render(world.scene,view);
      return createImageBitmap(atlas,0,0,width,height);
    }finally{
      renderer.setScissorTest(false);renderer.setViewport(0,0,atlas.width,atlas.height);
      world.scene.matrixWorldAutoUpdate=auto;world.liveObserverRenderer=live;shadows.enabled=hadShadows;
      if(receiver)receiver.visible=hadReceiver;
      if(lot)lot.visible=lotShown;
      for(const mesh of inTheWay)mesh.visible=true;
      this.craft.scale.setScalar(1);this.craft.visible=craftShown;
    }
  }
  // The flight at `flown`'s moment as the operator's side knows it: the aircraft where its last message put it and
  // the road users and fliers of that message, all carried on (or, for a moment just before it, back) at their own
  // velocities. Before any message, nothing.
  reconstructed(flown){
    const received=this.received;
    if(!received)return {...flown,urban_actors:[]};
    const {pose}=received,before=this.receivedBefore,dt=Math.max(-.5,Math.min(1,flown.time_s-pose.time_s));
    const objects=dt?received.objects.map(o=>({...o,east_m:o.east_m+o.velocity[0]*dt,up_m:o.up_m+o.velocity[1]*dt,
      south_m:o.south_m+o.velocity[2]*dt})):received.objects;
    const span=before?pose.time_s-before.time_s:0,rate=key=>span>0&&span<.5?(pose[key]-before[key])/span:0;
    return {...flown,north_m:pose.north_m+rate('north_m')*dt,east_m:pose.east_m+rate('east_m')*dt,
      altitude_m:pose.height_m+rate('height_m')*dt-this.clearance,heading_deg:pose.heading_deg,pitch_deg:pose.pitch_deg,
      roll_deg:pose.roll_deg,urban_actors:this.rebuilt.actors(objects,flown.time_s,this.drawable)};
  }
  render(state,force=false,liveComparison=this.liveComparison??false) {
    const w=this.host.clientWidth,h=this.host.clientHeight;
    if(w<1||h<1||(this.observerPixels&&this.rigReady))return;
    if(this.observerFramePending){
      if(force)this.repaintObserver=state;
      return;
    }
    const revision=this.world.photos?.revision;
    if(!force&&liveComparison===this.liveComparison&&this.presentedState===state && this.presentedRevision===revision && this.w===w && this.h===h)return;
    if(liveComparison!==this.liveComparison){
      this.liveComparison=liveComparison;
      if(!this.observerPixels)this.observer.setPixelRatio(liveComparison?1:Math.min(this.host.ownerDocument.defaultView.devicePixelRatio||1,2));
    }
    this.world.update(state.time_s,state);
    this.presentedState=state;this.presentedRevision=revision;
    const rad=Math.PI/180,yaw=-state.heading_deg*rad;
    this.craft.position.set(state.east_m,state.altitude_m+this.clearance+(this.world.photos?.launchElevation??0),-state.north_m);
    this.craft.rotation.set(state.pitch_deg*rad,yaw,-state.roll_deg*rad,'YXZ');
    this.rotors.forEach(({mesh,axis,turn,rest},i)=>{
      mesh.quaternion.copy(rest);
      mesh.rotateOnAxis(axis,turn*state.time_s*(state.rotors_rpm?.[i]??0)*Math.PI/30);
    });
    if(this.manual){
      this.placing=true;
      this.view.position.add(this.span.subVectors(this.craft.position,this.orbit.target));
      this.orbit.target.copy(this.craft.position);
      const floor=(this.world.photos?.launchElevation??0)+.15;
      this.view.position.y=Math.max(floor,this.view.position.y);
      if(!force||this.view.position.y===floor)this.orbit.update();
      this.placing=false;
    }else if(this.chase)this.chase.place(this.view,this.craft.position,yaw,state.time_s,this.world.photos);
    else{
      this.span.set(.7,1,2.25);
      this.view.position.copy(this.craft.position).add(this.span.applyAxisAngle(T.Object3D.DEFAULT_UP,yaw));
      this.view.lookAt(this.craft.position);
    }
    if(this.w!==w||this.h!==h){
      this.w=w;this.h=h;
      if(!this.observerPixels)this.observer.setSize(w,h,false);
      this.view.aspect=w/h;this.view.updateProjectionMatrix();
    }
    this.world.water?.prepare(this.observer,this.world.scene,state.north_m,state.east_m,state.time_s);
    if(this.world.lakeside){
      this.world.scene.updateMatrixWorld();
      this.view.updateMatrixWorld();
      const auto=this.world.scene.matrixWorldAutoUpdate;
      const shadows=this.observer.shadowMap,hadShadows=shadows.enabled;
      const receiver=this.world.groundShadow,hadReceiver=receiver.visible;
      if(liveComparison){
        this.world.liveObserverRenderer=this.observer;shadows.enabled=false;receiver.visible=false;
      }
      this.world.scene.matrixWorldAutoUpdate=false;
      try{
        if(this.observerPixels)this.drawObserverPicture(w,h);
        else this.world.renderCameraFace(this.observer,this.view);
      }
      finally{
        this.world.scene.matrixWorldAutoUpdate=auto;
        if(liveComparison){this.world.liveObserverRenderer=null;shadows.enabled=hadShadows;receiver.visible=hadReceiver;}
      }
    }else this.observer.render(this.world.scene,this.view);
  }
  drawObserverPicture(w,h){
    const renderer=this.observer,atlas=renderer.domElement,canvas=this.observerCanvas;
    const scale=Math.min(1,atlas.width/w,atlas.height/h);
    const width=Math.max(1,Math.floor(w*scale)),height=Math.max(1,Math.floor(h*scale)),y=atlas.height-height;
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    renderer.setViewport(0,y,width,height);
    renderer.setScissor(0,y,width,height);
    renderer.setScissorTest(true);
    try{
      renderer.clear();
      this.world.renderCameraFace(renderer,this.view);
      if(this.observerBitmap){
        // Snapshot the viewport before the next exposure reuses the framebuffer.
        // Display transfer completes separately from the WebGL submission.
        this.observerFramePending=true;
        void createImageBitmap(atlas,0,0,width,height).then(bitmap=>{
          try{if(!this.disposed)this.observerBitmap.transferFromImageBitmap(bitmap);}
          finally{bitmap.close();}
        }).catch(()=>{
          // A lost context will repaint after the next scene update.
          this.presentedRevision=undefined;
        }).finally(()=>{
          this.observerFramePending=false;
          const repaint=this.repaintObserver;
          this.repaintObserver=null;
          if(repaint&&!this.disposed)this.render(repaint,true);
        });
      }else this.observerPixels.drawImage(atlas,0,0,width,height,0,0,width,height);
    }finally{
      renderer.setScissorTest(false);
      renderer.setViewport(0,0,atlas.width,atlas.height);
    }
  }
  // The first picture of a scene built every shader program it needs inside one frame and sent all its pictures to
  // the graphics card in the same frame: the page stood still for 3.1 s before the flight window came up, 2.3 s of
  // it waiting for programs and 0.6 s for pictures (2026-12-12, campus lakeside). They are made here first: the
  // programs off this thread (KHR_parallel_shader_compile), as the first picture draws them (the campus scene draws
  // it with the sun's shadows, `onBeforeRender`), and the pictures one at a time. The scene opens when that is done,
  // or after 8 s whatever is left.
  async prepareFirstPicture(){
    const renderer=this.observer,win=this.host.ownerDocument.defaultView,shadows=renderer.shadowMap;
    if(this.world.hasCameraShadow){shadows.enabled=true;shadows.type=T.PCFShadowMap;}
    const materials=new Set(),target=renderer.getRenderTarget();
    const compile=()=>{
      try{
        for(const drawnTo of [null,this.linearTarget??=new T.WebGLRenderTarget(1,1)]){
          renderer.setRenderTarget(drawnTo);
          for(const material of renderer.compile(this.world.scene,this.view))materials.add(material);
        }
      }finally{renderer.setRenderTarget(target);}
    };
    // With the parked cars out (they are filled in at the first picture), whose windscreens the first picture needs.
    if(this.world.drawEverything)this.world.drawEverything({north_m:0,east_m:0,altitude_m:0,time_s:0},compile);
    else compile();
    const began=win.performance.now(),pause=ms=>new Promise(resolve=>win.setTimeout(resolve,ms));
    const built=()=>{
      for(const material of materials){
        for(const program of renderer.properties.get(material).programs?.values()??[])if(!program.isReady())return false;
      }
      return true;
    };
    while(!built()&&!this.disposed&&win.performance.now()-began<8000)await pause(15);
    const pictures=new Set();
    for(const material of materials){
      const given=Object.values(renderer.properties.get(material).uniforms??{}).map(uniform=>uniform?.value);
      for(const value of [...Object.values(material),...given])if(value?.isTexture&&value.image&&!value.isRenderTargetTexture)pictures.add(value);
    }
    for(const picture of pictures){
      if(this.disposed||win.performance.now()-began>8000)return;
      if(renderer.properties.get(picture).__version===picture.version)continue;
      renderer.initTexture(picture);
      await pause(0);
    }
    // The road users and fliers meet the flight only once it is under way, and the flight picture is drawn beside
    // the live cameras then (`render`, liveComparison: the sun's shadows off). Made ready at the flight's first report,
    // their programs and the shadowless scene's were still being built when the next frame drew them: the page stood
    // 2.2 s after 비행 시작 and the first report came 3.4 s late (2026-12-12, 109 programs, 88 of them road users').
    // They are started 1.5 s after the scene opens (placing them takes 0.7 s of this thread: not before 비행 시작 can
    // be pressed), at the launch point, and built in the driver while the page waits for the press. Pressed sooner,
    // the flight makes them ready at its first report as before.
    win.setTimeout(()=>{if(!this.disposed)this.warmUp({north_m:0,east_m:0,altitude_m:0,heading_deg:0,pitch_deg:0,roll_deg:0,time_s:0});},1500);
  }
  // The shader programs of everything in `object`, as the live cameras draw it: with the sun's shadows off, to the
  // camera picture, and to a linear target (what is seen through glass, and the far backdrop). Building them is
  // started here and goes on in the graphics driver without holding this thread (KHR_parallel_shader_compile); the
  // function returned says whether they can all be used yet.
  // The flight view's own renderer, where it has one (away from the lakeside), draws with the sun's shadows.
  buildPrograms(object,renderer=this.sensor.renderer,sunShadows=false){
    const shadows=renderer.shadowMap,enabled=shadows.enabled,target=renderer.getRenderTarget();
    const materials=new Set();
    try{
      shadows.enabled=sunShadows;
      for(const drawnTo of [null,this.linearTarget??=new T.WebGLRenderTarget(1,1)]){
        renderer.setRenderTarget(drawnTo);
        for(const material of renderer.compile(object,this.view,this.world.scene))materials.add(material);
      }
    }finally{shadows.enabled=enabled;renderer.setRenderTarget(target);}
    const ready=()=>{
      for(const material of materials){
        for(const program of renderer.properties.get(material).programs?.values()??[])if(!program.isReady())return false;
      }
      return true;
    };
    return Object.assign(ready,{materials});
  }
  // A building or ground tile that comes in during a flight is held back until it can be drawn without a wait: its
  // shader programs built, and its pictures on the graphics card, one at a time with the flight's own drawing in
  // between. Shown unprepared, the first tile of a kind stopped every picture while its programs were built, and a
  // photographed building again while its facade photographs went up all at once (0.5 s each, 2026-12-10).
  async prepareTile(object){
    // Away from the lakeside the cameras draw it with the sun's shadows (as warmUp).
    const shadowedCameras=Boolean(this.world.hasCameraShadow)&&!this.world.lakeside;
    const renderers=[[this.sensor.renderer,false],...(shadowedCameras?[[this.sensor.renderer,true]]:[]),
      ...(this.observer!==this.sensor.renderer?[[this.observer,Boolean(this.world.hasCameraShadow)]]:[])];
    const built=renderers.map(([renderer,sunShadows])=>this.buildPrograms(object,renderer,sunShadows)),began=performance.now();
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    while(!built.every(ready=>ready())&&!this.disposed&&performance.now()-began<3000)await pause(15);
    for(const [index,[renderer]] of renderers.entries()){
      const pictures=new Set();
      for(const material of built[index].materials){
        // Its own maps, and those its shader was given when it was compiled (facade photographs, the sky in the panes).
        const given=Object.values(renderer.properties.get(material).uniforms??{}).map(uniform=>uniform?.value);
        for(const value of [...Object.values(material),...given])if(value?.isTexture&&value.image)pictures.add(value);
      }
      for(const picture of pictures){
        if(this.disposed)return;
        if(renderer.properties.get(picture).__version===picture.version)continue;
        renderer.initTexture(picture);
        await pause(0);
      }
    }
  }
  // Before the flight is shown, everything it can meet is made ready: one of every kind of road user and flier
  // close round the aircraft, one parked car of every model, and all that stands in the scene. Left to the flight,
  // their shader programs were built at the moment the first moving car, the car park or a far building came into
  // view, and the whole picture stood still for most of a second each time (measured 2026-12-10: 0.55 to 0.99 s).
  // The programs are built first, off this thread. When they are ready the same things are drawn once through the
  // cameras' own path (finishWarmUp, from the next exposure), which makes the few left that only drawing asks for.
  warmUp(state){
    // A course without traffic (the arts building, the library) loads no road user or flier models and meets none.
    if(this.warmed||!state||!this.world.warmSamples||!this.world.airframes||!this.sensor.rig.vertical_mounts)return;
    this.warmed=true;
    // A walking group is drawn as one crowd and takes every walker with it: the two are made ready in turn.
    const all=this.world.warmSamples(),crowd=all.filter(actor=>actor.id.startsWith('crowd-'));
    const height=Math.max(state.altitude_m,7);
    const exposures=[all.filter(actor=>!crowd.includes(actor)),crowd].map(rows=>({...state,altitude_m:height,
      urban_actors:rows.map((actor,i)=>{
        const angle=2*Math.PI*i/rows.length,range=actor.far?45:6+3*(i%4),airborne=actor.kind==='bird'||actor.kind==='drone';
        return {...actor,north_m:state.north_m+range*Math.cos(angle),east_m:state.east_m+range*Math.sin(angle),
          ...(airborne?{height_m:height-2.5}:{})};
      })}));
    // Away from the lakeside the flight view has a renderer of its own, which meets them too.
    const observer=this.observer!==this.sensor.renderer;
    const built=exposures.flatMap(exposure=>{
      const ready=[];
      this.world.drawEverything(exposure,()=>{
        this.world.update(exposure.time_s,exposure);
        ready.push(this.buildPrograms(this.world.scene));
        if(observer)ready.push(this.buildPrograms(this.world.scene,this.observer,Boolean(this.world.hasCameraShadow)));
        // The cameras' renderer draws with the sun's shadows as well: the flight picture sharing it until the cameras
        // are live beside it (28 programs left at a lakeside flight's start), and away from the lakeside the cameras
        // themselves, whose shadowless live path is the lakeside's (drone_urban_world.js captureMounts): built
        // without them only, 90 programs were built again at a campus loop flight's start (2026-12-12).
        if(this.world.hasCameraShadow&&(!observer||!this.world.lakeside))ready.push(this.buildPrograms(this.world.scene,this.sensor.renderer,true));
      });
      return ready;
    });
    const began=performance.now();
    this.finishWarmUp=()=>{
      if(performance.now()-began<4000&&!built.every(ready=>ready()))return;
      this.finishWarmUp=null;
      for(const exposure of exposures){
        this.world.drawEverything(exposure,()=>this.captureMounts(exposure,0,this.sensor.mounts.length,true));
      }
    };
  }
  // The down lens's picture of the exposure just drawn, taken from the framebuffer now (an ImageBitmap promise), as
  // the recorded flights took it (generative_view_page.js captureDownLens). Null on a rig without a down lens.
  downLensPicture(){
    const {mounts,size,columns}=this.sensor,index=mounts.findIndex(mount=>mount.id==='down');
    if(index<0||typeof createImageBitmap!=='function')return null;
    return createImageBitmap(this.sensor.renderer.domElement,(index%columns)*size,Math.floor(index/columns)*size,size,size);
  }
  captureMounts(state,first,end,liveStreet=false) {
    this.world.update(state.time_s,state);
    this.craft.visible=false;
    try{
      this.world.water?.prepare(this.sensor.renderer,this.world.scene,state.north_m,state.east_m,state.time_s);
      this.sensor.captureMounts(state,first,end,liveStreet);
    }
    finally{this.craft.visible=true;}
  }
  async capture(state,budget,intra,interleave=false,liveStreet=false,pixels=false) {
    const previous=this.rigReady;
    let release;
    const ready=this.rigReady=new Promise(resolve=>{release=resolve;});
    try {
      if(previous)await previous;
      if(this.disposed)throw Error('Camera closed');
      this.finishWarmUp?.();
      // Match the live traffic network's physical lens raster; raw inspection keeps the full sensor resolution.
      if(liveStreet||this.liveRaster){
        const nativeSide=this.sensor.rig.width_px,requested=this.sensor.rig.vertical_mounts?liveWideSide:liveStreet==='traffic'?640:1152;
        this.sensor.setRasterSize(liveStreet?Math.min(requested,nativeSide):nativeSide);
      }
      this.liveRaster=Boolean(liveStreet);
      const doc=this.host.ownerDocument,count=this.sensor.mounts.length;
      const revision=this.world.photos?.revision;
      if(interleave&&!doc.hidden&&count>1){
        const clock=doc.defaultView.performance,started=clock.now();
        for(let lens=0;lens<count;){
          if(lens)await nextPaint(doc.defaultView);
          if(this.disposed)throw Error('Camera closed');
          // The chase camera may have moved the shared world. Restore every actor
          // to this single exposure's physics time before drawing the next lens.
          if(this.world.photos?.revision!==revision){
            this.captureMounts(state,0,count);break;
          }
          // Leave a paint between lenses while there is time. Finish a late
          // exposure in pairs so a delayed paint cannot stall the next camera set.
          const end=Math.min(count,lens+(clock.now()-started>=80?2:1));
          this.captureMounts(state,lens,end);lens=end;
        }
      }else this.captureMounts(state,0,count,liveStreet);
      // GPS 끊김 시험 (visual_fix_link.js): the exposure is offered while its down lens is in the framebuffer.
      this.onDownLens?.(state);
      if(pixels)return this.sensor.readImagePixels(pixels==='rgb-tiles');
      const canvas=this.sensor.renderer.domElement,qualities=[.97,.94,.90];
      // Both encoders freeze the framebuffer before yielding. A second exposure
      // may acquire the rig while the previous picture is being compressed.
      return intra?intra.encode(canvas,this.jpeg,budget,qualities):this.jpeg.encode(canvas,budget,qualities);
    }finally{
      release();if(this.rigReady===ready)this.rigReady=null;
    }
  }
  dispose(){
    this.disposed=true;
    this.orbit.dispose();this.resetView.remove();this.operatorWake?.();
    this.jpeg.dispose();this.world.dispose();this.sensor.dispose();this.craft.traverse(node=>{
      node.geometry?.dispose();if(node.material)for(const m of [].concat(node.material)){m.map?.dispose();m.dispose();}
    });
    this.observerCanvas.remove();this.linearTarget?.dispose();
    if(this.observer!==this.sensor.renderer){this.observer.dispose();this.observer.forceContextLoss();}
  }
}


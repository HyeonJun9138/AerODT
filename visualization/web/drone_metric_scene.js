import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {CameraAtlasProjection} from './drone_surround_view.js';
import {loadTrafficModels} from './campus_traffic_models.js';
import {CameraMaterialLayer} from './camera_material_layer.js';
import {CameraEnvironmentLight} from './camera_environment_light.js';
import {CameraVehicleModels} from './camera_vehicle_models.js';
import {vehicleShapes} from './camera_vehicle_fit.js';
import {CameraObjectLayer} from './camera_object_layer.js';

const rad=Math.PI/180;
const overheadHeightM=36;
export {SpatialTracks} from './fisheye_spatial.js';
export class DroneMetricScene {
  constructor(canvas,{objectLabels=[],objectName=t=>objectLabels[t.label]??''}={}){
    this.canvas=canvas;this.scene=new T.Scene();this.scene.background=new T.Color(0x18252e);
    this.objectLayer=new CameraObjectLayer(this.scene,objectName);
    this.renderer=new T.WebGLRenderer({canvas,antialias:true});this.renderer.setPixelRatio(Math.min(2,devicePixelRatio));
    this.grid=new T.GridHelper(80,40,0x8196a1,0x41545d);this.scene.add(this.grid);
    this.fill=new T.HemisphereLight(0xfff8eb,0x9aa6a3,2);this.scene.add(this.fill);
    const sun=this.sun=new T.DirectionalLight(0xffffff,2);sun.position.set(4,8,1);this.scene.add(sun);
    this.body=new T.Group();this.scene.add(this.body);
    // Mark the measured-scale quad's location when it occupies only a few screen pixels.
    const ring=this.ring=new T.Mesh(new T.RingGeometry(.47,.50,48),new T.MeshBasicMaterial({color:0x78d8e1,side:T.DoubleSide}));
    ring.rotation.x=-Math.PI/2;ring.position.y=-.12;this.body.add(ring);
    this.cloud=new T.Points(new T.BufferGeometry(),new T.PointsMaterial({
      size:1.5,sizeAttenuation:false,vertexColors:true,transparent:true,opacity:.56,depthWrite:false
    }));
    this.cloud.frustumCulled=false;this.scene.add(this.cloud);
    this.projection=new CameraAtlasProjection(this.renderer);
    this.projection.bowl.visible=false;this.scene.add(this.projection.bowl);
    this.streetPhoto=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
      map:this.projection.texture,side:T.DoubleSide,toneMapped:false,polygonOffset:true,polygonOffsetFactor:1,polygonOffsetUnits:1
    }));
    this.streetPhoto.visible=false;this.scene.add(this.streetPhoto);
    const photoMaterial=new T.ShaderMaterial({
      uniforms:{atlas:{value:this.projection.texture},hasBackground:{value:false}},
      side:T.DoubleSide,transparent:true,forceSinglePass:true,
      vertexShader:`attribute float matchWeight;varying float weight;varying vec2 atlasUv;
        varying vec3 surface;
        void main() {
          atlasUv=uv;weight=matchWeight;
          surface=(modelMatrix*vec4(position,1.)).xyz;
          gl_Position=projectionMatrix*viewMatrix*vec4(surface,1.);
        }`,
      fragmentShader:`uniform sampler2D atlas;
        uniform bool hasBackground;
        varying float weight;
        varying vec2 atlasUv;
        varying vec3 surface;
        void main() {
          // A patch facing away from its capture direction exposes an unobserved side.
          float agreement=dot(normalize(surface),normalize(surface-cameraPosition));
          float alpha=hasBackground?smoothstep(.88,.998,agreement)*smoothstep(.35,.92,weight):1.;
          if(alpha<.01)discard;
          gl_FragColor=vec4(texture2D(atlas,atlasUv).rgb,alpha);
          #include <colorspace_fragment>
        }`
    });
    this.photo=new T.Mesh(new T.BufferGeometry(),photoMaterial);
    this.photo.frustumCulled=false;this.photo.visible=false;this.scene.add(this.photo);
    this.objectPhoto=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
      map:this.projection.texture,side:T.FrontSide,toneMapped:false,
    }));
    this.objectPhoto.frustumCulled=false;this.objectPhoto.visible=false;this.scene.add(this.objectPhoto);
    this.contactPhoto=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
      map:this.projection.texture,side:T.FrontSide,toneMapped:false,
    }));
    this.contactPhoto.frustumCulled=false;this.contactPhoto.visible=false;this.scene.add(this.contactPhoto);
    this.vehicles=new CameraVehicleModels(this.scene,this.projection,()=>{
      if(this.dead||!this.objectArgs)return;
      this.updateObjectPhoto(...this.objectArgs);this.draw();
      this.onVehicleReady?.();
    });
    const pinGeometry=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([0,0,0],3));
    this.sourcePin=new T.Points(pinGeometry,new T.PointsMaterial({color:0xffcf5f,size:9,sizeAttenuation:false,depthWrite:false}));
    this.sourcePin.visible=false;this.sourcePin.renderOrder=3;this.scene.add(this.sourcePin);
    this.markers=new Map();
    this.symbols=new Map();
    const part=(g,geom,color,pos,scale)=>{
      const m=new T.Mesh(geom,new T.MeshStandardMaterial({color,roughness:.84}));m.position.set(...pos);m.scale.set(...scale);g.add(m);return m;
    };
    const box=new T.Group();part(box,new T.BoxGeometry(1,1,1),0xb68a56,[0,0,0],[.7,.7,.72]);
    part(box,new T.BoxGeometry(1,1,1),0xe3c498,[0,0,0],[.13,.71,.73]);this.symbols.set(2,box);
    const tree=new T.Group();part(tree,new T.CylinderGeometry(.09,.16,1.8,9),0x77543b,[0,-.6,0],[1,1,1]);
    for(const [x,y,z,k] of [[0,.65,0,.93],[-.42,.19,-.13,.70],[.44,.22,.05,.71],[.05,.35,.47,.65]]){
      part(tree,new T.IcosahedronGeometry(1,2),0x587d4a,[x,y,z],[k,k*1.12,k]);
    }this.symbols.set(4,tree);
    const bird=new T.Group();part(bird,new T.SphereGeometry(1,12,8),0x64707b,[0,0,0],[.10,.09,.22]);
    for(const sign of [-1,1])part(bird,new T.SphereGeometry(1,10,6),0x89919a,[sign*.23,.02,.025],[.23,.035,.105]).rotation.z=sign*.13;
    part(bird,new T.SphereGeometry(.07,10,6),0x69717a,[0,.06,-.17],[1,1,1]);this.symbols.set(3,bird);
    this.resize=new ResizeObserver(()=>this.draw());this.resize.observe(canvas);
    this.setMode('spatial');
  }
  async loadModel(url){
    const loader=new GLTFLoader();
    const [{scene},{scene:person}]=await Promise.all([loader.loadAsync(url),loader.loadAsync('/visual-assets/people/civilian/aerodt_person_01/model.glb')]);
    if(this.dead){this.freeModel(scene);this.freeModel(person);return;}
    scene.rotation.y=Math.PI;this.body.add(scene);
    const center=new T.Box3().setFromObject(person).getCenter(new T.Vector3());person.position.sub(center);
    const g=new T.Group();g.add(person);this.symbols.set(1,g);
  }
  async loadCampusSymbols(){
    const loader=new GLTFLoader(),base='/visual-assets/environment/urban_photography/';
    const jobs=[...[[1,'pedestrian_mei'],[2,'passenger_car'],[3,'sparrow'],[4,'street_tree'],[8,'street_lamp']].map(async ([label,name])=>{
      const {scene,animations}=await loader.loadAsync(base+name+'.glb');
      if(label===1||label===3){
        const mixer=new T.AnimationMixer(scene),clip=T.AnimationClip.findByName(animations,label===1?'walk':'wingbeat');
        mixer.clipAction(clip).play();mixer.setTime(label===1?.14:0);
      }
      return [[label,scene]];
    }),
      loadTrafficModels().then(traffic=>[[9,traffic.get('bicycle')],[11,traffic.get('van')],[12,traffic.get('bus')]])];
    const settled=await Promise.allSettled(jobs);
    for(const job of settled){
      if(job.status!=='fulfilled')continue;
      for(const [label,asset] of job.value){
        if(this.dead){this.freeModel(asset);continue;}
        const root=new T.Group(),bounds=new T.Box3().setFromObject(asset),size=bounds.getSize(new T.Vector3());
        const scale=label===2?4.56/Math.max(size.x,size.z):label===4?5/size.y:1;
        root.scale.setScalar(scale);asset.position.sub(bounds.getCenter(new T.Vector3()));root.add(asset);
        root.userData.referenceSize=size.toArray();root.userData.referenceScale=scale;
        this.campusSymbols.set(label,root);
      }
    }
    if(!this.dead)this.onVehicleReady?.();
  }
  setMode(mode){
    if(this.mode===mode)return;
    const objectViews=['spatial','spatial_top'];
    const selection=objectViews.includes(this.mode)&&objectViews.includes(mode)?this.selectedObject:null;
    this.mode=mode;
    const overhead=mode==='spatial_top';
    if(!this.camera||Boolean(this.camera.isOrthographicCamera)!==overhead){
      this.controls?.dispose();
      const camera=overhead?new T.OrthographicCamera(-1,1,1,-1,.025,500):new T.PerspectiveCamera(49,1,.025,180);
      // In the level receiver frame, -Z points forward along the aircraft heading.
      if(overhead)camera.up.set(0,0,-1);
      this.camera=camera;
      this.controls=new OrbitControls(camera,this.canvas);
      if(camera.isOrthographicCamera){
        this.controls.mouseButtons.LEFT=T.MOUSE.PAN;
        this.controls.touches.ONE=T.TOUCH.PAN;this.controls.touches.TWO=T.TOUCH.DOLLY_PAN;
        this.controls.minZoom=.025;this.controls.maxZoom=18;
      }
      this.controls.addEventListener('change',()=>this.draw());
      this.controls.addEventListener('end',()=>this.onLookChange?.());
    }
    this.sourcePin.visible=false;
    this.resetCamera();
    this.selectedObject=selection;
  }
  resetCamera(){
    this.focusedTrack=null;
    this.selectedObject=null;this.objectFramed=false;
    if(this.camera.isOrthographicCamera)this.camera.zoom=1;
    else this.camera.fov=49;
    this.resizeProjection(this.canvas.clientWidth,this.canvas.clientHeight);
    const mode=this.mode,photo=mode==='spatial_photo';
    this.controls.enablePan=!photo;
    this.controls.minDistance=photo ? .85 : 2;this.controls.maxDistance=photo ? 8 : 85;
    this.controls.maxPolarAngle=photo?Math.PI*.49:Math.PI;
    const start=photo?[1.25,.81,1.68]:mode==='spatial_material'?[.75,.55,1.65]:
      mode==='spatial_top'?[0,80,0]:mode==='spatial_map'?[16,18,21]:[15,12,18];
    if(mode==='spatial_material')this.controls.minDistance=.85;
    this.camera.position.set(...start);this.controls.target.set(0,0,0);
    this.controls.enableRotate=mode!=='spatial_top';this.controls.update();
  }
  frameObjects(tracks,id=null,nearby=false){
    const visible=tracks.filter(v=>id===null?v.age===0:v.id===id);
    if(!visible.length)return;
    const points=id===null?[new T.Vector3()]:[];
    const vertical=new T.Vector3(0,1,0),nearMin=new T.Vector3(-12,-6,-12),nearMax=new T.Vector3(12,7,12);
    const includeExtent=(center,width,height,length,yaw,clip)=>{
      for(const x of [-.5,.5])for(const y of [-.5,.5])for(const z of [-.5,.5]){
        const corner=new T.Vector3(x*width,y*height,z*length).applyAxisAngle(vertical,yaw).add(center);
        if(clip)corner.clamp(nearMin,nearMax);
        points.push(corner);
      }
    };
    for(const v of visible){
      const p=new T.Vector3(...v.p),d=v.dimensions,axis=v.geometryYaw??v.yaw??0;
      includeExtent(p,Math.max(.35,d?.width??0),Math.max(.6,d?.height??0),Math.max(.35,d?.length??0),axis,nearby);
      // The visible side of a bus can be much shorter than the model drawn at its centre.
      // Frame both the measured outline and the displayed body in its actual orientation.
      const vehicle=vehicleShapes.get(v.label);
      if(vehicle&&(!nearby||Math.max(Math.abs(p.x),Math.abs(p.z))<=12)){
        const fitted=d&&['vehicle','multiview_vehicle'].includes(v.shapeKind);
        const asset=this.campusSymbols?.get(v.label)?.userData;
        const size=fitted?[d.width,d.height,d.length]:!v.bodyCenter&&asset?.referenceSize?
          asset.referenceSize.map(x=>x*asset.referenceScale):[vehicle.width,vehicle.height,vehicle.length];
        includeExtent(v.bodyCenter?new T.Vector3(...v.bodyCenter):p,...size,v.bodyYaw??v.bodyAxisYaw??v.yaw??0,false);
      }
      if(this.camera.isOrthographicCamera){
        for(const face of v.wallFaces??[])for(const end of [face.start,face.end]){
          const point=new T.Vector3(...end);
          if(nearby){point.x=T.MathUtils.clamp(point.x,-12,12);point.z=T.MathUtils.clamp(point.z,-12,12);}
          points.push(point);
        }
      }
    }
    const box=new T.Box3().setFromPoints(points),center=box.getCenter(new T.Vector3());
    const aspect=Math.max(1,this.canvas.clientWidth)/Math.max(1,this.canvas.clientHeight);
    this.selectedObject=id;this.objectFramed=true;this.controls.target.copy(center);
    if(this.camera.isOrthographicCamera){
      const span=box.getSize(new T.Vector3());
      const height=Math.max(4,1.13*span.z,1.13*span.x/aspect);
      this.camera.zoom=T.MathUtils.clamp(overheadHeightM/height,this.controls.minZoom,this.controls.maxZoom);
      this.camera.position.set(center.x,box.max.y+50,center.z);
      this.camera.updateProjectionMatrix();
      this.controls.update();this.draw();return;
    }
    const direction=new T.Vector3(.65,.7,1).normalize();
    const right=new T.Vector3(direction.z,0,-direction.x).normalize(),up=new T.Vector3().crossVectors(direction,right);
    const tangent=Math.tan(this.camera.fov*rad/2);
    const distance=T.MathUtils.clamp(Math.max(...points.map(p=>{
      const offset=p.clone().sub(center);
      return offset.dot(direction)+1.13*Math.max(Math.abs(offset.dot(up))/tangent,Math.abs(offset.dot(right))/(tangent*aspect));
    })),4,85);
    this.camera.position.copy(center).addScaledVector(direction,distance);
    this.controls.update();this.draw();
  }
  pointFromPanorama(bearing,elevation,field){
    const angle=bearing*rad,tilt=T.MathUtils.clamp(elevation,-89.5,89.5)*rad;
    const direction=new T.Vector3(Math.sin(angle)*Math.cos(tilt),Math.sin(tilt),-Math.cos(angle)*Math.cos(tilt));
    const chart=this.materialLayer?.observedDistance(direction)??Infinity;
    const face=this.photo.visible?new T.Raycaster(new T.Vector3(),direction,.8,75).intersectObject(this.photo,false)[0]?.distance:undefined;
    const nearest=Math.min(chart,face??Infinity),distance=Number.isFinite(nearest)?nearest:null;
    // Start just outside the aircraft. An unobserved ray keeps its direction with a free orbit pivot.
    this.focusedTrack=null;
    this.controls.target.copy(direction).multiplyScalar(distance??8);
    this.controls.minDistance=.15;this.controls.maxDistance=85;
    this.camera.position.copy(direction).multiplyScalar(.52);
    this.camera.fov=T.MathUtils.clamp(field,28,105);this.camera.updateProjectionMatrix();
    this.controls.update();this.draw();
    return distance;
  }
  photographicLook(){
    if(this.mode!=='spatial_material')return null;
    const d=this.camera.getWorldDirection(new T.Vector3());
    return [Math.atan2(d.x,-d.z)/rad,Math.asin(T.MathUtils.clamp(d.y,-1,1))/rad,this.camera.fov]
      .map(value=>Math.round(value*10)/10);
  }
  focusTraffic(label){
    if(this.focusedTrack!=null){this.resetCamera();return;}
    const regions=(this.frameRegions??[]).filter(r=>!label||r.label===label);
    const best=regions.find(r=>this.fittedFocus(r))??regions[0];
    if(!best)return;
    this.focusedTrack=best.track;
    const fit=this.fittedFocus(best),shape=vehicleShapes.get(best.label);
    const target=this.focusPoint(best);
    const eye=this.projection.uniforms.origins.value[best.cam].clone();
    // Rotate the calibrated mount origin from body coordinates to the level frame.
    eye.applyMatrix3(this.projection.uniforms.levelToBody.value.clone().transpose());
    const offset=fit?new T.Vector3(Math.sin(fit.yaw+.94),.62,Math.cos(fit.yaw+.94)):eye.sub(target);
    const distance=fit?1.55*shape.length:Math.max(.5,2.65*best.radius);
    this.controls.minDistance=.22;this.controls.maxDistance=Math.max(12,distance*3);
    this.controls.maxPolarAngle=Math.PI-.01;
    this.controls.target.copy(target);
    this.camera.position.copy(target).add(offset.normalize().multiplyScalar(distance));
    this.controls.update();
  }
  fittedFocus(region){
    return !region.groundContact&&this.objectArgs?.[3]&&this.objectArgs[3]!=='observed'&&
      this.objectSurface?.groups.find(g=>g.id===region.group)?.fit;
  }
  focusPoint(region){
    const fit=this.fittedFocus(region);
    if(!fit)return new T.Vector3().fromArray(region.center);
    const [x,y,z]=fit.center;
    return new T.Vector3(x,y+vehicleShapes.get(region.label).height/2,z);
  }
  updateObjectPhoto(surface,tracks,visible,display,pose,contact){
    this.objectArgs=[surface,tracks,visible,display,pose,contact];
    const fitted=this.vehicles.update(surface,tracks,visible&&display,pose,this.projection.bowl.visible);
    const modeledPeople=new Set();
    if(display==='tracked'&&this.campusSymbols?.has(1)){
      for(const track of tracks)if(track.label===1&&track.age===0){
        for(const id of track.surfaceIds??[])modeledPeople.add(id);
      }
    }
    const covered=new Set([...fitted,...modeledPeople]);
    this.objectPhoto.visible=Boolean(visible&&surface?.indices.length);
    const key=[...covered].join(',');
    if(surface!==this.objectSurface||key!==this.vehicleFaces){
      this.vehicleFaces=key;
      this.objectSurface=surface;
      const geometry=new T.BufferGeometry();
      if(surface?.indices.length){
        geometry.setAttribute('position',new T.BufferAttribute(surface.positions,3));
        geometry.setAttribute('uv',new T.BufferAttribute(surface.uv,2));
        const indices=covered.size?surface.indices.filter((_,i)=>!covered.has(surface.faceIds[Math.floor(i/3)])):surface.indices;
        geometry.setIndex(new T.BufferAttribute(indices,1));
      }
      this.objectPhoto.geometry.dispose();this.objectPhoto.geometry=geometry;
    }
    this.contactPhoto.visible=Boolean(visible&&display&&display!=='observed'&&contact?.indices.length);
    this.contactPhoto.material.color.setHex(display==='marked'?0xffad54:0xffffff);
    const contactKey=[...modeledPeople].join(',');
    if(contact!==this.contactSurface||contactKey!==this.coveredContactFaces){
      this.coveredContactFaces=contactKey;
      this.contactSurface=contact;
      const geometry=new T.BufferGeometry();
      if(contact?.indices.length){
        geometry.setAttribute('position',new T.BufferAttribute(contact.positions,3));
        geometry.setAttribute('uv',new T.BufferAttribute(contact.uv,2));
        const indices=modeledPeople.size?contact.indices.filter((_,i)=>!modeledPeople.has(contact.faceIds[Math.floor(i/3)])):contact.indices;
        geometry.setIndex(new T.BufferAttribute(indices,1));
      }
      this.contactPhoto.geometry.dispose();this.contactPhoto.geometry=geometry;
    }
    const current=new Map();
    for(const track of tracks)if(track.age===0){
      for(const id of track.surfaceIds??[])current.set(id,track.id);
    }
    this.frameRegions=[...(this.objectPhoto.visible?surface.regions:[]),...(this.contactPhoto.visible?contact.regions:[])]
      .filter(region=>current.has(region.id)).map(region=>({...region,track:current.get(region.id)}))
      .sort((a,b)=>b.triangles-a.triangles);
    if(this.focusedTrack==null)return;
    const patch=this.frameRegions.find(region=>region.track===this.focusedTrack);
    if(!patch){this.resetCamera();return;}
    const next=this.focusPoint(patch);
    this.camera.position.add(next.clone().sub(this.controls.target));
    this.controls.target.copy(next);this.controls.update();
  }
  update(data,pose,tracks,exposure,showBackground=true){
    this.grid.position.y=-pose.height_m;
    this.body.rotation.set(pose.pitch_deg*rad,0,-pose.roll_deg*rad,'XYZ');
    this.cloud.geometry.dispose();this.cloud.geometry=new T.BufferGeometry();
    this.cloud.geometry.setAttribute('position',new T.BufferAttribute(data.positions,3));
    this.cloud.geometry.setAttribute('color',new T.BufferAttribute(data.colors,3));
    const materialView=this.mode==='spatial_material'&&Boolean(data.materialMap);
    const stereo=materialView&&data.photo?.facadeStereo;
    this.photo.visible=Boolean(exposure&&data.photo&&(this.mode==='spatial_photo'||stereo?.triangles));
    if(materialView){
      if(!this.materialLayer){
        this.materialLayer=new CameraMaterialLayer(data.materialMap.limit);this.scene.add(this.materialLayer.mesh);
      }
      this.materialLayer.update(data.materialMap,pose,data.materialDisplay);
    }
    if(this.materialLayer)this.materialLayer.mesh.visible=materialView;
    this.cloud.visible=!this.photo.visible&&!materialView;
    this.grid.visible=!this.photo.visible&&(!materialView||!data.materialMap.tiles.size);
    this.ring.visible=!this.photo.visible&&!materialView;
    this.projection.bowl.visible=Boolean(exposure&&showBackground&&(this.photo.visible||materialView));
    this.projection.bowl.renderOrder=materialView?-1:0;
    this.projection.bowl.material.depthWrite=!materialView;
    const photographic=Boolean(exposure&&(materialView||this.photo.visible));
    const objectView=data.campus&&(this.mode==='spatial'||this.mode==='spatial_top');
    this.streetPhoto.visible=Boolean(objectView&&showBackground&&exposure&&data.streetPhoto?.indices.length);
    if(this.streetPhoto.visible){
      this.projection.texture.image=exposure;this.projection.texture.needsUpdate=true;
      if(this.streetPhotoData!==data.streetPhoto){
        this.streetPhotoData=data.streetPhoto;
        const geo=new T.BufferGeometry();
        geo.setAttribute('position',new T.Float32BufferAttribute(data.streetPhoto.positions,3));
        geo.setAttribute('uv',new T.Float32BufferAttribute(data.streetPhoto.uv,2));
        geo.setIndex(data.streetPhoto.indices);this.streetPhoto.geometry.dispose();this.streetPhoto.geometry=geo;
      }
    }
    this.objectLayer.update(tracks,pose,objectView,this.selectedObject);
    if(objectView&&!this.objectFramed&&tracks.length){
      const id=tracks.some(t=>t.id===this.selectedObject)?this.selectedObject:null;
      this.frameObjects(tracks,id,id===null);
    }
    if(objectView&&this.selectedObject!=null){
      const track=tracks.find(o=>o.id===this.selectedObject);
      if(track){
        const target=new T.Vector3(...(track.bodyCenter??track.p));
        this.camera.position.add(target.clone().sub(this.controls.target));this.controls.target.copy(target);this.controls.update();
      }else this.selectedObject=null;
    }
    this.cloud.material.opacity=objectView?.15:.56;
    this.fill.intensity=photographic ? .58 : 2;
    this.sun.intensity=photographic?1.25:2;
    const observedObjects=Boolean(exposure&&objectView);
    if(photographic||observedObjects){
      this.body.updateMatrix();
      this.projection.update(pose,exposure,this.body.matrix);
    }
    if(photographic){
      this.cameraLight??=new CameraEnvironmentLight(this.renderer,this.projection);
      this.scene.environment=this.cameraLight.update(pose);this.scene.environmentIntensity=1.55;
    }else this.scene.environment=null;
    this.updateObjectPhoto(data.objectPhoto,tracks,photographic||observedObjects,
      materialView?data.materialDisplay:observedObjects?'tracked':null,pose,data.contactPhoto);
    if(this.photo.visible){
      this.photo.material.uniforms.hasBackground.value=showBackground;
      const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(data.photo.positions,3));
      g.setAttribute('matchWeight',new T.BufferAttribute(data.photo.support,1));
      g.setAttribute('uv',new T.BufferAttribute(data.photo.uv,2));g.setIndex(new T.BufferAttribute(data.photo.indices,1));
      if(stereo)g.setDrawRange(stereo.originalCount,3*stereo.triangles);
      this.photo.geometry.dispose();this.photo.geometry=g;
    }
    const seen=new Set();
    if(this.markerScene!==data.campus){
      for(const mesh of this.markers.values())this.removeMarker(mesh);
      this.markers.clear();this.markerScene=data.campus;
    }
    if(data.campus&&!photographic&&tracks.length&&!this.campusSymbols){this.campusSymbols=new Map();void this.loadCampusSymbols();}
    for(const o of photographic?[]:tracks){
      let mesh=this.markers.get(o.id);
      if(!mesh){
        const asset=data.campus?this.campusSymbols?.get(o.label):this.symbols.get(o.label);
        if(!asset)continue;
        mesh=o.label===1||(data.campus&&o.label===3)?cloneRig(asset):asset.clone();
        this.scene.add(mesh);this.markers.set(o.id,mesh);
      }
      mesh.position.fromArray(o.bodyCenter??o.p);
      mesh.visible=(objectView?o.age===0:o.age<.55)&&!this.vehicles.instances.has(o.id);
      seen.add(o.id);
      if(objectView){
        mesh.rotation.y=o.bodyYaw??o.bodyAxisYaw??o.yaw??0;
        if(vehicleShapes.has(o.label)&&o.colour)this.vehiclePaint(mesh,o.colour);
        const reference=mesh.userData.referenceSize,d=o.dimensions;
        if(reference&&d&&['vehicle','multiview_vehicle'].includes(o.shapeKind)){
          mesh.scale.set(d.width/reference[0],d.height/reference[1],d.length/reference[2]);
        }else if(reference&&o.bodyCenter&&vehicleShapes.has(o.label)){
          const prior=vehicleShapes.get(o.label);
          mesh.scale.set(prior.width/reference[0],prior.height/reference[1],prior.length/reference[2]);
        }else if(reference&&vehicleShapes.has(o.label)){
          mesh.scale.setScalar(mesh.userData.referenceScale);
        }else if(reference&&o.label===1){
          // An outline cut off at the waist is not a person's stature.
          const feet=o.world[1]-(d?.height??0)/2;
          const upright=d&&d.height>=1.2&&d.height<=2.2&&Math.abs(feet)<.35;
          mesh.scale.setScalar(upright?d.height/reference[1]:mesh.userData.referenceScale);
        }
      }
    }
    for(const [id,m] of this.markers)if(!seen.has(id)){this.removeMarker(m);this.markers.delete(id);}
    this.draw();
  }
  suggestedPhotoPoint(){
    if(!this.photo.visible)return null;
    const center=new T.Vector3(),vertex=new T.Vector3();let best=Infinity,point=null;
    for(const mesh of [this.objectPhoto,this.photo]){
      const g=mesh.geometry,positions=g.getAttribute('position');
      if(!mesh.visible||!g.index||!positions)continue;
      for(let i=0;i<g.index.count;i+=3){
        center.set(0,0,0);
        for(let k=0;k<3;k++)center.add(vertex.fromBufferAttribute(positions,g.index.getX(i+k)));
        center.multiplyScalar(1/3).project(this.camera);
        if(Math.abs(center.x)>.96||Math.abs(center.y)>.95||Math.abs(center.z)>=1)continue;
        const cost=center.x**2+(center.y+.38)**2;
        if(cost<best){best=cost;point=[(center.x+1)/2,(1-center.y)/2];}
      }
    }
    return point;
  }
  pickPhoto(u,v){
    if(!this.photo.visible||this.mode!=='spatial_photo')return null;
    const ray=new T.Raycaster();
    ray.setFromCamera(new T.Vector2(u*2-1,1-v*2),this.camera);
    const meshes=this.objectPhoto.visible?[this.photo,this.objectPhoto]:[this.photo];
    const hit=ray.intersectObjects(meshes,false)[0];
    const craftParts=this.body.children.filter(part=>part.visible&&part!==this.ring);
    const blocked=hit&&ray.intersectObjects(craftParts,true).some(other=>other.distance<hit.distance);
    this.sourcePin.visible=Boolean(hit&&!blocked);
    if(this.sourcePin.visible)this.sourcePin.position.copy(hit.point);
    this.draw();
    return this.sourcePin.visible?{u:hit.uv.x,v:hit.uv.y,point:hit.point.toArray()}:null;
  }
  clearPhotoPick(){this.sourcePin.visible=false;}
  resizeProjection(width,height){
    const aspect=Math.max(1,width)/Math.max(1,height);
    if(this.camera.isOrthographicCamera){
      const half=overheadHeightM/2;
      this.camera.left=-half*aspect;this.camera.right=half*aspect;
      this.camera.top=half;this.camera.bottom=-half;
    }else this.camera.aspect=aspect;
    this.camera.updateProjectionMatrix();
  }
  draw(){
    if(this.dead||this.canvas.hidden)return;
    const w=this.canvas.clientWidth,h=this.canvas.clientHeight;if(!w||!h)return;
    if(w!==this.w||h!==this.h){this.w=w;this.h=h;this.renderer.setSize(w,h,false);this.resizeProjection(w,h);}
    const scale=this.camera.isOrthographicCamera?overheadHeightM/(h*this.camera.zoom):0;
    if(this.objectLayer.group.visible)this.objectLayer.projectLabels(scale);
    if(this.lastScale!==scale||this.scaleWidth!==w){
      this.lastScale=scale;this.scaleWidth=w;this.onOverheadScale?.(scale,w);
    }
    this.renderer.render(this.scene,this.camera);
  }
  vehiclePaint(mesh,rgb){
    if(!mesh.userData.observedPaint){
      const copies=new Map();
      const paint=m=>{
        if(!/^Paint 1\b|^paint_body$/.test(m.name))return m;
        if(!copies.has(m))copies.set(m,m.clone());
        return copies.get(m);
      };
      mesh.traverse(n=>{
        if(n.isMesh)n.material=Array.isArray(n.material)?n.material.map(paint):paint(n.material);
      });
      mesh.userData.observedPaint=[...copies.values()];
    }
    for(const m of mesh.userData.observedPaint)m.color.setRGB(rgb[0]/255,rgb[1]/255,rgb[2]/255,T.SRGBColorSpace);
  }
  removeMarker(mesh){
    mesh.removeFromParent();mesh.traverse(node=>node.skeleton?.dispose());
    mesh.userData.observedPaint?.forEach(m=>m.dispose());
  }
  freeModel(root){
    const materials=new Set(),textures=new Set(),geometry=new Set();
    root.traverse(n=>{n.skeleton?.dispose();if(n.geometry)geometry.add(n.geometry);for(const m of [].concat(n.material??[]))materials.add(m);});
    for(const m of materials){for(const t of Object.values(m))if(t?.isTexture)textures.add(t);m.dispose();}
    for(const t of textures)t.dispose();for(const g of geometry)g.dispose();
  }
  dispose(){
    this.dead=true;this.objectLayer.dispose();this.vehicles.dispose();this.cameraLight?.dispose();this.materialLayer?.dispose();
    for(const mesh of [this.streetPhoto,this.objectPhoto,this.contactPhoto]){
      mesh.geometry.dispose();mesh.material.dispose();
    }
    this.resize.disconnect();this.controls.dispose();this.projection.dispose();this.markers.forEach(m=>this.removeMarker(m));this.markers.clear();
    this.freeModel(this.photo);this.freeModel(this.body);this.symbols.forEach(m=>this.freeModel(m));this.campusSymbols?.forEach(m=>this.freeModel(m));
    this.sourcePin.geometry.dispose();this.sourcePin.material.dispose();this.cloud.geometry.dispose();this.cloud.material.dispose();this.grid.dispose();this.renderer.dispose();this.renderer.forceContextLoss();
  }
}

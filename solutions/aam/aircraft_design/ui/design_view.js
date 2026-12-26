import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

export function dispose(root){
  root?.removeFromParent();
  const resources=new Set();
  root?.traverse(o=>{
    if(o.geometry)resources.add(o.geometry);
    if(o.material)for(const m of [o.material].flat()){
      resources.add(m);
      for(const texture of Object.values(m))if(texture?.isTexture)resources.add(texture);
    }
  });
  for(const r of resources){r.image?.close?.();r.dispose();}
}

// The light of the drawing room. The softboxes are baked once: their reflections reveal clear coat, glazing and the grain of
// the blades, also when the camera is still.
export function studioLight(renderer,scene,{lamps=true}={}){
  const room=new T.Scene(),pmrem=new T.PMREMGenerator(renderer);
  room.background=new T.Color(0x788899);
  const panel=new T.PlaneGeometry();
  for(const [x,y,z,w,h,power] of [[1,4,0,7,2,5],[-3,1,2,5,1.4,3],[4,1,-3,2,3,3],[0,.6,-4,7,.35,4],[0,-4,0,10,10,.09]]){
    const light=new T.Mesh(panel,new T.MeshBasicMaterial({color:new T.Color(power,power,power)}));
    light.position.set(x,y,z);light.scale.set(w,h,1);light.lookAt(0,0,0);room.add(light);
  }
  const environment=pmrem.fromScene(room,.03,.05,12);
  dispose(room);pmrem.dispose();
  scene.environment=environment.texture;scene.environmentIntensity=.55;
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=.93;
  if(!lamps)return environment;
  scene.add(new T.HemisphereLight(0xe6f3ff,0xbccde1,.91));
  for(const [x,y,z,p] of [[4,4,-2,1.8],[-2,3,2,1.45],[1,.6,3,.75]]){
    const lamp=new T.DirectionalLight(0xfff8ef,p);
    lamp.position.set(x,y,z);scene.add(lamp);
  }
  return environment;
}

// A still drawing needs no animation loop. All changes and orbit gestures
// invalidate the same renderer. Retain the camera across solver updates.
export class DesignView{
  constructor(element){
    const renderer=this.renderer=new T.WebGLRenderer({antialias:true,alpha:true});
    this.scene=new T.Scene();
    this.lens=new T.OrthographicCamera(-1,1,1,-1,.02,30);
    this.controls=new OrbitControls(this.lens,renderer.domElement);
    this.controls.minZoom=.42;this.controls.maxZoom=9;this.controls.enablePan=false;
    this.controls.addEventListener('change',()=>this.render());
    this.lens.position.set(3,1.7,-4.2);this.controls.update();
    this.controls.saveState();
    this.environment=studioLight(renderer,this.scene);
    element.append(renderer.domElement);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
    this.resize=new ResizeObserver(()=>{
      const {clientWidth:w,clientHeight:h}=element;
      if(!w||!h)return;
      const x=Math.max(.59,.49*w/h);
      Object.assign(this.lens,{left:-x,right:x,top:x*h/w,bottom:-x*h/w});
      this.lens.updateProjectionMatrix();renderer.setSize(w,h,false);this.render();
    });
    this.resize.observe(element);
  }
  render(){if(!this.closed&&!this.paused)this.renderer.render(this.scene,this.lens);}
  pause(){
    if(this.closed)return;
    this.paused=true;
    this.controls.enabled=false;
  }
  resume(){
    if(this.closed||!this.paused)return;
    this.paused=false;
    this.controls.enabled=true;
    this.render();
  }
  async load(bytes,d,r,active){
    const {scene}=await new GLTFLoader().parseAsync(bytes,'');
    if(this.closed||!active()){dispose(scene);return;}
    const box=new T.Box3().setFromObject(scene),size=box.getSize(new T.Vector3());
    const group=new T.Group();
    scene.position.sub(box.getCenter(new T.Vector3()));
    group.add(scene);
    group.scale.setScalar(1/(this.scale??Math.max(size.x,size.z,size.y)));
    dispose(this.model);this.model=group;this.scene.add(group);this.render();
  }
  update(){this.render();}
  destroy(){
    this.closed=true;this.resize.disconnect();this.controls.dispose();dispose(this.model);
    this.environment.dispose();this.renderer.dispose();
  }
}

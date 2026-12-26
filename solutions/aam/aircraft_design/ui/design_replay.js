// The flown manoeuvre seen from outside: the drawn aircraft over a quiet ground, in the light of the drawing room. The
// horizon stays level and the camera goes along at rest; a hand on the picture turns the view.
import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {rotorStep} from '../../aircraft_analysis/ui/airflow.js';
import {dispose,studioLight} from './design_view.js';

const DEG=Math.PI/180;
// Lines that thin out where they would run together, so the ground neither flickers nor stripes.
const GROUND={
  vertex:`varying vec3 at;void main(){vec4 w=modelMatrix*vec4(position,1.);at=w.xyz;gl_Position=projectionMatrix*viewMatrix*w;}`,
  fragment:`varying vec3 at;uniform vec3 ink,ground;uniform vec2 centre;uniform float reach,cell;
    float lines(float size){vec2 q=at.xz/size,w=fwidth(q);vec2 d=abs(fract(q-.5)-.5)/max(w,vec2(1e-6));
      float near=clamp(1.35-2.4*max(w.x,w.y),0.,1.);return (1.-min(min(d.x,d.y),1.))*near;}
    void main(){float far=distance(at.xz,centre)/reach,fade=1.-smoothstep(.12,1.,far);
      float line=max(.42*lines(cell),.8*lines(cell*5.));
      gl_FragColor=vec4(mix(ground,ink,line),fade);
      #include <colorspace_fragment>
    }`};

export class DesignReplay{
  constructor(element){
    this.element=element;
    const renderer=this.renderer=new T.WebGLRenderer({antialias:true,alpha:true});
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
    this.scene=new T.Scene();
    this.lens=new T.PerspectiveCamera(34,1,.05,4000);
    this.controls=new OrbitControls(this.lens,renderer.domElement);
    Object.assign(this.controls,{enablePan:false,minPolarAngle:.35,maxPolarAngle:Math.PI/2-.015,enableDamping:false});
    this.controls.addEventListener('change',()=>this.render());
    this.environment=studioLight(renderer,this.scene,{lamps:false});
    this.sun=new T.DirectionalLight(0xfff8ef,2.6);this.sun.castShadow=true;
    this.sun.shadow.mapSize.set(1024,1024);this.sun.shadow.radius=5;this.sun.shadow.bias=-.0006;
    this.fill=new T.DirectionalLight(0xe6f0ff,1.1);
    this.scene.add(this.sun,this.sun.target,this.fill,this.fill.target,new T.HemisphereLight(0xe6f3ff,0xbccde1,.8));
    const plate=new T.PlaneGeometry(1,1).rotateX(-Math.PI/2);
    this.ground=new T.Mesh(plate,new T.ShaderMaterial({vertexShader:GROUND.vertex,fragmentShader:GROUND.fragment,transparent:true,depthWrite:false,
      uniforms:{ink:{value:new T.Color()},ground:{value:new T.Color()},centre:{value:new T.Vector2()},reach:{value:100},cell:{value:5}}}));
    this.shade=new T.Mesh(plate,new T.ShadowMaterial({opacity:.24,depthWrite:false}));this.shade.receiveShadow=true;
    this.ground.renderOrder=-2;this.shade.renderOrder=-1;
    this.scene.add(this.ground,this.shade);
    this.at=new T.Vector3();this.fans=[];
    element.prepend(renderer.domElement);
    this.resize=new ResizeObserver(()=>{
      const {clientWidth:w,clientHeight:h}=element;
      if(!w||!h)return;
      this.lens.aspect=w/h;this.lens.updateProjectionMatrix();renderer.setSize(w,h,false);this.frame();this.render();
    });
    this.resize.observe(element);
    this.theme=new MutationObserver(()=>{this.colours();this.render();});
    this.theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    this.colours();
  }
  colours(){
    const style=getComputedStyle(this.element),{ink,ground}=this.ground.material.uniforms;
    ink.value.set(style.getPropertyValue('--fd-line').trim()||'#8aa0b4');
    ground.value.set(style.getPropertyValue('--fd-ground').trim()||'#dfe7ee');
  }
  async load(bytes,d,stats){
    const {scene}=await new GLTFLoader().parseAsync(bytes,'');
    if(this.closed){dispose(scene);return;}
    if(this.aircraft){this.scene.remove(this.aircraft);dispose(this.aircraft);}
    const box=new T.Box3().setFromObject(scene);
    this.aircraft=new T.Group();this.aircraft.rotation.order='YZX';
    // It turns about its middle, and its wheels stand on the ground at height zero.
    scene.position.y-=(box.min.y+box.max.y)/2;
    this.aircraft.add(scene);
    scene.traverse(node=>{if(node.isMesh){node.castShadow=true;node.receiveShadow=false;}});
    this.size=Math.max(...box.getSize(new T.Vector3()).toArray());this.tall=box.max.y-box.min.y;
    this.fans=stats.geometry.motors.map((motor,i)=>({...motor,mount:scene.getObjectByName('Tilt_'+i),fan:scene.getObjectByName('Rotor_'+i),blades:d.seats?4:2}));
    this.scene.add(this.aircraft);
    const cell=[.5,1,2,5,10,20].find(step=>step*1.4>=this.size*.45)??20;
    this.ground.material.uniforms.cell.value=cell;
    this.ground.material.uniforms.reach.value=this.size*34;
    this.ground.scale.setScalar(this.size*70);this.shade.scale.setScalar(this.size*70);
    const reach=this.size*1.1,camera=this.sun.shadow.camera;
    Object.assign(camera,{left:-reach,right:reach,top:reach,bottom:-reach,near:.1,far:this.size*30});camera.updateProjectionMatrix();
    this.lens.near=this.size*.02;this.lens.far=this.size*90;this.lens.updateProjectionMatrix();
    this.controls.minDistance=this.size*.8;this.controls.maxDistance=this.size*9;
    this.rest();this.frame(true);
  }
  // The first view of an aircraft: three quarters from the front, from a little above, all of it in the picture.
  frame(afresh=false){
    if(!this.aircraft||this.framed&&!afresh)return;
    this.framed=true;
    const wide=Math.min(1,this.lens.aspect),far=this.size*.58/Math.tan(this.lens.fov*DEG/2)/wide;
    this.controls.target.copy(this.middle());
    this.lens.position.copy(this.controls.target).add(new T.Vector3(.72,.17,.68).normalize().multiplyScalar(far));
    this.controls.update();this.render();
  }
  middle(){return this.at.clone().add(new T.Vector3(0,(this.tall??0)*.5,0));}
  course(){for(const fan of this.fans)if(fan.fan)fan.fan.rotation.y=0;}
  rest(){this.pose({north_m:0,east_m:0,altitude_m:0,roll_deg:0,pitch_deg:0,heading_deg:0,tilt_deg:0,rotors_rpm:[]},0);}
  pose(f,dt){
    if(!this.aircraft)return;
    const before=this.middle();
    // North is ahead (+X of the model), east to its right (+Z).
    this.at.set(f.north_m??0,Math.max(0,f.altitude_m??0),f.east_m??0);
    this.aircraft.position.copy(this.middle());
    this.aircraft.rotation.set((f.roll_deg??0)*DEG,-(f.heading_deg??0)*DEG,(f.pitch_deg??0)*DEG);
    this.fans.forEach((fan,i)=>{
      if(fan.mount&&fan.tilt)fan.mount.rotation.z=-(f.tilt_deg??0)*DEG;
      if(fan.fan&&dt&&f.failed_motor!==i+1)fan.fan.rotation.y+=rotorStep(f.rotors_rpm?.[i]??0,fan.blades,dt)*(fan.spin??1);
    });
    const move=this.middle().sub(before);
    this.controls.target.add(move);this.lens.position.add(move);
    if(this.lens.position.y<this.size*.06)this.lens.position.y=this.size*.06;
    const {x,z}=this.at;
    this.ground.position.set(x,0,z);this.shade.position.set(x,.002*this.size,z);
    this.ground.material.uniforms.centre.value.set(x,z);
    this.sun.target.position.copy(this.at);this.sun.position.copy(this.at).add(new T.Vector3(.25,1,.18).multiplyScalar(this.size*3));
    this.sun.shadow.camera.far=this.size*3.4+this.at.y*1.2;this.sun.shadow.camera.updateProjectionMatrix();
    this.fill.target.position.copy(this.at);this.fill.position.copy(this.at).add(new T.Vector3(-1,.7,-1).multiplyScalar(this.size));
    this.render();
  }
  render(){
    if(this.closed||this.asked)return;
    this.asked=requestAnimationFrame(()=>{this.asked=0;if(!this.closed)this.renderer.render(this.scene,this.lens);});
  }
  destroy(){
    this.closed=true;cancelAnimationFrame(this.asked);
    this.resize.disconnect();this.theme.disconnect();this.controls.dispose();
    dispose(this.aircraft);this.ground.geometry.dispose();this.ground.material.dispose();this.shade.material.dispose();
    this.sun.shadow.map?.dispose();this.environment.dispose();this.renderer.dispose();this.renderer.domElement.remove();
  }
}

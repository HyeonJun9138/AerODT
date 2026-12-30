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

const SVG='http://www.w3.org/2000/svg';
// A still drawing needs no animation loop. All changes and orbit gestures
// invalidate the same renderer. Retain the camera across solver updates.
// `look` turns the same aircraft to the plan or the side: there it stands still, with its measures around it (`dims`).
export class DesignView{
  constructor(element){
    const renderer=this.renderer=new T.WebGLRenderer({antialias:true,alpha:true});
    this.scene=new T.Scene();this.view='3d';this.dims=null;
    this.overlay=element.ownerDocument.createElementNS(SVG,'svg');this.overlay.classList.add('fd-dims');
    this.lens=new T.OrthographicCamera(-1,1,1,-1,.02,30);
    this.controls=new OrbitControls(this.lens,renderer.domElement);
    this.controls.minZoom=.42;this.controls.maxZoom=9;this.controls.enablePan=false;
    this.controls.addEventListener('change',()=>this.render());
    this.lens.position.set(3,1.7,-4.2);this.controls.update();
    this.controls.saveState();
    this.environment=studioLight(renderer,this.scene);
    element.append(renderer.domElement,this.overlay);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
    this.resize=new ResizeObserver(()=>{
      const {clientWidth:w,clientHeight:h}=element;
      if(!w||!h)return;
      this.wide=w;this.high=h;this.fit();renderer.setSize(w,h,false);this.render();
    });
    this.resize.observe(element);
  }
  // The aircraft fills the stage; the plan and the side leave room for the measures.
  fit(){
    const {wide:w,high:h}=this;
    if(!w)return;
    const x=(this.view==='3d'?1:1.24)*Math.max(.56,.46*w/h);
    Object.assign(this.lens,{left:-x,right:x,top:x*h/w,bottom:-x*h/w});
    this.lens.updateProjectionMatrix();
  }
  look(view){
    if(view===this.view)return;
    const {lens,controls}=this;
    if(this.view==='3d')this.kept={at:lens.position.clone(),zoom:lens.zoom};
    this.view=view;
    lens.up.set(...(view==='plan'?[1,0,0]:[0,1,0]));
    if(view==='3d'){lens.position.copy(this.kept.at);lens.zoom=this.kept.zoom;}
    else{lens.position.set(0,view==='plan'?5:0,view==='plan'?0:5);lens.zoom=1;}
    controls.target.set(0,0,0);controls.enableRotate=view==='3d';
    this.fit();controls.update();this.render();
  }
  // The first view again, of whichever of the three stands here.
  reset(){
    if(this.view==='3d')this.controls.reset();
    else{this.lens.zoom=1;this.lens.updateProjectionMatrix();this.controls.update();this.render();}
  }
  render(){
    if(this.closed||this.paused)return;
    this.renderer.render(this.scene,this.lens);this.measure();
  }
  // Measures of the design in its own metres (+X ahead, +Y up, +Z to the right): {span,length,height,cg,wing,rotor:{x,z,r}}.
  measure(){
    const plain=this.view==='3d'||!this.dims||!this.centre||!this.wide;
    if(plain){if(this.overlay.childNodes.length)this.overlay.replaceChildren();return;}
    const {dims:d,wide:w,high:h,box}=this,plan=this.view==='plan',point=new T.Vector3();
    const at=(x,y,z)=>{
      point.set(x,y,z).sub(this.centre).multiplyScalar(this.size).project(this.lens);
      return [(point.x+1)*w/2,(1-point.y)*h/2];
    };
    const path=(points,cls='')=>`<path class="${cls}" d="M${points.map(p=>p.map(v=>v.toFixed(1)).join(' ')).join('L')}"/>`;
    const word=(x,y,text,turn='')=>`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}"${turn}>${text}</text>`;
    // A measure under or beside the aircraft: its two ends, thin lines down to them, its number on the line.
    const across=(from,to,y,text)=>path([from,[from[0],y+5]],'fd-dims__lead')+path([to,[to[0],y+5]],'fd-dims__lead')+path([[from[0],y],[to[0],y]],'fd-dims__line')+
      word((from[0]+to[0])/2,y+17,text);
    const upright=(from,to,x,text)=>path([from,[x-5,from[1]]],'fd-dims__lead')+path([to,[x-5,to[1]]],'fd-dims__lead')+path([[x,from[1]],[x,to[1]]],'fd-dims__line')+
      word(x-9,(from[1]+to[1])/2,text,` transform="rotate(-90 ${(x-9).toFixed(1)} ${((from[1]+to[1])/2).toFixed(1)})"`);
    const mark=([x,y])=>`<g class="fd-dims__cg"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8"/><path d="M${x} ${y-8}a8 8 0 0 1 8 8h-8zM${x} ${y+8}a8 8 0 0 1-8-8h8z"/></g>`;
    const low=box.min,top=box.max;
    let html='';
    if(plan){
      const back=at(low.x,0,0)[1]+26,left=at(0,0,low.z)[0]-26;
      html=across(at(d.wing,0,-d.span/2),at(d.wing,0,d.span/2),back,d.words.span)+
        upright(at(d.length/2,0,0),at(-d.length/2,0,0),left,d.words.length)+mark(at(d.cg,0,0));
      const [cx,cy]=at(d.cg,0,0);html+=word(cx+16,cy+4,d.words.cg,' class="fd-dims__side"');
      if(d.rotor){
        const a=at(d.rotor.x,0,d.rotor.z-d.rotor.r),b=at(d.rotor.x,0,d.rotor.z+d.rotor.r),y=at(top.x,0,0)[1]-22;
        html+=path([a,[a[0],y-5]],'fd-dims__lead')+path([b,[b[0],y-5]],'fd-dims__lead')+path([[a[0],y],[b[0],y]],'fd-dims__line')+word((a[0]+b[0])/2,y-8,d.words.rotor);
      }
    }else{
      const under=at(0,low.y,0)[1]+26,left=at(low.x,0,0)[0]-26;
      html=across(at(-d.length/2,low.y,0),at(d.length/2,low.y,0),under,d.words.length)+
        upright(at(low.x,top.y,0),at(low.x,low.y,0),left,d.words.height)+mark(at(d.cg,(low.y+top.y)/2,0));
      const [cx,cy]=at(d.cg,(low.y+top.y)/2,0);html+=word(cx+16,cy+4,d.words.cg,' class="fd-dims__side"');
    }
    this.overlay.setAttribute('viewBox',`0 0 ${w} ${h}`);this.overlay.innerHTML=html;
  }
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
  async load(bytes,active){
    const {scene}=await new GLTFLoader().parseAsync(bytes,'');
    if(this.closed||!active()){dispose(scene);return;}
    const box=new T.Box3().setFromObject(scene),size=box.getSize(new T.Vector3());
    const group=new T.Group();
    this.box=box;this.centre=box.getCenter(new T.Vector3());
    this.tall=size.y;
    scene.position.sub(this.centre);
    group.add(scene);
    this.size=1/(this.scale??Math.max(size.x,size.z,size.y));
    group.scale.setScalar(this.size);
    dispose(this.model);this.model=group;this.scene.add(group);this.render();
  }
  update(dims){this.dims=dims;this.render();}
  destroy(){
    this.closed=true;this.resize.disconnect();this.controls.dispose();dispose(this.model);
    this.environment.dispose();this.renderer.dispose();
  }
}

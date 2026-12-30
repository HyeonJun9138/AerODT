import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {cameraFraction,confineCamera} from './section_geometry.js';

const DEG=Math.PI/180;
const poses={
  orbit:[.97,.46,-.81],top:[0,1,-.0001],front:[1,.027,0],side:[0,.073,-1],
  section:[-.26,.16,-1],inlet:[-1.66,.354,-.727]
};
const clamp=T.MathUtils.clamp;
const keys=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE',
  'ArrowUp','ArrowLeft','ArrowDown','ArrowRight']);

// Orbit controls use an unbounded camera to preserve smooth dolly and pinch.
// The actual lens is constrained to the test chamber and widens near a wall.
export class InspectionCamera{
  constructor(canvas,invalidate,onMode){
    this.canvas=canvas;this.invalidate=invalidate;this.onMode=onMode;
    this.lens=new T.PerspectiveCamera(43,1,.003,14);
    this.nav=this.lens.clone();this.nav.position.set(1,.4,-1);
    this.delta=new T.Vector3();
    const controls=this.controls=new OrbitControls(this.nav,canvas);
    Object.assign(controls,{enableDamping:true,dampingFactor:.15,minDistance:.25,maxDistance:3.6,
      minPolarAngle:.001,maxPolarAngle:Math.PI-.001,rotateSpeed:.61,panSpeed:.62});
    controls.addEventListener('change',invalidate);
    controls.addEventListener('start',()=>{this.flight=null;this.mode('free');});
    this.motion=matchMedia('(prefers-reduced-motion: reduce)');
    this.capture=new AbortController();
    this.held=new Set();this.pointers=new Map();
    this.bindNavigation(canvas,this.capture.signal);
    this.view='orbit';this.walking=false;
  }
  mode(id){
    this.view=id;this.walking=id==='walk';this.controls.enabled=!this.walking;
    this.onMode?.(id);
  }
  // right, below: what lies over the picture there (the panel, the strip). The aircraft stands in the middle of the rest.
  resize(w,h,aircraft,{right=0,below=0}={}){
    this.lens.aspect=this.nav.aspect=w/h;this.free=Math.max(.35,1-right/w);
    this.lens.setViewOffset(w,h,right/2,below,w,h);
    this.nav.updateProjectionMatrix();this.lens.updateProjectionMatrix();
    if(!this.walking&&this.view!=='free')this.look(this.view,aircraft,false);
    this.invalidate();
  }
  fitDistance(direction,aircraft,target,id){
    const lens=this.nav;
    const basis=new T.Matrix4().lookAt(direction,new T.Vector3(),lens.up).invert();
    basis.multiply(new T.Matrix4().makeTranslation(-target.x,-target.y,-target.z));
    const yunit=Math.tan(lens.fov*DEG/2),xunit=yunit*lens.aspect*(this.free??1);
    const room=id==='inlet';
    let distance=room?1.7:.75;
    // Fit the glTF, including wheels, tail and rotor tips. The room itself
    // never participates in the fit, even when a flow layer is visible.
    if(aircraft){
      aircraft.updateWorldMatrix(true,true);
      const m=new T.Matrix4(),v=new T.Vector3();
      aircraft.traverse(obj=>{
        if(!obj.isMesh)return;
        const attr=obj.geometry.attributes.position;
        m.multiplyMatrices(basis,obj.matrixWorld);
        for(let i=0;i<attr.count;i+=2){
          v.fromBufferAttribute(attr,i).applyMatrix4(m);
          distance=Math.max(distance,v.z+Math.max(Math.abs(v.x)/((room?.58:.76)*xunit),Math.abs(v.y)/(.55*yunit)));
        }
      });
    }
    return distance;
  }
  look(id,model,animate=true){
    if(id==='walk'){
      if(this.walking)return this.look('orbit',model,animate);
      this.flight=null;
      this.mode('walk');this.lens.rotation.reorder('YXZ');
      this.lens.rotation.z=0;
      this.canvas.focus({preventScroll:true});
      this.invalidate();return;
    }
    if(!poses[id])return;
    this.resetInput();
    const {controls,nav}=this;
    if(this.walking){
      nav.position.copy(this.lens.position);
      if(nav.position.length()<.28)nav.position.set(.6,.16,-.54);
      controls.target.set(0,0,0);
    }
    this.mode(id);
    controls.enableDamping=false;controls.update();controls.enableDamping=true;
    const direction=new T.Vector3(...poses[id]).normalize();
    const target=id==='section'?new T.Vector3(-.165,-.016,0):new T.Vector3(0,id==='top'?0:-.036,0);
    const distance=id==='section'?Math.max(1.12,1.55/this.nav.aspect):this.fitDistance(direction,model,target,id);
    controls.maxDistance=Math.max(3.6,distance*1.6);
    this.flight=null;
    if(animate&&!this.motion.matches){
      const from=new T.Spherical().setFromVector3(this.delta.subVectors(nav.position,controls.target));
      const to=new T.Spherical().setFromVector3(direction);to.radius=distance;
      if(id==='top')to.theta=from.theta;
      if(from.phi<.003)from.theta=to.theta;
      to.theta=from.theta+Math.atan2(Math.sin(to.theta-from.theta),Math.cos(to.theta-from.theta));
      this.flight={elapsed:0,from,to,start:controls.target.clone(),target};
    }else{
      controls.target.copy(target);nav.position.copy(direction).multiplyScalar(distance).add(target);controls.update();
    }
    this.invalidate();
  }
  update(dt){
    if(this.walking){
      this.move(dt);return;
    }
    const {nav,lens,controls,flight}=this;
    if(flight){
      flight.elapsed+=dt;
      const t=Math.min(1,flight.elapsed/.62),s=t*t*(3-2*t);
      const mix=k=>T.MathUtils.lerp(flight.from[k],flight.to[k],s);
      controls.target.lerpVectors(flight.start,flight.target,s);
      nav.position.setFromSphericalCoords(mix('radius'),mix('phi'),mix('theta')).add(controls.target);
      if(t===1)this.flight=null;
      this.invalidate();
    }
    const target=controls.target;
    target.clampLength(0,.39);
    controls.update();
    const ratio=cameraFraction(target,nav.position);
    lens.position.copy(target).lerp(nav.position,ratio);
    lens.quaternion.copy(nav.quaternion);
    const fov=Math.min(103,2*Math.atan(Math.tan(nav.fov*DEG/2)/Math.max(.01,ratio))/DEG);
    if(Math.abs(lens.fov-fov)>.0001){lens.fov=fov;lens.updateProjectionMatrix();}
  }

  bindNavigation(canvas,signal){
    const on=(type,handler,opts={})=>canvas.addEventListener(type,handler,{signal,...opts});
    canvas.tabIndex=0;
    on('keydown',e=>{
      if(!this.walking||!keys.has(e.code)||e.ctrlKey||e.altKey||e.metaKey)return;
      e.preventDefault();e.stopPropagation();this.held.add(e.code);
    });
    on('keyup',e=>this.held.delete(e.code));
    on('blur',()=>this.resetInput());
    on('pointerdown',e=>{
      if(!this.walking)return;
      this.canvas.focus({preventScroll:true});
      canvas.setPointerCapture(e.pointerId);
      const move=e.button===2||(e.pointerType!=='mouse'&&e.clientX-canvas.getBoundingClientRect().left<canvas.clientWidth*.38);
      this.pointers.set(e.pointerId,{move,x:e.clientX,y:e.clientY,dx:0,dy:0});
    });
    on('pointermove',e=>{
      const pointer=this.pointers.get(e.pointerId);
      if(!this.walking||!pointer)return;
      const dx=e.clientX-pointer.x,dy=e.clientY-pointer.y;
      if(pointer.move){
        pointer.dx=clamp(dx/65,-1,1);pointer.dy=clamp(dy/65,-1,1);
      }else{
        const k=1.55/Math.max(300,canvas.clientHeight);
        this.lens.rotation.y-=dx*k;
        this.lens.rotation.x=clamp(this.lens.rotation.x-dy*k,-1.56,1.56);
        pointer.x=e.clientX;pointer.y=e.clientY;
        this.invalidate();
      }
    });
    for(const type of ['pointerup','lostpointercapture','pointercancel'])on(type,e=>this.pointers.delete(e.pointerId));
    on('wheel',e=>{
      if(!this.walking)return;
      e.preventDefault();
      this.lens.translateZ(clamp(e.deltaY*.001,-.18,.18));confineCamera(this.lens.position);this.invalidate();
    },{passive:false});
    on('contextmenu',e=>{if(this.walking)e.preventDefault();});
  }
  move(dt){
    const held=(a,b)=>Number(this.held.has(a)||this.held.has(b));
    const step=this.delta.set(held('KeyD','ArrowRight')-held('KeyA','ArrowLeft'),
      held('KeyE')-held('KeyQ'),held('KeyS','ArrowDown')-held('KeyW','ArrowUp'));
    for(const p of this.pointers.values())if(p.move){step.x+=p.dx;step.z+=p.dy;}
    if(!step.lengthSq())return;
    const lens=this.lens;
    step.clampLength(0,1).multiplyScalar(dt*.72);
    lens.translateX(step.x);lens.translateZ(step.z);lens.position.y+=step.y;
    confineCamera(lens.position);this.invalidate();
  }
  resetInput(){this.held.clear();this.pointers.clear();}
  dispose(){this.resetInput();this.capture.abort();this.controls.dispose();}
}

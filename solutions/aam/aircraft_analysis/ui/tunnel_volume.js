import {Matrix4} from 'three';
import {probeVolume} from './volume_pressure.js';
import {analysisGeometry} from './surface_sections.js';
import {VolumeSolver} from './volume_solver.js';

// Only the tunnel owns these scratch fields. No read or write of flight
// states. Returning from the section camera resumes the previous fluid.
export class TunnelVolume{
  constructor(renderer,aircraft,invalidate){
    this.renderer=renderer;this.aircraft=aircraft;this.invalidate=invalidate;
    this.supported=renderer.extensions.has('EXT_color_buffer_float')&&
      !!renderer.readRenderTargetPixelsAsync&&typeof Worker==='function';
    const gl=renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info');
    const fast=debug&&/RTX (?:4090|50[89]0)/.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL));
    this.resolution=fast?128:navigator.hardwareConcurrency>=12?96:navigator.hardwareConcurrency>=8?72:48;
    this.pressure=true;
    this.rotation=new Matrix4();
    this.enabled=this.supported&&navigator.hardwareConcurrency>=4&&
      !/Android|iPhone|iPad/i.test(navigator.userAgent);
  }
  get painted(){return !!(this.active&&this.pressure);}
  choose(n){
    if(!this.supported||![0,48,72,96,128].includes(n))return;
    this.clear();this.enabled=n>0;
    if(n)this.resolution=n;
    this.invalidate();
  }
  async probe(surface,camera,x,y){
    const solver=this.solver;
    try{
      const hit=await probeVolume(solver,surface,camera,x,y);
      if(solver===this.solver&&this.painted)surface.probe?.(hit);
    }catch{if(solver===this.solver)surface.probe?.(null);}
  }
  get steps(){return this.solver?.steps??0;}
  get seconds(){return this.solver?.seconds??0;}
  get readings(){return this.active?this.solver?.readings:null;}
  get range(){return this.solver?.u.rangePa.value??0;}
  fail(e){
    this.clear();this.supported=false;this.enabled=false;
    console.warn('3D flow unavailable',e.message);
    this.invalidate();
  }
  prepare(stage){
    const {surface,stats,d}=stage;
    const worker=this.worker=new Worker(new URL('./volume_worker.js',import.meta.url),{type:'module'});
    worker.onerror=e=>{if(worker===this.worker)this.fail(e);};
    worker.onmessage=async({data})=>{
      worker.terminate();
      if(this.worker!==worker)return;
      try{
        const solver=this.solver=new VolumeSolver(this.renderer,data.grid,data);
        await solver.prepare(stage.scene);
        if(this.worker!==worker||solver.disposed)return;
        this.worker=null;
        this.aircraft.add(solver.group);
        solver.group.scale.setScalar(stats.geometry.extent_m);
        this.invalidate();
      }catch(e){if(this.worker===worker)this.fail(e);}
    };
    const meshes=surface.records.map(({shape:{pos,idx,role}})=>({pos,idx,role}));
    const {extent_m,motors}=stats.geometry;
    worker.postMessage({n:this.resolution,meshes,wing:analysisGeometry(d,stats.geometry).wing,
      geometry:{extent_m,motors},diameter:d.diameter_m});
  }
  advance(stage,dt,result,field){
    this.active=false;
    if(this.solver)this.solver.group.visible=false;
    if(!this.enabled||!stage.testing||!stage.showFlow||stage.navigation.view==='section'||
      stage.replay||!result||result.failed||!stage.surface.records.length)return false;
    try{
      if(!this.worker&&!this.solver)this.prepare(stage);
      if(this.worker)return false;
      this.solver.advance(dt,stage.stats,result,field,stage.rake,stage.smoke,stage.d,this.pressure);
      this.solver.u.bodyRotation.value.setFromMatrix4(this.rotation.makeRotationFromQuaternion(this.aircraft.quaternion)).transpose();
      return this.active=true;
    }catch(e){this.fail(e);return false;}
  }
  clear(){
    this.worker?.terminate();this.worker=null;
    this.solver?.dispose();this.solver=null;this.active=false;
  }
}

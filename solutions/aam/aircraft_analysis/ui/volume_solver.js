import * as T from 'three';
import {FlowBudget,FlowTimer} from './volume_budget.js';
import {volumePressure} from './volume_pressure.js';
import {volumeInputs,volumeReadings} from './volume_grid.js';
import {gridShader,maxDisks,samples,sweepWeights,initialise,predict,correct,divergence,jacobi,project,measure,soften,softenAgain,pressureRange} from './volume_projection.js';
import {seedPlan,parcels,history,transport,ribbons,ink,cores,mist} from './volume_trails.js';

const screen=`void main(){gl_Position=vec4(position.xy,0.,1.);}`;
const modes=['overview','body','wing','tail','rotor','front','all','boom'];
// Pressure sweeps per step. The first two steps start from no pressure.
const sweeps=sweepWeights(10),firstSweeps=sweepWeights(26);

// No 3D texture is read back. All time levels and tracer paths live on
// the device. Only the two sets of pressure taps and disk means leave it.
export class VolumeSolver{
  constructor(renderer,grid,{mask,probes}){
    this.renderer=renderer;this.grid=grid;this.group=new T.Group();
    this.resources=[];this.steps=0;this.seconds=0;this.lastSample=-1;
    this.budget=new FlowBudget();this.timer=new FlowTimer(renderer.getContext());
    this.passes=0;this.rate=0;this.wall=0;this.integrated=0;
    this.substep=()=>this.step();
    const {width,height}=grid;
    const own=item=>{this.resources.push(item);return item;};
    const target=(w=width,h=height,type=T.HalfFloatType)=>{
      const filter=type===T.FloatType?T.NearestFilter:T.LinearFilter;
      return own(new T.WebGLRenderTarget(w,h,{type,minFilter:filter,magFilter:filter,
        depthBuffer:false,stencilBuffer:false,generateMipmaps:false}));
    };
    this.state=target();this.next=target();this.predictor=target();this.interim=target();
    this.poisson=target();this.other=target();
    // Pressure for the paint and the probe, renewed once a frame.
    this.surface=target();
    this.loads=target(maxDisks+2,1,T.FloatType);this.previous=target(maxDisks+2,1,T.FloatType);
    // Parcel positions need more than the 11 bits of a half float. A step
    // moves a parcel by less than one stored increment of its position.
    this.paths=target(parcels,history,T.FloatType);this.old=target(parcels,history,T.FloatType);
    const emitters=own(new T.DataTexture(new Float32Array(parcels*2),parcels,1,T.RGFormat,T.FloatType));
    const hull=own(new T.DataTexture(mask,width,height,T.RedFormat));
    hull.needsUpdate=true;
    const picks=new Float32Array(samples*2*4);
    const counts=probes.map((row,k)=>{
      const n=Math.min(samples,row.length);
      for(let i=0;i<n;i++)picks.set(row[Math.floor((i+.5)*row.length/n)],(k*samples+i)*4);
      return n;
    });
    const taps=own(new T.DataTexture(picks,samples,2,T.RGBAFormat,T.FloatType));
    taps.needsUpdate=true;
    const list=()=>Array.from({length:maxDisks},()=>new T.Vector4());
    const entries={velocity:null,provisional:null,poisson:null,predictor:null,lastLoads:null,
      taps,hull,trails:null,loads:null,tapCount:new Int32Array(counts),
      wind:new T.Vector3(),deck:new T.Vector4(),rho:1,feedback:false,shaftFactor:1,settle:1,
      hub:list(),axis:list(),rated:list(),emitters,diskCount:0,stepH:1,
      pressureUnit:1,reusePressure:0,sweep:new T.Vector2(),speedCap:1,screenY:1,pixelRatio:1,relax:0,rake:0,
      frameSeed:0,smoke:false,qScale:1,rough:null,surface:this.surface.texture,
      // A finer grid takes shorter steps. Keep a pathline about as long
      // against the aircraft by storing a point every few steps.
      stride:Math.max(1,Math.round(grid.n/48)),shift:true};
    const uniforms=this.u=Object.fromEntries(Object.entries(entries).map(([k,value])=>[k,{value}]));
    this.skin=own(volumePressure(grid,uniforms));
    const header=gridShader(grid);
    this.camera=new T.Camera();
    const square=own(new T.PlaneGeometry(2,2));
    this.stages={};
    for(const [name,fragment] of Object.entries({initialise,predict,correct,divergence,jacobi,project,measure,transport,soften,softenAgain})){
      const shader=own(new T.ShaderMaterial({uniforms,vertexShader:screen,fragmentShader:header+fragment,
        depthWrite:false,depthTest:false,toneMapped:false}));
      const mesh=new T.Mesh(square,shader);
      mesh.frustumCulled=false;
      this.stages[name]=mesh;
    }
    const draw=(geometry,n,vertex,fragment,Kind)=>{
      own(geometry);
      // Coordinates are generated from gl_VertexID. Three still requires
      // a finite object extent for transparent draw sorting.
      geometry.setAttribute('position',new T.BufferAttribute(new Uint8Array(n),1));
      geometry.boundingSphere=new T.Sphere(new T.Vector3(),1.6);
      const shader=own(new T.ShaderMaterial({uniforms,vertexShader:header+vertex,fragmentShader:fragment,
        transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,toneMapped:false}));
      const obj=new Kind(geometry,shader);
      obj.frustumCulled=false;obj.renderOrder=1;this.group.add(obj);
      return obj;
    };
    const strokes=new T.InstancedBufferGeometry();
    strokes.instanceCount=parcels;
    this.lines=draw(strokes,6*(history-1),ribbons,ink,T.Mesh);
    this.cloud=draw(new T.BufferGeometry(),width*height,cores,mist,T.Points);
    this.cloud.renderOrder=0;
    this.group.visible=false;
  }
  async prepare(scene){
    const {renderer}=this;
    const compute=new T.Scene(),draw=new T.Scene();
    compute.add(...Object.values(this.stages));
    draw.add(this.group,new T.Mesh(this.stages.project.geometry,this.skin));
    // A pass to a linear floating-point framebuffer compiles a different
    // program from a draw to the sRGB canvas. Start both asynchronously
    // and restore the canvas synchronously before the next browser frame.
    const target=renderer.getRenderTarget();
    let ready;
    try{
      renderer.setRenderTarget(this.paths);
      ready=renderer.compileAsync(compute,this.camera);
    }finally{renderer.setRenderTarget(target);}
    await Promise.all([ready,renderer.compileAsync(draw,this.camera,scene??draw)]);
    compute.clear();draw.clear();
    if(!this.disposed)renderer.initTexture(this.u.hull.value);
  }
  run(name,target){
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.stages[name],this.camera);
  }
  update(stats,result,field,design){
    const cfg=this.inputs=volumeInputs(this.grid,stats,result,field,design);
    const {wind,drives,h,dt,rho,shaftFactor,alpha,floor,feedback,limit}=cfg;
    if(drives.length>maxDisks)throw Error('Unsupported drive count');
    const {u,grid}=this;
    u.wind.value.fromArray(wind);u.rho.value=rho;u.stepH.value=dt/h;u.pressureUnit.value=rho*h/dt;
    u.feedback.value=feedback;u.shaftFactor.value=shaftFactor;
    u.deck.value.set(Math.sin(alpha),Math.cos(alpha),0,-grid.n*floor);
    u.speedCap.value=limit;u.diskCount.value=drives.length;
    u.qScale.value=(.037*limit)**2;
    u.rangePa.value=pressureRange(Math.max(.5*rho*wind.reduce((s,v)=>s+v*v,0),...drives.map(d=>d.pressure)));
    // Tap means restart when the rows move to other slots of the load texture.
    if(drives.length!==this.slots){this.slots=drives.length;this.fresh=true;}
    drives.forEach(({position,axis,radius,spin,pressure,vi,axial,edge},j)=>{
      const c=grid.origin;
      u.hub.value[j].set(c[0]-.5+position[0]*grid.n,c[1]-.5+position[1]*grid.n,c[2]-.5+position[2]*grid.n,radius*grid.n);
      u.axis.value[j].set(...axis,spin);u.rated.value[j].set(pressure,vi,axial,edge);
    });
    this.lastField=field;this.lastResult=result;this.lastStats=stats;
  }
  step(){
    const {u,inputs}=this;
    u.velocity.value=this.state.texture;
    u.lastLoads.value=this.previous.texture;
    u.relax.value=1-Math.exp(-inputs.dt*Math.max(1,inputs.limit*.48)/(inputs.span*.15));
    // Average the pressure taps over about three passes of the air along the aircraft.
    u.settle.value=this.fresh?1:1-Math.exp(-inputs.dt*inputs.limit/(5.7*inputs.span));
    this.fresh=false;
    u.reusePressure.value=this.steps?Math.min(1.5,.976*this.unit/u.pressureUnit.value):0;
    this.unit=u.pressureUnit.value;
    this.run('measure',this.loads);
    u.loads.value=this.loads.texture;
    this.run('predict',this.predictor);
    u.predictor.value=this.predictor.texture;
    this.run('correct',this.interim);
    u.provisional.value=this.interim.texture;
    this.run('divergence',this.poisson);
    for(const [carry,gain] of this.steps<2?firstSweeps:sweeps){
      u.sweep.value.set(carry,gain);
      u.poisson.value=this.poisson.texture;
      this.run('jacobi',this.other);
      [this.poisson,this.other]=[this.other,this.poisson];
    }
    u.poisson.value=this.poisson.texture;
    this.run('project',this.next);
    [this.state,this.next]=[this.next,this.state];
    [this.previous,this.loads]=[this.loads,this.previous];
    u.velocity.value=this.state.texture;
    u.frameSeed.value=this.steps%8192;
    u.shift.value=this.steps%u.stride.value===0;
    u.trails.value=this.old.texture;
    this.run('transport',this.paths);
    [this.paths,this.old]=[this.old,this.paths];
    u.trails.value=this.old.texture;
    this.steps++;this.seconds+=inputs.dt;
  }
  sample(){
    if(this.reading)return;
    this.lastSample=performance.now();
    const cfg=this.inputs,slots=cfg.drives.length+2;
    this.reading=true;
    this.renderer.readRenderTargetPixelsAsync(this.previous,0,0,slots,1,new Float32Array(slots*4))
      .then(pixels=>{
        if(!this.disposed&&pixels.every(Number.isFinite)&&cfg.drives.length===this.inputs.drives.length)
          this.readings=volumeReadings(cfg,pixels);
      }).catch(()=>{this.readings=null;}).finally(()=>{this.reading=false;});
  }
  advance(dt,stats,result,field,rake,smoke,design,paint){
    const {u,renderer}=this;
    if(field!==this.lastField||result!==this.lastResult||stats!==this.lastStats)this.update(stats,result,field,design);
    const r=modes.indexOf(rake);
    this.cloud.visible=r===0||r===6;
    this.group.visible=true;
    u.smoke.value=smoke;u.screenY.value=renderer.domElement.height;u.pixelRatio.value=renderer.getPixelRatio();
    const previous=renderer.getRenderTarget(),clear=renderer.autoClear;
    try{
      renderer.autoClear=false;
      if(!this.steps){
        for(const r of this.resources)if(r.isWebGLRenderTarget)renderer.initRenderTarget(r);
        this.run('initialise',this.state);
      }
      const drives=this.inputs.parked&&rake!=='rotor'&&rake!=='boom'?[]:this.inputs.drives;
      if(!this.steps||r!==u.rake.value||drives.length!==this.emitCount){
        const plan=seedPlan(rake,drives);
        this.kinds=[...new Set(plan.map(pair=>pair[0]))].sort();
        this.emitCount=drives.length;
        const seeds=u.emitters.value;
        plan.forEach((pair,i)=>seeds.image.data.set(pair,i*2));
        this.lines.geometry.instanceCount=plan.length;
        seeds.needsUpdate=true;
        u.rake.value=r;
        renderer.setRenderTarget(this.old);
        const color=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha();
        renderer.setClearColor(0,0);renderer.clear(true,false,false);renderer.setClearColor(color,alpha);
      }
      const planned=this.budget.plan(dt,this.inputs.dt);
      this.timer.begin(this.budget,planned);
      try{
        this.passes=this.budget.submit(planned,this.substep);
      }finally{this.timer.end(this.passes);}
      if(paint){
        // Between steps the predictor target is free to hold the first pass.
        this.run('soften',this.predictor);
        u.rough.value=this.predictor.texture;
        this.run('softenAgain',this.surface);
      }
      const now=performance.now();
      if(this.lastFrame&&now-this.lastFrame<250){
        this.wall+=(now-this.lastFrame)*.001;
        this.integrated+=this.passes*this.inputs.dt;
        if(this.wall>=.65){
          this.rate=this.integrated/this.wall;
          this.wall=0;this.integrated=0;
        }
      }else{
        this.wall=0;this.integrated=0;this.rate=0;
      }
      this.lastFrame=now;
      if(performance.now()-this.lastSample>130)this.sample();
    }finally{
      renderer.autoClear=clear;renderer.setRenderTarget(previous);
    }
  }
  dispose(){
    if(this.disposed)return;
    this.disposed=true;this.group.removeFromParent();this.timer.dispose();
    for(const item of this.resources)item.dispose();
  }
}

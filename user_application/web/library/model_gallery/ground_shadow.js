// The soft shadow on the studio floor (2026-12-17, "그림자쪽이 떨리는데"). The floor's shadow is light on the floor:
// it does not depend on where the eye stands. So it is gathered into the floor's own picture, from the same spread of
// key-light positions the view gathers its other soft edges from (model_stage.js lightAt), and laid on the floor from
// there. Before, the view gathered it with everything else: every turn of the view began it again from one hard
// shadow, and under a low sun (the sunset look, 9 degrees) the light's width changes a shadow's length by half, so the
// first samples showed several shadows of different lengths over each other for about a second and a half.
//
// Turning the view never starts the floor's gathering again. A change of the model's pose, of the light or of the model
// does: the floor keeps the last finished picture until the new one is done (a few frames), and while the pose keeps
// changing (the turntable, spinning rotors, a slider being dragged) it shows the shadow of the light's middle, as the
// view did. A still and a film gather it whole before they draw (settle, bake).
const BAKE_LAYER=7;
// `size` the longest side of the floor's picture, `samples` the key-light positions it gathers (the view gathers 48),
// `perFrame` how many of them one frame of the live view draws (a finished floor about eight frames after a change).
export const GROUND_BUDGET=Object.freeze({
  desktop:Object.freeze({size:2048,samples:64,perFrame:8}),
  handheld:Object.freeze({size:1024,samples:24,perFrame:4}),
});
const DEG=Math.PI/180;
const VERTEX='varying vec2 vUv;varying vec2 vPlane;void main(){vUv=uv;vec4 world=modelMatrix*vec4(position,1.0);vPlane=world.xz;gl_Position=projectionMatrix*viewMatrix*world;}';
// Black, as the shadow material draws it; faded over the picture's last 2 % so its edge is never seen, and kept inside
// the floor's own round (`reach`), as the shadow material on the floor disc was.
const FRAGMENT='uniform sampler2D map;uniform float opacity;uniform float reach;varying vec2 vUv;varying vec2 vPlane;'+
  'void main(){vec2 edge=min(vUv,1.0-vUv);float fade=smoothstep(0.0,0.02,min(edge.x,edge.y))*step(length(vPlane),reach);'+
  'gl_FragColor=vec4(0.0,0.0,0.0,opacity*fade*texture2D(map,vUv).a);}';

export class GroundShadow{
  // The budget is GROUND_BUDGET's.
  constructor(THREE,renderer,scene,keyLight,{size,samples,perFrame}){
    Object.assign(this,{THREE,renderer,scene,keyLight,size,total:samples,perFrame});
    // The bake draws the floor plane from above with a camera that sees only that plane and the key light. three.js
    // picks a shadow's casters by the drawing camera's layers, not the light's: so the light's shadow is drawn first
    // by a camera on the ordinary layer that looks at nothing (`casters`, into a one-pixel picture), and the plane is
    // then drawn with that shadow as it is.
    keyLight.layers.enable(BAKE_LAYER);
    this.camera=new THREE.OrthographicCamera(-1,1,1,-1,.1,10);this.camera.layers.set(BAKE_LAYER);
    this.casters=new THREE.PerspectiveCamera(1,1,.1,1);this.casters.position.set(0,-1e9,0);this.casters.lookAt(0,-2e9,0);
    this.casters.updateMatrixWorld(true);
    this.nowhere=new THREE.WebGLRenderTarget(1,1);
    const geometry=new THREE.PlaneGeometry(1,1);
    // Each sample adds its share of shadow (1 - light) to the picture: after all of them it holds their average.
    this.plane=new THREE.Mesh(geometry,new THREE.ShadowMaterial({color:0x000000,transparent:true,depthTest:false,depthWrite:false,
      blending:THREE.CustomBlending,blendEquation:THREE.AddEquation,blendSrc:THREE.OneFactor,blendDst:THREE.OneFactor,
      blendEquationAlpha:THREE.AddEquation,blendSrcAlpha:THREE.OneFactor,blendDstAlpha:THREE.OneFactor}));
    this.plane.receiveShadow=true;this.plane.layers.set(BAKE_LAYER);this.plane.matrixAutoUpdate=false;this.plane.frustumCulled=false;
    scene.add(this.plane);
    // What the view sees: the finished picture on the floor.
    this.mesh=new THREE.Mesh(geometry,new THREE.ShaderMaterial({transparent:true,depthWrite:false,
      uniforms:{map:{value:null},opacity:{value:.5},reach:{value:1e9}},vertexShader:VERTEX,fragmentShader:FRAGMENT}));
    this.mesh.matrixAutoUpdate=false;this.mesh.frustumCulled=false;
    // Two pictures: the one on the floor and the one being gathered, each with the floor rectangle it covers.
    this.targets=[0,1].map(()=>new THREE.WebGLRenderTarget(2,2,{type:THREE.HalfFloatType,depthBuffer:false}));
    this.rectangles=[0,1].map(()=>new THREE.Matrix4());
    this.shown=-1;this.next=-1;this.wanted=true;this.frameNo=0;this.lastWanted=-10;
    this.counts={gatherings:0,quick:0,samples:0};
  }
  get building(){return this.shown===0?1:0;}
  // Something that throws the shadow, or the light, changed.
  stale(){this.wanted=true;}
  // A new model: the last one's shadow is not shown under it.
  reset(){this.shown=-1;this.next=-1;this.wanted=true;this.mesh.material.uniforms.map.value=null;}
  setOpacity(value){this.mesh.material.uniforms.opacity.value=value;}
  setReach(value){this.mesh.material.uniforms.reach.value=value;}
  // One frame of the live view. Says whether the floor's picture changed (the view gathers again) and whether a
  // gathering is under way (the view keeps its first sample until the floor is done).
  frame(stage){
    this.frameNo+=1;
    if(!this.mesh.visible||!stage.model)return {changed:false,busy:false};
    let changed=false;
    if(this.wanted){
      this.wanted=false;
      const moving=this.lastWanted===this.frameNo-1;this.lastWanted=this.frameNo;
      if(moving||this.shown<0){
        // Still changing (or nothing shown yet): the light's middle at once, the whole gathering once it rests.
        this.gather(stage,0,1,1);this.show();this.counts.quick+=1;
        this.next=0;return {changed:true,busy:true};
      }
      this.next=0;
    }
    if(this.next>=0&&this.lastWanted<this.frameNo){
      const count=Math.min(this.perFrame,this.total-this.next);
      this.gather(stage,this.next,count,1/this.total);this.next+=count;
      if(this.next>=this.total){this.show();this.next=-1;this.counts.gatherings+=1;changed=true;}
    }
    return {changed,busy:this.next>=0};
  }
  // Gather the whole picture now (a still, the first frame of a film). `pose(index)` may set the model for each
  // light position (a film's turntable and rotors within its frame).
  settle(stage,{pose=null,samples=this.total}={}){
    if(!this.mesh.visible||!stage.model)return;
    if(!pose&&!this.wanted&&this.next<0&&this.shown>=0)return;
    this.wanted=false;
    for(let index=0;index<samples;index++){pose?.(index,samples);this.gather(stage,index,1,1/samples);}
    this.show();this.next=-1;this.counts.gatherings+=1;
  }
  // Draw light positions [from, from+count) into the building picture (cleared at 0), each adding `share` of its
  // shadow.
  gather(stage,from,count,share){
    const {renderer,keyLight}=this,target=this.targets[this.building];
    if(from===0)this.place(stage,target,this.rectangles[this.building]);
    const autoClear=renderer.autoClear,before=renderer.getRenderTarget(),clear=renderer.getClearColor(new this.THREE.Color()),alpha=renderer.getClearAlpha();
    const home=keyLight.position.clone();
    renderer.autoClear=false;
    renderer.setRenderTarget(target);
    try{
      if(from===0){renderer.setClearColor(0x000000,0);renderer.clear(true,false,false);}
      this.plane.material.opacity=share;
      const shadows=renderer.shadowMap,auto=shadows.autoUpdate;
      try{
        for(let index=from;index<from+count;index++){
          stage.lightAt(index,keyLight.position);keyLight.updateMatrixWorld();
          shadows.autoUpdate=true;renderer.setRenderTarget(this.nowhere);renderer.render(this.scene,this.casters);
          shadows.autoUpdate=false;shadows.needsUpdate=false;
          renderer.setRenderTarget(target);renderer.render(this.scene,this.camera);this.counts.samples+=1;
        }
      }finally{shadows.autoUpdate=auto;}
    }finally{
      keyLight.position.copy(home);keyLight.updateMatrixWorld();
      renderer.setRenderTarget(before);renderer.setClearColor(clear,alpha);renderer.autoClear=autoClear;
    }
  }
  show(){
    const index=this.building,target=this.targets[index];
    this.shown=index;
    this.mesh.matrix.copy(this.rectangles[index]);this.mesh.matrixWorldNeedsUpdate=true;
    this.mesh.material.uniforms.map.value=target.texture;
  }
  // The floor's rectangle for the light as it is: from a little behind the model to past the farthest tip of its
  // shadow under the lowest edge of the light, and as wide as the light's width spreads it.
  place(stage,target,rectangle){
    const {THREE}=this,sun=stage.sun,R=stage.radius,flat=Math.hypot(sun.x,sun.z);
    const elevation=Math.atan2(sun.y,flat),spread=Math.atan(.11*Math.max(stage.settings.softness,0));
    const low=Math.max(elevation-spread,2*DEG),reach=this.mesh.material.uniforms.reach.value;
    const along=flat>1e-6?new THREE.Vector3(-sun.x/flat,0,-sun.z/flat):new THREE.Vector3(1,0,0);
    const across=new THREE.Vector3(-along.z,0,along.x);
    const margin=R*1.3,top=Math.max(stage.modelSize.y,R*.1);
    // A shadow is only cast inside the light's own shadow box (model_stage.js applyScale: 1.25 radii across).
    const tip=Math.min(top/Math.tan(low),R*1.25/Math.sin(low)+R,reach);
    const side=Math.min(tip*Math.tan(spread)/Math.max(Math.cos(elevation),.2),reach);
    const half={along:margin+tip/2,across:margin+side},y=R*.0006;
    const centre=along.clone().multiplyScalar(tip/2);centre.y=y;
    // The picture's texels: as many as `size` along its longer side, never finer than a five-hundredth of the radius.
    const perMetre=Math.min(this.size/(2*Math.max(half.along,half.across)),500/R);
    const width=Math.max(64,Math.ceil(2*half.across*perMetre/32)*32),height=Math.max(64,Math.ceil(2*half.along*perMetre/32)*32);
    if(target.width!==width||target.height!==height)target.setSize(width,height);
    const matrix=rectangle.makeBasis(across.clone().multiplyScalar(2*half.across),along.clone().multiplyScalar(2*half.along),new THREE.Vector3(0,1,0));
    matrix.setPosition(centre);
    this.plane.matrix.copy(matrix);this.plane.matrixWorldNeedsUpdate=true;this.plane.updateMatrixWorld(true);
    const camera=this.camera;
    Object.assign(camera,{left:-half.across,right:half.across,top:half.along,bottom:-half.along,near:R*.5,far:R*1.5});
    camera.up.copy(along);camera.position.set(centre.x,y+R,centre.z);camera.lookAt(centre.x,y,centre.z);
    camera.updateProjectionMatrix();camera.updateMatrixWorld(true);
  }
  dispose(){
    this.scene.remove(this.plane);this.plane.material.dispose();this.mesh.material.dispose();this.plane.geometry.dispose();
    for(const target of [...this.targets,this.nowhere])target.dispose();
  }
}

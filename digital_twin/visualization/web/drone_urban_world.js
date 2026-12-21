import * as T from 'three';
import {CameraRigPanorama,DistantSceneryCamera} from './camera_rig_panorama.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {CAMERA_ORDER} from './drone_camera_rig.js';
import {lensFaceBounds} from './fisheye_cube_bounds.js';
import {separateOpticalPasses} from './optical_material_passes.js';

const ASSETS = '/visual-assets/';
const maskColors = [0x000000, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00]; // background, person, object, bird, tree
export const conditions = ['day', 'overcast', 'dusk'];
const box = () => new T.BoxGeometry(1,1,1);
function randomSource(seed) {
  let n = seed >>> 0;
  return () => {n = (Math.imul(n,1664525) + 1013904223) >>> 0; return n/4294967296;};
}
let people;
export function loadPeople() {
  people ??= Promise.all(['01','02','03'].map(async id => {
    const {scene,animations}=await new GLTFLoader().loadAsync(ASSETS+'people/civilian/aerodt_person_'+id+'/model.glb');
    scene.animations=animations;
    return scene;
  }))
    .catch(error => {people = null; throw error;});
  return people;
}

export class UrbanWorld {
  static async create(seed, condition) { return new UrbanWorld(seed, condition, await loadPeople()); }
  constructor(seed, condition, models) {
    const rng = randomSource(seed), range = (lo,hi) => lo+(hi-lo)*rng();
    this.scene = new T.Scene();
    const sky = {day:0x9ccbea,overcast:0xb9c4cb,dusk:0xc29891}[condition];
    this.sky = new T.Color(sky);
    this.scene.background = this.sky;
    this.fog = new T.FogExp2(sky,condition === 'overcast' ? .009 : .004);
    this.scene.fog = this.fog;
    this.scene.add(new T.HemisphereLight(condition==='dusk'?0xffcfb0:0xfffafa,0x979994,condition==='dusk'?1.0:1.7));
    const sun = new T.DirectionalLight(condition==='dusk'?0xffb889:0xfff1d8,condition==='overcast'?.65:2);
    sun.position.set(range(-8,8),8,4); this.scene.add(sun);
    this.geometry = new Set(); this.materials = new Set(); this.motion = []; this.surfaces = [];
    const geom = g => {this.geometry.add(g); return g;};
    const unit=geom(box()), leaf=geom(new T.IcosahedronGeometry(1,1)), round=geom(new T.SphereGeometry(1,12,8));
    const trunk=geom(new T.CylinderGeometry(.75,1,1,10)), cone=geom(new T.ConeGeometry(1,1,20));
    const material = color => {const m=new T.MeshStandardMaterial({color,roughness:.86});this.materials.add(m);return m;};
    const part=(parent,shape,color,pos,size,label=0)=>{
      const m=new T.Mesh(shape,material(color)); m.position.set(...pos);m.scale.set(...size);
      parent.add(m);this.surfaces.push([m,m.material,label]);return m;
    };
    // Static architectural boxes share one draw call, including windows, kerbs and road markings.
    const blocks=[];
    const block=(pos,size,color)=>blocks.push({pos,size,color});
    block([0,-.14,0],[280,.25,280],0x636b64);
    block([0,-.015,0],[10,.04,220],0x494c50);
    for(const side of [-1,1]){
      block([side*7,.045,0],[4,.10,220],0xbcb3a4);
      block([side*5,.085,0],[.22,.16,220],0xd1cbbb);
      for(let z=-90;z<94;z+=10){
        const h=range(6,24), w=range(7.3,10.5), depth=range(7.4,9.8), x=side*(10+w/2);
        const colors=[0xc2b2a2,0xa7aba5,0xa68b7c,0xc7c7bb,0x899a9f];
        block([x,h/2,z],[w,h,depth],colors[Math.floor(rng()*colors.length)]);
        block([x,h+.10,z],[w+.25,.2,depth+.25],0x62676a);
        for(let y=2;y<h-1;y+=2.6)for(let dz=-depth*.32;dz<depth*.4;dz+=2.15)
          block([x-side*(w/2+.04),y,z+dz],[.09,1.35,1.4],rng()<.2?0xb7b7a7:0x475e68);
        block([x-side*(w/2+.45),2.3,z],[.94,.16,depth*.63],colors[Math.floor(rng()*colors.length)]);
      }
    }
    for(let z=-95;z<=95;z+=7)block([0,.014,z],[.1,.015,3],0xf0db9c);
    for(let z=-60;z<80;z+=27)for(let x=-4;x<=4;x+=1.15)block([x,.024,z],[.61,.018,2.4],0xf3eee0);
    const city=new T.InstancedMesh(unit,material(0xffffff),blocks.length);
    const trs=new T.Object3D();
    blocks.forEach(({pos,size,color},i)=>{trs.position.set(...pos);trs.scale.set(...size);trs.updateMatrix();city.setMatrixAt(i,trs.matrix);city.setColorAt(i,new T.Color(color));});
    this.scene.add(city); this.surfaces.push([city,city.material,0]);this.city=city;
    const group=(x,y,z)=>{const g=new T.Group();g.position.set(x,y,z);this.scene.add(g);return g;};
    const green=[0x4b7344,0x57774a,0x648632,0x827637];
    for(let z=-35;z<39;z+=5.6) {
      const side=rng()<.5?-1:1, jitter=range(-2,2);
      const tree=group(-side*range(5.5,8),.1,z+jitter),h=range(2.5,5.4);
      part(tree,trunk,0x76553e,[0,h*.32,0],[.15,h*.64,.15],4);
      for(let k=0;k<4;k++)part(tree,leaf,green[Math.floor(rng()*4)],[range(-.6,.6),h*(.67+k*.07),range(-.5,.5)],[h*.26,h*.27,h*.23],4);
      const p=cloneRig(models[Math.floor(rng()*models.length)]);p.scale.multiplyScalar(range(.88,1.12));
      const pg=group(side*range(3.6,7.3),.10,z+range(-2,2));pg.add(p);
      p.traverse(m=>{if(m.isMesh)this.surfaces.push([m,m.material,1]);});
      const px=pg.position.x,pz=pg.position.z,phase=range(0,6);
      this.motion.push(t=>{pg.position.x=px+.7*Math.sin(t*.27+phase);pg.position.z=pz+2.1*Math.sin(t*.45+phase);pg.rotation.y=Math.atan2(.189*Math.cos(t*.27+phase),.945*Math.cos(t*.45+phase));});
      const prop=group(side*range(1.7,5.8),.08,z+range(-2.5,2.5));
      prop.rotation.y=range(-1,1);prop.scale.setScalar(range(.8,1.35));
      if(rng()<.5){
        part(prop,unit,0x373839,[0,.045,0],[.56,.09,.56],2);
        part(prop,cone,0xde6d22,[0,.52,0],[.27,.9,.27],2);
        part(prop,trunk,0xf3ece0,[0,.52,0],[.15,.15,.15],2);
      }else{
        part(prop,unit,0xac8055,[0,.39,0],[1.0,.78,.8],2);
        part(prop,unit,0xd9bb85,[0,.395,0],[.14,.80,.82],2);
      }
      const bird=group(range(-4,4),range(2.7,7),z+range(-2,2));
      const feather=rng()<.55?0x545a64:0x9b998d;
      part(bird,round,feather,[0,0,0],[.12,.09,.25],3);
      part(bird,round,0x505861,[0,.07,-.18],[.078,.08,.085],3);
      const wings=[-1,1].map(s=>part(bird,leaf,feather,[s*.21,.018,0],[.28,.038,.14],3));
      const bx=bird.position.x,by=bird.position.y,bz=bird.position.z;
      this.motion.push(t=>{const a=t*.55+phase;bird.position.set(bx+2.8*Math.sin(a),by+.47*Math.sin(2*a),bz+1.5*Math.cos(a));
        bird.rotation.y=Math.atan2(-2.8*Math.cos(a),1.5*Math.sin(a));wings.forEach((w,i)=>w.rotation.z=(i?-1:1)*.53*Math.sin(t*8+phase));});
    }
    this.masks=maskColors.map(color=>new T.MeshBasicMaterial({color,toneMapped:false,fog:false}));
    this.truthMaterials=new Map();
    this.instanceClasses=[0];
    let nextId=1;
    const instanceIds=new Map();
    this.surfaces.forEach(surface=>{
      const [mesh,,label]=surface;
      let root=mesh;
      while(root.parent && root.parent!==this.scene)root=root.parent;
      if(label && !instanceIds.has(root))instanceIds.set(root,nextId++);
      const id=instanceIds.get(root)??0;
      this.instanceClasses[id]=label;
      if(!this.truthMaterials.has(id)){
        const m=new T.MeshBasicMaterial({toneMapped:false,fog:false});
        m.onBeforeCompile=shader=>{
          shader.vertexShader='varying vec3 eyePoint;\n'+shader.vertexShader.replace('#include <project_vertex>',
            '#include <project_vertex>\neyePoint=mvPosition.xyz;');
          shader.fragmentShader='varying vec3 eyePoint;\n'+shader.fragmentShader.replace('#include <dithering_fragment>',
            'gl_FragColor=vec4(clamp(log2(1.+length(eyePoint))/log2(129.),0.,1.),'+(id/255).toFixed(9)+','+(label/255).toFixed(9)+',1.);');
        };
        m.customProgramCacheKey=()=>String(id);
        this.truthMaterials.set(id,m);
      }
      surface[3]=this.truthMaterials.get(id);
    });
    this.instances=Array.from(instanceIds,([node,id])=>({node,id}));
  }
  objectPositions(state,clearance){
    const rotation=new T.Quaternion().setFromEuler(new T.Euler(state.pitch_deg*Math.PI/180,-state.heading_deg*Math.PI/180,-state.roll_deg*Math.PI/180,'YXZ')).invert();
    const center=new T.Vector3(state.east_m,state.altitude_m+clearance,-state.north_m);
    return this.instances.map(({node,id})=>{
      const p=node.position.clone().sub(center).applyQuaternion(rotation);
      return {id,label:this.instanceClasses[id],offset_frd_m:[-p.z,p.x,-p.y].map(v=>+v.toFixed(4))};
    });
  }
  update(t) { for(const animate of this.motion)animate(t); }
  labels(on) {
    this.packed=on==='metric';
    if(this.packed){
      this.scene.background=new T.Color(1,0,0);this.scene.fog=null;
      for(const [mesh,,,material] of this.surfaces)mesh.material=material;
      return;
    }
    this.scene.background=on?new T.Color(0):this.sky; this.scene.fog=on?null:this.fog;
    for(const [mesh,original,id] of this.surfaces)mesh.material=on?this.masks[id]:original;
  }
  dispose(){this.city.dispose(); for(const g of this.geometry)g.dispose();for(const m of [...this.materials,...this.masks,...this.truthMaterials.values()])m.dispose();}
}

const bodyVector=([f,r,d])=>new T.Vector3(r,-d,-f);
export class UrbanCamera {
  constructor(world, rig, size, clearance, columns=2, transferable=false, axial=false) {
    this.world=world;this.size=size;this.columns=columns;this.rig=rig;
    this.clearance=clearance;
    const physical=axial?[...(rig.lateral_mounts??[]),...(rig.vertical_mounts??[])]:[];
    this.mounts=(rig.order??CAMERA_ORDER).map(id=>physical.find(m=>m.id===id)??rig.mounts.find(m=>m.id===id));
    if(axial&&rig.axial_mounts)this.mounts.push(...rig.axial_mounts);
    this.rows=columns===1?1:Math.ceil(this.mounts.length/columns);
    const options={antialias:false,alpha:false,preserveDrawingBuffer:true,powerPreference:'high-performance'};
    if(transferable&&typeof OffscreenCanvas==='function'&&OffscreenCanvas.prototype.transferToImageBitmap){
      const canvas=new OffscreenCanvas(size*columns,size*this.rows);
      // Both renderers need WebGL2. A browser can support it on visible canvases only.
      let context;
      try{context=canvas.getContext('webgl2',options);}catch{/* Use the ordinary camera framebuffer. */}
      if(context)Object.assign(options,{canvas,context});
    }
    this.renderer=new T.WebGLRenderer(options);
    if(world.lakeside)this.releaseMaterialPasses=separateOpticalPasses(this.renderer);
    this.renderer.setSize(size*columns,size*this.rows,false);this.renderer.autoClear=false;
    this.target=new T.WebGLCubeRenderTarget(Math.ceil(size*.68),{generateMipmaps:false,minFilter:T.LinearFilter});
    this.cube=new T.CubeCamera(.025,rig.far_m??world.visibilityRangeM??400,this.target);
    this.pass=new T.Scene();this.view=new T.Camera();
    this.shader=new T.ShaderMaterial({uniforms:{cube:{value:this.target.texture},axis:{value:new T.Vector3()},
      right:{value:new T.Vector3()},up:{value:new T.Vector3()},metricPass:{value:false},angle:{value:rig.hfov_deg*Math.PI/360}},
      vertexShader:'varying vec2 disk; void main(){disk=position.xy;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader:`uniform samplerCube cube;uniform vec3 axis,right,up;uniform float angle;uniform bool metricPass;varying vec2 disk;
      void main(){float r=length(disk); if(r>1.){gl_FragColor=vec4(0.,0.,0.,1.);return;}
      vec3 d=normalize(axis*cos(r*angle)+(right*disk.x+up*disk.y)*sin(r*angle)/max(.000001,r));
      gl_FragColor=textureCube(cube,d);
      if(metricPass)return;
      #include <colorspace_fragment>
      }`});
    this.quad=new T.PlaneGeometry(2,2);this.pass.add(new T.Mesh(this.quad,this.shader));
  }
  setRasterSize(size) {
    if(this.size===size)return;
    this.size=size;
    this.imageBuffers=[];this.rgbImageBuffers=[];
    this.renderer.setSize(size*this.columns,size*this.rows,false);
    const face=Math.ceil(size*.68);
    this.target.setSize(face,face);
    this.truthTarget?.setSize(face,face);
  }
  recycleImagePixels(buffer){
    if(!this.disposed&&buffer instanceof ArrayBuffer&&buffer.byteLength===this.size**2*this.columns*this.rows*3){
      const available=this.rgbImageBuffers??=[];
      if(available.length<4)available.push(buffer);
      return;
    }
    if(this.disposed||!(buffer instanceof ArrayBuffer)||buffer.byteLength!==this.size**2*this.columns*this.rows*4)return;
    const available=this.imageBuffers??=[];
    if(available.length<4)available.push(buffer);
  }
  packCameraPixels(width,height){
    const renderer=this.renderer;
    const newSize=this.rgbSource?.image.width!==width||this.rgbSource?.image.height!==height;
    if(newSize){
      this.rgbSource?.dispose();this.rgbTarget?.dispose();
      this.rgbSource=new T.FramebufferTexture(width,height);
      // The opaque camera framebuffer must be copied into a compatible RGB texture.
      this.rgbSource.format=T.RGBFormat;
      this.rgbSource.internalFormat='RGB8';
      this.rgbTarget=new T.WebGLRenderTarget(width*3/4,height,{
        depthBuffer:false,minFilter:T.NearestFilter,magFilter:T.NearestFilter,
      });
    }
    if(!this.rgbPass){
      this.rgbPass=new T.Scene();
      this.rgbShader=new T.ShaderMaterial({
        glslVersion:T.GLSL3,depthTest:false,depthWrite:false,toneMapped:false,
        uniforms:{source:{value:null},side:{value:0},rowGroups:{value:0}},
        vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',
        // Read the tiles top-down in wire order. Four RGB texels use three
        // RGBA slots so the WebGL read format can remain RGBA/UNSIGNED_BYTE.
        fragmentShader:`precision highp float;
          precision highp int;
          uniform sampler2D source;
          uniform int side,rowGroups;
          out vec4 packedColor;
          void main(){
            ivec2 target=ivec2(gl_FragCoord.xy);
            int group=target.y*rowGroups+target.x/3;
            int pixel=4*group, plane=side*side;
            int tile=pixel/plane;
            int row=(pixel%plane)/side;
            int col=pixel%side;
            ivec2 start=ivec2((tile%2)*side+col,3*side-1-(tile/2)*side-row);
            int lane=target.x%3;
            vec3 a,b;
            if(lane==0){
              a=texelFetch(source,start,0).rgb;
              b=texelFetch(source,start+ivec2(1,0),0).rgb;
              packedColor=vec4(a,b.r);
            }else if(lane==1){
              a=texelFetch(source,start+ivec2(1,0),0).rgb;
              b=texelFetch(source,start+ivec2(2,0),0).rgb;
              packedColor=vec4(a.gb,b.rg);
            }else{
              a=texelFetch(source,start+ivec2(2,0),0).rgb;
              b=texelFetch(source,start+ivec2(3,0),0).rgb;
              packedColor=vec4(a.b,b);
            }
          }`,
      });
      const quad=new T.Mesh(this.quad,this.rgbShader);
      quad.frustumCulled=false;
      this.rgbPass.add(quad);
    }
    this.rgbShader.uniforms.source.value=this.rgbSource;
    this.rgbShader.uniforms.side.value=this.size;
    this.rgbShader.uniforms.rowGroups.value=width/4;
    const previous=renderer.getRenderTarget();
    renderer.copyFramebufferToTexture(this.rgbSource);
    renderer.setRenderTarget(this.rgbTarget);
    try{renderer.render(this.rgbPass,this.view);}
    finally{renderer.setRenderTarget(previous);}
    if(newSize){
      const gl=renderer.getContext();
      if(gl.getError()!==gl.NO_ERROR)throw Error('Camera RGB packing unavailable');
    }
    return this.rgbTarget;
  }
  async readImagePixels(rgbTiles=false){
    let packedTarget=null;
    if(rgbTiles&&!this.rgbPackFailed&&this.columns===2&&this.rows===3&&this.size%4===0){
      const atlas=this.renderer.domElement;
      try{packedTarget=this.packCameraPixels(atlas.width,atlas.height);}
      // A driver that rejects RGB copying still supplies the same RGBA exposure.
      catch{this.rgbPackFailed=true;}
    }
    const originalTarget=packedTarget?this.renderer.getRenderTarget():null;
    const gl=this.renderer.getContext();
    const width=this.size*this.columns,height=this.size*this.rows;
    const cpuBuffers=packedTarget?(this.rgbImageBuffers??=[]):(this.imageBuffers??=[]);
    const bytes=width*height*(packedTarget?3:4);
    const pixels=new Uint8Array(cpuBuffers.pop()??bytes);
    // The staging buffer is used again as it is. Chromium then logs "READ-usage buffer was written, then fenced,
    // but written again before being read back" at every exposure, and after 256 of them reports nothing more
    // for this context. Giving the buffer new storage, or making a new buffer, for every exposure silences that
    // and costs more (2026-12-11: pictures 30.8 to 25.8 a second, the street 0.21 to 0.40 s behind the flight).
    // What is read back is the exposure asked for: 3,712 exposures stamped with their number all came back as theirs.
    const available=this.pixelBuffers??=[];
    const staging=available.pop()??{buffer:gl.createBuffer(),capacity:0};
    const {buffer}=staging;
    if(!buffer)throw Error('Camera pixel buffer unavailable');
    let fence;
    let complete=false;
    try{
      if(packedTarget)this.renderer.setRenderTarget(packedTarget);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer);
      try{
        if(staging.capacity<pixels.byteLength){
          gl.bufferData(gl.PIXEL_PACK_BUFFER,pixels.byteLength,gl.STREAM_READ);
          staging.capacity=pixels.byteLength;
        }
        gl.readPixels(0,0,packedTarget?packedTarget.width:width,height,gl.RGBA,gl.UNSIGNED_BYTE,0);
        fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
      }finally{
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);
        if(packedTarget)this.renderer.setRenderTarget(originalTarget);
      }
      if(!fence)throw Error('Camera pixel transfer unavailable');
      gl.flush();
      const deadline=performance.now()+2000;
      for(;;){
        const status=gl.clientWaitSync(fence,0,0);
        if(status===gl.ALREADY_SIGNALED||status===gl.CONDITION_SATISFIED)break;
        if(status===gl.WAIT_FAILED||performance.now()>deadline)throw Error('Camera pixel transfer stalled');
        await new Promise(resolve=>setTimeout(resolve,2));
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER,buffer);
      try{gl.getBufferSubData(gl.PIXEL_PACK_BUFFER,0,pixels);}
      finally{gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);}
      complete=true;
      return {width,height,pixels};
    }finally{
      if(fence)gl.deleteSync(fence);
      if(complete&&!this.disposed&&available.length<4)available.push(staging);
      else gl.deleteBuffer(buffer);
      if(!complete)this.recycleImagePixels(pixels.buffer);
    }
  }
  captureMounts(state,first=0,end=this.mounts.length,panoramic=false) {
    const scene=this.world.scene, auto=scene.matrixWorldAutoUpdate;
    if(auto)scene.updateMatrixWorld();
    scene.matrixWorldAutoUpdate=false;
    try {
      if(panoramic&&first===0&&end===this.mounts.length&&this.world.lakeside&&this.rig.vertical_mounts&&state.altitude_m>1){
        const world=this.world,previous=world.liveCameraRenderer;
        const shadowMap=this.renderer.shadowMap,shadows=shadowMap.enabled;
        const groundShadow=world.groundShadow;
        const contactShadows=groundShadow?.visible;
        const centre=new T.Vector3(state.east_m,state.altitude_m+this.clearance+(this.world.photos?.launchElevation??0),-state.north_m);
        const backdrop=this.scenery??=new DistantSceneryCamera(this.size,.025,this.cube.children[0].far);
        const sky=scene.background,hidden=[];
        try{
          world.liveCameraRenderer=this.renderer;shadowMap.enabled=false;
          if(groundShadow)groundShadow.visible=false;
          backdrop.update(this.renderer,world,centre);
          scene.background=null;
          for(const object of backdrop.objects)if(object.visible){hidden.push(object);object.visible=false;}
          // The six pinhole tiles never overlap. Clear colour and depth once
          // with scissoring disabled before the first tile draws its backdrop.
          this.renderer.setScissorTest(false);
          this.renderer.clear();
          const transform=this.rigTransform(state);
          for(let i=first;i<end;i++)this.drawLens(i,transform,i,backdrop);
        }finally{
          for(const object of hidden)object.visible=true;
          scene.background=sky;world.liveCameraRenderer=previous;shadowMap.enabled=shadows;
          if(groundShadow)groundShadow.visible=contactShadows;
        }
      }else if(panoramic&&!this.rig.vertical_mounts&&first===0&&end===this.mounts.length&&this.world.renderCameraFace&&state.altitude_m>1){
        this.capturePanorama(state);
      }else{
        const transform=this.rigTransform(state);
        for(let i=first;i<end;i++)this.drawLens(i,transform,i);
      }
    }
    finally { scene.matrixWorldAutoUpdate=auto; }
  }
  capturePanorama(state){
    const {world,renderer,columns,size}=this,rad=Math.PI/180;
    const rotation=new T.Quaternion().setFromEuler(new T.Euler(state.pitch_deg*rad,-state.heading_deg*rad,-state.roll_deg*rad,'YXZ'));
    const at=new T.Vector3(state.east_m,state.altitude_m+this.clearance+(world.photos?.launchElevation??0),-state.north_m);
    this.panoramas??=new Map();
    if(!this.panoramas.has(size))this.panoramas.set(size,new CameraRigPanorama(Math.ceil(size*.68),.025,this.cube.children[0].far,this.shader.uniforms));
    const rig=this.panoramas.get(size);
    rig.capture(renderer,world,at);
    const quad=this.pass.children[0],u=rig.material.uniforms;
    quad.material=rig.material;
    try{
      for(const [i,m] of this.mounts.entries()){
        u.axis.value.copy(bodyVector(m.direction_frd).applyQuaternion(rotation));
        u.up.value.copy(bodyVector(m.image_up_frd).applyQuaternion(rotation));
        u.right.value.crossVectors(u.axis.value,u.up.value);
        u.pupil.value.copy(bodyVector(m.offset_frd_m).applyQuaternion(rotation));
        u.pinholeTangent.value=m.projection==='rectilinear'?Math.tan(m.hfov_deg*Math.PI/360):0;
        renderer.setViewport((i%columns)*size,(this.rows-1-Math.floor(i/columns))*size,size,size);
        renderer.render(this.pass,this.view);
      }
    }finally{quad.material=this.shader;}
  }
  renderLensCube(axis) {
    const {cube,renderer,world}=this, target=cube.renderTarget;
    const previous=renderer.getRenderTarget(),face=renderer.getActiveCubeFace(),level=renderer.getActiveMipmapLevel();
    if(cube.coordinateSystem!==renderer.coordinateSystem){
      cube.coordinateSystem=renderer.coordinateSystem;cube.updateCoordinateSystem();
    }
    cube.updateMatrixWorld();
    const oldScissor=target.scissor.clone(),oldViewport=target.viewport.clone(),oldTest=target.scissorTest;
    const projection=new T.Matrix4(),inverse=new T.Matrix4(),crop=new T.Matrix4();
    const direction=axis.toArray(),angle=this.shader.uniforms.angle.value;
    const draw=camera=>world.renderCameraFace?world.renderCameraFace(renderer,camera):renderer.render(world.scene,camera);
    target.scissorTest=true;
    try {
      for(let i=0;i<6;i++){
        const bounds=lensFaceBounds(i,direction,angle,target.width);
        if(!bounds)continue;
        const camera=cube.children[i],size=target.width,[x,y,w,h]=bounds;
        target.scissor.set(x,y,w,h);target.viewport.copy(target.scissor);
        renderer.setRenderTarget(target,i);
        if(w===size&&h===size){draw(camera);continue;}
        projection.copy(camera.projectionMatrix);inverse.copy(camera.projectionMatrixInverse);
        // The viewport maps the cropped frustum back to its original physical texels.
        // Supplying that frustum to Three also culls buildings outside the sampled cone.
        crop.set(size/w,0,0,(size-2*x-w)/w, 0,size/h,0,(size-2*y-h)/h, 0,0,1,0, 0,0,0,1);
        camera.projectionMatrix.premultiply(crop);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        try{
          draw(camera);
        }finally{
          camera.projectionMatrix.copy(projection);camera.projectionMatrixInverse.copy(inverse);
        }
      }
    } finally {
      target.scissor.copy(oldScissor);target.viewport.copy(oldViewport);target.scissorTest=oldTest;
      renderer.setRenderTarget(previous,face,level);
    }
  }
  rigTransform(state){
    const rad=Math.PI/180;
    const rotation=new T.Quaternion().setFromEuler(new T.Euler(state.pitch_deg*rad,-state.heading_deg*rad,-state.roll_deg*rad,'YXZ'));
    const at=new T.Vector3(state.east_m,state.altitude_m+this.clearance+(this.world.photos?.launchElevation??0),-state.north_m);
    return {rotation,at};
  }
  lens(i,state,tile=0) {
    this.drawLens(i,this.rigTransform(state),tile);
  }
  drawLens(i,{rotation,at},tile,backdrop=null) {
    const {renderer,world,size,columns}=this,m=this.mounts[i];
    if(m.projection==='rectilinear'){
      const camera=this.axialCamera??=new T.PerspectiveCamera(m.hfov_deg,1,.025,this.cube.children[0].far);
      if(camera.fov!==m.hfov_deg){camera.fov=m.hfov_deg;camera.updateProjectionMatrix();}
      camera.position.copy(at).add(bodyVector(m.offset_frd_m).applyQuaternion(rotation));
      camera.up.copy(bodyVector(m.image_up_frd).applyQuaternion(rotation));
      camera.lookAt(bodyVector(m.direction_frd).applyQuaternion(rotation).add(camera.position));camera.updateMatrixWorld();
      const x=tile%columns*size,y=(this.rows-1-Math.floor(tile/columns))*size;
      renderer.setViewport(x,y,size,size);renderer.setScissor(x,y,size,size);renderer.setScissorTest(true);
      try{
        if(!backdrop)renderer.clear();
        backdrop?.draw(renderer,camera);
        if(world.renderCameraFace)world.renderCameraFace(renderer,camera);else renderer.render(world.scene,camera);
      }
      finally{renderer.setScissorTest(false);}
      return;
    }
    this.cube.position.copy(bodyVector(m.offset_frd_m).applyQuaternion(rotation).add(at));
    // WebGL allocates the cube's sampler when the target is first bound. IDs must never be blended.
    if(world.packed&&!this.truthTarget)this.truthTarget=new T.WebGLCubeRenderTarget(this.target.width,
      {generateMipmaps:false,minFilter:T.NearestFilter,magFilter:T.NearestFilter});
    this.cube.renderTarget=world.packed?this.truthTarget:this.target;
    this.shader.uniforms.cube.value=this.cube.renderTarget.texture;
    this.shader.uniforms.metricPass.value=Boolean(world.packed);
    const u=this.shader.uniforms;u.axis.value.copy(bodyVector(m.direction_frd).applyQuaternion(rotation));
    u.up.value.copy(bodyVector(m.image_up_frd).applyQuaternion(rotation));u.right.value.crossVectors(u.axis.value,u.up.value);
    renderer.autoClear=true;
    try {
      if(!world.packed && (size>=1024||world.renderCameraFace))this.renderLensCube(u.axis.value);
      else this.cube.update(renderer,world.scene);
    } finally { renderer.autoClear=false; }
    renderer.setViewport((tile%columns)*size,(this.rows-1-Math.floor(tile/columns))*size,size,size);
    renderer.render(this.pass,this.view);
  }
  dispose(){
    this.disposed=true;
    this.imageBuffers=[];this.rgbImageBuffers=[];
    for(const {buffer} of this.pixelBuffers??[])this.renderer.getContext().deleteBuffer(buffer);
    this.scenery?.dispose();for(const rig of this.panoramas?.values()??[])rig.dispose();
    this.truthTarget?.dispose();this.target.dispose();this.shader.dispose();this.quad.dispose();
    this.rgbSource?.dispose();this.rgbTarget?.dispose();this.rgbShader?.dispose();
    this.releaseMaterialPasses?.();this.renderer.dispose();this.renderer.forceContextLoss();
  }
}


import * as T from 'three';
import {wakeGrid} from './section_wake.js';
import {chamber} from './section_geometry.js';

// A single sheet aligned with the wind at the measured section.
// Red encodes curl, green and blue the local velocity for the pathlets.
export class WakeSlice{
  constructor(scene,invalidate,notify){
    this.invalidate=invalidate;this.notify=notify;
    this.elapsed=0;this.serial=0;this.steps=0;
    const material=new T.ShaderMaterial({
      transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,
      uniforms:{field:{value:null},detail:{value:0},floorY:{value:chamber.deck}},
      vertexShader:`
        varying vec2 st;
        varying vec3 room;
        void main(){
          st=uv;
          room=(modelMatrix*vec4(position,1.)).xyz;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        }`,
      fragmentShader:`
        varying vec2 st;
        uniform sampler2D field;
        uniform float detail;
        uniform float floorY;
        varying vec3 room;
        void main(){
          vec4 sampleV=texture2D(field,st);
          vec2 edge=min(st,1.-st);
          float fade=smoothstep(.0,.08,edge.x)*smoothstep(.0,.17,edge.y);
          float w=(sampleV.r-128./255.)*2.;
          float v=1.-exp(-2.45*abs(w));
          vec3 ink=mix(vec3(.05,.84,1.),vec3(1.,.49,.09),step(0.,w));
          vec3 shade=mix(vec3(.025,.135,.22),ink,sqrt(v));
          float opacity=.04+.96*v;
          if(detail<.5){
            // In the 3D view only the rotating parts of the field deposit ink.
            // The section view keeps its full extent and sensitivity.
            float wall=min(min(room.y-floorY,1.85-abs(room.x)),min(.66-room.y,1.09-abs(room.z)));
            fade*=smoothstep(0.,.04,wall)*smoothstep(.12,.3,st.x);
            opacity=.78*v*smoothstep(.015,.14,v);
          }
          gl_FragColor=vec4(shade,fade*sampleV.a*opacity);
        }`
    });
    this.sheet=new T.Mesh(new T.PlaneGeometry(),material);
    this.sheet.renderOrder=1;
    const g=new T.BufferGeometry(),count=630;
    this.seeds=new Float32Array(count*3);
    const pos=new T.BufferAttribute(new Float32Array(count*6),3).setUsage(T.DynamicDrawUsage);
    g.setAttribute('position',pos);
    this.ticks=new T.LineSegments(g,new T.LineBasicMaterial({
      transparent:true,opacity:.51,color:0xe6faff,depthWrite:false,toneMapped:false}));
    this.ticks.frustumCulled=false;this.ticks.renderOrder=3;
    this.sheet.add(this.ticks);scene.add(this.sheet);this.sheet.visible=false;
    // The aligned section has its own lens. The same field and velocity
    // buffers are shared with the freely orbiting 3D view.
    this.aligned=new T.Scene();
    this.lens=new T.OrthographicCamera(-1,1,1,-1,.01,30);
    this.backdrop=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
      transparent:true,depthWrite:false,
      vertexShader:`void main(){gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader:`
        void main(){
          vec2 l=abs(fract(gl_FragCoord.xy/44.)-.5);
          float grid=1.-smoothstep(.0,.025,min(l.x,l.y));
          gl_FragColor=vec4(vec3(.026,.078,.124)+grid*.026,1.);
        }`
    }));
    this.backdrop.frustumCulled=false;this.backdrop.renderOrder=-1;
    this.plot=new T.Mesh(this.sheet.geometry,material);
    this.plot.renderOrder=2;
    const marks=this.ticks.clone();marks.frustumCulled=false;marks.renderOrder=3;
    this.plot.add(marks);
    this.outline=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
      color:0xd5e4ec,toneMapped:false,transparent:true,side:T.DoubleSide}));
    this.outline.renderOrder=5;
    this.aligned.add(this.plot,this.backdrop,this.outline);
  }
  show(cut,speed){
    const key=JSON.stringify([cut,speed]);
    if(key===this.key)return;
    // A tilt or wind adjustment changes the incidence at the same
    // station. Keep the solver running and retain only the latest request.
    const {role,z,horizontal,theta=0}=cut;
    const source=JSON.stringify([role,z,horizontal]);
    const grid=wakeGrid(cut.loop,speed);
    if(this.key&&(source!==this.source||!this.worker||
        Math.cos(theta-this.angle)<.94||Math.abs(Math.log(grid.cell/this.grid.cell))>.30))this.clear();
    this.source=source;this.angle=theta;this.key=key;this.grid=grid;
    this.pending={key,cut,speed,grid};
    if(!this.worker){
      this.place(this.pending);
      this.start();
    }
  }
  place({key,cut,grid}){
    this.placed=key;this.displayGrid=grid;
    const {loop,along=[-1,0,0],up=[0,1,0],origin=[0,0,cut.z]}=cut;
    const {width,height,cell,x0,y0}=grid;
    const sheet=this.sheet;
    // The aligned view stays in wind axes. Rotate that plane (including
    // its velocity markers) into the measured location for the room view.
    const x=new T.Vector3(...along).negate(),y=new T.Vector3(...up);
    const z=new T.Vector3().crossVectors(x,y);
    sheet.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x,y,z));
    this.plot.position.set(-x0-cell*width/2,y0+cell*height/2,0);
    sheet.position.copy(this.plot.position).applyQuaternion(sheet.quaternion).add(new T.Vector3(...origin));
    sheet.scale.set(-cell*width,cell*height,1);
    sheet.updateMatrix();
    sheet.material.uniforms.floorY.value=cut.floor??chamber.deck;
    this.plot.scale.copy(sheet.scale);
    if(this.baseAngle===undefined){
      this.baseAngle=cut.theta??0;
      this.outline.geometry.dispose();
      const path=new T.Shape(loop.map(([x,y])=>new T.Vector2(-x,y)));
      this.outline.geometry=new T.ShapeGeometry(path);
      this.outline.position.z=-.001;
    }
    this.outline.rotation.z=(cut.theta??0)-this.baseAngle;
  }
  start(){
    const {sheet,grid}=this;
    sheet.material.uniforms.field.value=this.texture=new T.DataTexture(null,grid.width,grid.height);
    this.texture.minFilter=this.texture.magFilter=T.LinearFilter;
    try{
      this.worker=new Worker(new URL('./wake_worker.js',import.meta.url),{type:'module'});
      const id=this.serial;
      this.worker.onerror=e=>{if(id===this.serial){e.preventDefault();this.fail();}};
      this.worker.onmessage=({data})=>{
        if(data.revision!==this.serial)return;
        if(data.failed)return this.fail();
        this.busy=false;
        // Commit the cut transform and its pixels together. An in-flight
        // response is still a valid time step even if another is pending.
        if(this.sent&&this.sent.key!==this.placed)this.place(this.sent);
        this.sent=null;
        this.spare=this.texture.image.data;
        this.texture.image.data=data.pixels;
        this.texture.needsUpdate=true;
        this.advect(data.pixels,data.steps-this.steps);
        this.steps=data.steps;
        sheet.visible=true;this.invalidate();
      };
      this.send(32);
    }catch{this.fail();}
  }
  send(count){
    const pixels=this.spare,job=this.sent=this.pending;
    this.pending=null;this.spare=null;this.busy=true;this.elapsed=0;
    this.worker.postMessage({pixels,revision:this.serial,count,loop:job?.cut.loop,speed:job?.speed},pixels?[pixels.buffer]:[]);
  }
  advance(dt,detail){
    this.detail=detail;
    this.ticks.material.opacity=detail?.51:.38;
    this.sheet.material.uniforms.detail.value=detail?1:0;
    if(!this.worker)return;
    this.elapsed=Math.min(.055,this.elapsed+dt);
    if(this.busy||(!this.pending&&this.elapsed<(this.steps<1600?.015:detail?.032:.043)))return;
    this.send(Math.max(1,Math.min(56,Math.round(this.elapsed*(this.steps<1600?1800:detail?1080:860)))));
  }
  advect(pixels,dt){
    const {width:w,height:h,inlet}=this.displayGrid,attr=this.ticks.geometry.attributes.position;
    const q=this.seeds,m=this.sheet.matrix.elements,floor=this.sheet.material.uniforms.floorY.value;
    let k=0;
    for(let i=0;i<q.length;i+=3){
      let x=q[i],y=q[i+1],ttl=q[i+2]-dt;
      if(!this.steps||ttl<=0||x>=w-2||x<1||y>=h-2||y<1){
        x=2+Math.random()*(w-4);y=2+Math.random()*(h-4);ttl=420+Math.random()*950;
      }
      const n=4*(Math.floor(y)*w+Math.floor(x));
      let nx=x,ny=y,visible=pixels[n+3]>0;
      // Substep the sampled velocity, so a slow frame cannot take a marker
      // straight through the mask. In 3D keep only the turning flow.
      for(let left=dt;visible&&left>0;left-=5){
        const index=4*(Math.floor(ny)*w+Math.floor(nx)),scale=Math.min(5,left)*inlet/54;
        nx+=(pixels[index+1]-128)*scale;
        ny+=(pixels[index+2]-128)*scale;
        visible=nx>2&&nx<w-2&&ny>6&&ny<h-6&&pixels[4*(Math.floor(ny)*w+Math.floor(nx))+3]>0;
      }
      q[i]=nx;q[i+1]=ny;q[i+2]=visible?ttl:0;
      if(!visible)continue;
      const u=x/w-.5,v=y/h-.5;
      if(!this.detail){
        if(Math.abs(pixels[n]-128)<6||u<-.29||Math.abs(v)>.36)continue;
        const X=m[0]*u+m[4]*v+m[12],Y=m[1]*u+m[5]*v+m[13],Z=m[2]*u+m[6]*v+m[14];
        if(Y<floor+.04||Y>chamber.halfHeight-.04||Math.abs(X)>chamber.halfLength-.09||
           Math.abs(Z)>chamber.halfWidth-.06)continue;
      }
      const part=Math.min(1,(this.detail?23:30)/dt);
      attr.setXYZ(k++,u,v,0);
      attr.setXYZ(k++,u+(nx-x)*part/w,v+(ny-y)*part/h,0);
    }
    this.ticks.geometry.setDrawRange(0,k);
    attr.needsUpdate=true;
  }
  draw(renderer,scene,navigation){
    const {lens,view}=navigation;
    if(view!=='section'||!this.key){
      renderer.render(scene,lens);return;
    }
    // The orthographic view is opaque. Skip the room and aircraft pass here.
    this.plot.visible=this.sheet.visible;
    const ortho=this.lens,{x,y,z}=this.plot.position;
    const h=Math.max(this.sheet.scale.y/.61,Math.abs(this.sheet.scale.x)/(lens.aspect*.97))*.5;
    ortho.position.set(x,y,z-5);ortho.lookAt(x,y,z);
    ortho.top=h;ortho.bottom=-h;ortho.right=h*lens.aspect;ortho.left=-ortho.right;
    ortho.updateProjectionMatrix();
    renderer.render(this.aligned,ortho);
  }
  fail(){
    const key=this.key;this.clear();this.key=key;
    this.notify?.();
  }
  clear(){
    this.serial++;this.key=null;this.pending=null;this.sent=null;
    this.placed=null;this.displayGrid=null;this.baseAngle=undefined;this.elapsed=0;
    this.worker?.terminate();this.worker=null;this.busy=false;
    this.sheet.visible=false;this.texture?.dispose();this.texture=null;this.grid=null;
    this.ticks.geometry.setDrawRange(0,0);this.steps=0;
    this.sheet.material.uniforms.field.value=null;this.spare=null;
  }
  destroy(){
    this.clear();this.sheet.removeFromParent();
    for(const mesh of [this.sheet,this.ticks,this.backdrop,this.outline]){mesh.geometry.dispose();mesh.material.dispose();}
  }
}

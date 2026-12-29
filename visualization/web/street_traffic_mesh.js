// Shared templates in metres, one instanced command per occupied kind/LOD.
// World positions are subtracted in double precision before the GPU upload.
import {ROAD_SIZES,trafficTemplate} from './street_traffic_mesh_shapes.js';

const STRIDE=16;
const carPaint=[0xeeeef0,0xc4c9cf,0x24272c,0xf7f7f7,0x8d949d,0x535b67,0x18263b,0xf1f0ed,
  0x2a2d33,0xe08a33,0xadafb4,0x7e2930,0xe7e5e3,0x82979c,0x384758,0x45494f];
const paint={
  car:carPaint,van:[0xeff1ed,0xd8d7cd,0x394c69,0xc7ccd1,0xf4f1ef],
  bus:[0x3374bb,0x378dd1,0x469445,0x409755,0xc34635],
  walk:[0x405573,0xc26c46,0x394347,0x323545,0x8e5e64,0x56888c,0xd9d1bc,0xa78a77,0xe5dbce,0x585f6b],
};
const signals={red:10,amber:11,left:12,green:13};
const distantKinds={car:'distantCar',van:'distantVan',bus:'distantBus'};
// Detail and contact-light ranges in metres. The first tier matches the
// original distances and the caller controls when to change tiers.
const desktopRanges=[[164,350],[116,228],[78,145]];
const mobileRanges=[[92,180],[68,120],[48,80]];

function pack(data,k,a,eye,size){
  const {kind,position:p,angle,id}=a;
  const choices=paint[kind];
  const seed=choices?(Math.imul(id^Math.floor(id/4294967296),0x9e3779b1)>>>0)/4294967296:0;
  const color=choices?choices[Math.floor(seed*choices.length)]:0xffffff;
  data[k]=p.x-eye.x;data[k+1]=p.y-eye.y;data[k+2]=p.z-eye.z;data[k+3]=Math.cos(angle);
  data[k+4]=(color>>>16)/255;data[k+5]=(color>>8&255)/255;data[k+6]=(color&255)/255;
  data[k+7]=Math.sin(angle);
  const walking=kind==='walk'&&a.step!=null;
  data[k+8]=walking?Math.sin(a.step):0;
  data[k+9]=walking?Math.cos(a.step):choices?0:signals[a.light]??0;
  data[k+10]=a.turn==='left'?5:a.turn==='right'?6:0;
  data[k+11]=a.braking?1:0;
  data[k+12]=Number.isFinite(a.pitch)?a.pitch:0;
  data[k+13]=kind==='walk'?.917+seed*.13:kind==='car'?.962+seed*.068:1;
  data[k+14]=size[0];data[k+15]=size[1];
}

const inputs=`
in vec4 corner;
in vec4 finish;
in vec4 pose;
in vec4 paint;
in vec4 state;
in vec4 shape;
uniform vec3 u_origin;
uniform float u_night;
mat2 rotateXZ(float angle){
    float c=cos(angle),s=sin(angle);
    return mat2(c,s,-s,c);
}
vec3 placeObject(vec3 point){
    vec3 delta=u_origin+pose.xyz;
    vec3 up=normalize((czm_viewerPositionWC+delta)*vec3(1.,1.,1.0067395));
    vec3 east=normalize(vec3(-up.y,up.x,0.));
    vec3 forward=pose.w*east+paint.w*cross(up,east);
    point.xz=rotateXZ(shape.x)*point.xz;
    return delta+shape.y*(forward*point.x+cross(up,forward)*point.y+up*point.z);
}`;

const modelVertex=inputs+`
out vec3 v_delta;
out vec4 v_finish;
void main(){
    vec3 p=corner.xyz;
    float joint=abs(corner.w);
    if(joint>.5){
        float gait=state.x*sign(corner.w);
        if(joint==2.){
            p.xz=rotateXZ(-gait*.43)*(p.xz-vec2(0.,1.33))+vec2(0.,1.33);
        }else if(joint!=4.){
            // Straight stance leg. The advancing foot clears the ground
            // by flexing the knee while the ankle counter-rotates.
            float knee=max(0.,state.y*sign(corner.w))*.97;
            float thigh=gait*.40+knee*.5;
            if(joint==5.)p.xz=rotateXZ(knee-thigh)*(p.xz-vec2(0.,.06))+vec2(0.,.06);
            if(joint>=3.)p.xz=rotateXZ(-knee)*(p.xz-vec2(0.,.46))+vec2(0.,.46);
            p.xz=rotateXZ(thigh)*(p.xz-vec2(0.,.88))+vec2(0.,.88);
        }
        p.z-=.063*state.x*state.x;
    }
    float m=finish.w;
    vec3 c=finish.rgb;
    if(m==1.)c*=paint.rgb;
    if(m==8.)c*=.73+.30*shape.y;
    // Positive material = unlit output strength. Negative = coated glazing.
    float glow=0.;
    if(m==2.)glow=-1.;
    if(m==3.)glow=.48+.52*u_night;
    if(m==4.)glow=max(state.w,.21+.53*u_night);
    if(m==5.||m==6.){
        if(m==state.z)glow=1.;
        else c*=.26;
    }
    if(m==7.)glow=.85;
    if(m>=10.){
        if(m==state.y)glow=1.;
        else c*=.095;
    }
    v_finish=vec4(c,glow);
    v_delta=placeObject(p);
    gl_Position=czm_projection*vec4(czm_viewRotation*v_delta,1.);
    czm_vertexLogDepth();
}`;

const modelFragment=`
in vec3 v_delta;
in vec4 v_finish;
uniform float u_night;
void main(){
    vec3 n=normalize(cross(dFdx(v_delta),dFdy(v_delta)));
    vec3 eye=-normalize(v_delta);
    float facing=clamp(dot(eye,n),0.,1.);
    float sun=max(0.,dot(czm_viewRotation*n,czm_lightDirectionEC));
    float sky=dot(n,normalize(czm_viewerPositionWC))*.5+.5;
    vec3 base=v_finish.rgb;
    vec3 c=base*(.38+.28*sky+.38*sun);
    float edge=pow(1.-facing,3.);
    if(v_finish.a<0.){
        vec3 reflection=reflect(-eye,n);
        float h=dot(reflection,normalize(czm_viewerPositionWC));
        vec3 tint=mix(vec3(.056,.084,.11),vec3(.39,.52,.64),smoothstep(-.28,.75,h));
        c=mix(base,tint,.63)+edge*.16;
    }else{
        c+=vec3(.08,.10,.125)*edge*sky;
    }
    c*=mix(vec3(1.),vec3(.26,.30,.41),u_night);
    c=mix(c,base,clamp(v_finish.a,0.,1.));
    out_FragColor=vec4(c,1.);
    czm_writeLogDepth();
}`;

// One translucent ground pass for soft contact shade, headlight pools
// and brake reflections. The same pitch and yaw keep the pools on slopes.
const groundVertex=inputs+`
out vec2 v_local;
out vec4 v_shape;
out vec2 v_cast;
void main(){
    bool vehicle=shape.z>1.,signal=shape.z<.4;
    v_cast=vec2(0.);
    if(corner.z!=0.){
        // A small camera-facing halo at the actual emitter. The ordinary
        // depth test hides the lamp on the other side of a vehicle.
        vec3 bulb=vec3(0.);
        vec3 tint=vec3(0.);
        float strength=0.;
        if(vehicle){
            float end=corner.z,side=corner.w;
            bool flashing=(side>0.?5.:6.)==state.z;
            float h=shape.z<5.?.626:shape.z<7.?.773:.73;
            bulb=vec3(end*(shape.z*.5+.066),side*(shape.w*.5-.35),h);
            tint=end>0.?vec3(1.,.86,.62):vec3(1.,.042,.01);
            if(flashing)tint=vec3(1.,.4,.014);
            strength=end>0.?.88:.49+.38*state.w;
        }else if(signal&&corner.z>0.&&corner.w>0.){
            bulb=shape.z>.3?vec3(.34,-3.3+(state.y-11.5)*.397,5.4):
                vec3(.34,0.,2.35+(state.y==10.?.204:-.204));
            tint=state.y==10.?vec3(1.,.027,.014):state.y==11.?vec3(1.,.41,.01):vec3(.04,1.,.34);
            strength=.64;
        }
        v_local=corner.xy;
        v_shape=vec4(tint,-u_night*strength);
        vec3 delta=placeObject(bulb);
        gl_Position=czm_projection*vec4(czm_viewRotation*delta,1.);
        vec2 size=vec2(min(42.,6.+370./max(length(delta),1.)))/czm_viewport.zw;
        if(strength>0.)gl_Position.xy+=size*corner.xy*gl_Position.w;
    }else{
        vec3 up=normalize(czm_viewerPositionWC*vec3(1.,1.,1.0067395));
        vec3 east=normalize(vec3(-up.y,up.x,0.));
        vec3 forward=pose.w*east+paint.w*cross(up,east);
        vec3 sun=czm_inverseViewRotation*czm_lightDirectionEC;
        float height=vehicle?(shape.z<5.?1.29:shape.z<7.?1.73:2.31):1.41;
        vec2 ray=vec2(dot(forward,sun),dot(cross(up,forward),sun));
        v_cast=-ray*height*(1.-u_night)/max(.58,dot(up,sun));
        vec2 spread=abs(v_cast);
        float ahead=vehicle?u_night*7.5:0.;
        v_local=corner.xy*(shape.zw*vec2(.72,.83)+.5*spread+vec2(.5,.22)*ahead)
            +.5*v_cast+vec2(.5*ahead,0.);
        v_shape=vec4(shape.zw,state.w,0.);
        vec3 delta=placeObject(vec3(v_local,.061));
        gl_Position=czm_projection*vec4(czm_viewRotation*delta,1.);
    }
    czm_vertexLogDepth();
}`;
const groundFragment=`
in vec2 v_local;
in vec4 v_shape;
in vec2 v_cast;
uniform float u_night;
void main(){
    if(v_shape.w<0.){
        float r=dot(v_local,v_local);
        float glow=-v_shape.w*(.61*exp(-15.*r)+.22*exp(-4.1*r));
        if(glow<.012)discard;
        out_FragColor=vec4(v_shape.rgb,glow);
        czm_writeLogDepth();
        return;
    }
    vec2 q=abs(v_local)/v_shape.xy;
    float t=clamp(dot(v_local,v_cast)/max(.0001,dot(v_cast,v_cast)),0.,1.);
    vec2 projected=abs(v_local-t*v_cast)/v_shape.xy;
    float occlusion=1.-smoothstep(.33,.69,length(q*vec2(.95,.84)));
    float shade=1.-smoothstep(.28,.58,length(projected));
    if(v_shape.x>1.){
        occlusion=max(occlusion,(1.-smoothstep(.37,.63,q.x))*(1.-smoothstep(.35,.72,q.y)));
        shade=(1.-smoothstep(.36,.51,projected.x))*(1.-smoothstep(.35,.53,projected.y));
    }
    float rangeM=v_local.x-v_shape.x*.5;
    float beam=0.,brake=0.;
    if(v_shape.x>1.&&u_night>.001){
        beam=u_night*smoothstep(-.12,.8,rangeM)*(1.-smoothstep(1.,7.45,rangeM));
        beam*=1.-smoothstep(.6,1.72+.24*max(0.,rangeM),abs(v_local.y));
        brake=u_night*v_shape.z*(1.-smoothstep(.0,.62,abs(q.x-.54)))*(v_local.x<0.?1.:0.);
        brake*=1.-smoothstep(.0,.27,abs(q.y-.32));
    }
    float a=max(max(.68*occlusion,.43*shade),max(.34*beam,.25*brake));
    if(a<.012)discard;
    vec3 c=mix(vec3(.026,.032,.049),vec3(1.,.91,.69),beam);
    c=mix(c,vec3(.98,.06,.02),brake);
    out_FragColor=vec4(c,a);
    czm_writeLogDepth();
}`;
const groundCorners=Float32Array.from([[0,0],[1,1],[1,-1],[-1,1],[-1,-1]]
  .flatMap(([end,side])=>[[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]
    .flatMap(([x,y])=>[x,y,end,side,0,0,0,0])));

function createBatch(layer,context,group){
  const {C}=layer,ground=group.kind==='ground';
  const geometry=ground?groundCorners:trafficTemplate(group.kind,layer.small,group.distant);
  const buffers=[];
  let array,program;
  function release(){
    array?.destroy();
    for(const b of buffers)if(!b.isDestroyed())b.destroy();
    program?.destroy();
  }
  try{
    const mesh=C.Buffer.createVertexBuffer({context,typedArray:geometry,usage:C.BufferUsage.STATIC_DRAW});
    buffers.push(mesh);
    const instances=C.Buffer.createVertexBuffer({context,sizeInBytes:group.values.byteLength,usage:C.BufferUsage.DYNAMIC_DRAW});
    buffers.push(instances);
    const names=['corner','finish','pose','paint','state','shape'];
    array=new C.VertexArray({context,attributes:names.map((_,index)=>({
      index,vertexBuffer:index<2?mesh:instances,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,
      offsetInBytes:16*(index<2?index:index-2),strideInBytes:index<2?32:64,instanceDivisor:index<2?0:1,
    }))});
    program=C.ShaderProgram.fromCache({context,attributeLocations:Object.fromEntries(names.map((n,i)=>[n,i])),
      vertexShaderSource:new C.ShaderSource({sources:[ground?groundVertex:modelVertex]}),
      fragmentShaderSource:new C.ShaderSource({sources:[ground?groundFragment:modelFragment]})});
    const command=new C.DrawCommand({owner:layer,vertexArray:array,shaderProgram:program,
      primitiveType:C.PrimitiveType.TRIANGLES,count:geometry.length/8,instanceCount:1,
      pass:ground?C.Pass.TRANSLUCENT:C.Pass.OPAQUE,boundingVolume:layer.bounds,
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:!ground,
        ...(ground?{blending:C.BlendingState.ALPHA_BLEND}:{})}),
      uniformMap:{u_origin:()=>layer.origin,u_night:()=>layer.night}});
    return {command,instances,release};
  }catch(error){release();throw error;}
}

export class StreetTrafficMesh{
  constructor(C,viewer,{small=false}={}){
    this.C=C;this.scene=viewer.scene;this.small=small;
    this.ranges=small?mobileRanges:desktopRanges;
    this.commands=[];
    this.groups=new Map();this.origin=new C.Cartesian3();
    this.bounds=new C.BoundingSphere(new C.Cartesian3(),1.);
    this.primitive=this.scene.primitives.add({
      update:frame=>this.update(frame),
      isDestroyed:()=>!!this.closed,
      destroy:()=>this.release(),
    });
  }
  group(kind,key){
    let group=this.groups.get(key);
    if(!group){
      const capacity=kind==='ground'?(this.small?192:512):distantKinds[kind]?(this.small?96:256):(this.small?48:128);
      group={kind,distant:key!==kind,count:0,values:new Float32Array(STRIDE*capacity),view:null,batch:null};
      this.groups.set(key,group);
    }
    return group;
  }
  reserve(group){
    if(group.count*STRIDE>=group.values.length){
      const larger=new Float32Array(group.values.length*2);
      larger.set(group.values);group.values=larger;group.view=null;
      group.batch?.release();group.batch=null;
    }
    return STRIDE*group.count++;
  }
  draw(actors,night,level=0){
    if(this.closed||this.failed)return;
    for(const g of this.groups.values())g.count=0;
    this.commands.length=0;
    this.dirty=false;
    this.night=Math.min(1,Math.max(0,night||0));
    if(!actors?.length)return;
    const ranges=this.ranges[level>=2?2:level>=1?1:0];
    const detailed=ranges[0],effects=ranges[1],lit=this.night>.01;
    const eye=this.scene.camera.positionWC;
    this.C.Cartesian3.clone(eye,this.bounds.center);
    let far=0,shadow;
    for(const a of actors){
      const kind=a.kind,p=a.position,size=ROAD_SIZES[kind];
      if(!p||!size||!Number.isFinite(p.x+p.y+p.z+a.angle))continue;
      const d=Number.isFinite(a.distance)?a.distance:Math.hypot(p.x-eye.x,p.y-eye.y,p.z-eye.z);
      const vehicle=distantKinds[kind];
      const group=this.group(kind,vehicle&&d>detailed?vehicle:kind),k=this.reserve(group);
      pack(group.values,k,a,eye,size);
      far=Math.max(far,d);
      if(d<effects&&(vehicle||kind==='walk'||lit)){
        shadow??=this.group('ground','ground');
        const j=this.reserve(shadow);
        for(let i=0;i<STRIDE;i++)shadow.values[j+i]=group.values[k+i];
      }
    }
    this.bounds.radius=far+24;
    this.dirty=true;
  }
  update(frame){
    if(this.closed||this.failed||!frame.passes.render||frame.mode!==this.C.SceneMode.SCENE3D)return;
    if(!this.dirty&&!this.commands.length)return;
    // The owner may skip draw() while paused. Rebase the last upload for
    // the current eye, including camera-only redraws and additional views.
    this.C.Cartesian3.subtract(this.bounds.center,frame.camera.positionWC,this.origin);
    if(this.dirty)this.upload(frame.context);
    for(const command of this.commands)frame.commandList.push(command);
  }
  upload(context){
    try{
      for(const group of this.groups.values()){
        if(!group.count)continue;
        const batch=group.batch??=createBatch(this,context,group);
        const length=group.count*STRIDE;
        if(group.view?.length!==length)group.view=group.values.subarray(0,length);
        batch.instances.copyFromArrayView(group.view);
        batch.command.instanceCount=group.count;
        if(group.kind==='ground')batch.command.count=this.night>.01?groundCorners.length/8:6;
        this.commands.push(batch.command);
      }
      this.dirty=false;
    }catch{
      this.failed=true;this.commands.length=0;
    }
  }
  release(){
    for(const g of this.groups.values())g.batch?.release();
    this.groups.clear();this.commands.length=0;this.closed=true;
  }
  destroy(){
    if(this.closed)return;
    this.scene.primitives.remove(this.primitive);
    if(!this.closed)this.release();
  }
}

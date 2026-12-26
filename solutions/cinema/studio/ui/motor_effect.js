// A visual fault local to one Cinema rig. Nothing is sent to the aircraft
// model or simulator. The shaft pivot follows tilt and turntable transforms,
// while smoke rises in the stage's vertical axis.
export const MOTOR_EFFECTS={off:'정상',stop:'모터 정지',smoke:'연기',fire:'화염과 연기',arc:'전기 스파크'};

// Only label quadrants when the rig actually has four distinct corners.
// Export order varies by airframe. The camera and the turntable can rotate.
export function motorLabels(parts,table,facing){
  const numbers=parts.map((_,i)=>String(i+1));
  if(parts.length!==4)return numbers;
  const a=facing*Math.PI/180,s=Math.sin(a),c=Math.cos(a);
  const axes=parts.map(({node})=>{
    const {x,z}=table.worldToLocal(node.getWorldPosition(node.position.clone()));
    return [x*s+z*c,z*s-x*c];
  });
  const mean=k=>axes.reduce((total,p)=>total+p[k]/4,0);
  const front=mean(0),right=mean(1);
  const corners=axes.map(([x,y])=>x>front?(y>right?'전방 우':'전방 좌'):(y>right?'후방 우':'후방 좌'));
  if(new Set(corners).size!==4)return numbers;
  return numbers.map((id,i)=>id+' ('+corners[i]+')');
}

const vertex=`
  attribute vec4 seed;
  uniform float clock,scale,mode;
  varying vec2 coord;
  varying vec3 tint;
  varying float strength,age;
  void main(){
    float spark=step(2.5,mode);
    float flame=(1.-spark)*step(1.5,mode)*step(seed.w,.58);
    float ember=step(.92,seed.w)*step(1.5,mode);
    float rate=mix(.38,1.75,flame)+spark*3.2+ember*.65;
    float t=fract(seed.x+clock*rate*(.75+seed.z*.48));
    age=t;
    float a=6.283*seed.y;
    vec3 drift=vec3(cos(a),0.,sin(a));
    vec3 center=drift*(.09+.23*t)*seed.z;
    center.y=t*(2.45+seed.z*.82);
    center.x+=.56*t*t+.13*t*sin(t*7.+clock*2.);
    center.z+=.14*t*sin(t*9.+clock*1.4);
    float size=.19+t*.76;
    tint=mix(vec3(.085,.09,.105),vec3(.29,.29,.3),seed.y*.64+t*.36);
    strength=.48*(1.-t)*smoothstep(0.,.14,t);
    if(flame>.5){
      center=drift*(.21-t*.12)*seed.z;
      center.y=t*(.95+.61*seed.z);
      center.x+=.13*t+.09*sin(clock*8.+t*4.)*t;
      size=.14+.27*(1.-t);
      tint=mix(vec3(6.,2.95,.42),vec3(2.2,.074,.007),smoothstep(.04,.81,t));
      strength=.86*(1.-t*t);
    }
    if(spark+ember>.5){
      center=drift*t*(.43+seed.z*.68);
      center.y=(.4+seed.w)*t-1.45*t*t;
      tint=vec3(.75,2.8,6.);
      size=.016+.025*(1.-t);
      if(spark<.5){center.y+=1.55*t;size=.025;tint=vec3(5.,.94,.02);}
      strength=1.-t*t;
    }
    vec4 eye=modelViewMatrix*vec4(center*scale,1.);
    coord=position.xy*2.;
    eye.xy+=coord*size*scale;
    gl_Position=projectionMatrix*eye;
  }`;
const fragment=`
  varying vec2 coord;
  varying vec3 tint;
  varying float strength,age;
  void main(){
    float r=length(coord);
    float edge=r+.06*sin(coord.x*11.+age*9.)*sin(coord.y*9.-age*5.);
    gl_FragColor=vec4(tint,strength*(1.-smoothstep(.06,1.,edge)));
  }`;

function particles(T,uniforms){
  const geometry=new T.InstancedBufferGeometry().copy(new T.PlaneGeometry(1,1));
  const count=142,values=new Float32Array(count*4);
  let state=937;
  for(let i=0;i<values.length;i++){
    state=(Math.imul(1664525,state)+1013904223)>>>0;
    values[i]=state/4294967296;
  }
  geometry.instanceCount=count;
  geometry.setAttribute('seed',new T.InstancedBufferAttribute(values,4));
  const mesh=new T.Mesh(geometry,new T.ShaderMaterial({uniforms,vertexShader:vertex,fragmentShader:fragment,
    transparent:true,depthWrite:false,side:T.FrontSide}));
  mesh.frustumCulled=false;mesh.renderOrder=6;
  return mesh;
}

export class MotorEffect{
  constructor(T,scene){
    this.T=T;this.scene=scene;this.time=0;
  }
  select(rotors,{motor,fault},angle){
    const part=fault!=='off'&&Object.hasOwn(MOTOR_EFFECTS,fault)?rotors[motor]:null;
    if(this.part!==part)this.angle=angle;
    this.partCount=rotors.length;this.part=part;
    this.mode=part?fault:'off';
    if(this.group)this.group.visible=this.animated;
  }
  get animated(){return ['smoke','fire','arc'].includes(this.mode);}
  build(){
    const T=this.T,group=this.group=new T.Group();
    group.name='motor_effect';
    this.uniforms={scale:{value:1},clock:{value:0},mode:{value:0}};
    this.cloud=particles(T,this.uniforms);
    this.lamp=new T.PointLight(0xff7a24,0);
    const arc=new T.BufferGeometry();
    this.wire=new T.BufferAttribute(new Float32Array(3*3*12*2),3);
    arc.setAttribute('position',this.wire);
    this.arc=new T.LineSegments(arc,new T.LineBasicMaterial({color:new T.Color(.72,2.8,5)}));
    this.arc.frustumCulled=false;
    group.add(this.cloud,this.lamp,this.arc);this.scene.add(group);
  }
  pose(radius){
    if(!this.animated)return;
    if(!this.group)this.build();
    const clock=this.time,arc=this.mode==='arc',fire=this.mode==='fire';
    const size=radius*Math.min(.19,.42/Math.sqrt(this.partCount));
    this.part.node.getWorldPosition(this.group.position);
    this.uniforms.clock.value=clock;
    this.uniforms.scale.value=size;
    this.uniforms.mode.value=arc?3:fire?2:1;
    this.lamp.color.set(arc?0x4aafff:0xff6622);
    this.lamp.distance=size*3.2;
    this.lamp.intensity=(arc?2.4:fire?3.7:0)*size*size*(1+.12*Math.sin(clock*8));
    this.lamp.position.y=.13*size;
    this.arc.visible=arc;
    if(!arc)return;
    let i=0;
    for(let branch=0;branch<3;branch++){
      const a=branch*2.1+.7*Math.sin(clock*4+branch);
      let x=0,y=0,z=0;
      for(let j=1;j<=12;j++){
        const u=j/12,reach=u*size*(.76+branch*.09);
        const jitter=.085*size*Math.sin(17*j+clock*37+branch*1.7);
        this.wire.setXYZ(i++,x,y,z);
        x=Math.cos(a)*reach+jitter;y=reach*(branch===1?-.3:.48)+jitter;z=Math.sin(a)*reach-jitter;
        this.wire.setXYZ(i++,x,y,z);
      }
    }
    this.wire.needsUpdate=true;
  }
  dispose(){
    this.part=null;this.mode='off';
    this.group?.removeFromParent();
    for(const mesh of [this.cloud,this.arc]){mesh?.geometry.dispose();mesh?.material.dispose();}
    this.lamp?.dispose();this.group=null;
  }
}

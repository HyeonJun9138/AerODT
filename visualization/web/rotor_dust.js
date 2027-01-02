// Dry pavement: dense, low fans, finer drifting dust and short-lived grains under the rotors.
//
// In rain and snow the same air throws up water and powder, which is drawn with the drops (rotor_spray.js). Here it is dry.
// It starts under the edge of the rotors, slows down as it spreads and thins out within a dozen metres; it is there only
// while they turn close above the floor of a deck the eye is near to. One small mesh, one draw, nothing at all otherwise.
//
// A picture of the air and no measurement of it: nothing here acts on the aircraft.
import {deckUnder} from './rotor_disks.js';
import {FLIGHT_MAX_RADPS,MAX_STEP_S,WIDE_ROTOR_CHANNELS,WIDE_EXPOSURE_UNIFORM} from './rotor_spin.js';

// Four jets share a group on a quad. Larger rigs keep a tuft for every shaft.
const GROUP=16, BUSY_QUADS=3*GROUP;
export const DUST_QUADS=9*GROUP;
// The clock of the dust wraps after this many seconds, and every puff lives a whole number of times in it.
const ROUND_S=64;
const NEAR=Object.freeze({full:70,gone:125});
const vector=()=>({x:0,y:0,z:0,w:0});
const smooth=(a,b,x)=>{const q=Math.min(1,Math.max(0,(x-a)/(b-a)));return q*q*(3-2*q);};

// Shared by what drifts in the air here and in flight_airflow.js: soft tufts without an edge or a repeat to be seen.
export const TUFTS_GLSL=`
float lattice(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float tufts(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(lattice(i),lattice(i+vec2(1.,0.)),f.x),mix(lattice(i+vec2(0.,1.)),lattice(i+vec2(1.,1.)),f.x),f.y);}`;

const VERTEX=`
in vec3 corner;
uniform vec4 u_under;    // floor from the eye in east, north, up (m), strength
uniform float u_settling; // seconds since the last emission at touchdown
uniform vec4 u_blow;     // live quad budget, time, relative drift east and north (m/s)
uniform vec4 u_jets[${WIDE_ROTOR_CHANNELS}]; // per-shaft floor centre east and north of the aircraft, radius, visibility
uniform vec3 u_lift;     // number of footprints, loose soil fraction, smoothed rotor share
uniform vec3 u_east;
uniform vec3 u_north;
out vec4 v_puff;
out vec2 v_seed;
void main(){
  float id=corner.z,slot=mod(id,u_lift.x),batch=floor(id/u_lift.x);
  vec4 jet=u_jets[int(slot)];
  // Assign a tuft to each shaft before adding coarser particles.
  float grain=step(1.5,mod(batch,4.)),fine=mod(batch,2.);
  float live=clamp(u_blow.x/${GROUP}.-floor(id/${GROUP}.),0.,1.);
  vec2 seed=fract(vec2(.37,.11)+id*vec2(.7548777,.5698403));
  float lives=floor(mix(mix(36.,22.,fine),50.,grain)+seed.y*12.);
  float turn=u_blow.y*lives/${ROUND_S}.+seed.x,age=fract(turn);
  // Do not respawn particles born after the motors idled on the deck.
  if(age*${ROUND_S}.<u_settling*lives){gl_Position=vec4(2.,2.,2.,1.);return;}
  // Change heading only between lives. Bias the outflow away from the fuselage.
  float angle=6.2831853*(id*.618034+mod(floor(turn),lives)*.381966);
  float strength=clamp(u_lift.z*jet.w,0.,1.);
  // Opposing curls along the rolling front. Grains hop out on a shorter,
  // flatter path while suspended fines turn and follow the crosswind.
  float curl=sin(age*4.7+seed.y*17.)*age*(.48+.24*fine)*(1.-grain)*strength;
  vec2 way=normalize(vec2(cos(angle+curl),sin(angle+curl))+.52*jet.xy/max(1.,length(jet.xy)));
  float spread=age*(2.-age),force=u_under.w*jet.w;
  float reach=jet.z*(.43+.41*seed.y)+spread*(4.2+4.4*seed.x)*(.27+.73*strength)*mix(1.,.66,grain);
  vec3 at=u_under.xyz;
  at.xy+=jet.xy+way*reach+u_blow.zw*age*age*mix(mix(.82,1.8,fine),.28,grain);
  float width=(.54+spread*1.87)*(.87+.36*seed.y)*(.58+.42*strength);
  float high=width*mix(.24,.41,fine);
  float lifting=age*(1.-age)*strength;
  at.z+=mix(high+.04+lifting*(.44+fine*(1.+2.6*seed.x)+abs(curl)),.025+lifting*(1.+2.8*seed.y),grain);
  float there=smoothstep(0.,.14,age)*(1.-smoothstep(mix(.29,.52,grain),1.,age));
  float alpha=live*force*there*smoothstep(2.,5.5,length(at))*mix(mix(.56,.32,fine),.79,grain);
  alpha*=mix(.86,1.21,u_lift.y)*mix(1.,smoothstep(.22,.89,strength),grain);
  vec3 up=cross(u_east,u_north);
  vec3 eye=czm_viewRotation*(mat3(u_east,u_north,up)*at);
  vec4 clip=czm_projection*vec4(eye,1.);
  // In a bank keep the fan parallel to the deck. Seen from above it fills out.
  vec3 top=czm_viewRotation*up;
  float above=abs(dot(normalize(eye),top));
  vec2 rise=dot(top.xy,top.xy)>.0001?normalize(top.xy):vec2(0.,1.);
  vec2 radii=vec2(width,mix(high,width*.82,smoothstep(.22,.94,above)));
  if(grain>.5){
    float metre=czm_viewport.w*czm_projection[1][1]*.5/max(clip.w,.1);
    float pixels=max(.01,(.017+.021*seed.y)*metre);
    radii=vec2(1.38,.94)*max(pixels,1.36)/metre;
    alpha*=min(1.,pixels);
  }
  vec2 spot=mat2(rise.y,-rise.x,rise.x,rise.y)*(corner.xy*radii);
  clip.xy+=spot*vec2(czm_projection[0][0],czm_projection[1][1]);
  v_puff=vec4(corner.xy,alpha,grain);
  v_seed=vec2(id*5.17+seed.x*3.,age*1.8);
  gl_Position=alpha>.003&&clip.w>.3?clip:vec4(2.,2.,2.,1.);
}`;

const FRAGMENT=`
in vec4 v_puff;
in vec2 v_seed;
uniform float u_day;
uniform vec3 u_lift;
${TUFTS_GLSL}
void main(){
  float body=1.-dot(v_puff.xy,v_puff.xy);
  if(body<=0.)discard;
  // Pale pavement fines. Larger grains catch less light but keep the same tint.
  vec3 dust=mix(vec3(.845,.841,.832),vec3(.78,.656,.498),u_lift.y)*mix(.21,1.,u_day);
  if(v_puff.w>.5){
    out_FragColor=vec4(dust*.93,v_puff.z*body);
    return;
  }
  vec2 p=v_puff.xy*vec2(2.15,1.34)+v_seed;
  float n=.61*tufts(p)+.39*tufts(p*2.83+4.1);
  float a=v_puff.z*body*smoothstep(.23,.80,n+.25*body)*(.84-.28*v_puff.y);
  if(a<.002)discard;
  out_FragColor=vec4(dust*(.88+.2*n),a);
}`;

// The visible rotor share from the current flight. A recording without a
// speed measurement can still fall back to the rotating blade meshes.
export function shaftShare(state,source,disks){
  if(source?.hover_rpm>0&&state?.rotors_rpm?.length){
    let fastest=0;
    for(const rpm of state.rotors_rpm)if(Number.isFinite(rpm))fastest=Math.max(fastest,rpm);
    return Math.min(1,fastest/source.hover_rpm);
  }
  // Reference tangential speed for the rotor's drawn radius, independent
  // of blade count or shutter. Prefer the displayed pilot sample to an
  // older summary still held by the map.
  let radius=0,tip=-1;
  if(disks)for(const disk of disks){
    if(!(disk?.r>0))continue;
    radius=Math.max(radius,disk.r);
    if(Number.isFinite(disk.radps))tip=Math.max(tip,disk.r*Math.abs(disk.radps));
  }
  if(tip>=0)return Math.min(1,tip/117);
  if(!Number.isFinite(state?.rotor_radps))return null;
  return Math.max(0,Math.min(1,state.rotor_radps*(radius||1.1)/117));
}

export function washOf(spin,standing){
  return smooth(.19,1,spin||0)*(standing?.39:1);
}

export class RotorDust{
  constructor(C,scene,handheld=false){
    Object.assign(this,{C,scene,handheld,armed:false,force:0,settling:0,clock:0,at:null,spun:0,angle:NaN,primitive:null,command:null});
    this.under=vector();this.blow=vector();this.jets=Array.from({length:WIDE_ROTOR_CHANNELS},vector);
    this.lift={x:4,y:0,z:0};
  }
  // Use each footprint, including rear or outer rows on six- to eighteen-rotor aircraft.
  // A small display or a seat without lines uses the same buffer as a single broad fan.
  footprints(disks){
    const count=Math.min(disks?.length??0,WIDE_ROTOR_CHANNELS);
    this.lift.x=count||4;
    let flow=null;
    for(let i=0;i<this.lift.x;i++){
      const jet=this.jets[i],disk=disks?.[i];
      jet.x=disk?.east??0;jet.y=disk?.north??0;
      jet.z=disk?.r??this.radius;jet.w=count?(disk?.visibility??0):1;
      if(Number.isFinite(disk?.speed))jet.w*=.5+.5*smooth(3,22,disk.speed);
      if(jet.w>0&&disk)flow=disk;
    }
    if(flow){
      this.blow.z=.5*Math.max(-14,Math.min(14,flow.driftE??0));
      this.blow.w=.5*Math.max(-14,Math.min(14,flow.driftN??0));
    }
    return !count||Boolean(flow);
  }
  // fieldHeight is the drawn height above a practice field, never an ellipsoid altitude.
  update(rig,decks,p,now,{standing=false,held=false,still=false,lean=false,detail=1,disks,fieldHeight,loose=false,shaft=null}={}){
    const model=rig?.model;
    if(this.model!==model){this.rest();this.model=model;}
    this.armed=false;
    const values=this.scene.aerodtAtmosphere?.values,wx=p?.precipitation,passed=Math.min(.1,Math.max(0,(now-(this.at??now))/1000));
    this.at=now;
    // Allow the lifting dust to fade under the first drops of a weather change.
    const dry=wx?1-smooth(.01,.12,(wx.rain||0)+(wx.snow||0)):0;
    let wanted=0,settle=false;
    if(dry&&values&&!still&&(decks?.size||Number.isFinite(fieldHeight))&&model?.show&&model.ready&&!model.isDestroyed?.()&&model.modelMatrix){
      const spin=shaft??this.spin(rig,passed),wash=washOf(spin,standing);
      if(wash>0||(standing&&this.force>0)){
        const floor=this.stand(model,decks,values,wx.wind,fieldHeight);
        wanted=floor*wash*dry;
        this.lift.y=loose&&!this.deck?1:0;
        if(!held&&wash>0)this.lift.z+=(spin-this.lift.z)*(1-Math.exp(-passed*5));
        settle=standing&&floor>0&&this.height<.55&&!wash&&this.force>0;
        if(wanted>0&&!this.footprints(disks))wanted=0;
      }
    }
    if(!wanted&&!settle){this.force=this.settling=this.lift.z=0;return;}
    // The suspended dust follows the flight clock, including a pause.
    if(!held){
      this.clock=(this.clock+passed*(settle?1:.46+.54*this.lift.z))%ROUND_S;
      this.settling=settle?this.settling+passed:0;
      const rate=settle?2.9:wanted>this.force?2.2:1.4;
      this.force+=(wanted-this.force)*(1-Math.exp(-passed*rate));
    }
    if(this.force<.02){if(settle)this.force=this.settling=0;return;}
    this.under.w=this.force*this.fade;this.blow.y=this.clock;
    if(this.under.w<.01)return;
    this.day=p.tones?.daylight??1;
    this.air=values;
    this.blow.x=lean||this.handheld?Math.max(GROUP,Math.ceil(this.lift.x/GROUP)*GROUP):BUSY_QUADS+(DUST_QUADS-BUSY_QUADS)*detail;
    this.count=lean||this.handheld?Math.max(lean?8:12,this.lift.x):GROUP*Math.ceil(this.blow.x/GROUP);
    if(!this.primitive)this.attach();
    this.armed=true;
  }
  // How fast the rotors turn, from 0 to 1: the strength of their blur meshes (rotor_spin.js) or, for a type that has none,
  // how far its blades have gone since the last picture.
  spin(rig,passed){
    const exposure=rig.model.customShader?.uniforms?.u_rotorExposure?.value;
    if(exposure){
      let peak=Math.max(exposure.x,exposure.y,exposure.z,exposure.w);
      const wide=rig.model.customShader.uniforms[WIDE_EXPOSURE_UNIFORM]?.value;
      if(wide)for(let i=0;i<16;i++)peak=Math.max(peak,wide[i]||0);
      return peak;
    }
    const angle=rig.rotors?.angle,turn=angle-this.angle;this.angle=angle;
    if(passed>0&&Number.isFinite(turn)){
      const share=(turn<0?turn+2*Math.PI:turn)/(Math.min(passed,MAX_STEP_S)*FLIGHT_MAX_RADPS);
      this.spun+=(Math.min(1,share)-this.spun)*(1-Math.exp(-passed*5));
    }
    return this.spun;
  }
  // The floor under the aircraft in the ground frame of the air pass, from the eye. Returns how much of it all there is.
  stand(model,decks,{east,north},wind,fieldHeight){
    const {C}=this,m=model.modelMatrix,eye=this.scene.camera?.positionWC;
    if(!eye||!east||!north)return 0;
    const x=m[12]-eye.x,y=m[13]-eye.y,z=m[14]-eye.z,near=1-smooth(NEAR.full,NEAR.gone,Math.hypot(x,y,z));
    if(!near)return 0;
    const local=this.local??=new C.Cartesian3(),deck=deckUnder(C,decks,m,local);
    const height=deck?.height??fieldHeight;
    this.deck=Boolean(deck);
    if(!(height>=-.45&&height<8))return 0;
    const amount=(1-smooth(.15,8,height))*(deck?smooth(3,10,deck.margin):1);
    this.height=height;
    this.fade=1-smooth(5.5,8,height);
    if(!amount)return 0;
    const ux=east.y*north.z-east.z*north.y,uy=east.z*north.x-east.x*north.z,uz=east.x*north.y-east.y*north.x;
    this.under.x=x*east.x+y*east.y+z*east.z;this.under.y=x*north.x+y*north.y+z*north.z;this.under.z=x*ux+y*uy+z*uz-height;
    this.radius=Math.min(9,Math.max(3,(model.boundingSphere?.radius||8)*.55));
    this.blow.z=(wind?.[0]??0)*.5;this.blow.w=(wind?.[1]??0)*.5;
    return near*amount;
  }
  rest(){this.armed=false;this.model=null;this.force=this.settling=this.lift.z=0;this.at=null;this.spun=0;this.angle=NaN;}
  attach(){
    let closed=false;
    this.primitive=this.scene.primitives.add({update:frame=>this.draw(frame),isDestroyed:()=>closed,destroy:()=>{
      closed=true;this.command?.vertexArray.destroy();this.command?.shaderProgram.destroy();this.command=this.primitive=null;}});
  }
  draw(frame){
    const {C}=this;
    if(!this.armed||!frame.passes.render||frame.mode!==C.SceneMode.SCENE3D)return;
    // The ring is laid out for the eye of the flight. A cockpit's camera screen is drawn before it without one.
    this.armed=false;
    const command=this.command??=this.createCommand(frame.context),{center}=command.boundingVolume;
    C.Cartesian3.multiplyByScalar(frame.camera.directionWC,6,center);C.Cartesian3.add(frame.camera.positionWC,center,center);
    command.offset=0;command.count=this.count*6;
    frame.commandList.push(command);
  }
  createCommand(context){
    const {C}=this,data=new Float32Array(DUST_QUADS*18);
    for(let i=0;i<DUST_QUADS;i++)data.set([-1,-1,i,1,-1,i,1,1,i,-1,-1,i,1,1,i,-1,1,i],i*18);
    const vertexBuffer=C.Buffer.createVertexBuffer({context,typedArray:data,usage:C.BufferUsage.STATIC_DRAW});
    return new C.DrawCommand({owner:this,pass:C.Pass.TRANSLUCENT,primitiveType:C.PrimitiveType.TRIANGLES,executeInClosestFrustum:true,
      vertexArray:new C.VertexArray({context,attributes:[{index:0,vertexBuffer,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT}]}),
      shaderProgram:C.ShaderProgram.fromCache({context,attributeLocations:{corner:0},vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),
        fragmentShaderSource:new C.ShaderSource({sources:[FRAGMENT]})}),
      boundingVolume:new C.BoundingSphere(new C.Cartesian3(),1),
      renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,blending:C.BlendingState.ALPHA_BLEND}),
      uniformMap:{u_under:()=>this.under,u_blow:()=>this.blow,u_day:()=>this.day,u_settling:()=>this.settling,
        u_jets:()=>this.jets,u_lift:()=>this.lift,
        u_east:()=>this.air.east,u_north:()=>this.air.north}});
  }
  destroy(){
    if(this.primitive)this.scene.primitives.remove(this.primitive);
    this.rest();
  }
}

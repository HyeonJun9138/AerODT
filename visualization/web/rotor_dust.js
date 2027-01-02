// The air of the rotors on the ground: what they throw at the floor runs out along it, rolls up at its front and carries
// what lies there. Dry, that is fine pale dust; in rain the mist and the drops off the wet pavement; in snow the powder.
// Always in the white of the light of the hour, never the colour of soil, and nothing but air and particles.
//
// Everything follows the speed of the rotors. The thrust, and with it how much air there is, goes with its square: a
// slow rotor stirs a faint ring under itself, one at hover speed sends the sheet a dozen metres out.
// Three kinds of quads in one small mesh and one draw: streaks that lie on the floor, billows that stand over it, grains.
// Nothing at all when the rotors stand still, high over the floor or far from the eye.
//
// A picture of the air and no measurement of it: nothing here acts on the aircraft.
import {deckUnder} from './rotor_disks.js';
import {FLIGHT_MAX_RADPS,MAX_STEP_S,WIDE_ROTOR_CHANNELS,WIDE_EXPOSURE_UNIFORM} from './rotor_spin.js';

// The quads are shared out between the rotors, so that the first of them, all a small display draws, still reach every shaft.
const GROUP=16, BUSY_QUADS=6*GROUP, SMALL_QUADS=64;
export const DUST_QUADS=18*GROUP;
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
uniform vec4 u_lift;     // number of footprints, loose soil fraction, smoothed rotor share, size against KP-2A's
uniform vec2 u_fallen;   // what lies on the floor: water, snow
uniform vec3 u_east;
uniform vec3 u_north;
out vec4 v_puff;
out vec4 v_seed;
void main(){
  gl_Position=vec4(2.,2.,2.,1.);
  float id=corner.z,slot=mod(id,u_lift.x),batch=floor(id/u_lift.x),role=mod(batch,4.);
  vec4 jet=u_jets[int(slot)];
  // One streak for every shaft, then a billow, a second streak and a grain.
  float grain=step(2.5,role),billow=step(.5,role)*step(role,1.5),streak=1.-grain-billow;
  float live=clamp(u_blow.x/${GROUP}.-floor(id/${GROUP}.),0.,1.);
  vec2 seed=fract(vec2(.37,.11)+id*vec2(.7548777,.5698403));
  float lives=floor(44.*streak+22.*billow+58.*grain+seed.y*12.);
  float turn=u_blow.y*lives/${ROUND_S}.+seed.x,age=fract(turn);
  // Do not respawn particles born after the motors idled on the deck.
  if(age*${ROUND_S}.<u_settling*lives)return;
  // Change heading only between lives. Bias the outflow away from the fuselage.
  float angle=6.2831853*(id*.618034+mod(floor(turn),lives)*.381966);
  float share=clamp(u_lift.z,0.,1.),power=share*share,size=u_lift.w;
  // Opposing curls along the rolling front; the streaks run straight.
  float side=mix(-1.,1.,step(.5,fract(seed.x*13.7)));
  float curl=side*age*age*(.55*billow+.16*streak)*share;
  vec2 way=normalize(vec2(cos(angle+curl),sin(angle+curl))+.52*jet.xy/max(1.,length(jet.xy)));
  vec2 across=vec2(-way.y,way.x);
  // Fast off the rotor, slower as the sheet spreads: it piles up at a front that lies further out the faster they turn.
  float spread=age*(2.-age);
  float run=(1.25+6.6*power)*(.74+.52*seed.x)*(streak+.94*billow+1.12*grain);
  vec3 at=u_under.xyz;
  at.xy+=jet.xy+way*(jet.z*(.36+.5*seed.y)+size*spread*run)+u_blow.zw*age*age*(.7*streak+1.5*billow+.35*grain);
  float snow=u_fallen.y,water=u_fallen.x;
  float there=smoothstep(0.,.16,age)*(1.-smoothstep(mix(.34,.6,grain),1.,age));
  float alpha=live*u_under.w*jet.w*there*smoothstep(2.,5.5,length(at)/max(size,.12));
  vec3 up=cross(u_east,u_north);
  mat3 local=mat3(u_east,u_north,up);
  vec3 top=czm_viewRotation*up;
  vec4 clip;
  vec2 speck=vec2(side*age*1.7,age);
  if(streak>.5){
    // Flat on the floor, widening outwards, its front lifted a little.
    float longer=size*(.6+2.05*spread)*(.5+.5*share)*(.8+.5*seed.y);
    float wide=size*(.46+1.42*spread)*(.72+.5*seed.x);
    vec3 p=at;
    p.xy+=way*corner.y*longer+across*corner.x*wide*(1.+.34*corner.y);
    p.z+=.035+.0009*mod(id,32.)+size*(.5+.5*corner.y)*age*power*(.16+.3*snow);
    clip=czm_projection*vec4(czm_viewRotation*(local*p),1.);
    // Seen along the floor a flat sheet is a line: the billows are what stands there.
    alpha*=mix(.53,.6,snow)*mix(.45,1.,smoothstep(.05,.34,abs(dot(normalize(at),vec3(0.,0.,1.)))));
  }else{
    float lifting=age*(1.-.45*age)*power;
    float wide=size*(.42+1.72*spread)*(.55+.45*share)*(.8+.45*seed.y);
    float high=wide*(.34+.2*seed.x+.16*snow-.08*water);
    at.z+=mix(high*.82+size*lifting*(.3+1.25*seed.x)*(1.+.55*snow-.4*water),
      .03+size*4.*age*(1.-age)*power*(.16+.85*seed.y*seed.y)*(1.+.5*snow),grain);
    vec3 eye=czm_viewRotation*(local*at);
    clip=czm_projection*vec4(eye,1.);
    // In a bank keep the fan parallel to the deck. Seen from above it fills out.
    float above=abs(dot(normalize(eye),top));
    vec2 rise=dot(top.xy,top.xy)>.0001?normalize(top.xy):vec2(0.,1.);
    vec2 radii=vec2(wide,mix(high,wide*.82,smoothstep(.22,.94,above)));
    alpha*=.4;
    if(grain>.5){
      // A short trail along its own way out.
      vec3 ahead=czm_viewRotation*(local*vec3(way,(1.-2.*age)*.3));
      vec2 trail=ahead.xy-eye.xy/min(eye.z,-.1)*ahead.z;
      rise=dot(trail,trail)>.0001?normalize(trail):rise;
      float metre=czm_viewport.w*czm_projection[1][1]*.5/max(clip.w,.1);
      float pixels=max(.01,(.007+.01*seed.y*seed.y)*mix(1.,1.45,snow)*min(1.,.4+.6*size)*metre);
      float fine=max(pixels,mix(.95,.74,water));
      // A handful of them in one quad: a cell of it is a third of its width.
      radii=size*(.24+.62*spread)*vec2(1.,1.25);
      speck=vec2(min(.3,fine*1.5/(radii.x*metre)),1.+(1.-age)*power*mix(2.6,.8,snow));
      alpha*=1.9*min(1.,pixels/fine)*smoothstep(.16,.8,share)*(1.+.35*water);
    }
    vec2 spot=mat2(rise.y,-rise.x,rise.x,rise.y)*(corner.xy*radii);
    clip.xy+=spot*vec2(czm_projection[0][0],czm_projection[1][1]);
  }
  alpha*=1.+.22*u_lift.y+.34*snow-water*(.42-.42*grain);
  // Fewer quads carry as much air between them: a busy machine and a phone see the same sheet, only plainer.
  alpha*=pow(${DUST_QUADS}./max(u_blow.x,1.),.34);
  if(alpha<=.003||clip.w<=.3)return;
  v_puff=vec4(corner.xy,alpha,role);
  v_seed=vec4(id*5.17+seed.x*3.,age*1.8*(1.-grain)+floor(turn)*grain,speck);
  gl_Position=clip;
}`;

const FRAGMENT=`
in vec4 v_puff;
in vec4 v_seed;
uniform float u_day;
uniform vec3 u_sky;      // the light of the whole sky at this hour
uniform vec2 u_fallen;
${TUFTS_GLSL}
void main(){
  float body=1.-dot(v_puff.xy,v_puff.xy);
  if(body<=0.)discard;
  // White in the light of the hour: most of the colour of the sky is taken out of it.
  float bright=max(u_sky.r,max(u_sky.g,u_sky.b));
  vec3 lit=mix(u_sky,vec3(bright),mix(.62,.3,max(u_fallen.x,u_fallen.y)))*mix(1.6,1.12,u_day)+mix(.13,.05,u_day);
  if(v_puff.w>2.5){
    vec2 g=v_puff.xy*1.5+1.5,cell=floor(g),key=cell+v_seed.xy*vec2(3.7,5.3);
    vec2 off=vec2(lattice(key),lattice(key+19.7))-.5;
    vec2 q=(g-cell-.5-off*.5)/v_seed.z;
    q.y/=v_seed.w;
    float speck=1.-smoothstep(.25,1.,dot(q,q));
    speck*=v_puff.z*min(1.,body*2.5)*(.35+.9*lattice(key+7.1));
    if(speck<.004)discard;
    out_FragColor=vec4(min(lit*1.05,1.),min(.85,speck));
    return;
  }
  float a,n,water=u_fallen.x;
  if(v_puff.w>.5&&v_puff.w<1.5){
    // A billow turns over as it rolls outwards.
    float c=cos(v_seed.z),s=sin(v_seed.z);
    vec2 p=mat2(c,s,-s,c)*v_puff.xy*vec2(1.9,1.5)*(1.+.5*water)+v_seed.xy;
    n=.58*tufts(p)+.42*tufts(p*2.7+4.1);
    a=body*body*smoothstep(.1,.84,n+.3*body-.1)*1.15;
    lit*=.86+.16*smoothstep(-.7,.6,v_puff.y)+.08*(n-.5);
  }else{
    // Streaks along the way of the air, torn open towards the front.
    vec2 p=vec2(v_puff.x*(1.9+1.5*water)+.34*sin(v_puff.y*2.3+v_seed.z),v_puff.y*(.95+.5*water)-v_seed.w*1.3)+v_seed.xy;
    n=mix(.68,.54,water)*tufts(p)+mix(.32,.46,water)*tufts(p*vec2(2.1,1.8)+7.3);
    float ends=(1.-v_puff.x*v_puff.x)*(1.-v_puff.y*v_puff.y);
    a=ends*ends*mix(smoothstep(.08,.96,n+.16*ends)*1.15,smoothstep(.16,.86,n+.2*ends)*1.3,u_fallen.y);
    lit*=.95+.1*(n-.5);
  }
  a*=v_puff.z;
  if(a<.002)discard;
  out_FragColor=vec4(min(lit,1.),a);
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

// How much air a measured shaft throws down: its thrust, which goes with the square of its speed.
export const blowOf=share=>Math.max(0,Math.min(1,((share||0)**2-.02)/.9));

// The same from the blur of the blades alone, which is full long before the aircraft lifts: held back on the ground.
export function washOf(spin,standing){
  return smooth(.19,1,spin||0)*(standing?.39:1);
}

export class RotorDust{
  constructor(C,scene,handheld=false){
    Object.assign(this,{C,scene,handheld,armed:false,force:0,settling:0,clock:0,at:null,spun:0,angle:NaN,primitive:null,command:null});
    this.under=vector();this.blow=vector();this.jets=Array.from({length:WIDE_ROTOR_CHANNELS},vector);
    this.lift={x:4,y:0,z:0,w:1};this.fallen={x:0,y:0};this.sky={x:.8,y:.87,z:.94};
  }
  // Use each footprint, including rear or outer rows on six- to eighteen-rotor aircraft.
  // A small display or a seat without lines uses the same buffer as a single broad fan.
  footprints(disks){
    const count=Math.min(disks?.length??0,WIDE_ROTOR_CHANNELS);
    this.lift.x=count||4;
    let flow=null,area=0;
    for(let i=0;i<this.lift.x;i++){
      const jet=this.jets[i],disk=disks?.[i];
      jet.x=disk?.east??0;jet.y=disk?.north??0;
      jet.z=disk?.r??this.radius;jet.w=count?(disk?.visibility??0):1;
      if(Number.isFinite(disk?.speed))jet.w*=.5+.5*smooth(3,22,disk.speed);
      if(jet.w>0&&disk){flow=disk;area+=disk.r*disk.r;}
    }
    // A small drone blows a small ring. KP-2A's four rotors together are a disk of 2.34 m.
    if(flow||!count)this.lift.w=Math.min(1.7,Math.max(.08,count?Math.sqrt(area)/2.34:this.radius/4.4));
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
    let wanted=0,settle=false;
    if(wx&&values&&!still&&(decks?.size||Number.isFinite(fieldHeight))&&model?.show&&model.ready&&!model.isDestroyed?.()&&model.modelMatrix){
      const spin=shaft??this.spin(rig,passed),wash=shaft==null?washOf(spin,standing):blowOf(spin);
      if(wash>0||(standing&&this.force>0)){
        const floor=this.stand(model,decks,values,wx.wind,fieldHeight);
        wanted=floor*wash;
        this.lift.y=loose&&!this.deck?1:0;
        // What the weather has left on the floor is what flies, and one turns into the other as it changes.
        this.fallen.x=smooth(.01,.3,wx.rain||0);this.fallen.y=smooth(.01,.3,wx.snow||0);
        if(!held&&wash>0)this.lift.z+=(spin-this.lift.z)*(1-Math.exp(-passed*5));
        settle=standing&&floor>0&&this.height<.55&&!wash&&this.force>0;
        if(wanted>0&&!this.footprints(disks))wanted=0;
      }
    }
    if(!wanted&&!settle){this.force=this.settling=this.lift.z=0;return;}
    // The suspended dust follows the flight clock, including a pause.
    if(!held){
      this.clock=(this.clock+passed*(settle?1:.2+1.05*this.lift.z))%ROUND_S;
      this.settling=settle?this.settling+passed:0;
      const rate=settle?2.9:wanted>this.force?2.2:1.4;
      this.force+=(wanted-this.force)*(1-Math.exp(-passed*rate));
    }
    if(this.force<.02){if(settle)this.force=this.settling=0;return;}
    this.under.w=this.force*this.fade;this.blow.y=this.clock;
    if(this.under.w<.01)return;
    this.day=p.tones?.daylight??1;
    const horizon=p.tones?.horizon;
    if(horizon){this.sky.x=horizon[0];this.sky.y=horizon[1];this.sky.z=horizon[2];}
    this.air=values;
    this.blow.x=lean||this.handheld?GROUP*Math.ceil(Math.max(SMALL_QUADS,2*this.lift.x)/GROUP):BUSY_QUADS+(DUST_QUADS-BUSY_QUADS)*detail;
    this.count=lean||this.handheld?Math.max(SMALL_QUADS,2*this.lift.x):GROUP*Math.ceil(this.blow.x/GROUP);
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
    const amount=(1-smooth(1.2,8,height))*(deck?smooth(3,10,deck.margin):1);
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
        u_jets:()=>this.jets,u_lift:()=>this.lift,u_fallen:()=>this.fallen,u_sky:()=>this.sky,
        u_east:()=>this.air.east,u_north:()=>this.air.north}});
  }
  destroy(){
    if(this.primitive)this.scene.primitives.remove(this.primitive);
    this.rest();
  }
}

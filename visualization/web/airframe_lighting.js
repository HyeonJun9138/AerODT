// Display controls only. No connection to the flight controller or recorder.
// Each model owns its own switches, including while it is paused or unselected.
const lampNames=['nav','strobe','ldg','taxi','defog'];
const components=['x','y','z','w'];
const liveClock=()=>globalThis.performance?.now?.()??0;

// Coordinates of the single blade baked by kp2_outer_skin.fit_wiper, before
// display scale. Use the same sector for motion, wet film and gallery pose.
export const KP2_WIPER=Object.freeze({sill:.65,centre:.001273,inner:.212,outer:.79,park:34*Math.PI/180});

// Both viewers use the normalized rain and snow from the scene, independent
// of flight phase, camera position, rotor speed and landing-light state.
export function wiperDemand(rain,snow,mode='auto'){
  if(mode==='off')return 0;
  if(mode==='low')return .22;
  if(mode==='high')return 1;
  return Math.min(1,rain+.78*snow);
}

// One cycle starts and ends at the side park. Resolve the blade and
// wet-film history from the same phase, even when switching views mid-stroke.
export class WindscreenWiper {
  phase=0;
  history=0;
  rate=0;
  follow(uniforms,dt){
    const sky=uniforms?.u_kp2Sky?.value,pose=uniforms?.u_kp2Wipe?.value;
    return Boolean(sky&&pose&&this.step(wiperDemand(sky.y,sky.z),dt,pose));
  }
  step(wet,dt,out){
    if(!wet&&!this.phase&&!this.history)return false;
    if(!wet&&!this.phase)this.history=0;
    if(wet)this.rate=.48+.58*Math.min(1,wet);
    const advance=wet||this.phase ? this.rate*Math.max(0,Math.min(.2,dt)) : 0;
    this.phase+=advance;
    this.history=Math.min(1,this.history+advance);
    if(this.phase>=1){
      if(wet)this.phase%=1;
      else this.phase=this.history=0;
    }
    const angle=KP2_WIPER.park*(1-Math.cos(2*Math.PI*this.phase));
    out.x=Math.cos(angle);out.y=Math.sin(angle);
    out.z=this.phase;out.w=this.history;
    return true;
  }
}

export class OverheadLights{
  constructor(model,reflector,drive){
    this.model=model;
    this.wiper=new WindscreenWiper();
    this.reflector=reflector;
    this.drive=drive;
    this.lockLanding=this.lockTaxi=false;
    this.values=[true,true,false,false,true];
    this.fan=2;this.temperature=22;
    this.autoLanding=this.autoTaxi=false;
  }
  status(){
    const [nav,strobe,ldg,taxi,defog]=this.values;
    return {nav,strobe,ldg,taxi,auto:nav&&strobe&&!this.lockLanding&&!this.lockTaxi,defog};
  }
  climate(){
    return {fan:this.fan,temperature:this.temperature};
  }
  adjust(id,step){
    if((id!=='fan'&&id!=='temperature')||(step!==undefined&&step!==1&&step!==-1))return false;
    const min=id==='fan'?0:16,max=id==='fan'?4:28;
    const next=step===undefined?(this[id]===max?min:this[id]+1):
      Math.min(max,Math.max(min,this[id]+step));
    if(this[id]===next)return false;
    this[id]=next;
    this.beginMotion();
    return true;
  }
  observe(input){
    this.airborne=input?.wow===false;
    this.phaseLight=Boolean(input?.light);
    this.autoTaxi=Boolean(this.reflector&&input?.light&&input.wow);
    if(!this.model.customShader?.uniforms?.u_kp2Lamps)this.syncAuto();
    else this.animate();
  }
  syncAuto(wx){
    // Retain the last phase while the simulation is paused. Hysteresis
    // avoids cycling the contactor when the sun is near the horizon.
    this.dark=(wx?.x??1)<(this.dark ? .82 : .70);
    const poor=this.dark||wx?.y>0||wx?.z>0;
    this.autoLanding=Boolean(this.reflector&&this.airborne&&(this.phaseLight||poor));
    if(!this.lockLanding)this.values[2]=this.autoLanding;
    if(!this.lockTaxi)this.values[3]=this.autoTaxi;
    this.drive(this.values[2]||this.values[3]);
  }
  toggle(id){
    if(id==='auto'){
      this.lockLanding=this.lockTaxi=false;
      this.values[0]=this.values[1]=true;
      this.values[2]=this.autoLanding;
      this.values[3]=this.autoTaxi;
    }else{
      const i=lampNames.indexOf(id);
      if(i<0||(!this.reflector&&(id==='ldg'||id==='taxi')))return false;
      this.values[i]=!this.values[i];
      if(id==='ldg')this.lockLanding=true;
      if(id==='taxi')this.lockTaxi=true;
    }
    this.drive(this.values[2]||this.values[3]);
    this.beginMotion();
    return true;
  }
  beginMotion(){
    const u=this.model.customShader?.uniforms,s=u?.u_kp2Lamps?.value;
    if(!s)return;
    const g=u.u_kp2Demist.value;
    this.from=[s.x,s.y,s.z,s.w,g.x,g.z,g.w];
    this.started=liveClock();
  }
  animate(now=liveClock()){
    const u=this.model.customShader?.uniforms,s=u?.u_kp2Lamps?.value;
    if(!s)return;
    const wx=u.u_kp2Sky.value;
    if(this.airborne!==undefined)this.syncAuto(wx);
    const t=this.from?Math.min(1,Math.max(0,(now-this.started)/133)):1;
    const step=t*t*(3-2*t);
    for(let i=0;i<5;i++){
      const goal=Number(this.values[i]);
      const v=this.from?this.from[i]+(goal-this.from[i])*step:goal;
      if(i<4)s[components[i]]=v;
      else u.u_kp2Demist.value.x=v;
    }
    const glass=u.u_kp2Demist.value,fan=this.fan/4,warm=(this.temperature-16)/12;
    glass.z=this.from?this.from[5]+(fan-this.from[5])*step:fan;
    glass.w=this.from?this.from[6]+(warm-this.from[6])*step:warm;
    if(t===1)this.from=null;
    // A bounded optical wet-film estimate, local to this pane. No control
    // signal or measured humidity can be inferred from this effect.
    const dt=Math.min(.2,Math.max(0,(now-(this.last??now))*.001));
    this.last=Math.max(this.last??now,now);
    // The centre detents preserve the nominal clearing time. Warm airflow
    // reduces interior haze, but only DEFOG directs it onto the windshield.
    const flow=glass.z*(.46+1.08*glass.w);
    const wet=this.values[4]?0:Math.min(1,(wx.y+wx.z*.83)*(1.16-.32*flow));
    const tau=wet>glass.y?5.8:(this.values[4]?1.55:4.)/(.54+.92*flow);
    glass.y+=(wet-glass.y)*(1.-Math.exp(-dt/tau));
    const sweep=this.wiper.follow(u,dt);
    return sweep||this.from!=null||Math.abs(wet-glass.y)>.001;
  }
}

// Detailed KP-2 shaders already attenuate the daylight probe per material.
// Other rigs (including distant replacements) see Cesium's noon probe at
// all hours unless we adapt it here. Leave cockpit lighting to CabinLight.
function exteriorFill(C,model,pilot,day) {
  if(!model?.show || model===pilot || !model.ready || model.isDestroyed?.())return;
  const light=model.imageBasedLighting;
  if(!light?.imageBasedLightingFactor)return;
  const t=model.customShader?.uniforms?.u_kp2Sky ? 1 : day;
  const diffuse=.64+1.96*t,specular=.47+.73*t;
  const current=light.imageBasedLightingFactor;
  if(Math.abs(current.x-diffuse)>.001 || Math.abs(current.y-specular)>.001)
    light.imageBasedLightingFactor=new C.Cartesian2(diffuse,specular);
}

// The lever and glass belong to the displayed airframe. They must finish
// moving even without a night post-process, telemetry or playback ticks.
export function updateAirframeLights(globe,exterior,now){
  const {viewer,cockpit,sceneAtmosphere:sky}=globe;
  let rig=exterior;
  if(cockpit?.active){
    const seat=cockpit.single?globe.flightLayer:globe.items?.get(cockpit.entityId);
    rig=seat?.model===cockpit.model?seat:null;
  }
  // The focused rig owns the ground beam, but every visible full cabin
  // needs its own blade and wet history even between telemetry samples.
  let redraw=false;
  function animate(item){
    const model=item?.model;
    if(model?.ready&&model.show!==false&&item.modelAttached!==false&&!model.isDestroyed?.()&&
      item.gear?.lamps?.animate(now))redraw=true;
  }
  animate(rig);
  if(globe.flightLayer!==rig)animate(globe.flightLayer);
  for(const item of globe.entityScene?.residentModels??[]){
    if(item!==rig&&item!==globe.flightLayer&&item.entity?.kind==='uam')animate(item);
  }
  if(redraw)viewer.scene.requestRender?.();
  if(!sky)return;
  const active=sky.active&&!globe.spaceScene?.active&&!globe.is2D();
  const focus=active?rig:null;
  const shown=sky.shown??sky.parameters,wx=shown?.precipitation;
  const day=active ? shown?.tones?.daylight??1 : 1;
  const pilot=cockpit?.active?cockpit.model:null;
  exteriorFill(globe.C,globe.flightLayer?.model,pilot,day);
  for(const item of globe.entityScene?.residentModels??[]){
    if(item.entity?.kind==='uam')exteriorFill(globe.C,item.model,pilot,day);
  }
  sky.lampFocus=focus;
  sky.apronLighting?.update(globe.vertiportLayer?.lights,viewer.camera?.positionWC,day);
  sky.airframeLamps?.update(focus,viewer.camera,day,now,wx);
  if(sky.airframeLamps?.fading)viewer.scene.requestRender?.();
  sky.precipitation?.follow?.(wx?.rain||wx?.snow?focus:null,globe.vertiportLayer?.pilotDetail?.ready,sky.airframeLamps);
}

// The placing alone, for the camera as it stands: where that eye is over
// the decks already lit and beside the aircraft whose lamps are drawn.
// Nothing is animated, chosen or uploaded. A second picture of the same
// scene from another eye (the cockpit's camera view, shared_view_camera.js)
// asks for this before it is drawn and again once the camera is back.
export function bindAirframeView(globe,now){
  const {viewer,sceneAtmosphere:sky}=globe;
  if(!sky)return;
  const active=sky.active&&!globe.spaceScene?.active&&!globe.is2D();
  const shown=sky.shown??sky.parameters,wx=shown?.precipitation;
  const day=active ? shown?.tones?.daylight??1 : 1;
  const focus=active ? sky.lampFocus??null : null;
  sky.apronLighting?.bind(viewer.camera?.positionWC,day);
  sky.airframeLamps?.update(focus,viewer.camera,day,now,wx);
  sky.precipitation?.follow?.(wx?.rain||wx?.snow?focus:null,globe.vertiportLayer?.pilotDetail?.ready,sky.airframeLamps);
}

// Nearby lamps on the articulated KP-2A. No billboard, bloom texture or
// extra camera. The street/atmosphere pass already knows the nearest depth.
// Axes below are the GLB's (+X nose, +Y up, +Z starboard), before Cesium's
// up-axis rotation. All dimensions in the shader are in those file units.
// `slot` names the uniforms of one of the two aircraft the pass can light: '' the one flown or in focus, 'B' another
// pilot's beside it (peer_aircraft.js). A slot nobody lights costs the pass one comparison.
export class AirframeLamps {
  constructor(C,slot=''){
    const eye=this.eye=new C.Cartesian4(),nose=this.nose=new C.Cartesian4(),top=this.top=new C.Cartesian4();
    const bank=this.bank=new C.Cartesian4(1,1,0,0);
    const hull=this.hull=new C.Cartesian4();
    const values={u_wetHull:()=>hull,u_lampLift:()=>this.skid ? .15364 : 0,u_lampEye:()=>eye,u_lampNose:()=>nose,u_lampTop:()=>top,u_lampBank:()=>bank};
    this.uniforms=Object.fromEntries(Object.entries(values).map(([name,value])=>[name+slot,value]));
  }
  update(rig,camera,daylight,now=liveClock(),precipitation){
    const {eye,nose,top,projector}=this;
    this.projector=null;this.fading=false;
    eye.w=nose.w=this.hull.w=0;
    const model=rig?.model;
    const wet=Math.min(1,Math.max(0,(precipitation?.rain||0)+(precipitation?.snow||0)));
    if(!model?.ready||!model.show||model.isDestroyed?.()||!(daylight<.94||wet>0))return;
    // The displayed model is mounted at wheel level. Use its camera-relative origin for
    // wet pavement even on aircraft without lamps, and never the height in an old sample.
    const m=model.modelMatrix,p=camera?.positionWC,scale=model.scale;
    if(!m||!p)return;
    const x=p.x-m[12],y=p.y-m[13],z=p.z-m[14],d2=x*x+y*y+z*z;
    if(precipitation?.rain>0&&d2<675*675){
      const radius=model.boundingSphere?.radius;
      if(radius>0&&Number.isFinite(radius)){
        this.hull.x=-x;this.hull.y=-y;this.hull.z=-z;this.hull.w=radius;
      }
    }
    const wheel=rig.gearSpec?.light?.on==='KP2A_gear_taxi_light_on';
    if(!wheel&&rig.gearSpec?.legs?.[0]?.piston!=='KP2A_SKID_gear')return;
    if(!(scale>0&&d2<150*150))return;
    const t=Math.min(1,(150-Math.sqrt(d2))/64);
    const dark=Math.min(1,Math.max(0,(.94-daylight)*1.65));
    eye.x=(x*m[0]+y*m[1]+z*m[2])/scale;
    eye.y=(x*m[8]+y*m[9]+z*m[10])/scale;
    eye.z=-(x*m[4]+y*m[5]+z*m[6])/scale;
    eye.w=t*t*(3-2*t)*Math.max(dark*dark*(3-2*dark),wet>0 ? .37+.5*wet : 0);
    nose.x=m[0];nose.y=m[1];nose.z=m[2];
    // The automatic lamp switches off when a stopped landing becomes gate-in.
    // Ease only its projected pool. Switches, gear state, strobes and a newly
    // selected rig must still reflect their own inputs immediately.
    const target=(wheel||rig.gear?.light?.fixed)&&rig.gear?.light?.on?1:0,lamps=rig.gear?.lamps;
    const auto=lamps&&!lamps.lockLanding&&!lamps.lockTaxi;
    const dt=now-this.beamTime;
    let level=target;
    if(auto&&projector===model&&dt>=0&&dt<400){
      const d=dt/400;
      level=target?Math.min(1,this.beamLevel+d):Math.max(0,this.beamLevel-d);
    }
    this.projector=auto?model:null;
    this.beamTime=now;this.beamLevel=level;
    this.fading=level!==target;
    // Only the forward lamp gains intensity. Keep the deployed cone and
    // the navigation lights independent of weather exposure.
    const gain=auto&&lamps.autoLanding ? 1+.75*dark+.65*wet : 1;
    nose.w=level*level*(3-2*level)*gain;
    this.skid=!wheel;
    top.x=m[8];top.y=m[9];top.z=m[10];top.w=1/scale;
    const v=model.customShader?.uniforms?.u_kp2Lamps?.value;
    this.bank.x=v?.x??1;this.bank.y=v?.y??1;this.bank.w=v?.w??0;
    // Keep the current cone until its light has died away. Otherwise gate-in
    // instantly narrows the landing beam to taxi width while still bright.
    if(target||!level)this.bank.z=v?.z??0;
  }
}

// One lens centre and cutoff for receivers and the airborne droplets.
export const GEAR_BEAM_GLSL=`
const vec3 gearLens=vec3(2.18758,.35636,0.);
float gearBeam(vec3 beam,float landing){
  if(beam.x<=.04||beam.x>=31.||beam.y>=.02)return 0.;
  float reach=beam.x;
  vec2 slope=beam.zy/(reach+.014);
  vec2 fan=(slope+vec2(0.,.14))*vec2(2.05,5.63);
  float cut=1.-smoothstep(-.082,.003,slope.y);
  float centre=exp2(-1.86*dot(fan,fan));
  float pool=exp2(-.78*fan.x*fan.x-.11*fan.y*fan.y);
  float spread=smoothstep(.16,1.14,reach)*(1.-smoothstep(16.,31.,reach));
  return (.81*centre+(.34+.61*landing)*pool)*cut*spread/
           (1.+mix(.022,.010,landing)*dot(beam,beam));
}
`;

export const AIRFRAME_LIGHT_GLSL=`
${GEAR_BEAM_GLSL}
uniform float u_lampLift;
uniform vec4 u_lampBank;   // NAV, STROBE, LDG, TAXI
uniform vec4 u_lampEye;    // local camera, range and night attenuation
uniform vec4 u_lampNose;   // world-space longitudinal axis, gear light switch
uniform vec4 u_lampTop;    // world-space body up, reciprocal model scale
uniform float u_lampLiftB;
uniform vec4 u_lampBankB;
uniform vec4 u_lampEyeB;
uniform vec4 u_lampNoseB;
uniform vec4 u_lampTopB;

float lampHalo(vec3 toLens,vec3 ray,float depth,float radius){
  float d=dot(toLens,ray);
  // Occlude behind the instrument panel, fuselage, deck and nearby traffic.
  float pass=smoothstep(-.065,-.01,depth-d)*step(.05,d);
  vec3 delta=toLens-d*ray;
  float r2=dot(delta,delta);
  float core=radius+.00054*d;
  float f=r2/(core*core);
  return pass*(1.-smoothstep(30.,78.,f))*(.23/(1.+f)+.30/(1.+4.*f));
}
vec3 lightAirframe(vec3 color,vec3 rayW,float distanceM,float lift,vec4 bank,vec4 eye,vec4 nose,vec4 top){
  vec3 f=nose.xyz,h=top.xyz;
  vec3 ray=vec3(dot(rayW,f),dot(rayW,h),dot(rayW,cross(f,h)));
  vec3 observer=eye.xyz;
  float depth=min(400.,distanceM*top.w);
  vec3 position=observer+ray*depth;
  vec3 red=vec3(1.,.059,.011),green=vec3(.006,1.,.321);
  vec3 port=vec3(.564,1.6009,-3.54565);
  vec3 starboard=vec3(.564,1.6009,3.5482);
  vec3 glow=red*lampHalo(port-observer,ray,depth,.045)
           +green*lampHalo(starboard-observer,ray,depth,.045);
  float aft=1.-smoothstep(-2.,.4,observer.x);
  if(aft>0.){
    vec3 tail=vec3(.0222,1.6153,-3.54565);
    float white=lampHalo(tail-observer,ray,depth,.035);
    tail.z=3.5482;
    white+=lampHalo(tail-observer,ray,depth,.035);
    glow+=aft*white*vec3(.76,.846,.98);
  }
  glow*=bank.x;
  // Phase is the same scene clock as the two actual emissive caps.
  float flash=1.-smoothstep(.024,.173,abs(fract(u_view.z*.89)-.52));
  if(flash>.0){
    vec3 upper=vec3(-1.05,1.710,0.),lower=vec3(-.35,.532,0.);
    float blink=lampHalo(upper-observer,ray,depth,.061)+lampHalo(lower-observer,ray,depth,.061);
    vec3 belly=position-lower;
    float bounce=(1.-smoothstep(.08,1.24,dot(belly,belly)))*smoothstep(.017,.28,-belly.y);
    glow+=red*bank.y*flash*(1.48*blink+.152*bounce);
  }
  if(nose.w>.0){
    // Centre and optical slope of the fixed reflector in kp2_outer_skin.
    vec3 lens=gearLens+vec3(0.,lift,0.);
    vec3 source=lens-observer;
    vec3 beam=position-lens;
    vec3 axis=normalize(vec3(1.,-.14,0.));
    float toward=dot(-ray,axis);
    vec3 white=vec3(1.,.94,.819)*nose.w;
    float corona=lampHalo(source,ray,depth,.064);
    glow+=white*corona*(.47+1.93*smoothstep(.39,.992,toward));
    // A wide fan below the cutoff. The inner lobe lights the centreline,
    // the softer shoulders reach off-axis markings without bleaching them.
    if(beam.x>.04&&beam.x<31.&&beam.y<.02){
      float irradiance=gearBeam(beam,bank.z);
      vec3 albedo=sqrt(clamp(color,vec3(.018),vec3(.88)));
      float sheen=0.;
      if(u_weather.z>.01){
        // Rough wet concrete stretches the reflection towards a low camera.
        vec3 up=cross(u_east,u_north);
        vec3 incident=f*beam.x+h*beam.y+cross(f,h)*beam.z;
        vec3 reflection=reflect(normalize(incident),up);
        float align=clamp(dot(reflection,-rayW),0.,1.);
        vec2 site=u_view.xy+vec2(dot(rayW,u_east),dot(rayW,u_north))*distanceM;
        float gloss=smoothstep(.06,.86,.52*noise(site*.69)+.48*noise(site*4.5));
        sheen=u_weather.z*(.15+1.15*gloss)*pow(align,87.);
        albedo*=1.-.28*u_weather.z;
      }
      // Roll off the hotspot independently of the lens and strobes. Keep
      // centreline paint visible even in the strongest snow setting.
      vec3 pool=white*(.211+albedo*1.14+sheen)*irradiance;
      glow+=pool/(1.+1.22*pool);
    }
  }
  // Shoulder in display light, preserving the bright white pad markings.
  return color+(1.-color)*(1.-exp2(-glow*(2.45*eye.w)));
}
vec3 applyAirframeLights(vec3 color,vec3 rayW,float distanceM){
  if(u_lampEye.w>0.)color=lightAirframe(color,rayW,distanceM,u_lampLift,u_lampBank,u_lampEye,u_lampNose,u_lampTop);
  if(u_lampEyeB.w>0.)color=lightAirframe(color,rayW,distanceM,u_lampLiftB,u_lampBankB,u_lampEyeB,u_lampNoseB,u_lampTopB);
  return color;
}
`;

// The parts of a flown airframe that the operations map moves with its own rigs - the landing gear (gear_pose.js),
// the control surfaces (control_surface_pose.js) and the actuators that push the tilting nacelles round
// (rotor_linkage.js) - moved here by those same rigs, so the Library shows what the map shows. The rigs speak Cesium's small matrix vocabulary; RIG_MATH is that vocabulary over plain column-major arrays
// (the layout of three's Matrix4.elements), and rigModel() hands them a three.js model's nodes the way a Cesium model
// hands out its own. Nothing here knows the page: the stage passes the settings each frame.
import {GearPose} from '/visualization/gear_pose.js';
import {KP2_WIPER,wiperDemand} from '/visualization/airframe_lighting.js';
import {kp2PaneFunction} from '/visualization/kp2_optics.js';
import {cinemaSnow} from '/visualization/snow_spray.js';
import {aircraftFinish} from '/visualization/aircraft_finish.js';
import {lookParameters} from '/visualization/scene_look.js';
import {ControlSurfacePose} from '/visualization/control_surface_pose.js';
import {RotorLinkage} from '/visualization/rotor_linkage.js';
import {RIG_MATH,rigModel} from './rig_math.js';
export {RIG_MATH,rigModel};

const DEG=Math.PI/180;
// "착지" on the page: the airframe is lifted this high, lets its struts hang, and is set down at this sink rate.
export const HOP_HEIGHT_M=.9,HOP_RISE_S=.7,HOP_SINK_MPS=.9;
const ease=t=>t*t*(3-2*t);

const dry={rain:0,snow:0,overcast:0,studio:true};
// The coating and wiper use the same precipitation sample, including during export.
let falls=dry,lastWeather,lastAmount,lastCoverage,lastTime;
function falling({weather,amount,coverage,background,landscape,time}){
  if(background!=='look'||landscape==='studio'||!weather)return dry;
  if(weather!==lastWeather||amount!==lastAmount||coverage!==lastCoverage||time!==lastTime){
    lastWeather=weather;lastAmount=amount;lastCoverage=coverage;lastTime=time;
    const sky=lookParameters({weather,time,...(amount==null?{}:{amount}),...(coverage==null?{}:{coverage})});
    falls={...sky.precipitation,overcast:sky.overcast,tones:sky.tones};
  }
  return falls;
}

// The packed KP-2A canopy tags distinguish the outer laminate from the
// inner one and its rim. Only the outer pane can collect or lose drops.
function paneMaterial(material,screen){
  material.onBeforeCompile=shader=>{
    shader.uniforms.paneWet={value:screen.film};
    shader.uniforms.paneSweep={value:screen.pose};
    shader.vertexShader=`
      #ifndef USE_UV1
        attribute vec2 uv1;
      #endif
      varying vec4 pane;
    `+shader.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
      pane=vec4(uv,position.z,uv1.x);`);
    shader.fragmentShader=`
      varying vec4 pane;
      uniform vec2 paneWet;
      uniform vec4 paneSweep;
      ${kp2PaneFunction}
    `+shader.fragmentShader.replace('#include <opaque_fragment>',`
      if(paneWet.x>0. && abs(pane.w+21.)<.5 && dot(vViewPosition,vViewPosition)<45.){
        vec4 bead=kp2PaneDrops(pane.xy,pane.z,paneWet.x,paneWet.y,paneSweep);
        float rim=smoothstep(.46,.92,length(bead.xy));
        float glint=1.-smoothstep(.08,.48,length(bead.xy-vec2(-.28,.42)));
        float mask=bead.z*(.26+.74*rim)+.14*bead.w;
        float light=bead.z*(glint+.52*rim*smoothstep(-.35,.81,-bead.y))+.13*bead.w;
        diffuseColor.a=min(.84,diffuseColor.a+.21*mask+.28*light);
        outgoingLight+=vec3(.82,.91,1.)*(.12*mask+light);
      }
      #include <opaque_fragment>`);
  };
}

// Same four sampled depths as the flight shader. Cache only the moving
// vertices, and always evaluate from their parked pose (also when exporting).
export class Windscreen {
  constructor(geometry,drive){
    this.drive=drive;this.pose={x:1,y:0,z:0,w:0};
    this.film={x:0,y:0};
    this.blade=[];this.lens=[];
    const {position,normal,uv,uv1,color}=geometry.attributes;
    if(!uv1||!uv)return;
    this.position=position;this.normal=normal;this.color=color;
    for(let i=0;i<uv1.count;i++){
      const tag=uv1.getX(i),tone=uv1.getY(i);
      if(tag===-27&&tone===-2&&color)this.lens.push([i,color.getX(i),color.getY(i),color.getZ(i)]);
      if(tag!==-28||tone<=2)continue;
      const y=position.getY(i)-KP2_WIPER.sill,z=position.getZ(i)-KP2_WIPER.centre;
      this.blade.push({i,y,z,r:Math.hypot(y,z),a:tone,b:2+uv.getX(i),c:2+uv.getY(i),d:position.getX(i),
        ny:normal.getY(i),nz:normal.getZ(i)});
    }
  }
  update(dt,settings){
    let changed=false;
    if(this.lens.length&&this.lit!==settings.light){
      this.lit=settings.light;
      for(const [i,r,g,b] of this.lens)this.color.setXYZ(i,this.lit?1:r,this.lit ? .97 : g,this.lit ? .83 : b);
      this.color.needsUpdate=true;changed=true;
    }
    if(!this.blade.length)return changed;
    const {rain,snow}=falling(settings);
    const wet=rain+snow*.32;
    changed||=this.film.x!==wet||wet>0;
    this.film.x=wet;
    if(wet)this.film.y+=dt;
    if(!this.drive.step(wiperDemand(rain,snow,settings.wiper),dt,this.pose))return changed;
    this.applyBlade();
    return true;
  }
  // Off-line frames have their own clock. Resume the exact preview stroke
  // when a film completes or is cancelled, including a partially parked arm.
  snapshot(){
    return {drive:{...this.drive},pose:{...this.pose},film:{...this.film}};
  }
  restore(saved){
    Object.assign(this.drive,saved.drive);Object.assign(this.pose,saved.pose);Object.assign(this.film,saved.film);
    if(this.blade.length)this.applyBlade();
  }
  applyBlade(){
    const {x:cos,y:sin}=this.pose;
    for(const {i,y,z,r,a,b,c,d,ny,nz} of this.blade){
      const v=y*cos+z*sin,w=z*cos-y*sin;
      const t=3*Math.min(1.4,Math.max(0,(r-v)/Math.max(.00001,r-y)));
      const x=(-a*(t-1)*(t-2)*(t-3)+3*b*t*(t-2)*(t-3)-3*c*t*(t-1)*(t-3)+d*t*(t-1)*(t-2))/6;
      this.position.setXYZ(i,x,KP2_WIPER.sill+v,KP2_WIPER.centre+w);
      this.normal.setY(i,ny*cos+nz*sin);this.normal.setZ(i,nz*cos-ny*sin);
    }
    const start=this.blade[0].i*3,end=(this.blade.at(-1).i+1)*3;
    for(const attr of [this.position,this.normal]){
      attr.clearUpdateRanges?.();attr.addUpdateRange?.(start,end-start);attr.needsUpdate=true;
    }
  }
}

export class AirframeMotion{
  // root: the glTF scene inside the stage's holder; scale: drawn metres per model unit (the holder's scale).
  constructor(root,motion={},scale=1,aircraft=false,particles){
    this.root=root;this.scale=scale>0?scale:1;this.restY=root.position.y;this.hop=null;this.lift=0;this.last='';
    // Called with the sink rate as a set-down ends and the wheels meet the floor (the page's sound: stage_sound.js).
    this.onTouchdown=null;
    const model=rigModel(root);
    this.gear=null;this.surfaces=null;this.linkage=null;
    // attach() poses the links for rotors up, which is where the stage starts a model
    if(motion.links?.length){const linkage=new RotorLinkage(RIG_MATH,motion.links);if(linkage.attach(model)>0)this.linkage=linkage;}
    if(motion.gear?.legs?.length){const gear=new GearPose(RIG_MATH,motion.gear,this.scale);if(gear.attach(model)>0)this.gear=gear;}
    const trim=this.gear?.lamps&&root.getObjectByName('KP2A_cabin_precision_trim')?.geometry;
    if(trim){
      this.screen=new Windscreen(trim,this.gear.lamps.wiper);
      if(this.screen.blade.length)root.traverse(node=>{
        if(!node.isMesh||!node.geometry.attributes.uv1)return;
        for(const material of [].concat(node.material)){
          if(material.name==='MI_Glass_Windshield_Tinted')paneMaterial(material,this.screen);
        }
      });
    }
    this.finish=aircraft?aircraftFinish(root,particles?.asset):null;
    if(aircraft&&particles)this.powder=cinemaSnow(particles.THREE,root,particles.asset,particles.compact);
    if(motion.surfaces?.length){
      const surfaces=new ControlSurfacePose(RIG_MATH,{source:'native_actuator_with_visual_yaw',nodes:motion.surfaces});
      if(surfaces.attach(model)>0)this.surfaces=surfaces;
    }
  }
  get facts(){return {wiper:Boolean(this.screen?.blade.length),gear:this.gear?this.gear.spec.kind:null,wheels:Boolean(this.gear?.legs.some(leg=>leg.wheels.length)),
    steer:Boolean(this.gear?.legs.some(leg=>leg.steer)),light:Boolean(this.gear?.light),surfaces:this.surfaces?this.surfaces.parts.length:0,
    links:this.linkage?this.linkage.parts.length:0};}
  // The tilt the stage has the nacelles at (degrees: 0 lifting, 90 pulling): the actuators follow it. True if they moved.
  tilt(degrees){return this.linkage?this.linkage.pose(Math.min(90,Math.max(0,Number(degrees)||0))*DEG):false;}
  // Lift the airframe and set it down again, to show the struts take the landing.
  touchdown(){if(this.gear&&!this.hop)this.hop={t:0};}
  // settings: {ground, taxi (m/s), turn (deg/s), light, stick_roll, stick_pitch, stick_yaw (deg)}. True if anything moved.
  updateWeather(dt,settings){
    if(!this.finish)return false;
    const sky=falling(settings);
    const changed=this.finish(sky,dt,settings);
    return this.powder?.update(this.finish.cover,sky.studio,sky.tones?.daylight)||changed;
  }
  update(dt,settings){
    let moved=this.screen?.update(dt,settings)??false;
    if(this.updateWeather(dt,settings))moved=true;
    if(this.gear){
      let wow=settings.ground!==false,touchdown=false;
      if(this.hop){
        const hop=this.hop;hop.t+=dt;wow=false;moved=true;
        this.lift=hop.t<HOP_RISE_S?HOP_HEIGHT_M*ease(hop.t/HOP_RISE_S):HOP_HEIGHT_M-(hop.t-HOP_RISE_S)*HOP_SINK_MPS;
        if(this.lift<=0){this.lift=0;this.hop=null;wow=true;touchdown=true;this.onTouchdown?.(HOP_SINK_MPS);}
      }
      const speed=wow?Math.max(0,Number(settings.taxi)||0):0;
      const before=this.signature();
      const drop=this.gear.update(dt,{wow,touchdown,sink_mps:HOP_SINK_MPS,speed_mps:speed,
        yaw_rate_rad_s:(Number(settings.turn)||0)*DEG,light:Boolean(settings.light)});
      this.root.position.y=this.restY-drop+this.lift/this.scale;
      if(speed>0||this.signature()!==before)moved=true;
    }
    if(this.surfaces){
      const roll=Number(settings.stick_roll)||0,pitch=Number(settings.stick_pitch)||0,yaw=Number(settings.stick_yaw)||0;
      const key=`${roll}|${pitch}|${yaw}`;
      if(key!==this.last){this.last=key;this.surfaces.update({control_surface_deg:[-roll,roll,pitch,yaw]});moved=true;}
    }
    return moved;
  }
  signature(){
    let text=String(this.gear.light?.on);
    for(const leg of this.gear.legs)text+=`|${leg.c.toFixed(5)}|${leg.steerAngle.toFixed(4)}|${leg.wheels.map(wheel=>wheel.angle.toFixed(4))}`;
    return text+`|${this.lift.toFixed(4)}`;
  }
}

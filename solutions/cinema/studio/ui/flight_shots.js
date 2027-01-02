import {BoardingWalk,RELEASE_GAP_S,WALK_MPS} from './boarding_walk.js';
import {direction} from './stage_looks.js';
import {weatherLook} from './film_weather.js';
import {encodeJourney} from '../../export/cinema_export.js';
import {turn,localPoint} from './flight_path.js';
export {plannedRoute as flightRoute} from './flight_path.js';

export const FLIGHT_GROUPS=new Set(['uam','aircraft','drone','lab']);
const ease=t=>t*t*(3-2*t);
const clamp=value=>Math.max(0,Math.min(1,value));
const DEG=Math.PI/180;

export function flightShots(group,motion){
  if(!FLIGHT_GROUPS.has(group))return [];
  const passenger=group!=='drone'&&group!=='lab';
  const shots=[];
  const add=(id,label,seconds)=>shots.push({id,label,seconds});
  if(passenger)add('boarding','승객 탑승',7);
  add('taxi_out','출발지 지상 이동',7);
  add('takeoff','이륙',4);
  if(motion.tilt)add('tilt','순항 전환',4);
  add('cruise','순항',6);
  add('landing','착륙',7);
  add('taxi_in','도착지 지상 이동',7);
  if(passenger)add('deboarding','승객 하차',7);
  add('outro','끝 화면',3);
  return shots;
}

// Shot timing belongs to the film. No live flight clock or state is read or advanced.
export function flightPose(id,t,{route,tilt}){
  const k=ease(t),out=['boarding','taxi_out','takeoff','tilt'].includes(id);
  const path=out?route.departure:route.arrival;
  const start=path.at(0),end=path.at(1);
  const at={height:0,tilt:0,rpm:0,door:0,taxi:0,angle:60,elevation:12,distance:1,wide:0,bank:0,pitch:0};
  const depart=route.plan.departure.hover_m,arrive=route.plan.arrival.hover_m;
  switch(id){
    case 'boarding':
    case 'deboarding':{
      Object.assign(at,out?start:end);
      at.angle=75;
      at.elevation=11;at.distance=out?.97-.08*k:.89+.08*k;
      at.door=out?clamp(t*8)*clamp((1-t)*9):clamp(t*8);
      break;
    }
    case 'taxi_out':
    case 'taxi_in':{
      Object.assign(at,path.at(k,16));
      at.taxi=4*t*(1-t)*4;
      // Fix the lens to a bearing over the deck, including tight taxi turns.
      // The turn belongs to the aircraft. No orbit or wide-to-close zoom.
      at.angle=(out?end.heading:start.heading)+70-at.heading;
      at.wide=1;at.elevation=41;
      at.rpm=.24+.44*(out?k:1-k);break;
    }
    case 'takeoff':
      Object.assign(at,end);
      at.height=depart*k;
      at.angle=70;at.elevation=11-3*k;at.distance=.97+.03*k;
      at.rpm=.68+.17*k;break;
    case 'tilt':{
      const fraction=Math.min(1,110/route.climb.length)*t*t;
      Object.assign(at,route.climb.at(fraction));
      at.heading=turn(end.heading,at.heading,ease(clamp(t*3)));
      at.height=depart+fraction*(route.plan.legs.find(l=>l.stage==='climb').path.at(-1)[2]-depart-route.from.layout.platform.height_m);
      at.tilt=90*k;at.rpm=.85-.21*k;at.pitch=4*Math.sin(Math.PI*t);
      at.angle=end.heading+70-at.heading;at.elevation=8;at.distance=1;break;
    }
    case 'cruise':
      Object.assign(at,route.cruise.at(.5+Math.min(1,270/route.cruise.length)*(t-.5),165));
      at.height=route.plan.legs.find(l=>l.stage==='cruise').path[0][2];
      at.tilt=tilt?90:0;at.rpm=.64;
      at.angle=route.cruise.at(.5,165).heading+87-at.heading;
      at.elevation=7.5;at.distance=1;break;
    case 'landing':{
      const approach=clamp(t/.57),vertical=ease(clamp((t-.57)/.43));
      const remaining=(1-approach)**2*Math.min(1,110/route.descent.length);
      Object.assign(at,remaining>0?route.descent.at(1-remaining):start);
      at.height=arrive*(1-vertical)+remaining*(route.plan.legs.find(l=>l.stage==='descent').path[0][2]-arrive-route.to.layout.platform.height_m);
      at.heading=turn(route.descent.at(1).heading,start.heading,ease(approach));
      at.tilt=tilt?90*(1-ease(approach)):0;at.rpm=.64+.15*Math.sin(t*Math.PI);
      at.angle=turn(route.descent.at(1).heading,start.heading,.5)+70-at.heading;
      at.elevation=8+3*vertical;at.distance=1.04-.07*k;at.pitch=4*(1-ease(approach));break;
    }
  }
  return at;
}

// Follow the plan's walk from the assigned lounge to the actual model stair.
// The aircraft's rig owns the sill, cabin aisle and seat coordinates.
function passengers(stage,route,board){
  const {walk,people,model,parts}=stage;
  if(!people.length)throw new Error('승객 모델 없음');
  const walkPlan=board?route.plan.boarding:route.plan.alighting;
  const site=board?route.from:route.to,gate=board?route.departure.at(0):route.arrival.at(1);
  const side=walk&&!walk.sides.includes(walkPlan?.door_side)?walk.side:walkPlan?.door_side??1;
  const r=stage.radius,scale=model.scale.x;
  const ahead=direction(stage.facing,0),right=[-ahead[2],0,ahead[0]];
  const spec=walk?{...walk.spec}:{door:[r*.12,Math.min(1.9,r*.15),Math.min(2.9,stage.modelSize.y*.25)],seats:[[0,0],[.6,0]]};
  if(walkPlan?.path?.length){
    const [e,n]=localPoint(site,walkPlan.path.at(board?0:-1));
    const a=gate.heading*DEG,dx=e-gate.east,dy=n-gate.north;
    const offset=dx*Math.cos(a)-dy*Math.sin(a);
    if(offset*side>0)spec.walk_from=[dx*Math.sin(a)+dy*Math.cos(a),0,offset];
  }
  const count=Math.min(walk?.count??2,walkPlan?.count??2);
  const frame=walk?.frame??{scale,forward:ahead,right,groundY:-model.position.y/scale};
  return new BoardingWalk(parts,model,frame,spec,walk?.uris??people,{side,count});
}

function ending(document,width,height,logo){
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const c=canvas.getContext('2d');
  const light=c.createRadialGradient(width*.5,height*.5,0,width*.5,height*.5,width*.66);
  light.addColorStop(0,'#16334a');light.addColorStop(1,'#050b13');
  return t=>{
    c.fillStyle=light;c.fillRect(0,0,width,height);
    const w=Math.min(width*.55,height*1.24)*(.91+.09*ease(t)),h=w*logo.height/logo.width;
    c.globalAlpha=ease(clamp(t*4))*ease(clamp((1-t)*5));
    c.drawImage(logo,(width-w)/2,(height-h)/2,w,h);
    c.globalAlpha=1;
    return canvas;
  };
}

export async function renderJourney(stage,options){
  const {route,sky,shots,width,height,fps,signal,onProgress}=options;
  const {scenery,turntable,pose,rig,model,camera,extra,controls}=stage;
  const original={coating:{...extra.finish?.cover},settings:stage.settings,pose:{...pose},site:scenery.site,walk:stage.walk,
    hop:extra.hop,lift:extra.lift,rotation:turntable.rotation.clone(),rootY:extra.root.position.y};
  const logo=new stage.window.Image();
  logo.src='/static/branding/aerodt-on-dark-1520.webp';
  let actors,exit;
  try{
    if(shots[0].id==='boarding'){
      actors=passengers(stage,route,true);exit=passengers(stage,route,false);
    }
    onProgress(0,'배경 준비 중');
    await Promise.all([logo.decode(),actors?.load(),exit?.load(),scenery.prepare([route.from,route.mid,route.to],signal,
      fraction=>onProgress(.25*fraction,'배경 준비 중'),sky)]);
    signal.throwIfAborted();
    if([route.from,route.to].some(p=>!scenery.photos.get(p)?.model))throw new Error('버티포트 시설 수신 실패');
    if(!scenery.photos.get(route.mid))throw new Error('배경 자료 수신 실패');
    if(actors&&(!actors.ready||!exit.ready))throw new Error('승객 모델 수신 실패');
    if(original.walk)original.walk.group.visible=false;
    const outro=ending(stage.document,width,height,logo);
    const aircraft={route,tilt:rig.tilt.length>0};
    if(exit){exit.aboard=true;exit.seated=exit.count;exit.target=true;}
    extra.hop=null;extra.lift=0;
    stage.seatView=null;stage.spinSpeed=0;stage.spinAngle=0;
    stage.set({...weatherLook(sky),landscape:'apron',fov:34,depth:0,occlusion:false,turntable:false});
    stage.resize(width,height);camera.aspect=width/height;camera.fov=34;camera.updateProjectionMatrix();
    const centre=stage.centre(),distance=stage.radius/Math.sin(Math.atan(Math.tan(17*DEG)*Math.min(width/height,1)));
    controls.target.copy(centre);
    const forward=new stage.parts.THREE.Vector3(...direction(stage.facing,0));
    const right=new stage.parts.THREE.Vector3(-forward.z,0,forward.x);
    const draw=(shot,t,i,frame)=>{
      if(shot.id==='outro')return outro(t);
      const {id}=shot;
      const boarding=id==='boarding',leaving=id==='deboarding';
      const end=['landing','taxi_in','deboarding'].includes(id);
      const passengersNow=leaving?exit:actors;
      if(!i){
        const site=id==='cruise'?route.mid:end?route.to:route.from;
        if(scenery.site!==site)scenery.location(site);
        if(boarding||leaving)passengersNow.set(boarding);
      }
      const at=flightPose(id,t,aircraft);
      stage.motorEffect.time=frame/fps;
      if(boarding||leaving){
        const walkTime=Math.max(...passengersNow.walks.map((p,i)=>p.length/WALK_MPS+RELEASE_GAP_S*i))+.1;
        const clock=walkTime*clamp((t-.1)/.78);
        pose.boarded=passengersNow.update(Math.max(0,clock-passengersNow.clock))/Math.max(1,rig.occupants.length);
      }else pose.boarded=(actors?.count??0)/Math.max(1,rig.occupants.length);
      pose.tilt=at.tilt;pose.door=at.door;
      turntable.rotation.set(0,0,0);
      turntable.rotateOnAxis(forward,at.bank*DEG);
      turntable.rotateOnAxis(right,at.pitch*DEG);
      stage.advanceRotors(1/fps,at.rpm);
      stage.applyRig();
      // Use the distance travelled in the shot, independent of the camera orbit.
      const speed=id==='cruise'?Math.min(270,route.cruise.length)/shot.seconds:
        id==='tilt'?2*t*Math.min(110,route.climb.length)/shot.seconds:
        id==='landing'?2*(1-clamp(t/.57))*Math.min(110,route.descent.length)/(.57*shot.seconds):at.taxi;
      extra.update(1/fps,{...stage.settings,rpm:at.rpm,tilt:at.tilt,ground:at.height<.05,
        speed_mps:speed,heading_deg:at.heading,taxi:at.taxi,turn:0,light:at.height<80,
        stick_roll:at.bank,stick_pitch:at.pitch,stick_yaw:0});
      scenery.frame({...at,facing:stage.facing,time:frame/fps});
      const eye=direction(stage.facing-at.angle*((boarding||leaving)?passengersNow.side:1),at.elevation);
      const target=centre.clone();
      let range=distance*at.distance;
      if(at.wide){
        const span=Math.hypot(...scenery.site.layout.platform.size_m);
        // Constant magnification and a gentle pan following a quarter
        // of the movement keep the whole taxiway in context.
        range=Math.max(range,span*1.32/Math.min(1,camera.aspect));
        target.x+=scenery.world.position.x*.75;
        target.z+=scenery.world.position.z*.75;
      }
      camera.position.set(...eye).multiplyScalar(range).add(target);
      camera.lookAt(target);
      stage.sample(0);stage.present();
      return stage.canvas;
    };
    return await encodeJourney(stage,{...options,draw,onProgress:(share,label)=>onProgress(.25+.75*share,label)});
  }finally{
    actors?.dispose();exit?.dispose();
    if(!stage.disposed){
      if(original.walk)original.walk.group.visible=true;
      extra.hop=original.hop;extra.lift=original.lift;
      extra.root.position.y=original.rootY;
      turntable.rotation.copy(original.rotation);
      Object.assign(pose,original.pose);
      stage.set(original.settings);
      scenery.location(original.site);
      if(extra.finish)Object.assign(extra.finish.cover,original.coating);
      extra.update(0,original.settings);
      model.updateMatrixWorld(true);
    }
  }
}

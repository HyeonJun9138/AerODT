// One animated layer per LiveGlobe. No Cesium entity, timer, network call
// or terrain request per vehicle. Only the street worker sees the graph.
import {siteFrame} from './skyline_mesh.js';
import {residentHeight} from './resident_terrain.js';
import {trafficHeight} from './street_traffic_data.js';
import {StreetTrafficMesh} from './street_traffic_mesh.js';

const frame=siteFrame(126.85,37.55);
const quotas=small=>small?[78,26,40]:[230,72,100];
const vehicle=k=>k==='car'||k==='bus'||k==='van';
const id=a=>a.kind+'/'+a.id;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const interpolate=(a,b,f)=>a+f*(b-a);

export function trafficClock(samples,shown,still){
  if(still)return 6;
  const t=samples?.hasClockRate?samples.clockTime(shown):NaN;
  return Number.isFinite(t)?t:shown*.001;
}

function location(C,x,y,height,point){
  const {east:e,north:n,point:p,up:u}=frame;
  const z=height-(x*x+y*y)/12742000;
  point.x=p[0]+x*e[0]+y*n[0]+z*u[0];
  point.y=p[1]+x*e[1]+y*n[1]+z*u[1];
  point.z=p[2]+x*e[2]+y*n[2]+z*u[2];
  return C.Cartographic.fromCartesian(point);
}
function heightAt(C,globe,x,y,p){
  const ll=location(C,x,y,0,p);
  if(!ll)return;
  return residentHeight(C,globe,ll);
}
function ahead(p,camera){
  const q=camera.positionWC,f=camera.directionWC;
  return (p.x-q.x)*f.x+(p.y-q.y)*f.y+(p.z-q.z)*f.z;
}

// Cull in the horizontal road frame before sampling terrain. An oblique
// cockpit camera still sees a corridor ahead, rather than a circle of cars
// behind the observer taking all the closest slots.
export function visibleTraffic(actors,eye,camera,small,existing){
  const slots=quotas(small),items=[[],[],[]],{east,north}=frame;
  const d=camera.directionWC;
  const u=d.x*east[0]+d.y*east[1]+d.z*east[2],v=d.x*north[0]+d.y*north[1]+d.z*north[2];
  const down=Math.max(0,-(d.x*frame.up[0]+d.y*frame.up[1]+d.z*frame.up[2]));
  const height=Math.max(2,camera.positionCartographic.height-36);
  const fov=camera.frustum.fov??1.25,limit=Math.cos(fov*.72+.13);
  for(const actor of actors){
    const dx=actor.x-eye.x,dy=actor.y-eye.y;
    const depth=u*dx+v*dy+down*height;
    const length=Math.sqrt(dx*dx+dy*dy+height*height);
    if(depth<limit*length-40)continue;
    const k=vehicle(actor.kind)?0:actor.kind==='walk'?1:2;
    if(length>(small?[455,210,277]:[845,343,490])[k])continue;
    actor.cost=length-.28*depth-(existing?.has(id(actor))?22:0);
    items[k].push(actor);
  }
  return items.flatMap((list,i)=>list.sort((a,b)=>a.cost-b.cost).slice(0,slots[i]));
}

export class StreetTraffic{
  constructor(C,viewer,{small=false,still=false,
    createWorker=()=>new Worker(new URL('./street_traffic_worker.js',import.meta.url),{type:'module'}),
    createMesh=()=>new StreetTrafficMesh(C,viewer,{small})}={}){
    Object.assign(this,{C,viewer,small,still,createWorker,createMesh});
    this.interval=small?100:67;
    this.shown=[];
  }
  start(){
    const worker=this.worker=this.createWorker();
    this.mesh=this.createMesh();
    worker.onerror=e=>{
      e.preventDefault?.();
      if(this.worker===worker)this.clear(true);
    };
    worker.onmessage=({data})=>{
      if(this.worker!==worker)return;
      this.pending=false;
      if(data.error||!Array.isArray(data.actors)){this.clear(true);return;}
      const {camera,scene}=this.viewer,eye=this.eye;
      if(Math.hypot(eye.x-data.eye.x,eye.y-data.eye.y)>(this.small?170:310))return;
      const actors=visibleTraffic(data.actors,eye,camera,this.small,this.current);
      const previous=this.current;
      const keep=previous&&data.seconds>=this.seconds&&data.seconds-this.seconds<1.25;
      this.current=new Map();
      this.seconds=data.seconds;
      this.received=performance.now();
      for(const actor of actors){
        const old=keep&&previous.get(id(actor));
        actor.position=old?.position??new this.C.Cartesian3();
        if(old?.point&&Math.hypot(actor.x-old.x,actor.y-old.y)<22){
          actor.before=old.point;
          actor.pitch=old.pitch;
        }
        this.current.set(id(actor),actor);
      }
      scene.requestRender();
    };
  }
  place(actor,blend,now){
    const {C,viewer}=this,globe=viewer.scene.globe;
    const a=actor.before,f=a?blend:1;
    const x=a?interpolate(a.x,actor.x,f):actor.x,y=a?interpolate(a.y,actor.y,f):actor.y;
    const angle=a?a.angle+wrap(actor.angle-a.angle)*f:actor.angle;
    const p=actor.position;
    const last=actor.point;
    // Re-evaluate height on the current resident mesh after terrain LOD
    // changes, including during a paused flight. Reuse samples between ticks.
    if(!last||now-last.at>(this.small?155:105)){
      const base=heightAt(C,globe,x,y,p);
      if(!Number.isFinite(base))return;
      let h=trafficHeight(actor,x,y,base);
      if(vehicle(actor.kind)){
        const r=actor.kind==='bus'?4:1.7;
        const dx=Math.cos(angle)*r,dy=Math.sin(angle)*r;
        const front=heightAt(C,globe,x+dx,y+dy,p);
        const back=heightAt(C,globe,x-dx,y-dy,p);
        if(Number.isFinite(front)&&Number.isFinite(back)){
          const facing=trafficHeight(actor,x+dx,y+dy,front);
          const trailing=trafficHeight(actor,x-dx,y-dy,back);
          actor.pitch=Math.atan2(facing-trailing,2*r);
          h=Math.max(h,(facing+trailing)*.5);
        }
      }
      actor.ground=h;actor.at=now;
    }
    const h=a?interpolate(a.h,actor.ground,f):actor.ground;
    const ll=location(C,x,y,h,p);
    if(!ll)return;
    C.Cartesian3.fromRadians(ll.longitude,ll.latitude,h+.045,undefined,p);
    if(ahead(p,viewer.camera)<-10)return;
    let step=actor.step;
    if(a&&step!=null&&a.step!=null)step=a.step+wrap(step-a.step)*f;
    actor.point={x,y,h,angle,step,at:actor.at};
    return {kind:actor.kind,id:actor.id,position:p,angle,pitch:actor.pitch,step,
      distance:C.Cartesian3.distance(p,viewer.camera.positionWC),light:actor.light,
      braking:actor.braking,turn:actor.turn};
  }
  update(now,seconds,layer,enabled){
    const camera=this.viewer.camera,eye=layer?.pavement?.eye;
    if(layer)layer.carRange=0;
    if(!enabled||!eye?.z||!layer.realistic||!(camera?.positionCartographic?.height<(this.small?498:887))){
      if(this.worker||this.failed)this.clear();
      return;
    }
    if(this.failed||!Number.isFinite(seconds))return;
    try{
      if(!this.worker)this.start();
      this.eye={x:eye.x,y:eye.y};
      const moved=!this.lastEye||Math.hypot(eye.x-this.lastEye.x,eye.y-this.lastEye.y)>15||
        this.C.Cartesian3.dot(camera.directionWC,this.direction)<.998;
      if(!this.pending&&(this.last==null||now-this.last>=this.interval)&&(moved||seconds!==this.seconds)){
        this.last=now;this.lastEye=this.eye;this.pending=true;
        this.direction=this.C.Cartesian3.clone(camera.directionWC,this.direction);
        this.worker.postMessage({seconds,eye:this.eye,small:this.small});
      }
      if(!this.current)return;
      const blend=Math.max(0,Math.min(1,(now-this.received)/this.interval));
      const shown=this.shown;
      shown.length=0;
      for(const actor of this.current.values()){
        if((actor.x-eye.x)**2+(actor.y-eye.y)**2>(this.small?490:890)**2)continue;
        const placed=this.place(actor,blend,now);
        if(placed)shown.push(placed);
      }
      this.mesh.draw(shown,layer.level);
      if(!this.mesh.failed&&shown.some(p=>vehicle(p.kind)))layer.carRange=this.small?382:705;
    }catch{this.clear(true);}
  }
  clear(failed=false){
    this.worker?.terminate();this.worker=null;
    this.mesh?.destroy();this.mesh=null;
    this.shown.length=0;
    this.last=this.current=this.eye=this.lastEye=this.seconds=null;
    this.pending=false;this.failed=failed;
  }
  destroy(){this.clear();}
}

// One animated layer per LiveGlobe. No Cesium entity, timer, network call
// or terrain request per vehicle. Only the street worker sees the graph.
import {trafficKey} from './street_visibility.js';
import {siteFrame} from './skyline_mesh.js';
import {residentHeight} from './resident_terrain.js';
import {trafficHeight} from './street_traffic_data.js';
import {StreetTrafficMesh} from './street_traffic_mesh.js';

const frame=siteFrame(126.85,37.55);
const vehicle=k=>k==='car'||k==='bus'||k==='van';
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const interpolate=(a,b,f)=>a+f*(b-a);

export function trafficClock(samples,shown,still){
  if(still)return 6;
  const t=samples?.hasClockRate?samples.clockTime(shown):NaN;
  return Number.isFinite(t)?t:shown*.001;
}

function location(C,x,y,height,point,ll){
  const {east:e,north:n,point:p,up:u}=frame;
  const z=height-(x*x+y*y)/12742000;
  point.x=p[0]+x*e[0]+y*n[0]+z*u[0];
  point.y=p[1]+x*e[1]+y*n[1]+z*u[1];
  point.z=p[2]+x*e[2]+y*n[2]+z*u[2];
  return C.Cartographic.fromCartesian(point,undefined,ll);
}
function heightAt(C,globe,x,y,p,scratch){
  const ll=location(C,x,y,0,p,scratch);
  if(!ll)return;
  return residentHeight(C,globe,ll);
}
function ahead(p,camera){
  const q=camera.positionWC,f=camera.directionWC;
  return (p.x-q.x)*f.x+(p.y-q.y)*f.y+(p.z-q.z)*f.z;
}

// Send just the viewing cone. The worker prioritizes nearby traffic before
// structured clone, so invisible cars never reach the main thread.
export function trafficView(camera,level=0){
  const {east,north}=frame,d=camera.directionWC;
  const u=d.x*east[0]+d.y*east[1]+d.z*east[2],v=d.x*north[0]+d.y*north[1]+d.z*north[2];
  const down=Math.max(0,-(d.x*frame.up[0]+d.y*frame.up[1]+d.z*frame.up[2]));
  const height=Math.max(2,camera.positionCartographic.height-36);
  const fov=camera.frustum.fov??1.25;
  return {u,v,down,height,limit:Math.cos(fov*.72+.13),level};
}

// Reuse the host's observed frame time. The map deliberately paces some
// displays below 30 Hz. Never interpret that deliberate wait as overload.
export class TrafficBudget{
  level=0;
  observe(now,{frameMs,paceMs,efficient,streaming,flying,capture,quality}={}){
    const target=Math.max(1000/30,Number.isFinite(paceMs)?paceMs:0);
    const ratio=frameMs>0?frameMs/target:1;
    const floor=efficient||(!quality&&flying)?1:0;
    // Do not change traffic density part way through an export.
    if(capture){
      this.since=null;
      return this.level;
    }
    const needed=ratio>1.55?2:(ratio>1.20||streaming)?1:floor;
    if(this.level<floor)this.level=floor;
    if(needed===this.level||needed<this.level&&ratio>1.11){
      this.since=null;
    }else{
      if(this.since==null||needed!==this.goal){this.since=now;this.goal=needed;}
      const wait=needed>this.level?(needed===2?450:700):3600;
      if(now-this.since>=wait){
        this.level+=Math.sign(needed-this.level);
        this.since=null;
      }
    }
    return this.level;
  }
}

export class StreetTraffic{
  constructor(C,viewer,{small=false,still=false,
    createWorker=()=>new Worker(new URL('./street_traffic_worker.js',import.meta.url),{type:'module'}),
    createMesh=()=>new StreetTrafficMesh(C,viewer,{small})}={}){
    Object.assign(this,{C,viewer,small,still,createWorker,createMesh});
    this.interval=small?100:67;
    this.shown=[];
    this.level=0;
    this.budget=new TrafficBudget();
    this.ll=typeof C.Cartographic==='function'?new C.Cartographic():undefined;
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
      const {scene}=this.viewer,eye=this.eye;
      if(Math.hypot(eye.x-data.eye.x,eye.y-data.eye.y)>(this.small?170:310))return;
      this.empty=!!data.empty;
      this.dirty=true;
      const actors=data.actors;
      const previous=this.current;
      const keep=previous&&data.seconds>=this.seconds&&data.seconds-this.seconds<1.25;
      this.current=new Map();
      this.seconds=data.seconds;
      this.received=performance.now();
      for(const actor of actors){
        const key=trafficKey(actor);
        const old=keep?previous.get(key):undefined;
        actor.position=old?.position??new this.C.Cartesian3();
        if(old?.point&&Boolean(old.deck)===Boolean(actor.deck)&&Math.hypot(actor.x-old.x,actor.y-old.y)<22){
          actor.before=old.point;
          actor.pitch=old.pitch;
          actor.surface=old.surface;
          actor.drawn=old.drawn;
        }
        this.current.set(key,actor);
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
    // Cache ground contacts across worker messages, not just interpolation
    // frames. Stagger static refreshes. A car moving on a slope invalidates
    // its sample by distance first, a parked car by terrain age.
    const surface=actor.surface;
    const near=(x-this.eye.x)**2+(y-this.eye.y)**2<145**2;
    const reach=near?1.35:this.small?4.5:3.25;
    const moved=surface&&((x-surface.x)**2+(y-surface.y)**2>reach*reach||
      Math.abs(angle-surface.angle)>.14);
    const refresh=!surface||moved||now>=surface.until;
    if(refresh){
      const base=heightAt(C,globe,x,y,p,this.ll);
      if(!Number.isFinite(base))return;
      let h=trafficHeight(actor,x,y,base);
      if(vehicle(actor.kind)&&(!actor.bridge||actor.deck?.heights)){
        const r=actor.kind==='bus'?4:1.7;
        const dx=Math.cos(angle)*r,dy=Math.sin(angle)*r;
        const front=heightAt(C,globe,x+dx,y+dy,p,this.ll);
        const back=heightAt(C,globe,x-dx,y-dy,p,this.ll);
        if(Number.isFinite(front)&&Number.isFinite(back)){
          const facing=trafficHeight(actor,x+dx,y+dy,front);
          const trailing=trafficHeight(actor,x-dx,y-dy,back);
          actor.pitch=Math.atan2(facing-trailing,2*r);
          h=Math.max(h,(facing+trailing)*.5);
        }
      }else actor.pitch=0;
      actor.surface={x,y,h,angle,until:now+(near?300:580)+(actor.id&255)};
    }
    const h=a?interpolate(a.h,actor.surface.h,f):actor.surface.h;
    const last=actor.point??a;
    if(refresh||!last||last.x!==x||last.y!==y||last.h!==h){
      const ll=location(C,x,y,h,p,this.ll);
      if(!ll)return;
      C.Cartesian3.fromRadians(ll.longitude,ll.latitude,h+.045,undefined,p);
    }
    if(ahead(p,viewer.camera)<-10)return;
    let step=actor.step;
    if(a&&step!=null&&a.step!=null)step=a.step+wrap(step-a.step)*f;
    const point=actor.point??={};
    point.x=x;point.y=y;point.h=h;point.angle=angle;point.step=step;
    const drawn=actor.drawn??={kind:actor.kind,id:actor.id,position:p};
    drawn.angle=angle;drawn.pitch=actor.pitch;drawn.step=step;
    drawn.distance=C.Cartesian3.distance(p,viewer.camera.positionWC);
    drawn.light=actor.light;drawn.braking=actor.braking;drawn.turn=actor.turn;
    return drawn;
  }
  update(now,seconds,layer,enabled,load){
    const camera=this.viewer.camera,eye=layer?.pavement?.eye;
    if(layer)layer.carRange=0;
    if(!enabled||!eye?.z||!layer.realistic||!(camera?.positionCartographic?.height<(this.small?498:887))||
        Math.abs(eye.x)>42000||Math.abs(eye.y)>21520){
      if(this.worker||this.failed)this.clear();
      return;
    }
    if(this.failed||!Number.isFinite(seconds)||globalThis.document?.hidden)return;
    try{
      const level=this.budget.observe(now,load);
      if(level!==this.level){
        this.level=level;
        this.interval=(this.small?[100,140,200]:[67,100,150])[level];
        this.dirty=true;
      }
      if(!this.worker)this.start();
      if(this.eye?.x!==eye.x||this.eye.y!==eye.y)this.eye={x:eye.x,y:eye.y};
      const height=camera.positionCartographic.height,fov=camera.frustum.fov;
      const bridges=load?.bridges??null;
      const changed=bridges!==this.bridges||!this.lastEye||Math.hypot(eye.x-this.lastEye.x,eye.y-this.lastEye.y)>10||
        Math.abs(height-this.altitude)>6||this.fov!==fov||
        this.C.Cartesian3.dot(camera.directionWC,this.direction)<.998;
      const tick=this.empty?changed:changed||seconds!==this.seconds||this.sentLevel!==level;
      if(!this.pending&&(this.last==null||now-this.last>=this.interval)&&tick){
        this.last=now;this.lastEye=this.eye;this.pending=true;
        this.altitude=height;this.fov=fov;this.sentLevel=level;
        this.direction=this.C.Cartesian3.clone(camera.directionWC,this.direction);
        const request={seconds,eye:this.eye,small:this.small,level,view:trafficView(camera,level)};
        // A profile travels once when its single-tile bridge becomes visible.
        // Explicit null restores the unmodified map on unload.
        if(bridges!==this.bridges)request.bridges=this.bridges=bridges;
        this.worker.postMessage(request);
      }
      if(!this.current)return;
      const blend=Math.max(0,Math.min(1,(now-this.received)/this.interval));
      // After interpolation, the existing instance buffer is valid while
      // the scene rests. Periodically revisit resident terrain for new LODs.
      const same=this.settled&&!this.dirty&&!changed&&this.night===layer.level&&
        this.drawX===eye.x&&this.drawY===eye.y&&this.drawHeight===height;
      if(!same||now-this.lastDraw>=260){
        const shown=this.shown;
        shown.length=0;
        for(const actor of this.current.values()){
          if((actor.x-eye.x)**2+(actor.y-eye.y)**2>(this.small?490:890)**2)continue;
          const placed=this.place(actor,blend,now);
          if(placed)shown.push(placed);
        }
        this.mesh.draw(shown,layer.level,level);
        this.hasCars=shown.some(p=>vehicle(p.kind));
        this.drawX=eye.x;this.drawY=eye.y;this.drawHeight=height;this.lastDraw=now;
        this.dirty=false;this.settled=blend===1;this.night=layer.level;
      }
      if(!this.mesh.failed&&this.hasCars)layer.carRange=(this.small?382:705)*[1,.82,.66][level];
    }catch{this.clear(true);}
  }
  clear(failed=false){
    this.worker?.terminate();this.worker=null;
    this.mesh?.destroy();this.mesh=null;
    this.shown.length=0;
    this.last=this.current=this.eye=this.lastEye=this.seconds=this.bridges=null;
    this.pending=false;this.failed=failed;
    this.hasCars=this.empty=this.settled=false;
    this.budget=new TrafficBudget();
  }
  destroy(){this.clear();}
}

// One camera in the owner's Cesium scene. A visit neither replaces the viewer nor
// leaves a second render loop, an aircraft chase or the screen-space controller steering it.
import {EYE, clamp, distance} from './floor.js';
import {peopleOn} from '../terminal_board.js';

const smooth=x=>x*x*(3-2*x);
const ramp=(t,a,b)=>smooth(clamp((t-a)/(b-a),0,1));
const crossing=(t,a,b,c,d)=>ramp(t,a,b)*(1-ramp(t,c,d));

export class VisitorScene {
  constructor({C,viewer,layer,floor,staffed}) {
    const {id}=floor.port,{camera,scene}=viewer;
    Object.assign(this,{C,viewer,layer,floor,id,scene,staffed});
    const controls=scene.screenSpaceCameraController;
    const clone=C.Cartesian3.clone;
    this.before={destination:clone(camera.positionWC),orientation:{direction:clone(camera.directionWC),up:clone(camera.upWC)},
      transform:C.Matrix4.clone(camera.transform),inputs:controls.enableInputs,collision:controls.enableCollisionDetection,
      near:camera.frustum.near,fov:camera.frustum.fov,tracked:viewer.trackedEntity};
    this.destination=new C.Cartesian3();
    this.local=new C.Cartesian3();
    this.staff=staffed?peopleOn(floor.plan,{waiting:{}}).map((p,i)=>({...p,key:'staff/'+i})):[];
    // Staff stand beside the exit of the arch and behind the counters, away from passenger paths.
    floor.lanes.forEach((lane,i)=>{
      if(this.staff[i])this.staff[i].at=floor.hall(lane.x-1.15,lane.y+1.64);
    });
    this.status='loading';
  }
  enter() {
    const {viewer,layer,id,scene}=this;
    const camera=viewer.camera, controls=scene.screenSpaceCameraController;
    if(!Number.isFinite(layer.deckTop(id))||!layer.showTerminal(id,true,{staffed:this.staffed}))return false;
    camera.cancelFlight?.();
    if(this.before.tracked)viewer.trackedEntity=undefined;
    controls.enableInputs=controls.enableCollisionDetection=false;
    camera.frustum.near=.055;
    this.active=true;
    this.started=performance.now();
    return true;
  }
  move(user) {
    const {C,id,layer,viewer,floor,scene}=this,camera=viewer.camera,top=layer.deckTop(id);
    if(!Number.isFinite(top)||!layer.terminals.has(id))return false;
    if(this.height!==top){
      this.height=top;
      const frame=floor.port.layout.frame;
      this.toWorld=C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(frame.longitude,frame.latitude,top));
    }
    const room=layer.terminals.rooms.get(id);
    const held=room?.held;
    this.status=room?.ready?'ready':held?.failed||held?.room?.failed||performance.now()-this.started>9000?'basic':'loading';
    this.progress=room?.ready?1:held?.room?.progress;
    const [x,y]=user.at;
    const elevation=EYE-(user.level?0:floor.t.floor_drop_m);
    if(Number.isFinite(camera.frustum.fov)){
      const a=camera.frustum.aspectRatio;
      camera.frustum.fov=(a>1?clamp(2*Math.atan(.51*a),1.22,1.9):1.43);
    }
    C.Cartesian3.fromElements(x,y,elevation,this.local);
    C.Matrix4.multiplyByPoint(this.toWorld,this.local,this.destination);
    camera.setView({destination:this.destination,orientation:{heading:user.yaw,pitch:user.pitch,roll:0},
      endTransform:C.Matrix4.IDENTITY});
    if(!room?.ready)scene.requestRender();
    return true;
  }
  access(user,people) {
    const room=this.layer.terminals.rooms.get(this.id)?.held?.room;
    if(!room)return;
    const {floor}=this,ride=user.ride;
    const gates=[0,0,0];
    for(const lane of floor.lanes) {
      let open=ride?.lane===lane?crossing(ride.progress,.16,.27,.49,.58):0;
      for(const p of people){
        if(p.action!=='walk')continue;
        open=Math.max(open,1-ramp(distance(p.at,lane.reader),.42,1.24));
      }
      gates[lane.index]=open;
    }
    this.C.Cartesian3.fromElements(...gates,room.screenDoors);
    let lift=ride?.lift,width=0;
    if(lift)width=ride.kind==='up'?crossing(ride.progress,.03,.18,.46,.58):crossing(ride.progress,.48,.61,.93,1);
    else {
      let best=48;
      for(const l of floor.lifts) {
        const d=distance(user.at,l.door);
        if(d>best)continue;
        if(!people.some(p=>p.action==='walk'&&p.gate===l.gate&&distance(p.at,l.door)<1.2))continue;
        best=d;lift=l;width=1;
      }
    }
    this.C.Cartesian3.fromElements(lift?.door[0]??0,lift?.door[1]??0,width,room.liftDoor);
  }
  update(user,feed,reading) {
    const {layer,floor,id}=this,actors=layer.terminalPeople;
    const people=reading?.people??[];
    this.access(user,people);
    if(!actors||!this.staffed)return;
    const contacts=layer.terminals.rooms.get(id)?.held?.room?.contacts;
    if(user.level||feed?.state!=='ready'){
      contacts?.mark(user.at,[]);
      if(actors.shown)actors.hide();
      return;
    }
    if(!actors.ready&&!actors.loading)void actors.fill();
    if(!actors.ready)return;
    const ranked=[];
    const consider=person=>{
      const d=distance(user.at,person.at);
      if(d>.36&&d<(actors.budget<=16?52:92))ranked.push({d,person});
    };
    for(const p of people)consider(p);
    for(const p of this.staff)consider(p);
    ranked.sort((a,b)=>a.d-b.d);
    const visible=ranked.slice(0,actors.budget).map(({person:p})=>{
      const moving=p.action==='walk';
      const seconds=moving?p.elapsed*p.speed/1.15:feed.time;
      return {...p,moving,seated:p.action==='sit',seconds:Math.max(0,seconds+(p.number??0)*.24)};
    });
    actors.show(visible,floor.port.layout.frame,this.height-floor.t.floor_drop_m);
    contacts?.mark(user.at,actors.standing??[]);
  }
  close() {
    if(!this.active)return;
    this.active=false;
    const {C,layer,id,scene,viewer,before}=this;
    if(viewer.isDestroyed?.())return;
    layer.terminals.rooms.get(id)?.held?.room?.contacts?.mark([0,0],[]);
    layer.showTerminal(id,false);
    const camera=viewer.camera,controls=scene.screenSpaceCameraController;
    controls.enableInputs=before.inputs;
    controls.enableCollisionDetection=before.collision;
    camera.frustum.near=before.near;
    if(Number.isFinite(before.fov))camera.frustum.fov=before.fov;
    camera.setView({destination:before.destination,orientation:before.orientation,endTransform:C.Matrix4.IDENTITY});
    camera.lookAtTransform(before.transform);
    if(before.tracked)viewer.trackedEntity=before.tracked;
    scene.requestRender();
  }
}

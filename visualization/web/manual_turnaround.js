// Presentation of the manual session's server-owned ground procedure.
// No wall-clock progress, polling or modification of aircraft state.
import {PassengerBoardingLayer,BoardingSteps} from './passenger_boarding.js';
import {cablePrimitive,cableGeometry,chargingInlet} from './charging_cables.js';
import {ScenarioPassengerLayer} from './scenario_passengers.js';

// Reuse the same articulated charging hand and connector as the operations
// view. The native procedure owns the walk and plug times. Only the walk back
// to the cabinet is cosmetic and does not prolong charging or block a pilot.
export function chargingVisit(g,profile) {
 const [cabinet,inlet]=g.crew_path,[longitude_deg,latitude_deg,deck]=g.position;
 const connection={longitude_deg:cabinet[0],latitude_deg:cabinet[1],altitude_m:deck+.95,
  port_height_m:inlet[2]-deck||.85,port_right_m:profile?.right_m??0};
 const entity={source:'scenario',flight_phase:'parked',longitude_deg,latitude_deg,altitude_m:deck,heading_deg:g.heading_deg};
 const port=profile?chargingInlet(entity,connection,deck,profile):inlet;
 if(profile)connection.port_height_m=profile.height_m??connection.port_height_m;
 const dx=(port[0]-cabinet[0])*111320*Math.cos(latitude_deg*Math.PI/180),dy=(port[1]-cabinet[1])*111320;
 const length=Math.hypot(dx,dy);
 if(!(length>.2&&g.crew_walk_s>0))return null;
 const at=u=>[cabinet[0]+(port[0]-cabinet[0])*u,cabinet[1]+(port[1]-cabinet[1])*u];
 // The data gives attachment points. Keep the worker outside the cabinet
 // and at arm's length from the fuselage, not centred on either socket.
 const from=Math.min(.3,1.15/length),to=1-Math.min(.25,.44/length);
 const start=at(from),end=at(to),distance=(to-from)*length;
 const first=g.crew_start_s,plug=first+g.crew_walk_s,connected=g.charge_at_s>plug?g.charge_at_s:plug+4;
 const heading=Math.atan2(dx,dy)*180/Math.PI;
 const row={owner:'charger:manual',role:'charger',vertiport:g.vertiport,stand:g.gate,aircraft_id:'manual',
   heading,spot:start,cabinet:at(from*.55),port:port.slice(0,2),connection,deck_m:deck,segments:[
    {action:'walk',t0:first,t1:plug,path:[start,end],d:[0,distance],cable:true},
    {action:'plug',t0:plug,t1:connected,path:[end],d:[0],heading},
    {action:'back',t0:connected,t1:connected+distance/1.4,path:[end,start],d:[0,distance]}]};
 [connection.longitude_deg,connection.latitude_deg]=row.cabinet;
 return {entity,row,connected};
}
export function turnaroundVisual(sample){
 const g=sample?.ground_handling;if(!g?.position||!g.start_s&&g.start_s!==0)return null;
 const elapsed=Math.max(0,sample.time_s-g.start_s),release=g.release_s;
 const after=Number.isFinite(release)?sample.time_s-release:null;
 const open=Number.isFinite(g.door_open)?g.door_open:after===null?Math.min(1,elapsed/2):Math.max(0,1-Math.max(0,after-3)/2);
 const progress=Math.max(0,Math.min(1,(elapsed-g.crew_start_s)/Math.max(.01,g.crew_walk_s)));
 const cable=Boolean(g.socket)&&Array.isArray(g.crew_path)&&g.charge_requested_s!==null&&elapsed>=g.crew_start_s&&(after===null||after<(g.disconnect_s??3));
 return {g,elapsed,open,progress,cable};
}
export class ManualTurnaround{
 constructor(C,viewer,{assets,warning=()=>{}}){Object.assign(this,{C,viewer,assets,warning});this.scene=viewer.scene;this.steps=new BoardingSteps(C,this.scene);}
 clear(){
  this.people?.destroy();this.worker?.destroy();this.people=this.worker=null;this.operation=this.visit=null;
  if(this.cable)this.scene.primitives.remove(this.cable);this.cable=null;this.cableKey=null;
  this.steps.destroy();this.stepPath=null;
  this.releaseDoors();this.anchor=null;
 }
 releaseDoors(){
  if(this.doorModel&&!this.doorModel.isDestroyed?.()){
   for(const node of this.doors)if(node&&!node.isDestroyed?.()){node.matrix=node.originalMatrix;node.aerodtTurnaroundAngle=undefined;}
   // Replay may resume at the same passenger time it left when manual took over.
   this.doorModel.aerodtDoorKey=undefined;
  }
  this.doors=null;this.doorModel=null;
 }
 update(sample,model,asset,plan,shown){
  const C=this.C,v=turnaroundVisual(sample),g=v?.g;
  if(!v){if(this.operation)this.clear();return;}
  const alightingStart=g.alighting_start_s===undefined?g.start_s+2:g.alighting_start_s;
  const key=`${g.start_s}:${g.vertiport}:${g.gate}:${alightingStart??'door'}:${g.charge_requested_s??'waiting'}`;
  if(this.operation!==key){
   this.clear();this.operation=key;
   const makePlan=(walk,start)=>({vehicle:plan.vehicle,alighting:walk,legs:[{stage:'charge',start_s:start,path:[[...g.position]]}]});
   if(g.walk?.count&&Number.isFinite(alightingStart))this.people=new PassengerBoardingLayer(C,this.scene,makePlan(g.walk,alightingStart),this.assets,this.warning,{steps:false});
   if(g.crew_path?.length>=2&&g.charge_requested_s!==null){
    this.visit=chargingVisit(g,asset?.cockpit?.charging_port);
    if(this.visit){
     this.worker=new ScenarioPassengerLayer(C,this.scene,{budget:3,roles:['crew'],assets:this.assets,warning:this.warning,
       displayAnchor:()=>({time:this.workerTime})});
     this.worker.setWatchStations({});
     this.worker.setShown(true);
     this.worker.tell([this.visit.row],0);
    }
   }
   const sill=asset?.cockpit?.ground_door?.height_m;
   if(sill>0&&g.door){
    const h=g.heading_deg*Math.PI/180;
    const lateral=1.3*g.door_side;
    const foot=[g.door[0]+Math.cos(h)*lateral/(111320*Math.cos(g.door[1]*Math.PI/180)),g.door[1]-Math.sin(h)*lateral/111320];
    this.stepPath={alighting:true,path:g.walk?.path??[g.door,foot],door_height_m:sill,door_side:g.door_side};
   }
  }
  this.people?.update(sample.time_s,shown);
  if(this.worker){
   this.workerTime=v.elapsed;
   const visible=shown&&g.phase!=='released';
   if(this.worker.shown!==visible){
    this.worker.setShown(visible);
    if(visible)this.worker.tell([this.visit.row],0);
   }
   this.worker.update();
  }
  this.steps.update(this.stepPath,g.position[2],shown&&v.open>.6);
  const spec=asset?.cockpit?.ground_door;
  if(model?.ready&&spec){
   if(this.doorModel!==model){this.releaseDoors();this.doors=['right','left'].map(side=>model.getNode(spec.nodes[side]));this.doorModel=model;}
   for(const [i,node] of (this.doors??[]).entries())if(node){
    // Index 0 is the starboard hatch; a positive angle swings its free edge
    // outward. Same sign as showDoors in cabin_passengers.js.
    const active=(g.door_side>0?0:1)===i,angle=active?v.open*spec.open_deg*Math.PI/180*(i===0?1:-1):0;
    // A door that has not moved keeps its matrix: rewriting it every frame
    // dirtied the model's node tree for nothing while the aircraft stood.
    if(node.aerodtTurnaroundAngle===angle)continue;node.aerodtTurnaroundAngle=angle;
    const rotation=C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationY(angle));
    node.matrix=C.Matrix4.multiply(node.originalMatrix,rotation,new C.Matrix4());
   }
  }
  // The stand does not move: its Cartesian is made once per procedure.
  if(!this.anchor||this.anchorKey!==key){this.anchor=C.Cartesian3.fromDegrees(...g.position);this.anchorKey=key;}
  const near=C.Cartesian3.distance(this.scene.camera.positionWC,this.anchor)<650;
  const handling=this.worker?.chargingCrew.get('manual');
  if(!v.cable||!shown||!near||!handling){if(this.cable)this.scene.primitives.remove(this.cable);this.cable=null;this.cableKey=null;return;}
  // Update the carried end at 10 Hz and build the connected lead only once.
  const retract=Number.isFinite(g.release_s)?Math.max(0,(sample.time_s-g.release_s)/(g.disconnect_s??3)):0;
  const cableKey=retract>0||handling.action!=='connected'?Math.floor(v.elapsed*10):'connected';
  if(cableKey===this.cableKey)return;
  const pose=retract>0?{...handling,extension:1-retract,insert:0,laid:null,hand:[...handling.row.port,g.position[2]+.85]}:handling;
  const geometry=cableGeometry(this.visit.entity,0,null,pose);
  if(!geometry){if(this.cable)this.scene.primitives.remove(this.cable);this.cable=this.cableKey=null;return;}
  if(this.cable)this.scene.primitives.remove(this.cable);
  this.cable=this.scene.primitives.add(cablePrimitive(C,geometry));this.cableKey=cableKey;
 }
 destroy(){this.clear();}
}

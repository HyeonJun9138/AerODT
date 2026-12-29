// Display only. Passenger events and time come from the operation's schedule.
import {pilotAboard} from './boarding_staff.js';
import {passengerSeated,stairHold} from './passenger_boarding.js';
export function cabinAt(record,walk,carry=0){
 const b=walk?.walk,t=Number(walk?.elapsed_s)+carry;
 if(!b?.release_s)return {seats:Array.from({length:Math.max(0,record?.on_board??0)},(_,i)=>i),open:0,side:1};
 // Older recordings wait for the stair after gate-in. Use the same
 // clock as walkersAt. New schedules account for it in the release times.
 const leaving=walk.phase==='alighting',hold=leaving?stairHold(b):0;
 const seats=[];
 for (let i=0;i<b.release_s.length;i++) {
  if(passengerSeated(b,i,t-hold,leaving)) seats.push(b.passenger_routes?.[i]?.seat_index??i);
 }
 const open=Math.max(0,Math.min(1,t/2,(b.duration_s+hold-t)/2));
 const state={seats,open,side:b.door_side??1};
 if(walk.phase==='gathering'||(!leaving&&!pilotAboard(b,t)))state.pilotAboard=false;
 return state;
}

export function manualCabinAt(ground,time_s){
 const start=ground.alighting_start_s===undefined ? ground.start_s+2 : ground.alighting_start_s;
 return cabinAt(null,{walk:ground.walk,phase:'alighting',elapsed_s:Number.isFinite(start)?time_s-start:-Infinity});
}

const cabinCache=new WeakMap();
export function showCabin(C,model,profile,seats,{ownSeat=null,preview=false,seconds,doorOpen=0,pilotAboard=true}={}){
 if(!model?.ready||model.isDestroyed?.()||!profile?.occupant_nodes)return;
 // A separate playhead for each aircraft. Quiet the seated figures
 // through the handover to/from the walkers at the open door.
 const motion=model.customShader?.uniforms?.u_kp2Seated?.value;
 if (motion) {
  const running=Number.isFinite(seconds);
  motion.x=running?((seconds%96+96)%96)*Math.PI/48:0;
  motion.y=1-Math.max(0,Math.min(1,doorOpen||0));
  motion.z=running?1:0;
 }
 model.aerodtCabinSeats=seats;
 ownSeat??=model.aerodtOwnSeat;preview=preview||model.aerodtPreview;
 let cached=cabinCache.get(model);
 if(!cached||cached.profile!==profile){cached={profile,nodes:profile.occupant_nodes.map(name=>model.getNode(name))};cabinCache.set(model,cached);}
 for(const [i,name] of profile.occupant_nodes.entries()){
  const node=cached.nodes[i];if(!node)continue;
  const shown=(preview||(seats?.includes?.(i)??seats?.has?.(i)??false))&&name!==ownSeat;
  if(shown&&!node.aerodtSized){const scale=1/(profile.occupant_default_scale??.0001);
   node.matrix=C.Matrix4.multiplyByScale(node.originalMatrix,new C.Cartesian3(scale,scale,scale),new C.Matrix4());node.aerodtSized=true;}
  if(node.show!==shown)node.show=shown;
 }
 // At handover the walking pilot gives way to the model's cockpit mesh.
 if(profile.pilot_node){
  const pilot=cached.pilot===undefined?(cached.pilot=model.getNode(profile.pilot_node)??null):cached.pilot;
  if(pilot){
   const shown=pilotAboard&&!model.aerodtPilotView?.();
   if(shown&&!pilot.aerodtSized){const scale=1/(profile.occupant_default_scale??.0001);
    pilot.matrix=C.Matrix4.multiplyByScale(pilot.originalMatrix,new C.Cartesian3(scale,scale,scale),new C.Matrix4());pilot.aerodtSized=true;}
   if(pilot.show!==shown)pilot.show=shown;
  }
 }
}

// How far the cabin door last shown on a model stands open, for those who hear it (0 to 1).
export const doorShare=model=>{const share=Number(model?.aerodtDoorKey?.split(':')[1]);return Number.isFinite(share)?share:null;};
export function showDoors(C,model,profile,state){
 const spec=profile?.ground_door;if(!model?.ready||!spec||model.isDestroyed?.())return;
 const key=`${state.side}:${state.open.toFixed(3)}`;if(model.aerodtDoorKey===key)return;model.aerodtDoorKey=key;
 // Index 0 is the starboard hatch. The panel hangs aft of a pivot at its
 // forward edge, so about the node's own up axis a positive angle swings that
 // free edge toward +z: outward for the starboard door, inward for the port
 // one. Hence +1 for index 0 and -1 for index 1, and why this sign has to move
 // whenever the index stops meaning the side it means here.
 for(const [i,side] of ['right','left'].entries()){
  const node=model.getNode(spec.nodes[side]);if(!node)continue;
  const angle=(state.side>0?i===0:i===1)?state.open*spec.open_deg*Math.PI/180*(i===0?1:-1):0;
  node.matrix=C.Matrix4.multiply(node.originalMatrix,C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationY(angle)),new C.Matrix4());
 }
}

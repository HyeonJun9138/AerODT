// Reuse the operations view's passengers, moving stairs, cabin doors and charging lead.
// All positions and times come from this manual connection and its measured vertiport deck.
import {PassengerBoardingLayer} from '/visualization/passenger_boarding.js';
import {cabinAt, showCabin, showDoors} from '/visualization/cabin_passengers.js';
import {pilotRun} from '/visualization/boarding_staff.js';
import {StandCable} from '/visualization/charging_cables.js';
import {SkidCarrier} from '/visualization/skid_carrier.js';

// Keep the lounge and steps on the visible side. The tug can turn under this bearing without
// swinging the camera round the aircraft. A pilot's drag, pan or zoom always takes precedence.
export function gateCamera(orbit,gate,state) {
  const stage = state.ground_service?.stage;
  if (orbit.onStand && (stage === 'air' || state.ground_service?.drive)) orbit.trackFlight();
  if (orbit.onStand && orbit.style === 'heading') {
    const bearing = gate.heading_deg - 128 * (gate.door_side ?? 1);
    const yaw = Number.isFinite(orbit.heading) ? orbit.heading : state.heading_deg;
    orbit.azimuth = orbit.targetAzimuth = (bearing - yaw + 540) % 360 - 180;
    orbit.pivotUp = orbit.targetPivotUp = 0;
  }
  return state.grounded && stage !== 'air';
}

const PLUGGED = new Set(['charging','charged']);
// The pilot comes out of the lounge with the passengers: until then the seat is empty.
const BEFORE_BOARDING = new Set(['gate','service','requested','charging','charged']);

export class GateScene {
  // `peer`: the deck of another pilot's aircraft, on the screen of this one.
  constructor(view,walks,bays=[],{peer=false}={}) {
    this.view = view;
    this.peer = peer;
    // The doors of the lift open for the passengers, as on the operations map (globe.js).
    const detail = !peer && view.vertiports?.layers?.[0]?.facilityDetail;
    if (detail) {
      detail.liftAt = position => {
        for (const {gate} of [{gate:this},...view.peers?.peers?.values() ?? []]) {
          const lift = gate?.walkers?.lift;
          if (lift && view.C.Cartesian3.distance(lift.position,position) < 6) return lift.opening;
        }
        return 0;
      };
      this.liftDoors = detail;
    }
    this.units = new Map(bays.map(bay=>[bay.equipment, {
      bay, rig:new SkidCarrier(view.C,view.map.scene),
      idle:{...bay,phase:'parked',north_m:0,east_m:0,lift_m:0,travel_m:0,grip:0,reverse:false},
    }]));
    this.walks = walks;
    // The carrier fits its shoes to the skids of the airframe (carrierFit); a KP-2A keeps those of its skid version.
    this.liftedAs = view.model?.on_skids && !/^kp2/.test(view.model.id) ? view.model.id : 'kp2a_skid';
    this.cable = new StandCable(view.C,view.map.scene,connection=>this.view.vertiports?.layers[0]?.chargerCabinet(connection));
    this.request = new AbortController();
    if (Object.keys(walks).length) this.loadPeople();
  }

  // Once, when there is a walk to show; another pilot's comes after the scene was made (peer_aircraft.js).
  loadPeople() {
    this.peopleLoading ??= fetch('/api/visual-assets',{signal:this.request.signal}).then(r=>r.json()).then(({assets})=>{
      this.people = new Map(assets.map(item=>[item.asset_id,item]));
    }).catch(error=>{if (!this.request.signal.aborted) console.warn('VDT passenger assets',error);});
  }

  // Pull back around the midpoint while the unladen rig is travelling.
  // Never overwrite the pilot's orbit settings or their chosen cockpit view.
  frameCarrier(eye,state,time) {
    const {chaseOrbit:orbit,map,reducedMotion} = this.view;
    const unit=state.ground_service?.carrier;
    const follow=!orbit.manuallyFramed && orbit.style==='heading' &&
      (unit?.phase==='approach' || (unit?.phase==='clear' && state.ground_service.stage==='carrier'));
    if (!eye.pivot || (!follow && !this.framing)) return;
    const frame=this.framing ??= {n:0,e:0,time};
    const blend=reducedMotion ? 1 : -Math.expm1(-Math.max(0,time-frame.time)/300);
    frame.time=time;
    frame.n+=((follow ? unit.north_m : 0)-frame.n)*blend;
    frame.e+=((follow ? unit.east_m : 0)-frame.e)*blend;
    const distance=Math.hypot(frame.n,frame.e);
    if (!follow && distance<.01) {this.framing=null;return;}
    const lens=map.camera.frustum;
    const slope=Math.tan(lens.fovy/2)*Math.min(1,lens.aspectRatio);
    const range=Math.min(orbit.maxRange,orbit.range+distance*.63/Math.max(.1,slope));
    const elevation=Math.min(48,orbit.elevation+distance*1.6)*Math.PI/180;
    const direction=eye.facing_deg*Math.PI/180;
    eye.pivot.north_m+=frame.n*.5;
    eye.pivot.east_m+=frame.e*.5;
    eye.north_m=eye.pivot.north_m-range*Math.cos(elevation)*Math.cos(direction);
    eye.east_m=eye.pivot.east_m-range*Math.cos(elevation)*Math.sin(direction);
    eye.up_m=eye.pivot.up_m+range*Math.sin(elevation);
  }

  update(state) {
    const g = state.ground_service;
    if(this.peer)this.deck=g&&state.grounded!==false&&g.stage!=='air'&&g.stage!=='away'?g.vertiport:null;
    if (!g) return;
    const {C,map,gateProfile,frameHeight,decks} = this.view;
    // One model per physical bay, including while the aircraft is airborne.
    // Older recordings supply only the assigned unit, relative to the aircraft.
    const assignment=g.carrier;
    if (assignment && !this.units.has(assignment.equipment))
      this.units.set(assignment.equipment,{rig:new SkidCarrier(C,map.scene)});
    const destination=decks.find(deck=>deck.id===this.view.site.deck.destination)?.top;
    // A unit another pilot has called out (동시 접속 비행) is drawn under that pilot's aircraft, not in its bay.
    const elsewhere=this.view.peers?.carriersOut;
    for (const [id,unit] of this.units) {
      const active=assignment?.equipment===id && (!unit.bay || assignment.phase!=='parked');
      if (!active && elsewhere?.has(id)) {unit.rig.update(null);unit.parked=false;continue;}
      const pose=active ? assignment : unit.idle;
      if (!pose) {unit.rig.update(null);continue;}
      // Parked models only need another update after loading or a change to deck height.
      if (!active && unit.parked && unit.height===frameHeight && unit.destination===destination) continue;
      const n=active ? state.north_m+pose.north_m : unit.bay.north_m;
      const e=active ? state.east_m+pose.east_m : unit.bay.east_m;
      const deck=this.view.toWorld(n,e,0);
      const alignment=active ? Math.max(0,1-Math.hypot(pose.north_m,pose.east_m)/7) : 0;
      unit.rig.update({...pose,north_m:0,east_m:0,alignment},deck,
        this.view.gearSpec,this.view.model.visual_scale,null,this.liftedAs,state.time_s);
      unit.parked=!active && unit.rig.model?.ready;
      unit.height=frameHeight;
      unit.destination=destination;
    }
    const top = decks.find(deck=>deck.id === g.vertiport)?.top ?? frameHeight;
    const schedule = this.walks[g.vertiport]?.[g.stage];
    const seconds = Math.max(0,state.time_s - g.start_s);
    if (this.schedule !== schedule || top !== this.top) {
      this.walkers?.destroy();
      this.walkers = null;
      this.schedule = schedule;
      this.top = top;
      if (schedule) {
        const leg = {stage:g.stage==='boarding'?'gate_out':'charge',start_s:0,path:[[...schedule.path[0],top]]};
        const plan = {vehicle:{id:this.view.model.id},legs:[leg],[g.stage]:schedule};
        this.walkers = new PassengerBoardingLayer(C,map.scene,plan,id=>this.people?.get(id));
      }
    }
    this.walkers?.update(seconds,true);
    this.crew?.atStair(this,this.walkers?.crew?.model.show ? g.vertiport : null,g.gate);
    if (gateProfile) {
      const model = this.view.droneModel();
      if (model) {
        model.aerodtPilotView ??= () => this.view.view === 'pilot';
        const cabin = cabinAt(g,schedule && {walk:schedule,phase:g.stage,elapsed_s:seconds});
        const pilotAboard = cabin.pilotAboard ??
          !(BEFORE_BOARDING.has(g.stage) && !g.on_board && pilotRun(this.walks[g.vertiport]?.boarding));
        showCabin(C,model,gateProfile,cabin.seats,{seconds:state.time_s,doorOpen:cabin.open,pilotAboard});
        showDoors(C,model,gateProfile,cabin);
      }
    }
    if (!this.peer && this.crew) {
      // The same next corner and dock limit as the taxi instrument. Only
      // consider pilots on this deck when signalling a crossing conflict.
      const point=position=>{
        const p=C.Cartographic.fromCartesian(position);
        return [C.Math.toDegrees(p.longitude),C.Math.toDegrees(p.latitude)];
      };
      const pilot=g.drive&&this.view.dronePosition ? {id:'gate',deck:g.vertiport,stand:g.gate,
        point:point(this.view.dronePosition),drive:g.drive,heading:state.heading_deg} : null;
      const traffic=[];
      if(pilot)for(const peer of this.view.peers?.peers?.values()??[]){
        if(peer.gate?.deck===g.vertiport && peer.position)traffic.push({id:peer,deck:g.vertiport,point:point(peer.position)});
      }
      this.crew.at(state.time_s,pilot,traffic);
    }
    this.lead(g,state,top);
  }

  // The crew of the decks, once they are drawn (site_vertiports.js).
  get crew() {return this.view.vertiports?.crew ?? null;}

  // The charging cable, from the hand of the worker who brings it to the port and back.
  lead(g,state,top) {
    const plugged = PLUGGED.has(g.stage), hand = !this.peer && this.crew?.cable() || null;
    if (!plugged && !hand) {this.cable.update(null);return;}
    const {C,dronePosition,gateProfile} = this.view, spot = C.Cartographic.fromCartesian(dronePosition);
    this.cable.update({vertiport_id:g.vertiport,charger_id:hand?.row.charger_id ?? g.charger,
      state:g.stage === 'charged' ? 'complete' : g.stage === 'charging' && g.plugged !== false ? 'charging' : 'connecting',
      longitude_deg:C.Math.toDegrees(spot.longitude),latitude_deg:C.Math.toDegrees(spot.latitude),
      heading_deg:state.heading_deg,deck_m:top,profile:gateProfile?.charging_port},hand);
  }

  destroy() {
    this.request.abort();
    for (const {rig} of this.units.values()) rig.destroy();
    this.units.clear();
    this.walkers?.destroy();
    this.crew?.atStair(this,null);
    if (!this.peer) this.crew?.tell([],0);
    this.cable.destroy();
    if (this.liftDoors) this.liftDoors.liftAt = null;
    if (this.view.gateProfile) {
      const {C,gateProfile} = this.view, model = this.view.droneModel();
      if (model) {
        showCabin(C,model,gateProfile,[]);
        showDoors(C,model,gateProfile,{open:0,side:1});
        delete model.aerodtPilotView;
      }
    }
  }
}

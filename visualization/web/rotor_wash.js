// The air a rotor throws down, spreading over a flat pad. Local coordinates are north, east, up, from the aircraft.
// The perspective camera is the only consumer of these translucent streamlines. A rotor comes from the flight's own report
// of its drives (KP-2A at Jamsil, diskWash) or from the drawn aircraft and what its flight says of its rotors (drawnWash).
import {deckUnder, rotorDisks, rotorNodes, rotorSmear} from './rotor_disks.js';
import {measuredRotorGroups} from './rotor_observation_pose.js';

const rad = Math.PI / 180;
const LINES = 48, MOST_PER_ROTOR = 12;
const AIR_KG_M3 = 1.225;
// What the rotors of such an aircraft carry in the hover (N per square metre of disc), where the flight reports no thrust.
const USUAL_LOADING_PA = 520;
const finite = Number.isFinite;

export function sceneAir(state, fallback, milliseconds) {
  const wind = state?.vdt?.wind ?? state?.wind;
  return {seconds: finite(state?.time_s) ? state.time_s : milliseconds / 1000,
    wind: finite(wind?.speed_mps) && finite(wind.from_deg) ? wind : fallback};
}

export function diskWash(state, index) {
  const v = state?.vdt, d = v?.drives?.[index], hub = d?.hub_body_m;
  if (!Array.isArray(hub) || hub.length !== 3 || !hub.every(finite)) return null;
  const r = d.radius_m, h = d.hub_agl_m, rho = v.aero?.rho_kg_m3;
  if (![r,h,rho,d.thrust_n].every(finite) || r <= 0 || rho <= 0 || h <= 0 || h >= 8*r || d.thrust_n <= 0) return null;
  const angle = (index === 0 ? v.tilt_from_vertical_deg?.[1] : index === 2 ? v.tilt_from_vertical_deg?.[0] : 0);
  const [wn,we,wd] = v.wind?.ned_mps ?? [];
  if (![angle,wn,we,wd,state.heading_deg,state.roll_deg,state.pitch_deg].every(finite)) return null;
  const yaw = state.heading_deg*rad, pitch = state.pitch_deg*rad, roll = state.roll_deg*rad;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  function ned(x,y,z) {
    const along = cp*x + sp*(sr*y+cr*z), across = cr*y-sr*z;
    return [cy*along-sy*across, sy*along+cy*across, -sp*x+cp*(sr*y+cr*z)];
  }
  const [north,east] = ned(...hub);
  return washDisk({north, east, height: h, radius: r, thrust_n: d.thrust_n, gain: d.ground_gain, rho,
    thrown: ned(-Math.sin(angle*rad),0,Math.cos(angle*rad))}, [wn,we,wd], state);
}

// One rotor's wash over the pad: hub north and east of the aircraft and height over the pad (m), the way its air is thrown
// (unit north, east, down), radius, thrust, air density; the wind [north, east, down] and the aircraft's own way over ground.
export function washDisk({north, east, height: h, radius: r, thrust_n: thrust, thrown: [dx,dy,dz], gain = 1, rho = AIR_KG_M3},
  [wn,we,wd = 0], {north_mps = 0, east_mps = 0} = {}) {
  if (!(r > 0 && h > 0 && h < 8*r && thrust > 0 && dz >= .15)) return null;
  const jet = 2*Math.sqrt(thrust/(2*rho*Math.PI*r*r));
  const down = jet*dz + wd;
  if (down < 1) return null;
  const flight = h / down;
  const driftN = wn - (north_mps ?? 0), driftE = we - (east_mps ?? 0);
  const speed = jet*dz / (1+h/(4*r));
  const visibility = Math.min(1, speed/8) * Math.min(1, (8-h/r)/4) * Math.min(1, (dz-.15)/.4);
  return {north:north + (jet*dx+driftN)*flight, east:east + (jet*dy+driftE)*flight,
    driftN,driftE,speed,r,visibility, gain};
}

// The air's own movement as [north, east, down], from any of the ways the screens give it.
export function windNed(wind) {
  if (wind?.ned_mps) return wind.ned_mps;
  if (Array.isArray(wind)) return [wind[1] ?? 0, wind[0] ?? 0, 0];   // the sky's drift: east, north
  if (!finite(wind?.speed_mps) || !finite(wind.from_deg)) return [0, 0, 0];
  return [-wind.speed_mps*Math.cos(wind.from_deg*rad), -wind.speed_mps*Math.sin(wind.from_deg*rad), 0];
}

// Per-shaft force and speed by the names in the actual model.
const names = new WeakMap();
function shafts(record, observation) {
  if (!observation?.rotors || !record) return null;
  let known = names.get(record);
  if (!known || known.airframe !== observation.airframe) names.set(record, known = {airframe: observation.airframe,
    ids: new Map(measuredRotorGroups(record, observation.airframe).map(group => [group.spec.nodes[0].name, group.id]))});
  const {rotors} = observation;
  return name => {
    const id = known.ids.get(name);
    return Array.isArray(rotors) ? rotors.find(rotor => rotor.id === id) : rotors[id];
  };
}

// The wash of every rotor of a drawn aircraft that stands `height` m over a flat surface at `position` (ECEF), with that
// place's east, north and up. `model` with its `rotors` rig; `record` the library's rotors. Thrust as reported (`observation`),
// else `carried(name)`, else what the drawn speed of the rotor stands for.
export function drawnWash(C, {model, rotors, record, position, east, north, up, height, observation, carried, wind, travel}) {
  const reported = shafts(record, observation), disks = [];
  for (const rotor of rotorDisks(C, model, rotorNodes(rotors))) {
    const {hub, axis, radius_m: radius} = rotor;
    const x = hub.x-position.x, y = hub.y-position.y, z = hub.z-position.z;
    const on = (v, a, b, c) => v.x*a + v.y*b + v.z*c;
    const smear = rotorSmear(model, rotor.channel);
    const sample = reported?.(rotor.name);
    const thrust = sample?.thrust_n ?? carried?.(rotor.name) ?? (smear > .15 ? USUAL_LOADING_PA*Math.PI*radius*radius*Math.min(1, smear/.6)**2 : 0);
    const disk = washDisk({north: on(north,x,y,z), east: on(east,x,y,z), height: height+on(up,x,y,z), radius, thrust_n: thrust,
      thrown: [-on(north,axis.x,axis.y,axis.z), -on(east,axis.x,axis.y,axis.z), on(up,axis.x,axis.y,axis.z)]}, wind, travel);
    if (disk && finite(sample?.speed_radps)) disk.radps = sample.speed_radps;
    disks.push(disk);
  }
  return disks;
}


export function washPoint(disk, angle, phase) {
  const reach = disk.r*(.52+phase*3.4);
  const age = phase*disk.r*3.4/Math.max(1,disk.speed);
  return [disk.north+Math.cos(angle)*reach+disk.driftN*age,
    disk.east+Math.sin(angle)*reach+disk.driftE*age, .015+disk.r*(.06+.15*phase*phase)];
}

export class RotorWash {
  constructor(C, scene) {
    this.C = C;
    this.scene = scene;
    this.lines = [];
    this.run = [];
  }

  // `disks` from diskWash or drawnWash, `seconds` the flight's time, `place(north, east, up)` a point over the pad in the world.
  // The lines are shared out: an aircraft of eighteen small rotors costs what one of four does.
  update(disks, seconds, place) {
    const {C,scene} = this;
    let used = 0;
    // The phase follows simulated time, including pause and accelerated playback. It is summed up, so a change of thrust
    // speeds the lines up and never throws them about.
    const step = finite(seconds) && finite(this.seconds) ? Math.min(1, Math.max(0, seconds-this.seconds)) : 0;
    this.seconds = seconds;
    if (disks?.length && finite(seconds)) {
      // The realistic surface already scatters dust or spray. Keep a few
      // broken glints in it instead of drawing a diagram of white spokes.
      const natural = scene.aerodtAtmosphere?.active;
      const count = natural ? Math.max(1,Math.floor(16/disks.length)) :
        Math.min(MOST_PER_ROTOR, Math.max(2, Math.floor(LINES/disks.length)));
      for (let i=0; i<disks.length; i++) {
        const disk = disks[i];
        if (!disk || disk.visibility < .04) continue;
        if (!this.collection) this.collection = scene.primitives.add(new C.PolylineCollection());
        const cycle = Math.min(2.4, .14*disk.speed/disk.r);
        const run = this.run[i] = ((this.run[i] ?? 0) + step*cycle) % 1;
        for (let j=0; j<count; j++) {
          const phase = (run + j*.618034 + i*.27) % 1;
          const angle = (j+.24*i)*2*Math.PI/count;
          const at = p => {
            const [n,e,z] = washPoint(disk, angle+.12*p, p);
            return place(n,e,z);
          };
          const positions = [at(phase),at(phase+.09),at(phase+.16)];
          const alpha = (natural ? .062 : .29 + Math.min(.16, 3*(disk.gain-1)))*disk.visibility*Math.sin(Math.PI*phase);
          let line = this.lines[used++];
          if (!line) {
            const material = C.Material.fromType('Color',{color:new C.Color(.84,.95,1,alpha)});
            line = this.collection.add({positions,width:natural?1.12:1.65,material});
            this.lines.push(line);
          } else {
            line.show = true;
            line.width = natural?1.12:1.65;
            line.positions = positions;
            line.material.uniforms.color.alpha = alpha;
          }
        }
      }
    }
    for (let j=used; j<this.lines.length; j++) this.lines[j].show=false;
    if (this.collection) this.collection.show = used > 0;
  }

  // The aircraft's way over the ground (m/s) between two pictures, off how it is drawn moving; held while time stands still.
  travel(model, position, north, east, seconds) {
    const last = this.last?.model === model ? this.last : null, dt = last ? seconds-last.seconds : 0;
    if (dt > 0 && dt < 1) {
      const x = position.x-last.x, y = position.y-last.y, z = position.z-last.z, share = 1-Math.exp(-dt/.2);
      this.moving.north_mps += share*((x*north.x+y*north.y+z*north.z)/dt-this.moving.north_mps);
      this.moving.east_mps += share*((x*east.x+y*east.y+z*east.z)/dt-this.moving.east_mps);
    } else if (dt !== 0 || !last) this.moving = {north_mps: 0, east_mps: 0};
    if (dt !== 0 || !last) this.last = {model, x: position.x, y: position.y, z: position.z, seconds};
    return this.moving;
  }

  destroy() {
    if (this.collection) this.scene.primitives.remove(this.collection);
    this.collection = null;
    this.lines.length = 0;
  }
}

// The operations map and the planned flight: under the aircraft whose lamps and spray are drawn (`rig`: a map item or the
// flight layer) while it is close over a detailed deck. Not from its own seat, not on a phone, not where motion is kept low.
export function updateRotorWash(globe, rig) {
  const wash = globe.rotorWash;
  if (!wash) return;
  const {C, viewer, sceneAtmosphere: sky} = globe, model = rig?.model;
  const decks = globe.vertiportLayer?.pilotDetail?.ready;
  let disks = null, place = null, seconds = null;
  if (model?.ready && model.show !== false && !model.isDestroyed?.() && decks?.size && rotorNodes(rig.rotors).length &&
      !globe.cockpit?.active && !globe.spaceScene?.active && !globe.is2D()) {
    const at = wash.at ??= {local: new C.Cartesian3(), position: new C.Cartesian3(), frame: new C.Matrix4()};
    const deck = deckUnder(C, decks, model.modelMatrix, at.local);
    if (deck && deck.height < 40) {
      const position = C.Matrix4.getTranslation(model.modelMatrix, at.position);
      const f = C.Transforms.eastNorthUpToFixedFrame(position, undefined, at.frame);
      const [east, north, up] = [0, 4, 8].map(k => ({x: f[k], y: f[k+1], z: f[k+2]}));
      const item = rig.entity, id = item?.entity_id, samples = globe.entityScene?.samples;
      seconds = item ? samples?.renderTime(id) : rig.sample?.time_s;
      // By hand from its seat, from the received day, or the plan being flown: as its rotors are turned (entity_scene.js).
      const said = !item ? rig.sample : globe.entityScene.manualSample?.(rig) ?? samples?.telemetryAt?.(id, seconds, at.seen ??= {});
      const observation = said?.actuator_observation ?? (item ? item.actuator_observation : null);
      disks = drawnWash(C, {model, rotors: rig.rotors, record: rig.rotors.spec, position, east, north, up, height: deck.height,
        observation, wind: windNed(sky?.parameters?.precipitation?.wind), travel: wash.travel(model, position, north, east, seconds)});
      place = (n, e, z) => {
        const u = z-deck.height;
        return new C.Cartesian3(position.x+north.x*n+east.x*e+up.x*u, position.y+north.y*n+east.y*e+up.y*u, position.z+north.z*n+east.z*e+up.z*u);
      };
    }
  }
  wash.update(disks, seconds, place);
  return disks;
}

// Project a flight report onto a flat pad. Local coordinates are north, east, up.
// The perspective camera is the only consumer of these translucent streamlines.
const rad = Math.PI / 180;
const count = 12;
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
  const [dx,dy,dz] = ned(-Math.sin(angle*rad),0,Math.cos(angle*rad));
  if (dz < .15) return null;
  const jet = 2*Math.sqrt(d.thrust_n/(2*rho*Math.PI*r*r));
  const down = jet*dz + wd;
  if (down < 1) return null;
  const flight = h / down;
  const driftN = wn - (state.north_mps ?? 0), driftE = we - (state.east_mps ?? 0);
  const speed = jet*dz / (1+h/(4*r));
  const visibility = Math.min(1, speed/8) * Math.min(1, (8-h/r)/4) * Math.min(1, (dz-.15)/.4);
  return {north:north + (jet*dx+driftN)*flight, east:east + (jet*dy+driftE)*flight,
    driftN,driftE,speed,r,visibility, gain:d.ground_gain ?? 1};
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
  }

  update(state, flatWorld, lift, visible) {
    const {C,scene} = this;
    let used = 0;
    if (visible && finite(state.time_s)) {
      for (let i=0; i<Math.min(4,state.vdt?.drives?.length ?? 0); i++) {
        const disk = diskWash(state,i);
        if (!disk || disk.visibility < .04) continue;
        if (!this.collection) this.collection = scene.primitives.add(new C.PolylineCollection());
        // The phase follows simulated time, including pause, seek and accelerated playback.
        const cycle = Math.min(2.4, .14*disk.speed/disk.r);
        for (let j=0; j<count; j++) {
          const phase = (state.time_s*cycle + j*.618034 + i*.27) % 1;
          const angle = (j+.24*i)*2*Math.PI/count;
          const at = p => {
            const [n,e,z] = washPoint(disk, angle+.12*p, p);
            return flatWorld(state.north_m+n,state.east_m+e,lift+z);
          };
          const positions = [at(phase),at(phase+.09),at(phase+.16)];
          const alpha = (.29 + Math.min(.16, 3*(disk.gain-1)))*disk.visibility*Math.sin(Math.PI*phase);
          let line = this.lines[used++];
          if (!line) {
            const material = C.Material.fromType('Color',{color:new C.Color(.84,.95,1,alpha)});
            line = this.collection.add({positions,width:1.65,material});
            this.lines.push(line);
          } else {
            line.show = true;
            line.positions = positions;
            line.material.uniforms.color.alpha = alpha;
          }
        }
      }
    }
    for (let j=used; j<this.lines.length; j++) this.lines[j].show=false;
    if (this.collection) this.collection.show = used > 0;
  }

  destroy() {
    if (this.collection) this.scene.primitives.remove(this.collection);
    this.collection = null;
    this.lines.length = 0;
  }
}

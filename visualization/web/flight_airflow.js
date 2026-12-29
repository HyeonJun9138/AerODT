// Peripheral light scattered by air passing a moving flight camera. One small
// translucent mesh, depth tested outside the cabin. No screen copy or new clock.
const finite = Number.isFinite;
const smooth = (lo, hi, x) => {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t*t*(3 - 2*t);
};
const MAX_WISPS = 24;

// Use the aircraft's travel, never the eye's displacement (orbit, zoom, cut).
// The field supplies N/E/climb, the fleet ECEF and the single flight a course.
export function airTravel(state, place, wind, out) {
  const lon = place.longitude, lat = place.latitude;
  const sl = Math.sin(lon), cl = Math.cos(lon), sp = Math.sin(lat), cp = Math.cos(lat);
  const world = state.velocity_ecef_mps;
  let north, east, up;
  if (world) {
    const radial = cl*world[0] + sl*world[1];
    east = cl*world[1] - sl*world[0];
    north = cp*world[2] - sp*radial;
    up = sp*world[2] + cp*radial;
  } else if (state.velocity_ned_mps) {
    const ned = state.velocity_ned_mps;
    north = ned[0]; east = ned[1]; up = -ned[2];
  } else {
    const course = (state.track_deg ?? state.heading_deg)*Math.PI/180;
    const speed = state.ground_speed_mps ?? state.speed_mps;
    north = state.north_mps ?? speed*Math.cos(course);
    east = state.east_mps ?? speed*Math.sin(course);
    up = state.climb_mps ?? state.vertical_speed_mps ?? 0;
  }
  // Neither a windy hover nor a vertical takeoff should look like cruise.
  const travel = Math.hypot(north, east);
  if (!(travel > 3)) return 0;
  if (wind?.ned_mps) {
    north -= wind.ned_mps[0]; east -= wind.ned_mps[1]; up += wind.ned_mps[2] ?? 0;
  } else if (finite(wind?.from_deg) && finite(wind.speed_mps)) {
    const bearing = wind.from_deg*Math.PI/180;
    north += wind.speed_mps*Math.cos(bearing);
    east += wind.speed_mps*Math.sin(bearing);
  } else {
    east -= wind?.[0] ?? 0;
    north -= wind?.[1] ?? 0;
  }
  const relative = Math.hypot(north, east, up);
  if (!(relative > 1) || !finite(travel + relative)) return 0;
  const radial = cp*up - sp*north;
  out.x = (cl*radial - sl*east) / relative;
  out.y = (sl*radial + cl*east) / relative;
  out.z = (sp*up + cp*north) / relative;
  return Math.min(travel, relative);
}

export function flightMist(p, height) {
  if (p.look.style === 'classic') return 0;
  const haze = (1 - smooth(2000, 26000, p.haze.visibility)) *
    Math.exp(-Math.max(0, height) / p.haze.scaleHeight);
  const above = height - p.cloud.base;
  const deck = p.cloud.coverage * smooth(-160, 60, above) *
    (1 - smooth(p.cloud.thickness - 60, p.cloud.thickness + 160, above));
  return Math.max(haze, deck);
}

// Each seed crosses a short stretch of one edge. Project the relative velocity
// at that point, so a side view streams across and a rear view converges.
// Phase wraps only where the ends of the wisp have already faded to zero.
const VERTEX = `
in vec3 corner;
uniform vec4 u_travel;     // unit ECEF direction, accumulated phase
uniform vec4 u_scatter;    // gain, mist, stretch, daylight
out vec4 v_wisp;
out vec2 v_screen;
void main() {
  float id = corner.z;
  float size = fract(.51 + id*.5698403);
  float cycle = u_travel.w*(.75 + .125*floor(size*5.)) + id*.618034;
  float age = fract(cycle);
  float side = mod(id, 4.);
  float offset = fract(.21 + id*.414214 + mod(floor(cycle), 8.)*.407);
  vec2 rim = vec2(mix(.78,.93,size), (offset-.5)*1.91);
  if (side >= 2.) rim = rim.yx;
  if (mod(side,2.) > .5) rim = -rim;
  vec3 motion = czm_viewRotation*u_travel.xyz;
  vec2 flow = -motion.z*rim - vec2(czm_projection[0][0],czm_projection[1][1])*motion.xy;
  vec2 fit = czm_viewport.zw / min(czm_viewport.z,czm_viewport.w);
  float rate = length(flow);
  vec2 along = flow*fit/max(.001,length(flow*fit));
  vec2 across = vec2(-along.y,along.x);
  float mist = u_scatter.y;
  float gauze = smoothstep(.2,.8,size) * (.09 + .91*mist);
  float span = (.072 + .19*u_scatter.z + gauze*.16)*(.58 + .63*size);
  float width = .006 + .012*size + .14*gauze;
  vec2 drift = flow/max(.72,rate)*(.70 + .25*size);
  v_screen = rim + drift*(age-.5) + (along*span*corner.x + across*width*corner.y)/fit;
  float fade = smoothstep(0.,.27,age)*(1.-smoothstep(.70,1.,age))*smoothstep(.08,.6,rate);
  v_wisp = vec4(corner.xy, fade*u_scatter.x*(.17+.15*size+.14*gauze), gauze);
  vec4 clip = czm_projection*vec4(0.,0.,-4.,1.);
  gl_Position = vec4(v_screen*clip.w,clip.zw);
}`;

const FRAGMENT = `
in vec4 v_wisp;
in vec2 v_screen;
uniform vec4 u_scatter;
void main() {
  float x = v_wisp.x, gauze = v_wisp.w;
  float y = v_wisp.y + gauze*(x*x-.32)*.54;
  float ribbon = max(0.,1.-y*y);
  float tip = max(0.,1.-x*x);
  float edge = smoothstep(.56,.93,max(abs(v_screen.x),abs(v_screen.y)));
  float alpha = v_wisp.z * edge * tip*tip * ribbon*ribbon;
  float filament = max(0.,1.-abs(y)*3.3);
  float wisp = max(0.,1.-abs(y+.19-.36*x*x)*4.);
  alpha *= mix(.45+.55*filament,.43+.24*wisp+.15*y,gauze);
  vec3 light = mix(vec3(.38,.50,.64),vec3(.93,.97,1.),u_scatter.w);
  out_FragColor = vec4(light,alpha);
}`;

function makeCommand(C, context, owner) {
  const data = new Float32Array(MAX_WISPS*6*3);
  for (let i=0; i<MAX_WISPS; i++) {
    data.set([-1,-1,i, 1,-1,i, 1,1,i, -1,-1,i, 1,1,i, -1,1,i],i*18);
  }
  const vertexBuffer = C.Buffer.createVertexBuffer({context,typedArray:data,usage:C.BufferUsage.STATIC_DRAW});
  const vertexArray = new C.VertexArray({context,attributes:[
    {index:0,vertexBuffer,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT}
  ]});
  const shaderProgram = C.ShaderProgram.fromCache({context,attributeLocations:{corner:0},
    vertexShaderSource:new C.ShaderSource({sources:[VERTEX]}),
    fragmentShaderSource:new C.ShaderSource({sources:[FRAGMENT]})});
  return new C.DrawCommand({owner,vertexArray,shaderProgram,pass:C.Pass.TRANSLUCENT,
    primitiveType:C.PrimitiveType.TRIANGLES,executeInClosestFrustum:true,
    boundingVolume:new C.BoundingSphere(new C.Cartesian3(),.5),
    renderState:C.RenderState.fromCache({depthTest:{enabled:true},depthMask:false,blending:C.BlendingState.ALPHA_BLEND}),
    uniformMap:{u_travel:()=>owner.travel,u_scatter:()=>owner.scatter}});
}

export class FlightAirflow {
  constructor(C, scene, handheld = false) {
    this.C = C;
    this.scene = scene;
    this.handheld = handheld;
    this.travel = {x:0,y:0,z:0,w:0};
    this.scatter = {x:0,y:0,z:0,w:0};
    this.reset();
  }

  clearExposure() {
    const exposure = this.scene.aerodtAtmosphere?.values?.travel;
    if (exposure) exposure.w = 0;
  }

  reset() {
    this.clearExposure();
    this.armed = false;
    this.source = null;
    this.scatter.x = 0;
    this.travel.w = 0;
  }

  // Called once the primary eye is in place. The presentation clock follows
  // flight time but limits large steps after a slow frame or in fast replay.
  present(state, p, now, {source, seconds, wind, range = 0, lean = false, cockpit = false}) {
    this.armed = false;
    this.clearExposure();
    if (!state || state.grounded || state.airborne === false || state.kind === 'ground' || state.kind === 'vertical' ||
        state.stale || state.quality === 'stale' || state.done || state.paused ||
        !finite(seconds) || !p || !(range < 180)) return this.reset();
    const place = this.scene.camera.positionCartographic;
    const speed = airTravel(state, place, wind ?? p.precipitation.wind, this.travel);
    if (!speed) return this.reset();
    if (!this.motion) {
      this.readMotion = () => { this.motion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? {}; };
      this.readMotion();
      globalThis.document?.addEventListener('aerodt-motion', this.readMotion);
    }
    if (this.motion.matches) return this.reset();
    const elapsed = seconds - this.seconds, wall = (now - this.now)/1000;
    if (source !== this.source || elapsed < 0 || elapsed > 2 || wall > .5 || wall < 0) {
      this.reset();
      this.source = source;
      this.seconds = seconds;
      this.now = now;
      return;
    }
    if (elapsed > 0) {
      this.seconds = seconds;
      this.now = now;
      const dt = Math.min(.08, elapsed, wall*1.25);
      const stretch = Math.min(1,speed/48);
      this.travel.w = (this.travel.w + dt*(.48 + 1.75*stretch)) % 64;
      const wet = Math.min(1,p.precipitation.rain + p.precipitation.snow);
      const gain = (.78*smooth(3,17,speed) + .35*smooth(14,45,speed)) *
        (1 - smooth(65,180,range)) * (1 - .67*wet) * (cockpit ? .7 : 1);
      this.scatter.x += (gain-this.scatter.x)*(1-Math.exp(-dt*7));
      this.scatter.y = flightMist(p, place.height);
      this.scatter.z = stretch;
      this.scatter.w = p.tones.daylight;
    }
    if (this.scatter.x < .01 || (elapsed === 0 && wall > .18)) return;
    // The shutter follows ground velocity, not wind or a camera orbit.
    // Use the sky pass already in flight. No extra fullscreen pass on phones.
    const exposure = this.scene.aerodtAtmosphere?.values?.travel;
    if (exposure && !this.handheld && !lean && p.look.quality !== 'low' && elapsed > 0) {
      const distance = Math.min(90,airTravel(state,place,null,exposure)) / 85;
      exposure.x *= distance; exposure.y *= distance; exposure.z *= distance;
      // Protect the complete tracked airframe, including its far wingtip.
      exposure.w = Math.max(12,range + (cockpit ? 6 : 14));
    }
    this.count = lean || p.look.quality === 'low' ? 8 : this.handheld ? 16 : MAX_WISPS;
    if (!this.primitive) this.attach();
    this.armed = true;
  }

  attach() {
    let closed = false;
    this.primitive = this.scene.primitives.add({
      update:frame=>this.draw(frame),
      isDestroyed:()=>closed,
      destroy:()=>{
        closed = true;
        this.command?.vertexArray.destroy();
        this.command?.shaderProgram.destroy();
        this.command = this.primitive = null;
      }
    });
  }

  draw(frame) {
    const C = this.C;
    if (!this.armed || !frame.passes.render || frame.mode !== C.SceneMode.SCENE3D) return;
    // A shared cockpit sensor draws the scene a second time without a new
    // flight frame. No decorative streaks in that image or a picking pass.
    this.armed = false;
    const cmd = this.command ??= makeCommand(C, frame.context, this);
    const center = cmd.boundingVolume.center, camera = frame.camera;
    C.Cartesian3.multiplyByScalar(camera.directionWC,4,center);
    C.Cartesian3.add(camera.positionWC,center,center);
    cmd.count = this.count*6;
    frame.commandList.push(cmd);
  }

  destroy() {
    if (this.readMotion) globalThis.document?.removeEventListener('aerodt-motion',this.readMotion);
    if (this.primitive) this.scene.primitives.remove(this.primitive);
    this.reset();
  }
}

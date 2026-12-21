// Orbit geometry of the operating scenario viewer: where each satellite of the formation
// stands at a moment of the pass, and the ring it flies on, in the Earth-fixed frame.
//
// A port of solutions/satellite/mission_simulation/orbit.py with the same constants and formulas:
// circular orbits, two-body motion with the J2 drift of the node, the mean rotation angle of
// the Earth and a spherical Earth. Design level only: it lays a formation out for a drawing,
// it is not an orbit determination tool.
//
// Positions and velocities are plain arrays [x, y, z] in metres and metres a second.
// Nothing is kept between calls and no argument is changed, except the `out` a caller hands
// to earthFixedState so that a frame loop allocates nothing.
export const MU_M3_S2=3.986004418e14,EARTH_RADIUS_M=6378137,J2=1.08262668e-3,EARTH_RATE_RAD_S=7.2921150e-5;

const TWO_PI=2*Math.PI,RAD=Math.PI/180,DEG=180/Math.PI;

// A circular orbit and where on it the satellite is at the epoch. Angles are given in
// degrees and the altitude in kilometres, as the scenario data writes them; `phase_deg` is
// the argument of latitude at the epoch.
export function orbitOf({altitude_km,inclination_deg,raan_deg,phase_deg}){
  const radius_m=EARTH_RADIUS_M+altitude_km*1000,inclination_rad=inclination_deg*RAD,ratio=EARTH_RADIUS_M/radius_m;
  const mean_motion_rad_s=Math.sqrt(MU_M3_S2/radius_m**3);
  return {radius_m,inclination_rad,raan_rad:raan_deg*RAD,phase_rad:phase_deg*RAD,mean_motion_rad_s,period_s:TWO_PI/mean_motion_rad_s,
    // Secular drift of the ascending node from the Earth's oblateness.
    node_rate_rad_s:-1.5*J2*(ratio*ratio)*mean_motion_rad_s*Math.cos(inclination_rad)};
}

// Earth rotation angle (GMST, mean) in radians, from 0 up to a whole turn; visualization grade.
export function greenwichAngle(unix_s){
  const days=unix_s/86400+2440587.5-2451545;
  const turn=(280.46061837+360.98564736629*days)%360;
  // The remainder takes the sign of the dividend here; before the year 2000 it is brought back into the turn.
  return (turn<0?turn+360:turn)*RAD;
}

// The inertial position, and the velocity when asked for, of a point `along` its circle
// (argument of latitude) on the plane whose ascending node lies at `node`.
function fillInertial(orbit,node,along,position,velocity){
  const cn=Math.cos(node),sn=Math.sin(node),cu=Math.cos(along),su=Math.sin(along);
  const ci=Math.cos(orbit.inclination_rad),si=Math.sin(orbit.inclination_rad),a=orbit.radius_m;
  position[0]=a*(cn*cu-sn*su*ci);position[1]=a*(sn*cu+cn*su*ci);position[2]=a*su*si;
  if(!velocity)return;
  const speed=a*orbit.mean_motion_rad_s;
  velocity[0]=speed*(-cn*su-sn*cu*ci);velocity[1]=speed*(-sn*su+cn*cu*ci);velocity[2]=speed*cu*si;
}

// Position (m) and velocity (m/s) in the inertial frame `seconds` after the epoch.
export function inertialState(orbit,seconds){
  const state={position:[0,0,0],velocity:[0,0,0]};
  fillInertial(orbit,orbit.raan_rad+orbit.node_rate_rad_s*seconds,orbit.phase_rad+orbit.mean_motion_rad_s*seconds,state.position,state.velocity);
  return state;
}

// Earth-fixed position and velocity `seconds` after the epoch. Writes into the two arrays
// of `out` and returns `out`; a caller that keeps one `out` a satellite allocates nothing.
export function earthFixedState(orbit,epoch_unix_s,seconds,out={position:[0,0,0],velocity:[0,0,0]}){
  const {position,velocity}=out;
  fillInertial(orbit,orbit.raan_rad+orbit.node_rate_rad_s*seconds,orbit.phase_rad+orbit.mean_motion_rad_s*seconds,position,velocity);
  // An inertial vector seen in the Earth-fixed frame turned by the Greenwich angle.
  const angle=greenwichAngle(epoch_unix_s+seconds),c=Math.cos(angle),s=Math.sin(angle);
  const x=position[0]*c+position[1]*s,y=-position[0]*s+position[1]*c;
  const vx=velocity[0]*c+velocity[1]*s,vy=-velocity[0]*s+velocity[1]*c;
  position[0]=x;position[1]=y;
  // The frame itself turns: subtract omega x r.
  velocity[0]=vx+EARTH_RATE_RAD_S*y;velocity[1]=vy-EARTH_RATE_RAD_S*x;
  return out;
}

// A place on the sphere, or `height_m` over it.
export function surfacePoint(latitude_deg,longitude_deg,height_m=0){
  const latitude=latitude_deg*RAD,longitude=longitude_deg*RAD,radius=EARTH_RADIUS_M+height_m;
  return [radius*Math.cos(latitude)*Math.cos(longitude),radius*Math.cos(latitude)*Math.sin(longitude),radius*Math.sin(latitude)];
}

// Latitude and longitude in degrees and height in metres over a spherical Earth.
export function geodetic(position){
  const radius=Math.sqrt(position[0]*position[0]+position[1]*position[1]+position[2]*position[2]);
  return {latitude_deg:Math.asin(Math.max(-1,Math.min(1,position[2]/radius)))*DEG,
    longitude_deg:Math.atan2(position[1],position[0])*DEG,height_m:radius-EARTH_RADIUS_M};
}

// Straight-line distance between two points, in metres.
export function distance(a,b){
  const x=a[0]-b[0],y=a[1]-b[1],z=a[2]-b[2];
  return Math.sqrt(x*x+y*y+z*z);
}

// Angle of the satellite above the local horizon of a point on the ground, in degrees.
export function elevationDeg(ground,satellite){
  const x=satellite[0]-ground[0],y=satellite[1]-ground[1],z=satellite[2]-ground[2];
  const reach=Math.sqrt(x*x+y*y+z*z),height=Math.sqrt(ground[0]*ground[0]+ground[1]*ground[1]+ground[2]*ground[2]);
  if(reach===0||height===0)return 90;
  return Math.asin(Math.max(-1,Math.min(1,(x*ground[0]+y*ground[1]+z*ground[2])/(reach*height))))*DEG;
}

// A coordinate of a drawn ring, to a tenth of a metre as the Python model gives it. Adding
// zero turns a negative zero into zero, so the closing point reads as the first one.
const tenth=value=>Math.round(value*10)/10+0;

// The whole orbit as it lies at one moment, in the Earth-fixed frame of that moment: the
// ring a drawing shows the satellite on. The last point closes the ring.
export function ringPoints(orbit,epoch_unix_s,seconds,count=181){
  const angle=greenwichAngle(epoch_unix_s+seconds),c=Math.cos(angle),s=Math.sin(angle);
  const node=orbit.raan_rad+orbit.node_rate_rad_s*seconds,points=[];
  for(let index=0;index<count;index++){
    const point=[0,0,0];
    fillInertial(orbit,node,TWO_PI*index/(count-1),point,null);
    const x=point[0]*c+point[1]*s,y=-point[0]*s+point[1]*c;
    point[0]=tenth(x);point[1]=tenth(y);point[2]=tenth(point[2]);
    points.push(point);
  }
  return points;
}

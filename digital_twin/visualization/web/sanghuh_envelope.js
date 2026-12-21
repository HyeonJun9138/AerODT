// V-World roof-edge survey in metres north/east of the Konkuk site origin.
export const sanghuhRoof = {west:[129.03,-523.05], east:[102.67,-459.94], depth:68.95};

// Aim an operator's virtual panorama at the nearest elevation as they move.
// Position and bearing come from the receiver's navigation estimate.
export function libraryPanoramaLook(pose, launch, landmark='library') {
  if (!pose || !Array.isArray(launch) || launch.length!==2 ||
      ![...launch,pose.north_m,pose.east_m,pose.heading_deg,pose.height_m].every(Number.isFinite)) return null;
  const {west,east,depth} = sanghuhRoof;
  const dn = east[0]-west[0], de = east[1]-west[1], width = Math.hypot(dn,de);
  const nx = dn/width, ex = de/width;
  const n = launch[0]+pose.north_m-(west[0]+east[0])/2, e = launch[1]+pose.east_m-(west[1]+east[1])/2;
  const across = n*nx+e*ex, forward = -n*ex+e*nx;
  // Bias the point slightly inwards so that both visible elevations fit at corners.
  const plaza=landmark==='monument';
  const x = plaza?-.10:.72*Math.max(-width/2,Math.min(width/2,across))+.28*(-7);
  const z = plaza?46.63:.82*Math.max(-depth,Math.min(0,forward))-.18*24;
  const north = nx*x-ex*z-n, eastward = ex*x+nx*z-e;
  if (Math.hypot(north,eastward)<1) return null;
  const az = Math.atan2(eastward,north)*180/Math.PI - pose.heading_deg;
  // The facade tour starts on the upper tread. The southern approach starts on
  // the level avenue. The navigation altitude in both archives is launch-relative.
  const launchRadius=Math.hypot(north+pose.north_m,eastward+pose.east_m);
  const height=plaza?(launchRadius<8.28?5.2:7.51):16;
  const el = Math.atan2(height-pose.height_m,Math.hypot(north,eastward))*180/Math.PI;
  return [((az+540)%360)-180,el,plaza?52:61];
}

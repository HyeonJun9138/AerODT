// The two ends of the recognition link (P2D, /communication/drone_perception_link.js) as the reality view has them.
// The aircraft's end: `recognised(rows)` is what is sent of the rows its tracker answers, the road users and fliers.
// What stands still (buildings, trees, lamps, the ground) is not sent: the operator's side has the site already.
// The operator's end: `mapRows(message)` are the rows the map draws, made from a received message alone.
import {trafficClass} from '/visualization/traffic_fusion.js';

// Person, car, bird, bicycle, scooter, van, bus, drone, child.
export const SENT_LABELS=new Set([1,2,3,9,10,11,12,13,15]);

// How far the operator's guess of an object may stand from it before the aircraft sends it again [m]: a share of
// its body, so a 12 m bus may be further off than a walker, and fliers, placed less surely, a metre.
const tolerance=label=>{
  const kind=trafficClass(label);
  return kind?.air?1:Math.max(.4,.065*(kind?.shape.length??0));
};

export function recognised(rows){
  return rows.filter(row=>SENT_LABELS.has(row.label)&&Number.isInteger(row.id)&&row.id>=0&&row.world).map(row=>({
    id:row.id,label:row.label,east_m:row.world[0],up_m:row.world[1],south_m:row.world[2],
    heading_deg:row.headingDeg??null,velocity:row.velocity??[0,0,0],confidence:row.q??1,alpha:row.displayAlpha??1,
    // Unseen is said once it has lasted: a few exposures missed and seen again are not news to the operator.
    sigma_m:row.positionSigma??0,age_s:row.age??0,cameras:row.cameras??[],coasting:Boolean(row.coasting)&&(row.age??0)>.6,
    moving:row.motion==='moving',remembered:Boolean(row.remembered),screened:Boolean(row.occludedByTraffic),
    tolerance_m:tolerance(row.label)}));
}

// A received message (decodeRecognition) as the map's rows. Everything a row says beyond the message's own figures
// follows from them and from its class: its body, its course and speed from its velocity, its place in the
// aircraft's own frame from the pose in the header.
export function mapRows({pose,objects}){
  const yaw=pose.heading_deg*Math.PI/180,c=Math.cos(yaw),s=Math.sin(yaw);
  return objects.map(object=>{
    const kind=trafficClass(object.label),vehicle=kind?.family==='vehicle';
    const world=[object.east_m,object.up_m,object.south_m],[ve,vu,vs]=object.velocity;
    const dx=world[0]-pose.east_m,dz=world[2]+pose.north_m,speed=Math.hypot(ve,vs);
    const facing=object.heading_deg;
    return {
      id:object.id,label:object.label,world,bodyWorld:vehicle?world:null,
      // East, up, south turned into the aircraft's level frame (right, up, back), as the tracker's rows have it.
      p:[c*dx+s*dz,world[1]-pose.height_m,-s*dx+c*dz],
      // The aircraft sends what it has confirmed: a received object counts as seen several times.
      age:object.age_s,seen:pose.time_s-object.age_s,hits:3,q:object.confidence,trackConfidence:object.confidence,cameras:object.cameras,
      instance:true,groundContact:!kind?.air,positionKind:'wide_rgb',imageRegion:null,
      dimensions:kind?.shape??null,shapeKind:vehicle?'vehicle':'wide_rgb',
      headingDeg:facing,viewHeadingDeg:facing,axisDeg:vehicle&&facing!=null?facing%180:null,
      bodyHeadingDeg:vehicle?facing:null,bodySource:vehicle&&facing!=null?(object.moving?'rgb_road_motion':'rgb'):null,
      axisSource:vehicle?'kinematics':null,
      courseDeg:object.moving?((Math.atan2(ve,-vs)*180/Math.PI)%360+360)%360:null,speed:object.moving?speed:0,
      motion:object.moving?'moving':'stationary',velocity:[ve,vu,vs],positionSigma:object.sigma_m,
      kinematic:true,fused:true,received:true,displayAlpha:object.alpha,coasting:object.coasting,remembered:object.remembered,
      occludedByBuilding:false,occludedByTraffic:object.screened,rangeRate:0,
      ...(vehicle?{laneIntent:'unknown',travelDirection:null}:{}),
    };
  });
}

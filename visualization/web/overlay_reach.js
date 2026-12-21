// How far away the map's own marks (names, waypoints, links, corridors) are still worth
// drawing, from how high the camera stands over the ground.
//
// Every mark already has the distance it was designed to be read from: a waypoint name
// 25 km, a link name 18 km, the geometry 260 km. Those were chosen looking down on the
// network. Looking along the ground from a few hundred metres up, everything inside that
// distance stacks up on the horizon in a band a few pixels high, where no name can be
// read and no line followed. So the designed distance is kept as the most a mark is ever
// seen from, and is shortened in proportion as the camera comes down: marks keep their
// order (link names go first, then waypoint names, then the lines) and the network seen
// from above is exactly as it was.
//
// Presentation only: nothing is removed from the network, and a mark that is out of
// reach is still there to be flown to.
const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));

// The reach of a mark designed for `full` metres: `base` at the ground, growing by
// `perMetre` for every metre the camera climbs, never past what it was designed for.
export const NAME_REACH=Object.freeze({full:25000,base:2600,perMetre:7});
export const GEOMETRY_REACH=Object.freeze({full:260000,base:9000,perMetre:18});
// A waypoint's altitude is written under its name from this share of the name's reach.
export const DETAIL_SHARE=.4;
// A mark designed to be seen from further than this is part of the network's shape
// (a line, a waypoint, a corridor); anything nearer is something to read.
export const SHAPE_FROM_METRES=60000;

function share(height,{full,base,perMetre}){
  const h=Number.isFinite(height)?Math.max(0,height):Infinity;
  return clamp((base+perMetre*h)/full,base/full,1);
}
// The share of its designed distance a mark keeps with the camera this high.
export const nameReachShare=height=>share(height,NAME_REACH);
export const geometryReachShare=height=>share(height,GEOMETRY_REACH);
// The same, chosen by what the mark was designed for.
export function reachFor(designed,height){
  if(!Number.isFinite(designed))return designed;
  return designed*(designed>SHAPE_FROM_METRES?geometryReachShare(height):nameReachShare(height));
}
// How strongly something `distance` away is drawn when its reach is `far`: whole until
// the last `band` of the way, then eased out, so nothing is cut off at a line.
export function reachAlpha(distance,far,band=.3){
  if(!Number.isFinite(far))return 1;
  if(!(distance<far))return 0;
  const start=far*(1-clamp(band,.01,1));
  if(distance<=start)return 1;
  const t=(far-distance)/(far-start);
  return t*t*(3-2*t);
}
// The camera's height over the ground, asked once for each place it stands: finding the
// ground under a point walks a terrain tile, and a still camera would ask every frame.
export class GroundHeight {
  constructor(C){this.C=C;this.stamp=null;this.value=Infinity;}
  read(viewer){
    const place=viewer?.camera?.positionCartographic,mode=viewer?.scene?.mode;
    const stamp=`${place?.longitude},${place?.latitude},${place?.height},${mode},${viewer?.scene?.globe?.tilesLoaded}`;
    if(stamp!==this.stamp){this.stamp=stamp;this.value=cameraGroundHeight(this.C,viewer);}
    return this.value;
  }
}
// How high the camera stands over the ground under it. On the flat map there is no
// "along the ground", so there is nothing to shorten: the answer is "high enough".
export function cameraGroundHeight(C,viewer){
  const scene=viewer?.scene,place=viewer?.camera?.positionCartographic;
  if(!place||!Number.isFinite(place.height))return Infinity;
  if(scene?.mode!==undefined&&C?.SceneMode&&scene.mode!==C.SceneMode.SCENE3D)return Infinity;
  let ground=0;
  try{ground=scene?.globe?.getHeight?.(place)??0;}catch{ground=0;}
  return Math.max(0,place.height-(Number.isFinite(ground)?ground:0));
}

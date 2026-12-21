import {sameLensDetection} from './camera_instance_geometry.js';

// Positions are levelled camera coordinates in metres. The fitted envelope encloses
// the visible points. A hidden rear wall or a vehicle nose cannot be recovered from this alone.
export function measureComponent(queue, count, ranges, point, colour) {
  if (count < 5) return null;
  const samples = [], rgb = [[], [], []];
  const stride = Math.max(1, Math.ceil(count / 160));
  for (let i = 0; i < count; i += stride) {
    const px = queue[i], p = point(px, ranges[px]);
    samples.push(p);
    const c = colour(px);
    for (let k = 0; k < 3; k++) rgb[k].push(c[k]);
  }
  const mean = samples.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[2]], [0, 0])
    .map(v => v / samples.length);
  let xx = 0, xz = 0, zz = 0;
  for (const p of samples) {
    const x = p[0] - mean[0], z = p[2] - mean[1];
    xx += x*x; xz += x*z; zz += z*z;
  }
  const yaw = .5 * Math.atan2(2*xz, zz-xx), s = Math.sin(yaw), c = Math.cos(yaw);
  const span = values => {
    values.sort((a,b) => a-b);
    const trim = Math.floor(values.length * .025);
    return [values[trim], values[values.length - 1 - trim]];
  };
  const [l0,l1] = span(samples.map(p => s*p[0] + c*p[2]));
  const [w0,w1] = span(samples.map(p => c*p[0] - s*p[2]));
  const [h0,h1] = span(samples.map(p => p[1]));
  const l = (l0+l1)/2, w = (w0+w1)/2;
  const dimensions = {length:l1-l0, width:w1-w0, height:h1-h0};
  const elongated = Math.hypot(zz-xx,2*xz) > .35*(xx+zz) && dimensions.length > .25;
  return {center:[s*l+c*w,(h0+h1)/2,c*l-s*w], dimensions, yaw, axisKnown:elongated,
    signed:false, kind:'visible', colour:rgb.map(v => v.sort((a,b)=>a-b)[v.length >> 1])};
}

function distance(a,b) { return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]); }

// Upper and lower lenses often contain different strips of the same facade.
// Require shared horizontal coverage and the same wall plane before joining them.
function joinWall(a,b){
  if(!a?.axisKnown||!b?.axisKnown||Math.abs(Math.cos(a.yaw-b.yaw))<.94)return null;
  const s=Math.sin(a.yaw),c=Math.cos(a.yaw),da=a.dimensions,db=b.dimensions;
  const dx=b.center[0]-a.center[0],dz=b.center[2]-a.center[2],dy=b.center[1]-a.center[1];
  const along=s*dx+c*dz,normal=c*dx-s*dz;
  if(Math.abs(normal)>.45+Math.min(.65,(da.width+db.width)/2))return null;
  const l0=Math.min(-da.length/2,along-db.length/2),l1=Math.max(da.length/2,along+db.length/2);
  if(da.length+db.length-(l1-l0)<.25*Math.min(da.length,db.length))return null;
  const y0=Math.min(-da.height/2,dy-db.height/2),y1=Math.max(da.height/2,dy+db.height/2);
  if(y1-y0>da.height+db.height+.5)return null;
  const w0=Math.min(-da.width/2,normal-db.width/2),w1=Math.max(da.width/2,normal+db.width/2);
  const l=(l0+l1)/2,w=(w0+w1)/2;
  return {...a,center:[a.center[0]+s*l+c*w,a.center[1]+(y0+y1)/2,a.center[2]+c*l-s*w],
    dimensions:{length:l1-l0,width:w1-w0,height:y1-y0}};
}

function joinLamp(a,b){
  if(!a||!b||Math.hypot(a.center[0]-b.center[0],a.center[2]-b.center[2])>.38)return null;
  const lo=Math.min(a.center[1]-a.dimensions.height/2,b.center[1]-b.dimensions.height/2);
  const hi=Math.max(a.center[1]+a.dimensions.height/2,b.center[1]+b.dimensions.height/2);
  if(hi-lo>a.dimensions.height+b.dimensions.height+.4)return null;
  const largest=a.dimensions.height>=b.dimensions.height?a:b;
  return {...largest,center:[largest.center[0],(lo+hi)/2,largest.center[2]],dimensions:{...largest.dimensions,height:hi-lo}};
}

function includesVehicleSurface(fit,other){
  if(fit?.kind!=='vehicle'||other?.kind!=='visible')return false;
  const [dx,dy,dz]=other.center.map((v,i)=>v-fit.center[i]),s=Math.sin(fit.yaw),c=Math.cos(fit.yaw),d=fit.dimensions;
  return Math.abs(s*dx+c*dz)<=d.length/2+.22&&Math.abs(c*dx-s*dz)<=d.width/2+.22&&Math.abs(dy)<=d.height/2+.22;
}

// Separate detections in one lens are independent. Fragments may belong to one
// detected outline, or to the same vehicle fitted from its visible roof/body.
export function fuseCameraObjects(objects, project) {
  const merged = [];
  for (const o of objects.sort((a,b) => Number(b.reliable)-Number(a.reliable) || b.q-a.q)) {
    let best, wall, matchedSupplement=false, bestCost = Infinity;
    for (const v of merged) {
      if (v.label !== o.label) continue;
      // These groups have already been compared using finite faces and their
      // image masks. Nearby centres alone cannot connect two separate walls.
      if(o.wallFaces?.length&&v.wallFaces?.length)continue;
      if(o.detectorCrop&&v.detectorCrops.some(crop=>crop.cam===o.cam&&crop!==o.detectorCrop))continue;
      const a = o.measurement?.center ?? o.p, b = v.measurement?.center ?? v.p;
      const gate = Math.min(3, .5+.1*Math.min(v.range,o.range));
      let cost = distance(a,b);
      const sharedWall=o.label===5?joinWall(v.measurement,o.measurement):
        o.label===8?joinLamp(v.measurement,o.measurement):null;
      const incoming=o.detectorCrop;
      const matchedCrops=incoming?v.detectorCrops.filter(crop=>sameLensDetection(crop,incoming,
        Math.max(.6,(v.range+o.range)/2),project)):[];
      const sameInstance=matchedCrops.length>0;
      if(incoming&&!sameInstance&&v.detectorCrops.some(c=>c.cam!==incoming.cam&&
        (c.physicalCam??c.cam)===(incoming.physicalCam??incoming.cam)))continue;
      if(o.label===1&&incoming&&v.detectorCrops.length&&!sameInstance)continue;
      // A wheel contact and a visible-surface centre describe different points.
      // Compare like centres in metres, for the exact lenses whose outlines match.
      let rangeGate=sameInstance?Math.max(gate,1.0+.21*o.range):gate;
      const supplement=o.label===1&&incoming&&matchedCrops.some(c=>(c.physicalCam??c.cam)!==(incoming.physicalCam??incoming.cam)&&
        (c.detector==='person_proposal')!==(incoming.detector==='person_proposal'));
      const rangeConflict=supplement&&cost>rangeGate;
      if(rangeConflict){
        // The lower lens can see the same body sideways. Its supplementary
        // crop can have a biased monocular range even when both outlines agree.
        rangeGate=Math.max(rangeGate,Math.min(5,.60*Math.min(o.range,v.range)+1));
      }
      if([2,11,12].includes(o.label)&&incoming?.optical?.calibrated&&incoming.opticalCenter){
        for(const crop of matchedCrops){
          if(crop.cam===incoming.cam||!crop.optical?.calibrated||!crop.opticalCenter)continue;
          if(distance(a,incoming.opticalCenter)>incoming.optical.error||distance(b,crop.opticalCenter)>crop.optical.error)continue;
          const separation=distance(incoming.opticalCenter,crop.opticalCenter);
          const uncertainty=Math.min(4.5,incoming.optical.error+crop.optical.error);
          if(separation<=uncertainty){
            cost=Math.min(cost,separation);
            rangeGate=Math.max(rangeGate,uncertainty);
          }
        }
      }
      const sameFit=o.vehicleGroup&&o.vehicleGroup===v.vehicleGroup;
      const sameVehicle=sameFit||
        includesVehicleSurface(v.measurement,o.measurement)||includesVehicleSurface(o.measurement,v.measurement);
      if(v.cameras.has(o.cam)&&!sameFit&&!sameInstance){
        const fragment=o.measurement?.kind==='visible'?o.measurement:v.measurement;
        if(!sameVehicle||fragment?.kind!=='visible'||fragment.dimensions.width>.45||fragment.dimensions.height>.40)continue;
      }
      if ((!sharedWall&&!sameVehicle&&cost>rangeGate)||cost>=bestCost) continue;
      // A centre can fall outside an occluded crescent. Accept it when its
      // projection in either source lands inside the other observed silhouette.
      if (!sharedWall&&!sameVehicle&&!sameInstance&&project && o.box && v.box) {
        const inside = (uv,box) => uv && uv[0]>=box[0]-2 && uv[0]<=box[2]+2 &&
          uv[1]>=box[1]-2 && uv[1]<=box[3]+2;
        if (!inside(project(o.cam,b),o.box) && !inside(project(v.cam,a),v.box)) continue;
      }
      best=v; wall=sharedWall; matchedSupplement=rangeConflict; bestCost=cost;
    }
    if (!best) {
      merged.push({...o, cameras:new Set(o.cameras??[o.cam]), detectorCrops:o.detectorCrop?[o.detectorCrop]:[],surfaceIds:[...(o.surfaceIds??[])]});
      continue;
    }
    for(const cam of o.cameras??[o.cam])best.cameras.add(cam);
    if(o.wallFaces)best.wallFaces=[...(best.wallFaces??[]),...o.wallFaces];
    if(o.detectorCrop&&!best.detectorCrops.includes(o.detectorCrop))best.detectorCrops.push(o.detectorCrop);
    best.vehicleGroup??=o.vehicleGroup;
    best.surfaceIds.push(...(o.surfaceIds??[]));
    best.instance=Boolean(best.instance||o.instance);
    const primaryPerson=matchedSupplement&&o.detectorCrop.detector!=='person_proposal'&&
      best.detectorCrop?.detector==='person_proposal';
    if(primaryPerson&&o.reliable&&o.measurement){
      for(const field of ['cam','p','box','q','range','interval_m','area','measurement','groundContact','positionKind','detectorCrop'])
        best[field]=o[field];
    }else if(wall)best.measurement=wall;
    else if (!matchedSupplement && o.reliable && o.measurement && (!best.measurement || o.measurement.kind==='vehicle' ||
        (best.measurement.kind==='visible' && o.area>best.area))) {
      best.measurement=o.measurement;
    }
  }
  return merged;
}

// Current-exposure geometry for people, road vehicles and birds. UVs refer to
// the original four RGB images. These surfaces do not enter the static map.
import {fitCameraVehicle,sameVehicleSurface} from './camera_vehicle_fit.js';
const trafficLabels = new Set([1, 2, 3, 9, 11, 12]);
export const isTrafficLabel = label => trafficLabels.has(label);
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

// Contiguous semantic pixels can identify a photographic crop even when the
// camera cannot determine a useful metric interval. Keep these per lens.
export function cameraObjectCrops(labels,side,cam,step,size){
  const queue=new Int32Array(labels.length),objects=[];
  for(let i=0;i<labels.length;i++){
    const label=labels[i];if(!label)continue;
    let read=0,count=1,left=side,right=0,top=side,bottom=0,sx=0,sy=0;
    queue[0]=i;labels[i]=0;
    while(read<count){
      const at=queue[read++],x=at%side,y=Math.floor(at/side);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      sx+=x;sy+=y;
      for(const j of [x?at-1:-1,x+1<side?at+1:-1,at-side,at+side]){
        if(j<0||j>=labels.length||labels[j]!==label)continue;
        labels[j]=0;queue[count++]=j;
      }
    }
    if(count<(label===3?2:4))continue;
    const cx=sx/count,cy=sy/count;
    let best=Infinity,pixel=i;
    for(let j=0;j<count;j++){
      const at=queue[j],cost=(at%side-cx)**2+(Math.floor(at/side)-cy)**2;
      if(cost<best){pixel=at;best=cost;}
    }
    objects.push({cam,label,area:count,u:(pixel%side*step+.5)/size,v:(Math.floor(pixel/side)*step+.5)/size,
      width:(right-left+1)*step/size,height:(bottom-top+1)*step/size});
  }
  return objects;
}

function addLens(mount, frame, component, size, step) {
  const {ranges, conf, widths, rays} = frame;
  const side = Math.ceil(size / step);
  const tags = new Uint16Array(side * side), cells = new Uint8Array(tags.length);
  const offsets = [[0,side,side+1], [0,side+1,1], [0,side,1], [1,side,side+1]];
  let left = side, right = -1, top = side, bottom = -1;
  for (let id = 0; id < component.length; id++) {
    for (const pixel of component[id].pixels) {
      const d = ranges[pixel];
      if (frame.contact ? conf[pixel]<.60 : conf[pixel]<.65||widths[pixel]>Math.max(1.5,.34*d)) continue;
      tags[pixel] = id + 1;
      const x = pixel % side, y = Math.floor(pixel / side);
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
  }
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const i = y*side+x;
    let valid = 0;
    for (let face = 0; face < 4; face++) {
      const [a,b,c] = offsets[face], tag = tags[i+a];
      if (!tag || tags[i+b] !== tag || tags[i+c] !== tag) continue;
      const lo = Math.min(ranges[i+a],ranges[i+b],ranges[i+c]);
      const hi = Math.max(ranges[i+a],ranges[i+b],ranges[i+c]);
      if (hi-lo <= Math.max(.16,.065*lo)) valid |= 1 << face;
    }
    // Use both triangles on the best-supported diagonal, including a three-corner silhouette.
    const ad = (valid & 1) + ((valid >> 1) & 1);
    const bc = ((valid >> 2) & 1) + ((valid >> 3) & 1);
    const cutAD = Math.abs(ranges[i]-ranges[i+side+1]), cutBC = Math.abs(ranges[i+1]-ranges[i+side]);
    cells[i] = ad > bc || (ad === bc && cutAD <= cutBC) ? valid & 3 : valid & 12;
  }
  const axis = mount.direction_frd, up = mount.image_up_frd;
  const horizontal = [axis[1]*up[2]-axis[2]*up[1],axis[2]*up[0]-axis[0]*up[2],axis[0]*up[1]-axis[1]*up[0]];
  return {mount, frame, component, tags, cells, side, offsets, rays, ranges, left, right, top, bottom, horizontal};
}

function coveredInLens(lens, ray, distance, cosine, label, size, step, halfAngle) {
  const x = dot(lens.horizontal,ray), y = dot(lens.mount.image_up_frd,ray);
  const scale = Math.acos(Math.min(1,cosine)) / (halfAngle*Math.max(.00001,Math.hypot(x,y)));
  const u = (.5*size*(1+x*scale)-.5)/step, v = (.5*size*(1-y*scale)-.5)/step;
  const col = Math.floor(u), row = Math.floor(v);
  if (col < lens.left || col >= lens.right || row < lens.top || row >= lens.bottom) return false;
  const cell = row*lens.side+col, mask = lens.cells[cell];
  const face = mask & 3 ? (u-col <= v-row ? 0 : 1) : (u-col+v-row <= 1 ? 2 : 3);
  if (!(mask & (1<<face))) return false;
  const [a,b,c] = lens.offsets[face];
  if (lens.component[lens.tags[cell+a]-1].label !== label) return false;
  const depth = (lens.ranges[cell+a]+lens.ranges[cell+b]+lens.ranges[cell+c])/3;
  return Math.abs(distance-depth) <= Math.max(.18,.06*distance);
}

// Prefer the more central lens only when it independently reconstructs the
// same class and surface there. An occlusion in that lens leaves the first view intact.
function hasBetterView(lenses, cam, centre, label, size, step, halfAngle) {
  const own = lenses[cam].mount;
  const ray = centre.map((v,k) => v-own.offset_frd_m[k]);
  const score = dot(ray,own.direction_frd)/Math.hypot(...ray);
  return lenses.some((lens,i) => {
    if (!lens || i===cam) return false;
    const offset = centre.map((v,k) => v-lens.mount.offset_frd_m[k]);
    const distance = Math.hypot(...offset);
    if (distance < .1) return false;
    const cosine = dot(offset,lens.mount.direction_frd)/distance;
    if (cosine < score-1e-7 || (Math.abs(cosine-score)<=1e-7 && i>cam)) return false;
    return coveredInLens(lens,offset,distance,cosine,label,size,step,halfAngle);
  });
}

export function cameraObjectSurface(rig, frames, size, step, height) {
  const positions = [], uv = [], indices = [], faceIds=[],regions = [], byLabel = Array(13).fill(0);
  const lenses = frames.map((frame, i) => frame?.components.length ?
    addLens(rig.mounts[i],frame,frame.components,size,step) : null);
  const halfAngle = rig.hfov_deg*Math.PI/360;
  lenses.forEach((lens,cam) => {
    if (!lens) return;
    const {side,offsets,rays,ranges} = lens;
    const vertices = new Int32Array(ranges.length).fill(-1);
    const patches = lens.component.map(({label,id},i) => ({cam,label,id,tag:i+1,triangles:0,center:[0,0,0],radius:0}));
    const overlap = new Set(lenses.flatMap((other,i) => other && i!==cam ? other.component.map(c=>c.label) : []));
    const bounds = patches.map(() => [[Infinity,Infinity,Infinity],[-Infinity,-Infinity,-Infinity]]);
    const index = pixel => {
      if (vertices[pixel]>=0) return vertices[pixel];
      const at = positions.length/3;
      positions.push(...lens.frame.point(pixel,ranges[pixel]));
      uv.push(((cam%2)+(pixel%side*step+.5)/size)*.5,
        (Math.floor(cam/2)+(Math.floor(pixel/side)*step+.5)/size)*.5);
      vertices[pixel]=at; return at;
    };
    for (let y=lens.top; y<lens.bottom; y++) for (let x=lens.left; x<lens.right; x++) {
      const cell=y*side+x, mask=lens.cells[cell];
      if (!mask) continue;
      for (let face=0; face<4; face++) {
        if (!(mask & (1<<face))) continue;
        const ids=offsets[face].map(v=>cell+v), region=lens.tags[ids[0]]-1, patch=patches[region];
        if (overlap.has(patch.label)) {
          const centre=lens.mount.offset_frd_m.map((v,k)=>v+ids.reduce((s,i)=>s+ranges[i]*rays[3*i+k],0)/3);
          if (hasBetterView(lenses,cam,centre,patch.label,size,step,halfAngle)) continue;
        }
        for (const i of ids) {
          const at=index(i); indices.push(at);
          for (let k=0; k<3; k++) {
            const value=positions[3*at+k];
            bounds[region][0][k]=Math.min(bounds[region][0][k],value);
            bounds[region][1][k]=Math.max(bounds[region][1][k],value);
          }
        }
        faceIds.push(patch.id);patch.triangles++; byLabel[patch.label]++;
      }
    }
    patches.forEach((patch,i)=>{
      if (!patch.triangles) return;
      const [lo,hi]=bounds[i];
      patch.center=lo.map((v,k)=>(v+hi[k])/2);
      patch.dimensions={length:Math.max(hi[0]-lo[0],hi[2]-lo[2]),width:Math.min(hi[0]-lo[0],hi[2]-lo[2]),height:hi[1]-lo[1]};
      patch.radius=Math.hypot(...hi.map((v,k)=>(v-lo[k])/2));
      patch.fit=fitCameraVehicle(lens.frame,lens.component[i],side,height);
      regions.push(patch);
    });
  });
  let mask=null;
  const groups=[];
  for(const patch of regions.filter(r=>r.fit).sort((a,b)=>b.fit.iou-a.fit.iou)){
    if(patch.group)continue;
    const group=groups.length+1;patch.group=group;
    for(const other of regions){
      if(other.group||other.label!==patch.label)continue;
      const lens=lenses[other.cam];
      if(sameVehicleSurface(lens.frame,lens.component[other.tag-1],patch.fit))other.group=group;
    }
    groups.push({id:group,label:patch.label,region:patch.id,fit:patch.fit});
  }
  if(groups.length){
    mask=new Uint8Array(16*size*size);
    for(const {group,cam,tag} of regions){
      if(!group)continue;
      const lens=lenses[cam], ox=cam%2*size,oy=Math.floor(cam/2)*size;
      for(const pixel of lens.component[tag-1].pixels){
        const at=4*((oy+Math.floor(pixel/lens.side))*2*size+ox+pixel%lens.side);
        mask[at]=group&255;mask[at+1]=group>>8;
        mask[at+2]=Math.round(Math.log1p(lens.ranges[pixel])/Math.log(129)*255);
      }
    }
  }
  return {positions:new Float32Array(positions),uv:new Float32Array(uv),indices:new Uint32Array(indices),
    faceIds:new Uint32Array(faceIds),byLabel,regions,groups,mask,maskWidth:2*size};
}

import {levelPoint} from './fisheye_spatial.js';

// Sparse projective TSDF in metres. Zero crossings require observations from distinct camera positions.
const voxel=.4, band=2*voxel, tileSize=16, rad=Math.PI/180;
const key=(x,y,z)=>x+','+y+','+z;
export function frameAt(pose){
  const c=Math.cos(pose.heading_deg*rad),s=Math.sin(pose.heading_deg*rad);
  return {c,s,e:pose.east_m,h:pose.height_m,n:pose.north_m};
}
export const toWorld=([x,y,z],f)=>[f.e+f.c*x-f.s*z,f.h+y,-f.n+f.s*x+f.c*z];
export const toLocal=([x,y,z],f)=>[f.c*(x-f.e)+f.s*(z+f.n),y-f.h,-f.s*(x-f.e)+f.c*(z+f.n)];

export class DroneObservedMap {
  constructor(){this.tiles=new Map();this.time=-1;this.frames=0;this.full=false;this.cells=0;}

  cell(x,y,z,create){
    const tx=Math.floor(x/tileSize),ty=Math.floor(y/tileSize),tz=Math.floor(z/tileSize);
    const id=key(tx,ty,tz);
    let tile=this.tiles.get(id);
    if(!tile){
      if(!create)return;
      if(this.cells>=900000){this.full=true;return;}
      tile=new Map();this.tiles.set(id,tile);
    }
    const idx=(x-tx*tileSize)+tileSize*((y-ty*tileSize)+tileSize*(z-tz*tileSize));
    let cell=tile.get(idx);
    if(!cell&&create){
      if(this.cells>=900000){this.full=true;return;}
      cell={x,y,z,tsdf:1,weight:0,time:-1,origin:null,confirmed:false,mask:0,r:0,g:0,b:0};
      tile.set(idx,cell);this.cells++;
    }
    return cell;
  }

  integrate(rays,pose,rig){
    if(pose.navigation_source!=='gnss_imu_compass'||pose.time_s<=this.time)return;
    this.time=pose.time_s;this.frames++;
    const frame=frameAt(pose), centers=rig.mounts.map(m=>toWorld(levelPoint(m.offset_frd_m,pose),frame));
    for(const {cam,point,rgb} of rays){
      const o=centers[cam],p=toWorld(point,frame);
      const dx=p[0]-o[0],dy=p[1]-o[1],dz=p[2]-o[2],depth=Math.hypot(dx,dy,dz);
      if(depth<.5||depth>32||p[1]<-.6)continue;
      const ux=dx/depth,uy=dy/depth,uz=dz/depth;
      // Free-space samples update only existing voxels. Unobserved volumes stay unallocated.
      for(let t=.25;t<=depth+band;t+=voxel*.82){
        const x=Math.floor((o[0]+ux*t)/voxel),y=Math.floor((o[1]+uy*t)/voxel),z=Math.floor((o[2]+uz*t)/voxel);
        const measured=depth-(((x+.5)*voxel-o[0])*ux+((y+.5)*voxel-o[1])*uy+((z+.5)*voxel-o[2])*uz);
        if(measured < -band)continue;
        const cell=this.cell(x,y,z,Math.abs(measured)<=band);
        if(!cell)continue;
        if(cell.time===this.frames){
          if(Math.abs(measured)<=band)cell.mask|=1<<cam;
          continue;
        }
        cell.time=this.frames;
        const distance=Math.min(1,measured/band), weight=Math.min(cell.weight,10);
        cell.tsdf=(weight*cell.tsdf+distance)/(weight+1);cell.weight=weight+1;
        if(Math.abs(measured)<=band){
          cell.mask|=1<<cam;
          if(!cell.origin)cell.origin=o;
          else if(Math.hypot(o[0]-cell.origin[0],o[1]-cell.origin[1],o[2]-cell.origin[2])>=.5)cell.confirmed=true;
          cell.r+=(rgb[0]-cell.r)/(weight+1);cell.g+=(rgb[1]-cell.g)/(weight+1);cell.b+=(rgb[2]-cell.b)/(weight+1);
        }
      }
    }
  }

  *surfaces(frame=null,range=Infinity){
    for(const [tileId,tile] of this.tiles){
      if(frame){
        const [tx,,tz]=tileId.split(',').map(Number);
        if(Math.abs((tx+.5)*tileSize*voxel-frame.e)>range+tileSize*voxel/2||
           Math.abs((tz+.5)*tileSize*voxel+frame.n)>range+tileSize*voxel/2)continue;
      }
      for(const c of tile.values()){
        if(!c.confirmed||c.tsdf<0||c.tsdf>.86||c.weight<2)continue;
        for(let axis=0;axis<3;axis++){
          for(const sign of [-1,1]){
            const coord=[c.x,c.y,c.z];coord[axis]+=sign;
            const neighbor=this.cell(...coord,false);
            if(!neighbor?.confirmed||neighbor.weight<2||neighbor.tsdf>=0)continue;
            const p=[(c.x+.5)*voxel,(c.y+.5)*voxel,(c.z+.5)*voxel];
            p[axis]+=sign*voxel*c.tsdf/(c.tsdf-neighbor.tsdf);
            yield {p,rgb:[c.r,c.g,c.b],mask:c.mask|neighbor.mask};
          }
        }
      }
    }
  }

  localSurface(pose,range=45){
    const f=frameAt(pose),positions=[],colors=[];
    for(const {p,rgb} of this.surfaces(f,range)){
      positions.push(...toLocal(p,f));colors.push(...rgb.map(v=>v/255));
    }
    return {positions:new Float32Array(positions),colors:new Float32Array(colors)};
  }

  ply(){
    const lines=[];
    for(const {p,rgb,mask} of this.surfaces()){
      lines.push([...p.map(v=>v.toFixed(3)),...rgb.map(Math.round),mask].join(' '));
    }
    return ['ply','format ascii 1.0','comment metres x east, y up, z negative north',
      'comment source observed RGB and estimated optical range; pose GNSS, gyro, acceleration and magnetic field',
      'element vertex '+lines.length,'property float x','property float y','property float z',
      'property uchar red','property uchar green','property uchar blue','property uchar camera_mask','end_header',...lines,''].join('\n');
  }
}

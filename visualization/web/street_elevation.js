import * as T from 'three';

const median=values=>values.sort((a,b)=>a-b)[values.length>>1];
const limit=(v,m)=>Math.max(-m,Math.min(m,v));

// One metre cells store heights above launch, in the same east/up/south frame as wall observations.
export class StreetElevation {
  constructor(layer){
    this.cells=new Map();this.candidates=new Map();this.recentWalls=[];this.measuredWalls=[];this.time=-Infinity;this.area=0;
    this.material=new T.MeshStandardMaterial({vertexColors:true,roughness:1,side:T.DoubleSide});
    this.mesh=new T.Mesh(new T.BufferGeometry(),this.material);
    this.mesh.frustumCulled=false;layer.add(this.mesh);
    this.marker=new T.Mesh(new T.RingGeometry(.19,.31,24).rotateX(-Math.PI/2),
      new T.MeshBasicMaterial({color:0x04594f,side:T.DoubleSide}));
    this.marker.visible=false;this.mesh.add(this.marker);
    this.low=new T.Color(0xb1c9c0);this.high=new T.Color(0x478981);
  }
  align(result){
    // Constrain the navigation prior by the normals of overlapping measured faces.
    // A single wall supplies no translation along its length. The IMU keeps the attitude.
    let xx=.45,xz=0,zz=.45,bx=0,bz=0;
    this.recentWalls=this.recentWalls.filter(f=>result.time-f.t<6);
    for(const [x,h,z,endX,endZ,height] of result.walls){
      const length=Math.hypot(endX-x,endZ-z);
      if(length<2.5)continue;
      const ux=(endX-x)/length,uz=(endZ-z)/length,nx=-uz,nz=ux;
      let best=null;
      for(const f of this.recentWalls){
        if(Math.abs(ux*f.ux+uz*f.uz)<.995||Math.min(h+height,f.h+f.height)-Math.max(h,f.h)<1)continue;
        const p=(f.x-x)*ux+(f.z-z)*uz,q=(f.endX-x)*ux+(f.endZ-z)*uz;
        if(Math.min(length,Math.max(p,q))-Math.max(0,Math.min(p,q))<1.5)continue;
        const residual=((f.x+f.endX-x-endX)*nx+(f.z+f.endZ-z-endZ)*nz)/2;
        if(Math.abs(residual)<.55&&(best===null||Math.abs(residual)<Math.abs(best)))best=residual;
      }
      if(best===null)continue;
      xx+=nx*nx;xz+=nx*nz;zz+=nz*nz;bx+=nx*best;bz+=nz*best;
    }
    const det=xx*zz-xz*xz,dx=limit((zz*bx-xz*bz)/det,.3),dz=limit((xx*bz-xz*bx)/det,.3);
    const deltas=[];
    for(const [i,j,h,sigma] of result.cells){
      const old=this.cells.get(i+','+j);
      if(old&&sigma<.32&&result.time-old.time<4){
        const d=old.h-h;
        if(Math.abs(d)<.48)deltas.push(d);
      }
    }
    let dy=0;
    if(deltas.length>=10){
      const bias=median(deltas);
      if(median(deltas.map(d=>Math.abs(d-bias)))<.2)dy=limit(.65*bias,.24);
    }
    return [dx,dy,dz];
  }
  add(result){
    if(result.time<=this.time)return false;
    const [dx,dy,dz]=this.align(result);
    this.time=result.time;
    this.accepted=0;
    const [e,z]=result.position;
    this.measuredWalls=result.walls.map(([x,b,y,ex,ey,height])=>[x+dx,b+dy,y+dz,ex+dx,ey+dz,height]);
    for(const [x,h,z,endX,endZ,height] of this.measuredWalls){
      const l=Math.hypot(endX-x,endZ-z);if(l<2.5)continue;
      this.recentWalls.push({x,h,z,endX,endZ,height,ux:(endX-x)/l,uz:(endZ-z)/l,t:result.time});
    }
    for(const [i,j,measured,uncertainty] of result.cells){
      const old=this.cells.get(i+','+j);
      const sx=old?limit((this.cells.get((i+1)+','+j)?.h??old.h)-old.h,.85):0;
      const sz=old?limit((this.cells.get(i+','+(j+1))?.h??old.h)-old.h,.85):0;
      const h=measured+dy-sx*dx-sz*dz;
      if(![i,j,h,uncertainty].every(Number.isFinite)||uncertainty<=0)continue;
      const key=i+','+j,weight=1/Math.max(.012,uncertainty**2);
      if(old){
        const difference=Math.abs(old.h-h);
        if(difference>Math.max(.55,2.6*Math.hypot(uncertainty,1/Math.sqrt(old.weight)))){
          // A conflicting return needs independent confirmation before replacing the local surface.
          if(!old.alternative||Math.abs(old.alternative.h-h)>.32){
            old.alternative={h,time:result.time,e,z};continue;
          }
          if(Math.hypot(e-old.alternative.e,z-old.alternative.z)<.65)continue;
          old.h=(old.alternative.h+h)/2;old.weight=weight;
        }else{
          const w=Math.min(old.weight,180);old.h=(w*old.h+weight*h)/(w+weight);old.weight=Math.min(220,w+weight);
        }
        old.time=result.time;old.alternative=null;
      }else{
        const direct=result.witnessed||(result.mode==='rig'&&uncertainty<.16);
        if(!direct){
          const other=this.candidates.get(key);
          if(!other||Math.abs(h-other.h)>Math.max(.35,1.8*uncertainty)){
            this.candidates.set(key,{h,e,z,time:result.time});continue;
          }
          if(Math.hypot(e-other.e,z-other.z)<.6)continue;
        }
        this.candidates.delete(key);this.cells.set(key,{i,j,h,weight,time:result.time});
      }
      this.accepted++;
    }
    for(const [key,c] of this.candidates)if(result.time-c.time>5)this.candidates.delete(key);
    for(const [key,c] of this.cells){
      if(Math.hypot(c.i+.5-e,c.j+.5-z)>62||result.time-c.time>75)this.cells.delete(key);
    }
    this.rebuild();
    return true;
  }
  nearby(e,z,radius=28){
    if(!this.cells.size)return null;
    const west=Math.floor(e)-radius,north=Math.floor(z)-radius,width=2*radius+1;
    const heights=new Float32Array(width*width).fill(NaN);
    for(const {i,j,h} of this.cells.values()){
      const x=i-west,y=j-north;
      if(x>=0&&y>=0&&x<width&&y<width)heights[y*width+x]=h;
    }
    return {time:this.time,west,north,width,heights};
  }
  inspect(e,z){
    const i=Math.floor(e),j=Math.floor(z),cell=this.cells.get(i+','+j);
    if(!cell)return null;
    const gradient=(a,b)=>a&&b?(a.h-b.h)/2:a?a.h-cell.h:b?cell.h-b.h:null;
    const x=gradient(this.cells.get((i+1)+','+j),this.cells.get((i-1)+','+j));
    const y=gradient(this.cells.get(i+','+(j+1)),this.cells.get(i+','+(j-1)));
    return {height:cell.h,slope:x===null||y===null?null:Math.atan(Math.hypot(x,y))*180/Math.PI};
  }
  select(e,z){
    this.selection=Number.isFinite(e)&&Number.isFinite(z)?[e,z]:null;
    const reading=this.selection&&this.inspect(e,z);
    this.marker.visible=Boolean(reading);
    if(reading)this.marker.position.set(e,reading.height+.13,z);
    return reading;
  }
  rebuild(){
    const vertices=[],colors=[],indices=[],ids=new Map(),get=(i,j)=>this.cells.get(i+','+j);
    const color=new T.Color();
    const triangle=(a,b,c)=>{
      if(!a||!b||!c||Math.max(a.h,b.h,c.h)-Math.min(a.h,b.h,c.h)>1.32)return;
      for(const p of [a,b,c]){
        let id=ids.get(p);
        if(id===undefined){
          id=vertices.length/3;ids.set(p,id);vertices.push(p.i+.5,p.h+.055,p.j+.5);
          const near=get(p.i+1,p.j)??get(p.i-1,p.j),across=get(p.i,p.j+1)??get(p.i,p.j-1);
          const rise=Math.hypot((near?.h??p.h)-p.h,(across?.h??p.h)-p.h);
          color.copy(this.low).lerp(this.high,Math.min(1,1.7*rise+.11*Math.max(0,p.h)));
          colors.push(color.r,color.g,color.b);
        }
        indices.push(id);
      }
    };
    for(const p of this.cells.values()){
      const r=get(p.i+1,p.j),d=get(p.i,p.j+1),diag=get(p.i+1,p.j+1);
      if(r&&d){triangle(p,d,r);triangle(r,d,diag);}
      else if(diag){triangle(p,d,diag);triangle(p,diag,r);}
      // The fourth corner alone can be missing in either diagonal orientation.
      if(!get(p.i-1,p.j-1))triangle(p,get(p.i,p.j-1),get(p.i-1,p.j));
    }
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
    g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    g.setIndex(indices);g.computeVertexNormals();
    this.mesh.geometry.dispose();this.mesh.geometry=g;
    this.area=indices.length/6;
    if(this.selection)this.select(...this.selection);
  }
  clear(){
    this.time=-Infinity;this.cells.clear();this.candidates.clear();this.recentWalls=[];this.measuredWalls=[];this.area=0;
    this.select();
    this.mesh.geometry.dispose();this.mesh.geometry=new T.BufferGeometry();
  }
  dispose(){this.clear();this.marker.geometry.dispose();this.marker.material.dispose();this.mesh.geometry.dispose();this.material.dispose();this.mesh.removeFromParent();}
}

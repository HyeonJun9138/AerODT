// Intersections with the actual, unrefined GLB triangles, including shells
// with open seams. No vertex normals or watertight solid assumption needed.
// Downstream body axes match the panel solver (-glTF X, +Y, +Z).
const {min,max,abs,hypot}=Math;

export function buildSkinBarrier(meshes){
  const size=meshes.reduce((n,m)=>n+Math.floor((m.idx?.length??m.pos.length/3)/3),0);
  const vertices=new Float64Array(size*9);
  const bounds=new Float32Array(size*6),order=new Uint32Array(size);
  let n=0;
  for(const {pos:p,idx} of meshes){
    const end=idx?.length??p.length/3;
    for(let k=0;k+2<end;k+=3){
      const i=idx?3*idx[k]:k*3,j=idx?3*idx[k+1]:i+3,l=idx?3*idx[k+2]:i+6;
      for(let axis=0;axis<3;axis++){
        const s=axis===0?-1:1,x=s*p[i+axis],y=s*p[j+axis],z=s*p[l+axis];
        const t=9*n+axis,o=6*n+axis;
        vertices[t]=x;vertices[t+3]=y-x;vertices[t+6]=z-x;
        bounds[o]=min(x,y,z);bounds[o+3]=max(x,y,z);
      }
      order[n]=n;n++;
    }
  }

  function build(start,end){
    let x=Infinity,y=x,z=x,X=-x,Y=X,Z=X;
    for(let j=start;j<end;j++){
      const h=6*order[j];
      x=min(x,bounds[h]);y=min(y,bounds[h+1]);z=min(z,bounds[h+2]);
      X=max(X,bounds[h+3]);Y=max(Y,bounds[h+4]);Z=max(Z,bounds[h+5]);
    }
    const node={x:x-1e-7,y:y-1e-7,z:z-1e-7,X:X+1e-7,Y:Y+1e-7,Z:Z+1e-7,start,end,left:null,right:null};
    if(end-start<=10)return node;
    const a=X-x,b=Y-y,c=Z-z,axis=a>=b&&a>=c?0:b>=c?1:2;
    const split=axis===0?x+X:axis===1?y+Y:z+Z;
    let i=start,j=end;
    while(i<j){
      const h=6*order[i]+axis;
      if(bounds[h]+bounds[h+3]<split)i++;
      else {const t=order[--j];order[j]=order[i];order[i]=t;}
    }
    if(min(i-start,end-i)<.04*(end-start))i=(start+end)>>1;
    node.left=build(start,i);node.right=build(i,end);
    return node;
  }

  const root=build(0,n);
  let x,y,z,u,v,w,ix,iy,iz,closest,index;
  function visit(box){
    const ax=(box.x-x)*ix,bx=(box.X-x)*ix;
    const ay=(box.y-y)*iy,by=(box.Y-y)*iy;
    let low=max(0,min(ax,bx),min(ay,by)),high=min(closest,max(ax,bx),max(ay,by));
    if(high<low)return;
    const az=(box.z-z)*iz,bz=(box.Z-z)*iz;
    if(max(low,min(az,bz))>min(high,max(az,bz)))return;
    if(box.left){visit(box.left);visit(box.right);return;}
    for(let i=box.start;i<box.end;i++){
      const j=order[i]*9;
      const a=vertices[j+3],b=vertices[j+4],c=vertices[j+5];
      const d=vertices[j+6],e=vertices[j+7],f=vertices[j+8];
      const px=v*f-w*e,py=w*d-u*f,pz=u*e-v*d;
      const det=a*px+b*py+c*pz;
      if(abs(det)<1e-17)continue;
      const rx=x-vertices[j],ry=y-vertices[j+1],rz=z-vertices[j+2];
      const p=(rx*px+ry*py+rz*pz)/det;
      if(p< -1e-8||p>1.00000001)continue;
      const qx=ry*c-rz*b,qy=rz*a-rx*c,qz=rx*b-ry*a;
      const q=(u*qx+v*qy+w*qz)/det;
      if(q< -1e-8||p+q>1.00000001)continue;
      const t=(d*qx+e*qy+f*qz)/det;
      if(t>=-1e-8&&t<closest){closest=t;index=j;}
    }
  }

  function hit(a,b){
    x=a[0];y=a[1];z=a[2];u=b[0]-x;v=b[1]-y;w=b[2]-z;
    ix=u?1/u:1e28;iy=v?1/v:1e28;iz=w?1/w:1e28;
    index=-1;closest=1.00000001;
    visit(root);
    if(index<0)return null;
    const j=index;
    const nx=vertices[j+4]*vertices[j+8]-vertices[j+5]*vertices[j+7];
    const ny=vertices[j+5]*vertices[j+6]-vertices[j+3]*vertices[j+8];
    const nz=vertices[j+3]*vertices[j+7]-vertices[j+4]*vertices[j+6];
    const sign=(nx*u+ny*v+nz*w>0?-1:1)/hypot(nx,ny,nz);
    return {t:max(0,closest),nx:nx*sign,ny:ny*sign,nz:nz*sign};
  }
  // Conservative nearest triangle-box separation for smoke width. A
  // finite-width ribbon should narrow before touching a solid, even when
  // its centreline already satisfies no-penetration.
  let width;
  function approach(box){
    if(max(box.x-x,x-box.X,box.y-y,y-box.Y,box.z-z,z-box.Z)>=width)return;
    if(box.left){approach(box.left);if(width>0)approach(box.right);return;}
    for(let k=box.start;k<box.end&&width>0;k++){
      const o=order[k]*6;
      width=min(width,max(0,bounds[o]-x,x-bounds[o+3],bounds[o+1]-y,y-bounds[o+4],bounds[o+2]-z,z-bounds[o+5]));
    }
  }
  function clearance(p,cap){
    x=p[0];y=p[1];z=p[2];width=cap;
    approach(root);
    return width;
  }
  return {hit,clearance};
}

// Slide along the contacted face and test the corrected chord again.
// At a seam several adjacent faces can constrain one RK step. If all
// attempts fail, end the streak on the incoming side of the solid.
export function clearStep(guard,from,to,direction=1,axis=null){
  if(!guard)return true;
  let contact=guard.hit(from,to);
  if(!contact)return true;
  const length=hypot(to[0]-from[0],to[1]-from[1],to[2]-from[2]);
  const gap=min(.0025,length*.65);
  for(let i=0;i<7;i++){
    const {nx,ny,nz,t}=contact;
    const u=to[0]-from[0],v=to[1]-from[1],w=to[2]-from[2];
    const dot=nx*u+ny*v+nz*w;
    const slip=min(length,.015)*(.16+.10*i)*(1-t)*direction;
    const du=axis?.u??1,dv=axis?.v??0,dw=axis?.w??0;
    const lift=gap*(1+.25*i)-(1-t)*dot-slip*(nx*du+ny*dv+nz*dw);
    to[0]+=lift*nx+slip*du;to[1]+=lift*ny+slip*dv;to[2]+=lift*nz+slip*dw;
    contact=guard.hit(from,to);
    if(!contact)return true;
  }
  return false;
}

// Section rakes have already passed their own 2-D no-penetration test.
// Check the complete 3-D polyline after thinning. Other parts, such as a
// boom or the upright wing return, need not exist on that same slice.
export function guideRake(guard,points,alpha,floor=-Infinity){
  const c=Math.cos(alpha),s=Math.sin(alpha);
  let from=[0,0,0],to=[0,0,0],i=0;
  for(const p of points){
    if(p[1]<floor+.04)p[1]=floor+.04*Math.exp((p[1]-floor-.04)/.04);
    const x=-c*p[0]-s*p[1],y=-s*p[0]+c*p[1];
    to[0]=x;to[1]=y;to[2]=p[2];
    if(i&&!clearStep(guard,from,to))return false;
    if(to[0]!==x||to[1]!==y||to[2]!==p[2]){
      // Repeated sliding can leave the entire settling run stuck on the
      // nose of a small airframe. Resolve that rake from a new source.
      if(hypot(to[0]-x,to[1]-y,to[2]-p[2])>.032)return false;
      p[0]=-c*to[0]-s*to[1];p[1]=c*to[1]-s*to[0];p[2]=to[2];
    }
    if(p[1]<floor)return false;
    if(guard?.clearance){
      p[5]=0;
      p[6]=min(guard.clearance(to,.016),p[1]-floor);
    }
    const swap=from;from=to;to=swap;i++;
  }
  return true;
}

// Non-lifting details are solids too. Keep moving nacelles in hinge-local
// coordinates, so a tilt sweep rotates short ray segments, never the BVH.
// Rotor blades represent a permeable actuator disk and are not a wall.
export function airframeBarrier(meshes,solids=[]){
  const fixed=buildSkinBarrier(meshes.concat(solids.filter(m=>!m.hinge)));
  const mounts=new Map();
  for(const mesh of solids){
    if(!mesh.hinge)continue;
    const {id}=mesh.hinge;
    if(!mounts.has(id))mounts.set(id,[]);
    mounts.get(id).push(mesh);
  }
  const moving=[];
  for(const parts of mounts.values()){
    const {x,y,z,id}=parts[0].hinge;
    let radius=0,span=0;
    for(const {pos} of parts)for(let i=0;i<pos.length;i+=3){
      radius=max(radius,pos[i]**2+pos[i+1]**2);
      span=max(span,abs(pos[i+2]));
    }
    moving.push({x,y,z,id,r:Math.sqrt(radius)+1e-6,w:span+1e-6,shape:buildSkinBarrier(parts)});
  }
  return state=>{
    if(!moving.length)return fixed;
    const from=[0,0,0],to=[0,0,0];
    function hit(p,q){
      let first=fixed.hit(p,q);
      for(const {x,y,z,id,r,w,shape} of moving){
        if(z+w<min(p[2],q[2])||z-w>max(p[2],q[2])||
           x+r<min(p[0],q[0])||x-r>max(p[0],q[0])||
           y+r<min(p[1],q[1])||y-r>max(p[1],q[1]))continue;
        const {cos:c,sin:s}=state.rotors[id];
        from[0]=c*(p[0]-x)+s*(p[1]-y);
        from[1]=c*(p[1]-y)-s*(p[0]-x);from[2]=p[2]-z;
        to[0]=c*(q[0]-x)+s*(q[1]-y);
        to[1]=c*(q[1]-y)-s*(q[0]-x);to[2]=q[2]-z;
        const face=shape.hit(from,to);
        if(!face||first&&face.t>=first.t)continue;
        first={t:face.t,nx:c*face.nx-s*face.ny,ny:s*face.nx+c*face.ny,nz:face.nz};
      }
      return first;
    }
    function clearance(p,cap){
      let width=fixed.clearance(p,cap);
      for(const {x,y,z,id,r,w,shape} of moving){
        if(abs(p[2]-z)>w+width||abs(p[0]-x)>r+width||abs(p[1]-y)>r+width)continue;
        const {cos:c,sin:s}=state.rotors[id];
        from[0]=c*(p[0]-x)+s*(p[1]-y);
        from[1]=c*(p[1]-y)-s*(p[0]-x);from[2]=p[2]-z;
        width=shape.clearance(from,width);
      }
      return width;
    }
    return {hit,clearance};
  };
}


const tileSize = 256;

// Clip the actual bevel and vertical wall as well as the top. Each verified
// photograph then owns only the part of the stone which falls on that tile.
function clipFace(face, axis, boundary, sign) {
  if (!face.length) return face;
  const clipped = [];
  let a = face[face.length-1];
  for (const b of face) {
    const da = (a[axis]-boundary)*sign, db = (b[axis]-boundary)*sign;
    if ((da >= 0) !== (db >= 0)) {
      const t = da/(da-db);
      clipped.push(a.map((value, i) => value+(b[i]-value)*t));
    }
    if (db >= 0) clipped.push(b);
    a = b;
  }
  return clipped;
}

function addCurb(positions, uv, line, width, height, bounds, base) {
  const bevel = Math.min(.022, width/8, height/4);
  const profile = [[-width/2,0],[-width/2,height-bevel],[-width/2+bevel,height],
    [width/2-bevel,height],[width/2,height-bevel],[width/2,0]];
  const across = [0];
  for (let i=1; i<profile.length; i++) {
    across.push(across[i-1]+Math.hypot(profile[i][0]-profile[i-1][0],profile[i][1]-profile[i-1][1]));
  }
  const lengths = [], normals = line.map(([x,z], i) => {
    const [nx,nz] = line[(i+1)%line.length], length = Math.hypot(nx-x,nz-z);
    lengths.push(length);
    return [-(nz-z)/length,(nx-x)/length];
  });
  const sections = line.map(([x,z], i) => {
    const a=normals[(i+line.length-1)%line.length], b=normals[i];
    const scale=1/Math.max(.4,1+a[0]*b[0]+a[1]*b[1]);
    return profile.map(([offset,h])=>[x+(a[0]+b[0])*scale*offset,z+(a[1]+b[1])*scale*offset,base+h]);
  });
  let along = 0;
  for (let i=0; i<line.length; i++) {
    const next=along+lengths[i], a=sections[i], b=sections[(i+1)%line.length];
    for (let j=0; j+1<profile.length; j++) {
      let face=[[...a[j],along,across[j]],[...a[j+1],along,across[j+1]],
        [...b[j+1],next,across[j+1]],[...b[j],next,across[j]]];
      for (const [axis,bound,sign] of bounds) face=clipFace(face,axis,bound,sign);
      for (let k=1; k+1<face.length; k++) {
        for (const [x,z,y,u,v] of [face[0],face[k],face[k+1]]) {
          positions.push(x,y,z);
          uv.push(u,v);
        }
      }
    }
    along=next;
  }
}

export class CampusForecourtStone {
  constructor(definition, origin) {
    const point=([x,y])=>[origin[0]+x,origin[1]+y];
    this.anchor=point(definition.anchor_px);
    this.axis=definition.axis_east_south;
    this.pixelsPerMetre=definition.sample_pixels_per_m;
    this.loops=definition.paving_loops_px.map(loop=>loop.map(point));
    this.curbs=definition.curbs.map(c=>({line:c.loop_px.map(point),width:c.width_m,height:c.height_m}));
    const points=this.loops.flat().concat(this.curbs.flatMap(c=>c.line));
    const extent=[0,1].map(i=>{
      const samples=points.map(p=>p[i]);
      return [Math.floor((Math.min(...samples)-2)/tileSize),Math.floor((Math.max(...samples)+2)/tileSize)];
    });
    this.tiles=new Set();
    for (let x=extent[0][0]; x<=extent[0][1]; x++) {
      for (let y=extent[1][0]; y<=extent[1][1]; y++) this.tiles.add(x+'/'+y);
    }
  }

  mask(row) {
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=tileSize*2;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='black';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='white';
    ctx.beginPath();
    for (const ring of this.loops) {
      ring.forEach(([x,y], i)=>{
        const px=(x-row.x*tileSize)*2, py=(y-row.y*tileSize)*2;
        if (i===0) ctx.moveTo(px,py);
        else ctx.lineTo(px,py);
      });
      ctx.closePath();
    }
    ctx.fill('evenodd');
    return canvas;
  }

  world(row, [x,y]) {
    const {w,e,n,s}=row.b;
    return [w+(x/tileSize-row.x)*(e-w),-n+(y/tileSize-row.y)*(n-s)];
  }

  curbGeometry(row, base) {
    const positions=[], uv=[], {w,e,n,s}=row.b;
    const bounds=[[0,w,1],[0,e,-1],[1,-n,1],[1,-s,-1]];
    for (const {line,width,height} of this.curbs) {
      addCurb(positions,uv,line.map(p=>this.world(row,p)),width,height,bounds,base);
    }
    return {positions,uv};
  }
}

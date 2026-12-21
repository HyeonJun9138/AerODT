// Compact silhouettes for known tall buildings outside the street-level tiles.
// All dimensions are metres. This model is visual only and has no pick IDs,
// obstacle authority or effect on routes. The source coordinates are OSM.
const RAD=Math.PI/180;
export const STYLES={home:1,office:2,gold:3,ifc:4,parc1:5,parc2:5,trade:6,palace:7,namsan:8,lotte:9};
// Register the far shape against the two perpendicular profiles of the
// textured buildings in the local VWorld display. These are display offsets
// in metres, independent of the DEM cache, never applied to map positions.
export const LANDMARKS={
  namsan:{lon:126.988222,lat:37.551198,base:258.7,east:4.35,north:-.2},
  lotte:{lon:127.102679,lat:37.512554,base:44.3,east:-2.9,north:-.45},
};
// CPU constants resolve to fixed local offsets at shader build time so
// the original photo walls can use the same palette as the far silhouettes.
// Kept in sync with the offline catalogue by city_skyline.test.mjs.
export const DISTRICT_LANDMARKS={
  parc1:{lon:126.927237,lat:37.526665,height:322,width:58.2,depth:50.7,yaw:-51.5,base:36},
  parc2:{lon:126.927866,lat:37.527054,height:256,width:58.2,depth:50.7,yaw:-51.5,base:36},
  ifc:{lon:126.925849,lat:37.525037,height:284,width:64.4,depth:38,yaw:37.7,base:37},
  gold:{lon:126.940250,lat:37.519848,height:252,width:64.5,depth:43.5,yaw:38.3,base:35},
  trade:{lon:127.061021,lat:37.510327,height:228,width:61.5,depth:42.1,yaw:22.9,base:42},
};
export function siteFrame(lon,lat,base=0){
  const a=lon*RAD,b=lat*RAD,x=Math.cos(a),y=Math.sin(a),c=Math.cos(b),s=Math.sin(b);
  const n=6378137/Math.sqrt(1-.0066943799901413165*s*s);
  return {point:[(n+base)*c*x,(n+base)*c*y,(n*.9933056200098587+base)*s],
    east:[-y,x,0],north:[-s*x,-s*y,c],up:[c*x,c*y,s]};
}
export function towerFrame(key){
  const a=LANDMARKS[key],frame=siteFrame(a.lon,a.lat,a.base);
  for(let i=0;i<3;i++)frame.point[i]+=a.east*frame.east[i]+a.north*frame.north[i];
  return frame;
}
export function validCatalog(data,region){
  const sites=data?.sites;
  if(data?.schema!==1||region!==data.region||!Array.isArray(sites)||sites.length<1||sites.length>1800)return false;
  const bounds=region==='capital'?[126.7,37.38,127.23,37.7]:region==='ulsan'?[129.1,35.4,129.49,35.72]:null;
  if(!bounds)return false;
  const special=new Set();
  for(const row of sites){
    if(!Array.isArray(row)||row.length!==9)return false;
    const [id,x,y,h,w,d,yaw,type,estimated]=row;
    if(!Number.isSafeInteger(id)||!Object.hasOwn(STYLES,type)||![x,y,h,w,d,yaw].every(Number.isFinite)||
      x<bounds[0]||x>bounds[2]||y<bounds[1]||y>bounds[3]||h<96||h>590||w<4||d<4||w>135||d>135||
      Math.abs(yaw)>90||(estimated!==0&&estimated!==1))return false;
    if(STYLES[type]>2){
      if(special.has(type))return false;
      special.add(type);
      const anchor=LANDMARKS[type];
      if(anchor&&(Math.abs(anchor.lon-x)>.00002||Math.abs(anchor.lat-y)>.00002))return false;
    }
  }
  return region!=='capital'||(special.has('namsan')&&special.has('lotte'));
}

function box(a,b){return [[-a,-b],[a,-b],[a,b],[-a,b]];}
function oval(r,n=20,power=1){
  const axis=f=>Math.sign(f)*Math.pow(Math.abs(f),power)*r;
  return Array.from({length:n},(_,i)=>[axis(Math.cos(2*Math.PI*i/n)),axis(Math.sin(2*Math.PI*i/n))]);
}
// The observation galleries wrap around a tapered shaft, with a smaller
// gallery above and a stepped mast. The red tip is part of the mast.
function seoulTower(band,cover,height){
  const rings=[[-8,6],[45,4.9],[120,4.2],[123,4.2],[124,12.1],[135.8,12.1],
    [136.3,10.6],[145.8,10.6],[146.1,4.1],[150,4.1],[150.4,7.8],[151,5.4],
    [154.8,5.4],[155,3.35],[181,3.35],[181.6,1.62],[200,1.62],[201,.91],[219,.91],[height,.51]];
  let previous;
  for(const [z,r] of rings){
    const ring=oval(r,24);
    if(previous)band(previous.ring,ring,previous.z,z);
    previous={ring,z};
  }
  cover(previous.ring,height);
}
// Soft square plan tapering to two curved blades. The roof notch is open
// geometry, so the atmosphere and the skyline remain visible through it.
function riverTower(band,cover,height){
  const rings=[[-26,44],[60,43],[196,39],[315,34.7],[400,30],[472,24.5],[495,22.5]];
  let previous;
  for(const [z,r]of rings){
    const ring=oval(r,24,.67+z*.00034);
    if(previous)band(previous.ring,ring,previous.z,z);
    previous={ring,z};
  }
  cover(previous.ring,495);
  for(const side of [1,-1]){
    let lower;
    for(const [z,r,gap]of [[495,22.5,.02],[520,20,1.95],[544,17,4.8],[height,15.9,6.7]]){
      const arc=[];
      for(let i=0;i<=12;i++){
        const a=i*Math.PI/12;
        arc.push([side*r*Math.cos(a),side*(gap+(r-gap)*Math.sin(a))]);
      }
      // Leave a narrow central spine, then separate the two spires.
      arc.push([-side*.33*r,side*gap],[side*.33*r,side*gap]);
      if(lower)band(lower.ring,arc,lower.z,z);
      lower={ring:arc,z};
    }
    cover(lower.ring,height);
  }
}

export function skylineMesh(data,heightAt=()=>undefined){
  const max=data.sites.length*20+4800;
  const positions=new Float64Array(max*3),details=new Float32Array(max*4),face=new Float32Array(max*2);
  const indices=new Uint16Array(max*2);
  let v=0,ix=0;
  for(const [id,lon,lat,h,w,d,yaw,style] of data.sites){
    const reference=data.region==='ulsan'?34:43;
    const sampled=LANDMARKS[style]?undefined:heightAt(lon,lat);
    const base=Number.isFinite(sampled)&&Math.abs(sampled-reference)<85?sampled:reference;
    const {point,east,north,up}=LANDMARKS[style]?towerFrame(style):siteFrame(lon,lat,base);
    const c=Math.cos(yaw*RAD),s=Math.sin(yaw*RAD),kind=STYLES[style];
    const seed=((Math.imul(id,19349663)>>>0)%32768)/32768;
    function vertex(p,z,u,f,top){
      const x=p[0]*c-p[1]*s,y=p[0]*s+p[1]*c;
      for(let j=0;j<3;j++)positions[v*3+j]=point[j]+x*east[j]+y*north[j]+z*up[j];
      details[4*v]=u;details[4*v+1]=z;details[4*v+2]=kind+seed*.875;details[4*v+3]=h;
      face[2*v]=f;face[2*v+1]=top;
      v++;
    }
    function triangle(a,b,c){indices[ix++]=a;indices[ix++]=b;indices[ix++]=c;}
    function band(lower,upper,z1,z2){
      let distance=0;
      for(let i=0;i<lower.length;i++){
        const j=(i+1)%lower.length,start=v;
        const len=Math.hypot(lower[j][0]-lower[i][0],lower[j][1]-lower[i][1]);
        vertex(lower[i],z1,distance,0,0);
        vertex(lower[j],z1,distance+len,1,0);
        vertex(upper[j],z2,distance+len,1,0);
        vertex(upper[i],z2,distance,0,0);
        triangle(start,start+1,start+2);triangle(start,start+2,start+3);
        distance+=len;
      }
    }
    function cover(ring,z){
      const start=v;
      for(const p of ring)vertex(p,z,0,.5,1);
      for(let i=1;i<ring.length-1;i++)triangle(start,start+i,start+i+1);
    }
    if(style==='namsan')seoulTower(band,cover,h);
    else if(style==='lotte')riverTower(band,cover,h);
    else{
      const outer=box(w/2,d/2);
      if(style==='gold'||style==='ifc'||style==='trade'){
        const taper=style==='gold'?.67:style==='trade'?.70:.88;
        const middle=style==='ifc'?.72:style==='trade'?.40:.35;
        const neck=box(w*.5*taper,d*.47);
        band(outer,outer,-50,h*middle);band(outer,neck,h*middle,h);cover(neck,h);
      }else{
        band(outer,outer,-50,h);cover(outer,h);
      }
    }
  }
  if(v>max||ix>indices.length||v>65535)throw new RangeError('skyline geometry budget');
  return {count:data.sites.length,positions:positions.subarray(0,3*v),details:details.subarray(0,4*v),
    face:face.subarray(0,2*v),indices:indices.subarray(0,ix)};
}

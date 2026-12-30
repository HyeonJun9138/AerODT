// The buildings of one cell of about a square kilometre, from the outlines, heights and floors of the national building
// register to walls and roofs the shader can paint (block_faces_shader.js). For quarters the provider has no photo city
// of: most of Ulsan, and wherever else the map shows roofs only as a picture on the ground.
//
// Pure functions: the same outlines on the same ground always give the same quarter. Presentation only, the
// conflict checks have their own buildings.
import {FACE,FACE_SPAN_M,chance,kindOf} from './far_block_faces.js';
import {photoTone} from './photo_tone.js';

export const VERTEX_BYTES=20,STEP_M=.02;
// How tall a building must be to be among the first so many triangles: a cell far away draws only those.
export const TALLS=[60,40,30,22,16,12,9,7,5.5,4,1.4,0];
// What stands on a roof counts as this tall: it is there for the houses round the camera and gone at half a kilometre.
const PART_M=1;
// Below the lowest corner of the ground, so that no light shows under a wall on a slope.
const FOOT_M=1.6,PITCH={tiled:.44,metal:.13};
const RAD=Math.PI/180;

export function metresAt(latitude){
  const s=Math.sin(latitude*RAD),f=1-6.69437999014e-3*s*s;
  return {east:6378137/Math.sqrt(f)*Math.cos(latitude*RAD)*RAD,north:6378137*(1-6.69437999014e-3)/f**1.5*RAD};
}

// An outline without its closing point, without points that say nothing, running anticlockwise.
export function tidyRing(points,tolerance=.35){
  let ring=points.filter((p,i)=>{const q=points[(i+1)%points.length];return Math.hypot(p[0]-q[0],p[1]-q[1])>.25;});
  while(ring.length>3){
    let worst=tolerance,at=-1;
    for(let i=0;i<ring.length;i++){
      const a=ring[(i+ring.length-1)%ring.length],b=ring[i],c=ring[(i+1)%ring.length];
      const length=Math.hypot(c[0]-a[0],c[1]-a[1])||1,off=Math.abs((c[0]-a[0])*(b[1]-a[1])-(c[1]-a[1])*(b[0]-a[0]))/length;
      if(off<worst){worst=off;at=i;}
    }
    if(at<0)break;
    ring.splice(at,1);
  }
  if(ring.length<3)return null;
  return areaOf(ring)<0?ring.reverse():ring;
}
export function areaOf(ring){
  let sum=0;
  for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];sum+=a[0]*b[1]-b[0]*a[1];}
  return sum/2;
}
export function inside([x,y],ring){
  let odd=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const [a,b]=ring[i],[c,d]=ring[j];
    if(b>y!==d>y&&x<(c-a)*(y-b)/(d-b)+a)odd=!odd;
  }
  return odd;
}
const crosses=(a,b,c,d)=>{
  const side=(p,q,r)=>Math.sign((q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]));
  return side(a,b,c)!==side(a,b,d)&&side(c,d,a)!==side(c,d,b);
};
export function ringsMeet(a,b){
  if(inside(a[0],b)||inside(b[0],a))return true;
  for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++)
    if(crosses(a[i],a[(i+1)%a.length],b[j],b[(j+1)%b.length]))return true;
  return false;
}
// Triangles of a simple ring, by cutting off ears.
export function earsOf(ring){
  const left=ring.map((_,i)=>i),out=[];
  const turn=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  let guard=left.length*left.length;
  while(left.length>3&&guard-->0){
    let cut=false;
    for(let i=0;i<left.length;i++){
      const p=left[(i+left.length-1)%left.length],q=left[i],r=left[(i+1)%left.length],a=ring[p],b=ring[q],c=ring[r];
      if(turn(a,b,c)<=1e-9)continue;
      if(left.some(k=>k!==p&&k!==q&&k!==r&&turn(a,b,ring[k])>=0&&turn(b,c,ring[k])>=0&&turn(c,a,ring[k])>=0))continue;
      out.push(p,q,r);left.splice(i,1);cut=true;break;
    }
    if(!cut)break;
  }
  if(left.length===3)out.push(...left);
  return out;
}

// The rectangle round a ring, along its longest side.
function frameOf(ring){
  let long=0,ax=1,ay=0;
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length],l=Math.hypot(b[0]-a[0],b[1]-a[1]);
    if(l>long){long=l;ax=(b[0]-a[0])/l;ay=(b[1]-a[1])/l;}
  }
  const span=()=>{
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
    for(const [e,n] of ring){const x=e*ax+n*ay,y=n*ax-e*ay;x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
    return [x0,x1,y0,y1];
  };
  let [x0,x1,y0,y1]=span();
  if(y1-y0>x1-x0){[ax,ay]=[-ay,ax];[x0,x1,y0,y1]=span();}
  const cx=(x0+x1)/2,cy=(y0+y1)/2;
  return {ax,ay,cx,cy,length:x1-x0,depth:y1-y0,at:(x,y)=>[(cx+x)*ax-(cy+y)*ay,(cx+x)*ay+(cy+y)*ax]};
}

// Paint as the mean of a wall with its windows, linear. In about the shares low Korean quarters have them: red and brown
// brick, white and ivory plaster, grey stone, beige. Halls: pale panels, some blue. Towers: white and ivory.
const BRICKS=[[.225,.122,.080],[.200,.112,.072],[.250,.148,.092],[.160,.096,.068],[.262,.178,.108]];
const PALES=[[.50,.49,.445],[.45,.415,.335],[.31,.31,.30],[.38,.325,.235],[.44,.44,.42],[.235,.232,.222],[.53,.52,.485],[.35,.295,.235],[.29,.285,.25],[.40,.375,.32],
  [.335,.355,.335],[.43,.385,.335]];
const PANELS=[[.52,.525,.53],[.47,.45,.40],[.39,.40,.41],[.21,.29,.40],[.43,.44,.435],[.56,.56,.55]];
const HOMES=[[.55,.54,.49],[.53,.50,.42],[.50,.50,.475],[.48,.44,.36],[.57,.57,.54]];
const GLASSES=[[.085,.125,.150],[.110,.140,.148],[.065,.092,.118],[.125,.138,.136]];
const pickOf=(list,r)=>list[Math.min(list.length-1,Math.floor(r*list.length))];
const FLATS=r=>r<.44?[.105,.225,.140]:r<.80?[.255,.260,.260]:r<.92?[.40,.39,.37]:[.20,.115,.080];
const SHEETS=r=>r<.24?[.135,.215,.310]:r<.36?[.075,.150,.260]:r<.68?[.36,.365,.36]:r<.80?[.150,.225,.165]:r<.90?[.255,.150,.090]:[.22,.225,.225];
const TILES=r=>r<.40?[.085,.088,.095]:r<.64?[.30,.115,.055]:r<.82?[.060,.125,.260]:r<.92?[.075,.165,.105]:[.19,.105,.075];

// The roof as the photograph has it: the middle value of the pixels inside the outline, out from under the veil. A tall
// building leans away from its outline in the picture, so only low ones are read.
function photographed(ring,frame,photo,lonLat,vivid){
  const reds=[],greens=[],blues=[],one=[0,0,0];
  for(let j=-2;j<=2;j++)for(let i=-3;i<=3;i++){
    const p=frame.at(i/3*.36*frame.length,j/2*.34*frame.depth);
    if(!inside(p,ring)||!photo(...lonLat(p),one))continue;
    reds.push(one[0]);greens.push(one[1]);blues.push(one[2]);
  }
  if(reds.length<6)return null;
  const middle=list=>list.sort((a,b)=>a-b)[list.length>>1]/255,c=photoTone([middle(reds),middle(greens),middle(blues)]);
  const grey=(c[0]+c[1]+c[2])/3;
  return c.map(v=>Math.min(.54,Math.max(.035,Math.max(0,grey+(v-grey)*vivid)**2.2)));
}

class Mesh{
  constructor(){this.size=0;this.vertices=new ArrayBuffer(1<<18);this.view=new DataView(this.vertices);this.indices=[];}
  vertex(e,n,z,x,y,w,h,paint,code,tall,seeds){
    if((this.size+1)*VERTEX_BYTES>this.vertices.byteLength){
      const wider=new ArrayBuffer(this.vertices.byteLength*2);
      new Uint8Array(wider).set(new Uint8Array(this.vertices));this.vertices=wider;this.view=new DataView(wider);
    }
    const at=this.size*VERTEX_BYTES,v=this.view,short=m=>Math.max(-32767,Math.min(32767,Math.round(m/STEP_M)));
    const part=m=>Math.max(0,Math.min(65535,Math.round(m/FACE_SPAN_M*65535)));
    v.setInt16(at,short(e),true);v.setInt16(at+2,short(n),true);v.setInt16(at+4,short(z),true);v.setInt16(at+6,Math.min(32767,Math.round(tall*10)),true);
    v.setUint16(at+8,part(x),true);v.setUint16(at+10,part(y),true);
    v.setUint16(at+12,Math.min(4095,Math.round(w*10))<<4|seeds[0],true);v.setUint16(at+14,Math.min(4095,Math.round(h*10))<<4|seeds[1],true);
    for(let k=0;k<3;k++)v.setUint8(at+16+k,Math.max(0,Math.min(255,Math.round(paint[k]*255))));
    v.setUint8(at+19,code<<4|seeds[2]);
    return this.size++;
  }
}

// From when on a building is a tower, and how many low ones within 90 m either way make a quarter.
const TOWER_M=24,QUARTER=26;
// The register forgets slowly: where a quarter of small houses gave way to an estate it has the towers and, among them, the
// houses that stood there. So a small house with towers all round it is taken for gone.
export function amidTowers([x,y],towers){
  const round=[];
  for(const [e,n] of towers){const dx=e-x,dy=n-y;if(dx*dx+dy*dy<160*160)round.push(Math.atan2(dy,dx));}
  if(round.length<5)return false;
  round.sort((a,b)=>a-b);
  return round.every((a,i)=>(i?a-round[i-1]:a+2*Math.PI-round.at(-1))<1.1*Math.PI);
}
// Here and there the register has a decimal point in the wrong place: a block of nine floors, 248 m high. Where it knows
// the floors, or how little ground a building has, no more is believed than such a building can be.
export function plausibleHeight(height,floors,area){
  // Once both points are lost: 337 floors and 1,112 m, for a house of three.
  if(floors>90){height/=100;floors/=100;}
  const most=floors>0?floors*5.5+14+(area>1500?25:0):10+8*Math.sqrt(area);
  // A lift shaft or a mast has the entry of the house beside it, and its height: no house is that slender.
  const slender=area<120?5.2*Math.sqrt(area):Infinity;
  return Math.min(slender,height<=most?height:floors>0?3+3.2*floors:most);
}

// Outlines OpenStreetMap has of flats, tall and large buildings, for one cell of a hundredth of a degree (the file
// tools/visual_assets/build_city_outlines.py writes): corners in degrees, storeys (0: not known), what they are for.
export const OUTLINES_MAGIC=0x434f4c31;
const USES=[null,'homes','hall'];
export function outlinesOf(buffer,column,row){
  const view=new DataView(buffer),out=[];
  if(buffer.byteLength<8||view.getUint32(0,true)!==OUTLINES_MAGIC)return out;
  for(let k=0,cells=view.getUint32(4,true);k<cells;k++){
    const at=8+12*k;
    if(view.getUint16(at,true)!==column||view.getUint16(at+2,true)!==row)continue;
    let p=view.getUint32(at+4,true);
    for(let n=view.getUint16(at+8,true);n>0;n--){
      const corners=view.getUint8(p),floors=view.getUint8(p+1),use=USES[view.getUint8(p+2)]??null,outer=[];
      p+=4;
      for(let i=0;i<corners;i++,p+=4)outer.push([(column+view.getInt16(p,true)/16384)/100,(row+view.getInt16(p+2,true)/16384)/100]);
      out.push({rings:[{outer}],height_m:floors*2.95+(floors>8?2:0),floors,name:null,use});
    }
    break;
  }
  return out;
}
// The register and those outlines together, none twice. What the register knows with its height stands as it does. An
// estate built since it was written has no entry, or that of the shed or the yard before it: then the outline stands,
// and what it stands on goes, unless that is a broad deck beneath several of them.
export function joinOutlines(buildings,outlines){
  if(!outlines.length)return buildings;
  const flat=(rings,k)=>rings.map(([lon,lat])=>[lon*k,lat*110950]),old=[],out=[];
  const measure=(building,k)=>{
    const ring=flat((building.rings?.[0]?.outer??[]),k);
    if(ring.length>3&&Math.hypot(ring[0][0]-ring.at(-1)[0],ring[0][1]-ring.at(-1)[1])<.05)ring.pop();
    if(ring.length<3)return null;
    let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
    for(const [x,y] of ring){x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);}
    return {building,ring,area:Math.abs(areaOf(ring)),middle:[(x0+x1)/2,(y0+y1)/2],x0,x1,y0,y1};
  };
  const k=111320*Math.cos(outlines[0].rings[0].outer[0][1]*RAD),gone=new Set();
  for(const building of buildings){const one=measure(building,k);if(one)old.push(one);}
  for(const outline of outlines){
    const o=measure(outline,k);
    if(!o)continue;
    const under=old.filter(b=>b.x0<o.x1&&b.x1>o.x0&&b.y0<o.y1&&b.y1>o.y0&&ringsMeet(b.ring,o.ring));
    const same=under.filter(b=>inside(b.middle,o.ring)||b.area<2.6*o.area&&inside(o.middle,b.ring));
    const tall=Math.max(0,...same.map(b=>b.building.height_m??0));
    // The register has it. Of what it says of a height only a single storey under something tall is not believed.
    if(same.length&&!(outline.floors>=4&&outline.height_m>2.2*tall))continue;
    if(!same.length&&under.some(b=>(b.building.height_m??0)>=.5*outline.height_m&&b.area<4*o.area))continue;
    for(const b of same)gone.add(b.building);
    out.push(outline);
  }
  return [...buildings.filter(b=>!gone.has(b)),...out];
}

// No building: a plot somebody drew by hand (four corners far from square, five hectares, half of it in the river), and a
// station that is known by name only and lies under the road.
export function isBuilding(ring,area,{floors=0,name=''}={}){
  if(!(floors>0)&&/역(?![가-힣])/.test(name??''))return false;
  return area<6000||ring.length>5||ring.every((p,i)=>{
    const a=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length],ux=a[0]-p[0],uy=a[1]-p[1],vx=b[0]-p[0],vy=b[1]-p[1];
    return Math.abs(ux*vx+uy*vy)<.36*Math.hypot(ux,uy)*Math.hypot(vx,vy);
  });
}
// `holes` tells which of the hundred squares of a cell that is mostly taken by the photo city it leaves open (coverOf): a low
// house is raised only there, for beside a tile it may be one the tile shows, or one long gone. A tower is raised anyway.
export function cellMesh(buildings,{bounds,heights,side,cleared=[],covered=[],photo=null,ground0=0,holes=null,bare=[]}){
  const [west,south,east,north]=bounds,lon0=(west+east)/2,lat0=(south+north)/2,metres=metresAt(lat0);
  const local=([lon,lat])=>[(lon-lon0)*metres.east,(lat-lat0)*metres.north];
  const lonLat=([e,n])=>[lon0+e/metres.east,lat0+n/metres.north];
  const wide=(east-west)*metres.east,high=(north-south)*metres.north;
  const ground=([e,n])=>{
    const x=Math.max(0,Math.min(side-1.001,(e/wide+.5)*(side-1))),y=Math.max(0,Math.min(side-1.001,(n/high+.5)*(side-1)));
    const i=Math.floor(x),j=Math.floor(y),u=x-i,v=y-j,h=(a,b)=>heights[b*side+a];
    return (h(i,j)*(1-u)+h(i+1,j)*u)*(1-v)+(h(i,j+1)*(1-u)+h(i+1,j+1)*u)*v-ground0;
  };
  const decks=cleared.map(ring=>ring.map(p=>local([p.longitude??p[0],p.latitude??p[1]])));
  // The catalogue bounds are in degrees. Convert once per cell, then check intersecting footprints in metres.
  // A tower whose centre just misses a photo tile used to insert a second wall across the original facade.
  const photos=covered.map(([w,s,e,n])=>{
    const [x0,y0]=local([w,s]),[x1,y1]=local([e,n]);
    return {x0,y0,x1,y1,box:[[x0,y0],[x1,y0],[x1,y1],[x0,y1]]};
  });
  const list=[],crowd=[];
  for(const {rings,height_m,floors,name,use} of buildings)for(const {outer} of rings??[]){
    const raw=outer.map(local),ring=tidyRing(raw.length>3&&Math.hypot(raw[0][0]-raw.at(-1)[0],raw[0][1]-raw.at(-1)[1])<.05?raw.slice(0,-1):raw);
    if(!ring)continue;
    const area=areaOf(ring);
    if(area<14||!isBuilding(ring,area,{floors,name}))continue;
    const frame=frameOf(ring),middle=frame.at(0,0),[lon,lat]=lonLat(middle);
    // Every building belongs to the cell its middle lies in: the service names it in all the cells it touches.
    if(lon<west||lon>=east||lat<south||lat>=north)continue;
    if(holes)crowd.push([...middle,area]);
    if(photos.length){
      let l=Infinity,b=Infinity,r=-Infinity,t=-Infinity;
      for(const [x,y] of ring){l=Math.min(l,x);r=Math.max(r,x);b=Math.min(b,y);t=Math.max(t,y);}
      if(photos.some(({x0,y0,x1,y1,box})=>l<x1&&r>x0&&b<y1&&t>y0&&ringsMeet(ring,box)))continue;
    }
    if(decks.some(deck=>ringsMeet(ring,deck)))continue;
    const px=Math.round(lon*28000),py=Math.round(lat*35000),own=salt=>chance(px,py,salt);
    // The register leaves the floors of many sheds and old houses open and the relay then says three metres.
    const known=height_m>3.05||floors>0,height=known?Math.max(3.1,plausibleHeight(height_m,floors,area)):area>420?6.2+3*own(11):area>140?4.6:3.4+.9*own(11);
    // On a building site only the new towers stand, and the halls of a palace are no such boxes.
    if(height<45&&bare.some(site=>inside([lon,lat],site)))continue;
    // In the middle of the city a wide outline of many corners without floors is what lies under a square.
    if(holes&&!known&&area>2500&&ring.length>12)continue;
    if(holes&&height<TOWER_M&&!holes[Math.floor((lat-south)/(north-south)*10)*10+Math.floor((lon-west)/(east-west)*10)])continue;
    list.push({ring,area,frame,middle,own,height:Math.min(height,300),floors,name,use,tall:Math.max(height,.34*Math.sqrt(area)),px,py});
  }
  const towers=list.filter(b=>b.height>=45).map(b=>b.middle);
  // In a hole only a quarter is raised, houses side by side or halls that take up much of the ground: what stands scattered
  // there are mostly the blocks of an estate that was razed. The neighbours are counted 90 m either way, within this cell.
  const scattered=({middle:[x,y],height})=>{
    if(!holes||height>=TOWER_M)return false;
    const room=(Math.min(x+90,wide/2)-Math.max(x-90,-wide/2))*(Math.min(y+90,high/2)-Math.max(y-90,-high/2));
    let number=0,built=0;
    for(const [e,n,area] of crowd)if(Math.abs(e-x)<90&&Math.abs(n-y)<90){number++;built+=area;}
    return number*32400<QUARTER*room&&built<.28*room;
  };
  const standing=list.filter(b=>!scattered(b)&&(b.height>=14||b.area>=330||!amidTowers(b.middle,towers)));
  standing.sort((a,b)=>b.tall-a.tall);
  const mesh=new Mesh(),steps=[],parts=[];
  let step=0;
  for(const b of standing){
    while(step<TALLS.length&&b.tall<TALLS[step])steps.push([TALLS[step++],mesh.indices.length]);
    raise(mesh,b,ground,photo,lonLat,parts,Boolean(holes)&&b.height>=TOWER_M);
  }
  while(step<TALLS.length&&TALLS[step]>PART_M)steps.push([TALLS[step++],mesh.indices.length]);
  for(const part of parts)part();
  while(step<TALLS.length)steps.push([TALLS[step++],mesh.indices.length]);
  const type=mesh.size>65535?Uint32Array:Uint16Array;
  return {blocks:standing.length,count:mesh.size,steps,vertices:new Uint8Array(mesh.vertices.slice(0,mesh.size*VERTEX_BYTES)),indices:type.from(mesh.indices)};
}

// A ring drawn in by so many metres, corner by corner.
export function drawnIn(ring,by){
  return ring.map((p,i)=>{
    const a=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length];
    const l=Math.hypot(p[0]-a[0],p[1]-a[1])||1,m=Math.hypot(b[0]-p[0],b[1]-p[1])||1;
    const n=[-(p[1]-a[1])/l,(p[0]-a[0])/l],o=[-(b[1]-p[1])/m,(b[0]-p[0])/m],k=Math.max(.35,1+n[0]*o[0]+n[1]*o[1]);
    return [p[0]+(n[0]+o[0])/k*by,p[1]+(n[1]+o[1])/k*by];
  });
}
const TANKS=[[.40,.27,.06],[.40,.27,.06],[.075,.150,.32],[.42,.42,.40],[.42,.42,.40]],UNIT=[.44,.44,.43];
// What a roof has in the round for whoever is near: the inner side and the coping of its parapet, a water tank, outdoor units.
function roofParts(mesh,{ring,frame,own,area,height,kind,wall,deck,top,boxes,seeds}){
  // A plain face has nothing drawn on it, and its light comes from the pixel's own slope: corners can be shared all round.
  const put=(p,z,colour)=>mesh.vertex(p[0],p[1],z,0,0,2,2,colour,FACE.plain,PART_M,seeds);
  const belt=(low,high,inward)=>{for(let i=0,n=low.length;i<n;i++){
    const j=(i+1)%n,[a,b]=inward?[j,i]:[i,j];mesh.indices.push(low[a],low[b],high[b],low[a],high[b],high[a]);}};
  const body=(points,z0,z1,side,lid)=>{
    const top_=points.map(p=>put(p,z1,side));belt(points.map(p=>put(p,z0,side)),top_,false);
    const first=lid===side?top_:points.map(p=>put(p,z1,lid));for(let i=1;i<points.length-1;i++)mesh.indices.push(first[0],first[i],first[i+1]);
  };
  const inner=drawnIn(ring,.2),pale=wall.map(v=>Math.min(.6,v*1.06+.02)),dull=kind==='glass'?[.27,.27,.26]:wall.map(v=>v*.86);
  if(ring.length<=24&&areaOf(inner)>.5*areaOf(ring)){
    // Down through the roof a little: ending on it, the foot of the parapet came out as a saw.
    belt(inner.map(p=>put(p,deck-.25,dull)),inner.map(p=>put(p,top,dull)),true);
    belt(ring.map(p=>put(p,top,pale)),inner.map(p=>put(p,top,pale)),false);
  }
  const free=(x,y,r)=>[[-r,-r],[r,-r],[r,r],[-r,r]].every(([u,v])=>inside(frame.at(x+u,y+v),inner))&&boxes.every(([bx,by,hx,hy])=>Math.abs(x-bx)>hx+r||Math.abs(y-by)>hy+r);
  if((kind==='low'||kind==='office')&&area>45&&area<900&&own(16)<.62){
    // On the stair room, or in a corner of the roof.
    const up=boxes[0]&&own(17)<.5,r=.62+.35*own(18),h=1.2+.7*own(19);
    const x=up?boxes[0][0]:(own(20)<.5?-1:1)*(frame.length/2-r-.9),y=up?boxes[0][1]:(own(21)<.5?-1:1)*(frame.depth/2-r-.9);
    if(up||free(x,y,r+.1)){
      const z=(up?deck+boxes[0][4]:deck)+.25,tone=TANKS[Math.floor(own(22)*5)],round=k=>{const a=k*Math.PI/4;return frame.at(x+r*Math.cos(a),y+r*Math.sin(a));};
      body(Array.from({length:8},(_,k)=>round(k)),z,z+h,tone,tone.map(v=>Math.min(.6,v*1.12+.02)));
    }
  }
  if(kind!=='slab'&&area>60){
    const n=area>300?3:own(23)<.35?2:own(23)<.75?1:0,along=own(24)<.5?1:-1;
    for(let k=0;k<n;k++){
      const x=-frame.length/2+1.5+1.25*k+own(25)*Math.max(0,frame.length-3-1.25*n),y=along*(frame.depth/2-.95);
      if(!free(x,y,.55))continue;
      const box=[[-.45,-.19],[.45,-.19],[.45,.19],[-.45,.19]].map(([u,v])=>frame.at(x+u,y+v));
      body(box,deck-.1,deck+.95,UNIT,UNIT);
    }
  }
}
function raise(mesh,{ring,area,frame,middle,own,height,tall,px,py,use},ground,photo,lonLat,parts,homely){
  const {length,depth}=frame,fill=area/Math.max(1,length*depth),feet=ring.map(ground),low=Math.min(...feet),foot=low-FOOT_M;
  const estate=salt=>chance(px>>6,py>>6,salt),seeds=[Math.floor(own(3)*16),Math.floor(estate(4)*16),Math.floor(own(6)*16)];
  let kind=kindOf({height,length,depth,area,sunny:.4,blue:1});
  if(use==='homes'&&height>17&&kind!=='slab')kind='tower';
  else if((kind==='office'||kind==='tower'&&area>500)&&own(8)<.15)kind=homely?'tower':'glass';   // a quarter rebuilt as a whole is one of flats
  const homes=kind==='slab'||kind==='tower';
  const paint=kind==='glass'?pickOf(GLASSES,own(1)):kind==='hall'?pickOf(PANELS,own(1)):homes?pickOf(HOMES,.6*estate(1)+.4*own(1)):
    kind==='low'&&own(5)<.30?pickOf(BRICKS,own(1)):pickOf(PALES,own(1));
  // The photo city next door wears the soot and the haze its pictures were taken through: fresh white blocks beside it
  // would tell the one from the other (Ulsan, 2026-12-30: slabs 132,132,122 in the photo city, 165,169,169 here).
  const tone=homes?.60+.18*own(2):.78+.24*own(2),wall=paint.map(v=>v*tone);
  const plain=fill>.86&&length>4&&depth>3,sheet=height<16&&(area>=330||kind==='hall')&&plain&&own(9)<.86;
  const pitched=sheet||plain&&height<9.5&&area<230&&area>26&&own(9)<.56;
  // Painted sheet is pale and greyish after a few summers, and louder in the picture than from an aircraft.
  let roof=height<17&&photo?photographed(ring,frame,photo,lonLat,sheet?.80:.92):null;
  // A coat of green or blue goes pale in an aerial picture. Seen from an aircraft it is deeper and less of a mint.
  if(roof){
    const grey=.3*roof[0]+.6*roof[1]+.1*roof[2],loud=(Math.max(...roof)-Math.min(...roof))/(grey+.02),deep=1-.26*Math.min(1,loud/.6);
    const mint=Math.max(0,Math.min(1,(Math.min(roof[1],roof[2])-roof[0])/(grey+.02)*2.2))*(roof[1]>=roof[2]*.92?1:0);
    roof=[roof[0]*deep,roof[1]*deep*(1-.05*mint),roof[2]*deep*(1-.24*mint)];
  }
  // Only older houses paint their flat roofs green, not new flats and not a plant that covers half a block.
  roof??=(sheet?SHEETS:pitched?TILES:FLATS)(homely||area>1500&&height<14?.44+.48*own(7):own(7));
  const top=low+Math.max(2.4,height-(pitched?.5*depth*(sheet?PITCH.metal:PITCH.tiled)*.6:0)),walls=pitched?
    [[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]].map(([x,y])=>frame.at(x*length,y*depth)):ring;
  const put=(p,z,x,y,w,h,colour,code)=>mesh.vertex(p[0],p[1],z,x,y,w,h,colour,code,tall,seeds);
  const quad=(a,b,c,d)=>mesh.indices.push(a,b,c,a,c,d);
  const full=top-foot,longest=Math.max(...walls.map((p,i)=>Math.hypot(walls[(i+1)%walls.length][0]-p[0],walls[(i+1)%walls.length][1]-p[1])));
  for(let i=0;i<walls.length;i++){
    const a=walls[i],b=walls[(i+1)%walls.length],w=Math.hypot(b[0]-a[0],b[1]-a[1]);
    let face=FACE[kind];
    // A front may step back and forth in short pieces: an end is one that also runs across the building.
    const across=Math.abs((b[0]-a[0])*frame.ax+(b[1]-a[1])*frame.ay)<.6*w;
    if(kind==='slab')face=across&&w<=19?FACE.end:b[0]>a[0]?FACE.front:FACE.rear;
    if(w<2.2&&kind!=='glass')face=FACE.plain;
    quad(put(a,foot,0,0,w,full,wall,face),put(b,foot,w,0,w,full,wall,face),put(b,top,w,full,w,full,wall,face),put(a,top,0,full,w,full,wall,face));
  }
  if(!pitched){
    // The walls go on above the roof as its parapet. From afar only their outer sides are drawn, which is what one sees.
    const rim=height<4.2?.35:height<14?.7+.35*own(15):1.1,deck=top-rim,base=mesh.size;
    // A hand's breadth inside the walls: in their plane its edge came through in dots.
    for(const p of drawnIn(ring,.06)){
      const e=p[0]-middle[0],n=p[1]-middle[1];
      put(p,deck,e*frame.ax+n*frame.ay+FACE_SPAN_M/2,n*frame.ax-e*frame.ay+FACE_SPAN_M/2,length,depth,roof,FACE.openRoof);
    }
    for(const k of earsOf(ring))mesh.indices.push(base+k);
    // Lift and stair rooms standing on the roof: they make the outline of a Korean roof more than anything else.
    const boxes=[];
    if(kind==='slab'){const halls=Math.max(1,Math.round(length/18));for(let i=0;i<halls;i++)boxes.push([((i+.5)/halls-.5)*length,0,3.2,Math.min(2.7,.3*depth),4.2]);}
    else if(height>7.5&&length>7&&depth>5.5&&own(12)<.72)
      boxes.push([(own(13)-.5)*(length-7),(own(14)-.5)*Math.max(0,depth-6),area>600?4.2:1.9,area>600?3:1.6,height>30?4.6:2.6]);
    for(const [x,y,hx,hy,h] of boxes){
      const corners=[[-hx,-hy],[hx,-hy],[hx,hy],[-hx,hy]].map(([u,v])=>frame.at(x+u,y+v));
      if(!corners.every(p=>inside(p,ring)))continue;
      for(let i=0;i<4;i++){
        const a=corners[i],b=corners[(i+1)%4],w=i%2?2*hy:2*hx;
        quad(put(a,deck-.25,0,0,w,h,wall,FACE.plain),put(b,deck-.25,w,0,w,h,wall,FACE.plain),put(b,deck+h,w,h,w,h,wall,FACE.plain),put(a,deck+h,0,h,w,h,wall,FACE.plain));
      }
      const first=mesh.size;
      corners.forEach((p,i)=>put(p,deck+h,(i%3?hx:-hx)+FACE_SPAN_M/2,(i>1?hy:-hy)+FACE_SPAN_M/2,2*hx,2*hy,roof,FACE.plain));
      mesh.indices.push(first,first+1,first+2,first,first+2,first+3);
    }
    parts.push(()=>roofParts(mesh,{ring,frame,middle,own,area,height,kind,wall,deck,top,boxes,seeds}));
    return;
  }
  // Two slopes over the rectangle, with eaves, and at a tiled house now and then hipped ends.
  const pitch=sheet?PITCH.metal:PITCH.tiled,over=sheet?.25:.55,hx=length/2+(sheet?.2:.45),hy=depth/2+over,rise=depth/2*pitch,drop=over*pitch;
  const hip=!sheet&&own(10)<.42?Math.min(hx*.7,depth*.42):0,slope=Math.hypot(hy,rise+drop),code=sheet?FACE.metalRoof:FACE.tiledRoof;
  const spot=(x,y,z,u,v,w,h)=>put(frame.at(x,y),z,u+FACE_SPAN_M/2,v+FACE_SPAN_M/2,w,h,roof,code);
  for(const s of [-1,1]){
    // Along the eaves as seen from outside, then up to the ridge.
    const a=spot(s*-hx,s*-hy,top-drop,-hx,slope,2*hx,2*slope),b=spot(s*hx,s*-hy,top-drop,hx,slope,2*hx,2*slope);
    const c=spot(s*(hx-hip),0,top+rise,hx-hip,0,2*hx,2*slope),d=spot(s*-(hx-hip),0,top+rise,hip-hx,0,2*hx,2*slope);
    quad(a,b,c,d);
    if(hip){
      const e=spot(s*hx,s*-hy,top-drop,-hy,slope,2*hx,2*slope),f=spot(s*hx,s*hy,top-drop,hy,slope,2*hx,2*slope),g=spot(s*(hx-hip),0,top+rise,0,0,2*hx,2*slope);
      mesh.indices.push(e,f,g);
    }else{
      const x=s*length/2,e=frame.at(x,s*-depth/2),f=frame.at(x,s*depth/2),g=frame.at(x,0);
      mesh.indices.push(put(e,top,0,0,depth,rise,wall,FACE.plain),put(f,top,depth,0,depth,rise,wall,FACE.plain),put(g,top+rise,depth/2,rise,depth,rise,wall,FACE.plain));
    }
  }
}

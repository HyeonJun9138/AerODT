// What lies flat round the vertiports (pitches, parking, paths, rails, runways, Ulsan's roads), painted from the
// tiles that tools/visual_assets/build_places.py cuts from the map. The picture becomes a layer of the ground itself
// (places.js), so it follows the terrain exactly, can never flicker against the photograph, and rain, snow, shade
// and seasons treat it as they treat the photograph. Pure drawing on a 2D canvas: runs in places_worker.js.
import {PHOTO_BALANCE,photoTone} from './photo_tone.js';
import {SEASON_PALETTE,SEASONS} from './season_palette.js';

export const PLACES_ZOOM=15,PLACES_WIDE=13;
const names=(text,from=1)=>Object.freeze(Object.fromEntries(text.split(' ').map((name,i)=>[name,i+from])));
// The same two tables as in build_places.py.
export const SHAPE=names('grass soil sand concrete asphalt paving turf rubber pool path road mark cross rail bays pitch track runway taxi helipad stand apron furrow edge basin');
export const THING=names('fence mast goal hoop net backstop lamp bench pergola railmast railwire pylon span chimney tank portcrane towercrane containers greenhouse deck pier boat pontoon airliner bleacher canopy play gantry sign shelter lights train tower cable hall stack');
const ORDER=[SHAPE.basin,SHAPE.grass,SHAPE.concrete,SHAPE.taxi,SHAPE.apron,SHAPE.asphalt,SHAPE.paving,SHAPE.path,SHAPE.road,SHAPE.rail,SHAPE.mark,SHAPE.cross,SHAPE.bays,
  SHAPE.soil,SHAPE.sand,SHAPE.turf,SHAPE.pool,SHAPE.track,SHAPE.pitch,SHAPE.runway,SHAPE.stand,SHAPE.helipad];
// What trees may stand over. Whatever else is painted lies open to the sky.
const UNDER_TREES=new Set([SHAPE.concrete,SHAPE.asphalt,SHAPE.paving,SHAPE.path,SHAPE.road,SHAPE.rail,SHAPE.mark,SHAPE.cross,SHAPE.bays]);
const LINES=new Set([SHAPE.path,SHAPE.road,SHAPE.mark,SHAPE.rail,SHAPE.track,SHAPE.taxi,SHAPE.stand]);
export const TAU=Math.PI*2;
export const turnOf=value=>(value&0xffff)/65536*TAU;

// Metres in a degree of longitude and latitude, as the builder counts them.
export function metresAt(latitude){
  const s=Math.sin(latitude*Math.PI/180)**2,w=1-6.69437999014e-3*s;
  return [6378137/Math.sqrt(w)*Math.cos(latitude*Math.PI/180)*Math.PI/180,6378137*(1-6.69437999014e-3)/w**1.5*Math.PI/180];
}
export function squareBounds(x,y,level){
  const n=2**level,lat=k=>Math.atan(Math.sinh(Math.PI*(1-2*(y+k)/n)))*180/Math.PI;
  return {west:x/n*360-180,east:(x+1)/n*360-180,north:lat(0),south:lat(1)};
}

export function decodePlaces(buffer){
  const view=new DataView(buffer);
  if(buffer.byteLength<44||view.getUint32(0,true)!==0x31434c50)throw new Error('not a tile of places');
  const zoom=view.getUint8(4),longitude=view.getFloat64(8,true),latitude=view.getFloat64(16,true),
    unit=view.getFloat32(24,true),level=view.getFloat32(28,true),counts=[32,36,40].map(at=>view.getUint32(at,true));
  const words=new Int16Array(buffer,0,buffer.byteLength>>1),shapes=[];
  let at=22;
  for(let i=0;i<counts[0];i++){
    const head=words[at],kind=head&255,style=head>>8&255,rings=[],p=words.subarray(at+2,at+8);
    let count=words[at+1]&255;
    at+=8;
    const per=kind===SHAPE.runway?.25:unit;
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    while(count--){
      const n=words[at++]&0xffff,ring=new Float32Array(n*2);
      for(let k=0;k<n;k++){
        const x=ring[k*2]=words[at++]*per,y=ring[k*2+1]=words[at++]*per;
        if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;
      }
      rings.push(ring);
    }
    let pad=LINES.has(kind)?p[0]/128+(kind===SHAPE.road?p[3]/64+1:kind===SHAPE.taxi?9:1):kind===SHAPE.runway?40:2;
    if(!rings.length){
      x0=x1=p[0]*unit;y0=y1=p[1]*unit;
      pad=kind===SHAPE.bays?p[3]*p[4]/256+Math.abs(p[5])/256+1:Math.hypot(p[3],p[4])*unit*.6+6;
    }
    shapes.push({kind,style,p,rings,x0:x0-pad,y0:y0-pad,x1:x1+pad,y1:y1+pad});
  }
  const cars={count:counts[1],at:at*2},things={count:counts[2],at:at*2+counts[1]*8};
  if(things.at+things.count*16>buffer.byteLength)throw new Error('a tile of places is cut short');
  return {zoom,longitude,latitude,unit,level,shapes,cars,things,view,metres:metresAt(latitude)};
}

// The pass that draws the ground takes the photograph's green veil off everything (photo_tone.js), this layer too:
// colours are chosen as they should look and put under the same veil here.
// The sheets of the photograph east of Ulsan's hills lie under a veil of their own (`casts` in ground_surface.js).
const SHEET=[.012,0,-.034];
let sheet=0;
export function ontoSheet(longitude){
  const t=Math.max(0,Math.min(1,(longitude-129.167)/.105));
  sheet=Math.round(t*t*(3-2*t)*4)/4;
}
export function veiled(value,k){
  const t=value/255,c=t>.8?.8-.2*Math.log(Math.max(.02,(1-t)/.2)):t;
  return Math.max(0,Math.min(255,((c-PHOTO_BALANCE.lift[k])/PHOTO_BALANCE.gain[k]-SHEET[k]*sheet)*255));
}
export const unveiled=c=>photoTone([0,1,2].map(k=>c[k]/255+SHEET[k]*sheet));
const inks=new Map();
export function ink(r,g,b,a=1){
  const key=r+','+g+','+b+','+a+','+sheet;
  if(!inks.has(key)){
    const rgb=[r,g,b].map((value,k)=>Math.round(veiled(value,k))).join(',');
    inks.set(key,a>=1?`rgb(${rgb})`:`rgba(${rgb},${a})`);
  }
  return inks.get(key);
}
const mixed=(c,by)=>c.map(v=>Math.max(0,Math.min(255,Math.round(v*by))));
// A colour read from the photograph (places_photo.js) is under its veil already.
const seen=(c,by=1,a=1)=>`rgba(${c.map(v=>Math.max(0,Math.min(255,Math.round(v*by)))).join(',')},${a})`;
const WHITE=[234,233,227],YELLOW=[216,170,58],ASPHALT=[112,111,110],CONCRETE=[184,181,173],EARTH=[190,166,130];

// A number that is always the same for the same place.
export function chance(a,b=0,c=0){
  let h=Math.imul(a|0,374761393)^Math.imul(b|0,668265263)^Math.imul(c|0,2147483647);
  h=Math.imul(h^h>>>13,1274126177);
  return ((h^h>>>16)>>>0)/4294967296;
}

// The destination in places_worker is read on the CPU. A GPU-backed source
// in createPattern forces a GPU readback for each use when that tile is
// read, even though the painting runs in a worker. Keep both ends alike.
// Repeating pictures of wear: darker and lighter, colourless, laid over what is painted.
function wear(canvas,size,octaves,strength,seed,tint=null){
  const picture=canvas(size,size),context=picture.getContext('2d',{willReadFrequently:true}),data=context.createImageData(size,size);
  const field=new Float32Array(size*size);
  for(const [cells,share] of octaves){
    const grid=new Float32Array(cells*cells).map((_,i)=>chance(i,seed,cells)*2-1);
    for(let y=0;y<size;y++)for(let x=0;x<size;x++){
      const u=x/size*cells,v=y/size*cells,i=Math.floor(u),j=Math.floor(v),a=u-i,b=v-j,
        s=a*a*(3-2*a),t=b*b*(3-2*b),k=(i+1)%cells,l=(j+1)%cells;
      field[y*size+x]+=share*((grid[j*cells+i]*(1-s)+grid[j*cells+k]*s)*(1-t)+(grid[l*cells+i]*(1-s)+grid[l*cells+k]*s)*t);
    }
  }
  // Under the photograph's veil like every other colour here: plain black would make a grey floor purple.
  const shades=[0,255].map(value=>[0,1,2].map(k=>veiled(value,k)));
  for(let i=0;i<field.length;i++){
    const value=field[i]*strength;
    data.data.set(tint??shades[value>0?1:0],i*4);
    data.data[i*4+3]=Math.min(255,(tint?Math.max(0,value-.03):Math.abs(value))*255);
  }
  context.putImageData(data,0,0);
  return picture;
}
function tiled(canvas,cells,pixels,vary,joint,seed){
  const size=cells*pixels,picture=canvas(size,size),context=picture.getContext('2d',{willReadFrequently:true});
  for(let y=0;y<cells;y++)for(let x=0;x<cells;x++){
    const value=(chance(x,y,seed)*2-1)*vary;
    context.fillStyle=value>0?ink(255,255,255,value):ink(0,0,0,-value);
    context.fillRect(x*pixels,y*pixels,pixels,pixels);
  }
  context.fillStyle=ink(0,0,0,joint);
  for(let k=0;k<cells;k++){context.fillRect(k*pixels,0,1,size);context.fillRect(0,k*pixels,size,1);}
  return picture;
}
export function makeStamps(canvas){
  return {
    stain:wear(canvas,256,[[4,.5],[9,.42],[21,.3],[50,.2]],.17,3),
    grain:wear(canvas,256,[[37,.5],[83,.5],[128,.4]],.13,5),
    grass:wear(canvas,256,[[5,.4],[13,.4],[31,.45],[70,.55],[128,.5]],.11,7),
    // Dry places in a lawn.
    straw:wear(canvas,256,[[4,.6],[11,.5],[27,.35],[64,.3]],.62,17,[164,166,96]),
    slabs:tiled(canvas,8,20,.055,.26,11),
    joints:tiled(canvas,8,32,.035,.12,19),
    blocks:tiled(canvas,16,10,.07,.13,13),
  };
}

const PATHS={1:[158,92,74],2:[186,178,164],3:[176,156,126],4:[172,166,154],5:[178,174,164],6:[142,112,82],7:[150,148,144],8:[177,172,162]};
const PAVING=[[190,184,172],[178,170,158],[186,172,152],[170,166,160],[194,186,170],[176,160,146]];
const TURF=[[[60,110,77],[71,122,86]],[[64,112,74],[74,121,82]],[[56,104,76],[65,114,84]],[[70,114,78],[80,124,87]]];
const COURTS=[[[62,98,138],[150,82,68]],[[76,118,92],[156,88,70]],[[176,104,74],[72,112,88]],[[70,106,132],[78,120,92]],
  [[190,122,76],[84,104,116]],[[84,122,96],[62,96,130]],[[150,82,68],[84,122,96]],[[96,112,122],[174,104,76]]];
// The cars' colours: the same list as the traffic's (street_traffic_mesh.js).
export const CAR_PAINT=[0xeeeef0,0xc4c9cf,0x24272c,0xf7f7f7,0x8d949d,0x535b67,0x18263b,0xf1f0ed,0x2a2d33,0xe08a33,0xadafb4,0x7e2930,0xe7e5e3,0x82979c,0x384758,0x45494f];
export const CAR_SIZE=[[4.55,1.82],[4.75,1.92],[3.6,1.6],[11,2.5]];
const rgbOf=hex=>[hex>>16&255,hex>>8&255,hex&255];

// Digits and letters of a runway in a box 3 wide and 9 high, as strokes.
const GLYPH={0:[[0,0,3,0,3,9,0,9,0,0]],1:[[1.5,0,1.5,9],[.4,7.2,1.5,9]],2:[[0,9,3,9,3,5,0,4,0,0,3,0]],3:[[0,9,3,9,3,0,0,0],[.6,4.6,3,4.6]],
  4:[[2.4,0,2.4,9,0,2.8,3,2.8]],5:[[3,9,0,9,0,5,3,5,3,0,0,0]],6:[[3,9,0,6,0,0,3,0,3,4.6,0,4.6]],7:[[0,9,3,9,1,0]],
  8:[[0,0,3,0,3,9,0,9,0,0],[0,4.6,3,4.6]],9:[[0,0,3,3,3,9,0,9,0,4.4,3,4.4]],L:[[0,9,0,0,3,0]],C:[[3,8.2,3,9,0,9,0,0,3,0,3,.8]],R:[[0,0,0,9,3,9,3,4.6,0,4.6],[1.2,4.6,3,0]]};

export function offsetLine(points,by){
  const n=points.length>>1,out=new Float32Array(points.length);
  for(let i=0;i<n;i++){
    const a=Math.max(0,i-1),b=Math.min(n-1,i+1);
    let ux=points[i*2]-points[a*2],uy=points[i*2+1]-points[a*2+1],vx=points[b*2]-points[i*2],vy=points[b*2+1]-points[i*2+1];
    const u=Math.hypot(ux,uy),v=Math.hypot(vx,vy);
    if(u>1e-6){ux/=u;uy/=u;}else{ux=vx/(v||1);uy=vy/(v||1);}
    if(v>1e-6){vx/=v;vy/=v;}else{vx=ux;vy=uy;}
    let x=-(uy+vy),y=ux+vx;
    const length=Math.hypot(x,y)||1;
    x/=length;y/=length;
    // At a corner the line moves further out, up to twice as far.
    const widen=Math.min(2,1/Math.max(.2,-uy*x+ux*y));
    out[i*2]=points[i*2]+x*by*widen;out[i*2+1]=points[i*2+1]+y*by*widen;
  }
  return out;
}

class Painter{
  constructor(context,stamps,season,texel){
    this.c=context;this.stamps=stamps;this.season=SEASON_PALETTE[season]??SEASON_PALETTE.summer;this.texel=texel;
    this.lawn=this.season.lawn;
  }
  path(ring,close=false){
    const c=this.c;
    c.moveTo(ring[0],ring[1]);
    for(let i=2;i<ring.length;i+=2)c.lineTo(ring[i],ring[i+1]);
    if(close)c.closePath();
  }
  area(rings){
    this.c.beginPath();
    for(const ring of rings)this.path(ring,true);
  }
  fill(rings,colour,tone=null){
    this.area(rings);this.c.fillStyle=tone?seen(tone):ink(...colour);this.c.fill('evenodd');
  }
  line(points,width,colour,{alpha=1,dash=null,phase=0,cap='butt',join='round',close=false}={}){
    const c=this.c;
    c.beginPath();this.path(points,close);
    c.lineWidth=width;c.lineCap=cap;c.lineJoin=join;c.strokeStyle=ink(...colour,alpha);
    if(dash){c.setLineDash(dash);c.lineDashOffset=phase;}
    c.stroke();
    if(dash)c.setLineDash([]);
  }
  // A line in the colour of the photograph, where there is one.
  stroke(points,width,tone,colour,cap='butt',close=false){
    const c=this.c;
    c.beginPath();this.path(points,close);c.lineWidth=width;c.lineCap=cap;c.lineJoin='round';c.strokeStyle=tone?seen(tone):ink(...colour);c.stroke();
  }
  rect(x,y,w,h,colour,alpha=1){this.c.fillStyle=ink(...colour,alpha);this.c.fillRect(x,y,w,h);}
  // The same in a colour of the photograph, where there is one.
  block(x,y,w,h,tone,colour,by=1){this.c.fillStyle=tone?seen(tone,by):ink(...mixed(colour,by));this.c.fillRect(x,y,w,h);}
  box(x,y,w,h,width,colour=WHITE,alpha=.92){
    const c=this.c;c.lineWidth=width;c.lineJoin='miter';c.strokeStyle=ink(...colour,alpha);c.strokeRect(x,y,w,h);
  }
  ring(x,y,r,width,colour=WHITE,from=0,to=TAU,alpha=.92){
    const c=this.c;c.beginPath();c.arc(x,y,r,from,to);c.lineWidth=width;c.lineCap='butt';c.strokeStyle=ink(...colour,alpha);c.stroke();
  }
  disc(x,y,r,colour,alpha=1){const c=this.c;c.beginPath();c.arc(x,y,r,0,TAU);c.fillStyle=ink(...colour,alpha);c.fill();}
  // One of the repeating pictures over the present path or the whole tile, `metres` wide and turned with the thing.
  stamp(name,metres,turn=0,whole=false,alpha=1){
    const c=this.c,picture=this.stamps[name],pattern=c.createPattern(picture,'repeat'),scale=metres/picture.width;
    if(!pattern)return;
    const s=Math.sin(turn),k=Math.cos(turn),[ox,oy]=this.phase;
    // Counted from a point the neighbouring tiles share, so that the picture runs on across their edge.
    const x=turn?0:-(((ox%metres)+metres)%metres),y=turn?0:-(((oy%metres)+metres)%metres);
    pattern.setTransform({a:k*scale,b:s*scale,c:-s*scale,d:k*scale,e:x,f:y});
    c.globalAlpha=alpha;c.fillStyle=pattern;
    if(whole)c.fillRect(this.view[0],this.view[1],this.view[2]-this.view[0],this.view[3]-this.view[1]);else c.fill('evenodd');
    c.globalAlpha=this.alpha;
  }
  over(share){this.c.globalAlpha=this.alpha*share;}
  // Bare earth has no edge: inside the present path it thins out towards its rim.
  feather(metres){
    const c=this.c;
    c.save();c.clip('evenodd');
    c.globalCompositeOperation='destination-out';c.globalAlpha=1;c.lineJoin='round';c.strokeStyle='rgba(0,0,0,.27)';
    for(const share of [1,.76,.54,.34,.16]){c.lineWidth=metres*2*share;c.stroke();}
    c.restore();
  }
  within(shape,draw){
    const c=this.c;
    c.save();c.translate(shape.p[0]*this.unit,shape.p[1]*this.unit);c.rotate(turnOf(shape.p[2]));
    draw(shape.p[3]*this.unit,shape.p[4]*this.unit,shape.p[5]);
    c.restore();
  }

  // Airfield grass: mown in lanes between the runways, left rough (style 2) beyond them. Where the photograph shows the
  // rest of the field itself (style 3) it runs out softly.
  [SHAPE.grass](s){
    const c=this.c,rough=s.style===2,lawn=this.lawn.map((value,k)=>value*.40+(rough?[98,90,76]:[88,90,76])[k]*.60),swath=9;
    this.fill(s.rings,lawn);
    // Dry, bare and lush places of every size, from whole fields down to tufts, as such ground has in any photograph.
    this.stamp('straw',rough?610:890,0,false,.8);
    this.stamp('stain',1130,0,false,1);
    this.stamp('straw',rough?170:210,0,false,rough?.8:.5);
    this.stamp('stain',237,0,false,rough?1:.7);
    this.stamp('grass',this.texel<1?46:Math.max(120,this.texel*150));
    if(s.style===3)this.feather(20);
    if(rough||this.texel>1.4)return;
    c.save();c.clip('evenodd');
    const mx=(this.view[0]+this.view[2])/2,my=(this.view[1]+this.view[3])/2,t=turnOf(s.p[0]),ox=this.phase[0]+mx,oy=this.phase[1]+my,
      across=oy*Math.cos(t)-ox*Math.sin(t),reach=Math.hypot(this.view[2]-this.view[0],this.view[3]-this.view[1])/2+swath*2,
      start=-reach-(((across-reach)%(swath*2))+swath*2)%(swath*2);
    c.translate(mx,my);c.rotate(t);
    c.fillStyle='rgba(255,255,220,.035)';
    for(let y=start;y<reach;y+=swath*2)c.fillRect(-reach,y,reach*2,swath);
    c.restore();
  }
  // Style 2 is rough grass in the yards of works, which follows the season like any lawn.
  [SHAPE.soil](s){this.fill(s.rings,s.style===2?[107,113,93]:[164,138,106]);this.stamp('grass',48);if(s.style===2)this.stamp('stain',90,0,false,.9);this.feather(3);}
  [SHAPE.sand](s){this.fill(s.rings,[198,176,140],s.tone);this.stamp('stain',34);this.feather(2.4);}
  // The sea off works that were painted over: as dark as it is, so that nothing of that painting shows through shallow water.
  [SHAPE.basin](s){this.fill(s.rings,[36,60,64]);}
  [SHAPE.concrete](s){
    if(s.style!==2)this.over(.3);
    this.fill(s.rings,s.style?mixed(CONCRETE,.95):CONCRETE,s.tone);
    this.over(1);
    if(this.texel<.7)this.stamp('slabs',24,0,false,s.style===2?1:.7);
  }
  // The yards of works that the photograph does not show, all together: `picture` is their photograph as concrete.
  yards(list,picture){
    this.area(list.flatMap(s=>s.rings));
    this.c.fillStyle=ink(150,149,145);this.c.fill('evenodd');
    if(picture){this.c.save();this.c.clip('evenodd');picture();this.c.restore();this.area(list.flatMap(s=>s.rings));}
    this.stamp('stain',picture?210:760,0,false,.6);
    if(this.texel<.35)this.stamp('slabs',40,0,false,.2);
  }
  [SHAPE.apron](s){
    this.fill(s.rings,[176,174,168]);
    if(this.texel<2)this.stamp('joints',60,turnOf(s.p[0]));
    this.stamp('stain',340,0,false,.42);
  }
  [SHAPE.asphalt](s){
    this.fill(s.rings,s.style===2?[104,104,104]:mixed(ASPHALT,1+.05*((s.style&3)-1)),s.tone);
    if(s.style!==2&&this.texel<.5){this.area(s.rings);this.c.lineWidth=.3;this.c.lineJoin='round';this.c.strokeStyle=ink(176,173,166);this.c.stroke();}
  }
  // A square's pattern, its stalls and stains are the photograph's: only the joints are added to it.
  [SHAPE.paving](s){
    this.over(.24);
    this.fill(s.rings,PAVING[s.style%PAVING.length],s.tone);
    this.over(1);
    if(this.texel<.5)this.stamp('blocks',9.6,turnOf(s.p[0]),false,.8);
  }
  [SHAPE.turf](s){
    const pair=TURF[s.style%TURF.length];
    this.fill(s.rings,pair[0],s.tone);
    if(this.texel<.6){this.c.lineWidth=.14;this.c.strokeStyle=ink(...WHITE,.8);this.c.stroke();}
  }
  [SHAPE.pool](s){
    const c=this.c;
    // Emptied or covered, it is no pool to be painted blue.
    if(s.tone&&s.tone[2]<s.tone[0]*1.12)return;
    this.area(s.rings);c.lineJoin='round';c.lineWidth=5;c.strokeStyle=ink(206,200,188);c.stroke();
    this.fill(s.rings,[78,164,184],s.tone);
    c.lineWidth=.5;c.strokeStyle=ink(60,124,160);c.stroke();
  }
  [SHAPE.path](s){
    const width=s.p[0]/64,tone=PATHS[s.style]??PATHS[2],line=s.rings[0];
    if(s.follow){this.followed(s,width);return;}
    if(s.unseen)return;
    if(this.texel<.45&&s.style!==3)this.line(line,width+.36,[146,142,134],{cap:'round'});
    this.line(line,width,tone,{cap:'round'});
    if(s.style===1&&this.texel<.6){
      this.line(line,.12,WHITE,{dash:[2,3],alpha:.85});
      for(const side of [-1,1])this.line(offsetLine(line,side*(width/2-.18)),.1,WHITE,{alpha:.75});
    }else if((s.style===4||s.style===6)&&this.texel<.3)this.line(line,width,mixed(tone,.72),{dash:s.style===4?[.09,.33]:[.05,.21],alpha:.8});
  }
  // Where the photograph shows the path, and in its colour there; under trees and shadows more faintly.
  followed(s,width){
    const {xy,rgb,trust,whole}=s.follow,c=this.c,n=xy.length>>1,near=this.texel<.45;
    if(whole<.12)return;
    c.lineCap='round';c.lineJoin='round';
    for(let i=0;i+1<n;i++){
      const x=xy[i*2],y=xy[i*2+1],ex=xy[i*2+2],ey=xy[i*2+3];
      if(Math.max(x,ex)<this.view[0]-9||Math.min(x,ex)>this.view[2]+9||Math.max(y,ey)<this.view[1]-9||Math.min(y,ey)>this.view[3]+9)continue;
      const sure=.5*(trust[i]+trust[i+1]),tone=[0,1,2].map(k=>.5*(rgb[i*3+k]+rgb[i*3+3+k]));
      c.globalAlpha=this.alpha*(.35+.65*sure);
      c.beginPath();c.moveTo(x,y);c.lineTo(ex,ey);
      if(near&&s.style!==3){c.lineWidth=width+.3;c.strokeStyle=seen(tone,.86);c.stroke();}
      c.lineWidth=width;c.strokeStyle=seen(tone,1.02);c.stroke();
    }
    c.globalAlpha=this.alpha*Math.min(1,whole*1.6);
    if(s.style===1&&this.texel<.4)this.line(xy,.12,WHITE,{dash:[2,3],alpha:.8});
    else if((s.style===4||s.style===6)&&this.texel<.3)this.line(xy,width,[70,66,60],{dash:s.style===4?[.09,.33]:[.05,.21],alpha:.4});
    c.globalAlpha=this.alpha;
  }
  // A street's parts are laid for all streets together, so that junctions open into one another.
  roads(list){
    for(const s of list){
      const walk=s.p[3]/64,width=s.p[0]/64;
      if(!walk)continue;
      const slabs=s.edge?s.edge.map((value,k)=>.5*value+.5*[152,161,148][k]):null;
      if(s.style&4)this.stroke(offsetLine(s.rings[0],-(width+walk)/2),walk,slabs,[168,163,155],'butt');
      else this.stroke(s.rings[0],width+2*walk,slabs,[168,163,155],'butt');
    }
    if(this.texel<.6)for(const s of list)if(!(s.style&16))this.line(s.rings[0],s.p[0]/64+.44,[176,174,168],{cap:'round'});
    for(const s of list){
      const tone=s.style&32?[106,106,107]:s.style&16?[124,122,118]:s.style&8?[118,117,114]:[108,108,108];
      this.stroke(s.rings[0],s.p[0]/64,s.tone,tone,'round');
    }
  }
  [SHAPE.mark](s){
    if(this.texel>.75)return;
    const width=s.p[0]/64,lanes=Math.max(1,s.p[1]),oneWay=s.style&1,fast=s.style&32,phase=s.p[3]/64,line=s.rings[0],
      used=width-(fast?2.4:.9),lane=used/lanes,middle=oneWay?0:Math.floor(lanes/2),dash=fast?[10,10]:[3,5];
    for(let k=1;k<lanes;k++){
      if(k===middle)continue;
      this.line(offsetLine(line,used/2-k*lane),.16,WHITE,{dash,phase,alpha:.88});
    }
    if(!oneWay){
      const at=used/2-middle*lane;
      if(lanes>=4)for(const by of [-.18,.18])this.line(offsetLine(line,at+by),.16,YELLOW,{alpha:.95});
      else this.line(offsetLine(line,lanes===1?0:at),.16,YELLOW,{alpha:.9,dash:lanes<2?[3,3]:null,phase});
    }
    for(const side of [-1,1])this.line(offsetLine(line,side*used/2),fast?.2:.13,oneWay&&side>0?YELLOW:WHITE,{alpha:fast?.9:.55});
  }
  [SHAPE.cross](s){
    if(this.texel>.8)return;
    this.within(s,(width,length,oneWay)=>{
      const n=Math.max(2,Math.floor((width-.4)/.95));
      for(let k=0;k<n;k++)this.rect(-length/2,(k-(n-1)/2)*.95-.24,length,.48,WHITE,.9);
      if(oneWay)this.rect(-length/2-2.6,-width/2+.3,.45,width-.6,WHITE,.9);
      else{
        this.rect(-length/2-2.6,-width/2+.3,.45,width/2-.5,WHITE,.9);
        this.rect(length/2+2.15,.2,.45,width/2-.5,WHITE,.9);
      }
    });
  }
  [SHAPE.rail](s){
    const width=s.p[0]/64,line=s.rings[0],bed=s.style?[134,122,108]:[142,131,118];
    this.stroke(line,width,s.tone,bed);
    if(this.texel<.22)this.line(line,2.5,[176,172,162],{dash:[.27,.35],alpha:.95});
    else this.line(line,2.5,[158,149,137],{alpha:.8});
    if(this.texel<1.3)for(const side of [-1,1]){
      const rail=offsetLine(line,side*.7175);
      if(this.texel<.2)this.line(rail,.2,[92,70,56]);
      this.line(rail,.09,[214,214,212],{alpha:.95});
    }
  }
  [SHAPE.track](s){
    if(s.faint)return;
    const width=s.p[0]/64,lanes=s.p[1],line=s.offset?offsetLine(s.rings[0],s.offset):s.rings[0],n=line.length,close=s.rings[0][0]===s.rings[0][n-2]&&s.rings[0][1]===s.rings[0][n-1],
      tone=s.style&8?EARTH:s.style%3===1?[96,124,150]:[164,88,70];
    this.stroke(line,width,s.tone,tone,'butt',close);
    if(this.texel<.4)for(let k=0;k<=lanes;k++)this.line(offsetLine(line,(k/lanes-.5)*(width-.2)),.07,WHITE,{alpha:.8});
  }
  // Taxiways open into one another. An apron's concrete lies over them: on it they are a line and the wear of wheels.
  taxiways(list){
    for(const s of list)this.line(s.rings[0],s.p[0]/64+8,[126,125,121],{cap:'round'});
    for(const s of list)this.line(s.rings[0],s.p[0]/64,[107,107,107],{cap:'round'});
    this.later.push(()=>{
      if(this.texel<4)for(const s of list)for(const [width,alpha] of [[11,.06],[4,.07]])this.line(s.rings[0],width,[40,40,42],{alpha});
      if(this.texel>1.6)return;
      for(const s of list)this.line(s.rings[0],.5,[40,40,40],{alpha:.7});
      for(const s of list)this.line(s.rings[0],.26,YELLOW);
    });
  }
  [SHAPE.runway](s){
    const [x,y,ex,ey]=s.rings[0],width=s.p[0]/64,length=Math.hypot(ex-x,ey-y),c=this.c;
    c.save();c.translate(x,y);c.rotate(Math.atan2(ey-y,ex-x));
    this.rect(-60,-width/2-7.5,length+120,width+15,[122,120,116]);
    this.rect(0,-width/2,length,width,[96,96,97]);
    // Rubber where the wheels touch, darker towards the middle.
    for(const end of [0,1])for(const [from,to,half,alpha] of [[180,900,11,.10],[240,760,7,.13],[300,640,4.4,.15]])
      for(const side of [-1,1])this.rect(end?length-to:from,side*5-half/2,to-from,half,[38,38,40],alpha);
    const n=Math.max(1,Math.floor((length-160)/50)),start=(length-n*50+20)/2;
    for(let k=0;k<n;k++)this.rect(start+k*50,-.45,30,.9,WHITE,.95);
    for(const side of [-1,1])this.rect(0,side*(width/2-.95)-.45,length,.9,WHITE,.92);
    for(const end of [0,1]){
      c.save();
      if(end){c.translate(length,0);c.rotate(Math.PI);}
      const bars=width>50?8:6,gap=(width/2-3.6)/bars;
      for(const side of [-1,1])for(let k=0;k<bars;k++)this.rect(6,side*(1.8+k*gap+gap/2)-.9,30,1.8,WHITE,.95);
      this.glyphs(s.p[1+end],52);
      if(length>1500)for(const side of [-1,1]){
        this.rect(400,side*(width*.21)-5,60,10,WHITE,.92);
        for(const [far,count] of [[150,3],[300,3],[600,2],[750,1]])for(let k=0;k<count;k++)this.rect(far,side*(9+k*3.4)-.9,22.5,1.8,WHITE,.9);
      }
      c.restore();
    }
    c.restore();
  }
  glyphs(code,at){
    const c=this.c,letter=code>>6?'LCR'[(code>>6)-1]:'',text=String(code&63).padStart(2,'0');
    const put=(glyph,x,y)=>{
      c.save();c.translate(x,y);c.rotate(-Math.PI/2);c.scale(1.35,1.35);
      c.lineWidth=.95;c.lineCap='butt';c.lineJoin='miter';c.strokeStyle=ink(...WHITE,.95);
      for(const stroke of GLYPH[glyph]){c.beginPath();this.path(stroke);c.stroke();}
      c.restore();
    };
    if(letter)put(letter,at,2);
    const next=at+(letter?19:0);
    put(text[0],next,5.6);put(text[1],next,-1.5);
  }
  [SHAPE.stand](s){
    if(this.texel>1)return;
    const line=s.rings[0],n=line.length;
    this.line(line,.5,[60,60,60],{alpha:.5});this.line(line,.28,YELLOW);
    const dx=line[n-2]-line[n-4],dy=line[n-1]-line[n-3],d=Math.hypot(dx,dy)||1;
    this.line([line[n-2]-dy/d*3,line[n-1]+dx/d*3,line[n-2]+dy/d*3,line[n-1]-dx/d*3],.35,YELLOW);
  }
  [SHAPE.helipad](s){
    this.within(s,size=>{
      this.rect(-size/2,-size/2,size,size,[128,127,122]);
      this.disc(0,0,size*.42,[84,116,92]);this.ring(0,0,size*.42,size*.03,WHITE);
      const h=size*.16;
      for(const side of [-1,1])this.rect(-h,side*h*.72-size*.02,h*2,size*.04,WHITE);
      this.rect(-size*.02,-h*.72,size*.04,h*1.44,WHITE);
    });
  }
  [SHAPE.bays](s){
    if(this.texel>.8)return;
    const c=this.c,n=s.p[3],wide=s.p[4]/256,deep=s.p[5]/256;
    c.save();c.translate(s.p[0]*this.unit,s.p[1]*this.unit);c.rotate(turnOf(s.p[2]));
    c.beginPath();
    for(let k=0;k<=n;k++){c.moveTo(k*wide,0);c.lineTo(k*wide,deep);}
    c.moveTo(0,deep);c.lineTo(n*wide,deep);
    c.lineWidth=.13;c.lineCap='square';c.strokeStyle=ink(...WHITE,.85);c.stroke();
    c.restore();
  }
  [SHAPE.pitch](s){
    const sport=s.p[5]&15,ground=s.p[5]>>4&3;
    if(sport===5){this.diamond(s,ground);return;}
    const c=this.c;
    this.within(s,(length,width)=>{
      const pair=TURF[s.style%TURF.length],soft=ground===2,tone=s.tone,edge=s.edge??s.tone;
      const bare=tone?tone[0]*1.05+6>tone[1]*1.2-26&&tone[0]-tone[2]>28:ground===3;
      const field=soft?this.lawn:bare?EARTH:pair[0];
      if(sport===1||sport===10||(sport===2&&length>30)){
        if(!s.loose)this.block(-length/2,-width/2,length,width,tone,field);
        if(bare&&!s.loose){c.beginPath();c.rect(-length/2,-width/2,length,width);this.feather(5);}
        else if(!s.loose){
          const n=Math.max(4,Math.round(length/11)*2),band=length/n;
          for(let k=0;k<n;k+=2)this.block(-length/2+k*band,-width/2,band,width,tone,soft?this.lawn:pair[1],tone||soft?1.07:1);
        }
        this.football(length,width,bare||s.loose?.55:.95);
      }else if(sport===4){
        const courts=length<width*1.02||width>length*.75?Math.max(1,Math.round(width/17)):1,look=COURTS[bare?2:s.style%4];
        this.block(-length/2,-width/2,length,width,edge,bare?[182,120,86]:look[1]);
        for(let k=0;k<courts;k++)this.tennis(((k+.5)/courts-.5)*width,Math.min(1,length/35),look[0],!bare,tone);
      }else if(sport===6||sport===8){
        this.block(-length/2,-width/2,length,width,edge,bare||sport===8?[200,178,142]:COURTS[s.style%8][1]);
        const w=Math.min(width-2,sport===8?width-2:9),l=Math.min(length-2,sport===8?length-2:18);
        if(!bare&&sport===6)this.block(-l/2,-w/2,l,w,tone,COURTS[s.style%8][0]);
        this.box(-l/2,-w/2,l,w,.08);if(sport===6)this.rect(-.04,-w/2,.08,w,WHITE);
      }else{
        const look=COURTS[s.style%8];
        this.block(-length/2,-width/2,length,width,sport===7?tone:edge,bare?EARTH:sport===7?look[0]:look[1]);
        const courts=width>length*.95?Math.max(1,Math.round(width/16)):1;
        for(let k=0;k<courts;k++)this.basketball(((k+.5)/courts-.5)*width,Math.min(length-1.6,28),Math.min(width/courts-1.4,15),bare?null:look,sport===7,tone);
      }
      if(this.texel<.4&&!bare)this.box(-length/2,-width/2,length,width,.25,[150,148,142],.8);
    });
  }
  football(length,width,alpha){
    const c=this.c,edge=length>75?2.6:length>45?1.8:1,l=length/2-edge,w=width/2-edge,scale=Math.min(1,l*2/98,w*2/60),line=.14;
    this.box(-l,-w,l*2,w*2,line,WHITE,alpha);
    this.rect(-line/2,-w,line,w*2,WHITE,alpha);
    this.ring(0,0,9.15*scale,line,WHITE,0,TAU,alpha);this.disc(0,0,.22,WHITE,alpha);
    for(const end of [-1,1]){
      const box=(d,h)=>{c.beginPath();c.moveTo(end*l,-h);c.lineTo(end*(l-d),-h);c.lineTo(end*(l-d),h);c.lineTo(end*l,h);
        c.lineWidth=line;c.lineJoin='miter';c.strokeStyle=ink(...WHITE,alpha);c.stroke();};
      box(16.5*scale,20.16*scale);box(5.5*scale,9.16*scale);
      const spot=end*(l-11*scale);
      this.disc(spot,0,.2,WHITE,alpha);
      const a=Math.acos(5.5/9.15);
      this.ring(spot,0,9.15*scale,line,WHITE,(end>0?Math.PI:0)-a,(end>0?Math.PI:0)+a,alpha);
      for(const side of [-1,1]){const from=Math.atan2(-side,-end);this.ring(end*l,side*w,1,line,WHITE,from-Math.PI/4,from+Math.PI/4,alpha);}
    }
  }
  tennis(at,scale,colour,painted,tone){
    const l=23.77*scale,w=10.97*scale,s=8.23*scale,line=.09;
    if(painted)this.block(-l/2-.4,at-w/2-.4,l+.8,w+.8,tone,colour);
    this.box(-l/2,at-w/2,l,w,line);
    for(const side of [-1,1])this.rect(-l/2,at+side*s/2-line/2,l,line,WHITE);
    for(const end of [-1,1])this.rect(end*6.4*scale-line/2,at-s/2,line,s,WHITE);
    this.rect(-6.4*scale,at-line/2,12.8*scale,line,WHITE);
    this.rect(-.05,at-w/2-.8,.1,w+1.6,[60,66,66],.8);
  }
  basketball(at,length,width,look,plain,tone){
    const line=.08,l=length/2,w=width/2,scale=Math.min(1,length/28,width/15);
    if(look&&!plain)this.block(-l,at-w,length,width,tone,look[0]);
    this.box(-l,at-w,length,width,line);
    this.rect(-line/2,at-w,line,width,WHITE);
    this.ring(0,at,1.8*scale,line);
    for(const end of [-1,1]){
      if(look)this.block(end>0?l-5.8*scale:-l,at-2.45*scale,5.8*scale,4.9*scale,tone,look[1],tone?.86:1);
      this.box(end>0?l-5.8*scale:-l,at-2.45*scale,5.8*scale,4.9*scale,line);
      const front=end>0?Math.PI:0;
      this.ring(end*(l-5.8*scale),at,1.8*scale,line,WHITE,front-Math.PI/2,front+Math.PI/2);
      this.ring(end*(l-1.57*scale),at,6.75*scale,line,WHITE,front-1.36,front+1.36);
    }
  }
  // Baseball: home plate at the origin of the frame and the field opening along its x axis.
  diamond(s,ground){
    const c=this.c,size=s.p[3]*this.unit,reach=s.p[4]*this.unit,dirt=[178,142,106],soft=s.tone?s.tone[1]*1.2-26>s.tone[0]*1.05+6:ground===2,
      field=soft?mixed(this.lawn,.97):EARTH,bare=s.edge?seen(s.edge,1.02):ink(...dirt),home=s.home;
    this.fill(s.rings,field,s.tone);
    if(soft)this.stamp('grass',44);else this.feather(7);
    c.save();c.clip('evenodd');
    c.lineWidth=7;c.lineJoin='round';c.strokeStyle=bare;if(soft){this.area(s.rings);c.stroke();}
    c.translate(home?.x??s.p[0]*this.unit,home?.y??s.p[1]*this.unit);c.rotate(home?.turn??turnOf(s.p[2]));
    c.beginPath();c.moveTo(-3,0);c.arc(size*.67,0,size*1.02,-Math.PI*.62,Math.PI*.62);c.closePath();c.fillStyle=bare;c.fill();
    const q=size/Math.SQRT2,inner=size*.13;
    if(soft){c.beginPath();c.moveTo(inner*1.4,0);c.lineTo(q,q-inner*1.4);c.lineTo(2*q-inner*1.4,0);c.lineTo(q,-q+inner*1.4);c.closePath();c.fillStyle=s.lawn&&s.lawn[1]>s.lawn[0]?seen(s.lawn):s.tone?seen(s.tone):ink(...this.lawn);c.fill();}
    for(const [x,r] of [[size*.67,2.8],[0,4]]){c.beginPath();c.arc(x,0,r,0,TAU);c.fillStyle=bare;c.fill();}
    for(const side of [-1,1]){
      const far=reach*1.5;
      this.line([1.4,side*1.4,far,side*far],.12,WHITE,{alpha:.9});
      this.box(-.9,side*1.1-.6,1.8,1.2,.08);
    }
    for(const [x,y] of [[q,q],[2*q,0],[q,-q]]){c.save();c.translate(x,y);c.rotate(Math.PI/4);this.rect(-.25,-.25,.5,.5,WHITE);c.restore();}
    c.restore();
  }
}

// The cars that stand in the bays: under each modelled car near the eye, and all that is left of it far away.
function paintCars(painter,tile,view){
  const {count,at}=tile.cars,data=tile.view,c=painter.c,near=painter.texel<.3;
  if(!count||painter.texel>2.2)return;
  for(let i=0;i<count;i++){
    const k=at+i*8,x=data.getInt16(k,true)/32,y=data.getInt16(k+2,true)/32;
    if(x<view[0]-7||x>view[2]+7||y<view[1]-7||y>view[3]+7)continue;
    const look=data.getUint8(k+7),[length,width]=CAR_SIZE[look>>4&3],colour=rgbOf(CAR_PAINT[look&15]);
    c.save();c.translate(x,y);c.rotate(data.getUint8(k+6)/256*TAU);
    c.fillStyle='rgba(0,0,0,.30)';c.fillRect(-length/2-.22,-width/2-.22,length+.44,width+.44);
    c.fillStyle='rgba(0,0,0,.34)';c.fillRect(-length/2-.06,-width/2-.06,length+.12,width+.12);
    c.fillStyle=ink(...mixed(colour,.93));c.fillRect(-length/2+.05,-width/2+.05,length-.1,width-.1);
    if(near&&length<6){
      c.fillStyle='rgba(18,26,32,.82)';
      c.fillRect(length*.10,-width*.40,length*.13,width*.8);c.fillRect(-length*.40,-width*.38,length*.10,width*.76);
      c.fillStyle='rgba(18,26,32,.55)';c.fillRect(-length*.28,-width*.46,length*.36,width*.92);
      c.fillStyle=ink(...mixed(colour,1.02));c.fillRect(-length*.28,-width*.36,length*.36,width*.72);
    }
    c.restore();
  }
}

// How strongly the drawing covers the photograph, from level 15 up. Seen from high above, the photograph is sharp enough
// and shows more than any map: there only what it cannot show (runways it leaves out, full car parks, Ulsan's streets
// without their old traffic) is drawn. Near the ground, where it blurs, the drawing takes over.
// Works the photograph hides (style 2 and 3) are drawn from any height.
const HIDDEN=new Set([SHAPE.asphalt,SHAPE.concrete,SHAPE.soil]);
const ALWAYS=new Set([SHAPE.basin,SHAPE.grass,SHAPE.apron,SHAPE.taxi,SHAPE.runway,SHAPE.stand]),FIRM=new Set([SHAPE.asphalt,SHAPE.bays,SHAPE.road,SHAPE.mark,SHAPE.cross,SHAPE.rail]);
const SOFT_COVER=[0,.35,.72,.92,.97],FIRM_COVER=[.8,.92,.97,1,1];
export function coverAt(kind,level,style=0){
  if(ALWAYS.has(kind)||(HIDDEN.has(kind)&&(style===2||style===3)))return 1;
  if(level<15)return 0;
  return (FIRM.has(kind)?FIRM_COVER:SOFT_COVER)[Math.min(4,level-15)];
}

// A small picture of the whole tile, drawn where it belongs.
function overTile(context,tile,picture,mode){
  const [mx,my]=tile.metres,[x,y]=[Math.floor((tile.longitude+180)/360*2**tile.zoom),Math.floor((1-Math.asinh(Math.tan(tile.latitude*Math.PI/180))/Math.PI)/2*2**tile.zoom)],
    b=squareBounds(x,y,tile.zoom),w=(b.east-b.west)*mx,h=(b.north-b.south)*my;
  picture.context.putImageData(picture.pixels,0,0);
  context.save();
  context.globalAlpha=1;context.globalCompositeOperation=mode;context.imageSmoothingEnabled=true;
  context.scale(1,-1);
  context.drawImage(picture.context.canvas,(b.west-tile.longitude)*mx,-(b.north-tile.latitude)*my,w,h);
  context.restore();
}
function clearCrowns(context,tile,picture){
  const {data}=picture.pixels;
  for(let i=0;i<tile.canopy.length;i++)data[i*4+3]=tile.canopy[i];
  overTile(context,tile,picture,'destination-out');
}

// Paints one square of the Web Mercator grid. False when nothing of it lies in the square.
export function paintSquare(context,tiles,{x,y,level,size},{stamps,season='summer',crowns=null}={}){
  const bounds=squareBounds(x,y,level),texel=(bounds.east-bounds.west)*metresAt((bounds.south+bounds.north)/2)[0]/size;
  let drawn=false;
  context.setTransform(1,0,0,1,0,0);
  context.globalAlpha=1;context.globalCompositeOperation='source-over';
  context.clearRect(0,0,size,size);
  // With middle sizes of the repeating pictures: far away their joints melt into the ground instead of making nets.
  context.imageSmoothingQuality='medium';
  for(const tile of tiles){
    const [mx,my]=tile.metres,west=(bounds.west-tile.longitude)*mx,east=(bounds.east-tile.longitude)*mx,
      south=(bounds.south-tile.latitude)*my,north=(bounds.north-tile.latitude)*my,view=[west,south,east,north];
    const groups=new Map();
    for(const shape of tile.shapes){
      if(shape.x1<west||shape.x0>east||shape.y1<south||shape.y0>north)continue;
      if(!groups.has(shape.kind))groups.set(shape.kind,[]);
      groups.get(shape.kind).push(shape);
    }
    const parked=tile.cars.count>0&&texel<2.2;
    if(!groups.size&&!parked)continue;
    context.setTransform(size/(east-west),0,0,-size/(north-south),-west*size/(east-west),north*size/(north-south));
    ontoSheet(tile.longitude);
    const painter=new Painter(context,stamps,season,texel);
    painter.unit=tile.unit;painter.view=view;painter.later=[];
    // Metres from a corner of the whole grid, near enough the same in neighbouring tiles.
    const n=2**tile.zoom,w=40075016.686/n*.7934;
    painter.phase=[((tile.longitude+180)/360*n)*w,-((1-Math.asinh(Math.tan(tile.latitude*Math.PI/180))/Math.PI)/2*n)*w].map(value=>value%50000);
    let trees=tile.canopy&&crowns&&!groups.has(SHAPE.grass);
    for(const kind of ORDER){
      // The crowns of the photograph's trees come back out of what lies on the ground below them.
      if(trees&&drawn&&!UNDER_TREES.has(kind)&&kind!==SHAPE.grass&&kind!==SHAPE.taxi&&kind!==SHAPE.apron){trees=false;clearCrowns(context,tile,crowns);}
      const list=groups.get(kind);
      if(!list)continue;
      const lay=(shape,draw)=>{
        const cover=tile.matched||(HIDDEN.has(kind)&&shape.style>=2)||FIRM.has(kind)||ALWAYS.has(kind)?coverAt(kind,level,shape.style):0;
        if(!cover)return;
        drawn=true;painter.alpha=context.globalAlpha=cover;draw(shape);
      };
      const hidden=kind===SHAPE.concrete?list.filter(shape=>shape.style===3):[];
      if(hidden.length){
        for(const shape of hidden)list.splice(list.indexOf(shape),1);
        lay(hidden[0],()=>painter.yards(hidden,tile.yard&&crowns&&(()=>{crowns.pixels.data.set(tile.yard);overTile(context,tile,crowns,'source-over');})));
      }
      if(kind===SHAPE.road)lay(list[0],()=>painter.roads(list));else if(kind===SHAPE.taxi)lay(list[0],()=>painter.taxiways(list));else for(const shape of list)lay(shape,item=>painter[kind]?.(item));
      if(kind===SHAPE.runway)for(const draw of painter.later.splice(0))draw();
    }
    if(trees&&drawn)clearCrowns(context,tile,crowns);
    for(const draw of painter.later)draw();
    context.globalAlpha=painter.alpha=1;
    if(parked&&level>=15)paintCars(painter,tile,view);
    if(drawn){
      context.globalCompositeOperation='source-atop';
      painter.stamp('stain',Math.max(58,texel*200),0,true,.75);
      if(texel<.35)painter.stamp('grain',15,0,true,.4);
      context.globalCompositeOperation='source-over';
    }
    drawn||=parked&&level>=15;
  }
  return drawn;
}

// Where nothing is painted a texel still has a colour, and the card blends it into its neighbours: give the empty
// ones the colour of the paint beside them, or every edge would wear a dark rim.
export function bleed(data,size){
  const pixels=new Uint32Array(data.buffer,data.byteOffset,size*size);
  let r=0,g=0,b=0,n=0;
  for(let i=0;i<pixels.length;i++){const p=pixels[i];if(p>>>24>127){r+=p&255;g+=p>>>8&255;b+=p>>>16&255;n++;}}
  const mean=n?(Math.round(b/n)<<16|Math.round(g/n)<<8|Math.round(r/n))>>>0:0x5a6e6e;
  let last=0,empty=true;
  for(let i=0;i<pixels.length;i++){
    const p=pixels[i];
    if(p>>>24){last=p;empty=false;continue;}
    const above=i>=size?pixels[i-size]:0,beside=i%size?last:0;
    last=0;
    pixels[i]=(beside>>>24?beside:above>>>24?above:mean)&0xffffff;
  }
  for(let i=pixels.length-1;i>=0;i--){
    const p=pixels[i];
    if(p>>>24)continue;
    const below=i+size<pixels.length?pixels[i+size]:0,beside=(i+1)%size?pixels[i+1]:0;
    if(beside>>>24)pixels[i]=beside&0xffffff;else if(below>>>24)pixels[i]=below&0xffffff;
  }
  return !empty;
}
export {SEASONS};

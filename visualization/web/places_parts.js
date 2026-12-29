// What stands round the vertiports (cars in the bays, goals, fences, masts, wires, pylons, cranes, greenhouses, parked
// airliners), put together from a handful of plain shapes. The tiles say only what stands where; what it looks like is
// here, so that a look can change without cutting the map again. Runs in places_worker.js.
import {CAR_PAINT,CAR_SIZE,TAU,THING,chance,turnOf} from './places_paint.js';

// One instance: metres from the anchor and range; cos and sin of the turn, pitch, time of arrival; size and taper;
// colour with material; four small numbers of the material's own.
export const STRIDE=14;
// Lattices and the lines hung high stand before the sky, which is laid behind everything that has a depth: they write it.
export const GROUPS=['box','tube','vault','lattice','line','wire','net','car','midCar','midVan','midBus','farCar'];
export const PHONE_GROUPS=['box','tube','vault','wire','net','farCar'];
const INSTEAD={lattice:'net',line:'wire'};
export const SHAPE_OF=Object.freeze({...INSTEAD});
export const MATERIAL=Object.freeze({matte:0,coach:7,metal:8,glass:9,lamp:10,film:11,bands:12,boxcar:13,cabin:14,tank:15,panel:16,wood:17,
  roadway:18,beacon:19,netting:20,lattice:21,wire:22});
const M=MATERIAL;
// Metres to which a thing is still worth drawing.
const RANGE={fence:900,mast:1500,goal:650,hoop:320,net:360,backstop:1300,lamp:520,bench:170,railmast:1300,railwire:560,pylon:6500,span:3200,
  chimney:7000,tank:6000,portcrane:6500,towercrane:4500,containers:4000,greenhouse:3600,deck:2500,pier:2500,boat:1500,pontoon:3000,airliner:6000,
  canopy:2600,play:420,gantry:1700,shelter:800,lights:7000,train:2600,tower:7000,cable:7000,hall:5200,stack:2600};
const rangeOf=Object.entries(THING).reduce((list,[name,kind])=>{list[kind]=RANGE[name]??0;return list;},[]);
const HORIZONTAL=-Math.PI/2;
const A=6378137,E2=6.69437999014e-3;
export function fixed(longitude,latitude,height){
  const l=longitude*Math.PI/180,p=latitude*Math.PI/180,s=Math.sin(p),c=Math.cos(p),n=A/Math.sqrt(1-E2*s*s);
  return [(n+height)*c*Math.cos(l),(n+height)*c*Math.sin(l),(n*(1-E2)+height)*s];
}

class Bag{
  constructor(){this.floats=new Float32Array(STRIDE*256);this.words=new Uint32Array(this.floats.buffer);this.count=0;}
  slot(){
    if((this.count+1)*STRIDE>this.floats.length){
      const grown=new Float32Array(this.floats.length*2);
      grown.set(this.floats);this.floats=grown;this.words=new Uint32Array(grown.buffer);
    }
    return this.count++*STRIDE;
  }
}
const packed=(r,g,b,w)=>(r&255|(g&255)<<8|(b&255)<<16|(w&255)<<24)>>>0;

class Builder{
  constructor(groups){this.bags=Object.fromEntries(groups.map(name=>[name,new Bag()]));}
  // The thing the next parts belong to: its place from the anchor, its turn and its reach.
  begin(tile,x,y,z,turn,range,birth){
    this.tile=tile;this.x=x;this.y=y;this.z=z;this.turn=turn;this.cos=Math.cos(turn);this.sin=Math.sin(turn);this.range=range;this.birth=birth;
  }
  // A part at x forward, y to the left and z up from the thing's foot.
  part(group,x,y,z,sx,sy,sz,colour,material=0,{yaw=0,pitch=0,taper=1,more=null}={}){
    const bag=this.bags[group]??this.bags[INSTEAD[group]];
    if(!bag)return;
    const k=bag.slot(),f=bag.floats,{east:e,north:n,up:u}=this.tile.axes,
      a=x*this.cos-y*this.sin,b=x*this.sin+y*this.cos;
    f[k]=this.x+e[0]*a+n[0]*b+u[0]*z;f[k+1]=this.y+e[1]*a+n[1]*b+u[1]*z;f[k+2]=this.z+n[2]*b+u[2]*z;f[k+3]=this.range;
    const turn=this.turn+yaw;
    f[k+4]=Math.cos(turn);f[k+5]=Math.sin(turn);f[k+6]=pitch;f[k+7]=this.birth;
    f[k+8]=sx;f[k+9]=sy;f[k+10]=sz;f[k+11]=taper;
    bag.words[k+12]=packed(colour[0],colour[1],colour[2],material);
    bag.words[k+13]=more?packed(more[0]??0,more[1]??0,more[2]??0,more[3]??0):0;
  }
  // A lamp seen from far away, by night only: never smaller than two pixels.
  light(x,y,z,colour=LAMPLIGHT,size=.45){if(this.night)this.part('box',x,y,z,size,size,size,colour,M.beacon);}
  // A wire from a point, `length` forward, `rise` up, hanging `sag` below its chord in the middle.
  // Before the sky a line needs a depth of its own; before the ground and water it must leave theirs, or the dark bed
  // below the painted water would show through it. So a line hung high is there twice, and each shows its half.
  wire(x,y,z,length,rise,sag,thick,colour,yaw=0,group='wire'){
    const twice=group!=='wire'&&this.bags[group];
    this.part('wire',x,y,z,length,thick,rise,colour,M.wire,{yaw,taper:sag,more:twice?[2]:null});
    if(twice)this.part(group,x,y,z,length,thick,rise,colour,M.wire,{yaw,taper:sag,more:[1]});
  }
}

// The bands along the trains of a line: main line blue, then the colours of the metropolitan lines, freight last.
const LIVERY=[[34,74,150],[0,146,72],[226,116,30],[30,140,200],[140,98,160],[180,108,44],[104,116,24],[214,40,104],[172,156,120],[96,176,146],
  [228,172,20],[186,30,56],[110,156,204],[216,128,20],[60,72,92],[150,54,44]];
const LAMPLIGHT=[255,232,196],SODIUM=[255,190,112],WARNING=[255,58,38];
const STEEL=[150,153,154],DARK=[62,66,70],WHITE=[232,232,228],CONCRETE=[176,173,166],WOOD=[150,112,78];
const mixTone=(c,by)=>c.map(v=>Math.max(0,Math.min(255,Math.round(v*by))));
const pick=(list,seed)=>list[Math.min(list.length-1,Math.floor(seed*list.length))];

function railing(b,length,height,rise,from,colour,cover,post,more){
  const slope=Math.atan2(rise,length);
  b.part('net',length/2,0,from+rise/2,length/Math.cos(slope),.05,height,colour,M.netting,{pitch:slope,more:[cover,post,...(more??[])]});
}

const MAKE={
  [THING.fence](b,t){
    const {a:length,b:height,rise,variant,seed}=t,slope=Math.atan2(rise,length);
    if(variant>1){
      // 2 the metal wall round a building site, 3 a low wall of concrete.
      const tone=variant===3?[178,175,167]:pick([[206,210,208],[122,150,134],[150,166,182],[196,190,176]],seed);
      b.part('box',length/2,0,rise/2-.2,length/Math.cos(slope),variant===3?.3:.12,height+.2,tone,variant===3?0:M.panel,{pitch:slope,more:[seed*255]});
    }else if(variant===1){
      railing(b,length,height,rise,0,height>12?[52,104,70]:[58,86,70],height>12?120:64,0);
      const posts=Math.max(1,Math.round(length/(height>12?14:7)));
      for(let k=0;k<=posts;k++)b.part('tube',length*k/posts,0,rise*k/posts,height>12?.6:.16,height>12?.6:.16,height,height>12?[88,112,96]:STEEL,M.metal,{taper:.7});
    }else railing(b,length,height,rise,0,[56,92,72],96,28);
  },
  [THING.mast](b,{a:h,variant}){
    if(variant===1){
      b.part('tube',0,0,0,.18,.18,h,[196,200,200],M.metal,{taper:.6});
      b.part('box',.35,0,h-.1,.6,1.5,.16,DARK,M.lamp,{more:[90]});
      return;
    }
    b.part('tube',0,0,0,.5,.5,h,[186,190,190],M.metal,{taper:.5});
    b.part('box',.1,0,h-1.5,.35,3.2,1.9,[92,98,102],M.lamp,{more:[170]});
    b.part('box',.3,0,h-1.75,.9,3.4,.12,STEEL,M.metal);
  },
  [THING.goal](b,{a:w,b:h}){
    const depth=w>6?2:1.1;
    for(const side of [-1,1]){
      b.part('box',0,side*w/2,0,.12,.12,h,WHITE);
      b.part('net',-depth/2,side*w/2,0,depth,.03,h*.92,WHITE,M.netting,{more:[58]});
    }
    b.part('box',0,0,h-.06,.12,w+.12,.12,WHITE);
    b.part('net',-depth*.6,0,0,.03,w,h*.96,WHITE,M.netting,{pitch:.35,more:[70]});
  },
  [THING.hoop](b,{a:h}){
    b.part('box',-.9,0,0,.2,.2,h+.3,DARK,M.metal);
    b.part('box',-.45,0,h+.05,1,.12,.12,DARK,M.metal);
    b.part('box',0,0,h-.15,.05,1.8,1.05,[238,238,236]);
    b.part('box',.28,0,h,.44,.44,.03,[206,84,40]);
  },
  [THING.net](b,{a:w,b:h}){
    b.part('net',0,0,0,w,.03,h,[40,44,46],M.netting,{more:[110]});
    b.part('box',0,0,h-.05,w,.05,.07,WHITE);
    for(const side of [-1,1])b.part('box',side*w/2,0,0,.09,.09,h+.05,DARK,M.metal);
  },
  [THING.backstop](b,{a:w,b:h}){
    for(const side of [-1,0,1]){
      const yaw=side*Math.PI/4,x=side?w*.27:0,y=side*(w/2+w*.27);
      b.part('net',x,-y,0,w*(side?.78:1),.04,h,[60,92,74],M.netting,{yaw:Math.PI/2+yaw,more:[86,30]});
    }
    for(const [x,y] of [[0,-.5],[0,.5],[.55,-1.05],[.55,1.05]])b.part('tube',w*x,w*y,0,.2,.2,h,STEEL,M.metal);
  },
  [THING.lamp](b,{a:h,b:arm,variant}){
    if(variant){
      b.part('tube',0,0,0,.24,.24,h,[132,137,139],M.metal,{taper:.55});
      b.part('box',arm/2,0,h-.08,arm,.1,.1,[132,137,139],M.metal,{pitch:.05});
      b.part('box',arm,0,h-.02,.85,.32,.14,[118,122,124],M.lamp,{more:[245]});
      b.light(arm,0,h-.06,LAMPLIGHT,.34);
      return;
    }
    b.part('tube',0,0,0,.14,.14,h,[72,78,80],M.metal,{taper:.7});
    b.part('tube',0,0,h,.62,.62,.12,[72,78,80],M.lamp,{more:[235]});
    b.light(0,0,h-.04,LAMPLIGHT,.30);
  },
  // A row of lights of an airfield, one every so many metres. A pilot sees the runway from far off, the taxiways do not
  // shine that far.
  [THING.lights](b,{a:length,b:gap,rise,variant}){
    if(variant&&gap>10)b.range*=.4;
    const colour=[[255,244,214],[92,140,255],[96,255,150]][variant]??WHITE;
    for(let x=0;x<length-gap*.4;x+=gap)b.part('box',x,0,rise*x/length,.35,.35,.35,colour,M.beacon);
  },
  [THING.bench](b,{a:w,variant}){
    b.part('box',0,0,.4,.44,w,.07,WOOD,M.wood);
    for(const side of [-1,1])b.part('box',0,side*(w/2-.25),0,.36,.07,.4,DARK,M.metal);
    if(!variant)b.part('box',-.24,0,.5,.05,w,.4,WOOD,M.wood,{pitch:.18});
  },
  [THING.railmast](b,{a:h,b:arm}){
    b.part('box',0,0,0,.26,.22,h,[142,146,148],M.metal);
    b.part('box',arm/2,0,h-1.7,arm,.07,.07,[142,146,148],M.metal,{pitch:.17});
    b.part('box',arm/2,0,h-2.2,arm,.06,.06,[142,146,148],M.metal);
  },
  [THING.railwire](b,{a:length,b:h,rise}){
    b.wire(0,0,h,length,rise,.05,.02,[70,62,56]);
    b.wire(0,0,h+1.05,length,rise,.72,.02,[70,62,56]);
  },
  [THING.pylon](b,{a:h,b:arm,seed}){
    const base=h*.17,tall=h>60,tone=tall&&seed<.5?[206,70,52]:[176,180,182];
    b.part('lattice',0,0,0,base,base,h*.6,tone,M.lattice,{taper:.32,more:[200,tall&&seed<.5?6:0]});
    b.part('lattice',0,0,h*.6,base*.32,base*.32,h*.4,tone,M.lattice,{taper:.35,more:[230,tall&&seed<.5?4:0]});
    [[.62,1],[.765,.86],[.9,.72]].forEach(([at,share])=>{
      for(const side of [-1,1]){
        b.part('lattice',0,0,h*at,.9,h*.035,arm*share,tone,M.lattice,{yaw:side*Math.PI/2,pitch:HORIZONTAL,taper:.12,more:[210]});
        b.part('tube',0,side*arm*share*.97,h*at-h*.034,.22,.22,h*.034,[96,84,76],M.metal);
      }
    });
  },
  [THING.span](b,{a:length,b:h,rise}){
    const arm=h*.27,sag=Math.min(18,length*.032);
    for(const [at,share] of [[.62,1],[.765,.86],[.9,.72]])for(const side of [-1,1])
      b.wire(0,side*arm*share*.97,h*at-h*.034,length,rise,sag,.045,[84,88,92],0,'line');
    b.wire(0,0,h,length,rise,sag*.8,.03,[84,88,92],0,'line');
  },
  [THING.chimney](b,{a:h,b:d,variant}){
    const striped=variant!==1;
    b.part('tube',0,0,0,d,d,h,striped?[214,72,54]:CONCRETE,striped?M.bands:M.matte,{taper:.62,more:[variant===0?9:7,variant===0?255:110]});
    b.part('tube',0,0,h,d*.66,d*.66,Math.min(2,h*.02),DARK);
    // Red lights round the mouth of a tall one, and half way up a very tall one.
    if(b.night&&h>40)for(const [z,r] of h>85?[[h-1,.33],[h*.5,.42]]:[[h-1,.33]])for(let k=0;k<3;k++)b.light(Math.cos(k*TAU/3)*d*r,Math.sin(k*TAU/3)*d*r,z,WARNING,.9);
  },
  [THING.tank](b,{a:h,b:d,variant}){
    const tone=[[226,226,220],[206,214,206],[214,206,188],[192,198,202]][variant&3];
    b.part('tube',0,0,0,d,d,h,tone,M.tank);
    b.part('tube',0,0,h,d*1.01,d*1.01,Math.max(.4,d*.07),tone.map(v=>v-8),M.tank,{taper:.06});
    b.part('box',d*.505,0,h*.5,.9,d*.52,.22,STEEL,M.metal,{yaw:.0,pitch:0});
    if(b.night)for(let k=0,n=d>28?3:1;k<n;k++)b.light(Math.cos(k*TAU/n)*(d*.5+.4),Math.sin(k*TAU/n)*(d*.5+.4),h+1.2,SODIUM);
  },
  [THING.portcrane](b,{a:h,seed}){
    const tone=pick([[62,104,160],[206,96,48],[196,62,50],[90,130,120]],seed),leg=h*.55,gauge=h*.45,wide=h*.34;
    for(const x of [0,-gauge])for(const y of [-wide/2,wide/2])b.part('box',x,y,0,1.5,1.5,leg,tone);
    for(const x of [0,-gauge])b.part('box',x,0,leg*.45,1.2,wide,1.3,tone);
    for(const y of [-wide/2,wide/2])b.part('box',-gauge/2,y,leg*.97,gauge,1.1,1.5,tone);
    for(const y of [-2.2,2.2])b.part('box',h*.18,y,leg+1.4,h*1.45,.9,1.9,tone);
    b.part('box',-gauge*.7,0,leg+3.3,9,6,4.4,[214,214,208]);
    for(const y of [-2.2,2.2]){b.part('box',0,y,leg+3,1,1,h*.42,tone,0,{pitch:.12});b.wire(0,y,leg+h*.42+2,h*.86,-h*.42,0,.2,tone);}
    b.wire(-1,0,leg+h*.42+2,gauge,-h*.42,0,.2,tone,Math.PI);
    if(b.night){b.light(0,0,leg+h*.42+3,WARNING,.9);for(let x=-h*.4;x<h*.88;x+=h*.16)b.light(x,x>0?2.8:-2.8,leg+.8,LAMPLIGHT,.7);}
  },
  [THING.towercrane](b,{a:h,b:boom,seed}){
    const tone=pick([[218,166,44],[218,166,44],[206,74,48],[222,222,214]],seed);
    b.part('lattice',0,0,0,2,2,h,tone,M.lattice,{more:[225]});
    b.part('box',0,0,h,2.6,2.6,1.4,tone);b.part('box',1.6,1.5,h-1.6,1.6,1.4,2.2,[208,214,216],M.glass);
    b.part('lattice',0,0,h+1.4,1.6,1.6,7.5,tone,M.lattice,{taper:.25,more:[235]});
    b.part('lattice',1,0,h+2,1.5,1.4,boom,tone,M.lattice,{pitch:HORIZONTAL,more:[205],taper:.75});
    b.part('lattice',-1,0,h+2,1.2,1.5,15,tone,M.lattice,{yaw:Math.PI,pitch:HORIZONTAL,more:[220]});
    b.part('box',-13.5,0,h-.6,3.4,1.8,3,CONCRETE);
    b.wire(0,0,h+8.8,boom*.72,-6.4,0,.07,DARK,0,'line');b.wire(0,0,h+8.8,13.5,-6.6,0,.07,DARK,Math.PI,'line');
    const hook=boom*(.35+.5*seed);
    b.wire(hook,0,h+1.6,.02,-h*.55-1.6,0,.05,DARK,0,'line');b.part('box',hook,0,h*.45-1,.7,.5,1,[200,150,40]);
    if(b.night){b.light(0,0,h+9,WARNING,.7);b.light(boom,0,h+2.6,WARNING,.7);b.light(1.2,0,h*.8,LAMPLIGHT,.8);}
  },
  [THING.greenhouse](b,{a:length,b:width,seed}){
    b.part('vault',0,0,-.15,length,width,Math.min(4.2,width*.46),seed<.86?[222,228,226]:[150,160,158],M.film,{more:[seed*255]});
  },
  [THING.containers](b,{a:length,b:rows,variant,seed}){
    const tones=[[172,62,46],[44,88,140],[204,134,48],[86,124,92],[206,206,200],[120,54,58],[60,132,156]];
    for(let r=0;r<rows;r++)for(let k=0,n=Math.floor(length/12.6);k<n;k++){
      const high=1+Math.floor(chance(seed*1e6,r,k)*(3+variant));
      for(let z=0;z<high;z++)b.part('box',(k+.5-n/2)*12.6,(r-rows/2)*2.6,z*2.6,12.19,2.44,2.55,pick(tones,chance(seed*1e6+z,r,k+99)),M.boxcar);
    }
  },
  // A stretch of bridge: 0 concrete, 1 wood, 2 a road, 3 a railway; 4 more when a road's traffic runs both ways or a track
  // lies to the left, 8 more with a track to the right.
  [THING.deck](b,{a:length,b:width,rise,variant}){
    const look=variant&3,road=look===2,slope=Math.atan2(rise,length),along=length/Math.cos(slope)+.5,thick=road?1.4:.5,z=rise/2;
    if(look===3){
      const lie=(y,up,w,h,colour,material=0)=>b.part('box',length/2,y,z+up,along,w,h,colour,material,{pitch:slope});
      lie(0,-1.7,width,1.7,CONCRETE);lie(0,0,width-1.5,.32,[122,114,104]);
      for(const side of [-1,1]){
        if(!(variant&(side>0?4:8)))lie(side*(width/2-.15),0,.3,1.05,[188,186,180]);
        lie(side*.75,.32,.11,.17,[104,84,70],M.metal);
      }
      return;
    }
    b.part('box',length/2,0,z-thick,along,width,thick,road?[112,112,111]:look===1?[156,126,96]:[170,167,160],road?M.roadway:look===1?M.wood:0,{pitch:slope,more:[variant>3?255:0]});
    for(const side of [-1,1]){
      b.part('box',length/2,side*(width/2-.13),z,along,.26,road?.5:.14,[186,184,178],0,{pitch:slope});
      b.part('net',length/2,side*(width/2-.13),z+(road?.5:.1),along,.05,road?.6:1.1,look===1?[120,96,74]:STEEL,M.netting,{pitch:slope,more:[84,20]});
    }
    // Evenly over the seams between the pieces, now on one side and now on the other.
    if(b.night&&road)for(let k=0,n=Math.max(1,Math.round(length/20));k<n;k++)b.light((k+.5)*length/n,(k&1?-1:1)*(width/2-1),rise*(k+.5)/n+8.6,LAMPLIGHT,.6);
  },
  [THING.pier](b,{a:h,b:w,variant}){b.part('box',0,0,-h,variant?1.5:.7,w,h,CONCRETE);},
  // A tower a bridge hangs from: two legs that lean together and the beams between them.
  [THING.tower](b,{a:h,b:w}){
    const tone=[206,206,200],foot=Math.max(5,h*.042),wide=k=>w*(1-.14*k);
    b.part('box',0,0,-6,foot*2.1,w+foot*2.6,8.5,CONCRETE);
    for(const side of [-1,1])for(let k=0;k<4;k++){
      const y=side*(wide(k/4)+foot)/2;
      b.part('box',0,y,h*k/4,foot*(1.25-.09*k),foot*(1-.07*k),h/4+.2,tone,0,{taper:.94});
    }
    for(const [at,tall] of [[.36,.034],[.66,.028],[.955,.036]])b.part('box',0,0,h*at,foot*.8,wide(at)+foot,h*tall,tone);
    if(b.night)for(const at of [.5,1])for(const side of [-1,1])b.light(0,side*(wide(at)+foot)/2,h*at+.6,WARNING,1);
  },
  // What a bridge hangs from: 0 the cables from tower to tower with their hangers, 1 those from a tower down to the deck.
  [THING.cable](b,{a:length,b:w,rise,variant}){
    const sag=variant?length*.012:length/9.5,tone=[218,220,216];
    for(const side of [-1,1]){
      b.wire(0,side*w/2,0,length,rise,sag,.62,tone,0,'line');
      if(!variant)for(let x=22,step=length/Math.max(8,Math.round(length/23));x<length-20;x+=step){
        const u=x/length,cable=rise*u-4*sag*u*(1-u),deck=rise*u-sag-4;
        b.wire(x,side*w/2,cable,.02,deck-cable,0,.13,tone,0,'line');b.light(x,side*w/2,cable+.4,[196,220,255]);
      }
    }
  },
  // A hall of a works: a roof of several bays, doors, and what lets the air out along the ridges.
  [THING.hall](b,{a:l,b:w,rise:h,variant,seed}){
    const own=chance(seed*1e6,3),wall=pick([[198,202,202],[176,188,194],[208,206,196],[156,170,178],[186,180,170],[214,216,214]],seed),
      roof=pick([[62,108,152],[62,108,152],[104,126,140],[162,168,169],[84,132,124],[132,140,146],[150,157,160]],own),bays=Math.max(1,Math.min(9,Math.round(w/(variant?46:27))));
    b.part('box',0,0,-1.2,l,w,h+1.2,wall,M.panel,{more:[seed*255]});
    for(let k=0;k<bays;k++){
      const y=((k+.5)/bays-.5)*w,wide=w/bays,rise_=Math.min(4.6,wide*.115);
      b.part('vault',0,y,h-.05,l+.5,wide+.2,rise_,roof,M.panel,{more:[(seed*255+k*37)%255,own<.4?0:255]});
      if(own>.32&&l>34)b.part('box',0,y,h+rise_-.3,l*.86,Math.min(2.6,wide*.1),1.1,mixTone(roof,.9),M.metal);
    }
    const doors=Math.max(1,Math.min(bays,4));
    for(const side of [-1,1])for(let k=0;k<doors;k++)b.part('box',side*(l/2+.04),((k+.5)/doors-.5)*w,-.3,.12,Math.min(9,w/doors*.42),Math.min(7,h*.6),[108,118,126],M.metal);
    // Lamps over the doors, and along the walls where trucks go by.
    if(b.night)for(const side of [-1,1]){
      for(let k=0;k<doors;k++)b.light(side*(l/2+.5),((k+.5)/doors-.5)*w,Math.min(8.4,h*.76),LAMPLIGHT);
      for(let k=0,n=Math.floor(l/(b.sparing?88:44));k<n;k++)if(chance(seed*1e6,k,side+7)<.8)b.light(((k+.5)/n-.5)*l,side*(w/2+.5),h*.72,SODIUM);
    }
  },
  // What lies about in the yard of a works: 0 plates and beams, 1 pipes, 2 sections of ships, 3 pipes on frames with columns,
  // 4 the gantries, switches and transformer of a substation.
  [THING.stack](b,{a:l,b:w,variant,seed}){
    const at=(i,j=0)=>chance(seed*1e6,i,j),rust=[[132,92,72],[116,104,98],[148,128,112],[104,108,112]];
    if(variant===0)for(let k=0,n=Math.max(2,Math.floor(l/9));k<n;k++)for(let r=0,m=Math.max(1,Math.floor(w/4));r<m;r++){
      if(at(k,r)<.75)b.part('box',((k+.5)/n-.5)*l,((r+.5)/m-.5)*w,0,7.6,2.7,.3+1.5*at(k,r+20),pick(rust,at(k,r+40)));
    }
    else if(variant===1)for(let r=0,m=Math.max(2,Math.floor(w/2.2));r<m;r++)for(let z=0;z<1+at(r)*3;z++)
      b.part('tube',-l*.46,((r+.5+(z&1)*.5)/m-.5)*w,1+z*1.7,1.9,1.9,l*.92,pick(rust,at(r,1)),M.metal,{pitch:HORIZONTAL});
    else if(variant===2){
      // Blocks of hulls on their stands, in rows as they come out of the paint shop: low bottoms, high sides, decks with ribs.
      const n=Math.max(1,Math.floor(l/18)),m=w>25?2:1,deep=w/m-3.5;
      for(let k=0;k<n;k++)for(let r=0;r<m;r++){
        const own=at(k,r+3);
        if(own>.82)continue;
        const tone=pick([[124,66,54],[118,70,60],[140,144,146],[128,64,52],[170,170,164],[112,74,64]],at(k,r+1)),x=((k+.5)/n-.5)*l,y=((r+.5)/m-.5)*w,
          long=11+4.5*at(k,r+5),wide=deep*(.74+.26*at(k,r+7)),h=own<.34?2.4+1.2*at(k,r+9):own<.6?7+4*at(k,r+9):4.2+2*at(k,r+9),shade=mixTone(tone,.86);
        if(own<.6||own>.74)b.part('box',x,y,1.1,long,wide,h,tone,M.boxcar);
        else b.part('vault',x,y,1.1,long,wide,h*1.2,tone,M.metal);
        if(own<.34||own>.74)for(let z=0;z<4;z++)b.part('box',x+((z+.5)/4-.5)*long,y,h+1.1,.35,wide*.96,.9,shade);
        else if(own<.6){b.part('box',x,y-wide*.44,h+1.1,long*.98,.4,1.3,shade);b.part('box',x,y+wide*.44,h+1.1,long*.98,.4,1.3,shade);}
        for(const i of [-.36,.36])for(const j of [-.34,.34])b.part('box',x+i*long,y+j*wide,0,1,1,1.15,[92,96,98]);
        if((k+r)%2)b.light(x,y+wide*.52,h+4.5,LAMPLIGHT,.7);
      }
    }
    else if(variant===4){
      // A bay of a substation: gantries with the wires between them, a row of switches, a transformer at the end.
      const n=Math.max(2,Math.round(l/15)),h=l>40?17:11.5,grey=[158,164,166],rod=[124,84,66];
      for(let k=0;k<=n;k++){
        const x=(k/n-.5)*(l-2);
        for(const side of [-1,1])b.part('lattice',x,side*w*.47,0,.9,.9,h,grey,M.lattice,{taper:.8,more:[210]});
        b.part('lattice',x,-w*.47,h-.5,.9,.9,w*.94,grey,M.lattice,{yaw:Math.PI/2,pitch:HORIZONTAL,more:[215]});
        b.light(x,w*.47,h*.6,LAMPLIGHT);
        if(k<n)for(const y of [-.3,0,.3])b.wire(x,y*w,h-1.3,(l-2)/n,0,1.1,.05,[70,72,74],0,'line');
        if(k<n)for(const y of [-.3,0,.3])for(const u of [.28,.62]){
          const at_=x+(l-2)/n*u;
          b.part('box',at_,y*w,0,.5,.5,2.6,grey,M.metal);b.part('tube',at_,y*w,2.6,.42,.42,2.5,rod);
        }
      }
      if(at(2)<.62){
        b.part('box',l*.36,0,0,7.4,4.2,4.6,[120,130,128],M.panel);b.part('box',l*.36,3.2,.6,6,1.2,3.4,[104,114,112],M.boxcar);
        for(const y of [-1.2,0,1.2])b.part('tube',l*.36,y,4.6,.4,.4,2.6,rod);
      }
    }
    else{
      for(let k=0,n=Math.max(2,Math.round(l/9));k<=n;k++)for(const side of [-1,1])b.part('box',(k/n-.5)*l,side*2.6,0,.35,.35,8.2,[120,128,130],M.metal);
      for(const z of [4.6,7.9])b.part('box',0,0,z,l,5.4,.25,[120,128,130],M.metal);
      if(b.night)for(let x=-l*.46,s=1;x<l*.5;x+=8,s=-s)b.light(x,s*2.9,s>0?4.2:7.4,s>0?SODIUM:LAMPLIGHT);
      for(let r=0;r<7;r++)b.part('tube',-l/2,(r-3)*.74,(r&1?5.2:8.5),.52,.52,l,pick([[186,190,190],[206,206,198],[150,158,160],[196,160,96]],at(r)),M.metal,{pitch:HORIZONTAL});
      for(let k=0,n=2+Math.floor(at(9)*4);k<n;k++){
        const h=14+34*at(k,10),d=2.2+3.4*at(k,11),x=((k+.5)/n-.5)*l*.9,y=(at(k,12)<.5?-1:1)*(6+w*.22*at(k,13));
        b.part('tube',x,y,0,d,d,h,pick([[204,206,204],[190,194,196],[214,212,204]],at(k,14)),M.metal);b.part('tube',x,y,h,d,d,d*.3,[176,180,182],M.metal,{taper:.3});
        for(let z=.35;z<1;z+=.3)b.part('box',x,y,h*z,d+1.1,d+1.1,.14,[128,134,136],M.metal);
        // The platforms of a column are lit all night, one above the other.
        if(b.night){
          for(let z=.35,s=1;z<1;z+=b.sparing?.3:.15,s=-s)if(at(k,z*40+90)<.68)b.light(x+s*(d*.5+.7),y+(at(k,15)-.5)*d,h*z+2.1,at(k,z*20)<.6?LAMPLIGHT:SODIUM);
          if(h>36)b.light(x,y,h+d*.3+.8,WARNING,.7);
        }
      }
    }
  },
  [THING.boat](b,{a:l,b:w,variant,seed}){
    const hull=pick([[236,236,232],[236,236,232],[70,104,150],[196,204,206]],seed);
    b.part('box',-l*.08,0,-.2,l*.7,w*.8,1.3,hull,0,{taper:1.12});
    b.part('box',l*.34,0,-.1,l*.24,w*.5,1.25,hull,0,{taper:1.35});
    b.part('box',-l*.1,0,1.05,l*.34,w*.62,1.1,[214,220,222],M.glass,{taper:.86});
    b.part('box',-l*.1,0,2.1,l*.36,w*.62,.1,WHITE);
  },
  [THING.pontoon](b,{a:l,b:w,variant,seed}){
    b.part('box',0,0,-.8,l,w,1.5,[158,154,146]);
    if(variant!==1||w<9)return;
    const inner=[l*.82,w*.76];
    b.part('box',0,0,.7,inner[0],inner[1],3.4,[206,212,212],M.glass);
    b.part('box',0,0,4.1,inner[0]*1.04,inner[1]*1.08,.4,[226,224,216]);
    if(seed<.7){b.part('box',-l*.08,0,4.5,inner[0]*.62,inner[1]*.8,3.1,[206,212,212],M.glass);b.part('box',-l*.08,0,7.6,inner[0]*.67,inner[1]*.88,.35,[226,224,216]);}
  },
  [THING.airliner](b,{variant,seed}){
    const s=variant?1.72:1,d=variant?5.9:3.95,l=variant?63:37.6,span=variant?60:34.5,belly=variant?2.4:1.75,mid=belly+d/2;
    const white=[238,239,239],tail=pick([[44,92,158],[60,150,178],[196,54,54],[64,72,92],[222,132,52],[70,132,92]],seed),
      hull=seed>.78?[166,206,224]:white;
    const lying=(x,z,from,length,tone,taper,material=M.matte,pitch=HORIZONTAL)=>b.part('tube',x,0,z,from,from,length,tone,material,{pitch,taper});
    lying(-l*.30,mid,d,l*.68,hull,1,M.cabin);
    lying(l*.38,mid,d,l*.075,hull,.62);lying(l*.455,mid-.12*d,d*.62,l*.045,hull,.2);
    lying(-l*.30,mid,d,l*.2,hull,.22,M.matte,-Math.PI/2+Math.PI+.045);
    b.part('box',l*.425,0,mid+d*.12,1.2,d*.5,.8,DARK,M.glass);
    for(const side of [-1,1]){
      b.part('box',l*.035,side*d*.3,belly+d*.26,.9*s,l*.165,span*.53,[206,210,212],M.metal,{yaw:side*(Math.PI/2+.47),pitch:HORIZONTAL+.09,taper:.26});
      b.part('box',-l*.43,side*d*.12,mid+d*.18,.5*s,l*.085,span*.185,[206,210,212],M.metal,{yaw:side*(Math.PI/2+.5),pitch:HORIZONTAL+.08,taper:.4});
      b.part('tube',l*.10,side*span*.17,belly*.42,2.1*s,2.1*s,3.6*s,hull,M.matte,{yaw:Math.PI,pitch:HORIZONTAL,taper:.72});
      b.part('tube',l*.10,side*span*.17,belly*.42,1.75*s,1.75*s,.06,DARK,M.matte,{pitch:HORIZONTAL});
      b.part('box',-l*.03,side*d*.95,0,.9*s,.5*s,belly+.4,DARK);
    }
    b.part('box',l*.34,0,0,.6*s,.35*s,belly+.3,DARK);
    b.part('box',-l*.415,0,mid+d*.36,l*.13,.42*s,l*.155,tail,M.matte,{pitch:.62,taper:.42});
  },
  [THING.canopy](b,{a:l,b:w}){
    b.part('box',0,0,4.1,l,w,.28,[186,190,190],M.metal);
    for(let k=0,n=Math.max(2,Math.round(l/12));k<n;k++)b.part('box',((k+.5)/n-.5)*l,0,0,.3,.3,4.1,[150,154,156],M.metal);
  },
  [THING.play](b,{variant,seed}){
    const tones=[[206,74,56],[226,168,52],[62,128,176],[92,150,88]],c=k=>tones[(Math.floor(seed*4)+k)%4];
    for(const [x,y] of [[-1,-1],[-1,1],[1,-1],[1,1]])b.part('box',x,y,0,.14,.14,3,c(0));
    b.part('box',0,0,1.4,2.2,2.2,.12,c(1));b.part('box',0,0,2.9,2.6,2.6,1,c(2),0,{taper:.05});
    b.part('box',2.4,0,.1,3.2,.6,.1,c(1),0,{pitch:-.45});
    for(const y of [-1.6,1.6])b.part('box',-4,y,0,.1,.1,2.3,c(3));
    b.part('box',-4,0,2.25,.1,3.3,.1,c(3));
    if(variant)b.part('tube',0,5,0,2.4,2.4,.5,c(0),0,{taper:.9});
  },
  [THING.gantry](b,{a:w,b:h,seed}){
    for(const side of [-1,1])b.part('box',0,side*w/2,0,.45,.45,h,[150,154,156],M.metal);
    b.part('box',0,0,h-.3,.5,w,.6,[150,154,156],M.metal);
    b.part('box',-.4,-w*.2,h-1.1,.15,w*.34,2.5,[38,98,74]);
    if(seed<.7)b.part('box',-.4,w*.22,h-1.1,.15,w*.28,2.5,[38,98,74]);
  },
  // One car of a train on its rails: 0 a metro car, 1 the one with the cab, 2 a car of an express, 3 its power car,
  // 4 a tank wagon, 5 a hopper, 6 a flat wagon with containers, 7 a locomotive. The line's colour is in the upper half.
  [THING.train](b,{a:l,b:w,variant,seed}){
    const kind=variant&7,band=LIVERY[variant>>4&15],fast=kind===2||kind===3,base=1.05,near=[62,62,64];
    if(kind<4){
      const h=fast?2.75:2.85,body=fast?[226,229,231]:[176,180,184],cab=kind===3?5.4:kind===1?1.5:0;
      b.part('box',-cab/2,0,base,l-cab,w,h-.35,body,M.coach,{more:[...band,fast?2:1]});
      b.part('box',-cab/2,0,base+h-.35,l-cab,w*.94,.4,mixTone(body,.86),M.metal,{taper:.8});
      if(cab){
        b.part('box',l/2-cab/2,0,base,cab,w*.98,(h-.35)*(fast?.62:1),fast?band:body,fast?M.metal:M.coach,{taper:fast?.72:.94,more:[...band,3]});
        if(fast)b.part('box',l/2-cab*.72,0,base+(h-.35)*.6,cab*.62,w*.72,h*.32,[40,46,52],M.glass,{taper:.6});
        else b.part('box',l/2-.35,0,base+1.1,.72,w*.86,1.05,[40,46,52],M.glass);
      }
      for(const x of [-.27,.27])b.part('box',x*l,0,base+h-.02,l*.17,w*.56,.32,mixTone(body,.74),M.metal);
      b.part('box',0,0,.32,l*.86,w*.72,base-.3,near);
      return;
    }
    b.part('box',0,0,.75,l*.97,w*.86,.42,near);
    for(const x of [-.34,.34])b.part('box',x*l,0,0,2.6,w*.66,.8,near);
    if(kind===4){
      const d=w*.92,tone=pick([[74,78,84],[206,208,204],[58,62,70]],seed);
      b.part('tube',-l*.46,0,1.15+d/2,d,d,l*.92,tone,M.metal,{pitch:HORIZONTAL});b.part('box',0,0,1.1+d,1.4,.9,.35,tone,M.metal);
    }else if(kind===5){
      b.part('box',0,0,1.1,l*.94,w*.94,2.5,pick([[112,118,120],[92,104,112],[134,120,104]],seed),M.boxcar,{taper:.96});
    }else if(kind===6){
      if(seed<.86)for(const x of seed<.4?[0]:[-l*.23,l*.23])b.part('box',x,0,1.17,seed<.4?12.19:6.06,2.44,2.6,pick([[172,62,46],[44,88,140],[204,134,48],[86,124,92],[206,206,200]],chance(seed*1e6,x|0)),M.boxcar);
    }else{
      b.part('box',-.4,0,1.1,l*.8,w*.92,2.7,band,M.boxcar,{taper:.96});
      b.part('box',l*.36,0,1.1,l*.17,w*.96,3,mixTone(band,1.15),M.metal,{taper:.86});b.part('box',l*.405,0,2.7,l*.09,w*.8,.9,[40,46,52],M.glass);
    }
  },
  [THING.shelter](b,{a:l}){
    b.part('box',-.6,0,0,.15,l,2.2,[118,140,126]);b.part('box',.2,0,2.2,2.1,l+.4,.14,[92,116,104],M.metal);
    b.part('box',-.2,0,.4,.4,l-1,.08,WOOD,M.wood);
  },
};

function axesOf(tile){
  if(tile.axes)return;
  const l=tile.longitude*Math.PI/180,p=tile.latitude*Math.PI/180;
  tile.axes={east:[-Math.sin(l),Math.cos(l),0],north:[-Math.sin(p)*Math.cos(l),-Math.sin(p)*Math.sin(l),Math.cos(p)],
    up:[Math.cos(p)*Math.cos(l),Math.cos(p)*Math.sin(l),Math.sin(p)]};
}
// Every place of a tile once, as metres on the tile's plane and as metres from its centre in the Earth's own frame.
function placed(tile,list,step,unitXY,unitZ,offset){
  axesOf(tile);
  const {count,at}=list,v=tile.view,[mx,my]=tile.metres,out=new Float32Array(count*3),centre=tile.centre??=fixed(tile.longitude,tile.latitude,tile.level);
  for(let i=0;i<count;i++){
    const k=at+i*step+offset,p=fixed(tile.longitude+v.getInt16(k,true)*unitXY/mx,tile.latitude+v.getInt16(k+2,true)*unitXY/my,tile.level+v.getInt16(k+4,true)*unitZ);
    out[i*3]=p[0]-centre[0];out[i*3+1]=p[1]-centre[1];out[i*3+2]=p[2]-centre[2];
  }
  return out;
}

export const REACH=Object.freeze({
  desktop:{share:1,near:75,mid:260,cars:1100,small:1700,wide:7000},
  handheld:{share:.42,near:0,mid:0,cars:420,small:700,wide:3200},
});

// Everything within its own range of the eye, whichever way the eye looks: a second picture from another camera beside
// it (the cockpit's) finds the same things in place.
export function gather(tiles,eye,{handheld=false,spare=60,night=false}={}){
  const reach=handheld?REACH.handheld:REACH.desktop,b=new Builder(handheld?PHONE_GROUPS:GROUPS),anchor=fixed(eye.longitude,eye.latitude,eye.height);
  b.night=night;b.sparing=handheld;
  for(const tile of tiles){
    const wide=tile.zoom<15,limit=wide?reach.wide:Math.max(reach.small,reach.cars);
    axesOf(tile);
    const half=20037508/2**tile.zoom*.8,centre=tile.centre??=fixed(tile.longitude,tile.latitude,tile.level),
      ox=centre[0]-anchor[0],oy=centre[1]-anchor[1],oz=centre[2]-anchor[2];
    if(Math.hypot(ox,oy,oz)>limit+half*1.42)continue;
    const v=tile.view,birth=tile.birth??0;
    if(tile.things.count){
      const at=tile.thingPlaces??=placed(tile,tile.things,16,tile.unit,1/16,2);
      for(let i=0;i<tile.things.count;i++){
        const k=tile.things.at+i*16,kind=v.getUint8(k),range=rangeOf[kind]*reach.share,x=ox+at[i*3],y=oy+at[i*3+1],z=oz+at[i*3+2],far=range+spare;
        if(!range||x*x+y*y+z*z>far*far||kind===THING.lights&&!night)continue;
        const make=MAKE[kind];
        if(!make)continue;
        const px=v.getInt16(k+2,true),py=v.getInt16(k+4,true);
        b.begin(tile,x,y,z,turnOf(v.getUint16(k+8,true)),range,birth);
        make(b,{variant:v.getUint8(k+1),a:v.getUint16(k+10,true)/32,b:v.getUint16(k+12,true)/32,rise:v.getInt16(k+14,true)/16,seed:chance(px,py,kind)});
      }
    }
    if(tile.cars.count){
      const at=tile.carPlaces??=placed(tile,tile.cars,8,1/32,1/32,0),most=reach.cars+spare;
      for(let i=0;i<tile.cars.count;i++){
        const x=ox+at[i*3],y=oy+at[i*3+1],z=oz+at[i*3+2],d=Math.sqrt(x*x+y*y+z*z);
        if(d>most)continue;
        const k=tile.cars.at+i*8,look=v.getUint8(k+7),body=look>>4&3,hex=CAR_PAINT[look&15],colour=[hex>>16&255,hex>>8&255,hex&255],[length,width]=CAR_SIZE[body];
        b.begin(tile,x,y,z,v.getUint8(k+6)/256*TAU,reach.cars,birth);
        const van=body===1&&(look&15)%3===0,group=body===3?(d<reach.mid*2?'midBus':'farCar'):van?(d<reach.mid?'midVan':'farCar'):d<reach.near?'car':d<reach.mid?'midCar':'farCar';
        if(group==='farCar')b.part('farCar',0,0,0,length,width,body===3?3.1:body===1?1.78:1.46,colour,1);
        else if(group==='midBus')b.part(group,0,0,0,1,1,1,colour,1);
        else if(group==='midVan')b.part(group,0,0,0,1,1,1,colour,1);
        else b.part(group,0,0,0,length/4.54,width/1.82,body===1?1.16:body===2?1.03:1,colour,1);
      }
    }
  }
  const groups={},transfer=[];
  for(const [name,bag] of Object.entries(b.bags)){
    if(!bag.count)continue;
    const data=bag.floats.slice(0,bag.count*STRIDE);
    groups[name]={count:bag.count,data};transfer.push(data.buffer);
  }
  return {anchor,groups,transfer};
}

// The unit shapes: eight floats a corner, x y z and a spare, then the normal with -1 (a car's template has its own
// colour and material there instead).
function shapeOf(faces){
  const vertices=[],indices=[];
  for(const {corners,normals} of faces){
    const first=vertices.length/8;
    corners.forEach((p,i)=>{const n=normals[i]??normals[0];vertices.push(p[0],p[1],p[2],0,n[0],n[1],n[2],-1);});
    for(let i=1;i<corners.length-1;i++)indices.push(first,first+i,first+i+1);
  }
  return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
}
export function unitShape(name){
  if(name==='box'||name==='net'){
    const faces=[],add=(corners,normal)=>faces.push({corners,normals:[normal]});
    add([[.5,-.5,0],[.5,.5,0],[.5,.5,1],[.5,-.5,1]],[1,0,0]);add([[-.5,.5,0],[-.5,-.5,0],[-.5,-.5,1],[-.5,.5,1]],[-1,0,0]);
    add([[.5,.5,0],[-.5,.5,0],[-.5,.5,1],[.5,.5,1]],[0,1,0]);add([[-.5,-.5,0],[.5,-.5,0],[.5,-.5,1],[-.5,-.5,1]],[0,-1,0]);
    if(name==='box'){add([[-.5,-.5,1],[.5,-.5,1],[.5,.5,1],[-.5,.5,1]],[0,0,1]);add([[-.5,.5,0],[.5,.5,0],[.5,-.5,0],[-.5,-.5,0]],[0,0,-1]);}
    return shapeOf(faces);
  }
  if(name==='tube'){
    const n=12,faces=[],at=k=>[Math.cos(k/n*TAU),Math.sin(k/n*TAU)];
    for(let k=0;k<n;k++){
      const [a,b]=at(k),[c,d]=at(k+1);
      faces.push({corners:[[a/2,b/2,0],[c/2,d/2,0],[c/2,d/2,1],[a/2,b/2,1]],normals:[[a,b,0],[c,d,0],[c,d,0],[a,b,0]]});
    }
    faces.push({corners:Array.from({length:n},(_,k)=>[at(k)[0]/2,at(k)[1]/2,1]),normals:[[0,0,1]]});
    return shapeOf(faces);
  }
  if(name==='vault'){
    const n=8,faces=[],at=k=>[Math.cos(k/n*Math.PI),Math.sin(k/n*Math.PI)];
    for(let k=0;k<n;k++){
      const [a,b]=at(k),[c,d]=at(k+1);
      faces.push({corners:[[-.5,a/2,b],[.5,a/2,b],[.5,c/2,d],[-.5,c/2,d]],normals:[[0,a,b],[0,a,b],[0,c,d],[0,c,d]]});
    }
    const rim=Array.from({length:n+1},(_,k)=>[at(k)[0]/2,at(k)[1]]);
    faces.push({corners:rim.map(([y,z])=>[.5,y,z]),normals:[[1,0,0]]},{corners:rim.map(([y,z])=>[-.5,y,z]).reverse(),normals:[[-1,0,0]]});
    return shapeOf(faces);
  }
  if(name==='wire'){
    const n=14,vertices=[],indices=[];
    for(let k=0;k<=n;k++)for(const side of [-1,1])vertices.push(k/n,side,0,0,0,0,0,-1);
    for(let k=0;k<n;k++)indices.push(k*2,k*2+1,k*2+2,k*2+2,k*2+1,k*2+3);
    return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
  }
  if(name==='farCar'){
    // A body and a glass house on it, no more than what is seen of a car from a few hundred metres.
    const vertices=[],indices=[];
    const block=(x0,x1,w,z0,z1,x2,x3,w2,rgb,material)=>{
      const low=[[x0,-w],[x1,-w],[x1,w],[x0,w]],high=[[x2,-w2],[x3,-w2],[x3,w2],[x2,w2]];
      const quad=(points,finish)=>{const first=vertices.length/8;for(const p of points)vertices.push(...p,0,...finish);indices.push(first,first+1,first+2,first,first+2,first+3);};
      for(let k=0;k<4;k++){const j=(k+1)%4;quad([[...low[k],z0],[...low[j],z0],[...high[j],z1],[...high[k],z1]],[...rgb,material]);}
      quad(high.map(p=>[...p,z1]),[1,1,1,1]);
    };
    block(-.5,.5,.5,.12,.60,-.485,.47,.47,[1,1,1],1);
    block(-.40,.20,.46,.60,1,-.30,.06,.38,[.09,.12,.14],2);
    return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
  }
  throw new Error('no such shape: '+name);
}

// Metre-scale, unindexed surfaces. X points forward, Y left, Z up.
// The same templates serve every site. No per-actor nodes, textures or GLBs.
export const ROAD_SIZES={
  car:[4.54,1.82,1.48],van:[5.1,1.95,2.35],bus:[10.8,2.47,3.15],
  walk:[.5,.52,1.74],signal:[.32,.32,5.8],pedSignal:[.24,.24,2.8],
};

const steel=0x838d93,trim=0x20252b,rubber=0x151619,white=0xf3f4ee,red=0xe52a21,amber=0xffac26;
const coat=1,glass=2,head=3,tail=4,left=5,right=6,cabin=7,skin=8;
const glassTint=0x324454;

// Two vec4s per vertex: position + joint, colour + material.
function builder(){
  const data=[];
  function quad(a,b,c,d,color,mat=0,joint=0){
    const r=(color>>>16)/255,g=(color>>8&255)/255,u=(color&255)/255;
    for(const p of [a,b,c,c,d,a])data.push(...p,joint,r,g,u,mat);
  }
  function box(x,y,z,l,w,h,...finish){
    const p=[];
    for(let i=0;i<8;i++)p.push([x+(i&1?.5:-.5)*l,y+(i&2?.5:-.5)*w,z+(i&4?.5:-.5)*h]);
    for(const [a,b,c,d] of [[0,1,3,2],[4,5,7,6],[0,1,5,4],[1,3,7,5],[3,2,6,7],[2,0,4,6]])
      quad(p[a],p[b],p[c],p[d],...finish);
  }
  function band(a,b,...finish){
    for(let i=0;i<a.length;i++){
      const j=(i+1)%a.length;
      quad(a[i],a[j],b[j],b[i],...finish);
    }
  }
  function cap(ring,...finish){
    for(let i=1;i<ring.length-1;i+=2)
      quad(ring[0],ring[i],ring[i+1],ring[Math.min(i+2,ring.length-1)],...finish);
  }
  function ring(x,y,z,l,w,c){
    const a=l*.5,b=w*.5;
    return [[a-c,b],[-a+c,b],[-a,b-c],[-a,-b+c],[-a+c,-b],[a-c,-b],[a,-b+c],[a,b-c]]
      .map(([u,v])=>[x+u,y+v,z]);
  }
  function wheel(x,y,z,r,w,small){
    const circle=(dy,radius)=>Array.from({length:small?8:12},(_,i)=>{
      const a=i*2*Math.PI/(small?8:12);
      return [x+Math.cos(a)*radius,y+dy,z+Math.sin(a)*radius];
    });
    const surface=circle(0,r),sign=Math.sign(w);
    band(surface,circle(-w,r),rubber);
    cap(surface,rubber);
    cap(circle(.007*sign,r*.61),0xacb6bb);
    if(!small){
      cap(circle(.011*sign,r*.51),0x384048);
      const hub=circle(.014*sign,r*.18),rim=circle(.014*sign,r*.55);
      cap(hub,0xcdd4d7);
      for(let i=0;i<12;i+=2)quad(hub[i],hub[i+1],rim[i+1],rim[i],0xaab2bb);
    }
  }
  function disk(x,y,z,r,...finish){
    cap(Array.from({length:12},(_,i)=>[x,y+Math.cos(i*Math.PI/6)*r,z+Math.sin(i*Math.PI/6)*r]),...finish);
  }
  return {data,quad,box,ring,band,cap,wheel,disk};
}

function vehicle(m,kind,small,distant){
  const {box,ring,cap,band,quad,wheel}=m;
  const [l,w,h]=ROAD_SIZES[kind],a=l/2,b=w/2;
  const car=kind==='car',bus=kind==='bus',r=car?.315:bus?.49:.365;
  const panel=(side,x1,x2,z1,z2,y,...finish)=>{
    const t=y*side;
    quad([x1,t,z1],[x2,t,z1],[x2,t,z2],[x1,t,z2],...finish);
  };
  const belt=car?.855:bus?1.20:1.04;
  const skirt=ring(0,0,.185,l-.2,w-.15,.22),sill=ring(0,0,.32,l,w-.035,.20);
  const mid=ring(0,0,belt-.12,l,w,.18),rim=ring(0,0,belt,l-.15,w-.05,.22);
  cap(skirt,rubber);
  if(distant)band(skirt,rim,white,coat);
  else{
    band(skirt,sill,trim);band(sill,mid,white,coat);
    band(mid,rim,0xeceff0,coat);
  }
  cap(rim,white,coat);
  const cab=car?-.18:bus?0:-.27,len=car?3.17:bus?l-.15:l-.74;
  const upper=ring(cab,0,belt+.004,len,w-.09,.16);
  const roof=ring(cab-(car?.08:bus?0:.18),0,h-.10,len-(car?1.21:bus?.17:.40),w-(car?.445:.19),.17);
  const crown=ring(cab-(car?.08:bus?0:.18),0,h,len-(car?1.4:bus?.33:.54),w-(car?.55:.29),.19);
  if(distant)band(upper,crown,glassTint,glass);
  else{
    band(upper,roof,glassTint,glass);
    band(roof,crown,white,coat);
  }
  cap(crown,white,coat);
  if(distant){
    // Retain the silhouette, glass and working lamps. A recessed wheel
    // arch, licence plate or mirror is less than a pixel from this far.
    for(const s of [-1,1]){
      if(!car&&!bus)panel(s,-2.42,.59,1.04,2.25,b-.025,white,coat);
      for(const x of (bus?[-3.17,3.1]:car?[-1.42,1.4]:[-1.59,1.56]))
        panel(s,x-r*.84,x+r*.84,.026,r*1.82,b+.01,rubber);
      for(const end of [-1,1]){
        const lamp=(midpoint,width,z,color,mode)=>{
          const near=midpoint-width*.5,far=midpoint+width*.5,x=end*(a+.01);
          quad([x,s*near,z],[x,s*far,z],[x,s*far,z+.155],[x,s*near,z+.155],color,mode);
        };
        lamp(b-.36,.42,.563,end===1?0xfff7e1:red,end===1?head:tail);
        lamp(b-.18,.15,.718,amber,s===1?left:right);
      }
    }
    return;
  }
  if(car&&!small)box(-.16,0,h+.003,.92,.99,.009,0x273335,glass);
  if(bus){
    box(-1.3,0,h+.12,3.45,1.6,.24,0xb4bdc1);
    for(const x of [-2.16,-.54])box(x,0,h+.247,1.02,1.23,.022,0x51585c);
    box(a-.07,0,h-.42,.07,1.82,.32,trim);
    box(a-.024,0,h-.42,.026,1.41,.125,amber,cabin);
    box(0,0,belt-.29,l-.42,w+.011,.135,0xe5eddd);
  }else if(!car){
    box(-.91,0,(belt+h-.07)*.5,3.05,w-.068,h-belt-.085,white,coat);
    box(-a+.109,0,1.52,.028,.035,1.61,trim);
  }
  for(const s of [-1,1]){
    const sign=s>0?left:right;
    for(const x of (bus?[-3.17,3.1]:car?[-1.42,1.4]:[-1.59,1.56]))
      wheel(x,s*(b+.017),r,r,s*(bus?.33:.218),small);
    if(!small){
      box(car?.82:bus?a-.31:1.5,s*(b+.077),belt+.122,.22,.18,.135,trim);
      box(car?.82:bus?a-.31:1.5,s*(b+.08),belt+.143,.208,.19,.065,white,coat);
      box(0,s*(b-.009),.366,l*.46,.024,.061,trim);
    }
    const pillar=x=>{
      const bottom=s*(b-.04),top=s*(b-(car?.216:.088)),t=car?.053:.066;
      quad([x-t,bottom,belt],[x+t,bottom,belt],[x+t,top,h-.094],[x-t,top,h-.094],trim);
    };
    if(car)pillar(-.23);
    if(bus)for(let j=-4;j<=4;j++)pillar(j*1.03);
    if(!small&&car){
      for(const x of [-1.18,-.235,.995])panel(s,x,x+.012,.438,.759,b+.003,0x46505c);
      panel(s,-1.36,1.08,.453,.475,b+.004,0xaeafb5,coat);
      panel(s,-1.56,1.18,belt,belt+.028,b-.029,steel);
    }
    if(!small&&!bus&&!car){
      panel(s,-2.24,.38,1.21,2.04,b-.031,0xe2e6ea,coat);
      panel(s,.47,.49,1.08,2.18,b-.030,0x5a636b);
      panel(s,-2.27,.47,.518,.608,b+.004,trim);
    }
    if(bus&&s<0){
      for(const x of [-.85,4.29]){
        panel(s,x-.58,x+.58,.275,2.73,b+.012,trim);
        for(const t of [-.255,.255])
          panel(s,x+t-.219,x+t+.219,.594,2.58,b+.018,glassTint,glass);
        panel(s,x-.48,x+.48,.343,.389,b+.020,0xf0ad28);
      }
    }
    if(!bus&&!small)for(const x of (car?[-1.06,-.035]:[.82]))box(x,s*b,belt-.18,.18,.027,.042,steel);
    const z=car?.626:bus?.73:.773;
    box(a-.015,s*(b-.35),z,.067,.39,.115,0xfff7e1,head);
    box(-a+.017,s*(b-.36),z,.071,.42,.135,red,tail);
    for(const end of [-1,1])
      box(end*(a-.027),s*(b-.18),z+.077,.077,.127,.088,amber,sign);
    if(!car)box(-a+.057,s*(b-.157),z+.28,.066,.125,.46,red,tail);
  }
  box(a,0,.491,.026,w*.48,.203,trim);
  for(const s of [-1,1])box(s*(a+.016),0,.427,.032,.45,.114,white);
  if(!small&&car){
    box(-a+.067,0,.793,.043,w*.74,.042,0x902b27,tail);
    box(a-.008,0,.706,.043,.847,.065,trim);
    box(a+.018,0,.708,.028,.132,.053,steel);
  }
}

function mobilePerson({box,ring,band,cap}){
  const waist=ring(0,0,.84,.29,.35,.055),chest=ring(0,0,1.31,.284,.448,.06);
  const neck=ring(0,0,1.425,.192,.211,.045);
  band(waist,chest,white,coat,4);band(chest,neck,white,coat,4);cap(neck,white,coat,4);
  const chin=ring(.023,0,1.435,.159,.15,.036),brow=ring(.015,0,1.619,.225,.202,.058);
  const crown=ring(-.015,0,1.727,.143,.143,.048);
  band(chin,brow,0xe7ab89,skin,4);band(brow,crown,0x362722,0,4);cap(crown,0x362722,0,4);
  for(const s of [-1,1]){
    box(0,s*.092,.673,.184,.184,.49,0x30384a,0,s);
    box(0,s*.092,.266,.137,.137,.411,0x344054,0,s*3);
    box(.051,s*.092,.062,.245,.126,.114,0xc1c4bf,0,s*5);
    box(.012,s*.235,1.18,.142,.142,.337,0xd3d8df,coat,s*2);
    box(.062,s*.242,.924,.119,.119,.239,0xdfaf8e,skin,s*2);
  }
}

// Spend the original walker budget on anatomical contours rather than
// caps inside the clothes. Each cross-section follows its existing joint.
function person({quad,band,cap}){
  function oval(x,y,z,rx,ry,count=8){
    return Array.from({length:count},(_,i)=>{
      const a=(i+.5)*2*Math.PI/count;
      return [x+rx*Math.cos(a),y+ry*Math.sin(a),z];
    });
  }
  const hem=oval(-.013,0,.843,.159,.205),waist=oval(-.008,0,1.013,.133,.165);
  const shoulder=oval(.005,0,1.303,.153,.233),collar=oval(.012,0,1.404,.079,.082);
  cap(hem,0x30384a,0,4);
  band(hem,waist,0xd3d8df,coat,4);
  band(waist,shoulder,white,coat,4);
  band(shoulder,collar,0xeeeef0,coat,4);
  const jaw=oval(.038,0,1.482,.085,.077),cheek=oval(.023,0,1.585,.118,.10);
  const hairline=oval(.011,0,1.663,.118,.103),crown=oval(.002,0,1.728,.064,.062);
  // Lower the hairline towards the nape. Keep the forward cheeks clear.
  for(const p of hairline)p[2]-=Math.max(0.,.095-p[0])*.33;
  band(collar,jaw,0xdfaf8e,skin,4);
  for(let i=0;i<8;i++){
    const j=(i+1)%8,hair=i>=2&&i<=4;
    quad(jaw[i],jaw[j],cheek[j],cheek[i],hair?0x392a26:0xe7ab89,hair?0:skin,4);
    quad(cheek[i],cheek[j],hairline[j],hairline[i],hair?0x362722:0xe7ab89,hair?0:skin,4);
  }
  band(hairline,crown,0x362722,0,4);cap(crown,0x392a26,0,4);
  for(const s of [-1,1]){
    // A short nose ridge and tapered chin pick up the light in profile.
    quad([.127,0,1.597],[.129,s*.018,1.555],[.122,s*.011,1.548],[.146,0,1.555],0xe7ab89,skin,4);
    const section=(x,y,z,a,b)=>oval(x,s*y,z,a,b,6);
    const hip=section(-.014,.09,.912,.109,.093),knee=section(.008,.092,.427,.079,.066);
    const calf=section(-.017,.092,.31,.078,.065),ankle=section(0,.092,.093,.054,.049);
    band(hip,knee,0x30384a,0,s);cap(knee,0x30384a,0,s);
    band(section(.008,.092,.487,.078,.066),calf,0x344054,0,s*3);
    band(calf,ankle,0x30384a,0,s*3);
    const sole=section(.05,.092,.008,.151,.061),shoe=section(.026,.092,.129,.122,.059);
    for(const p of shoe)p[2]-=Math.max(0.,p[0])*.42;
    band(sole,shoe,0xc1c4bf,0,s*5);cap(sole,trim,0,s*5);cap(shoe,steel,0,s*5);
    const sleeve=section(-.004,.202,1.333,.061,.058),bicep=section(-.011,.23,1.224,.079,.07);
    const elbow=section(-.016,.251,1.046,.062,.055),hand=section(.072,.249,.821,.047,.037);
    cap(sleeve,white,coat,s*2);
    band(sleeve,bicep,white,coat,s*2);band(bicep,elbow,0xd3d8df,coat,s*2);
    band(elbow,hand,0xdfaf8e,skin,s*2);cap(hand,0xdfaf8e,skin,s*2);
  }
}

function signal({box,disk},ped){
  const z=ped?2.35:5.4,y=ped?0:-3.3;
  box(0,0,z*.5,.12,.12,z,0x566066);
  box(0,0,.34,.19,.19,.68,0x343b43);
  if(!ped)box(0,y*.52,z,.125,3.54,.14,0x5c6467);
  box(.155,y,z,.241,ped?.40:1.67,ped?.88:.485,trim);
  const colors=[red,amber,0x31ff89,0x31ff89];
  for(const i of (ped?[0,3]:[0,1,2,3])){
    const h=ped?z+(i===0?.204:-.204):z,u=ped?y:y+(i-1.5)*.397;
    box(.331,u,h+.172,.184,.338,.034,trim);
    disk(.28,u,h,.169,0x080e11);
    const material=10+i;
    if(ped){
      disk(.289,u,h+.096,.041,colors[i],material);
      box(.289,u,h,.02,.068,.103,colors[i],material);
      for(const s of [-1,1]){
        box(.289,u+s*(i===0?.032:.063),h-.074,.02,.04,.091,colors[i],material);
        box(.289,u+s*.068,h+.013,.02,.072,.034,colors[i],material);
      }
    }else if(i===2){
      box(.294,u,h,.025,.256,.052,colors[i],material);
      for(const s of [-1,1])for(let j=0;j<4;j++)
        box(.294,u-.11+j*.025,h+s*j*.025,.025,.053,.043,colors[i],material);
    }else disk(.293,u,h,.139,colors[i],material);
  }
}

export function trafficTemplate(kind,small=false,distant=false){
  const shape=builder();
  if(kind==='walk'){
    if(small)mobilePerson(shape);
    else person(shape);
  }
  else if(kind==='signal'||kind==='pedSignal')signal(shape,kind==='pedSignal');
  else vehicle(shape,kind,small,distant);
  return Float32Array.from(shape.data);
}

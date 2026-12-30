// Where each tree and shrub of a photograph tile stands, how big it is and what kind it is.
//
// Pure functions. The classes come from land_cover.js, the crowns are the bright tops between darker gaps that
// a photograph from above shows: the best places are taken first and keep their neighbours at a distance, which
// gives single trees and street rows their true places and closed woods a natural irregular pattern. Everything
// random hangs on the place itself, so the same place always has the same trees.
import {boxMean} from './land_cover.js';
import {pineShare} from './wood_stands.js';

export const CHUNKS=4;                    // a tile is drawn in 4 x 4 pieces
export const ROW=1024;                    // plants in a line of the plant picture
export const CONTEXTS=['street','park','estate','hill','bank'];
const WORLD=256*65536;                    // pixels round the Earth at level 16
const RAD=Math.PI/180;

export function hash(x,y,salt=0){
  let h=Math.imul(x|0,0x27d4eb2d)^Math.imul(y|0,0x165667b1)^Math.imul(salt|0,0x9e3779b1);
  h=Math.imul(h^h>>>15,0x85ebca6b);h=Math.imul(h^h>>>13,0xc2b2ae35);
  return ((h^h>>>16)>>>0)/4294967296;
}
const smooth=(a,b,x)=>{const t=Math.min(1,Math.max(0,(x-a)/(b-a)));return t*t*(3-2*t);};
function valueNoise(x,y,salt){
  const i=Math.floor(x),j=Math.floor(y),u=smooth(0,1,x-i),v=smooth(0,1,y-j);
  return (hash(i,j,salt)*(1-u)+hash(i+1,j,salt)*u)*(1-v)+(hash(i,j+1,salt)*(1-u)+hash(i+1,j+1,salt)*u)*v;
}

export function pixelPlace(px,py){
  return {lon:px/WORLD*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*py/WORLD)))/RAD};
}
export function placePixel(lon,lat){
  const s=Math.sin(lat*RAD);
  return {x:(lon+180)/360*WORLD,y:(.5-Math.log((1+s)/(1-s))/(4*Math.PI))*WORLD};
}
export const pixelMetres=lat=>40075016.686*Math.cos(lat*RAD)/WORLD;
export function toEarth(lon,lat,height,out=[0,0,0]){
  const a=lon*RAD,b=lat*RAD,s=Math.sin(b),c=Math.cos(b),n=6378137/Math.sqrt(1-.0066943799901413165*s*s);
  out[0]=(n+height)*c*Math.cos(a);out[1]=(n+height)*c*Math.sin(a);out[2]=(n*.9933056200098587+height)*s;
  return out;
}

// How far inside a road each pixel of the tile lies (metres; negative outside, -99 far from any). `segments`
// are {x,y,ex,ey,half} in pixels of the tile, half in metres; `out` may be reused.
export function roadDepth(segments,size,metres,out=new Float32Array(size*size)){
  out.fill(-99);
  for(const {x,y,ex,ey,half} of segments){
    const reach=(half+7)/metres,vx=ex-x,vy=ey-y,square=vx*vx+vy*vy||1;
    const x0=Math.max(0,Math.floor(Math.min(x,ex)-reach)),x1=Math.min(size-1,Math.ceil(Math.max(x,ex)+reach));
    const y0=Math.max(0,Math.floor(Math.min(y,ey)-reach)),y1=Math.min(size-1,Math.ceil(Math.max(y,ey)+reach));
    for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
      const dx=i+.5-x,dy=j+.5-y,t=Math.min(1,Math.max(0,(dx*vx+dy*vy)/square));
      const depth=half-metres*Math.hypot(dx-t*vx,dy-t*vy);
      if(depth>out[j*size+i])out[j*size+i]=depth;
    }
  }
  return out;
}

// Chooses a kind for a place: the ones that belong to the surroundings by their weight, neighbours alike.
export function kindPicker(kinds){
  const lists={};
  for(const form of ['tree','shrub','reed','grass'])for(const context of CONTEXTS){
    let list=kinds.filter(k=>k.kind===form&&k.where.includes(context));
    if(!list.length)list=kinds.filter(k=>k.kind===form);
    lists[form+context]=list;
  }
  // On the hills the lie of the land has chosen already: evergreens, leaf trees, or a stand of slender ones.
  const hills=lists.treehill??[],slender=k=>!k.evergreen&&k.crown_m<.35*k.height_m;
  lists.ever=hills.filter(k=>k.evergreen);lists.leaf=hills.filter(k=>!k.evergreen);
  lists.larch=kinds.filter(k=>k.kind==='tree'&&slender(k)&&k.height_m>15);
  lists.plume=kinds.filter(k=>k.kind==='grass'&&k.height_m>1.2);
  return (form,context,pick,dark,crown,stand='')=>{
    const chosen=stand&&(form==='tree'||stand==='plume')&&lists[stand]?.length?lists[stand]:null,list=chosen??lists[form+context];
    if(!list?.length)return null;
    // Conifers are the dark, cold crowns of the photograph. A crown's width also speaks for or against a kind.
    let sum=0;const share=[];
    for(const k of list){
      let w=k.weight??1;
      if(form==='tree'){
        if(!chosen)w*=k.evergreen?Math.max(0,.25+2.6*dark):1.15-.8*dark;
        w*=Math.exp(-((Math.log(crown/k.crown_m)/.62)**2));
      }
      share.push(sum+=w);
    }
    const want=pick*sum;
    for(let i=0;i<list.length;i++)if(want<share[i])return list[i];
    return list.at(-1);
  };
}

const shade=(a,i)=>a[i]*(1/255);
// How the ground of a tile lies, on a grid of 24 x 24: its tilt to the north as the ground's own light takes it, and how
// far a place stands above what is some sixty metres round it, -1 in a hollow, 1 on a ridge.
const LIE=24;
function layOfLand(ground,metres){
  const n=LIE+1,high=new Float32Array(n*n),step=metres/LIE;
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){const h=ground(Math.min(.999,i/LIE),Math.min(.999,j/LIE));high[j*n+i]=Number.isFinite(h)?h:0;}
  const at=(i,j)=>high[Math.min(LIE,Math.max(0,j))*n+Math.min(LIE,Math.max(0,i))];
  return (u,v)=>{
    const i=Math.round(u*LIE),j=Math.round(v*LIE);
    const e=(at(i+1,j)-at(i-1,j))/(2*step),s=(at(i,j+1)-at(i,j-1))/(2*step);
    const round=(at(i-3,j)+at(i+3,j)+at(i,j-3)+at(i,j+3))/4;
    return {north:s/Math.sqrt(1+e*e+s*s),ridge:Math.min(1,Math.max(-1,(at(i,j)-round)/9))};
  };
}
// `cover` from readCover at level 16 (size x size); `fine` from readFine, the same ground `detail` times finer
// (1 or 2); `roads` from roadDepth or null; `ground(u,v)` the height of the ground at a share of the tile;
// `keepOut(px,py)` true where nothing may stand (vertiports, surveyed places), in level 16 pixels of the Earth.
// `stands(u,v)` the pattern of stands the ground draws its woods by (wood_stands.js), or null where that is not there.
export function plantTile({x,y,cover,fine,detail=1,roads=null,ground,keepOut=()=>false,bedKeepOut=keepOut,kinds,limit=12000,stands=null,beds=null}){
  const size=cover.width,wide=size*detail,cell=cover.metres/detail,n=wide*wide;
  const X=x*size,Y=y*size,scale=256/size;
  const {lon,lat}=pixelPlace((X+size/2)*scale,(Y+size/2)*scale),centre=toEarth(lon,lat,0);
  const mean=(a,metres)=>boxMean(a,size,size,Math.max(1,Math.round((metres/cover.metres-1)/2)));
  const tree=Float32Array.from(cover.tree,v=>v/255),wet=Float32Array.from(cover.water,v=>v/255);
  const tree9=mean(tree,9),tree30=mean(tree,31),tree90=mean(tree,91),wet15=mean(wet,17),wet40=mean(wet,45),wet90=mean(wet,99);
  const built=mean(Float32Array.from(cover.tree,(v,i)=>1-(v+cover.lawn[i]+cover.dry[i]+cover.water[i]*.9)/255),61);
  // The brightness relief of the crowns on the fine grid.
  const soft=detail===1?fine.near:boxMean(fine.bright,wide,wide,detail);
  const base=boxMean(fine.bright,wide,wide,Math.max(2,Math.round(4.5/cell)));
  const round=boxMean(fine.bright,wide,wide,Math.round(9/cell)),open=mean(Float32Array.from(cover.dry,(v,i)=>(v+cover.lawn[i])/255),21);
  const order=new Uint8Array(n),count=new Uint32Array(257);
  const at=(a,i,j)=>{               // bilinear between the pixels of the class grid
    if(detail===1)return a[j*size+i];
    const u=Math.max(0,(i-.5)/2),v=Math.max(0,(j-.5)/2),a0=Math.floor(u),b0=Math.floor(v);
    const a1=Math.min(size-1,a0+1),b1=Math.min(size-1,b0+1),p=u-a0,q=v-b0;
    return (a[b0*size+a0]*(1-p)+a[b0*size+a1]*p)*(1-q)+(a[b1*size+a0]*(1-p)+a[b1*size+a1]*p)*q;
  };
  // A photograph taken before the leaves were out tells the pines of a hill, dark patches, from its brown oaks.
  const {sure}=cover;let woods=0,leafless=0;
  if(sure)for(let k=0;k<n;k+=5){
    if(sure[((k/wide|0)/detail|0)*size+(k%wide/detail|0)]<128)continue;
    woods++;if(fine.green[k]<.01&&fine.warm[k]>.12)leafless++;
  }
  const early=leafless>.18*woods&&woods>n/200?mean(Float32Array.from(cover.light),97):null;
  const lie=layOfLand(ground,size*cover.metres);
  // A small tree on open ground: a dark green spot much darker than the grass or the paving round it.
  const lone=new Uint8Array(n);
  for(let j=0,k=0;j<wide;j++)for(let i=0;i<wide;i++,k++){
    const c=(j/detail|0)*size+(i/detail|0);
    if(cover.water[c]||wet40[c]>.55)continue;
    // Every tree has some green of its own: the edge of a quay or of a roof has not.
    const green=Math.max(smooth(.015,.075,fine.green[k])*smooth(-.13,-.02,fine.warm[k]),sure?sure[c]/255:0);
    if(green<.12)continue;
    const relief=(soft[k]-base[k])/(base[k]+.03);
    const t=at(tree,i,j)*green;
    if(t>.33&&cover.tree[c]>=60){
      // A closed wood shows its crowns only half: what the photograph leaves open is left to chance, not to a grid.
      const close=smooth(.55,.85,tree30[c]),chance=hash(X*detail+i,Y*detail+j,7);
      const score=(.34*t+.30*Math.min(1,tree9[c])+.36*Math.min(1,Math.max(0,.45+1.5*relief))+.05*chance)*(1-.55*close)+.55*close*chance;
      order[k]=1+Math.min(254,Math.floor(score*240));
    }else if(open[c]>.24&&fine.near[k]<.30&&fine.near[k]<.74*round[k]&&green>.45){
      lone[k]=1;order[k]=1+Math.min(150,Math.floor(150*(1-fine.near[k]/round[k])));
    }
  }
  for(let k=0;k<n;k++)count[order[k]]++;
  const start=new Uint32Array(257);let sum=0;
  for(let v=255;v>0;v--){start[v]=sum;sum+=count[v];}
  const list=new Uint32Array(sum);
  for(let k=0;k<n;k++)if(order[k])list[start[order[k]]++]=k;

  const taken=new Uint8Array(n),pick=kindPicker(kinds),found=[];
  const stamp=(i,j,r)=>{
    const q=Math.ceil(r),r2=r*r;
    for(let b=Math.max(0,j-q);b<=Math.min(wide-1,j+q);b++)for(let a=Math.max(0,i-q);a<=Math.min(wide-1,i+q);a++)
      if((a-i)**2+(b-j)**2<=r2)taken[b*wide+a]=1;
  };
  // Woods on a slope are what grows on the hills, not what was planted in the parks.
  const across=.04*size*cover.metres,steep=(u,v)=>{
    const a=Math.min(.98,Math.max(.02,u)),b=Math.min(.98,Math.max(.02,v));
    return Math.hypot(ground(a+.02,b)-ground(a-.02,b),ground(a,b+.02)-ground(a,b-.02))>.11*across;
  };
  const add=(form,context,i,j,crown,wood,seed,stand='',bed=null)=>{
    let px=bed?bed.x*wide/256:i+.5+(hash(X*detail+i,Y*detail+j,11)-.5)*.9;
    let py=bed?bed.y*wide/256:j+.5+(hash(X*detail+i,Y*detail+j,12)-.5)*.9;
    const c=(j/detail|0)*size+(i/detail|0);
    if(roads){
      // A crown may hang over a road, its trunk stands beside it: move it out to the kerb, or leave it out.
      let depth=roads[c];
      if(depth>-.6){
        if(depth>3.4)return;
        const a=c%size,b=(c/size)|0,gx=roads[b*size+Math.min(size-1,a+1)]-roads[b*size+Math.max(0,a-1)];
        const gy=roads[Math.min(size-1,b+1)*size+a]-roads[Math.max(0,b-1)*size+a],g=Math.hypot(gx,gy);
        if(g<.4)return;
        px-=gx/g*(depth+1)/cell;py-=gy/g*(depth+1)/cell;
        const a2=Math.floor(px/detail),b2=Math.floor(py/detail);
        if(a2<0||b2<0||a2>=size||b2>=size||roads[b2*size+a2]>.2)return;
      }
    }
    const gx=(X+px/detail)*scale,gy=(Y+py/detail)*scale;
    if(bed?bedKeepOut(gx,gy):keepOut(gx,gy))return;
    const h=ground(px/wide,py/wide);
    if(!Number.isFinite(h))return;
    const group=context==='street'?valueNoise(gx/110,gy/110,21):valueNoise(gx/17,gy/17,22);
    const spread=context==='street'?.10:.55,own=hash(X*detail+i,Y*detail+j,13);
    // The group's kind for most, any kind for some. The noise is stretched to an even spread.
    const even=smooth(.18,.82,group),choice=(even+(own-.5)*spread+1)%1;
    const dark=early&&sure[c]>90?1.1*smooth(.92,.62,cover.light[c]/(early[c]+1))-.08:
      smooth(.17,.09,shade(cover.light,c))*.55*(sure?1-sure[c]/255*.6:1)+smooth(134,118,cover.lean[c])*.45;
    const pines=form==='tree'&&context==='hill'?evergreenHere(i,j,c,dark):-1,sort=pines<0?'':own<.03+.94*pines?'ever':stand||'leaf';
    const kind=pick(form,context,choice,dark,crown,sort);
    if(!kind)return;
    const vary=hash(X*detail+i,Y*detail+j,14);
    // In a closed wood the crowns reach into each other: seen from above no ground is left between them.
    const grown=Math.min(1.5,Math.max(.42,(wood?1.2:1)*crown/kind.crown_m*(.92+.16*vary)));
    // Neighbours are of one shade, more or less, and one stand is not of the next one's.
    const shadeOf=.55*smooth(.2,.8,valueNoise(gx/26,gy/26,23))+.45*hash(X*detail+i,Y*detail+j,16);
    found.push({px,py,h,kind:kind.index,size:grown,yaw:hash(X*detail+i,Y*detail+j,15),tint:shadeOf,
      wood,light:shade(cover.light,c),rank:wood?.3+.7*hash(X*detail+i,Y*detail+j,17):.3*hash(X*detail+i,Y*detail+j,17),seed});
  };
  // How surely a place in the hills has pines: by the same pattern as the woods the ground draws beyond the last tree,
  // more on ridges, and by the photograph where it was taken before the leaves were out.
  const evergreenHere=(i,j,c,dark)=>{
    const u=(i+.5)/wide,v=(j+.5)/wide,{north,ridge}=lie(u,v);
    return pineShare(stands?.(u,v),north,.06*ridge+(early&&sure[c]>90?.16*(dark-.35):0));
  };
  // What a closed wood is made of here: how wide its crowns are, a clearing (0), and whether slender trees stand in rows.
  const woodHere=(i,j,own)=>{
    const gx=X+i/detail,gy=Y+j/detail,a=hash(X*detail+i,Y*detail+j,19);
    if(valueNoise(gx/19,gy/19,43)*.72+valueNoise(gx/6,gy/6,44)*.28<.17)return {crown:0};
    const age=smooth(.16,.84,.7*valueNoise(gx/36,gy/36,41)+.3*valueNoise(gx/11,gy/11,42));
    // An old tree here and there stands far above the rest.
    const crown=(3.9+3.9*age)*(.70+.62*own*own+.12*own)*(a<.035?1.5:1);
    return {crown:Math.min(12,Math.max(2.8,crown)),larch:valueNoise(gx/70,gy/70,45)>.76};
  };
  // Reserve the planned rows first. All other plants still follow the
  // photograph. Exact bed locations stay fixed as the tile gains detail.
  if(beds)for(const bed of beds){
    if(found.length>=limit)break;
    const i=Math.floor(bed.x*wide/256),j=Math.floor(bed.y*wide/256);
    if(taken[j*wide+i]||cover.water[(j/detail|0)*size+(i/detail|0)])continue;
    const before=found.length;
    add(bed.form,'street',i,j,bed.crown,false,hash(X+i/detail,Y+j/detail,18),'',bed);
    if(found.length>before)stamp(i,j,bed.crown*.64/cell);
  }
  for(let q=0;q<list.length&&found.length<limit;q++){
    const k=list[q];
    if(taken[k])continue;
    const i=k%wide,j=(k/wide)|0,c=(j/detail|0)*size+(i/detail|0),own=hash(X*detail+i,Y*detail+j,18);
    const wood=tree9[c]>.80&&tree30[c]>.52,share=Math.min(1,tree9[c]);
    // The crown fills its share of the nine metres round it; in a closed wood sizes vary by themselves.
    const here=wood?woodHere(i,j,own):null;
    if(here&&!here.crown){stamp(i,j,1);continue;}
    let crown=wood?here.crown:Math.min(9.5,Math.max(2.4,1.06*Math.sqrt(share)*10.2*(.86+.2*own)));
    if(lone[k]){
      // As wide as the dark spot itself. A single dark pixel is a shadow or a person.
      const q=Math.ceil(4.5/cell),level=(fine.near[k]+round[k])/2;let area=0;
      for(let b=Math.max(0,j-q);b<=Math.min(wide-1,j+q);b++)for(let a=Math.max(0,i-q);a<=Math.min(wide-1,i+q);a++)
        if((a-i)**2+(b-j)**2<=q*q&&fine.near[b*wide+a]<level)area++;
      crown=Math.min(8,1.13*Math.sqrt(area)*cell);
      if(crown<2.6){stamp(i,j,1);continue;}
    }else if(!wood&&share<.12)continue;
    stamp(i,j,Math.max(1,(wood?crown*(.50+.30*hash(X*detail+i,Y*detail+j,20)):crown*.70)/cell));
    const context=wet90[c]>.06&&!wood?'bank':tree90[c]>.62||wood&&steep(i/wide,j/wide)?'hill':roads&&roads[c]>-5.5&&!wood?'street':built[c]>.34?'estate':'park';
    // Thin edges of a wood and small blobs are shrubs as often as trees.
    if(crown<3.4&&own>.45)add('shrub',context,i,j,Math.max(1.4,crown*.72),wood,own);
    else add('tree',context,i,j,here?.larch?Math.min(crown,5.2):crown,wood,own,here?.larch?'larch':'');
    if(found.length>=limit)break;
  }
  // Shrubs where a wood ends at a lawn or a path, in loose groups; reeds and silver grass on the wet banks.
  const metres=cover.metres;
  for(let j=1;j<size-1;j++)for(let i=1;i<size-1;i++){
    if(found.length>=limit)break;
    const c=j*size+i;
    if(cover.water[c])continue;
    const fi=Math.min(wide-1,i*detail),fj=Math.min(wide-1,j*detail);
    const own=hash(X+i,Y+j,31),t=tree[c],green=(cover.lawn[c]+cover.dry[c])/255;
    if(t>.16&&t<.62&&green>.25&&valueNoise((X+i)/9,(Y+j)/9,32)>.52&&own<.085*metres*metres*.5&&!taken[fj*wide+fi]){
      stamp(fi,fj,1.1/cell);add('shrub',built[c]>.34?'estate':'park',fi,fj,1.5+1.6*hash(X+i,Y+j,33),false,own);
    }else if(wet40[c]>.09&&t<.5&&green>.42&&!taken[fj*wide+fi]){
      // Reeds stand in closed beds along the water, silver grass in looser ones further up the bank. Towards its edge
      // a bed grows thin and low.
      const bed=smooth(.42,.70,.62*valueNoise((X+i)/21,(Y+j)/21,34)+.38*valueNoise((X+i)/6,(Y+j)/6,36)),low=wet15[c]>.05;
      if(own>(low?.34:.20)*bed*metres*metres)continue;
      stamp(fi,fj,(low?.75:.95)/cell);
      add(low?'reed':'grass','bank',fi,fj,(low?1.6:2.1)*(.55+.60*bed*(.6+.4*hash(X+i,Y+j,35))),false,own,low?'':'plume');
    }
  }
  return pack(found,{X,Y,size,wide,scale,centre});
}

// Four numbers a plant: metres from the tile's middle along the Earth's axes, and what it is in 24 bits:
// kind 4, size 5, turn 5, tint 5, closed wood 1, the photograph's brightness 4. Every piece starts on a multiple
// of 64 and has its lasting plants first: a far piece draws fewer from the front, single trees stay longest.
export const PIECE=64;
export const SIZE_FROM=.4,SIZE_TO=1.52;
function pack(found,{X,Y,wide,size,scale,centre}){
  const parts=Array.from({length:CHUNKS*CHUNKS},()=>[]),detail=wide/size;
  for(const p of found){
    const a=Math.min(CHUNKS-1,Math.max(0,Math.floor(p.px/wide*CHUNKS))),b=Math.min(CHUNKS-1,Math.max(0,Math.floor(p.py/wide*CHUNKS)));
    parts[b*CHUNKS+a].push(p);
  }
  let total=0;
  for(const part of parts)total+=Math.ceil(part.length/PIECE)*PIECE;
  const rows=Math.ceil(total/ROW),plants=new Float32Array(Math.max(1,rows)*ROW*4);
  const pieces=new Float32Array(parts.length*6),place=[0,0,0];let first=0;
  parts.forEach((part,k)=>{
    part.sort((a,b)=>a.rank-b.rank||a.py-b.py||a.px-b.px);
    let low=[Infinity,Infinity,Infinity],high=[-Infinity,-Infinity,-Infinity];
    part.forEach((p,m)=>{
      const {lon,lat}=pixelPlace((X+p.px/detail)*scale,(Y+p.py/detail)*scale);
      toEarth(lon,lat,p.h,place);
      const i=4*(first+m);
      for(let axis=0;axis<3;axis++){
        const v=place[axis]-centre[axis];plants[i+axis]=v;
        if(v<low[axis])low[axis]=v;if(v>high[axis])high[axis]=v;
      }
      const grown=Math.round((p.size-SIZE_FROM)/(SIZE_TO-SIZE_FROM)*31);
      plants[i+3]=p.kind+16*Math.min(31,Math.max(0,grown))+512*Math.floor(p.yaw*31.999)+16384*Math.floor(p.tint*31.999)
        +524288*(p.wood?1:0)+1048576*Math.min(15,Math.floor(p.light*36));
    });
    const o=k*6;
    pieces[o]=first;pieces[o+1]=part.length;
    if(part.length){
      for(let axis=0;axis<3;axis++)pieces[o+2+axis]=(low[axis]+high[axis])/2;
      pieces[o+5]=.5*Math.hypot(high[0]-low[0],high[1]-low[1],high[2]-low[2])+14;
    }
    first+=Math.ceil(part.length/PIECE)*PIECE;
  });
  return {centre:Float64Array.from(centre),plants,pieces,count:found.length,rows:total?rows:0};
}

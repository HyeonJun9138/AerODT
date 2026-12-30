// Where the map stands when it opens, and where it goes back to: the whole network of a region seen from the south at a
// slant, as from an airliner, with the horizon and a strip of sky above it. Worked out from the vertiports themselves,
// from the part of the canvas that no window covers and from its shape, so that a wide screen, a small laptop and a phone
// each get a picture of their own and not a cut-out of another's. Arithmetic only: nothing here asks the map.
const RAD=Math.PI/180,EARTH_M=6371000;
// The engine gives this angle to the longer side of the canvas.
const HALF_FIELD=Math.tan(30*RAD);

// The vertiports at the outer edge of each region, for the view that is made ready while the network itself is still on
// its way. The network's own take their place (`region` as a list).
const SEOUL=[[126.4654,37.479],[126.7909,37.5643],[126.9037,37.6192],[127.0269,37.6281],[127.0807,37.6006],[127.1193,37.5474],
  [127.0997,37.4969],[126.9834,37.4753],[126.8735,37.4901]];
const ULSAN=[[129.0793,35.6066],[129.4323,35.6365],[129.4305,35.5034],[129.2842,35.4183],[129.1316,35.5556]];
export const REGION_EDGES=Object.freeze({seoul:SEOUL,ulsan:ULSAN,all:[...SEOUL,...ULSAN]});

// How each region is looked at, on a wide canvas and on an upright one: the bearing, and the least height. Seoul from the
// south-east: the Han then runs away from the eye in one sweep to its mouth, the sea stands behind Incheon, and a phone
// held upright looks along the network instead of across it. Both regions together are a map of the country, seen from
// high enough for its coast on both sides.
const LOOKS={
  seoul:{wide:-32,tall:-52,least:9000},
  ulsan:{wide:8,tall:-10,least:9000},
  all:{wide:-8,tall:-14,least:210000},
};
// The share of the picture above the horizon, and how far down the free part of it the middle of the network stands.
const SKY={wide:.12,tall:.13},MIDDLE={wide:.6,tall:.56};

// A sphere is near enough: a view is a few tens of kilometres across.
function onEarth(longitude,latitude,height=0) {
  const lon=longitude*RAD,lat=latitude*RAD,r=EARTH_M+height;
  return [r*Math.cos(lat)*Math.cos(lon),r*Math.cos(lat)*Math.sin(lon),r*Math.sin(lat)];
}
function placeOf([x,y,z]) {
  const r=Math.hypot(x,y,z);
  return {longitude:Math.atan2(y,x)/RAD,latitude:Math.asin(z/r)/RAD,height:r-EARTH_M};
}
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
// The camera's right, up and forward, standing over a place with this heading and pitch.
function axesAt({longitude,latitude},heading,pitch) {
  const lon=longitude*RAD,lat=latitude*RAD,h=heading*RAD,p=pitch*RAD;
  const east=[-Math.sin(lon),Math.cos(lon),0],north=[-Math.sin(lat)*Math.cos(lon),-Math.sin(lat)*Math.sin(lon),Math.cos(lat)];
  const zenith=[Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat)];
  const mix=(e,n,u)=>[0,1,2].map(i=>east[i]*e+north[i]*n+zenith[i]*u);
  return {right:mix(Math.cos(h),-Math.sin(h),0),forward:mix(Math.sin(h)*Math.cos(p),Math.cos(h)*Math.cos(p),Math.sin(p)),
    up:mix(-Math.sin(h)*Math.sin(p),-Math.cos(h)*Math.sin(p),Math.cos(p))};
}
function lens({width,height}) {
  const aspect=width/height;
  return aspect>=1?{across:HALF_FIELD,upward:HALF_FIELD/aspect}:{across:HALF_FIELD*aspect,upward:HALF_FIELD};
}
// Where a place is drawn from this view: -1 to 1 across the canvas and up it, or null behind the camera.
export function projectFrom(view,canvas,[longitude,latitude,height=0]) {
  const {across,upward}=lens(canvas),at=onEarth(view.longitude,view.latitude,view.height);
  const {right,up,forward}=axesAt(view,view.heading,view.pitch),to=onEarth(longitude,latitude,height).map((v,i)=>v-at[i]);
  const ahead=dot(to,forward);
  return ahead>0?{x:dot(to,right)/ahead/across,y:dot(to,up)/ahead/upward}:null;
}
// The vertiports of a region, the ground they take up, and which of the regions that is.
function groundOf(region) {
  const named=typeof region==='string';
  const points=(named?REGION_EDGES[region]??SEOUL:[...region??[]]).map(p=>Array.isArray(p)?p:[p.longitude??p.lon,p.latitude??p.lat])
    .filter(([x,y])=>Number.isFinite(x)&&Number.isFinite(y));
  if(!points.length)return groundOf('seoul');
  const [west,east]=[Math.min,Math.max].map(f=>f(...points.map(p=>p[0]))),[south,north]=[Math.min,Math.max].map(f=>f(...points.map(p=>p[1])));
  return {points,west,east,south,north,key:named&&LOOKS[region]?region:east-west>1.2?'all':west<128?'seoul':'ulsan'};
}
const sizeOf=({width,height}={})=>({width:width>0?width:1600,height:height>0?height:900});

// The same region on the flat map: north up, seen straight down. `height` is there the ground across the canvas (m on the
// map, as the engine takes it), and the capital region keeps the sheet it has always had.
export function flatView(region='seoul',canvas={}) {
  const {west,east,south,north,key}=groundOf(region),{width,height}=sizeOf(canvas),down={heading:0,pitch:-90};
  if(key==='seoul')return {longitude:126.978,latitude:37.5665,height:120000,...down};
  const across=east-west,upward=(north-south)/Math.cos((north+south)/2*RAD);
  return {longitude:(west+east)/2,latitude:(south+north)/2,height:EARTH_M*RAD*1.6*Math.max(across,upward*width/height),...down};
}

// How far under the level the horizon stands, seen from this height (degrees).
export const horizonDip=height=>Math.acos(EARTH_M/(EARTH_M+Math.max(0,height)))/RAD;

/**
 * The view of a region seen whole. `region` is 'seoul', 'ulsan', 'all' or the vertiports themselves ([longitude, latitude],
 * or objects with longitude and latitude, or lon and lat), `canvas` its size in CSS pixels, `insets` what windows and bars take of its
 * sides (coveredSides). Answers longitude, latitude, height (m), heading and pitch (degrees).
 */
export function overviewView(region='seoul',canvas={},insets={},{bearing,sky,middle}={}) {
  const {points,west,east,south,north,key}=groundOf(region),size=sizeOf(canvas);
  const {width,height}=size,{left=0,right=0,top=0,bottom=0}=insets,{across,upward}=lens(size),shape=height>width?'tall':'wide';
  const anchor=onEarth((west+east)/2,(south+north)/2),look=LOOKS[key],heading=bearing??look[shape];
  // Inside the free part, less the room the names beside and under the vertiports need, in the same -1 to 1.
  const inX=x=>x/width*2-1,inY=y=>1-y/height*2,name=Math.min(58,width*.09);
  const horizon=1-2*(sky??SKY[shape]);
  const free={left:inX(left+name),right:inX(width-right-name),top:Math.min(inY(top+30),horizon-.07),bottom:inY(height-bottom-46)};
  const goalX=(free.left+free.right)/2,wanted=inY(top+(height-top-bottom)*(middle??MIDDLE[shape]));
  // Stands so far from the middle of the region that its vertiports just fit, the horizon where it is wanted.
  let view=null;
  const stand=distance=>{
    let aimX=goalX,aimY=wanted,pitch=-24,box;
    view={...placeOf(anchor),height:distance*.4,heading,pitch};
    for(let turn=0;turn<9;turn++){
      const axes=axesAt(view,heading,pitch),ray=[0,1,2].map(i=>axes.forward[i]+axes.right[i]*aimX*across+axes.up[i]*aimY*upward);
      const long=Math.hypot(...ray);
      view={...placeOf(anchor.map((v,i)=>v-ray[i]/long*distance)),heading,pitch};
      box={left:9,right:-9,bottom:9,top:-9};
      for(const p of points){
        const at=projectFrom(view,size,p);
        if(!at)return false;
        box.left=Math.min(box.left,at.x);box.right=Math.max(box.right,at.x);box.bottom=Math.min(box.bottom,at.y);box.top=Math.max(box.top,at.y);
      }
      // Its middle in the middle of the free part, unless the lower or the upper edge says otherwise.
      const tallness=box.top-box.bottom;
      const goalY=Math.min(free.top-tallness/2,Math.max(free.bottom+tallness/2,wanted));
      aimX+=goalX-(box.left+box.right)/2;aimY+=goalY-(box.bottom+box.top)/2;
      pitch=-(horizonDip(view.height)+Math.atan(horizon*upward)/RAD);
    }
    return view.height>=look.least&&box.right-box.left<=free.right-free.left&&box.top-box.bottom<=free.top-free.bottom;
  };
  let near=Math.log(18000),far=Math.log(3e6);
  for(let turn=0;turn<24;turn++){const between=(near+far)/2;if(stand(Math.exp(between)))far=between;else near=between;}
  stand(Math.exp(far));
  return view;
}

// What windows and bars take of the canvas, each from the side it stands along. All of them rectangles on the screen
// (getBoundingClientRect). A window that covers most of the map leaves the view as if half of it were free.
export function coveredSides(canvas,covers) {
  const sides={left:0,right:0,top:0,bottom:0},width=canvas.right-canvas.left,height=canvas.bottom-canvas.top;
  if(!(width>0&&height>0))return sides;
  for(const r of covers){
    if(Math.min(canvas.right,r.right)<=Math.max(canvas.left,r.left)||Math.min(canvas.bottom,r.bottom)<=Math.max(canvas.top,r.top))continue;
    const [[side,taken]]=[['left',r.right-canvas.left,width],['right',canvas.right-r.left,width],
      ['top',r.bottom-canvas.top,height],['bottom',canvas.bottom-r.top,height]].sort((a,b)=>a[1]/a[2]-b[1]/b[2]);
    sides[side]=Math.max(sides[side],Math.min(taken,(side==='left'||side==='right'?width:height)*.5));
  }
  return sides;
}

// The same panel can stand to the right of a wide map or below an upright one.
// Only count bars across the aircraft, once we know where that leaves it.
// "across" uses the height as its unit because the lens gives us a vertical field of view.
export function followCover(box, panels, bars) {
  const width=box.right-box.left, height=box.bottom-box.top;
  if(!(width>0&&height>0))return {top:0,bottom:0,across:0};
  const sides=coveredSides(box,panels);
  let {top,bottom}=sides;
  const x=(box.left+box.right+sides.left-sides.right)/2, middle=(box.top+box.bottom)/2;
  const wing=panels.length?Math.min(.13*width,.21*height):0;
  for(const r of bars){
    if(r.left>x+wing||r.right<x-wing||!(r.bottom>r.top&&r.right>r.left))continue;
    if(r.top>=middle)bottom=Math.max(bottom,box.bottom-r.top);
    else if(r.bottom<=middle)top=Math.max(top,r.bottom-box.top);
  }
  return {top,bottom,across:(sides.left-sides.right)/height};
}

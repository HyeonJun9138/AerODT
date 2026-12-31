// The land from some kilometres up to the edge of space: one land, in the colours of the season.
//
// From there the map's photographs fall apart. Every level and every sheet of them was taken in a season of its own,
// under a veil of its own, and the sea has squares cut out of it: a river changed its colour three times along its
// course, and in winter the bay before Incheon was a brown field. So the overview (overview_share.js) takes from the
// photographs only what is good in them, the fine light and dark, and the colour of the land from a map made for it by
// tools/visual_assets/build_overview_land.py: how much of a place is wood, town and water, which way it slopes, and one
// thing more that tells the parts of each apart. What a wood looks like in winter is told by season_palette.js, here as
// everywhere.
//
// One picture serves a whole region, fine in its middle and coarser outwards as far as the horizon, and it is there
// from the first moment: what the network still has to bring sharpens the land and never changes it.
//
// The stage of the ground (ground_surface.js) calls aerodtOverland() and mixes it in by the share of the overview.
import {handheld} from './memory_class.js';
import {overviewShare} from './overview_share.js';
import {GROUND_GRIDS} from './ground_grids.js';
import {SEASON_PALETTE} from './season_palette.js';

export const LAND_ROOT='/visual-assets/environment/overview_land/';
// The picture is `side` pixels wide and high. A pixel at x metres from its middle covers (x + near)^2 / near times one
// and the same number, so that the rim is `reach` metres out; `steepest` is the rise in a metre it can hold.
export const LAND_MAP=Object.freeze({side:2048,near:45000,reach:600000,steepest:.5});
// The plane each picture is drawn on (GROUND_GRIDS) and its middle on that plane, metres east and north.
export const LAND_REGIONS=Object.freeze([
  Object.freeze({name:'capital',grid:0,middle:Object.freeze([-8839.0,-2215.1])}),
  Object.freeze({name:'ulsan',grid:1,middle:Object.freeze([-2720.9,-2218.6])}),
]);
// Asked for from this height on, which gives it the time to arrive before it is looked at.
export const LAND_FROM_M=1500;

const RIM=(LAND_MAP.reach+LAND_MAP.near)/LAND_MAP.reach;
// The place on the picture, 0..1 from west to east and from north to south, for metres from its middle.
export function landPlace(east,north){
  const one=metres=>.5+.5*RIM*metres/(Math.abs(metres)+LAND_MAP.near);
  return [one(east),1-one(north)];
}

// What the land is coloured with, sRGB 0..255, as it is seen through a few kilometres of clear air: duller than from
// close by, because leaves and the shade between them are one there. The plants are those of the season's palette.
const between=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const dull=(rgb,share)=>{const grey=.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];return rgb.map(v=>grey+(v-grey)*share);};
export function landColours(season){
  const {broadleaf,pine,lawn,meadow,reed,litter}=SEASON_PALETTE[season]??SEASON_PALETTE.summer;
  const leaves=between(broadleaf[0],broadleaf[1],.42);
  // `wood` and `pine`; the lowest and the highest of the fields: turned earth and stubble, or what grows on them.
  return {
    spring:{wood:dull(leaves,.52),pine:dull(pine,.66),earth:dull(between(litter,lawn,.30),.80),straw:dull(between(reed,lawn,.35),.62)},
    summer:{wood:dull(between(leaves,lawn,.12),.66),pine:dull(between(pine,leaves,.35),.70),earth:dull(lawn,.58),straw:dull(between(meadow,reed,.55),.56)},
    autumn:{wood:dull(between(leaves,litter,.45),.50),pine:dull(pine,.66),earth:dull(between(litter,meadow,.35),.76),straw:dull(between(reed,meadow,.25),.66)},
    winter:{wood:dull(between(leaves,litter,.20),.54),pine:dull(between(pine,leaves,.15),.62),earth:dull(between(litter,lawn,.42),.60),straw:dull(between(lawn,reed,.4),.62)},
  }[season]??landColours('summer');
}

const f=n=>Number(n).toFixed(5);
// At a corner of the mesh of the ground: where it lies on the picture's plane, in metres from its middle.
export const LAND_CORNER_GLSL=`
uniform vec3 u_landAt;     // the middle of the picture and its axes, world
uniform vec3 u_landEast;
uniform vec3 u_landNorth;
out vec2 v_landAt;
void aerodtLandCorner(){
  vec3 from=v_positionMC-u_landAt;
  v_landAt=vec2(dot(from,u_landEast),dot(from,u_landNorth));
}
`;

export const LAND_GLSL=`
uniform sampler2D u_landMap;   // left half: wood, town, water; right half: slope to the east and north, and the mark
uniform vec4 u_landLook;       // share of the overview (x), share of the light that is the sun's own (y), wet (z), snow (w)
uniform vec3 u_landSun;        // east, north, up
uniform vec3 u_landSky;        // the sky the water mirrors
uniform float u_landHigh;      // 1 where the Earth is looked at and no land any more: the photograph alone
uniform vec3 u_landWood;
uniform vec3 u_landPine;
uniform vec3 u_landEarth;
uniform vec3 u_landStraw;
in vec2 v_landAt;
// The world's photograph is of two makes: sharp and hard near by, soft further off, and where the one gives way to the
// other a straight border ran through every city. The sharp one softens towards that place, the soft one is drawn out.
// dots: metres one of its dots covers; seen: metres a point of the screen covers. A phone has several pixels to a point
// and photographs fit for points: what is told by pixels there would take their detail for blots.
vec3 aerodtEven(vec3 value,vec3 calm,float dots,float seen){
  // The tile below the eye has its photograph by one step finer than those beside it, and stood among them as a hard square.
  float near=.15+.28*smoothstep(4.,9.,seen)*(1.-2.*smoothstep(.7,1.6,dots/seen));
  return mix(value,calm,mix(mix(near,.94,smoothstep(10.,25.,seen)),-.3,smoothstep(18.,28.,dots)));
}
// photo: the photograph here and the same without its fine detail; pixel: metres a pixel covers, across and along; wide:
// metres over which that detail is taken off; slant: how flat it is looked at, cubed.
vec3 aerodtOverland(vec3 photo,vec3 soft,float covered,vec2 pixel,float seen,float wide,float dots,float slant){
  vec2 out_=abs(v_landAt)+${f(LAND_MAP.near)};
  vec2 place=vec2(.5,.5)+vec2(.5,-.5)*${f(RIM)}*v_landAt/out_;
  place=clamp(place,vec2(${f(.75/LAND_MAP.side)}),vec2(${f(1-.75/LAND_MAP.side)}));
  // The metres one of its pixels covers, east and north. Far out they are long and narrow: seen whole from the edge of
  // space, the picture is read as wide as they are long, or the coasts there were combed.
  vec2 cell=out_*out_*${(2/(LAND_MAP.side*LAND_MAP.near*RIM)).toExponential(6)};
  vec2 reach=max(pixel.y,max(cell.x,cell.y)*smoothstep(90.,210.,seen))/cell*${f(1/LAND_MAP.side)};
  vec2 across=vec2(.5*reach.x,0.),down=vec2(0.,reach.y);
  vec3 cover=textureGrad(u_landMap,vec2(.5*place.x,place.y),across,down).rgb;
  vec3 lie=textureGrad(u_landMap,vec2(.5+.5*place.x,place.y),across,down).rgb;
  float wood=cover.r,town=cover.g,water=cover.b,mark=lie.b,field=max(0.,1.-wood-town-water);

  // A photograph of a far smaller scale that only stands in for the one on its way is blots, not detail.
  covered*=1.-smoothstep(3.,6.,dots/seen);
  // The photograph's own fine light and dark, and a little of its fine colour: roofs, plots, clearings. Where a wood ends
  // at a town the map has told that already, and what it told is taken out of the photograph: laid on twice, every
  // border had a dark and a white seam.
  const vec3 LUMA=vec3(.2126,.7152,.0722),TOLD=vec3(-.16,.05,-.18);
  vec3 round=textureLod(u_landMap,vec2(.5*place.x,place.y),log2(max(1.,wide*inversesqrt(cell.x*cell.y)))).rgb;
  float l=dot(photo,LUMA),ls=dot(soft,LUMA);
  float grain=(l+.06)/(ls+.06)*(dot(round,TOLD)+.48)/(dot(cover,TOLD)+.48)-1.;
  float make=smoothstep(18.,28.,dots);
  grain=1.+grain/(1.+1.5*abs(grain))*mix(.80,.68,make)*mix(1.,.72,smoothstep(45.,120.,seen))*covered*(1.-.80*water);
  vec3 tint=((photo-l)-(soft-ls))*(mix(.40,.08,make)*covered*(1.-water));

  vec3 colour=mix(u_landWood,u_landPine,clamp(1.5*mark-.26,0.,1.))*wood
    +mix(u_landEarth,u_landStraw,mark)*field
    +(mix(vec3(.387,.386,.380),vec3(.563,.559,.542),mark)+.13*u_landWood)*town;   // a street has its trees
  // Rivers and the shallow sea are the water of the flight pass (water_surface.js openWater), grey green with silt; far
  // out the sea is deep, and over the flats the mud shows. A coast is as deep as its water, not as pale as its land.
  float shoal=mark*water*water;
  vec3 sea=mix(mix(vec3(.0180,.0520,.0860),vec3(.0450,.0690,.0680),clamp(shoal*5.,0.,1.)),vec3(.215,.198,.150),clamp(1.45*shoal-.42,0.,1.));
  colour+=sqrt(mix(sea,u_landSky*u_landSky,.02+.40*slant))*water;

  // The lit and the shaded sides of the hills, softer the further off they are.
  vec2 tilt=(lie.rg-.50196)*${f(2*LAND_MAP.steepest)}*mix(1.,.62,smoothstep(35.,190.,seen));
  // A low sun leaves half of every hill to the light of the sky, which is then nearly as strong; and seen from the edge of
  // space, where a whole range is a hand's breadth, its shades lie on one another.
  float lit=max(dot(vec3(-tilt,1.),u_landSun),0.)*inversesqrt(1.+dot(tilt,tilt))/max(u_landSun.z,.12);
  colour*=mix(1.,sqrt(min(lit,2.4)),mix(mix(.36,.20,smoothstep(45.,140.,seen)),.68,smoothstep(.10,.46,u_landSun.z))*u_landLook.y*(1.-water));
  colour=max(colour*grain+tint,0.);
  // By night the eye sees hardly any colour.
  colour=mix(dot(colour,LUMA)*vec3(.86,.97,1.15),colour,mix(.16,1.,u_gNear.w));

  if(u_landLook.z>0.)colour*=1.-smoothstep(0.,.36,u_landLook.z)*(1.-water)*vec3(.20,.18,.16);
  if(u_landLook.w>0.){
    // Snow lies on fields whole, in towns on roofs and yards, in a wood between the crowns.
    float deep=smoothstep(.02,.62,u_landLook.w),lies=deep*(field*.94+town*.56+wood*mix(.42,.20,mark));
    colour=mix(colour,vec3(.84,.87,.90)*mix(1.,sqrt(min(lit,1.5)),.6)*mix(1.,grain,.55),lies);
  }
  // Beyond the picture's rim there is the photograph alone, and from the height at which that rim comes into view.
  float rim=smoothstep(${f(LAND_MAP.reach*.86)},${f(LAND_MAP.reach*.985)},max(out_.x,out_.y)-${f(LAND_MAP.near)});
  return mix(colour,photo,max(rim,u_landHigh)*covered);
}
`;

const clamp=(value,low,high)=>Math.min(high,Math.max(low,value));

// How far the land has given way to the Earth.
export const HIGH_M=[380000,1000000];
export function highShare(heightM){
  const t=clamp(((Number.isFinite(heightM)?heightM:0)-HIGH_M[0])/(HIGH_M[1]-HIGH_M[0]),0,1);return t*t*(3-2*t);
}

// Where the eye is and how high: on the flat map as high as it is wide, as globe.js viewHeight has it.
export function landEye(C,scene){
  const camera=scene?.camera,at=camera?.positionCartographic,{left,right}=camera?.frustum??{};
  if(!at||scene.mode===undefined||scene.mode!==C.SceneMode?.SCENE2D||!(right>left))return at;
  return {longitude:at.longitude,latitude:at.latitude,height:right-left,flat:true};
}
// The flat map has no houses standing on it: its streets are the photograph's alone, which stays for twice as far.
export const landShare=at=>overviewShare(at.flat?.5*at.height:at.height);

export class OverviewLand{
  constructor(C,scene,{phone=handheld(),read=(url,options)=>fetch(url,options)}={}){
    Object.assign(this,{C,scene,phone,read});
    this.side=phone?LAND_MAP.side/2:LAND_MAP.side;
    const v=(x=0,y=0,z=0)=>new C.Cartesian3(x,y,z);
    this.values={
      u_landLook:C.Cartesian4?new C.Cartesian4(0,1,0,0):{x:0,y:1,z:0,w:0},u_landSun:v(.4,-.5,.76),u_landSky:v(.62,.70,.77),
      u_landWood:v(),u_landPine:v(),u_landEarth:v(),u_landStraw:v(),u_landAt:v(),u_landEast:v(1),u_landNorth:v(0,1),
    };
    this.uniforms={u_landMap:()=>this.texture??scene.context?.defaultTexture};
    for(const name of Object.keys(this.values))this.uniforms[name]=()=>this.values[name];
    // How high the eye is, is asked at every draw: a second picture of the scene (shared_view_camera.js) has an eye of its own.
    this.uniforms.u_landLook=()=>{
      const look=this.values.u_landLook,at=this.worth>0?landEye(C,scene):null;
      if(at)look.x=this.worth*landShare(at);
      return look;
    };
    this.uniforms.u_landHigh=()=>highShare(landEye(C,scene)?.height);
    this.maps=new Map();
  }
  get texture(){return this.shown?.texture??null;}
  // The region whose picture is the finer one here. The one that is shown is only left for one clearly nearer.
  regionAt(at){
    const degrees=180/Math.PI,apart=({grid})=>Math.hypot((at.longitude*degrees-GROUND_GRIDS[grid][0])*.8,at.latitude*degrees-GROUND_GRIDS[grid][1]);
    let next=this.region??LAND_REGIONS[0];
    for(const region of LAND_REGIONS)if(apart(region)<apart(next)*(this.region?.8:1))next=region;
    return next;
  }
  // The light and the sky of the scene's look (scene_look.js lookParameters).
  setLight(parameters,sun){
    const {u_landSun:to,u_landSky:sky}=this.values,horizon=parameters?.tones?.horizon;
    to.x=sun.x;to.y=sun.y;to.z=sun.z;
    if(!Array.isArray(horizon)||!horizon.every(Number.isFinite))return;
    // Seen from high above, water shows the sky a good way up: bluer than its rim, unless a deck of cloud lies over it.
    const clear=1-clamp(parameters.overcast??0,0,1);
    [sky.x,sky.y,sky.z]=horizon.map((v,i)=>v*(1-clear*[.34,.27,.22][i]));
  }
  // Before each picture. `photo`: a photograph is shown and no drawn map; `weather`: wet and snow, eased already; `step`:
  // how far the season may move. Returns whether it is still moving.
  update(at,photo,season,weather,step){
    const {values}=this,look=values.u_landLook;
    const share=photo>0?this.share(at):0;
    // A picture that arrives while its land is looked at already comes in over a moment.
    this.come=this.shown?Math.min(1,(this.come??0)+1.6*step):0;
    this.worth=photo>0?this.come:0;
    look.x=share*this.come;
    look.y=weather.z;look.z=weather.x;look.w=weather.y;
    let moving=share>0&&this.come<1;
    if(season!==this.season){this.season=season;this.colours=Object.entries(landColours(season)).map(([name,rgb])=>[values['u_land'+name[0].toUpperCase()+name.slice(1)],rgb]);}
    for(const [into,rgb] of this.colours){
      const first=into.x+into.y+into.z===0;
      for(const [i,axis] of ['x','y','z'].entries()){
        const to=rgb[i]/255,by=to-into[axis];
        if(first||Math.abs(by)<=step)into[axis]=to;else{into[axis]+=Math.sign(by)*step;moving=true;}
      }
    }
    return moving;
  }
  share(at){
    if(!at||!this.C.Texture||!this.scene.context)return 0;
    const region=this.regionAt(at);
    if(region!==this.region||!this.maps.has(region.name))if(at.height>LAND_FROM_M){this.region=region;this.load(region);}
    const wanted=this.maps.get(this.region?.name);
    if(wanted?.texture&&this.shown!==wanted){
      // The other region's picture serves until this one is there, and then only its sharpness changes.
      const before=this.shown;this.shown=wanted;this.stand(wanted.region);
      if(before)this.drop(before);
    }
    return this.shown?landShare(at):0;
  }
  stand({grid,middle}){
    const {C,values}=this,origin=C.Cartesian3.fromDegrees(...GROUND_GRIDS[grid],0),frame=C.Transforms.eastNorthUpToFixedFrame(origin),{u_landAt:at,u_landEast:east,u_landNorth:north}=values;
    C.Cartesian3.fromElements(frame[0],frame[1],frame[2],east);
    C.Cartesian3.fromElements(frame[4],frame[5],frame[6],north);
    at.x=origin.x+east.x*middle[0]+north.x*middle[1];at.y=origin.y+east.y*middle[0]+north.y*middle[1];at.z=origin.z+east.z*middle[0]+north.z*middle[1];
  }
  load(region){
    if(this.gone||this.maps.has(region.name))return;
    const controller=new AbortController(),{signal}=controller,opened=new Set();
    const release=()=>{for(const bitmap of opened)bitmap.close?.();opened.clear();};
    const map={region,texture:null,cancel(){controller.abort();release();}};
    this.maps.set(region.name,map);
    const {side}=this,read=async part=>{
      const response=await this.read(LAND_ROOT+region.name+'_'+part+'.webp',{signal});
      if(!response.ok)throw new Error('no map of the land');
      const blob=await response.blob();
      if(signal.aborted)return;
      const plain={premultiplyAlpha:'none',colorSpaceConversion:'none'},whole=await createImageBitmap(blob,side===LAND_MAP.side?plain:{...plain,resizeWidth:side,resizeHeight:side,resizeQuality:'medium'});
      // Decoding can finish after cancellation or after the other half failed.
      if(signal.aborted){whole.close?.();return;}
      opened.add(whole);
      if(whole.width!==side||whole.height!==side)throw new Error('a map of another size');
      return whole;
    };
    map.ready=Promise.all([read('cover'),read('lie')]).then(parts=>{
      if(signal.aborted)return;
      const {C}=this,edge=C.TextureWrap.CLAMP_TO_EDGE;
      const texture=new C.Texture({context:this.scene.context,width:2*side,height:side,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,flipY:false,preMultiplyAlpha:false,
        sampler:new C.Sampler({wrapS:edge,wrapT:edge,minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR,
          maximumAnisotropy:Math.max(1,Math.min(this.phone?4:8,C.ContextLimits?.maximumTextureFilterAnisotropy??1))})});
      try{
        parts.forEach((source,i)=>texture.copyFrom({source,xOffset:i*side,skipColorSpaceConversion:true}));
        texture.generateMipmap();
        if(signal.aborted)return;
        map.texture=texture;this.scene.requestRender?.();
      }finally{if(map.texture!==texture)texture.destroy();}
    }).catch(()=>{map.failed=true;controller.abort();}).finally(()=>{release();map.cancel=null;});
  }
  drop(map){
    map.cancel?.();
    this.maps.delete(map.region.name);
    if(map.texture&&!map.texture.isDestroyed?.())map.texture.destroy();
    map.texture=null;
  }
  clear(){
    this.gone=true;
    for(const map of [...this.maps.values()])this.drop(map);
    this.shown=null;
  }
}

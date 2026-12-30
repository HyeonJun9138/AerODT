// The land, its lamps and its air as they look from the height of an airliner up to the edge of space. Both programs of the
// air pass hold this part and nothing else decides what is seen from up there, so either of them can draw it: the plain one,
// which is linked in half a second and costs little, does (atmosphere_pass.js). How much of it shows is overview_share.js.
//
// Haze lies in the lowest one and a half kilometres and is what the weather makes of it. Above it stands the clean air,
// eight kilometres of it: next to nothing straight down, and towards the horizon enough to turn all land blue and then into
// the sky. Everything here reads with textureLod, so it may be called below a branch.
import {EARTH_RADIUS_M} from './scene_look.js';
import {RAYLEIGH,RAYLEIGH_LUMINANCE} from './sky_radiance.js';
import {FAR_LEVELS} from './far_lights_raster.js';
import {CLOUDS_ABOVE_GLSL} from './clouds_above.js';

const AIR_M=8000,AIR_TINT=RAYLEIGH.map((v,n)=>.45*v/RAYLEIGH_LUMINANCE+.55*[.84,1.08,1.26][n]);
const number=x=>{const s=String(Number(x.toPrecision(6))),f=/[.e]/.test(s)?s:`${s}.`;return x<0?`(${f})`:f;};
// One level of the lamps (far_lights_raster.js), at a place in metres east and north of the region's middle.
const lamps=(name,{metres,texels,north,x,y,stacked})=>`
vec4 ${name}(vec2 site){
  vec2 at=clamp((site-vec2(0.,${number(north)}))*${number(1/metres)}+${number(texels/2)},vec2(.5),vec2(${number(texels-.5)}));
${stacked?`  vec2 block=floor(at/512.);
  at=clamp(at-block*512.,vec2(.5),vec2(511.5))+vec2(0.,(block.y*2.+block.x)*512.);
`:''}  vec4 light=textureLod(u_streetAtlas,(at+vec2(${number(x)},${number(y)}))*vec2(${1/2048},${1/4096}),0.);
  return light*light;
}`;
// How far inside its square a place lies, in metres.
const inside=({metres,texels,north})=>`${number(metres*texels/2)}-max(off.x,abs(site.y-${number(north)}))`;
// What the program of the city brings along anyway (night_street_shader.js).
export const LAMPS_GLSL=`
uniform vec3 u_streetEast;
uniform vec3 u_streetNorth;
uniform vec3 u_streetEye;
uniform vec3 u_streetReady;
uniform sampler2D u_streetAtlas;
`;
export const OVERVIEW_GLSL=CLOUDS_ABOVE_GLSL+`
uniform vec4 u_overview;       // how much of the view from far above this is, light of the land's lamps, how fine the land before the city has
                               // them, how brown the haze is
// How much of an air ${AIR_M/1000} km deep lies between the eye and a place on the ground d metres off, as light sees it on the average of its
// colours. Exact for a round Earth: along a flat look the air is hundreds of kilometres thick.
float leanAir(float s){return .5*s+sqrt(.25*s*s+${number(2*AIR_M/(Math.PI*EARTH_RADIUS_M))});}
float thinAir(float h0,float h1,float mu,float d){
  float s1=max(0.,-(mu*(EARTH+h0)+d)/(EARTH+h1));
  float depth=${number(RAYLEIGH_LUMINANCE*AIR_M)}*max(0.,exp(-max(h1,0.)/${number(AIR_M)})/leanAir(s1)-exp(-max(h0,0.)/${number(AIR_M)})/leanAir(max(0.,-mu)));
  // A camera, and an eye that is used to it, takes the thinnest veil away.
  return depth*mix(.5,1.,smoothstep(.25,1.4,depth));
}
// A thread of light that fills a part of a square is brighter than the square is on the average.
const float FRONT_GAIN=1.15,NEAR_GAIN=1.7,LAND_GAIN=3.4,WIDE_GAIN=4.6;
// Three wavelengths alone leave the red of brown winter land and make violet of it. A camera sees blue.
const vec3 AIR_BLUE=vec3(${AIR_TINT.map(number).join(',')});
${lamps('lampsFront',FAR_LEVELS.front)}
${lamps('lampsNear',FAR_LEVELS.near)}
${lamps('lampsLand',FAR_LEVELS.land)}
${lamps('lampsWide',FAR_LEVELS.wide)}
// The street lamps one by one in squares of 40 m, as far as the whole of them is laid (night_road_raster.js, city).
vec4 lampsCity(vec2 site){
  vec4 light=textureLod(u_streetAtlas,clamp(site/40.+vec2(1024.,512.),vec2(.5),vec2(2047.5,1023.5))*vec2(${1/2048},${1/4096}),0.);
  return light*light;
}
// What the ground sends up at a pixel that covers wide metres across the look and deep along it. The finest map that is not
// finer than the pixel tells it; four places along the look stand for its depth.
vec4 lampsBelow(vec2 site,vec2 along,float wide,float deep){
  float grain=max(wide,deep*.3);
  vec2 off=abs(site);
  float sharp=1.-smoothstep(42.,100.,grain);
  float city=mod(u_streetReady.x,256.)>254.5?sharp*smoothstep(200.,3000.,min(40960.-off.x,20480.-off.y)):0.;
  float front=(1.-city)*sharp*u_overview.z*smoothstep(0.,2600.,${inside(FAR_LEVELS.front)});
  float near=(1.-city-front)*smoothstep(0.,8000.,${inside(FAR_LEVELS.near)})*(1.-smoothstep(100.,320.,grain));
  float land=(1.-city-front-near)*smoothstep(0.,26000.,${inside(FAR_LEVELS.land)})*(1.-smoothstep(420.,1300.,grain));
  float far=1.-city-front-near-land;
  vec4 sum=vec4(0.);
  vec2 stride=along*deep*.25;
  for(int i=0;i<4;i++){
    vec2 at=site+stride*(float(i)-1.5);
    if(city>.004)sum+=city*lampsCity(at);
    if(front>.004)sum+=front*FRONT_GAIN*lampsFront(at);
    if(near>.004)sum+=near*NEAR_GAIN*lampsNear(at);
    if(land>.004)sum+=land*LAND_GAIN*lampsLand(at);
    if(far>.004)sum+=far*WIDE_GAIN*lampsWide(at);
  }
  // The map of the city's streets does not know which of its light lies on water.
  if(city>.004)sum.b=mix(sum.b,4.*NEAR_GAIN*lampsNear(site).b,city);
  return sum*.25*smoothstep(0.,60000.,${inside(FAR_LEVELS.wide)});
}
// A town by night is not painted, it is made of points: lamps, signs and lit windows, each of its own strength and colour. Every
// lot of the ground has one. x: how much more of it a pixel gets than the ground does on the average, y: the same, weighed by
// how white each is.
vec2 pointsOf(vec2 site,vec2 way,vec2 pixel,float lot){
  vec2 at=site/lot,first=floor(at-.5),size=max(pixel/lot*.66,vec2(.13)),sum=vec2(0.);
  for(int i=0;i<4;i++){
    vec2 cell=first+vec2(i&1,i>>1);
    vec3 q=fract(cell.xyx*vec3(.1031,.1030,.0973));q+=dot(q,q.yxz+33.33);
    vec3 own=fract((q.xxy+q.yzz)*q.zyx);
    vec2 off=at-cell-.5-(own.xy-.5)*.7,r=vec2(off.x*way.y-off.y*way.x,dot(off,way))/size;
    // Few are strong and most are weak: the mean of the sixth power is a seventh.
    float z=own.z*own.z,strong=.14+.86*7.*z*z*z;
    sum+=vec2(1.,fract(own.z*57.3))*(strong*exp(-dot(r,r)));
  }
  return sum/(3.1416*size.x*size.y);
}
// Lots smaller than a pixel join to larger ones, so that the field keeps its grain from any height, and far off it is even.
vec2 pointsBelow(vec2 site,vec2 way,float wide,float deep){
  const vec2 EVEN=vec2(1.,.5);
  float level=clamp(log2(deep/34.),0.,2.),first=min(floor(level),1.),plain=smoothstep(140.,520.,deep);
  if(plain>=1.)return EVEN;
  vec2 pixel=vec2(wide,deep);
  vec2 points=mix(pointsOf(site,way,pixel,36.*exp2(first)),pointsOf(site,way,pixel,72.*exp2(first)),level-first);
  return mix(points,EVEN,max(plain,.18*level));
}
// The land by night: what the moon leaves of it, and the lamps.
vec3 nightLand(vec3 color,vec3 seen,float mu,float h0,float h1,float d,float night){
  // Moonlight has little colour and an eye in the dark sees none: wood is black, a field and a roof a blue grey. What shines
  // by itself, a line of the map or a lit deck, is brighter than any land by night and stays.
  float own=dot(color,vec3(.2126,.7152,.0722)),lit=smoothstep(.20,.42,own);
  color=mix(color,mix(vec3(own),color,.25)*vec3(.42,.62,1.06),night*(1.-lit));
  if(u_overview.y<=0.)return color;
  vec2 way=vec2(dot(seen,u_streetEast),dot(seen,u_streetNorth));
  float steep=max(.02,-(mu*(EARTH+h0)+d)/(EARTH+h1)),wide=2.*d/(czm_viewport.w*czm_projection[1][1]);
  vec2 site=u_streetEye.xy+way,along=way/max(1.,length(way));
  vec4 light=lampsBelow(site,along,wide,wide/steep);
  // From near by there is dark between the lamps. A pixel that holds a whole block of houses holds their light.
  float power=light.r+light.g,crowd=smoothstep(8.,64.,wide/steep);
  vec3 sent=vec3(1.,.47,.16)*light.a*mix(.13,.55,crowd)+vec3(1.,.62,.30)*light.b*16./(1.+20.*light.b);
  if(power>.002){
    // An avenue is a thread that stands out of the lanes beside it, and those are points in the dark.
    float white=light.g/power,thread=power*power/(power+.09);
    vec2 points=pointsBelow(site,along,wide,wide/steep);
    float hue=points.y/max(points.x,.02);
    vec3 warm=mix(vec3(1.,.48,.13),vec3(1.,.86,.64),clamp(white*white*1.5,0.,1.));
    vec3 lamp=mix(vec3(1.,.44,.11),vec3(1.,.86,.64),clamp(white*white*1.5+(hue-.42)*1.4,0.,1.));
    lamp=mix(lamp,vec3(.80,.91,1.),smoothstep(.80,.93,hue)*.8);
    sent+=warm*thread*mix(9.,19.,crowd)*(.70+.30*points.x)+lamp*power*mix(.42,1.45,crowd)*points.x;
  }
  return 1.-(1.-color)*exp(-sent*u_overview.y*(1.-.8*lit));
}
// The ground as the hour has it: the last sun on the slopes that look at it and the long shade of the hills, or the night.
vec3 landBelow(vec3 color,vec3 seen,vec3 ray,vec3 up,float mu,float h0,float h1,float d){
  if(u_lowSun.w>0.){
    seeHills(ray*d);
    // Brown winter land would glow like clay: from up here one sees through the air that has the colour, not the clay itself.
    vec3 gold=lowLight(color,vec4(up,0.),ray,hillSeen.x,true,0.);
    gold=mix(vec3(dot(gold,vec3(.2126,.7152,.0722))),gold,.62)*vec3(.98,1.01,1.05);
    color=mix(color,gold,u_lowSun.w);
  }
  float night=1.-smoothstep(0.,.3,u_sun.z);
  return night>0.||u_overview.y>0.?nightLand(color,seen,mu,h0,h1,d,night):color;
}
// The clouds between the eye and what lies d metres off, in the air before them (tint: which colours the haze takes most of).
float opticalDepth(float h0,float h1,float d);
vec3 behindClouds(vec3 color,vec3 ray,float mu,float h0,float d,vec3 haze,vec3 tint,float share){
  float reach;
  vec4 seen=cloudsBelowPixel(ray,mu,h0,d,reach);
  if(seen.a<.003)return color;
  vec3 cloud=cloudColor(vec4(seen.rg,0.,seen.a));
  float high=max(0.,u_overDeck.x+.6*u_overDeck.y);
  // By night the towns under them shine through.
  float dark=1.-smoothstep(0.,.3,u_sun.z);
  cloud*=mix(vec3(1.),vec3(.56,.76,1.12),dark);
  if(u_overview.y>0.){
    vec4 below=lampsLand(u_streetEye.xy+vec2(dot(ray,u_streetEast),dot(ray,u_streetNorth))*reach);
    cloud=1.-(1.-cloud)*exp(-vec3(1.,.70,.42)*(below.a*3.+(below.r+below.g)*.2)*u_overview.y);
  }
  vec3 taken=opticalDepth(h0,high,reach)*u_haze.z*tint+thinAir(h0,high,mu,reach)*AIR_BLUE;
  return mix(color,haze+(cloud-haze)*exp(-taken),seen.a*share*(1.-.3*dark*(1.-u_overSun.y)));
}
// What the moon makes of the haze over dark land.
const vec3 MOON_HAZE=vec3(.140,.228,.366);
// Ninety kilometres up the air itself glows a little, green as a firefly. One looks along that sheet towards the horizon and
// through it overhead.
vec3 airGlow(float h0,float mu){
  float r=(EARTH+h0)/(EARTH+90000.),q=r*r*(1.-mu*mu),depth=1.-q;
  float seen=depth>0.?1./(depth+.006)*(h0>90000.&&mu>0.?0.:1.):exp(depth*900.)*(mu<0.||h0<90000.?166.:0.);
  return vec3(.00019,.00036,.00026)*seen;
}
`;

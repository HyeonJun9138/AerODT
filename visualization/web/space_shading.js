// The Earth seen from space: sunlight and night on the ground, the air around it,
// clouds, city lights and the sun's glint on the sea. Two passes over a shell just
// above the globe, drawn after the globe and before anything that stands in front:
//
//   shade  multiplies the globe's own (unlit) picture by the light that reaches it:
//          the sun through the air, a little skylight past the terminator, cloud shadow,
//          and what the air takes out on the way back to the eye;
//   light  adds what the air scatters towards the eye, the clouds, city lights and the
//          glint, with a screen blend so a bright surface is not driven past white.
//
// The sun is the scene clock's sun unless the view places it (setSun): at a given
// direction, or overhead everywhere for an evenly lit Earth with no night side.
// Presentation only: nothing here is a twin state, an observation or anything an orbit
// is computed from. The shell writes
// no depth, so satellites, orbits and labels in front of the Earth are left as they are.
//
// Single scattering, Rayleigh and Mie, with the optical depth towards the sun taken from
// a Chapman-function approximation (within 6% of a numerical integral for every angle).
//
// The cloud map is about 10 km a pixel and the city lights about 5 km. Closer than that,
// a magnified map is read as a cubic B-spline (no texel squares), and the clouds get
// detail finer than their map from fractal noise over the sphere (cloudDetail).
//
// Cost (2026-12-20, 4K on an Intel UHD 770, the Earth filling the view): 64, 74 and 89 ms
// a frame at low, medium and high before, 20 ms without the shading. A ray that stays in
// the planet's shadow scatters nothing and is not stepped, the night airglow is not
// integrated on the day side, and the two transmittances of a step are taken out at once.
// A ray that lands needs few steps (3% at six against a fine integral, for every angle); a
// ray past the limb crosses thick air at its closest approach and takes each step out as a
// whole segment (1% at eight, where the middle-of-step rule was 20% off at ten).
import {handheld,HANDHELD} from './memory_class.js';

// `steps` along a ray past the limb and `ground` along one that lands, `detail` octaves of
// cloud detail, `cubic` whether a magnified map is read as a cubic B-spline.
export const SPACE_SHADING_QUALITY=Object.freeze({low:{steps:6,ground:5,detail:0,cubic:false},medium:{steps:10,ground:6,detail:4,cubic:true},
  high:{steps:16,ground:8,detail:6,cubic:true}});
export const ATMOSPHERE_TOP_M=120000;
// Below this camera height the shell would cut through the ground; the built-in sky and
// lighting take over (space_scene.js).
export const SHADING_MIN_HEIGHT_M=30000;
// With their detail the clouds stay sharp down to the heights satellites fly; below that
// they thin out, so the close-up imagery that comes in near the ground is not hidden.
export const CLOUD_FADE_HEIGHTS_M=Object.freeze([60000,400000,6000000]);
export const CLOUD_NEAR_OPACITY=.25;
export const CLOUD_ORBIT_OPACITY=.9;

const smooth=(low,high,value)=>{const t=Math.max(0,Math.min(1,(value-low)/(high-low)));return t*t*(3-2*t);};
// How much of the cloud map is drawn at this camera height.
export function cloudOpacity(height){
  const h=Number.isFinite(height)?height:Infinity,[ground,orbit,far]=CLOUD_FADE_HEIGHTS_M;
  if(h>=far)return 1;
  if(h<=orbit)return CLOUD_NEAR_OPACITY+(CLOUD_ORBIT_OPACITY-CLOUD_NEAR_OPACITY)*smooth(ground,orbit,h);
  return CLOUD_ORBIT_OPACITY+(1-CLOUD_ORBIT_OPACITY)*smooth(orbit,far,h);
}
// One tile of random values for the cloud detail (valueNoise in the shaders). Its second
// channel is the first moved by (37, 17), the next layer of a 3D lattice, so one filtered
// read gives two layers. Seeded: every page draws the same clouds.
export const NOISE_TILE=256;
export function noiseTile(size=NOISE_TILE,seed=0x5eed){
  let state=seed>>>0;
  const next=()=>{state=(state+0x6D2B79F5)>>>0;let t=state;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return (t^(t>>>14))>>>0;};
  const values=new Uint8Array(size*size);
  for(let i=0;i<values.length;i++)values[i]=next()&255;
  const pixels=new Uint8Array(size*size*2);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const i=y*size+x;
    pixels[2*i]=values[i];pixels[2*i+1]=values[((y+17)%size)*size+(x+37)%size];
  }
  return pixels;
}
// The shell stays below the camera so it is always seen from outside.
export function shellHeight(cameraHeight){
  return Math.max(0,Math.min(ATMOSPHERE_TOP_M,.8*(Number.isFinite(cameraHeight)?cameraHeight:ATMOSPHERE_TOP_M/.8)));
}

export const SHELL_VS=`
in vec3 position;
uniform vec3 u_shellRadii;
out vec3 v_positionWC;
void main(){
  v_positionWC=position*u_shellRadii;
  gl_Position=czm_modelViewProjection*vec4(v_positionWC,1.0);
}`;

export const SPACE_COMMON_GLSL=`
uniform sampler2D u_lights;
uniform sampler2D u_clouds;
uniform sampler2D u_water;
uniform sampler2D u_noise;
uniform vec3 u_airInverseRadii;
uniform vec4 u_look;   // exposure, cloud opacity, lights gain, glint
uniform vec4 u_have;   // lights, clouds, water (0 or 1), night ambient
uniform vec2 u_air;    // Rayleigh and Mie amounts, 1 for a clear standard atmosphere
uniform vec4 u_sun;    // towards the sun (world); w 1: the sun overhead everywhere
in vec3 v_positionWC;
// DETAIL (cloud detail octaves) and CUBIC (1: magnified maps read as a cubic B-spline) are
// defined by the program, as the step counts are.

const float PI_=3.14159265;
const vec3 BETA_R=vec3(5.802e-6,13.558e-6,33.1e-6);
const float BETA_M=3.996e-6;
const float BETA_ME=4.44e-6;
const float H_R=8000.0;
const float H_M=1200.0;
const float CLOUD_HEIGHT=6000.0;
const float E2=0.00669437999014;
const vec3 SKY_TINT=vec3(.55,.7,1.0);
const vec3 CITY_TINT=vec3(1.0,.68,.38);
// Night airglow: the oxygen green line, a thin layer near 95 km.
const float GLOW_HEIGHT=95000.0;
const float GLOW_WIDTH=6000.0;
const vec3 GLOW_TINT=vec3(.32,1.0,.48);

// The light for a point: the one sun, or straight overhead wherever it is looked at.
vec3 sunToward(vec3 p){return u_sun.w>.5?normalize(p):u_sun.xyz;}
float surfaceRadius(vec3 n){
  return inversesqrt(dot(n*n,czm_ellipsoidInverseRadii*czm_ellipsoidInverseRadii));
}
// Ch(x, mu) for a direction at or above the horizon, x the radius in scale heights.
float chapmanUp(float x,float mu){
  float s=sqrt(2.0*x),y=.5*s*mu;
  return s/(y+sqrt(y*y+1.2732395));
}
// Optical depth to space from height h (scale heights) over a surface of radius X
// (scale heights), in units of scale height times sea-level density. density is the
// density at h, exp(-h), for a caller that has it already.
float depthFrom(float X,float h,float mu,float density){
  float x=X+h;
  if(mu>=0.0)return density*chapmanUp(x,mu);
  float x0=x*sqrt(max(1.0-mu*mu,0.0));
  return 2.0*exp(X-x0)*sqrt(1.5707963*x0)-density*chapmanUp(x,-mu);
}
float depthToSpace(float X,float h,float mu){return depthFrom(X,h,mu,exp(-h));}
vec3 extinction(float tauR,float tauM){return exp(-(BETA_R*u_air.x*tauR+BETA_ME*u_air.y*tauM));}
// How much of the sun a point at radius r sees over ground of radius R, mu the sun's
// height there (a cosine). A ray that the planet blocks gets nothing; the last kilometres
// are softened, as the sun's own width softens the edge of the shadow.
float sunlit(float r,float R,float mu){
  return mu<0.0?smoothstep(-12000.0,4000.0,r*sqrt(max(1.0-mu*mu,0.0))-R):1.0;
}
// Where sunlit() is nothing: behind the planet and nearer the shadow's axis than the polar
// radius less the soft edge. The region is convex, so a segment that starts and ends in
// it lies in it all along.
const float SHADOW_RADIUS=6344752.0;
bool inShadow(vec3 p,vec3 L){float a=dot(p,L);return a<0.0&&dot(p,p)-a*a<SHADOW_RADIUS*SHADOW_RADIUS;}
// Transmittance from p to space along d.
vec3 toSpace(vec3 p,vec3 d){
  float r=length(p);vec3 n=p/r;float R=surfaceRadius(n);float mu=dot(n,d);
  float lit=sunlit(r,R,mu);
  if(lit<=0.0)return vec3(0.0);
  float h=max(r-R,0.0);
  return lit*extinction(H_R*depthToSpace(R/H_R,h/H_R,mu),H_M*depthToSpace(R/H_M,h/H_M,mu));
}
vec3 opticalDepthToSpace(vec3 p,vec3 d,out float tauM){
  float r=length(p);vec3 n=p/r;float R=surfaceRadius(n);float mu=dot(n,d);float h=max(r-R,0.0);
  tauM=H_M*depthToSpace(R/H_M,h/H_M,mu);
  return vec3(H_R*depthToSpace(R/H_R,h/H_R,mu));
}
// What the air leaves of light travelling from a to b (b above a, a seen from b).
vec3 between(vec3 a,vec3 b,vec3 d,bool bInside){
  float mA,mB;vec3 rA=opticalDepthToSpace(a,d,mA);
  if(!bInside)return extinction(rA.x,mA);
  vec3 rB=opticalDepthToSpace(b,d,mB);
  return extinction(max(rA.x-rB.x,0.0),max(mA-mB,0.0));
}
vec2 globeUv(vec3 p){
  float lon=atan(p.y,p.x),lat=atan(p.z,(1.0-E2)*length(p.xy));
  return vec2(lon/(2.0*PI_)+.5,lat/PI_+.5);
}
// Where this pixel falls on the equirectangular maps, with the screen-space gradients
// for mip selection. Taken before any branch: implicit derivatives inside the branches
// (ground or sky, day or night) are undefined and picked wrong mip levels by the tile.
struct Maps{vec2 uv;vec2 dx;vec2 dy;};
Maps mapsAt(vec3 p){
  Maps m;m.uv=globeUv(p);m.dx=dFdx(m.uv);m.dy=dFdy(m.uv);
  // Across the antimeridian the longitude jumps by a whole turn.
  m.dx.x-=floor(m.dx.x+.5);m.dy.x-=floor(m.dy.x+.5);
  return m;
}
float sampleMap(sampler2D t,vec2 uv,Maps m){return textureGrad(t,uv,m.dx,m.dy).r;}
// A map seen magnified (a texel over more than a pixel) read again as a cubic B-spline of
// its texels, given its bilinear read: a bilinear read shows the texel grid as
// squares there, the city lights most, since they are squared on the way out. Four reads
// of the full-size map, at a level given outright, so it may be taken inside a branch and
// only where the map is drawn.
float magnified(sampler2D t,vec2 uv,Maps m,float linear){
  if(CUBIC==0)return linear;
  vec2 size=vec2(textureSize(t,0));
  float texels=max(length(m.dx*size),length(m.dy*size));
  if(texels>=1.0)return linear;
  vec2 st=uv*size-.5,i=floor(st),f=st-i,f2=f*f,f3=f2*f;
  vec2 w0=(1.0-3.0*f+3.0*f2-f3)/6.0,w1=(4.0-6.0*f2+3.0*f3)/6.0,w2=(1.0+3.0*f+3.0*f2-3.0*f3)/6.0,w3=f3/6.0;
  vec2 g0=w0+w1,g1=w2+w3,p0=(i-.5+w1/g0)/size,p1=(i+1.5+w3/g1)/size;
  float cubic=g0.y*(g0.x*textureLod(t,p0,0.0).r+g1.x*textureLod(t,vec2(p1.x,p0.y),0.0).r)
    +g1.y*(g0.x*textureLod(t,vec2(p0.x,p1.y),0.0).r+g1.x*textureLod(t,p1,0.0).r);
  return mix(cubic,linear,smoothstep(.5,1.0,texels));
}
// Value noise on a 3D lattice from the noise tile: one filtered read gives two layers.
float valueNoise(vec3 x){
  vec3 p=floor(x),f=x-p;f=f*f*(3.0-2.0*f);p=mod(p,256.0);
  vec2 layers=textureLod(u_noise,(p.xy+vec2(37.0,17.0)*p.z+f.xy+.5)/256.0,0.0).ra;
  return mix(layers.x,layers.y,f.z);
}
// Simplex noise in 3D, about -1 to 1: Stefan Gustavson and Ian McEwan, webgl-noise
// (Ashima Arts, MIT licence, the 2021 form). Value noise cut by the sphere at a slant shows
// its lattice as straight edges and corners; this does not, so it draws the coarse layers
// of the cloud detail, the two that shape the edge a pixel sees.
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+10.0)*x);}
float simplexNoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  vec3 ns=.142857142857*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=1.79284291400159-.85373472095314*vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(.5-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 105.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
// Cloud detail finer than the cloud map (its own detail stops near 20 km): fractal noise
// over the sphere breaks the map's soft edges into the ragged shapes seen from orbit. Only
// the scales a pixel can show (foot, metres across it) are added, so a far view keeps the
// map as it is.
const float DETAIL_LARGEST_M=14000.0;
// Each finer layer is turned against the one before (a fixed rotation), so the lattice of
// the noise never lines up from layer to layer and no straight edge or corner shows.
const mat3 DETAIL_TURN=mat3(.00,.80,.60,-.80,.36,-.48,-.60,-.48,.64);
// Simplex noise read at half the scale (its features are about half a lattice cell) and
// spread to the value noise's.
const float SIMPLEX_GAIN=.5;
float cloudDetail(vec3 p,float foot){
  vec3 x=normalize(p)*(6371000.0/DETAIL_LARGEST_M);
  float sum=0.0,amp=.5,size=DETAIL_LARGEST_M;
  for(int k=0;k<DETAIL;k++){
    float shown=smoothstep(2.0,4.0,size/foot);
    if(shown<=0.0)break;
    float n=k<2?SIMPLEX_GAIN*simplexNoise(.5*x):valueNoise(x)-.5;
    sum+=amp*shown*n;
    x=DETAIL_TURN*x*2.03+vec3(5.1,-3.7,2.9);size/=2.03;amp*=.45;
  }
  return sum;
}
// How much cloud covers point p, from the cloud map's bilinear read there. The detail works
// on broken cloud and the edges of a deck, less inside a thick deck. On the map's soft fringe
// and on a thin veil it only takes cloud away: the fringe frays into a ragged edge instead of
// a glow, and no cloud appears where the map has none.
float cloudCover(float linear,vec2 uv,Maps m,vec3 p,float foot,bool detailed){
  if(u_have.y*u_look.y<=0.0||linear<=.02)return 0.0;
  float raw=magnified(u_clouds,uv,m,linear);
  float detail=0.0;
  if(DETAIL>0&&detailed&&raw>.08){
    float d=cloudDetail(p,foot);
    float body=smoothstep(.2,.42,raw)*(1.0-.7*smoothstep(.58,.9,raw));
    float fringe=smoothstep(.08,.18,raw)*(1.0-smoothstep(.3,.45,raw));
    float deck=smoothstep(.55,.85,raw);
    detail=body*mix(d,max(d,0.0),deck)+fringe*1.5*min(d,0.0);
  }
  return u_have.y*u_look.y*smoothstep(.12,.72,raw+1.6*detail);
}
// City lights finer than their map (about 5 km a texel): seen closer, a lit area breaks into
// the points and strings of its towns and roads, while the brightest cores stay whole. Noise
// at the scales the pixel can show, scaled so that it averages out to the map's brightness
// (0.15 + 4.3 times a sparkle that averages 0.197).
float lightsGrain(vec3 p,float foot,float lamp){
  float shown=DETAIL>0?smoothstep(1.5,3.0,1600.0/foot):0.0;
  if(shown<=0.0)return 1.0;
  vec3 x=normalize(p)*(6371000.0/1600.0);
  float fine=smoothstep(1.5,3.0,770.0/foot);
  float n=.55*valueNoise(x+vec3(11.3,7.7,-5.1))+.45*mix(.5,valueNoise(x*2.07+vec3(-3.1,9.2,4.4)),fine);
  return mix(1.0,.15+4.3*smoothstep(.5,.75,n),shown*(1.0-.65*smoothstep(.45,.9,lamp)));
}
vec3 display(vec3 linear){return pow(clamp(linear,0.0,1.0),vec3(1.0/2.2));}
struct View{vec3 camera;vec3 dir;float t0;float t1;bool ground;bool inside;};
// Every field is set even when the ray misses, so the caller can still take gradients.
bool viewRay(out View v){
  v.camera=czm_viewerPositionWC;
  v.dir=normalize(v_positionWC-v.camera);
  czm_ray ray=czm_ray(v.camera,v.dir);
  czm_raySegment air=czm_rayEllipsoidIntersectionInterval(ray,vec3(0.0),u_airInverseRadii);
  czm_raySegment ground=czm_rayEllipsoidIntersectionInterval(ray,vec3(0.0),czm_ellipsoidInverseRadii);
  v.inside=air.start<=0.0;
  v.t0=max(air.start,0.0);
  v.ground=ground.start>0.0&&ground.stop>0.0;
  v.t1=v.ground?ground.start:max(air.stop,0.0);
  return air.stop>0.0&&v.t1>v.t0;
}
// The ground point for a ray that lands, else the ray's closest approach (the limb).
vec3 surfacePoint(View v){
  return v.camera+v.dir*(v.ground?v.t1:clamp(-dot(v.camera,v.dir),v.t0,max(v.t1,v.t0)));
}
`;

// The light on the ground, as a factor on the globe's noon picture.
export const SHADE_FS=`
void main(){
  View v;bool seen=viewRay(v);
  vec3 P=surfacePoint(v);
  vec3 L=sunToward(P);
  vec3 N=normalize(P*czm_ellipsoidInverseRadii*czm_ellipsoidInverseRadii);
  float cosS=dot(N,L);
  Maps maps=mapsAt(P);
  float foot=max(length(dFdx(P)),length(dFdy(P)));
  // The cloud the sun's ray to this ground passes through on its way down.
  vec3 under=P+L*(CLOUD_HEIGHT/max(cosS,.08));
  vec2 underUv=globeUv(under);
  float overhead=sampleMap(u_clouds,underUv,maps);
  if(!seen)discard;
  if(!v.ground){
    // Starlight through the limb: the air in front of the sky box.
    vec3 entry=v.camera+v.dir*v.t0;float m;vec3 r=opticalDepthToSpace(entry,v.dir,m);
    out_FragColor=vec4(display(extinction(r.x,m)),1.0);
    return;
  }
  // The shadow is soft and dark: the map's own shape is enough, without the detail.
  float shadow=cloudCover(overhead,underUv,maps,under,foot,false);
  vec3 sun=cosS>0.0?toSpace(P,L)*cosS:vec3(0.0);
  vec3 sky=.035*SKY_TINT*smoothstep(-.22,.35,cosS);
  vec3 light=(sun+sky+u_have.w)*(1.0-.55*shadow);
  vec3 view=between(P,v.camera,-v.dir,v.inside);
  out_FragColor=vec4(display(light*view*u_look.x),1.0);
}`;

// What reaches the eye besides the ground: scattered sunlight, clouds, lights, glint.
// STEPS and GROUND_STEPS are defined by the program (lightSteps).
export const lightSteps=steps=>Math.max(2,Math.min(32,Math.round(Number.isFinite(steps)?steps:10)));
export const LIGHT_FS=`
// The air at p: its densities (Rayleigh, Mie) against sea level, how much of the sun it
// sees and its optical depth towards the sun.
struct Air{float densityR;float densityM;float lit;vec3 toSun;};
Air airAt(vec3 p,vec3 L){
  Air a;float r=length(p);vec3 n=p/r;float R=surfaceRadius(n);float h=max(r-R,0.0);
  a.densityR=exp(-h/H_R);a.densityM=exp(-h/H_M);
  float mu=dot(n,L);a.lit=sunlit(r,R,mu);a.toSun=vec3(0.0);
  if(a.lit>0.0)a.toSun=BETA_R*u_air.x*(H_R*depthFrom(R/H_R,h/H_R,mu,a.densityR))+BETA_ME*u_air.y*(H_M*depthFrom(R/H_M,h/H_M,mu,a.densityM));
  return a;
}
void scatter(View v,vec3 L,out vec3 rayleigh,out vec3 mie){
  rayleigh=vec3(0.0);mie=vec3(0.0);
  // A ray that starts and ends in the planet's shadow is dark all along.
  if(u_sun.w<.5&&inShadow(v.camera+v.dir*v.t0,L)&&inShadow(v.camera+v.dir*v.t1,L))return;
  if(v.ground){
    // A ray that lands: the samples crowd at the ground, where the air is dense, and the
    // air towards the sun and back to the eye are taken out together at each.
    vec3 tauView=vec3(0.0);
    for(int i=0;i<GROUND_STEPS;i++){
      float q=1.0-(float(i)+.5)/float(GROUND_STEPS);
      float t=v.t1-(v.t1-v.t0)*q*q,dt=2.0*(v.t1-v.t0)*q/float(GROUND_STEPS);
      Air a=airAt(v.camera+v.dir*t,L);
      float dR=a.densityR*dt,dM=a.densityM*dt;
      vec3 segment=BETA_R*u_air.x*dR+BETA_ME*u_air.y*dM;
      if(a.lit>0.0){vec3 seen=a.lit*exp(-(tauView+.5*segment+a.toSun));rayleigh+=dR*seen;mie+=dM*seen;}
      tauView+=segment;
    }
    return;
  }
  // A ray past the limb: the samples crowd at its closest approach, through thick air, and
  // each segment is taken out as a whole: of the light scattered along a segment of optical
  // depth tau, (1 - exp(-tau)) / tau reaches its end (1 - tau/2 when thin).
  float closest=clamp(-dot(v.camera,v.dir),v.t0,v.t1);
  vec3 through=vec3(1.0);
  for(int i=0;i<STEPS;i++){
    float s=(float(i)+.5)/float(STEPS),w=1.0/float(STEPS),t,dt;
    if(s<.5){float q=1.0-2.0*s;t=closest-(closest-v.t0)*q*q;dt=4.0*(closest-v.t0)*q*w;}
    else{float q=2.0*s-1.0;t=closest+(v.t1-closest)*q*q;dt=4.0*(v.t1-closest)*q*w;}
    Air a=airAt(v.camera+v.dir*t,L);
    float dR=a.densityR*dt,dM=a.densityM*dt;
    vec3 segment=BETA_R*u_air.x*dR+BETA_ME*u_air.y*dM,left=exp(-segment);
    if(a.lit>0.0){
      vec3 along=mix(1.0-.5*segment,(1.0-left)/max(segment,vec3(1e-6)),step(vec3(1e-3),segment));
      vec3 seen=a.lit*through*along*exp(-a.toSun);rayleigh+=dR*seen;mie+=dM*seen;
    }
    through*=left;
  }
}
// The airglow column along the ray: where it crosses the layer, once or twice, up to the
// ground. Integrated over each crossing on its own, so a ray grazing the layer and one
// cutting through it are both sampled where the light is.
float airglow(View v){
  float tp=-dot(v.camera,v.dir);
  float rp2=max(dot(v.camera,v.camera)-tp*tp,0.0);
  float r0=surfaceRadius(normalize(v.camera+v.dir*max(tp,0.0)))+GLOW_HEIGHT;
  float hi=r0+3.0*GLOW_WIDTH,lo=r0-3.0*GLOW_WIDTH;
  if(rp2>=hi*hi)return 0.0;
  float aHi=sqrt(hi*hi-rp2),aLo=rp2<lo*lo?sqrt(lo*lo-rp2):0.0;
  float end=v.ground?v.t1:1e20,total=0.0;
  for(int k=0;k<2;k++){
    float a=k==0?tp-aHi:tp+aLo,b=k==0?tp-aLo:tp+aHi;
    a=max(a,0.0);b=min(b,end);
    if(b<=a)continue;
    float dt=(b-a)/6.0;
    for(int i=0;i<6;i++){
      float h=length(v.camera+v.dir*(a+(float(i)+.5)*dt))-r0;
      total+=exp(-h*h/(GLOW_WIDTH*GLOW_WIDTH))*dt;
    }
  }
  return total;
}
void main(){
  View v;bool seen=viewRay(v);
  vec3 P=surfacePoint(v);
  vec3 L=sunToward(P);
  Maps maps=mapsAt(P);
  float foot=max(length(dFdx(P)),length(dFdy(P)));
  float overhead=sampleMap(u_clouds,maps.uv,maps);
  float lamp=u_have.x*sampleMap(u_lights,maps.uv,maps);
  float water=u_have.z*sampleMap(u_water,maps.uv,maps);
  if(!seen)discard;
  vec3 rayleigh,mie;scatter(v,L,rayleigh,mie);
  float mu=dot(v.dir,L);
  float g=.76;
  float phaseR=3.0/(16.0*PI_)*(1.0+mu*mu);
  float phaseM=3.0/(8.0*PI_)*((1.0-g*g)*(1.0+mu*mu))/((2.0+g*g)*pow(1.0+g*g-2.0*g*mu,1.5));
  vec3 air=PI_*(BETA_R*u_air.x*rayleigh*phaseR+BETA_M*u_air.y*mie*phaseM);
  // Airglow only shows where the layer is in the dark.
  float layerNight=smoothstep(.08,-.12,dot(normalize(P),L));
  if(layerNight>0.0)air+=GLOW_TINT*2e-8*airglow(v)*layerNight;
  vec3 color=display(air*u_look.x);
  if(v.ground){
    vec3 N=normalize(P*czm_ellipsoidInverseRadii*czm_ellipsoidInverseRadii);
    vec3 V=-v.dir;
    float cosS=dot(N,L);
    vec3 view=between(P,v.camera,V,v.inside);
    float cover=cloudCover(overhead,maps.uv,maps,P,foot,true);
    if(cover>0.0){
      // Cloud tops catch the sun a little past the terminator.
      vec3 sunOnTop=toSpace(P+N*CLOUD_HEIGHT,L)*clamp((cosS+.12)/1.12,0.0,1.0);
      vec3 cloud=(sunOnTop+.04*SKY_TINT*smoothstep(-.2,.3,cosS))*view;
      color+=cover*display(cloud*u_look.x*1.1);
    }
    float clear=1.0-cover;
    // A cloud over a town dims its lamps and does not hide them: the light comes through
    // spread out, as a warm glow on the cloud above the town (its lamps read a few map
    // levels coarser).
    float through=1.0-.7*cover;
    float night=smoothstep(.06,-.1,cosS);
    if(night*lamp>0.0){
      lamp=u_have.x*magnified(u_lights,maps.uv,maps,lamp);
      color+=display(CITY_TINT*lamp*lamp*lightsGrain(P,foot,lamp)*u_look.z*night*through*view);
    }
    if(night*cover>0.0){
      float spread=u_have.x*textureLod(u_lights,maps.uv,3.0).r;
      color+=display(CITY_TINT*spread*spread*.35*cover*u_look.z*night*view);
    }
    if(cosS>0.0&&water>0.0){
      vec3 H=normalize(L+V);
      float nh=max(dot(N,H),0.0),nv=max(dot(N,V),.05),a2=.035;
      float D=a2/(PI_*pow(nh*nh*(a2-1.0)+1.0,2.0));
      float F=.02+.98*pow(1.0-max(dot(V,H),0.0),5.0);
      vec3 glint=PI_*D*F/(4.0*nv)*toSpace(P,L)*view;
      color+=display(glint*water*clear*u_look.w*u_look.x);
    }
  }
  out_FragColor=vec4(clamp(color,0.0,1.0),1.0);
}`;

// A unit sphere, latitude rings by longitude slices; drawn scaled to the shell.
export function shellMesh(slices=256,stacks=128){
  const positions=new Float32Array((stacks+1)*(slices+1)*3),indices=new Uint16Array(stacks*slices*6);
  let p=0,q=0;
  for(let j=0;j<=stacks;j++){
    const lat=-Math.PI/2+Math.PI*j/stacks,c=Math.cos(lat),z=Math.sin(lat);
    for(let i=0;i<=slices;i++){const lon=-Math.PI+2*Math.PI*i/slices;positions[p++]=c*Math.cos(lon);positions[p++]=c*Math.sin(lon);positions[p++]=z;}
  }
  for(let j=0;j<stacks;j++)for(let i=0;i<slices;i++){
    const a=j*(slices+1)+i,b=a+slices+1;
    // Counter-clockwise seen from outside.
    indices[q++]=a;indices[q++]=a+1;indices[q++]=b;indices[q++]=b;indices[q++]=a+1;indices[q++]=b+1;
  }
  return {positions,indices};
}

// The widest an Earth picture is kept. The city lights are 8192 pixels round the equator, 43 MB on the graphics card
// with their smaller copies; a handheld page (memory_class.js) keeps every picture at a quarter of that width or less.
const EARTH_PIXELS=handheld()?HANDHELD.earthPixels:Infinity;
// Images are flipped on decode so row 0 is the south edge, which is where GLSL's t=0 is.
export async function loadGlobeImage(url,{fetchImpl=globalThis.fetch,decode=globalThis.createImageBitmap,limit=EARTH_PIXELS}={}){
  const response=await fetchImpl(url,{cache:'force-cache'});
  if(!response.ok)throw new Error(`${url}: ${response.status}`);
  const bitmap=await decode(await response.blob(),{imageOrientation:'flipY',colorSpaceConversion:'none',premultiplyAlpha:'none'});
  if(!(bitmap?.width>limit))return bitmap;
  // The same map with fewer pixels; the first decode has already turned it the right way up.
  const small=await decode(bitmap,{resizeWidth:limit,resizeHeight:Math.max(1,Math.round(bitmap.height*limit/bitmap.width)),
    resizeQuality:'medium',colorSpaceConversion:'none',premultiplyAlpha:'none'});
  bitmap.close?.();
  return small;
}

export class SpaceShading {
  // `images` maps lights/clouds/water to image URLs (any may be missing); `credits` are
  // shown while the shading is drawn.
  constructor(C,{quality='medium',images={},credits=[],load=loadGlobeImage,onError=()=>{},onLoad=()=>{}}={}){
    Object.assign(this,{C,load,onError});
    this.show=true;this.quality=SPACE_SHADING_QUALITY[quality]?quality:'medium';
    this.look={exposure:1.15,lightsGain:1,glint:.8,nightAmbient:.003,rayleigh:1,mie:.8,clouds:true,lights:true};
    this.sun={mode:'clock',direction:null};
    this.cameraHeight=Infinity;this.destroyed=false;this.onLoad=onLoad;
    this.bitmaps={};this.textures={};this.commands=null;this.programs={};this.credits=credits.map(text=>new C.Credit(text));
    this.uniformValues={shellRadii:new C.Cartesian3(),airInverseRadii:new C.Cartesian3(),look:new C.Cartesian4(),have:new C.Cartesian4(),
      air:new C.Cartesian2(),sun:new C.Cartesian4(1,0,0,0)};
    this.setImages(images);
  }
  // `clock` follows the scene's own time; `direction` lights from a fixed direction (a
  // unit vector towards the sun, Earth-fixed); `overhead` lights every place from above.
  setSun({mode='clock',direction=null}={}){
    const known=['clock','direction','overhead'].includes(mode)&&(mode!=='direction'||direction);
    this.sun=known?{mode,direction:mode==='direction'?{x:direction.x,y:direction.y,z:direction.z}:null}:{mode:'clock',direction:null};
  }
  // The sun the shader is given this frame.
  sunUniform(frameState){
    const sun=this.uniformValues.sun;
    if(this.sun.mode==='overhead'){sun.w=1;return sun;}
    const d=this.sun.mode==='direction'?this.sun.direction:frameState?.context?.uniformState?.sunDirectionWC;
    if(d&&Number.isFinite(d.x)){sun.x=d.x;sun.y=d.y;sun.z=d.z;}
    sun.w=0;return sun;
  }
  setImages(images={}){
    this.wanted={...images};
    for(const [name,url] of Object.entries(this.wanted)){
      if(!url||this.bitmaps[name]?.url===url)continue;
      const entry={url,bitmap:null};this.bitmaps[name]=entry;
      // A view that renders only on request is asked again once the picture is here.
      this.load(url).then(bitmap=>{if(this.destroyed||this.bitmaps[name]!==entry){bitmap?.close?.();return;}entry.bitmap=bitmap;this.onLoad(name);})
        .catch(error=>{if(this.bitmaps[name]===entry)this.bitmaps[name]=null;this.onError(error);});
    }
  }
  setQuality(quality){if(SPACE_SHADING_QUALITY[quality]&&quality!==this.quality){this.quality=quality;this.dropPrograms();}}
  dropPrograms(){for(const program of Object.values(this.programs))program?.destroy?.();this.programs={};if(this.commands)this.commands.light.shaderProgram=undefined;}
  texture(context,name){
    const C=this.C,entry=this.bitmaps[name];
    if(entry?.bitmap&&this.textures[name]?.url!==entry.url){
      this.textures[name]?.texture?.destroy();
      const texture=new C.Texture({context,source:entry.bitmap,flipY:false,pixelFormat:C.PixelFormat.LUMINANCE,
        sampler:new C.Sampler({wrapS:C.TextureWrap.REPEAT,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR,
          maximumAnisotropy:Math.min(8,C.ContextLimits?.maximumTextureFilterAnisotropy??1)})});
      texture.generateMipmap();
      this.textures[name]={url:entry.url,texture};
      entry.bitmap.close?.();entry.bitmap=null;
    }
    return this.textures[name]?.texture??null;
  }
  blank(context){
    const C=this.C;
    return this.blankTexture??=new C.Texture({context,pixelFormat:C.PixelFormat.LUMINANCE,
      source:{width:1,height:1,arrayBufferView:new Uint8Array([0])},flipY:false});
  }
  build(context){
    const C=this.C,{positions,indices}=shellMesh();
    const vertexBuffer=C.Buffer.createVertexBuffer({context,typedArray:positions,usage:C.BufferUsage.STATIC_DRAW});
    const indexBuffer=C.Buffer.createIndexBuffer({context,typedArray:indices,usage:C.BufferUsage.STATIC_DRAW,indexDatatype:C.IndexDatatype.UNSIGNED_SHORT});
    this.vertexArray=new C.VertexArray({context,indexBuffer,attributes:[{index:0,vertexBuffer,componentsPerAttribute:3,componentDatatype:C.ComponentDatatype.FLOAT}]});
    // 128 kB: read at its own size (no smaller copies), repeating both ways.
    this.noiseTexture=new C.Texture({context,pixelFormat:C.PixelFormat.LUMINANCE_ALPHA,flipY:false,
      source:{width:NOISE_TILE,height:NOISE_TILE,arrayBufferView:noiseTile()},
      sampler:new C.Sampler({wrapS:C.TextureWrap.REPEAT,wrapT:C.TextureWrap.REPEAT,
        minificationFilter:C.TextureMinificationFilter.LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
    const values=this.uniformValues,texture=name=>()=>(this.wanted[name]&&this.texture(context,name))||this.blank(context);
    const uniformMap={u_shellRadii:()=>values.shellRadii,u_airInverseRadii:()=>values.airInverseRadii,u_look:()=>values.look,u_have:()=>values.have,u_air:()=>values.air,
      u_sun:()=>values.sun,
      u_lights:texture('lights'),u_clouds:texture('clouds'),u_water:texture('water'),u_noise:()=>this.noiseTexture};
    const state=(source,destination)=>C.RenderState.fromCache({cull:{enabled:true,face:C.CullFace.BACK},
      depthTest:{enabled:true,func:C.DepthFunction.LESS_OR_EQUAL},depthMask:false,
      blending:{enabled:true,equationRgb:C.BlendEquation.ADD,equationAlpha:C.BlendEquation.ADD,
        functionSourceRgb:source,functionDestinationRgb:destination,
        functionSourceAlpha:C.BlendFunction.ZERO,functionDestinationAlpha:C.BlendFunction.ONE}});
    const command=renderState=>new C.DrawCommand({owner:this,vertexArray:this.vertexArray,primitiveType:C.PrimitiveType.TRIANGLES,
      renderState,uniformMap,pass:C.Pass.OPAQUE,modelMatrix:C.Matrix4.IDENTITY,
      boundingVolume:new C.BoundingSphere(C.Cartesian3.ZERO,6378137+ATMOSPHERE_TOP_M)});
    this.commands={shade:command(state(C.BlendFunction.DESTINATION_COLOR,C.BlendFunction.ZERO)),
      light:command(state(C.BlendFunction.ONE_MINUS_DESTINATION_COLOR,C.BlendFunction.ONE))};
  }
  program(context,key,fragment,defines=[]){
    const C=this.C;
    return this.programs[key]??=C.ShaderProgram.fromCache({context,attributeLocations:{position:0},
      vertexShaderSource:new C.ShaderSource({sources:[SHELL_VS]}),
      fragmentShaderSource:new C.ShaderSource({defines,sources:[SPACE_COMMON_GLSL,fragment]})});
  }
  update(frameState){
    if(this.destroyed||!this.show||!frameState.passes?.render)return;
    const C=this.C;
    if(frameState.mode!==undefined&&frameState.mode!==C.SceneMode.SCENE3D)return;
    const height=frameState.camera?.positionCartographic?.height??this.cameraHeight;
    this.cameraHeight=height;
    if(!(height>=SHADING_MIN_HEIGHT_M))return;
    const context=frameState.context;
    if(!this.commands)this.build(context);
    const quality=SPACE_SHADING_QUALITY[this.quality],steps=lightSteps(quality.steps),ground=Math.min(steps,lightSteps(quality.ground));
    const look=[`DETAIL ${Math.max(0,Math.min(8,quality.detail|0))}`,`CUBIC ${quality.cubic?1:0}`];
    this.commands.shade.shaderProgram=this.program(context,`shade_${this.quality}`,SHADE_FS,look);
    this.commands.light.shaderProgram=this.program(context,`light_${this.quality}`,LIGHT_FS,[`STEPS ${steps}`,`GROUND_STEPS ${ground}`,...look]);
    const radii=C.Ellipsoid.WGS84.radii,lift=shellHeight(height),v=this.uniformValues;
    v.shellRadii.x=radii.x+lift;v.shellRadii.y=radii.y+lift;v.shellRadii.z=radii.z+lift;
    v.airInverseRadii.x=1/(radii.x+ATMOSPHERE_TOP_M);v.airInverseRadii.y=1/(radii.y+ATMOSPHERE_TOP_M);v.airInverseRadii.z=1/(radii.z+ATMOSPHERE_TOP_M);
    v.air.x=this.look.rayleigh;v.air.y=this.look.mie;
    this.sunUniform(frameState);
    // With the sun overhead everywhere there is no night for city lights, and a glint
    // would sit at the middle of the disc wherever it is looked at: it is left out.
    const overhead=this.sun.mode==='overhead';
    v.look.x=this.look.exposure;v.look.y=cloudOpacity(height);v.look.z=this.look.lightsGain;v.look.w=overhead?0:this.look.glint;
    const have=name=>this.wanted[name]&&this.textures[name]?.url===this.wanted[name]?1:0;
    // Textures are made on first use inside the uniform map; ask once so `have` is right.
    for(const name of ['lights','clouds','water'])if(this.wanted[name])this.texture(context,name);
    v.have.x=this.look.lights===false?0:have('lights');v.have.y=this.look.clouds===false?0:have('clouds');
    v.have.z=have('water');v.have.w=this.look.nightAmbient;
    for(const credit of this.credits)frameState.creditDisplay?.addCreditToNextFrame?.(credit);
    frameState.commandList.push(this.commands.shade,this.commands.light);
  }
  isDestroyed(){return this.destroyed;}
  destroy(){
    if(this.destroyed)return;this.destroyed=true;
    this.dropPrograms();this.vertexArray?.destroy();this.blankTexture?.destroy();this.noiseTexture?.destroy();
    for(const entry of Object.values(this.textures))entry?.texture?.destroy();
    for(const entry of Object.values(this.bitmaps))entry?.bitmap?.close?.();
    this.textures={};this.bitmaps={};this.commands=null;
  }
}

// The air between the eye and the ground, and what is in the sky: one screen pass that
// fades distance into haze, lays a haze band along the horizon, draws a deck of cumulus
// and a high veil with the sun behind them, and lets the deck's shadow fall on the ground.
// It also owns the one light the scene is lit by while it is on, so the sun in the sky,
// the shading on the hills and the bright side of a cloud all agree.
//
// Presentation only. The sun here is a display choice (scene_look.js), not the clock;
// the cloud is not a weather observation and nothing a flight is flown in.
//
// It reads the frame's own depth, so anything that writes none (translucent fills,
// the soft edge of a label) takes the haze of what is behind it. That is why the map's
// lines are drawn solid and far names are faded out before the haze reaches them.
import {EARTH_RADIUS_M,SCENE_QUALITY,lookParameters,terrainFog} from './scene_look.js';
import {updateAircraftLight} from './kp2_optics.js';
import {PrecipitationVolume} from './precipitation_volume.js';
import {direct3D11,prelinkViewport} from './parallel_shader_compile.js';
import {AirframeLamps,AIRFRAME_LIGHT_GLSL} from './airframe_lighting.js';
import {HanBanks,BANK_GLSL} from './han_banks.js';
import {FlightSky} from './flight_sky.js';
import {FLIGHT_SKY_GLSL} from './sky_lighting.js';
import {ApronLighting,APRON_LIGHT_GLSL} from './deck_lights.js';
import {STREET_GLSL} from './night_street_shader.js';

export const ATMOSPHERE_STAGE='aerodt_atmosphere';
// Above this the camera is leaving the air: the pass fades out and then is not run.
export const ATMOSPHERE_FADE_HEIGHTS=[40000,160000];
const HIGH_VEIL_M=9000;
// Centre the cloud map over the flight area. Multiplying the whole longitude
// by cos(latitude) dragged the deck >1 km sideways per km north over Seoul.
const CLOUD_ORIGIN_LON=127.5*Math.PI/180,CLOUD_ORIGIN_LAT=37.5*Math.PI/180;
const EAST=[1,0,0],NORTH=[0,1,0];

export const ATMOSPHERE_SHADER=`
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
uniform vec3 u_sunDirection;   // towards the sun, world
uniform vec3 u_east;           // the ground frame under the camera, world
uniform vec3 u_north;
uniform vec4 u_haze;           // extinction at sea level (1/m), scale height (m), strength, share kept for open sky
uniform vec3 u_hazeHorizon;
uniform vec3 u_hazeSun;
uniform float u_cloudSteps;
uniform vec4 u_cloud;          // coverage, base (m), thickness (m), opacity
uniform vec3 u_cloudLit;
uniform vec3 u_cloudShade;
uniform vec3 u_sunColor;
uniform vec4 u_sun;            // disc, glow, daylight, shadow strength
uniform vec4 u_view;           // camera place on the cloud sheet (m, m), seconds, fade
uniform vec4 u_weather;        // cloud drift in m, visual rain, visual snow
uniform vec3 u_grade;          // contrast, saturation, vignette
uniform float u_exposure;
uniform float u_farEdges;
uniform vec4 u_travel; // shutter displacement in ECEF metres, clear distance round the aircraft
uniform float u_hillSeason;
uniform float u_frontMode;
uniform sampler2D u_frontColor;
uniform sampler2D u_frontWeight;
uniform sampler2D u_groundDepth;

const float EARTH=6371000.0;
const float CLOUD_SCALE=1720.0;
const vec2 CLOUD_SHEAR=vec2(.11,.05);

float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y);}
float fbm(vec2 p,int octaves){float n=0.0,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);
  for(int i=0;i<6;i++){if(i>=octaves)break;n+=a*noise(p);p=m*p+vec2(13.7,9.2);a*=.5;}return n;}

// STREET_SURFACE

// Haze thins with height. This is how much of it lies between the eye and a point d metres off.
float opticalDepth(float h0,float h1,float d){
  float H=u_haze.y,e0=exp(-max(h0,0.0)/H),e1=exp(-max(h1,0.0)/H),rise=h1-h0;
  return u_haze.x*d*(abs(rise)<1.0?e0:H*(e0-e1)/rise);
}
// ...and along a ray that never lands, out to the top of the air. Level with the horizon
// the path is long but not endless: the ground curves away under it.
float opticalDepthSky(float h0,float mu){
  float H=u_haze.y;
  return u_haze.x*exp(-max(h0,0.0)/H)*H/(max(mu,0.0)+1.0/sqrt(1.5707963*EARTH/H));
}
// Haze is brighter and warmer towards the sun.
vec3 hazeColor(vec3 ray){
  float toSun=max(dot(ray,u_sunDirection),0.0);
  return mix(u_hazeHorizon,u_hazeSun,clamp(pow(toSun,6.0)*.55+pow(toSun,48.0)*.35,0.0,1.0));
}
// Only upward rays. Factoring the difference of squares avoids subtracting
// two rounded Earth-size values when a cloud is only a few hundred metres up.
float toShell(float r0,float mu,float r1){
  float b=r0*mu,delta=(r1-r0)*(r1+r0);
  return delta/(b+sqrt(b*b+delta));
}
// A place on the cloud sheet, from a point given in metres from the eye.
vec2 sheet(vec3 fromEye){return (vec2(dot(fromEye,u_east),dot(fromEye,u_north))+u_view.xy)/CLOUD_SCALE;}
// All levels travel together. Shear is a small offset, not a difference in
// speed that tears the layers apart after a few minutes of flight.
vec2 windAt(float lift){return u_weather.xy/CLOUD_SCALE+CLOUD_SHEAR*lift;}
// How much cloud there is at a place on the sheet and a height in the deck (0 base, 1 top).
// A cumulus is widest just above its flat base and closes towards its top.
float cloudEdge(float lift){
  return .864-.77*u_cloud.x+.06*(1.0-smoothstep(.0,.23,lift))+.285*lift*lift;
}
float cloudDensity(float field,float lift,float large){
  float edge=cloudEdge(lift);
  return smoothstep(edge-.049,edge+.082,field+(large-.46)*.28);
}
#if CLOUD_STEPS > 0
// The last three octaves of fbm(p,5) can only add 0..7/32. Keep a little
// rounding margin and evaluate them only where they can affect smoothstep.
float boundedLayer(vec2 p,float lift,float large,float detail){
  mat2 m=mat2(1.6,1.2,-1.2,1.6);
  float n=.5*noise(p);
  p=m*p+vec2(13.7,9.2);n+=.25*noise(p);
  float edge=cloudEdge(lift);
  float approx=n+detail*.23+(large-.46)*.28;
  if(approx>edge-.270 && approx<edge+.084){
    p=m*p+vec2(13.7,9.2);n+=.125*noise(p);
    p=m*p+vec2(13.7,9.2);n+=.0625*noise(p);
    p=m*p+vec2(13.7,9.2);n+=.03125*noise(p);
  }
  return cloudDensity(n+detail*.23,lift,large);
}
#endif
// Subpixel windows and roof lines flash as the view moves. Keep a one-pixel
// footprint in the existing air pass. Reject flat surfaces and the outline
// of a nearby subject, even when the centre pixel belongs to the skyline.
// Project a short exposure of the moving eye. Skip the protected near
// volume and reject depth edges so the rotor and cockpit stay in focus.
vec3 flightExposure(vec3 color,vec3 ec,float d){
  if(u_travel.w<=0. || d<u_travel.w || d>1050.)return color;
  vec3 shift=czm_viewRotation*u_travel.xyz;
  float z=max(-ec.z,1.);
  vec2 px=.25*czm_viewport.zw*vec2(czm_projection[0][0],czm_projection[1][1])
           *(shift.xy+ec.xy*shift.z/z)/z;
  float extent=length(px);
  if(extent<.42)return color;
  vec2 delta=px*min(1.,2.3/extent);
  vec2 uv=delta/czm_viewport.zw;
  float weight=.23*smoothstep(.42,1.9,extent)*smoothstep(0.,14.,d-u_travel.w)
               *(1.-smoothstep(740.,1050.,d));
  vec3 original=color;
  for(int i=-1;i<=1;i+=2){
    vec2 at=v_textureCoordinates+float(i)*uv;
    float depth=textureLod(depthTexture,at,0.).r;
    vec4 other=czm_windowToEyeCoordinates(gl_FragCoord.xy+float(i)*delta,depth);
    if(abs(other.z+z*other.w)<.075*z*other.w)
      color+=weight*(textureLod(colorTexture,at,0.).rgb-original);
  }
  return color;
}

#ifdef CITY_NIGHT
// Shade existing wooded slopes in the photograph. A green roof or sports
// field lacks the relief of a hillside. Keep neutral rock, streets and water.
vec3 woodedSlope(vec3 photo,vec3 up,vec3 world,float height,float d,vec4 survey){
  if(height<44.||d<100.||d>24000.||survey.x>.01||u_sun.z<.01)return photo;
  vec3 normal=cross(surfaceAcross,surfaceAlong);
  normal*=inversesqrt(max(1.e-12,dot(normal,normal)));
  float slope=dot(normal,up);
  float leaves=photo.g-max(photo.r*.95,photo.b);
  float wood=smoothstep(.008,.057,leaves)*smoothstep(.48,.85,slope)
            *(1.-smoothstep(.982,.9998,slope))*smoothstep(44.,135.,height)
            *(1.-smoothstep(15500.,24000.,d));
  if(wood<.004)return photo;
  // Fixed in the earth frame, with fine variations removed at a distance.
  vec2 pos=(czm_viewerPositionWC+world).xy;
  float patchTone=noise(pos*.0085);
  float grain=d<4400.?(noise(pos*.084)-.5)*(1.-smoothstep(1900.,4400.,d)):0.;
  vec3 foliage=mix(vec3(.96,1.08,.91),vec3(.83,.98,.84),step(.5,u_hillSeason));
  if(u_hillSeason>1.5){
    vec3 autumn=mix(vec3(1.22,.97,.68),vec3(1.69,.8,.51),patchTone);
    vec3 winter=vec3(1.08,.87,.89);
    foliage=mix(foliage,mix(autumn,winter,step(2.5,u_hillSeason)),smoothstep(.16,.69,patchTone));
  }
  float relief=clamp(dot(normal-up,u_sunDirection),-.48,.48);
  vec3 lit=photo*foliage*(.985+.36*relief+.10*grain+.065*(patchTone-.5));
  return mix(photo,lit,wood);
}
#endif

vec3 softenDistance(vec3 color,float d){
  float amount=u_farEdges*smoothstep(120.0,520.0,d)*(1.0-smoothstep(6500.0,16000.0,d));
  if(amount<.001)return color;
  vec2 uv=v_textureCoordinates,px=1.0/czm_viewport.zw;
  vec2 dx=vec2(px.x,0.0),dy=vec2(0.0,px.y);
  vec3 l=textureLod(colorTexture,uv-dx,0.).rgb,r=textureLod(colorTexture,uv+dx,0.).rgb;
  vec3 b=textureLod(colorTexture,uv-dy,0.).rgb,t=textureLod(colorTexture,uv+dy,0.).rgb;
  const vec3 y=vec3(.2126,.7152,.0722);
  float centre=dot(color,y);
  vec4 taps=vec4(dot(l,y),dot(r,y),dot(b,y),dot(t,y));
  float hi=max(centre,max(max(taps.x,taps.y),max(taps.z,taps.w)));
  float lo=min(centre,min(min(taps.x,taps.y),min(taps.z,taps.w)));
  amount*=smoothstep(.035,.17,hi-lo);
  if(amount<.001)return color;
  float nearestDepth=min(min(textureLod(depthTexture,uv-dx,0.).r,textureLod(depthTexture,uv+dx,0.).r),
                         min(textureLod(depthTexture,uv-dy,0.).r,textureLod(depthTexture,uv+dy,0.).r));
  if(nearestDepth<.9999999){
    vec4 nearest=czm_windowToEyeCoordinates(gl_FragCoord.xy,nearestDepth);
    amount*=smoothstep(100.0,150.0,length(nearest.xyz)/max(nearest.w,.000001));
  }
  vec3 mid=(l+r+b+t)*.25;
  float gain=mix(.4,.6,smoothstep(.08,.32,abs(centre-dot(mid,y))));
  return mix(color,mid,amount*gain);
}
// The depth here belongs to the opaque city. Separate Cesium's weighted
// foreground before modifying that city, then restore the same contribution
// once. A water mask can replace all the background even when haze is zero.
// The compositor stores transmission and weight in opposite channels on the
// MRT and two-pass paths. This uses its existing textures, no extra draw.
vec4 frontLayer(vec3 pixel){
  if(u_frontMode<=0.)return vec4(0.);
  vec4 accum=textureLod(u_frontColor,v_textureCoordinates,0.);
  bool twoPass=u_frontMode>1.5;
  if(twoPass?accum.a<=0.:accum.a>=.9999)return vec4(0.);
  float other=textureLod(u_frontWeight,v_textureCoordinates,0.).r;
  float alpha=1.-clamp(twoPass?other:accum.a,0.,1.);
  float weight=twoPass?accum.a:other;
  if(weight<=0.||alpha<=.0001)return vec4(0.);
  vec3 frontRadiance=max(vec3(0.),accum.rgb/clamp(weight,1.e-4,5.e4));
  // The LDR colour target can have saturated a glint or rounded an opaque
  // foreground pixel. Keep the original colour in that case.
  vec3 contribution=alpha>.999?pixel:min(pixel,alpha*frontRadiance);
  return vec4(contribution,alpha);
}
void main(){
  vec4 base=texture(colorTexture,v_textureCoordinates);
  float fade=u_view.w;
  if(fade<=0.0){out_FragColor=base;return;}
  float raw=texture(depthTexture,v_textureCoordinates).r;
  vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy,raw);
  bool solid=raw<0.9999999;
#ifdef GROUND_DEPTH
  // A map that draws its marks over the hills clears the ground's depth before it draws them,
  // and the frame's depth then holds a plane through the horizon where the ground was. Read
  // alone it put the ground at that plane and the hills beyond the horizon in open sky, an
  // unhazed dark band along it. The globe keeps a copy of its own depth (0 where there is no
  // ground); the nearer of the two is what is seen. It is read through u_groundDepth, never
  // the engine's own uniform for it: see groundDepthTexture().
  float kept=czm_unpackDepth(texture(u_groundDepth,v_textureCoordinates));
  if(kept>0.0&&kept<0.9999999){
    vec4 ground=czm_windowToEyeCoordinates(gl_FragCoord.xy,kept);
    if(!solid||length(ground.xyz)/ground.w<length(eye.xyz)/eye.w)eye=ground;
    solid=true;
  }
#endif
#ifdef CITY_NIGHT
  // Once, here, for every pixel (see night_street_shader.js). Taken where they are used, below
  // four branches, they cost built-in graphics 16.9 ms a picture; from here 4.1 ms, and every
  // pixel comes out the same.
  vec3 seen=eye.xyz/eye.w,seenWorld=czm_inverseViewRotation*seen;
  vec2 seenStreet=vec2(dot(seen,u_streetEast),dot(seen,u_streetNorth));
  surfaceAcross=dFdx(seenWorld);surfaceAlong=dFdy(seenWorld);
  streetAcross=dFdx(seenStreet);streetAlong=dFdy(seenStreet);
#endif
  vec3 ray=normalize(czm_inverseViewRotation*normalize(eye.xyz));
  vec3 up=cross(u_east,u_north);
  float h0=czm_eyeHeight,mu=dot(ray,up);
  vec4 foreground=frontLayer(base.rgb);
  vec3 color=clamp((base.rgb-foreground.rgb)/max(.001,1.-foreground.a),0.,1.);
  vec3 haze=hazeColor(ray);
#ifdef CITY_NIGHT
  float urbanGlow=u_streetEye.z*(1.-smoothstep(4200.,19000.,h0));
  // Light scattered above the city is cooler overhead. Toward a
  // distant street, the lower layer also catches the warmer pavement.
  haze+=urbanGlow*vec3(.108,.091,.141)*exp(-abs(mu)*2.7);
  haze+=urbanGlow*vec3(.073,.038,.012)*exp(-abs(mu)*13.);
#endif
  if(u_weather.z+u_weather.w>0.){
    // Rain cools and darkens the distant hills. Snow scatters more of
    // the diffuse light back into view, with a hint of blue in shadow.
    vec3 rainLight=mix(vec3(.085,.117,.17),vec3(.48,.578,.669),u_sun.z);
    vec3 snowLight=mix(vec3(.143,.17,.23),vec3(.846,.894,.935),u_sun.z);
    haze=mix(mix(haze,rainLight,u_weather.z*.79),snowLight,u_weather.w*.87);
    color*=mix(vec3(1.),vec3(.859,.912,.949),u_weather.z*u_sun.z);
  }
  float deckBase=u_cloud.y,deckTop=u_cloud.y+u_cloud.z;
  // The deck is something looked up at: it thins away as the camera climbs to it.
  float under=1.0-smoothstep(deckBase*.55,deckBase*.92,h0);
  float sunUp=max(dot(u_sunDirection,up),0.0);
  if(solid){
    float d=length(eye.xyz)/eye.w;
    if(u_travel.w>0.&&foreground.a<.01)color=flightExposure(color,eye.xyz/eye.w,d);
    color=softenDistance(color,d);
    float h1=h0+mu*d+d*d/(2.0*EARTH);
#ifdef CITY_NIGHT
    // Sample ground, channel and shore once for water, wet pavement,
    // snow and street lamps. They all see the closest depth surface.
    vec4 survey=vec4(0.,-1000.,0.,0.); // water, ground height, shallows, level water
    if(u_streetField.z>0.&&d<22500.)survey=surfaceField(eye.xyz/eye.w,h0,d,color);
    color=woodedSlope(color,up,seenWorld,h1,d,survey);
    if(d<1650.)color=roadPavement(color,eye.xyz/eye.w,h0,d,survey);
    if(u_streetField.z>0.&&u_sun.z>0.&&d<7500.){
      color=daylightCity(color,eye.xyz/eye.w,h0,d,survey);
    }
    if(u_weather.z+u_weather.w>0.&&d<2900.){
      color=citySurface(color,eye.xyz/eye.w,h0,d,survey);
    }
    if(u_streetEye.z>0.){
      color*=mix(vec3(1.),vec3(.76,.765,.85),u_streetEye.z);
      color=streetLighting(color,eye.xyz/eye.w,h0,d,survey);
      color+=cityHalo()*u_streetEye.z;
      float air=urbanGlow*(1.-exp(-d*.000095))*exp(-abs(mu)*3.1);
      color=mix(color,haze,air*.54);
    }
    if(d<2600.){
      if(u_apronEye.w>0.)color=apronLighting(color,ray*d,u_weather.z,u_apronEye,u_apronEast,u_apronNorth,0.);
      if(u_apronEyeB.w>0.)color=apronLighting(color,ray*d,u_weather.z,u_apronEyeB,u_apronEastB,u_apronNorthB,1.);
    }
#endif
#ifdef CLOUD_SHADOWS
    if(under>0.001&&sunUp>0.0&&u_cloud.x>0.001&&u_sun.w>0.001&&h1<deckBase){
      // What the deck puts between this ground and the sun. Far off, where the pattern
      // would only shimmer, the ground takes the deck's average instead.
      // In overcast weather the light is diffuse already.
      float shade=u_cloud.x*.48;
      if(d<26000.0&&u_cloud.x<.8){
        vec2 uv=sheet(ray*d+u_sunDirection*((deckBase+u_cloud.z*.35-h1)/max(sunUp,.12)))+windAt(.35);
        float localShade=cloudDensity(fbm(uv,3)+.05,.35,fbm(uv*.23+31.7,2));
        shade=mix(localShade,shade,smoothstep(9000.0,26000.0,d));
      }
      color*=1.0-u_sun.w*.49*shade*smoothstep(0.0,.12,sunUp)*fade*under;
    }
#endif
    float airOpacity=(1.0-exp(-opticalDepth(h0,h1,d)))*u_haze.z*fade;
    // Beyond the particle volume the falling water has depth rather
    // than individual streaks. Keep these bands fixed to the wind field.
    if(u_weather.z+u_weather.w>0.&&d>140.&&airOpacity<.995){
      vec2 column=sheet(ray*min(d*.6,1550.))+windAt(.0);
      float curtain=noise(column*3.8)-.5;
      float water=max(u_weather.z,u_weather.w)*smoothstep(140.,840.,d);
      airOpacity+=airOpacity*(1.-airOpacity)*water*curtain*.62;
    }
    color=mix(color,haze,airOpacity);
  }else{
    float open=(1.0-exp(-opticalDepthSky(h0,mu)))*u_haze.z*u_haze.w*fade;
    float toSun=dot(ray,u_sunDirection),facing=max(toSun,0.0);
#ifdef CITY_NIGHT
    vec3 sky=flightSky(color,ray,mu,facing,fade);
#else
    float disc=smoothstep(0.99990,0.99997,toSun);
    float glow=pow(facing,1200.0)*.7+pow(facing,100.0)*.20+pow(facing,9.0)*.09;
    vec3 sky=color+u_sunColor*(disc*u_sun.x+glow*u_sun.y)*fade*smoothstep(-.02,.03,mu);
#endif
    float cover=0.0,coverHaze=open;vec3 cloud=vec3(0.0);
    if(u_cloud.x>0.001&&u_cloud.x<.8&&mu>.08&&h0<8000.0){
      // A thin high veil, drawn out along the wind.
      vec3 at=ray*toShell(EARTH+h0,mu,EARTH+${HIGH_VEIL_M}.0);
      vec2 uv=(vec2(dot(at,u_east),dot(at,u_north))+u_view.xy)/9000.0+u_weather.xy*(1.31/9000.0);
      float streak=fbm(uv*vec2(.55,2.4)+fbm(uv*.6,2)*1.4,3);
      float veil=smoothstep(.48,.78,streak)*.13*smoothstep(.08,.3,mu)*fade*(1.0-smoothstep(5000.0,8000.0,h0));
      sky=mix(sky,mix(u_cloudLit,vec3(1.0),.2*u_sun.z),veil);
    }
    if(u_cloud.x>0.001&&under>0.001&&mu>0.028){
      float r0=EARTH+h0,t0=toShell(r0,mu,EARTH+deckBase),t1=toShell(r0,mu,EARTH+deckTop);
      // At a grazing angle a ray can travel tens of kilometres within the
      // deck. Equally spaced samples then repeat each puff in separate stripes.
      // Compress the pattern towards a bank at 11.8 km, sample overlapping
      // layers and keep the real path length for extinction and haze.
      float centre=mix(t0,t1,.35);
      centre*=inversesqrt(1.0+centre*centre/(11800.0*11800.0));
      vec2 middle=sheet(ray*centre)+windAt(.35);
      float large=fbm(middle*.23+31.7,2)+.0625;
      vec2 sunOnSheet=normalize(vec2(dot(u_sunDirection,u_east),dot(u_sunDirection,u_north))+1e-4);
      // A grazing ray or small display can span several curls per pixel.
      // Estimate its footprint on the deck without derivatives inside a
      // branch. Share the curls along each column to keep one outline.
      float footprint=2.*centre/max(1.,czm_viewport.w*czm_projection[1][1]*max(mu,.17));
      float detailWeight=1.-smoothstep(17.,106.,footprint);
      float detail=.0;
      if(detailWeight>.001){
        detail=(fbm(middle*10.5+vec2(16.2,2.3),4)-.46875)*detailWeight;
        middle+=vec2(.0,detail*.11);
      }
      middle.x+=(large-.4375)*.145;
      detail*=.74;
      float here=fbm(middle,4),sunward=fbm(middle+sunOnSheet*.21,3)+.03125;
      float sunSide=clamp(.5+(here-sunward)*3.8,0.0,1.0);
      // The dense, continuous underside of a rain deck needs no internal
      // ray march. Its slower variations follow the same wind and sun.
      if(u_cloud.x>.9){
        float bounce=.35+.27*sunSide+1.19*(.47-here)-.27*detail;
        bounce+=.28*u_weather.w-.18*u_weather.z;
        cloud=mix(u_cloudShade,u_cloudLit,clamp(bounce,.02,.99));
        cloud*=mix(vec3(1.),vec3(.72,.8,.88),u_weather.z*u_sun.z);
        cover=.975;
#if CLOUD_STEPS > 0
      }else if(u_cloudSteps>1.){
        // Keep neighbouring samples overlapping at grazing angles.
        float span=min(t1-t0,mix(360.,740.,smoothstep(.08,.55,mu)));
        vec2 stepUV=vec2(dot(ray,u_east),dot(ray,u_north))*(span/CLOUD_SCALE)+CLOUD_SHEAR;
        float seen=1.0;vec3 sum=vec3(0.0);
        float steps=min(u_cloudSteps,float(CLOUD_STEPS));
        float opticalStep=4.1*sqrt(clamp((t1-t0)/u_cloud.z,1.0,3.0))/steps;
        for(int i=0;i<int(steps);i++){
          float lift=(float(i)+.5)/steps;
          vec2 point=middle+stepUV*(lift-.35);
          float density=boundedLayer(point,lift,large,detail);
          if(density<=0.001)continue;
          float a=1.0-exp(-density*opticalStep);
          // A base sits in its own shade; tops and sunward sides catch the light.
          float light=clamp(.58+.59*lift+.67*sunSide-.70*density*(1.0-lift)-.93*detail,0.0,1.0);
          sum+=seen*a*mix(u_cloudShade,u_cloudLit,light);seen*=1.0-a;
          if(seen<.03)break;
        }
        cover=1.0-seen;
        cloud=cover>0.001?sum/cover:vec3(0.0);
        cloud+=u_sunColor*pow(facing,14.0)*seen*.5*u_sun.z*cover;
#endif
      }else{
        // Low and the automatic one-sample fallback reuse the centre.
        float density=cloudDensity(here+.015625+detail*.23,.35,large);
        float thick=smoothstep(.15,.95,density);
        cloud=mix(u_cloudShade,u_cloudLit,clamp(.74+.65*sunSide-.58*thick-.91*detail,.0,1.0));
        cloud+=u_sunColor*pow(facing,14.0)*(1.0-thick)*.35*u_sun.z;
        cover=density;
      }
      cover*=u_cloud.w*under*smoothstep(.028,.13,mu)*fade;
      coverHaze=(1.0-exp(-opticalDepth(h0,deckBase,t0)))*u_haze.z*fade;
      // The illuminated underside and the precipitation blend into a
      // single horizon. Overhead, light still reaches the eye locally.
      coverHaze*=1.-.58*max(u_weather.z,u_weather.w)*smoothstep(.08,.5,mu);
    }
#ifdef CITY_NIGHT
    cloud+=urbanGlow*vec3(.144,.089,.056)*(1.-smoothstep(.10,.92,mu));
    float above=max(mu,0.);
    sky+=urbanGlow*vec3(.038,.060,.119)*exp(-above*4.2);
    sky+=urbanGlow*vec3(.145,.059,.033)*exp(-above*14.);
#endif
#ifdef CITY_NIGHT
    // Near an open edge the side of a cloud catches light. A thick
    // cloud occludes both stars and discs, even at the highest gain.
    if(cover>.002){
      float dayEdge=pow(facing,26.)*u_sun.x;
      float nightEdge=u_climate.y*pow(max(0.,dot(ray,nightKey())),31.);
      float fringe=cover*(1.-cover);
      cloud+=fringe*(dayEdge*u_sunColor*.59+nightEdge*vec3(.29,.41,.58));
      cover=mix(cover,1.,smoothstep(.72,.91,cover));
    }
#endif
    sky=mix(sky,cloud,cover);
    float skyAir=mix(open,coverHaze,cover);
    color=mix(sky,haze,skyAir);
#ifdef CITY_NIGHT
    // Stable sub-LSB dither on the sky only to break 8-bit bands.
    float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    color+=vec3(grain-.5)*(1.05/255.)*fade;
#endif
  }
#ifdef CITY_NIGHT
  if(u_lampEye.w>0.){
    color=applyAirframeLights(color,ray,solid?length(eye.xyz)/eye.w:10000.);
  }
#endif
  color=foreground.rgb+(1.-foreground.a)*color;
  // A light grade, held back as the pass fades out: contrast about mid grey, colour, corners.
  float luma=dot(color,vec3(.2126,.7152,.0722));
  vec3 graded=(mix(vec3(luma),color,u_grade.y)-.5)*u_grade.x+.5;
  graded += (u_exposure-1.0)*max(graded,vec3(0.0))*(1.0-smoothstep(0.3,0.86,luma));
  vec2 corner=v_textureCoordinates-.5;
  graded*=1.0-u_grade.z*dot(corner,corner);
  out_FragColor=vec4(clamp(mix(color,graded,fade),0.0,1.0),base.a);
}`;

// CLOUD_STEPS bounds the integration loop. Zero compiles the single sheet
// without a loop. A map that clears its ground depth also needs GROUND_DEPTH.
export function atmosphereShader({cloudSteps=3,cloudShadows=true,groundDepth=false,streets=false}={}){
  const steps=Math.max(0,Math.min(8,Math.round(Number.isFinite(cloudSteps)?cloudSteps:0)));
  const body=streets?'#define CITY_NIGHT\n'+ATMOSPHERE_SHADER.replace('// STREET_SURFACE',FLIGHT_SKY_GLSL+BANK_GLSL+STREET_GLSL+AIRFRAME_LIGHT_GLSL+APRON_LIGHT_GLSL):ATMOSPHERE_SHADER;
  return `#define CLOUD_STEPS ${steps}\n${cloudShadows?'#define CLOUD_SHADOWS\n':''}${groundDepth?'#define GROUND_DEPTH\n':''}${body}`;
}
// The engine clears the ground's depth after drawing it when the globe is drawn without
// depthTestAgainstTerrain (marks then show over hills), and keeps a copy of it every frame.
export function groundDepthCleared(globe){
  return Boolean(globe)&&globe.show!==false&&globe.depthTestAgainstTerrain===false;
}
// The globe's copy of its depth for this frame, or the engine's 1x1 white texture when there is
// none. Cesium 1.143 makes that copy inside its loop over frustums. A frame with nothing to draw
// has no frustum: the copy is never made, czm_globeDepthTexture stays undefined, and binding it
// stopped the whole map (2026-12-17: ground swapped for the bare-earth terrain,
// zero tiles, zero frustums, frame 22). White unpacks past the far plane, read as no ground.
export function groundDepthTexture(context){
  return context?.uniformState?.globeDepthTexture??context?.defaultTexture;
}
const smooth=(low,high,value)=>{const t=Math.max(0,Math.min(1,(value-low)/(high-low)));return t*t*(3-2*t);};
// How much of the pass a camera at this height gets.
export function atmosphereFade(height){
  return 1-smooth(ATMOSPHERE_FADE_HEIGHTS[0],ATMOSPHERE_FADE_HEIGHTS[1],Number.isFinite(height)?height:0);
}
// Layers that are not pictures of the ground keep their own look.
const OWN_LOOK=new Set(['place_labels','clouds']);
const MAP_INK={brightness:1,contrast:1,saturation:1,gamma:1};
const LAYER_KEYS=Object.keys(MAP_INK);

// Optional read-only view of Cesium 1.143's weighted transparency resolve.
// Read inside the uniform callback: it can be replaced by a resize between
// preUpdate and post-processing. Never retain, write, or destroy these buffers.
// Other engine layouts and HDR viewers retain the regular depth-only pass.
function frontLayers(scene){
  if(scene.highDynamicRange || !scene._environmentState?.useOIT)return null;
  const layers=scene._view?.oit;
  if(!(layers?._translucentMRTSupport||layers?._translucentMultipassSupport))return null;
  const a=layers._accumulationTexture,r=layers._revealageTexture;
  if(!a||!r||a.isDestroyed?.()||r.isDestroyed?.())return null;
  return layers;
}

// Mirror Cesium 1.143 PostProcessStage.createDrawCommand before the first
// draw. A synchronous LINK_STATUS here held the UI for 1.9 s on ANGLE.
// The temporary command only owns one ShaderCache reference. Cesium builds
// and draws its own command with the real textures when the link is ready.
function prepareAirProgram(C,scene,fragmentShader){
  if(!C.ShaderSource)return null;
  const frustum=scene.camera?.frustum;
  const logDepth=scene.logarithmicDepthBuffer&&
    !(C.OrthographicFrustum&&frustum instanceof C.OrthographicFrustum)&&
    !(C.OrthographicOffCenterFrustum&&frustum instanceof C.OrthographicOffCenterFrustum);
  const source=new C.ShaderSource({defines:[logDepth?'LOG_DEPTH':''],sources:[fragmentShader]});
  return prelinkViewport(C,scene,source);
}

const HILL_SEASONS=Object.freeze({spring:0,summer:1,autumn:2,winter:3});
export class SceneAtmosphere {
  // `restoreImagery(layer)` puts a ground layer back to the look it has without this.
  constructor(C,scene,{now=()=>performance.now(),restoreImagery=()=>{},distanceEdges=false,streets=null}={}){
    Object.assign(this,{C,scene,now,restoreImagery,distanceEdges,streets});
    this.edgeWeight=1;
    this.active=false;this.parameters=null;this.stage=null;this.stageKey=null;this.saved=null;
    this.weatherAt=now();this.moving=true;this.styledAt=-Infinity;
    this.airframeLamps=streets?new AirframeLamps(C):null;
    this.apronLighting=streets?new ApronLighting(C,scene):null;
    this.flightSky=streets?new FlightSky(C,scene):null;
    this.banks=streets?new HanBanks(C,scene):null;
    this.precipitation=new PrecipitationVolume(C,scene,distanceEdges?15360:8192);
    const c3=()=>new C.Cartesian3(),c4=()=>new C.Cartesian4();
    this.values={sun:new C.Cartesian3(0,0,1),east:new C.Cartesian3(1,0,0),north:new C.Cartesian3(0,1,0),
      travel:c4(),haze:c4(),hazeHorizon:c3(),hazeSun:c3(),cloud:c4(),cloudLit:c3(),cloudShade:c3(),sunColor:c3(),sunDisc:c4(),view:c4(),weather:c4(),grade:c3()};
    this.scratch={origin:c3(),frame:new C.Matrix4(),local:c3(),toLight:c3()};
    this.light=C.DirectionalLight?new C.DirectionalLight({direction:new C.Cartesian3(0,0,-1),intensity:2}):null;
    this.removeTick=scene.preUpdate?.addEventListener?.(()=>this.tick());
    // Others that dress the same sky (the cockpit) ask this before they do.
    scene.aerodtAtmosphere=this;
  }
  // `look` is {style,time,weather,quality}; `tier` settles a quality of 'auto'.
  apply(look,tier='medium',{efficient=false}={}){
    this.efficient=efficient;
    const parameters=lookParameters(look,tier);
    const ceiling=parameters.quality.cloudSteps;
    if(this.parameters?.look.quality!==parameters.look.quality || this.cloudCeiling!==ceiling || !this.active){
      this.cloudCeiling=this.cloudSamples=ceiling;
      this.budgetChanged=this.reduceAfter=this.fastUntil=-Infinity;
      this.overBudget=0;this.headroom=0;
      this.lastFrame=null;
    }
    if(parameters.look.style!=='realistic'||!this.light||!this.C.PostProcessStage||!this.scene.postProcessStages){
      this.leave();this.parameters=parameters;return parameters;
    }
    this.parameters=parameters;
    if(!this.active)this.enter();
    this.write(parameters);
    this.build(parameters.quality);
    this.styledAt=-Infinity;
    this.tick();
    this.scene.requestRender?.();
    return parameters;
  }
  // Adapt the number of cloud samples only. Visibility, shadow strength,
  // lighting and cockpit data use the original environment in every tier.
  observeFrame(now,targetFps=60) {
    if(this.parameters?.look.quality!=='auto'||!this.active||!this.cloudCeiling)return;
    const previous=this.lastFrame;
    this.lastFrame=now;
    const gap=now-previous;
    if(previous==null || gap<=0 || gap>400 || globalThis.document?.hidden){
      this.overBudget=0;this.headroom=0;return;
    }
    // Some desktops schedule rAF at 30–32 Hz. Keep a real 60 Hz
    // budget if quick frames were observed before missed refreshes.
    if(gap<22)this.fastUntil=now+4000;
    const limited=targetFps>35 && now>=this.fastUntil && gap>=28 && gap<=34;
    const frame=1000/(limited?30:Math.max(1,targetFps));
    this.overBudget=gap>frame*1.25?this.overBudget+gap:Math.max(0,this.overBudget-2*gap);
    this.headroom=gap<=frame*1.06?this.headroom+gap:Math.max(0,this.headroom-4*gap);
    let next=this.cloudSamples;
    if(this.overBudget>=2000 && now>=this.reduceAfter)
      next=next>3?3:1;
    if(this.headroom>=8000 && now-this.budgetChanged>=30000)
      next=Math.min(this.cloudCeiling,next<3?3:6);
    if(next!==this.cloudSamples){
      this.reduceAfter=now+(next>this.cloudSamples?30000:2000);
      this.cloudSamples=next;this.overBudget=0;this.headroom=0;this.budgetChanged=now;
    }
  }
  enter(){
    const scene=this.scene,globe=scene.globe,sky=scene.skyAtmosphere;
    this.saved={light:scene.light,lighting:globe?.enableLighting,dynamic:globe?.dynamicAtmosphereLighting,
      fromSun:globe?.dynamicAtmosphereLightingFromSun,shadowDarkness:globe?.vertexShadowDarkness,
      groundAtmosphere:globe?.showGroundAtmosphere,
      atmosphere:scene.atmosphere?.dynamicLighting,sun:scene.sun?.show,moon:scene.moon?.show,
      skyPerFragment:sky?.perFragmentAtmosphere,skyIntensity:sky?.atmosphereLightIntensity,
      fogVisual:scene.fog?.visualDensityScalar,fogDrawn:scene.fog?.renderable};
    // This pass draws the air, so terrainFog() below gives the engine's fog no weight in the picture.
    // The engine worked it out all the same: light scattered along a ray for every corner of the
    // city and the aircraft, then a colour for every pixel. On built-in graphics that was 5.7 ms
    // of a 42.5 ms picture. The globe has a separate ground atmosphere, handled in tick().
    // `enabled` stays: it decides which far tiles are worth loading.
    if(scene.fog)scene.fog.renderable=false;
    this.active=true;
  }
  leave(){
    this.cancelPreparation();this.dropAhead();
    this.precipitation.destroy();
    this.flightSky?.clear();this.banks?.clear();this.apronLighting?.clear();
    updateAircraftLight(this.C,this.scene,null,0);
    if(!this.active)return;
    const scene=this.scene,globe=scene.globe,sky=scene.skyAtmosphere,saved=this.saved??{};
    this.active=false;
    if(this.stage){scene.postProcessStages.remove(this.stage);this.stage=null;this.stageKey=null;}
    if(saved.light)scene.light=saved.light;
    if(globe){
      globe.enableLighting=Boolean(saved.lighting);globe.dynamicAtmosphereLighting=Boolean(saved.dynamic);
      if(saved.fromSun!==undefined)globe.dynamicAtmosphereLightingFromSun=saved.fromSun;
      if(saved.groundAtmosphere!==undefined)globe.showGroundAtmosphere=saved.groundAtmosphere;
      if(saved.shadowDarkness!==undefined)globe.vertexShadowDarkness=saved.shadowDarkness;
      const layers=globe.imageryLayers;
      for(let i=0;i<(layers?.length??0);i++){const layer=layers.get(i);if(!OWN_LOOK.has(layer.aerodtRole))this.restoreImagery(layer);}
    }
    if(scene.atmosphere&&saved.atmosphere!==undefined)scene.atmosphere.dynamicLighting=saved.atmosphere;
    if(scene.sun&&saved.sun!==undefined)scene.sun.show=saved.sun;
    if(scene.moon&&saved.moon!==undefined)scene.moon.show=saved.moon;
    if(sky){
      if(saved.skyPerFragment!==undefined)sky.perFragmentAtmosphere=saved.skyPerFragment;
      if(saved.skyIntensity!==undefined)sky.atmosphereLightIntensity=saved.skyIntensity;
    }
    if(scene.fog&&saved.fogVisual!==undefined)scene.fog.visualDensityScalar=saved.fogVisual;
    if(scene.fog&&saved.fogDrawn!==undefined)scene.fog.renderable=saved.fogDrawn;
    this.saved=null;
    scene.requestRender?.();
  }
  // The numbers that only change with the look, written once into what the stage reads.
  write(p){
    const v=this.values,set3=(target,[x,y,z])=>{target.x=x;target.y=y;target.z=z;};
    v.weather.z=p.precipitation.rain;v.weather.w=p.precipitation.snow;
    v.haze.x=p.haze.extinction;v.haze.y=p.haze.scaleHeight;v.haze.z=p.haze.strength;v.haze.w=p.haze.skyShare;
    set3(v.hazeHorizon,p.tones.horizon);set3(v.hazeSun,p.tones.sun);
    v.cloud.x=p.cloud.coverage;v.cloud.y=p.cloud.base;v.cloud.z=p.cloud.thickness;v.cloud.w=p.cloud.opacity;
    set3(v.cloudLit,p.tones.cloudLit);set3(v.cloudShade,p.tones.cloudShade);set3(v.sunColor,p.tones.sunColor);
    v.sunDisc.x=p.sunDisc;v.sunDisc.y=p.sunGlow;v.sunDisc.z=p.tones.daylight;v.sunDisc.w=p.cloud.shadow;
    v.grade.x=p.grade.contrast;v.grade.y=p.grade.saturation;v.grade.z=p.grade.vignette;
    if(this.light){
      this.light.intensity=p.light.intensity;
      const [r,g,b]=p.light.color;
      this.light.color=new this.C.Color(r,g,b,1);
    }
  }
  programOf(quality){
    const cloudSteps=quality.cloudSteps>0?SCENE_QUALITY.high.cloudSteps:0,ground=groundDepthCleared(this.scene.globe);
    return {key:`${cloudSteps}|${quality.cloudShadows}|${ground}`,ground,
      source:()=>atmosphereShader({...quality,cloudSteps,groundDepth:ground,streets:Boolean(this.streets)})};
  }
  build(quality){
    // Medium and high differ only in the number of samples along each ray.
    // Keep one program when switching between them (300+ ms to link on ANGLE).
    // Medium still executes only three steps. Low has no loop or ground shadows.
    const {key,ground,source}=this.programOf(quality);
    if(this.pendingProgram?.key===key)return;
    this.cancelPreparation();
    this.stageGround=ground;
    if(this.stage&&this.stageKey===key)return;
    const fragmentShader=source();
    const prep=prepareAirProgram(this.C,this.scene,fragmentShader);
    if(prep){
      this.pendingProgram={...prep,fragmentShader,key};
      return;
    }
    this.install(key,fragmentShader);
  }
  // The automatic quality takes the light sky when the display falls behind: the worst moment to translate a program as long
  // as this one, for the frame that draws it first waits for the graphics driver. It is linked one level ahead, once the
  // sky in use stands, and kept until it is drawn.
  linkAhead(){
    if(this.pendingProgram)return;
    if(this.ahead&&this.ahead.key===this.stageKey&&this.stage?.ready===false)return;   // in use, but not drawn yet
    const {look,quality}=this.parameters;
    const next=look.quality==='auto'&&quality.cloudSteps===SCENE_QUALITY.medium.cloudSteps&&this.stage&&direct3D11(this.scene.context?._gl)
      ?this.programOf(SCENE_QUALITY.low):null;
    if(this.ahead&&this.ahead.key!==next?.key)this.dropAhead();
    if(next&&!this.ahead)this.ahead={...prepareAirProgram(this.C,this.scene,next.source()),key:next.key};
    const {ahead}=this;
    if(!ahead?.warm||ahead.linked)return;
    try{ahead.linked=ahead.warm();}
    catch{ahead.release?.();this.ahead={key:ahead.key};}   // nothing shows it yet: left to the change itself
  }
  dropAhead(){
    this.ahead?.release?.();
    this.ahead=null;
  }
  cancelPreparation(){
    this.pendingProgram?.release();
    this.pendingProgram=null;
  }
  install(key,fragmentShader){
    const stages=this.scene.postProcessStages,v=this.values;
    if(this.stage)stages.remove(this.stage);
    this.stage=stages.add(new this.C.PostProcessStage({name:ATMOSPHERE_STAGE,fragmentShader,uniforms:{
      ...this.streets?.stageUniforms(),...this.airframeLamps?.uniforms,...this.apronLighting?.uniforms,...this.flightSky?.uniforms,...this.banks?.uniforms,
      u_sunDirection:()=>v.sun,u_east:()=>v.east,u_north:()=>v.north,
      u_haze:()=>v.haze,u_hazeHorizon:()=>v.hazeHorizon,u_hazeSun:()=>v.hazeSun,
      u_cloudSteps:()=>this.cloudSamples,u_weather:()=>v.weather,
      u_frontMode:()=>{const pair=frontLayers(this.scene);return pair?(pair._translucentMRTSupport?1:2):0;},
      u_frontColor:()=>frontLayers(this.scene)?._accumulationTexture??this.scene.context?.defaultTexture,
      u_frontWeight:()=>frontLayers(this.scene)?._revealageTexture??this.scene.context?.defaultTexture,
      u_groundDepth:()=>groundDepthTexture(this.scene.context),
      u_exposure:()=>this.parameters.grade.exposure,
      u_travel:()=>v.travel,
      u_hillSeason:()=>HILL_SEASONS[this.hillSeason?.()??this.parameters.look.season]??1,
      u_farEdges:()=>this.distanceEdges&&this.parameters.look.softEdges!==false?this.edgeWeight:0,
      u_cloud:()=>v.cloud,u_cloudLit:()=>v.cloudLit,u_cloudShade:()=>v.cloudShade,
      u_sunColor:()=>v.sunColor,u_sun:()=>v.sunDisc,u_view:()=>v.view,u_grade:()=>v.grade}}));
    this.stageKey=key;
  }
  // Once a frame: where the sun and the ground frame are for where the camera is now,
  // and the handful of scene settings this look depends on, put back if anything moved them.
  // A flight room has two cameras and one external simulation clock.
  syncWeather(seconds, offsetEast, offsetNorth, east, north){
    this.setMotion(false);
    const v=this.values;
    v.view.z=seconds;
    v.weather.x=offsetEast;
    v.weather.y=offsetNorth;
    const wind=this.parameters?.precipitation.wind;
    if(wind){wind[0]=east;wind[1]=north;}
  }
  setMotion(moving){
    if(this.moving===moving)return;
    this.moving=moving;this.weatherAt=this.now();
    this.scene.requestRender?.();
  }
  tick(){
    if(!this.active||!this.parameters)return;
    // The program reads the ground's own depth only where the ground's depth is cleared: follow a change.
    if(groundDepthCleared(this.scene.globe)!==this.stageGround)this.build(this.parameters.quality);
    const pending=this.pendingProgram;
    if(pending){
      if(pending.warm()){
        this.install(pending.key,pending.fragmentShader);
        this.cancelPreparation();
      }
      this.scene.requestRender?.();
    }
    this.linkAhead();
    const C=this.C,scene=this.scene,p=this.parameters,v=this.values,s=this.scratch;
    const place=scene.camera?.positionCartographic;
    if(!place||!Number.isFinite(place.longitude)||!Number.isFinite(place.latitude))return;
    const threeD=scene.mode===undefined||scene.mode===C.SceneMode?.SCENE3D;
    // At map altitude the distant-city filter can also soften waypoint
    // lettering. Fade it out as the photo city gives way to coarse tiles.
    // A zero weight also skips the colour and depth neighbour reads.
    this.edgeWeight=this.efficient&&Number.isFinite(place.height)?1-smooth(1500,4500,place.height):1;
    const fade=threeD?atmosphereFade(place.height):0;
    if(this.stage)this.stage.enabled=fade>0;
    this.locate(place);
    C.Cartesian3.negate(s.toLight,this.light.direction);
    const now=this.now();
    // Integrate drift so a wind edit never teleports the cloud deck.
    const elapsed=this.moving?Math.max(0,(now-this.weatherAt)/1000):0;
    this.weatherAt=now;
    v.view.z+=elapsed;
    v.weather.x-=p.precipitation.wind[0]*elapsed;
    v.weather.y-=p.precipitation.wind[1]*elapsed;
    v.view.w=fade;
    this.precipitation.update(p,v,place.height,fade>0);
    this.flightSky?.apply(p,fade===1&&!!scene.context&&!!C.Buffer);
    this.banks?.update(now,threeD&&this.streets.realistic&&place.height<8600&&!!C.Texture);
    updateAircraftLight(C,scene,p,v.view.z);
    if(scene.light!==this.light)scene.light=this.light;
    const globe=scene.globe;
    if(globe){
      // A flat map has no sun to stand under: lit by one, it is a bright patch on a dark
      // sheet. There the ground is shown evenly, and the light comes back with the globe.
      if(globe.enableLighting!==threeD)globe.enableLighting=threeD;
      if(globe.dynamicAtmosphereLighting!==threeD)globe.dynamicAtmosphereLighting=threeD;
      if(globe.dynamicAtmosphereLightingFromSun!==false)globe.dynamicAtmosphereLightingFromSun=false;
      // The globe's own scattering would haze only terrain a second time.
      // Keep the original setting in orbit and while the stage is linking.
      const groundAir=fade===1&&this.stage?.enabled?false:this.saved.groundAtmosphere;
      if(this.saved.groundAtmosphere!==undefined&&globe.showGroundAtmosphere!==groundAir)globe.showGroundAtmosphere=groundAir;
      if(globe.vertexShadowDarkness!==p.terrain.vertexShadowDarkness)globe.vertexShadowDarkness=p.terrain.vertexShadowDarkness;
    }
    const lit=C.DynamicAtmosphereLightingType?.SCENE_LIGHT;
    if(scene.atmosphere&&lit!==undefined&&scene.atmosphere.dynamicLighting!==lit)scene.atmosphere.dynamicLighting=lit;
    if(scene.sun?.show)scene.sun.show=false;
    if(scene.moon?.show)scene.moon.show=false;
    const sky=scene.skyAtmosphere;
    if(sky){
      if(sky.perFragmentAtmosphere!==p.quality.skyPerFragment)sky.perFragmentAtmosphere=p.quality.skyPerFragment;
      // The sky is lit by the same light as the ground, and at night that light is the
      // moon from high up: without this the night sky would be a dim noon.
      const intensity=(this.saved?.skyIntensity??50)*(.03+.97*p.tones.daylight);
      if(sky.atmosphereLightIntensity!==intensity)sky.atmosphereLightIntensity=intensity;
    }
    if(globe?.imageryLayers&&(now-this.styledAt>=400||this.styled3D!==threeD)){
      this.styled3D=threeD;
      this.styledAt=now;
      const layers=globe.imageryLayers;
      for(let i=0;i<layers.length;i++){
        const layer=layers.get(i);
        if(OWN_LOOK.has(layer.aerodtRole))continue;
        this.styleLayer(layer,threeD);
      }
    }
  }
  // The ground frame under an eye: where the sun and the light stand for it, and its place on the
  // cloud sheet and on the wet ground's patches.
  locate(place){
    const C=this.C,p=this.parameters,v=this.values,s=this.scratch;
    if(s.longitude===place.longitude&&s.latitude===place.latitude&&s.look===p)return;
    s.longitude=place.longitude;s.latitude=place.latitude;s.look=p;
    C.Cartesian3.fromRadians(place.longitude,place.latitude,0,undefined,s.origin);
    C.Transforms.eastNorthUpToFixedFrame(s.origin,undefined,s.frame);
    this.toWorld(p.sun.vector,v.sun);this.toWorld(EAST,v.east);this.toWorld(NORTH,v.north);
    this.toWorld(p.light.vector,s.toLight);
    // Both flight views use the same origin. No wrapping discontinuity across
    // Seoul, even when one camera and the aircraft are on opposite sides.
    v.view.x=(place.longitude-CLOUD_ORIGIN_LON)*EARTH_RADIUS_M*Math.cos(place.latitude);
    v.view.y=(place.latitude-CLOUD_ORIGIN_LAT)*EARTH_RADIUS_M;
  }
  // What here is placed by where the eye is, for the scene's camera as it stands: the ground frame,
  // the place on the cloud sheet, how much of the pass that height gets, the rain round it. tick()
  // does this once a frame for the map's own picture. A second picture of the same scene from
  // another eye (the cockpit's camera view, shared_view_camera.js) is drawn with the scene's
  // listeners silenced, so it asks for this before it is drawn and again once the camera is back.
  // Without it that picture's rain fell round the operator's eye and not round its own lens.
  bindView(){
    if(!this.active||!this.parameters)return;
    const C=this.C,scene=this.scene,v=this.values;
    const place=scene.camera?.positionCartographic;
    if(!place||!Number.isFinite(place.longitude)||!Number.isFinite(place.latitude))return;
    const threeD=scene.mode===undefined||scene.mode===C.SceneMode?.SCENE3D;
    this.locate(place);
    C.Cartesian3.negate(this.scratch.toLight,this.light.direction);
    const fade=threeD?atmosphereFade(place.height):0;
    v.view.w=fade;
    this.precipitation.place(this.parameters,v,place.height,fade>0);
  }
  styleLayer(layer,threeD=this.styled3D){
    if(!this.active||!this.parameters||OWN_LOOK.has(layer.aerodtRole))return;
    let tone=this.parameters.imagery;
    if(threeD&&this.streets){
      if(layer.aerodtRole==='world_imagery'||layer.aerodtPhoto===true)tone=this.parameters.photo;
      else if(layer.aerodtPhoto===false)tone=MAP_INK;
    }
    for(const key of LAYER_KEYS)if(layer[key]!==tone[key])layer[key]=tone[key];
  }
  toWorld(vector,result){
    const {C,scratch:{frame,local}}=this;
    local.x=vector[0];local.y=vector[1];local.z=vector[2];
    C.Cartesian3.normalize(C.Matrix4.multiplyByPointAsVector(frame,local,result),result);
  }
  // What the map's own distance fog should be while the air is drawn here, or null to leave it alone.
  fog(environment,height){
    return this.active&&this.parameters?terrainFog(this.parameters,height,environment):null;
  }
  destroy(){
    this.leave();this.removeTick?.();this.removeTick=null;
    if(this.scene.aerodtAtmosphere===this)this.scene.aerodtAtmosphere=null;
  }
}

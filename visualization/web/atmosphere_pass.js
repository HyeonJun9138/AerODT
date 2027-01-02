// The air between the eye and the ground, and what is in the sky: one screen pass that
// fades distance into the horizon's own colour, puts the painted sky (sky_dome.js) behind
// everything and lets the shadows of its clouds fall on the ground.
// It also owns the one light the scene is lit by while it is on, so the sun in the sky,
// the shading on the hills and the bright side of a cloud all agree.
//
// Presentation only. The sun here is a display choice (scene_look.js), not the clock;
// the cloud is not a weather observation and nothing a flight is flown in.
//
// It reads the frame's own depth, so anything that writes none (translucent fills,
// the soft edge of a label) takes the haze of what is behind it. That is why the map's
// lines are drawn solid and far names are faded out before the haze reaches them.
import {EARTH_RADIUS_M,extinctionFrom,lookParameters,terrainFog} from './scene_look.js';
import {updateAircraftLight} from './kp2_optics.js';
import {PrecipitationVolume,RAIN_FALL,SNOW_FALL} from './precipitation_volume.js';
import {StormLight,LIGHTNING_GLSL} from './storm_light.js';
import {AIR_BANKS_GLSL} from './air_banks_shader.js';
import {DISSOLVE_S,dissolve,fogOf,FOG_IN_BANKS} from './weather_change.js';
import {prelinkViewport} from './parallel_shader_compile.js';
import {AirframeLamps,AIRFRAME_LIGHT_GLSL} from './airframe_lighting.js';
import {WaterField,WATER_FIELD_GLSL} from './water_field.js';
import {FlightSky} from './flight_sky.js';
import {FLIGHT_SKY_GLSL} from './sky_lighting.js';
import {ApronLighting,APRON_LIGHT_GLSL} from './deck_lights.js';
import {STREET_GLSL} from './night_street_shader.js';
import {DetailMap,DETAIL_GLSL} from './detail_map.js';
import {SkyDome} from './sky_dome.js';
import {SKY_DOME_GLSL} from './sky_dome_shader.js';
import {SUN_SHADE_GLSL} from './sun_shade_shader.js';
import {SunShade} from './sun_shade.js';
import {LowClouds,heapsTop,lowCloudFade} from './low_clouds.js';
import {LAMPS_GLSL,OVERVIEW_GLSL} from './overview_air.js';
import {overviewShare} from './overview_share.js';
import {openingAt} from './clouds_above.js';

export const ATMOSPHERE_STAGE='aerodt_atmosphere';
// Above this the camera is leaving the Earth: the pass fades out and then is not run.
export const ATMOSPHERE_FADE_HEIGHTS=[300000,900000];
// How long the whole air of a city may take before a plain one stands in: what the browser has kept is there sooner.
export const STAND_IN_MS=900;
// From far above nothing is left of streets, walls and waves, and both programs draw the same picture (overview_air.js):
// the plain one, at a third of the work. It takes over at the second of these heights and hands back at the first.
export const PLAIN_ABOVE_M=[7200,8000];
// How far one sees at the least through what the weather puts into the air, from high above it: a haze, rain and snow, and the
// air over a fog.
const VEIL_M=16000,FALL_M=26000,VALLEY_FOG_M=42000;
// Centre the cloud map over the flight area. Multiplying the whole longitude
// by cos(latitude) dragged the deck >1 km sideways per km north over Seoul.
const CLOUD_ORIGIN_LON=127.5*Math.PI/180,CLOUD_ORIGIN_LAT=37.5*Math.PI/180;
const EAST=[1,0,0],NORTH=[0,1,0];
const BANK_STEPS=4;            // places along a look where the unevenness of rain, snow and fog is read

export const ATMOSPHERE_SHADER=`
uniform sampler2D colorTexture;
uniform sampler2D depthTexture;
in vec2 v_textureCoordinates;
uniform vec3 u_sunDirection;   // towards the sun, world
uniform vec3 u_east;           // the ground frame under the camera, world
uniform vec3 u_north;
uniform vec4 u_haze;           // extinction at sea level (1/m), scale height (m), strength
uniform vec3 u_hazeHorizon;    // the colour distance fades into, across the sun and towards it
uniform vec3 u_hazeSun;
uniform vec4 u_cloud;          // coverage, base (m), thickness (m), opacity
uniform vec4 u_backdrop;       // the colour the scene was drawn over, with no opacity; w: 1 where that is so
uniform vec3 u_sunColor;
uniform vec4 u_sun;            // disc, glow, daylight, shadow strength
uniform vec4 u_view;           // camera place on the cloud sheet (m, m), seconds, fade
uniform vec4 u_weather;        // cloud drift in m, visual rain, visual snow
uniform vec3 u_lean;           // metres what falls drifts east and north for every metre down, share of lying fog
uniform vec3 u_grade;          // contrast, saturation, vignette
uniform float u_exposure;
uniform float u_farEdges;
uniform float u_frontMode;
uniform sampler2D u_frontColor;
uniform sampler2D u_frontWeight;
uniform sampler2D u_frontSolid;  // the scene without them
uniform sampler2D u_groundDepth;

const float EARTH=6371000.0;
const float CLOUD_SCALE=1720.0;

float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),f.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),f.x),f.y);}

// STREET_SURFACE
${LIGHTNING_GLSL}
#define BANK_STEPS ${BANK_STEPS}
${AIR_BANKS_GLSL}

// Haze thins with height. This is how much of it lies between the eye and a point d metres off.
float opticalDepth(float h0,float h1,float d){
  float H=u_haze.y,e0=exp(-max(h0,0.0)/H),e1=exp(-max(h1,0.0)/H),rise=h1-h0;
  return u_haze.x*d*(abs(rise)<1.0?e0:H*(e0-e1)/rise);
}
// Distance takes blue from the light first and gives the horizon's colour for it: far hills turn blue
// long before they turn pale.
// Against a low sun it is the glare of the dust that lies before them, thicker and gold.
vec3 airTaken=vec3(1.);
vec3 throughAir(vec3 color,vec3 haze,float depth){return haze+(color-haze)*exp(-depth*airTaken);}
// The dome of light that stands over a city by night: warm and grey low down, lost some twenty degrees up. A
// closed deck throws it back and carries it all over the sky.
vec3 cityDome(float mu,float deck){
  return (vec3(.250,.229,.206)*exp(-abs(mu)*(10.5-(mu>0.?7.1:5.6)*deck))+vec3(.050,.047,.046)*exp(-abs(mu)*2.4))*(1.+.3*deck);
}
// A place on the cloud sheet, from a point given in metres from the eye.
vec2 sheet(vec3 fromEye){return (vec2(dot(fromEye,u_east),dot(fromEye,u_north))+u_view.xy)/CLOUD_SCALE;}
// How far the wind has carried it.
vec2 windAt(){return u_weather.xy/CLOUD_SCALE;}
// Subpixel windows and roof lines flash as the view moves. Keep a one-pixel
// footprint in the existing air pass. Reject flat surfaces and the outline
// of a nearby subject, even when the centre pixel belongs to the skyline.

// Sample the same opaque image as the centre. The cyan of a route or a label over a roof is composited later.
vec3 distantNeighbour(vec2 at,vec3 centre){
  vec4 sampleColor=u_frontMode>0.?textureLod(u_frontSolid,at,0.):textureLod(colorTexture,at,0.);
  // A neighbour in the clear sky has not been lit by this pass yet. Do not bring its backdrop into a roof.
  return u_backdrop.w>0.&&sampleColor.a<.955?centre:sampleColor.rgb;
}
vec3 softenDistance(vec3 color,float d){
  float amount=u_farEdges*smoothstep(120.0,520.0,d)*(1.0-smoothstep(6500.0,16000.0,d));
  if(amount<.001)return color;
  vec2 uv=v_textureCoordinates,px=1.0/czm_viewport.zw;
  vec2 dx=vec2(px.x,0.0),dy=vec2(0.0,px.y);
  vec3 l=distantNeighbour(uv-dx,color),r=distantNeighbour(uv+dx,color);
  vec3 b=distantNeighbour(uv-dy,color),t=distantNeighbour(uv+dy,color);
  const vec3 y=vec3(.2126,.7152,.0722);
  float centre=dot(color,y);
  vec4 taps=vec4(dot(l,y),dot(r,y),dot(b,y),dot(t,y));
  float hi=max(centre,max(max(taps.x,taps.y),max(taps.z,taps.w)));
  float lo=min(centre,min(min(taps.x,taps.y),min(taps.z,taps.w)));
  amount*=smoothstep(.025,.15,hi-lo);
  if(amount<.001)return color;
  float nearestDepth=min(min(textureLod(depthTexture,uv-dx,0.).r,textureLod(depthTexture,uv+dx,0.).r),
                         min(textureLod(depthTexture,uv-dy,0.).r,textureLod(depthTexture,uv+dy,0.).r));
  if(nearestDepth<.9999999){
    vec4 nearest=czm_windowToEyeCoordinates(gl_FragCoord.xy,nearestDepth);
    amount*=smoothstep(100.0,150.0,length(nearest.xyz)/max(nearest.w,.000001));
  }
  vec3 mid=(l+r+b+t)*.25;
  // A single subpixel mullion changes faster than a solid wall. Keep contrast on broad edges and use the
  // existing four neighbours to attenuate the isolated peak, also on long-distance silhouettes.
  float gain=mix(.48,.70,smoothstep(.045,.24,abs(centre-dot(mid,y))));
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
  vec4 foreground=frontLayer(base.rgb);
  // The scene is drawn over nothing, so its opacity tells how much of a pixel it fills: the rest is sky. (The compositor
  // leaves its own answer with no such share, but keeps the solid scene it was given.) Such a rim may have been left with
  // the depth of the sky: it stands where its neighbour does.
  float held=1.,twigs=0.;
  if(u_backdrop.w>0.){
    if(u_frontMode>0.)base=textureLod(u_frontSolid,v_textureCoordinates,0.);
    held=base.a>.955?1.:base.a<.012?0.:base.a;
    // Twigs before the ground have taken their cover off it (groves_shader.js, plantOver): no sky is near these.
    bool bare=held<1.&&raw<.9999999;
    if(held>0.&&raw>=0.9999999||bare){
      vec3 next=vec3(1./vec2(textureSize(depthTexture,0)),0.);
      vec4 near=vec4(textureLod(depthTexture,v_textureCoordinates+next.xz,0.).r,textureLod(depthTexture,v_textureCoordinates-next.xz,0.).r,
        textureLod(depthTexture,v_textureCoordinates+next.zy,0.).r,textureLod(depthTexture,v_textureCoordinates-next.zy,0.).r);
      if(!bare)raw=min(min(near.x,near.y),min(near.z,near.w));
      else if(max(max(near.x,near.y),max(near.z,near.w))<.9999999){twigs=1.-held;held=1.;}
    }
  }
  float seenAt=raw;
#ifdef GROUND_DEPTH
  // A map that draws its marks over the hills clears the ground's depth before it draws them,
  // and the frame's depth then holds a plane through the horizon where the ground was. Read
  // alone it put the ground at that plane and the hills beyond the horizon in open sky, an
  // unhazed dark band along it. The globe keeps a copy of its own depth (0 where there is no
  // ground); the nearer of the two is what is seen. It is read through u_groundDepth, never
  // the engine's own uniform for it: see groundDepthTexture().
  float kept=czm_unpackDepth(texture(u_groundDepth,v_textureCoordinates));
  if(kept>0.0)seenAt=min(seenAt,kept);
#endif
  bool solid=seenAt<0.9999999;
  vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy,seenAt);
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
  vec3 color=u_backdrop.w>0.?base.rgb:clamp((base.rgb-foreground.rgb)/max(.001,1.-foreground.a),0.,1.);
  vec3 stars=vec3(0.);
  if(held<1.){
    if(held>0.)color=clamp((color-(1.-held)*u_backdrop.rgb)/held,0.,1.);
    else stars=max(color-u_backdrop.rgb,vec3(0.));
  }
  vec3 way=domeWay(ray),haze=airLight(way);
  bool own=true;
  airTaken=u_airTint.rgb;
#ifdef FROM_ABOVE
  float far=u_overview.x;
  airTaken=mix(airTaken,vec3(1.5,1.5,1.45),u_lowSun.w*smoothstep(.1,.95,dot(ray,u_sunDirection)));
#endif
#ifdef CITY_NIGHT
  float urbanGlow=u_streetEye.z*(1.-far);
  float deck=smoothstep(.4,1.,u_cloud.x);
  haze+=urbanGlow*cityDome(mu,deck);
#endif
  if(u_weather.z+u_weather.w>0.){
    color*=mix(vec3(1.),vec3(.859,.912,.949),u_weather.z*u_sun.z);
  }
  if(solid){
    float d=length(eye.xyz)/eye.w;
    color=softenDistance(color,d);
    float h1=h0+mu*d+d*d/(2.0*EARTH);
    vec3 land=color;        // the ground with its water, before the city's own light
#ifdef CITY_NIGHT
    if(far<1.){
    seeShade(seenWorld,cross(surfaceAcross,surfaceAlong),d,raw);
    // Sample ground, channel and shore once for water, wet pavement,
    // snow and street lamps. They all see the closest depth surface.
    vec4 survey=vec4(0.,-1000.,0.,0.); // water, ground height, shallows, level water
    if((u_streetField.z>0.||u_waterEye.z>0.)&&d<(u_waterEye.z>0.?60000.:22500.))survey=surfaceField(eye.xyz/eye.w,h0,d,color);
    // A ship says so in the picture's opacity (river_bus_shader.js AFLOAT): its foot is as low as the water beside it.
    // MIRRORED there marks the water that shows its hull upside down, PLAIN the water the photograph has covered. Twigs leave any opacity: only over water is it a mark.
    bool afloat=abs(base.a*255.-254.)<.45;
    if(afloat)survey.x=waterDamp=0.;
    bool hull=abs(base.a*255.-245.)<.45&&waterHere.x>.2;
    if(hull||abs(base.a*255.-246.)<.45){
      survey.x=hull?1.:max(survey.x,smoothstep(.5,3.,waterHere.x));
      color=mix(color,vec3(.21,.26,.25),survey.x);survey.w=max(survey.w,survey.x);
    }
    vec3 growing=color;     // what is painted on the ground lies behind the twigs before it
    if(d<1650.)color=mix(color,roadPavement(color,eye.xyz/eye.w,h0,d,survey),offOwnField(eye.xyz/eye.w));
    if(survey.x<.4&&twigs<=0.)color=rimBeforeWater(color,ray,d);
    if(survey.x>.003||waterDamp>.01)color=openWater(color,eye.xyz/eye.w,ray,haze,d,survey);
    if(twigs>0.){
      // The photograph has the river nearly black and green: twigs before it hold the shade of the water that is there now.
      growing=mix(growing,max(growing+(1.-twigs)*(color*.5-vec3(.080,.118,.110)),0.),survey.x);
      twigs*=2.-twigs;    // of what they are drawn over a part is lost with it
      color=mix(color,growing,twigs);
    }
    land=color;
    if(u_streetField.z>0.&&u_sun.z>0.&&d<7500.){
      growing=color;
      color=daylightCity(color,eye.xyz/eye.w,h0,d,survey);
      color=mix(color,growing,twigs);
    }
    // Not where the haze lets less than a hundredth through: it is thinnest at the eye when the eye is high.
    if(u_weather.z+u_weather.w>0.&&d*u_haze.x*exp(-max(0.,h0)/u_haze.y)<5.){
      weatherLaid=1.;growing=color;   // the open ground has its snow and its wet from its own program (ground_surface.js)
      color=citySurface(color,eye.xyz/eye.w,h0,d,survey);
      color=mix(color,growing,twigs);
    }
    if(u_streetEye.z>0.){
      // What no lamp reaches is grey and dark, and never blue: eye and camera are set for the lamps. A lit window stays.
      float own=dot(color,vec3(.2126,.7152,.0722));
      color=mix(color,mix(vec3(own),color,.72)*vec3(.70,.69,.68),u_streetEye.z*(1.-smoothstep(.22,.46,own)));
      if(!afloat)color=streetLighting(color,eye.xyz/eye.w,h0,d,survey);  // a ship and a pier bring their own lamps
      color+=cityHalo()*u_streetEye.z;
      float air=urbanGlow*(1.-exp(-d*.000095))*exp(-abs(mu)*3.1);
      color=mix(color,haze,air*.54);
    }
    color=cityShade(color,ray,survey.x);
    if(d<2600.){
      if(u_apronEye.w>0.)color=apronLighting(color,ray*d,u_weather.z,u_apronEye,u_apronEast,u_apronNorth,0.);
      if(u_apronEyeB.w>0.)color=apronLighting(color,ray*d,u_weather.z,u_apronEyeB,u_apronEastB,u_apronNorthB,1.);
    }
    }
#endif
#ifdef FROM_ABOVE
    // What is written or flies before the ground has its own light: no lamp of a street shines on it, and less of the air is
    // laid on it, or a haze would take the names and the routes from the map. Houses belong to the ground.
    if(far>0.){
#ifndef GROUND_DEPTH
      // The map keeps the ground in the frame's own depth, under its marks: what the ground alone was is in the globe's copy.
      float kept=czm_unpackDepth(textureLod(u_groundDepth,v_textureCoordinates,0.));
      if(kept>0.&&kept<1.)
#endif
      own=(kept-raw)*czm_log2FarDepthFromNearPlusOne*.693*d*max(.02,-(mu*(EARTH+h0)+d)/(EARTH+h1))<130.;
      color=mix(color,own?landBelow(land,eye.xyz/eye.w,ray,up,mu,h0,h1,d):land,far);
    }
#endif
#ifdef FROM_ABOVE
    if(u_over.w>0.)color*=1.-u_over.w*(1.-underClouds(vec2(dot(ray,u_east),dot(ray,u_north))*d,h1,2.*d/(czm_viewport.w*czm_projection[1][1])))*vec3(1.10,1.,.86);
#endif
    // What the clouds put between this ground and the sun. The light of the sky stays, and it is blue.
    if(u_domeLight.z>0.&&h1<u_cloud.y)color*=1.-u_domeLight.z*fade*(1.-cloudLight(ray*d))*vec3(1.10,1.,.86);
    // The exposure a camera would have for this light: more for what is dark, nothing for what is white already. Set before
    // the air, which has its own brightness: what is far away still runs into the sky.
    color*=u_exposure/(1.+(u_exposure-1.)*color);
    vec3 taken=opticalDepth(h0,h1,d)*airTaken;
    float most=u_haze.z;
#ifdef FROM_ABOVE
    if(far>0.){
      taken=(taken+far*thinAir(h0,h1,mu,d)*AIR_BLUE)*(own?1.:1.-.7*far);most=mix(most,1.,far);
      haze=mix(haze*mix(vec3(1.),vec3(1.08,.975,.89),u_overview.w),MOON_HAZE,far*(1.-smoothstep(0.,.3,u_sun.z)));
    }
#endif
    color=haze+(color-haze)*(1.-(1.-exp(-taken))*most*fade);
  }
  if(!solid||held<1.){
    vec3 sky=flightSky(openSky(way),stars,ray,mu,max(dot(ray,u_sunDirection),0.));
#ifdef CITY_NIGHT
    // Through the gaps of a deck one sees the dark above it, not the light it throws back.
    sky+=urbanGlow*cityDome(mu,deck*.25)*(1.-.45*deck);
#endif
#ifdef FROM_ABOVE
    if(far>0.)sky+=far*(1.-smoothstep(0.,.3,u_sun.z))*airGlow(h0,mu);
#endif
    vec4 seen=domeClouds(way,h0,false);
#ifdef CITY_NIGHT
    // By night a heap has no lit rim and no shaded side: a soft patch against the glow, thin at its edges.
    if(urbanGlow>0.){
      seen=mix(seen,domeClouds(way,h0,true),.70*urbanGlow);
      float held=mix(mix(seen.a,seen.a*seen.a*(1.5-.62*seen.a),.9),seen.a,deck);
      seen.rga*=mix(1.,held/max(seen.a,.004),urbanGlow);
    }
#endif
    sky=mix(sky,iceColor(),seen.b);
    if(seen.a>.002){
      vec3 cloud=cloudColor(seen);
      float shell=mix(u_domeShell.x,u_domeShell.y,u_domeWayB.w/(u_domeWayA.w+u_domeWayB.w));
#ifdef CITY_NIGHT
      // The city lights them from below, most where they hang thick over it.
      cloud=mix(cloud,cloud*.62+vec3(.090,.083,.076)*(1.+1.2*deck)*(1.22-.55*seen.g/seen.a)+cityDome(mu,deck)*(.92-.4*deck),urbanGlow);
#endif
      cloud=throughAir(cloud,haze,opticalDepth(h0,shell,domeReach(h0,max(mu,u_domeShell.z),shell))*u_haze.z*u_airTint.w);
      // Successive banks seen along the horizon lose contrast through the intervening air.
      float distanceVeil=(1.-smoothstep(.01,.24,way.z))*(1.-.76*smoothstep(.48,.98,u_cloud.x));
      sky=mix(sky,cloud,seen.a*(1.-.66*distanceVeil));
    }
    // Stable sub-LSB dither on the sky only to break 8-bit bands.
    float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    sky+=vec3(grain-.5)*(1.05/255.);
    if(solid)color=mix(sky,color,mix(1.,held,fade));
    else{
      // What has no depth of its own (a wire, a glow) stands before the sky with its opacity, and out of its haze.
      if(u_backdrop.w>0.&&held>0.){
        foreground=vec4(foreground.rgb+(1.-foreground.a)*held*color,1.-(1.-foreground.a)*(1.-held));
      }
      color=mix(color,sky,fade);
    }
  }
#ifdef FROM_ABOVE
  if(u_over.w>0.)color=behindClouds(color,ray,mu,h0,solid?length(eye.xyz)/eye.w:1.e9,haze,airTaken,u_over.w*fade*(own?1.:.3));
#endif
  // Rain, snow and fog lie over the city and the sky in uneven banks.
  vec4 bank=airBanks(ray,mu,h0,solid?length(eye.xyz)/eye.w:24000.,haze)*fade;
#ifdef FROM_ABOVE
  bank*=1.-far;
#endif
  color=color*(1.-bank.a)+bank.rgb;
  if(u_strike.w>0.)color=lightning(color,ray,mu,h0,solid?length(eye.xyz)/eye.w:1.e9);
#ifdef CITY_NIGHT
  if(u_lampEye.w>0.||u_lampEyeB.w>0.){
    color=applyAirframeLights(color,ray,solid?length(eye.xyz)/eye.w:10000.);
  }
#endif
  color=foreground.rgb+(1.-foreground.a)*color;
  // The answer of a camera, held back as the pass fades out: true blacks, a steeper middle, highlights that bend before
  // they clip. The sky keeps the tones it was given and takes only a part of the curve.
  vec3 graded=max(color-.004,0.0);
  vec3 over=max(graded-.75,0.)*4.;
  graded=min(graded,.75)+.25*over*inversesqrt(sqrt(1.+over*over*over*over));
  float luma=dot(graded,vec3(.2126,.7152,.0722));
  if(solid){
    // No roof is as bright and as green at once as its photograph makes it, and the dark of a photograph leans to violet
    // where the sky that lights it is blue.
    graded.g-=max(graded.g-max(graded.r,graded.b)-.15,0.)*.62;
    graded.g+=max(.5*(graded.r+graded.b)-graded.g,0.)*.7*(1.-smoothstep(.12,.42,luma))*u_sun.z;
    luma=dot(graded,vec3(.2126,.7152,.0722));
  }
  // Lawns and painted roofs are the first to look like paint: what is strong already is held back.
  float strong=(max(max(graded.r,graded.g),graded.b)-min(min(graded.r,graded.g),graded.b))/max(luma,.08);
  float calm=solid?.24*smoothstep(.4,1.0,strong)+.26*smoothstep(.8,1.7,strong):.16*smoothstep(.45,1.3,strong);
  graded=max(mix(vec3(luma),graded,u_grade.y*(1.0-calm)),0.0);
  graded=mix(graded,graded*graded*(3.0-2.0*graded),(u_grade.x-1.0)*(solid?mix(.4,1.0,held):.4));
  vec2 corner=v_textureCoordinates-.5;
  graded*=1.0-u_grade.z*dot(corner,corner);
  float opacity=base.a;
#ifdef CITY_NIGHT
  opacity=waterTold(opacity);
#endif
  out_FragColor=vec4(clamp(mix(color,graded,fade),0.0,1.0),u_backdrop.w>0.?1.:opacity);
}`;

// A map that clears its ground depth needs GROUND_DEPTH; one with streets the whole city, or what is seen of it from far
// above alone.
export function atmosphereShader({groundDepth=false,streets=false,above=streets}={}){
  const sky=SKY_DOME_GLSL+FLIGHT_SKY_GLSL;
  const body=ATMOSPHERE_SHADER.replace('// STREET_SURFACE',(streets?DETAIL_GLSL+sky+SUN_SHADE_GLSL+WATER_FIELD_GLSL+STREET_GLSL+AIRFRAME_LIGHT_GLSL+APRON_LIGHT_GLSL:above?sky+SUN_SHADE_GLSL+LAMPS_GLSL:sky)+(above?OVERVIEW_GLSL:''));
  return `${groundDepth?'#define GROUND_DEPTH\n':''}${above?'#define FROM_ABOVE\n':''}${streets?'#define CITY_NIGHT\n':''}${body}`;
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
export function frontLayers(scene){
  if(scene.highDynamicRange || !scene._environmentState?.useOIT)return null;
  const layers=scene._view?.oit;
  if(!(layers?._translucentMRTSupport||layers?._translucentMultipassSupport))return null;
  const parts=[layers._accumulationTexture,layers._revealageTexture,layers._opaqueTexture];
  if(parts.some(part=>!part||part.isDestroyed?.()))return null;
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

// Between two directions, by way of the one above when they stand opposite.
function turned(a,b,t){
  const v=[0,1,2].map(i=>a[i]+(b[i]-a[i])*t),n=Math.hypot(...v);
  return n>.05?v.map(x=>x/n):[0,0,1];
}
function precipitationFall(rain,snow){
  return RAIN_FALL-(RAIN_FALL-1.44*SNOW_FALL)*snow/Math.max(.001,rain+snow);
}

export class SceneAtmosphere {
  // `restoreImagery(layer)` puts a ground layer back to the look it has without this. `drops`: how many fall round the lens.
  constructor(C,scene,{now=()=>performance.now(),restoreImagery=()=>{},distanceEdges=false,streets=null,still=false,drops=distanceEdges?15360:8192}={}){
    Object.assign(this,{C,scene,now,restoreImagery,distanceEdges,streets});
    this.edgeWeight=1;
    this.active=false;this.parameters=null;this.stage=null;this.stageKey=null;this.saved=null;
    this.weatherAt=now();this.moving=true;this.styledAt=-Infinity;
    this.airframeLamps=streets?new AirframeLamps(C):null;
    this.peerLamps=streets?new AirframeLamps(C,'B'):null;
    this.apronLighting=streets?new ApronLighting(C,scene):null;
    this.flightSky=new FlightSky(C,scene);
    this.dome=new SkyDome(C,scene);
    this.water=streets?new WaterField(C,scene):null;
    this.detail=streets?new DetailMap(C,scene):null;
    this.sunShade=streets?new SunShade(C,scene):null;
    this.hillsBelow=streets?new SunShade(C,scene,{reach:24000}):null;     // for the view from far above
    this.precipitation=new PrecipitationVolume(C,scene,drops);
    this.storm=new StormLight(C,still);
    const c3=()=>new C.Cartesian3(),c4=()=>new C.Cartesian4();
    this.values={sun:new C.Cartesian3(0,0,1),east:new C.Cartesian3(1,0,0),north:new C.Cartesian3(0,1,0),
      lean:c3(),haze:c4(),overview:c4(),hazeHorizon:c3(),hazeSun:c3(),cloud:c4(),sunColor:c3(),sunDisc:c4(),view:c4(),weather:c4(),grade:c3(),backdrop:c4()};
    this.scratch={origin:c3(),frame:new C.Matrix4(),local:c3(),toLight:c3(),up:c3()};
    this.lowClouds=new LowClouds(C,scene,{stage:ATMOSPHERE_STAGE,values:this.values,dome:this.dome,fade:()=>this.values.view.w,
      groundKept:()=>groundDepthCleared(scene.globe),groundDepth:()=>groundDepthTexture(scene.context),front:()=>frontLayers(scene),
      lowSun:()=>this.sunShade?.values.lowSun});
    this.light=C.DirectionalLight?new C.DirectionalLight({direction:new C.Cartesian3(0,0,-1),intensity:2}):null;
    this.removeTick=scene.preUpdate?.addEventListener?.(()=>this.tick());
    // Others that dress the same sky (the cockpit) ask this before they do.
    scene.aerodtAtmosphere=this;
  }
  // A close wet canopy can refract the opaque view after that target has
  // closed. During an opaque draw it would be a framebuffer feedback loop.
  paneBackdrop(){
    const {scene,C}=this,pass=scene.context?.uniformState?.pass;
    if(this.active&&pass!=null&&pass===C.Pass?.TRANSLUCENT)return frontLayers(scene)?._opaqueTexture;
  }
  // `look` is {style,time,weather,quality}; `tier` settles a quality of 'auto'.
  // `cut`: nobody sees the map, and the look is there at once.
  apply(look,tier='medium',{efficient=false,cut=false}={}){
    this.efficient=efficient;
    const parameters=lookParameters(look,tier);
    if(parameters.look.style!=='realistic'||!this.light||!this.C.PostProcessStage||!this.scene.postProcessStages){
      this.leave();this.parameters=parameters;return parameters;
    }
    this.parameters=parameters;
    this.change=this.active&&!cut?dissolve(this.shown,parameters,this.now()):null;
    this.turn=this.change&&this.sunVector?{at:this.now(),sun:this.sunVector,light:this.lightVector}:null;
    if(!this.active)this.enter();
    this.write(parameters);
    this.dome.look(parameters,parameters.quality.skyPicture);
    this.build();
    this.styledAt=-Infinity;
    this.tick();
    this.scene.requestRender?.();
    return parameters;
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
    this.cancelPreparation();
    this.change=this.shown=this.turn=null;
    this.coverSky(false);this.dome.clear();this.lowClouds.clear();
    this.precipitation.destroy();
    if(!this.stormSource)this.storm.reset();
    this.flightSky?.clear();this.water?.clear();this.detail?.clear();this.sunShade?.clear();this.hillsBelow?.clear();this.apronLighting?.clear();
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
    const {rain,snow}=p.precipitation;
    const fall=precipitationFall(rain,snow);
    v.lean.x=p.precipitation.wind[0]/fall;v.lean.y=p.precipitation.wind[1]/fall;v.lean.z=fogOf(p);
    v.haze.x=p.haze.extinction*(1-FOG_IN_BANKS*v.lean.z);v.haze.y=p.haze.scaleHeight;v.haze.z=p.haze.strength;
    v.cloud.x=p.cloud.coverage;v.cloud.y=p.cloud.base;v.cloud.z=p.cloud.thickness;v.cloud.w=p.cloud.opacity;
    set3(v.sunColor,p.tones.sunColor);
    v.sunDisc.x=p.sunDisc;v.sunDisc.y=p.sunGlow;v.sunDisc.z=p.tones.daylight;v.sunDisc.w=p.cloud.shadow;
    v.grade.x=p.grade.contrast;v.grade.y=p.grade.saturation;v.grade.z=p.grade.vignette;
    if(this.light){
      this.light.intensity=p.light.intensity;
      const [r,g,b]=p.light.color;
      this.light.color=new this.C.Color(r,g,b,1);
    }
  }
  // While the numbers of one look go over into the next (weather_change.js), the sun and the light go over the sky.
  turnLight(now){
    const {sun,light}=this.parameters,{turn}=this,t=turn?smooth(0,1,(now-turn.at)/(1000*DISSOLVE_S)):1;
    this.sunVector=t<1?turned(turn.sun,sun.vector,t):sun.vector;
    this.lightVector=t<1?turned(turn.light,light.vector,t):light.vector;
    if(t>=1)this.turn=null;
  }
  // Where the painted sky covers all there is behind the scene, the engine's own (0.6 to 1 ms of built-in graphics)
  // is not drawn. The scene then stands before the colour of its horizon and with no opacity, which tells the sky's
  // share of every pixel (main, above).
  coverSky(on){
    const {scene,C}=this,v=this.values.backdrop;
    if(!on){
      v.w=0;
      const own=this.engineSky;
      if(!own)return;
      this.engineSky=null;
      if(own.sky)own.sky.show=own.show;
      if(own.box)own.box.show=own.boxShown;
      if(own.background)scene.backgroundColor=own.background;
      return;
    }
    const own=this.engineSky??={sky:scene.skyAtmosphere,show:scene.skyAtmosphere?.show,background:scene.backgroundColor,color:new C.Color(0,0,0,0)};
    if(own.sky?.show)own.sky.show=false;
    const box=scene.skyBox;
    if(box&&!box.aerodtStars&&box.show){own.box??=box;own.boxShown??=true;box.show=false;}
    [v.x,v.y,v.z]=this.dome.horizon??[0,0,0];v.w=1;
    own.color.red=v.x;own.color.green=v.y;own.color.blue=v.z;own.color.alpha=0;
    if(scene.backgroundColor!==own.color)scene.backgroundColor=own.color;
  }
  build(){
    const ground=groundDepthCleared(this.scene.globe),key=String(ground);
    if((this.pendingProgram??this.whole)?.key===key)return;
    this.cancelPreparation();
    this.stageGround=ground;
    const program=(key,options)=>{
      const fragmentShader=atmosphereShader({groundDepth:ground,...options}),prep=prepareAirProgram(this.C,this.scene,fragmentShader);
      return prep&&{...prep,fragmentShader,key,since:this.now()};
    };
    // Creating the two commands does not start the driver. chooseProgram starts a link on first use.
    if(this.streets)this.plain=program(`plain ${key}`,{above:true});
    const whole=program(key,{streets:Boolean(this.streets)});
    // Back to the way the ground was read before the last request was ready: it is on the screen still.
    if(this.stage&&this.stageKey===key){this.whole=whole;return;}
    this.pendingProgram=whole;
    if(!this.pendingProgram)this.install({key,fragmentShader:atmosphereShader({groundDepth:ground,streets:Boolean(this.streets)})});
  }
  cancelPreparation(){
    for(const name of ['pendingProgram','whole','plain']){this[name]?.release();this[name]=null;}
  }
  // Nothing dresses the scene yet: this is what a map waits for before it is shown. The whole air of the city may
  // still be on its way behind a plain one.
  get bare(){return Boolean(this.active&&(this.pendingProgram||this.plain)&&!this.stage);}
  // Which of the two draws this frame. The first time the whole one is there near the ground, the picture with the plain air
  // dissolves into it, where the page says how (globe.js, drone_sky.js); higher up nobody can tell them apart.
  chooseProgram(height){
    const {plain,pendingProgram:pending}=this;
    const ready=program=>{
      if(!program||program.ready)return Boolean(program);
      const now=this.now();
      // Even COMPLETION_STATUS_KHR can wait behind an upload on ANGLE.
      // A cold city link can take tens of seconds. Once the plain sky
      // is drawing, short camera cuts must not restart per-frame polling.
      // The first usable sky and a replacement depth mode keep priority.
      program.firstTry??=now;
      const elapsed=now-program.firstTry;
      const coldCity=elapsed>=2500&&this.preparingCity;
      const canWait=this.stage&&program===pending&&(coldCity||!this.scene.aerodtCovered);
      if(canWait&&now<program.retryAt)return false;
      if(program.warm()){program.ready=true;return true;}
      program.retryAt=canWait&&elapsed>350?now+(coldCity?320:elapsed>1200?100:64):now;
      return false;
    };
    const high=this.high=Boolean(plain)&&height>PLAIN_ABOVE_M[this.high?0:1];
    // On D3D11 a cold city program can keep frame destruction waiting for 30 s,
    // even with parallel compilation. An overview uses only the sky and haze.
    // Keep the close-up program idle there, including during a 2D map opening.
    const overview=high||Boolean(plain&&this.scene.mode!==undefined&&this.scene.mode!==this.C.SceneMode?.SCENE3D);
    if(!overview&&ready(pending)){
      // It is taken between two frames: this one is being drawn.
      if(this.stage&&this.beforeWhole&&!pending.held){
        if(pending.held===undefined){
          pending.held=false;
          globalThis.setTimeout(()=>{
            if(this.pendingProgram!==pending)return;
            this.beforeWhole();pending.held=true;this.scene.requestRender?.();
          },0);
        }
      }else{this.whole=pending;this.pendingProgram=null;}
    }
    const next=overview||!this.stage&&this.pendingProgram&&this.now()-pending.since>STAND_IN_MS?plain:this.whole;
    const changing=next&&next.key!==this.stageKey;
    if(changing&&ready(next))this.install(next);
    if((!overview&&this.pendingProgram)||(changing&&!next.ready))this.scene.requestRender?.();
  }
  // Only the plain one is on screen: no street, no wave, no wall is drawn here.
  get plainShown(){return Boolean(this.stage&&this.plain&&this.stageKey===this.plain.key);}
  get preparingCity(){return Boolean(this.pendingProgram&&!this.high&&this.plainShown&&this.stage.enabled);}
  install({key,fragmentShader}){
    const stages=this.scene.postProcessStages,v=this.values,above=key===this.plain?.key;
    this.handed=Boolean(this.stage);
    if(this.stage)stages.remove(this.stage);
    this.stage=stages.add(new this.C.PostProcessStage({name:ATMOSPHERE_STAGE,fragmentShader,uniforms:{
      ...this.streets?.stageUniforms(),...this.airframeLamps?.uniforms,...this.peerLamps?.uniforms,...this.apronLighting?.uniforms,...this.flightSky.uniforms,...this.dome.uniforms,...(this.streets?this.dome.overUniforms:null),...this.water?.uniforms,...this.detail?.uniforms,...(above?this.hillsBelow:this.sunShade)?.uniforms,
      u_sunDirection:()=>v.sun,u_east:()=>v.east,u_north:()=>v.north,
      ...(this.streets&&{u_overview:()=>v.overview}),u_haze:()=>v.haze,u_hazeHorizon:()=>v.hazeHorizon,u_hazeSun:()=>v.hazeSun,
      u_weather:()=>v.weather,u_lean:()=>v.lean,u_backdrop:()=>v.backdrop,
      u_strike:()=>(this.stormSource??this.storm).strike,
      u_frontMode:()=>{const pair=frontLayers(this.scene);return pair?(pair._translucentMRTSupport?1:2):0;},
      u_frontColor:()=>frontLayers(this.scene)?._accumulationTexture??this.scene.context?.defaultTexture,
      u_frontWeight:()=>frontLayers(this.scene)?._revealageTexture??this.scene.context?.defaultTexture,
      u_frontSolid:()=>frontLayers(this.scene)?._opaqueTexture??this.scene.context?.defaultTexture,
      u_groundDepth:()=>groundDepthTexture(this.scene.context),
      u_exposure:()=>(this.shown??this.parameters).grade.exposure,
      u_farEdges:()=>this.distanceEdges&&this.parameters.look.softEdges!==false?this.edgeWeight:0,
      u_cloud:()=>v.cloud,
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
  // A wind report does not start a new sky transition or reset cloud drift.
  flightWind(east,north){
    const p=this.parameters;
    if(!p?.precipitation?.wind)return;
    const {rain,snow,wind}=p.precipitation;
    if(wind[0]===east&&wind[1]===north)return;
    wind[0]=east;wind[1]=north;
    const fall=precipitationFall(rain,snow);
    this.values.lean.x=east/fall;this.values.lean.y=north/fall;
    this.scene.requestRender?.();
  }
  setMotion(moving){
    if(this.moving===moving)return;
    this.moving=moving;this.weatherAt=this.now();
    this.scene.requestRender?.();
  }
  tick(){
    if(!this.active||!this.parameters)return;
    // The program reads the ground's own depth only where the ground's depth is cleared: follow a change.
    if(groundDepthCleared(this.scene.globe)!==this.stageGround)this.build();
    this.handed=false;
    if(this.pendingProgram||this.plain)this.chooseProgram(this.scene.camera?.positionCartographic?.height??0);
    const C=this.C,scene=this.scene,v=this.values,s=this.scratch;
    // What is on screen: the look itself, or on the way to it from the last one (weather_change.js).
    const between=this.change?.(this.now()),p=this.shown=between??this.parameters;
    if(this.change){
      this.write(p);
      if(!between){this.change=null;this.styledAt=-Infinity;}
      scene.requestRender?.();
    }
    this.turnLight(this.now());
    if(between)between.light.vector=this.lightVector;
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
    this.seeFrom(threeD?place.height:0);
    // Cancel a pending strike as soon as thunder is deselected, even while rain is dissolving.
    if(!this.stormSource)this.storm.update(scene,v,place.height,now,this.parameters.precipitation.thunder);
    if(threeD&&scene.aerodtCovered)this.precipitation.prepare();
    this.precipitation.update(p,v,place.height,fade>0);
    if(fade>0&&place.height<12000)this.detail?.load();
    if(threeD&&place.height<9000)this.sunShade?.update(p,v.east,v.north);
    if(threeD&&this.plainShown)this.hillsBelow?.above(p,v.east,v.north);
    // The map's own space comes up from where this pass begins to go: these stars are gone by then.
    this.flightSky.apply(p,fade===1&&!!scene.context&&!!C.Buffer,threeD?place.height:0,threeD?1-smooth(.6*ATMOSPHERE_FADE_HEIGHTS[0],ATMOSPHERE_FADE_HEIGHTS[0],place.height):1);
    this.paintSky(now,place,fade);
    if(this.water)this.water.withheld=this.plainShown;
    this.water?.update(now,threeD&&this.streets.realistic&&!!C.Texture,p.photo,this.efficient);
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
    if(globe?.imageryLayers&&(now-this.styledAt>=(this.change?65:400)||this.styled3D!==threeD)){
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
  // The clouds and the open sky for this frame, and the colours others take from them.
  paintSky(now,place,fade){
    const {dome,scene,values:v,shown:p}=this;
    if(fade>0){
      const d=scene.camera.directionWC,up=this.scratch.up,dot=a=>d?d.x*a.x+d.y*a.y+d.z*a.z:0;
      const eye=this.skyPlace(place),moved=this.skyEye?Math.hypot(eye.x-this.skyEye.x,eye.y-this.skyEye.y):0;
      const speed=moved/Math.max(1,now-(this.skyAt??now))*1000;
      this.skyEye=eye;this.skyAt=now;
      dome.update(now,eye,[dot(v.east),dot(v.north),dot(up)],{look:p,age:v.view.z,under:this.underDeck(place.height),budget:p.quality.skyTiles+(speed>20&&speed<400?1:0),
        over:this.streets?v.overview.x:0,opening:openingAt(place)});
      if(dome.horizon){
        [v.hazeHorizon.x,v.hazeHorizon.y,v.hazeHorizon.z]=dome.horizon;
        [v.hazeSun.x,v.hazeSun.y,v.hazeSun.z]=dome.towardSun;
      }
    }
    // A program that takes over from the other draws from its first frame on.
    const drawn=this.stage?.ready===true||this.handed;
    this.coverSky(fade===1&&dome.ready&&drawn);
    this.lowClouds.update(now,{place,eye:this.skyPlace(place),look:p,fade:drawn?fade:0,horizon:dome.horizon,night:this.streets?.uniforms?.streetEye?.z??0});
  }
  // An eye on the field of cloud: metres east and north, carried by the wind, and its height.
  skyPlace(place){return {x:this.values.view.x+this.values.weather.x,y:this.values.view.y+this.values.weather.y,h:place.height};}
  // The deck is something looked up at: it thins away as the camera climbs to it. Heaps an aircraft flies among do so where
  // those about the eye do (low_clouds.js).
  underDeck(height){
    const {base,low}=(this.shown??this.parameters).cloud;
    const painted=1-smooth(base*.55,base*.92,height);
    return painted+(lowCloudFade(height,heapsTop(base))-painted)*smooth(0,1,low?.heaps??0);
  }
  // How much of the view from far above an eye at this height has.
  seeFrom(height){
    const v=this.values,o=v.overview,p=this.shown??this.parameters,own=extinctionFrom(p,height)*(1-FOG_IN_BANKS*v.lean.z);
    o.x=overviewShare(height);
    // From up there a haze lies on the land like a veil and a fog in its valleys (clouds_above.js): the map stays a map. The
    // dust of a dry day has a lid, and the hills stand out of it.
    const {rain,snow}=p.precipitation,fall=Math.min(1,8*(rain+snow)),dust=(1-fall)*(1-v.lean.z)*smooth(3.912/40000,3.912/16000,own)*o.x;
    const least=VEIL_M+(FALL_M-VEIL_M)*fall+(VALLEY_FOG_M-VEIL_M)*v.lean.z,flat=1-.62*dust;
    v.haze.x=(own+(Math.min(own,3.912/least)-own)*o.x)/flat;v.haze.y=p.haze.scaleHeight*flat;o.w=dust;
    o.y=(this.streets?.far?.level??0)*(this.streets?.level??0);o.z=this.streets?.far?.near??0;
  }
  // The ground frame under an eye: where the sun and the light stand for it, and its place on the
  // cloud sheet and on the wet ground's patches.
  locate(place){
    const C=this.C,v=this.values,s=this.scratch;
    if(s.longitude===place.longitude&&s.latitude===place.latitude&&s.sun===this.sunVector&&s.light===this.lightVector)return;
    s.longitude=place.longitude;s.latitude=place.latitude;s.sun=this.sunVector;s.light=this.lightVector;
    C.Cartesian3.fromRadians(place.longitude,place.latitude,0,undefined,s.origin);
    C.Transforms.eastNorthUpToFixedFrame(s.origin,undefined,s.frame);
    this.toWorld(this.sunVector,v.sun);this.toWorld(EAST,v.east);this.toWorld(NORTH,v.north);
    this.toWorld(this.lightVector,s.toLight);
    C.Cartesian3.normalize(s.origin,s.up);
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
    this.seeFrom(threeD?place.height:0);
    if(fade>0&&this.dome.parameters)this.dome.bind(this.skyPlace(place),this.underDeck(place.height),this.shown??this.parameters,this.streets?v.overview.x:0,openingAt(place));
    this.lowClouds.bind(place,this.skyPlace(place));
    this.precipitation.place(this.shown??this.parameters,v,place.height,fade>0);
  }
  styleLayer(layer,threeD=this.styled3D){
    if(!this.active||!this.parameters||OWN_LOOK.has(layer.aerodtRole))return;
    const p=this.shown??this.parameters;
    let tone=p.imagery;
    if(threeD&&this.streets){
      if(layer.aerodtRole==='world_imagery'||layer.aerodtPhoto===true)tone=p.photo;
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

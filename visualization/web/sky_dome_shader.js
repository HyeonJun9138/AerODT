// Looking up the painted sky (sky_dome.js): for the air pass, and for whatever mirrors the sky: water, wet
// ground, glass. Everything here reads with textureLod, so it may be called below a branch.
import {DISC_GLSL} from './cloud_shader.js';
import {SKY_COLUMNS,SKY_ROWS} from './sky_radiance.js';
import {DOME_SMALL,DOME_SHADE_M} from './sky_dome.js';

export const SKY_DOME_GLSL=`
uniform sampler2D u_skyDome;
uniform vec4 u_domeWayA;   // how far the eye has moved over the clouds since picture A was painted (m), its weight
uniform vec4 u_domeWayB;
uniform vec4 u_domeShell;  // height of the cloud each picture is hung at (m), sine of the horizon, share of the deck left
uniform vec4 u_domeSize;   // one texel of the whole texture, texels across a sky picture and across a shadow map
uniform vec4 u_domeLight;  // way of the light per metre of height, depth of a cloud's shadow, what gets through on average
uniform vec3 u_skyLit;     // light of the sun on a cloud
uniform vec3 u_skyShade;   // light of the sky on it
uniform vec4 u_airTint;    // how much faster the air takes each colour than it takes brightness, share of it before the clouds
${DISC_GLSL}
vec3 skyFilm(vec3 light){return pow(1.-exp(-light),vec3(.4545));}
// East, north and up of a way of the world.
vec3 domeWay(vec3 ray){return vec3(dot(ray,u_east),dot(ray,u_north),dot(ray,cross(u_east,u_north)));}
vec3 domeTable(vec3 way,float row){
  vec2 sun=vec2(dot(u_sunDirection,u_east),dot(u_sunDirection,u_north));
  float across=dot(way.xy,sun)*inversesqrt(max(1.e-9,dot(way.xy,way.xy)*dot(sun,sun)));
  vec2 at=vec2(sqrt(max(0.,.5-.5*across))*${SKY_COLUMNS-1}.+.5+u_domeSize.w+${DOME_SMALL}.,row+.5+u_domeSize.z);
  return textureLod(u_skyDome,at*u_domeSize.xy,0.).rgb;
}
// The colour of the sky behind the clouds, and the one that distance fades into: the horizon's own, so
// that far hills run into the sky without a seam.
vec3 openSky(vec3 way){return domeTable(way,sqrt(clamp((way.z-u_domeShell.z)/(1.-u_domeShell.z),0.,1.))*${SKY_ROWS-1}.);}
vec3 airLight(vec3 way){return domeTable(way,${SKY_ROWS}.);}
// Along an upward ray to a height above the ground. Factoring the difference of squares avoids
// subtracting two rounded Earth-size values.
float domeReach(float h0,float mu,float height){
  float r0=EARTH+h0,b=r0*mu,delta=(height-h0)*(2.*EARTH+height+h0);
  return delta/(b+sqrt(max(0.,b*b+delta)));
}
// Light of the sun, light of the sky (roots of both, times the cover), high ice cloud, cover. Steeply up
// one sees the floor of a cloud, further out its sides: that is where the picture is hung.
vec4 domePicture(vec3 way,vec4 moved,float shell,float slot,float h0,bool small){
  float disc=u_domeSize.z,side=small?${DOME_SMALL}.:disc;
  vec3 at=way*domeReach(h0,max(way.z,u_domeShell.z),shell-u_cloud.z*.28*smoothstep(.10,.60,way.z))+moved.xyz;
  vec2 q=skyDisc(normalize(at))*(side*.5-1.)+side*.5+vec2(slot*disc,0.);
  if(small)q+=vec2(u_domeSize.w,disc);
  return textureLod(u_skyDome,q*u_domeSize.xy,0.);
}
vec4 domeClouds(vec3 way,float h0,bool small){
  vec4 seen=vec4(0.);
  if(u_domeWayA.w>0.)seen+=u_domeWayA.w*domePicture(way,u_domeWayA,u_domeShell.x,0.,h0,small);
  if(u_domeWayB.w>0.)seen+=u_domeWayB.w*domePicture(way,u_domeWayB,u_domeShell.y,1.,h0,small);
  return seen*u_domeShell.w;
}
vec3 cloudColor(vec4 seen){
  vec2 light=seen.rg/max(seen.a,.004);
  light*=light;
  return skyFilm(u_skyLit*(light.x*1.6)+u_skyShade*light.y);
}
vec3 iceColor(){return skyFilm(u_skyLit*.42+u_skyShade*.30);}
// The colour of the open sky and its clouds along a ray of the world, as a rough mirror shows it. From
// the small picture, already soft: two reads.
vec3 skyReflection(vec3 ray){
  vec3 way=domeWay(ray);
  way.z=max(way.z,.012);way=normalize(way);
  vec3 sky=openSky(way);
  vec4 seen=domeClouds(way,max(czm_eyeHeight,0.),true);
  sky=mix(sky,iceColor(),seen.b*.8);
  return mix(sky,cloudColor(seen),seen.a*smoothstep(.0,.10,way.z));
}
// Share of the sun's light that the clouds let through to a point, given in metres from the eye along
// the axes of the world (ray*distance).
float cloudLight(vec3 fromEye){
  if(u_domeLight.z<=0.)return 1.;
  vec3 at=domeWay(fromEye);
  float height=max(0.,czm_eyeHeight+at.z);
  float disc=u_domeSize.z,side=u_domeSize.w;
  vec2 place=at.xy-u_domeLight.xy*height;
  float light=0.,weight=u_domeWayA.w+u_domeWayB.w,far=1.-smoothstep(.36,.49,length(place)/${DOME_SHADE_M}.);
  if(far<=0.||weight<=0.)return mix(1.,u_domeLight.w,weight);
  if(u_domeWayA.w>0.){
    vec2 q=clamp((place+u_domeWayA.xy)/${DOME_SHADE_M}.+.5,.002,.998)*side;
    light+=u_domeWayA.w*textureLod(u_skyDome,(q+vec2(0.,disc))*u_domeSize.xy,0.).r;
  }
  if(u_domeWayB.w>0.){
    vec2 q=clamp((place+u_domeWayB.xy)/${DOME_SHADE_M}.+.5,.002,.998)*side;
    light+=u_domeWayB.w*textureLod(u_skyDome,(q+vec2(disc,disc))*u_domeSize.xy,0.).r;
  }
  return 1.-weight+mix(u_domeLight.w*weight,light,far);
}
`;

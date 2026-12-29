// Air that is not the same everywhere: shafts of rain and squalls of snow drifting over the city, banks of
// fog lying in its low ground. It stands for everything that falls beyond the drops drawn one by one
// (precipitation_volume.js), and lies over the even haze of the air pass, which knows distance and height only.
//
// A look is cut at a few distances from the eye, always the same ones, and each part is read in its middle: a
// wall near by asks once, the horizon a few times. The pattern belongs to the ground and the wind: it stays
// where it is while the camera turns, and slides by like any other thing in the air when the camera flies.
export const AIR_BANKS_GLSL=`
const float LOW_GROUND=30.;    // metres: the river plain of Seoul and the bay of Ulsan
const float FOG_DEPTH=62.;     // over this height lying fog thins to a third
// Two sizes of unevenness at a place, each .5 on average: cells about a ninth of the repeat across, and
// wisps in them. A wisp narrower than a quarter of the way to it is left out: it would be seen as a stroke.
// One read of one level: every pixel of the picture asks this several times over.
vec2 unevenAir(vec2 at,float repeatM,float away){
#ifdef CITY_NIGHT
  // The shared picture of small structure, read at the size of a landscape. Only differences of its
  // channels count, so that a missing picture gives the average.
  vec4 cell=textureLod(u_detailMap,at/repeatM,3.);
  return clamp(.5+vec2((cell.a-cell.b-.046)*1.1,(cell.r-cell.g)*1.7/(1.+away*24./repeatM)),0.,1.);
#else
  return vec2(noise(at*(9./repeatM)),.5);
#endif
}
// How thick lying fog is at a height, 1 on the low ground.
float lyingAt(float h){return exp(-max(0.,h-LOW_GROUND)/FOG_DEPTH);}
// Colour the banks add, and how much of what stands behind them they hide.
vec4 airBanks(vec3 ray,float mu,float h0,float far,vec3 haze){
  float rain=u_weather.z,snow=u_weather.w,fog=u_lean.z;
  if(rain+snow+fog<.004||h0>9000.)return vec4(0.);
  // Rain and snow come out of the cloud, fog fills the lowest few hundred metres. Nearer than 240 m the
  // drops themselves stand for a shower (precipitation_volume.js).
  float roof=mix(u_cloud.y+60.,LOW_GROUND+5.*FOG_DEPTH,fog),from=0.,most=mix(8600.,5200.,fog),to=min(far,most);
  if(h0>roof)from=mu<-.0005?(h0-roof)/-mu:to;
  else if(mu>.0005)to=min(to,(roof-h0)/mu);
  from=max(from,240.*(1.-fog));
  if(to<=from)return vec4(0.);
  vec2 course=vec2(dot(ray,u_east),dot(ray,u_north));
  // Fog is shallow, and is asked once more than a shower: a look down crosses it in a few hundred metres.
  float s0=from,low0=fog>0.?lyingAt(h0+mu*from):0.,open=1.,parts=float(BANK_STEPS)-1.+fog;
  vec3 sum=vec3(0.);
  for(int i=0;i<BANK_STEPS;i++){
    float part=float(i+1)/parts,s1=min(to,most*part*part);
    if(s1<=s0)continue;
    float s=.5*(s0+s1),h=h0+mu*s+s*s/(2.*EARTH);
    // What falls leans with the wind on its way down from the cloud; fog leans a little on itself.
    vec2 at=u_view.xy+u_weather.xy+course*s-u_lean.xy*max(0.,u_cloud.y-h)*(1.-fog)+vec2(1.3,.7)*h*fog;
    vec2 uneven=unevenAir(at,mix(21000.,7600.,fog),s);
    float dense=(rain*2.7e-4+snow*4.2e-4)*smoothstep(.32,.84,uneven.x*.70+uneven.y*.30)*(1.-smoothstep(u_cloud.y-480.,u_cloud.y+60.,h));
    // Heavy rain is a shade darker than the air round it, snow and fog a shade lighter: as much of it as
    // the even haze in front lets through.
    vec3 lit=haze*(1.+exp(-u_haze.x*s)*(snow*.05+fog*.06*uneven.x-rain*.13));
    if(fog>0.){
      // Its average over the part: ten metres more or less at the foot of a look down are half of all there is.
      float low=lyingAt(h),low1=lyingAt(h0+mu*s1);
      dense+=fog*2.5e-3*(low0+4.*low+low1)/6.*max(0.,1.55*uneven.x+.45*uneven.y);
      // By night the lamps of the city stand in it and light it from below.
      lit+=vec3(.225,.176,.136)*fog*(1.-u_sun.z)*low;
      low0=low1;
    }
    float hides=1.-exp(-dense*(s1-s0));
    sum+=open*hides*lit;
    open*=1.-hides;
    s0=s1;
    if(s1>=to)break;
  }
  return vec4(sum,1.-open);
}
`;

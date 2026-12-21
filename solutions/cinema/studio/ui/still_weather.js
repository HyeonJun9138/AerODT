import {noiseGLSL} from './flight_scenery.js';

// Light directions here are in the terrain's east / up / south frame. The
// photographed surface, the aircraft key and the sun in the sky agree.
export function exposureLight(stage,view){
  const {scenery,parts:{THREE:T}}=stage;
  const weather=scenery.weather,evening=weather==='sunset',night=weather==='night'||weather==='neon';
  const cover={clear:.16,sunset:.26,cloudy:.88,rain:1,snow:.96,night:.15,neon:.32}[weather];
  const sun=stage.sun.clone().applyQuaternion(scenery.world.quaternion.clone().invert());
  const power=night?0:Math.max(0,1-cover)*stage.settings.key;
  const sunColour=stage.keyLight.color.clone();
  const haze=scenery.fog.color.clone(),tint=scenery.tint.clone();
  if(evening){
    const facing=Math.max(0,view.heading.dot(sun));
    haze.set('#c3a8ae').lerp(new T.Color('#ffbf8f'),.35+.65*facing**4);
    tint.set('#eacbbb');
  }
  const sky={sunDirection:{value:sun},sunPower:{value:power},sunColour:{value:sunColour},evening:{value:evening?1:0}};
  return {sky,haze,tint,weather,cover,sun,power,sunColour,night,evening};
}

// The same surveyed shoreline and wind/sun model as the operations map.
// Outside mapped water, and when the shoreline is unavailable, retain the
// original aerial image. No water is inferred from the image colour.
export async function riverForExposure(T,site,view,light,signal){
  if(Math.abs(site.latitude-37.56)>.25||Math.abs(site.longitude-127)>.4)return null;
  const [{bankOffset,bankRaster},{siteFrame},{RIVER_LIGHT_GLSL}]=await Promise.all([
    import('/visualization/han_banks.js'),import('/visualization/skyline_mesh.js'),import('/visualization/river_surface.js')]);
  const {pixels,width,height,step}=await bankRaster(signal);
  signal.throwIfAborted();
  const f=siteFrame(site.longitude,site.latitude);
  const offset=new T.Vector2();
  bankOffset(new T.Vector3(...f.point),offset);
  const map=new T.DataTexture(pixels,width,height,T.RedFormat,T.UnsignedByteType);
  map.magFilter=map.minFilter=T.LinearFilter;map.needsUpdate=true;
  const {night,evening,sun,sunColour,power,cover,haze,weather}=light;
  const wet=weather==='rain'?1:0;
  const uniforms={
    banks:{value:map},bankCentre:{value:offset},extent:{value:new T.Vector2(width*step,height*step)},
    localEye:{value:view.origin},u_sunDirection:{value:sun},u_sunColor:{value:sunColour},u_hazeHorizon:{value:haze},
    u_sun:{value:new T.Vector3(power,0,night?0:evening?.57:1)},
    u_climate:{value:new T.Vector4(cover,night?.3:0,2+4*wet,-1-2*wet)},
    u_weather:{value:new T.Vector4(0,0,wet,weather==='snow'?1:0)},
  };
  const glsl=`
    uniform sampler2D banks;
    uniform vec2 bankCentre,extent;
    uniform vec3 localEye,u_sunDirection,u_sunColor,u_hazeHorizon,u_sun;
    uniform vec4 u_climate,u_weather;
    const vec3 u_east=vec3(1.,0.,0.),u_north=vec3(0.,0.,-1.);
    const float u_streetMotion=0.;
    const float sunset=${evening?'1.':'0.'};
    vec3 nightKey(){return u_sunDirection;}
    ${noiseGLSL}
    ${RIVER_LIGHT_GLSL}
    vec3 riverSurface(vec3 photo,vec3 local){
      vec2 metres=bankCentre+vec2(local.x,-local.z);
      vec2 margin=extent*.5-abs(metres);
      float edge=min(margin.x,margin.y);
      float bank=(texture2D(banks,metres/extent+.5).r*255.-128.)*.5;
      float pixel=clamp(length(fwidth(metres)),.15,20.);
      float aa=clamp(.7*pixel,1.,5.);
      float water=smoothstep(0.,240.,edge)*smoothstep(1.-aa,aa+5.,bank);
      if(water<=.001)return photo;
      vec3 ray=normalize(local-localEye);
      vec3 up=vec3(0.,1.,0.);
      vec3 wind=waterWind(metres,0.,pixel);
      float shallow=1.-smoothstep(6.,62.,bank);
      vec3 normal=riverNormal(up,wind);
      vec3 reflected=riverLight(ray,normal,up,wind,shallow,pixel);
      vec3 radiance=reflected*reflected;
      // The low sun warms only the specular path. Away from it the
      // surface reflects the cooler sky above the horizon.
      float alignment=clamp(dot(reflect(ray,normal),u_sunDirection),0.,1.);
      float glint=pow(alignment,320.)*smoothstep(-.3,.5,wind.x*.85+wind.y);
      float grazing=pow(1.-clamp(-ray.y,0.,1.),3.);
      vec3 sky=mix(vec3(.045,.069,.093),vec3(.29,.198,.199),grazing);
      vec3 dusk=sky*(.94+.15*wind.x+.29*wind.y)+u_sunColor*u_sun.x*
        (glint*1.7+.17*pow(alignment,19.));
      radiance=mix(radiance,dusk,sunset*.79);
      return mix(photo,radiance,water*.86);
    }`;
  return {glsl,uniforms,dispose:()=>map.dispose()};
}

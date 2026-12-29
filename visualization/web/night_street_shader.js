// Lighting in the existing UAM depth/atmosphere pass. A lamp is projected
// onto a visible road or a raised deck at its world position. It never adds
// a pickable object or changes terrain height, network geometry or imagery.
import {RIVER_GLSL} from './river_surface.js';
import {PAVEMENT_GLSL} from './road_pavement.js';

export const STREET_GLSL=`
uniform vec3 u_streetEast;
uniform vec3 u_streetNorth;
uniform vec3 u_streetEye;
uniform float u_streetMotion;
uniform float u_carRange;
uniform vec3 u_streetReady;
uniform sampler2D u_streetAtlas;
uniform vec3 u_streetRiverEast;
uniform vec3 u_streetRiverNorth;
uniform vec3 u_streetField;
uniform vec3 u_streetLevels;
// What one pixel covers of the surface seen in it, across and up the
// picture: in metres on the axes of the world, and on the street grid.
// main() takes them once for every pixel, before its first branch. No
// function here may take a derivative, nor call texture(), which takes one
// to choose its level: below a branch either makes ANGLE's Direct3D compiler
// run every branch and every turn of the loops for every pixel. The maps have
// one level, so textureLod(...,0.) reads the same texels.
vec3 surfaceAcross,surfaceAlong;
vec2 streetAcross,streetAlong;

vec3 waterAt(vec3 ec,float altitude,out float ground){
    ground=-1000.;
    if(u_streetField.z<=0.)return vec3(0.);
    vec2 offset=vec2(dot(ec,u_streetRiverEast),dot(ec,u_streetRiverNorth));
    vec2 uv=u_streetField.xy+offset*u_streetField.z;
    if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))return vec3(0.);
    vec2 local=clamp(vec2(uv.x,1.-uv.y)*u_streetLevels.z,vec2(.5),vec2(u_streetLevels.z-.5));
    // In daylight the only image is the original river mask. At night
    // that same mask shares a corner of the street atlas.
    vec2 size=vec2(textureSize(u_streetAtlas,0));
    vec2 st=size.x>512.?(vec2(1536.,1024.)+local)/size:local/size;
    vec3 told=textureLod(u_streetAtlas,st,0.).rgb;
    if(told.b>.003)ground=u_streetLevels.x+255.*told.b-16.;
    float level=u_streetLevels.x+told.r*u_streetLevels.y;
    float above=altitude-level;
    float source=(1.-smoothstep(.18,1.94,above))*smoothstep(.38,.68,told.g);
    // Behind Yeouido the narrow arm sometimes has no flat 3 x 3 group of
    // 125 m posts. The old green-channel cutoff exposed a dark rectangle
    // of aerial photo. Only the 12.5 m Han shoreline may restore water
    // there, using the same survey's ground up to the highest Han reach
    // (28.3 m ellipsoidal, terrain_water.js). Raised decks stay dry.
    if(told.g<.015){
        if(u_bankEye.z<=0.||ground< -999.||altitude>33.5)return vec3(0.);
        above=altitude-min(ground,28.3);
    }
    if(above>5.2)return vec3(source,0.,0.);
    float shallow;
    float footprint=2.*length(ec)/max(1.,czm_viewport.w*czm_projection[1][1]);
    float wet=bankCoverage(ec,source,above,footprint,shallow);
    return vec3(wet,shallow,1.-smoothstep(.48,.81,abs(above)));
}

// Some pontoons and boat roofs occupy just a few bright aerial texels at
// the same ellipsoid height as the water. Let these pixels survive without
// bringing the much darker duplicate road deck back through the river.
float floatingPhoto(vec3 photo,float d,float shallows){
    if(shallows<.003||d<23.||d>2250.)return 0.;
    float day=smoothstep(.04,.65,u_sun.z);
    float light=dot(photo,vec3(.24,.65,.11));
    float cutoff=mix(.26,.54,day)-.057*u_climate.x;
    float hold=smoothstep(cutoff,cutoff+.13,light);
    if(light>cutoff-.22&&light<cutoff+.13){
        vec2 stepUV=vec2(4.5,1.7)/czm_viewport.zw;
        vec3 nearby=max(textureLod(colorTexture,v_textureCoordinates-stepUV,0.).rgb,textureLod(colorTexture,v_textureCoordinates+stepUV,0.).rgb);
        float white=smoothstep(cutoff+.032,cutoff+.19,dot(nearby,vec3(.24,.65,.11)));
        hold=max(hold,white*smoothstep(cutoff-.22,cutoff-.01,light));
    }
    return hold*smoothstep(.002,.085,shallows)*(1.-smoothstep(1350.,2250.,d));
}
vec4 surfaceField(vec3 ec,float cameraHeight,float d,vec3 photo){
    vec3 delta=czm_inverseViewRotation*ec;
    float dz=dot(delta,cross(u_east,u_north));
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    float ground;
    vec3 channel=waterAt(ec,altitude,ground);
    if(channel.x>.001)channel.x*=1.-floatingPhoto(photo,d,channel.y);
    // A single 30–40 cm DEM step changes the derivative across the entire
    // 2x2 fragment quad. Trust the level in open water, but keep the slope
    // test at the banks, on piles, and on exposed photographic pontoons.
    float levelWater=smoothstep(.96,.999,channel.x)*(1.-smoothstep(.015,.14,channel.y))*channel.z;
    return vec4(channel.x,ground,channel.y,levelWater);
}

bool litCell(float mask,vec2 cell,float columns){
  int index=int(cell.y*columns+cell.x);
  return (int(mask)&(1<<index))!=0;
}
${PAVEMENT_GLSL}
vec4 streetRead(vec2 pixel){
    vec4 encoded=textureLod(u_streetAtlas,pixel/vec2(2048.0,4096.0),0.);
    return encoded*encoded;
}
vec4 streetCity(vec2 site){
    vec2 pixel=site/40.0+vec2(1024.,512.);
    vec2 cell=floor(pixel/512.);
    if(any(lessThan(cell,vec2(0.)))||any(greaterThan(cell,vec2(3.,1.))))return vec4(0.);
    if(!litCell(u_streetReady.x,cell,4.0))return vec4(0.);
    return streetRead(clamp(pixel,vec2(.5),vec2(2047.5,1023.5)));
}
vec4 streetBlock(vec2 site,float stepM,float baseY,float mask,vec4 fallback){
    vec2 pixel=site/stepM;
    vec2 cell=floor(pixel/508.);
    vec2 centre=floor(u_streetEye.xy/(508.*stepM));
    if(any(greaterThan(abs(centre-cell),vec2(1.))))return fallback;
    vec2 slot=mod(cell,3.);
    if(!litCell(mask,slot,3.0))return fallback;
    return streetRead(slot*512.+mod(pixel,508.)+vec2(2.,baseY+2.));
}
vec4 streetEnergy(vec2 site,float span,float footprint){
    float mid=(1.-smoothstep(3300.,5030.,span))*(1.-smoothstep(11.,35.,footprint));
    float local=(1.-smoothstep(700.,1000.,span))*(1.-smoothstep(2.6,7.,footprint));
    vec4 levels=streetCity(site);
    if(mid>0.)levels=mix(levels,streetBlock(site,10.,1024.,u_streetReady.y,levels),mid);
    if(local>0.)levels=mix(levels,streetBlock(site,2.,2560.,u_streetReady.z,levels),local);
    return levels;
}

${RIVER_GLSL}
// Short contact rays in the existing depth pass. Only near sunlit
// surfaces can cast a visible contact shadow. A missing off-screen
// sample contributes nothing and cannot shadow the ground.
float contactShade(vec3 ec,float d,vec3 n,float wet){
    // Reuse the world-space normal measured for the water mask. Discrete
    // ground shadow taps otherwise stamp multiple copies of the deck on
    // the open river. The water has its own reflected light below.
    float facing=dot(n,u_sunDirection)/max(length(n),1.e-5);
    // The metre-scale city marcher would project disjoint copies of a
    // tyre, glass edge and tilted blades onto the near deck. Its own
    // airframe footprint takes over smoothly in the last few dozen metres.
    float direct=(1.-wet)*smoothstep(.09,.48,facing)*u_sun.x*smoothstep(32.,92.,d)*(1.-smoothstep(760.,1920.,d));
    if(direct<=.003)return 0.;
    vec3 ray=czm_viewRotation*u_sunDirection;
    float size=max(.1,d/(czm_viewport.w*czm_projection[1][1]));
    float dist=1.6*size+.22;
    float hit=0.;
    vec4 start=czm_projection*vec4(ec,1.);
    vec4 towards=czm_projection*vec4(ray,0.);
    for(int i=0;i<10;i++){
      vec4 clip=start+dist*towards;
      if(clip.w<=0.||dist>42.)break;
      vec2 uv=.5+.5*clip.xy/clip.w;
      vec2 border=min(uv,1.-uv);
      float edge=min(border.x,border.y);
      if(edge<.002)break;
      float raw=textureLod(depthTexture,uv,0.).r;
      if(raw<.9999999){
          vec4 other=czm_windowToEyeCoordinates(uv*czm_viewport.zw,raw);
          float gap=other.z/other.w-(ec.z+dist*ray.z);
          float soft=smoothstep(size*.7,size*1.85+.07,gap);
          float thick=max(1.8,size*3.5+dist*.49);
          soft*=1.-smoothstep(thick*.52,thick,gap);
          hit=max(hit,soft*smoothstep(.002,.028,edge)*(1.-smoothstep(16.,42.,dist)));
          if(hit>.95)break;
      }
      dist=dist*1.46+.38;
    }
    return hit*direct;
}
// Wet pavement and partial powder on horizontal surfaces. This is an
// optical response to the current shower, not a surface state in physics.
// Reuse the water/ground mask and the city reflection already in this pass.
vec3 citySurface(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=cross(u_east,u_north);
    float dz=dot(delta,up);
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    vec3 across=surfaceAcross,along=surfaceAlong;
    vec3 normal=cross(across,along);
    float facing=dot(normal,up)/max(1.e-6,length(normal));
    // Rain and snow lie on any slope a hill has. A narrow band here gave
    // each terrain triangle its own share and drew the hills in facets.
    float slope=smoothstep(.34,.64,facing);
    float coat=slope*smoothstep(18.,54.,d)*(1.-smoothstep(1460.,2890.,d));
    coat*=1.-smoothstep(u_cloud.y-70.,u_cloud.y+100.,altitude);
    if(coat<.003 || dz>=-.1)return color;
    float ground=survey.y,water=survey.x;
    coat*=1.-water;
    if(coat<.003)return color;
    vec2 site=u_view.xy+vec2(dot(delta,u_east),dot(delta,u_north));
    float scale=d/max(1.,czm_viewport.w*czm_projection[1][1]);
    // Ground one pixel covers, along the look as well as across it. The
    // patches are two turned layers of unlike size (9 m and 21 m cells),
    // each drawn only where a pixel resolves its cells and as its average
    // further off. One level layer, sampled a few pixels to a cell, stood
    // out as a lattice of square blocks over every hillside and park.
    float reach=max(length(vec2(dot(across,u_east),dot(across,u_north))),
                    length(vec2(dot(along,u_east),dot(along,u_north))));
    float cover=clamp(.5
        +.78*(noise(mat2(.8,.6,-.6,.8)*site*.112)-.5)*(1.-smoothstep(1.,3.,reach))
        +.57*(noise(mat2(.28,-.96,.96,.28)*site*.047+vec2(31.7,11.3))-.5)*(1.-smoothstep(2.4,7.,reach)),0.,1.);
    float fine=(noise(site*1.34)-.5)*(1.-smoothstep(.31,1.4,scale));
    float luma=dot(color,vec3(.21,.72,.07));
    float rain=coat*u_weather.z;
    if(rain>.01){
        // Film gathers in broad shallow patches with no torn edge. It thins
        // out over a wide range of slope (40 to 11 degrees), so neighbouring
        // terrain triangles differ too little to show as facets.
        float film=smoothstep(.2,.8,cover+.16*fine*(1.-smoothstep(.25,.9,reach)));
        float level=smoothstep(.77,.98,facing);
        vec3 sky=mix(vec3(.05,.09,.146),u_hazeHorizon*.93,u_sun.z);
        // Damp diffuse material darkens even when we see no reflected sky.
        color*=1.-rain*vec3(.344,.29,.255);
        // The same law as the deck's own film (vertiport_pilot_detail.js),
        // which this joins at 18 to 54 m: little of the sky looked down on,
        // more looked along it, never a mirror. Paving, grass and tree tops
        // cannot be told apart in the photograph, so no ground is flooded.
        float away=1.-clamp(-dz/d,0.,1.);
        float lobe=rain*level*(.28+.25*film)*away*away*away;
        float shine=lobe+rain*level*(.035+.085*film);
        // The image of the scene is laid on wet paving by day only, and comes
        // in with the daylight. At night it was added at 1.65 times its own
        // light, and only past the ring where the deck's film hands over
        // (18 to 54 m from the eye): a pale mirror of railings, masts and
        // lit fronts that began at a fixed distance from the camera and
        // travelled over the deck with it. What a lamp does to wet ground at
        // night is drawn where the lamp stands (streetLighting below, and
        // apronLighting in deck_lights.js), whichever way the camera looks.
        float bright=smoothstep(0.,.35,u_sun.z);
        if(bright>0.&&d<675.&&lobe>.03){
            float vis;
            // One slow lean. A lean per grain tore the image into shreds.
            vec3 damp=normalize(up+(cover-.5)*.026*u_east);
            vec3 mirror=cityReflection(ec,czm_viewRotation*damp,1.6,vis);
            float weight=(1.-smoothstep(380.,675.,d))*smoothstep(.03,.085,lobe);
            sky=mix(sky,mirror,vis*weight*bright);
        }
        color=mix(color,sky,shine);
    }
    if(u_weather.w>0.){
        // Preserve edges and underlying marks in the thin, mottled layer.
        float roof=ground> -999.?smoothstep(5.,16.,altitude-ground):.48;
        float coverageMask=cover*.63+fine*.28+min(1.,luma*.84+.09)*.37;
        float snow=coat*u_weather.w*mix(.58,.94,roof)*smoothstep(.06, .49,coverageMask+.065*roof);
        vec3 frost=mix(vec3(.206,.256,.344),vec3(.855,.897,.934),u_sun.z);
        frost*=.83+.27*luma+.08*fine+.065*cover;
        color=mix(color,max(color,frost),snow);
    }
    return color;
}
vec3 daylightCity(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=cross(u_east,u_north);
    float dz=dot(delta,up);
    float wet=survey.x;
    vec3 slopeAxis=cross(surfaceAcross,surfaceAlong);
    float slope=abs(dot(slopeAxis,up))/max(length(slopeAxis),1.e-6);
    wet*=max(survey.w,smoothstep(.7,.96,slope));
    float shade=contactShade(ec,d,slopeAxis,wet);
    if(wet>.003){
        vec2 site=riverMetres(delta);
        float pixel=d*2./max(1.,czm_viewport.w*czm_projection[1][1]);
        pixel*=mix(1.,2.28,1.-smoothstep(.04,.36,-dz/d));
        vec3 wind=waterWind(site,u_view.z*u_streetMotion,pixel);
        vec3 normal=riverNormal(up,wind);
        float grazing=1.-smoothstep(.04,.89,-dz/d);
        vec3 sky=riverLight(delta/d,normal,up,wind,survey.z,pixel);
        // Blend only to the visible water. This also conceals bridge
        // shadows baked into the photo below the raised bridge mesh.
        color=mix(color,sky,wet*(1.-smoothstep(4400.,7400.,d)));
        if(wet>.25&&d<2830.&&dz< -1.&&grazing>.04){
            float visibility;
            // At steep angles the sky and river dominate. Use the water
            // Fresnel term there so that a bridge does not look like a
            // second road. Preserve the skyline at grazing angles.
            float facing=clamp(-dot(delta/d,normal),0.,1.);
            float back=1.-facing,quad=back*back;
            float fresnel=.0204+.9796*quad*quad*back;
            float spec=mix(.115+.553*grazing,.88*fresnel,smoothstep(.09,.50,facing));
            float spread=1.12+(.8+wind.z)*smoothstep(.1,.66,-dz/d);
            vec3 roughNormal=normalize(up+(normal-up)*spread);
            vec3 reflection=cityReflection(ec,czm_viewRotation*roughNormal,wind.z,visibility);
            float weight=spec*wet*visibility*(1.-smoothstep(1180.,2830.,d));
            color=mix(color,reflection,weight*(.96-.25*wind.z));
        }
    }
    // Deep shadows baked into the orthophoto survive every change of
    // daylight. Restore some diffuse skylight on low, level ground while
    // keeping the mapped water, elevated decks and roofs out of the lift.
    float height=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    float ground=1.-smoothstep(2.,8.,abs(height-survey.y));
    float dim=1.-smoothstep(.055,.33,dot(color,vec3(.21,.72,.07)));
    float fill=dim*ground*smoothstep(.86,.97,slope)*(1.-wet)*u_sun.z;
    color+=vec3(.044,.046,.052)*fill;
    return color*(1.-shade*vec3(.31,.275,.221));
}

// A low road-level wash from headlamps and tail lamps. The profile is an
// animated material on the road, never an object in the operations picture.
// Store direction and phase in the unoccupied right edge of the same atlas.
// A cell hand-off occurs beyond the fade, including in negative quadrants.
vec3 roadLights(vec2 site,vec2 view,float span,float pixel){
    float fade=(1.-smoothstep(550.,745.,span))*(1.-smoothstep(3.3,8.,pixel));
    // Hand near-field illumination over to the moving model headlights.
    if(u_carRange>0.)fade*=smoothstep(.67*u_carRange,u_carRange,span);
    if(fade<=.001)return vec3(0.);
    vec2 cell=floor(site/1524.);
    vec2 centre=floor(u_streetEye.xy/1524.+.5);
    if(any(greaterThan(abs(cell-centre+.5),vec2(.51))))return vec3(0.);
    vec2 slot=mod(cell,2.);
    if(!litCell(floor(u_streetReady.x/256.),slot,2.))return vec3(0.);
    vec2 texel=vec2(1538.,1538.+512.*(slot.x+slot.y*2.))+mod(site/3.,508.);
    vec4 data=(textureLod(u_streetAtlas,texel/vec2(2048.,4096.),0.)*255.-128.)/127.;
    float amplitude=length(data.rg);
    if(amplitude<.068||dot(data.ba,data.ba)<.005)return vec3(0.);
    float toward=-dot(data.rg,view)/max(1.,amplitude*span);
    float front=smoothstep(-.53,.53,toward);
    vec3 hue=mix(vec3(1.,.052,.009),vec3(.79,.85,1.),front);
    // Vary spacing within each 256 m repeat. Filtering in metres keeps a
    // narrow highlight from sparkling in a rotating, grazing view.
    float angle=atan(data.a,data.b)-u_view.z*u_streetMotion*.295;
    float phase=angle*7.+1.65*sin(3.*angle)+.82*sin(angle-.4);
    float gap=abs(fract(phase*.15915494)-.5);
    float width=.023*pixel;
    float head=1.-smoothstep(.023,.091+width,gap);
    float beam=1.-smoothstep(.05,.31+width,gap);
    float group=.59+.48*sin(5.*angle+.75)*sin(5.*angle+.75);
    float power=amplitude*amplitude*group*fade;
    return hue*power*(.085+.42*beam+.79*head/(1.+width*8.));
}

vec3 streetLighting(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=normalize(czm_viewerPositionWC*vec3(1.,1.,1.0067395));
    float dz=dot(delta,up);
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    vec3 slope=cross(surfaceAcross,surfaceAlong);
    vec2 dir=vec2(dot(ec,u_streetEast),dot(ec,u_streetNorth));
    float span=length(dir);
    vec2 site=u_streetEye.xy+dir;
    float footprint=max(length(streetAcross),length(streetAlong));
    // Exclude vertical walls and high aircraft. Across depth discontinuities
    // a divergent footprint must not turn a foreground roof into a light strip.
    float deck=smoothstep(.52,.90,abs(dot(slope,up))/max(length(slope),1.e-6));
    deck=max(deck,survey.w);
    deck*=(1.-smoothstep(95.,245.,altitude))*(1.-smoothstep(1.,4.,footprint/max(18.,d*.015)));
    if(deck<=0.||span>38000.)return color;
    vec4 energy=streetEnergy(site,span,footprint);
    float wide=.93+.46*smoothstep(500.,3200.,span)+.41*smoothstep(4300.,12700.,span);
    vec3 source=energy.r*vec3(1.,.365,.085)+energy.g*vec3(.68,.814,1.);
    vec3 spill=energy.a*vec3(1.,.45,.23);
    vec3 bridge=energy.b*vec3(.10,.28,.63);
    float ground=survey.y,wet=survey.x;
    vec3 moving=roadLights(site,dir,span,footprint)*(1.-wet);
    // Stop lamp pools climbing onto roofs or aircraft. The ground
    // channel shares the 125 m DEM sampling grid with the river; allow
    // the extra clearance only along the marked bridge alignments.
    if(ground> -999.){
        float lift=altitude-ground;
        float overpass=smoothstep(.002,.05,energy.b);
        float allowed=9.+25.*overpass;
        float road=1.-smoothstep(allowed,allowed+13.,lift);
        source*=road;
        moving*=road;
        spill*=.18+.82*road;
        bridge*=road;
    }
    if(ground< -999.)moving=vec3(0.);
    float under=clamp(energy.b/max(.001,energy.r+energy.g),0.,1.)*wet;
    // A span is above the water. Avoid drawing its illumination on a
    // second horizontal surface, directly below the real deck.
    source*=1.-under;
    bridge*=1.-wet;
    spill*=1.-.91*wet;
    // A second, reflected ray can see the lamps high above a calm surface.
    // Use only the bridge channel, stretched vertically by short ripples.
    if(wet>.01&&span<4300.&&dz< -1.){
        float waterFade=1.-smoothstep(2590.,4270.,span);
        float pixel=d*2./max(1.,czm_viewport.w*czm_projection[1][1]);
        pixel*=mix(1.,2.28,1.-smoothstep(.04,.36,-dz/d));
        vec2 riverSite=riverMetres(delta);
        vec3 wind=waterWind(riverSite,u_view.z*u_streetMotion,pixel);
        vec3 normal=riverNormal(up,wind);
        float wave=wind.x+wind.y*.43,fine=wind.y;
        float grazing=1.-smoothstep(.03,.87,-dz/d);
        if(u_sun.z<=0.){
            vec3 sky=riverLight(delta/d,normal,up,wind,survey.z,pixel);
            color=mix(color,sky,wet*waterFade*u_streetEye.z);
        }
        vec2 reflected=dir/max(-dz,span*.03);
        float height=28.+wave*17.+fine*14.;
        vec2 light=site+reflected*height;
        float band=streetBlock(light,10.,1024.,u_streetReady.y,vec4(0.)).b;
        band+=.52*streetBlock(light-8.*reflected,10.,1024.,u_streetReady.y,vec4(0.)).b;
        band+=.33*streetBlock(light+11.*reflected,10.,1024.,u_streetReady.y,vec4(0.)).b;
        vec2 drift=vec2(dir.y,-dir.x)*(.0043*wave+.0056*fine);
        float streak=streetBlock(light+drift+reflected*fine*7.,2.,2560.,u_streetReady.z,vec4(0.)).b;
        float shimmer=clamp(.89+.52*wave+.91*fine,.24,1.8);
        if(u_sun.z<=0.&&wet>.19&&span>55.&&span<2990.&&dz> -span*1.3){
            float visibility;
            vec3 reflectedCity=cityReflection(ec,czm_viewRotation*normal,wind.z,visibility);
            float shortRay=1.-smoothstep(1380.,2990.,span);
            color+=reflectedCity*(.54+1.03*grazing)*shortRay*wet*u_streetEye.z*deck;
        }
        bridge+=vec3(.56,.70,1.)*min(.82*band+.92*streak,.93)*wet*shimmer*waterFade;
    }
    if(u_weather.z>0.&&ground> -999.&&span<940.&&dz< -1.){
        // A narrow lobe of the real lamp field, pulled toward the eye.
        // Its reach shortens as the viewer looks down at the roadway.
        float grazing=1.-smoothstep(.03,.90,-dz/d);
        float film=(1.-wet)*u_weather.z*(1.-smoothstep(570.,940.,span))
                   *(1.-smoothstep(11.,23.,altitude-ground))*grazing;
        if(film>.012){
            vec2 back=dir/max(span,1.)*(.75+4.8*grazing);
            vec4 gloss=streetEnergy(site+back,span,footprint)*.6+
                       streetEnergy(site+back*2.6,span,footprint)*.32;
            vec3 pull=gloss.r*vec3(1.,.462,.162)+gloss.g*vec3(.68,.835,1.);
            source+=film*pull*(.72+.81*noise(site*1.46));
            moving*=1.+film*.54;
        }
    }
    vec3 lit=(source*1.13+spill*1.19+bridge*.81+moving)*wide;
    // Roll off the cores gradually but leave the faded street photograph.
    lit=(1.-exp(-lit*1.38))*(1.-color*.54);
    return color+lit*deck*u_streetEye.z*(1.-smoothstep(18500.,38000.,span));
}

// A short lens glow, sampled off the same color buffer before the grade.
// Threshold above ordinary facade albedo. No additional render target.
vec3 cityGlow(vec2 uv){
    vec3 c=textureLod(colorTexture,uv,0.).rgb;
    return c*smoothstep(.35,.90,max(c.r,max(c.g,c.b)));
}
vec3 cityHalo(){
    vec2 px=1./vec2(textureSize(colorTexture,0));
    vec2 uv=v_textureCoordinates;
    vec2 d=px*1.35;
    vec3 inner=cityGlow(uv+vec2(d.x,0.))+cityGlow(uv-vec2(d.x,0.))+
               cityGlow(uv+vec2(0.,d.y))+cityGlow(uv-vec2(0.,d.y));
    d=px*vec2(2.23,2.05);
    vec3 outer=cityGlow(uv+d)+cityGlow(uv-d)+cityGlow(uv+d*vec2(-1.,1.))+cityGlow(uv+d*vec2(1.,-1.));
    return .079*inner+.033*outer;
}
`;

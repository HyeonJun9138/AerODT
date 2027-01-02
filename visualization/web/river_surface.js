// The river in the studio's still picture (solutions/cinema/studio/ui/still_weather.js), which has no
// other maps than its own. The live map draws open water from water_surface.js.
// River normals are east/north slopes. All scales are in metres; the
// domain is tied to the earth, not the current camera or DEM survey.
// Cloud motion integrates the station wind and freezes when paused. A
// little long-wave motion remains on a calm river, but no racing chop.
export const RIVER_LIGHT_GLSL=`
vec3 waterWind(vec2 position,float time,float pixel){
    vec2 breeze=u_climate.zw;
    float speed=length(breeze);
    vec2 axis=speed>.08?breeze/speed:vec2(.89,-.456);
    mat2 frame=mat2(axis,vec2(-axis.y,axis.x));
    vec2 p=position*frame;
    vec2 drift=(u_weather.xy*frame)*(.173*u_streetMotion);
    float wind=smoothstep(0.,10.,speed);
    float gust=noise((p+2.1*drift)*vec2(.014,.030));
    float rough=clamp(.18+.68*wind+.38*u_weather.z+.13*u_weather.w+.41*(gust-.48),.12,1.);
    vec2 along=p+drift+vec2(1.8,4.4)*gust+vec2(-time*.31,.0);
    vec2 crossWind=mat2(.82,-.57,.57,.82)*(p-.35*drift);
    float swell=(noise(along*vec2(.196,.053))-.5)*(1.-smoothstep(3.5,13.,pixel));
    float wave=(noise(crossWind*vec2(.41,.131))-.5)*(1.-smoothstep(1.4,6.,pixel));
    float chop=0.;
    if(pixel<2.8)chop=(noise((p+.43*drift)*vec2(1.31,.35)+swell*1.87)-.5)*(1.-smoothstep(.64,2.8,pixel));
    if(u_weather.z>.02&&pixel<1.8){
        float drops=noise(p*2.77+vec2(time*3.35,time*1.37))-.5;
        chop+=u_weather.z*drops*(1.-smoothstep(.46,1.8,pixel));
    }
    vec2 slopes=frame*vec2(1.21*swell+.69*wave+.67*chop,.67*wave+.47*chop-.26*swell);
    return vec3(slopes*(.28+rough),rough);
}
vec3 riverNormal(vec3 up,vec3 wind){
    vec2 lean=wind.xy*(.054+.026*wind.z);
    return normalize(up+u_east*lean.x+u_north*lean.y);
}
// A compact specular lobe and a broader reflection of the atmosphere.
// Short waves lose contrast with distance; disperse their unresolved
// energy into the path below the light instead of aliasing white points.
vec3 riverLight(vec3 view,vec3 normal,vec3 up,vec3 wind,float shallows,float pixel){
    vec3 reflected=reflect(view,normal);
    float slope=max(.0,dot(-view,normal));
    float grazing=1.-smoothstep(.032,.82,slope);
    float cloud=u_climate.x,rough=wind.z;
    float rain=u_weather.z;
    float glint=wind.x*.61+wind.y;
    float bands=.857+.198*rough+.225*glint;
    float sun=smoothstep(.04,.68,u_sun.z);
    vec3 light=u_sun.z>.01?u_sunDirection:nightKey();
    vec3 radiance=mix(vec3(.51,.72,1.),u_sunColor,sun);
    float power=mix(.47*u_climate.y,u_sun.x,sun)*(1.-.93*cloud);
    vec3 deep=mix(vec3(.037,.077,.112),vec3(.080,.217,.226),sun);
    vec3 shore=mix(vec3(.048,.099,.127),vec3(.16,.265,.231),sun);
    vec3 floorColor=mix(deep,shore,shallows*.76);
    vec3 evening=mix(vec3(.137,.186,.232),u_hazeHorizon,sun);
    vec3 sky=evening*mix(vec3(.411,.503,.557),vec3(.59,.66,.693),cloud);
    // Water suppresses the blue cast of baked imagery. Warm reflected
    // light remains directional and depends on the local surface slope.
    sky=mix(sky,mix(vec3(.070,.124,.177),vec3(.32,.412,.485),sun),.185);
    float forward=clamp(dot(reflected,light),0.,1.);
    float low=1.-smoothstep(.066,.48,dot(light,up));
    float glow=pow(forward,12.)*low*(1.-.78*cloud)*sun;
    sky=mix(sky,u_sunColor*.734,glow*.61);
    float blend=mix(.14,.88,grazing)*(1.-.19*rough);
    vec3 body=mix(floorColor,sky,blend);
    body=mix(body,body*vec3(.88,.947,.964),rain);
    body*=bands;
    body+=vec3(.004,.008,.013)*(1.-sun)*(.58+rough);
    float unresolved=smoothstep(.55,4.8,pixel);
    float strength=mix(2100.,414.,rough);
    float glitter=pow(forward,mix(strength,121.,unresolved));
    float fleck=smoothstep(-.25,.68,glint+wind.x-.27*wind.y);
    float path=pow(clamp(dot(reflect(view,up),light),0.,1.),43.);
    float sheen=glitter*mix(.18+.92*fleck,.147,unresolved)+path*(.027+.063*rough);
    return body+radiance*power*sheen*(1.-.37*shallows);
}

`;
// The town on wet paving: a short reflection ray over the frame's own depth. Its first crossing is
// refined locally. A ray outside the frame has no sample: keep the sky the ground already mirrors
// there. Open water has its own (water_surface.js), which looks much further.
export const CITY_REFLECTION_GLSL=`
uniform vec4 u_wetHull;   // wheel-level origin relative to the eye (world metres), drawn radius
uniform vec4 u_wetHullB;
// Only suppress a hit on the airborne model, never the paving or sky under its silhouette.
// Measure clearance over the actual reflecting surface, including elevated decks.
float pavingHull(vec3 source,vec3 paving,vec3 up,vec4 hull) {
    if(hull.w<=0.)return 0.;
    float clearance=dot(hull.xyz-paving,up);
    vec3 offset=(source-hull.xyz)/hull.w;
    return smoothstep(.08,1.2,clearance)*(1.-smoothstep(1.,1.44,dot(offset,offset)));
}
vec3 cityReflection(vec3 ec,vec3 normal,float rough,out float visibility) {
    visibility=0.;
    vec3 r=reflect(normalize(ec),normal);
    vec4 origin=czm_projection*vec4(ec,1.);
    vec4 direction=czm_projection*vec4(r,0.);
    // Resolve a nearby wheel before taking the long strides used for the skyline.
    float pixel=2.*abs(ec.z)/max(1.,czm_viewport.w*czm_projection[1][1]);
    float lo=0.,hi=0.,travel=clamp(10.*pixel,.35,8.);
    // Once a pixel spans a quarter metre the march starts further out and needs fewer bisections.
    float precisionM=clamp(pixel,.035,1.);
    int steps=pixel<.25?20:16;
    // Past a few dozen metres only the tone of the sky is left (see below).
    float limit=190.;
    float margin=0.;
    vec2 hit=vec2(0.);
    for(int i=0;i<steps;i++){
        vec4 clip=origin+travel*direction;
        if(clip.w<=0.)break;
        vec2 uv=.5+.5*clip.xy/clip.w;
        vec2 border=min(uv,1.-uv);
        if(min(border.x,border.y)<.002)break;
        float raw=textureLod(depthTexture,uv,0.).r;
        float gap=-1.;
        if(raw<.9999999){
            vec4 q=czm_windowToEyeCoordinates(uv*czm_viewport.zw,raw);
            gap=q.z/q.w-(ec.z+travel*r.z);
        }
        if(gap>=0.){
            hi=travel;
            hit=uv;
            margin=gap;
            if(hi-lo<precisionM)break;
        }else lo=travel;
        travel=hi>0.?.5*(lo+hi):min(2.3*lo+.45,min(limit,1.47*lo+10.));
        if(travel==lo)break;
    }
    if(hi==0.)return vec3(0.);
    vec2 border=min(hit,1.-hit);
    // At a depth discontinuity the visible object can be metres in FRONT of the
    // reflected ray. Such a crossing used to pin its outline to the ground.
    float tolerance=clamp(3.*pixel+.002*hi,.09,2.);
    float confidence=smoothstep(0.,.043,min(border.x,border.y))*(1.-smoothstep(.35*tolerance,tolerance,margin));
    if(u_wetHull.w>0.||u_wetHullB.w>0.){
        vec3 paving=czm_inverseViewRotation*ec;
        vec3 source=paving+czm_inverseViewRotation*(r*hi);
        vec3 up=cross(u_east,u_north);
        confidence*=1.-max(pavingHull(source,paving,up,u_wetHull),pavingHull(source,paving,up,u_wetHullB));
    }
    if(confidence<=0.)return vec3(0.);
    // Wet paving blurs an image more the further its light has come, so a
    // skyline across the street is not laid on the road as a cut-out.
    confidence*=1.-smoothstep(45.,190.,hi);
    // Draw the image out along the ray, so rows of windows merge into one streak.
    vec2 stepY=vec2(.54*rough,1.17+rough*(1.04+1.66*smoothstep(100.,1260.,hi)))/czm_viewport.zw;
    vec3 c=textureLod(colorTexture,hit,0.).rgb*.42;
    c+=.29*(textureLod(colorTexture,hit-stepY,0.).rgb+textureLod(colorTexture,hit+stepY,0.).rgb);
    vec2 wide=stepY*2.6;
    c=c*.6+.2*(textureLod(colorTexture,hit-wide,0.).rgb+textureLod(colorTexture,hit+wide,0.).rgb);
    visibility=confidence;
    return c;
}
`;

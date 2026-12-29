// River normals are east/north slopes. All scales are in metres; the
// domain is tied to the earth, not the current camera or DEM survey.
// Cloud motion integrates the station wind and freezes when paused. A
// little long-wave motion remains on a calm river, but no racing chop.
// Cross-section centroids of the packaged HBR1 shoreline every kilometre
// west to east, in local north metres (see han_banks.test.mjs). This
// guides visible streaks only. It is not a flow or tide observation.
export const HAN_CENTRES_M=Object.freeze([
  6366,5769,4705,3564,2940,2347,1611,892,18,-583,-1317,-2249,-2369,-2728,-3579,-4600,-5136,-5493,-5357,
  -4743,-3783,-2595,-2532,-2924,-3354,-3947,-4154,-3988,-3134,-1417,446,1159,1269,1824,2444,3024,3106,2538,1224,
]);
export const RIVER_LIGHT_GLSL=`
#ifdef CITY_NIGHT
// A smooth transverse coordinate follows the river's bends. Only the
// along-river phase advances, avoiding ever-increasing shear at each bend.
const float hanCentres[39]=float[39](${HAN_CENTRES_M.map(y=>y.toFixed(1)).join(',')});
vec2 hanBend(float east){
    float sampleX=clamp(east*.001+19.,0.,37.9999);
    int i=int(sampleX);
    float f=fract(sampleX);
    float a=hanCentres[max(i-1,0)],b=hanCentres[i],c=hanCentres[i+1],d=hanCentres[min(i+2,38)];
    vec3 v=.5*vec3(c-a,2.*a-5.*b+4.*c-d,-a+3.*b-3.*c+d);
    float middle=b+f*(v.x+f*(v.y+f*v.z));
    float tangent=.001*(v.x+f*(2.*v.y+3.*f*v.z));
    return vec2(middle,tangent);
}
#endif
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
#ifdef CITY_NIGHT
    if(flowingHan>.001&&pixel<14.){
        vec2 bend=hanBend(position.x);
        vec2 current=normalize(vec2(-1.,-bend.y));
        // East increases upstream, hence the positive phase moves west.
        // Long slicks are visible from the air. Shorter capillaries are
        // progressively filtered out before the grazing view can shimmer.
        vec2 water=vec2(position.x+time*.74,position.y-bend.x);
        // The mapped Tancheon enters from the south at east 5.9 km.
        // Follow its northbound reach at Jamsil and turn northwest above
        // the bend near east 6.2 km. Fade the current at the confluence.
        float reach=flowingHan*(1.-smoothstep(4.,14.,pixel));
        // Phase coordinates change at the mouth. Subdue the streaks in
        // that short mixing zone instead of stretching them between arms.
        reach*=abs(2.*tancheonArm-1.);
        if(tancheonArm>.5){
            vec2 reachM=position-vec2(6206.,-6250.);
            float turn=smoothstep(-120.,160.,reachM.x-reachM.y);
            current=normalize(mix(vec2(-.13,1.),vec2(-1.,.4),turn));
            water=vec2(-dot(reachM,current)+time*.56,dot(reachM,vec2(current.y,-current.x)));
        }
        float streak=noise(water*vec2(.031,.117))-.5;
        float riffle=(noise(water*vec2(.224,.43)+1.83*streak)-.5)*(1.-smoothstep(.66,3.7,pixel));
        slopes+=reach*(current*(.38*streak+.69*riffle)+vec2(-current.y,current.x)*(.51*riffle-.16*streak));
        rough=clamp(rough+reach*(.16+.48*streak+.15*riffle),.12,1.);
    }
#endif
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
export const RIVER_GLSL=RIVER_LIGHT_GLSL+`
// A short screen-space reflection ray above visible water only. Its first
// scene-depth crossing is refined locally. A ray outside the frame has no
// sample: keep the terrain's original sky reflection there.
vec3 cityReflection(vec3 ec,vec3 normal,float rough,out float visibility) {
    visibility=0.;
    vec3 r=reflect(normalize(ec),normal);
    vec4 origin=czm_projection*vec4(ec,1.);
    vec4 direction=czm_projection*vec4(r,0.);
    float lo=3.,hi=0.,travel=8.;
    // Nothing further than this is drawn on wet paving (see below).
    float limit=rough>1.?190.:2450.;
    float margin=0.;
    vec2 hit=vec2(0.);
    for(int i=0;i<20;i++){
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
            if(hi-lo<max(1.,hi*.012))break;
        }else lo=travel;
        travel=hi>0.?.5*(lo+hi):min(limit,1.47*lo+10.);
        if(travel==lo)break;
    }
    if(hi==0.)return vec3(0.);
    vec2 border=min(hit,1.-hit);
    float confidence=smoothstep(0.,.043,min(border.x,border.y))*(1.-smoothstep(12.,65.,margin));
    // Wet paving (rough above 1) blurs an image more the further its light
    // has come. Past a few dozen metres only the tone of the sky is left,
    // so a skyline across the street is not laid on the road as a cut-out.
    if(rough>1.)confidence*=1.-smoothstep(45.,190.,hi);
    // A small footprint softens individual panes in the moving reflection.
    vec2 stepY=vec2(.54*rough,1.17+rough*(1.04+1.66*smoothstep(100.,1260.,hi)))/czm_viewport.zw;
    vec3 c=textureLod(colorTexture,hit,0.).rgb*.42;
    c+=.29*(textureLod(colorTexture,hit-stepY,0.).rgb+textureLod(colorTexture,hit+stepY,0.).rgb);
    // Wet paving (rough above 1) is rougher than any water: draw the image
    // out further along the ray, so rows of windows merge into one streak.
    if(rough>1.){
        vec2 wide=stepY*2.6;
        c=c*.6+.2*(textureLod(colorTexture,hit-wide,0.).rgb+textureLod(colorTexture,hit+wide,0.).rgb);
    }
    visibility=confidence;
    if(u_sun.z>0.)return c;
    float luma=dot(c,vec3(.21,.72,.07));
    return max(vec3(0.),c-vec3(.035,.043,.056))*(.45+.655*smoothstep(.08,.55,luma))*confidence;
}
`;

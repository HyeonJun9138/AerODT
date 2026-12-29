// The UAM look is a lighting preset. Use the preset sun and night key
// light for the two discs, rather than introducing a second ephemeris.
// Half a degree across in perspective. Chord distance stays precise when
// dot(ray, light) would round to 1 at the centre of a small zoomed disc.
export const FLIGHT_SKY_GLSL=`
uniform vec4 u_climate; // overcast, night clarity, east and north wind
uniform sampler2D u_lunarMap;
vec3 nightKey(){return normalize(czm_inverseViewRotation*czm_lightDirectionEC);}
float skyDisc(float radius,float range,float pixel){
    float edge=clamp(pixel*.68,.000012,radius);
    return (1.-smoothstep(radius-edge,radius+edge,range))*min(1.,4.*radius*radius/(pixel*pixel));
}
vec3 lunarSurface(vec3 sky,vec3 dir,vec3 ray,vec3 up,float range,float pixel){
    float radius=.00454;
    if(range>radius+pixel)return sky;
    vec3 side=normalize(cross(dir,up)),top=cross(side,dir);
    vec2 xy=vec2(dot(ray,side),dot(ray,top))/radius;
    float z=sqrt(max(0.,1.-dot(xy,xy)));
    vec3 normal=xy.x*side+xy.y*top-z*dir;
    float incidence=dot(normal,u_sunDirection);
    float light=smoothstep(-.04,.055+min(.22,pixel*16.),incidence);
    float albedo=.84;
    if(textureSize(u_lunarMap,0).x>1){
        vec2 uv=vec2(.5+atan(xy.x,max(.0001,z))*.15915494,.5-asin(clamp(xy.y,-1.,1.))*.31830989);
        float surface=dot(textureLod(u_lunarMap,uv,0.).rgb,vec3(.30,.58,.12));
        float textureDetail=1.-smoothstep(.0004,.0019,pixel);
        albedo=clamp(.86+(surface-.56)*mix(.30,1.24,textureDetail),.49,1.11);
    }
    // Low reflected light on the dark limb, and a terminator oriented
    // toward the same sun that lights the buildings.
    vec3 limb=vec3(.074,.099,.147);
    vec3 lit=vec3(1.08,1.036,.91)*(.75+.31*sqrt(max(incidence,0.)));
    vec3 body=mix(limb,lit,light)*albedo;
    return mix(sky,body,skyDisc(radius,range,pixel)*(.28+.72*u_climate.y));
}

// What shines in the open sky: the sun and its glare by day, by night the stars that were drawn
// into the picture, the moon and the haze round it. One passes into the other with the daylight.
vec3 flightSky(vec3 open,vec3 stars,vec3 ray,float mu,float facing){
    vec3 up=cross(u_east,u_north),sky=open;
    float pixel=2./max(32.,czm_viewport.w*czm_projection[1][1]);
    float night=1.-smoothstep(.0,.35,u_sun.z);
    if(night<1.&&facing>.928){
        float sundown=1.-smoothstep(.045,.24,dot(u_sunDirection,up));
        vec3 delta=ray-u_sunDirection;
        float rr=dot(delta,delta),range=sqrt(rr);
        // A camera cannot hold the sun: it is a white patch some degrees wide that melts into the sky.
        float core=.00022/(rr+.00022);
        float veil=.0058/(rr+.0058);
        float strength=u_sun.x*(1.-.81*u_climate.x)*smoothstep(-.005,.023,mu)*smoothstep(.93,.977,facing);
        vec3 warm=mix(vec3(1.,.996,.954),vec3(1.,.736,.338),sundown);
        // Into a golden sky the glare of a low sun is laid as light on top: filled up towards
        // white it would turn blue, which is what such a sky has least of.
        vec3 glare=mix((1.-sky)*mix(warm,vec3(1.,.985,.93),core)*min(1.,.84*core+.19*veil),vec3(.30,.235,.125)*core+vec3(.070,.040,.006)*veil,sundown);
        sky+=glare*strength;
        vec3 white=mix(vec3(1.12,1.115,1.10),vec3(1.75,1.62,1.32),sundown);
        sky=mix(sky,white,skyDisc(.00465,range,pixel)*strength);
    }
    if(night>0.){
        // The points are already dimmed by the city horizon and the
        // station. Cloud and distance come later, in front of them.
        sky+=stars*(u_climate.y>.001?1.24*night:0.);
        if(u_climate.y<=.001||mu<=0.)return sky;
        vec3 moon=nightKey();
        vec3 delta=ray-moon;
        float rr=dot(delta,delta);
        // Low haze around the moon. It is not a disc painted on top of a cloud.
        float bloom=.000168/(rr+.000168)+.27*.007/(rr+.007);
        sky+=u_climate.y*night*vec3(.158,.185,.226)*bloom;
        if(rr<.00024)sky=mix(sky,lunarSurface(sky,moon,ray,up,sqrt(rr),pixel),night);
    }
    return sky;
}`;

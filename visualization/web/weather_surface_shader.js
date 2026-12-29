// What rain and snow do to the surfaces of the city: roofs, walls, bridges, decks and roads, and the
// ground wherever nobody else has dressed it. An optical response to the shower of the moment, never a
// surface state in the physics. Part of the air pass (night_street_shader.js includes it): it reads that
// pass's own depth, ground survey and road field, and takes no derivative of its own.
import {siteFrame} from './skyline_mesh.js';

const frame=siteFrame(126.85,37.55);         // the road field's own frame (road_pavement.js)
const axis=values=>'vec3('+values.map(v=>v.toFixed(10)).join(',')+')';
export const WEATHER_SURFACE_GLSL=`
// 1 where the open ground already wears this shower from its own program: set before citySurface. What is
// left to do on it here are the mapped roads, the drops that burst near the eye, and the snow of the night.
float weatherLaid=0.;
// Metres inside the kerb of a mapped road, 4 at most and -4 outside; -9 where no road field is known.
float roadInside(vec3 delta,float d){
    if(u_roadEye.z<.5||d>1480.)return -9.;
    vec2 site=u_roadEye.xy+vec2(dot(delta,${axis(frame.east)}),dot(delta,${axis(frame.north)}));
    vec2 cell=floor(site/1016.);
    vec2 centre=floor(u_roadEye.xy/1016.+.5);
    if(any(greaterThan(abs(cell-centre+.5),vec2(1.51))))return -9.;
    vec2 slot=mod(cell,4.);
    if(!litCell(u_roadEye.z,slot,4.))return -9.;
    return textureLod(u_roadField,(slot*512.+mod(site*.5,508.)+2.)/2048.,0.).r*8.-4.;
}
// Whether a pixel is the ground itself and nothing that stands on it.
float bareEarth(float d,float raised){
    if(raised>=5.)return 0.;
    float raw=czm_unpackDepth(textureLod(u_groundDepth,v_textureCoordinates,0.));
    if(raw<=0.||raw>=.9999999)return 0.;
    vec4 at=czm_windowToEyeCoordinates(gl_FragCoord.xy,raw);
    return 1.-step(max(.065,d*.00004),abs(length(at.xyz)/at.w-d));
}
// Leaves and grass, by colour: teal roofs and green cladding are not.
float leafy(vec3 c){
    float l=dot(c,vec3(.2126,.7152,.0722))+.06;
    return smoothstep(.02,.10,(c.g-max(c.r,c.b))/l)*smoothstep(-.12,.03,(c.r-c.b)/l);
}
// The way along a surface from one pixel to the next. At an outline the derivatives of a block of two by two
// pixels reach over to what stands behind it, and a row of them along every parapet took the street below for
// its own surface. Both neighbours are asked instead, and the nearer one is believed.
vec3 seenBeside(vec2 step){
    vec2 at=v_textureCoordinates+step/czm_viewport.zw;
    float raw=textureLod(depthTexture,at,0.).r;
    vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy+step,raw);
#ifdef GROUND_DEPTH
    float kept=czm_unpackDepth(textureLod(u_groundDepth,at,0.));
    if(kept>0.&&kept<.9999999){
        vec4 ground=czm_windowToEyeCoordinates(gl_FragCoord.xy+step,kept);
        if(raw>=.9999999||length(ground.xyz)/ground.w<length(eye.xyz)/eye.w)eye=ground;
    }
#endif
    return eye.xyz/eye.w;
}
vec3 alongSurface(vec2 step,vec3 ec){
    vec3 a=seenBeside(step)-ec,b=ec-seenBeside(-step);
    return czm_inverseViewRotation*(dot(a,a)<dot(b,b)?a:b);
}
// A name of the map is a board square to the eye: one depth all over, which no roof has unless it is looked at from
// exactly above. A neighbour on either side is enough, so its rim belongs to it as well.
bool squareToEye(){
    vec2 at=v_textureCoordinates,one=1./czm_viewport.zw;
    float own=textureLod(depthTexture,at,0.).r;
    return min(abs(textureLod(depthTexture,at+vec2(one.x,0.),0.).r-own),abs(textureLod(depthTexture,at-vec2(one.x,0.),0.).r-own))<1.2e-7
        &&min(abs(textureLod(depthTexture,at+vec2(0.,one.y),0.).r-own),abs(textureLod(depthTexture,at-vec2(0.,one.y),0.).r-own))<1.2e-7;
}
// One wheel path, as its average where a pixel covers more than it.
float wheelPath(float inside,float at,float pixel){
    float soft=.16+.5*pixel;
    return 1.-smoothstep(.17,.17+soft,abs(inside-at));
}
vec3 citySurface(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    // Open water has its rings from its own shader, and no snow stays on it. On the wide map there is only the ground,
    // which has its own snow and wet: what else a pixel shows there is a name or a line of the map.
    if(survey.x>.99||d>12000.)return color;
    float within=1.-smoothstep(7000.,12000.,d);
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=cross(u_east,u_north);
    float dz=dot(delta,up);
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    vec3 across=surfaceAcross,along=surfaceAlong;
    float scale=d/max(1.,czm_viewport.w*czm_projection[1][1]);
    // A level surface seen at a low angle covers as much from pixel to pixel by itself, and needs no asking.
    float level=d/max(1.,abs(dz));
    if(u_weather.w>.01&&d<2600.&&max(dot(across,across),dot(along,along))>max(200.,2.6*level*level)*scale*scale){
        across=alongSurface(vec2(1.,0.),ec);along=alongSurface(vec2(0.,1.),ec);
    }
    vec3 normal=cross(across,along);
    float facing=dot(normal,up)/max(1.e-6,length(normal));
    float ground=survey.y,water=survey.x;
    float raised=ground> -999.?altitude-ground:0.;
    float earth=facing>.3||d<54.?bareEarth(d,raised):0.;
    // Looked down on from the map such a board lies level, and the snow took it for a roof.
    float down=dot(czm_inverseViewRotation[2],up);
    if(down>.3&&facing>.3&&earth<.5&&raised>(down>.99995?120.:12.)&&squareToEye())return color;
    float laid=weatherLaid*earth;
    // The deck under the eye, the aircraft and its cockpit have their own film and snow (18 to 54 m).
    float beyond=mix(smoothstep(18.,54.,d),1.,earth)*(1.-water)*within;
    // Rain and snow lie on any slope a hill has. A narrow band here gave
    // each terrain triangle its own share and drew the hills in facets.
    float slope=smoothstep(.34,.64,facing);
    float coat=slope*beyond;
    // Snow leaves walls bare: nothing more to find out about them.
    if(coat<.003&&u_weather.z<.01)return color;
    float luma=dot(color,vec3(.21,.72,.07));
    float own=luma/mix(.34,1.,u_sun.z);          // as bright as it is by day
    float leaves=leafy(color);
    vec2 site=u_view.xy+vec2(dot(delta,u_east),dot(delta,u_north));
    // Ground one pixel covers, along the look as well as across it. The
    // patches are two turned layers of unlike size (cells of ten metres and
    // of two) from the picture of natural structure, whose smaller sizes
    // give each its average where a pixel no longer resolves it. A pattern
    // summed up on a square grid stood out as a lattice of blocks over every
    // hillside and park. Only differences of its channels count: without the
    // picture there is the average.
    float reach=max(length(vec2(dot(across,u_east),dot(across,u_north))),
                    length(vec2(dot(along,u_east),dot(along,u_north))));
    float cover=.5,fine=0.;
    if(coat>.003&&reach<14.){
        vec4 broad=detailAt(mat2(.8,.6,-.6,.8)*site,230.,reach);
        vec4 close=detailAt(mat2(.28,-.96,.96,.28)*site,31.,reach);
        cover=clamp(.5+.70*(broad.b-broad.r)+.34*(close.a-close.b-.046),0.,1.);
        fine=close.r-close.g;
    }
    // Roads, and bridges that carry them: their wheel paths follow the kerb. A pale deck or roof high
    // over a street is none.
    float inside=coat>.003&&dz< -.1&&(earth>.5||facing>.9)?roadInside(delta,d):-9.;
    float road=smoothstep(-.4-.4*reach,.1+.4*reach,inside)*mix(smoothstep(.9,.97,facing)*(1.-smoothstep(.36,.50,own)*smoothstep(17.,20.,raised)),1.,earth);
    road*=1.-smoothstep(1240.,1480.,d);
    float paths=road>.01?max(wheelPath(inside,1.05,reach),wheelPath(inside,2.75,reach)):0.;
    // A stream that only the photograph knows: dark, level and cool in colour. It keeps its even face in the
    // rain and stays open in the snow; the shade of a house, which looks the same from above, stays a shade.
    // A lawn in the same shade is greener. All of it over wide ranges: the photograph keeps its colours in
    // blocks of sixteen pixels, and a narrow one cut the bank of a stream into steps. By day only: at night
    // everything is dark and cool.
    float green=(color.g-max(color.r,color.b))/(luma+.06);
    float pool=coat>.003?earth*smoothstep(-.05,.09,(min(color.g,color.b)-color.r)/(luma+.06))
        *(1.-smoothstep(.085,.155,green))*(1.-smoothstep(.27,.34,luma))*smoothstep(.35,.8,u_sun.z):0.;
    // Asphalt and concrete, by their want of colour.
    float grey=(1.-smoothstep(.10,.24,(max(color.r,max(color.g,color.b))-min(color.r,min(color.g,color.b)))/(luma+.06)))
        *(1.-smoothstep(.09,.14,green));
    float rain=coat*u_weather.z,mine=1.-laid*(1.-road);
    if(u_weather.z>.01){
        // A shower wets everything within minutes; how hard it falls shows in the film on top.
        // Bare concrete, asphalt and brick drink it and turn dark, leaves hardly change.
        float soaked=smoothstep(.0,.36,u_weather.z)*beyond*mine;
        vec3 drink=mix(vec3(.37,.335,.30),vec3(.20,.165,.20),leaves);
        // A wall is wetted in runs from above, more on some fronts than on others.
        float runs=0.;
        if(slope<.99&&d<900.&&soaked>0.){
            float along=dot(site,vec2(.77,.64));
            runs=(noise(vec2(along*.62,altitude*.045))-.5)*(1.-smoothstep(380.,900.,d));
        }
        color*=1.-soaked*mix(vec3(.15,.135,.115)*(1.+1.3*runs),drink,slope);
    }
    if(rain>.01&&dz< -.1&&(mine>0.||d<44.)){
        // Film gathers in broad shallow patches with no torn edge. It thins
        // out over a wide range of slope (40 to 11 degrees), so neighbouring
        // terrain triangles differ too little to show as facets.
        float film=smoothstep(.1,.9,mix(.5,cover,.62));
        float even=smoothstep(.77,.98,facing);
        // Near by it stands a little deeper in the wheel paths and along the kerb.
        film=min(1.25,film+road*(1.-smoothstep(90.,260.,d))*(.45*paths+.35*wheelPath(inside,.25,reach)));
        // A downpour runs off slower than it falls: the patches join.
        float heavy=smoothstep(.65,.97,u_weather.z);
        film=mix(film,.5,pool)+heavy*(.30+.35*(1.-film))*(1.-pool);
        vec3 mirrored=skyReflection(delta/d-2.*dz/d*up);
        vec3 sky=mix(vec3(.05,.09,.146),mirrored*.93,u_sun.z);
        // The same law as the deck's own film (vertiport_pilot_detail.js),
        // which this joins at 18 to 54 m: little of the sky looked down on,
        // more looked along it, never a mirror. Leaves shed it.
        float away=1.-clamp(-dz/d,0.,1.);
        float lobe=rain*even*(.28+.25*film)*away*away*away;
        float shine=lobe+rain*even*(.035+.085*film);
        // Asphalt worn smooth by tyres shines before anything else in the street does.
        shine*=mine*(1.-.80*leaves)*(1.+.55*road);
        // The image of the scene is laid on wet paving by day only, and comes
        // in with the daylight. At night it was added at 1.65 times its own
        // light, and only past the ring where the deck's film hands over
        // (18 to 54 m from the eye): a pale mirror of railings, masts and
        // lit fronts that began at a fixed distance from the camera and
        // travelled over the deck with it. What a lamp does to wet ground at
        // night is drawn where the lamp stands (streetLighting below, and
        // apronLighting in deck_lights.js), whichever way the camera looks.
        float bright=smoothstep(0.,.35,u_sun.z);
        // Only paving holds a picture of what stands on it: grass and bare earth hold none.
        float weight=bright*(1.-smoothstep(380.,675.,d))*smoothstep(.03,.085,lobe)*max(road,grey);
        if(weight>.03){
            float vis;
            // One slow lean. A lean per grain tore the image into shreds.
            vec3 damp=normalize(up+(cover-.5)*.026*u_east);
            vec3 mirror=cityReflection(ec,czm_viewRotation*damp,1.6,vis);
            sky=mix(sky,mirror,vis*weight);
        }
        color=mix(color,sky,shine);
        // Drops burst on open ground near the eye: crowns for an instant all over it, and here and there a
        // ring on the film. Past forty metres they are smaller than a pixel and only their average is left,
        // which is the film.
        float near=max(earth,step(abs(raised),2.5)*smoothstep(.94,.99,facing))*(1.-leaves)*(1.-smoothstep(16.,44.,d));
        if(near>.01){
            float pixel=max(scale,.004),burst=0.;
            for(int k=0;k<2;k++){
                // Cells of 17 cm for the crowns, of 42 cm for the rings.
                float size=k==0?.17:.42;
                vec2 uv=site/size,cell=floor(uv);
                float chance=hash(cell+float(k)*57.),beat=u_view.z*(k==0?3.1+1.7*chance:1.3+.8*chance)+chance*81.;
                float turn=hash(cell+floor(beat)*vec2(3.1,7.7)),phase=fract(beat);
                float r=length(fract(uv)-.25-.5*vec2(turn,fract(turn*37.7)))*size;
                if(k==0)burst+=(1.-smoothstep(.004,.013+pixel,r))*(1.-smoothstep(.10,.34,phase))*step(.4-.35*heavy,turn)*.36*(1.+.9*heavy)/(1.+26.*pixel);
                else burst+=(1.-smoothstep(.002,.006+1.4*pixel,abs(r-.012-.10*phase)))*(1.-phase)*(1.-smoothstep(.008,.026,pixel))*step(.25,turn)*film*.20;
            }
            color+=burst*near*rain*mix(vec3(.30,.36,.46),vec3(.84,.92,1.),u_sun.z);
        }
    }
    if(u_weather.z>.3&&ground> -999.&&d>30.){
        // What the drops throw up again stands as a pale mist on the streets and at the feet of the houses.
        float mist=smoothstep(.3,.9,u_weather.z)*smoothstep(30.,240.,d)*exp(-max(0.,raised)/3.4)*(1.-water)*(1.-.5*leaves)*within;
        color=mix(color,mix(vec3(.128,.120,.111),vec3(.48,.578,.669),u_sun.z),mist*(.12+.05*cover));
    }
    // By night the ground's own snow is as dark as the photograph it lies on: there it is laid here.
    laid*=smoothstep(.1,.6,u_sun.z);
    // Of what stands over the eye only a slope shows its upper side: a pitched roof, a hill, a crown.
    if(u_weather.w>0.&&coat>.003&&(dz< -.1||facing<.975)&&(laid<1.||road>.01)){
        // Moderate snow has covered everything that lies open; a flurry leaves a dust in patches, a heavy fall
        // takes what traffic and brooms had kept bare.
        float lying=smoothstep(.02,.62,u_weather.w),deep=smoothstep(.72,.97,u_weather.w);
        float here=smoothstep(0.,.6,lying*1.6-1.+cover+.4*fine);
        float thick=cover*.74+fine*.30+.13+.3*deep;
        // Roofs keep nearly all of it, thinner where the wind takes it and where the house is warm.
        float roof=smoothstep(3.,8.,raised)*smoothstep(.52,.86,facing);
        float left=mix(slope*mix(.95,.80+.14*deep,leaves),.985,roof)*mix(1.,smoothstep(.02,.30,thick),mix(.5,.30,roof));
        // Asphalt that is not in the road field: dark, without colour and on the ground.
        float paved=earth*grey*(1.-smoothstep(.36,.56,own))*(1.-road)*smoothstep(.86,.97,facing);
        left*=1.-(.50-.42*deep)*paved;
        // Raised roads and the taxi lanes of a deck, level and as dark as only asphalt is: driven and swept.
        float swept=(1.-earth)*step(.5,raised)*grey*(1.-smoothstep(.25,.37,own))*smoothstep(.93,.985,facing)*(1.-road);
        left*=1.-swept*(.86-.34*cover)*(1.-.55*deep);
        vec3 frost=mix(vec3(.446,.438,.432),vec3(.865,.900,.932),u_sun.z);
        frost*=.90+.13*luma+.07*fine+.075*(cover-.5);
        left*=1.-.86*pool;
        // A thin cover lets what lies under it show, a shade darker and wet: as gradually as all of this begins on a deck,
        // where it stood as a dark ring eighteen metres from the eye.
        vec3 under=color*mix(1.,.76,lying*(1.-laid)*beyond);
        vec3 white=mix(under,frost,left*beyond*slope*(1.-laid));
        if(road>.01){
            // Main roads are driven clear and wet. Slush is left at the kerb and between the wheel paths.
            float wide=smoothstep(3.0,3.9,inside),kerb=1.-smoothstep(.15,.95,inside);
            float slush=mix(.62,.20,wide)+.30*(cover-.5)+.22*fine;
            slush=mix(slush,.94,.85*deep);
            slush=mix(slush,.07+.42*deep,.88*paths);
            slush=clamp(mix(slush,.90,kerb),0.,1.);
            // A side street keeps more of it: there the field never gets far from the kerb. What was driven
            // clear is wet asphalt, whatever lay on it before.
            vec3 wet=mix(under*min(1.,.27/max(.05,own)),mix(vec3(.05,.09,.146),skyReflection(delta/d-2.*dz/d*up),u_sun.z),.10+.22*pow(1.-clamp(-dz/d,0.,1.),3.));
            vec3 dirty=frost*mix(vec3(.70,.71,.73),vec3(.97),kerb);
            white=mix(white,mix(wet,dirty,slush*lying),road*beyond);
            here=mix(here,lying,road);
        }
        color=mix(color,white,here);
    }
    return color;
}
`;

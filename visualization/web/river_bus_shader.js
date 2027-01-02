// One program for the river buses and their piers (tools/visual_assets/river_bus_model.py). A corner names its material;
// everything a hull, a window band or a deck shows between its corners is worked out here, so no picture has to be loaded.
export const RIVER_BUS_SLOTS=16;        // eight ships and eight piers
export const RIVER_BUS_ATTRIBUTES=Object.freeze(['corner','normal','look']);
// The finished picture's opacity by which the air pass knows what floats: a hull's foot is as low as the water beside it.
// The same for the water in which a hull is mirrored: the air pass lays the river over it and lets it through the waves.
// And for the river round a pier, which the aerial photograph has covered with the real gangways, boats and barges.
// The gap matters: a pixel shared with open water holds the mean of its samples, and that must not be another's mark.
export const AFLOAT=254/255,MIRRORED=245/255,PLAIN=246/255;

const M={hull:1,glass:2,deck:3,metal:4,solar:5,lamp:6,line:7,beacon:8,coach:9,wood:10};
export const RIVER_BUS_VERTEX=`
in vec4 corner;                 // metres ahead, to port and up; along the wall or across the planks (shares of 32767 units)
in vec4 normal;                 // and the material
in vec4 look;                   // colour, and which thing it belongs to in the far picture of all (128 more: never left out)
uniform vec4 u_place[${RIVER_BUS_SLOTS}];   // from the eye, and how much has come in
uniform vec4 u_ahead[${RIVER_BUS_SLOTS}];   // the way it points, and how much of it is drawn in detail
uniform vec4 u_rise[${RIVER_BUS_SLOTS}];    // its mast, and whether it is a ship
uniform vec4 u_draw;            // the slot (or -1: each corner names its own), night, half a pixel's angle, a corner's unit
uniform vec3 u_part;            // of the grains of the dissolve, those this draw takes; and 1 for the picture in the water, 2 for plain water
out vec3 v_delta;
out vec3 v_normal;
out vec3 v_local;
out vec3 v_eye;
out vec3 v_colour;
out float v_along;
flat out vec4 v_kind;
void main(){
    int slot=int(u_draw.x),mark=int(look.a*255.+.5);
    vec2 part=u_part.xy;
    if(u_draw.x<0.){slot=mark&15;part=vec2(mark>=128||u_part.z>0.?0.:u_ahead[slot].w,1.);}
    vec4 at=u_place[slot];
    vec3 ahead=u_ahead[slot].xyz,up=u_rise[slot].xyz,left=cross(up,ahead);
    float material=floor(normal.w*127.+.5),shown=at.w,d;
    vec4 spot=floor(corner*32767.+.5)*u_draw.w;
    float along=spot.w;
    vec3 p=spot.xyz,n=normal.xyz,delta=at.xyz+ahead*p.x+left*p.y+up*p.z,turned=ahead*n.x+left*n.y+up*n.z;
    v_local=p;v_along=along;v_colour=look.rgb;
    v_eye=-vec3(dot(at.xyz,ahead),dot(at.xyz,left),dot(at.xyz,up));
    if(material==${M.line}.){
        // A rail turns its breadth to the eye, is at least a pixel wide and goes where it would cover a fifth of one.
        d=length(delta);
        float half_=abs(along),wide=max(half_,.95*u_draw.z*d);
        shown*=smoothstep(.17,.34,half_/wide);
        delta+=normalize(cross(turned,delta))*wide*sign(along);
        turned=up;
    }else if(material==${M.beacon}.){
        float k=floor(along/10.+.001),radius=along-10.*k;
        d=length(delta);
        vec3 way=delta/d,right=normalize(cross(way,up)),above=cross(right,way);
        float wide=max(radius,2.1*u_draw.z*d);
        shown*=smoothstep(.12,.4,u_draw.y);
        if(dot(n,n)>.01&&dot(turned,way)>.12)shown=0.;
        delta+=wide*((k==0.||k==3.?-1.:1.)*right+(k<1.5?-1.:1.)*above)-way*min(.35,.2*d);
    }
    if(u_part.z>1.5){
        v_delta=delta;delta*=1.-(.03+.0003*length(at.xyz))/max(1.,-dot(at.xyz,up));
    }else if(u_part.z>0.){
        // In the water: everything turned over at its surface and drawn on it where the eye finds it there. It
        // is lit as an eye under the water would see it, and leaves the depth as it is: a step in it would show.
        vec3 plumb=normalize(czm_viewerPositionWC+at.xyz);
        float over=-dot(at.xyz,plumb),high=max(0.,dot(delta-at.xyz,plumb));
        if(material==${M.line}.||over<1.)shown=0.;
        vec3 sunk=delta-plumb*(dot(delta-at.xyz,plumb)+high);
        d=length(at.xyz);
        float lift=.035+.0003*d;
        shown*=1.-smoothstep(1500.,2400.,d);
        v_eye-=2.*over*vec3(dot(plumb,ahead),dot(plumb,left),dot(plumb,up));
        v_delta=delta+2.*over*plumb;
        delta=sunk*((over-lift)/(over+high));
    }else v_delta=delta;
    part.y=min(part.y,shown);
    v_kind=vec4(material,part.y,part.x,u_rise[slot].w);
    v_normal=turned;
    gl_Position=part.y<=part.x?vec4(0.,0.,2.,1.):czm_projection*vec4(czm_viewRotation*delta,1.);
    czm_vertexLogDepth();
}`;

export const RIVER_BUS_FRAGMENT=`
in vec3 v_delta;
in vec3 v_normal;
in vec3 v_local;
in vec3 v_eye;
in vec3 v_colour;
in float v_along;
flat in vec4 v_kind;
uniform vec4 u_draw;
uniform vec3 u_part;
// Share of a pixel that bars of a width cover, a period apart: exact near the eye, their mean far away.
float bars(float x,float period,float width){
    float f=max(fwidth(x),1e-4),d=abs(fract(x/period+.5)-.5)*period;
    return mix(clamp((width*.5+f*.5-d)/f,0.,1.)*min(1.,width/f),width/period,smoothstep(.3,.7,f/period));
}
float edge(float x,float at){float f=max(fwidth(x),1e-4);return clamp((x-at)/f+.5,0.,1.);}
void main(){
    float m=v_kind.x,night=u_draw.y;
    float grain=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    if(grain>=v_kind.y||grain<v_kind.z)discard;
    if(u_part.z>1.5){
        out_FragColor=vec4(0.,0.,0.,${PLAIN.toFixed(8)});
        czm_writeLogDepth();
        return;
    }
    vec3 base=v_colour;
    if(m==${M.beacon}.){
        out_FragColor=vec4(mix(base,vec3(1.),.35),u_part.z>0.?${MIRRORED.toFixed(8)}:${AFLOAT.toFixed(8)});
        czm_writeLogDepth();
        return;
    }
    vec3 eye=-normalize(v_delta),up=normalize(czm_viewerPositionWC),n=normalize(v_normal);
    if(dot(n,eye)<0.){if(u_part.z>0.&&m!=${M.lamp}.)discard;n=-n;}
    float shine=0.,glow=0.,ship=v_kind.w,z=v_local.z,x=v_local.x;
    vec3 warm=vec3(1.,.86,.66);
    if(m==${M.hull}.&&ship>.5){
        // White forward, washed with light blue towards the stern under a line that rises aft; the boot top at the water.
        float aft=smoothstep(9.,-16.,x),line=mix(-.4,2.3,aft*aft*(1.3-.3*aft));
        vec3 wash=mix(vec3(.60,.82,.93),vec3(.25,.58,.80),smoothstep(-4.,-17.,x));
        base=mix(base,wash,(1.-edge(z,line))*.92);
        base=mix(base,vec3(.93,.96,.97),(edge(z,line)-edge(z,line+.09))*step(z,2.)*smoothstep(8.,4.,x));
        base=mix(vec3(.10,.14,.19),base,edge(z,.16));
        // The spray of the bow and the river's own dirt just above it.
        base*=mix(.86,1.,smoothstep(.16,.55,z));
    }else if(m==${M.glass}.||m==${M.coach}.){
        bool coach=m==${M.coach}.;
        // Behind the pane: what a ray meets a little way in. Seats or tables low down, people, the lit ceiling above.
        vec3 ray=normalize(v_local-v_eye);
        float deep=coach?2.4:1.15,through=max(.16,dot(eye,n));
        vec3 inside=v_local+ray*(deep/through);
        float floor_=coach?(z>4.6?4.86:.9):1.55,tall=inside.z-floor_,sharp=1.-smoothstep(.10,.55,fwidth(v_along));
        // Seats, tables and here and there someone who stands: no two of them alike in height.
        float run=inside.x+inside.y,cell=floor(run/.62),who=fract(sin(cell*12.9898+floor_*4.1)*43758.5453);
        float top=who>.88?1.62:mix(coach?.45:.92,coach?1.15:1.14,who),seat=mix(.55,bars(run-.31,.62,who>.88?.34:coach?.5:.54)*step(coach?.35:.12,who),sharp);
        float low=1.-smoothstep(top-.04,top+.05,tall);
        float ceiling=smoothstep(coach?2.75:2.1,coach?2.95:2.3,tall);
        float lamps=mix(.4,bars(run,coach?2.4:1.9,.5),sharp);
        vec3 room=mix(vec3(.16,.18,.19),vec3(.075,.10,.13),low*seat);
        room=mix(room,vec3(.30,.31,.31),ceiling);
        room=mix(room,vec3(.30,.36,.40),(1.-low)*(1.-ceiling)*.5);       // the light of the panes across
        // Lit from the ceiling: paler above, and not every room of a pier alike.
        float room_=coach?fract(sin(floor(run/6.15)*7.13+floor_)*2943.7):.75;
        vec3 lit=mix(vec3(.44,.33,.21),vec3(.80,.69,.52),smoothstep(.2,2.3,tall))*mix(.55,1.08,room_);
        lit=mix(lit,mix(vec3(.13,.12,.13),vec3(.30,.24,.19),fract(who*7.)),low*seat*.85);
        lit=mix(lit,mix(vec3(.78,.67,.50),vec3(1.,.97,.89),lamps)*mix(.7,1.,room_),ceiling);
        base=mix(room,lit,night);
        float bar=max(bars(v_along,coach?2.05:1.9,coach?.09:.07),coach?bars(z-floor_-2.2,4.,.08):0.);
        base=mix(base,coach?vec3(.80,.82,.82):vec3(.05,.06,.07),bar);
        shine=1.-bar;glow=night*(1.-bar)*(coach?.86:.93);
        base*=1.+.55*night*smoothstep(150.,1100.,length(v_delta));       // small and far, a light looks no weaker
    }else if(m==${M.deck}.){
        // Sheets with a seam every two metres; what the lamps under the roof and on the pier leave on it by night.
        base*=1.-.10*bars(x,2.4,.035)-.08*bars(v_local.y,2.4,.035);
        base*=.97+.05*fract(sin(dot(floor(v_local.xy/2.4),vec2(12.99,78.2)))*437.5);
        glow=night*(z<2.?.16:.02);
    }else if(m==${M.wood}.){
        base*=1.-.22*bars(v_along,.145,.018);
        glow=night*.12;
    }else if(m==${M.solar}.){
        base=mix(base,vec3(.45,.48,.52),max(bars(x+10.6,1.175,.03),bars(v_local.y,.985,.03))*.55);
        shine=.38;
    }else if(m==${M.metal}.){
        shine=.12;
    }else if(m==${M.lamp}.){
        base=mix(base,warm,night);glow=night*(ship>.5&&z>4.29&&z<4.31?.42:1.);
    }
    float sun=max(0.,dot(czm_viewRotation*n,czm_lightDirectionEC)),rise=dot(n,up),sky=rise*.5+.5,facing=clamp(dot(eye,n),0.,1.);
    // Between the hulls and under the deck little of the sky is seen, and the sun not at all.
    float open=ship>.5?mix(1.,.45,(1.-smoothstep(1.1,1.3,z))*step(rise,.5)*(1.-smoothstep(1.9,3.2,abs(v_local.y)))):1.;
    if(rise<-.4)open*=.62;
    vec3 day=czm_lightColor/max(max(czm_lightColor.r,czm_lightColor.g),max(czm_lightColor.b,.001));
    vec3 c=base*open*(vec3(.36,.375,.40)+vec3(.255,.275,.30)*sky+.47*sun*mix(vec3(1.),day,.8));
    float rim=pow(1.-facing,4.);
    if(shine>0.){
        float h=dot(reflect(-eye,n),up);
        // Water and the far bank below the horizon, the paler sky low over it, the blue above.
        vec3 mirror=mix(vec3(.10,.135,.15),vec3(.66,.75,.83),smoothstep(-.10,.06,h));
        mirror=mix(mirror,vec3(.34,.50,.70),smoothstep(.10,.85,h))*mix(vec3(1.),day,.7);
        float glint=pow(max(0.,dot(reflect(-czm_viewRotation*eye,czm_viewRotation*n),czm_lightDirectionEC)),420.);
        c=mix(c,mirror,shine*(.24+.72*rim))+shine*glint*day*1.6;
    }else c+=vec3(.05,.062,.075)*rim*sky;
    // The roof of a pier lies above its lamps and has the night sky alone; a hull has its cabin and the bank beside it.
    c*=mix(vec3(1.),ship>.5?vec3(.20,.23,.31):mix(vec3(.24,.275,.37),vec3(.085,.10,.14),smoothstep(4.,6.,z)),night);
    // By night the lit cabin throws some of its light on the white around it.
    if(ship>.5&&m!=${M.glass}.)c+=night*base*warm*.10*smoothstep(5.2,3.9,z)*smoothstep(.4,1.8,z);
    // The lamps of a pier, and what falls out of its windows, on its deck.
    if(ship<.5&&m!=${M.coach}.)c+=night*base*warm*(.34*(1.-smoothstep(1.5,5.2,z))+.05);
    c=mix(c,base,clamp(glow,0.,1.));
    out_FragColor=vec4(c,u_part.z>0.?${MIRRORED.toFixed(8)}:${AFLOAT.toFixed(8)});
    czm_writeLogDepth();
}`;

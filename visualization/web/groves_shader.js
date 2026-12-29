// Shader words of the trees and shrubs (groves.js). All plants lie in one picture of numbers, four a plant
// (grove_planting.js pack); a draw brings pieces of 64 and each corner looks its plant up. Far plants are
// pictures of the plant kit, taken from eight sides and three heights and lit here with their own normals;
// near ones are its meshes. The depth is written by the corners alone: a picture faces the eye, so its depth
// is even, and the graphics card may then skip what stands behind something nearer.
export const KINDS=16;
const REACH_PER_M='.075',LEAST_REACH='.12';
export const plantReach=span=>Math.min(1,Math.max(Number(LEAST_REACH),Number(REACH_PER_M)*span));

export const PLANT_GLSL=`
uniform highp sampler2D u_plants;
uniform vec4 u_kind[${2*KINDS}];      // span, middle, crown radius, height | first row in leaf, first row of the year's
                                       // other look, share of plants in it, what that is: bare 0, blossom .5, leaves 1
uniform vec4 u_tint[${2*KINDS}];      // from and to of each kind's leaves, linear, and how many are still green in autumn
uniform vec4 u_late;                  // the colour of those
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec3 u_up;
uniform float u_over;                 // how far off twigs are told from the ground behind them
uniform vec4 u_year;                  // snow, wind phase, one while the eye moves and nothing once it rests
struct Plant{vec3 base;int kind;float size;float yaw;float tint;float wood;float light;float own;float other;float flip;float girth;vec2 lean;};
Plant plantAt(vec3 middle,int i){
    vec4 p=texelFetch(u_plants,ivec2(i&1023,i>>10),0);
    int code=int(p.w);           // whole as it is: a half more would round to the next kind above 2^23
    Plant a;
    a.base=middle+p.xyz;
    a.kind=code&15;
    a.size=.4+1.12*float(code>>4&31)/31.;
    a.yaw=float(code>>9&31)*.19634954;
    a.tint=float(code>>14&31)/31.;
    a.wood=float(code>>19&1);
    a.light=float(code>>20&15)/15.;
    a.own=fract(float(code>>9&1023)*.6180339);
    a.other=a.own<u_kind[2*a.kind+1].z?1.:0.;
    a.flip=fract(a.own*5.3)<.5?-1.:1.;          // every second one is its own mirror image
    // No two of a kind are of one form: some broad, some slender, and hardly a trunk is plumb. What is low grows as it is.
    float tree=step(4.5,u_kind[2*a.kind].w),turned=6.2831853*fract(a.own*17.1),slant=fract(a.own*23.7);
    a.girth=1.+tree*(.36*fract(a.own*11.3)-.16);
    a.lean=tree*(.012+.085*slant*slant*slant)*vec2(cos(turned),sin(turned));
    return a;
}
// Leaves take the season's colour between two ends, one of the wood's trees unlike the next; the
// photograph's own brightness at the place speaks a little, so that a tree sits in its ground.
vec3 plantTint(Plant a){
    vec4 from=u_tint[2*a.kind];
    vec3 c=mix(from.rgb,u_tint[2*a.kind+1].rgb,a.tint);
    c=mix(c,u_late.rgb*(.8+.4*a.tint),.85*step(1.-from.w,fract(a.own*7.77)));
    return c*(.86+.28*a.light)*(.93+.14*fract(a.tint*7.3+a.yaw));
}
// Bark and twigs keep their own colour, from one tree to the next a little greyer or browner: oaks hold dry leaves.
vec3 plantBark(Plant a){return mix(vec3(.88,.93,1.),vec3(1.08,1.01,.92),a.tint)*(.90+.20*a.light);}
// No tree stands in a house: the light keeps a picture of how high the city is round the eye (sun_shade.js).
bool plantInside(vec3 base){
#ifdef CITY_HEIGHT
    return cityAbove(czm_viewRotation*(base+u_up*.5))>2.;
#else
    return false;
#endif
}
// A narrow crown without leaves is a dense brush of fine twigs, finer than the kit's pictures hold: they count for more.
float plantBrush(int kind){vec4 k=u_kind[2*kind];return 1.+.8*(1.-smoothstep(.19,.32,k.z/k.w));}
// A small plant fills as many pixels of its picture as a tree further off: it goes over from mesh to picture sooner.
float plantReach(int kind){return clamp(${REACH_PER_M}*u_kind[2*kind].x,${LEAST_REACH},1.);}
// Between two levels every plant goes over at a distance of its own and quickly: few are ever seen half way, and none
// once the eye rests.
float plantStep(vec2 span,float own,float far){
    float width=mix(.004,.14,u_year.z),from=mix(span.x,span.y,(1.-width)*own);
    return smoothstep(from,from+width*(span.y-span.x),far);
}
// Twigs and rims are blended and leave no depth. What is painted on the ground afterwards by its depth (asphalt, water,
// snow) has to know of them: over the ground they take their cover off the opacity of the finished scene, before the sky
// they add it (atmosphere_pass.js, twigs). The card cannot tell, so these are two steps, and each plant belongs to one:
// this is the ground's, for what is looked down upon with its top well below the horizon.
bool plantOver(Plant a,float far){return far<u_over&&-dot(a.base,u_up)-u_kind[2*a.kind].w*a.size>.03*far;}
// A phone lays them all in one step, over the ground as before the sky.
#ifdef ONE_STEP
#define PLANT_STEP(a,far) false
#elif defined(OVER)
#define PLANT_STEP(a,far) !plantOver(a,far)
#else
#define PLANT_STEP(a,far) plantOver(a,far)
#endif
// The depth, not the place, is that of something so many metres away, and some metres nearer still.
void plantDepth(float away,float nearer){
#ifdef LOG_DEPTH
    float w=max(1e-6,away-nearer-czm_currentFrustum.x+1.);
    gl_Position.z=(2.*log2(w)*czm_oneOverLog2FarDepthFromNearPlusOne-1.)*gl_Position.w;
#endif
}
// The engine adds its own depth words where it does not find them: they are named here and left out.
#if 0
 czm_vertexLogDepth();
#endif
`;

export const LIGHT_GLSL=`
uniform vec3 u_sun;          // towards the sun or the moon, along the Earth's axes
uniform vec3 u_sunlight;
uniform vec3 u_skylight;
uniform vec3 u_floorlight;   // what the ground sends back up
uniform vec3 u_leaf;         // the kit's own neutral leaf, linear
// The kit keeps leaves grey-green and wood grey-brown; a pixel of both is as much leaf as its colour says.
float plantLeaf(vec3 c){return clamp((c.g-c.r+.06)*6.2,0.,1.);}
vec3 plantLinear(vec3 c){return c*(c*(c*.305306011+.682171111)+.012522878);}
// By night the ground takes the light's colour on its finished picture (the globe's own way): so do the plants on it.
vec3 plantEncode(vec3 c){
    c=max(c,vec3(0.));
    return max(1.055*pow(c,vec3(.416666667))-.055,vec3(0.))*min(czm_lightColor,vec3(1.));
}
// A pattern without a grid, still on the screen: what comes and goes does so pixel by pixel.
float plantGrain(vec2 p){return fract(52.9829189*fract(dot(floor(p),vec2(.06711056,.00583715))));}
// A share below nothing is that of a tile that goes: it leaves the pixels that the one in its place fills.
bool plantGone(float share,float grain){return abs(share)<.996&&(share<0.?1.-grain:grain)>=abs(share);}
vec3 plantLight(vec3 albedo,float leaf,vec3 n,float open,vec3 ray,vec3 up,float snow){
    float facing=dot(n,u_sun);
    float direct=mix(max(facing,0.),clamp(facing*.62+.38,0.,1.),.55*leaf)*mix(.22,1.,open);
    // Thin leaves let the light behind them through, warmer and greener than what they send back.
    float behind=max(dot(ray,u_sun),0.);
    float through=leaf*open*(.10+.62*behind*behind*behind)*clamp(.55-facing*.6,0.,1.);
    float high=dot(n,up)*.5+.5;
    vec3 sky=mix(u_floorlight,u_skylight,high)*mix(.30,1.,open);
    vec3 c=albedo*(u_sunlight*direct+sky)+albedo*vec3(1.05,1.2,.62)*u_sunlight*through;
    // Above one it lies on what leans, too.
    float cap=min(1.,snow)*smoothstep(.12,.62,dot(n,up)+.25*(open-.5)+.40*max(0.,snow-1.));
    return mix(c,vec3(.80,.84,.90)*(u_sunlight*max(facing,0.)*.72+u_skylight*.95),cap);
}
`;

export const PICTURE_VERTEX=`
in vec4 corner;              // -1..1 across and up, number of the plant in its piece
in vec4 place;               // the tile's middle seen from the eye, first plant of the piece
in vec4 part;                // plants in use, rank of the first, step of the rank, how far the tile has come in
uniform vec4 u_reach;        // where pictures begin and are whole, where woods begin to thin, the far end
uniform vec4 u_sheet;        // width and height of a cell in the sheet, cells in a column, elevations
uniform vec3 u_heights;      // the elevations of the kit's pictures, degrees
uniform float u_fine;        // one where rims are drawn in a second step
uniform float u_haze;        // where the last bare crown has faded into the ground
uniform vec3 u_cells[${3*KINDS}];   // how much of its cell each kind fills at each elevation: across, lower and upper end
uniform float u_plain;       // below so many pixels a tree is one picture
flat out vec4 v_cells;       // both neighbouring sides, corner of the cell
flat out vec4 v_mix;         // weight of the second side and of the next elevation, down to that, share seen
flat out vec4 v_edge;        // cover from which a pixel is whole, how much of the thinner rest is drawn, mirrored, metres across
flat out vec4 v_tint;        // tint, one where leaves are tinted
flat out vec4 v_turn;        // cos and sin of the turn, closed wood, snow
out vec2 v_at;
out vec3 v_ray;
${PLANT_GLSL}
vec2 cellAt(float row,float side){
    float group=floor(row/u_sheet.z);
    return vec2(8.*group+side,row-group*u_sheet.z)*u_sheet.xy;
}
void main(){
    gl_Position=vec4(2.,2.,2.,1.);
    if(corner.z>=part.x)return;
    Plant a=plantAt(place.xyz,int(place.w+corner.z+.5));
    float far=length(a.base);
    float share=1.-.64*smoothstep(u_reach.z,mix(u_reach.z,u_reach.w,.65),far);
    float rank=part.y+corner.z*part.z;
    float seen=abs(part.w)*plantStep(u_reach.xy,a.own,far/plantReach(a.kind));
    // Where woods thin out and where they end each tree goes at a distance of its own, by growing small: half a tree made
    // of dots stands against the sky as a cloud of birds.
    float grown=smoothstep(-.06,0.,share-rank)*(1.-smoothstep(.93,1.,far/(u_reach.w*mix(.74,1.,fract(rank*13.)))));
    if(seen<=.004||grown<=.05||plantInside(a.base))return;
    vec4 k=u_kind[2*a.kind],k2=u_kind[2*a.kind+1];
#ifdef FRINGE
    if(PLANT_STEP(a,far))return;
#endif
    // Fewer trees of a far wood stand for all of it: each a little wider.
    float size=a.size*grown*mix(1.,inversesqrt(share),.8*a.wood);
    vec3 ray=normalize(a.base+u_up*(k.y*size));
    float sine=clamp(-dot(ray,u_up),-1.,1.);
    float high=degrees(asin(sine));
    vec3 side=cross(ray,u_up);
    side=dot(side,side)<1e-5?u_east:normalize(side);
    vec3 rise=cross(side,ray);
    float mid1=.5*(u_heights.x+u_heights.y),mid2=.5*(u_heights.y+u_heights.z);
    // Two pictures over each other are soft, so one goes over into the next within a few degrees, and altogether at rest.
    float tilt=mix(.1,2.6,u_year.z),swing=mix(.004,.08,u_year.z);
    float step1=smoothstep(mid1-tilt,mid1+tilt,high),step2=smoothstep(mid2-tilt,mid2+tilt,high);
    float level=high<u_heights.y?0.:1.,next=high<u_heights.y?step1:step2;
    float pixels=k.x*size*czm_viewport.w*.5*czm_projection[1][1]/max(1.,far);
    // Twigs and the rims of crowns are finer than a pixel. Near, what covers a pixel wholly is drawn first and
    // the rest is laid over it by its cover; far away one step has to do.
    float close=smoothstep(20.,38.,pixels)*u_fine;
    v_edge=vec4(mix(.32,.72,close),close,a.flip,k.x*size);
    // A bare crown is a haze at any distance: the ground and the trees behind it show between the twigs.
    // So is a tuft of blades or a shrub, whose hard rim would make a ball of it.
    bool bare=a.other>.5&&k2.w<.25;
    if(bare||k.w<4.5&&u_fine>.5)v_edge.xy=vec2(pixels<22.||bare&&far>.7*u_haze?2.:.72,k.w<4.5?1.:plantBrush(a.kind));
    if(bare)v_edge.y*=1.-smoothstep(.74*u_haze,u_haze,far);
#ifdef FRINGE
    if(v_edge.y<=.01)return;
#else
    if(v_edge.x>1.)return;
#endif
    float bearing=(atan(-dot(ray,u_east),-dot(ray,u_north))-a.yaw)*a.flip;
    float turn=mod(bearing*1.27323954+16.,8.),first=floor(turn),second=smoothstep(.5-swing,.5+swing,turn-first);
    // A small tree is one picture: the choice between two is too small to be seen and costs half as much.
    if(pixels<u_plain){second=step(.5,second);next=step(.5,next);}
    if(second>=.999){first+=1.;second=0.;}
    if(next>=.999){level+=1.;next=0.;}
    float row=(a.other>.5?k2.y:k2.x)+level;
    v_cells=vec4(cellAt(row,mod(first,8.)),cellAt(row,mod(first+1.,8.)));
    vec2 below=cellAt(row+1.,mod(first,8.))-v_cells.xy;
    v_mix=vec4(second,next,below.y,part.w<0.?-seen:seen);
    if(below.x!=0.)v_mix.y=0.;
    v_tint=vec4(plantTint(a),a.other>.5?step(.75,k2.w):1.);
    if(bare)v_tint.rgb=plantBark(a);
    v_turn=vec4(cos(a.yaw),sin(a.yaw),a.wood,u_year.x*(bare?.74:1.));      // twigs carry less than needles
    vec3 heights=cos(radians(u_heights));
    float fall=level<.5?mix(heights.x,heights.y,next):level<1.5?mix(heights.y,heights.z,next):heights.z;
    float half_=k.x*.5*size;
    vec3 middle=a.base+rise*(k.y*size*fall);
    vec3 cell=u_cells[3*a.kind+int(level)];
    if(next>0.){vec3 above=u_cells[3*a.kind+int(level)+1];cell=vec3(max(cell.x,above.x),min(cell.y,above.y),max(cell.z,above.z));}
    vec2 edge=vec2(corner.x*cell.x,corner.y<0.?cell.y:cell.z);
    v_at=vec2(edge.x*a.flip*.5+.5,.5-edge.y*.5);
    v_ray=ray;
    // Broad or slender seen from the side, and round from above; leaning by as much as the place is high on it.
    vec3 rim=middle+side*(edge.x*half_*a.girth)+rise*(edge.y*half_*mix(1.,a.girth,sine*sine)),ahead=cross(u_up,side);
    rim+=side*(dot(u_east*a.lean.x+u_north*a.lean.y,side)*(k.y*size+edge.y*half_)*sqrt(1.-sine*sine));
    gl_Position=czm_projection*vec4(czm_viewRotation*rim,1.);
    // The picture leans back to face the eye. In depth it stands upright on its trunk: what is laid on the finished
    // scene by its depth, snow above all, would take it for a sloping roof.
    float upright=clamp(dot(a.base,ahead)/max(dot(rim,ahead),.2*far),.6,1.6);
    upright=mix(upright,1.,smoothstep(.75,.95,abs(sine)));
    // The picture stands in the plant's middle, its front lies nearer: else the ground would cut a shrub in half. Far
    // ground is drawn coarser than it is: what is low must not sink into it.
    plantDepth(gl_Position.w*upright,min(max(k.z,.7*k.y*max(sine,0.))*size+.012*far*(1.-smoothstep(4.,9.,k.x)),.3*far));
}`;

export const PICTURE_FRAGMENT=`
uniform sampler2D u_color;
uniform sampler2D u_normal;
uniform vec4 u_sheet;
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec3 u_up;
flat in vec4 v_cells;
flat in vec4 v_mix;
flat in vec4 v_edge;
flat in vec4 v_tint;
flat in vec4 v_turn;
in vec2 v_at;
in vec3 v_ray;
${LIGHT_GLSL}
#if 0
 czm_writeLogDepth();
#endif
float plantDice(vec2 p){
    p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);
    return fract((p.x+p.y)*p.x);
}
float plantSpeck(vec2 p){
    vec2 i=floor(p),f=fract(p);f*=f*(3.-2.*f);
    return mix(mix(plantDice(i),plantDice(i+vec2(1.,0.)),f.x),mix(plantDice(i+vec2(0.,1.)),plantDice(i+1.),f.x),f.y)-.5;
}
void main(){
    if(plantGone(v_mix.w,plantGrain(gl_FragCoord.xy)))discard;
    vec2 at=v_at*u_sheet.xy,along=dFdx(at)*.8,down=dFdy(at)*.8;
    vec4 c=texture(u_color,v_cells.xy+at,-.32);
    if(v_mix.x>0.)c=mix(c,textureGrad(u_color,v_cells.zw+at,along,down),v_mix.x);
    if(v_mix.y>0.){
        vec4 other=textureGrad(u_color,v_cells.xy+vec2(0.,v_mix.z)+at,along,down);
        if(v_mix.x>0.)other=mix(other,textureGrad(u_color,v_cells.zw+vec2(0.,v_mix.z)+at,along,down),v_mix.x);
        c=mix(c,other,v_mix.y);
    }
    // At the rim of a small picture the one beside it in the sheet would show.
    vec2 rim=min(v_at,1.-v_at)/max(fwidth(v_at),vec2(1e-5));
    c.a*=smoothstep(.3,1.7,min(rim.x,rim.y));
    // Drawn larger than it is a picture is a blur. Specks as large as leaves break its rims and its shade; they belong
    // to the picture and stand still with it.
    vec2 texels=vec2(textureSize(u_color,0))*vec2(length(vec2(along.x,down.x)),length(vec2(along.y,down.y)));
    float fine=1.-smoothstep(.28,.75,max(texels.x,texels.y)),big=0.,small=0.;
    // Metres of the tree in one pixel: specks finer than that would crawl when the eye moves.
    float metres=max(length(dFdx(v_at)),length(dFdy(v_at)))*v_edge.w;
    if(fine>0.)fine*=plantLeaf(c.rgb);
    if(fine>0.){
        big=plantSpeck(v_at*v_edge.w*5.+11.3)*fine*(1.-smoothstep(.45,1.,metres*5.));
        small=plantSpeck(v_at*v_edge.w*11.5+3.7)*fine*(1.-smoothstep(.45,1.,metres*11.5));
        c.a=clamp(c.a+(big*1.2+small*1.65)*c.a*(1.15-c.a),0.,1.);
        c.a=clamp((c.a-.5)*(1.+1.2*fine)+.5,0.,1.);
        c.rgb*=1.+.28*big+.35*small;
    }
#ifdef FRINGE
    if(c.a>=v_edge.x||c.a<.04)discard;
#else
    if(c.a<v_edge.x)discard;
#endif
    vec4 nearest=v_mix.x>.5?v_cells.zwzw:v_cells.xyxy;
    if(v_mix.y>.5)nearest.y+=v_mix.z;
    vec4 packed_=texture(u_normal,nearest.xy+at,-.32);
    vec3 n=packed_.rgb*2.-1.+1e-4;
    float firm=length(n);
    n/=firm;n.x*=v_edge.z;packed_.a*=1.+.75*big+small;
    n=u_east*(n.x*v_turn.x+n.y*v_turn.y)+u_north*(n.y*v_turn.x-n.x*v_turn.y)+u_up*n.z;
    // Blades that face every way have no side of their own from afar: they are lit as the ground they stand on.
    n=normalize(mix(u_up,n,smoothstep(.12,.55,firm))+(u_east*big+u_north*small)*.8);
    float leaf=plantLeaf(c.rgb)*v_tint.a;
    vec3 own=plantLinear(c.rgb),albedo=mix(own*mix(v_tint.rgb,vec3(1.),v_tint.a),v_tint.rgb*own/u_leaf,leaf);
    // Between the trunks of a closed wood little light is left.
    float open=packed_.a*mix(1.,1.-.62*smoothstep(.42,.92,v_at.y),v_turn.z);
    vec3 light=plantLight(albedo,leaf,n,open,normalize(v_ray),u_up,v_turn.w);
#ifdef FRINGE
    // A thinner veil than this would leave the opacity by which a ship and its picture in the water are known (river_bus_shader.js).
    float share=min(1.,c.a*v_edge.y);
    if(share<.06)discard;
    out_FragColor=vec4(plantEncode(light),share);
#else
    out_FragColor=vec4(plantEncode(light),1.);
#endif
}`;

// Near plants are the kit's meshes. Which plants a draw brings stands in a small picture of its own, renewed with
// every picture of the scene: the tile's middle seen from the eye and the plant's number,
// with sixteenths for a tile that is coming in, and below nothing for one that goes.
export const MESH_VERTEX=`
in vec3 position;
in vec4 normal;              // the crown's soft round normal, w how open the place is to the sky
in vec2 at;
uniform highp sampler2D u_nearby;
uniform float u_first;
uniform vec4 u_span;         // where this level comes in and is whole, where it goes and is gone
flat out vec4 v_tint;
flat out vec4 v_state;       // share gone inwards and outwards, snow, bare twigs and how much they count for
flat out float v_come;       // how far the plant's tile has come in, or (below nothing) gone
out vec2 v_at;
out vec3 v_ray;
out vec4 v_normal;
${PLANT_GLSL}
void main(){
    int slot=int(u_first+.5)+gl_InstanceID;
    vec4 nearby=texelFetch(u_nearby,ivec2(slot&255,slot>>8),0);
    float number=floor(abs(nearby.w)),come=abs(nearby.w)-number;
    Plant a=plantAt(nearby.xyz,int(number+.5));
    v_come=come==0.?1.:nearby.w<0.?-come:come;
    if(plantInside(a.base)){gl_Position=vec4(2.,2.,2.,1.);return;}
    float far=length(a.base),c=cos(a.yaw),s=sin(a.yaw);
    float tinted=a.other>.5?step(.75,u_kind[2*a.kind+1].w):1.;
    float apart=far/plantReach(a.kind);
    v_state=vec4(1.-plantStep(u_span.xy,a.own,apart),plantStep(u_span.zw,a.own,apart),u_year.x,(1.-tinted)*plantBrush(a.kind));
    // Nobody looks out of a crown: one that the eye comes into gives way.
    vec4 shape=u_kind[2*a.kind];
    vec3 heart=a.base+u_up*(shape.y*a.size);
    float level=dot(heart,u_up),apart2=length(heart-u_up*level)/max(.5,shape.z*a.size);
    v_state.y=max(v_state.y,1.-smoothstep(1.1,1.5,length(vec2(apart2,level/max(.5,.5*shape.w*a.size)))));
    if(v_state.x>=1.||v_state.y>=1.){gl_Position=vec4(2.,2.,2.,1.);return;}
    v_tint=vec4(tinted>.5?plantTint(a):plantBark(a),tinted);
    vec3 p=position*a.size;p.x*=a.flip;p.xy*=a.girth;
    // A light air moves the thin ends by a few centimetres, every plant in its own time.
    float height=max(1.,u_kind[2*a.kind].w*a.size),lift=clamp(p.z/height,0.,1.);
    float phase=u_year.y+a.yaw*3.+dot(p.xy,vec2(.35,.27));
    p.xy+=vec2(sin(phase),cos(phase*.83))*(.012+.03*lift*lift)*lift;
    vec3 east=u_east*c-u_north*s,north=u_east*s+u_north*c;
    vec3 place=a.base+east*p.x+north*p.y+u_up*p.z+(u_east*a.lean.x+u_north*a.lean.y)*max(p.z,0.);
    vec3 n=vec3(normal.x*a.flip,normal.yz);
    v_normal=vec4(east*n.x+north*n.y+u_up*n.z,normal.w);
    v_ray=place;
    v_at=at;
    gl_Position=czm_projection*vec4(czm_viewRotation*place,1.);
    plantDepth(gl_Position.w,0.);
}`;

export const MESH_FRAGMENT=`
uniform sampler2D u_color;
uniform sampler2D u_normal;
uniform vec3 u_up;
uniform float u_whole;       // cover from which a pixel belongs to the plant altogether
flat in vec4 v_tint;
flat in vec4 v_state;
flat in float v_come;
in vec2 v_at;
in vec3 v_ray;
in vec4 v_normal;
${LIGHT_GLSL}
#if 0
 czm_writeLogDepth();
#endif
void main(){
    vec3 across=dFdx(v_ray),along=dFdy(v_ray);
    vec2 u=dFdx(v_at),v=dFdy(v_at);
    vec4 c=texture(u_color,v_at,-.4);
    vec3 face=normalize(cross(across,along)),ray=normalize(v_ray);
    // A card seen from its edge is a dark streak: it goes away. The strips of bark stand in the lower left of the atlas.
    if(v_at.y<.745||v_at.x>.45)c.a*=smoothstep(.02,.35,abs(dot(face,ray)));
    float grain=plantGrain(gl_FragCoord.xy);
    // The next level fills exactly the pixels this one leaves.
    if(grain<v_state.y||1.-grain<=v_state.x||plantGone(v_come,grain))discard;
#ifdef FRINGE
    if(c.a>=.6||c.a<.04)discard;
#else
    if(c.a<u_whole)discard;
#endif
    vec4 packed_=texture(u_normal,v_at,-.4);
    if(dot(face,ray)>0.)face=-face;
    // The card's own axes out of its place in the atlas, for the small normals of the leaves.
    vec3 side=across*v.y-along*u.y,rise=across*v.x-along*u.x;
    float turned=u.x*v.y-u.y*v.x;
    side*=sign(turned);rise*=sign(turned);
    vec3 small=packed_.rgb*2.-1.;
    vec3 detail=normalize(normalize(side+1e-9)*small.x+normalize(rise+1e-9)*small.y+face*max(small.z,.2));
    vec3 soft=normalize(v_normal.xyz+1e-5);
    vec3 n=normalize(mix(soft,detail,.45));
    // Snow lies along the top of every twig, however its side is turned, as on the pictures further off; not on trunks.
    if(v_at.y<.745||v_at.x>.45)n=normalize(mix(n,u_up,.26*min(1.,v_state.z)*(1.-v_tint.a)));
    float leaf=plantLeaf(c.rgb)*v_tint.a;
    vec3 own=plantLinear(c.rgb),albedo=mix(own*mix(v_tint.rgb,vec3(1.),v_tint.a),v_tint.rgb*own/u_leaf,leaf);
    float open=v_normal.w*mix(.55,1.,packed_.a);
    vec3 light=plantLight(albedo,leaf,n,open,ray,u_up,v_state.z);
#ifdef FRINGE
    float share=min(1.,c.a*max(1.,v_state.w));
    if(share<.06)discard;
    out_FragColor=vec4(plantEncode(light),share);
#else
    out_FragColor=vec4(plantEncode(light),1.);
#endif
}`;

// The shade under a crown where the scene keeps no shadows of its own: a soft patch on the ground, away from the sun.
// It is laid on the ground that is seen, whose depth the engine keeps, and before houses and trees are drawn: a flat
// patch would be cut to pieces wherever the ground is rougher than that.
export const PATCH_VERTEX=`
in vec4 corner;
in vec4 place;
in vec4 part;
uniform vec4 u_patch;        // where a metre of height throws its shade (east, north), its depth, the last one
flat out vec4 v_middle;      // the middle of the shade from the eye, how dark it is
flat out vec3 v_along;       // along the shade and across it, one where it ends, and straight up
flat out vec3 v_across;
flat out vec3 v_rise;
${PLANT_GLSL}
void main(){
    gl_Position=vec4(2.,2.,2.,1.);
    if(corner.z>=part.x)return;
    Plant a=plantAt(place.xyz,int(place.w+corner.z+.5));
    float far=length(a.base);
    vec4 k=u_kind[2*a.kind];
    float dark=u_patch.z*abs(part.w)*(1.-smoothstep(.55,1.,far/u_patch.w))*(a.other>.5?.45:1.);
    // From afar a closed wood hides its own ground.
    dark*=1.-a.wood*smoothstep(110.,190.,far);
    if(dark<.01||plantInside(a.base))return;
    float throw_=length(u_patch.xy),r=k.z*a.size,h=k.w*a.size;
    vec2 along=throw_>.01?u_patch.xy/throw_:vec2(1.,0.),across=vec2(-along.y,along.x);
    // What grows from the ground up has its shade at its foot.
    float foot=k.w<4.5?.24:.55,wide=r*1.12,long_=wide+throw_*h*min(foot,.38);
    vec2 at=u_patch.xy*h*foot;
    vec3 middle=a.base+u_east*at.x+u_north*at.y,ahead=middle-u_up*dot(middle,u_up);
    ahead=dot(ahead,ahead)<1e-4?u_north:normalize(ahead);
    // The frame reaches round the patch as it lies on ground up to so many metres higher or lower.
    float rough=mix(2.6,1.2,smoothstep(60.,200.,far));
    vec3 rim=(cross(ahead,u_up)*corner.x+ahead*corner.y)*long_+u_up*corner.y*rough;
    v_middle=vec4(czm_viewRotation*middle,dark);
    v_along=czm_viewRotation*(u_east*along.x+u_north*along.y)/long_;
    v_across=czm_viewRotation*(u_east*across.x+u_north*across.y)/wide;
    v_rise=czm_viewRotation*u_up;
    gl_Position=czm_projection*vec4(czm_viewRotation*(middle+rim),1.);
    plantDepth(gl_Position.w,0.);
}`;
export const PATCH_FRAGMENT=`
uniform highp sampler2D u_ground;   // the depth of the bare ground at every pixel
flat in vec4 v_middle;
flat in vec3 v_along;
flat in vec3 v_across;
flat in vec3 v_rise;
#if 0
 czm_writeLogDepth();
#endif
void main(){
    float raw=czm_unpackDepth(texture(u_ground,gl_FragCoord.xy/czm_viewport.zw));
    vec4 seen=czm_windowToEyeCoordinates(gl_FragCoord.xy,raw);
    vec3 off=seen.xyz/seen.w-v_middle.xyz;
    float d=length(vec2(dot(off,v_along),dot(off,v_across)));
    if(!(d<1.)||raw<=0.)discard;
    out_FragColor=vec4(.01,.02,.03,v_middle.w*(1.-smoothstep(.25,1.,d))*(1.-smoothstep(3.,7.,abs(dot(off,v_rise)))));
}`;

// The crowns from above, for the shade of the scene (sun_shade.js): each a rounded cap as high as the tree.
export const CAP_VERTEX=`
in vec4 corner;
in vec4 place;               // the tile's middle seen from the picture's origin, first plant of the piece
in vec4 part;
uniform vec3 u_mapEast;
uniform vec3 u_mapNorth;
uniform vec3 u_mapUp;
uniform float u_mapHalf;
flat out vec3 v_cap;         // height of the top, depth of the crown, one where it stands bare
out vec2 v_from;
${PLANT_GLSL}
void main(){
    gl_Position=vec4(2.,2.,2.,1.);
    if(corner.z>=part.x)return;
    Plant a=plantAt(place.xyz,int(place.w+corner.z+.5));
    vec4 k=u_kind[2*a.kind];
    vec2 at=vec2(dot(a.base,u_mapEast),dot(a.base,u_mapNorth));
    float r=max(k.z*a.size*a.girth,.7*u_mapHalf/512.);
    v_from=corner.xy;
    float bare=a.other>.5&&u_kind[2*a.kind+1].w<.25?1.:0.;
    // Bare tops let the light through: their shade begins lower down.
    v_cap=vec3(dot(a.base,u_mapUp)+k.w*a.size*(1.-.35*bare),min(k.w*a.size*.6,r),bare);
    gl_Position=vec4((at+corner.xy*r)/u_mapHalf,0.,1.);
}
#if 0
 czm_vertexLogDepth();
#endif
`;
export const CAP_FRAGMENT=`
flat in vec3 v_cap;
in vec2 v_from;
#if 0
 czm_writeLogDepth();
#endif
void main(){
    float d=dot(v_from,v_from);
    if(d>1.)discard;
    // The picture's lines run along the sun, and a height throws its shade down its line: limbs without leaves throw
    // streaks, so lines are left out, more of them at the sides than by the trunk.
    if(v_cap.z>.5&&fract(52.9829189*fract(dot(vec2(floor(gl_FragCoord.y),floor(v_cap.x*3.)),vec2(.06711056,.21583715))))>.62-.45*abs(v_from.y))discard;
    out_FragColor=vec4(v_cap.x-(1.-sqrt(1.-d))*v_cap.y,0.,0.,1.);
}`;

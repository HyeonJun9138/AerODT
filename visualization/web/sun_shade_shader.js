// How much of the sun and of the open sky reaches a point of the scene, read from the pictures of the city's heights that
// sun_shade.js keeps. Everything that shades lies in one picture:
//   beside a ring's shadows  r  the height up to which the city takes the sun away there, metres above the field's origin
//                            g  the same for the crowns of trees, which let some of it through
//     near ring              b  how high the city stands, a: how high the crowns stand
//     far ring               b, a  as z, w of the sky's picture
//   the sky's picture        x, y  height of the city times how much of the ground it covers, and that cover, a few metres round
//                            z, w  the same across a street and its houses
// A ring runs with the sun: one step to the right is one step towards it, so a shadow's sides are as straight as the
// houses that throw it.
const FIELD_GLSL = `
precision highp sampler2D;
uniform sampler2D u_shadeField;
precision lowp sampler2D;
uniform mat4 u_shadeNear;      // metres from the eye to the steps of a ring and the height above its origin; below,
                               // where its shadows and its sky lie in the picture
uniform vec4 u_shadeSpan;      // steps across a ring and the metres of one: near, far
`;
export const SKY_STEPS = 512;  // the sky's picture has so many steps across, whatever the ring has

export const SUN_SHADE_GLSL = `${FIELD_GLSL}
uniform mat4 u_shadeNearOld;   // the picture before, while the new one comes in
uniform mat4 u_shadeFar;
uniform mat4 u_shadeFarOld;
uniform vec4 u_shadeMix;       // how far the new pictures have come in (near, far), how much there is of all this, leaves
uniform vec4 u_shadeBias;      // height won by looking nearer to the sun, softness of an edge: near, far
uniform vec4 u_shadeSun;       // colour of the sun, and its share of the light on level ground
uniform vec4 u_shadeSky;       // colour of the sky, and the sun's share on a wall that faces it
uniform mat4 u_shadeHills;     // the ground's own heights (hill_shade.js), as above; its last row: where they lie, steps across, how much of it
uniform vec4 u_lowSun;         // the light of a low sun, how much of the golden hour it is
uniform vec4 u_lowSky;         // the light of the sky it stands in, sine of the sun's height
float contactHit=0.;           // what the short rays of night_street_shader.js have found
vec2 shadeSeen=vec2(1.);       // sun and open sky at what the pixel shows
vec4 shadeOf=vec4(0.);         // the surface it shows (shadeFace)
bool shadePhoto=false;         // whether that is the ground, a photographed house or a crown
vec3 hillSeen=vec3(1.,0.,60.); // sun past the hills, how much squarer than level ground a slope looks at it, metres above the ground

// How far a place lies inside a picture: 0 at its rim, 1 from a tenth of its width on.
float shadeInside(vec2 p,float span){
  vec2 rim=min(p,span-p);
  return smoothstep(.015,.1,min(rim.x,rim.y)/span);
}
// Sun and sky as one picture knows them. p is the place in it, in steps, and the height.
vec2 shadeRead(mat4 ring,vec3 p,vec3 outward,vec2 span,vec2 bias,bool near){
  // A wall stands in the column of its own house: ask the ground in front of it.
  vec2 front=(ring*vec4(outward,0.)).xy;
  vec2 to=p.xy+front*span.y*1.15+vec2(1.5,0.)-.5,f=fract(to);
  ivec2 i=ivec2(to-f)+ivec2(ring[0][3],ring[1][3]);
  vec4 a=texelFetch(u_shadeField,i,0),b=texelFetch(u_shadeField,i+ivec2(1,0),0),
       c=texelFetch(u_shadeField,i+ivec2(0,1),0),e=texelFetch(u_shadeField,i+ivec2(1,1),0);
  f=f*f*(3.-2.*f);
  vec4 part=vec4((1.-f.x)*(1.-f.y),f.x*(1.-f.y),(1.-f.x)*f.y,f.x*f.y);
  float h=p.z+bias.x;
  float sun=dot(part,smoothstep(-bias.y,bias.y,h-vec4(a.r,b.r,c.r,e.r)));
  float leaves=dot(part,smoothstep(0.,3.4,vec4(a.g,b.g,c.g,e.g)-h));
  sun*=1.-u_shadeMix.w*leaves;
  if(!near)return vec2(sun,exp(-.86*clamp((dot(part,vec4(a.b,b.b,c.b,e.b))-dot(part,vec4(a.a,b.a,c.a,e.a))*p.z)/46.,0.,1.)));
  vec2 sky=vec2(ring[2][3],ring[3][3])+(p.xy+front*9.)*(${SKY_STEPS}./span.x);
  vec4 o=textureLod(u_shadeField,sky/vec2(textureSize(u_shadeField,0)),0.);
  return vec2(sun,exp(-dot(clamp((o.xz-o.yw*p.z)/vec2(13.,46.),0.,1.),vec2(.42,.72))));
}
// The surface a pixel shows, from its slope as the picture's own neighbours give it: which way it looks, and in w how much
// of a wall it is. at is its place in metres from the eye along the world's axes, d how far that is.
vec4 shadeFace(vec3 at,vec3 slope,float d){
  vec3 up=cross(u_east,u_north),view=at/d,n=slope/max(length(slope),1.e-9);
  n*=dot(n,view)>0.?-1.:1.;
  // At the outline of a house two neighbours lie far apart and make a wall that is not there, seen from its edge.
  return vec4(n,(1.-smoothstep(.3,.62,abs(dot(n,up))))*smoothstep(.05,.17,-dot(n,view)));
}
// The hills between the sun and a place, and the slope it lies on.
void seeHills(vec3 at){
  float span=u_shadeHills[2][3];
  if(u_shadeHills[3][3]<=0.)return;
  vec3 p=(u_shadeHills*vec4(at,1.)).xyz;
  vec2 rim=min(p.xy,span-p.xy);
  float part=smoothstep(1.5,18.,min(rim.x,rim.y))*u_shadeHills[3][3];
  if(part<=0.)return;
  vec3 a=textureLod(u_shadeField,(p.xy+vec2(u_shadeHills[0][3],u_shadeHills[1][3]))/vec2(textureSize(u_shadeField,0)),0.).rgb;
  hillSeen=mix(hillSeen,vec3(smoothstep(-16.,14.,p.z-a.r),a.g-u_lowSky.w,p.z-a.b),part);
}
// Looks up the sun and the sky for a pixel, once, and before anything is painted on it: whoever asks later reads the answer.
// Further down, where the surfaces hold all they know, the same lines doubled the time of the whole pass on built-in graphics.
// Nearly every pixel lies in the fine ring alone and reads one picture; two are read where the rings meet and while a new
// picture comes in for the one before. What lies past them all takes what a town has on the average: no border is seen.
// raw is the depth the pixel was drawn at. Aircraft, terminals and masts carry their own light and dark; the ground, the
// photographed houses and the trees do not, and these are what the globe's copy of the depth holds. It is what is seen where
// nothing stands before it, to four parts in a thousand and a hand's breadth: both depths run with the logarithm of the distance.
void seeShade(vec3 at,vec3 slope,float d,float raw){
  if(u_shadeMix.z<=0.&&u_lowSun.w<=0.)return;
  float kept=czm_unpackDepth(textureLod(u_groundDepth,v_textureCoordinates,0.));
  shadePhoto=kept>0.&&(kept-raw)*czm_log2FarDepthFromNearPlusOne<.0058+.29/d;
  vec4 face=shadeFace(at,slope,d),place=vec4(at,1.);
  shadeOf=face;
  // With a low sun roofs and streets lie in shade and what rises above them does not; open slopes keep it.
  vec2 town=vec2(.86,.9);
  if(u_lowSun.w>0.){
    seeHills(at);
    town.x=mix(town.x,hillSeen.x*max(mix(.40,1.,smoothstep(5.,42.,hillSeen.z)),smoothstep(.03,.12,abs(hillSeen.y))),u_lowSun.w);
    if(u_shadeMix.z<=0.){shadeSeen=mix(vec2(1.),town,u_lowSun.w);return;}
  }
  vec3 up=cross(u_east,u_north),outward=(face.xyz-up*dot(face.xyz,up))*face.w,p=(u_shadeNear*place).xyz;
  float part=shadeInside(p.xy,u_shadeSpan.x)*u_shadeMix.x,left=1.;
  vec2 all=vec2(0.);
  if(part>0.){all+=part*shadeRead(u_shadeNear,p,outward,u_shadeSpan.xy,u_shadeBias.xy,true);left-=part;}
  if(u_shadeMix.x<1.){
    p=(u_shadeNearOld*place).xyz;
    part=shadeInside(p.xy,u_shadeSpan.x)*(1.-u_shadeMix.x);
    if(part>0.){all+=part*shadeRead(u_shadeNearOld,p,outward,u_shadeSpan.xy,u_shadeBias.xy,true);left-=part;}
  }
  if(left>.004){
    float rest=left;
    p=(u_shadeFar*place).xyz;
    part=shadeInside(p.xy,u_shadeSpan.z)*u_shadeMix.y*rest;
    if(part>0.){all+=part*shadeRead(u_shadeFar,p,outward,u_shadeSpan.zw,u_shadeBias.zw,false);left-=part;}
    if(u_shadeMix.y<1.){
      p=(u_shadeFarOld*place).xyz;
      part=shadeInside(p.xy,u_shadeSpan.z)*(1.-u_shadeMix.y)*rest;
      if(part>0.){all+=part*shadeRead(u_shadeFarOld,p,outward,u_shadeSpan.zw,u_shadeBias.zw,false);left-=part;}
    }
  }
  all.x*=hillSeen.x;
  shadeSeen=mix(vec2(1.),all+left*town,u_shadeMix.z);
}
// For what the pixel shows, in eye metres at distance d: 1 in the sun, 0 behind something.
float sunShade(vec3 ec,float d){return shadeSeen.x;}
// 1 under the open sky, less between walls and under trees.
float skyShade(vec3 ec,float d){return shadeSeen.y;}

// One warm light over everything that faces a low sun, and the blue of the sky on all that does not. The photographs hold
// a noon of their own, bright roofs and black shade: a part of it is taken out first, or walls stay white in the last sun.
vec3 lowLight(vec3 color,vec4 face,vec3 view,float sun,bool photo,float wet){
  const vec3 y=vec3(.2126,.7152,.0722);
  float wall=face.w,luma=max(dot(color,y),.002),side=dot(face.xyz,u_sunDirection);
  // Level ground gets more than its share: a camera is set for it, and long shadows would not be seen on it otherwise.
  float slope=max(0.,u_lowSky.w+hillSeen.y),ground=.17*min(1.,slope*9.)+1.05*slope;
  float fall=photo?mix(ground,1.3*max(side,0.),wall):.46,open=mix(.33,.23+.05*side,wall)*mix(.62,1.,shadeSeen.y);
  float reached=smoothstep(.0,.26,fall*sun);
  // In the sun the bright west lights a place along with it, in the shade the blue east alone.
  vec3 light=u_lowSun.rgb*(fall*sun)+u_lowSky.rgb*mix(vec3(1.),vec3(1.06,1.03,.76),reached)*open;
  vec3 lit=sqrt(light*1.26);
  if(!photo)lit=mix(vec3(.88),lit,.62);
  else color*=pow(.40/max(luma,.07),.24+.08*wall);
  // What the sun does not reach loses the warmth its photograph has of noon. Level ground in the last sun gives up a part of
  // its own brown too: under a light that is orange already the winter's grass and streets would all come out as red earth.
  color=mix(color,vec3(dot(color,y)),(.34*(1.-reached)+(photo?.30*reached*(1.-wall):0.))*(1.-wet))*mix(lit,vec3(1.),wet*.62);
  if(photo&&wall>.2&&sun>.02){
    // Glass that looks at it throws the sun back, and round it the bright sky it stands in.
    float back=max(dot(reflect(view,face.xyz),u_sunDirection),0.),glass=wall*sun*(1.-smoothstep(.20,.46,luma))*smoothstep(-.05,.2,side);
    float wide=back*back*back;
    color+=vec3(1.15,.74,.36)*glass*(.16*wide*wide+1.3*pow(back,140.));
  }
  return color;
}
// The sun and the sky laid on what is seen. A photograph brings its own soft light along, so what stands in the open keeps
// about the colour it has and the shade is worked out against that. view is the way the eye looks, wet how much of what it
// sees is open water.
vec3 cityShade(vec3 color,vec3 view,float wet){
  if(u_shadeMix.z<=0.&&u_lowSun.w<=0.)return color;
  vec4 face=shadeOf;
  float wall=face.w;
  bool photo=shadePhoto;
  // The short rays are for what stands on the ground without being in the pictures of heights. On the ground itself, on crowns
  // and photographed houses they only stamp trunks and twigs one by one into the shade that is there.
  float sun=photo?shadeSeen.x:min(shadeSeen.x,1.-.85*contactHit);
  vec3 gold=u_lowSun.w>0.?lowLight(color,face,view,sun,photo,wet):color;
  if(u_lowSun.w>=.999||u_shadeMix.z<=0.)return mix(color,gold,u_lowSun.w);
  float facing=photo?mix(1.,smoothstep(-.02,.24,dot(face.xyz,u_sunDirection)),wall):1.;
  float share=mix(u_shadeSun.w,u_shadeSky.w,wall);
  vec3 sunlight=u_shadeSun.rgb*share,skylight=u_shadeSky.rgb*(1.-share);
  // Against the brightness of both together and not colour by colour: what the sun reaches takes its warmth, the rest the blue.
  vec3 lit=(sunlight*min(sun,facing)+skylight*shadeSeen.y)/dot(sunlight+skylight,vec3(.2126,.7152,.0722));
  lit=pow(max(lit,vec3(.004)),vec3(.36));
  // The photographed walls are already lit by the side they turn to the sun (PHOTO_SHADE_GLSL): the rest of it. The ground
  // in the sun lights them from below.
  if(photo)lit=mix(lit,max(lit,vec3(.77,.78,.81)),wall*(1.-facing));
  // Where the photograph holds a shadow of its own there is less left to take.
  float luma=dot(color,vec3(.2126,.7152,.0722));
  lit+=(1.-lit)*.55*(1.-smoothstep(.06,.30,luma));
  lit=mix(lit,vec3(1.),wet*.62);
  return mix(color*mix(vec3(1.),lit,u_shadeMix.z),gold,u_lowSun.w);
}
`;

// For other programs: how far the loaded city stands above a point given in eye metres. Far below nought where no house
// stands, and everywhere outside the near ring.
export const CITY_HEIGHT_GLSL = `${FIELD_GLSL}
float cityAbove(vec3 ec){
  vec3 p=(u_shadeNear*vec4(czm_inverseViewRotation*ec,1.)).xyz;
  if(u_shadeSpan.x<=0.||any(lessThan(p.xy,vec2(0.)))||any(greaterThanEqual(p.xy,vec2(u_shadeSpan.x))))return -4000.;
  return texelFetch(u_shadeField,ivec2(p.xy)+ivec2(u_shadeNear[0][3],u_shadeNear[1][3]),0).b-p.z;
}
`;

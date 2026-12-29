// The faces of a building that has only its shape and one colour a wall: the far stand-ins of the photo city
// (far_block_faces.js), the filled-in quarters (city_infill.js), the districts and the skyline.
//
// Floors, window bays, balconies, stair halls, blank gable walls with the number of the block, ribbon windows, curtain
// walls, shops with their signs, cladding, parapets and what stands on a roof, all worked out from metres along the
// wall and above its foot. Two rules hold for every line of it:
// - A pattern is built round the colour it is given. The wall between the windows is as much paler as the panes are
//   darker, so from far away the wall has the colour of the photograph it was averaged from, and the change from the
//   photo mesh to the block is a change of detail, not of colour.
// - Everything is the share of the pixel it covers, never a yes or no at its middle. A floor that shrinks below a
//   pixel turns into the mean of its wall by itself and has nothing left to shimmer with.
// Nothing depends on the time or on the camera's heading. The numbers of the faces are those of far_block_faces.js.
export const BLOCK_FACES_GLSL=`
vec3 blockNoise(vec2 cell){
  vec3 v=fract(mod(cell.xyx,4096.)*vec3(.1031,.1030,.0973));
  v+=dot(v,v.yxz+33.33);
  return fract((v.xxy+v.yxx)*v.zyx);
}
// How much of a pixel, w to either side of x, lies between a and b of every unit. True for any width.
float unitShare(float x,float w,float a,float b){
  vec2 e=vec2(x-w,x+w),i=floor(e);
  i=i*(b-a)+clamp(e-i-a,0.,b-a);
  return (i.y-i.x)/(2.*w);
}
// The same for one stretch that does not repeat.
float onceShare(float x,float w,float a,float b){return clamp((min(b,x+w)-max(a,x-w))/(2.*w),0.,1.);}
float boxShare(vec2 p,vec2 w,vec2 middle,vec2 half_){
  return onceShare(p.x,w.x,middle.x-half_.x,middle.x+half_.x)*onceShare(p.y,w.y,middle.y-half_.y,middle.y+half_.y);
}
// Three digits of five by three squares, one bit a square.
float digitShare(vec2 p,float digit){
  if(p.x<0.||p.y<0.||p.x>=3.||p.y>=5.)return 0.;
  float bits=digit<.5?31599.:digit<1.5?11415.:digit<2.5?29671.:digit<3.5?29647.:digit<4.5?23497.:digit<5.5?31183.:
      digit<6.5?31215.:digit<7.5?29257.:digit<8.5?31727.:31695.;
  float at=(4.-floor(p.y))*3.+floor(p.x);
  return mod(floor(bits/exp2(14.-at)),2.);
}
vec3 estatePaint(float n){
  return n<3.?vec3(.13,.23,.31):n<6.?vec3(.38,.20,.11):n<8.?vec3(.16,.27,.17):n<10.?vec3(.42,.31,.16):
      n<12.?vec3(.30,.10,.10):n<14.?vec3(.24,.25,.27):vec3(.10,.17,.33);
}
// Sun and dust have been at the boards over the shops of a back street.
vec3 signPaint(float n){
  return n<.20?vec3(.34,.085,.070):n<.36?vec3(.085,.145,.27):n<.47?vec3(.42,.32,.13):n<.58?vec3(.095,.20,.125):
      n<.82?vec3(.48,.47,.44):vec3(.10,.10,.11);
}
// What a window shows by day: a blind, a curtain half drawn, the sky in its glass, most of them the dark of the room.
vec3 paneTone(float r){
  return r<.12?vec3(.255,.245,.220):r<.26?vec3(.120,.110,.094):r<.42?vec3(.078,.094,.108):r<.76?vec3(.020,.023,.026):vec3(.044,.043,.040);
}
// Seen from a house or two away a window has a frame with its sashes, a rail where it reaches down to the floor, and
// lies a hand's breadth back in the wall: the lintel throws its shade on the glass. x: frame, y: shade.
// st: from corner to corner of the opening, size: metres, w: half a pixel in metres.
vec2 sashes(vec2 st,vec2 size,vec2 w,float rail){
  float n=max(1.,floor(size.x/1.05+.5)),one=size.x/n,e=.034/one;
  vec2 at=st*size;
  float bars=1.-unitShare(st.x*n,w.x/one,e,1.-e),edge=1.-onceShare(at.y,w.y,.045,size.y-.045);
  float shade=max(onceShare(size.y-at.y,w.y,.0,.24),.75*onceShare(at.x,w.x,.0,.11));
  return vec2(max(max(bars,edge),rail*onceShare(at.y,w.y,.86,.93)),shade);
}
// The walls of the fill-in reach this far into the ground, so that none hangs over a slope (FOOT_M, city_infill_mesh.js).
#define SUNK 1.6
// How high above the foot of a wall its rows of windows begin: over shops or a lobby, over the pillars a small house
// stands on with the cars beneath it, or over a plain foot.
float streetOf(float face,float chance,float height){
  return face>5.5&&face<6.5?(chance<(height>10.?6.5:2.5)?4.6:1.5):face>3.5&&face<5.5?4.6:0.;
}
float curtainPiers(float x,float w,float chance){
  float run=chance<8.?5.6:3.4;
  return chance<5.?0.:unitShare(x/run,w/run,.0,chance<8.?.16:.13);
}
// A flat roof: a pale parapet, the paint with its stains, and what stands on it.
vec3 roofFace(vec3 paint,float face,vec3 seed,vec2 at,vec2 size,vec2 w){
  vec2 inside=.5*size-abs(at);
  float rim=min(inside.x,inside.y),soft=max(w.x,w.y),small=1.-smoothstep(.35,2.4,soft);
  if(face>8.5&&face<10.5){
    vec3 c=paint*mix(.94,1.05,onceShare(at.y,w.y,0.,1e3));
    if(face>9.5){
      // Tiles: rows of shadow lines, the courses down the slope, a pale ridge.
      c*=(1.-.22*(unitShare(at.x/.30,w.x/.30,.0,.4)-.4))*(1.-.24*(unitShare(at.y/.36,w.y/.36,.0,.2)-.2));
      c=mix(c,c*1.25+.02,onceShare(abs(at.y),w.y,.0,.2)*.8);
      return c*(1.+.14*small*(blockNoise(floor(at/vec2(1.5,.72))+seed.xy*3.).x-.5));
    }
    // Folded sheet: ribs down the slope, a few clear strips for light, the two sides of a low ridge.
    float rib=unitShare(at.x/.9,w.x/.9,.0,.22),clear=unitShare(at.x/7.2+seed.x*.1,w.x/7.2,.0,.13)*step(.4,seed.y/16.);
    c*=1.-.20*(rib-.22);
    c=mix(c,c*.55+vec3(.26,.27,.27),clear*.55);
    // Rain takes the paint and the rust of the screws down the slope in streaks and leaves them dark in the gutter.
    vec3 run=blockNoise(vec2(floor(at.x/1.8),seed.x+seed.y*16.));
    float way=abs(at.y)/max(1.,.5*size.y),fine=1.-smoothstep(.25,.95,w.x);
    c=mix(c,vec3(.165,.100,.062),.34*fine*smoothstep(.7*run.y,.7*run.y+.4,way)*smoothstep(.62,.95,run.z));
    c=mix(c,.5*c+.17,.55*fine*smoothstep(.45,1.,run.x));
    c*=mix(1.10,1.,smoothstep(.1,.5+soft,rim))*(1.-.38*onceShare(.5*size.y-abs(at.y),w.y,.0,.32));
    vec2 vent=vec2((fract(at.x/9.4+.5)-.5)*9.4,abs(at.y)-.55);
    return mix(c,vec3(.46,.46,.45),small*step(9.,size.y)*step(seed.z,9.)*(1.-smoothstep(.42-soft,.42+soft,length(vent)))*.85);
  }
  vec2 blot=at/5.2+seed.xy*3.7,cell=floor(blot),f=fract(blot);f=f*f*(3.-2.*f);
  float stain=mix(mix(blockNoise(cell).x,blockNoise(cell+vec2(1.,0.)).x,f.x),mix(blockNoise(cell+vec2(0.,1.)).x,blockNoise(cell+1.).x,f.x),f.y);
  vec3 c=paint*(1.+.26*(stain-.5)*(1.-smoothstep(1.4,5.,soft)));
  float fine=1.-smoothstep(.09,.42,soft);
  if(fine>0.){
    // Coats of waterproofing worn thin where water stands and feet go, the seams of the screed below, dust at the parapet.
    vec2 q=at/.85+seed.yx*5.1,i=floor(q),g=fract(q);g=g*g*(3.-2.*g);
    float worn=mix(mix(blockNoise(i).y,blockNoise(i+vec2(1.,0.)).y,g.x),mix(blockNoise(i+vec2(0.,1.)).y,blockNoise(i+1.).y,g.x),g.y);
    float seam=max(unitShare(at.x/3.6+.5,w.x/3.6,.0,.012),unitShare(at.y/3.6+.5,w.y/3.6,.0,.012));
    c*=1.+fine*(.20*(worn-.5)*(.4+1.2*stain)-.20*seam-.22*(1.-smoothstep(.3,1.5+worn,rim))-.34*(1.-smoothstep(.22,.62,rim)));
    c=mix(c,vec3(dot(c,vec3(.33)))*.92+.02,fine*.42*smoothstep(.56,.80,worn*.5+stain*.5));
  }
  // The parapet stands a little higher than the roof: pale on top, a dark line at its foot.
  float edge=1.-smoothstep(.34-soft,.34+soft,rim),foot=onceShare(rim,soft,.34,1.0);
  c=mix(c,c*.62,foot*.75);
  c=mix(c,max(c*1.25,vec3(.40,.395,.38)),edge);
  vec3 shed=vec3(.42,.415,.40),shade=c*.42;
  float room=0.,gloom=0.,bare=step(face,8.5);
  if(size.x>2.2*size.y&&size.y>8.){
    // A lift room over every stair hall.
    float run=17.5,halls=max(1.,floor(size.x/run+.5));run=size.x/halls;
    vec2 p=vec2((fract(at.x/run+.5*halls)-.5)*run,at.y),h=vec2(3.1,min(2.6,.24*size.y));
    room=boxShare(p,w,vec2(0.),h);gloom=boxShare(p,w,vec2(.9,1.1),h+vec2(.35));
  }else if(min(size.x,size.y)>7.){
    vec2 h=min(vec2(3.2,2.5),.22*size)*(size.x*size.y>900.?1.7:1.),m=(blockNoise(seed.xy+7.).xy-.5)*(size-2.*h-3.);
    room=boxShare(at,w,m,h);gloom=boxShare(at,w,m+vec2(.8,1.),h+vec2(.3));
    if(small*bare>0.){
      // A water tank and a row of outdoor units. An open roof has them in the round.
      vec2 tank=(blockNoise(seed.yx+19.).xy-.5)*(size-5.);
      float round_=1.-smoothstep(1.05-soft,1.05+soft,length(at-tank)),behind=1.-smoothstep(1.15-soft,1.25+soft,length(at-tank-vec2(.55,.75)));
      vec3 tone=seed.z<4.?vec3(.40,.30,.10):seed.z<8.?vec3(.10,.18,.33):vec3(.46,.46,.44);
      c=mix(c*(1.-.45*behind*small*step(size.x*size.y,900.)),tone,.88*round_*small*step(size.x*size.y,900.));
      vec2 row=at-(blockNoise(seed.zx+31.).xy-.5)*(size-6.);
      float units=unitShare(row.x/1.5,w.x/1.5,.12,.82)*onceShare(row.x,w.x,-3.,3.)*onceShare(row.y,w.y,-.45,.45);
      c=mix(c,vec3(.56,.56,.55),units*small*.9);
    }
  }
  // Where the rooms on a roof stand there in the round they need no picture of themselves.
  c=mix(c,shade,gloom*(1.-room)*.8*bare);
  return mix(c,shed,room*.85*bare);
}
// The colour of a surface of this kind at a place on it, and how much of the pixel is glass (w).
// at: metres along the wall and above its foot (a roof: from its middle, along the building and across), size: metres,
// seed: 0..15 three times, px: the metres a pixel covers in both directions.
vec4 blockFace(vec3 paint,float face,vec3 seed,vec2 at,vec2 size,vec2 px){
  vec2 w=max(px*.62,vec2(.004));
  if(face>7.5&&abs(face-11.)>.5)return vec4(roofFace(paint,face,seed,at,size,w),0.);
  // A sample at the rim of a wall is reckoned a little beyond it.
  at=clamp(at,vec2(0.),size-.004);
  float near=1.-smoothstep(.45,1.7,max(px.x,px.y)),top=size.y-at.y;
  float light=dot(paint,vec3(.2126,.7152,.0722));
  if(face>10.5)return vec4(paint,0.);
  const vec3 dusk=vec3(.050,.060,.070);
  vec3 pane=dusk,wall=paint,extra=vec3(0.);
  float share=0.,cover=0.,add=0.,bay=1.,column=0.,dressed=1.,cover_=1.;
  vec4 hole=vec4(0.,1.,0.,1.);
  // The last metre of a wall is its parapet, the first floor of a shop or an office is higher than the others.
  bool home=face<3.5;
  float street=streetOf(face,seed.x,size.y);
  float body=max(1.,size.y-1.-street),storey=home?2.85:face<5.5?3.9:3.1;
  float floors=max(1.,floor(body/storey+.5));storey=body/floors;
  float y=(at.y-street)/storey,wy=w.y/storey,inBody=onceShare(at.y,w.y,street,size.y-1.);
  if(face<.5){
    // The sunny side of a slab: glazed balconies from pier to pier over a pale slab edge and railing.
    float bays=max(1.,floor(size.x/4.1+.5)),x=at.x/size.x*bays,wx=w.x/size.x*bays;
    float gap=unitShare(x*.25+.5,wx*.25,.0,.085);
    float glazed=unitShare(x,wx,.035,.965)*(1.-unitShare(x*.5,wx*.5,.0,.055))*(1.-gap);
    cover=glazed*unitShare(y,wy,.33,.93);share=.93*.945*.915*.60;
    hole=vec4(.035,.965,.33,.93);bay=size.x/bays;column=x;
    // Every fourth bay a deep joint from the ground to the roof: what is left of a slab a few kilometres away.
    wall*=(1.-.62*gap)*1.05;
    // The railing's shadow gap, and outdoor units hung in front of some of them.
    add=glazed*unitShare(y,wy,.93,1.)*.55;
    if(near>0.){
      vec3 room=blockNoise(vec2(floor(x),floor(y))+seed.xy*17.);
      pane=mix(pane,paneTone(room.x),near*.8);
      // A grey case with the round grille of its fan, not a white plate on the wall.
      vec2 u=vec2(fract(x)*4.1,fract(y)*storey)-vec2(.6+2.6*room.y,.62);
      float unit_=boxShare(u,w,vec2(0.),vec2(.42,.30)),fan=1.-smoothstep(.20-w.x,.20+w.x,length(u-vec2(-.1,0.)));
      extra=(vec3(.47)-vec3(.31)*fan-wall)*unit_*near*step(room.z,.26);
      wall*=1.-.10*near*unitShare(at.x/.13,w.x/.13,.0,.4)*unitShare(y,wy,.10,.31);
    }
  }else if(face<1.5){
    // Its back: small windows, and a stair hall every other flat with a window at each landing.
    float bays=max(1.,floor(size.x/3.5+.5)),x=at.x/size.x*bays,wx=w.x/size.x*bays;
    float hall=unitShare(x*.2+.2,wx*.2,.0,.2),landing=unitShare(y+.5,wy,.30,.72)*unitShare(x,wx,.25,.75);
    cover=mix(unitShare(x,wx,.22,.76)*unitShare(y,wy,.40,.86),landing,hall);share=.8*.54*.46+.2*.42*.5;
    hole=vec4(.22,.76,.40,.86);bay=size.x/bays;column=x;dressed*=1.-hall;
    if(near>0.)pane=mix(pane,paneTone(blockNoise(vec2(floor(x),floor(y))+seed.xy*11.).x),near*.7);
    wall*=1.+.26*(hall-.2);
  }else if(face<2.5){
    // The gable end: painted, with the estate's colour, the joints of the floors and the number near the top.
    float joint=unitShare(y,wy,.0,.045);
    wall*=1.-.22*(joint-.045)*(1.-smoothstep(.4,1.5,px.y));
    vec3 tone=estatePaint(seed.y)*(.6+1.6*light);
    float band=seed.y<5.?onceShare(at.x,w.x,.0,.22*size.x):seed.y<10.?onceShare(at.x,w.x,.38*size.x,.62*size.x):
        onceShare(at.x,w.x,.0,size.x)*onceShare(top,w.y,1.4,4.2);
    float low=seed.z<9.?onceShare(at.y,w.y,.0,3.*storey):0.;
    wall=mix(wall*1.06,tone,.72*max(band,.55*low));
    if(size.y>24.&&size.x>7.&&px.y<2.6){
      float s=clamp(size.x*.075,.62,1.05);vec2 p=vec2(at.x-.5*size.x+5.5*s,at.y-size.y+5.2+8.*s)/s;
      float n=101.+seed.z+seed.x,slot=floor(p.x/4.);
      if(slot>=0.&&slot<3.){
        float digit=slot<.5?floor(n/100.):slot<1.5?mod(floor(n/10.),10.):mod(n,10.);
        wall=mix(wall,tone*.55,digitShare(vec2(p.x-slot*4.,p.y),digit)*(1.-smoothstep(.55,1.5,px.y/s)));
      }
    }
  }else if(face<3.5){
    // A tower of flats: glass and wall in upright bands, the corners glazed.
    float bays=max(2.,floor(size.x/3.7+.5)),x=at.x/size.x*bays,wx=w.x/size.x*bays;
    // One estate has its windows between piers, the next in glazed strips from the ground to the crown, a third in long
    // rows. A joint in every third bay, a darker crown, the lowest floors in stone.
    float style=mod(seed.y,3.),strip=unitShare(x*(1./3.)+floor(seed.x/6.)/3.,wx*(1./3.),.0,.36),joint=unitShare(x*(1./3.)+.5,wx*(1./3.),.0,.07);
    float open=style<1.?mix(unitShare(x,wx,.15,.85),unitShare(x,wx,.03,.97),strip):style<2.?mix(unitShare(x,wx,.26,.74),1.,strip):unitShare(x,wx,.06,.94);
    float rows=style>.5&&style<1.5?mix(unitShare(y,wy,.34,.90),unitShare(y,wy,.12,.96),strip):unitShare(y,wy,.32,.92);
    cover=open*rows*(1.-joint);share=style<1.?.45:style<2.?.47:.50;
    hole=style<1.?vec4(mix(vec2(.15,.85),vec2(.03,.97),step(.5,strip)),.32,.92):style<2.?vec4(mix(vec2(.26,.74),vec2(0.,1.),step(.5,strip)),mix(vec2(.34,.90),vec2(.12,.96),step(.5,strip))):vec4(.06,.94,.32,.92);
    bay=size.x/bays;column=x;
    vec3 tone=mix(wall,estatePaint(seed.y)*(.6+1.7*light),.5);
    wall=mix(wall,tone,strip*(style<2.?.55:.15));
    wall=mix(wall,tone*.8,max(onceShare(top,w.y,.0,6.5)*step(9.,seed.x),onceShare(at.y,w.y,.0,8.6)*.8));
    wall*=(1.-.55*joint)*1.03;
    if(near>0.)pane=mix(pane,paneTone(blockNoise(vec2(floor(x),floor(y))+seed.xy*17.).x),near*.7);
  }else if(face<4.5){
    // A curtain wall. The colour is the glass itself, the slab edges are a little paler and the frames thin.
    float x=at.x/1.5,wx=w.x/1.5;
    float frame=1.-unitShare(x,wx,.045,.955),edge=1.-unitShare(y,wy,.20,.985);
    float line=max(frame*.8,edge);
    vec3 tone=paint*(1.+.30*(blockNoise(vec2(floor(at.x/6.)+seed.x*9.,floor(y/3.)+seed.y*5.)).x-.5)*(1.-smoothstep(1.,4.5,max(px.x,px.y))));
    // The higher a pane, the more of the bright sky it has in it. Spandrels are paler than the glass.
    tone*=mix(.80,1.32,at.y/size.y);
    vec3 c=mix(tone*.88,min(tone*1.75+.03,vec3(.6)),line);
    float fine=1.-smoothstep(.02,.09,max(w.x,w.y));
    if(fine>0.){
      // From across the street: panes that do not hang quite alike, blinds let down to different heights, the lit
      // ceiling behind them, gaskets beside the frames, the joints of the panels between the storeys.
      vec3 room=blockNoise(vec2(floor(x),floor(y))+seed.xy*9.);
      float up_=fract(y),blind=step(room.y,.42)*onceShare(up_,wy,.96-.62*fract(room.z*3.),.985);
      float ceiling=onceShare(up_,wy,.80,.96)*(1.-blind)*step(.35,room.x),gasket=unitShare(x,wx,.045,.066)+unitShare(x,wx,.934,.955);
      c=mix(c,c*(.72+.56*room.x)+ceiling*vec3(.055,.052,.044)*(.5+unitShare(at.x/.75,w.x/.75,.25,.75)),fine*(1.-line));
      c=mix(c,vec3(.27,.265,.25)*(.8+.4*room.z)*(1.-.18*unitShare(at.y/.055,w.y/.055,.0,.35)),fine*blind*(1.-line)*.6);
      c*=1.-fine*(.45*gasket*(1.-edge)+.35*edge*(onceShare(up_,wy,.19,.205)+onceShare(up_,wy,.985,1.)));
    }
    float plant=onceShare(top,w.y,1.,4.4)*step(40.,size.y),lobby=onceShare(at.y,w.y,.0,street);
    c=mix(c,paint*.62*(1.-.35*unitShare(at.y/.5,w.y/.5,.0,.5)),plant*.8);
    c=mix(c,vec3(.05,.055,.06)+paint*.25,lobby*.8);
    // Two in three have pale piers from the lobby to the crown.
    float pier=curtainPiers(at.x,w.x,seed.y);
    c=mix(c,vec3(.33,.325,.305)*(.8+.03*seed.x),pier);
    c=mix(c,max(paint*1.2,vec3(.30)),onceShare(top,w.y,.0,1.));
    return vec4(c,.86*(1.-line*.75)*(1.-.8*plant)*(1.-pier));
  }else if(face<5.5){
    // Stone or concrete with ribbon windows between columns.
    float x=at.x/7.8,wx=w.x/7.8,punched=step(8.,seed.x);
    float open=mix(unitShare(x,wx,.05,.95),unitShare(x*4.,wx*4.,.18,.82),punched);
    hole=vec4(.05,.95,.30,.84);bay=7.8;column=x;
    if(punched>.5){hole.xy=vec2(.18,.82);bay=1.95;column=x*4.;}
    cover=open*unitShare(y,wy,.30,.84);share=mix(.90,.64,punched)*.54;
    if(near>0.)pane=mix(pane,paneTone(.12+.88*blockNoise(vec2(floor(x*4.),floor(y))+seed.xy*13.).x),near*.6);
  }else if(face<6.5){
    // Houses and small shop buildings.
    float bays=max(1.,floor(size.x/3.3+.5)),x=at.x/size.x*bays,wx=w.x/size.x*bays;
    float wide=step(12.,seed.y);
    hole=vec4(mix(.27,.12,wide),mix(.73,.88,wide),.34,.84);bay=size.x/bays;column=x;share=mix(.46,.76,wide)*.50;
    if(near>0.){
      // A living room, a bedroom, a kitchen, a stair: every column of windows has a width and a sill of its own.
      float use=blockNoise(vec2(floor(x)+seed.y*7.,seed.x*13.+seed.z)).x;
      hole=mix(hole,use<.30?vec4(.13,.87,.30,.87):use<.70?vec4(.27,.70,.37,.85):use<.88?vec4(.34,.62,.54,.83):vec4(.45,.55,.30,.92),near*(1.-wide));
      cover=unitShare(x,wx,hole.x,hole.y);
      pane=mix(pane,paneTone(blockNoise(vec2(floor(x),floor(y))+seed.xy*17.).x),near*.85);
      // A pale frame with its bar, the line of every floor, and what the rain has washed down from the sills.
      float under=unitShare(y,wy,.0,hole.z),bar=.5*(hole.x+hole.y);
      extra=(.20*wall+.09)*near*clamp(unitShare(x,wx,hole.x-.022,hole.y+.022)*unitShare(y,wy,hole.z-.022,hole.w+.022)
          -cover*unitShare(y,wy,hole.z,hole.w)*(1.-unitShare(x,wx,bar-.012,bar+.012)),0.,1.);
      vec3 run=blockNoise(vec2(floor(at.x*2.3),seed.z+seed.x*16.));
      under*=clamp(fract(y)/hole.z,0.,1.);
      wall*=(1.-near*(.13*under*cover+.15*under*smoothstep(.45,1.,run.y)*(1.-smoothstep(.10,.30,w.x))+.12*unitShare(y,wy,.0,.045)))*
          (1.-.09*near*unitShare(at.y/.21,w.y/.21,.0,.16)*step(seed.z,7.));
    }
    cover=unitShare(x,wx,hole.x,hole.y)*unitShare(y,wy,hole.z,hole.w);
  }else{
    // Sheds and halls: folded cladding on a concrete foot, a strip of light under the eaves, gates.
    float rib=unitShare(at.x/.62,w.x/.62,.0,.34);
    vec3 run=blockNoise(vec2(floor(at.x/1.24),seed.x+seed.z*16.));
    wall*=(1.-.13*(rib-.34))*(1.-.26*(1.-smoothstep(.20,.70,w.x))*smoothstep(.45,1.,run.x)*(1.-smoothstep(.0,2.5+7.*run.y,top)));
    float strip=onceShare(top,w.y,1.3,2.5)*unitShare(at.x/5.,w.x/5.,.04,.96)*step(5.,size.y);
    float gates=max(1.,floor(size.x/24.)),g=at.x/size.x*gates,wg=w.x/size.x*gates;
    float lift=min(6.,size.y*.66),gate=unitShare(g,wg,.5-2.4*gates/size.x,.5+2.4*gates/size.x)*onceShare(at.y,w.y,.0,lift)*step(12.,size.x);
    float hood=unitShare(g,wg,.5-3.2*gates/size.x,.5+3.2*gates/size.x)*step(12.,size.x);
    float foot=onceShare(at.y,w.y,.0,2.6);
    vec3 c=mix(wall,vec3(.24,.235,.225),foot*.8);
    c=mix(c,mix(vec3(.16,.21,.28),vec3(.33,.33,.33),step(8.,seed.x))*(1.-.2*unitShare(at.y/.4,w.y/.4,.0,.2)),gate*.85);
    // A sheet roof over the gate and its shade, panes grey with dust.
    c=mix(c,c*.40,hood*onceShare(at.y,w.y,lift-.9,lift));
    c=mix(c,vec3(.38,.38,.37),hood*onceShare(at.y,w.y,lift,lift+.28));
    c=mix(c,mix(vec3(.105,.120,.130),mix(vec3(.050,.058,.064),vec3(.20,.205,.195),run.z),near),strip*.75);
    c=mix(c,c*1.18,onceShare(top,w.y,.0,.35));
    return vec4(c,strip*.7);
  }
  // Paler walls round darker panes, so that both together are the colour of the photograph.
  float close=1.-smoothstep(.055,.17,max(w.x,w.y)),frame=0.;
  if(close*dressed>0.){
    close*=dressed;
    vec2 st=(vec2(fract(column),fract(y))-hole.xz)/(hole.yw-hole.xz),open_=(hole.yw-hole.xz)*vec2(bay,storey);
    vec2 dress=sashes(st,open_,w,home&&face!=1.?1.:0.);
    vec3 room=blockNoise(vec2(floor(column),floor(y))+seed.yz*23.);
    frame=dress.x*close;
    // Light falls into the lower part of a room, the upper part of a pane has the sky in it.
    pane*=mix(1.,(.62+.62*clamp(st.y,0.,1.))*(1.-.62*dress.y),close);
    if(face>5.5){
      // Pipes for rain and gas run down the wall beside the windows, an outdoor unit hangs here and there.
      float run=9.3+seed.z*.4,p=at.x/run+seed.x*.063,pipe=unitShare(p,w.x/run,.0,.095/run),lee=unitShare(p,w.x/run,.095/run,.21/run);
      wall=mix(wall,seed.y<6.?vec3(.40,.35,.20):wall*.55+.05,pipe*close*(1.-cover));wall*=1.-.35*lee*close;
      vec2 u=vec2(fract(column)*bay,fract(y)*storey)-vec2(.5*bay+(room.y-.5)*.6,.42);
      float unit_=boxShare(u,w,vec2(0.),vec2(.40,.27))*step(room.z,.17);
      float fan=1.-smoothstep(.19-w.x,.19+w.x,length(u-vec2(-.1,0.)));
      extra+=(vec3(.42)-vec3(.30)*fan-wall)*unit_*close*(1.-cover);
      wall*=1.-.4*close*boxShare(u,w,vec2(.05,-.33),vec2(.42,.08))*step(room.z,.17);
    }
    // No two panes hang alike: one has the bright sky, the next the house opposite.
    cover_=mix(1.,.45+1.1*room.x,close);
  }
  vec3 deep=min(pane,paint*.62);
  float body_=inBody;
  wall=max(paint*.80,clamp((wall-min(dusk,paint*.62)*share)/(1.-share),0.,.86));
  wall*=1.+.05*near*(blockNoise(floor(at*vec2(.7,.22))+seed.xy*7.).x-.5);
  float grain=1.-smoothstep(.012,.05,max(w.x,w.y));
  if(grain>0.){
    // Within a few steps: the slabs of a stone front, brick, or plaster with its patches.
    vec2 slab=face<5.5?vec2(1.2,.6):vec2(.24,.075),q=at/slab,e=w/slab;q.x+=.5*step(5.5,face)*mod(floor(q.y),2.);
    float brick=face>5.5&&paint.r>paint.b*1.5?1.:face<5.5&&face>4.5?1.:0.;
    float joint=max(unitShare(q.x,e.x,.0,.012/slab.x),unitShare(q.y,e.y,.0,.012/slab.y));
    float blot=blockNoise(floor(q)+seed.xy*3.).y,rough=blockNoise(floor(at/.035)).z;
    wall*=1.+grain*(brick*(.16*(blot-.5)-.22*joint)+.05*(rough-.5));
  }
  vec3 c=mix(wall,deep*(1.+.6*add),cover*body_);
  c=mix(c,wall*.60,add*body_*.5);
  // White and silver frames on flats, bronze and white on houses.
  c=mix(c,home||seed.x>5.?vec3(.40,.40,.385):vec3(.105,.080,.062),frame*cover*body_*.88);
  c+=extra*body_;
  // Parapet with its coping line.
  float cap=onceShare(top,w.y,.0,1.);
  c=mix(c,wall*(1.04-.35*onceShare(top,w.y,.86,1.02)),cap);
  float glass=cover*body_*(1.-frame)*cover_;
  // Rain washes the dust of the coping down the wall.
  if(near>0.)c*=1.-near*.15*(1.-cover)*smoothstep(.40,1.,blockNoise(vec2(floor(at.x*1.7),seed.x+seed.y*16.)).y)*(1.-smoothstep(.12,.40,w.x))*(1.-smoothstep(1.,1.6+5.*seed.z/16.,top));
  if(street>2.){
    // The street front: a dark hall of cars between pillars, shop windows under a few boards, or a glazed entrance.
    float front=onceShare(at.y,w.y,.0,street),units=max(1.,floor(size.x/5.+.5)),u=at.x/size.x*units,wu=w.x/size.x*units;
    vec3 pick=blockNoise(vec2(floor(u),seed.x+seed.y*16.));
    float glazing=unitShare(u,wu,.05,.95)*onceShare(at.y,w.y,.25,street*.72);
    vec3 shop=mix(wall*.62,vec3(.045,.050,.055),glazing);
    if(face>5.5){
      if(seed.x>2.5){
        glazing=unitShare(u,wu,.08,.92)*onceShare(at.y,w.y,.0,street-.5);
        // Deep under the house it is dark, the floor before the cars still has light, and the ceiling has a lamp.
        vec3 hall=mix(vec3(.085,.083,.078),vec3(.020,.021,.022),smoothstep(.0,.55,at.y-SUNK));
        if(near>0.){
          vec2 car=vec2((fract(u)-.5)*size.x/units+(pick.y-.5)*.5,at.y-SUNK);
          float body_c=onceShare(car.x,w.x,-.92,.92)*onceShare(car.y,w.y,.22,.88),cabin=onceShare(car.x,w.x,-.72+.12*(car.y-.9),.72-.12*(car.y-.9))*onceShare(car.y,w.y,.88,1.42);
          vec3 coat=pick.x<.34?vec3(.26,.26,.255):pick.x<.60?vec3(.045,.047,.052):pick.x<.84?vec3(.13,.135,.14):vec3(.05,.075,.14);
          float lamps=onceShare(abs(car.x),w.x,.58,.84)*onceShare(car.y,w.y,.62,.76),plate=onceShare(car.x,w.x,-.24,.24)*onceShare(car.y,w.y,.42,.54);
          coat=mix(mix(coat,vec3(.33),lamps*.7),vec3(.36),plate*.7);
          hall=mix(hall,mix(mix(hall,vec3(.040,.047,.052),cabin),coat*.7,body_c),near*step(pick.z,.72));
        }
        shop=mix(wall*.80,hall,glazing);glazing=0.;
      }else{
        float from=.07+.22*pick.z,to=from+.26+.40*fract(pick.x*7.);
        float board=.85*step(.22,pick.y)*(1.-smoothstep(1.2,4.,px.x)),fine=1.-smoothstep(.05,.16,max(w.x,w.y));
        // Seen from across the street the board runs from pillar to pillar and has lettering, and the shop below it a door,
        // frames, a sill and what is stuck on the panes.
        from=mix(from,.03,fine);to=mix(to,.97,fine);
        vec2 on=vec2(fract(u)*size.x/units,at.y);
        float low=street*.77,high=street*(.88+.09*pick.z);
        vec3 paint_=signPaint(pick.x);
        if(fine>0.){
          float one=high-low-.22;vec2 g=vec2((on.x-.55-pick.z)/one,(on.y-low-.11)/one),gl=floor(g*vec2(5.,5.));
          float letters=step(0.,g.x)*step(g.x,3.+3.*pick.y)*step(0.,g.y)*step(g.y,1.)*step(.8,5.-mod(gl.x,5.))*step(.42,blockNoise(gl+pick.xy*40.).x)*step(mod(gl.x,5.),3.5);
          paint_=mix(paint_,dot(paint_,vec3(.33))>.25?vec3(.10,.07,.07):vec3(.50,.49,.45),letters*fine);
          float leaves=1.-unitShare(on.x/1.25,w.x/1.25,.035,.965),sill=onceShare(at.y,w.y,.25,SUNK+.22);
          float poster=step(.62,blockNoise(vec2(floor(on.x/.62),floor((at.y-SUNK)/.8))+pick.yz*31.).x)*onceShare(at.y,w.y,SUNK+.4,SUNK+1.55)*unitShare(on.x/.62,w.x/.62,.12,.88);
          vec3 inside_=mix(vec3(.030,.031,.032),vec3(.105,.095,.078),smoothstep(1.8,3.2,at.y)*pick.z);
          inside_=mix(inside_,signPaint(fract(pick.y*7.+floor(on.x/.62)*.31))*.8+.05,poster*.75);
          inside_=mix(inside_,vec3(.17,.165,.155),clamp(leaves+sill,0.,1.)*.9);
          shop=mix(shop,mix(wall*.62,inside_,glazing),fine);
          glazing*=1.-fine*clamp(leaves+sill+.8*poster,0.,1.);
          // An awning's shade on the panes, or none.
          shop*=1.-.45*fine*onceShare(at.y,w.y,low-.45,low);
        }
        shop=mix(shop,paint_,board*unitShare(u,wu,from,to)*onceShare(at.y,w.y,low,high));
      }
    }
    c=mix(c,shop,front);glass=mix(glass,glazing,front);
  }
  return vec4(c,glass);
}
// The same surface from where a floor and a bay are thinner than a pixel: every pattern of blockFace has turned into its
// mean there, and what is left are the joints, the stair halls, the painted gable, the street front and the edge of a
// roof. Most of a city's pixels are this far away, and most of its triangles are no larger than one.
vec4 farFace(vec3 paint,float face,vec3 seed,vec2 at,vec2 size,vec2 px){
  vec2 w=max(px*.62,vec2(.004));
  if(face>7.5){
    if(face>8.5&&face<11.5)return vec4(paint,0.);
    vec2 inside=.5*size-abs(at);
    float soft=max(w.x,w.y),edge=1.-smoothstep(.34-soft,.34+soft,min(inside.x,inside.y));
    return vec4(mix(paint*.985,max(paint*1.25,vec3(.40,.395,.38)),edge),0.);
  }
  float glass=face<.5?.475:face<1.5?.24:face<2.5?0.:face<3.5?.47:face<4.5?.60:face<5.5?.42:face<6.5?.26:.02,period=0.,part=0.,depth=0.;
  if(face<.5){period=16.4;part=.085;depth=.62;}
  else if(face<1.5){period=17.5;part=.2;depth=-.26;}
  else if(face>2.5&&face<3.5){period=11.1;part=.07;depth=.55;}
  vec3 c=paint;
  if(period>0.){
    float turns=max(1.,floor(size.x/period+.5));
    c*=1.-depth*(unitShare(at.x/size.x*turns+.5,w.x/size.x*turns,.0,part)-part);
  }else if(face<2.5){
    float band=seed.y<5.?onceShare(at.x,w.x,.0,.22*size.x):seed.y<10.?onceShare(at.x,w.x,.38*size.x,.62*size.x):0.;
    c=mix(c*1.04,estatePaint(seed.y)*(.6+1.6*dot(paint,vec3(.2126,.7152,.0722))),.72*band);
  }
  if(face>3.5&&face<4.5){
    float pier=curtainPiers(at.x,w.x,seed.y);
    c=mix(c*mix(.80,1.32,at.y/size.y)*1.05,vec3(.33,.325,.305)*(.8+.03*seed.x),pier);glass*=1.-pier;
  }
  float street=face>6.5?2.6:streetOf(face,seed.x,size.y);
  if(street>0.)c*=1.-(street>2.?.46:.20)*onceShare(at.y,w.y,.0,street);
  return vec4(c,glass);
}
vec4 blockSurface(vec3 paint,float face,vec3 seed,vec2 at,vec2 size,vec2 px){
  float coarse=max(px.x,px.y);
  // Splashed at its foot and in the shade of whatever stands before it, a wall is darkest where it meets the ground.
  if(face<7.5)paint*=1.-.26*(1.-smoothstep(1.2-px.y,6.5+px.y,at.y));
  if(coarse>3.3)return farFace(paint,face,seed,at,size,px);
  vec4 surface=blockFace(paint,face,seed,at,size,px);
  if(coarse>2.5)surface=mix(surface,farFace(paint,face,seed,at,size,px),smoothstep(2.5,3.3,coarse));
  return surface;
}
// The same windows as a grid of panes, for the lamps behind them at night.
vec2 blockPanes(float face,vec3 seed,vec2 at,vec2 size){
  if(face>7.5)return vec2(0.);
  float street=streetOf(face,seed.x,size.y),storey=face<3.5?2.85:face<5.5?3.9:3.1;
  float body=max(1.,size.y-1.-street),floors=max(1.,floor(body/storey+.5));
  float bay=face<.5?4.1:face<1.5?3.5:face<2.5?3.:face<3.5?3.7:3.3,bays=max(1.,floor(size.x/bay+.5));
  return vec2(at.x/size.x*bays*2.,(at.y-street)/body*floors);
}
`;

// Paint and face for a building of which only the size is known, and whether people live or work in it: the districts
// (district_silhouettes.js) and the skyline (skyline_shader.js). Mean colours of whole walls, windows included, read off
// the photo city by area: white, ivory, pale grey and beige homes, a brick one now and then, stone, bronze and blue-green
// offices.
export const BLOCK_PAINT_GLSL=`
vec3 homePaint(float r){
  return r<.28?vec3(.475,.460,.415):r<.52?vec3(.490,.450,.365):r<.66?vec3(.405,.405,.385):r<.82?vec3(.400,.340,.250):r<.91?vec3(.540,.535,.505):vec3(.250,.160,.115);
}
vec3 officePaint(float r){
  return r<.24?vec3(.350,.350,.335):r<.46?vec3(.420,.380,.300):r<.60?vec3(.220,.230,.235):r<.75?vec3(.460,.450,.410):r<.87?vec3(.190,.245,.270):vec3(.165,.120,.092);
}
vec3 glassPaint(float r){return r<.38?vec3(.070,.115,.145):r<.66?vec3(.100,.135,.145):r<.86?vec3(.048,.068,.095):vec3(.115,.120,.115);}
vec3 roofPaint(float r){return r<.40?vec3(.105,.215,.140):r<.78?vec3(.265,.270,.270):vec3(.41,.40,.38);}
`;

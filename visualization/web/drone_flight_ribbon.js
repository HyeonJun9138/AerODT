import * as T from 'three';
import {flightDisplacement} from './drone_inertial_navigation.js';

// The marks that say where the aircraft is and where it is going on the reality view's map: the path ahead of it,
// the path behind it, the point on the ground under it and the line down to that point. They are drawn soft: a
// path that swells from the aircraft and thins to its end with feathered edges and a bead at every second, a ring
// with a glow under the aircraft and a faint beam the way its nose points in place of a pointer, hairlines that
// fade. Nothing in them moves by itself; what moves is the flight.
//
// Each mark is dressed for what it lies on (setTheme: the map by day `light` or by night `dark`, or a photograph of
// the scene `photo`, where it is brighter and carries a soft shade so that it reads on light ground and on dark)
// and for how far off it is seen (setSize: 1 is its size in metres; seen from further off it is drawn larger, so
// that it stays as wide on the screen).
const rows=72,horizon=3;
// Half the width of the path's body, of the strip it is drawn in (room for the beads) and of a bead, in metres.
const bodyHalf=.3,reach=.66,beadRadius=.33,beads=6;
const mapSurface=.105;
// How long the path takes to follow a new forecast (a stick moved, a command changed): it bends over, it does not jump.
const settle_s=.08;
// The flown path behind the aircraft: this many metres of it, in this many pieces.
const trailMetres=45,trailPieces=60,trailHalfWidth=.13;

const palettes={
  light:{stroke:0x20768a,core:0x4fb3c6,pip:0xfbfdfd,warning:0xc0392b,warningCore:0xe8705f,line:0x1c6f84,glow:0x3f9db1,flown:0x17566a,shade:0},
  dark:{stroke:0x77c9d4,core:0xc7f1f5,pip:0xffffff,warning:0xff7d6b,warningCore:0xffc2b8,line:0x9fe2ea,glow:0x6fc3cf,flown:0xbfe9ee,shade:0},
  photo:{stroke:0x5fd0e0,core:0xdcf8fb,pip:0xffffff,warning:0xff6b57,warningCore:0xffcdc5,line:0xe2f9fc,glow:0x7fd6e2,flown:0xd6f4f8,shade:.42}
};
const palette=ground=>palettes[ground]??palettes.light;
// The shade under a mark on a photograph.
const shadeColour='vec3(.02,.07,.09)';
const glsl=value=>value.toFixed(3);

const pathVertex=`
  attribute float along;
  attribute float girth;
  varying float side;
  varying float run;
  varying float body;
  void main(){
    side=uv.x;run=along;body=girth;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);
  }`;

const pathFragment=`
  varying float side;
  varying float run;
  varying float body;
  uniform float metres;
  uniform float stop;
  uniform float size;
  uniform float shade;
  uniform vec3 stroke,core,pip;
  uniform float beadsAt[${beads}];
  void main(){
    float across=abs(side)*${glsl(reach)}*size;
    // The body is full along its middle and feathered to its edge.
    float edge=1.0-smoothstep(body*.42,body,across);
    float middle=1.0-smoothstep(0.0,body*.62,across);
    // It comes up a little way from the aircraft and thins out towards its end.
    float near=smoothstep(.6*size,2.0*size,run);
    float far=mix(.94,.46,clamp(run/max(metres,1.0),0.0,1.0));
    float alpha=edge*near*far;
    vec3 colour=mix(stroke,core,middle*.5);
    // A bead at every second of the way.
    float bead=0.0,halo=0.0;
    for(int i=0;i<${beads};i++){
      float at=beadsAt[i];
      if(at>0.0){
        float r=length(vec2(run-at,across))/size;
        bead=max(bead,1.0-smoothstep(${glsl(beadRadius*.7)},${glsl(beadRadius)},r));
        halo=max(halo,1.0-smoothstep(${glsl(beadRadius*.9)},${glsl(beadRadius*1.7)},r));
      }
    }
    // On a photograph: a soft shade under the body and round the beads.
    float under=max(1.0-smoothstep(body*.6,body*1.9,across),halo)*near*shade*(1.0-alpha);
    colour=(colour*alpha+${shadeColour}*under)/max(alpha+under,.0001);
    alpha+=under;
    colour=mix(colour,pip,bead);
    alpha=max(alpha,bead*near*.96);
    // Where the way ends at a building: a ring round its end.
    if(stop>0.0){
      float r=length(vec2(run-stop,across))/size;
      float ring=smoothstep(.36,.44,r)*(1.0-smoothstep(.56,.64,r));
      colour=mix(colour,pip,ring);
      alpha=max(alpha,ring*.96);
    }
    gl_FragColor=vec4(colour,alpha);
    #include <colorspace_fragment>
  }`;

// Where a path through `points` at the times `seconds` is at `time`, as a smooth curve through them.
function along(points,seconds,time,out){
  let k=1;
  while(k<points.length-1&&seconds[k]<time)k++;
  const a=points[k-1],b=points[k],before=k>=2?points[k-2]:null,after=k+1<points.length?points[k+1]:null;
  const span=seconds[k]-seconds[k-1],t=span>0?Math.min(1,Math.max(0,(time-seconds[k-1])/span)):0,t2=t*t,t3=t2*t;
  for(let axis=0;axis<3;axis++){
    // Catmull-Rom: through a and b, leaving each the way its neighbours lie. At the ends the missing neighbour is
    // taken on the line through the last two points, so that a straight way stays straight to its ends.
    const p0=before?before[axis]:2*a[axis]-b[axis],p3=after?after[axis]:2*b[axis]-a[axis];
    out[axis]=.5*(2*a[axis]+(b[axis]-p0)*t+(2*p0-5*a[axis]+4*b[axis]-p3)*t2+(3*a[axis]-p0-3*b[axis]+p3)*t3);
  }
  return out;
}

// Where the aircraft is going.
export class FlightRibbon extends T.Group {
  constructor(){
    super();
    const geometry=new T.BufferGeometry(),index=[],uv=[];
    this.strip=new T.Float32BufferAttribute(new Float32Array((rows+1)*6),3).setUsage(T.DynamicDrawUsage);
    this.along=new T.Float32BufferAttribute(new Float32Array((rows+1)*2),1).setUsage(T.DynamicDrawUsage);
    this.girth=new T.Float32BufferAttribute(new Float32Array((rows+1)*2),1).setUsage(T.DynamicDrawUsage);
    for(let i=0;i<=rows;i++){
      uv.push(-1,i/rows,1,i/rows);
      if(i<rows){const j=i*2;index.push(j,j+1,j+2,j+2,j+1,j+3);}
    }
    geometry.setAttribute('position',this.strip);
    geometry.setAttribute('along',this.along);geometry.setAttribute('girth',this.girth);
    geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geometry.setIndex(index);
    this.uniforms={metres:{value:0},stop:{value:0},size:{value:1},shade:{value:0},
      stroke:{value:new T.Color()},core:{value:new T.Color()},pip:{value:new T.Color()},
      beadsAt:{value:new Array(beads).fill(0)}};
    const material=new T.ShaderMaterial({vertexShader:pathVertex,fragmentShader:pathFragment,uniforms:this.uniforms,
      transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,toneMapped:false});
    this.surface=new T.Mesh(geometry,material);this.surface.frustumCulled=false;this.surface.renderOrder=-.5;
    this.add(this.surface);this.visible=false;
    // The path as it is drawn, in the frame this group stands in: it follows a new forecast over `settle_s`.
    this.shape=new Float64Array((rows+1)*3);this.distance=new Float64Array(rows+1);this.shapedAt=-Infinity;
    this.seconds=[];this.span=0;this.size=1;this.ground='light';this.paint(false);
  }
  setTheme(ground){
    this.ground=palettes[ground]?ground:'light';
    this.paint(this.hazard);
  }
  setSize(size){
    if(size===this.size)return;
    this.size=this.uniforms.size.value=size;
    if(this.visible)this.lay();
  }
  // The path's colours: its own, or a warning's where the forecast ends at a building.
  paint(hazard=false){
    const colours=palette(this.ground);
    this.hazard=Boolean(hazard);
    this.uniforms.stroke.value.setHex(this.hazard?colours.warning:colours.stroke);
    this.uniforms.core.value.setHex(this.hazard?colours.warningCore:colours.core);
    this.uniforms.pip.value.setHex(colours.pip);
    this.uniforms.shade.value=colours.shade;
  }
  // The path the aircraft's own forecast gives (solutions/aam/flight_simulation/mission/flight_forecast.py: its response
  // model flown ahead under the command in hand, in the wind): `points` are [east, up, south] in metres from
  // `origin`, the first at the aircraft itself, `seconds` the time of each. The path is a smooth curve through
  // them with a bead at every whole second. `hazard`: the forecast ends where the aircraft would strike a building;
  // the path is drawn as a warning with a ring round its end. `now_ms` is the clock the path settles by.
  follow(points,origin,seconds,hazard=false,now_ms=performance.now()){
    if(this.hazard!==Boolean(hazard))this.paint(hazard);
    let length=0;
    for(let i=1;i<points.length;i++)length+=Math.hypot(points[i][0]-points[i-1][0],points[i][1]-points[i-1][1],points[i][2]-points[i-1][2]);
    const was=this.visible;
    this.visible=length>.95;
    if(!this.visible)return;
    this.position.copy(origin);
    // Each row stands for a moment ahead. It moves towards where the forecast now puts that moment.
    const span=this.span=seconds.at(-1),elapsed=(now_ms-this.shapedAt)/1000,shape=this.shape,p=[0,0,0];
    const follow=was&&elapsed>=0&&elapsed<.5?1-Math.exp(-elapsed/settle_s):1;
    this.shapedAt=now_ms;
    for(let i=0;i<=rows;i++){
      along(points,seconds,span*i/rows,p);
      const x=origin.x+p[0],y=origin.y+p[1],z=origin.z+p[2],at=3*i;
      shape[at]+=(x-shape[at])*follow;shape[at+1]+=(y-shape[at+1])*follow;shape[at+2]+=(z-shape[at+2])*follow;
    }
    // It starts at the aircraft, wherever the aircraft now is.
    shape[0]=origin.x;shape[1]=origin.y;shape[2]=origin.z;
    this.lay();
  }
  // The strip, its widths and its beads, from the path as it now lies and the size it is drawn at.
  lay(){
    const shape=this.shape,origin=this.position,distance=this.distance,size=this.size,hazard=this.hazard,span=this.span;
    for(let i=1;i<=rows;i++){
      const a=3*i-3,b=3*i;
      distance[i]=distance[i-1]+Math.hypot(shape[b]-shape[a],shape[b+1]-shape[a+1],shape[b+2]-shape[a+2]);
    }
    const total=distance[rows],half=reach*size;
    this.uniforms.metres.value=total;
    let across=[1,0];
    for(let i=0;i<=rows;i++){
      const at=3*i,next=3*Math.min(rows,i+1),last=3*Math.max(0,i-1);
      const east=shape[next]-shape[last],south=shape[next+2]-shape[last+2],run=Math.hypot(east,south);
      // A piece that only climbs has no direction across the ground: the last one stands.
      if(run>1e-4)across=[-south/run,east/run];
      const x=shape[at]-origin.x,y=shape[at+1]-origin.y,z=shape[at+2]-origin.z,fraction=total>0?distance[i]/total:0;
      this.strip.setXYZ(2*i,x-across[0]*half,y,z-across[1]*half);
      this.strip.setXYZ(2*i+1,x+across[0]*half,y,z+across[1]*half);
      this.along.setX(2*i,distance[i]);this.along.setX(2*i+1,distance[i]);
      // It swells from the aircraft and thins to its end; a way that ends at a wall keeps its width to the wall.
      const body=bodyHalf*size*(.6+.4*T.MathUtils.smoothstep(fraction,0,.16))*(1-(hazard?0:.82)*T.MathUtils.smoothstep(fraction,.74,1));
      this.girth.setX(2*i,body);this.girth.setX(2*i+1,body);
    }
    this.strip.needsUpdate=this.along.needsUpdate=this.girth.needsUpdate=true;
    // The beads: how far along the path each whole second is.
    const beadsAt=this.uniforms.beadsAt.value;
    let count=0;
    this.seconds.length=0;
    for(let second=1;count<beads&&second<=span+1e-6;second++){
      const row=Math.min(rows,rows*second/span),low=Math.floor(row),high=Math.min(rows,low+1);
      const metres=distance[low]+(distance[high]-distance[low])*(row-low);
      // Close to the aircraft a bead would lie under it; at the very end of a tapered way there is nothing to sit on.
      if(metres<1.6*size||(!hazard&&metres>total-.35*size))continue;
      beadsAt[count++]=metres;this.seconds.push(second);
    }
    beadsAt.fill(0,count);
    this.uniforms.stop.value=hazard?total:0;
  }
  // Without a forecast of the flight's own: carried on at the velocity and turn it has (`motion`), three seconds.
  show(motion,origin,now_ms=performance.now()){
    const speed=motion?Math.hypot(motion.north,motion.east):0;
    const timeToSurface=motion?.up<0?(origin.y-mapSurface)/-motion.up:Infinity;
    const duration=Math.min(horizon,Math.max(0,timeToSurface));
    if(!(speed>.48&&speed*duration>.95)){this.visible=false;return;}
    const points=[],seconds=[];
    for(let i=0;i<=12;i++){
      const t=duration*i/12;
      points.push(flightDisplacement(motion,t));seconds.push(t);
    }
    this.follow(points,origin,seconds,false,now_ms);
  }
  dispose(){this.surface.geometry.dispose();this.surface.material.dispose();}
}

// Where the aircraft has just been: a thin strip behind it, feathered at its edges and fading towards its far end.
export class FlightTrail extends T.Mesh {
  constructor(){
    const geometry=new T.BufferGeometry(),index=[],uv=[];
    const strip=new T.Float32BufferAttribute(new Float32Array((trailPieces+1)*6),3).setUsage(T.DynamicDrawUsage);
    for(let i=0;i<=trailPieces;i++){
      uv.push(-1,i/trailPieces,1,i/trailPieces);
      if(i<trailPieces){const j=i*2;index.push(j,j+1,j+2,j+2,j+1,j+3);}
    }
    geometry.setAttribute('position',strip);geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));geometry.setIndex(index);
    const uniforms={stroke:{value:new T.Color()},shade:{value:0}};
    super(geometry,new T.ShaderMaterial({uniforms,transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true,toneMapped:false,
      vertexShader:`varying vec2 route;
        void main(){route=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader:`varying vec2 route;uniform vec3 stroke;uniform float shade;
        void main(){
          float across=abs(route.x);
          float edge=1.0-smoothstep(.2,.56,across);
          float fade=(1.0-route.y)*(1.0-route.y)*smoothstep(0.0,.03,route.y);
          float alpha=.72*edge*fade;
          // On a photograph: a soft shade beside it.
          float under=(1.0-smoothstep(.4,1.0,across))*fade*shade*(1.0-alpha);
          gl_FragColor=vec4((stroke*alpha+${shadeColour}*under)/max(alpha+under,.0001),alpha+under);
          #include <colorspace_fragment>
        }`}));
    this.strip=strip;this.uniforms=uniforms;this.frustumCulled=false;this.renderOrder=-.55;this.visible=false;
    this.points=[];this.size=1;this.length=0;this.setTheme('light');
  }
  setTheme(ground){
    const colours=palette(ground);
    this.uniforms.stroke.value.setHex(colours.flown);this.uniforms.shade.value=colours.shade;
  }
  setSize(size){
    if(size===this.size)return;
    this.size=size;
    if(this.visible)this.lay();
  }
  clear(){this.points.length=0;this.visible=false;}
  // The aircraft is now at `position` (in the frame this mesh stands in): the strip runs back from there.
  add(position){
    const points=this.points,last=points[0];
    // A jump (another flight, a moment gone back to) starts the trail again.
    if(last&&last.distanceToSquared(position)>36)points.length=0;
    if(!points.length||points.length<2||points[1].distanceToSquared(position)>.09)points.unshift(position.clone());
    else points[0].copy(position);
    let length=0,kept=1;
    for(;kept<points.length;kept++){
      length+=points[kept].distanceTo(points[kept-1]);
      if(length>trailMetres)break;
    }
    points.length=Math.min(points.length,kept+1);
    this.length=Math.min(length,trailMetres);
    this.visible=points.length>2;
    if(this.visible)this.lay();
  }
  // The strip, resampled evenly by distance from the aircraft back; it thins as it goes. Its body is the middle of
  // the strip: the rest is room for its feathered edge and its shade.
  lay(){
    const points=this.points,total=this.length,width=trailHalfWidth*this.size/.56;
    let piece=1,covered=0,across=[1,0];
    for(let i=0;i<=trailPieces;i++){
      const distance=total*i/trailPieces;
      while(piece<points.length-1&&covered+points[piece].distanceTo(points[piece-1])<distance){
        covered+=points[piece].distanceTo(points[piece-1]);piece++;
      }
      const a=points[piece-1],b=points[piece],span=a.distanceTo(b),f=span>0?Math.min(1,(distance-covered)/span):0;
      const run=Math.hypot(b.x-a.x,b.z-a.z);
      if(run>1e-4)across=[-(b.z-a.z)/run,(b.x-a.x)/run];
      const x=a.x+(b.x-a.x)*f,y=a.y+(b.y-a.y)*f,z=a.z+(b.z-a.z)*f,half=width*(1-.6*i/trailPieces);
      this.strip.setXYZ(2*i,x-across[0]*half,y,z-across[1]*half);
      this.strip.setXYZ(2*i+1,x+across[0]*half,y,z+across[1]*half);
    }
    this.strip.needsUpdate=true;
  }
  dispose(){this.geometry.dispose();this.material.dispose();}
}

// The point on the ground under the aircraft: a ring with a soft glow inside it, and a faint beam from the ring
// the way the nose points (local -z).
export class GroundMark extends T.Mesh {
  constructor(){
    const uniforms={stroke:{value:new T.Color()},glow:{value:new T.Color()},shade:{value:0}};
    super(new T.PlaneGeometry(6.4,6.4).rotateX(-Math.PI/2),new T.ShaderMaterial({uniforms,transparent:true,depthWrite:false,
      side:T.DoubleSide,toneMapped:false,
      vertexShader:`varying vec2 place;
        void main(){place=position.xz;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader:`varying vec2 place;uniform vec3 stroke,glow;uniform float shade;
        void main(){
          float r=length(place);
          float ring=smoothstep(1.02,1.10,r)*(1.0-smoothstep(1.18,1.26,r));
          float inside=(1.0-smoothstep(0.0,1.1,r))*.2+exp(-r*r/1.1)*.16;
          float spill=(1.0-smoothstep(1.2,2.7,r))*.1;
          float centre=1.0-smoothstep(.09,.17,r);
          // The nose's side: light let out of the ring, widest at the ring and gone a little way off.
          float bearing=abs(atan(place.x,-place.y));
          float beam=(1.0-smoothstep(.16,.66,bearing))*smoothstep(1.2,1.32,r)*(1.0-smoothstep(1.45,3.1,r))*.5;
          float line=max(ring,centre);
          float alpha=max(line*.92,max(max(inside,spill),beam));
          vec3 colour=mix(glow,stroke,max(line,beam));
          // On a photograph: a soft shade round the ring.
          float under=smoothstep(.8,1.04,r)*(1.0-smoothstep(1.24,1.56,r))*shade*(1.0-alpha);
          gl_FragColor=vec4((colour*alpha+${shadeColour}*under)/max(alpha+under,.0001),alpha+under);
          #include <colorspace_fragment>
        }`}));
    this.uniforms=uniforms;this.frustumCulled=false;this.renderOrder=-.6;this.setTheme('light');
  }
  setTheme(ground){
    const colours=palette(ground);
    this.uniforms.stroke.value.setHex(colours.line);this.uniforms.glow.value.setHex(colours.glow);
    this.uniforms.shade.value=colours.shade;
  }
  setSize(size){this.scale.setScalar(size);}
  dispose(){this.geometry.dispose();this.material.dispose();}
}

// The line from the aircraft down to the point under it: a hairline, strongest at the aircraft.
export class PlumbLine extends T.Mesh {
  constructor(){
    const uniforms={stroke:{value:new T.Color()}};
    super(new T.CylinderGeometry(.035,.035,1,6,1,true),new T.ShaderMaterial({uniforms,transparent:true,depthWrite:false,toneMapped:false,
      vertexShader:`varying float height;
        void main(){height=position.y+.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
      fragmentShader:`varying float height;uniform vec3 stroke;
        void main(){
          gl_FragColor=vec4(stroke,mix(.18,.7,height*height));
          #include <colorspace_fragment>
        }`}));
    this.uniforms=uniforms;this.frustumCulled=false;this.renderOrder=-.58;this.visible=false;this.setTheme('light');
  }
  setTheme(ground){this.uniforms.stroke.value.setHex(palette(ground).line);}
  setSize(size){this.scale.x=this.scale.z=size;}
  // From `height` metres above the ground at (east, south) down to it.
  reach(east,south,height){
    this.visible=height>.8;
    this.position.set(east,height/2+.08,south);this.scale.y=Math.max(.01,height-.3);
  }
  dispose(){this.geometry.dispose();this.material.dispose();}
}

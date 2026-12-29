// What a ship leaves in the water. Whoever sails them publishes scene.aerodtWakes, at most WAKES of
// {position: the stern on the ship's middle line at the water, ahead: unit vector, both in the world;
//  speed m/s, turn rad/s to the right, length m, beam m, strength 0..1}, nearest first.
// The river draws from it: the wave the bow throws up, two hulls' foam, the churned lane behind and the
// fan of waves that stands to both sides of it. Nothing is kept on the graphics card: every pixel works out
// where it lies behind the ship, along the way the ship has come.
export const WAKES=6;
export const WAKE_REACH_M=330;           // how far behind a ship its lane can still be told
const BEHIND_M=110,KEPT_S=60;            // the way is a circle through the ship and where it was so far back

export const WATER_WAKE_GLSL=`
uniform vec4 u_wakes[${2*WAKES}];     // stern on the water's plane, heading times strength | bend of the way, speed, length, beam
void shipWakes(vec2 site,float pixel){
  for(int i=0;i<${WAKES};i++){
    vec4 at=u_wakes[2*i],ship=u_wakes[2*i+1];
    float strength=length(at.zw);
    if(strength<.004)break;
    vec2 p=site-at.xy;
    if(dot(p,p)>${(WAKE_REACH_M*WAKE_REACH_M).toFixed(1)})continue;
    vec2 ahead=at.zw/strength,right=vec2(ahead.y,-ahead.x);
    // Metres behind the stern and off to the right of the way the ship has come.
    vec2 q=vec2(dot(p,ahead),dot(p,right));
    float bend=abs(ship.x)<2.e-5?2.e-5:ship.x,turn=atan(-q.x*bend,1.-q.y*bend);
    float s=turn/bend,off=(1.-length(vec2(q.x*bend,1.-q.y*bend)))/bend;
    // Beside the hull the ship is straight.
    if(q.x>0.){s=-q.x;off=q.y;}
    float side=abs(off),bow=s+ship.z,half_=.5*ship.w,go=clamp(ship.y/6.,0.,1.3);
    if(bow<-3.)continue;
    float back=max(s,0.),old=max(0.,1.-back/${WAKE_REACH_M}.);
    // The fan. Its edge runs out 19 degrees from the bow whatever the speed; along it stand short crests
    // turned 35 degrees from the ship, whose length goes with the square of the speed.
    float edge=half_*.6+.344*max(bow,0.),out_=side-edge,wide=2.6+.075*max(bow,0.);
    float k=9.81/max(ship.y*ship.y,4.)*1.5;
    float fan=exp(-pow(out_/wide,2.))*exp(-max(bow,0.)/150.)*old*smoothstep(-3.,5.,bow);
    // Inside the fan broader and lower waves lie across the way.
    float inner=.30*(1.-smoothstep(-.35*wide,.2*wide,out_))*exp(-max(bow,0.)/95.)*old*smoothstep(0.,.5*ship.z,bow);
    float seen=1.-smoothstep(.9,3.2,pixel*k);
    vec2 crest=vec2(.819,.574*sign(off));         // away from the ship: behind is against q.x
    float wave=cos(k*(.819*bow-.574*side*1.32)),swell=cos(k*.667*bow+.9);
    vec2 lean=vec2(crest.x,-crest.y)*wave*fan+vec2(1.,0.)*swell*inner;
    float power=.30*strength*go*go*seen;
    waterWaves.xy+=(ahead*lean.x-right*lean.y)*power;
    waterWaves.z+=.004*strength*go*fan;
    // The lane: two hulls' foam that runs together and breaks up into tufts, in the water and not with the
    // ship; under it air and silt whirled up that stay long after the white has gone.
    float spread=half_*(1.+.42*sqrt(back/20.)),lane=1.-smoothstep(.62*spread,1.12*spread,side);
    float hulls=mix(exp(-pow((side-.70*half_)/(.24*half_+.018*back),2.)),1.,smoothstep(18.,75.,back));
    float tufts=detailAt(site,23.,max(pixel,.1)).b*.6+detailAt(site,7.1,max(pixel,.05)).b*.4;
    float froth=smoothstep(.16,.95,lane*hulls*(.98*exp(-back/52.)+.16*exp(-back/170.))*go+1.05*(tufts-.5))*lane;
    // Water thrown up along the bows and the sides.
    float hull=(1.-smoothstep(-8.,0.,s))*exp(-pow((side-half_-.10*bow)/(.6+.055*max(bow,0.)),2.))*smoothstep(-1.,2.,bow);
    float curl=fan*exp(-max(bow,0.)/26.)*smoothstep(-.1,.75,wave);
    float white=s>0.?froth*smoothstep(-.6,.6,s):0.;
    white=max(white,max(hull*(.42+1.3*(tufts-.5)),.62*curl*(.3+tufts*.8))*go);
    float still=s>0.?lane*old*(1.-.55*exp(-back/40.)):0.;
    waterFoam=max(waterFoam,vec4(white,s>0.?lane*exp(-back/105.):0.,still,0.)*strength);
  }
}
`;

// The ships as the shader reads them. For each the places it has passed are kept for a minute: its wake lies
// where it has been, and a rudder put over does not swing two hundred metres of water.
export class ShipWakes{
  constructor(C,scene){
    Object.assign(this,{C,scene,ways:new WeakMap()});
    this.values=Array.from({length:2*WAKES},()=>new C.Cartesian4(0,0,0,0));
  }
  // `offset(position,out)` puts a place of the world on the water's plane, `east` and `north` are its axes.
  update(now,offset,east,north){
    const wakes=this.scene.aerodtWakes;
    let n=0;
    if(Array.isArray(wakes))for(const wake of wakes){
      if(n===WAKES)break;
      const {position,ahead,speed,turn,length,beam}=wake??{},strength=Math.min(1,wake?.strength??0);
      if(!(strength>.004)||!position||!ahead||!Number.isFinite(speed))continue;
      const at=this.values[2*n],ship=this.values[2*n+1];
      offset(position,at);
      let e=ahead.x*east.x+ahead.y*east.y+ahead.z*east.z,f=ahead.x*north.x+ahead.y*north.y+ahead.z*north.z;
      const size=Math.hypot(e,f);
      if(!Number.isFinite(at.x+at.y)||!(size>.1))continue;
      e/=size;f/=size;
      at.z=e*strength;at.w=f*strength;
      ship.x=this.bend(wake,now,at.x,at.y,e,f,speed,turn??0);
      ship.y=Math.max(0,speed);ship.z=length??35;ship.w=beam??9.5;
      n++;
    }
    for(let i=n;i<WAKES;i++)this.values[2*i].z=this.values[2*i].w=0;
    this.count=n;
  }
  // One over the radius of the circle that touches the ship's heading and passes through where it was BEHIND_M ago.
  bend(wake,now,x,y,e,f,speed,turn){
    let way=this.ways.get(wake);
    if(!way)this.ways.set(wake,way=[]);
    const last=way.at(-1);
    if(last&&(now<last.t||Math.hypot(x-last.x,y-last.y)>60))way.length=0;      // another ship, or a jump of the clock
    if(!way.length||Math.hypot(x-way.at(-1).x,y-way.at(-1).y)>4)way.push({t:now,x,y});
    while(way.length>2&&now-way[0].t>1000*KEPT_S*3)way.shift();
    const hold=v=>Math.max(-.012,Math.min(.012,v)),given=speed>.5?hold(turn/speed):0;
    let along=0,right=0;
    for(let i=way.length-1;i>=0;i--){
      const dx=way[i].x-x,dy=way[i].y-y;
      along=-(dx*e+dy*f);right=dx*f-dy*e;
      if(along*along+right*right>BEHIND_M*BEHIND_M)break;
    }
    const chord=along*along+right*right,share=Math.min(1,chord/(BEHIND_M*BEHIND_M*.8));
    return given*(1-share)+(chord>1?hold(2*right/chord):0)*share;
  }
}

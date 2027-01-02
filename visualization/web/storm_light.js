// A flash is anchored in metres on the same sheet as the cloud bank. Both eyes of
// the flight room see it, but only one lightning event sets the sound travelling.
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const clamp=x=>Math.max(0,Math.min(1,x));
const variation=n=>{const a=Math.sin(n*12.9898+19.71)*43758.5453;return a-Math.floor(a);};

export class StormLight {
  constructor(C,still=false){
    this.strike=new C.Cartesian4();
    this.still=still;
    this.number=0;
    this.lastBurst=-Infinity;
    this.reset();
  }
  reset(){
    this.next=this.start=this.previous=null;
    this.strike.w=0;
  }
  reduced(){
    const motion=globalThis.document?.documentElement?.dataset?.motion;
    if(!this.media||this.motion!==motion){
      this.motion=motion;
      this.media=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')??{};
    }
    return this.still||this.media.matches;
  }
  update(scene,values,height,now,thunder=0){
    const {weather,view,east,north,cloud}=values,t=view.z,rain=weather.z;
    if(!(thunder>0&&weather.w<.05&&view.w>0&&height<cloud.y+100)||
        scene.aerodtCovered||globalThis.document?.hidden){
      if(this.previous!==null)this.reset();
      return;
    }
    // Skipping time, a background tab or a new visit cannot catch up in a burst.
    if(this.previous===null||t<this.previous||t-this.previous>2){
      this.reset();
      this.next=t+3.5+variation(this.number)*1.5;
    }
    this.previous=t;
    if(t>=this.next&&now-this.lastBurst>=9000){
      // Only an explicit storm can fire. Rain adds a little light and shortens the lull.
      const n=++this.number,intensity=clamp(rain);
      const direction=scene.camera.directionWC,right=scene.camera.rightWC;
      const bearing=direction?Math.atan2(dot(direction,east),dot(direction,north)):0;
      const a=bearing+(variation(n*2)-.5)*(n===1?.6:1.9);
      const distanceM=1250+variation(n*3)*1350;
      const e=Math.sin(a),northward=Math.cos(a);
      this.strike.x=view.x+e*distanceM;
      this.strike.y=view.y+northward*distanceM;
      this.strike.z=variation(n*5)*89;
      this.start=this.reduced()?null:t;this.lastBurst=now;
      this.peak=.72+.12*intensity+.09*variation(n*7);
      this.next=t+14+4*(1-intensity)+13*variation(n*11);
      const pan=right?e*dot(right,east)+northward*dot(right,north):0;
      if(globalThis.CustomEvent)globalThis.dispatchEvent?.(new CustomEvent('aerodt-lightning',
        {detail:{distanceM,pan:Math.max(-1,Math.min(1,pan)),visible:this.start!==null}}));
    }
    if(this.start===null)return;
    // One soft onset and a long afterglow, never a train of alternating bright frames.
    const age=t-this.start;
    this.strike.w=age>=1||this.reduced()?0:this.peak*(.17+.83*clamp(age/.079))*Math.exp(-4.9*Math.max(0,age-.079));
    if(!this.strike.w)this.start=null;
  }
}

// No additional draw or texture. The ray meets a vertical plane at the strike.
// Its silhouette only shows where the scene is farther away than that plane.
export const LIGHTNING_GLSL=`
uniform vec4 u_strike;  // east, north (m), shape seed, light
float stepLeader(float y,float seed){
  float i=floor(y);
  return mix(hash(vec2(i,seed)),hash(vec2(i+1.,seed)),fract(y))-.5;
}
float leader(float y,float seed){
  return .114*stepLeader(y*6.,seed)+.039*stepLeader(y*23.,seed+7.)+.012*stepLeader(y*85.,seed+8.);
}
vec3 lightning(vec3 rgb,vec3 ray,float mu,float h0,float depth){
  vec2 at=u_strike.xy-u_view.xy;
  float range=max(1.,length(at));
  vec2 axis=at/range,look=vec2(dot(ray,u_east),dot(ray,u_north));
  float along=dot(look,axis),base=max(100.,u_cloud.y);
  float lens=range/max(.01,along);
  float y=(h0+mu*lens)/base;
  float x=dot(look,vec2(axis.y,-axis.x))*lens/base;
  // Cloud underside radiance wraps around neighbouring rooftops. Never bleach
  // the instrument panel or draw over opaque walls or the front labels.
  float broad=max(0.,dot(vec3(look,mu),normalize(vec3(at,base-h0))));
  float fill=(.046+.14*broad*broad*broad*broad)*smoothstep(3.,130.,depth);
  float light=fill;
  if(along>.36&&depth>lens&&abs(x)<.68&&y>0.&&y<1.48){
    float seed=u_strike.z;
    float tilt=.16*stepLeader(3.,seed);
    float path=leader(y,seed)+y*tilt;
    float dx=abs(x-path);
    float pixel=lens/(base*czm_viewport.w*czm_projection[1][1]);
    float core=max(.0017,pixel*2.1);
    float wire=1.-smoothstep(.0,core*1.6,dx);
    // Two tributaries start on the same channel, then taper into the rain.
    for(int i=0;i<2;i++){
      float side=i==0?-1.:1.,fork=i==0?.73:.49;
      float part=(fork-y)*2.7;
      if(part>0.&&part<1.){
        float branch=leader(fork,seed)+fork*tilt+side*.21*part+
          part*(.073*stepLeader(y*19.,seed+side)+.024*stepLeader(y*58.,seed-2.));
        wire+=.67*(1.-part)*(1.-smoothstep(0.,core*1.36,abs(x-branch)));
      }
    }
    float veil=exp(-.24*range*u_haze.x);
    float halo=.21/(1.+2300.*dx*dx);
    light+=veil*(wire*1.46+halo)*(1.-smoothstep(.87,1.27,y));
    light+=.24*max(0.,1.-length(vec2(x,y-1.03))*1.9);
  }
  return rgb+(1.-clamp(rgb,0.,1.))*vec3(.72,.82,1.)*u_strike.w*light;
}`;
